/* Local plan is the default. No environment loading, database or provider calls in plan mode. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const cache = new Map();
function loadConfig(name) {
  const file = path.resolve(__dirname, 'src/config', name.endsWith('.ts') ? name : name + '.ts');
  if (!file.startsWith(path.resolve(__dirname, 'src/config') + path.sep)) throw Error('INVALID_MIGRATION_CONTRACT');
  if (cache.has(file)) return cache.get(file).exports;
  const mod = { exports: {} }; cache.set(file, mod);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', code)(specifier => {
    if (!specifier.startsWith('.')) throw Error('MIGRATION_CONTRACT_MUST_BE_PURE');
    return loadConfig(path.relative(path.join(__dirname, 'src/config'), path.resolve(path.dirname(file), specifier)));
  }, mod, mod.exports);
  return mod.exports;
}
const { eventRecipientOnboardingSchemaStatements } = loadConfig('eventRecipientOnboarding');
const { eventPaymentInboxSchemaStatements } = loadConfig('eventPaymentInbox');
const { eventSplitSchemaStatements, eventSplitSchemaColumns: columns } = loadConfig('eventSplitSchema');
const { EVENT_SPLIT_FEATURES: flags } = loadConfig('eventSplitFeatures');
const statements = [...eventRecipientOnboardingSchemaStatements, ...eventSplitSchemaStatements, ...eventPaymentInboxSchemaStatements];
const migrationId = '20261226_002_event_split_core';
const prerequisiteMigration = '20261226_001_event_receiver_registry';
const checksum = crypto.createHash('sha256').update(JSON.stringify({ statements, columns, flags })).digest('hex');
async function main(args = process.argv.slice(2)) {
  if (!args.length || args.length === 1 && args[0] === '--plan') {
    console.log(JSON.stringify({ migrationId, prerequisiteMigration, checksum, mode: 'PLAN_ONLY', columns, statements,
      flags: Object.keys(flags).map(feature_key => ({ feature_key, is_enabled: false })), schedulesEnabled: false, providerAccountsCreated: false, paymentsCreated: false }, null, 2));
    return;
  }
  if (args.length !== 2 || !args.includes('--apply') || !args.includes('--target=production') || !process.env.EVENT_SPLIT_SCHEMA_CHANGE_APPROVED) throw Error('EXPLICIT_PRODUCTION_TARGET_AND_RECORDED_SCHEMA_AUTHORIZATION_REQUIRED');
  const { createAdminConnection } = require('./scripts/db-admin.cjs');
  const db = await createAdminConnection(); let locked = false;
  try {
    await db.query('SET SESSION lock_wait_timeout=5'); await db.query('SET SESSION innodb_lock_wait_timeout=5');
    const [lock] = await db.query("SELECT GET_LOCK('faith_hub_schema_migrations',30) AS acquired");
    locked = Number(lock[0].acquired) === 1; if (!locked) throw Error('MIGRATION_LOCK_TIMEOUT');
    const [prerequisite] = await db.query('SELECT migration_id FROM schema_migrations WHERE migration_id = ?', [prerequisiteMigration]);
    if (!prerequisite.length) throw Error('EVENT_RECEIVER_REGISTRY_MIGRATION_REQUIRED');
    const [existing] = await db.query('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [migrationId]);
    if (existing.length) {
      if (existing[0].checksum !== checksum) throw Error('MIGRATION_CHECKSUM_MISMATCH');
      console.log('ALREADY_APPLIED'); return;
    }
    for (const sql of statements) await db.query(sql);
    for (const column of columns) {
      const [found] = await db.query('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [column.table, column.name]);
      if (!found.length) await db.query(`ALTER TABLE \`${column.table}\` ADD COLUMN \`${column.name}\` ${column.definition}`);
    }
    await db.beginTransaction();
    try {
      for (const [key, description] of Object.entries(flags)) {
        const id = crypto.createHash('sha256').update('event-split-core:' + key).digest('hex').slice(0, 36);
        await db.query("INSERT INTO tenant_feature_flags(id,organization_id,campus_id,environment,feature_key,is_enabled,category,description,updated_by) VALUES(?,'global',NULL,'all',?,0,'Eventos',?,'event-split-core-migration') ON DUPLICATE KEY UPDATE description=VALUES(description)", [id, key, description]);
      }
      await db.query("INSERT INTO security_audit_logs(id,organization_id,user_email,user_role,action,resource,resource_id,details,status) VALUES(UUID(),'global','system@faithhubs.com','SYSTEM','EVENT_SPLIT_CORE_SCHEMA','schema_migrations',?,?,'SUCCESS')", [migrationId, JSON.stringify({ authorization: process.env.EVENT_SPLIT_SCHEMA_CHANGE_APPROVED, schedulesEnabled: false, flagsEnabled: false, providerAccountsCreated: false, paymentsCreated: false })]);
      await db.query('INSERT INTO schema_migrations(migration_id,checksum) VALUES(?,?)', [migrationId, checksum]);
      await db.commit();
    } catch (error) { await db.rollback(); throw error; }
    console.log(JSON.stringify({ migrationId, applied: true, flagsEnabled: false, schedulesEnabled: false }));
  } finally { if (locked) await db.query("SELECT RELEASE_LOCK('faith_hub_schema_migrations')"); await db.end(); }
}
module.exports = { main, migrationId, prerequisiteMigration, checksum, statements, columns, flags };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
