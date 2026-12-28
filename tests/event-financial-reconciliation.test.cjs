process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, f);
const { createEventFinancialReconciliation, safeEventWebhookToken } = require('../src/services/eventFinancialReconciliation.ts');
const token = 't'.repeat(40);
const notice = { id: 'evt-one', event: 'PAYMENT_RECEIVED', account: { id: 'issuer-a' }, payment: { id: 'pay-one', externalReference: 'faithhub:event:org-a:order-a' } };
const source = { organization_id: 'org-a', environment: 'development', receiver_id: 'recipient-a', issuer_account_id: 'issuer-a', campus_id: 'campus-a' };
const entry = { ...source, id: 'inbox-a', provider_event_id: 'evt-one', event_type: 'PAYMENT_RECEIVED', payment_id: 'pay-one', order_id: 'order-a', event_digest: 'a'.repeat(64), attempts: 1, status: 'PROCESSING', lease_token: 'lease-one' };
function setup(options = {}) {
  const calls = [], applied = [], accounts = [];
  const order = { id: 'order-a', organization_id: 'org-a', campus_id: 'campus-a', receiver_id: 'recipient-a', issuer_account_id: 'issuer-a', total_cents: 10000, payment_id: 'pay-one', gateway_qr_id: 'pay-one', payment_flow: 'CHARGE_PIX' };
  const payment = { id: 'pay-one', gateway_qr_id: 'pay-one', kind: 'CHARGE_PIX', status: 'RECEIVED', amount_cents: 10000, external_reference: 'faithhub:event:org-a:order-a', paid_at: null };
  const api = createEventFinancialReconciliation({
    environment: () => 'development',
    read: async (sql, params) => {
      assert.match(sql, /organization_id = \?/); assert.equal(params[0], 'org-a'); calls.push({ sql, params });
      if (sql.includes('FROM event_recipient_onboarding')) return { rows: [{ account_id: 'issuer-a', campus_id: 'campus-a' }] };
      if (sql.includes('financial_payment_id')) return { rows: [{ id: 'order-a', campus_id: 'campus-a', payment_id: options.wrongPayment ? 'other-payment' : 'pay-one', financial_payment_id: 'pay-one' }] };
      return { rows: [order] };
    },
    runtime: async (...args) => { assert.deepEqual(args.slice(0, 3), ['org-a', 'recipient-a', 'development']); assert.equal(args[3].expectedAccountId, 'issuer-a'); return { organization_id: 'org-a', account_id: 'issuer-a', webhook_secret: token }; },
    makeInbox: deps => ({ receive: async (recipient, incoming, body) => {
      const trusted = await deps.authenticate(recipient, incoming);
      const authorized = await deps.authorize(trusted, { provider_event_id: body.id, event_type: body.event, payment_id: body.payment.id, order_id: 'order-a', external_reference: body.payment.externalReference, split_id: null, event_digest: 'a'.repeat(64) });
      return authorized ? { accepted: true, stored: true } : { accepted: true, ignored: true };
    } }),
    split: { receiverForOrder: async (org, value) => { assert.equal(org, 'org-a'); assert.equal(value.id, 'order-a'); return { id: 'recipient-a', account_id: 'issuer-a' }; } },
    adapter: async () => ({ inspect: async id => { assert.equal(id, 'pay-one'); options.controller?.abort(); return { ...payment, ...(options.payment || {}) }; } }),
    commerce: { applyAuthoritativePayment: async (...args) => applied.push(args) },
    enqueueAccount: async (...args) => { accounts.push(args); return { accepted: true, stored: true }; },
  });
  return { api, calls, applied, accounts };
}

test('recipient-specific token is required before accepting either account or payment notices', async () => {
  assert.equal(safeEventWebhookToken(token, token), true);
  for (const received of [undefined, '', 'short', token + 'x', 'u'.repeat(40)]) assert.equal(safeEventWebhookToken(received, token), false);
  const f = setup();
  await assert.rejects(f.api.receive('org-a', 'recipient-a', 'wrong', notice), e => e.status === 401);
  await assert.rejects(f.api.receive('org-a', 'recipient-a', token, { ...notice, account: { id: 'foreign-account' } }), e => e.status === 401);
  assert.equal(f.applied.length, 0); assert.equal(f.accounts.length, 0);
});

test('webhook ACK delegates to durable storage and cannot settle from untrusted payload values', async () => {
  const f = setup();
  assert.deepEqual(await f.api.receive('org-a', 'recipient-a', token, { ...notice, payment: { ...notice.payment, value: 999999, status: 'RECEIVED', netValue: 999999 } }), { accepted: true, stored: true });
  assert.equal(f.applied.length, 0);
  assert.ok(f.calls.every(call => call.params.includes('org-a')));
  const foreign = setup({ wrongPayment: true });
  assert.deepEqual(await foreign.api.receive('org-a', 'recipient-a', token, notice), { accepted: true, ignored: true });
});

test('account notifications are stored for synchronization without trusting KYC fields', async () => {
  const f = setup();
  const response = await f.api.receive('org-a', 'recipient-a', token, { id: 'account-event', event: 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED', account: { id: 'issuer-a' }, accountStatus: { general: 'APPROVED' } });
  assert.equal(response.stored, true);
  assert.deepEqual(f.accounts, [[source, 'account-event', 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED']]);
  assert.equal(f.applied.length, 0);
});

test('worker applies only an authoritative payment matching the frozen order', async () => {
  const f = setup();
  assert.deepEqual(await f.api.process(entry), { status: 'PROCESSED' });
  assert.equal(f.applied.length, 1);
  assert.deepEqual(f.applied[0].slice(0, 2), ['org-a', 'order-a']);
  assert.equal(f.applied[0][2].amount_cents, 10000);
  assert.equal(f.applied[0][3].eventId, entry.provider_event_id);
  const bad = setup({ payment: { external_reference: 'faithhub:event:org-b:order-a' } });
  assert.deepEqual(await bad.api.process(entry), { status: 'REVIEW', code: 'PAYMENT_CORRELATION_FAILED' });
  assert.equal(bad.applied.length, 0);
});

test('an expired processor deadline prevents a delayed GET from applying financial changes', async () => {
  const controller = new AbortController(), f = setup({ controller });
  await assert.rejects(f.api.process(entry, controller.signal), e => e.name === 'AbortError');
  assert.equal(f.applied.length, 0);
});

test('financial exceptions are retained for review after a valid payment is applied', async () => {
  const f = setup({ payment: { financial_review: true } });
  assert.deepEqual(await f.api.process(entry), { status: 'REVIEW', code: 'SPLIT_RECONCILIATION_REQUIRED' });
  assert.equal(f.applied.length, 1);
  assert.deepEqual(await f.api.process({ ...entry, environment: 'production' }), { status: 'REVIEW', code: 'EVENT_ENVIRONMENT_MISMATCH' });
});
