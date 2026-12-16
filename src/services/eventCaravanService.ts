import { randomBytes, randomUUID } from 'node:crypto';
import { getConnection, query } from '../db';
import { cleanText, commerceId, fail, hashCommerce, sqlInstant } from '../config/eventCommerce';
import { logSecurityEvent } from './auditLogService';
import { eventEnvironment, resolveEventFeatures } from './eventFeatureService';
import type { CommerceAccess } from './eventCommerceService';
type Features = {
    flags: Record<string, boolean>;
};
interface CaravanDependencies {
    connection: () => Promise<any>;
    read: (sql: string, params: any[]) => Promise<{
        rows: any[];
    }>;
    features: typeof resolveEventFeatures;
    now: () => number;
    audit: typeof logSecurityEvent;
}
const defaults: CaravanDependencies = { connection: getConnection, read: query, features: resolveEventFeatures, now: Date.now, audit: logSecurityEvent };
const dateSql = (n: number) => new Date(n).toISOString().slice(0, 23).replace('T', ' ');
const invitationOrigin = () => { try {
    const url = new URL(process.env.EVENT_PUBLIC_ORIGIN || 'https://faithhubs.com');
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
        throw Error();
    return url.origin;
}
catch {
    return fail(503, 'EVENT_PUBLIC_ORIGIN_INVALID', 'O endereço público dos eventos precisa ser configurado.');
} };
const toIso = (v: unknown) => new Date(sqlInstant(v)!).toISOString();
const run = async (c: any, sql: string, p: any[]) => { const [r] = await c.query(sql, p); return r as any; };
export const individualCaravanEnabled = (features: Features, event: any) => !!features.flags['events.module_enabled'] && !!features.flags['events.commerce_v2'] && !!features.flags['events.caravan_sales'] && !!features.flags['events.caravan_individual_signup'] && !!Number(event.caravan_enabled);
export function caravanInviteToken(raw: unknown): string {
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw))
        return fail(404, 'CARAVAN_INVITE_UNAVAILABLE', 'Convite de caravana indisponível.');
    return raw;
}
const invitationSelect = `SELECT v.id AS invitation_id,v.caravan_id,v.event_id,DATE_FORMAT(v.expires_at,'%Y-%m-%d %H:%i:%s.%f') AS invitation_expires_at,v.revoked_at,c.name,c.origin,c.mode,c.status AS caravan_status,c.owner_subject
 FROM event_caravan_invitations v INNER JOIN event_caravans c ON c.organization_id=v.organization_id AND c.id=v.caravan_id AND c.event_id=v.event_id
 WHERE v.organization_id = ? AND c.organization_id = ? AND v.event_id = ? AND v.token_hash = ?`;
