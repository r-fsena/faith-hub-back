import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { timingSafeEqual } from 'node:crypto';
import { EventCommerceError } from '../config/eventCommerce';
import { eventEnvironment } from './eventFeatureService';
export interface EventReceiver {
    id: string;
    organization_id: string;
    provider: string;
    ownership_type: string;
    account_id: string;
    secret_arn: string;
    enabled: number;
    reservation_minutes: number;
    max_pix_validity_minutes?: number;
    /** Server-resolved in-memory context. Never serialized in an order or API response. */
    split_context?: any;
}
export interface EventPayment {
    id: string;
    gateway_qr_id: string;
    status: string;
    amount_cents: number;
    external_reference: string;
    paid_at: string | null;
    pix_copy_paste?: string;
    pix_qrcode_image?: string;
    expires_at?: string;
    refunded_cents?: number;
    kind?: 'STATIC_PIX' | 'CHARGE_PIX';
    net_value_cents?: number;
    gateway_cost_cents?: number;
    financial_review?: boolean;
    deleted?: boolean;
    escrow_held?: boolean;
    splits?: { id: string; wallet_id: string; status: string; amount_cents?: number; reason_code?: string }[];
    refunds?: {
        reference: string;
        cents: number;
        status: string;
    }[];
}
export class EventPaymentFailure extends Error {
    constructor(public code: string, public uncertain: boolean) { super(code); }
}
export interface EventPaymentAdapter {
    verifyWebhook(token: string): boolean;
    createPix(order: any): Promise<EventPayment>;
    inspect(paymentId: string): Promise<EventPayment>;
    findOrder(order: any): Promise<EventPayment | null>;
    cancel(qrId: string): Promise<void>;
    refund(paymentId: string, cents: number, reference: string): Promise<void>;
}
export function eventPaymentReference(org: string, order: string) { return `faithhub:event:${org}:${order}`; }
export function validPaymentForOrder(payment: EventPayment, order: any): boolean {
    return payment.amount_cents === Number(order.total_cents)
        && payment.external_reference === eventPaymentReference(order.organization_id, order.id)
        && (!order.gateway_qr_id || payment.gateway_qr_id === order.gateway_qr_id)
        && (!order.payment_id || payment.id === order.payment_id);
}
export const isSettledEventPayment = (status: string) => status === 'RECEIVED';
/** Dedicated tenant receiver only. Never falls back to SaaS billing credentials. */
export async function loadEventPaymentAdapter(receiver: EventReceiver, loadSecret?: (arn: string) => Promise<string>): Promise<EventPaymentAdapter> {
    if (receiver?.ownership_type === 'TENANT_SPLIT') {
        const { loadEventSplitPaymentAdapter } = await import('./eventSplitPayments');
        return loadEventSplitPaymentAdapter(receiver);
    }
    if (!receiver || Number(receiver.enabled) !== 1 || receiver.organization_id !== 'global' || receiver.provider !== 'ASAAS' || receiver.ownership_type !== 'PLATFORM_CENTRAL' || !receiver.secret_arn || !receiver.account_id)
        throw new EventCommerceError(503, 'EVENT_PAYMENT_UNAVAILABLE', 'O recebimento deste evento não está configurado.');
    const read = loadSecret || (async (arn) => {
        const result = await new SecretsManagerClient({ region: process.env.EVENT_PAYMENT_SECRET_REGION || process.env.AWS_REGION || 'us-east-2' }).send(new GetSecretValueCommand({ SecretId: arn }));
        if (!result.SecretString)
            throw new Error('EMPTY_RECEIVER_SECRET');
        return result.SecretString;
    });
    let secret: any;
    try {
        secret = JSON.parse(await read(receiver.secret_arn));
    }
    catch {
        throw new EventCommerceError(503, 'EVENT_PAYMENT_UNAVAILABLE', 'O recebimento deste evento está indisponível.');
    }
    if (secret.purpose !== 'EVENT_TICKETS' || secret.organization_id !== receiver.organization_id || secret.account_id !== receiver.account_id || typeof secret.api_key !== 'string' || secret.api_key.length < 10 || typeof secret.pix_address_key !== 'string' || !secret.pix_address_key || typeof secret.webhook_secret !== 'string' || secret.webhook_secret.length < 16 || !['production', 'sandbox'].includes(secret.environment)
        || (eventEnvironment() === 'production') !== (secret.environment === 'production'))
        throw new EventCommerceError(503, 'EVENT_RECEIVER_SCOPE_INVALID', 'A configuração de recebimento precisa ser revisada.');
    const origin = secret.environment === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
    const request = async (method: string, path: string, payload?: unknown): Promise<any> => {
        let response: Response;
        try {
            response = await fetch(origin + path, { method, headers: { access_token: secret.api_key, 'Content-Type': 'application/json', 'User-Agent': 'FaithHubs-EventCommerce/1.0' }, ...(payload ? { body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(12000) });
        }
        catch {
            throw new EventPaymentFailure('GATEWAY_COMMUNICATION_FAILED', method !== 'GET');
        }
        // DELETE is idempotent for QR cancellation: a missing QR cannot receive a new payment.
        if (method === 'DELETE' && response.status === 404)
            return { deleted: true };
        if (!response.ok)
            throw new EventPaymentFailure('GATEWAY_HTTP_' + response.status, method !== 'GET' && response.status >= 500);
        if (response.status === 204)
            return {};
        try {
            return await response.json();
        }
        catch {
            throw new EventPaymentFailure('GATEWAY_INVALID_RESPONSE', method !== 'GET');
        }
    };
    const normalize = (p: any): EventPayment => {
        if (!p || typeof p.id !== 'string' || typeof p.status !== 'string' || !Number.isFinite(Number(p.value)) || p.billingType !== 'PIX' || !p.pixQrCodeId)
            throw new EventPaymentFailure('GATEWAY_INVALID_PAYMENT', true);
        const refunds = Array.isArray(p.refunds) ? p.refunds.map((r: any) => ({ reference: String(r.description || ''), cents: Math.round(Number(r.value || 0) * 100), status: String(r.status || '') })) : [];
        return { id: p.id, gateway_qr_id: p.pixQrCodeId, status: p.status, amount_cents: Math.round(Number(p.value) * 100), external_reference: p.externalReference || '', paid_at: p.paymentDate || null,
            refunds, refunded_cents: refunds.filter((x: any) => x.status === 'DONE').reduce((n: number, x: any) => n + x.cents, 0) };
    };
    return {
        verifyWebhook(token) { const a = Buffer.from(token || ''), b = Buffer.from(secret.webhook_secret); return a.length === b.length && timingSafeEqual(a, b); },
        async createPix(order) {
            // Official static-QR endpoint provides actual expiration and single-use semantics. No invented idempotency header.
            const seconds = Math.floor((new Date(order.expires_at).getTime() - Date.now()) / 1000);
            if (seconds < 30 || seconds > 86400)
                throw new EventPaymentFailure('INVALID_PIX_WINDOW', false);
            const reference = eventPaymentReference(order.organization_id, order.id);
            const raw = await request('POST', '/pix/qrCodes/static', { addressKey: secret.pix_address_key, description: 'Inscrição em evento Faith Hubs', value: Number(order.total_cents) / 100, format: 'ALL', expirationSeconds: seconds, allowsMultiplePayments: false, externalReference: reference });
            if (!raw?.id || typeof raw.payload !== 'string' || raw.allowsMultiplePayments !== false || raw.externalReference !== reference)
                throw new EventPaymentFailure('GATEWAY_INVALID_QR', true);
            return { id: '', gateway_qr_id: raw.id, status: 'AWAITING_PAYMENT', amount_cents: Number(order.total_cents), external_reference: reference, paid_at: null, pix_copy_paste: raw.payload, pix_qrcode_image: raw.encodedImage, expires_at: order.expires_at };
        },
        async inspect(id) { return normalize(await request('GET', '/payments/' + encodeURIComponent(id))); },
        async findOrder(order) {
            const ref = eventPaymentReference(order.organization_id, order.id);
            const filter = order.gateway_qr_id ? 'pixQrCodeId=' + encodeURIComponent(order.gateway_qr_id) : 'externalReference=' + encodeURIComponent(ref);
            const found = await request('GET', '/payments?limit=100&' + filter);
            const matches = (found.data || []).filter((p: any) => order.gateway_qr_id ? p.pixQrCodeId === order.gateway_qr_id : p.externalReference === ref);
            if (found.hasMore || matches.length > 1)
                throw new EventPaymentFailure('DUPLICATE_GATEWAY_PAYMENTS', true);
            return matches.length ? normalize(matches[0]) : null;
        },
        async cancel(id) { const r = await request('DELETE', '/pix/qrCodes/static/' + encodeURIComponent(id)); if (r.deleted !== true)
            throw new EventPaymentFailure('QR_CANCELLATION_UNCONFIRMED', true); },
        async refund(id, cents, reference) { await request('POST', '/payments/' + encodeURIComponent(id) + '/refund', { value: cents / 100, description: reference }); }
    };
}
