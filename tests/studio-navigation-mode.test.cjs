const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { featureKey, planNavigationMode, applyNavigationMode, restoreNavigationMode, cliOptions } = require('../scripts/set-studio-navigation-mode.cjs');

const scope = { organizationId: 'org-demo', campusId: null, environment: 'production' };
const authority = { releaseId: 'FH-NAV-20261215-001', authorizationReference: 'Owner approved the reviewed Studio configuration and recovery scope.' };
const clone = value => structuredClone(value);
const row = (overrides = {}) => ({ id: 'flag-original', organization_id: 'global', campus_id: null, environment: 'production', feature_key: featureKey, is_enabled: 1, config_payload: null, category: 'Studio', description: 'Original description', updated_by: 'original-operator', created_at: '2026-12-14 12:00:00.000000', updated_at: '2026-12-14 12:00:00.000000', ...overrides });

function fixture(initial, { auditFails = false, failCommit = false, lock = true } = {}) {
  let state = clone(initial), original, backedUp = false, sequence = 0;
  const calls = [], evidence = [];
  let utcSession = false;
  return {
    calls, evidence, rows: () => clone(state),
    saveBefore: async record => { evidence.push(clone(record)); backedUp = true; calls.push('backup'); },
    saveReceipt: async record => { evidence.push(clone(record)); calls.push('receipt'); },
    beginTransaction: async () => { original = clone(state); calls.push('begin'); },
    commit: async () => { if (failCommit) throw Error('COMMIT_FAILED'); calls.push('commit'); backedUp = false; },
    rollback: async () => { state = original; calls.push('rollback'); backedUp = false; },
    query: async (sql, params) => {
      if (sql === "SET SESSION time_zone = '+00:00'") { utcSession = true; return [{}]; }
      if (sql.includes('GET_LOCK')) return [[{ acquired: lock ? 1 : 0 }]];
      if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
      assert.match(sql, /organization_id/, 'Every flag/audit query explicitly addresses an organization');
      if (sql.startsWith('SELECT')) {
        assert.ok(utcSession, 'Timestamp reads use an explicit UTC session');
        assert.match(sql, /DATE_FORMAT\(created_at,'%Y-%m-%d %H:%i:%s\.%f'\) AS created_at/);
        assert.match(sql, /DATE_FORMAT\(updated_at,'%Y-%m-%d %H:%i:%s\.%f'\) AS updated_at/);
        assert.equal(params[0], 'global'); assert.equal(params[2], 'all'); assert.equal(params[5], featureKey);
        const filtered = state.filter(item => [params[0], params[1]].includes(item.organization_id) && [params[2], params[3]].includes(item.environment) && (!item.campus_id || item.campus_id === params[4]) && item.feature_key === featureKey);
        filtered.sort((a, b) => Number(a.organization_id !== 'global') - Number(b.organization_id !== 'global') || Number(!!a.campus_id) - Number(!!b.campus_id) || Number(a.environment !== 'all') - Number(b.environment !== 'all') || String(a.updated_at).localeCompare(String(b.updated_at)) || a.id.localeCompare(b.id));
        return [clone(filtered)];
      }
      assert.ok(backedUp, 'Private backup exists before every write');
      calls.push(sql);
      if (sql.startsWith('INSERT INTO security_audit_logs')) { if (auditFails) throw Error('AUDIT_FAILED'); return [{ affectedRows: 1 }]; }
      if (sql.startsWith('INSERT INTO tenant_feature_flags')) {
        state.push(row({ id: params[0], organization_id: params[1], campus_id: params[2], environment: params[3], feature_key: params[4], is_enabled: params[5], config_payload: JSON.parse(params[6]), description: params[7], updated_by: params[8], created_at: '2026-12-15 12:00:00.000000', updated_at: '2026-12-15 12:00:00.000000' }));
        return [{ affectedRows: 1 }];
      }
      const restore = sql.includes('SET is_enabled');
      const offset = sql.startsWith('DELETE') ? 0 : restore ? 7 : 2;
      const [org, campus, env, key, id] = params.slice(offset);
      assert.match(sql, /organization_id = \? AND campus_id <=> \? AND environment = \? AND feature_key = \? AND id = \?/);
      const index = state.findIndex(item => item.organization_id === org && item.campus_id === campus && item.environment === env && item.feature_key === key && item.id === id);
      if (index === -1) return [{ affectedRows: 0 }];
      if (sql.startsWith('DELETE')) state.splice(index, 1);
      else if (restore) { assert.equal(typeof params[5], 'string'); assert.equal(typeof params[6], 'string'); Object.assign(state[index], { is_enabled: params[0], config_payload: params[1] === null ? null : JSON.parse(params[1]), category: params[2], description: params[3], updated_by: params[4], created_at: params[5], updated_at: params[6] }); }
      else Object.assign(state[index], { config_payload: JSON.parse(params[0]), updated_by: params[1], updated_at: `2026-12-15 12:00:${String(++sequence).padStart(2, '0')}.000000` });
      return [{ affectedRows: 1 }];
    },
  };
}
async function apply(db, selectedScope = scope, mode = 'flyout') {
  const plan = await planNavigationMode(db, { scope: selectedScope, mode });
  return applyNavigationMode(db, { ...authority, scope: selectedScope, mode, expectedHash: plan.expectedHash, saveBefore: db.saveBefore, saveReceipt: db.saveReceipt });
}

