delete process.env.ASAAS_API_KEY;
process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const jose = require('jose');
const issuer = 'https://cognito-idp.us-east-2.amazonaws.com/us-east-2_test';
process.env.USER_POOL_ID = 'us-east-2_test';
process.env.USER_POOL_CLIENT_ID = 'test-client';
let privateKey, publicJwk, token;
let member, calls, dbQuery, connection;
const dbPath = require.resolve('../src/db/index.ts');
const response = (statusCode, body) => ({ statusCode, body: JSON.stringify(body) });
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
  apiResponse: response,
  query: async (sql, params = []) => { assert.equal((sql.match(/\?/g) || []).length, params.length, 'SQL parameter count: ' + sql); calls.push({ sql, params }); const result = await dbQuery(sql, params); if (sql.includes('FROM organizations')) { return { rows: result.rows.length ? result.rows.map(row => ({ id: params[0], plan: 'PRO', status: 'ACTIVE', ...row })) : [{ id: params[0], plan: 'PRO', status: 'ACTIVE' }] }; } return result; },
  getConnection: async () => connection
}};
const josePath = require.resolve('jose');
require.cache[josePath].exports = { ...jose, createRemoteJWKSet: url => {
  assert.equal(url.href, issuer + '/.well-known/jwks.json');
  return jose.createLocalJWKSet({ keys: [publicJwk] });
}};
require('@aws-sdk/client-cognito-identity-provider').CognitoIdentityProviderClient.prototype.send = async () => { throw new Error('Unexpected external Cognito call in security tests'); };
const auth = require('../src/services/authMiddleware.ts');
const { getVerifiedClaims } = require('../src/services/tokenVerifier.ts');
const pdv = require('../src/functions/pdv_orders.ts');
const tickets = require('../src/functions/tickets.ts');
const prayers = require('../src/functions/prayers.ts');
const financial = require('../src/functions/financial.ts');
const kids = require('../src/functions/kids.ts');
const gateway = require('../src/functions/pagarmeSettings.ts');
const members = require('../src/functions/members.ts');
const secretariat = require('../src/functions/secretariat.ts');
const secretariatPhase2 = require('../src/functions/secretariatPhase2.ts');
const publicDocumentVerification = require('../src/functions/publicDocumentVerification.ts');
const ministries = require('../src/functions/ministries.ts');
const { handleAsaasWebhook } = require('../src/functions/asaasWebhook.ts');
const event = (body = {}, overrides = {}) => ({ headers: { Authorization: `Bearer ${token}`, 'x-organization-id': 'org-a' }, body: JSON.stringify(body), requestContext: { http: { sourceIp: '127.0.0.1' } }, queryStringParameters: {}, pathParameters: {}, ...overrides });
const sign = async (payload = {}, options = {}) => new jose.SignJWT({ token_use: 'id', email: 'member@example.org', email_verified: true, ...payload }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject('cognito-sub').setIssuer(options.issuer || issuer).setAudience(options.aud || 'test-client').setIssuedAt().setExpirationTime(options.exp || '5m').sign(privateKey);
function reset() {
  calls = [];
  member = { id: 'member-a', email: 'member@example.org', name: 'Membro', role: 'MEMBER', status: 'ACTIVE', organization_id: 'org-a', campus_id: 'campus_sede', operational_permissions: '[]' };
  dbQuery = async sql => ({ rows: sql.includes('FROM members') ? [member] : sql.includes('FROM campuses') ? [{id:'campus_sede'}] : [] });
}
function transaction(query) {
  const state = { commits: 0, rollbacks: 0, releases: 0, writes: [] };
  connection = { query: async (sql, params) => { if (/^\s*(INSERT|UPDATE|DELETE)\b/.test(sql)) state.writes.push({ sql, params }); return [await query(sql, params)]; }, beginTransaction: async () => {}, commit: async () => { state.commits++; }, rollback: async () => { state.rollbacks++; }, release: () => { state.releases++; } };
  return state;
}
before(async () => {
  const keys = await jose.generateKeyPair('RS256'); privateKey = keys.privateKey;
  publicJwk = { ...await jose.exportJWK(keys.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
  token = await sign();
});
test('Cognito: signed identity succeeds; forged payload and fabricated gateway claims fail', async () => {
  reset(); assert.equal((await auth.requireAuth(event())).user.userId, 'member-a');
  const forged = `e30.${Buffer.from(JSON.stringify({ sub: 'cognito-sub', email: member.email, exp: 9999999999 })).toString('base64url')}.fake`;
  assert.equal(await getVerifiedClaims(event({}, { headers: { Authorization: 'Bearer ' + forged } })), null);
  assert.equal(await getVerifiedClaims(event({}, { headers: {}, requestContext: { authorizer: { jwt: { claims: { sub: 'cognito-sub' } } } } })), null);
});
test('Cognito rejects wrong issuer, audience, token use and expired signatures', async () => {
  reset();
  for (const value of [await sign({}, { issuer: 'https://attacker.example' }), await sign({}, { aud: 'another-client' }), await sign({ token_use: 'refresh' }), await sign({}, { exp: Math.floor(Date.now() / 1000) - 60 })]) {
    assert.equal(await getVerifiedClaims(event({}, { headers: { Authorization: 'Bearer ' + value } })), null);
  }
});
test('Email and org_master membership do not grant master privileges; inactive identities fail', async () => {
  reset(); member.email = 'admin@faithhub.com'; member.organization_id = 'org_master';
  assert.equal((await auth.getAuthenticatedUser(event())).isSuperAdmin, false);
  member.status = 'Inativo'; assert.equal(await auth.getAuthenticatedUser(event()), null);
  reset(); dbQuery = async () => ({ rows: [member, { ...member, id: 'duplicate' }] });
  assert.equal(await auth.getAuthenticatedUser(event()), null);
});
test('Studio ministry scope exposes all ministries only to tenant administrators', async () => {
  reset();
  assert.equal((await ministries.listMinistries(event({}, { headers: {} }))).statusCode, 401);

  member.role = 'LEADER';
  dbQuery = async sql => ({ rows: sql.includes('FROM members\n') ? [member] : [] });
  const leaderResult = await ministries.listMinistries(event({}, { queryStringParameters: { organization_id: 'org-a', scope: 'manage' } }));
  assert.equal(leaderResult.statusCode, 200);
  const leaderList = calls.find(call => call.sql.includes('FROM ministries m'));
  assert.match(leaderList.sql, /m\.leader_id = \?/);
  assert.ok(leaderList.params.includes('member-a'));
  assert.ok(leaderList.params.includes('org-a'));

  reset();
  member.role = 'ADMIN';
  dbQuery = async sql => ({ rows: sql.includes('FROM members\n') ? [member] : [] });
  const adminResult = await ministries.listMinistries(event({}, { queryStringParameters: { organization_id: 'org-a', scope: 'manage' } }));
  assert.equal(adminResult.statusCode, 200);
  const adminList = calls.find(call => call.sql.includes('FROM ministries m'));
  assert.doesNotMatch(adminList.sql, /AND m\.leader_id = \?/);
});
test('Ministry detail reads reject unrelated leaders and limit schedules to participants', async () => {
  reset();
  member.role = 'LEADER';
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') ? [member] :
    sql.includes('FROM ministries WHERE') ? [{ id: 'ministry-a', organization_id: 'org-a', leader_id: 'another-leader' }] : []
  });
  const deniedVolunteers = await ministries.listMinistryVolunteers(event({}, { pathParameters: { id: 'ministry-a' } }));
  assert.equal(deniedVolunteers.statusCode, 403);
  assert.ok(!calls.some(call => call.sql.includes('FROM ministry_volunteers mv')));

  reset();
  member.role = 'VOLUNTEER';
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') ? [member] :
    sql.includes('FROM ministries WHERE') ? [{ id: 'ministry-a', organization_id: 'org-a', leader_id: 'another-leader' }] :
    sql.includes('SELECT id FROM ministry_volunteers') ? [] : []
  });
  const deniedSchedules = await ministries.listSchedules(event({}, { pathParameters: { id: 'ministry-a' } }));
  assert.equal(deniedSchedules.statusCode, 403);

  reset();
  member.role = 'VOLUNTEER';
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') ? [member] :
    sql.includes('FROM ministries WHERE') ? [{ id: 'ministry-a', organization_id: 'org-a', leader_id: 'another-leader' }] :
    sql.includes('SELECT id FROM ministry_volunteers') ? [{ id: 'volunteer-a' }] : []
  });
  const participantSchedules = await ministries.listSchedules(event({}, { pathParameters: { id: 'ministry-a' } }));
  assert.equal(participantSchedules.statusCode, 200);
  const scheduleList = calls.find(call => call.sql.includes('FROM service_schedules ss'));
  assert.match(scheduleList.sql, /ss\.organization_id = \?/);
  assert.ok(scheduleList.params.includes('org-a'));
});
test('PDV recalculates prices and keeps payment pending despite manipulated client values', async () => {
  reset();
  const state = transaction(async sql => sql.includes('FROM pdv_products') ? [{ id: 'product-a', name: 'Livro', price: '19.90', track_inventory: 0 }] : []);
  const result = await pdv.createOrder(event({ organization_id: 'org-a', user_name: 'Membro', payment_method: 'PIX', payment_status: 'PAID', total_price: 0.01, items_json: [{ id: 'product-a', qty: 2, price: 0.01 }] }));
  assert.equal(result.statusCode, 201); const body = JSON.parse(result.body);
  assert.equal(body.total_price, 39.8); assert.equal(body.payment_status, 'PENDING');
  const insert = state.writes.find(call => call.sql.includes('INSERT INTO pdv_orders'));
  assert.equal(insert.params[5], 'PENDING'); assert.equal(insert.params[9], 39.8);
});
test('PDV rejects card, negative quantities, foreign products and cross-tenant checkout', async () => {
  for (const [body, expected] of [[{ payment_method: 'CREDIT_CARD' }, 409], [{ items_json: [{ id: 'p', qty: -1 }] }, 400], [{ items_json: [{ id: 'other-tenant-product', qty: 1 }] }, 400], [{ organization_id: 'org-b' }, 403]]) {
    reset();
    const state = transaction(async () => []);
    const result = await pdv.createOrder(event({ organization_id: 'org-a', user_name: 'Membro', payment_method: 'PIX', items_json: [{ id: 'p', qty: 1 }], ...body }));
    assert.equal(result.statusCode, expected); assert.ok(!calls.some(call => call.sql.includes('INSERT INTO pdv_orders')));
    assert.ok(!state.writes.some(call => call.sql.includes('INSERT INTO pdv_orders')));
  }
});
test('Orders require authentication and ordinary members cannot select another owner', async () => {
  reset(); assert.equal((await pdv.getOrders(event({}, { headers: {} }))).statusCode, 401);
  await pdv.getOrders(event({}, { queryStringParameters: { user_id: 'victim' } }));
  const list = calls.find(call => call.sql.startsWith('SELECT * FROM pdv_orders'));
  assert.ok(list.params.includes('member-a')); assert.ok(!list.params.includes('victim'));
});
test('Tickets reject an exhausted or foreign lot without committing or emitting an admission', async () => {
  for (const lots of [[], [{ id: 'lot-a', price: 15, available_capacity: 0 }]]) {
    reset(); const baseQuery = dbQuery;
    dbQuery = async (sql, params) => sql.includes('SELECT campus_id FROM events') ? { rows: [{ campus_id: 'campus_sede' }] } : baseQuery(sql, params);
    const state = transaction(async sql => sql.includes('FROM events WHERE') ? [{ id: 'event-a', organization_id: 'org-a' }] : sql.includes('FROM event_lots') ? lots : []);
    const result = await tickets.checkout(event({ event_id: 'event-a', lot_id: 'lot-a', organization_id: 'org-a', payment_method: 'PIX' }));
    assert.equal(result.statusCode, 409); assert.equal(state.commits, 0); assert.equal(state.writes.length, 0); assert.equal(state.releases, 1);
  }
});
test('Legacy checkout refuses unbacked paid registration and immediately releases only a free admission', async () => {
  for (const price of [20, 0]) {
    reset(); const baseQuery = dbQuery;
    dbQuery = async (sql, params) => sql.includes('SELECT campus_id FROM events') ? { rows: [{ campus_id: 'campus_sede' }] } : baseQuery(sql, params);
    const state = transaction(async sql => sql.includes('FROM events WHERE') ? [{ id: 'event-a', organization_id: 'org-a' }] : sql.includes('FROM event_lots') ? [{ id: 'lot-a', price, available_capacity: 1 }] : { affectedRows: 1 });
    const result = await tickets.checkout(event({ event_id: 'event-a', organization_id: 'org-a', payment_method: 'PIX', user_id: 'victim' }));
    if (price) { assert.equal(result.statusCode, 409); assert.equal(state.writes.length, 0); assert.equal(state.commits, 0); assert.equal(state.releases, 1); continue; }
    assert.equal(result.statusCode, 201); assert.equal(JSON.parse(result.body).status, 'PAID');
    assert.equal(state.writes.find(x => x.sql.includes('INSERT INTO event_tickets')).params[3], 'member-a'); assert.equal(state.commits, 1); assert.equal(state.releases, 1);
  }
});
test('legacy checkout cannot reopen paused, archived, automatically closed or UTC-reviewed lots with commerce off', async () => {
  for (const advanced of [{ status: 'PAUSED' }, { status: 'ARCHIVED' }, { status: '' }, { auto_closed_at: '2026-12-15 10:00:00' }, { sales_window_version: 2 }, { sales_window_version: 0 }]) {
    reset(); const baseQuery = dbQuery;
    dbQuery = async (sql, params) => sql.includes('SELECT campus_id FROM events') ? { rows: [{ campus_id: 'campus_sede' }] } : baseQuery(sql, params);
    let selection;
    const state = transaction(async sql => {
      if (sql.includes('FROM events WHERE')) return [{ id: 'event-a', organization_id: 'org-a' }];
      if (sql.includes('FROM event_lots')) {
        selection = sql;
        // Deliberately return the forbidden row even though the SQL filters it:
        // the locked-row guard must reject it before stock or credential writes.
        return [{ id: 'lot-a', price: 0, available_capacity: 1, ...advanced }];
      }
      return { affectedRows: 1 };
    });
    assert.equal((await tickets.checkout(event({ event_id: 'event-a', lot_id: 'lot-a', organization_id: 'org-a' }))).statusCode, 409);
    assert.match(selection, /COALESCE\(l\.status, 'ACTIVE'\) = 'ACTIVE'/);
    assert.match(selection, /l\.auto_closed_at IS NULL/);
    assert.match(selection, /COALESCE\(l\.sales_window_version, 1\) = 1/);
    assert.equal(state.commits, 0); assert.equal(state.rollbacks, 1); assert.equal(state.writes.length, 0); assert.equal(state.releases, 1);
  }
});
test('legacy checkout preserves active v1 and absent or null legacy defaults with commerce off', async () => {
  for (const legacy of [{}, { status: 'ACTIVE', auto_closed_at: null, sales_window_version: 1 }, { status: null, auto_closed_at: null, sales_window_version: null }]) {
    reset(); const baseQuery = dbQuery;
    dbQuery = async (sql, params) => sql.includes('SELECT campus_id FROM events') ? { rows: [{ campus_id: 'campus_sede' }] } : baseQuery(sql, params);
    const state = transaction(async sql => sql.includes('FROM events WHERE') ? [{ id: 'event-a', organization_id: 'org-a' }] : sql.includes('FROM event_lots') ? [{ id: 'lot-a', price: 0, available_capacity: 1, ...legacy }] : { affectedRows: 1 });
    const result = await tickets.checkout(event({ event_id: 'event-a', lot_id: 'lot-a', organization_id: 'org-a' }));
    assert.equal(result.statusCode, 201); assert.equal(JSON.parse(result.body).status, 'PAID');
    assert.equal(state.commits, 1); assert.equal(state.rollbacks, 0); assert.equal(state.writes.filter(write => write.sql.includes('INSERT INTO event_tickets')).length, 1); assert.equal(state.releases, 1);
  }
});
test('Scanner refuses canceled tickets and MEMBER role', async () => {
  reset(); let state = transaction(async () => []);
  assert.equal((await tickets.scanTicket(event({ token: 'code' }))).statusCode, 403);
  member.role = 'VOLUNTEER'; state = transaction(async sql => sql.includes('SELECT t.*') ? [{ id: 't', organization_id: 'org-a', status: 'CANCELED' }] : []);
  assert.equal((await tickets.scanTicket(event({ token: 'code' }))).statusCode, 409); assert.equal(state.writes.length, 0);
});
test('Ticket listing ignores email, phone and user_id supplied by another person', async () => {
  reset(); await tickets.myTickets(event({}, { queryStringParameters: { email: 'victim@example.org', phone: '123', user_id: 'victim' } }));
  const query = calls.find(call => call.sql.includes('FROM event_tickets'));
  assert.deepEqual(query.params, ['org-a', 'org-a', 'member-a']);
  assert.equal((await tickets.getTicketPass(event({}, { headers: {}, pathParameters: { id: 't' } }))).statusCode, 401);
});
test('legacy ticket history and pass use supported event image columns and verified owner scope with sales off', async () => {
  // Public schema contract fixture: image_url exists; cover_url does not. This
  // rejects unknown event projections instead of returning rows for any SQL.
  const eventColumns = new Set(['id', 'organization_id', 'title', 'description', 'start_date', 'location', 'image_url']);
  for (const image of ['https://media.example.test/event.jpg', null]) {
    reset();
    dbQuery = async (sql, params) => {
      if (sql.includes('FROM members')) return { rows: [member] };
      if (!sql.includes('FROM event_tickets')) return { rows: [] };
      for (const [, column] of sql.matchAll(/\be\.(\w+)/g)) assert.ok(eventColumns.has(column), 'Unknown events column: ' + column);
      assert.match(sql, /e\.image_url AS event_image/);
      assert.deepEqual(params.slice(0, 3), ['org-a', 'org-a', 'member-a']);
      return { rows: [{ id: 'legacy-ticket', user_id: 'member-a', organization_id: 'org-a', event_title: 'Evento legado', event_date: '2026-12-30 10:00:00', event_description: 'Descrição', event_location: 'Local', event_image: image, short_code: 'FH-123456', attendee_name: 'Participante', status: 'PAID' }] };
    };
    const listing = await tickets.myTickets(event({}, { queryStringParameters: { organization_id: 'org-a', user_id: 'other-user' } }));
    assert.equal(listing.statusCode, 200); assert.equal(JSON.parse(listing.body).data[0].event_image, image);
    const pass = await tickets.getTicketPass(event({}, { pathParameters: { id: 'legacy-ticket' } }));
    assert.equal(pass.statusCode, 200); assert.equal(JSON.parse(pass.body).data.event_image, image);
    assert.deepEqual(calls.find(call => call.sql.includes('LIMIT 1') && call.sql.includes('FROM event_tickets')).params, ['org-a', 'org-a', 'member-a', 'legacy-ticket', 'legacy-ticket']);
    assert.ok(!calls.some(call => /tenant_feature_flags|INSERT|UPDATE|DELETE/.test(call.sql)));
    const count = calls.length;
    assert.equal((await tickets.myTickets(event({}, { queryStringParameters: { organization_id: 'org-b' } }))).statusCode, 403);
    assert.ok(calls.slice(count).every(call => !call.sql.includes('FROM event_tickets')));
  }
});
test('Public prayer listing cannot adopt another identity to read confidential requests', async () => {
  reset(); await prayers.getPrayers(event({}, { headers: {}, queryStringParameters: { organization_id: 'org-a', user_id: 'victim' } }));
  const query = calls.find(call => call.sql.includes('FROM prayers p'));
  assert.ok(query.sql.includes("p.privacy = 'PUBLIC'")); assert.ok(!query.params.includes('victim'));
  assert.equal((await prayers.submitTestimony(event({ testimony_text: 'Alterado' }, { headers: {}, pathParameters: { id: 'victim-prayer' } }))).statusCode, 401);
});
test('Tenant cannot settle SaaS invoices and another tenant invoice is hidden', async () => {
  reset(); member.role = 'ADMIN';
  assert.equal((await financial.paySaasInvoice(event({}, { pathParameters: { id: 'foreign' } }))).statusCode, 404);
  dbQuery = async sql => ({ rows: sql.includes('FROM members') ? [member] : [{ id: 'own' }] });
  assert.equal((await financial.paySaasInvoice(event({}, { pathParameters: { id: 'own' } }))).statusCode, 409);
  assert.ok(!calls.some(call => /UPDATE saas_invoices/.test(call.sql)));
});
test('Kids status uses the authenticated parent, and children cannot be edited anonymously', async () => {
  reset(); await kids.getParentStatus(event({}, { queryStringParameters: { organization_id: 'org-a', phone: 'victim-phone', parent_member_id: 'victim' } }));
  const query = calls.find(call => call.sql.includes('FROM kids_checkins c'));
  assert.deepEqual(query.params, ['org-a', 'member-a']);
  assert.equal((await kids.saveChild(event({}, { headers: {} }))).statusCode, 401);
});
test('Self-registration cannot mutate accounts without a verified Cognito identity', async () => {
  reset(); const result = await members.selfRegister(event({ email: 'victim@example.org' }, { headers: {} }));
  assert.equal(result.statusCode, 401); assert.equal(calls.length, 0);
});
test('Asaas webhook fails closed when its secret is missing or invalid', async () => {
  reset(); const original = process.env.ASAAS_WEBHOOK_SECRET;
  const originalKey = process.env.ASAAS_API_KEY;
  const { resetAsaasConfigCache } = require('../src/services/asaasConfig.ts');
  delete process.env.ASAAS_WEBHOOK_SECRET;
  delete process.env.ASAAS_API_KEY;
  resetAsaasConfigCache();
  assert.equal((await handleAsaasWebhook(event({ event: 'PAYMENT_RECEIVED' }))).statusCode, 503);
  process.env.ASAAS_WEBHOOK_SECRET = 'expected';
  process.env.ASAAS_API_KEY = 'test-key';
  resetAsaasConfigCache();
  assert.equal((await handleAsaasWebhook(event({ event: 'PAYMENT_RECEIVED' }))).statusCode, 401);
  if (original === undefined) delete process.env.ASAAS_WEBHOOK_SECRET; else process.env.ASAAS_WEBHOOK_SECRET = original;
  if (originalKey === undefined) delete process.env.ASAAS_API_KEY; else process.env.ASAAS_API_KEY = originalKey;
  resetAsaasConfigCache();
  assert.equal(calls.length, 0);
});

