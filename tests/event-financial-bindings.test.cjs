process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const root = path.join(__dirname, '..');
function isolated(file, stubs) {
  const filename = path.join(root, file), module = { exports: {} }, local = createRequire(filename);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', code)(name => Object.hasOwn(stubs, name) ? stubs[name] : local(name), module, module.exports);
  return module.exports;
}
const reply = (statusCode, body, headers) => ({ statusCode, body: JSON.stringify(body), headers });
const auth = {
  enforceRole: (user, roles) => ({ allowed: user.isSuperAdmin || roles.includes(user.role), errorResponse: reply(403, { message: 'Role denied' }) }),
  enforceTenant: (user, org) => ({ allowed: user.isSuperAdmin || user.organizationId === org, effectiveOrgId: org, errorResponse: reply(403, { message: 'Tenant denied' }) }),
};
const { createEventFinancialBindings, recipientChargesEligible } = isolated('src/services/eventFinancialBindingService.ts', {
  '../db': {}, './authMiddleware': auth, './auditLogService': {}, './eventFeatureService': {},
});
const actor = { userId: 'finance-a', name: 'Financeiro', email: 'financeiro@example.test', role: 'TREASURER', organizationId: 'org-a', campusIds: ['all'], operationalPermissions: [], isSuperAdmin: false };
const approved = (id, campus_id, organization_id = 'org-a') => ({ id, campus_id, organization_id, environment: 'development', display_name: id, revision: 3, registry_revision: 3, registry_status: 'SUBMITTED', state: 'PROVISIONED',
  status_json: JSON.stringify({ general: 'APPROVED', commercialInfo: 'APPROVED', documentation: 'APPROVED', bankAccountInfo: 'APPROVED' }), commercial_info_expired: 0, commercial_info_expires_at: '2099-01-01 00:00:00', last_synced_at: '2026-12-26 12:00:00', last_error_code: null });
const bindingInput = (overrides = {}) => ({ organization_id: 'org-a', campus_id: 'campus-a', event_id: null, recipient_id: 'recipient-a', expected_revision: 0, authorization_confirmed: true, ...overrides });

function fixture() {
  const bindings = new Map(), calls = [], audits = [];
  const recipients = [approved('recipient-org', null), approved('recipient-a', 'campus-a'), approved('recipient-b', 'campus-b'), approved('recipient-foreign', 'campus-a', 'org-b')];
  const flags = { 'events.module_enabled': true, 'events.financial_bindings': true };
  const state = { connections: 0, commits: 0, rollbacks: 0, auditFail: false, environment: 'development' };
  let id = 0;
  const key = (org, env, scope) => JSON.stringify([org, env, scope]);
  const execute = async (sql, values = []) => {
    calls.push({ sql, values: [...values] });
    assert.equal((sql.match(/\?/g) || []).length, values.length, sql);
    if (sql.startsWith('SELECT') || sql.startsWith('UPDATE')) assert.ok(sql.includes('organization_id = ?'), sql);
    if (sql.startsWith('SELECT campus_id FROM events')) return values[0] === 'org-a' && ['event-a', 'event-b'].includes(values[1]) ? [{ campus_id: values[1] === 'event-a' ? 'campus-a' : 'campus-b' }] : [];
    if (sql.startsWith('SELECT id FROM campuses')) return values[0] === 'org-a' && ['campus-a', 'campus-b'].includes(values[1]) ? [{ id: values[1] }] : [];
    if (sql.startsWith('SELECT r.id')) {
      let rows = recipients.filter(row => row.organization_id === values[0] && row.environment === values[1]);
      if (sql.includes('AND r.id = ?')) rows = rows.filter(row => row.id === values[2]);
      else if (sql.includes('AND (r.campus_id IS NULL OR r.campus_id = ?)')) rows = rows.filter(row => row.campus_id === null || row.campus_id === values[2]);
      else if (sql.includes('AND r.campus_id IS NULL')) rows = rows.filter(row => row.campus_id === null);
      return structuredClone(rows);
    }
    if (sql.startsWith('SELECT * FROM event_financial_bindings')) return [...bindings.values()].filter(row => row.organization_id === values[0] && row.environment === values[1] && (sql.includes('scope_key IN') ? values.slice(2).includes(row.scope_key) : row.scope_key === values[2])).map(row => ({ ...row }));
    if (sql.startsWith('INSERT IGNORE INTO event_financial_bindings')) {
      const [organization_id, environment, scope_key, bindingId, campus_id, event_id, updated_by] = values;
      const identity = key(organization_id, environment, scope_key);
      if (!bindings.has(identity)) bindings.set(identity, { organization_id, environment, scope_key, id: bindingId, campus_id, event_id, updated_by, recipient_id: null, revision: 0 });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('UPDATE event_financial_bindings')) {
      const [recipient_id, updated_by, org, env, scope, revision] = values, row = bindings.get(key(org, env, scope));
      if (!row || row.revision !== revision) return { affectedRows: 0 };
      Object.assign(row, { recipient_id, updated_by, revision: revision + 1 }); return { affectedRows: 1 };
    }
    throw Error('Unexpected isolated SQL: ' + sql);
  };
  const connection = async () => {
    state.connections++; let snapshot;
    return { beginTransaction: async () => { snapshot = structuredClone(bindings); }, query: async (sql, values) => [await execute(sql, values)],
      commit: async () => { state.commits++; }, rollback: async () => { state.rollbacks++; bindings.clear(); for (const [identity, row] of snapshot) bindings.set(identity, row); }, release() {} };
  };
  const service = createEventFinancialBindings({ read: async (sql, values) => ({ rows: await execute(sql, values) }), connection,
    features: async () => ({ flags }), environment: () => state.environment, id: () => 'binding-' + ++id,
    audit: async entry => { assert.equal(entry.strict, true); assert.equal(typeof entry.executor, 'function'); if (state.auditFail) throw Error('AUDIT_UNAVAILABLE'); audits.push(entry); } });
  const seed = (scope_key, recipient_id, revision = 1, org = 'org-a', environment = 'development') => {
    const row = { organization_id: org, environment, scope_key, id: 'seed-' + scope_key, campus_id: scope_key.startsWith('C:') ? scope_key.slice(2) : scope_key.startsWith('E:') ? 'campus-a' : null, event_id: scope_key.startsWith('E:') ? scope_key.slice(2) : null, recipient_id, revision };
    bindings.set(key(org, environment, scope_key), row); return row;
  };
  return { service, state, flags, calls, audits, recipients, bindings, connection, seed };
}

