import { createHash, randomUUID } from 'node:crypto';
import { getConnection, query } from '../db';
import { logSecurityEvent } from './auditLogService';
import { eventEnvironment } from './eventFeatureService';
import { EventPaymentInboxEntry, EventPaymentInboxEnvironment, EventPaymentInboxError, EventPaymentInboxSource, EventPaymentNotice } from '../config/eventPaymentInbox';

const validId = (value: unknown, max = 100): value is string => typeof value === 'string' && value.length <= max && /^[a-zA-Z0-9_-]+$/.test(value);
const fail = (status: number, code: string, message: string): never => { throw new EventPaymentInboxError(status, code, message); };
const unavailable = async (): Promise<never> => fail(503, 'EVENT_PAYMENT_INBOX_UNCONFIGURED', 'O recebimento de notificações ainda não está configurado.');
const dateSql = (date: Date) => date.toISOString().slice(0, 23).replace('T', ' ');
export interface EventPaymentInboxOutcome { status: 'PROCESSED' | 'RETRY' | 'REVIEW'; code?: string }
export type EventPaymentInboxProcessor = (entry: EventPaymentInboxEntry, signal?: AbortSignal) => Promise<EventPaymentInboxOutcome>;
interface Dependencies {
  connection: () => Promise<any>;
  read: (sql: string, params: any[]) => Promise<{ rows: any[] }>;
  /** Must authenticate the configured receiver/account before returning a trusted tenant. */
  authenticate: (receiverId: string, token: string) => Promise<EventPaymentInboxSource>;
  /** Verifies this payment/reference belongs to a persisted order of the trusted issuer and receiver. */
  authorize: (source: EventPaymentInboxSource, notice: EventPaymentNotice) => Promise<{ order_id: string; campus_id: string | null } | null>;
  audit: typeof logSecurityEvent;
  environment: () => string;
  now: () => Date;
  id: () => string;
  maxAttempts: number;
  leaseSeconds: number;
  processingTimeoutMs: number;
}
const defaults: Dependencies = { connection: getConnection, read: query, authenticate: unavailable, authorize: unavailable, audit: logSecurityEvent, environment: eventEnvironment, now: () => new Date(), id: randomUUID, maxAttempts: 8, leaseSeconds: 120, processingTimeoutMs: 30000 };

function assertSource(source: EventPaymentInboxSource, environment: string): void {
  if (!source || !validId(source.organization_id) || source.organization_id === 'global'
    || !validId(source.receiver_id) || !validId(source.issuer_account_id)
    || !['development', 'staging', 'production'].includes(source.environment) || source.environment !== environment) {
    fail(403, 'EVENT_PAYMENT_SOURCE_INVALID', 'A notificação não pertence ao ambiente e à conta esperados.');
  }
}

/** Drops personal/financial payload fields. State changes require an authoritative gateway query later. */
export function normalizeEventPaymentNotice(body: any, source: EventPaymentInboxSource): EventPaymentNotice | null {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !validId(body.id, 128)
    || typeof body.event !== 'string' || !/^PAYMENT_[A-Z0-9_]{1,72}$/.test(body.event)
    || !validId(body.payment?.id)) return null;
  if (body.account?.id !== undefined && body.account.id !== source.issuer_account_id) {
    fail(403, 'EVENT_PAYMENT_ISSUER_MISMATCH', 'A notificação não corresponde à conta emissora.');
  }
  const external = body.payment.externalReference;
  const reference = typeof external === 'string' && external.match(/^faithhub:event:([a-zA-Z0-9_-]{1,100}):([a-zA-Z0-9_-]{1,64})$/);
  if (!reference || reference[1] !== source.organization_id) return null;
  const split = body.additionalInfo?.splitId;
  if (split !== undefined && split !== null && !validId(split)) return null;
  const notice = { provider_event_id: body.id, event_type: body.event, payment_id: body.payment.id, split_id: split || null, external_reference: external, order_id: reference[2] };
  return { ...notice, event_digest: createHash('sha256').update(JSON.stringify(notice)).digest('hex') };
}

