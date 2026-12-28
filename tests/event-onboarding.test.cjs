process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
const mock = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports }; };
mock('../src/db/index.ts', { apiResponse: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }), query: async () => { throw Error('NO_REAL_DATABASE'); }, getConnection: async () => { throw Error('NO_REAL_DATABASE'); } });
mock('../src/services/eventFeatureService.ts', { eventEnvironment: () => 'development', resolveEventFeatures: async () => { throw Error('NO_REAL_FEATURE_DATABASE'); } });
mock('../src/services/auditLogService.ts', { logSecurityEvent: async () => {} });
const { createEventAsaasClient, EventAsaasFailure, loadEventAsaasPlatformConfig } = require('../src/services/eventAsaasClient.ts');
const { validateEventOnboardingProfile, providerSubaccountPayload, EventRecipientOnboardingError } = require('../src/config/eventRecipientOnboarding.ts');
const { createEventRecipientOnboardingService, safeEventOnboardingUrl, normalizeEventOnboardingDocuments } = require('../src/services/eventRecipientOnboardingService.ts');
const { encryptEventGatewayPrivate, decryptEventGatewayPrivate } = require('../src/services/eventGatewayPrivateCodec.ts');
const { createEventRecipientOnboardingRepository, recipientChargesEligible } = require('../src/services/eventRecipientOnboardingRepository.ts');
const clone = value => structuredClone(value);
const user = { userId: 'admin-a', email: 'admin@example.test', role: 'ADMIN', organizationId: 'org-a', campusIds: ['campus-a'], isSuperAdmin: false };
const scope = { organization_id: 'org-a', environment: 'development', recipient_id: 'recipient-a', campus_id: 'campus-a' };
const profile = { name: 'Organizador de teste', email: 'financeiro@example.test', mobile_phone: '11999990000', income_value_cents: 2500000,
  company_type: 'ASSOCIATION', address: 'Rua de teste', address_number: '10', complement: '', province: 'Centro', postal_code: '01001000' };
const platform = { purpose: 'EVENT_COMMERCE_GATEWAY', enabled: true, app_environment: 'development', environment: 'sandbox', account_id: 'root-account', wallet_id: 'root-wallet', api_key: 'synthetic-root-key',
  webhook_secret: 'synthetic-platform-webhook-secret-value', webhook_url: 'https://api.example.test', notification_email: 'ops@example.test', approval_reference: 'CONTRACT_TEST', onboarding_enabled: true, split_enabled: true };
