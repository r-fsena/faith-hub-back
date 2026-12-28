const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file, stubs) {
  const filename = path.join(__dirname, '..', file), mod = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', source)(name => {
    assert.ok(Object.hasOwn(stubs, name), `Unstubbed dependency: ${name}`);
    return stubs[name];
  }, mod, mod.exports);
  return mod.exports;
}

const user = { userId: 'operator-a', role: 'TREASURER', organizationId: 'org-a', campusIds: ['campus-a'] };
function fixture(options = {}) {
  const calls = [];
  class RegistryError extends Error {}
  const handler = load('src/functions/eventFinance.ts', {
    '../db': { apiResponse: (statusCode, data, headers) => ({ statusCode, body: JSON.stringify(data), headers }) },
    '../services/authMiddleware': {
      requireAuth: async () => options.unauthenticated ? { errorResponse: { statusCode: 401 } } : { user: options.user || user },
      enforceRole: (actor, roles) => ({ allowed: roles.includes(actor.role), errorResponse: { statusCode: 403 } }),
      enforceTenant: (actor, org) => ({ allowed: actor.organizationId === org, errorResponse: { statusCode: 403 } }),
    },
    '../services/rateLimiter': { checkRateLimit: async () => ({ allowed: !options.limited, errorResponse: { statusCode: 429 } }) },
    '../services/eventFinancialBindingService': {
      EVENT_FINANCE_ROLES: ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'],
      eventFinancialBindings: {
        get: async (...args) => { calls.push(['get', ...args]); return { data: { revision: 0 } }; },
        save: async (...args) => { calls.push(['save', ...args]); return { data: { revision: 1 } }; },
      },
    },
    '../config/eventReceiverRegistry': {
      EventReceiverRegistryError: RegistryError,
      recipientId: value => typeof value === 'string' && /^[a-z0-9-]{3,80}$/.test(value),
      normalizeReceiverCampus: value => { if (typeof value !== 'string' || !/^[a-z0-9-]{3,80}$/.test(value)) throw new RegistryError('Invalid campus'); return value; },
    },
    './corsPreflight': { corsPreflight: () => ({ statusCode: 204 }) },
  }).eventFinanceHandler;
  return { handler, calls };
}
const request = { httpMethod: 'GET', path: '/event-finance/bindings', headers: { 'x-organization-id': 'org-a', 'x-campus-id': 'campus-a' } };

test('financial binding HTTP requires identity, financial role and matching tenant before service access', async () => {
  for (const [options, event, status] of [
    [{ unauthenticated: true }, request, 401],
    [{ user: { ...user, role: 'MEMBER' } }, request, 403],
    [{}, { ...request, headers: { 'x-organization-id': 'org-b' } }, 403],
  ]) {
    const f = fixture(options); assert.equal((await f.handler(event)).statusCode, status); assert.deepEqual(f.calls, []);
  }
});

test('header-only campus is retained and financial responses are never cached', async () => {
  const f = fixture(), response = await f.handler(request);
  assert.equal(response.statusCode, 200); assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.deepEqual(f.calls[0], ['get', 'org-a', 'campus-a', null, user]);
});

test('conflicting organization, campus or event selectors reject before financial access', async () => {
  const body = { organization_id: 'org-a', campus_id: 'campus-a', event_id: 'event-a' };
  for (const event of [
    { ...request, queryStringParameters: { organization_id: 'org-b' } },
    { ...request, queryStringParameters: { campus_id: 'campus-b' } },
    { ...request, httpMethod: 'PUT', body: JSON.stringify({ ...body, campus_id: null }) },
    { ...request, httpMethod: 'PUT', body: JSON.stringify(body), queryStringParameters: { event_id: 'event-b' } },
  ]) {
    const f = fixture(); assert.equal((await f.handler(event)).statusCode, 400); assert.deepEqual(f.calls, []);
  }
});

test('financial handler bounds inputs and honors rate limits before service access', async () => {
  for (const [body, status] of [['null', 400], ['[]', 400], ['{', 400], ['x'.repeat(8193), 413]]) {
    const f = fixture(); assert.equal((await f.handler({ ...request, httpMethod: 'PUT', body })).statusCode, status); assert.deepEqual(f.calls, []);
  }
  const limited = fixture({ limited: true }); assert.equal((await limited.handler(request)).statusCode, 429); assert.deepEqual(limited.calls, []);
});

test('financial updates preserve authenticated scope and operator context', async () => {
  const f = fixture(), body = { organization_id: 'org-a', campus_id: 'campus-a', event_id: null, recipient_id: 'recipient-a', expected_revision: 2, authorization_confirmed: true };
  const event = { ...request, httpMethod: 'PUT', body: JSON.stringify(body) };
  assert.equal((await f.handler(event)).statusCode, 200);
  assert.deepEqual(f.calls[0], ['save', 'org-a', body, user, event]);
});

test('each financial scheduled invocation runs only its explicit tenant and phase', async () => {
  const calls = [], worker = load('src/functions/eventFinancialWorker.ts', {
    '../config/eventCommerce': { commerceId: value => typeof value === 'string' && /^[a-z0-9-]{3,80}$/.test(value) },
    '../services/eventFinancialReconciliation': { eventFinancialReconciliation: { processBatch: async org => { calls.push(['PAYMENTS', org]); return { processed: 1 }; } } },
    '../services/eventCommerceService': { eventCommerce: { reconcileOrganization: async org => { calls.push(['ORDERS', org]); return { processed: 2 }; } } },
    '../services/eventRecipientRefreshService': { eventRecipientRefresh: { processBatch: async org => { calls.push(['ACCOUNTS', org]); return { processed: 3 }; } } },
  }).eventFinancialWorker;
  for (const event of [undefined, {}, { organization_id: 'global', kind: 'PAYMENTS' }, { organization_id: 'org-a' }]) await assert.rejects(worker(event));
  assert.deepEqual(calls, []);
  for (const kind of ['ACCOUNTS', 'PAYMENTS', 'ORDERS']) await worker({ organization_id: 'org-a', kind });
  assert.deepEqual(calls, [['ACCOUNTS', 'org-a'], ['PAYMENTS', 'org-a'], ['ORDERS', 'org-a']]);
});