test('Asaas webhook accepts documented event ids and queues checkout events', async () => {
  reset();
  const originalSecret = process.env.ASAAS_WEBHOOK_SECRET;
  const originalKey = process.env.ASAAS_API_KEY;
  const originalQueue = process.env.SAAS_OPERATIONS_QUEUE_URL;
  const { SQSClient } = require('@aws-sdk/client-sqs');
  const originalSend = SQSClient.prototype.send;
  const { resetAsaasConfigCache } = require('../src/services/asaasConfig.ts');
  process.env.ASAAS_WEBHOOK_SECRET = 'expected';
  process.env.ASAAS_API_KEY = 'test-key';
  process.env.SAAS_OPERATIONS_QUEUE_URL = 'https://sqs.us-east-2.amazonaws.com/123/test';
  resetAsaasConfigCache();
  SQSClient.prototype.send = async () => ({});
  dbQuery = async () => ({ rows: { affectedRows: 1 } });
  try {
    const result = await handleAsaasWebhook(event({
      id: 'evt_37260be8159d4472b4458d3de13efc2d&15370',
      event: 'CHECKOUT_PAID',
      checkout: { id: '6bb2de01-af90-4e2c-a501-c40fe65c6b9c', customer: 'cus_000209233951' }
    }, { headers: { 'asaas-access-token': 'expected' } }));
    assert.equal(result.statusCode, 200);
    const insert = calls.find(call => call.sql.includes('INSERT IGNORE INTO asaas_webhook_events'));
    assert.equal(insert.params[0], 'evt_37260be8159d4472b4458d3de13efc2d&15370');
    assert.equal(insert.params[1], 'CHECKOUT_PAID');
    assert.equal(insert.params[5], 'cus_000209233951');
  } finally {
    SQSClient.prototype.send = originalSend;
    if (originalSecret === undefined) delete process.env.ASAAS_WEBHOOK_SECRET; else process.env.ASAAS_WEBHOOK_SECRET = originalSecret;
    if (originalKey === undefined) delete process.env.ASAAS_API_KEY; else process.env.ASAAS_API_KEY = originalKey;
    if (originalQueue === undefined) delete process.env.SAAS_OPERATIONS_QUEUE_URL; else process.env.SAAS_OPERATIONS_QUEUE_URL = originalQueue;
    resetAsaasConfigCache();
  }
});

