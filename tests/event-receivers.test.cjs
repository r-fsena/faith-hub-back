process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const config = require('../src/config/eventReceiverRegistry.ts');
const codec = require('../src/services/eventReceiverDataCodec.ts');
const root = path.join(__dirname, '..');
function isolated(file, stubs) {
  const filename = path.join(root, file), mod = { exports: {} }, localRequire = createRequire(filename);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', source)(name => Object.hasOwn(stubs, name) ? stubs[name] : localRequire(name), mod, mod.exports);
  return mod.exports;
}
const auth = {
  enforceRole: (user, roles) => ({ allowed: user.isSuperAdmin || roles.includes(user.role), errorResponse: { statusCode: 403 } }),
  enforceTenant: (user, org) => ({ allowed: user.isSuperAdmin || user.organizationId === org, effectiveOrgId: org, errorResponse: { statusCode: 403 } }),
};
const { createEventReceiverRegistry } = isolated('src/services/eventReceiverRegistryService.ts', {
  '../db': {}, './authMiddleware': auth, './auditLogService': {}, './eventFeatureService': {},
});
const org = 'org-a', campus = 'campus-a';
const user = { userId: 'user-a', email: 'operator@example.invalid', name: 'Operator', role: 'TREASURER', organizationId: org, campusIds: ['all'], operationalPermissions: [], isSuperAdmin: false };
const privateTax = '11222333000181', account = '987654321';
const input = (overrides = {}) => ({ organization_id: org, campus_id: campus, display_name: 'Recebedor de teste', tax_id: privateTax, authorization_confirmed: true, expected_revision: 0,
  bank_account: { bank_code: '001', owner_name: 'Titular financeiro restrito', owner_document: privateTax, agency: '1234', account, account_digit: 'X', account_type: 'CHECKING' }, ...overrides });
const material = { id: 'test-v1', key: Buffer.alloc(32, 11) };
const scope = { organization_id: org, environment: 'development', id: 'receiver-a', revision: 1 };

function fixture(options = {}) {
  const rows = new Map(), onboardingRows = [], calls = [], audits = []; let snapshot, keyLoads = 0, connections = 0;
  const connection = {
    beginTransaction: async () => { snapshot = structuredClone(rows); },
    commit: async () => { snapshot = null; },
    rollback: async () => { if (snapshot) { rows.clear(); for (const entry of snapshot) rows.set(...entry); snapshot = null; } },
    release() {},
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.startsWith('SELECT id FROM campuses')) return [[['campus-a', 'campus-b'].includes(params[1]) ? { id: params[1] } : null].filter(Boolean)];
      if (sql.startsWith('SELECT * FROM event_receiver_registry')) return [[...rows.values()].filter(row => row.organization_id === params[0] && row.environment === params[1] && row.id === params[2] && row.campus_id === params[3])];
      if (sql.startsWith('SELECT state FROM event_recipient_onboarding')) return [onboardingRows.filter(row => row.organization_id === params[0] && row.environment === params[1] && row.recipient_id === params[2] && row.campus_id === params[3])];
      if (sql.startsWith('INSERT INTO event_receiver_registry')) {
        const [organization_id, environment, id, campus_id, display_name, revision, encrypted_payload, masked_json, created_by, updated_by, created_at, updated_at] = params;
        rows.set(id, { organization_id, environment, id, campus_id, display_name, revision, encrypted_payload, masked_json, created_by, updated_by, created_at, updated_at, submitted_at: null, status: 'DRAFT' }); return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE event_receiver_registry')) {
        const submitted = sql.includes("status='SUBMITTED'"), id = params[submitted ? 7 : 8], row = rows.get(id);
        assert.ok(row);
        if (submitted) Object.assign(row, { revision: params[0], status: 'SUBMITTED', encrypted_payload: params[1], updated_by: params[2], updated_at: params[3], submitted_at: params[4] });
        else Object.assign(row, { display_name: params[0], revision: params[1], status: 'DRAFT', encrypted_payload: params[2], masked_json: params[3], updated_by: params[4], updated_at: params[5], submitted_at: null });
        return [{ affectedRows: 1 }];
      }
      throw Error('Unexpected fake SQL');
    },
  };
  const api = createEventReceiverRegistry({ connection: async () => { connections++; return connection; }, read: async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [...rows.values()].filter(row => row.organization_id === params[0] && row.environment === params[1] && (!sql.includes('AND campus_id = ?') || row.campus_id === params[2]) && (!sql.includes('AND campus_id IN') || params.slice(2).includes(row.campus_id))) };
  }, features: options.features || (async () => ({ flags: { 'events.module_enabled': true, 'events.receiver_registry': true } })), environment: () => 'development', key: async () => { keyLoads++; if (options.keyError) throw options.keyError; return material; }, id: () => 'receiver-' + (rows.size + 1), now: () => new Date('2026-12-26T15:00:00Z'), audit: async entry => { audits.push(entry); if (options.auditError) throw Error('Synthetic audit failure'); } });
  return { api, rows, onboardingRows, calls, audits, get keyLoads() { return keyLoads; }, get connections() { return connections; } };
}
const rejected = (promise, status) => assert.rejects(promise, error => error.status === status);

