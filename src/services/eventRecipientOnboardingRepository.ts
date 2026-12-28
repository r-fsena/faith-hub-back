import { getConnection, query } from '../db';
import { AuthUser } from './authMiddleware';
import { logSecurityEvent } from './auditLogService';
import { decryptReceiverData, loadReceiverDataKey, ReceiverDataKey } from './eventReceiverDataCodec';
import { decryptEventGatewayPrivate, encryptEventGatewayPrivate } from './eventGatewayPrivateCodec';
import { EventOnboardingPrivate, EventOnboardingRecord, EventRecipientCredentials, EventRecipientOnboardingError, EventRecipientRefreshFence, RecipientOnboardingScope, validateOnboardingScope } from '../config/eventRecipientOnboarding';

export interface OnboardingRegistrySource { revision: number; status: string; tax_id?: string }
export interface OnboardingMutationContext { expected_revision?: number; action: string; user?: AuthUser | null; event?: any; refresh_fence?: EventRecipientRefreshFence }
export interface EventOnboardingRepository {
  source(scope: RecipientOnboardingScope, includeTax?: boolean): Promise<OnboardingRegistrySource>;
  get(scope: RecipientOnboardingScope): Promise<EventOnboardingRecord | null>;
  mutate(scope: RecipientOnboardingScope, context: OnboardingMutationContext,
    change: (current: EventOnboardingRecord | null, registry: OnboardingRegistrySource) => EventOnboardingRecord): Promise<EventOnboardingRecord>;
}
export interface EventRecipientIssuerRuntime extends EventRecipientCredentials {
  campus_id: string | null; app_environment: string; registry_revision: number; registry_current_revision: number;
  onboarding_revision: number; charges_eligible: boolean; status: EventOnboardingRecord['account_status']; last_synced_at: string | null;
}
interface Dependencies {
  connection: () => Promise<any>; read: (sql: string, params: any[]) => Promise<{ rows: any[] }>;
  key: typeof loadReceiverDataKey; audit: typeof logSecurityEvent; now: () => Date;
}
const defaults: Dependencies = { connection: getConnection, read: query, key: loadReceiverDataKey, audit: logSecurityEvent, now: () => new Date() };
const fail = (status: number, code: string, message: string): never => { throw new EventRecipientOnboardingError(status, code, message); };
const parseJson = (value: any) => typeof value === 'string' ? JSON.parse(value) : value;
export const onboardingIso = (value: any): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(/[zZ]|[+-]\d\d:\d\d$/.test(String(value)) ? value : String(value).replace(' ', 'T') + 'Z');
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const sqlTime = (value: string | null) => value ? value.slice(0, 23).replace('T', ' ') : null;
const scopeOf = (record: Pick<EventOnboardingRecord, 'organization_id' | 'environment' | 'recipient_id' | 'revision'>) => ({ organization_id: record.organization_id, environment: record.environment, id: record.recipient_id, revision: record.revision, purpose: 'EVENT_RECIPIENT_ONBOARDING' as const });
export function recipientChargesEligible(record: EventOnboardingRecord, now = Date.now()): boolean {
  return record.state === 'PROVISIONED' && record.registry_status === 'SUBMITTED'
    && record.registry_revision === record.registry_current_revision && !!record.private_data.credentials
    && !!record.account_status && ['general', 'commercialInfo', 'documentation', 'bankAccountInfo'].every(key => (record.account_status as any)[key] === 'APPROVED')
    && record.commercial_info_expired === false && !!record.last_synced_at && !record.last_error_code
    && (!record.commercial_info_expires_at || new Date(record.commercial_info_expires_at).getTime() > now);
}
export function createEventRecipientOnboardingRepository(overrides: Partial<Dependencies> = {}): EventOnboardingRepository & {
  getIssuerRuntime(org: string, recipient: string, environment: RecipientOnboardingScope['environment'], options?: { forExistingOrder?: boolean; expectedAccountId?: string }): Promise<EventRecipientIssuerRuntime>;
} {
  const dep = { ...defaults, ...overrides };
  const selectRegistry = 'SELECT revision,status,encrypted_payload FROM event_receiver_registry WHERE organization_id = ? AND environment = ? AND id = ? AND campus_id <=> ?';
  const selectOnboarding = 'SELECT * FROM event_recipient_onboarding WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND campus_id <=> ?';
  async function registrySource(scope: RecipientOnboardingScope, read: (sql: string, params: any[]) => Promise<any[]>, includeTax: boolean, suppliedKey?: ReceiverDataKey): Promise<OnboardingRegistrySource> {
    const rows = await read(selectRegistry, [scope.organization_id, scope.environment, scope.recipient_id, scope.campus_id]);
    if (!rows.length) return fail(404, 'RECIPIENT_NOT_FOUND', 'O recebedor não foi encontrado neste escopo.');
    const row = rows[0], result: OnboardingRegistrySource = { revision: Number(row.revision), status: row.status };
    if (includeTax) {
      const material = suppliedKey || await dep.key(scope.environment);
      result.tax_id = decryptReceiverData(row.encrypted_payload, { organization_id: scope.organization_id, environment: scope.environment, id: scope.recipient_id, revision: Number(row.revision) }, material).tax_id;
    }
    return result;
  }
  async function hydrate(row: any, registry: OnboardingRegistrySource, material?: ReceiverDataKey): Promise<EventOnboardingRecord> {
    const key = material || await dep.key(row.environment);
    return { organization_id: row.organization_id, environment: row.environment, recipient_id: row.recipient_id, campus_id: row.campus_id || null,
      revision: Number(row.revision), registry_revision: Number(row.registry_revision), registry_current_revision: registry.revision, registry_status: registry.status,
      state: row.state, encrypted_payload: row.encrypted_payload,
      private_data: decryptEventGatewayPrivate<EventOnboardingPrivate>(row.encrypted_payload, scopeOf({ ...row, revision: Number(row.revision) }), key),
      account_id: row.account_id || null, wallet_id: row.wallet_id || null, parent_account_id: row.parent_account_id || null, attempt_id: row.attempt_id || null,
      provider_created_at: onboardingIso(row.provider_created_at), account_status: row.status_json ? parseJson(row.status_json) : null,
      commercial_info_expired: row.commercial_info_expired == null ? null : !!Number(row.commercial_info_expired), commercial_info_expires_at: onboardingIso(row.commercial_info_expires_at),
      last_synced_at: onboardingIso(row.last_synced_at), last_error_code: row.last_error_code || null };
  }
  async function source(scope: RecipientOnboardingScope, includeTax = false) {
    validateOnboardingScope(scope);
    return registrySource(scope, async (sql, params) => (await dep.read(sql, params)).rows, includeTax);
  }
  async function get(scope: RecipientOnboardingScope) {
    validateOnboardingScope(scope);
    const registry = await source(scope), rows = (await dep.read(selectOnboarding, [scope.organization_id, scope.environment, scope.recipient_id, scope.campus_id])).rows;
    return rows.length ? hydrate(rows[0], registry) : null;
  }
  async function mutate(scope: RecipientOnboardingScope, context: OnboardingMutationContext, change: (current: EventOnboardingRecord | null, registry: OnboardingRegistrySource) => EventOnboardingRecord) {
    validateOnboardingScope(scope);
    const material = await dep.key(scope.environment), connection = await dep.connection();
    try {
      await connection.beginTransaction();
      const readLocked = async (sql: string, params: any[]) => { const [rows] = await connection.query(sql + ' FOR UPDATE', params); return rows; };
      const registry = await registrySource(scope, readLocked, true, material);
      const rows = await readLocked(selectOnboarding, [scope.organization_id, scope.environment, scope.recipient_id, scope.campus_id]);
      const current = rows.length ? await hydrate(rows[0], registry, material) : null;
      if (context.expected_revision !== undefined && (current?.revision || 0) !== context.expected_revision) return fail(409, 'ONBOARDING_REVISION_CONFLICT', 'O credenciamento mudou. Recarregue antes de continuar.');
      if (context.refresh_fence) {
        const [leases]: any = await connection.query("SELECT provider_event_id FROM event_recipient_refresh_events WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND provider_event_id = ? AND campus_id <=> ? AND status = 'PROCESSING' AND lease_token = ? AND lease_until > ? FOR UPDATE", [scope.organization_id, scope.environment, scope.recipient_id, context.refresh_fence.provider_event_id, scope.campus_id, context.refresh_fence.lease_token, sqlTime(dep.now().toISOString())]);
        if (leases.length !== 1) return fail(409, 'ONBOARDING_REFRESH_LEASE_LOST', 'A atualização foi assumida por outro processamento.');
      }
      const next = change(current, registry), revision = (current?.revision || 0) + 1;
      if (next.organization_id !== scope.organization_id || next.environment !== scope.environment || next.recipient_id !== scope.recipient_id || next.campus_id !== scope.campus_id) return fail(400, 'INVALID_ONBOARDING_SCOPE', 'O vínculo do credenciamento não pode ser alterado.');
      next.revision = revision; next.registry_current_revision = registry.revision; next.registry_status = registry.status;
      const encrypted = encryptEventGatewayPrivate(next.private_data, scopeOf(next), material);
      const time = sqlTime(dep.now().toISOString());
      if (!current) {
        await connection.query('INSERT INTO event_recipient_onboarding(organization_id,environment,recipient_id,campus_id,revision,registry_revision,state,encrypted_payload,account_id,wallet_id,parent_account_id,attempt_id,provider_created_at,status_json,commercial_info_expired,commercial_info_expires_at,last_synced_at,last_error_code,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [scope.organization_id, scope.environment, scope.recipient_id, scope.campus_id, revision, next.registry_revision, next.state, encrypted, next.account_id, next.wallet_id, next.parent_account_id, next.attempt_id, sqlTime(next.provider_created_at), next.account_status ? JSON.stringify(next.account_status) : null, next.commercial_info_expired, sqlTime(next.commercial_info_expires_at), sqlTime(next.last_synced_at), next.last_error_code, time, time]);
      } else {
        await connection.query('UPDATE event_recipient_onboarding SET revision=?,registry_revision=?,state=?,encrypted_payload=?,account_id=?,wallet_id=?,parent_account_id=?,attempt_id=?,provider_created_at=?,status_json=?,commercial_info_expired=?,commercial_info_expires_at=?,last_synced_at=?,last_error_code=?,updated_at=? WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND campus_id <=> ? AND revision = ?',
          [revision, next.registry_revision, next.state, encrypted, next.account_id, next.wallet_id, next.parent_account_id, next.attempt_id, sqlTime(next.provider_created_at), next.account_status ? JSON.stringify(next.account_status) : null, next.commercial_info_expired, sqlTime(next.commercial_info_expires_at), sqlTime(next.last_synced_at), next.last_error_code, time, scope.organization_id, scope.environment, scope.recipient_id, scope.campus_id, current.revision]);
      }
      await dep.audit({ organizationId: scope.organization_id, campusId: scope.campus_id, user: context.user || null, action: context.action,
        resource: 'event_recipient_onboarding', resourceId: scope.recipient_id, details: { revision, registry_revision: next.registry_revision, state: next.state,
          ...(context.action === 'SAVE_EVENT_RECIPIENT_ONBOARDING_PROFILE' ? { operator_authorization_attested: true } : {}), charges_eligible: recipientChargesEligible(next, dep.now().getTime()), payouts_enabled: false },
        event: context.event, strict: true, executor: (sql, params) => connection.query(sql, params) });
      await connection.commit();
      return next;
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  }
  async function getIssuerRuntime(org: string, recipient: string, environment: RecipientOnboardingScope['environment'], options: { forExistingOrder?: boolean; expectedAccountId?: string } = {}): Promise<EventRecipientIssuerRuntime> {
    // This internal reader is never exposed by the HTTP handler. Its caller owns the frozen order/binding scope.
    validateOnboardingScope({ organization_id: org, recipient_id: recipient, campus_id: null, environment });
    const rows = (await dep.read('SELECT o.*,r.revision AS registry_current_revision,r.status AS registry_status FROM event_recipient_onboarding o INNER JOIN event_receiver_registry r ON r.organization_id=o.organization_id AND r.environment=o.environment AND r.id=o.recipient_id AND r.campus_id <=> o.campus_id WHERE o.organization_id = ? AND o.environment = ? AND o.recipient_id = ?', [org, environment, recipient])).rows;
    if (rows.length !== 1) return fail(503, 'EVENT_ISSUER_UNAVAILABLE', 'O recebimento deste evento precisa ser conferido.');
    const row = rows[0], record = await hydrate(row, { revision: Number(row.registry_current_revision), status: row.registry_status });
    const credentials = record.private_data.credentials;
    if (record.state !== 'PROVISIONED' || !credentials || credentials.organization_id !== org || credentials.recipient_id !== recipient
      || credentials.environment !== (environment === 'production' ? 'production' : 'sandbox')
      || credentials.account_id !== record.account_id || credentials.wallet_id !== record.wallet_id || credentials.parent_account_id !== record.parent_account_id) return fail(503, 'EVENT_ISSUER_UNAVAILABLE', 'O recebimento deste evento precisa ser conferido.');
    const eligible = recipientChargesEligible(record, dep.now().getTime());
    if (options.forExistingOrder) {
      if (!options.expectedAccountId || options.expectedAccountId !== credentials.account_id) return fail(403, 'EVENT_ISSUER_SNAPSHOT_MISMATCH', 'O pagamento não pertence à conta vinculada ao pedido.');
    } else if (!eligible) return fail(503, 'EVENT_ISSUER_NOT_APPROVED', 'O credenciamento do recebedor ainda não está apto para novas vendas.');
    return { ...credentials, campus_id: record.campus_id, app_environment: environment, registry_revision: record.registry_revision, registry_current_revision: record.registry_current_revision,
      onboarding_revision: record.revision, charges_eligible: eligible, status: record.account_status, last_synced_at: record.last_synced_at };
  }
  return { source, get, mutate, getIssuerRuntime };
}
export const eventRecipientOnboardingRepository = createEventRecipientOnboardingRepository();
export const getIssuerRuntime = eventRecipientOnboardingRepository.getIssuerRuntime;
