process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const mock = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports }; };
let state;
const response = (statusCode, body) => ({ statusCode, body: JSON.stringify(body) });
const actor = { userId: 'admin-a', name: 'Administrador sintético', email: 'admin@example.test', role: 'ADMIN', organizationId: 'org-a', campusIds: ['campus-a'], operationalPermissions: [], isSuperAdmin: false };
const scoped = (sql, params) => {
  assert.equal((sql.match(/\?/g) || []).length, params.length, sql);
  assert.ok(sql.includes('organization_id'), sql);
  assert.ok(params.includes('org-a'), sql);
  state.sql.push({ sql, params });
};
mock('../src/db/index.ts', {
  apiResponse: response,
  query: async (sql, params = []) => {
    scoped(sql, params);
    if (sql.includes('FROM campuses')) return { rows: [{ id: 'campus-a' }] };
    if (sql.includes('FROM events')) return { rows: state.event ? [state.event] : [] };
    if (sql.includes('FROM event_lots')) return { rows: state.lot ? [state.lot] : [] };
    throw Error('Unexpected query: ' + sql);
  },
  getConnection: async () => ({
    beginTransaction: async () => state.begins++, commit: async () => state.commits++, rollback: async () => state.rollbacks++, release: () => state.releases++,
    query: async (sql, params = []) => {
      scoped(sql, params);
      if (sql.startsWith('SELECT') && sql.includes('FROM events')) return [state.event ? [state.event] : []];
      if (sql.startsWith('SELECT') && sql.includes('SUM(')) return [[{ consumed: 5 }]];
      if (sql.startsWith('SELECT') && sql.includes('FROM event_lots')) return [state.lot ? [state.lot] : []];
      return [{ affectedRows: sql.startsWith('UPDATE event_lots SET auto_closed_at') && state.reopenAvailable === false ? 0 : 1 }];
    }
  })
});
mock('../src/services/planAccess.ts', { enforcePlanAccess: async () => null });
mock('../src/services/eventFeatureService.ts', { resolveEventFeatures: async () => ({ flags: state.flags }) });
mock('../src/services/authMiddleware.ts', {
  getAuthenticatedUser: async () => state.user,
  requireAuth: async () => state.user ? { user: state.user } : { errorResponse: response(401, { error: 'UNAUTHORIZED' }) },
  enforceTenant: (user, requested) => !requested || requested === user.organizationId ? { allowed: true, effectiveOrgId: user.organizationId } : { allowed: false, effectiveOrgId: user.organizationId, errorResponse: response(403, { error: 'CROSS_TENANT_FORBIDDEN' }) },
  enforceRole: (user, roles) => { state.roles.push(roles); return roles.includes(user.role) ? { allowed: true } : { allowed: false, errorResponse: response(403, { error: 'INSUFFICIENT_PERMISSIONS' }) }; }
});
mock('../src/services/auditLogService.ts', { logSecurityEvent: async entry => { state.audits.push(entry); assert.equal(entry.strict, true); assert.equal(typeof entry.executor, 'function'); if (state.auditFails) throw Error('Audit unavailable'); } });
const events = require('../src/functions/events.ts');
const event = (body = {}, extra = {}) => ({ headers: { 'x-organization-id': 'org-a' }, queryStringParameters: { organization_id: 'org-a' }, pathParameters: { id: 'event-a' }, body: JSON.stringify(body), ...extra });
const form = () => ({ id: 'event-a', organization_id: 'org-a', campus_id: 'campus-a', title: 'Encontro sintético', type: 0, start_date: '2026-12-20', end_date: '2026-12-20', lots: [{ id: 'lot-a', name: 'Geral', price: 12.5, total_capacity: 20 }] });
beforeEach(() => { state = { user: { ...actor }, flags: {}, sql: [], roles: [], audits: [], begins: 0, commits: 0, rollbacks: 0, releases: 0, event: { id: 'event-a', organization_id: 'org-a', campus_id: 'campus-a', title: 'Encontro', status: 'PUBLISHED' }, lot: { id: 'lot-a', event_id: 'event-a', organization_id: 'org-a', total_capacity: 20, available_capacity: 15, price: 10, sales_start_date: '2026-12-01 00:00:00', sales_end_date: '2026-12-19 23:59:00' } }; });

