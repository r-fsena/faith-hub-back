process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const { createEventPaymentInboxService, recordAuthoritativeEventSplits } = require('../src/services/eventPaymentInboxService.ts');
const { createEventPaymentWorker } = require('../src/functions/eventPaymentWorker.ts');

const source = { organization_id: 'org-a', environment: 'development', receiver_id: 'recipient-a', issuer_account_id: 'acct-a' };
const notification = (overrides = {}) => ({ id: 'evt-a', event: 'PAYMENT_RECEIVED', account: { id: 'acct-a' }, payment: { id: 'pay-a', externalReference: 'faithhub:event:org-a:order-a', customer: 'private-customer', creditCard: { holderName: 'PRIVATE HOLDER' }, bankAccount: { account: 'PRIVATE BANK' } }, ...overrides });
const sqlTime = n => new Date(n).toISOString().slice(0, 23).replace('T', ' ');

function fixture(options = {}) {
  let store = { rows: [], splits: [], audits: [] }, serial = Promise.resolve(), clock = Date.parse('2026-12-26T12:00:00Z'), sequence = 0;
  const observations = { calls: [], authentication: 0, authorization: 0, commits: 0, rollbacks: 0, failAudit: false };
  async function connection() {
    let state, releaseLock;
    return {
      async beginTransaction() {
        const previous = serial; serial = new Promise(resolve => { releaseLock = resolve; }); await previous;
        state = structuredClone(store);
      },
      async commit() { store = state; observations.commits++; releaseLock?.(); releaseLock = null; },
      async rollback() { observations.rollbacks++; releaseLock?.(); releaseLock = null; },
      release() {},
      async query(sql, params = []) {
        assert.ok(state, 'Queries must use the transaction connection');
        assert.equal((sql.match(/\?/g) || []).length, params.length, sql);
        observations.calls.push({ sql, params });
        if (sql.includes('security_audit_logs')) { state.audits.push(JSON.parse(params[1])); return [{ affectedRows: 1 }]; }
        if (sql.startsWith('INSERT IGNORE INTO event_payment_inbox')) {
          const [organization_id, environment, id, receiver_id, issuer_account_id, provider_event_id, order_id, campus_id, payment_id, split_id, event_type, event_digest, next_attempt_at, created_at, updated_at] = params;
          if (state.rows.some(row => row.organization_id === organization_id && row.environment === environment && row.issuer_account_id === issuer_account_id && row.provider_event_id === provider_event_id)) return [{ affectedRows: 0 }];
          state.rows.push({ organization_id, environment, id, receiver_id, issuer_account_id, provider_event_id, order_id, campus_id, payment_id, split_id, event_type, event_digest, next_attempt_at, created_at, updated_at, status: 'READY', attempts: 0, lease_token: null, lease_until: null });
          return [{ affectedRows: 1 }];
        }
        if (sql.startsWith('SELECT id,event_digest,status FROM event_payment_inbox')) {
          const [org, env, issuer, event] = params;
          return [state.rows.filter(row => row.organization_id === org && row.environment === env && row.issuer_account_id === issuer && row.provider_event_id === event)];
        }
        if (sql.startsWith('SELECT * FROM event_payment_inbox')) {
          const [org, env, now] = params;
          const rows = state.rows.filter(row => row.organization_id === org && row.environment === env && (['READY', 'RETRY'].includes(row.status) && row.next_attempt_at <= now || row.status === 'PROCESSING' && row.lease_until <= now));
          return [rows.sort((a, b) => a.next_attempt_at.localeCompare(b.next_attempt_at) || a.id.localeCompare(b.id)).slice(0, 1)];
        }
        if (sql.startsWith("UPDATE event_payment_inbox SET status='PROCESSING'")) {
          const [attempts, token, until, at, org, env, id] = params, row = state.rows.find(row => row.organization_id === org && row.environment === env && row.id === id);
          Object.assign(row, { attempts, lease_token: token, lease_until: until, updated_at: at, status: 'PROCESSING' }); return [{ affectedRows: 1 }];
        }
        if (sql.startsWith("UPDATE event_payment_inbox SET status='REVIEW'")) {
          const [at, org, env, id] = params, row = state.rows.find(row => row.organization_id === org && row.environment === env && row.id === id);
          Object.assign(row, { updated_at: at, status: 'REVIEW', last_error_code: 'EVENT_ID_CONFLICT', lease_token: null, lease_until: null }); return [{ affectedRows: 1 }];
        }
        if (sql.startsWith('UPDATE event_payment_inbox SET status=?')) {
          const [status, next, code, at, processed, org, env, id, token, now] = params;
          const row = state.rows.find(row => row.organization_id === org && row.environment === env && row.id === id && row.status === 'PROCESSING' && row.lease_token === token && row.lease_until > now);
          if (!row) return [{ affectedRows: 0 }];
          Object.assign(row, { status, next_attempt_at: next, last_error_code: code, updated_at: at, processed_at: processed, lease_token: null, lease_until: null }); return [{ affectedRows: 1 }];
        }
        if (sql.startsWith('SELECT status,observed_at FROM event_payment_split_states')) {
          const [org, env, issuer, payment, split] = params;
          return [state.splits.filter(row => row.organization_id === org && row.environment === env && row.issuer_account_id === issuer && row.payment_id === payment && row.split_id === split)];
        }
        if (sql.startsWith('INSERT INTO event_payment_split_states')) {
          const [organization_id, environment, issuer_account_id, payment_id, split_id, order_id, campus_id, wallet_id, provider_status, status, amount_cents, availability, reason_code, observed_at] = params;
          let row = state.splits.find(row => row.organization_id === organization_id && row.environment === environment && row.issuer_account_id === issuer_account_id && row.payment_id === payment_id && row.split_id === split_id);
          if (!row) { row = {}; state.splits.push(row); }
          Object.assign(row, { organization_id, environment, issuer_account_id, payment_id, split_id, order_id, campus_id, wallet_id, provider_status, status, amount_cents: amount_cents ?? row.amount_cents ?? null, availability, reason_code, observed_at }); return [{ affectedRows: 1 }];
        }
        throw Error('Unexpected inbox SQL: ' + sql);
      },
    };
  }
  const audit = async entry => {
    assert.equal(entry.strict, true);
    if (observations.failAudit) throw Error('PRIVATE FAILURE');
    return entry.executor('INSERT INTO security_audit_logs(organization_id,details) VALUES(?,?)', [entry.organizationId, JSON.stringify({ action: entry.action, ...entry.details })]);
  };
  const service = createEventPaymentInboxService({ connection, read: async () => { throw Error('No unscoped reads'); }, now: () => new Date(clock), id: () => 'generated-' + ++sequence, environment: () => 'development', audit,
    authenticate: async (_receiver, token) => { observations.authentication++; if (token !== 'valid') throw Object.assign(Error('UNAUTHORIZED'), { status: 401 }); return source; },
    authorize: async (actualSource, notice) => { observations.authorization++; assert.deepEqual(actualSource, source); return notice.order_id.startsWith('order-') ? { order_id: notice.order_id, campus_id: 'campus-a' } : null; },
    ...options,
  });
  return { service, observations, audit, connection, store: () => store, advance: n => { clock += n; }, now: () => new Date(clock) };
}

