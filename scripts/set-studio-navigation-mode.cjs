const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const featureKey = 'studio.two_level_navigation';
const columns = ['id', 'organization_id', 'campus_id', 'environment', 'feature_key', 'is_enabled', 'config_payload', 'category', 'description', 'updated_by', 'created_at', 'updated_at'];
const selectColumns = columns.map(key => ['created_at', 'updated_at'].includes(key)
  ? `DATE_FORMAT(${key},'%Y-%m-%d %H:%i:%s.%f') AS ${key}` : key).join(',');
const environments = ['all', 'development', 'staging', 'production'];
const modes = ['sidebar', 'flyout'];
const identifier = /^[A-Za-z0-9_-]{1,36}$/;

function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function validateScope(scope) {
  if (!scope || typeof scope.organizationId !== 'string' || !identifier.test(scope.organizationId) || !Object.hasOwn(scope, 'campusId') ||
      scope.campusId !== null && (typeof scope.campusId !== 'string' || !identifier.test(scope.campusId)) || !environments.includes(scope.environment) ||
      Object.keys(scope).some(key => !['organizationId', 'campusId', 'environment'].includes(key)) ||
      scope.organizationId === 'global' && scope.campusId !== null) throw Error('EXPLICIT_VALID_SCOPE_REQUIRED');
}
function validateAuthority({ releaseId, authorizationReference }) {
  if (typeof releaseId !== 'string' || !/^[A-Za-z0-9._-]{6,79}$/.test(releaseId)) throw Error('RELEASE_ID_REQUIRED');
  if (typeof authorizationReference !== 'string' || authorizationReference.trim().length < 20 || authorizationReference.length > 2000) throw Error('SPECIFIC_AUTHORIZATION_REQUIRED');
}
function config(value) {
  if (value === null || value === undefined) return null;
  let parsed;
  try { parsed = typeof value === 'string' ? JSON.parse(value) : value; } catch { throw Error('INVALID_EXISTING_CONFIGURATION'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.getPrototypeOf(parsed) !== Object.prototype) throw Error('INVALID_EXISTING_CONFIGURATION');
  return parsed;
}
function snapshot(rows) {
  if (rows.some(row => ![0, 1, false, true, '0', '1'].includes(row.is_enabled))) throw Error('INVALID_EXISTING_FLAG_BOOLEAN');
  // SQL strings in a UTC session avoid mysql2's host-local Date conversions.
  for (const row of rows) for (const key of ['created_at', 'updated_at']) {
    if (row[key] !== null && (typeof row[key] !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test(row[key]))) throw Error('UNSTABLE_TIMESTAMP_VALUE');
  }
  return rows.map(row => Object.fromEntries(columns.map(key => [key, canonical(key === 'config_payload' ? config(row[key]) : row[key] ?? null)])));
}
const isExact = (row, scope) => row.organization_id === scope.organizationId && (row.campus_id || null) === scope.campusId && row.environment === scope.environment;
async function readScope(db, scope, locked = false) {
  // Session-only setting; applies equally to CLI and imported operational functions.
  await db.query("SET SESSION time_zone = '+00:00'");
  const [rows] = await db.query(
    `SELECT ${selectColumns} FROM tenant_feature_flags
     WHERE (organization_id = ? OR organization_id = ?) AND (environment = ? OR environment = ?)
       AND (campus_id IS NULL OR campus_id = ?) AND feature_key = ?
     ORDER BY CASE WHEN organization_id = 'global' THEN 1 ELSE 2 END,
       CASE WHEN campus_id IS NULL THEN 1 ELSE 2 END,
       CASE WHEN environment = 'all' THEN 1 ELSE 2 END,updated_at,id${locked ? ' FOR UPDATE' : ''}`,
    ['global', scope.organizationId, 'all', scope.environment, scope.campusId || '', featureKey]);
  const result = snapshot(rows), seen = new Set();
  for (const row of result) {
    const key = JSON.stringify([row.organization_id, row.campus_id, row.environment]);
    if (seen.has(key)) throw Error('DUPLICATE_FLAG_SCOPE');
    seen.add(key);
  }
  return result;
}
function planFor(rows, scope, mode) {
  let enabled = false, effectiveConfig = {};
  for (const row of rows) {
    enabled = Boolean(Number(row.is_enabled));
    // Matches the resolver: a SQL NULL configuration inherits the previous one.
    if (row.config_payload !== null) effectiveConfig = row.config_payload;
  }
  const before = rows.filter(row => isExact(row, scope));
  return {
    schemaVersion: 1, featureKey, scope, mode, before, expectedHash: hash(rows),
    isEnabled: before.length ? Boolean(Number(before[0].is_enabled)) : enabled,
    configPayload: { ...effectiveConfig, navigation_mode: mode },
    otherFlagsPreserved: true,
  };
}
async function planNavigationMode(db, { scope, mode } = {}) {
  validateScope(scope);
  if (!modes.includes(mode)) throw Error('VALID_NAVIGATION_MODE_REQUIRED');
  return { ...planFor(await readScope(db, scope), scope, mode), operation: 'PLAN' };
}
function requireEvidence(options) {
  if (typeof options.saveBefore !== 'function' || typeof options.saveReceipt !== 'function') throw Error('PRIVATE_EVIDENCE_REQUIRED');
  if (!/^[a-f0-9]{64}$/.test(options.expectedHash || '')) throw Error('EXPECTED_HASH_REQUIRED');
  validateAuthority(options);
}
async function inTransaction(db, scope, action) {
  const lockName = `faith-nav-mode:${hash(scope).slice(0, 40)}`;
  let locked = false, begun = false;
  try {
    const [rows] = await db.query('SELECT GET_LOCK(?,30) AS acquired', [lockName]);
    locked = Number(rows[0]?.acquired) === 1;
    if (!locked) throw Error('NAVIGATION_LOCK_TIMEOUT');
    await db.beginTransaction(); begun = true;
    const result = await action();
    await db.commit(); begun = false;
    return result;
  } catch (error) {
    if (begun) await db.rollback();
    throw error;
  } finally {
    if (locked) await db.query('SELECT RELEASE_LOCK(?)', [lockName]);
  }
}
async function audit(db, { scope, releaseId, authorizationReference }, action, before, after) {
  await db.query(
    `INSERT INTO security_audit_logs(id,organization_id,user_role,action,resource,resource_id,details,status)
     VALUES(UUID(),?,'SYSTEM',?,'tenant_feature_flags',?,?,'SUCCESS')`,
    [scope.organizationId, action, after[0]?.id || before[0]?.id || featureKey,
      JSON.stringify({ releaseId, featureKey, scope, authorizationReference, beforeHash: hash(before), afterHash: hash(after), navigationModeBefore: before[0]?.config_payload?.navigation_mode ?? null, navigationModeAfter: after[0]?.config_payload?.navigation_mode ?? null, flagBooleanPreserved: true })]);
}
async function applyNavigationMode(db, options = {}) {
  const { scope, mode, releaseId, expectedHash } = options;
  validateScope(scope);
  if (!modes.includes(mode)) throw Error('VALID_NAVIGATION_MODE_REQUIRED');
  requireEvidence(options);
  return inTransaction(db, scope, async () => {
    const rows = await readScope(db, scope, true);
    if (hash(rows) !== expectedHash) throw Error('NAVIGATION_STATE_CHANGED');
    const plan = planFor(rows, scope, mode);
    const beforeEvidence = { ...plan, operation: 'BEFORE_APPLY', releaseId, capturedAt: new Date().toISOString() };
    await options.saveBefore(beforeEvidence);
    if (plan.before.length) {
      const [result] = await db.query(
        `UPDATE tenant_feature_flags SET config_payload = ?,updated_by = ?,updated_at = NOW()
         WHERE organization_id = ? AND campus_id <=> ? AND environment = ? AND feature_key = ? AND id = ?`,
        [JSON.stringify(plan.configPayload), releaseId, scope.organizationId, scope.campusId, scope.environment, featureKey, plan.before[0].id]);
      if (result.affectedRows !== 1) throw Error('NAVIGATION_UPDATE_FAILED');
    } else {
      // The same scope/key ID as setFeatureFlagOverride prevents concurrent NULL-scope duplicates.
      const id = createHash('sha256').update(JSON.stringify([scope.organizationId, scope.campusId, scope.environment, featureKey])).digest('hex').slice(0, 36);
      await db.query(
        `INSERT INTO tenant_feature_flags(id,organization_id,campus_id,environment,feature_key,is_enabled,config_payload,category,description,updated_by)
         VALUES(?,?,?,?,?,?,?,'Studio',?,?)`,
        [id, scope.organizationId, scope.campusId, scope.environment, featureKey, Number(plan.isEnabled), JSON.stringify(plan.configPayload), 'Navegação do Studio em dois níveis com submenus laterais', releaseId]);
    }
    const after = (await readScope(db, scope, true)).filter(row => isExact(row, scope));
    if (after.length !== 1 || Boolean(Number(after[0].is_enabled)) !== plan.isEnabled || hash(after[0].config_payload) !== hash(plan.configPayload)) throw Error('NAVIGATION_VERIFICATION_FAILED');
    await audit(db, options, 'SET_STUDIO_NAVIGATION_MODE', plan.before, after);
    const receipt = { schemaVersion: 1, featureKey, scope, releaseId, before: plan.before, after, afterHash: hash(after), beforeHash: hash(plan.before), recordedAt: new Date().toISOString() };
    // Saved before COMMIT so missing rollback evidence can never leave a committed change.
    await options.saveReceipt(receipt);
    return { operation: 'APPLIED', featureKey, scope, mode, releaseId, receipt };
  });
}
function validateReceipt(receipt) {
  if (!receipt || receipt.schemaVersion !== 1 || receipt.featureKey !== featureKey) throw Error('INVALID_NAVIGATION_RECEIPT');
  validateScope(receipt.scope);
  if (!Array.isArray(receipt.before) || receipt.before.length > 1 || !Array.isArray(receipt.after) || receipt.after.length !== 1) throw Error('INVALID_NAVIGATION_RECEIPT');
  if ([...receipt.before, ...receipt.after].some(row => row.feature_key !== featureKey || !isExact(row, receipt.scope)) ||
      hash(snapshot(receipt.before)) !== receipt.beforeHash || hash(snapshot(receipt.after)) !== receipt.afterHash ||
      receipt.before.length && receipt.before[0].id !== receipt.after[0].id) throw Error('INVALID_NAVIGATION_RECEIPT');
}
async function restoreNavigationMode(db, options = {}) {
  const { receipt, apply = false } = options;
  validateReceipt(receipt);
  const scope = receipt.scope;
  if (!apply) {
    const current = (await readScope(db, scope)).filter(row => isExact(row, scope));
    if (hash(current) !== receipt.afterHash) throw Error('NAVIGATION_RECOVERY_CONFLICT');
    return { operation: 'RESTORE_PLAN', featureKey, scope, expectedHash: hash(current), before: current, restore: receipt.before };
  }
  requireEvidence(options);
  if (options.expectedHash !== receipt.afterHash) throw Error('NAVIGATION_RECOVERY_CONFLICT');
  return inTransaction(db, scope, async () => {
    const current = (await readScope(db, scope, true)).filter(row => isExact(row, scope));
    if (hash(current) !== receipt.afterHash) throw Error('NAVIGATION_RECOVERY_CONFLICT');
    await options.saveBefore({ operation: 'BEFORE_RESTORE', schemaVersion: 1, featureKey, scope, before: current, restore: receipt.before, releaseId: options.releaseId, capturedAt: new Date().toISOString() });
    if (receipt.before.length) {
      const row = receipt.before[0];
      const [result] = await db.query(
        `UPDATE tenant_feature_flags SET is_enabled = ?,config_payload = ?,category = ?,description = ?,updated_by = ?,created_at = ?,updated_at = ?
         WHERE organization_id = ? AND campus_id <=> ? AND environment = ? AND feature_key = ? AND id = ?`,
        [row.is_enabled, row.config_payload === null ? null : JSON.stringify(row.config_payload), row.category, row.description, row.updated_by, row.created_at, row.updated_at, scope.organizationId, scope.campusId, scope.environment, featureKey, row.id]);
      if (result.affectedRows !== 1) throw Error('NAVIGATION_RESTORE_FAILED');
    } else {
      const [result] = await db.query('DELETE FROM tenant_feature_flags WHERE organization_id = ? AND campus_id <=> ? AND environment = ? AND feature_key = ? AND id = ?',
        [scope.organizationId, scope.campusId, scope.environment, featureKey, current[0].id]);
      if (result.affectedRows !== 1) throw Error('NAVIGATION_RESTORE_FAILED');
    }
    const restored = (await readScope(db, scope, true)).filter(row => isExact(row, scope));
    if (hash(restored) !== receipt.beforeHash) throw Error('NAVIGATION_RESTORE_VERIFICATION_FAILED');
    await audit(db, { ...options, scope }, 'RESTORE_STUDIO_NAVIGATION_MODE', current, restored);
    const recovery = { operation: 'RESTORED', schemaVersion: 1, featureKey, scope, releaseId: options.releaseId, restoredHash: hash(restored), sourceReleaseId: receipt.releaseId };
    await options.saveReceipt(recovery);
    return recovery;
  });
}

function privateWriter(directory) {
  fs.mkdirSync(directory, { mode: 0o700, recursive: false });
  if (process.platform !== 'win32' && (fs.statSync(directory).mode & 0o077)) throw Error('PRIVATE_EVIDENCE_DIRECTORY_REQUIRED');
  return name => async value => fs.writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
function readPrivateReceipt(filename) {
  const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(descriptor);
    if (!info.isFile() || process.platform !== 'win32' && (info.mode & 0o077)) throw Error('PRIVATE_RECEIPT_FILE_REQUIRED');
    return JSON.parse(fs.readFileSync(descriptor, 'utf8'));
  } finally { fs.closeSync(descriptor); }
}
function cliOptions(args) {
  const valued = new Set(['--organization-id', '--campus-id', '--environment', '--mode', '--release-id', '--authorization-reference', '--expected-hash', '--evidence-dir', '--receipt']);
  const boolean = new Set(['--apply', '--restore']);
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if ((!valued.has(key) && !boolean.has(key)) || Object.hasOwn(options, key)) throw Error('INVALID_OR_DUPLICATE_ARGUMENT');
    if (boolean.has(key)) options[key] = true;
    else { const value = args[++i]; if (!value || value.startsWith('--')) throw Error('ARGUMENT_VALUE_REQUIRED'); options[key] = value; }
  }
  return options;
}

