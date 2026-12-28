import { randomUUID } from 'node:crypto';
import { getConnection, query } from '../db';
import { AuthUser, enforceRole, enforceTenant } from './authMiddleware';
import { logSecurityEvent } from './auditLogService';
import { eventEnvironment, resolveEventFeatures } from './eventFeatureService';
import { EventReceiverRegistryError, normalizeReceiverCampus, recipientId, strictObject } from '../config/eventReceiverRegistry';
import { hashCommerce, sqlInstant } from '../config/eventCommerce';

export const EVENT_FINANCE_ROLES = ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'];
const fail = (status: number, code: string, message: string): never => { throw new EventReceiverRegistryError(status, code, message); };
const parse = (value: any) => typeof value === 'string' ? JSON.parse(value) : value;
const keys = (campus: string | null, event: string | null) => ['O', ...(campus ? ['C:' + campus] : []), ...(event ? ['E:' + event] : [])];
const scopeName = (key: string) => key.startsWith('E:') ? 'EVENT' : key.startsWith('C:') ? 'CAMPUS' : 'ORGANIZATION';
const selectionHash = (rows: any[]) => hashCommerce(rows.map(row => ({ scope_key: row.scope_key, id: row.id, recipient_id: row.recipient_id, revision: Number(row.revision) })).sort((a, b) => a.scope_key.localeCompare(b.scope_key)));
export interface EventFinancialBindingSnapshot {
  environment: string; organization_id: string; campus_id: string | null; event_id: string;
  binding_id: string; binding_revision: number; recipient_id: string; selection_hash: string;
}
export function recipientChargesEligible(row: any, now = Date.now()): boolean {
  const status = parse(row?.status_json || '{}');
  const expiry = row?.commercial_info_expires_at ? sqlInstant(row.commercial_info_expires_at) : null;
  return !!row && row.state === 'PROVISIONED' && row.registry_status === 'SUBMITTED' && !!row.last_synced_at && !row.last_error_code && Number(row.registry_revision) === Number(row.revision)
    && ['general', 'commercialInfo', 'documentation', 'bankAccountInfo'].every(key => status?.[key] === 'APPROVED')
    && (row.commercial_info_expired === false || row.commercial_info_expired === 0) && (expiry === null || Number.isFinite(expiry) && expiry > now);
}