test('dry-run has no mutations, merges effective configuration and preserves enabled state on a new override', async () => {
  const db = fixture([row({ config_payload: { other_setting: { retained: true }, navigation_mode: 'sidebar' } })]);
  const plan = await planNavigationMode(db, { scope, mode: 'flyout' });
  assert.equal(plan.operation, 'PLAN'); assert.deepEqual(db.calls, []);
  assert.equal(plan.isEnabled, true);
  assert.deepEqual(plan.configPayload, { other_setting: { retained: true }, navigation_mode: 'flyout' });
  const applied = await apply(db);
  assert.deepEqual(applied.receipt.before, []);
  assert.equal(db.rows().length, 2);
  assert.equal(db.rows()[1].is_enabled, 1);
  assert.deepEqual(db.rows()[1].config_payload, plan.configPayload);
  assert.ok(db.calls.indexOf('backup') < db.calls.findIndex(sql => sql.startsWith('INSERT INTO tenant_feature_flags')));
  assert.ok(db.calls.indexOf('receipt') < db.calls.indexOf('commit'));
});

test('updating an existing scope changes only configuration and update metadata; unrelated rows remain untouched', async () => {
  const existing = row({ organization_id: scope.organizationId, is_enabled: 0, config_payload: { preserved: 'value' } });
  const unrelated = row({ id: 'unrelated', organization_id: 'org-other', feature_key: 'cell_groups.offerings', is_enabled: 0 });
  const db = fixture([row(), existing, unrelated]);
  await apply(db);
  assert.equal(db.rows()[1].is_enabled, 0, 'Configuring a disabled flag never enables it');
  assert.deepEqual(db.rows()[1].config_payload, { preserved: 'value', navigation_mode: 'flyout' });
  assert.deepEqual(db.rows()[2], unrelated);
  for (const field of ['id', 'organization_id', 'campus_id', 'environment', 'feature_key', 'category', 'description', 'created_at']) assert.equal(db.rows()[1][field], existing[field]);
});