test('financial eligibility requires current submitted registry, successful sync and explicit unexpired commercial status', () => {
  const row = approved('recipient-a', 'campus-a'), now = Date.parse('2026-12-26T15:00:00Z');
  assert.equal(recipientChargesEligible(row, now), true);
  for (const changed of [{ state: 'PROVISIONING_UNCERTAIN' }, { registry_status: 'DRAFT' }, { registry_revision: 2 }, { last_synced_at: null }, { last_error_code: 'SYNC_FAILED' }, { commercial_info_expired: null }, { commercial_info_expired: undefined }, { commercial_info_expired: 1 }, { commercial_info_expires_at: '2026-01-01 00:00:00' }, { status_json: JSON.stringify({ general: 'APPROVED' }) }]) {
    assert.equal(recipientChargesEligible({ ...row, ...changed }, now), false, JSON.stringify(changed));
  }
});

test('tenant, role and campus guards reject before reading or mutating financial configuration', async () => {
  const f = fixture();
  await assert.rejects(f.service.get('org-b', 'campus-a', null, actor), error => error.status === 403);
  for (const role of ['MEMBER', 'LEADER', 'VOLUNTEER']) await assert.rejects(f.service.get('org-a', 'campus-a', null, { ...actor, role }), error => error.status === 403);
  const campusActor = { ...actor, campusIds: ['campus-a'] };
  await assert.rejects(f.service.get('org-a', null, null, campusActor), error => error.code === 'FINANCIAL_CAMPUS_FORBIDDEN');
  await assert.rejects(f.service.save('org-a', bindingInput({ campus_id: 'campus-b' }), campusActor), error => error.code === 'FINANCIAL_CAMPUS_FORBIDDEN');
  assert.equal(f.calls.length, 0); assert.equal(f.state.connections, 0);
});

test('organization scope is allowed only for broad operators and filters campus-specific recipients', async () => {
  const f = fixture();
  const data = await f.service.get('org-a', null, null, actor);
  assert.equal(data.data.scope, 'ORGANIZATION'); assert.deepEqual(data.recipients.map(row => row.id), ['recipient-org']);
  const selected = await f.service.save('org-a', bindingInput({ campus_id: null, recipient_id: 'recipient-org' }), actor);
  assert.equal(selected.data.recipient_id, 'recipient-org'); assert.equal(selected.data.revision, 1);
  assert.equal(f.audits[0].organizationId, 'org-a'); assert.equal(f.audits[0].details.scope, 'ORGANIZATION');
});

