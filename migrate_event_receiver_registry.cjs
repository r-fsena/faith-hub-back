/* A plan never loads credentials, connects to a database or calls the gateway. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
function contract(file) {
  const filename = path.join(__dirname, 'src/config', file + '.ts'), mod = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports); return mod.exports;
}
const { eventReceiverRegistrySchemaStatements: statements } = contract('eventReceiverRegistry');
const { EVENT_RECIPIENT_FEATURES: flags } = contract('eventRecipientFeatures');
const migrationId = '20261226_001_event_receiver_registry';
const checksum = crypto.createHash('sha256').update(JSON.stringify({ statements, flags })).digest('hex');
async function main(args = process.argv.slice(2)) {
  if (!args.includes('--apply') && !args.includes('--status')) {
    console.log(JSON.stringify({ migrationId, checksum, mode: 'PLAN_ONLY', statements, flags: Object.keys(flags).map(feature_key => ({ feature_key, is_enabled: false })), providerAccountsCreated: false, payoutsEnabled: false, historicalCommerceMigrationChanged: false }, null, 2)); return;
  }
  // The admin connector addresses real infrastructure. Do not advertise an isolated target here.
  const target = args.find(value => value === '--target=production');
  if (args.includes('--apply') && (args.some(value => value.startsWith('--target=') && value !== '--target=production') || !target || !process.env.EVENT_RECEIVER_SCHEMA_CHANGE_APPROVED)) throw Error('EXPLICIT_PRODUCTION_TARGET_AND_RECORDED_SCHEMA_AUTHORIZATION_REQUIRED');
  if (args.includes('--apply') && args.includes('--status')) throw Error('CHOOSE_STATUS_OR_APPLY');
  const { createAdminConnection } = require('./scripts/db-admin.cjs');
  const db = await createAdminConnection(); let locked = false;
  try {
    await db.query('SET SESSION lock_wait_timeout=5'); await db.query('SET SESSION innodb_lock_wait_timeout=5');
    const [previous] = await db.query('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [migrationId]);
    if (args.includes('--status')) { console.log(JSON.stringify({ migrationId, applied: !!previous.length, checksumMatches: !previous.length || previous[0].checksum === checksum })); return; }
    const [lock] = await db.query("SELECT GET_LOCK('faith_hub_schema_migrations',30) AS acquired"); locked = Number(lock[0].acquired) === 1;
    if (!locked) throw Error('MIGRATION_LOCK_TIMEOUT');
    const [current] = await db.query('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [migrationId]);
    if (current.length) { if (current[0].checksum !== checksum) throw Error('MIGRATION_CHECKSUM_MISMATCH'); console.log('ALREADY_APPLIED'); return; }
    for (const sql of statements) await db.query(sql);
    await db.beginTransaction();
    try {
      for (const [key, description] of Object.entries(flags)) {
        const id = crypto.createHash('sha256').update('event-recipient:' + key).digest('hex').slice(0, 36);
        await db.query("INSERT INTO tenant_feature_flags(id,organization_id,campus_id,environment,feature_key,is_enabled,category,description,updated_by) VALUES(?,'global',NULL,'all',?,0,'Eventos',?,'event-recipient-migration') ON DUPLICATE KEY UPDATE description=VALUES(description)", [id, key, description]);
      }
      await db.query("INSERT INTO security_audit_logs(id,organization_id,user_email,user_role,action,resource,resource_id,details,status) VALUES(UUID(),'global','system@faithhubs.com','SYSTEM','EVENT_RECIPIENT_SCHEMA','schema_migrations',?,?,'SUCCESS')", [migrationId, JSON.stringify({ authorization: process.env.EVENT_RECEIVER_SCHEMA_CHANGE_APPROVED, target, flagsEnabled: false, providerAccountsCreated: false, payoutsEnabled: false })]);
      await db.query('INSERT INTO schema_migrations(migration_id,checksum) VALUES(?,?)', [migrationId, checksum]); await db.commit();
    } catch (error) { await db.rollback(); throw error; }
    console.log(JSON.stringify({ migrationId, applied: true, flagsEnabled: false, payoutsEnabled: false }));
  } finally { if (locked) await db.query("SELECT RELEASE_LOCK('faith_hub_schema_migrations')"); await db.end(); }
}
module.exports = { main, migrationId, checksum, statements, flags };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