const flags = { 'events.module_enabled': true, 'events.receiver_registry': true, 'events.recipient_onboarding': true };
const body = extra => ({ organization_id: 'org-a', campus_id: 'campus-a', expected_revision: 0, ...extra });
function harness() {
  const state = { row: null, registry: { revision: 2, status: 'SUBMITTED', tax_id: '11222333000181' }, actions: [], calls: [], now: Date.parse('2026-12-26T15:00:00Z'), flags: { ...flags }, requests: 0, platform: clone(platform), platformFailure: null };
  const repository = {
    source: async () => clone(state.registry),
    get: async () => state.row ? { ...clone(state.row), registry_current_revision: state.registry.revision, registry_status: state.registry.status } : null,
    mutate: async (requestedScope, context, change) => {
      assert.deepEqual(requestedScope, scope);
      if (context.expected_revision !== undefined && context.expected_revision !== (state.row?.revision || 0)) throw new EventRecipientOnboardingError(409, 'ONBOARDING_REVISION_CONFLICT', 'revision');
      const next = change(state.row ? { ...clone(state.row), registry_current_revision: state.registry.revision, registry_status: state.registry.status } : null, clone(state.registry));
      state.row = { ...clone(next), revision: (state.row?.revision || 0) + 1, registry_current_revision: state.registry.revision, registry_status: state.registry.status };
      state.actions.push(context.action); return clone(state.row);
    },
  };
  const request = async (method, path, payload) => {
    state.requests++; state.calls.push({ method, path, payload });
    if (state.failure) throw state.failure;
    if (path === '/accounts') return { id: 'child-account', walletId: 'child-wallet', cpfCnpj: '11222333000181', accessToken: { apiKey: 'synthetic-child-key' }, commercialInfoExpiration: { isExpired: false, scheduledDate: '2027-12-26 00:00:00' } };
    if (path === '/myAccount/status/') return { id: state.statusAccount || 'child-account', general: 'APPROVED', commercialInfo: 'APPROVED', documentation: 'APPROVED', bankAccountInfo: 'APPROVED' };
    if (path === '/myAccount/commercialInfo/') return { cpfCnpj: '11222333000181', commercialInfoExpiration: { isExpired: !!state.expired, scheduledDate: '2027-12-26 00:00:00' } };
    if (path === '/myAccount/documents') return { data: [{ id: 'document-a', title: 'Ata de eleição', status: 'PENDING', onboardingUrl: 'https://cadastro.asaas.com/secure-link?token=synthetic' }] };
    throw Error('UNEXPECTED_PROVIDER_PATH');
  };
  const service = createEventRecipientOnboardingService({ repository, features: async () => ({ flags: state.flags }), environment: () => 'development', platform: async () => { if (state.platformFailure) throw state.platformFailure; return state.platform; },
    client: () => ({ request }), now: () => new Date(state.now), id: () => 'attempt-a' });
  const save = () => service.saveProfile('org-a', 'recipient-a', body({ expected_revision: state.row?.revision || 0, authorization_confirmed: true, profile }), user);
  const provision = () => service.provision('org-a', 'recipient-a', body({ expected_revision: state.row?.revision || 0 }), user);
  const sync = () => service.sync('org-a', 'recipient-a', body({ expected_revision: state.row?.revision || 0 }), user);
  return { state, service, repository, save, provision, sync };
}

test('validates provider profile and emits least-privilege account creation fields, without bank or client wallet', () => {
  assert.deepEqual(validateEventOnboardingProfile(profile), profile);
  const payload = providerSubaccountPayload(profile, '11.222.333/0001-81');
  assert.equal(payload.incomeValue, 25000); assert.equal(payload.cpfCnpj, '11222333000181');
  assert.equal(payload.accessTokenConfig.permissions.some(p => p.name === 'TRANSFER'), false);
  assert.equal('bankAccount' in payload, false); assert.equal('walletId' in payload, false);
  for (const bad of [{ ...profile, wallet_id: 'attacker' }, { ...profile, mobile_phone: '123' }, { ...profile, income_value_cents: 1.2 }, { ...profile, company_type: 'MEMBER' }]) assert.throws(() => validateEventOnboardingProfile(bad));
});

test('dedicated platform secret rejects billing purpose, environment mismatch and disabled configuration', async () => {
  const previous = process.env.EVENT_COMMERCE_GATEWAY_SECRET_ARN; process.env.EVENT_COMMERCE_GATEWAY_SECRET_ARN = 'synthetic-secret-arn';
  try {
    assert.equal((await loadEventAsaasPlatformConfig('development', async () => JSON.stringify(platform))).account_id, 'root-account');
    for (const changed of [{ purpose: 'SAAS_BILLING' }, { app_environment: 'production' }, { environment: 'production' }, { enabled: false }, { webhook_url: 'http://unsafe.example.test' }]) {
      await assert.rejects(loadEventAsaasPlatformConfig('development', async () => JSON.stringify({ ...platform, ...changed })), e => e.code === 'EVENT_GATEWAY_UNAVAILABLE');
    }
  } finally { if (previous === undefined) delete process.env.EVENT_COMMERCE_GATEWAY_SECRET_ARN; else process.env.EVENT_COMMERCE_GATEWAY_SECRET_ARN = previous; }
});