test('Gateway credentials are tenant scoped, masked and not copied from shared legacy records', async () => {
  reset(); member.role = 'ADMIN';
  const result = await gateway.updateGatewayConfig(event({ id: 'foreign-gateway', api_key: 'sk_sensitive', ui_settings: { secret_key: 'never-store', recipient_email: 'treasury@example.org' } }));
  assert.equal(result.statusCode, 200);
  const insert = calls.find(call => call.sql.includes('INSERT INTO payment_gateway_settings'));
  assert.equal(insert.params[1], 'org-a');
  assert.notEqual(insert.params[0], 'foreign-gateway');
  assert.equal(JSON.parse(insert.params[2]).secret_key, undefined);
  assert.notEqual(JSON.parse(result.body).config.api_key, 'sk_sensitive');
  reset(); member.role = 'ADMIN';
  assert.equal((await gateway.updateGatewayConfig(event({ organization_id: 'org-b' }))).statusCode, 403);
  assert.ok(!calls.some(call => call.sql.includes('INSERT INTO payment_gateway_settings')));
});
test('Self-registration cannot reactivate an inactive identity or move an existing church membership', async () => {
  reset(); member.status = 'INACTIVE';
  assert.equal((await members.selfRegister(event({ organization_id: 'org-a', name: 'Changed' }))).statusCode, 403);
  assert.ok(!calls.some(call => /^\s*(UPDATE|INSERT)/.test(call.sql)));
  reset(); assert.equal((await members.selfRegister(event({ organization_id: 'org-b' }))).statusCode, 403);
});
test('A leader cannot grant an admin role before Cognito side effects', async () => {
  reset(); member.role = 'LEADER';
  const result = await members.invite(event({ organization_id: 'org-a', email: 'new@example.org', name: 'Pessoa', role: 'ADMIN' }));
  assert.equal(result.statusCode, 403);
  assert.ok(!calls.some(call => call.sql.includes('INSERT INTO members')));
});
test('Secretariat requires both an eligible role and delegated functional permission', async () => {
  reset();
  assert.equal((await secretariat.getDashboard(event({}, { pathParameters: { proxy: 'dashboard' } }))).statusCode, 403);

  reset();
  member.role = 'VOLUNTEER';
  assert.equal((await secretariat.getDashboard(event({}, { pathParameters: { proxy: 'dashboard' } }))).statusCode, 403);

  reset();
  member.role = 'VOLUNTEER';
  member.operational_permissions = JSON.stringify(['secretariat.view']);
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') && !sql.includes('COUNT(*)') ? [member] :
    sql.includes('FROM organizations') ? [{ plan: 'PRO', status: 'ACTIVE' }] :
    sql.includes('FROM tenant_feature_flags') ? [
      { organization_id: 'org-a', feature_key: 'secretariat.module_enabled', is_enabled: 1, environment: 'production' },
      { organization_id: 'org-a', feature_key: 'secretariat.member_registry', is_enabled: 1, environment: 'production' }
    ] :
    sql.includes('total_members') ? [{ total_members: 1, completed_records: 0, incomplete_records: 1 }] :
    sql.includes('pending_requests') ? [{ pending_requests: 0 }] :
    sql.includes('issued_documents') ? [{ issued_documents: 0 }] :
    sql.includes('baptism_records') ? [{ baptism_records: 0 }] : []
  });
  const dashboard = await secretariat.getDashboard(event({}, { pathParameters: { proxy: 'dashboard' } }));
  assert.equal(dashboard.statusCode, 200);
});
test('Secretariat record writes remain tenant scoped and audited', async () => {
  reset();
  member.role = 'ADMIN';
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') && !sql.includes('member_ecclesiastical_records') ? [member] :
    sql.includes('FROM organizations') ? [{ plan: 'PRO', status: 'ACTIVE' }] :
    sql.includes('FROM tenant_feature_flags') ? [
      { organization_id: 'org-a', feature_key: 'secretariat.module_enabled', is_enabled: 1, environment: 'production' },
      { organization_id: 'org-a', feature_key: 'secretariat.member_registry', is_enabled: 1, environment: 'production' }
    ] :
    sql.includes('FROM member_ecclesiastical_records') ? [{ id: 'record-a', organization_id: 'org-a', member_id: 'member-a' }] : []
  });
  const state = transaction(async sql => sql.includes('SELECT m.id, m.campus_id FROM members m')
    ? [{ id: 'member-a', campus_id: 'campus_sede' }]
    : { affectedRows: 1 });
  const result = await secretariat.upsertRecord(event({
    organization_id: 'org-a',
    membership_status: 'ACTIVE',
    admission_type: 'BAPTISM',
    admission_date: '2026-10-27',
    baptism_date: '2026-10-27',
    registry_number: 'FH-0001'
  }, { pathParameters: { proxy: 'members/member-a/record' } }));
  assert.equal(result.statusCode, 200);
  assert.equal(state.commits, 1);
  assert.ok(state.writes.some(write => write.sql.includes('INSERT INTO member_ecclesiastical_records') && write.params.includes('org-a')));
  assert.ok(state.writes.some(write => write.sql.includes('UPDATE members') && write.params.includes('org-a')));
  assert.ok(calls.some(call => call.sql.includes('INSERT INTO security_audit_logs')));

  reset();
  member.role = 'ADMIN';
  const denied = await secretariat.upsertRecord(event({ organization_id: 'org-b' }, { pathParameters: { proxy: 'members/member-a/record' } }));
  assert.equal(denied.statusCode, 403);
});
test('Secretariat phase 2 creates tenant-scoped transfers and documents with audit logs', async () => {
  reset();
  member.role = 'ADMIN';
  member.campus_ids = JSON.stringify(['campus_sede']);
  const flags = [
    'secretariat.module_enabled', 'secretariat.member_registry', 'secretariat.transfers',
    'secretariat.documents', 'secretariat.baptisms', 'secretariat.document_pdf', 'secretariat.public_verification'
  ].map(feature_key => ({ organization_id: 'org-a', feature_key, is_enabled: 1, environment: 'production' }));
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') ? [member] :
    sql.includes('FROM organizations') ? [{ id: 'org-a', name: 'Igreja Teste', plan: 'PRO', status: 'ACTIVE' }] :
    sql.includes('FROM tenant_feature_flags') ? flags :
    sql.includes('FROM members m') ? [{ ...member, registry_number: 'MEM-1', membership_status: 'ACTIVE' }] :
    sql.includes('FROM campuses') ? [{ id: 'campus-destino' }] :
    sql.includes('FROM document_templates') ? [{ id: 'template-a', organization_id: 'org-a', document_type: 'PRESENTATION_LETTER', version: 1, is_active: 1, status: 'PUBLISHED', template_schema: JSON.stringify({ title: 'Carta', body: '{{member_name}}', footer: '{{organization_name}}' }) }] :
    sql.includes('UPDATE issued_documents SET file_checksum') ? { affectedRows: 1 } : []
  });

  const movement = await secretariatPhase2.createMovement(event({
    organization_id: 'org-a', member_id: 'member-a', movement_type: 'INTERNAL_TRANSFER',
    to_campus_id: 'campus-destino', effective_date: '2026-11-01', reason: 'Mudança de unidade'
  }));
  assert.equal(movement.statusCode, 201);
  const movementInsert = calls.find(call => call.sql.includes('INSERT INTO membership_movements'));
  assert.ok(movementInsert.params.includes('org-a'));
  assert.ok(movementInsert.params.includes('member-a'));

  const document = await secretariatPhase2.issueDocument(event({
    organization_id: 'org-a', member_id: 'member-a', template_id: 'template-a'
  }));
  assert.equal(document.statusCode, 201);
  const documentInsert = calls.find(call => call.sql.includes('INSERT INTO issued_documents'));
  assert.ok(documentInsert.params.includes('org-a'));
  assert.ok(JSON.parse(documentInsert.params.find(value => typeof value === 'string' && value.includes('"rendered"'))).rendered.body.includes('Membro'));
  assert.ok(calls.filter(call => call.sql.includes('INSERT INTO security_audit_logs')).length >= 2);

  const checksum = await secretariatPhase2.updateDocumentFileChecksum(event({
    organization_id: 'org-a', file_checksum: 'a'.repeat(64)
  }, { pathParameters: { proxy: 'documents/document-a/file-checksum' } }));
  assert.equal(checksum.statusCode, 200);
  const checksumWrite = calls.find(call => call.sql.includes('UPDATE issued_documents SET file_checksum'));
  assert.deepEqual(checksumWrite.params.slice(0, 3), ['a'.repeat(64), 'org-a', 'document-a']);

  reset(); member.role = 'ADMIN';
  const denied = await secretariatPhase2.createMovement(event({ organization_id: 'org-b', member_id: 'member-a', movement_type: 'INTERNAL_TRANSFER' }));
  assert.equal(denied.statusCode, 403);
  assert.ok(!calls.some(call => call.sql.includes('INSERT INTO membership_movements')));
});
test('Secretariat template studio versions and publishes tenant-scoped drafts with audit logs', async () => {
  reset();
  member.role = 'ADMIN';
  member.campus_ids = JSON.stringify(['campus_sede']);
  const flags = ['secretariat.module_enabled', 'secretariat.documents', 'secretariat.template_editor']
    .map(feature_key => ({ organization_id: 'org-a', feature_key, is_enabled: 1, environment: 'production' }));
  const template = { id: 'template-draft', template_key: 'template-key', organization_id: 'org-a', campus_id: 'campus_sede', document_type: 'PRESENTATION_LETTER', name: 'Carta', version: 2, status: 'DRAFT', is_active: 0, template_schema: '{}' };
  dbQuery = async sql => ({ rows:
    sql.includes('FROM members\n') ? [member] :
    sql.includes('FROM organizations') ? [{ id: 'org-a', name: 'Igreja Teste', plan: 'PRO', status: 'ACTIVE' }] :
    sql.includes('FROM tenant_feature_flags') ? flags :
    sql.includes('FROM document_templates') ? [template] : { affectedRows: 1 }
  });

  const created = await secretariatPhase2.createTemplate(event({ organization_id: 'org-a', document_type: 'PRESENTATION_LETTER', name: 'Carta oficial', template_schema: { title: 'Carta', body: '{{member_name}}', design: { primary_color: '#112233' } } }));
  assert.equal(created.statusCode, 201);
  const insert = calls.find(call => call.sql.includes('INSERT INTO document_templates'));
  assert.ok(insert.params.includes('org-a'));
  assert.ok(insert.sql.includes("'DRAFT'"));
  assert.ok(calls.some(call => call.sql.includes('INSERT INTO security_audit_logs')));

  const submitted = await secretariatPhase2.updateTemplateStatus(event({ organization_id: 'org-a', action: 'SUBMIT' }, { pathParameters: { proxy: 'templates/template-draft/status' } }));
  assert.equal(submitted.statusCode, 200);
  assert.equal(JSON.parse(submitted.body).status, 'PENDING_APPROVAL');

  template.status = 'PENDING_APPROVAL';
  const state = transaction(async () => ({ affectedRows: 1 }));
  const approved = await secretariatPhase2.updateTemplateStatus(event({ organization_id: 'org-a', action: 'APPROVE' }, { pathParameters: { proxy: 'templates/template-draft/status' } }));
  assert.equal(approved.statusCode, 200);
  assert.equal(JSON.parse(approved.body).status, 'PUBLISHED');
  assert.equal(state.commits, 1);
  assert.ok(state.writes.every(write => write.params.includes('org-a')));

  reset(); member.role = 'ADMIN';
  const denied = await secretariatPhase2.createTemplate(event({ organization_id: 'org-b', document_type: 'DECLARATION', name: 'Inválido', template_schema: { body: 'x' } }));
  assert.equal(denied.statusCode, 403);
  assert.ok(!calls.some(call => call.sql.includes('INSERT INTO document_templates')));
});
test('Public document verification is rate-limited, feature-gated and organization scoped', async () => {
  reset();
  const rawToken = 'org-a.' + 'a'.repeat(43);
  dbQuery = async (sql, params) => ({ rows:
    sql.includes('SELECT plan, status FROM organizations') ? [{ plan: 'PRO', status: 'ACTIVE' }] :
    sql.includes('FROM tenant_feature_flags') ? [
      { organization_id: 'org-a', feature_key: 'secretariat.public_verification', is_enabled: 1, environment: 'production' }
    ] :
    sql.includes('FROM issued_documents d') ? [{ document_number: 'FH-DOC-1', document_type: 'DECLARATION', template_version: 1, status: 'VALID', issued_at: '2026-10-28T00:00:00Z', revoked_at: null, file_checksum: 'b'.repeat(64), organization_name: 'Igreja Teste' }] : []
  });
  const verified = await publicDocumentVerification.verifyDocument(event({}, { headers: {}, pathParameters: { token: rawToken } }));
  assert.equal(verified.statusCode, 200);
  assert.equal(JSON.parse(verified.body).valid, true);
  const lookup = calls.find(call => call.sql.includes('FROM issued_documents d'));
  assert.equal(lookup.params[0], 'org-a');
  assert.equal(lookup.params.length, 2);
  const invalid = await publicDocumentVerification.verifyDocument(event({}, { headers: {}, pathParameters: { token: 'invalid' } }));
  assert.equal(invalid.statusCode, 404);
});
test('Private route declarations include the Cognito authorizer', () => {
  const config = fs.readFileSync(require('node:path').join(__dirname, '../serverless.yml'), 'utf8');
  for (const name of ['listMembers', 'updateMember', 'selfRegisterMember', 'secretariatHandler', 'getPdvOrders', 'myTickets', 'getTicketPass', 'scanTicket', 'getPagarmeSettings', 'kidsHandler', 'financialHandler']) {
    const block = config.split('\n  ' + name + ':')[1].split(/\n  \w+:/)[0];
    const events = block.split('- httpApi:').slice(1);
    assert.ok(events.length);
    for (const event of events) assert.ok(event.includes('authorizer: cognitoAuthorizer'), name);
  }
});