test('authentication and issuer/tenant correlation precede durable ingestion', async () => {
  const f = fixture();
  await assert.rejects(f.service.receive('recipient-a', 'invalid', notification()), error => error.status === 401);
  assert.equal(f.observations.authorization, 0); assert.equal(f.observations.calls.length, 0);
  await assert.rejects(f.service.receive('recipient-a', 'valid', notification({ account: { id: 'acct-b' } })), error => error.code === 'EVENT_PAYMENT_ISSUER_MISMATCH');
  const foreign = notification(); foreign.payment.externalReference = 'faithhub:event:org-b:order-a';
  assert.deepEqual(await f.service.receive('recipient-a', 'valid', foreign), { accepted: true, ignored: true });
  assert.equal(f.store().rows.length, 0);
});

test('durable acknowledgement stores only minimal identifiers and deduplicates concurrent deliveries', async () => {
  const f = fixture();
  const results = await Promise.all([f.service.receive('recipient-a', 'valid', notification()), f.service.receive('recipient-a', 'valid', notification())]);
  assert.equal(f.store().rows.length, 1); assert.equal(f.store().audits.length, 1);
  assert.equal(results.filter(result => result.stored).length, 1); assert.equal(results.filter(result => result.duplicate).length, 1);
  assert.equal(f.observations.commits, 2);
  assert.equal(JSON.stringify(f.store()).includes('PRIVATE'), false);
  const row = f.store().rows[0]; assert.equal(row.payment_id, 'pay-a'); assert.equal(row.organization_id, 'org-a'); assert.equal(row.status, 'READY');
});

test('audit failure prevents a successful acknowledgement and rolls storage back', async () => {
  const f = fixture(); f.observations.failAudit = true;
  await assert.rejects(f.service.receive('recipient-a', 'valid', notification()));
  assert.equal(f.store().rows.length, 0); assert.equal(f.observations.rollbacks, 1);
  f.observations.failAudit = false; assert.equal((await f.service.receive('recipient-a', 'valid', notification())).stored, true);
});

test('conflicting provider event IDs retain original correlation and require review', async () => {
  const f = fixture(); await f.service.receive('recipient-a', 'valid', notification());
  const conflict = notification(); conflict.payment.id = 'pay-b'; conflict.payment.externalReference = 'faithhub:event:org-a:order-b';
  assert.equal((await f.service.receive('recipient-a', 'valid', conflict)).review, true);
  assert.equal(f.store().rows[0].payment_id, 'pay-a'); assert.equal(f.store().rows[0].order_id, 'order-a'); assert.equal(f.store().rows[0].status, 'REVIEW');
  assert.equal(await f.service.claim('org-a'), null);
});