test('legacy DATETIME windows preserve wall clock and inclusive semantics', () => {
  assert.deepEqual(events.validateLotSalesWindow({ sales_start_date: '2026-12-15T00:00:00.000Z', sales_end_date: '2026-12-20 00:00' }, false), { start: '2026-12-15 00:00:00', end: '2026-12-20 00:00:00', version: 1 });
  assert.equal(events.validateLotSalesWindow({ sales_start_date: '2026-12-15T00:00', sales_end_date: '2026-12-15T00:00' }, false).version, 1);
});
test('reviewed windows require offset, normalize to UTC and reject empty or impossible intervals', () => {
  assert.deepEqual(events.validateLotSalesWindow({ sales_window_version: 2, sales_start_date: '2026-12-15T10:00-03:00', sales_end_date: '2026-12-16T00:00-03:00' }, true), { start: '2026-12-15 13:00:00', end: '2026-12-16 03:00:00', version: 2 });
  for (const value of ['2026-12-15T10:00', '2026-02-31T10:00Z', '2026-12-15T24:00Z']) assert.throws(() => events.validateLotSalesWindow({ sales_window_version: 2, sales_start_date: value }, true));
  assert.throws(() => events.validateLotSalesWindow({ sales_window_version: 2, sales_start_date: '2026-12-15T10:00Z', sales_end_date: '2026-12-15T10:00Z' }, true));
});
test('legacy client saves preserve unspecified sales windows and consumed capacity', async () => {
  const result = await events.createOrUpdateEvent(event(form())); assert.equal(result.statusCode, 200);
  const update = state.sql.find(q => q.sql.startsWith('UPDATE event_lots SET name'));
  assert.equal(update.params[3], 15); assert.equal(update.params[4], '2026-12-01 00:00:00'); assert.equal(update.params[5], '2026-12-19 23:59:00');
  assert.equal(state.sql.some(q => q.sql.includes('sales_window_version=')), false); assert.equal(state.commits, 1); assert.equal(state.releases, 1);
});
test('capacity cannot fall below consumed seats and audit failure rolls back the entire write', async () => {
  const body = form(); body.lots[0].total_capacity = 4;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 409); assert.equal(state.commits, 0); assert.equal(state.rollbacks, 1);
  state.auditFails = true; assert.equal((await events.createOrUpdateEvent(event(form()))).statusCode, 500); assert.equal(state.commits, 0); assert.equal(state.releases, 2);
});
test('tenant, original campus and role violations stop mutation', async () => {
  const body = form(); body.organization_id = 'org-b';
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 403); assert.equal(state.begins, 0);
  state.user.role = 'MEMBER'; assert.equal((await events.createOrUpdateEvent(event(form()))).statusCode, 403); assert.equal(state.begins, 0);
  state.user.role = 'ADMIN'; state.event.campus_id = 'campus-b';
  assert.equal((await events.createOrUpdateEvent(event(form()))).statusCode, 403); assert.equal(state.commits, 0);
});
test('advanced settings require flags and record reviewed lot settings in the same transaction', async () => {
  const body = form(); body.caravan_enabled = true;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 403);
  state.flags = { 'events.commerce_v2': true, 'events.caravan_sales': true };
  body.caravan_min_size = 2; body.caravan_max_size = 20; body.caravan_max_per_buyer = 100; body.lots[0].category_id = 'Geral'; body.lots[0].sort_order = 0; body.lots[0].status = 'PAUSED'; body.lots[0].sales_window_version = 2; body.lots[0].sales_start_date = '2026-12-15T10:00Z';
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 200);
  const update = state.sql.find(q => q.sql.includes('sales_window_version=')); assert.deepEqual(update.params.slice(0, 4), ['Geral', 0, 'PAUSED', 2]); assert.equal(state.commits, 1);
});
test('withdraw publication keeps ticket and lot history, scoped and audited', async () => {
  assert.equal((await events.deleteEvent(event())).statusCode, 200);
  assert.equal(state.sql.some(q => /DELETE FROM/.test(q.sql)), false); assert.equal(state.audits[0].action, 'ARCHIVE_EVENT'); assert.equal(state.commits, 1);
});
test('admin listing filters permitted campuses and scopes the lot query to the tenant', async () => {
  assert.equal((await events.getEvents(event({}, { queryStringParameters: { organization_id: 'org-a', admin: 'true' } }))).statusCode, 200);
  assert.ok(state.sql[0].sql.includes('campus_id IN (?)')); assert.deepEqual(state.sql[0].params[1], ['campus-a']);
  assert.ok(state.sql[1].sql.includes('organization_id = ?'));
});


