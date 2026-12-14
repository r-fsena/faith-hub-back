const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setRollout, featureKey } = require('../scripts/set-studio-navigation-rollout.cjs');
const options = { releaseId: 'FH-NAV-20261214-001', enabled: true, authorizationReference: 'Owner approved production navigation publication in this conversation.' };
function fixture(auditFails = false) {
  let rows = [], backup = false;
  const calls = [];
  return { calls, saveBefore: async () => { backup = true; }, beginTransaction: async () => calls.push('begin'), commit: async () => calls.push('commit'), rollback: async () => calls.push('rollback'),
    query: async (sql, params) => {
      assert.match(sql, /organization_id/);
      if (sql.startsWith('SELECT')) { assert.deepEqual(params, ['global','production',featureKey]); return [rows]; }
      assert.ok(backup, 'Backup precedes every mutation'); calls.push(sql);
      if (sql.startsWith('INSERT INTO tenant_feature_flags')) { assert.equal(params[1], 'global'); assert.equal(params[2], 'production'); assert.equal(params[3], featureKey); rows = [{ id: params[0], is_enabled: params[4] }]; }
      if (sql.includes('security_audit_logs') && auditFails) throw Error('AUDIT_FAILED');
      return [{ affectedRows: 1 }];
    }
  };
}
test('dry run cannot mutate flags and only addresses the production presentation switch', async () => {
  const db=fixture(); const result=await setRollout(db,options);
  assert.equal(result.mode,'PLAN'); assert.deepEqual(db.calls,[]);
});
test('activation saves rollback evidence and audit in one transaction, preserving tenant overrides', async () => {
  const db=fixture(); const result=await setRollout(db,{...options,apply:true,saveBefore:db.saveBefore});
  assert.equal(result.enabled,true); assert.equal(result.tenantOverridesPreserved,true); assert.equal(db.calls[0],'begin'); assert.equal(db.calls.at(-1),'commit');
  assert.ok(!db.calls.some(sql=>typeof sql==='string'&&sql.includes('cell_groups.offerings')));
});
test('audit failure rolls back rather than accepting an unaudited activation', async () => {
  const db=fixture(true); await assert.rejects(setRollout(db,{...options,apply:true,saveBefore:db.saveBefore}),/AUDIT_FAILED/);
  assert.equal(db.calls.at(-1),'rollback'); assert.ok(!db.calls.includes('commit'));
});
