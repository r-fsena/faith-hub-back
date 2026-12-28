import { createHmac, randomUUID } from 'node:crypto';
import { AuthUser, enforceRole, enforceTenant } from './authMiddleware';
import { eventEnvironment, resolveEventFeatures } from './eventFeatureService';
import { normalizeReceiverCampus, normalizeReceiverCnpj, recipientId } from '../config/eventReceiverRegistry';
import { EventOnboardingDocument, EventOnboardingProfile, EventOnboardingRecord, EventRecipientAccountStatus, EventRecipientCredentials, EventRecipientOnboardingError, EventRecipientRefreshFence, RecipientOnboardingScope, providerSubaccountPayload, validateEventOnboardingProfile } from '../config/eventRecipientOnboarding';
import { createEventAsaasClient, EventAsaasClient, EventAsaasFailure, EventAsaasPlatformConfig, loadEventAsaasPlatformConfig } from './eventAsaasClient';
import { EventOnboardingRepository, eventRecipientOnboardingRepository, onboardingIso, recipientChargesEligible } from './eventRecipientOnboardingRepository';

const ROLES = ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'];
const ACCOUNT_KEYS = ['general', 'commercialInfo', 'documentation', 'bankAccountInfo'] as const;
const ACCOUNT_STATES = new Set(['PENDING', 'APPROVED', 'REJECTED', 'AWAITING_APPROVAL']);
const DOCUMENT_STATES = new Set(['NOT_SENT', 'PENDING', 'APPROVED', 'REJECTED', 'IGNORED']);
export const EVENT_SUBACCOUNT_WEBHOOK_EVENTS = [
  'PAYMENT_CREATED', 'PAYMENT_UPDATED', 'PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED', 'PAYMENT_DELETED', 'PAYMENT_RESTORED',
  'PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED', 'PAYMENT_REFUND_IN_PROGRESS', 'PAYMENT_REFUND_DENIED',
  'PAYMENT_SPLIT_DONE', 'PAYMENT_SPLIT_DIVERGENCE_BLOCK', 'PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED',
  'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_APPROVED', 'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_AWAITING_APPROVAL', 'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_PENDING', 'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_REJECTED',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_APPROVED', 'ACCOUNT_STATUS_COMMERCIAL_INFO_AWAITING_APPROVAL', 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRED', 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRING_SOON', 'ACCOUNT_STATUS_COMMERCIAL_INFO_PENDING', 'ACCOUNT_STATUS_COMMERCIAL_INFO_REJECTED',
  'ACCOUNT_STATUS_DOCUMENT_APPROVED', 'ACCOUNT_STATUS_DOCUMENT_AWAITING_APPROVAL', 'ACCOUNT_STATUS_DOCUMENT_PENDING', 'ACCOUNT_STATUS_DOCUMENT_REJECTED',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED', 'ACCOUNT_STATUS_GENERAL_APPROVAL_AWAITING_APPROVAL', 'ACCOUNT_STATUS_GENERAL_APPROVAL_PENDING', 'ACCOUNT_STATUS_GENERAL_APPROVAL_REJECTED',
  'ACCOUNT_STATUS_DISABLED', 'ACCOUNT_STATUS_DISABLE_SCHEDULED', 'ACCOUNT_STATUS_DISABLE_SCHEDULE_CANCELLED',
];
const fail = (status: number, code: string, message: string): never => { throw new EventRecipientOnboardingError(status, code, message); };
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const object = (raw: unknown, keys: string[]) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !keys.includes(key))) return fail(400, 'INVALID_ONBOARDING_REQUEST', 'Confira os dados de credenciamento.');
  return raw as Record<string, any>;
};
interface Dependencies {
  repository: EventOnboardingRepository; features: typeof resolveEventFeatures; environment: () => string;
  platform: typeof loadEventAsaasPlatformConfig; client: typeof createEventAsaasClient; now: () => Date; id: () => string;
}
const defaults: Dependencies = { repository: eventRecipientOnboardingRepository, features: resolveEventFeatures, environment: eventEnvironment,
  platform: loadEventAsaasPlatformConfig, client: createEventAsaasClient, now: () => new Date(), id: randomUUID };

