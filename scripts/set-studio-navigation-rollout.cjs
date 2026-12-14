const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const featureKey = 'studio.two_level_navigation';
const environment = 'production';

/** Presentation-only production switch. All tenant/campus overrides remain authoritative. */
async function setRollout(db, { releaseId, enabled, authorizationReference, apply = false, saveBefore } = {}) {
  if (!/^[A-Za-z0-9._-]{6,79}$/.test(releaseId || '') || typeof enabled !== 'boolean') throw Error('RELEASE_AND_BOOLEAN_REQUIRED');
  if (typeof authorizationReference !== 'string' || authorizationReference.length < 20) throw Error('SPECIFIC_AUTHORIZATION_REQUIRED');
  const read = async lock => {
    const [rows] = await db.query(`SELECT * FROM tenant_feature_flags WHERE organization_id = ? AND campus_id IS NULL AND environment = ? AND feature_key = ?${lock ? ' FOR UPDATE' : ''}`, ['global', environment, featureKey]);
    if (rows.length > 1) throw Error('DUPLICATE_GLOBAL_PRODUCTION_FLAG');
    return rows;
  };
  if (!apply) return { mode: 'PLAN', featureKey, environment, enabled, before: await read(false), tenantOverridesPreserved: true };
  if (typeof saveBefore !== 'function') throw Error('PRIVATE_BACKUP_REQUIRED');
  await db.beginTransaction();
  try {
    const before = await read(true);
    await saveBefore({ releaseId, featureKey, environment, capturedAt: new Date().toISOString(), before });
    const id = before[0]?.id || createHash('sha256').update(JSON.stringify(['global', null, environment, featureKey])).digest('hex').slice(0, 36);
    if (before.length) {
      const [result] = await db.query('UPDATE tenant_feature_flags SET is_enabled = ?,updated_by = ?,updated_at = NOW() WHERE organization_id = ? AND id = ? AND environment = ? AND feature_key = ?', [Number(enabled), releaseId, 'global', id, environment, featureKey]);
      if (result.affectedRows !== 1) throw Error('ROLLOUT_CHANGED_CONCURRENTLY');
    } else {
      await db.query("INSERT INTO tenant_feature_flags(id,organization_id,campus_id,environment,feature_key,is_enabled,category,description,updated_by) VALUES(?,?,NULL,?,?,?,'Studio',?,?)", [id, 'global', environment, featureKey, Number(enabled), 'Navegação do Studio em dois níveis com submenus laterais', releaseId]);
    }
    await db.query("INSERT INTO security_audit_logs(id,organization_id,user_role,action,resource,resource_id,details,status) VALUES(UUID(),?,'SYSTEM','SET_STUDIO_NAVIGATION_ROLLOUT','tenant_feature_flags',?,?,'SUCCESS')", ['global', id, JSON.stringify({ releaseId, featureKey, environment, authorizationReference, before: before.length ? Boolean(Number(before[0].is_enabled)) : null, after: enabled, tenantOverridesPreserved: true })]);
    const after = await read(false);
    if (after.length !== 1 || Boolean(Number(after[0].is_enabled)) !== enabled) throw Error('ROLLOUT_VERIFICATION_FAILED');
    await db.commit();
    return { mode: 'APPLIED', releaseId, featureKey, environment, enabled, tenantOverridesPreserved: true };
  } catch (error) { await db.rollback(); throw error; }
}
module.exports = { featureKey, environment, setRollout };
if (require.main === module) {
  const args = process.argv.slice(2), value = flag => args[args.indexOf(flag) + 1];
  if (args.includes('--enable') === args.includes('--disable')) throw Error('Use --enable ou --disable.');
  const apply = args.includes('--apply'), evidence = args.includes('--evidence') ? value('--evidence') : '';
  if (apply && !evidence) throw Error('PRIVATE_EVIDENCE_PATH_REQUIRED');
  require('dotenv').config({ quiet: true });
  (async () => {
    const db = await require('./db-admin.cjs').createAdminConnection();
    try {
      const result = await setRollout(db, { releaseId: value('--release-id'), enabled: args.includes('--enable'), apply,
        authorizationReference: value('--authorization-reference'), saveBefore: async before => {
          fs.mkdirSync(path.dirname(path.resolve(evidence)), { recursive: true, mode: 0o700 });
          fs.writeFileSync(evidence, JSON.stringify(before, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        } });
      console.log(JSON.stringify(result));
    } finally { await db.end(); }
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
