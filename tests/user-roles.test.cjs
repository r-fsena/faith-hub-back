process.env.AWS_EC2_METADATA_DISABLED = 'true';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText, filename);
const mock = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports }; };
let state;
mock('../src/db/index.ts', {
  apiResponse: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }),
  query: async (sql, params = []) => {
    assert.equal((sql.match(/\?/g) || []).length, params.length);
    state.calls.push({ sql, params });
    if (sql.includes('FROM members\n')) return { rows: [state.actor] };
    if (sql.includes('FROM members WHERE')) return { rows: [state.target] };
    if (sql.includes('FROM campuses')) return { rows: params[0] === 'org-a' ? [{ id: 'campus-a' }] : [] };
    throw Error('Unexpected query: ' + sql);
  }
});
mock('../src/services/tokenVerifier.ts', { getVerifiedClaims: async () => ({ sub: 'actor', email_verified: true, email: 'actor@example.test' }) });
mock('../src/services/memberHistoryWrite.ts', { memberStateWrite: async (sql, params) => state.writes.push({ sql, params }) });
mock('../src/services/intelligenceInvitation.ts', { recordInvitationMilestone: async () => true });
mock('../src/services/auditLogService.ts', { logSecurityEvent: async entry => state.audits.push(entry) });
const cognito = require('@aws-sdk/client-cognito-identity-provider');
cognito.CognitoIdentityProviderClient.prototype.send = async () => { state.cognito++; return { User: { Username: 'new-member' } }; };
const roles = require('../src/config/userRoles.ts');
const auth = require('../src/services/authMiddleware.ts');
const members = require('../src/functions/members.ts');
const event = (body = {}, overrides = {}) => ({ headers: { 'x-organization-id': 'org-a' }, queryStringParameters: {}, pathParameters: { id: 'target' }, body: JSON.stringify(body), ...overrides });
beforeEach(() => {
  state = { calls: [], writes: [], audits: [], cognito: 0,
    actor: { id: 'actor', email: 'actor@example.test', role: 'PASTOR', status: 'ACTIVE', organization_id: 'org-a', campus_id: 'campus-a', campus_ids: '["campus-a"]' },
    target: { id: 'target', email: 'target@example.test', organization_id: 'org-a', role: 'MEMBER', campus_id: 'campus-a', campus_ids: '["campus-a"]', cell_group_id: null }
  };
});

test('legacy form names resolve to official roles, with accents and repeated whitespace', () => {
  for (const [input, expected] of [['Pastor de Unidade', 'PASTOR'], [' pastor   regional ', 'PASTOR'], ['Tesouraria', 'TREASURER'], ['Líder de Célula', 'LEADER'], ['Voluntário', 'VOLUNTEER'], ['Visitante', 'MEMBER']]) {
    assert.equal(roles.normalizeRole(input), expected);
  }
  for (const input of ['EDUCADOR', 'OBREIRO', 'STAFF', 'OWNER']) assert.equal(roles.isCanonicalRole(roles.normalizeRole(input)), false);
});

test('delegation matrix rejects unknown roles and never grants a higher profile', () => {
  for (const [a, actor] of roles.CANONICAL_ROLES.entries()) for (const [t, target] of roles.CANONICAL_ROLES.entries()) {
    assert.equal(roles.canAssignRole(actor, target), t <= a, `${actor} -> ${target}`);
  }
  assert.equal(roles.canAssignRole('ADMIN', 'Pastor Regional'), false);
  assert.equal(roles.canAssignRole('STAFF', 'MEMBER'), false);
  assert.equal(roles.canAssignRole('SUPERADMIN', 'EDUCADOR'), false);
});

test('authentication normalizes the role while preserving tenant and campus restrictions', async () => {
  state.actor.role = 'Pastor Regional';
  const user = await auth.getAuthenticatedUser(event());
  assert.equal(user.role, 'PASTOR'); assert.equal(user.isSuperAdmin, false);
  assert.equal(user.organizationId, 'org-a'); assert.deepEqual(user.campusIds, ['campus-a']);
  assert.equal(auth.enforceTenant(user, 'org-b').allowed, false);
  assert.equal((await auth.requireAuth(event({}, { headers: { 'x-campus-id': 'campus-b' } }))).errorResponse.statusCode, 403);
});

test('route authorization remains explicit instead of inheriting a lower role', () => {
  assert.equal(auth.enforceRole({ role: 'TREASURER', isSuperAdmin: false }, ['LEADER']).allowed, false);
  assert.equal(auth.enforceRole({ role: 'Pastor de Unidade', isSuperAdmin: false }, ['PASTOR']).allowed, true);
  assert.equal(auth.enforceRole({ role: 'STAFF', isSuperAdmin: false }, ['VOLUNTEER']).allowed, false);
});

test('invite stores canonical roles without broadening campus access', async () => {
  for (const [role, expected] of [['Pastor Regional', 'PASTOR'], ['Tesouraria', 'TREASURER'], ['Voluntário', 'VOLUNTEER']]) {
    const result = await members.invite(event({ role, name: 'Pessoa', email: 'new@example.test', organization_id: 'org-a', campus_ids: ['campus-a'] }));
    assert.equal(result.statusCode, 201);
    const write = state.writes.at(-1);
    assert.equal(write.params[3], expected);
    assert.ok(write.params.includes('org-a')); assert.ok(write.params.includes('campus-a'));
    assert.ok(!write.params.includes('["all"]'));
  }
});

test('aliases cannot bypass delegation, cross-tenant or campus checks before account creation', async () => {
  state.actor.role = 'ADMIN';
  for (const role of ['Pastor Regional', 'Pastor de Unidade', 'MASTER_ADMIN', 'STAFF']) {
    assert.equal((await members.invite(event({ role, name: 'Pessoa', email: 'new@example.test' }))).statusCode, 403);
  }
  state.actor.role = 'PASTOR';
  assert.equal((await members.invite(event({ role: 'MEMBER', organization_id: 'org-b' }))).statusCode, 403);
  assert.equal((await members.invite(event({ role: 'MEMBER', campus_ids: ['campus-b'] }))).statusCode, 403);
  assert.equal(state.cognito, 0); assert.equal(state.writes.length, 0);
});

test('profile edits store canonical aliases and audit the previous and next role', async () => {
  const result = await members.update(event({ role: 'Tesouraria' }));
  assert.equal(result.statusCode, 200);
  assert.equal(state.writes[0].params[5], 'TREASURER');
  const audit = state.audits.at(-1);
  assert.equal(audit.details.role_before, 'MEMBER'); assert.equal(audit.details.role_after, 'TREASURER');
  assert.equal(audit.organizationId, 'org-a');
});