export function safeEventOnboardingUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 4000) return null;
  try {
    const url = new URL(raw), host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.hash
      || !(host === 'asaas.com' || host.endsWith('.asaas.com') || host === 'asaas.com.br' || host.endsWith('.asaas.com.br'))) return null;
    return url.toString();
  } catch { return null; }
}
export function normalizeEventOnboardingDocuments(raw: any): EventOnboardingDocument[] {
  if (!raw || !Array.isArray(raw.data) || raw.data.length > 100) throw new EventAsaasFailure('EVENT_GATEWAY_INVALID_DOCUMENTS', false);
  return raw.data.map((entry: any) => {
    if (!entry || !identifier(entry.id)) throw new EventAsaasFailure('EVENT_GATEWAY_INVALID_DOCUMENTS', false);
    return { id: entry.id, title: typeof entry.title === 'string' ? entry.title.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 160) : 'Documentação cadastral',
      status: DOCUMENT_STATES.has(entry.status) ? entry.status : 'UNKNOWN', onboarding_url: safeEventOnboardingUrl(entry.onboardingUrl), expires_at: onboardingIso(entry.onboardingUrlExpirationDate) };
  });
}
export function normalizeEventAccountStatus(raw: any): EventRecipientAccountStatus {
  if (!raw || !identifier(raw.id)) throw new EventAsaasFailure('EVENT_GATEWAY_INVALID_ACCOUNT_STATUS', false);
  const result = {} as EventRecipientAccountStatus;
  for (const key of ACCOUNT_KEYS) result[key] = ACCOUNT_STATES.has(raw[key]) ? raw[key] : 'UNKNOWN';
  if (['ACCOUNT_OPENING_BLOCKED', 'ACCOUNT_OWNERSHIP_CHANGE_BLOCKED', 'IN_PROGRESS'].includes(raw.bacenAccountOpeningPermission)) result.general = 'PENDING';
  return result;
}
function dto(record: EventOnboardingRecord | null, scope: RecipientOnboardingScope, now: number, registry?: { revision: number; status: string }, platformReady = false) {
  const nextCheck = record?.provider_created_at ? new Date(new Date(record.provider_created_at).getTime() + 15000).toISOString() : null;
  return { recipient_id: scope.recipient_id, organization_id: scope.organization_id, campus_id: scope.campus_id,
    revision: record?.revision || 0, state: record?.state || 'NOT_PROVISIONED', profile_complete: !!record?.private_data.profile,
    account_status: record?.account_status || null, documents: record?.private_data.documents || [],
    commercial_info_expired: record?.commercial_info_expired ?? null, commercial_info_expires_at: record?.commercial_info_expires_at || null,
    registry_status: record?.registry_status || registry?.status || null,
    registry_revision_matches: !record || record.registry_revision === record.registry_current_revision,
    platform_onboarding_ready: platformReady,
    can_provision: platformReady && !!record?.private_data.profile && record.state === 'NOT_PROVISIONED' && record.registry_status === 'SUBMITTED' && record.registry_revision === record.registry_current_revision,
    next_documents_check_at: nextCheck, charges_eligible: !!record && recipientChargesEligible(record, now),
    payouts_enabled: false as const, last_synced_at: record?.last_synced_at || null,
    last_error_code: record?.last_error_code || null };
}

