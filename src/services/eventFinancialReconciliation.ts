import { timingSafeEqual } from 'node:crypto';
import { query } from '../db';
import { commerceId } from '../config/eventCommerce';
import { EventPaymentInboxError, EventPaymentInboxSource, EventPaymentNotice, EventPaymentInboxEntry } from '../config/eventPaymentInbox';
import { getIssuerRuntime } from './eventRecipientOnboardingRepository';
import { eventEnvironment } from './eventFeatureService';
import { createEventPaymentInboxService } from './eventPaymentInboxService';
import { eventCommerce } from './eventCommerceService';
import { eventSplitCommerce } from './eventSplitCommerceService';
import { loadEventPaymentAdapter, validPaymentForOrder } from './eventCommercePayments';

const denied = (): never => { throw new EventPaymentInboxError(401, 'EVENT_WEBHOOK_UNAUTHORIZED', 'Notificação não autorizada.'); };
export function safeEventWebhookToken(received: unknown, expected: unknown): boolean {
  if (typeof received !== 'string' || typeof expected !== 'string' || received.length > 512 || expected.length < 32) return false;
  const a = Buffer.from(received), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
interface Dependencies {
  read: typeof query; runtime: typeof getIssuerRuntime; environment: typeof eventEnvironment;
  makeInbox: typeof createEventPaymentInboxService; commerce: typeof eventCommerce;
  split: typeof eventSplitCommerce; adapter: typeof loadEventPaymentAdapter;
  enqueueAccount: (source: EventPaymentInboxSource & { campus_id: string | null }, eventId: string, eventType: string) => Promise<any>;
}
const enqueueAccount: Dependencies['enqueueAccount'] = async (source, eventId, eventType) => {
  const { eventRecipientRefresh } = await import('./eventRecipientRefreshService');
  return eventRecipientRefresh.enqueue(source, eventId, eventType);
};
export function createEventFinancialReconciliation(overrides: Partial<Dependencies> = {}) {
  const d = { read: query, runtime: getIssuerRuntime, environment: eventEnvironment, makeInbox: createEventPaymentInboxService, commerce: eventCommerce, split: eventSplitCommerce, adapter: loadEventPaymentAdapter, enqueueAccount, ...overrides };
  async function sourceFor(org: string, recipient: string, token: string): Promise<EventPaymentInboxSource & { campus_id: string | null }> {
    if (!commerceId(org) || !commerceId(recipient)) return denied();
    const environment = d.environment();
    const rows = (await d.read("SELECT account_id,campus_id FROM event_recipient_onboarding WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND state='PROVISIONED'", [org, environment, recipient])).rows;
    if (rows.length !== 1) return denied();
    const runtime = await d.runtime(org, recipient, environment as any, { forExistingOrder: true, expectedAccountId: rows[0].account_id });
    if (runtime.organization_id !== org || runtime.account_id !== rows[0].account_id || !safeEventWebhookToken(token, runtime.webhook_secret)) return denied();
    return { organization_id: org, receiver_id: recipient, issuer_account_id: runtime.account_id, environment: environment as any, campus_id: rows[0].campus_id || null };
  }
  async function authorize(source: EventPaymentInboxSource, notice: EventPaymentNotice) {
    const rows = (await d.read('SELECT o.id,o.campus_id,o.payment_id,f.payment_id AS financial_payment_id FROM event_orders o INNER JOIN event_order_financials f ON f.organization_id=o.organization_id AND f.order_id=o.id WHERE o.organization_id = ? AND f.organization_id = ? AND f.environment = ? AND o.id = ? AND o.receiver_id = ? AND f.recipient_id = ? AND f.issuer_account_id = ?', [source.organization_id, source.organization_id, source.environment, notice.order_id, source.receiver_id, source.receiver_id, source.issuer_account_id])).rows;
    if (rows.length !== 1 || rows[0].payment_id && rows[0].payment_id !== notice.payment_id || rows[0].financial_payment_id && rows[0].financial_payment_id !== notice.payment_id) return null;
    return { order_id: rows[0].id, campus_id: rows[0].campus_id || null };
  }
  async function receive(org: string, recipient: string, token: string, body: any) {
    const source = await sourceFor(org, recipient, token);
    if (body?.account?.id && body.account.id !== source.issuer_account_id) return denied();
    if (typeof body?.event === 'string' && /^ACCOUNT_STATUS_[A-Z0-9_]{1,80}$/.test(body.event)) {
      if (typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.id)) return { accepted: true, ignored: true };
      return d.enqueueAccount(source, body.id, body.event);
    }
    const inbox = d.makeInbox({ authenticate: async () => source, authorize, environment: () => source.environment });
    return inbox.receive(recipient, token, body);
  }
  async function process(entry: EventPaymentInboxEntry, signal?: AbortSignal) {
    if (entry.environment !== d.environment()) return { status: 'REVIEW' as const, code: 'EVENT_ENVIRONMENT_MISMATCH' };
    const rows = (await d.read('SELECT o.*,f.issuer_account_id FROM event_orders o INNER JOIN event_order_financials f ON f.organization_id=o.organization_id AND f.order_id=o.id WHERE o.organization_id = ? AND f.organization_id = ? AND f.environment = ? AND o.id = ? AND o.receiver_id = ? AND f.issuer_account_id = ?', [entry.organization_id, entry.organization_id, entry.environment, entry.order_id, entry.receiver_id, entry.issuer_account_id])).rows;
    if (rows.length !== 1) return { status: 'REVIEW' as const, code: 'EVENT_ORDER_SCOPE_MISMATCH' };
    const order = rows[0], receiver = await d.split.receiverForOrder(entry.organization_id, order);
    if (!receiver || receiver.account_id !== entry.issuer_account_id) return { status: 'REVIEW' as const, code: 'EVENT_ISSUER_MISMATCH' };
    const adapter = await d.adapter(receiver), payment = await adapter.inspect(entry.payment_id);
    signal?.throwIfAborted();
    if (!validPaymentForOrder(payment, order) || payment.kind !== 'CHARGE_PIX') return { status: 'REVIEW' as const, code: 'PAYMENT_CORRELATION_FAILED' };
    await d.commerce.applyAuthoritativePayment(entry.organization_id, order.id, payment, { receiverId: entry.receiver_id, eventId: entry.provider_event_id, type: entry.event_type, hash: entry.event_digest }, signal);
    return payment.financial_review ? { status: 'REVIEW' as const, code: 'SPLIT_RECONCILIATION_REQUIRED' } : { status: 'PROCESSED' as const };
  }
  async function processBatch(org: string) { return d.makeInbox({ environment: d.environment }).processBatch(org, process, 20); }
  return { receive, process, processBatch, authorize, sourceFor };
}
export const eventFinancialReconciliation = createEventFinancialReconciliation();