/** Durable, tenant-scoped inbox. It provides at-least-once processing, not exactly-once side effects. */
export function createEventPaymentInboxService(overrides: Partial<Dependencies> = {}) {
  const d = { ...defaults, ...overrides };
  if (!Number.isInteger(d.maxAttempts) || d.maxAttempts < 1 || d.maxAttempts > 20 || !Number.isInteger(d.leaseSeconds) || d.leaseSeconds < 60 || d.leaseSeconds > 600) throw Error('INVALID_EVENT_PAYMENT_INBOX_LIMITS');
  if (!Number.isInteger(d.processingTimeoutMs) || d.processingTimeoutMs < 10 || d.processingTimeoutMs >= d.leaseSeconds * 1000) throw Error('INVALID_EVENT_PAYMENT_INBOX_TIMEOUT');
  const environment = (): EventPaymentInboxEnvironment => {
    const value = d.environment();
    if (!['development', 'staging', 'production'].includes(value)) return fail(503, 'EVENT_PAYMENT_INBOX_ENVIRONMENT_INVALID', 'Ambiente de conciliação inválido.');
    return value as EventPaymentInboxEnvironment;
  };
  async function transaction<T>(run: (connection: any) => Promise<T>): Promise<T> {
    const connection = await d.connection();
    try { await connection.beginTransaction(); const result = await run(connection); await connection.commit(); return result; }
    catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  const audit = (connection: any, source: EventPaymentInboxSource, id: string, action: string, details: Record<string, unknown>, campus?: string | null) => d.audit({
    organizationId: source.organization_id, campusId: campus || null, user: null, action, resource: 'event_payment_inbox', resourceId: id, details,
    strict: true, executor: (sql, params) => connection.query(sql, params),
  });
  async function receive(receiverId: string, token: string, body: unknown) {
    if (!validId(receiverId) || typeof token !== 'string' || token.length > 512) return fail(401, 'EVENT_PAYMENT_INBOX_UNAUTHORIZED', 'Notificação não autorizada.');
    // Authentication precedes parsing any candidate tenant/reference from an untrusted notification.
    const source = await d.authenticate(receiverId, token); assertSource(source, environment());
    if (source.receiver_id !== receiverId) return fail(403, 'EVENT_PAYMENT_RECEIVER_MISMATCH', 'Recebedor da notificação inválido.');
    const notice = normalizeEventPaymentNotice(body, source);
    if (!notice) return { accepted: true, ignored: true };
    const authorized = await d.authorize(source, notice);
    if (!authorized || authorized.order_id !== notice.order_id || authorized.campus_id !== null && !validId(authorized.campus_id, 64)) return { accepted: true, ignored: true };
    return transaction(async connection => {
      const id = d.id(), now = dateSql(d.now());
      // The unique provider-event key arbitrates concurrent deliveries; an initial SELECT alone cannot.
      await connection.query("INSERT IGNORE INTO event_payment_inbox(organization_id,environment,id,receiver_id,issuer_account_id,provider_event_id,order_id,campus_id,payment_id,split_id,event_type,event_digest,status,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'READY',?,?,?)", [source.organization_id, source.environment, id, source.receiver_id, source.issuer_account_id, notice.provider_event_id, authorized.order_id, authorized.campus_id, notice.payment_id, notice.split_id, notice.event_type, notice.event_digest, now, now, now]);
      const [existing]: any = await connection.query('SELECT id,event_digest,status FROM event_payment_inbox WHERE organization_id = ? AND environment = ? AND issuer_account_id = ? AND provider_event_id = ? FOR UPDATE', [source.organization_id, source.environment, source.issuer_account_id, notice.provider_event_id]);
      if (!existing.length) return fail(503, 'EVENT_PAYMENT_NOTICE_STORAGE_FAILED', 'Não foi possível confirmar o recebimento da notificação.');
      if (existing[0].id !== id) {
        if (existing[0].event_digest !== notice.event_digest) {
          // Preserve the original event and flag a conflicting reuse; never overwrite its correlation.
          await connection.query("UPDATE event_payment_inbox SET status='REVIEW',lease_token=NULL,lease_until=NULL,last_error_code='EVENT_ID_CONFLICT',updated_at=? WHERE organization_id = ? AND environment = ? AND id = ?", [now, source.organization_id, source.environment, existing[0].id]);
          await audit(connection, source, existing[0].id, 'EVENT_PAYMENT_NOTICE_CONFLICT', { provider_event_id: notice.provider_event_id }, authorized.campus_id);
          return { accepted: true, review: true };
        }
        return { accepted: true, duplicate: true };
      }
      await audit(connection, source, id, 'EVENT_PAYMENT_NOTICE_STORED', { provider_event_id: notice.provider_event_id, payment_id: notice.payment_id, event_type: notice.event_type, split_id: notice.split_id }, authorized.campus_id);
      return { accepted: true, stored: true };
    });
  }
  async function claim(org: string): Promise<EventPaymentInboxEntry | null> {
    if (!validId(org) || org === 'global') return fail(400, 'INVALID_INBOX_ORGANIZATION', 'Informe uma organização válida.');
    const env = environment();
    return transaction(async connection => {
      const now = d.now(), at = dateSql(now);
      const [rows]: any = await connection.query("SELECT * FROM event_payment_inbox WHERE organization_id = ? AND environment = ? AND ((status IN ('READY','RETRY') AND next_attempt_at <= ?) OR (status='PROCESSING' AND lease_until <= ?)) ORDER BY next_attempt_at,created_at,id LIMIT 1 FOR UPDATE", [org, env, at, at]);
      if (!rows.length) return null;
      const row = rows[0], token = d.id(), attempts = Number(row.attempts) + 1;
      const until = dateSql(new Date(now.getTime() + d.leaseSeconds * 1000));
      await connection.query("UPDATE event_payment_inbox SET status='PROCESSING',attempts=?,lease_token=?,lease_until=?,updated_at=? WHERE organization_id = ? AND environment = ? AND id = ?", [attempts, token, until, at, org, env, row.id]);
      return { ...row, external_reference: `faithhub:event:${org}:${row.order_id}`, status: 'PROCESSING', attempts, lease_token: token } as EventPaymentInboxEntry;
    });
  }
  async function finish(entry: EventPaymentInboxEntry, outcome: EventPaymentInboxOutcome) {
    assertSource(entry, environment());
    const allowed = ['PROCESSED', 'RETRY', 'REVIEW'];
    const status = allowed.includes(outcome?.status) ? outcome.status : 'REVIEW';
    const code = outcome?.code && /^[A-Z0-9_]{1,80}$/.test(outcome.code) ? outcome.code : status === 'PROCESSED' ? null : 'RECONCILIATION_REQUIRED';
    const next = status === 'RETRY' && entry.attempts >= d.maxAttempts ? 'REVIEW' : status;
    return transaction(async connection => {
      const now = d.now(), retryAt = dateSql(new Date(now.getTime() + Math.min(3600, 30 * 2 ** Math.min(entry.attempts - 1, 10)) * 1000));
      const [result]: any = await connection.query("UPDATE event_payment_inbox SET status=?,next_attempt_at=?,lease_token=NULL,lease_until=NULL,last_error_code=?,updated_at=?,processed_at=? WHERE organization_id = ? AND environment = ? AND id = ? AND status='PROCESSING' AND lease_token=? AND lease_until > ?", [next, next === 'RETRY' ? retryAt : dateSql(now), code, dateSql(now), next === 'PROCESSED' ? dateSql(now) : null, entry.organization_id, entry.environment, entry.id, entry.lease_token, dateSql(now)]);
      if (Number(result.affectedRows) !== 1) return { id: entry.id, status: 'LEASE_LOST' };
      await audit(connection, entry, entry.id, next === 'PROCESSED' ? 'EVENT_PAYMENT_NOTICE_PROCESSED' : next === 'REVIEW' ? 'EVENT_PAYMENT_NOTICE_REVIEW' : 'EVENT_PAYMENT_NOTICE_RETRY', { payment_id: entry.payment_id, provider_event_id: entry.provider_event_id, attempts: entry.attempts, code }, entry.campus_id);
      return { id: entry.id, status: next };
    });
  }
  async function processBatch(org: string, process: EventPaymentInboxProcessor, limit = 20) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || typeof process !== 'function') return fail(400, 'INVALID_INBOX_BATCH', 'Lote de conciliação inválido.');
    const started = d.now().getTime(), results: Array<{ id: string; status: string }> = [];
    for (let i = 0; i < limit && d.now().getTime() - started < 45000; i++) {
      const entry = await claim(org); if (!entry) break;
      let outcome: EventPaymentInboxOutcome;
      if (entry.attempts > d.maxAttempts) outcome = { status: 'REVIEW', code: 'ATTEMPTS_EXHAUSTED' };
      else {
        const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          outcome = await Promise.race([process(entry, controller.signal), new Promise<EventPaymentInboxOutcome>(resolve => {
            timer = setTimeout(() => { controller.abort(); resolve({ status: 'RETRY', code: 'PROCESSOR_TIMEOUT' }); }, d.processingTimeoutMs);
          })]);
        }
        catch { outcome = { status: 'RETRY', code: 'RECONCILIATION_FAILED' }; }
        finally { if (timer) clearTimeout(timer); }
      }
      results.push(await finish(entry, outcome));
    }
    return { organization_id: org, environment: environment(), results };
  }
  return { receive, claim, finish, processBatch };
}

