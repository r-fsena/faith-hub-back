process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const mock = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports }; };
mock('../src/db/index.ts', { getConnection: async () => { throw Error('NO_REAL_DATABASE'); } });
mock('../src/services/eventFeatureService.ts', { eventEnvironment: () => 'development' });
mock('../src/services/eventRecipientOnboardingService.ts', { eventRecipientOnboarding: { refreshInternal: async () => { throw Error('NO_REAL_PROVIDER'); } } });
mock('../src/services/auditLogService.ts', { logSecurityEvent: async () => {} });
const { createEventRecipientRefreshService } = require('../src/services/eventRecipientRefreshService.ts');
const source = { organization_id: 'org-a', environment: 'development', receiver_id: 'recipient-a', issuer_account_id: 'account-a', campus_id: 'campus-a' };
const time = date => new Date(date).toISOString().slice(0, 23).replace('T', ' ');
function harness() {
  const state = { jobs: [], audits: [], calls: [], refreshes: [], now: Date.parse('2026-12-26T15:00:00Z'), account: 'account-a', accountState: 'PROVISIONED', tokens: 0, rollback: 0 };
  const query = async (sql, p) => {
    assert.equal((sql.match(/\?/g) || []).length, p.length, sql);
    state.calls.push({ sql, p });
    if (sql.startsWith('SELECT')) assert.ok(sql.includes('organization_id = ?'));
    if (sql.includes('SELECT account_id,state')) return [[{ account_id: state.account, state: state.accountState }]];
    if (sql.includes('SELECT provider_event_id')) return [[...state.jobs.filter(job => job.organization_id === p[0] && job.environment === p[1] && job.recipient_id === p[2] && job.provider_event_id === p[3])]];
    if (sql.includes('SELECT COUNT(*)')) return [[{ pending: state.jobs.filter(job => ['QUEUED', 'RETRY', 'PROCESSING'].includes(job.status)).length }]];
    if (sql.startsWith('INSERT')) { state.jobs.push({ organization_id: p[0], environment: p[1], recipient_id: p[2], provider_event_id: p[3], campus_id: p[4], account_id: p[5], event_type: p[6], status: 'QUEUED', attempts: 0, available_at: p[7], created_at: p[8], updated_at: p[9] }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('SELECT *')) return [[...state.jobs.filter(job => job.organization_id === p[0] && job.environment === p[1] && ((['QUEUED', 'RETRY'].includes(job.status) && job.available_at <= p[2]) || job.status === 'PROCESSING' && job.lease_until <= p[3])).slice(0, 1).map(job => ({ ...job }))]];
    if (sql.includes("SET status='PROCESSING'")) { const row = state.jobs.find(job => job.organization_id === p[3] && job.environment === p[4] && job.recipient_id === p[5] && job.provider_event_id === p[6]); Object.assign(row, { status: 'PROCESSING', attempts: row.attempts + 1, lease_token: p[0], lease_until: p[1], updated_at: p[2] }); return [{ affectedRows: 1 }]; }
    if (sql.includes("SET status='DEAD'")) { const row = state.jobs.find(job => job.organization_id === p[1] && job.environment === p[2] && job.recipient_id === p[3] && job.provider_event_id === p[4]); Object.assign(row, { status: 'DEAD', lease_token: null, lease_until: null }); return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE') && sql.includes('SET status=?')) {
      const row = state.jobs.find(job => job.organization_id === p[4] && job.environment === p[5] && job.recipient_id === p[6] && job.provider_event_id === p[7] && job.campus_id === p[8] && job.account_id === p[9] && job.status === 'PROCESSING' && job.lease_token === p[10] && job.lease_until > p[11]);
      if (!row) return [{ affectedRows: 0 }]; Object.assign(row, { status: p[0], available_at: p[1], last_error_code: p[2], updated_at: p[3], lease_token: null, lease_until: null }); return [{ affectedRows: 1 }];
    }
    throw Error('Unexpected SQL: ' + sql);
  };
  const connection = async () => {
    let snapshot;
    return { beginTransaction: async () => { snapshot = structuredClone(state.jobs); }, commit: async () => {}, rollback: async () => { state.jobs = snapshot; state.rollback++; }, release() {}, query };
  };
  const service = createEventRecipientRefreshService({ connection, environment: () => 'development', now: () => new Date(state.now), token: () => 'lease-' + ++state.tokens,
    audit: async value => { if (state.auditFailure) throw Error('AUDIT_FAILED'); state.audits.push(value); },
    refresh: async (scope, accountId, options) => { state.refreshes.push({ scope, accountId, options }); if (state.expireLease) state.jobs[0].lease_token = 'new-worker'; if (state.failUndefined) throw undefined; if (state.fail) throw Error('Provider payload containing private data'); } });
  return { state, service };
}

test('authenticated account webhook is durably deduplicated and stores only identifiers before any provider refresh', async () => {
  const h = harness();
  assert.deepEqual(await h.service.enqueue(source, 'evt-a', 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED'), { accepted: true, duplicate: false });
  assert.deepEqual(await h.service.enqueue(source, 'evt-a', 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED'), { accepted: true, duplicate: true });
  assert.equal(h.state.jobs.length, 1); assert.equal(h.state.refreshes.length, 0);
  assert.equal(Object.keys(h.state.jobs[0]).some(key => /payload|document|secret|tax_id|email/.test(key)), false);
  assert.equal(h.state.audits.length, 1); assert.equal(h.state.audits[0].strict, true);
});

test('enqueue rejects a wrong issuer, environment, type or explicit unauthenticated input', async () => {
  const h = harness();
  await assert.rejects(h.service.enqueue({ ...source, issuer_account_id: 'another-account' }, 'evt-a', 'ACCOUNT_STATUS_DOCUMENT_PENDING'), e => e.status === 403);
  await assert.rejects(h.service.enqueue({ ...source, environment: 'production' }, 'evt-a', 'ACCOUNT_STATUS_DOCUMENT_PENDING'), e => e.status === 400);
  await assert.rejects(h.service.enqueue(source, 'evt-a', 'PAYMENT_RECEIVED'), e => e.status === 400);
  await assert.rejects(h.service.enqueue({ ...source, authenticated: false, recipient_id: source.receiver_id, account_id: source.issuer_account_id, provider_event_id: 'evt-a', event_type: 'ACCOUNT_STATUS_DOCUMENT_PENDING' }), e => e.status === 400);
  assert.equal(h.state.jobs.length, 0);
});

test('strict audit failure cannot acknowledge an event that was not committed', async () => {
  const h = harness(); h.state.auditFailure = true;
  await assert.rejects(h.service.enqueue(source, 'evt-a', 'ACCOUNT_STATUS_DOCUMENT_PENDING'));
  assert.equal(h.state.jobs.length, 0); assert.equal(h.state.rollback, 1);
});

test('worker waits for document stabilization, refreshes current provider state, and passes fencing identifiers', async () => {
  const h = harness(); await h.service.enqueue(source, 'evt-a', 'ACCOUNT_STATUS_DOCUMENT_PENDING');
  assert.equal((await h.service.processBatch('org-a')).processed, 0);
  h.state.now += 15000; const result = await h.service.processBatch('org-a');
  assert.equal(result.done, 1); assert.equal(h.state.jobs[0].status, 'DONE');
  assert.equal(h.state.refreshes[0].options.fence.provider_event_id, 'evt-a'); assert.equal(h.state.refreshes[0].options.fence.lease_token, 'lease-1');
  assert.equal(h.state.refreshes[0].accountId, 'account-a');
});

test('worker retries without private errors, enforces lease ownership and handles undefined rejections as failures', async () => {
  const h = harness(); await h.service.enqueue(source, 'evt-a', 'ACCOUNT_STATUS_DOCUMENT_PENDING'); h.state.now += 15000; h.state.failUndefined = true;
  assert.equal((await h.service.processBatch('org-a', { limit: 1 })).retry, 1);
  assert.equal(h.state.jobs[0].status, 'RETRY'); assert.equal(h.state.jobs[0].last_error_code, 'ACCOUNT_REFRESH_FAILED');
  h.state.now += 30000; h.state.failUndefined = false; h.state.expireLease = true;
  assert.equal((await h.service.processBatch('org-a', { limit: 1 })).stale, 1);
  assert.equal(h.state.jobs[0].status, 'PROCESSING');
});

test('exhausted or repeatedly failed jobs become visible DEAD work instead of being retried forever', async () => {
  const h = harness(); await h.service.enqueue(source, 'evt-a', 'ACCOUNT_STATUS_DOCUMENT_PENDING'); h.state.now += 15000;
  h.state.jobs[0].attempts = 8;
  assert.equal((await h.service.processBatch('org-a', { limit: 1 })).dead, 1); assert.equal(h.state.jobs[0].status, 'DEAD'); assert.equal(h.state.refreshes.length, 0);
  await assert.rejects(h.service.processBatch('global'), e => e.status === 400);
});
