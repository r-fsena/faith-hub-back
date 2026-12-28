process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const { loadEventSplitPaymentAdapter, quoteEventPixGatewayCost } = require('../src/services/eventSplitPayments.ts');
const { EventAsaasFailure } = require('../src/services/eventAsaasClient.ts');

const receiver = { id: 'recipient-a', organization_id: 'org-a', account_id: 'acct-a', provider: 'ASAAS', ownership_type: 'TENANT_SPLIT', enabled: 1 };
const runtime = { purpose: 'EVENT_RECIPIENT_ISSUER', organization_id: 'org-a', recipient_id: 'recipient-a', account_id: 'acct-a', wallet_id: 'wallet-a', parent_account_id: 'platform-a', app_environment: 'development', environment: 'sandbox', api_key: 'synthetic-issuer-key', webhook_secret: 'synthetic-issuer-hook', charges_eligible: true, campus_id: 'campus-a' };
const platform = { purpose: 'EVENT_COMMERCE_GATEWAY', enabled: true, app_environment: 'development', environment: 'sandbox', account_id: 'platform-a', wallet_id: 'platform-wallet', split_enabled: true, webhook_secret: 'synthetic-root-hook' };
const order = { id: 'order-a', organization_id: 'org-a', total_cents: 10000, buyer_name: 'Comprador de teste', buyer_email: 'buyer@example.test', buyer_cpf: '12345678909', expires_at: '2026-12-26T12:15:00.000Z' };
const fees = pix => ({ payment: { pix } });

async function fixture(options = {}) {
  let now = Date.parse('2026-12-26T12:00:00Z'), serial = Promise.resolve();
  let row = { organization_id: 'org-a', environment: 'development', order_id: 'order-a', campus_id: 'campus-a', recipient_id: 'recipient-a', issuer_account_id: 'acct-a', issuer_wallet_id: 'wallet-a', platform_wallet_id: 'platform-wallet', gross_cents: 10000, platform_fee_cents: 500, organizer_due_cents: 9500, state: 'INTENT', financial_status: 'PENDING', payment_id: null, customer_id: null, quoted_gateway_cents: null, platform_split_cents: null, ...options.row };
  const state = { requests: [], writes: [], audits: [], reads: [], charge: null, customer: null, extraPayments: [], failAudit: false };
  const read = async (sql, params) => {
    assert.ok(sql.includes('organization_id = ?') && sql.includes('environment = ?')); assert.equal(params[0], 'org-a'); assert.equal(params[1], 'development'); state.reads.push({ sql, params });
    return { rows: params[4] === row.order_id ? [structuredClone(row)] : [] };
  };
  const connection = async () => {
    let draft, release;
    return { async beginTransaction() { const previous = serial; serial = new Promise(resolve => { release = resolve; }); await previous; draft = structuredClone(row); },
      async commit() { row = draft; release(); }, async rollback() { release(); }, release() {},
      async query(sql, params) {
        assert.equal((sql.match(/\?/g) || []).length, params.length);
        if (sql.startsWith('SELECT')) return [[structuredClone(draft)]];
        if (sql.includes('security_audit_logs')) { state.audits.push(JSON.parse(params[1])); return [{ affectedRows: 1 }]; }
        assert.ok(sql.includes('organization_id = ?') && sql.includes('environment = ?'));
        const keys = sql.match(/SET (.*),updated_at=UTC_TIMESTAMP/)[1].split(',').map(value => value.split('=')[0]);
        for (let i = 0; i < keys.length; i++) draft[keys[i]] = params[i];
        state.writes.push({ sql, params }); return [{ affectedRows: 1 }];
      },
    };
  };
  const request = async (method, route, body) => {
    state.requests.push({ method, route, body });
    if (options.request) { const result = await options.request(method, route, body, state); if (result !== undefined) return result; }
    if (method === 'GET' && route === '/myAccount/fees/') return options.fees || fees({ fixedFeeValue: 2, percentageFee: null });
    if (method === 'GET' && route.startsWith('/customers?')) return { data: state.customer ? [state.customer] : [], hasMore: false };
    if (method === 'POST' && route === '/customers') { state.customer = { id: 'cus-a', ...body }; return structuredClone(state.customer); }
    if (method === 'POST' && route === '/payments') {
      state.charge = { id: 'pay-a', billingType: 'PIX', value: body.value, netValue: body.value - (options.actualDeduction ?? 2), status: options.initialStatus || 'PENDING', externalReference: body.externalReference,
        split: (body.split || []).map((split, index) => ({ id: 'split-' + index, ...split, percentualValue: null, totalValue: split.fixedValue, status: 'PENDING' })), deleted: false };
      if (options.paymentTimeout) throw new EventAsaasFailure('SYNTHETIC_TIMEOUT', true);
      return structuredClone(state.charge);
    }
    if (method === 'GET' && route.startsWith('/payments?')) return { data: [state.charge, ...state.extraPayments].filter(Boolean), hasMore: false };
    if (method === 'GET' && route === '/payments/pay-a') { if (!state.charge) throw new EventAsaasFailure('EVENT_GATEWAY_HTTP_404', false, 404); return structuredClone(state.charge); }
    if (method === 'GET' && route === '/payments/pay-a/pixQrCode') return { payload: '000201-SYNTHETIC-PIX-PAYLOAD', encodedImage: 'AA==', expirationDate: '2027-12-26' };
    if (method === 'DELETE' && route === '/payments/pay-a') { state.charge.deleted = true; return { id: 'pay-a', deleted: true }; }
    throw Error('Unexpected gateway request: ' + method + ' ' + route);
  };
  const adapter = await loadEventSplitPaymentAdapter({ ...receiver, ...options.receiver }, { read, connection, runtime: async () => ({ ...runtime, ...options.runtime }), platform: async () => ({ ...platform, ...options.platform }), client: () => ({ request }), environment: () => 'development', now: () => now,
    audit: async entry => { if (state.failAudit) throw Error('PRIVATE AUDIT FAILURE'); await entry.executor('INSERT INTO security_audit_logs(organization_id,details) VALUES(?,?)', [entry.organizationId, JSON.stringify(entry.details)]); },
  });
  return { adapter, state, row: () => row, advance: ms => { now += ms; } };
}