test('shared client fixes provider origin, sends no invented idempotency header and sanitizes uncertain failures', async () => {
  const calls = [], client = createEventAsaasClient({ apiKey: 'synthetic-key', environment: 'sandbox', fetch: async (url, options) => { calls.push({ url, options }); return new Response('{"id":"ok"}', { status: 200 }); } });
  assert.deepEqual(await client.request('POST', '/accounts', { name: 'Demo' }), { id: 'ok' });
  assert.equal(calls[0].url, 'https://api-sandbox.asaas.com/v3/accounts'); assert.equal(calls[0].options.redirect, 'error');
  assert.equal(Object.keys(calls[0].options.headers).some(key => /idempoten/i.test(key)), false);
  await assert.rejects(client.request('GET', '//external.test'), e => e.code === 'INVALID_EVENT_GATEWAY_REQUEST'); assert.equal(calls.length, 1);
  const failing = createEventAsaasClient({ apiKey: 'synthetic-key', environment: 'sandbox', fetch: async () => { throw Error('secret-or-personal-provider-data'); } });
  await assert.rejects(failing.request('POST', '/accounts', {}), e => e.uncertain === true && !e.message.includes('secret-or-personal'));
  await assert.rejects(failing.request('GET', '/myAccount/status/'), e => e.uncertain === false);
});

test('gateway private envelope binds purpose, tenant, recipient and revision and supports retained keys', () => {
  const material = { key: Buffer.alloc(32, 1), id: 'old' }, aad = { organization_id: 'org-a', environment: 'development', id: 'recipient-a', revision: 2, purpose: 'EVENT_RECIPIENT_ONBOARDING' };
  const encrypted = encryptEventGatewayPrivate({ api_key: 'synthetic-child-key' }, aad, material);
  assert.equal(encrypted.includes('synthetic-child-key'), false);
  const rotated = { key: Buffer.alloc(32, 2), id: 'new', previousKeys: { old: material.key } };
  assert.equal(decryptEventGatewayPrivate(encrypted, aad, rotated).api_key, 'synthetic-child-key');
  for (const changed of [{ organization_id: 'org-b' }, { environment: 'production' }, { id: 'recipient-b' }, { revision: 3 }, { purpose: 'EVENT_PAYMENT_PRIVATE' }]) assert.throws(() => decryptEventGatewayPrivate(encrypted, { ...aad, ...changed }, rotated));
});

test('scope, role, flag, missing consent and stale profile stop before the provider', async () => {
  const h = harness();
  await assert.rejects(h.service.saveProfile('org-b', 'recipient-a', { ...body({ profile, authorization_confirmed: true }), organization_id: 'org-b' }, user), e => e.status === 403);
  await assert.rejects(h.service.get('org-a', 'recipient-a', 'campus-a', { ...user, role: 'MEMBER' }), e => e.status === 403);
  await assert.rejects(h.service.get('org-a', 'recipient-a', null, user), e => e.status === 403);
  await assert.rejects(h.service.get('org-a', 'recipient-a', 'campus-a', undefined), e => e.status === 401);
  await assert.rejects(h.service.saveProfile('org-a', 'recipient-a', body({ profile }), user), e => e.code === 'ONBOARDING_AUTHORIZATION_REQUIRED');
  h.state.flags['events.recipient_onboarding'] = false; await assert.rejects(h.save(), e => e.code === 'EVENT_ONBOARDING_DISABLED');
  h.state.flags['events.recipient_onboarding'] = true; await h.save(); h.state.registry.revision++;
  await assert.rejects(h.provision(), e => e.code === 'ONBOARDING_REGISTRY_CHANGED'); assert.equal(h.state.requests, 0);
});

