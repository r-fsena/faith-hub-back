process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const { createEventSplitCommerce } = require('../src/services/eventSplitCommerceService.ts');
const binding = { environment: 'development', organization_id: 'org-a', campus_id: 'campus-a', event_id: 'event-a', binding_id: 'bind-a', binding_revision: 4, recipient_id: 'recipient-a', selection_hash: 'frozen-selection' };
const runtime = { organization_id: 'org-a', recipient_id: 'recipient-a', account_id: 'acct-a', wallet_id: 'wallet-a', parent_account_id: 'platform-a', charges_eligible: true, registry_revision: 3, onboarding_revision: 7, api_key: 'PRIVATE_ISSUER_KEY' };
const platform = { account_id: 'platform-a', wallet_id: 'platform-wallet', split_enabled: true };
const settlement = { environment: 'development', platform_fee_bps: 500, policy_revision: 2, gross_cents: 10000, platform_fee_cents: 500, church_net_cents: 9500 };
const order = { id: 'order-a', event_id: 'event-a', campus_id: 'campus-a' };

function fixture(overrides = {}) {
  const calls = [], runtimeCalls = [], snapshots = [];
  const service = createEventSplitCommerce({ environment: () => 'development', platform: async () => platform,
    runtime: async (...args) => { runtimeCalls.push(args); return { ...runtime, ...overrides.runtime }; },
    bindings: { resolve: async () => binding, assertCurrent: async (_connection, actual) => assert.deepEqual(actual, binding) },
    read: async (sql, params) => { assert.ok(sql.includes('organization_id = ?') && sql.includes('environment = ?')); calls.push({ sql, params }); return { rows: [{ recipient_id: 'recipient-a', issuer_account_id: 'acct-a' }] }; },
  });
  const connection = { query: async (sql, params) => {
    assert.equal((sql.match(/\?/g) || []).length, params.length); calls.push({ sql, params });
    if (sql.startsWith('SELECT')) return [[{ revision: 3, onboarding_revision: 7, registry_revision: 3, account_id: 'acct-a', state: 'PROVISIONED', registry_status: 'SUBMITTED', status: 'SUBMITTED', ...overrides.stored }]];
    if (sql.startsWith('INSERT INTO event_order_financials')) snapshots.push(JSON.parse(params.at(-1)));
    return [{ affectedRows: 1 }];
  } };
  return { service, connection, calls, runtimeCalls, snapshots };
}

test('financial order snapshot freezes binding, identities and policy without copying credentials', async () => {
  const f = fixture(), receiver = await f.service.prepareReceiver('org-a', { id: 'event-a', campus_id: 'campus-a' });
  await f.service.persistOrder(f.connection, receiver, order, settlement);
  assert.equal(f.snapshots.length, 1); const snapshot = f.snapshots[0];
  assert.equal(snapshot.binding.binding_id, 'bind-a'); assert.equal(snapshot.binding.binding_revision, 4);
  assert.equal(snapshot.issuer_account_id, 'acct-a'); assert.equal(snapshot.platform_wallet_id, 'platform-wallet');
  assert.equal(snapshot.policy_revision, 2); assert.equal(snapshot.organizer_due_cents, 9500);
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE_ISSUER_KEY'), false);
});

test('onboarding revision changed during checkout rejects before any financial snapshot is inserted', async () => {
  const f = fixture({ stored: { onboarding_revision: 8 } }), receiver = await f.service.prepareReceiver('org-a', { id: 'event-a', campus_id: 'campus-a' });
  await assert.rejects(f.service.persistOrder(f.connection, receiver, order, settlement), error => error.code === 'EVENT_RECIPIENT_CHANGED');
  assert.equal(f.snapshots.length, 0);
});

test('existing orders resolve the frozen issuer even when new-charge eligibility is off', async () => {
  const f = fixture({ runtime: { charges_eligible: false } });
  const stored = await f.service.receiverForOrder('org-a', { id: 'order-a', receiver_id: 'recipient-a' });
  assert.equal(stored.id, 'recipient-a'); assert.equal(stored.account_id, 'acct-a');
  assert.deepEqual(f.runtimeCalls[0], ['org-a', 'recipient-a', 'development', { forExistingOrder: true, expectedAccountId: 'acct-a' }]);
});