export function createEventRecipientOnboardingService(overrides: Partial<Dependencies> = {}) {
  const dep = { ...defaults, ...overrides };
  async function platformOnboardingReady(environment: RecipientOnboardingScope['environment']): Promise<boolean> {
    try {
      const platform = await dep.platform(environment);
      return platform.enabled === true && platform.onboarding_enabled === true;
    } catch { return false; }
  }
  function scopeFor(org: string, id: string, campus: unknown, user?: AuthUser | null, internal = false): RecipientOnboardingScope {
    const environment = dep.environment();
    if (!['development', 'staging', 'production'].includes(environment)) return fail(503, 'INVALID_ONBOARDING_ENVIRONMENT', 'O credenciamento precisa ser configurado.');
    if (!recipientId(org) || org === 'global' || !recipientId(id)) return fail(400, 'INVALID_ONBOARDING_SCOPE', 'Confira o recebedor e a organização.');
    const campusId = normalizeReceiverCampus(campus);
    if (!internal && !user) return fail(401, 'ONBOARDING_AUTH_REQUIRED', 'Entre com sua conta para continuar.');
    if (user && (!enforceTenant(user, org).allowed || !enforceRole(user, ROLES).allowed
      || !user.isSuperAdmin && !user.campusIds.includes('all') && (!campusId || !user.campusIds.includes(campusId)))) return fail(403, 'ONBOARDING_ACCESS_DENIED', 'Seu perfil não pode acessar este credenciamento.');
    return { organization_id: org, recipient_id: id, campus_id: campusId, environment: environment as RecipientOnboardingScope['environment'] };
  }
  async function guard(scope: RecipientOnboardingScope) {
    const flags = (await dep.features(scope.organization_id, scope.campus_id)).flags;
    if (!flags['events.module_enabled'] || !flags['events.receiver_registry'] || !flags['events.recipient_onboarding']) return fail(403, 'EVENT_ONBOARDING_DISABLED', 'O credenciamento de recebedores não está habilitado.');
  }
  function request(raw: unknown, org: string, withProfile = false) {
    const value = object(raw, withProfile ? ['organization_id', 'campus_id', 'expected_revision', 'authorization_confirmed', 'profile'] : ['organization_id', 'campus_id', 'expected_revision']);
    if (value.organization_id !== org || !Number.isSafeInteger(value.expected_revision) || value.expected_revision < 0) return fail(400, 'INVALID_ONBOARDING_REQUEST', 'Confira a organização e a revisão do credenciamento.');
    if (withProfile && value.authorization_confirmed !== true) return fail(400, 'ONBOARDING_AUTHORIZATION_REQUIRED', 'Confirme sua autorização para cadastrar os dados deste titular.');
    return value;
  }
  async function get(org: string, id: string, campus: unknown, user: AuthUser) {
    const scope = scopeFor(org, id, campus, user); await guard(scope);
    const record = await dep.repository.get(scope), registry = record ? undefined : await dep.repository.source(scope);
    return { data: dto(record, scope, dep.now().getTime(), registry, await platformOnboardingReady(scope.environment)) };
  }
  async function saveProfile(org: string, id: string, raw: unknown, user: AuthUser, event?: any) {
    const body = request(raw, org, true), scope = scopeFor(org, id, body.campus_id, user); await guard(scope);
    const profile = validateEventOnboardingProfile(body.profile);
    const record = await dep.repository.mutate(scope, { expected_revision: body.expected_revision, action: 'SAVE_EVENT_RECIPIENT_ONBOARDING_PROFILE', user, event }, (current, registry) => {
      if (current && current.state !== 'NOT_PROVISIONED') return fail(409, 'ONBOARDING_PROFILE_LOCKED', 'O credenciamento já foi iniciado. Confira sua situação antes de alterar os dados.');
      return { ...scope, revision: 0, registry_revision: registry.revision, registry_current_revision: registry.revision, registry_status: registry.status,
        state: 'NOT_PROVISIONED', private_data: { tax_id: registry.tax_id!, profile, credentials: null, documents: [] },
        account_id: null, wallet_id: null, parent_account_id: null, attempt_id: null, provider_created_at: null, account_status: null,
        commercial_info_expired: null, commercial_info_expires_at: null, last_synced_at: null, last_error_code: null };
    });
    return { data: dto(record, scope, dep.now().getTime(), undefined, await platformOnboardingReady(scope.environment)) };
  }
  async function provision(org: string, id: string, raw: unknown, user: AuthUser, event?: any) {
    const body = request(raw, org), scope = scopeFor(org, id, body.campus_id, user); await guard(scope);
    const platform = await dep.platform(scope.environment);
    if (!platform.enabled || !platform.onboarding_enabled) return fail(503, 'EVENT_ONBOARDING_UNAVAILABLE', 'O credenciamento ainda não foi liberado pela plataforma.');
    const attempt = dep.id(), webhookSecret = createHmac('sha256', platform.webhook_secret).update(`faithhub:events:${org}:${id}`).digest('hex');
    const claimed = await dep.repository.mutate(scope, { expected_revision: body.expected_revision, action: 'START_EVENT_RECIPIENT_PROVISIONING', user, event }, (current, registry) => {
      if (!current?.private_data.profile) return fail(409, 'ONBOARDING_PROFILE_REQUIRED', 'Preencha os dados de credenciamento antes de continuar.');
      if (current.state !== 'NOT_PROVISIONED') return fail(409, 'ONBOARDING_ALREADY_STARTED', 'O credenciamento já foi solicitado. Atualize sua situação; uma nova conta não será criada.');
      if (registry.status !== 'SUBMITTED' || registry.revision !== current.registry_revision || registry.tax_id !== current.private_data.tax_id) return fail(409, 'ONBOARDING_REGISTRY_CHANGED', 'Envie o cadastro para revisão e confira novamente seus dados de credenciamento.');
      return { ...current, state: 'PROVISIONING', attempt_id: attempt, parent_account_id: platform.account_id,
        private_data: { ...current.private_data, provisioning_webhook_secret: webhookSecret }, last_error_code: null };
    });
    try {
      const client = dep.client({ apiKey: platform.api_key, environment: platform.environment });
      const url = `${platform.webhook_url}/event-payments/recipients/${encodeURIComponent(org)}/${encodeURIComponent(id)}/webhook`;
      const rawAccount = await client.request<any>('POST', '/accounts', { ...providerSubaccountPayload(claimed.private_data.profile, claimed.private_data.tax_id),
        webhooks: [{ name: 'Faith Hubs Eventos', url, email: platform.notification_email, enabled: true, interrupted: false, authToken: webhookSecret, apiVersion: 3, sendType: 'SEQUENTIALLY', events: EVENT_SUBACCOUNT_WEBHOOK_EVENTS }] });
      const topKey = rawAccount?.apiKey, nestedKey = rawAccount?.accessToken?.apiKey, apiKey = nestedKey || topKey;
      if (!rawAccount || !identifier(rawAccount.id) || !identifier(rawAccount.walletId) || typeof apiKey !== 'string' || apiKey.length < 10 || apiKey.length > 4096 || /[\r\n]/.test(apiKey)
        || topKey && nestedKey && topKey !== nestedKey) throw new EventAsaasFailure('EVENT_GATEWAY_INVALID_SUBACCOUNT', true);
      const credentials: EventRecipientCredentials = { purpose: 'EVENT_RECIPIENT_ISSUER', environment: platform.environment, organization_id: org, recipient_id: id,
        account_id: rawAccount.id, wallet_id: rawAccount.walletId, parent_account_id: platform.account_id, api_key: apiKey, webhook_secret: webhookSecret };
      let identityMismatch = rawAccount.id === platform.account_id || rawAccount.walletId === platform.wallet_id;
      if (rawAccount.cpfCnpj !== undefined) {
        try { identityMismatch ||= normalizeReceiverCnpj(rawAccount.cpfCnpj) !== claimed.private_data.tax_id; }
        catch { identityMismatch = true; }
      }
      // Capture the one-time credential before any later provider query.
      const completed = await dep.repository.mutate(scope, { action: 'COMPLETE_EVENT_RECIPIENT_PROVISIONING', user, event }, current => {
        if (!current || current.attempt_id !== attempt || current.state !== 'PROVISIONING') return fail(409, 'ONBOARDING_ATTEMPT_CHANGED', 'A solicitação de credenciamento precisa ser conferida.');
        return { ...current, state: identityMismatch ? 'PROVISIONING_UNCERTAIN' : 'PROVISIONED', account_id: credentials.account_id, wallet_id: credentials.wallet_id,
          parent_account_id: credentials.parent_account_id, private_data: { ...current.private_data, credentials }, provider_created_at: dep.now().toISOString(),
          commercial_info_expired: typeof rawAccount.commercialInfoExpiration?.isExpired === 'boolean' ? rawAccount.commercialInfoExpiration.isExpired : null,
          commercial_info_expires_at: onboardingIso(rawAccount.commercialInfoExpiration?.scheduledDate), last_error_code: identityMismatch ? 'ONBOARDING_ACCOUNT_IDENTITY_MISMATCH' : null };
      });
      return { data: dto(completed, scope, dep.now().getTime(), undefined, true) };
    } catch (error) {
      const uncertain = !(error instanceof EventAsaasFailure) || error.uncertain;
      const code = error instanceof EventAsaasFailure ? error.code : 'ONBOARDING_COMPLETION_UNCERTAIN';
      try {
        await dep.repository.mutate(scope, { action: uncertain ? 'MARK_EVENT_RECIPIENT_PROVISIONING_UNCERTAIN' : 'FAIL_EVENT_RECIPIENT_PROVISIONING', user, event }, current => {
          if (!current || current.attempt_id !== attempt || current.state !== 'PROVISIONING') return fail(409, 'ONBOARDING_ATTEMPT_CHANGED', 'A solicitação de credenciamento precisa ser conferida.');
          return { ...current, state: uncertain ? 'PROVISIONING_UNCERTAIN' : 'NOT_PROVISIONED', last_error_code: code };
        });
      } catch { /* A still-PROVISIONING row also prevents a second POST after persistence failure. */ }
      return fail(uncertain ? 409 : 503, uncertain ? 'ONBOARDING_RECONCILIATION_REQUIRED' : 'ONBOARDING_PROVIDER_REJECTED', uncertain
        ? 'A solicitação precisa ser conferida pela plataforma antes de tentar novamente. Uma nova conta não será criada automaticamente.' : 'O provedor não concluiu o credenciamento. Confira os dados e tente novamente.');
    }
  }
  async function refreshRecord(scope: RecipientOnboardingScope, current: EventOnboardingRecord, user?: AuthUser | null, event?: any, fence?: EventRecipientRefreshFence) {
    const credentials = current.private_data.credentials;
    if (current.state !== 'PROVISIONED' || !credentials || credentials.organization_id !== scope.organization_id || credentials.recipient_id !== scope.recipient_id
      || credentials.account_id !== current.account_id || credentials.wallet_id !== current.wallet_id || credentials.parent_account_id !== current.parent_account_id
      || credentials.environment !== (scope.environment === 'production' ? 'production' : 'sandbox')) return fail(409, 'ONBOARDING_ACCOUNT_UNAVAILABLE', 'O credenciamento ainda não permite consultar a conta.');
    const client = dep.client({ apiKey: credentials.api_key, environment: credentials.environment });
    try {
      const [status, commercial] = await Promise.all([client.request<any>('GET', '/myAccount/status/'), client.request<any>('GET', '/myAccount/commercialInfo/')]);
      const accountStatus = normalizeEventAccountStatus(status);
      let companyMatches = false;
      try { companyMatches = normalizeReceiverCnpj(commercial?.cpfCnpj) === current.private_data.tax_id; } catch { /* Invalid provider identity stays ineligible. */ }
      if (status.id !== credentials.account_id || !companyMatches) return fail(409, 'ONBOARDING_ACCOUNT_IDENTITY_MISMATCH', 'A conta do credenciamento precisa ser conferida pela plataforma.');
      const documentsReady = !!current.provider_created_at && dep.now().getTime() >= new Date(current.provider_created_at).getTime() + 15000;
      const documents = documentsReady ? normalizeEventOnboardingDocuments(await client.request('GET', '/myAccount/documents')) : current.private_data.documents;
      return await dep.repository.mutate(scope, { expected_revision: current.revision, action: 'SYNC_EVENT_RECIPIENT_ACCOUNT_STATUS', user, event, refresh_fence: fence }, record => {
      if (!record || record.state !== 'PROVISIONED' || record.account_id !== credentials.account_id || record.attempt_id !== current.attempt_id) return fail(409, 'ONBOARDING_ACCOUNT_CHANGED', 'O credenciamento mudou durante a consulta. Atualize a tela.');
      return { ...record, account_status: accountStatus, private_data: { ...record.private_data, documents },
        commercial_info_expired: typeof commercial.commercialInfoExpiration?.isExpired === 'boolean' ? commercial.commercialInfoExpiration.isExpired : null,
        commercial_info_expires_at: onboardingIso(commercial.commercialInfoExpiration?.scheduledDate), last_synced_at: dep.now().toISOString(), last_error_code: null };
      });
    } catch (error) {
      try {
        await dep.repository.mutate(scope, { expected_revision: current.revision, action: 'FAIL_EVENT_RECIPIENT_ACCOUNT_SYNC', user, event, refresh_fence: fence }, record => {
          if (!record || record.account_id !== credentials.account_id) return fail(409, 'ONBOARDING_ACCOUNT_CHANGED', 'O credenciamento precisa ser conferido.');
          return { ...record, last_error_code: 'ONBOARDING_SYNC_FAILED' };
        });
      } catch { /* Do not expose provider payloads or credentials on a persistence failure. */ }
      if (error instanceof EventRecipientOnboardingError) throw error;
      return fail(503, 'ONBOARDING_SYNC_FAILED', 'Não foi possível atualizar a situação do credenciamento agora.');
    }
  }
  async function sync(org: string, id: string, raw: unknown, user: AuthUser, event?: any) {
    const body = request(raw, org), scope = scopeFor(org, id, body.campus_id, user); await guard(scope);
    const current = await dep.repository.get(scope);
    if (!current || current.revision !== body.expected_revision) return fail(409, 'ONBOARDING_REVISION_CONFLICT', 'O credenciamento mudou. Recarregue antes de consultar.');
    const record = await refreshRecord(scope, current, user, event); return { data: dto(record, scope, dep.now().getTime(), undefined, await platformOnboardingReady(scope.environment)) };
  }
  /** Trusted worker entry point. Keeps reconciliation available when sales flags are turned off. */
  async function refreshInternal(scope: RecipientOnboardingScope, expectedAccountId: string, options: { fence?: EventRecipientRefreshFence } = {}) {
    const normalized = scopeFor(scope.organization_id, scope.recipient_id, scope.campus_id, null, true);
    if (normalized.environment !== scope.environment) return fail(403, 'ONBOARDING_ENVIRONMENT_MISMATCH', 'O ambiente do credenciamento precisa ser conferido.');
    const current = await dep.repository.get(normalized);
    if (!current || current.account_id !== expectedAccountId) return fail(403, 'ONBOARDING_ACCOUNT_IDENTITY_MISMATCH', 'A conta do credenciamento precisa ser conferida.');
    const record = await refreshRecord(normalized, current, null, undefined, options.fence); return { data: dto(record, normalized, dep.now().getTime(), undefined, await platformOnboardingReady(normalized.environment)) };
  }
  return { get, saveProfile, provision, sync, refreshInternal };
}
export const eventRecipientOnboarding = createEventRecipientOnboardingService();