function validInvitation(row: any, now: number) { return !!row && row.mode === 'INDIVIDUAL' && row.caravan_status === 'ACTIVE' && !row.revoked_at && (sqlInstant(row.invitation_expires_at) ?? 0) > now; }
async function requireInvitationPage(c: any, org: string, event: any, features: Features) {
    if (!features.flags['events.public_pages'] || !features.flags['events.public_checkout'])
        fail(404, 'CARAVAN_INVITE_UNAVAILABLE', 'Convite de caravana indisponível.');
    const pages = await run(c, `SELECT event_id FROM event_pages WHERE organization_id = ? AND environment = ? AND event_id = ? AND published_json IS NOT NULL AND published_revision IS NOT NULL`, [org, eventEnvironment(), event.id]);
    if (!pages.length)
        fail(404, 'CARAVAN_INVITE_UNAVAILABLE', 'Convite de caravana indisponível.');
}
/** Caller holds the shared event row lock. The token associates one own order; it grants no read authority. */
export async function lockIndividualCaravanJoin(c: any, org: string, event: any, access: CommerceAccess, token: string, features: Features, now: number) {
    if (!individualCaravanEnabled(features, event))
        fail(409, 'CARAVAN_INDIVIDUAL_DISABLED', 'A adesão individual a caravanas está indisponível.');
    await requireInvitationPage(c, org, event, features);
    const rows = await run(c, invitationSelect + ' FOR UPDATE', [org, org, event.id, hashCommerce(caravanInviteToken(token))]);
    const invitation = rows[0];
    if (!validInvitation(invitation, now))
        fail(404, 'CARAVAN_INVITE_UNAVAILABLE', 'Convite de caravana indisponível.');
    const count = await run(c, `SELECT COUNT(*) AS active_count,COALESCE(SUM(CASE WHEN i.holder_subject = ? THEN 1 ELSE 0 END),0) AS own_count
   FROM event_order_items i INNER JOIN event_orders o ON o.id=i.order_id AND o.organization_id=i.organization_id
   WHERE i.organization_id = ? AND o.organization_id = ? AND o.event_id = ? AND o.caravan_id = ? AND i.capacity_released=0 AND i.status NOT IN ('EXPIRED','CANCELLED','REFUNDED')`, [access.buyer.subject, org, org, event.id, invitation.caravan_id]);
    if (Number(count[0]?.own_count) > 0)
        fail(409, 'CARAVAN_ALREADY_JOINED', 'Você já possui uma inscrição ativa nesta caravana.');
    const maximum = Number(event.caravan_max_size || 50);
    if (!Number.isInteger(maximum) || maximum < 1 || Number(count[0]?.active_count) >= maximum)
        fail(409, 'CARAVAN_FULL', 'A caravana atingiu o limite de participantes.');
    return invitation;
}
export function createEventCaravanService(overrides: Partial<CaravanDependencies> = {}) {
    const d = { ...defaults, ...overrides };
    const tx = async <T>(fn: (c: any) => Promise<T>): Promise<T> => { const c = await d.connection(); try {
        await c.beginTransaction();
        const r = await fn(c);
        await c.commit();
        return r;
    }
    catch (e) {
        await c.rollback();
        throw e;
    }
    finally {
        c.release();
    } };
    const audit = async (c: any, org: string, access: CommerceAccess, action: string, id: string, details: any, campus?: string) => d.audit({ organizationId: org, campusId: campus, user: access.member || null, action, resource: 'event_caravans', resourceId: id, details: { ...details, buyer_subject: access.buyer.subject }, event: access.request, strict: true, executor: (sql, p) => c.query(sql, p) });
    const eventSql = `SELECT e.*,DATE_FORMAT(e.start_date,'%Y-%m-%d %H:%i:%s') AS event_start FROM events e WHERE e.organization_id = ? AND e.id = ?`;
    const eventBefore = async (org: string, id: string) => { if (!commerceId(org) || !commerceId(id))
        fail(400, 'INVALID_INPUT', 'Organização e evento obrigatórios.'); const { rows } = await d.read(eventSql, [org, id]); if (!rows.length)
        fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.'); return rows[0]; };
    const eventLocked = async (c: any, org: string, id: string, before: any) => { const rows = await run(c, eventSql + ' FOR UPDATE', [org, id]); if (!rows.length)
        fail(404, 'EVENT_NOT_FOUND', 'Evento não encontrado.'); if (rows[0].campus_id !== before.campus_id)
        fail(409, 'EVENT_CHANGED', 'Atualize o evento.'); return rows[0]; };
    const eligible = async (c: any, org: string, e: any, access: CommerceAccess | undefined, f: Features) => {
        if (!individualCaravanEnabled(f, e))
            fail(409, 'CARAVAN_INDIVIDUAL_DISABLED', 'A adesão individual a caravanas está indisponível.');
        if (e.status !== 'PUBLISHED')
            fail(404, 'EVENT_UNAVAILABLE', 'Evento indisponível.');
        const member = access?.member;
        if (member && (member.isSuperAdmin || member.organizationId === org && (!e.campus_id || member.campusIds.includes('all') || member.campusIds.includes(e.campus_id))))
            return;
        if (!f.flags['events.public_pages'] || !f.flags['events.public_checkout'])
            fail(403, 'PUBLIC_EVENT_CHECKOUT_DISABLED', 'As inscrições públicas estão indisponíveis.');
        const pages = await run(c, `SELECT event_id FROM event_pages WHERE organization_id = ? AND environment = ? AND event_id = ? AND published_json IS NOT NULL AND published_revision IS NOT NULL`, [org, eventEnvironment(), e.id]);
        if (!pages.length)
            fail(404, 'PUBLIC_EVENT_UNAVAILABLE', 'Página pública indisponível.');
    };
    const ownedRow = async (c: any, org: string, id: string, access: CommerceAccess, lock = false) => {
        if (!commerceId(org) || !commerceId(id))
            fail(400, 'INVALID_INPUT', 'Organização e caravana obrigatórias.');
        const rows = await run(c, `SELECT c.*,DATE_FORMAT(c.created_at,'%Y-%m-%d %H:%i:%s.%f') AS created_at FROM event_caravans c WHERE c.organization_id = ? AND c.id = ? AND c.owner_subject = ?${lock ? ' FOR UPDATE' : ''}`, [org, id, access.buyer.subject]);
        if (!rows.length)
            fail(404, 'CARAVAN_NOT_FOUND', 'Caravana não encontrada.');
        return rows[0];
    };
    const summary = async (c: any, org: string, caravan: any) => {
        // Compute exact totals in SQL, while limiting the list to explicitly authorized names.
        const projection = `FROM event_order_items i INNER JOIN event_orders o ON o.id=i.order_id AND o.organization_id=i.organization_id
      LEFT JOIN event_tickets t ON t.id COLLATE utf8mb4_unicode_ci=i.ticket_id AND t.organization_id COLLATE utf8mb4_unicode_ci=i.organization_id`;
        const status = `CASE WHEN t.status='USED' THEN 'CHECKED_IN' WHEN o.status='PAID_NEEDS_REVIEW' THEN 'REVIEW'
      WHEN i.status IN ('EXPIRED','CANCELLED','REFUNDED') OR o.status IN ('EXPIRED','CANCELLED','REFUNDED') THEN 'CANCELLED'
      WHEN t.status='PAID' THEN 'CONFIRMED' WHEN o.status IN ('PAYMENT_SETUP','AWAITING_PAYMENT','PAYMENT_RECONCILING') THEN 'PENDING' ELSE 'REVIEW' END`;
        const central = (caravan.mode || 'CENTRAL') === 'CENTRAL' ? 1 : 0;
        const visible = `((?=1 OR i.coordinator_name_visible=1) AND i.holder_subject=o.buyer_subject)`;
        const totals = await run(c, `SELECT SUM(s.registration_status='PENDING') AS pending,SUM(s.registration_status='CONFIRMED') AS confirmed,
      SUM(s.registration_status='CHECKED_IN') AS checked_in,SUM(s.registration_status='CANCELLED') AS cancelled,SUM(s.registration_status='REVIEW') AS review,
      SUM(NOT s.name_visible) AS anonymous_count,SUM(s.name_visible) AS named_count
      FROM(SELECT ${status} AS registration_status,${visible} AS name_visible ${projection}
      WHERE i.organization_id = ? AND o.organization_id = ? AND o.caravan_id = ?) s`, [central, org, org, caravan.id]);
        const rows = await run(c, `SELECT i.attendee_name,${status} AS registration_status ${projection}
      WHERE i.organization_id = ? AND o.organization_id = ? AND o.caravan_id = ? AND ${visible} ORDER BY i.created_at,i.id LIMIT 200`, [org, org, caravan.id, central]);
        const aggregate = totals[0] || {}, counts = { pending: Number(aggregate.pending || 0), confirmed: Number(aggregate.confirmed || 0), checked_in: Number(aggregate.checked_in || 0), cancelled: Number(aggregate.cancelled || 0), review: Number(aggregate.review || 0) };
        const participants = rows.map((row: any) => ({ display_name: row.attendee_name, registration_status: row.registration_status, checked_in: row.registration_status === 'CHECKED_IN' }));
        const invitations = await run(c, `SELECT id AS invite_id,DATE_FORMAT(expires_at,'%Y-%m-%d %H:%i:%s.%f') AS expires_at,DATE_FORMAT(revoked_at,'%Y-%m-%d %H:%i:%s.%f') AS revoked_at FROM event_caravan_invitations WHERE organization_id = ? AND caravan_id = ? ORDER BY created_at DESC LIMIT 20`, [org, caravan.id]);
        return { data: { invitations: invitations.map((i: any) => ({ invite_id: i.invite_id, expires_at: toIso(i.expires_at), revoked_at: i.revoked_at ? toIso(i.revoked_at) : null })), id: caravan.id, event_id: caravan.event_id, organization_id: org, name: caravan.name, origin: caravan.origin || null, mode: caravan.mode || 'CENTRAL', status: caravan.status, created_at: toIso(caravan.created_at), counts, participants, anonymous_participants_count: Number(aggregate.anonymous_count || 0), truncated: Number(aggregate.named_count || 0) > participants.length } };
    };
    async function get(org: string, id: string, access: CommerceAccess) { return tx(async (c) => summary(c, org, await ownedRow(c, org, id, access))); }
    async function create(raw: any, access: CommerceAccess) {
        if (raw.mode !== 'INDIVIDUAL')
            fail(400, 'INVALID_CARAVAN_MODE', 'Escolha a modalidade de adesão individual.');
        const org = raw.organization_id, eventId = raw.event_id, name = cleanText(raw.name, 160, true), origin = cleanText(raw.origin, 160), key = cleanText(raw.idempotency_key, 100, true);
        if (!/^[A-Za-z0-9_.:-]{8,100}$/.test(key))
            fail(400, 'INVALID_IDEMPOTENCY_KEY', 'Chave de criação inválida.');
        if (!commerceId(org) || !commerceId(eventId))
            fail(400, 'INVALID_INPUT', 'Organização e evento obrigatórios.');
        const intent = hashCommerce({ event_id: eventId, name, origin, mode: 'INDIVIDUAL' });
        const previous = await d.read(`SELECT id,creation_hash FROM event_caravans WHERE organization_id = ? AND owner_subject = ? AND creation_key = ?`, [org, access.buyer.subject, key]);
        if (previous.rows.length) {
            if (previous.rows[0].creation_hash !== intent)
                fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta tentativa já possui outros dados.');
            return get(org, previous.rows[0].id, access);
        }
        const before = await eventBefore(org, eventId), features = await d.features(org, before.campus_id);
        const created = await tx(async (c) => {
            const e = await eventLocked(c, org, eventId, before);
            const duplicates = await run(c, `SELECT id,creation_hash FROM event_caravans WHERE organization_id = ? AND owner_subject = ? AND creation_key = ? FOR UPDATE`, [org, access.buyer.subject, key]);
            if (duplicates.length) {
                if (duplicates[0].creation_hash !== intent)
                    fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta tentativa já possui outros dados.');
                return duplicates[0].id;
            }
            await eligible(c, org, e, access, features);
            const count = await run(c, `SELECT COUNT(*) AS count FROM event_caravans WHERE organization_id = ? AND event_id = ? AND owner_subject = ? AND status='ACTIVE'`, [org, eventId, access.buyer.subject]);
            if (Number(count[0]?.count) >= 10)
                fail(429, 'CARAVAN_OWNER_LIMIT', 'Você atingiu o limite de caravanas ativas deste evento.');
            const id = randomUUID();
            await run(c, `INSERT INTO event_buyers(organization_id,subject,email,name) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE email=VALUES(email),name=VALUES(name)`, [org, access.buyer.subject, access.buyer.email, access.buyer.name]);
            await run(c, `INSERT INTO event_caravans(id,organization_id,campus_id,event_id,owner_subject,name,origin,mode,creation_key,creation_hash) VALUES (?,?,?,?,?,?,?,'INDIVIDUAL',?,?)`, [id, org, e.campus_id, eventId, access.buyer.subject, name, origin || null, key, intent]);
            await audit(c, org, access, 'EVENT_INDIVIDUAL_CARAVAN_CREATED', id, { event_id: eventId }, e.campus_id);
            return id;
        });
        return get(org, created, access);
    }
    async function invite(org: string, id: string, expiresAt: unknown, access: CommerceAccess) {
        const previous = await d.read(`SELECT event_id FROM event_caravans WHERE organization_id = ? AND id = ? AND owner_subject = ?`, [org, id, access.buyer.subject]);
        if (!previous.rows.length)
            fail(404, 'CARAVAN_NOT_FOUND', 'Caravana não encontrada.');
        const before = await eventBefore(org, previous.rows[0].event_id), features = await d.features(org, before.campus_id);
        let expiry = d.now() + 7 * 86400000;
        if (expiresAt != null) {
            if (typeof expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(expiresAt))
                fail(400, 'INVALID_INVITE_EXPIRY', 'Informe a validade com fuso horário.');
            const value = expiresAt as string, y = Number(value.slice(0, 4)), m = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
            if (m < 1 || m > 12 || day < 1 || day > new Date(Date.UTC(y, m, 0)).getUTCDate() || Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(value) && Number(value.slice(17, 19)) > 59))
                fail(400, 'INVALID_INVITE_EXPIRY', 'Confira a data e a hora de validade.');
            expiry = Date.parse(value);
        }
        if (!Number.isFinite(expiry) || expiry <= d.now() + 60000 || expiry > d.now() + 30 * 86400000)
            fail(400, 'INVALID_INVITE_EXPIRY', 'A validade deve estar entre um minuto e 30 dias.');
        const publicOrigin = invitationOrigin();
        return tx(async (c) => {
            const e = await eventLocked(c, org, before.id, before), caravan = await ownedRow(c, org, id, access, true);
            await eligible(c, org, e, access, features);
            if (caravan.mode !== 'INDIVIDUAL' || caravan.status !== 'ACTIVE')
                fail(409, 'CARAVAN_INVITE_UNAVAILABLE', 'Esta caravana não permite novas adesões.');
            if (!features.flags['events.public_pages'] || !features.flags['events.public_checkout'])
                fail(409, 'PUBLIC_EVENT_PAGE_REQUIRED', 'Publique a página pública do evento e habilite as inscrições públicas para compartilhar um convite.');
            const pages = await run(c, `SELECT p.slug AS event_slug,o.slug AS church_slug FROM event_pages p INNER JOIN organizations o ON o.id COLLATE utf8mb4_unicode_ci=p.organization_id WHERE p.organization_id = ? AND o.id = ? AND p.environment = ? AND p.event_id = ? AND p.published_json IS NOT NULL AND p.published_revision IS NOT NULL`, [org, org, eventEnvironment(), e.id]);
            if (!pages[0]?.event_slug || !pages[0]?.church_slug)
                fail(409, 'PUBLIC_EVENT_PAGE_REQUIRED', 'Publique a página pública do evento para compartilhar o convite.');
            const counts = await run(c, `SELECT COUNT(*) AS count FROM event_caravan_invitations WHERE organization_id = ? AND caravan_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)`, [org, id]);
            if (Number(counts[0]?.count) >= 10)
                fail(429, 'CARAVAN_INVITE_LIMIT', 'Revogue um convite ativo antes de gerar outro.');
            const invitationId = randomUUID(), token = randomBytes(32).toString('base64url');
            await run(c, `INSERT INTO event_caravan_invitations(id,organization_id,caravan_id,event_id,token_hash,created_by_subject,expires_at) VALUES (?,?,?,?,?,?,?)`, [invitationId, org, id, e.id, hashCommerce(token), access.buyer.subject, dateSql(expiry)]);
            await audit(c, org, access, 'EVENT_CARAVAN_INVITE_CREATED', id, { invitation_id: invitationId, expires_at: new Date(expiry).toISOString() }, e.campus_id);
            return { data: { invite_id: invitationId, token, expires_at: new Date(expiry).toISOString(), join_url: `${publicOrigin}/e/${encodeURIComponent(pages[0].church_slug)}/${encodeURIComponent(pages[0].event_slug)}?caravana=${encodeURIComponent(token)}` } };
        });
    }
    async function revoke(org: string, id: string, invitationId: string, access: CommerceAccess) {
        if (!commerceId(invitationId))
            fail(400, 'INVALID_INPUT', 'Convite inválido.');
        const previous = await d.read(`SELECT event_id FROM event_caravans WHERE organization_id = ? AND id = ? AND owner_subject = ?`, [org, id, access.buyer.subject]);
        if (!previous.rows.length)
            fail(404, 'CARAVAN_NOT_FOUND', 'Caravana não encontrada.');
        const before = await eventBefore(org, previous.rows[0].event_id);
        return tx(async (c) => { await eventLocked(c, org, before.id, before); await ownedRow(c, org, id, access, true); const found = await run(c, `SELECT id FROM event_caravan_invitations WHERE organization_id = ? AND caravan_id = ? AND id = ? FOR UPDATE`, [org, id, invitationId]); if (!found.length)
            fail(404, 'CARAVAN_INVITE_UNAVAILABLE', 'Convite de caravana indisponível.'); await run(c, `UPDATE event_caravan_invitations SET revoked_at=COALESCE(revoked_at,UTC_TIMESTAMP(3)) WHERE organization_id = ? AND caravan_id = ? AND id = ?`, [org, id, invitationId]); await audit(c, org, access, 'EVENT_CARAVAN_INVITE_REVOKED', id, { invitation_id: invitationId }); return { revoked: true }; });
    }
    async function preview(org: string, eventId: string, token: string, access?: CommerceAccess) {
        caravanInviteToken(token);
        const before = await eventBefore(org, eventId), features = await d.features(org, before.campus_id);
        return tx(async (c) => { const e = await eventLocked(c, org, eventId, before); await eligible(c, org, e, access, features); await requireInvitationPage(c, org, e, features); const rows = await run(c, invitationSelect, [org, org, eventId, hashCommerce(token)]), invitation = rows[0]; if (!validInvitation(invitation, d.now()))
            fail(404, 'CARAVAN_INVITE_UNAVAILABLE', 'Convite de caravana indisponível.'); return { data: { organization_id: org, event_id: eventId, caravan: { id: invitation.caravan_id, name: invitation.name, origin: invitation.origin || null, mode: 'INDIVIDUAL' }, expires_at: toIso(invitation.invitation_expires_at), max_size: Number(e.caravan_max_size || 50), min_size: 1 } }; });
    }
    return { get, create, invite, revoke, preview };
}
export const eventCaravans = createEventCaravanService();