test('tenant and campus negatives remain authoritative and environments/other campuses cannot contaminate the plan', async () => {
  const db = fixture([
    row({ id: 'default', environment: 'all', is_enabled: 0 }), row(),
    row({ id: 'tenant-negative', organization_id: scope.organizationId, is_enabled: 0, config_payload: { tenant: true } }),
    row({ id: 'campus-negative', organization_id: scope.organizationId, campus_id: 'campus-a', is_enabled: 0, config_payload: { campus: true } }),
    row({ id: 'foreign-campus', organization_id: scope.organizationId, campus_id: 'campus-b', is_enabled: 1 }),
    row({ id: 'foreign-environment', organization_id: scope.organizationId, environment: 'staging', is_enabled: 1 }),
  ]);
  const campusScope = { ...scope, campusId: 'campus-a' };
  const plan = await planNavigationMode(db, { scope: campusScope, mode: 'flyout' });
  assert.equal(plan.isEnabled, false); assert.deepEqual(plan.configPayload, { campus: true, navigation_mode: 'flyout' });
  await apply(db, campusScope);
  assert.equal(db.rows().find(item => item.id === 'campus-negative').is_enabled, 0);
  assert.equal((await planNavigationMode(db, { scope: { ...scope, campusId: 'campus-new' }, mode: 'flyout' })).isEnabled, false);
  assert.equal((await planNavigationMode(db, { scope: { ...scope, organizationId: 'org-unmodified', environment: 'development' }, mode: 'flyout' })).isEnabled, false);
});

test('exact recovery restores original configuration, metadata and absent-row state', async () => {
  for (const existing of [false, true]) {
    const initial = [row({ config_payload: { original: true } }), ...(existing ? [row({ organization_id: scope.organizationId, config_payload: null, is_enabled: 0 })] : [])];
    const db = fixture(initial), applied = await apply(db);
    const plan = await restoreNavigationMode(db, { receipt: applied.receipt });
    const restored = await restoreNavigationMode(db, { ...authority, releaseId: 'FH-NAV-20261215-002', receipt: applied.receipt, apply: true, expectedHash: plan.expectedHash, saveBefore: db.saveBefore, saveReceipt: db.saveReceipt });
    assert.equal(restored.operation, 'RESTORED'); assert.deepEqual(db.rows(), initial);
    assert.ok(db.calls.some(sql => sql.includes('RESTORE') || sql.includes('security_audit_logs')));
  }
});

test('a concurrent administrator change invalidates apply and recovery without overwriting the new decision', async () => {
  const db = fixture([row()]);
  const oldPlan = await planNavigationMode(db, { scope: { ...scope, organizationId: 'global' }, mode: 'flyout' });
  await apply(db, { ...scope, organizationId: 'global' }, 'sidebar');
  await assert.rejects(applyNavigationMode(db, { ...authority, scope: oldPlan.scope, mode: 'flyout', expectedHash: oldPlan.expectedHash, saveBefore: db.saveBefore, saveReceipt: db.saveReceipt }), /NAVIGATION_STATE_CHANGED/);
  const original = await apply(db);
  await apply(db, scope, 'sidebar');
  await assert.rejects(restoreNavigationMode(db, { receipt: original.receipt }), /NAVIGATION_RECOVERY_CONFLICT/);
  await assert.rejects(restoreNavigationMode(db, { ...authority, receipt: original.receipt, apply: true, expectedHash: original.receipt.afterHash, saveBefore: db.saveBefore, saveReceipt: db.saveReceipt }), /NAVIGATION_RECOVERY_CONFLICT/);
  assert.equal(db.rows().find(item => item.organization_id === scope.organizationId).config_payload.navigation_mode, 'sidebar');
});

test('malformed configuration and ambiguous duplicate scopes abort instead of destroying existing settings', async () => {
  for (const value of ['not-json', '[]', '42', 'null', '"text"', []]) {
    const db = fixture([row({ config_payload: value })]);
    await assert.rejects(planNavigationMode(db, { scope, mode: 'flyout' }), /INVALID_EXISTING_CONFIGURATION/);
    assert.deepEqual(db.calls, []);
  }
  const db = fixture([row(), row({ id: 'duplicate' })]);
  await assert.rejects(planNavigationMode(db, { scope, mode: 'flyout' }), /DUPLICATE_FLAG_SCOPE/);
});

