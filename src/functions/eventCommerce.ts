import { eventFinancialReconciliation } from '../services/eventFinancialReconciliation';
import { EventPaymentInboxError } from '../config/eventPaymentInbox';
import { eventCaravans } from '../services/eventCaravanService';
import { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { apiResponse, query } from '../db';
import { commerceId, EventBuyer, EventCommerceError, cleanText } from '../config/eventCommerce';
import { eventCommerce, CommerceAccess } from '../services/eventCommerceService';
import { enforceRole, enforceTenant, getAuthenticatedUser, requireAuth } from '../services/authMiddleware';
import { getVerifiedClaims } from '../services/tokenVerifier';
import { checkRateLimit } from '../services/rateLimiter';
import { corsPreflight } from './corsPreflight';
const BUYER_ROLES = ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER', 'LEADER', 'VOLUNTEER', 'MEMBER'];
const header = (event: APIGatewayProxyEvent, name: string) => Object.entries(event.headers || {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
const bodyOf = (event: APIGatewayProxyEvent) => {
    try {
        const b = JSON.parse(event.body || '{}');
        if (!b || typeof b !== 'object' || Array.isArray(b))
            throw Error();
        return b;
    }
    catch {
        throw new EventCommerceError(400, 'INVALID_JSON', 'Corpo da requisição inválido.');
    }
};
/** External buyers have verified identity and ownership, never a fabricated MEMBER record or operator role. */
export async function verifiedEventBuyer(event: APIGatewayProxyEvent, org: string, optional = false, history = false): Promise<CommerceAccess | undefined> {
    const claims = await getVerifiedClaims(event);
    if (!claims?.sub) {
        if (optional)
            return undefined;
        throw new EventCommerceError(401, 'UNAUTHORIZED', 'Entre com sua conta para continuar.');
    }
    if (!(claims.email_verified === true || claims.email_verified === 'true') || typeof claims.email !== 'string' || !claims.email.trim())
        throw new EventCommerceError(403, 'VERIFIED_EMAIL_REQUIRED', 'Confirme seu e-mail para continuar.');
    const buyer: EventBuyer = { subject: String(claims.sub), email: claims.email.trim().toLowerCase(), name: cleanText(claims.name || claims.email, 160, true) };
    let member = await getAuthenticatedUser(event);
    if (member && (member.isSuperAdmin || member.organizationId === org)) {
        if (!history) {
            const auth = await requireAuth(event);
            if ('errorResponse' in auth)
                throw new EventCommerceError(auth.errorResponse.statusCode, 'MEMBER_ACCESS_RESTRICTED', 'Seu acesso à organização precisa ser regularizado.');
            member = auth.user;
        }
        const tenant = enforceTenant(member, org);
        if (!tenant.allowed)
            throw new EventCommerceError(403, 'CROSS_TENANT_FORBIDDEN', 'Acesso negado à organização.');
        if (!enforceRole(member, BUYER_ROLES).allowed)
            throw new EventCommerceError(403, 'INSUFFICIENT_PERMISSIONS', 'Perfil indisponível para compra.');
        buyer.legacyUserId = member.userId;
    }
    else
        member = null;
    return { buyer, member, request: event };
}
/** Private external records are selected by both verified subject and requested tenant. */
async function guardPrivateBuyer(access: CommerceAccess, org: string) {
    if (access.member) {
        const scope = enforceTenant(access.member, org);
        if (!scope.allowed)
            throw new EventCommerceError(403, 'CROSS_TENANT_FORBIDDEN', 'Acesso negado à organização.');
        return;
    }
    const { rows } = await query(`SELECT organization_id FROM event_buyers WHERE organization_id = ? AND subject = ?`, [org, access.buyer.subject]);
    // No account in this tenant means empty owned resources, never authority over the tenant.
    if (rows.length) {
        const scoped = { email: access.buyer.email, organizationId: rows[0].organization_id, isSuperAdmin: false };
        if (!enforceTenant(scoped, org).allowed)
            throw new EventCommerceError(403, 'CROSS_TENANT_FORBIDDEN', 'Acesso negado à organização.');
    }
}
export const eventCommerceHandler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    try {
        const path = ((event as any).rawPath || event.path || '').replace(/\/$/, ''), method = event.httpMethod || (event as any).requestContext?.http?.method;
        if (method === 'OPTIONS')
            return corsPreflight();
        const recipientWebhook = path.match(/\/event-payments\/recipients\/([a-zA-Z0-9_-]{1,64})\/([a-zA-Z0-9_-]{1,64})\/webhook$/);
        if (recipientWebhook && method === 'POST') {
            if (Buffer.byteLength(event.body || '', 'utf8') > 262144) return apiResponse(413, { error: 'PAYLOAD_TOO_LARGE' });
            const rate = await checkRateLimit(event, { maxRequests: 120, windowSeconds: 60, identifierPrefix: 'event_recipient_webhook' });
            if (!rate.allowed) return rate.errorResponse!;
            return apiResponse(200, await eventFinancialReconciliation.receive(recipientWebhook[1], recipientWebhook[2], header(event, 'asaas-access-token') || '', bodyOf(event)), { 'Cache-Control': 'no-store' });
        }
        const webhook = path.match(/\/event-payments\/webhook\/([^/]+)$/);
        if (webhook && method === 'POST') {
            if ((event.body || '').length > 262144)
                return apiResponse(413, { error: 'PAYLOAD_TOO_LARGE' });
            const rate = await checkRateLimit(event, { maxRequests: 120, windowSeconds: 60, identifierPrefix: 'event_payment_webhook' });
            if (!rate.allowed)
                return rate.errorResponse!;
            return apiResponse(200, await eventCommerce.webhook(webhook[1], header(event, 'asaas-access-token') || '', bodyOf(event)));
        }
        const body = method === 'POST' ? bodyOf(event) : {};
        const org = body.organization_id || event.queryStringParameters?.organization_id || header(event, 'x-organization-id');
        if (!commerceId(org))
            return apiResponse(400, { error: 'ORGANIZATION_REQUIRED', message: 'Informe a organização.' });
        // Reject contradictory tenant selectors rather than silently preferring one.
        for (const supplied of [body.organization_id, event.queryStringParameters?.organization_id, header(event, 'x-organization-id')])
            if (supplied && supplied !== org)
                return apiResponse(400, { error: 'CONFLICTING_ORGANIZATION' });
        const offer = path.match(/\/events\/([^/]+)\/offers$/);
        if (method === 'GET' && offer) {
            const rate = await checkRateLimit(event, { maxRequests: 90, windowSeconds: 60, identifierPrefix: 'event_offers' });
            if (!rate.allowed)
                return rate.errorResponse!;
            return apiResponse(200, await eventCommerce.offers(org, offer[1], await verifiedEventBuyer(event, org, true)));
        }
        const invitation = path.match(/\/event-caravans\/invitations\/([^/]+)$/);
        if (method === 'GET' && invitation) {
            const rate = await checkRateLimit(event, { maxRequests: 45, windowSeconds: 60, identifierPrefix: 'event_caravan_invitation' });
            if (!rate.allowed)
                return rate.errorResponse!;
            return apiResponse(200, await eventCaravans.preview(org, event.queryStringParameters?.event_id || '', invitation[1], await verifiedEventBuyer(event, org, true, true)));
        }
        const staff = path.match(/\/events\/([^/]+)\/orders$/);
        if (method === 'GET' && staff) {
            const auth = await requireAuth(event);
            if ('errorResponse' in auth)
                return auth.errorResponse;
            const tenant = enforceTenant(auth.user, org);
            if (!tenant.allowed)
                return tenant.errorResponse!;
            const role = enforceRole(auth.user, ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER', 'LEADER']);
            if (!role.allowed)
                return role.errorResponse!;
            return apiResponse(200, await eventCommerce.staffOrders(org, staff[1], auth.user));
        }
        const newWrite = method === 'POST' && (/\/event-orders$/.test(path) || /\/event-caravans$/.test(path) || /\/event-caravans\/[^/]+\/invites$/.test(path));
        const access = (await verifiedEventBuyer(event, org, false, !newWrite))!;
        if (method === 'POST') {
            const rate = await checkRateLimit(event, { maxRequests: 20, windowSeconds: 60, identifierPrefix: 'event_commerce_' + access.buyer.subject.slice(0, 36) });
            if (!rate.allowed)
                return rate.errorResponse!;
        }
        if (method === 'POST' && /\/event-caravans$/.test(path))
            return apiResponse(201, await eventCaravans.create({ ...body, organization_id: org }, access));
        if (method === 'POST' && /\/event-orders$/.test(path))
            return apiResponse(201, await eventCommerce.createOrder({ ...body, organization_id: org }, access));
        if (method === 'POST' && /\/event-transfers\/accept$/.test(path))
            return apiResponse(200, await eventCommerce.acceptTransfer(org, body.token, access));
        await guardPrivateBuyer(access, org);
        if (method === 'GET' && /\/event-orders\/me$/.test(path))
            return apiResponse(200, await eventCommerce.myOrders(org, access));
        if (method === 'GET' && /\/event-caravans\/me$/.test(path))
            return apiResponse(200, await eventCommerce.myCaravans(org, access));
        const caravan = path.match(/\/event-caravans\/([^/]+)$/);
        if (method === 'GET' && caravan)
            return apiResponse(200, await eventCaravans.get(org, caravan[1], access));
        const invite = path.match(/\/event-caravans\/([^/]+)\/invites$/);
        if (method === 'POST' && invite)
            return apiResponse(201, await eventCaravans.invite(org, invite[1], body.expires_at, access));
        const revoke = path.match(/\/event-caravans\/([^/]+)\/invites\/([^/]+)\/revoke$/);
        if (method === 'POST' && revoke)
            return apiResponse(200, await eventCaravans.revoke(org, revoke[1], revoke[2], access));
        const item = path.match(/\/event-orders\/([^/]+)\/items\/([^/]+)\/(cancel|transfer)$/);
        if (method === 'POST' && item) {
            if (item[3] === 'transfer')
                return apiResponse(200, await eventCommerce.transferItem(org, item[1], item[2], body.recipient_email, access));
            if (body.approve !== undefined && typeof body.approve !== 'boolean')
                return apiResponse(400, { error: 'INVALID_APPROVAL' });
            if (body.approve) {
                const auth = await requireAuth(event);
                if ('errorResponse' in auth)
                    return auth.errorResponse;
                const tenant = enforceTenant(auth.user, org);
                if (!tenant.allowed)
                    return tenant.errorResponse!;
                const role = enforceRole(auth.user, ['SUPERADMIN', 'PASTOR', 'ADMIN', 'TREASURER']);
                if (!role.allowed)
                    return role.errorResponse!;
                access.member = auth.user;
            }
            return apiResponse(200, await eventCommerce.cancelItem(org, item[1], item[2], access, body.approve === true));
        }
        const order = path.match(/\/event-orders\/([^/]+)$/);
        if (method === 'GET' && order)
            return apiResponse(200, await eventCommerce.getOrder(org, order[1], access));
        return apiResponse(404, { error: 'ROUTE_NOT_FOUND' });
    }
    catch (error) {
        if (error instanceof EventPaymentInboxError) return apiResponse(error.status, { error: error.code, message: error.message });
        if (error instanceof EventCommerceError)
            return apiResponse(error.status, { error: error.code, message: error.message, ...error.extra });
        // Do not expose gateway payloads, secrets, participant data or database errors.
        console.error('Event commerce request failed:', error instanceof Error ? error.name : 'unknown');
        return apiResponse(503, { error: 'EVENT_COMMERCE_UNAVAILABLE', message: 'Não foi possível concluir agora. Consulte suas compras antes de tentar novamente.' });
    }
};
/** Invoked only with an explicit tenant by reviewed scheduler/integration. No cross-tenant sweep or public maintenance endpoint. */
export const scheduledEventCommerceReconciliation = async (event: {
    organization_id: string;
}) => {
    const result = await eventCommerce.reconcileOrganization(event.organization_id);
    const counts: Record<string, number> = {};
    for (const entry of result.results) {
        const status = 'status' in entry ? String(entry.status) : 'PROCESSED';
        counts[status] = (counts[status] || 0) + 1;
    }
    console.info('Event commerce reconciliation completed', { organization_id: event.organization_id, processed: result.results.length, counts });
    return result;
};