test('lease expiry recovers crashed work and fences stale acknowledgements', async () => {
  const f = fixture(); await f.service.receive('recipient-a', 'valid', notification());
  const first = await f.service.claim('org-a'); assert.equal(first.attempts, 1);
  assert.equal(await f.service.claim('org-a'), null);
  f.advance(121000); const recovered = await f.service.claim('org-a'); assert.equal(recovered.attempts, 2); assert.notEqual(recovered.lease_token, first.lease_token);
  assert.equal((await f.service.finish(first, { status: 'PROCESSED' })).status, 'LEASE_LOST');
  assert.equal(f.store().rows[0].status, 'PROCESSING');
  assert.equal((await f.service.finish(recovered, { status: 'PROCESSED' })).status, 'PROCESSED');
  assert.equal(f.store().audits.filter(row => row.action === 'EVENT_PAYMENT_NOTICE_PROCESSED').length, 1);
});

test('transient failures retry with bounded backoff and exhaustion is retained for review', async () => {
  const f = fixture({ maxAttempts: 2 }); await f.service.receive('recipient-a', 'valid', notification());
  const failed = async () => { throw Error('PRIVATE PROVIDER ERROR'); };
  assert.equal((await f.service.processBatch('org-a', failed)).results[0].status, 'RETRY');
  assert.equal(f.store().rows[0].last_error_code, 'RECONCILIATION_FAILED');
  assert.equal((await f.service.processBatch('org-a', failed)).results.length, 0);
  f.advance(30000);
  assert.equal((await f.service.processBatch('org-a', failed)).results[0].status, 'REVIEW');
  assert.equal((await f.service.processBatch('org-a', failed)).results.length, 0);
  assert.equal(JSON.stringify(f.store()).includes('PRIVATE'), false);
});

test('batch work is tenant-scoped, bounded and does not depend on the new-sales flag', async () => {
  const f = fixture(); await f.service.receive('recipient-a', 'valid', notification()); await f.service.receive('recipient-a', 'valid', notification({ id: 'evt-b' }));
  const worker = createEventPaymentWorker({ inbox: f.service, process: async () => { f.advance(46000); return { status: 'PROCESSED' }; } });
  const result = await worker({ organization_id: 'org-a' }); assert.equal(result.results.length, 1);
  assert.equal(f.store().rows.filter(row => row.status === 'READY').length, 1);
  await assert.rejects(f.service.processBatch('global', async () => ({ status: 'PROCESSED' })));
  await assert.rejects(f.service.processBatch('org-a', async () => ({ status: 'PROCESSED' }), 51));
  const scoped = f.observations.calls.filter(call => call.sql.startsWith('SELECT') || call.sql.startsWith('UPDATE'));
  assert.ok(scoped.every(call => call.sql.includes('organization_id = ?') && call.sql.includes('environment = ?')));
});

test('a stalled processor is aborted and kept for retry rather than holding a worker forever', async () => {
  const f = fixture({ processingTimeoutMs: 10 }); await f.service.receive('recipient-a', 'valid', notification());
  let supplied;
  const result = await f.service.processBatch('org-a', async (_entry, signal) => { supplied = signal; return new Promise(() => {}); });
  assert.equal(result.results[0].status, 'RETRY'); assert.equal(supplied.aborted, true);
  assert.equal(f.store().rows[0].last_error_code, 'PROCESSOR_TIMEOUT');
});

test('split execution, hold, unknown states and reversals remain distinct and audited', async () => {
  const f = fixture(), payment = status => ({ id: 'pay-a', splits: [{ id: 'split-a', wallet_id: 'wallet-a', status, amount_cents: 300 }] });
  const apply = async (snapshot, at = f.now()) => {
    const c = await f.connection(); await c.beginTransaction();
    try { await recordAuthoritativeEventSplits(c, source, { id: 'order-a', campus_id: 'campus-a' }, snapshot, at, f.audit); await c.commit(); }
    catch (error) { await c.rollback(); throw error; } finally { c.release(); }
  };
  await apply(payment('DONE')); assert.equal(f.store().splits[0].status, 'DONE'); assert.equal(f.store().splits[0].availability, 'UNKNOWN');
  f.advance(1000); await apply({ ...payment('DONE'), escrow_held: true }); assert.equal(f.store().splits[0].availability, 'HELD');
  f.advance(1000); await apply(payment('PENDING')); assert.equal(f.store().splits[0].status, 'DONE');
  f.advance(1000); await apply(payment('REFUNDED')); assert.equal(f.store().splits[0].status, 'REFUNDED');
  f.advance(1000); await apply(payment('DONE')); assert.equal(f.store().splits[0].status, 'REFUNDED');
  const unknown = { id: 'pay-b', splits: [{ id: 'split-b', wallet_id: 'wallet-a', status: 'FUTURE_STATE' }] };
  await apply(unknown); assert.equal(f.store().splits.find(row => row.payment_id === 'pay-b').status, 'REVIEW');
  assert.ok(f.store().splits.every(row => row.availability !== 'AVAILABLE'));
  assert.ok(f.store().audits.every(row => row.action === 'RECONCILE_EVENT_PAYMENT_SPLITS'));
  await assert.rejects(apply({ id: 'pay-c', splits: [{ id: 'same', wallet_id: 'wallet-a', status: 'DONE' }, { id: 'same', wallet_id: 'wallet-a', status: 'DONE' }] }));
});