test('Pix tariff quote covers fixed, promotional, quota and percentage limits without guessing mixed models', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  assert.equal(quoteEventPixGatewayCost(fees({ fixedFeeValue: 2 }), 10000, now), 200);
  assert.equal(quoteEventPixGatewayCost(fees({ fixedFeeValue: 2, fixedFeeValueWithDiscount: 1, discountExpiration: '2027-01-01T00:00:00Z' }), 10000, now), 100);
  assert.equal(quoteEventPixGatewayCost(fees({ fixedFeeValue: 2, fixedFeeValueWithDiscount: 1, discountExpiration: '2026-01-01T00:00:00Z' }), 10000, now), 200);
  assert.equal(quoteEventPixGatewayCost(fees({ fixedFeeValue: 2, monthlyCreditsWithoutFee: 30, creditsReceivedOfCurrentMonth: 10 }), 10000, now), 0);
  assert.equal(quoteEventPixGatewayCost(fees({ percentageFee: .99, minimumFeeValue: .29, maximumFeeValue: 1.99 }), 100, now), 29);
  assert.equal(quoteEventPixGatewayCost(fees({ percentageFee: .99, minimumFeeValue: .29, maximumFeeValue: 1.99 }), 100000, now), 199);
  assert.throws(() => quoteEventPixGatewayCost(fees({ fixedFeeValue: 2, percentageFee: .99 }), 10000, now), error => error.code === 'PIX_TARIFF_MODEL_REQUIRES_REVIEW');
  assert.throws(() => quoteEventPixGatewayCost(fees({ fixedFeeValueWithDiscount: 1 }), 10000, now));
  assert.throws(() => quoteEventPixGatewayCost({}, 10000, now));
  assert.throws(() => quoteEventPixGatewayCost(fees({ fixedFeeValue: '2.00' }), 10000, now), error => !error.uncertain);
});

