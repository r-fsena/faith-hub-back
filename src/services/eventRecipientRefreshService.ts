import { randomUUID } from 'node:crypto';
import { getConnection } from '../db';
import { logSecurityEvent } from './auditLogService';
import { eventEnvironment } from './eventFeatureService';
import { recipientId } from '../config/eventReceiverRegistry';
import { EventRecipientOnboardingError, EventRecipientRefreshFence, RecipientOnboardingScope, validateOnboardingScope } from '../config/eventRecipientOnboarding';
import { eventRecipientOnboarding } from './eventRecipientOnboardingService';

/** Only the authenticated webhook boundary may construct this server-side object. */
export interface VerifiedRecipientAccountEvent extends RecipientOnboardingScope {
  authenticated: true; account_id: string; provider_event_id: string; event_type: string;
}
export interface AuthenticatedRecipientRefreshSource {
  organization_id: string; environment: RecipientOnboardingScope['environment']; receiver_id: string;
  issuer_account_id: string; campus_id: string | null;
}
interface Dependencies {
  connection: () => Promise<any>; environment: () => string; now: () => Date; token: () => string; audit: typeof logSecurityEvent;
  refresh: (scope: RecipientOnboardingScope, accountId: string, options: { fence: EventRecipientRefreshFence }) => Promise<any>;
}
const defaults: Dependencies = { connection: getConnection, environment: eventEnvironment, now: () => new Date(), token: randomUUID,
  audit: logSecurityEvent, refresh: (scope, accountId, options) => eventRecipientOnboarding.refreshInternal(scope, accountId, options) };
const fail = (status: number, code: string, message: string): never => { throw new EventRecipientOnboardingError(status, code, message); };
const sqlTime = (date: Date) => date.toISOString().slice(0, 23).replace('T', ' ');
const identifier = (value: unknown, max = 128): value is string => typeof value === 'string' && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);