test('automatically closed lots stay closed after edits and reopen only by an explicit eligible request', async () => {
  state.flags = { 'events.commerce_v2': true };
  state.lot.auto_closed_at = '2026-12-15 10:00:00';
  const body = form();
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 200);
  assert.equal(state.sql.some(q => q.sql.startsWith('UPDATE event_lots SET auto_closed_at')), false);
  state.sql = []; state.commits = 0; body.lots[0].reopen = true; state.reopenAvailable = false;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 409); assert.equal(state.commits, 0);
  state.reopenAvailable = true;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 200);
  assert.ok(state.audits.at(-1).details.lots.some(lot => lot.reopen === true));
});
test('old clients and disabled rollout switches preserve existing advanced settings during ordinary edits', async () => {
  state.flags = { 'events.commerce_v2': true };
  Object.assign(state.event, { sales_timezone: 'America/Manaus', caravan_enabled: 1, caravan_min_size: 4, caravan_max_size: 30, caravan_max_per_buyer: 100, caravan_discount_bps: 250, lot_auto_transition: 1, lot_auto_transition_trigger: 'TIME', capacity: 50 });
  assert.equal((await events.createOrUpdateEvent(event(form()))).statusCode, 200);
  const advanced = state.sql.find(q => q.sql.startsWith('UPDATE events SET sales_timezone'));
  assert.deepEqual(advanced.params.slice(0, 9), ['America/Manaus', 1, 'TIME', 1, 4, 30, 250, 100, 50]);
  const body = form(); body.caravan_enabled = true; body.caravan_min_size = 4; body.caravan_max_size = 30; body.caravan_max_per_buyer = 100; body.caravan_discount_bps = 250;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 200);
  body.caravan_min_size = 5;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 403);
});


test('older clients cannot erase reviewed lot categories, pause state or UTC semantics', async () => {
  state.flags = { 'events.commerce_v2': true };
  Object.assign(state.lot, { category_id: 'VIP', sort_order: 3, status: 'PAUSED', sales_window_version: 2 });
  assert.equal((await events.createOrUpdateEvent(event(form()))).statusCode, 200);
  const advanced = state.sql.find(q => q.sql.startsWith('UPDATE event_lots SET category_id'));
  assert.deepEqual(advanced.params.slice(0, 4), ['VIP', 3, 'PAUSED', 2]);
  const body = form(); body.lots[0].sales_window_version = 1;
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode, 409);
});
test('Treasury may locate unpublished event history without acquiring event write access', async () => {
  state.user.role='TREASURER';state.event.status='DRAFT';
  const request=event({}, {queryStringParameters:{organization_id:'org-a',admin:'true'}});
  assert.equal((await events.getEvents(request)).statusCode,200);
  const select=state.sql.find(q=>q.sql.startsWith('SELECT * FROM events'));
  assert.equal(select.sql.includes("status = 'PUBLISHED'"),false);
  assert.equal((await events.getEventById(request)).statusCode,200);
  assert.equal((await events.createOrUpdateEvent(event(form()))).statusCode,403);
});
test('event statuses remain compatible with the deployed legacy ENUM', async () => {
  for(const status of ['CANCELED','FINISHED']) {
    const body=form();body.status=status;
    assert.equal((await events.createOrUpdateEvent(event(body))).statusCode,200);
  }
  const body=form();body.status='ARCHIVED';
  assert.equal((await events.createOrUpdateEvent(event(body))).statusCode,400);
});