test('charge is created with gross-policy-preserving fixed split and verified before QR exposure', async () => {
  const f = await fixture(); const payment = await f.adapter.createPix(order);
  assert.equal(payment.kind, 'CHARGE_PIX'); assert.equal(payment.gateway_qr_id, 'pay-a'); assert.equal(payment.gateway_cost_cents, 200); assert.equal(payment.net_value_cents, 9800); assert.equal(payment.financial_review, false);
  assert.equal(payment.expires_at, order.expires_at); assert.ok(payment.pix_copy_paste);
  const customer = f.state.requests.find(call => call.method === 'POST' && call.route === '/customers'); assert.equal(customer.body.notificationDisabled, true);
  const charge = f.state.requests.find(call => call.method === 'POST' && call.route === '/payments');
  assert.equal(charge.body.split[0].fixedValue, 3); assert.equal(charge.body.split[0].walletId, 'platform-wallet'); assert.equal(charge.body.value, 100);
  assert.deepEqual(charge.body.interest, { value: 0 }); assert.deepEqual(charge.body.fine, { value: 0, type: 'FIXED' });
  assert.equal(charge.body.dueDate, '2026-12-26'); assert.equal('expirationSeconds' in charge.body, false); assert.equal('minutesToExpire' in charge.body, false);
  assert.equal(f.row().platform_split_cents, 300); assert.equal(f.row().state, 'READY');
  assert.equal(f.adapter.verifyWebhook('synthetic-issuer-hook'), true); assert.equal(f.adapter.verifyWebhook('synthetic-root-hook'), false);
  assert.ok(f.state.requests.findIndex(call => call.route === '/payments/pay-a') < f.state.requests.findIndex(call => call.route.endsWith('/pixQrCode')));
});

test('invalid CPF or insufficient commercial commission creates no customer or charge', async () => {
  const invalid = await fixture(); await assert.rejects(invalid.adapter.createPix({ ...order, buyer_cpf: '11111111111' }), error => error.code === 'BUYER_CPF_REQUIRED' && !error.uncertain);
  assert.equal(invalid.state.requests.length, 0);
  const low = await fixture({ row: { platform_fee_cents: 100, organizer_due_cents: 9900 } });
  await assert.rejects(low.adapter.createPix(order), error => error.code === 'SPLIT_INSUFFICIENT_COMMISSION' && !error.uncertain);
  assert.equal(low.state.requests.filter(call => call.method === 'POST').length, 0);
});

test('issuer and environment mismatches fail before gateway access; disabling new sales preserves reads', async () => {
  await assert.rejects(fixture({ runtime: { account_id: 'acct-b' } }), error => error.code === 'SPLIT_ISSUER_SCOPE_INVALID');
  await assert.rejects(fixture({ runtime: { environment: 'production' } }), error => error.code === 'SPLIT_ISSUER_SCOPE_INVALID');
  const f = await fixture({ platform: { split_enabled: false } });
  await assert.rejects(f.adapter.createPix(order), error => error.code === 'SPLIT_NEW_CHARGES_DISABLED' && !error.uncertain);
  assert.equal(f.state.requests.length, 0);
});