test('missing or disabled principal configuration allows profile preparation without exposing or requesting provisioning', async () => {
  for (const mode of ['missing', 'disabled', 'onboarding-disabled']) {
    const h = harness();
    if (mode === 'missing') h.state.platformFailure = new EventAsaasFailure('EVENT_GATEWAY_UNAVAILABLE', false);
    if (mode === 'disabled') h.state.platform.enabled = false;
    if (mode === 'onboarding-disabled') h.state.platform.onboarding_enabled = false;
    const initial = await h.service.get('org-a', 'recipient-a', 'campus-a', user);
    assert.equal(initial.data.platform_onboarding_ready, false); assert.equal(initial.data.can_provision, false);
    const saved = await h.save();
    assert.equal(saved.data.profile_complete, true); assert.equal(saved.data.platform_onboarding_ready, false); assert.equal(saved.data.can_provision, false);
    assert.equal(saved.data.state, 'NOT_PROVISIONED'); assert.equal(h.state.row.private_data.profile.name, profile.name);
    const current = await h.service.get('org-a', 'recipient-a', 'campus-a', user);
    assert.equal(current.data.can_provision, false);
    await assert.rejects(h.provision(), error => ['EVENT_GATEWAY_UNAVAILABLE', 'EVENT_ONBOARDING_UNAVAILABLE'].includes(error.code));
    assert.equal(h.state.requests, 0); assert.equal(h.state.actions.includes('START_EVENT_RECIPIENT_PROVISIONING'), false);
    const publicData = JSON.stringify(current);
    for (const sensitive of [platform.api_key, platform.account_id, platform.wallet_id, platform.webhook_secret, profile.email]) assert.equal(publicData.includes(sensitive), false);
  }
});

test('principal readiness releases only a current submitted profile and preserves uncertain state when disabled later', async () => {
  const h = harness(); h.state.platform.onboarding_enabled = false;
  await h.save(); h.state.platform.onboarding_enabled = true;
  const ready = await h.service.get('org-a', 'recipient-a', 'campus-a', user);
  assert.equal(ready.data.platform_onboarding_ready, true); assert.equal(ready.data.can_provision, true);
  h.state.failure = new EventAsaasFailure('EVENT_GATEWAY_COMMUNICATION_FAILED', true);
  await assert.rejects(h.provision(), error => error.code === 'ONBOARDING_RECONCILIATION_REQUIRED');
  h.state.platform.onboarding_enabled = false;
  const uncertain = await h.service.get('org-a', 'recipient-a', 'campus-a', user);
  assert.equal(uncertain.data.platform_onboarding_ready, false); assert.equal(uncertain.data.can_provision, false);
  assert.equal(uncertain.data.state, 'PROVISIONING_UNCERTAIN'); assert.equal(h.state.requests, 1);
});

test('disabled principal readiness does not block authoritative synchronization of an existing subaccount', async () => {
  const h = harness(); await h.save(); await h.provision(); h.state.now += 16000;
  h.state.platformFailure = new EventAsaasFailure('EVENT_GATEWAY_UNAVAILABLE', false);
  const synced = await h.sync();
  assert.equal(synced.data.state, 'PROVISIONED'); assert.equal(synced.data.platform_onboarding_ready, false);
  assert.equal(synced.data.can_provision, false); assert.equal(synced.data.charges_eligible, true);
});

test('provisioning claims once, stores one-time nested API key and derives a recipient-scoped webhook token', async () => {
  const h = harness(); await h.save(); const response = await h.provision();
  assert.equal(response.data.state, 'PROVISIONED'); assert.equal(response.data.charges_eligible, false); assert.equal(response.data.payouts_enabled, false);
  assert.equal(JSON.stringify(response).includes('synthetic-child-key'), false); assert.equal(JSON.stringify(response).includes('financeiro@example.test'), false);
  assert.equal(h.state.row.private_data.credentials.api_key, 'synthetic-child-key');
  const webhook = h.state.calls[0].payload.webhooks[0];
  assert.equal(webhook.url, 'https://api.example.test/event-payments/recipients/org-a/recipient-a/webhook');
  assert.equal(webhook.authToken.length, 64); assert.notEqual(webhook.authToken, platform.webhook_secret);
  assert.equal(webhook.authToken, h.state.row.private_data.credentials.webhook_secret);
  await assert.rejects(h.provision(), e => e.code === 'ONBOARDING_ALREADY_STARTED'); assert.equal(h.state.requests, 1);
});

