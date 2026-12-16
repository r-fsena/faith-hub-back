import { APIGatewayProxyEvent } from 'aws-lambda';
import { apiResponse } from '../db';
import { requireAuth, enforceRole, enforceTenant } from '../services/authMiddleware';
import { checkRateLimit } from '../services/rateLimiter';
import { corsPreflight } from './corsPreflight';
import { changeEventPage, editorEventPage, eventPageHistory, EventPageError, publishedEventPage, eventPurchaseContext } from '../services/eventPageService';
import { getVerifiedClaims } from '../services/tokenVerifier';

export async function eventPagesHandler(event: APIGatewayProxyEvent) {
  try {
    const method = (event.requestContext as any)?.http?.method || event.httpMethod;
    if (method === 'OPTIONS') return corsPreflight();
    const rate = await checkRateLimit(event, { maxRequests: method === 'GET' ? 100 : 25, windowSeconds: 60, identifierPrefix: 'event-pages' });
    if (!rate.allowed) return rate.errorResponse!;
    const path = (event as any).rawPath || event.path || '';
    const purchaseMatch = path.match(/\/public\/events\/([a-z0-9_-]{1,100})\/([a-z0-9_-]{1,100})\/purchase-context\/?$/i);
    if (method === 'GET' && purchaseMatch) {
      const claims = await getVerifiedClaims(event);
      if (!claims?.sub || ![true, 'true'].includes(claims.email_verified as any)) return apiResponse(401, { message: 'Entre com sua conta verificada para consultar suas compras.' });
      return apiResponse(200, await eventPurchaseContext(purchaseMatch[1], purchaseMatch[2], claims.sub), { 'Cache-Control': 'no-store' });
    }
    const publicMatch = path.match(/\/public\/events\/([a-z0-9_-]{1,100})\/([a-z0-9_-]{1,100})\/?$/i);
    if (method === 'GET' && publicMatch) return apiResponse(200, await publishedEventPage(publicMatch[1], publicMatch[2]), { 'Cache-Control': 'no-store' });
    const match = path.match(/\/events\/([a-z0-9_-]{1,100})\/page(?:\/(publish|unpublish|history|restore))?\/?$/i);
    if (!match) return apiResponse(404, { message: 'Rota não encontrada.' });
    const auth = await requireAuth(event);
    if ('errorResponse' in auth) return auth.errorResponse;
    const role = enforceRole(auth.user, ['SUPERADMIN', 'PASTOR', 'ADMIN', 'LEADER']);
    if (!role.allowed) return role.errorResponse!;
    const body = method === 'GET' ? {} : JSON.parse(event.body || '{}');
    const requested = [body.organization_id, event.queryStringParameters?.organization_id, event.headers?.['x-organization-id'], event.headers?.['X-Organization-Id']].filter(Boolean);
    if (requested.some(v => typeof v !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(v)) || new Set(requested).size > 1) return apiResponse(400, { message: 'Escopo de organização inválido.' });
    const scope = enforceTenant(auth.user, requested[0]);
    if (!scope.allowed) return scope.errorResponse!;
    const org = scope.effectiveOrgId, id = match[1], action = match[2];
    if (method === 'GET' && !action) return apiResponse(200, await editorEventPage(org, id, auth.user), { 'Cache-Control': 'no-store' });
    if (method === 'GET' && action === 'history') return apiResponse(200, await eventPageHistory(org, id, auth.user), { 'Cache-Control': 'no-store' });
    if ((method === 'PUT' && !action) || (method === 'POST' && ['publish', 'unpublish', 'restore'].includes(action))) {
      return apiResponse(200, await changeEventPage(org, id, (action || 'draft') as any, body, { organizationId: org, user: auth.user, action: '', resource: '', event }));
    }
    return apiResponse(405, { message: 'Operação indisponível.' });
  } catch (error) {
    if (error instanceof EventPageError) return apiResponse(error.status, { message: error.message });
    if (error instanceof SyntaxError || (error as Error).message.startsWith('Página inválida:')) return apiResponse(400, { message: (error as Error).message });
    console.error('Event pages unavailable', { name: (error as Error).name });
    return apiResponse(503, { message: 'Não foi possível concluir a operação. Tente novamente.' });
  }
}