test('missing backups, stale hashes, lock failure, audit failure and evidence failure never commit', async () => {
  const db = fixture([row()]);
  await assert.rejects(applyNavigationMode(db, { ...authority, scope, mode: 'flyout', expectedHash: 'a'.repeat(64) }), /PRIVATE_EVIDENCE_REQUIRED/);
  for (const failure of ['backup', 'receipt', 'audit', 'lock', 'commit']) {
    const source = [row()], conn = fixture(source, { auditFails: failure === 'audit', lock: failure !== 'lock', failCommit: failure === 'commit' });
    const plan = await planNavigationMode(conn, { scope, mode: 'flyout' });
    const fail = async () => { throw Error('EVIDENCE_FAILED'); };
    await assert.rejects(applyNavigationMode(conn, { ...authority, scope, mode: 'flyout', expectedHash: plan.expectedHash, saveBefore: failure === 'backup' ? fail : conn.saveBefore, saveReceipt: failure === 'receipt' ? fail : conn.saveReceipt }));
    assert.deepEqual(conn.rows(), source); assert.ok(!conn.calls.includes('commit'));
  }
});

test('receipt tampering, implicit scopes and invalid command arguments are rejected before writes', async () => {
  const db = fixture([row()]);
  for (const invalid of [{ ...scope, campusId: undefined }, { organizationId: scope.organizationId, environment: 'production' }, { ...scope, environment: 'prod' }, { ...scope, organizationId: 'global', campusId: 'campus-a' }]) await assert.rejects(planNavigationMode(db, { scope: invalid, mode: 'flyout' }), /EXPLICIT_VALID_SCOPE_REQUIRED/);
  await assert.rejects(planNavigationMode(db, { scope, mode: 'invalid' }), /VALID_NAVIGATION_MODE_REQUIRED/);
  const applied = await apply(db), receipt = clone(applied.receipt);
  receipt.before.push(row({ organization_id: scope.organizationId, is_enabled: 1 }));
  await assert.rejects(restoreNavigationMode(db, { receipt }), /INVALID_NAVIGATION_RECEIPT/);
  assert.throws(() => cliOptions(['--apply', '--apply']), /INVALID_OR_DUPLICATE_ARGUMENT/);
  assert.throws(() => cliOptions(['--organization-id']), /ARGUMENT_VALUE_REQUIRED/);
  assert.throws(() => cliOptions(['--unexpected']), /INVALID_OR_DUPLICATE_ARGUMENT/);
  assert.deepEqual(cliOptions(['--campus-id', 'none', '--apply']), { '--campus-id': 'none', '--apply': true });
});

test('CAS hashes are portable across host timezones; driver Date objects are rejected instead of localized', async () => {
  const script = `
    const {planNavigationMode} = require(${JSON.stringify(require.resolve('../scripts/set-studio-navigation-mode.cjs'))});
    const db = {query: async sql => sql.startsWith('SET SESSION') ? [{}] : [[${JSON.stringify(row())}]]};
    planNavigationMode(db, {scope:${JSON.stringify(scope)},mode:'flyout'})
      .then(plan=>process.stdout.write(plan.expectedHash)).catch(error=>{console.error(error);process.exitCode=1});
  `;
  const hashes = ['UTC', 'America/Sao_Paulo', 'Pacific/Auckland'].map(TZ => {
    const result = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  });
  assert.match(hashes[0], /^[a-f0-9]{64}$/);
  assert.ok(hashes.every(value => value === hashes[0]));
  for (const created_at of [new Date('2026-12-14T12:00:00Z'), '2026-12-14T12:00:00.000Z']) {
    await assert.rejects(planNavigationMode(fixture([row({ created_at })]), { scope, mode: 'flyout' }), /UNSTABLE_TIMESTAMP_VALUE/);
  }
});