test('uncertain provisioning cannot create a second account on retry', async () => {
  const h = harness(); await h.save(); h.state.failure = new EventAsaasFailure('EVENT_GATEWAY_COMMUNICATION_FAILED', true);
  await assert.rejects(h.provision(), e => e.code === 'ONBOARDING_RECONCILIATION_REQUIRED');
  assert.equal(h.state.row.state, 'PROVISIONING_UNCERTAIN'); assert.ok(h.state.row.private_data.provisioning_webhook_secret);
  await assert.rejects(h.provision(), e => e.code === 'ONBOARDING_ALREADY_STARTED'); assert.equal(h.state.requests, 1);
});

test('definite provider validation failure allows an explicit revised retry, without fabricated account approval', async () => {
  const h = harness(); await h.save(); h.state.failure = new EventAsaasFailure('EVENT_GATEWAY_HTTP_400', false, 400);
  await assert.rejects(h.provision(), e => e.code === 'ONBOARDING_PROVIDER_REJECTED');
  assert.equal(h.state.row.state, 'NOT_PROVISIONED'); assert.equal(h.state.row.account_id, null);
  h.state.failure = null; await h.save(); const result = await h.provision(); assert.equal(result.data.state, 'PROVISIONED'); assert.equal(result.data.charges_eligible, false);
});

test('account sync waits fifteen seconds for documents, validates identity and annual expiry, and separates approval dimensions', async () => {
  const h = harness(); await h.save(); await h.provision(); await h.sync();
  assert.equal(h.state.calls.some(call => call.path === '/myAccount/documents'), false);
  h.state.now += 16000; const refreshed = await h.sync();
  assert.equal(refreshed.data.charges_eligible, true); assert.equal(refreshed.data.documents[0].title, 'Ata de eleição');
  assert.equal(JSON.stringify(refreshed).includes('synthetic-child-key'), false);
  h.state.expired = true; assert.equal((await h.sync()).data.charges_eligible, false);
  h.state.expired = false; h.state.registry.revision++; h.state.registry.status = 'DRAFT'; assert.equal((await h.sync()).data.charges_eligible, false);
});

test('failed account refresh blocks new sales while trusted internal sync remains usable with sales flags disabled', async () => {
  const h = harness(); await h.save(); await h.provision(); h.state.now += 16000; await h.sync();
  assert.equal(recipientChargesEligible(h.state.row, h.state.now), true);
  h.state.failure = new EventAsaasFailure('EVENT_GATEWAY_HTTP_503', false, 503);
  await assert.rejects(h.sync(), e => e.code === 'ONBOARDING_SYNC_FAILED'); assert.equal(recipientChargesEligible(h.state.row, h.state.now), false);
  h.state.failure = null; h.state.flags = {};
  assert.equal((await h.service.refreshInternal(scope, 'child-account')).data.charges_eligible, true);
  await assert.rejects(h.service.refreshInternal(scope, 'other-account'), e => e.status === 403);
});

test('onboarding links remain HTTPS and provider-owned; foreign or credential-bearing URLs are not returned', () => {
  assert.ok(safeEventOnboardingUrl('https://cadastro.asaas.com/secure?token=synthetic'));
  for (const url of ['http://asaas.com/', 'https://asaas.com.attacker.test/', 'https://attacker.test/', 'https://user:pass@asaas.com/', 'javascript:alert(1)']) assert.equal(safeEventOnboardingUrl(url), null);
  const data = normalizeEventOnboardingDocuments({ data: [{ id: 'document-a', status: 'FUTURE_STATUS', title: 'Ata', onboardingUrl: 'https://attacker.test' }] });
  assert.equal(data[0].status, 'UNKNOWN'); assert.equal(data[0].onboarding_url, null);
});

