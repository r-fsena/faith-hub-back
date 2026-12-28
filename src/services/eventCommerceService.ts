import { caravanInviteToken, individualCaravanEnabled, lockIndividualCaravanJoin } from './eventCaravanService';
import { eventSplitCommerce } from './eventSplitCommerceService';
import { recordAuthoritativeEventSplits } from './eventPaymentInboxService';
import { loadEventSettlementPolicy, buildEventSettlementSnapshot, persistEventSettlement, confirmEventSettlement, refundEventSettlementItem, holdEventSettlement, cancelEventSettlement } from './eventSettlementService';
import { randomBytes, randomUUID } from 'node:crypto';
import { getConnection, query } from '../db';
import { AuthUser } from './authMiddleware';
import { logSecurityEvent } from './auditLogService';
import { resolveEventFeatures, eventEnvironment } from './eventFeatureService';
import { allocateAmounts, cleanText, commerceId, EventBuyer, fail, hashCommerce, lotInsideWindow, lotOfferVersion, moneyCents, sqlInstant, validateParticipants } from '../config/eventCommerce';
import { EventPayment, EventPaymentAdapter, EventPaymentFailure, EventReceiver, eventPaymentReference, isSettledEventPayment, loadEventPaymentAdapter, validPaymentForOrder } from './eventCommercePayments';
export interface CommerceAccess {
    buyer: EventBuyer;
    member?: AuthUser | null;
    request?: any;
}
interface CommerceDependencies {
    connection: () => Promise<any>;
    read: (sql: string, params: any[]) => Promise<{
        rows: any[];
    }>;
    features: typeof resolveEventFeatures;
    adapter: (r: EventReceiver) => Promise<EventPaymentAdapter>;
    now: () => number;
    audit: typeof logSecurityEvent;
    split: typeof eventSplitCommerce;
    settlement: {
        load: typeof loadEventSettlementPolicy;
        build: typeof buildEventSettlementSnapshot;
        persist: typeof persistEventSettlement;
        confirm: typeof confirmEventSettlement;
        refund: typeof refundEventSettlementItem;
        hold: typeof holdEventSettlement;
        cancel?: typeof cancelEventSettlement;
    };
}
const defaults: CommerceDependencies = { connection: getConnection, read: query, features: resolveEventFeatures, adapter: loadEventPaymentAdapter, now: Date.now, audit: logSecurityEvent, split: eventSplitCommerce, settlement: { load: loadEventSettlementPolicy, build: buildEventSettlementSnapshot, persist: persistEventSettlement, confirm: confirmEventSettlement, refund: refundEventSettlementItem, hold: holdEventSettlement, cancel: cancelEventSettlement } };
const dateSql = (n: number) => new Date(n).toISOString().slice(0, 23).replace('T', ' ');
const iso = (v: any) => v == null ? null : new Date(sqlInstant(v)!).toISOString();
const json = (v: any) => typeof v === 'string' ? JSON.parse(v) : v;
const FINANCIAL_ROLES = ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER'];
const OPEN_ORDERS = ['PAYMENT_SETUP', 'AWAITING_PAYMENT', 'PAYMENT_RECONCILING'];
const eventSelect = `SELECT e.*,DATE_FORMAT(e.start_date,'%Y-%m-%d %H:%i:%s') AS event_start FROM events e WHERE e.organization_id = ? AND e.id = ?`;
const lotSelect = `SELECT l.*,DATE_FORMAT(l.sales_start_date,'%Y-%m-%d %H:%i:%s') AS sales_start_date,DATE_FORMAT(l.sales_end_date,'%Y-%m-%d %H:%i:%s') AS sales_end_date,
 (SELECT COUNT(*) FROM event_tickets t WHERE t.organization_id = ? AND t.event_id = l.event_id AND t.lot_id = l.id AND t.status IN ('PAID','USED')) AS confirmed_count
 FROM event_lots l INNER JOIN events e ON e.id COLLATE utf8mb4_unicode_ci = l.event_id AND e.organization_id COLLATE utf8mb4_unicode_ci=l.organization_id WHERE l.organization_id = ? AND e.organization_id = ? AND e.id = ? ORDER BY l.sort_order,l.id`;