interface Dependencies { read: typeof query; connection: typeof getConnection; features: typeof resolveEventFeatures; environment: () => string; audit: typeof logSecurityEvent; id: () => string }
export function createEventFinancialBindings(overrides: Partial<Dependencies> = {}) {
  const d = { read: query, connection: getConnection, features: resolveEventFeatures, environment: eventEnvironment, audit: logSecurityEvent, id: randomUUID, ...overrides };
  const env = () => { const value = d.environment(); if (!['development', 'staging', 'production'].includes(value)) return fail(503, 'INVALID_FINANCE_ENVIRONMENT', 'Configuração financeira indisponível.'); return value; };
  const guard = (org: string, campus: string | null, user: AuthUser) => {
    if (!recipientId(org) || org === 'global' || !enforceTenant(user, org).allowed || !enforceRole(user, EVENT_FINANCE_ROLES).allowed) fail(403, 'FINANCIAL_BINDING_FORBIDDEN', 'Sem permissão para gerenciar o recebimento.');
    if (!user.isSuperAdmin && !user.campusIds.includes('all') && (!campus || !user.campusIds.includes(campus))) fail(403, 'FINANCIAL_CAMPUS_FORBIDDEN', 'Sem acesso a este escopo de recebimento.');
  };
  const features = async (org: string, campus: string | null) => { const f = await d.features(org, campus); if (!f.flags['events.module_enabled'] || !f.flags['events.financial_bindings']) fail(403, 'FINANCIAL_BINDINGS_DISABLED', 'A vinculação financeira não está habilitada.'); };
  async function eventCampus(org: string, campus: string | null, event: string | null, read = d.read): Promise<void> {
    if (!event) return;
    if (!recipientId(event)) fail(400, 'INVALID_EVENT', 'Evento inválido.');
    const found = (await read('SELECT campus_id FROM events WHERE organization_id = ? AND id = ?', [org, event])).rows;
    if (found.length !== 1 || (found[0].campus_id || null) !== campus) fail(404, 'EVENT_SCOPE_NOT_FOUND', 'Evento não encontrado neste escopo.');
  }
  const recipientSql = 'SELECT r.id,r.display_name,r.campus_id,r.revision,r.status AS registry_status,o.registry_revision,o.state,o.status_json,o.commercial_info_expired,o.commercial_info_expires_at,o.last_synced_at,o.last_error_code FROM event_receiver_registry r LEFT JOIN event_recipient_onboarding o ON o.organization_id=r.organization_id AND o.environment=r.environment AND o.recipient_id=r.id WHERE r.organization_id = ? AND r.environment = ?';
  async function chain(org: string, environment: string, campus: string | null, event: string | null, read = d.read, lock = false) {
    const wanted = keys(campus, event);
    return (await read(`SELECT * FROM event_financial_bindings WHERE organization_id = ? AND environment = ? AND scope_key IN (${wanted.map(() => '?').join(',')}) ORDER BY scope_key${lock ? ' FOR UPDATE' : ''}`, [org, environment, ...wanted])).rows;
  }
  const chosen = (rows: any[], campus: string | null, event: string | null) => [...keys(campus, event)].reverse().map(key => rows.find(row => row.scope_key === key && row.recipient_id)).find(Boolean);
  async function get(org: string, campus: string | null, event: string | null, user: AuthUser) {
    guard(org, campus, user); await features(org, campus); await eventCampus(org, campus, event);
    const environment = env(), rows = await chain(org, environment, campus, event), target = keys(campus, event).at(-1)!;
    const selected = chosen(rows, campus, event), local = rows.find(row => row.scope_key === target);
    const recipients = (await d.read(recipientSql + (campus ? ' AND (r.campus_id IS NULL OR r.campus_id = ?)' : ' AND r.campus_id IS NULL') + ' ORDER BY r.display_name,r.id LIMIT 200', [org, environment, ...(campus ? [campus] : [])])).rows;
    const matched = recipients.find(row => row.id === selected?.recipient_id);
    return { data: { revision: Number(local?.revision || 0), recipient_id: selected?.recipient_id || null, recipient_name: matched?.display_name || null, scope: scopeName(target), campus_id: campus, event_id: event, inherited: !!selected && selected.scope_key !== target, source_scope: selected ? scopeName(selected.scope_key) : null, charges_eligible: recipientChargesEligible(matched) },
      recipients: recipients.map(row => ({ id: row.id, display_name: row.display_name, campus_id: row.campus_id || null, charges_eligible: recipientChargesEligible(row), provider_status: row.state || 'NOT_PROVISIONED' })), environment };
  }
  async function save(org: string, raw: unknown, user: AuthUser, request?: any) {
    const p = strictObject(raw, ['organization_id', 'campus_id', 'event_id', 'recipient_id', 'expected_revision', 'authorization_confirmed']);
    const campus = normalizeReceiverCampus(p.campus_id), event = p.event_id == null ? null : p.event_id;
    if (p.organization_id !== org || !Number.isSafeInteger(p.expected_revision) || p.expected_revision < 0 || p.authorization_confirmed !== true || p.recipient_id !== null && !recipientId(p.recipient_id)) fail(400, 'INVALID_FINANCIAL_BINDING', 'Confira o recebedor, a autorização e a revisão.');
    guard(org, campus, user); await features(org, campus); const environment = env(), connection = await d.connection();
    try {
      await connection.beginTransaction();
      const read: typeof query = async (sql, values) => { const [rows] = await connection.query(sql, values as any); return { rows: rows as any[] }; };
      await eventCampus(org, campus, event, read);
      if (campus && !(await read('SELECT id FROM campuses WHERE organization_id = ? AND id = ?', [org, campus])).rows.length) fail(404, 'FINANCIAL_CAMPUS_NOT_FOUND', 'Unidade não encontrada.');
      const target = keys(campus, event).at(-1)!, id = d.id();
      await connection.query('INSERT IGNORE INTO event_financial_bindings(organization_id,environment,scope_key,id,campus_id,event_id,recipient_id,revision,updated_by) VALUES(?,?,?,?,?,?,NULL,0,?)', [org, environment, target, id, campus, event, user.userId]);
      const row = (await read('SELECT * FROM event_financial_bindings WHERE organization_id = ? AND environment = ? AND scope_key = ? FOR UPDATE', [org, environment, target])).rows[0];
      if (Number(row.revision) !== p.expected_revision) fail(409, 'FINANCIAL_BINDING_CONFLICT', 'O recebimento mudou. Recarregue antes de salvar.');
      if (p.recipient_id !== null) {
        const receiver = (await read(recipientSql + ' AND r.id = ? FOR UPDATE', [org, environment, p.recipient_id])).rows[0];
        if (!receiver || receiver.campus_id && receiver.campus_id !== campus || !recipientChargesEligible(receiver)) fail(409, 'RECIPIENT_NOT_ELIGIBLE', 'O recebedor precisa estar credenciado e apto para este escopo.');
      }
      await connection.query('UPDATE event_financial_bindings SET recipient_id=?,revision=revision+1,updated_by=?,updated_at=UTC_TIMESTAMP(3) WHERE organization_id = ? AND environment = ? AND scope_key = ? AND revision = ?', [p.recipient_id, user.userId, org, environment, target, p.expected_revision]);
      await d.audit({ organizationId: org, campusId: campus, user, action: 'UPDATE_EVENT_FINANCIAL_BINDING', resource: 'event_financial_bindings', resourceId: row.id, details: { scope: scopeName(target), event_id: event, recipient_id: p.recipient_id, revision: p.expected_revision + 1 }, event: request, strict: true, executor: (sql, values) => connection.query(sql, values) });
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
    return get(org, campus, event, user);
  }
  async function resolve(org: string, event: any): Promise<EventFinancialBindingSnapshot> {
    const environment = env(), campus = event.campus_id || null;
    await features(org, campus);
    const rows = await chain(org, environment, campus, event.id), selected = chosen(rows, campus, event.id);
    if (!selected) return fail(503, 'EVENT_FINANCIAL_BINDING_REQUIRED', 'O recebimento deste evento precisa ser configurado.');
    const receiver = (await d.read(recipientSql + ' AND r.id = ?', [org, environment, selected.recipient_id])).rows[0];
    if (!receiver || receiver.campus_id && receiver.campus_id !== campus || !recipientChargesEligible(receiver)) return fail(503, 'EVENT_RECIPIENT_NOT_ELIGIBLE', 'O recebedor deste evento precisa concluir o credenciamento.');
    return { organization_id: org, environment, campus_id: campus, event_id: event.id, binding_id: selected.id, binding_revision: Number(selected.revision), recipient_id: selected.recipient_id, selection_hash: selectionHash(rows) };
  }
  async function assertCurrent(connection: any, snapshot: EventFinancialBindingSnapshot) {
    const read: typeof query = async (sql, values) => { const [rows] = await connection.query(sql, values as any); return { rows: rows as any[] }; };
    const rows = await chain(snapshot.organization_id, snapshot.environment, snapshot.campus_id, snapshot.event_id, read, true);
    if (selectionHash(rows) !== snapshot.selection_hash) fail(409, 'EVENT_FINANCE_CHANGED', 'O recebimento mudou. Atualize a oferta antes de comprar.');
  }
  return { get, save, resolve, assertCurrent };
}
export const eventFinancialBindings = createEventFinancialBindings();