test('issuer runtime preserves frozen existing-order access after registry changes without permitting new sales', async () => {
  const h = harness(); await h.save(); await h.provision(); h.state.now += 16000; await h.sync();
  const material = { key: Buffer.alloc(32, 7), id: 'test' }, record = h.state.row;
  const row = { ...record, registry_current_revision: record.registry_revision + 1, registry_status: 'DRAFT', status_json: record.account_status,
    encrypted_payload: encryptEventGatewayPrivate(record.private_data, { organization_id: record.organization_id, environment: record.environment, id: record.recipient_id, revision: record.revision, purpose: 'EVENT_RECIPIENT_ONBOARDING' }, material) };
  const repository = createEventRecipientOnboardingRepository({ key: async () => material, now: () => new Date(h.state.now), read: async (sql, params) => {
    assert.ok(sql.includes('o.organization_id = ?')); assert.deepEqual(params, ['org-a', 'development', 'recipient-a']); return { rows: [row] };
  } });
  await assert.rejects(repository.getIssuerRuntime('org-a', 'recipient-a', 'development'), e => e.code === 'EVENT_ISSUER_NOT_APPROVED');
  const runtime = await repository.getIssuerRuntime('org-a', 'recipient-a', 'development', { forExistingOrder: true, expectedAccountId: 'child-account' });
  assert.equal(runtime.account_id, 'child-account'); assert.equal(runtime.charges_eligible, false); assert.equal(runtime.onboarding_revision, record.revision);
  await assert.rejects(repository.getIssuerRuntime('org-a', 'recipient-a', 'development', { forExistingOrder: true, expectedAccountId: 'different-account' }), e => e.status === 403);
});

test('onboarding status transaction rejects a stale worker fence before updating account state', async () => {
  const { encryptReceiverData } = require('../src/services/eventReceiverDataCodec.ts');
  const h = harness(); await h.save(); await h.provision();
  const material = { key: Buffer.alloc(32, 4), id: 'test' }, record = h.state.row, calls = [];
  const row = { ...record, status_json: null,
    encrypted_payload: encryptEventGatewayPrivate(record.private_data, { organization_id: 'org-a', environment: 'development', id: 'recipient-a', revision: record.revision, purpose: 'EVENT_RECIPIENT_ONBOARDING' }, material) };
  const registryPrivate = { tax_id: '11222333000181', bank_account: { bank_code: '001', owner_name: 'Teste', owner_document: '11222333000181', agency: '1', account: '1', account_digit: '1', account_type: 'CHECKING' } };
  let rollbacks = 0;
  const repository = createEventRecipientOnboardingRepository({ key: async () => material, connection: async () => ({ beginTransaction: async () => {}, commit: async () => {}, rollback: async () => rollbacks++, release() {}, query: async (sql, params) => {
    calls.push({ sql, params }); assert.equal((sql.match(/\?/g) || []).length, params.length);
    if (sql.includes('FROM event_receiver_registry')) return [[{ revision: 2, status: 'SUBMITTED', encrypted_payload: encryptReceiverData(registryPrivate, { organization_id: 'org-a', environment: 'development', id: 'recipient-a', revision: 2 }, material) }]];
    if (sql.includes('FROM event_recipient_onboarding')) return [[row]];
    if (sql.includes('FROM event_recipient_refresh_events')) { assert.ok(sql.includes('lease_until > ?')); assert.ok(sql.includes('lease_token = ?')); return [[]]; }
    throw Error('No update is allowed after a lost fence');
  } }) });
  await assert.rejects(repository.mutate(scope, { expected_revision: record.revision, action: 'SYNC', refresh_fence: { provider_event_id: 'evt-a', lease_token: 'expired-token' } }, current => current), e => e.code === 'ONBOARDING_REFRESH_LEASE_LOST');
  assert.equal(rollbacks, 1); assert.equal(calls.some(call => call.sql.startsWith('UPDATE')), false);
});
