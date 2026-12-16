import { createHash } from 'node:crypto';
export class EventCommerceError extends Error {
    constructor(public status: number, public code: string, message: string, public extra?: Record<string, unknown>) { super(message); }
}
export const fail = (status: number, code: string, message: string): never => { throw new EventCommerceError(status, code, message); };
export interface EventBuyer {
    subject: string;
    email: string;
    name: string;
    legacyUserId?: string;
}
export interface EventParticipant {
    name: string;
    email?: string;
    cpf?: string;
    phone?: string;
}
export const commerceId = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
export function hashCommerce(value: unknown): string {
    const normalize = (x: any): any => Array.isArray(x) ? x.map(normalize) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, normalize(x[k])])) : x;
    return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
}
export function cleanText(value: unknown, max: number, required = false): string {
    if (value == null && !required)
        return '';
    if (typeof value !== 'string' || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
        return fail(400, 'INVALID_INPUT', 'Confira os dados informados.');
    const result = value.trim();
    if (required && !result)
        return fail(400, 'INVALID_INPUT', 'Preencha os campos obrigatórios.');
    return result;
}
export function validateParticipants(raw: unknown): EventParticipant[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100)
        return fail(400, 'INVALID_PARTICIPANTS', 'Informe de 1 a 100 participantes.');
    return raw.map(p => {
        if (!p || typeof p !== 'object' || Array.isArray(p))
            return fail(400, 'INVALID_PARTICIPANTS', 'Confira os participantes.');
        const email = cleanText(p.email, 254).toLowerCase();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
            return fail(400, 'INVALID_EMAIL', 'Confira o e-mail do participante.');
        const cpf = cleanText(p.cpf, 18).replace(/\D/g, '');
        if (cpf && cpf.length !== 11)
            return fail(400, 'INVALID_CPF', 'Confira o CPF do participante.');
        return { name: cleanText(p.name, 160, true), email: email || undefined, cpf: cpf || undefined, phone: cleanText(p.phone, 30) || undefined };
    });
}
export function moneyCents(value: unknown): number {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 9999999 || Math.abs(n * 100 - Math.round(n * 100)) > 0.00001)
        return fail(409, 'INVALID_LOT_PRICE', 'Preço do lote inválido.');
    return Math.round(n * 100);
}
export function allocateAmounts(priceCents: number, quantity: number, discountBps = 0): number[] {
    if (!Number.isSafeInteger(priceCents) || priceCents < 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > 100 || !Number.isInteger(discountBps) || discountBps < 0 || discountBps > 10000)
        return fail(400, 'INVALID_AMOUNT', 'Condições de compra inválidas.');
    const total = Math.round(priceCents * quantity * (10000 - discountBps) / 10000), base = Math.floor(total / quantity), remainder = total % quantity;
    return Array.from({ length: quantity }, (_, i) => base + Number(i < remainder));
}
export function sqlInstant(value: unknown): number | null {
    if (value == null || value === '')
        return null;
    if (value instanceof Date)
        return value.getTime();
    const raw = String(value);
    const time = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(raw) ? raw : raw.replace(' ', 'T') + 'Z');
    return Number.isFinite(time) ? time : NaN;
}
export function lotInsideWindow(lot: any, utcNow: number, legacyNow: string): boolean {
    if (lot.status && lot.status !== 'ACTIVE')
        return false;
    if (Number(lot.sales_window_version || 1) === 1) {
        const stamp = (v: unknown) => v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : v == null ? '' : String(v).slice(0, 19).replace('T', ' ');
        return (!lot.sales_start_date || stamp(lot.sales_start_date) <= legacyNow) && (!lot.sales_end_date || stamp(lot.sales_end_date) >= legacyNow);
    }
    const start = sqlInstant(lot.sales_start_date), end = sqlInstant(lot.sales_end_date);
    return (start === null || Number.isFinite(start) && start <= utcNow) && (end === null || Number.isFinite(end) && utcNow < end);
}
export function lotOfferVersion(event: any, lot: any): string {
    return hashCommerce({ event: event.id, campus: event.campus_id, status: event.status, title: event.title, event_start: event.event_start || event.start_date, event_end: event.end_date, location: event.location, timezone: event.sales_timezone, price: moneyCents(lot.price), lot: lot.id, lot_status: lot.status || 'ACTIVE', category: lot.category_id || null, order: lot.sort_order || 0,
        start: lot.sales_start_date || null, end: lot.sales_end_date || null, temporal: lot.sales_window_version || 1, caravan: [event.caravan_enabled, event.caravan_min_size, event.caravan_max_size, event.caravan_discount_bps, event.caravan_max_per_buyer], capacity: [event.capacity, lot.total_capacity], automatic: [event.lot_auto_transition, event.lot_auto_transition_trigger] });
}
/** Additive DDL consumed by the reviewed migration; importing never connects. */
export const eventCommerceSchemaStatements = [
    `CREATE TABLE IF NOT EXISTS event_buyers (organization_id VARCHAR(36) NOT NULL,subject VARCHAR(128) NOT NULL,email VARCHAR(254) NOT NULL,name VARCHAR(160) NOT NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),PRIMARY KEY(organization_id,subject)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS event_caravans (id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36) NOT NULL,campus_id VARCHAR(36) NULL,event_id VARCHAR(36) NOT NULL,owner_subject VARCHAR(128) NOT NULL,name VARCHAR(160) NOT NULL,origin VARCHAR(160) NULL,mode VARCHAR(20) NOT NULL DEFAULT 'CENTRAL',creation_key VARCHAR(100) NULL,creation_hash CHAR(64) NULL,status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_caravan_intent(organization_id,owner_subject,creation_key),INDEX idx_event_caravan_owner(organization_id,owner_subject,event_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS event_caravan_invitations(id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36) NOT NULL,caravan_id VARCHAR(36) NOT NULL,event_id VARCHAR(36) NOT NULL,token_hash CHAR(64) NOT NULL,created_by_subject VARCHAR(128) NOT NULL,expires_at DATETIME(3) NOT NULL,revoked_at DATETIME(3) NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_caravan_invite(organization_id,token_hash),INDEX idx_event_caravan_invites(organization_id,caravan_id,expires_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS event_orders (id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36) NOT NULL,campus_id VARCHAR(36) NULL,event_id VARCHAR(36) NOT NULL,buyer_subject VARCHAR(128) NOT NULL,buyer_email VARCHAR(254) NOT NULL,buyer_name VARCHAR(160) NOT NULL,buyer_cpf VARCHAR(11) NULL,buyer_phone VARCHAR(30) NULL,caravan_id VARCHAR(36) NULL,status VARCHAR(32) NOT NULL,total_cents BIGINT NOT NULL,currency CHAR(3) NOT NULL DEFAULT 'BRL',quantity INT NOT NULL,request_hash CHAR(64) NOT NULL,idempotency_key VARCHAR(100) NOT NULL,offer_version CHAR(64) NOT NULL,offer_snapshot JSON NOT NULL,expires_at DATETIME(3) NOT NULL,receiver_id VARCHAR(64) NULL,gateway_qr_id VARCHAR(100) NULL,payment_id VARCHAR(100) NULL,payment_status VARCHAR(40) NULL,payment_payload JSON NULL,refund_cents BIGINT NOT NULL DEFAULT 0,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_order_intent(organization_id,buyer_subject,idempotency_key),UNIQUE KEY uq_event_order_payment(receiver_id,payment_id),UNIQUE KEY uq_event_order_qr(receiver_id,gateway_qr_id),INDEX idx_event_order_expiry(organization_id,status,expires_at),INDEX idx_event_order_owner(organization_id,buyer_subject,created_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS event_order_items (id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36) NOT NULL,order_id VARCHAR(36) NOT NULL,lot_id VARCHAR(36) NOT NULL,attendee_name VARCHAR(160) NOT NULL,attendee_email VARCHAR(254) NULL,attendee_cpf VARCHAR(11) NULL,attendee_phone VARCHAR(30) NULL,amount_cents BIGINT NOT NULL,position_index INT NOT NULL DEFAULT 0,status VARCHAR(32) NOT NULL,holder_subject VARCHAR(128) NOT NULL,holder_legacy_id VARCHAR(128) NULL,ticket_id VARCHAR(36) NULL,capacity_released TINYINT NOT NULL DEFAULT 0,credential_version INT NOT NULL DEFAULT 1,coordinator_name_visible TINYINT NOT NULL DEFAULT 0,transfer_token_hash CHAR(64) NULL,transfer_email VARCHAR(254) NULL,transfer_expires_at DATETIME(3) NULL,refund_reference VARCHAR(100) NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_item_transfer(transfer_token_hash),INDEX idx_event_item_order(organization_id,order_id),INDEX idx_event_item_holder(organization_id,holder_subject)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS event_payment_receivers (id VARCHAR(64) PRIMARY KEY,organization_id VARCHAR(36) NOT NULL,provider VARCHAR(20) NOT NULL DEFAULT 'ASAAS',ownership_type VARCHAR(32) NOT NULL DEFAULT 'PLATFORM_CENTRAL',account_id VARCHAR(100) NOT NULL,secret_arn VARCHAR(512) NOT NULL,enabled TINYINT NOT NULL DEFAULT 0,reservation_minutes INT NOT NULL DEFAULT 15,max_pix_validity_minutes INT NOT NULL DEFAULT 1440,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_receiver_org(organization_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE IF NOT EXISTS event_payment_events (id VARCHAR(36) PRIMARY KEY,organization_id VARCHAR(36) NOT NULL,receiver_id VARCHAR(64) NOT NULL,provider_event_id VARCHAR(100) NOT NULL,payment_id VARCHAR(100) NOT NULL,payload_hash CHAR(64) NOT NULL,event_type VARCHAR(64) NOT NULL,status VARCHAR(32) NOT NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),UNIQUE KEY uq_event_gateway_event(organization_id,receiver_id,provider_event_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
];