test('concurrent setup cannot create two charges or poison the winning intent', async () => {
  const f = await fixture(); const results = await Promise.allSettled([f.adapter.createPix(order), f.adapter.createPix(order)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.state.requests.filter(call => call.method === 'POST' && call.route === '/payments').length, 1);
  assert.equal(f.row().state, 'READY');
});

test('a charge timeout is held and recovered by reference without another POST', async () => {
  const f = await fixture({ paymentTimeout: true });
  await assert.rejects(f.adapter.createPix(order), error => error.uncertain);
  assert.equal(f.row().state, 'UNKNOWN'); assert.equal(f.row().payment_id, null);
  await assert.rejects(f.adapter.createPix(order), error => error.code === 'SPLIT_SETUP_ALREADY_STARTED' && error.uncertain);
  const recovered = await f.adapter.findOrder(order); assert.equal(recovered.id, 'pay-a'); assert.ok(recovered.pix_copy_paste);
  assert.equal(f.state.requests.filter(call => call.method === 'POST' && call.route === '/payments').length, 1);
  assert.equal(f.row().payment_id, null); // Recovery leaves identity/finance persistence to the order-locked core.
});

test('customer timeout cannot silently create another customer or proceed to a charge', async () => {
  const f = await fixture({ request: async (method, route) => { if (method === 'POST' && route === '/customers') throw new EventAsaasFailure('CUSTOMER_TIMEOUT', true); } });
  await assert.rejects(f.adapter.createPix(order), error => error.uncertain);
  await assert.rejects(f.adapter.createPix(order), error => error.uncertain);
  assert.equal(f.row().state, 'UNKNOWN'); assert.equal(f.state.requests.filter(call => call.method === 'POST' && call.route === '/customers').length, 1);
  assert.equal(f.state.requests.filter(call => call.method === 'POST' && call.route === '/payments').length, 0);
});

test('tariff change cancels an unpaid charge with confirmation before returning a known failure', async () => {
  const f = await fixture({ actualDeduction: 3 });
  await assert.rejects(f.adapter.createPix(order), error => error.code === 'SPLIT_COST_DIVERGENCE_CANCELLED' && !error.uncertain);
  assert.equal(f.state.charge.deleted, true); assert.equal(f.state.requests.filter(call => call.route.endsWith('/pixQrCode')).length, 0);
  const deletion = f.state.requests.findIndex(call => call.method === 'DELETE'); assert.ok(deletion > 0);
  assert.equal(f.state.requests[deletion + 1].method, 'GET');
});

test('a paid race during cost divergence is retained for reconciliation without deletion or QR', async () => {
  const f = await fixture({ actualDeduction: 3, initialStatus: 'RECEIVED' });
  await assert.rejects(f.adapter.createPix(order), error => error.code === 'SPLIT_COST_DIVERGENCE_REVIEW' && error.uncertain);
  assert.equal(f.state.requests.some(call => call.method === 'DELETE'), false);
  assert.equal(f.row().state, 'UNKNOWN'); const payment = await f.adapter.findOrder(order);
  assert.equal(payment.status, 'RECEIVED'); assert.equal(payment.financial_review, true); assert.equal(payment.pix_copy_paste, undefined);
});

test('only a confirmed deleted/unpaid charge can release a cancellation', async () => {
  const f = await fixture(); await f.adapter.createPix(order);
  f.state.charge.status = 'RECEIVED'; await assert.rejects(f.adapter.cancel('pay-a'), error => error.uncertain);
  f.state.charge.status = 'PENDING'; await f.adapter.cancel('pay-a'); assert.equal(f.row().state, 'CANCELLED');
  const closed = await f.adapter.findOrder(order); assert.equal(closed.deleted, true); assert.equal(closed.financial_review, false); assert.equal(f.row().financial_status, 'CANCELLED');
  const broken = await fixture({ request: async (method, route) => { if (method === 'DELETE') return { deleted: false }; } });
  await broken.adapter.createPix(order); await assert.rejects(broken.adapter.cancel('pay-a'), error => error.uncertain);
});

test('lookup duplicates, foreign references and malformed lists require reconciliation without mutations', async () => {
  const f = await fixture({ paymentTimeout: true }); await assert.rejects(f.adapter.createPix(order));
  f.state.extraPayments.push({ ...f.state.charge, id: 'pay-b' });
  await assert.rejects(f.adapter.findOrder(order), error => error.code === 'DUPLICATE_SPLIT_PAYMENTS');
  const foreign = await fixture(); await foreign.adapter.createPix(order); foreign.state.charge.externalReference = 'faithhub:event:org-b:order-a';
  await assert.rejects(foreign.adapter.inspect('pay-a'), error => error.code === 'SPLIT_PAYMENT_CORRELATION_FAILED');
  const malformed = await fixture({ request: async (method, route) => { if (route.startsWith('/customers?')) return {}; } });
  await assert.rejects(malformed.adapter.createPix(order)); assert.equal(malformed.state.requests.some(call => call.method === 'POST'), false);
});

test('local reservation expiry hides QR while keeping the pending charge for confirmed cancellation', async () => {
  const f = await fixture(); await f.adapter.createPix(order); const count = f.state.requests.filter(call => call.route.endsWith('/pixQrCode')).length;
  f.advance(16 * 60000); const pending = await f.adapter.findOrder(order);
  assert.equal(pending.status, 'PENDING'); assert.equal(pending.pix_copy_paste, undefined);
  assert.equal(f.state.requests.filter(call => call.route.endsWith('/pixQrCode')).length, count);
  assert.equal(f.state.charge.deleted, false); await f.adapter.cancel('pay-a'); assert.equal(f.state.charge.deleted, true);
});

test('split holds and unexpected distributions never masquerade as a financially complete result', async () => {
  const f = await fixture(); await f.adapter.createPix(order); f.state.charge.status = 'RECEIVED';
  f.state.charge.split[0].status = 'BLOCKED_BY_VALUE_DIVERGENCE'; f.state.charge.escrow = { status: 'ACTIVE' };
  const blocked = await f.adapter.inspect('pay-a'); assert.equal(blocked.financial_review, true); assert.equal(blocked.escrow_held, true);
  f.state.charge.split[0].status = 'DONE'; f.state.charge.split[0].walletId = 'wrong-wallet';
  assert.equal((await f.adapter.inspect('pay-a')).financial_review, true);
});

test('recovery is observational even for delayed receipt, refund, cancellation and hold responses', async () => {
  const f = await fixture(); await f.adapter.createPix(order);
  Object.assign(f.row(), { state: 'READY', financial_status: 'REFUNDED', gateway_cost_cents: 175 });
  const before = structuredClone(f.row()), writeCount = f.state.writes.length, auditCount = f.state.audits.length;
  for (const status of ['PENDING', 'RECEIVED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS', 'REFUNDED']) {
    f.state.charge.status = status; await f.adapter.findOrder(order);
  }
  f.state.charge.status = 'PENDING'; f.state.charge.deleted = true; await f.adapter.findOrder(order);
  f.state.charge.deleted = false; f.state.charge.netValue = 97; await f.adapter.findOrder(order);
  assert.deepEqual(f.row(), before); assert.equal(f.state.writes.length, writeCount); assert.equal(f.state.audits.length, auditCount);
});

test('a reference-matching malformed candidate cannot poison the persisted payment identity', async () => {
  const f = await fixture({ paymentTimeout: true }); await assert.rejects(f.adapter.createPix(order));
  const before = structuredClone(f.row()), writes = f.state.writes.length;
  f.state.charge.value = 99;
  await assert.rejects(f.adapter.findOrder(order), error => error.code === 'SPLIT_PAYMENT_CORRELATION_FAILED');
  assert.deepEqual(f.row(), before); assert.equal(f.state.writes.length, writes);
});

test('late setup and QR failures cannot regress a receipt or refund already applied by the core', async () => {
  for (const financial_status of ['RECEIVED', 'REFUNDED', 'REFUND_PENDING', 'CANCELLED', 'HELD']) {
    let f;
    f = await fixture({ request: async (method, route) => {
      if (route.endsWith('/pixQrCode')) {
        Object.assign(f.row(), { state: 'READY', financial_status, gateway_cost_cents: 175 });
        throw new EventAsaasFailure('SYNTHETIC_QR_TIMEOUT', true);
      }
    } });
    await assert.rejects(f.adapter.createPix(order), error => error.uncertain);
    assert.equal(f.row().state, 'READY'); assert.equal(f.row().financial_status, financial_status); assert.equal(f.row().gateway_cost_cents, 175);
  }
});

test('a delayed cancellation cannot overwrite a concurrent receipt or refund', async () => {
  for (const financial_status of ['RECEIVED', 'REFUNDED']) {
    let f;
    f = await fixture({ request: async (method, route, body, state) => {
      if (method === 'DELETE') {
        state.charge.deleted = true;
        Object.assign(f.row(), { state: 'READY', financial_status, gateway_cost_cents: 175 });
        return { id: 'pay-a', deleted: true };
      }
    } });
    await f.adapter.createPix(order); await f.adapter.cancel('pay-a');
    assert.equal(f.row().state, 'READY'); assert.equal(f.row().financial_status, financial_status); assert.equal(f.row().gateway_cost_cents, 175);
  }
});

test('no split refund is issued in the pre-refund scope', async () => {
  const f = await fixture(); await assert.rejects(f.adapter.refund('pay-a', 100, 'reference'), error => error.code === 'SPLIT_REFUND_REQUIRES_REVIEW' && !error.uncertain);
  assert.equal(f.state.requests.length, 0);
});
