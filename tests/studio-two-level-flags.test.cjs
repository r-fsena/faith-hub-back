const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
let organization, records;
const db = require.resolve('../src/db/index.ts');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { query: async (sql, params) => {
  if (sql.includes('FROM organizations')) return { rows: [{ ...organization, id: params[0] }] };
  assert.match(sql, /organization_id = \?/);
  return { rows: records.filter(row => ['global', params[0]].includes(row.organization_id) && ['all', params[1]].includes(row.environment) && (!row.campus_id || row.campus_id === params[2])) };
} } };
const { evaluateTenantFlags, STUDIO_TWO_LEVEL_FLAG: key } = require('../src/services/featureFlagService.ts');
const { buildPlanContract } = require('../src/services/planCatalog.ts');
const plan = require('../src/config/commercialPlans.json').plans[0];
beforeEach(() => { organization = { id: 'org-a', plan: 'PRO' }; records = []; });

test('navigation starts off and is visible in the flag management catalog', async () => {
  const result = await evaluateTenantFlags('org-a');
  assert.equal(result.flags[key], false);
  assert.equal(result.catalog.find(item => item.key === key).category, 'Studio');
});
test('tenant, environment and campus overrides stay isolated', async () => {
  records = [{ organization_id: 'org-a', campus_id: 'campus-a', environment: 'staging', feature_key: key, is_enabled: 1 }];
  assert.equal((await evaluateTenantFlags('org-a', 'campus-a', 'staging')).flags[key], true);
  for (const args of [['org-b','campus-a','staging'],['org-a','campus-b','staging'],['org-a','campus-a','production']]) assert.equal((await evaluateTenantFlags(...args)).flags[key], false);
});
test('commercial contracts can use the presentation switch without changing their module entitlements', async () => {
  organization = { id: 'org-a', plan: plan.id, plan_contract: buildPlanContract(plan) };
  const before = await evaluateTenantFlags('org-a');
  records = [{ organization_id: 'org-a', environment: 'all', feature_key: key, is_enabled: 1 }];
  const after = await evaluateTenantFlags('org-a');
  assert.equal(after.flags[key], true);
  assert.equal(after.catalog.find(item => item.key === key).contracted, true);
  for (const entitlement of Object.keys(plan.entitlements)) assert.equal(after.flags[entitlement], before.flags[entitlement], entitlement);
  assert.equal(after.flags['cell_groups.offerings'], false);
});
test('registration migration preserves existing overrides and only inserts a disabled global default', async () => {
  const { applyMigration } = require('../migrate_studio_two_level_navigation.js');
  const statements=[];
  const connection = {
    query: async (sql, params=[]) => {
      statements.push({sql,params});
      if(sql.includes('GET_LOCK'))return [[{acquired:1}]];
      if(sql.includes('SELECT checksum'))return [[]];
      if(sql.includes('SELECT id FROM tenant_feature_flags'))return [[{id:'existing'}]];
      return [[]];
    }, beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{}
  };
  const result=await applyMigration(connection);
  assert.equal(result.inserted,false);
  assert.ok(!statements.some(item=>item.sql.includes('INSERT INTO tenant_feature_flags')));
  assert.ok(statements.some(item=>item.sql.includes('INSERT INTO security_audit_logs')));
});
