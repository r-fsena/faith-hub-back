import { timingSafeEqual } from 'node:crypto';
import { getConnection, query } from '../db';
import { eventEnvironment } from './eventFeatureService';
import { logSecurityEvent } from './auditLogService';
import { createEventAsaasClient, EventAsaasClient, EventAsaasFailure, loadEventAsaasPlatformConfig } from './eventAsaasClient';
import { getIssuerRuntime } from './eventRecipientOnboardingRepository';
import { EventPayment, EventPaymentAdapter, EventPaymentFailure, EventReceiver, eventPaymentReference } from './eventCommercePayments';

const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const fail = (code: string, uncertain = false): never => { throw new EventPaymentFailure(code, uncertain); };
const paid = (status: string) => ['RECEIVED', 'CONFIRMED', 'REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS'].includes(status);
const valueCents = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value * 100)) || Math.abs(value * 100 - Math.round(value * 100)) > .00001) return fail('INVALID_GATEWAY_MONETARY_VALUE', true);
  return Math.round(value * 100);
};
const optionalCents = (value: unknown): number | null => value == null ? null : valueCents(value);
const asMillis = (value: any): number => value instanceof Date ? value.getTime() : Date.parse(String(value).replace(' ', 'T') + (/Z$|[+-]\d\d:\d\d$/.test(String(value)) ? '' : 'Z'));
const cpf = (value: unknown): string => {
  if (typeof value !== 'string') return fail('BUYER_CPF_REQUIRED');
  const digits = value.replace(/[.\-\s]/g, '');
  if (!/^\d{11}$/.test(digits) || /^(.)\1{10}$/.test(digits)) return fail('BUYER_CPF_REQUIRED');
  for (let size = 9; size < 11; size++) {
    let total = 0; for (let index = 0; index < size; index++) total += Number(digits[index]) * (size + 1 - index);
    const check = total * 10 % 11; if ((check === 10 ? 0 : check) !== Number(digits[size])) return fail('BUYER_CPF_REQUIRED');
  }
  return digits;
};

/** Estimate from the authenticated issuer's published tariff fields, verified again before QR exposure. */
export function quoteEventPixGatewayCost(fees: any, grossCents: number, now = Date.now()): number {
  const pix = fees?.payment?.pix;
  if (!pix || !Number.isSafeInteger(grossCents) || grossCents < 1) return fail('PIX_TARIFF_UNAVAILABLE');
  const tariffCents = (value: unknown) => { try { return valueCents(value); } catch { return fail('PIX_TARIFF_UNAVAILABLE'); } };
  const quota = pix.monthlyCreditsWithoutFee, received = pix.creditsReceivedOfCurrentMonth;
  if (quota !== undefined && quota !== null || received !== undefined && received !== null) {
    if (!Number.isSafeInteger(quota) || quota < 0 || !Number.isSafeInteger(received) || received < 0) return fail('PIX_TARIFF_QUOTA_INVALID');
    if (received < quota) return 0;
  }
  let fixed = pix.fixedFeeValue == null ? null : tariffCents(pix.fixedFeeValue);
  if (pix.fixedFeeValueWithDiscount != null) {
    const expiry = asMillis(pix.discountExpiration);
    if (!Number.isFinite(expiry)) return fail('PIX_TARIFF_DISCOUNT_UNCONFIRMED');
    if (expiry > now) fixed = tariffCents(pix.fixedFeeValueWithDiscount);
  }
  const rate = pix.percentageFee;
  if (fixed !== null && (rate == null || rate === 0)) return fixed;
  if (fixed !== null && fixed > 0 && typeof rate === 'number' && rate > 0) return fail('PIX_TARIFF_MODEL_REQUIRES_REVIEW');
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 100 || Math.abs(rate * 10000 - Math.round(rate * 10000)) > .00001) return fail('PIX_TARIFF_UNAVAILABLE');
  let cost = Number((BigInt(grossCents) * BigInt(Math.round(rate * 10000)) + 500000n) / 1000000n);
  const minimum = pix.minimumFeeValue == null ? null : tariffCents(pix.minimumFeeValue), maximum = pix.maximumFeeValue == null ? null : tariffCents(pix.maximumFeeValue);
  if (minimum !== null && maximum !== null && minimum > maximum) return fail('PIX_TARIFF_LIMITS_INVALID');
  if (minimum !== null) cost = Math.max(minimum, cost);
  if (maximum !== null) cost = Math.min(maximum, cost);
  return cost;
}