module.exports = { featureKey, planNavigationMode, applyNavigationMode, restoreNavigationMode, hash, cliOptions };
if (require.main === module) {
  (async () => {
    const args = cliOptions(process.argv.slice(2));
    const apply = Boolean(args['--apply']), restore = Boolean(args['--restore']);
    const scope = { organizationId: args['--organization-id'], campusId: args['--campus-id'] === 'none' ? null : args['--campus-id'], environment: args['--environment'] };
    validateScope(scope);
    const options = { scope, mode: args['--mode'], apply, releaseId: args['--release-id'], authorizationReference: args['--authorization-reference'], expectedHash: args['--expected-hash'] };
    if (restore) {
      if (!args['--receipt'] || args['--mode']) throw Error('RESTORE_RECEIPT_REQUIRED');
      options.receipt = readPrivateReceipt(args['--receipt']);
      validateReceipt(options.receipt);
      if (hash(scope) !== hash(options.receipt.scope)) throw Error('RECEIPT_SCOPE_MISMATCH');
    } else if (args['--receipt'] || !modes.includes(options.mode)) throw Error('VALID_NAVIGATION_MODE_REQUIRED');
    if (apply) {
      validateAuthority(options);
      if (!/^[a-f0-9]{64}$/.test(options.expectedHash || '') || !args['--evidence-dir']) throw Error('EXPECTED_HASH_AND_EVIDENCE_REQUIRED');
      const write = privateWriter(path.resolve(args['--evidence-dir']));
      options.saveBefore = write('before.json'); options.saveReceipt = write('receipt.json');
    }
    // CLI only: importing this module neither loads credentials nor opens a connection.
    require('dotenv').config({ quiet: true });
    const db = await require('./db-admin.cjs').createAdminConnection();
    try {
      const result = restore ? await restoreNavigationMode(db, options) : apply ? await applyNavigationMode(db, options) : await planNavigationMode(db, options);
      if (apply) {
        fs.writeFileSync(path.join(path.resolve(args['--evidence-dir']), 'result.json'), JSON.stringify({ ...result, receipt: undefined }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        console.log(JSON.stringify({ operation: result.operation, featureKey, scope, releaseId: result.releaseId, evidence: args['--evidence-dir'] }));
      } else console.log(JSON.stringify(result, null, 2));
    } finally { await db.end(); }
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
