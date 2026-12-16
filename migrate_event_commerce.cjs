/* Plan by default. No credentials or database connection are loaded without --status/--apply. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
function loadContract(name) {
  const filename = path.join(__dirname, 'src/config', name + '.ts');
  const mod = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const { eventCommerceSchemaStatements } = loadContract('eventCommerce');
const { EVENT_FEATURES } = loadContract('eventFeatures');
const { eventSettlementSchemaStatements } = loadContract('eventSettlementSchema');
const migrationId = '20261215_001_event_commerce';
const columns = {
  events: {
    sales_timezone: "VARCHAR(64) NOT NULL DEFAULT 'America/Sao_Paulo'",
    lot_auto_transition: 'TINYINT NOT NULL DEFAULT 0',
    lot_auto_transition_trigger: "VARCHAR(20) NOT NULL DEFAULT 'BOTH'",
    caravan_enabled: 'TINYINT NOT NULL DEFAULT 0',
    caravan_min_size: 'INT NOT NULL DEFAULT 2',
    caravan_max_size: 'INT NOT NULL DEFAULT 50',
    caravan_discount_bps: 'INT NOT NULL DEFAULT 0',
    caravan_max_per_buyer: 'INT NOT NULL DEFAULT 100',
    capacity: 'INT NULL',
  },
  event_lots: {
    category_id: 'VARCHAR(64) NULL', sort_order: 'INT NOT NULL DEFAULT 0',
    status: "VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'", sales_window_version: 'INT NOT NULL DEFAULT 1',
    sales_start_date: 'DATETIME NULL', sales_end_date: 'DATETIME NULL',
    auto_closed_at: 'DATETIME(3) NULL',
  },
};
// These draft tables have not been deployed. Retain additive repair steps for a
// partially created local/isolated schema instead of replacing historical rows.
const commerceColumns = {
  event_caravans: {
    mode: "VARCHAR(20) NOT NULL DEFAULT 'CENTRAL'",
    creation_key: 'VARCHAR(100) NULL',
    creation_hash: 'CHAR(64) NULL',
  },
  event_order_items: { coordinator_name_visible: 'TINYINT NOT NULL DEFAULT 0' },
};
const pageStatements = [
  `CREATE TABLE IF NOT EXISTS event_pages(organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,event_id VARCHAR(36) NOT NULL,slug VARCHAR(100) NOT NULL,revision INT NOT NULL DEFAULT 0,published_revision INT NOT NULL DEFAULT 0,draft_json JSON NULL,published_json JSON NULL,published_at DATETIME(3) NULL,updated_by VARCHAR(128) NULL,updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),PRIMARY KEY(organization_id,environment,event_id),UNIQUE KEY uq_event_public_slug(organization_id,environment,slug)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS event_page_versions(id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,event_id VARCHAR(36) NOT NULL,revision INT NOT NULL,action VARCHAR(20) NOT NULL,document_json JSON NOT NULL,created_by VARCHAR(128) NOT NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_page_version(organization_id,environment,event_id,revision)) ENGINE=InnoDB`,
];
const statements = [...eventCommerceSchemaStatements, ...pageStatements, ...eventSettlementSchemaStatements].map(sql => /CHARSET/i.test(sql) ? sql : sql + ' DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
const checksum = crypto.createHash('sha256').update(JSON.stringify({ columns, commerceColumns, statements, flags: EVENT_FEATURES })).digest('hex');
async function main(args = process.argv.slice(2)) {
  if (!args.includes('--apply') && !args.includes('--status')) {
    console.log(JSON.stringify({ migrationId, checksum, mode: 'PLAN_ONLY', columns, commerceColumns, statements, flags: Object.keys(EVENT_FEATURES).map(feature_key => ({ feature_key, is_enabled: false })), legacyDatesReinterpreted: false, existingTicketsChanged: false }, null, 2));
    return;
  }
  if (args.includes('--apply') && (!args.some(a => /^--target=(isolated|production)$/.test(a)) || !process.env.EVENT_SCHEMA_CHANGE_APPROVED)) throw Error('EXPLICIT_TARGET_AND_RECORDED_SCHEMA_AUTHORIZATION_REQUIRED');
  const { createAdminConnection } = require('./scripts/db-admin.cjs');
  const db = await createAdminConnection();
  let locked = false;
  try {
    // Abort on busy metadata/row locks instead of queueing behind live traffic.
    await db.query('SET SESSION lock_wait_timeout=5');
    await db.query('SET SESSION innodb_lock_wait_timeout=5');
    const [applied] = await db.query('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [migrationId]);
    if (args.includes('--status')) {
      console.log(JSON.stringify({ migrationId, applied: !!applied.length, checksumMatches: !applied.length || applied[0].checksum === checksum })); return;
    }
    const [lock] = await db.query("SELECT GET_LOCK('faith_hub_schema_migrations',30) AS acquired");
    locked = Number(lock[0].acquired) === 1;
    if (!locked) throw Error('MIGRATION_LOCK_TIMEOUT');
    const [current] = await db.query('SELECT checksum FROM schema_migrations WHERE migration_id = ?', [migrationId]);
    if (current.length) {
      if (current[0].checksum !== checksum) throw Error('MIGRATION_CHECKSUM_MISMATCH');
      console.log('ALREADY_APPLIED'); return;
    }
    // MySQL DDL commits implicitly; additions are individually repeatable after interruption.
    for (const [table, fields] of Object.entries(columns)) {
      for (const [name, type] of Object.entries(fields)) {
        const [present] = await db.query('SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [table, name]);
        if (!present.length) await db.query(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}, ALGORITHM=INSTANT`);
      }
    }
    for (const sql of statements) await db.query(sql);
    for (const [table, fields] of Object.entries(commerceColumns)) {
      for (const [name, type] of Object.entries(fields)) {
        const [present] = await db.query('SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?', [table, name]);
        if (!present.length) await db.query(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}, ALGORITHM=INSTANT`);
      }
    }
    const [caravanIntentIndex] = await db.query("SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='event_caravans' AND INDEX_NAME='uq_event_caravan_intent'");
    if (!caravanIntentIndex.length) await db.query('ALTER TABLE event_caravans ADD UNIQUE KEY uq_event_caravan_intent(organization_id,owner_subject,creation_key), ALGORITHM=INPLACE, LOCK=NONE');
    await db.beginTransaction();
    try {
      for (const [feature, description] of Object.entries(EVENT_FEATURES)) {
        const id = crypto.createHash('sha256').update('event-commerce:' + feature).digest('hex').slice(0, 36);
        await db.query("INSERT INTO tenant_feature_flags(id,organization_id,campus_id,environment,feature_key,is_enabled,category,description,updated_by) VALUES(?,'global',NULL,'all',?,0,'Eventos',?,'event-commerce-migration') ON DUPLICATE KEY UPDATE description=VALUES(description)", [id, feature, description]);
      }
      await db.query("INSERT INTO security_audit_logs(id,organization_id,user_email,user_role,action,resource,resource_id,details,status) VALUES(UUID(),'org_default','system@faithhubs.com','SYSTEM','EVENT_COMMERCE_SCHEMA','schema_migrations',?,?,'SUCCESS')", [migrationId, JSON.stringify({ authorization: process.env.EVENT_SCHEMA_CHANGE_APPROVED, target: args.find(a => a.startsWith('--target=')), legacyDatesReinterpreted: false, existingTicketsChanged: false, flagsEnabled: false })]);
      await db.query('INSERT INTO schema_migrations(migration_id,checksum) VALUES(?,?)', [migrationId, checksum]);
      await db.commit();
    } catch (error) { await db.rollback(); throw error; }
    console.log(JSON.stringify({ migrationId, applied: true, flagsEnabled: false }));
  } finally {
    if (locked) await db.query("SELECT RELEASE_LOCK('faith_hub_schema_migrations')");
    await db.end();
  }
}
module.exports = { main, migrationId, checksum, columns, commerceColumns, statements };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