test('CNPJ legacy and alphanumeric checksums, same owner and strict financial payload', () => {
  assert.equal(config.normalizeReceiverCnpj('11.222.333/0001-81'), privateTax);
  assert.equal(config.normalizeReceiverCnpj('12.abc.345/01de-35'), '12ABC34501DE35');
  for (const tax of ['11111111111111', '11222333000182', '12345678901', '12ABC34501DE34']) assert.throws(() => config.normalizeReceiverCnpj(tax));
  assert.throws(() => config.validateReceiverInput(input({ wallet_id: 'untrusted' })));
  assert.throws(() => config.validateReceiverInput(input({ authorization_confirmed: false })));
  assert.throws(() => config.validateReceiverInput(input({ bank_account: { ...input().bank_account, owner_document: '12ABC34501DE35' } })));
  assert.throws(() => config.validateReceiverInput(input({ campus_id: 'all' })));
});
test('AES-GCM keeps private data encrypted and binds tenant/environment/id/revision', () => {
  const source = { tax_id: privateTax, bank_account: input().bank_account }, encrypted = codec.encryptReceiverData(source, scope, material);
  assert.equal(encrypted.includes(privateTax), false); assert.equal(encrypted.includes(account), false);
  assert.deepEqual(codec.decryptReceiverData(encrypted, scope, material), source);
  for (const other of [{ ...scope, organization_id: 'org-b' }, { ...scope, environment: 'production' }, { ...scope, id: 'another' }, { ...scope, revision: 2 }]) assert.throws(() => codec.decryptReceiverData(encrypted, other, material), error => error.status === 503);
  const tampered = JSON.parse(encrypted); tampered.tag = Buffer.alloc(16).toString('base64'); assert.throws(() => codec.decryptReceiverData(JSON.stringify(tampered), scope, material));
});
test('a configured keyring reads retained keys and always encrypts with the current key', async () => {
  const previousArn = process.env.EVENT_RECEIVER_DATA_SECRET_ARN; process.env.EVENT_RECEIVER_DATA_SECRET_ARN = 'arn:synthetic:event-receiver-data';
  try {
    const next = { purpose: 'EVENT_RECEIVER_DATA', environment: 'development', key_id: 'test-v2', key_base64: Buffer.alloc(32, 22).toString('base64'), previous_keys: { 'test-v1': material.key.toString('base64') } };
    const ring = await codec.loadReceiverDataKey('development', async () => JSON.stringify(next));
    const source = { tax_id: privateTax, bank_account: input().bank_account };
    assert.deepEqual(codec.decryptReceiverData(codec.encryptReceiverData(source, scope, material), scope, ring), source);
    assert.equal(JSON.parse(codec.encryptReceiverData(source, scope, ring)).key_id, 'test-v2');
    for (const bad of [{ ...next, purpose: 'SAAS_BILLING' }, { ...next, environment: 'production' }, { ...next, key_base64: 'bad' }, { ...next, previous_keys: { 'test-v2': material.key.toString('base64') } }]) await rejected(codec.loadReceiverDataKey('development', async () => JSON.stringify(bad)), 503);
  } finally { if (previousArn === undefined) delete process.env.EVENT_RECEIVER_DATA_SECRET_ARN; else process.env.EVENT_RECEIVER_DATA_SECRET_ARN = previousArn; }
});
test('draft save encrypts sensitive data, returns masked DTO and audits within the transaction', async () => {
  const f = fixture(), result = await f.api.save(org, null, input(), user), row = [...f.rows.values()][0];
  assert.equal(result.data.status, 'DRAFT'); assert.equal(result.data.provider_status, 'NOT_PROVISIONED'); assert.equal(result.data.payouts_enabled, false); assert.equal(result.data.revision, 1);
  for (const value of [result, f.audits, { ...row, encrypted_payload: undefined }]) { assert.equal(JSON.stringify(value).includes(privateTax), false); assert.equal(JSON.stringify(value).includes(account), false); assert.equal(JSON.stringify(value).includes('Titular financeiro restrito'), false); }
  assert.equal(f.audits[0].strict, true); assert.equal(typeof f.audits[0].executor, 'function'); assert.equal(f.audits[0].details.operator_authorization_attested, true);
  assert.deepEqual(codec.decryptReceiverData(row.encrypted_payload, { ...scope, id: row.id }, material), { tax_id: privateTax, bank_account: input().bank_account });
});
test('tenant, roles, campus and organization-default scope reject before private storage', async () => {
  const f = fixture();
  await rejected(f.api.save('org-b', null, input({ organization_id: 'org-b' }), user), 403);
  for (const role of ['LEADER', 'MEMBER', 'VOLUNTEER']) await rejected(f.api.save(org, null, input(), { ...user, role }), 403);
  const limited = { ...user, campusIds: [campus] };
  await rejected(f.api.save(org, null, input({ campus_id: 'campus-b' }), limited), 403);
  await rejected(f.api.save(org, null, input({ campus_id: null }), limited), 403);
  assert.equal(f.connections, 0); assert.equal(f.keyLoads, 0);
  await f.api.save(org, null, input(), limited); assert.equal(f.rows.size, 1);
});
test('flag missing or protected-key failure cannot persist a draft', async () => {
  const disabled = fixture({ features: async () => ({ flags: { 'events.module_enabled': true } }) });
  await rejected(disabled.api.save(org, null, input(), user), 403); assert.equal(disabled.connections, 0); assert.equal(disabled.keyLoads, 0);
  const unavailable = fixture({ keyError: new config.EventReceiverRegistryError(503, 'KEY_MISSING', 'Unavailable') });
  await rejected(unavailable.api.save(org, null, input(), user), 503); assert.equal(unavailable.connections, 0); assert.equal(unavailable.rows.size, 0);
});
test('revision checks, immutable scope, internal submission and later edit preserve truthful status', async () => {
  const f = fixture(), first = (await f.api.save(org, null, input(), user)).data;
  await rejected(f.api.save(org, first.id, input({ expected_revision: 0 }), user), 409);
  await rejected(f.api.save(org, first.id, input({ campus_id: 'campus-b', expected_revision: 1 }), user), 404);
  const submitted = (await f.api.submit(org, first.id, { organization_id: org, campus_id: campus, expected_revision: 1 }, user)).data;
  assert.equal(submitted.status, 'SUBMITTED'); assert.equal(submitted.revision, 2); assert.equal(submitted.provider_status, 'NOT_PROVISIONED'); assert.equal(submitted.payouts_enabled, false);
  assert.throws(() => codec.decryptReceiverData(f.rows.get(first.id).encrypted_payload, { ...scope, id: first.id }, material));
  const edited = (await f.api.save(org, first.id, input({ expected_revision: 2 }), user)).data;
  assert.equal(edited.status, 'DRAFT'); assert.equal(edited.revision, 3); assert.equal(edited.submitted_at, null);
  assert.equal(f.audits.length, 3);
  assert.equal(f.audits[0].details.operator_authorization_attested, true);
  assert.equal(Object.hasOwn(f.audits[1].details, 'operator_authorization_attested'), false);
  assert.equal(f.audits[2].details.operator_authorization_attested, true);
});
test('started onboarding locks registry edits without changing data, revision or audit', async () => {
  for (const state of ['PROVISIONING', 'PROVISIONING_UNCERTAIN', 'PROVISIONED']) {
    const f = fixture({ features: async () => ({ flags: { 'events.module_enabled': true, 'events.receiver_registry': true, 'events.recipient_onboarding': true } }) });
    const first = (await f.api.save(org, null, input(), user)).data;
    f.onboardingRows.push({ organization_id: org, environment: 'development', recipient_id: first.id, campus_id: campus, state });
    const before = structuredClone(f.rows.get(first.id)), auditCount = f.audits.length, callCount = f.calls.length;
    await assert.rejects(f.api.save(org, first.id, input({ expected_revision: 1, display_name: 'Alteração bloqueada' }), user), error => {
      assert.equal(error.status, 409); assert.equal(error.code, 'RECIPIENT_ONBOARDING_LOCKED');
      assert.match(error.message, /atualização assistida/); assert.match(error.message, /Nenhum dado foi alterado/); return true;
    });
    assert.deepEqual(f.rows.get(first.id), before); assert.equal(f.audits.length, auditCount);
    const attempted = f.calls.slice(callCount), lookup = attempted.find(entry => entry.sql.startsWith('SELECT state FROM event_recipient_onboarding'));
    assert.equal(attempted.some(entry => /^(UPDATE|INSERT)/.test(entry.sql)), false);
    assert.match(lookup.sql, /organization_id = \? AND environment = \? AND recipient_id = \? AND campus_id <=> \? FOR UPDATE$/);
    assert.deepEqual(lookup.params, [org, 'development', first.id, campus]);
    assert.ok(attempted.findIndex(entry => entry.sql.startsWith('SELECT * FROM event_receiver_registry')) < attempted.indexOf(lookup));
  }
});
test('new and unprovisioned drafts remain editable with onboarding enabled and isolated by tenant/environment/campus', async () => {
  const f = fixture({ features: async () => ({ flags: { 'events.module_enabled': true, 'events.receiver_registry': true, 'events.recipient_onboarding': true } }) });
  const first = (await f.api.save(org, null, input(), user)).data;
  assert.equal(f.calls.some(entry => entry.sql.includes('event_recipient_onboarding')), false);
  const own = { organization_id: org, environment: 'development', recipient_id: first.id, campus_id: campus, state: 'NOT_PROVISIONED' };
  f.onboardingRows.push(own, { ...own, organization_id: 'org-b', state: 'PROVISIONED' }, { ...own, environment: 'production', state: 'PROVISIONED' }, { ...own, campus_id: 'campus-b', state: 'PROVISIONED' }, { ...own, recipient_id: 'receiver-other', state: 'PROVISIONED' });
  const edited = (await f.api.save(org, first.id, input({ expected_revision: 1 }), user)).data;
  assert.equal(edited.revision, 2); assert.equal(edited.status, 'DRAFT'); assert.equal(f.audits.length, 2);
  f.onboardingRows.splice(0, 1);
  assert.equal((await f.api.save(org, first.id, input({ expected_revision: 2 }), user)).data.revision, 3);
});
test('split sales keep a provisioned registry locked when onboarding is off', async () => {
  const f = fixture({ features: async () => ({ flags: { 'events.module_enabled': true, 'events.receiver_registry': true, 'events.recipient_onboarding': false, 'events.split_payments': true } }) });
  const first = (await f.api.save(org, null, input(), user)).data;
  f.onboardingRows.push({ organization_id: org, environment: 'development', recipient_id: first.id, campus_id: campus, state: 'PROVISIONED' });
  const before = structuredClone(f.rows.get(first.id));
  await assert.rejects(f.api.save(org, first.id, input({ expected_revision: 1 }), user), error => error.status === 409 && error.code === 'RECIPIENT_ONBOARDING_LOCKED');
  assert.deepEqual(f.rows.get(first.id), before); assert.equal(f.audits.length, 1);
});
test('all phase two flags off or absent never query their separately installed table', async () => {
  for (const flag of [undefined, false]) {
    const f = fixture({ features: async () => ({ flags: { 'events.module_enabled': true, 'events.receiver_registry': true, ...(flag === undefined ? {} : { 'events.recipient_onboarding': flag, 'events.financial_bindings': flag, 'events.split_payments': flag, 'events.payment_inbox': flag }) } }) });
    const first = (await f.api.save(org, null, input(), user)).data;
    f.onboardingRows.push({ organization_id: org, environment: 'development', recipient_id: first.id, campus_id: campus, state: 'PROVISIONED' });
    assert.equal((await f.api.save(org, first.id, input({ expected_revision: 1 }), user)).data.revision, 2);
    assert.equal(f.calls.some(entry => entry.sql.includes('event_recipient_onboarding')), false);
  }
});
test('failed strict audit rolls the entire draft back', async () => {
  const f = fixture({ auditError: true }); await assert.rejects(f.api.save(org, null, input(), user)); assert.equal(f.rows.size, 0);
});
test('list constrains tenant, environment and allowed campuses and omits encrypted storage', async () => {
  const f = fixture(); await f.api.save(org, null, input({ campus_id: null }), user); await f.api.save(org, null, input({ campus_id: 'campus-b' }), user); await f.api.save(org, null, input(), user);
  const limited = { ...user, campusIds: [campus] }, data = await f.api.list(org, 'all', limited);
  assert.equal(data.data.length, 1); assert.equal(data.data[0].campus_id, campus); assert.equal(JSON.stringify(data).includes('encrypted_payload'), false);
  const read = f.calls.findLast(entry => entry.sql.startsWith('SELECT id,organization_id'));
  assert.match(read.sql, /organization_id = \? AND environment = \?/); assert.match(read.sql, /campus_id IN/); assert.deepEqual(read.params, [org, 'development', campus]);
  await rejected(f.api.list('org-b', 'all', limited), 403); await rejected(f.api.list(org, 'campus-b', limited), 403);
});
test('HTTP guard denies missing identity, bad scope and provider properties without raw error leakage', async () => {
  const apiResponse = (statusCode, data, headers) => ({ statusCode, body: JSON.stringify(data), headers });
  const { createEventReceiversHandler } = isolated('src/functions/eventReceivers.ts', { '../db': { apiResponse }, '../services/authMiddleware': auth, '../services/rateLimiter': {}, '../services/eventReceiverRegistryService': { EVENT_RECEIVER_ROLES: ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'] }, './corsPreflight': { corsPreflight: () => ({ statusCode: 204 }) } });
  let calls = 0;
  const handler = createEventReceiversHandler({ auth: async () => ({ user }), rate: async () => ({ allowed: true }), registry: { list: async () => ({ data: [] }), save: async (...args) => { calls++; return fixture().api.save(...args); }, submit: async () => ({}) } });
  const event = { httpMethod: 'POST', path: '/event-recipients', headers: { 'x-organization-id': org }, body: JSON.stringify(input()) };
  assert.equal((await createEventReceiversHandler({ auth: async () => ({ errorResponse: { statusCode: 401 } }) })(event)).statusCode, 401);
  assert.equal((await handler({ ...event, headers: { 'x-organization-id': 'org-b' } })).statusCode, 400);
  assert.equal((await handler({ ...event, headers: { 'x-organization-id': org, 'x-campus-id': 'campus-b' } })).statusCode, 400);
  const unsafe = await handler({ ...event, body: JSON.stringify(input({ provider_status: 'APPROVED' })) }); assert.equal(unsafe.statusCode, 400); assert.equal(unsafe.body.includes(privateTax), false);
  assert.equal(calls, 1);
});
test('migration plan stays separate, disabled and free from database or secret loading', () => {
  const migration = require('../migrate_event_receiver_registry.cjs');
  assert.equal(migration.migrationId, '20261226_001_event_receiver_registry');
  assert.equal(migration.flags['events.receiver_registry'].length > 0, true);
  assert.equal(migration.statements.length, 1);
  const historical = fs.readFileSync(path.join(root, 'migrate_event_commerce.cjs'), 'utf8');
  assert.equal(historical.includes('eventRecipientFeatures'), false);
  assert.equal(fs.readFileSync(path.join(root, 'src/config/eventFeatures.ts'), 'utf8').includes('events.receiver_registry'), false);
});