interface Dependencies {
  read: typeof query; connection: typeof getConnection; runtime: typeof getIssuerRuntime;
  platform: typeof loadEventAsaasPlatformConfig; client: typeof createEventAsaasClient;
  now: () => number; environment: () => string; audit: typeof logSecurityEvent;
}

/** Charge-based Pix. Local reservation expiry is enforced by cancellation/reconciliation, not an invented QR TTL. */
export async function loadEventSplitPaymentAdapter(receiver: EventReceiver, overrides: Partial<Dependencies> = {}): Promise<EventPaymentAdapter> {
  const d = { read: query, connection: getConnection, runtime: getIssuerRuntime, platform: loadEventAsaasPlatformConfig, client: createEventAsaasClient, now: Date.now, environment: eventEnvironment, audit: logSecurityEvent, ...overrides };
  const env = d.environment();
  if (!receiver || receiver.ownership_type !== 'TENANT_SPLIT' || Number(receiver.enabled) !== 1 || receiver.provider !== 'ASAAS' || !id(receiver.id) || !id(receiver.organization_id) || receiver.organization_id === 'global' || !id(receiver.account_id) || !['development', 'staging', 'production'].includes(env)) return fail('SPLIT_RECEIVER_SCOPE_INVALID');
  const appEnvironment = env as 'development' | 'staging' | 'production';
  const platform = receiver.split_context?.platform || await d.platform(appEnvironment);
  const runtime = receiver.split_context?.runtime || await d.runtime(receiver.organization_id, receiver.id, appEnvironment, { forExistingOrder: true, expectedAccountId: receiver.account_id });
  if (platform.purpose !== 'EVENT_COMMERCE_GATEWAY' || platform.enabled !== true || platform.app_environment !== env || runtime.purpose !== 'EVENT_RECIPIENT_ISSUER' || runtime.organization_id !== receiver.organization_id || runtime.recipient_id !== receiver.id
    || runtime.account_id !== receiver.account_id || runtime.app_environment !== env || runtime.environment !== platform.environment
    || runtime.environment !== (env === 'production' ? 'production' : 'sandbox') || runtime.parent_account_id !== platform.account_id || !id(runtime.wallet_id)) return fail('SPLIT_ISSUER_SCOPE_INVALID');
  const client: EventAsaasClient = d.client({ apiKey: runtime.api_key, environment: runtime.environment });
  const org = receiver.organization_id;
  const selection = 'SELECT * FROM event_order_financials WHERE organization_id = ? AND environment = ? AND recipient_id = ? AND issuer_account_id = ?';
  function validate(row: any) {
    if (!row || row.organization_id !== org || row.environment !== env || row.recipient_id !== receiver.id || row.issuer_account_id !== runtime.account_id || row.issuer_wallet_id !== runtime.wallet_id
      || runtime.campus_id && runtime.campus_id !== row.campus_id || !id(row.order_id) || !id(row.platform_wallet_id)
      || !Number.isSafeInteger(Number(row.gross_cents)) || Number(row.gross_cents) < 1
      || !Number.isSafeInteger(Number(row.platform_fee_cents)) || Number(row.platform_fee_cents) < 0 || Number(row.platform_fee_cents) > Number(row.gross_cents)
      || Number(row.organizer_due_cents) !== Number(row.gross_cents) - Number(row.platform_fee_cents)) return fail('SPLIT_ORDER_SCOPE_INVALID', true);
    return row;
  }
  const readOrder = async (orderId: string) => {
    if (!id(orderId)) return fail('SPLIT_ORDER_SCOPE_INVALID', true);
    const rows = (await d.read(selection + ' AND order_id = ?', [org, env, receiver.id, runtime.account_id, orderId])).rows;
    if (rows.length !== 1) return fail('SPLIT_ORDER_NOT_FOUND', true); return validate(rows[0]);
  };
  async function update(orderId: string, fields: Record<string, any>, allowedStates?: string[]) {
    const connection = await d.connection();
    try {
      await connection.beginTransaction();
      const [rows]: any = await connection.query(selection + ' AND order_id = ? FOR UPDATE', [org, env, receiver.id, runtime.account_id, orderId]);
      if (rows.length !== 1) return fail('SPLIT_ORDER_NOT_FOUND', true); const row = validate(rows[0]);
      if (allowedStates && !allowedStates.includes(row.state)) return fail('SPLIT_SETUP_ALREADY_STARTED', true);
      if (row.payment_id && fields.payment_id && row.payment_id !== fields.payment_id
        || row.customer_id && fields.customer_id && row.customer_id !== fields.customer_id) return fail('SPLIT_PAYMENT_CORRELATION_FAILED', true);
      // Setup responses can finish after the core has applied a receipt/refund/hold. Only the
      // order-locked authoritative application may change those financial facts and costs.
      if (['RECEIVED', 'REFUNDED', 'REFUND_PENDING', 'CANCELLED', 'HELD', 'REVIEW'].includes(row.financial_status)) {
        if (allowedStates) return fail('SPLIT_SETUP_ALREADY_STARTED', true);
        await connection.commit(); return row;
      }
      const keys = Object.keys(fields), allowed = new Set(['state', 'financial_status', 'quoted_gateway_cents', 'platform_split_cents', 'payment_id', 'customer_id', 'last_error_code']);
      if (!keys.length || keys.some(key => !allowed.has(key))) return fail('SPLIT_STORAGE_INVALID', true);
      await connection.query(`UPDATE event_order_financials SET ${keys.map(key => key + '=?').join(',')},updated_at=UTC_TIMESTAMP(3) WHERE organization_id = ? AND environment = ? AND order_id = ? AND recipient_id = ? AND issuer_account_id = ?`, [...keys.map(key => fields[key]), org, env, orderId, receiver.id, runtime.account_id]);
      await d.audit({ organizationId: org, campusId: row.campus_id || null, user: null, action: 'UPDATE_EVENT_SPLIT_SETUP', resource: 'event_order_financials', resourceId: orderId,
        details: { state: fields.state || row.state, financial_status: fields.financial_status || row.financial_status, payment_id: fields.payment_id || row.payment_id || null, source: 'EVENT_SPLIT_ADAPTER' }, strict: true, executor: (sql, params) => connection.query(sql, params) });
      await connection.commit(); return { ...row, ...fields };
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  }
  const failure = (error: unknown, uncertain: boolean) => error instanceof EventPaymentFailure ? error : new EventPaymentFailure(error instanceof EventAsaasFailure ? error.code : 'SPLIT_GATEWAY_OPERATION_FAILED', uncertain || error instanceof EventAsaasFailure && error.uncertain);
  async function markFailure(orderId: string, error: EventPaymentFailure) {
    try { await update(orderId, { state: error.uncertain ? 'UNKNOWN' : 'FAILED', financial_status: 'REVIEW', last_error_code: /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'SPLIT_OPERATION_FAILED' }); } catch { /* Preserve the original uncertainty; recovery uses the frozen reference. */ }
  }
  function normalize(raw: any, row: any): EventPayment {
    validate(row);
    if (!raw || !id(raw.id) || raw.billingType !== 'PIX' || raw.externalReference !== eventPaymentReference(org, row.order_id) || valueCents(raw.value) !== Number(row.gross_cents) || row.payment_id && row.payment_id !== raw.id
      || typeof raw.status !== 'string' || !/^[A-Z_]{1,64}$/.test(raw.status)) return fail('SPLIT_PAYMENT_CORRELATION_FAILED', true);
    const net = optionalCents(raw.netValue), deduction = net === null ? null : Number(row.gross_cents) - net;
    const expected = Number(row.platform_split_cents), wanted = Number(row.platform_fee_cents) - (deduction ?? Number(row.quoted_gateway_cents));
    let review = row.quoted_gateway_cents == null || row.platform_split_cents == null || net === null || deduction! < 0 || deduction! > Number(row.gross_cents) || !Number.isSafeInteger(expected) || expected < 0
      || deduction !== Number(row.quoted_gateway_cents) || wanted !== expected || raw.deleted === true;
    const rawSplits = raw.split == null ? [] : raw.split;
    if (!Array.isArray(rawSplits) || rawSplits.length > 100) return fail('INVALID_GATEWAY_SPLITS', true);
    const states = new Set(['PENDING', 'PROCESSING', 'AWAITING_CREDIT', 'DONE', 'REFUNDED', 'PROCESSING_REFUND']);
    const splits = rawSplits.map((split: any) => {
      if (!id(split?.id) || !id(split?.walletId) || typeof split.status !== 'string' || !/^[A-Z_]{1,64}$/.test(split.status)) return fail('INVALID_GATEWAY_SPLITS', true);
      const fixed = optionalCents(split.fixedValue), actual = optionalCents(split.totalValue);
      if (split.walletId !== row.platform_wallet_id || fixed !== expected || split.percentualValue != null && Number(split.percentualValue) !== 0 || !states.has(split.status)
        || split.status === 'DONE' && actual !== null && actual !== expected) review = true;
      const reason = split.cancellationReason || split.refusalReason;
      return { id: split.id, wallet_id: split.walletId, status: split.status, ...(actual !== null ? { amount_cents: actual } : fixed !== null ? { amount_cents: fixed } : {}), ...(typeof reason === 'string' && /^[A-Z0-9_]{1,100}$/.test(reason) ? { reason_code: reason } : {}) };
    });
    if (splits.length !== (expected > 0 ? 1 : 0) || new Set(splits.map((split: any) => split.id)).size !== splits.length) review = true;
    // A confirmed deletion of an unpaid charge is a normal closure, distinct from a paid/deleted contradiction.
    if (raw.deleted === true && ['PENDING', 'OVERDUE'].includes(raw.status)) review = false;
    const refunds = Array.isArray(raw.refunds) ? raw.refunds.map((refund: any) => ({ reference: typeof refund.description === 'string' ? refund.description.slice(0, 200) : '', cents: valueCents(refund.value), status: String(refund.status || '') })) : [];
    return { id: raw.id, gateway_qr_id: raw.id, kind: 'CHARGE_PIX', status: raw.status, amount_cents: Number(row.gross_cents), external_reference: raw.externalReference, paid_at: raw.paymentDate || null,
      ...(net !== null ? { net_value_cents: net } : {}), ...(deduction !== null && deduction >= 0 ? { gateway_cost_cents: deduction } : {}), financial_review: review, deleted: raw.deleted === true, splits, refunds,
      refunded_cents: refunds.filter((refund: any) => refund.status === 'DONE').reduce((total: number, refund: any) => total + refund.cents, 0), escrow_held: raw.escrow?.status === 'ACTIVE' } as EventPayment;
  }
  async function inspect(paymentId: string): Promise<EventPayment> {
    if (!id(paymentId)) return fail('INVALID_SPLIT_PAYMENT', true);
    const raw = await client.request('GET', '/payments/' + encodeURIComponent(paymentId));
    const match = typeof raw?.externalReference === 'string' && raw.externalReference.match(/^faithhub:event:([a-zA-Z0-9_-]{1,100}):([a-zA-Z0-9_-]{1,100})$/);
    if (!match || match[1] !== org || raw.id !== paymentId) return fail('SPLIT_PAYMENT_CORRELATION_FAILED', true);
    return normalize(raw, await readOrder(match[2]));
  }
  async function cancel(paymentId: string): Promise<void> {
    let current: EventPayment;
    try {
      current = await inspect(paymentId);
      if (paid(current.status)) return fail('SPLIT_PAYMENT_ALREADY_PAID', true);
      if (current.deleted) return;
      const deleted = await client.request('DELETE', '/payments/' + encodeURIComponent(paymentId));
      if (deleted?.deleted !== true || deleted?.id && deleted.id !== paymentId) return fail('SPLIT_CANCELLATION_UNCONFIRMED', true);
      current = await inspect(paymentId);
      if (!current.deleted || paid(current.status)) return fail('SPLIT_CANCELLATION_UNCONFIRMED', true);
      const match = current.external_reference.split(':');
      await update(match[3], { state: 'CANCELLED', financial_status: 'CANCELLED' });
    } catch (error) { throw failure(error, true); }
  }
  async function exposeQr(payment: EventPayment, expiresAt: any): Promise<EventPayment> {
    if (payment.financial_review || payment.deleted || paid(payment.status) || asMillis(expiresAt) <= d.now()) return payment;
    const qr = await client.request('GET', '/payments/' + encodeURIComponent(payment.id) + '/pixQrCode');
    if (typeof qr?.payload !== 'string' || qr.payload.length < 10 || typeof qr?.encodedImage !== 'string') return fail('SPLIT_QR_UNAVAILABLE', true);
    return { ...payment, pix_copy_paste: qr.payload, pix_qrcode_image: qr.encodedImage, expires_at: new Date(asMillis(expiresAt)).toISOString() };
  }
  async function findOrder(order: any): Promise<EventPayment | null> {
    const row = await readOrder(order.id);
    if (order.organization_id !== org || Number(order.total_cents) !== Number(row.gross_cents)) return fail('SPLIT_ORDER_SCOPE_INVALID', true);
    let raw: any;
    if (row.payment_id) raw = await client.request('GET', '/payments/' + encodeURIComponent(row.payment_id));
    else {
      const reference = eventPaymentReference(org, order.id), found = await client.request('GET', '/payments?limit=100&externalReference=' + encodeURIComponent(reference));
      if (!Array.isArray(found?.data)) return fail('INVALID_SPLIT_PAYMENT_LIST', true);
      const matches = found.data.filter((payment: any) => payment.externalReference === reference);
      if (found?.hasMore || matches.length > 1) return fail('DUPLICATE_SPLIT_PAYMENTS', true);
      if (!matches.length) {
        if (['INTENT', 'FAILED', 'CANCELLED'].includes(row.state)) return null;
        return fail('SPLIT_PAYMENT_OUTCOME_UNKNOWN', true);
      }
      raw = matches[0];
      if (!id(raw.id)) return fail('INVALID_SPLIT_PAYMENT_RESPONSE', true);
    }
    const payment = normalize(raw, row);
    // Recovery is observational: persist identity, status and costs together with tickets and
    // settlement in applyAuthoritativePayment, after its order lock and stale-response check.
    return exposeQr(payment, order.expires_at);
  }
  async function createPix(order: any): Promise<EventPayment> {
    if (order.organization_id !== org || !id(order.id) || !Number.isFinite(asMillis(order.expires_at)) || asMillis(order.expires_at) - d.now() < 30000) return fail('INVALID_SPLIT_RESERVATION');
    const buyerDocument = cpf(order.buyer_cpf), row = await readOrder(order.id);
    if (typeof order.buyer_name !== 'string' || order.buyer_name.trim().length < 2 || order.buyer_name.length > 160 || typeof order.buyer_email !== 'string' || order.buyer_email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.buyer_email)) return fail('INVALID_SPLIT_BUYER');
    if (Number(order.total_cents) !== Number(row.gross_cents) || row.platform_wallet_id !== platform.wallet_id || row.platform_wallet_id === runtime.wallet_id) return fail('SPLIT_ORDER_SCOPE_INVALID', true);
    if (!runtime.charges_eligible || !platform.split_enabled) return fail('SPLIT_NEW_CHARGES_DISABLED');
    if (row.state !== 'INTENT') return fail('SPLIT_SETUP_ALREADY_STARTED', true);
    let chargeAttempted = false, customerUncertain = false, claimed = false;
    try {
      const fees = await client.request('GET', '/myAccount/fees/'), quote = quoteEventPixGatewayCost(fees, Number(row.gross_cents), d.now());
      const share = Number(row.platform_fee_cents) - quote;
      if (share < 0) return fail('SPLIT_INSUFFICIENT_COMMISSION');
      await update(order.id, { state: 'CUSTOMER_LOOKUP', quoted_gateway_cents: quote, platform_split_cents: share }, ['INTENT']);
      claimed = true;
      Object.assign(row, { quoted_gateway_cents: quote, platform_split_cents: share });
      const reference = eventPaymentReference(org, order.id), customerReference = reference + ':buyer';
      const found = await client.request('GET', '/customers?limit=100&externalReference=' + encodeURIComponent(customerReference));
      if (!Array.isArray(found?.data)) return fail('INVALID_SPLIT_CUSTOMER_LIST', true);
      const customers = found.data.filter((customer: any) => customer.externalReference === customerReference);
      if (found?.hasMore || customers.length > 1) return fail('SPLIT_CUSTOMER_RECONCILIATION_REQUIRED', true);
      let customer: any = customers[0];
      if (!customer) {
        await update(order.id, { state: 'CUSTOMER_CREATING' }, ['CUSTOMER_LOOKUP']); customerUncertain = true;
        try { customer = await client.request('POST', '/customers', { name: order.buyer_name, email: order.buyer_email, cpfCnpj: buyerDocument, externalReference: customerReference, notificationDisabled: true }); customerUncertain = false; }
        catch (error) { if (error instanceof EventAsaasFailure && !error.uncertain) customerUncertain = false; throw error; }
      }
      if (!id(customer?.id) || customer.cpfCnpj != null && String(customer.cpfCnpj).replace(/\D/g, '') !== buyerDocument) return fail('SPLIT_CUSTOMER_RECONCILIATION_REQUIRED', true);
      await update(order.id, { customer_id: customer.id, state: 'CUSTOMER_READY' });
      await update(order.id, { state: 'PAYMENT_REQUESTED' }, ['CUSTOMER_READY']); chargeAttempted = true;
      let raw: any;
      try {
        raw = await client.request('POST', '/payments', { customer: customer.id, billingType: 'PIX', value: Number(row.gross_cents) / 100, dueDate: new Date(d.now()).toISOString().slice(0, 10), description: 'Inscrição em evento Faith Hubs', externalReference: reference,
          interest: { value: 0 }, fine: { value: 0, type: 'FIXED' },
          ...(share > 0 ? { split: [{ walletId: row.platform_wallet_id, fixedValue: share / 100, externalReference: reference + ':platform' }] } : {}) });
      } catch (error) { if (error instanceof EventAsaasFailure && !error.uncertain) chargeAttempted = false; throw error; }
      if (!id(raw?.id)) return fail('INVALID_SPLIT_PAYMENT_RESPONSE', true);
      await update(order.id, { payment_id: raw.id, state: 'PAYMENT_CREATED' }); row.payment_id = raw.id;
      const payment = normalize(await client.request('GET', '/payments/' + encodeURIComponent(raw.id)), row);
      if (payment.financial_review || payment.deleted) {
        try { await cancel(payment.id); }
        catch { return fail('SPLIT_COST_DIVERGENCE_REVIEW', true); }
        chargeAttempted = false; return fail('SPLIT_COST_DIVERGENCE_CANCELLED');
      }
      await update(order.id, { state: 'READY' });
      return await exposeQr(payment, order.expires_at);
    } catch (error) { const safe = failure(error, chargeAttempted || customerUncertain); if (claimed) await markFailure(order.id, safe); throw safe; }
  }
  return { createPix, inspect, findOrder, cancel,
    verifyWebhook(token: string) { const expected = runtime.webhook_secret || platform.webhook_secret; if (typeof expected !== 'string' || typeof token !== 'string' || token.length > 512) return false; const a = Buffer.from(token), b = Buffer.from(expected); return a.length === b.length && timingSafeEqual(a, b); },
    async refund() { return fail('SPLIT_REFUND_REQUIRES_REVIEW'); },
  };
}