export function createEventRecipientRefreshService(overrides: Partial<Dependencies> = {}) {
  const dep = { ...defaults, ...overrides };
  function environment() {
    const value = dep.environment();
    if (!['development', 'staging', 'production'].includes(value)) return fail(503, 'INVALID_RECIPIENT_REFRESH_ENVIRONMENT', 'O processamento cadastral precisa ser configurado.');
    return value;
  }
  async function tx<T>(run: (connection: any) => Promise<T>): Promise<T> {
    const connection = await dep.connection();
    try { await connection.beginTransaction(); const value = await run(connection); await connection.commit(); return value; }
    catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  }
  async function audit(connection: any, scope: RecipientOnboardingScope, action: string, details: Record<string, unknown>) {
    await dep.audit({ organizationId: scope.organization_id, campusId: scope.campus_id, user: null, action,
      resource: 'event_recipient_refresh_events', resourceId: scope.recipient_id, details, strict: true,
      executor: (sql, params) => connection.query(sql, params) });
  }
  async function enqueue(source: VerifiedRecipientAccountEvent | AuthenticatedRecipientRefreshSource, providerEventId?: string, eventType?: string) {
    // The three-argument form is composed only after webhook token/account authentication.
    // These are server-resolved source fields, never an HTTP request body.
    const input: VerifiedRecipientAccountEvent = 'recipient_id' in source ? source : {
      authenticated: true, organization_id: source.organization_id, environment: source.environment, recipient_id: source.receiver_id,
      campus_id: source.campus_id, account_id: source.issuer_account_id, provider_event_id: providerEventId!, event_type: eventType!,
    };
    validateOnboardingScope(input);
    if (input.authenticated !== true || input.environment !== environment() || !identifier(input.account_id)
      || !identifier(input.provider_event_id, 200) || !/^ACCOUNT_STATUS_[A-Z_]{1,80}$/.test(input.event_type)) return fail(400, 'INVALID_RECIPIENT_REFRESH_EVENT', 'A notificação cadastral precisa ser conferida.');
    return tx(async connection => {
      // Serializes deduplication/backpressure per recipient, without loading private data.
      const [accounts]: any = await connection.query("SELECT account_id,state FROM event_recipient_onboarding WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND campus_id <=> ? FOR UPDATE", [input.organization_id, input.environment, input.recipient_id, input.campus_id]);
      const account = accounts[0];
      if (!account || !['PROVISIONED', 'PROVISIONING', 'PROVISIONING_UNCERTAIN'].includes(account.state)
        || account.state === 'PROVISIONED' && account.account_id !== input.account_id
        || account.account_id && account.account_id !== input.account_id) return fail(403, 'RECIPIENT_REFRESH_ACCOUNT_MISMATCH', 'A notificação não pertence ao recebedor informado.');
      const [previous]: any = await connection.query('SELECT provider_event_id FROM event_recipient_refresh_events WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND provider_event_id = ?', [input.organization_id, input.environment, input.recipient_id, input.provider_event_id]);
      if (previous.length) return { accepted: true, duplicate: true };
      const [counts]: any = await connection.query("SELECT COUNT(*) AS pending FROM event_recipient_refresh_events WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND status IN ('QUEUED','RETRY','PROCESSING')", [input.organization_id, input.environment, input.recipient_id]);
      if (Number(counts[0]?.pending || 0) >= 200) return fail(503, 'RECIPIENT_REFRESH_BACKPRESSURE', 'O processamento cadastral está temporariamente ocupado.');
      const now = dep.now(), available = new Date(now.getTime() + 15000);
      await connection.query("INSERT INTO event_recipient_refresh_events(organization_id,environment,recipient_id,provider_event_id,campus_id,account_id,event_type,status,attempts,available_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'QUEUED',0,?,?,?)", [input.organization_id, input.environment, input.recipient_id, input.provider_event_id, input.campus_id, input.account_id, input.event_type, sqlTime(available), sqlTime(now), sqlTime(now)]);
      await audit(connection, input, 'ENQUEUE_EVENT_RECIPIENT_ACCOUNT_REFRESH', { provider_event_id: input.provider_event_id, event_type: input.event_type, status: 'QUEUED' });
      return { accepted: true, duplicate: false };
    });
  }
  async function claim(org: string, env: string) {
    return tx(async connection => {
      const now = dep.now(), time = sqlTime(now);
      const [rows]: any = await connection.query("SELECT * FROM event_recipient_refresh_events WHERE organization_id = ? AND environment = ? AND ((status IN ('QUEUED','RETRY') AND available_at <= ?) OR (status='PROCESSING' AND lease_until <= ?)) ORDER BY available_at,created_at,recipient_id,provider_event_id LIMIT 1 FOR UPDATE", [org, env, time, time]);
      if (!rows.length) return null;
      const row = rows[0], scope: RecipientOnboardingScope = { organization_id: org, environment: env as RecipientOnboardingScope['environment'], recipient_id: row.recipient_id, campus_id: row.campus_id || null };
      validateOnboardingScope(scope);
      if (Number(row.attempts) >= 8) {
        await connection.query("UPDATE event_recipient_refresh_events SET status='DEAD',lease_token=NULL,lease_until=NULL,last_error_code='REFRESH_RETRIES_EXHAUSTED',updated_at=? WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND provider_event_id = ?", [time, org, env, row.recipient_id, row.provider_event_id]);
        await audit(connection, scope, 'EXHAUST_EVENT_RECIPIENT_ACCOUNT_REFRESH', { provider_event_id: row.provider_event_id, attempts: Number(row.attempts), status: 'DEAD' });
        return { ...row, scope, terminal: true };
      }
      const token = dep.token(), until = sqlTime(new Date(now.getTime() + 120000));
      await connection.query("UPDATE event_recipient_refresh_events SET status='PROCESSING',attempts=attempts+1,lease_token=?,lease_until=?,updated_at=? WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND provider_event_id = ?", [token, until, time, org, env, row.recipient_id, row.provider_event_id]);
      return { ...row, scope, terminal: false, attempts: Number(row.attempts) + 1, lease_token: token };
    });
  }
  async function finish(job: any, outcome: { ok: boolean; error?: unknown }) {
    return tx(async connection => {
      const now = dep.now(), next = new Date(now.getTime() + Math.min(3600000, 30000 * 2 ** Math.max(0, job.attempts - 1)));
      const status = outcome.ok ? 'DONE' : job.attempts >= 8 ? 'DEAD' : 'RETRY', error = outcome.error;
      const code = outcome.ok ? null : error instanceof EventRecipientOnboardingError && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'ACCOUNT_REFRESH_FAILED';
      const [updated]: any = await connection.query('UPDATE event_recipient_refresh_events SET status=?,available_at=?,lease_token=NULL,lease_until=NULL,last_error_code=?,updated_at=? WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND provider_event_id = ? AND campus_id <=> ? AND account_id = ? AND status=\'PROCESSING\' AND lease_token = ? AND lease_until > ?', [status, sqlTime(next), code, sqlTime(now), job.scope.organization_id, job.scope.environment, job.recipient_id, job.provider_event_id, job.scope.campus_id, job.account_id, job.lease_token, sqlTime(now)]);
      if (!Number(updated.affectedRows)) return { stale: true, status: 'STALE' };
      await audit(connection, job.scope, 'FINISH_EVENT_RECIPIENT_ACCOUNT_REFRESH', { provider_event_id: job.provider_event_id, attempts: job.attempts, status, error_code: code });
      return { stale: false, status };
    });
  }
  async function processBatch(org: string, options: { limit?: number; max_duration_ms?: number } = {}) {
    if (!recipientId(org) || org === 'global') return fail(400, 'RECIPIENT_REFRESH_ORGANIZATION_REQUIRED', 'Informe a organização do processamento.');
    const limit = options.limit ?? 5, duration = options.max_duration_ms ?? 45000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isInteger(duration) || duration < 1000 || duration > 90000) return fail(400, 'INVALID_RECIPIENT_REFRESH_BATCH', 'Confira os limites do processamento.');
    const env = environment(), start = dep.now().getTime(), result = { processed: 0, done: 0, retry: 0, dead: 0, stale: 0 };
    while (result.processed < limit && dep.now().getTime() - start < duration) {
      const job = await claim(org, env); if (!job) break;
      result.processed++;
      if (job.terminal) { result.dead++; continue; }
      let error: unknown, ok = false;
      try { await dep.refresh(job.scope, job.account_id, { fence: { provider_event_id: job.provider_event_id, lease_token: job.lease_token } }); ok = true; }
      catch (failure) { error = failure; }
      const completed = await finish(job, { ok, error });
      if (completed.stale) result.stale++;
      else if (completed.status === 'DONE') result.done++;
      else if (completed.status === 'DEAD') result.dead++;
      else result.retry++;
    }
    return result;
  }
  return { enqueue, processBatch };
}
export const eventRecipientRefresh = createEventRecipientRefreshService();