export interface AuthoritativeEventSplit {
  id: string; wallet_id: string; status: string; amount_cents?: number | null; reason_code?: string | null;
}
/** Must run in the same transaction as authoritative payment application, never on webhook fields. */
export async function recordAuthoritativeEventSplits(connection: any, source: EventPaymentInboxSource, order: { id: string; campus_id: string | null }, payment: { id: string; splits: AuthoritativeEventSplit[]; escrow_held?: boolean }, observedAt = new Date(), auditEvent: typeof logSecurityEvent = logSecurityEvent) {
  assertSource(source, source.environment);
  if (!validId(order.id, 64) || !validId(payment.id) || !Array.isArray(payment.splits) || payment.splits.length > 100) return fail(400, 'INVALID_AUTHORITATIVE_SPLITS', 'Distribuição financeira inválida.');
  const known = new Set(['PENDING', 'PROCESSING', 'PROCESSING_REFUND', 'AWAITING_CREDIT', 'DONE', 'CANCELLED', 'REFUSED', 'REFUNDED', 'BLOCKED_BY_VALUE_DIVERGENCE']);
  const seen = new Set<string>();
  for (const split of payment.splits) {
    if (!validId(split.id) || !validId(split.wallet_id) || typeof split.status !== 'string' || !/^[A-Z0-9_]{1,64}$/.test(split.status) || seen.has(split.id)
      || split.amount_cents !== undefined && split.amount_cents !== null && (!Number.isSafeInteger(split.amount_cents) || split.amount_cents < 0)
      || split.reason_code && !/^[A-Z0-9_]{1,100}$/.test(split.reason_code)) return fail(400, 'INVALID_AUTHORITATIVE_SPLITS', 'Distribuição financeira inválida.');
    seen.add(split.id);
  }
  let changed = 0;
  for (const split of payment.splits) {
    // DONE confirms execution, not spendability. A former hold cannot be silently turned into AVAILABLE.
    const [previous]: any = await connection.query('SELECT status,observed_at FROM event_payment_split_states WHERE organization_id = ? AND environment = ? AND issuer_account_id = ? AND payment_id = ? AND split_id = ? FOR UPDATE', [source.organization_id, source.environment, source.issuer_account_id, payment.id, split.id]);
    const old = previous[0];
    const oldInstant = old?.observed_at instanceof Date ? old.observed_at.getTime() : old ? Date.parse(String(old.observed_at).replace(' ', 'T') + (/Z$|[+-]\d\d:\d\d$/.test(String(old.observed_at)) ? '' : 'Z')) : null;
    if (oldInstant !== null && oldInstant > observedAt.getTime()) continue;
    let status = known.has(split.status) ? split.status : 'REVIEW';
    if (old?.status === 'REFUNDED') status = 'REFUNDED';
    else if (old?.status === 'DONE' && ['PENDING', 'PROCESSING', 'AWAITING_CREDIT'].includes(status)) status = 'DONE';
    await connection.query(`INSERT INTO event_payment_split_states(organization_id,environment,issuer_account_id,payment_id,split_id,order_id,campus_id,wallet_id,provider_status,status,amount_cents,availability,reason_code,observed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE provider_status=VALUES(provider_status),status=VALUES(status),amount_cents=COALESCE(VALUES(amount_cents),amount_cents),availability=VALUES(availability),reason_code=VALUES(reason_code),observed_at=VALUES(observed_at)`, [source.organization_id, source.environment, source.issuer_account_id, payment.id, split.id, order.id, order.campus_id, split.wallet_id, split.status, status, split.amount_cents ?? null, payment.escrow_held === true ? 'HELD' : 'UNKNOWN', split.reason_code || null, dateSql(observedAt)]);
    changed++;
  }
  if (changed) await auditEvent({ organizationId: source.organization_id, campusId: order.campus_id, user: null, action: 'RECONCILE_EVENT_PAYMENT_SPLITS', resource: 'event_payment_split_states', resourceId: payment.id,
    details: { order_id: order.id, split_count: changed, availability: payment.escrow_held === true ? 'HELD' : 'UNKNOWN' }, strict: true, executor: (sql, params) => connection.query(sql, params) });
}