/** Auto progression uses configured order and confirmed sales; a temporary reservation never advances a lot. */
export function selectEventOffers(event: any, lots: any[], utcNow: number, legacyNow: string, automatic: boolean): any[] {
    const ordered = [...lots].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || String(a.id).localeCompare(String(b.id)));
    if (!automatic || !Number(event.lot_auto_transition))
        return ordered.filter(l => !l.auto_closed_at && lotInsideWindow(l, utcNow, legacyNow));
    const selected: any[] = ordered.filter(l => !l.category_id && !l.auto_closed_at && lotInsideWindow(l, utcNow, legacyNow)), groups = new Map<string, any[]>();
    for (const l of ordered) {
        if (!l.category_id)
            continue;
        const key = l.category_id;
        groups.set(key, [...(groups.get(key) || []), l]);
    }
    const trigger = event.lot_auto_transition_trigger || 'BOTH';
    for (const group of groups.values())
        for (const l of group) {
            if (l.auto_closed_at || l.status && l.status !== 'ACTIVE')
                continue;
            const full = Number(l.confirmed_count) >= Number(l.total_capacity);
            const end = sqlInstant(l.sales_end_date);
            const ended = l.sales_end_date && (Number(l.sales_window_version || 1) === 1 ? String(l.sales_end_date) < legacyNow : (end !== null && end <= utcNow));
            if ((full && ['SOLD_OUT', 'BOTH'].includes(trigger)) || (ended && ['TIME', 'BOTH'].includes(trigger)))
                continue;
            if (lotInsideWindow(l, utcNow, legacyNow))
                selected.push(l);
            break;
        }
    return selected;
}
export function createEventCommerceService(overrides: Partial<CommerceDependencies> = {}) {
    const d = { ...defaults, ...overrides };
    const q = async (c: any, sql: string, p: any[]) => { const [r] = await c.query(sql, p); return r as any; };
    const tx = async <T>(fn: (c: any) => Promise<T>, signal?: AbortSignal): Promise<T> => {
        const c = await d.connection();
        try {
            signal?.throwIfAborted();
            await c.beginTransaction();
            const r = await fn(c);
            signal?.throwIfAborted();
            await c.commit();
            return r;
        }
        catch (e) {
            await c.rollback();
            throw e;
        }
        finally {
            c.release();
        }
    };
    const audit = async (c: any, org: string, access: CommerceAccess | null, action: string, id: string, details: any, campus?: string) => d.audit({ organizationId: org, campusId: campus, user: access?.member || null, action, resource: 'event_orders', resourceId: id, details: { ...details, buyer_subject: access?.buyer.subject || undefined }, event: access?.request, strict: true, executor: (sql, params) => c.query(sql, params) });
    const assertFeatures = async (org: string, campus?: string) => {
        const f = await d.features(org, campus);
        if (!f.flags['events.module_enabled'] || !f.flags['events.commerce_v2'])
            fail(404, 'EVENT_COMMERCE_DISABLED', 'Inscrições indisponíveis.');
        return f;
    };
    const memberAllowed = (access: CommerceAccess | undefined, e: any) => !!access?.member && (access.member.isSuperAdmin || access.member.organizationId === e.organization_id && (!e.campus_id || access.member.campusIds.includes('all') || access.member.campusIds.includes(e.campus_id)));
    const eligible = async (org: string, e: any, access: CommerceAccess | undefined, f: any, c: any) => {
        if (e.status !== 'PUBLISHED')
            fail(404, 'EVENT_UNAVAILABLE', 'Evento indisponível.');
        if (memberAllowed(access, e))
            return;
        if (!f.flags['events.public_pages'] || !f.flags['events.public_checkout'])
            fail(403, 'PUBLIC_EVENT_CHECKOUT_DISABLED', 'As inscrições públicas estão indisponíveis.');
        const pages = await q(c, `SELECT event_id FROM event_pages WHERE organization_id = ? AND environment = ? AND event_id = ? AND published_json IS NOT NULL AND published_revision IS NOT NULL`, [org, eventEnvironment(), e.id]);
        if (!pages.length)
            fail(404, 'PUBLIC_EVENT_UNAVAILABLE', 'Página pública indisponível.');
    };
    const receiver = async (org: string) => {
        const r = await d.read('SELECT * FROM event_payment_receivers WHERE organization_id = ? AND enabled = 1', ['global']);
        if (r.rows.length !== 1)
            fail(503, 'EVENT_PAYMENT_UNAVAILABLE', 'O recebimento deste evento não está configurado.');
        return r.rows[0] as EventReceiver;
    };
    const orderReceiver = async (org: string, order: any): Promise<EventReceiver | null> => {
        if (order.payment_flow === 'CHARGE_PIX') return d.split.receiverForOrder(org, order);
        const rows = await d.read('SELECT * FROM event_payment_receivers WHERE organization_id = ? AND id = ? AND enabled = 1', ['global', order.receiver_id]);
        return rows.rows.length === 1 ? rows.rows[0] : null;
    };
    const lockEvent = async (c: any, org: string, id: string) => {
        const rows = await q(c, eventSelect + ' FOR UPDATE', [org, id]);
        if (!rows.length)
            fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
        return rows[0];
    };
    const capacity = async (c: any, org: string, e: any) => {
        if (e.capacity == null)
            return Number.MAX_SAFE_INTEGER;
        const rows = await q(c, `SELECT (SELECT COUNT(*) FROM event_tickets WHERE organization_id = ? AND event_id = ? AND status IN ('PAID','USED','PENDING')) +
   (SELECT COUNT(*) FROM event_order_items i INNER JOIN event_orders o ON o.id=i.order_id AND o.organization_id=i.organization_id WHERE o.organization_id = ? AND o.event_id = ? AND i.capacity_released = 0 AND i.ticket_id IS NULL AND i.status = 'RESERVED') AS occupied`, [org, e.id, org, e.id]);
        return Math.max(0, Number(e.capacity) - Number(rows[0]?.occupied || 0));
    };
    const currentLots = async (c: any, org: string, e: any, features: any, legacyNow: string) => {
        const lots = await q(c, lotSelect + ' FOR UPDATE', [org, org, org, e.id]);
        if (features.flags['events.lot_auto_transition'] && Number(e.lot_auto_transition)) {
            const trigger = e.lot_auto_transition_trigger || 'BOTH';
            for (const lot of lots) {
                if (!lot.category_id || lot.auto_closed_at || lot.status !== 'ACTIVE')
                    continue;
                const end = sqlInstant(lot.sales_end_date), ended = lot.sales_end_date && (Number(lot.sales_window_version || 1) === 1 ? String(lot.sales_end_date) < legacyNow : end !== null && end <= d.now());
                const sold = Number(lot.confirmed_count) >= Number(lot.total_capacity);
                const reason = ended && ['TIME', 'BOTH'].includes(trigger) ? 'TIME' : sold && ['SOLD_OUT', 'BOTH'].includes(trigger) ? 'SOLD_OUT' : null;
                if (reason) {
                    await q(c, `UPDATE event_lots SET auto_closed_at=UTC_TIMESTAMP(3) WHERE organization_id = ? AND event_id = ? AND id = ? AND auto_closed_at IS NULL`, [org, e.id, lot.id]);
                    lot.auto_closed_at = dateSql(d.now());
                    await audit(c, org, null, 'EVENT_LOT_AUTO_CLOSED', e.id, { lot_id: lot.id, reason }, e.campus_id);
                }
            }
        }
        return selectEventOffers(e, lots, d.now(), legacyNow, !!features.flags['events.lot_auto_transition']);
    };
    const orderRows = async (c: any, org: string, id: string, lock = false) => {
        const rows = await q(c, `SELECT o.*,DATE_FORMAT(o.expires_at,'%Y-%m-%d %H:%i:%s.%f') AS expires_at,c.name AS caravan_name,c.mode AS caravan_mode,e.title AS event_title,DATE_FORMAT(e.start_date,'%Y-%m-%d %H:%i:%s') AS event_date,e.location AS event_location FROM event_orders o INNER JOIN events e ON e.id COLLATE utf8mb4_unicode_ci=o.event_id AND e.organization_id COLLATE utf8mb4_unicode_ci=o.organization_id LEFT JOIN event_caravans c ON c.id=o.caravan_id AND c.organization_id=o.organization_id WHERE o.organization_id = ? AND o.id = ?${lock ? ' FOR UPDATE' : ''}`, [org, id]);
        if (!rows.length)
            fail(404, 'ORDER_NOT_FOUND', 'Compra não encontrada.');
        return rows[0];
    };
    const items = async (c: any, org: string, id: string, lock = false) => q(c, `SELECT i.*,DATE_FORMAT(i.transfer_expires_at,'%Y-%m-%d %H:%i:%s.%f') AS transfer_expires_at,t.status AS ticket_status,t.qrcode_token,t.short_code FROM event_order_items i LEFT JOIN event_tickets t ON t.id COLLATE utf8mb4_unicode_ci=i.ticket_id AND t.organization_id COLLATE utf8mb4_unicode_ci=i.organization_id WHERE i.organization_id = ? AND i.order_id = ? ORDER BY i.position_index,i.id${lock ? ' FOR UPDATE' : ''}`, [org, id]);
    const issue = async (c: any, order: any) => {
        const its = await items(c, order.organization_id, order.id, true);
        if (its.some((i: any) => i.capacity_released))
            return false;
        for (const item of its)
            if (item.status === 'RESERVED' && !item.ticket_id) {
                const tid = randomUUID(), token = 'TICKET-' + randomUUID(), short = 'FH-' + randomBytes(8).toString('hex').toUpperCase();
                await q(c, `INSERT INTO event_tickets(id,event_id,lot_id,user_id,organization_id,status,qrcode_token,short_code,price_paid,attendee_name,attendee_email,attendee_cpf,attendee_whatsapp) VALUES (?,?,?,?,?,'PAID',?,?,?,?,?,?,?)`, [tid, order.event_id, item.lot_id, item.holder_legacy_id || item.holder_subject, order.organization_id, token, short, Number(item.amount_cents) / 100, item.attendee_name, item.attendee_email, item.attendee_cpf, item.attendee_phone]);
                await q(c, `UPDATE event_order_items SET ticket_id = ?,status = 'PAID' WHERE organization_id = ? AND id = ? AND ticket_id IS NULL`, [tid, order.organization_id, item.id]);
            }
        return true;
    };
    const releaseItem = async (c: any, org: string, item: any) => {
        if (Number(item.capacity_released))
            return;
        const r = await q(c, `UPDATE event_order_items SET capacity_released=1 WHERE organization_id = ? AND id = ? AND capacity_released=0`, [org, item.id]);
        if (r.affectedRows === 1)
            await q(c, `UPDATE event_lots l INNER JOIN events e ON e.id COLLATE utf8mb4_unicode_ci=l.event_id AND e.organization_id COLLATE utf8mb4_unicode_ci=l.organization_id SET l.available_capacity=LEAST(l.total_capacity,l.available_capacity+1) WHERE l.organization_id = ? AND e.organization_id = ? AND l.id = ?`, [org, org, item.lot_id]);
    };
    const display = async (c: any, order: any, access: CommerceAccess, staff?: AuthUser) => {
        const owned = order.buyer_subject === access.buyer.subject, financial = staff ? FINANCIAL_ROLES.includes(staff.role) : owned;
        let its = await items(c, order.organization_id, order.id);
        if (!staff && !owned)
            its = its.filter((i: any) => i.holder_subject === access.buyer.subject);
        if (!owned && !staff && !its.length)
            fail(404, 'ORDER_NOT_FOUND', 'Compra não encontrada.');
        const payload = json(order.payment_payload || 'null');
        const settlement = staff && financial ? (await q(c, `SELECT platform_fee_bps,platform_fee_cents,church_net_cents,refunded_gross_cents,refunded_fee_cents,gateway_cost_cents,status FROM event_order_settlements WHERE organization_id = ? AND order_id = ?`, [order.organization_id, order.id]))[0] || null : undefined;
        return { id: order.id, event_id: order.event_id, organization_id: order.organization_id, campus_id: order.campus_id, event_title: order.event_title, event_date: order.event_date, event_location: order.event_location, status: order.status, quantity: staff || owned ? Number(order.quantity) : its.length, total_cents: financial ? Number(order.total_cents) : null, currency: 'BRL', financial_access: financial, ...(settlement !== undefined ? { settlement } : {}), buyer_name: staff || owned ? order.buyer_name : null, created_at: iso(order.created_at), expires_at: iso(order.expires_at),
            payment: !staff && owned && ['AWAITING_PAYMENT'].includes(order.status) && payload ? { pix_copy_paste: payload.pix_copy_paste, pix_qrcode_image: payload.pix_qrcode_image, expires_at: iso(order.expires_at), provider_status: order.payment_status } : null,
            caravan_mode: staff || owned ? order.caravan_mode || null : null, caravan_id: staff || owned ? order.caravan_id : null, caravan_name: staff || owned ? order.caravan_name : null, caravan: order.caravan_id && (staff || owned) ? { id: order.caravan_id, name: order.caravan_name, mode: order.caravan_mode || 'CENTRAL' } : null,
            items: its.map((i: any) => ({ id: i.id, attendee_name: i.attendee_name, attendee_email: !staff && (owned || i.holder_subject === access.buyer.subject) ? i.attendee_email : undefined, status: i.status, amount_cents: financial ? Number(i.amount_cents) : null, can_cancel: !staff && owned && i.status === 'PAID' && i.ticket_status !== 'USED' && !OPEN_ORDERS.includes(order.status), can_transfer: !staff && i.holder_subject === access.buyer.subject && i.status === 'PAID' && i.ticket_status === 'PAID' && order.status === 'PAID' && (sqlInstant(order.event_date) ?? 0) > d.now(), ticket: i.ticket_id && (staff || i.holder_subject === access.buyer.subject) ? { id: i.ticket_id, status: i.ticket_status, ...(!staff && i.holder_subject === access.buyer.subject ? { qrcode_token: i.qrcode_token, short_code: i.short_code } : {}) } : null })) };
    };
    const privateOrder = async (org: string, id: string, access: CommerceAccess) => {
        if (!commerceId(org) || !commerceId(id))
            fail(400, 'INVALID_INPUT', 'Organização e compra obrigatórias.');
        return tx(async (c) => display(c, await orderRows(c, org, id), access));
    };
    async function offers(org: string, id: string, access?: CommerceAccess) {
        if (!commerceId(org) || !commerceId(id))
            fail(400, 'INVALID_INPUT', 'Organização e evento obrigatórios.');
        const pre = await d.read(eventSelect, [org, id]);
        if (!pre.rows.length)
            fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
        const f = await assertFeatures(org, pre.rows[0].campus_id);
        const splitMode = !!f.flags['events.split_payments'] || !!f.flags['events.financial_bindings'];
        let paid = false;
        try {
            if (splitMode && (!f.flags['events.split_payments'] || !f.flags['events.financial_bindings'] || !f.flags['events.payment_inbox'])) fail(503, 'EVENT_SPLIT_DISABLED', 'O recebimento com split está indisponível.');
            const r = splitMode ? await d.split.prepareReceiver(org, pre.rows[0]) : await receiver(org);
            await d.adapter(r);
            if (f.flags['events.paid_ticketing']) {
                await d.settlement.load(org);
                paid = true;
            }
        }
        catch { }
        return tx(async (c) => {
            const e = await lockEvent(c, org, id);
            if (e.campus_id !== pre.rows[0].campus_id)
                fail(409, 'EVENT_CHANGED', 'Atualize o evento.');
            await eligible(org, e, access, f, c);
            const clock = await q(c, `SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') AS legacy_now`, []);
            const lots = await currentLots(c, org, e, f, clock[0].legacy_now);
            const available = await capacity(c, org, e), caravan = !!f.flags['events.caravan_sales'] && !!Number(e.caravan_enabled);
            return { event_id: id, organization_id: org, campus_id: e.campus_id, offers: lots.map(l => ({ lot_id: l.id, name: l.name, category_id: l.category_id || null, category_name: l.category_id || null, price_cents: moneyCents(l.price), available_capacity: Math.max(0, Math.min(Number(l.available_capacity), available)), offer_version: lotOfferVersion(e, l) })), caravan_enabled: caravan, caravan_individual_enabled: individualCaravanEnabled(f, e), caravan_rules: { min_size: Number(e.caravan_min_size || 2), max_size: Number(e.caravan_max_size || 50), discount_bps: caravan ? Number(e.caravan_discount_bps || 0) : 0 }, buyer_limit: Number(e.caravan_max_per_buyer || 100), max_quantity: caravan ? Number(e.caravan_max_size || 50) : 1, can_checkout: true, payment_methods: paid ? ['FREE', 'PIX'] : ['FREE'], buyer_document_required: paid && splitMode, buyer_auth_required: true };
        });
    }
    async function createOrder(raw: any, access: CommerceAccess) {
        const org = raw.organization_id, id = raw.event_id;
        if (!commerceId(org) || !commerceId(id) || !commerceId(raw.lot_id))
            fail(400, 'INVALID_INPUT', 'Confira o evento e o lote.');
        const participants = validateParticipants(raw.participants), key = cleanText(raw.idempotency_key, 100, true);
        if (!/^[a-zA-Z0-9_.:-]{8,100}$/.test(key))
            fail(400, 'INVALID_IDEMPOTENCY_KEY', 'Chave de compra inválida.');
        if (typeof raw.offer_version !== 'string' || !/^[a-f0-9]{64}$/.test(raw.offer_version))
            fail(400, 'INVALID_OFFER', 'Atualize a oferta antes de comprar.');
        const buyer = { name: cleanText(raw.buyer?.name || access.buyer.name, 160, true), cpf: cleanText(raw.buyer?.cpf, 18).replace(/\D/g, ''), phone: cleanText(raw.buyer?.phone, 30) };
        if (buyer.cpf && buyer.cpf.length !== 11)
            fail(400, 'INVALID_CPF', 'Confira o CPF do pagador.');
        const caravan = raw.caravan ? { id: raw.caravan.id || null, name: cleanText(raw.caravan.name, 160, !raw.caravan.id), origin: cleanText(raw.caravan.origin, 160) } : null;
        if (caravan?.id && !commerceId(caravan.id))
            fail(400, 'INVALID_CARAVAN', 'Caravana inválida.');
        const invitation = raw.caravan_invite_token == null ? null : caravanInviteToken(raw.caravan_invite_token);
        if (raw.share_name_with_coordinator !== undefined && typeof raw.share_name_with_coordinator !== 'boolean')
            fail(400, 'INVALID_CARAVAN_CONSENT', 'Confira a autorização de compartilhamento do nome.');
        const shareName = raw.share_name_with_coordinator === true;
        if (invitation && (caravan || participants.length !== 1))
            fail(400, 'INVALID_CARAVAN_INDIVIDUAL_ORDER', 'A adesão individual exige um participante e não aceita compra centralizada.');
        if (invitation && participants[0].email && participants[0].email !== access.buyer.email)
            fail(400, 'CARAVAN_OWN_PARTICIPANT_REQUIRED', 'A adesão deve usar o seu e-mail verificado.');
        if (!invitation && shareName)
            fail(400, 'INVALID_CARAVAN_CONSENT', 'O compartilhamento se aplica à adesão por convite.');
        const intent = hashCommerce({ event_id: id, lot_id: raw.lot_id, offer_version: raw.offer_version, participants, buyer, caravan, ...(invitation ? { caravan_invitation_hash: hashCommerce(invitation), share_name_with_coordinator: shareName } : {}) });
        const existing = await d.read('SELECT id,request_hash FROM event_orders WHERE organization_id = ? AND buyer_subject = ? AND idempotency_key = ?', [org, access.buyer.subject, key]);
        if (existing.rows.length) {
            if (existing.rows[0].request_hash !== intent)
                fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta tentativa já possui outros dados.');
            return privateOrder(org, existing.rows[0].id, access);
        }
        // Receiver validation and all gateway operations happen outside database locks.
        const pre = await d.read(eventSelect, [org, id]);
        if (!pre.rows.length)
            fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
        const pf = await assertFeatures(org, pre.rows[0].campus_id);
        const lotPre = await d.read(`SELECT l.price FROM event_lots l INNER JOIN events e ON e.id COLLATE utf8mb4_unicode_ci=l.event_id AND e.organization_id COLLATE utf8mb4_unicode_ci=l.organization_id WHERE l.organization_id = ? AND e.organization_id = ? AND e.id = ? AND l.id = ?`, [org, org, id, raw.lot_id]);
        if (!lotPre.rows.length)
            fail(409, 'LOT_UNAVAILABLE', 'Lote indisponível.');
        let rec: EventReceiver | undefined, adapter: EventPaymentAdapter | undefined, policy: Awaited<ReturnType<typeof loadEventSettlementPolicy>> | undefined;
        if (moneyCents(lotPre.rows[0].price) > 0) {
            if (!pf.flags['events.paid_ticketing'])
                fail(409, 'PAID_TICKETING_DISABLED', 'As inscrições pagas estão indisponíveis.');
            const splitMode = !!pf.flags['events.split_payments'] || !!pf.flags['events.financial_bindings'];
            if (splitMode && (!pf.flags['events.split_payments'] || !pf.flags['events.financial_bindings'] || !pf.flags['events.payment_inbox'])) fail(503, 'EVENT_SPLIT_DISABLED', 'O recebimento com split está indisponível.');
            if (splitMode && !/^\d{11}$/.test(buyer.cpf)) fail(400, 'BUYER_CPF_REQUIRED', 'Informe o CPF do comprador para gerar o Pix.');
            rec = splitMode ? await d.split.prepareReceiver(org, pre.rows[0]) : await receiver(org);
            adapter = await d.adapter(rec);
            policy = await d.settlement.load(org);
        }
        const result = await tx(async (c) => {
            const e = await lockEvent(c, org, id), f = pf;
            if (e.campus_id !== pre.rows[0].campus_id)
                fail(409, 'EVENT_CHANGED', 'Atualize o evento.');
            const duplicate = await q(c, `SELECT * FROM event_orders WHERE organization_id = ? AND buyer_subject = ? AND idempotency_key = ? FOR UPDATE`, [org, access.buyer.subject, key]);
            if (duplicate.length) {
                if (duplicate[0].request_hash !== intent)
                    fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta tentativa já possui outros dados.');
                return { id: duplicate[0].id, created: false };
            }
            await eligible(org, e, access, f, c);
            const clock = await q(c, `SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') AS legacy_now`, []);
            const lots = await currentLots(c, org, e, f, clock[0].legacy_now);
            const lot = lots.find(l => l.id === raw.lot_id);
            if (!lot)
                fail(409, 'LOT_UNAVAILABLE', 'Lote indisponível.');
            if (lotOfferVersion(e, lot) !== raw.offer_version)
                fail(409, 'OFFER_CHANGED', 'As condições mudaram. Revise o resumo antes de confirmar.');
            const n = participants.length, limit = Number(e.caravan_max_per_buyer || 100), caravanEnabled = !!f.flags['events.caravan_sales'] && !!Number(e.caravan_enabled);
            if (n > 1 && !caravan)
                fail(409, 'CARAVAN_REQUIRED', 'Escolha a compra por caravana para inscrever mais de uma pessoa.');
            const individualGroup = invitation ? await lockIndividualCaravanJoin(c, org, e, access, invitation, f, d.now()) : null;
            if (caravan && (!caravanEnabled || n < Number(e.caravan_min_size || 2) || n > Number(e.caravan_max_size || 50)))
                fail(409, 'INVALID_CARAVAN_SIZE', 'Confira o mínimo e máximo de participantes da caravana.');
            const cumulative = await q(c, `SELECT COALESCE(SUM(o.quantity),0) AS count,COALESCE(SUM(CASE WHEN o.status IN ('PAYMENT_SETUP','AWAITING_PAYMENT','PAYMENT_RECONCILING') THEN 1 ELSE 0 END),0) AS pending_orders FROM event_orders o WHERE o.organization_id = ? AND o.event_id = ? AND o.buyer_subject = ? AND o.status NOT IN ('EXPIRED','CANCELLED','REFUNDED')`, [org, id, access.buyer.subject]);
            if (Number(cumulative[0].pending_orders) >= 3)
                fail(429, 'PENDING_ORDER_LIMIT', 'Você já possui compras aguardando confirmação neste evento.');
            if (n + Number(cumulative[0].count) > limit)
                fail(409, 'BUYER_LIMIT_EXCEEDED', 'O limite de ingressos por comprador foi atingido.');
            if (Number(lot.available_capacity) < n || await capacity(c, org, e) < n)
                fail(409, 'INSUFFICIENT_CAPACITY', 'Não há vagas suficientes para todos os participantes.');
            const amounts = allocateAmounts(moneyCents(lot.price), n, caravan ? Number(e.caravan_discount_bps || 0) : 0), total = amounts.reduce((a, b) => a + b, 0);
            if (total > 0 && (!adapter || !rec || !f.flags['events.paid_ticketing']))
                fail(503, 'EVENT_PAYMENT_UNAVAILABLE', 'Pagamento indisponível.');
            let caravanId: string | null = individualGroup?.caravan_id || null;
            if (caravan) {
                if (caravan.id) {
                    const cr = await q(c, `SELECT id,mode FROM event_caravans WHERE organization_id = ? AND id = ? AND event_id = ? AND owner_subject = ? AND status = 'ACTIVE' FOR UPDATE`, [org, caravan.id, id, access.buyer.subject]);
                    if (!cr.length)
                        fail(404, 'CARAVAN_NOT_FOUND', 'Caravana não encontrada.');
                    if (cr[0].mode && cr[0].mode !== 'CENTRAL')
                        fail(409, 'INVALID_CARAVAN_MODE', 'Esta caravana recebe pedidos individuais por convite.');
                    caravanId = cr[0].id;
                }
                else {
                    caravanId = randomUUID();
                    await q(c, `INSERT INTO event_caravans(id,organization_id,campus_id,event_id,owner_subject,name,origin) VALUES (?,?,?,?,?,?,?)`, [caravanId, org, e.campus_id, id, access.buyer.subject, caravan.name, caravan.origin || null]);
                }
            }
            await q(c, `INSERT INTO event_buyers(organization_id,subject,email,name) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE email=VALUES(email),name=VALUES(name)`, [org, access.buyer.subject, access.buyer.email, buyer.name]);
            const orderId = randomUUID(), ttl = total > 0 ? Number(rec!.reservation_minutes) : 15;
            if (!Number.isInteger(ttl) || ttl < 1 || ttl > 1440 || !Number.isInteger(Number(rec?.max_pix_validity_minutes || 1440)) || ttl > Number(rec?.max_pix_validity_minutes || 1440))
                fail(503, 'INVALID_RESERVATION_CONFIG', 'Recebimento indisponível.');
            const expires = dateSql(d.now() + ttl * 60000), status = total ? 'PAYMENT_SETUP' : 'PAID';
            const updated = await q(c, `UPDATE event_lots l INNER JOIN events e ON e.id COLLATE utf8mb4_unicode_ci=l.event_id AND e.organization_id COLLATE utf8mb4_unicode_ci=l.organization_id SET l.available_capacity=l.available_capacity-? WHERE l.organization_id = ? AND e.organization_id = ? AND e.id = ? AND l.id = ? AND l.available_capacity >= ?`, [n, org, org, id, lot.id, n]);
            if (updated.affectedRows !== 1)
                fail(409, 'INSUFFICIENT_CAPACITY', 'Vagas indisponíveis.');
            await q(c, `INSERT INTO event_orders(id,organization_id,campus_id,event_id,buyer_subject,buyer_email,buyer_name,buyer_cpf,buyer_phone,caravan_id,status,total_cents,quantity,request_hash,idempotency_key,offer_version,offer_snapshot,expires_at,receiver_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [orderId, org, e.campus_id, id, access.buyer.subject, access.buyer.email, buyer.name, buyer.cpf || null, buyer.phone || null, caravanId, status, total, n, intent, key, raw.offer_version, JSON.stringify({ schema_version: 1, event_id: e.id, title: e.title, start_date: e.event_start, end_date: e.end_date, location: e.location, lot_id: lot.id, lot_name: lot.name, category_id: lot.category_id || null, unit_price_cents: moneyCents(lot.price), discount_bps: caravan ? Number(e.caravan_discount_bps || 0) : 0, quantity: n, item_amounts: amounts, total_cents: total, caravan_min_size: Number(e.caravan_min_size || 2), caravan_max_size: Number(e.caravan_max_size || 50), caravan_mode: individualGroup ? 'INDIVIDUAL' : caravan ? 'CENTRAL' : null, share_name_with_coordinator: !!individualGroup && shareName, offer_version: raw.offer_version }), expires, total ? rec!.id : null]);
            const itemIds: string[] = [];
            for (let i = 0; i < n; i++) {
                const p = participants[i], itemId = randomUUID();
                itemIds.push(itemId);
                await q(c, `INSERT INTO event_order_items(id,organization_id,order_id,lot_id,attendee_name,attendee_email,attendee_cpf,attendee_phone,amount_cents,position_index,coordinator_name_visible,status,holder_subject,holder_legacy_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,'RESERVED',?,?)`, [itemId, org, orderId, lot.id, p.name, p.email || null, p.cpf || null, p.phone || null, amounts[i], i, individualGroup && shareName ? 1 : 0, access.buyer.subject, memberAllowed(access, e) ? access.buyer.legacyUserId || null : null]);
            }
            if (total > 0) {
                if (!policy)
                    fail(503, 'EVENT_SETTLEMENT_UNAVAILABLE', 'Política financeira indisponível.');
                const financialSnapshot = d.settlement.build(policy!, amounts);
                await d.settlement.persist(c, org, orderId, financialSnapshot, itemIds);
                if (rec?.ownership_type === 'TENANT_SPLIT') {
                    await d.split.persistOrder(c, rec, { id: orderId, event_id: id, campus_id: e.campus_id || null }, financialSnapshot);
                    await q(c, "UPDATE event_orders SET payment_flow='CHARGE_PIX' WHERE organization_id = ? AND id = ?", [org, orderId]);
                }
            }
            const o = await orderRows(c, org, orderId);
            if (!total) {
                await issue(c, o);
                await currentLots(c, org, e, f, clock[0].legacy_now);
            }
            await audit(c, org, access, 'EVENT_ORDER_CREATED', orderId, { event_id: id, quantity: n, total_cents: total, caravan_id: caravanId, caravan_mode: individualGroup ? 'INDIVIDUAL' : caravan ? 'CENTRAL' : null, share_name_with_coordinator: !!individualGroup && shareName, offer_version: raw.offer_version }, e.campus_id);
            return { id: orderId, created: true };
        });
        if (result.created && adapter) {
            const order = (await d.read('SELECT *,DATE_FORMAT(expires_at,\'%Y-%m-%d %H:%i:%s.%f\') AS expires_at FROM event_orders WHERE organization_id = ? AND id = ?', [org, result.id])).rows[0];
            if (Number(order.total_cents) > 0)
                try {
                    const payment = await adapter.createPix({ ...order, expires_at: iso(order.expires_at) });
                    if (!validPaymentForOrder(payment, order) || !payment.gateway_qr_id)
                        throw new EventPaymentFailure('PAYMENT_CORRELATION_FAILED', true);
                    await tx(async (c) => {
                        await lockEvent(c, org, id);
                        const current = await orderRows(c, org, result.id, true);
                        if (!OPEN_ORDERS.includes(current.status))
                            fail(409, 'ORDER_STATE_CHANGED', 'A compra precisa ser conciliada.');
                        await q(c, `UPDATE event_orders SET gateway_qr_id=?,payment_id=?,payment_status=?,payment_payload=?,status='AWAITING_PAYMENT' WHERE organization_id = ? AND id = ?`, [payment.gateway_qr_id, payment.id || null, payment.status, JSON.stringify({ pix_copy_paste: payment.pix_copy_paste, pix_qrcode_image: payment.pix_qrcode_image }), org, result.id]);
                        await audit(c, org, access, 'EVENT_PIX_CREATED', result.id, { gateway_qr_id: payment.gateway_qr_id });
                    });
                }
                catch (err) {
                    const known = err instanceof EventPaymentFailure && !err.uncertain;
                    await tx(async (c) => {
                        await lockEvent(c, org, id);
                        const o = await orderRows(c, org, result.id, true);
                        if (o.status !== 'PAYMENT_SETUP')
                            return;
                        await q(c, `UPDATE event_orders SET status=? WHERE organization_id = ? AND id = ?`, [known ? 'CANCELLED' : 'PAYMENT_RECONCILING', org, result.id]);
                        if (known)
                            for (const i of await items(c, org, result.id, true)) {
                                await releaseItem(c, org, i);
                                await q(c, `UPDATE event_order_items SET status='CANCELLED' WHERE organization_id = ? AND id = ?`, [org, i.id]);
                            }
                        await audit(c, org, access, 'EVENT_PAYMENT_SETUP_FAILED', result.id, { uncertain: !known });
                    });
                }
        }
        return privateOrder(org, result.id, access);
    }
    async function myOrders(org: string, access: CommerceAccess) {
        if (!commerceId(org))
            fail(400, 'INVALID_INPUT', 'Organização obrigatória.');
        return tx(async (c) => {
            const rows = await q(c, `SELECT DISTINCT o.id,o.created_at FROM event_orders o LEFT JOIN event_order_items i ON i.order_id=o.id AND i.organization_id=o.organization_id WHERE o.organization_id = ? AND (o.buyer_subject = ? OR i.holder_subject = ?) ORDER BY o.created_at DESC LIMIT 100`, [org, access.buyer.subject, access.buyer.subject]);
            const data = [];
            for (const row of rows)
                data.push(await display(c, await orderRows(c, org, row.id), access));
            return { data };
        });
    }
    async function staffOrders(org: string, eventId: string, user: AuthUser) {
        if (!commerceId(org) || !commerceId(eventId))
            fail(400, 'INVALID_INPUT', 'Organização e evento obrigatórios.');
        const before = await d.read(eventSelect, [org, eventId]);
        if (!before.rows.length)
            fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
        return tx(async (c) => {
            const rows = await q(c, eventSelect, [org, eventId]);
            if (!rows.length)
                fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.');
            const e = rows[0];
            if (!user.isSuperAdmin && (!['PASTOR', 'ADMIN', 'TREASURER', 'LEADER'].includes(user.role) || user.organizationId !== org || !!e.campus_id && !user.campusIds.includes('all') && !user.campusIds.includes(e.campus_id)))
                fail(403, 'STAFF_SCOPE_FORBIDDEN', 'Acesso não permitido a este evento.');
            if (e.campus_id !== before.rows[0].campus_id)
                fail(409, 'EVENT_CHANGED', 'Atualize o evento.');
            const restricted = !user.isSuperAdmin && !user.campusIds.includes('all');
            const orders = await q(c, `SELECT id FROM event_orders WHERE organization_id = ? AND event_id = ?${restricted ? ' AND campus_id IN (?)' : ''} ORDER BY created_at DESC LIMIT 100`, [org, eventId, ...(restricted ? [user.campusIds] : [])]);
            const data = [];
            for (const o of orders)
                data.push(await display(c, await orderRows(c, org, o.id), { buyer: { subject: user.userId, email: user.email, name: user.name }, member: user }, user));
            return { data, next_cursor: null };
        });
    }
    async function myCaravans(org: string, access: CommerceAccess) {
        if (!commerceId(org))
            fail(400, 'INVALID_INPUT', 'Organização obrigatória.');
        const rows = await d.read(`SELECT c.id,c.name,c.origin,c.mode,c.event_id,c.status,c.created_at,
   (SELECT COUNT(*) FROM event_order_items i INNER JOIN event_orders o ON o.id=i.order_id AND o.organization_id=i.organization_id WHERE o.organization_id = c.organization_id AND o.caravan_id=c.id AND i.status IN ('PAID','CANCEL_REQUESTED','REFUND_PROCESSING')) AS participants_count,
   (SELECT COUNT(*) FROM event_tickets t INNER JOIN event_order_items i ON i.ticket_id=t.id COLLATE utf8mb4_unicode_ci AND i.organization_id=t.organization_id COLLATE utf8mb4_unicode_ci INNER JOIN event_orders o ON o.id=i.order_id AND o.organization_id=i.organization_id WHERE o.organization_id = c.organization_id AND o.caravan_id=c.id AND t.status='USED') AS checked_in_count
   FROM event_caravans c WHERE c.organization_id = ? AND c.owner_subject = ? ORDER BY c.created_at DESC LIMIT 100`, [org, access.buyer.subject]);
        return { data: rows.rows };
    }
    async function cancelItem(org: string, orderId: string, itemId: string, access: CommerceAccess, approve = false) {
        if (!commerceId(org) || !commerceId(orderId) || !commerceId(itemId))
            fail(400, 'INVALID_INPUT', 'Dados de cancelamento inválidos.');
        const initial = (await d.read(`SELECT event_id,receiver_id FROM event_orders WHERE organization_id = ? AND id = ?`, [org, orderId])).rows[0];
        if (!initial)
            fail(404, 'ORDER_NOT_FOUND', 'Compra não encontrada.');
        const plan = await tx(async (c) => {
            const e = await lockEvent(c, org, initial.event_id), o = await orderRows(c, org, orderId, true), its = await items(c, org, orderId, true), item = its.find((i: any) => i.id === itemId);
            if (!item)
                fail(404, 'ITEM_NOT_FOUND', 'Ingresso não encontrado.');
            if (approve) {
                const u = access.member;
                if (!u || !FINANCIAL_ROLES.includes(u.role) || !memberAllowed(access, e))
                    fail(403, 'CANCEL_APPROVAL_FORBIDDEN', 'A aprovação exige permissão financeira na unidade.');
            }
            else if (o.buyer_subject !== access.buyer.subject)
                fail(404, 'ITEM_NOT_FOUND', 'Ingresso não encontrado.');
            if (item.status === 'REFUNDED' || item.status === 'CANCELLED')
                return { refund: false };
            if (item.ticket_status === 'USED')
                fail(409, 'TICKET_ALREADY_USED', 'Ingresso utilizado não pode ser cancelado por este fluxo.');
            if (OPEN_ORDERS.includes(o.status))
                fail(409, 'PENDING_PAYMENT_CANCELLATION', 'A cobrança pendente deve expirar por inteiro antes de alterar participantes.');
            if (!['PAID', 'CANCEL_REQUESTED', 'REFUND_PROCESSING'].includes(item.status))
                fail(409, 'INVALID_ITEM_STATE', 'O ingresso não permite cancelamento neste estado.');
            if (!approve) {
                if (item.status === 'PAID') {
                    await q(c, `UPDATE event_order_items SET status='CANCEL_REQUESTED',transfer_token_hash=NULL,transfer_email=NULL,transfer_expires_at=NULL WHERE organization_id = ? AND id = ?`, [org, item.id]);
                    await audit(c, org, access, 'EVENT_ITEM_CANCEL_REQUESTED', orderId, { item_id: item.id }, e.campus_id);
                }
                return { refund: false };
            }
            if (item.status === 'REFUND_PROCESSING')
                return { refund: false };
            if (item.status !== 'CANCEL_REQUESTED')
                fail(409, 'CANCEL_REQUEST_REQUIRED', 'Registre primeiro a solicitação de cancelamento.');
            if (o.payment_flow === 'CHARGE_PIX' && Number(item.amount_cents) > 0) fail(409, 'SPLIT_REFUND_REQUIRES_REVIEW', 'O estorno desta cobrança exige o fluxo financeiro de reversão. A solicitação foi preservada.');
            if (item.ticket_id)
                await q(c, `UPDATE event_tickets SET status='CANCELED' WHERE organization_id = ? AND id = ? AND status='PAID'`, [org, item.ticket_id]);
            const amount = Number(item.amount_cents), reference = 'fh-refund:' + item.id;
            if (amount === 0) {
                await q(c, `UPDATE event_order_items SET status='CANCELLED',transfer_token_hash=NULL WHERE organization_id = ? AND id = ?`, [org, item.id]);
                await releaseItem(c, org, item);
                const remaining = its.filter((i: any) => i.id !== item.id && !['CANCELLED', 'REFUNDED'].includes(i.status));
                if (!remaining.length)
                    await q(c, `UPDATE event_orders SET status='CANCELLED' WHERE organization_id = ? AND id = ?`, [org, orderId]);
            }
            else {
                if (!o.payment_id || !o.receiver_id)
                    fail(409, 'PAYMENT_REVIEW_REQUIRED', 'A cobrança precisa ser conciliada antes do estorno.');
                await q(c, `UPDATE event_order_items SET status='REFUND_PROCESSING',refund_reference=?,transfer_token_hash=NULL WHERE organization_id = ? AND id = ?`, [reference, org, item.id]);
            }
            await audit(c, org, access, 'EVENT_ITEM_CANCEL_APPROVED', orderId, { item_id: item.id, refund_cents: amount }, e.campus_id);
            return { refund: amount > 0, payment_id: o.payment_id, receiver_id: o.receiver_id, amount, reference };
        });
        if (plan.refund) {
            // Exactly one gateway attempt after durable claim. Unknown outcome stays REFUND_PROCESSING for reconciliation.
            try {
                const r = await receiver(org);
                if (r.id !== plan.receiver_id)
                    fail(503, 'RECEIVER_CHANGED', 'O recebedor original precisa ser conciliado.');
                const a = await d.adapter(r);
                await a.refund(plan.payment_id, plan.amount!, plan.reference!);
            }
            catch (err) {
                await tx(async (c) => {
                    await lockEvent(c, org, initial.event_id);
                    const uncertain = !(err instanceof EventPaymentFailure) || err.uncertain;
                    if (!uncertain) {
                        const row = (await items(c, org, orderId, true)).find((i: any) => i.id === itemId);
                        if (row?.status === 'REFUND_PROCESSING') {
                            await q(c, `UPDATE event_order_items SET status='CANCEL_REQUESTED' WHERE organization_id = ? AND id = ?`, [org, itemId]);
                            await q(c, `UPDATE event_tickets SET status='PAID' WHERE organization_id = ? AND id = ? AND status='CANCELED'`, [org, row.ticket_id]);
                        }
                    }
                    await audit(c, org, access, 'EVENT_REFUND_RECONCILIATION_REQUIRED', orderId, { item_id: itemId, uncertain });
                });
            }
        }
        if (approve)
            return tx(async (c) => display(c, await orderRows(c, org, orderId), access, access.member!));
        return privateOrder(org, orderId, access);
    }
    async function transferItem(org: string, orderId: string, itemId: string, email: string, access: CommerceAccess) {
        email = cleanText(email, 254, true).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === access.buyer.email)
            fail(400, 'INVALID_RECIPIENT', 'Informe outro e-mail válido para receber o ingresso.');
        if (!commerceId(org) || !commerceId(orderId) || !commerceId(itemId))
            fail(400, 'INVALID_INPUT', 'Confira o ingresso.');
        const initial = (await d.read(`SELECT event_id,campus_id FROM event_orders WHERE organization_id = ? AND id = ?`, [org, orderId])).rows[0];
        if (!initial)
            fail(404, 'ORDER_NOT_FOUND', 'Compra não encontrada.');
        // Existing entitlements are maintained even when new sales are disabled.
        return tx(async (c) => {
            const e = await lockEvent(c, org, initial.event_id);
            if (e.campus_id !== initial.campus_id)
                fail(409, 'EVENT_CHANGED', 'Atualize o evento.');
            const o = await orderRows(c, org, orderId, true), item = (await items(c, org, orderId, true)).find((i: any) => i.id === itemId);
            if (!item || item.holder_subject !== access.buyer.subject)
                fail(404, 'ITEM_NOT_FOUND', 'Ingresso não encontrado.');
            if (item.status !== 'PAID' || item.ticket_status !== 'PAID' || o.status !== 'PAID' || sqlInstant(e.event_start)! <= d.now())
                fail(409, 'TICKET_TRANSFER_UNAVAILABLE', 'Este ingresso não pode ser transferido.');
            const token = randomBytes(32).toString('base64url'), expires = dateSql(d.now() + 24 * 3600000);
            await q(c, `UPDATE event_order_items SET transfer_token_hash=?,transfer_email=?,transfer_expires_at=? WHERE organization_id = ? AND id = ?`, [hashCommerce(token), email, expires, org, itemId]);
            await audit(c, org, access, 'EVENT_TICKET_TRANSFER_CREATED', orderId, { item_id: itemId }, e.campus_id);
            return { claim_token: token, expires_at: iso(expires) };
        });
    }
    async function acceptTransfer(org: string, token: string, access: CommerceAccess) {
        if (!commerceId(org) || typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token))
            fail(400, 'INVALID_TRANSFER', 'Convite inválido.');
        const hint = (await d.read(`SELECT o.event_id,o.campus_id,i.order_id,i.id FROM event_order_items i INNER JOIN event_orders o ON o.id=i.order_id AND o.organization_id=i.organization_id WHERE i.organization_id = ? AND i.transfer_token_hash = ?`, [org, hashCommerce(token)])).rows[0];
        if (!hint)
            fail(404, 'TRANSFER_NOT_FOUND', 'Convite indisponível.');
        // A claim transfers an existing entitlement; it does not create a new sale.
        return tx(async (c) => {
            const e = await lockEvent(c, org, hint.event_id);
            if (e.campus_id !== hint.campus_id)
                fail(409, 'EVENT_CHANGED', 'Atualize o evento.');
            const o = await orderRows(c, org, hint.order_id, true), item = (await items(c, org, o.id, true)).find((i: any) => i.id === hint.id);
            if (!item || o.status !== 'PAID' || item.transfer_token_hash !== hashCommerce(token) || item.transfer_email !== access.buyer.email || sqlInstant(item.transfer_expires_at)! <= d.now() || item.status !== 'PAID' || item.ticket_status !== 'PAID' || sqlInstant(e.event_start)! <= d.now())
                fail(409, 'TRANSFER_UNAVAILABLE', 'Convite expirado ou destinado a outro e-mail.');
            if (o.caravan_id && o.caravan_mode === 'INDIVIDUAL') {
                const duplicate = await q(c, `SELECT COUNT(*) AS count FROM event_order_items i INNER JOIN event_orders own_order ON own_order.id=i.order_id AND own_order.organization_id=i.organization_id WHERE i.organization_id = ? AND own_order.organization_id = ? AND own_order.caravan_id = ? AND i.holder_subject = ? AND i.id != ? AND i.capacity_released=0 AND i.status NOT IN ('EXPIRED','CANCELLED','REFUNDED')`, [org, org, o.caravan_id, access.buyer.subject, item.id]);
                if (Number(duplicate[0]?.count) > 0)
                    fail(409, 'CARAVAN_ALREADY_JOINED', 'Você já possui uma inscrição ativa nesta caravana.');
            }
            const memberId = memberAllowed(access, e) ? access.buyer.legacyUserId || null : null;
            const updated = await q(c, `UPDATE event_tickets SET status='CANCELED' WHERE organization_id = ? AND id = ? AND status='PAID'`, [org, item.ticket_id]);
            if (updated.affectedRows !== 1)
                fail(409, 'TRANSFER_UNAVAILABLE', 'O ingresso não está disponível.');
            const newTicket = randomUUID();
            await q(c, `INSERT INTO event_tickets(id,event_id,lot_id,user_id,organization_id,status,qrcode_token,short_code,price_paid,attendee_name,attendee_email,attendee_cpf,attendee_whatsapp) VALUES (?,?,?,?,?,'PAID',?,?,?,?,?,?,?)`, [newTicket, o.event_id, item.lot_id, memberId || access.buyer.subject, org, 'TICKET-' + randomUUID(), 'FH-' + randomBytes(8).toString('hex').toUpperCase(), Number(item.amount_cents) / 100, access.buyer.name, access.buyer.email, null, null]);
            await q(c, `UPDATE event_order_items SET holder_subject=?,holder_legacy_id=?,attendee_name=?,attendee_email=?,ticket_id=?,attendee_cpf=NULL,attendee_phone=NULL,credential_version=credential_version+1,coordinator_name_visible=0,transfer_token_hash=NULL,transfer_email=NULL,transfer_expires_at=NULL WHERE organization_id = ? AND id = ?`, [access.buyer.subject, memberId, access.buyer.name, access.buyer.email, newTicket, org, item.id]);
            await q(c, `INSERT INTO event_buyers(organization_id,subject,email,name) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE email=VALUES(email),name=VALUES(name)`, [org, access.buyer.subject, access.buyer.email, access.buyer.name]);
            await audit(c, org, access, 'EVENT_TICKET_TRANSFER_ACCEPTED', o.id, { item_id: item.id, event_id: o.event_id, replaced_ticket_id: item.ticket_id, new_ticket_id: newTicket, credential_version: Number(item.credential_version) + 1 }, e.campus_id);
            return display(c, o, access);
        });
    }
    async function applyPayment(org: string, orderId: string, payment: EventPayment, notification?: {
        receiverId: string;
        eventId: string;
        type: string;
        hash: string;
    }, signal?: AbortSignal) {
        signal?.throwIfAborted();
        const hint = (await d.read(`SELECT event_id FROM event_orders WHERE organization_id = ? AND id = ?`, [org, orderId])).rows[0];
        if (!hint)
            fail(404, 'ORDER_NOT_FOUND', 'Compra não encontrada.');
        const before = await d.read(eventSelect, [org, hint.event_id]);
        const features = await d.features(org, before.rows[0]?.campus_id);
        return tx(async (c) => {
            const e = await lockEvent(c, org, hint.event_id), o = await orderRows(c, org, orderId, true);
            signal?.throwIfAborted();
            if (e.campus_id !== before.rows[0]?.campus_id)
                fail(409, 'EVENT_CHANGED', 'A unidade do evento precisa ser conciliada.');
            if (notification) {
                const existing = await q(c, `SELECT payload_hash FROM event_payment_events WHERE organization_id = ? AND receiver_id = ? AND provider_event_id = ? FOR UPDATE`, [org, notification.receiverId, notification.eventId]);
                if (existing.length) {
                    if (existing[0].payload_hash !== notification.hash)
                        fail(409, 'WEBHOOK_EVENT_CONFLICT', 'Notificação divergente.');
                    return { duplicate: true };
                }
            }
            if (!validPaymentForOrder(payment, o) || o.receiver_id !== (notification?.receiverId || o.receiver_id))
                fail(409, 'PAYMENT_CORRELATION_FAILED', 'Pagamento não corresponde à compra.');
            const stale = o.payment_status === 'REFUNDED' && payment.status !== 'REFUNDED'
                || o.payment_status === 'RECEIVED' && ['PENDING', 'OVERDUE', 'CONFIRMED', 'DELETED', 'AWAITING_PAYMENT'].includes(payment.status)
                || ['REFUND_REQUESTED', 'REFUND_IN_PROGRESS'].includes(o.payment_status) && ['PENDING', 'OVERDUE', 'CONFIRMED', 'DELETED', 'AWAITING_PAYMENT', 'RECEIVED'].includes(payment.status)
                || o.payment_status === 'REFUND_IN_PROGRESS' && payment.status === 'REFUND_REQUESTED';
            if (stale) {
                if (notification) await q(c, `INSERT INTO event_payment_events(id,organization_id,receiver_id,provider_event_id,payment_id,payload_hash,event_type,status) VALUES (?,?,?,?,?,?,?,'PROCESSED')`, [randomUUID(), org, notification.receiverId, notification.eventId, payment.id, notification.hash, notification.type]);
                return { processed: true, stale: true };
            }
            await q(c, `UPDATE event_orders SET payment_id=?,gateway_qr_id=COALESCE(gateway_qr_id,?),payment_status=? WHERE organization_id = ? AND id = ?`, [payment.id, payment.gateway_qr_id, payment.status, org, orderId]);
            const its = await items(c, org, orderId, true);
            if (payment.kind === 'CHARGE_PIX') {
                await recordAuthoritativeEventSplits(c, { organization_id: org, environment: eventEnvironment() as any, receiver_id: o.receiver_id, issuer_account_id: String((await q(c, 'SELECT issuer_account_id FROM event_order_financials WHERE organization_id = ? AND environment = ? AND order_id = ?', [org, eventEnvironment(), orderId]))[0]?.issuer_account_id || '') }, { id: orderId, campus_id: o.campus_id || null }, { id: payment.id, splits: payment.splits || [], escrow_held: payment.escrow_held }, new Date(d.now()), d.audit);
                await q(c, 'UPDATE event_order_financials SET payment_id=?,gateway_cost_cents=COALESCE(?,gateway_cost_cents),financial_status=?,updated_at=UTC_TIMESTAMP(3) WHERE organization_id = ? AND environment = ? AND order_id = ?', [payment.id, payment.gateway_cost_cents ?? null, payment.status === 'REFUNDED' ? 'REFUNDED' : payment.deleted && ['PENDING', 'OVERDUE', 'DELETED'].includes(payment.status) ? 'CANCELLED' : payment.financial_review ? 'REVIEW' : payment.escrow_held ? 'HELD' : ['REFUND_REQUESTED', 'REFUND_IN_PROGRESS'].includes(payment.status) ? 'REFUND_PENDING' : isSettledEventPayment(payment.status) ? 'RECEIVED' : 'PENDING', org, eventEnvironment(), orderId]);
                if (OPEN_ORDERS.includes(o.status) && !payment.deleted && payment.status === 'PENDING' && payment.pix_copy_paste && sqlInstant(o.expires_at)! > d.now()) {
                    await q(c, "UPDATE event_orders SET status='AWAITING_PAYMENT',payment_payload=? WHERE organization_id = ? AND id = ?", [JSON.stringify({ pix_copy_paste: payment.pix_copy_paste, pix_qrcode_image: payment.pix_qrcode_image }), org, orderId]);
                }
            }
            if (payment.kind === 'CHARGE_PIX' && payment.deleted && ['PENDING', 'OVERDUE', 'DELETED'].includes(payment.status) && OPEN_ORDERS.includes(o.status) && its.every((item: any) => !item.ticket_id)) {
                for (const item of its) {
                    await releaseItem(c, org, item);
                    await q(c, "UPDATE event_order_items SET status='EXPIRED',transfer_token_hash=NULL WHERE organization_id = ? AND id = ? AND status='RESERVED'", [org, item.id]);
                }
                await d.settlement.cancel?.(c, org, orderId);
                await q(c, "UPDATE event_orders SET status='EXPIRED',payment_payload=NULL WHERE organization_id = ? AND id = ?", [org, orderId]);
                await audit(c, org, null, 'EVENT_CHARGE_CLOSED_UNPAID', orderId, { payment_id: payment.id }, o.campus_id || null);
            }
            if (isSettledEventPayment(payment.status) || payment.status === 'REFUNDED')
                await d.settlement.confirm(c, org, orderId, payment.id, payment.gateway_cost_cents);
            if (isSettledEventPayment(payment.status) && OPEN_ORDERS.includes(o.status)) {
                const issued = Number(payment.refunded_cents || 0) === 0 && await issue(c, o);
                if (!issued)
                    await d.settlement.hold(c, org, orderId);
                await q(c, `UPDATE event_orders SET status=?,payment_payload=NULL WHERE organization_id = ? AND id = ?`, [issued ? 'PAID' : 'PAID_NEEDS_REVIEW', org, orderId]);
                await audit(c, org, null, issued ? 'EVENT_ORDER_PAID' : 'EVENT_PAYMENT_CAPACITY_REVIEW', orderId, { payment_id: payment.id, total_cents: payment.amount_cents }, o.campus_id || null);
            }
            else if (isSettledEventPayment(payment.status) && ['EXPIRED', 'CANCELLED'].includes(o.status)) {
                // Never take stock from another buyer after a late or previously released payment.
                await d.settlement.hold(c, org, orderId);
                await q(c, `UPDATE event_orders SET status='PAID_NEEDS_REVIEW',payment_payload=NULL WHERE organization_id = ? AND id = ?`, [org, orderId]);
                await audit(c, org, null, 'EVENT_PAYMENT_CAPACITY_REVIEW', orderId, { payment_id: payment.id }, o.campus_id || null);
            }
            if (payment.financial_review && (isSettledEventPayment(payment.status) || payment.status === 'REFUNDED')) await d.settlement.hold(c, org, orderId);
            if (isSettledEventPayment(payment.status)) {
                const clock = await q(c, `SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') AS legacy_now`, []);
                await currentLots(c, org, e, features, clock[0].legacy_now);
            }
            let completed = 0;
            for (const item of its) {
                const matched = (payment.refunds || []).find(r => r.status === 'DONE' && r.reference === item.refund_reference && r.cents === Number(item.amount_cents));
                if (item.status === 'REFUND_PROCESSING' && matched) {
                    await d.settlement.refund(c, org, orderId, item.id);
                    await releaseItem(c, org, item);
                    await q(c, `UPDATE event_order_items SET status='REFUNDED' WHERE organization_id = ? AND id = ? AND status='REFUND_PROCESSING'`, [org, item.id]);
                    completed++;
                    await audit(c, org, null, 'EVENT_ITEM_REFUNDED', orderId, { item_id: item.id, amount_cents: Number(item.amount_cents) }, o.campus_id || null);
                }
            }
            const verifiedRefunded = Number(payment.refunded_cents || 0);
            const linkedRefunded = its.reduce((total: number, item: any) => total + ((payment.refunds || []).some(r => r.status === 'DONE' && r.reference === item.refund_reference && r.cents === Number(item.amount_cents)) ? Number(item.amount_cents) : 0), 0);
            if (payment.status !== 'REFUNDED' && (verifiedRefunded > linkedRefunded || verifiedRefunded < Number(o.refund_cents || 0))) {
                await d.settlement.hold(c, org, orderId);
                await q(c, `UPDATE event_orders SET status='PAID_NEEDS_REVIEW',refund_cents=? WHERE organization_id = ? AND id = ?`, [verifiedRefunded, org, orderId]);
                await audit(c, org, null, 'EVENT_REFUND_ALLOCATION_REVIEW', orderId, { payment_id: payment.id, verified_refunded_cents: verifiedRefunded, linked_refunded_cents: linkedRefunded }, o.campus_id || null);
            }
            if (Number(payment.refunded_cents || 0) > Number(o.total_cents))
                fail(409, 'REFUND_MISMATCH', 'Estorno exige revisão.');
            if (payment.status === 'REFUNDED') {
                // Full refund performed at the receiver revokes all remaining credentials as well.
                for (const item of its) {
                    if (item.ticket_id)
                        await q(c, `UPDATE event_tickets SET status='CANCELED' WHERE organization_id = ? AND id = ? AND status='PAID'`, [org, item.ticket_id]);
                    await d.settlement.refund(c, org, orderId, item.id);
                    if (item.ticket_status === 'USED')
                        continue;
                    await releaseItem(c, org, item);
                    await q(c, `UPDATE event_order_items SET status='REFUNDED',transfer_token_hash=NULL WHERE organization_id = ? AND id = ?`, [org, item.id]);
                }
                await q(c, `UPDATE event_orders SET status='REFUNDED',refund_cents=? WHERE organization_id = ? AND id = ?`, [Number(o.total_cents), org, orderId]);
                await audit(c, org, null, 'EVENT_ORDER_REFUNDED', orderId, { payment_id: payment.id }, o.campus_id || null);
            }
            else if (completed)
                await q(c, `UPDATE event_orders SET refund_cents=? WHERE organization_id = ? AND id = ?`, [Number(payment.refunded_cents || 0), org, orderId]);
            if (notification)
                await q(c, `INSERT INTO event_payment_events(id,organization_id,receiver_id,provider_event_id,payment_id,payload_hash,event_type,status) VALUES (?,?,?,?,?,?,?,'PROCESSED')`, [randomUUID(), org, notification.receiverId, notification.eventId, payment.id, notification.hash, notification.type]);
            return { processed: true };
        }, signal);
    }
    async function webhook(receiverId: string, token: string, body: any) {
        if (!commerceId(receiverId))
            fail(404, 'RECEIVER_NOT_FOUND', 'Recebedor indisponível.');
        const rs = await d.read(`SELECT * FROM event_payment_receivers WHERE organization_id = ? AND id = ? AND enabled = 1`, ['global', receiverId]);
        if (rs.rows.length !== 1)
            fail(404, 'RECEIVER_NOT_FOUND', 'Recebedor indisponível.');
        const a = await d.adapter(rs.rows[0]);
        if (!a.verifyWebhook(token))
            fail(401, 'INVALID_WEBHOOK_TOKEN', 'Notificação não autorizada.');
        const ignored = () => ({ ignored: true });
        if (!body || typeof body.id !== 'string' || body.id.length > 100 || typeof body.event !== 'string' || body.event.length > 64 || typeof body.payment?.id !== 'string' || body.payment.id.length > 100)
            return ignored();
        if (body.account?.id && body.account.id !== rs.rows[0].account_id)
            return ignored();
        // A body reference is merely a lookup candidate. Only an authoritative gateway GET can settle it.
        const candidate = typeof body.payment.externalReference === 'string' && body.payment.externalReference.match(/^faithhub:event:([a-zA-Z0-9_-]{1,64}):([a-zA-Z0-9_-]{1,64})$/);
        if (!candidate)
            return ignored();
        const org = candidate[1], orderId = candidate[2];
        const rows = await d.read(`SELECT * FROM event_orders WHERE organization_id = ? AND id = ? AND receiver_id = ?`, [org, orderId, receiverId]);
        if (rows.rows.length !== 1)
            return ignored();
        const order = rows.rows[0];
        if (order.gateway_qr_id && body.payment.pixQrCodeId !== order.gateway_qr_id)
            return ignored();
        // Fetch current state: stale/reordered/forged payload fields never determine settlement.
        const payment = await a.inspect(body.payment.id);
        if (!validPaymentForOrder(payment, order) || !payment.gateway_qr_id)
            return ignored();
        return applyPayment(org, orderId, payment, { receiverId, eventId: body.id, type: body.event, hash: hashCommerce(body) });
    }
    async function reconcileOrder(org: string, orderId: string) {
        const rows = await d.read(`SELECT *,DATE_FORMAT(expires_at,'%Y-%m-%d %H:%i:%s.%f') AS expires_at FROM event_orders WHERE organization_id = ? AND id = ?`, [org, orderId]);
        if (!rows.rows.length)
            return { status: 'NOT_FOUND' };
        const o = rows.rows[0];
        if (!o.receiver_id)
            return { status: o.status };
        const storedReceiver = await orderReceiver(org, o);
        if (!storedReceiver) return { status: 'RECEIVER_REVIEW_REQUIRED' };
        const a = await d.adapter(storedReceiver);
        let payment: EventPayment | null;
        try {
            payment = o.payment_id ? await a.inspect(o.payment_id) : await a.findOrder(o);
        }
        catch {
            return { status: 'RECONCILIATION_REQUIRED' };
        }
        if (payment && (payment.kind !== 'CHARGE_PIX' || !payment.deleted && (!OPEN_ORDERS.includes(o.status) || sqlInstant(o.expires_at)! > d.now()) || isSettledEventPayment(payment.status) || payment.status === 'REFUNDED')) {
            await applyPayment(org, orderId, payment);
            return { status: payment.status };
        }
        if (!OPEN_ORDERS.includes(o.status) || sqlInstant(o.expires_at)! > d.now())
            return { status: o.status };
        // A create timeout has no recoverable QR identifier. Retain the reservation for operator reconciliation.
        const cancellable = o.gateway_qr_id || (payment?.kind === 'CHARGE_PIX' ? payment.gateway_qr_id : null);
        if (!cancellable)
            return { status: 'UNKNOWN_QR_REVIEW_REQUIRED' };
        if (payment?.kind === 'CHARGE_PIX') await applyPayment(org, orderId, payment);
        try {
            await a.cancel(cancellable);
            payment = await a.findOrder(o);
        }
        catch {
            return { status: 'RECONCILIATION_REQUIRED' };
        }
        if (payment && !payment.deleted) {
            await applyPayment(org, orderId, payment);
            return { status: payment.status };
        }
        await tx(async (c) => {
            await lockEvent(c, org, o.event_id);
            const current = await orderRows(c, org, orderId, true);
            if (!OPEN_ORDERS.includes(current.status) || current.payment_id && current.payment_flow !== 'CHARGE_PIX')
                return;
            for (const item of await items(c, org, orderId, true)) {
                await releaseItem(c, org, item);
                await q(c, `UPDATE event_order_items SET status='EXPIRED',transfer_token_hash=NULL WHERE organization_id = ? AND id = ? AND status='RESERVED'`, [org, item.id]);
            }
            await d.settlement.cancel?.(c, org, orderId);
            await q(c, `UPDATE event_orders SET status='EXPIRED',payment_payload=NULL WHERE organization_id = ? AND id = ?`, [org, orderId]);
            await audit(c, org, null, 'EVENT_ORDER_EXPIRED', orderId, { gateway_qr_id: o.gateway_qr_id });
        });
        return { status: 'EXPIRED' };
    }
    async function reconcileOrganization(org: string) {
        if (!commerceId(org))
            fail(400, 'INVALID_ORGANIZATION', 'Organização inválida.');
        const rows = await d.read(`SELECT id FROM event_orders WHERE organization_id = ? AND receiver_id IS NOT NULL AND (status IN ('PAYMENT_RECONCILING','PAYMENT_SETUP') OR (status='AWAITING_PAYMENT' AND expires_at <= UTC_TIMESTAMP(3)) OR EXISTS(SELECT 1 FROM event_order_items i WHERE i.organization_id = ? AND i.order_id=event_orders.id AND i.status='REFUND_PROCESSING')) ORDER BY updated_at,id LIMIT 50`, [org, org]);
        const results = [];
        const started = Date.now();
        for (const row of rows.rows) {
            // Rotate failures too: unresolved charges must not starve later expirations.
            // Bound each batch below the reviewed worker's 120 second timeout.
            if (Date.now() - started >= 60000)
                break;
            await d.read('UPDATE event_orders SET updated_at=UTC_TIMESTAMP(3) WHERE organization_id = ? AND id = ?', [org, row.id]);
            try {
                results.push({ id: row.id, ...await reconcileOrder(org, row.id) });
            }
            catch {
                results.push({ id: row.id, status: 'RECONCILIATION_REQUIRED' });
            }
        }
        return { results };
    }
    return { applyAuthoritativePayment: applyPayment, offers, createOrder, getOrder: privateOrder, myOrders, staffOrders, myCaravans, cancelItem, transferItem, acceptTransfer, webhook, reconcileOrder, reconcileOrganization };
}
export const eventCommerce = createEventCommerceService();
/** Compatibility bridge for authenticated clients with the previous single free-ticket contract. */
export async function legacySingleCheckout(event: any) {
    const { requireAuth, enforceTenant } = await import('./authMiddleware');
    const { getVerifiedClaims } = await import('./tokenVerifier');
    const { apiResponse } = await import('../db');
    const { checkRateLimit } = await import('./rateLimiter');
    try {
        const auth = await requireAuth(event);
        if ('errorResponse' in auth)
            return auth.errorResponse;
        const rate = await checkRateLimit(event, { maxRequests: 20, windowSeconds: 60, identifierPrefix: 'event_legacy_checkout' });
        if (!rate.allowed)
            return rate.errorResponse!;
        let raw: any;
        try {
            raw = JSON.parse(event.body || '{}');
        }
        catch {
            return apiResponse(400, { error: 'INVALID_JSON' });
        }
        const tenant = enforceTenant(auth.user, raw.organization_id);
        if (!tenant.allowed)
            return tenant.errorResponse!;
        const claims = await getVerifiedClaims(event);
        if (!claims?.sub || !(claims.email_verified === true || claims.email_verified === 'true') || typeof claims.email !== 'string')
            return apiResponse(403, { error: 'VERIFIED_EMAIL_REQUIRED' });
        const org = tenant.effectiveOrgId, access: CommerceAccess = { buyer: { subject: String(claims.sub), email: claims.email.toLowerCase(), name: auth.user.name, legacyUserId: auth.user.userId }, member: auth.user, request: event };
        const snapshot = await eventCommerce.offers(org, raw.event_id, access), lot = snapshot.offers.find((o: any) => !raw.lot_id || o.lot_id === raw.lot_id);
        if (!lot)
            return apiResponse(409, { error: 'LOT_UNAVAILABLE', message: 'Lote indisponível.' });
        if (lot.price_cents > 0)
            return apiResponse(409, { error: 'CLIENT_UPGRADE_REQUIRED', message: 'Atualize ou recarregue a página de eventos para comprar com Pix.' });
        const requestKey = event.headers?.['idempotency-key'] || event.requestContext?.requestId || randomUUID();
        const order = await eventCommerce.createOrder({ organization_id: org, event_id: raw.event_id, lot_id: lot.lot_id, offer_version: lot.offer_version, idempotency_key: 'legacy:' + hashCommerce(requestKey), participants: [{ name: raw.attendee_name || auth.user.name, email: raw.attendee_email || auth.user.email, cpf: raw.attendee_cpf, phone: raw.attendee_whatsapp }] }, access);
        const item = order.items[0];
        return apiResponse(201, { ticket_id: item.ticket?.id, qrcode_token: item.ticket?.qrcode_token, qr_code_data: item.ticket?.qrcode_token, short_code: item.ticket?.short_code, status: item.ticket?.status, price_paid: 0, order_id: order.id });
    }
    catch (err) {
        if (err instanceof Error && 'status' in err)
            return apiResponse((err as any).status, { error: (err as any).code, message: err.message });
        return apiResponse(503, { error: 'EVENT_COMMERCE_UNAVAILABLE' });
    }
}