test('event mismatch and recipient of another campus or tenant cannot create a usable binding', async () => {
  const f = fixture();
  await assert.rejects(f.service.get('org-a', 'campus-b', 'event-a', actor), error => error.code === 'EVENT_SCOPE_NOT_FOUND');
  await assert.rejects(f.service.save('org-a', bindingInput({ event_id: 'event-b' }), actor), error => error.code === 'EVENT_SCOPE_NOT_FOUND');
  for (const recipient_id of ['recipient-b', 'recipient-foreign']) await assert.rejects(f.service.save('org-a', bindingInput({ recipient_id }), actor), error => error.code === 'RECIPIENT_NOT_ELIGIBLE');
  assert.equal(f.bindings.size, 0); assert.equal(f.audits.length, 0); assert.equal(f.state.commits, 0);
});

test('event overrides campus then organization; clearing override restores inheritance without losing revision', async () => {
  const f = fixture(); f.seed('O', 'recipient-org', 4); f.seed('C:campus-a', 'recipient-a', 2);
  const inherited = await f.service.get('org-a', 'campus-a', 'event-a', actor);
  assert.equal(inherited.data.recipient_id, 'recipient-a'); assert.equal(inherited.data.inherited, true); assert.equal(inherited.data.source_scope, 'CAMPUS'); assert.equal(inherited.data.revision, 0);
  const own = await f.service.save('org-a', bindingInput({ event_id: 'event-a', recipient_id: 'recipient-org' }), actor);
  assert.equal(own.data.recipient_id, 'recipient-org'); assert.equal(own.data.inherited, false); assert.equal(own.data.revision, 1);
  const cleared = await f.service.save('org-a', bindingInput({ event_id: 'event-a', recipient_id: null, expected_revision: 1 }), actor);
  assert.equal(cleared.data.recipient_id, 'recipient-a'); assert.equal(cleared.data.inherited, true); assert.equal(cleared.data.revision, 2);
});

test('optimistic conflict and strict audit failure roll back all configuration changes', async () => {
  const f = fixture();
  await f.service.save('org-a', bindingInput(), actor);
  const before = structuredClone(f.bindings);
  await assert.rejects(f.service.save('org-a', bindingInput({ recipient_id: 'recipient-org' }), actor), error => error.code === 'FINANCIAL_BINDING_CONFLICT');
  assert.deepEqual(f.bindings, before);
  f.state.auditFail = true;
  await assert.rejects(f.service.save('org-a', bindingInput({ recipient_id: 'recipient-org', expected_revision: 1 }), actor), /AUDIT_UNAVAILABLE/);
  assert.deepEqual(f.bindings, before); assert.equal(f.audits.length, 1);
});

test('rollout gates and payload whitelist cannot be bypassed with wallet, provider or activation fields', async () => {
  const f = fixture(); f.flags['events.financial_bindings'] = false;
  await assert.rejects(f.service.save('org-a', bindingInput(), actor), error => error.code === 'FINANCIAL_BINDINGS_DISABLED');
  assert.equal(f.state.connections, 0);
  f.flags['events.financial_bindings'] = true;
  for (const extra of [{ walletId: 'arbitrary' }, { charges_eligible: true }, { api_key: 'secret' }, { approved: true }, { 'events.financial_bindings': true }]) {
    await assert.rejects(f.service.save('org-a', bindingInput(extra), actor), error => error.status === 400);
  }
  assert.equal(f.bindings.size, 0); assert.equal(f.audits.length, 0);
});

test('frozen selection rejects changed chain or environment but ignores unrelated tenant configuration', async () => {
  const f = fixture(); f.seed('O', 'recipient-org', 1); f.seed('C:campus-a', 'recipient-a', 1);
  const snapshot = await f.service.resolve('org-a', { id: 'event-a', campus_id: 'campus-a' });
  assert.equal(snapshot.recipient_id, 'recipient-a');
  const connection = await f.connection(); await connection.beginTransaction();
  await f.service.assertCurrent(connection, snapshot);
  f.seed('O', 'recipient-foreign', 8, 'org-b');
  await f.service.assertCurrent(connection, snapshot);
  f.seed('E:event-a', 'recipient-org', 1);
  await assert.rejects(f.service.assertCurrent(connection, snapshot), error => error.code === 'EVENT_FINANCE_CHANGED');
  await assert.rejects(f.service.assertCurrent(connection, { ...snapshot, environment: 'production' }), error => error.code === 'EVENT_FINANCE_CHANGED');
});

