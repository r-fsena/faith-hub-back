import { randomUUID } from 'node:crypto';
import { getConnection, query } from '../db';
import { AuthUser, enforceRole, enforceTenant } from './authMiddleware';
import { logSecurityEvent } from './auditLogService';
import { eventEnvironment, resolveEventFeatures } from './eventFeatureService';
import { EVENT_RECEIVER_REGISTRY_FLAG } from '../config/eventRecipientFeatures';
import { EVENT_SPLIT_FEATURES } from '../config/eventSplitFeatures';
import { EventReceiverRegistryError, ReceiverMaskedData, ReceiverRegistryDto, ReceiverRegistryEnvironment, maskReceiverData, normalizeReceiverCampus, recipientId, strictObject, validateReceiverInput } from '../config/eventReceiverRegistry';
import { ReceiverDataKey, decryptReceiverData, encryptReceiverData, loadReceiverDataKey } from './eventReceiverDataCodec';

export const EVENT_RECEIVER_ROLES = ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'];
interface Dependencies {
  connection: () => Promise<any>; read: (sql: string, params: any[]) => Promise<{ rows: any[] }>;
  features: (org: string, campus?: string | null) => Promise<any>; environment: () => string;
  key: (environment: ReceiverRegistryEnvironment) => Promise<ReceiverDataKey>;
  audit: typeof logSecurityEvent; id: () => string; now: () => Date;
}
const defaults: Dependencies = { connection: getConnection, read: query, features: resolveEventFeatures, environment: eventEnvironment, key: loadReceiverDataKey, audit: logSecurityEvent, id: randomUUID, now: () => new Date() };
const fail = (status: number, code: string, message: string): never => { throw new EventReceiverRegistryError(status, code, message); };
const iso = (value: any): string => value instanceof Date ? value.toISOString() : new Date(/Z$|[+-]\d\d:\d\d$/.test(String(value)) ? value : String(value).replace(' ', 'T') + 'Z').toISOString();
const sqlDate = (date: Date) => date.toISOString().replace('T', ' ').replace('Z', '');
function dto(row: any): ReceiverRegistryDto {
  const masked: ReceiverMaskedData = typeof row.masked_json === 'string' ? JSON.parse(row.masked_json) : row.masked_json;
  return { id: row.id, organization_id: row.organization_id, campus_id: row.campus_id || null, environment: row.environment, display_name: row.display_name, revision: Number(row.revision), status: row.status,
    tax_id_masked: masked.tax_id_masked, bank_account: { bank_code: masked.bank_account.bank_code, owner_name_masked: masked.bank_account.owner_name_masked, owner_document_masked: masked.bank_account.owner_document_masked, agency_masked: masked.bank_account.agency_masked, account_masked: masked.bank_account.account_masked, account_type: masked.bank_account.account_type },
    provider_status: 'NOT_PROVISIONED', payouts_enabled: false, created_at: iso(row.created_at), updated_at: iso(row.updated_at), submitted_at: row.submitted_at ? iso(row.submitted_at) : null };
}
export function createEventReceiverRegistry(overrides: Partial<Dependencies> = {}) {
  const dep = { ...defaults, ...overrides };
  const environment = (): ReceiverRegistryEnvironment => {
    const env = dep.environment();
    if (!['development', 'staging', 'production'].includes(env)) return fail(503, 'RECIPIENT_ENVIRONMENT_INVALID', 'O ambiente do cadastro de recebedores precisa ser configurado.');
    return env as ReceiverRegistryEnvironment;
  };
  const broad = (user: AuthUser) => user.isSuperAdmin || user.campusIds.includes('all');
  function guard(org: string, campus: string | null, user: AuthUser) {
    if (!recipientId(org) || org === 'global') fail(400, 'ORGANIZATION_REQUIRED', 'Informe a organização.');
    if (!enforceTenant(user, org).allowed || !enforceRole(user, EVENT_RECEIVER_ROLES).allowed) fail(403, 'RECIPIENT_ACCESS_DENIED', 'Seu perfil não pode acessar este cadastro.');
    if (!broad(user) && (!campus || !user.campusIds.includes(campus))) fail(403, 'RECIPIENT_CAMPUS_FORBIDDEN', 'Você não pode gerenciar o recebimento deste escopo.');
  }
  async function feature(org: string, campus: string | null) {
    const result = await dep.features(org, campus);
    if (!result.flags?.['events.module_enabled'] || !result.flags?.[EVENT_RECEIVER_REGISTRY_FLAG]) fail(403, 'RECIPIENT_FEATURE_DISABLED', 'O cadastro de recebedores não está habilitado neste escopo.');
    return result;
  }
  async function audit(connection: any, org: string, campus: string | null, user: AuthUser, id: string, action: string, revision: number, status: string, event?: any) {
    await dep.audit({ organizationId: org, campusId: campus, user, action, resource: 'event_receiver_registry', resourceId: id,
      details: { revision, status, ...(['CREATE_EVENT_RECIPIENT_DRAFT', 'UPDATE_EVENT_RECIPIENT_DRAFT'].includes(action) ? { operator_authorization_attested: true } : {}), provider_status: 'NOT_PROVISIONED', payouts_enabled: false }, event, strict: true, executor: (sql, params) => connection.query(sql, params) });
  }
  async function list(org: string, selector: string | null | undefined, user: AuthUser) {
    const env = environment(), campus = selector && selector !== 'all' ? normalizeReceiverCampus(selector) : null;
    // Listing all filters the data rather than granting organization-wide authority.
    if (campus || broad(user)) guard(org, campus, user);
    else {
      if (!enforceTenant(user, org).allowed || !enforceRole(user, EVENT_RECEIVER_ROLES).allowed || !user.campusIds.length || !recipientId(org) || org === 'global') fail(403, 'RECIPIENT_ACCESS_DENIED', 'Seu perfil não pode acessar este cadastro.');
    }
    await feature(org, campus);
    let sql = 'SELECT id,organization_id,environment,campus_id,display_name,revision,status,masked_json,created_at,updated_at,submitted_at FROM event_receiver_registry WHERE organization_id = ? AND environment = ?';
    const params: any[] = [org, env];
    if (campus) { sql += ' AND campus_id = ?'; params.push(campus); }
    else if (!broad(user)) {
      const campuses = user.campusIds.filter(recipientId);
      if (!campuses.length) fail(403, 'RECIPIENT_CAMPUS_FORBIDDEN', 'Nenhuma unidade autorizada.');
      sql += ` AND campus_id IN (${campuses.map(() => '?').join(',')})`; params.push(...campuses);
    }
    const rows = (await dep.read(sql + ' ORDER BY updated_at DESC,id LIMIT 201', params)).rows;
    // Apply campus-specific flags as well when the view spans multiple campuses.
    const visible: any[] = [];
    for (const row of rows) {
      if (!campus && row.campus_id) {
        const enabled = await dep.features(org, row.campus_id);
        if (!enabled.flags?.['events.module_enabled'] || !enabled.flags?.[EVENT_RECEIVER_REGISTRY_FLAG]) continue;
      }
      visible.push(row);
    }
    return { data: visible.slice(0, 200).map(dto), environment: env, has_more: visible.length > 200 };
  }
  async function save(org: string, id: string | null, raw: unknown, user: AuthUser, event?: any) {
    const input = validateReceiverInput(raw), campus = input.campus_id, env = environment();
    if (input.organization_id !== org) fail(400, 'CONFLICTING_ORGANIZATION', 'A organização informada é inconsistente.');
    guard(org, campus, user); const features = await feature(org, campus);
    if (id !== null && !recipientId(id)) fail(400, 'INVALID_RECIPIENT_ID', 'Cadastro inválido.');
    if (id === null && input.expected_revision !== 0) fail(400, 'INVALID_RECIPIENT_REVISION', 'Um novo cadastro deve iniciar na revisão zero.');
    // Configuration must be available before opening a transaction or persisting any private data.
    const material = await dep.key(env), receiverId = id || dep.id(), connection = await dep.connection();
    try {
      await connection.beginTransaction();
      if (campus) {
        const [campuses]: any = await connection.query('SELECT id FROM campuses WHERE organization_id = ? AND id = ? LIMIT 1', [org, campus]);
        if (!campuses.length) fail(404, 'RECIPIENT_CAMPUS_NOT_FOUND', 'A unidade não foi encontrada.');
      }
      let previous: any = null;
      if (id) {
        const [rows]: any = await connection.query('SELECT * FROM event_receiver_registry WHERE organization_id = ? AND environment = ? AND id = ? AND campus_id <=> ? FOR UPDATE', [org, env, id, campus]);
        previous = rows[0]; if (!previous) fail(404, 'RECIPIENT_NOT_FOUND', 'Cadastro não encontrado neste escopo.');
        if (Number(previous.revision) !== input.expected_revision) fail(409, 'RECIPIENT_REVISION_CONFLICT', 'O cadastro mudou. Recarregue antes de salvar.');
        // Match the onboarding lock order: registry first, then its tenant-scoped account.
        // Keep phase one usable before the separately gated onboarding schema is installed.
        if (Object.keys(EVENT_SPLIT_FEATURES).some(flag => features.flags?.[flag])) {
          const [onboarding]: any = await connection.query('SELECT state FROM event_recipient_onboarding WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND campus_id <=> ? FOR UPDATE', [org, env, id, campus]);
          if (['PROVISIONING', 'PROVISIONING_UNCERTAIN', 'PROVISIONED'].includes(onboarding[0]?.state)) fail(409, 'RECIPIENT_ONBOARDING_LOCKED', 'A alteração de uma conta com credenciamento iniciado exige atualização assistida. Nenhum dado foi alterado.');
        }
      }
      const revision = input.expected_revision + 1, now = dep.now(), masked = maskReceiverData(input);
      const encrypted = encryptReceiverData({ tax_id: input.tax_id, bank_account: input.bank_account }, { organization_id: org, environment: env, id: receiverId, revision }, material);
      if (id) {
        await connection.query("UPDATE event_receiver_registry SET display_name=?,revision=?,status='DRAFT',encrypted_payload=?,masked_json=?,updated_by=?,updated_at=?,submitted_at=NULL WHERE organization_id = ? AND environment = ? AND id = ? AND campus_id <=> ? AND revision = ?", [input.display_name, revision, encrypted, JSON.stringify(masked), user.userId, sqlDate(now), org, env, id, campus, input.expected_revision]);
      } else {
        await connection.query("INSERT INTO event_receiver_registry(organization_id,environment,id,campus_id,display_name,revision,status,encrypted_payload,masked_json,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,'DRAFT',?,?,?,?,?,?)", [org, env, receiverId, campus, input.display_name, revision, encrypted, JSON.stringify(masked), user.userId, user.userId, sqlDate(now), sqlDate(now)]);
      }
      await audit(connection, org, campus, user, receiverId, id ? 'UPDATE_EVENT_RECIPIENT_DRAFT' : 'CREATE_EVENT_RECIPIENT_DRAFT', revision, 'DRAFT', event);
      await connection.commit();
      return { data: dto({ id: receiverId, organization_id: org, campus_id: campus, environment: env, display_name: input.display_name, revision, status: 'DRAFT', masked_json: masked, created_at: previous?.created_at || now, updated_at: now, submitted_at: null }) };
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  }
  async function submit(org: string, id: string, raw: unknown, user: AuthUser, event?: any) {
    const input = strictObject(raw, ['organization_id', 'campus_id', 'expected_revision']), campus = normalizeReceiverCampus(input.campus_id), env = environment();
    if (input.organization_id !== org || !recipientId(id) || !Number.isSafeInteger(input.expected_revision) || input.expected_revision < 1) fail(400, 'INVALID_RECIPIENT_SUBMISSION', 'Confira a organização e a revisão atual.');
    guard(org, campus, user); await feature(org, campus); const material = await dep.key(env), connection = await dep.connection();
    try {
      await connection.beginTransaction();
      const [rows]: any = await connection.query('SELECT * FROM event_receiver_registry WHERE organization_id = ? AND environment = ? AND id = ? AND campus_id <=> ? FOR UPDATE', [org, env, id, campus]);
      const row = rows[0]; if (!row) fail(404, 'RECIPIENT_NOT_FOUND', 'Cadastro não encontrado neste escopo.');
      if (Number(row.revision) !== input.expected_revision) fail(409, 'RECIPIENT_REVISION_CONFLICT', 'O cadastro mudou. Recarregue antes de enviar.');
      if (row.status === 'SUBMITTED') { await connection.commit(); return { data: dto(row) }; }
      const data = decryptReceiverData(row.encrypted_payload, { organization_id: org, environment: env, id, revision: Number(row.revision) }, material);
      const revision = Number(row.revision) + 1, now = dep.now(), encrypted = encryptReceiverData(data, { organization_id: org, environment: env, id, revision }, material);
      await connection.query("UPDATE event_receiver_registry SET revision=?,status='SUBMITTED',encrypted_payload=?,updated_by=?,updated_at=?,submitted_at=? WHERE organization_id = ? AND environment = ? AND id = ? AND campus_id <=> ? AND revision = ?", [revision, encrypted, user.userId, sqlDate(now), sqlDate(now), org, env, id, campus, input.expected_revision]);
      await audit(connection, org, campus, user, id, 'SUBMIT_EVENT_RECIPIENT_INTERNAL_REVIEW', revision, 'SUBMITTED', event);
      await connection.commit(); return { data: dto({ ...row, revision, status: 'SUBMITTED', updated_at: now, submitted_at: now }) };
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  }
  return { list, save, submit };
}
export const eventReceiverRegistry = createEventReceiverRegistry();