test('A private request cannot select another campus through headers, query or body', async () => {
  for (const request of [event({ campus_id: 'foreign-campus' }), event({}, { queryStringParameters: { campus_id: 'foreign-campus' } }), event({}, { headers: { Authorization: 'Bearer ' + token, 'x-campus-id': 'foreign-campus' } })]) {
    reset(); assert.equal((await auth.requireAuth(request)).errorResponse.statusCode, 403);
  }
});
test('Unconfigured payment provider cannot return a simulated subscription', async () => {
  const { AsaasService } = require('../src/services/asaasService.ts');
  await assert.rejects(AsaasService.createSubscription({ customer: 'customer', billingType: 'PIX', value: 100, nextDueDate: '2026-11-01', cycle: 'MONTHLY' }));
});

test('Donor receipt creates only a pending contribution attributed to the authenticated member', async () => {
  reset();
  const result = await financial.createFinancialTransaction(event({ organization_id: 'org-a', type: 'INCOME', category: 'Oferta', description: 'Comprovante', amount: 25, status: 'PENDING', origin_module: 'TITHES', member_id: 'victim', member_name: 'Victim' }));
  assert.equal(result.statusCode, 201);
  const insert = calls.find(call => call.sql.includes('INSERT INTO church_financial_transactions'));
  assert.equal(insert.params[8], 'PENDING'); assert.equal(insert.params[9], 'member-a'); assert.equal(insert.params[10], 'Membro');
  reset(); assert.equal((await financial.createFinancialTransaction(event({ organization_id: 'org-a', type: 'INCOME', category: 'Oferta', description: 'Manipulado', amount: 25, status: 'PAID', origin_module: 'TITHES' }))).statusCode, 403);
  assert.ok(!calls.some(call => call.sql.includes('INSERT INTO church_financial_transactions')));
});