test('resolve fails closed if selected receiver becomes stale or loses provider approval', async () => {
  const f = fixture();
  await assert.rejects(f.service.resolve('org-a', { id: 'event-a', campus_id: 'campus-a' }), error => error.code === 'EVENT_FINANCIAL_BINDING_REQUIRED');
  f.seed('O', 'recipient-org'); f.recipients[0].last_error_code = 'PROVIDER_UNAVAILABLE';
  await assert.rejects(f.service.resolve('org-a', { id: 'event-a', campus_id: 'campus-a' }), error => error.code === 'EVENT_RECIPIENT_NOT_ELIGIBLE');
});

function httpFixture() {
  const state = { user: actor, required: 0, rates: 0, calls: [], limited: false };
  const service = { get: async (...args) => { state.calls.push(['get', ...args]); return { data: {} }; }, save: async (...args) => { state.calls.push(['save', ...args]); return { data: {} }; } };
  const { eventFinanceHandler } = isolated('src/functions/eventFinance.ts', {
    '../db': { apiResponse: reply }, '../services/authMiddleware': { ...auth, requireAuth: async () => { state.required++; return state.user ? { user: state.user } : { errorResponse: reply(401, {}) }; } },
    '../services/rateLimiter': { checkRateLimit: async () => { state.rates++; return { allowed: !state.limited, errorResponse: reply(429, {}) }; } },
    '../services/eventFinancialBindingService': { eventFinancialBindings: service, EVENT_FINANCE_ROLES: ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'] },
  });
  const request = (method = 'GET', body) => ({ httpMethod: method, path: '/event-finance/bindings', headers: { 'x-organization-id': 'org-a' }, queryStringParameters: { organization_id: 'org-a', campus_id: 'campus-a' }, body: body === undefined ? null : JSON.stringify(body) });
  return { state, handler: eventFinanceHandler, request };
}

test('HTTP requires identity, role and consistent tenant before invoking finance service', async () => {
  const f = httpFixture();
  assert.equal((await f.handler({ httpMethod: 'OPTIONS', body: '{bad' })).statusCode, 204); assert.equal(f.state.required, 0);
  f.state.user = null; assert.equal((await f.handler(f.request())).statusCode, 401);
  f.state.user = { ...actor, role: 'LEADER' }; assert.equal((await f.handler(f.request())).statusCode, 403);
  f.state.user = actor; const mismatch = f.request(); mismatch.headers['x-organization-id'] = 'org-b'; assert.equal((await f.handler(mismatch)).statusCode, 400);
  const foreign = f.request(); foreign.headers['x-organization-id'] = 'org-b'; foreign.queryStringParameters.organization_id = 'org-b'; assert.equal((await f.handler(foreign)).statusCode, 403);
  assert.equal(f.state.calls.length, 0);
  assert.equal((await f.handler(f.request())).statusCode, 200); assert.equal(f.state.calls[0][0], 'get'); assert.equal(f.state.calls[0][2], 'campus-a');
});

test('HTTP rejects malformed bodies and conflicting campus selectors without mutating', async () => {
  const f = httpFixture();
  const malformed = f.request('PUT'); malformed.body = '{broken'; assert.equal((await f.handler(malformed)).statusCode, 400);
  assert.equal((await f.handler(f.request('PUT', null))).statusCode, 400);
  const conflicting = f.request('PUT', bindingInput({ campus_id: 'campus-b' })); conflicting.headers['x-campus-id'] = 'campus-a';
  assert.equal((await f.handler(conflicting)).statusCode, 400);
  const readMismatch = f.request(); readMismatch.headers['x-campus-id'] = 'campus-b'; assert.equal((await f.handler(readMismatch)).statusCode, 400);
  assert.equal(f.state.calls.length, 0);
  f.state.limited = true; assert.equal((await f.handler(f.request())).statusCode, 429); assert.equal(f.state.calls.length, 0);
});
