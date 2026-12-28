import { APIGatewayProxyEvent } from 'aws-lambda';
import { apiResponse } from '../db';
import { requireAuth, enforceRole, enforceTenant } from '../services/authMiddleware';
import { checkRateLimit } from '../services/rateLimiter';
import { eventFinancialBindings, EVENT_FINANCE_ROLES } from '../services/eventFinancialBindingService';
import { EventReceiverRegistryError, normalizeReceiverCampus, recipientId } from '../config/eventReceiverRegistry';
import { corsPreflight } from './corsPreflight';

export async function eventFinanceHandler(event: APIGatewayProxyEvent) {
  const method = (event.requestContext as any)?.http?.method || event.httpMethod;
  if (method === 'OPTIONS') return corsPreflight();
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const auth = await requireAuth(event); if ('errorResponse' in auth) return auth.errorResponse;
    const role = enforceRole(auth.user, EVENT_FINANCE_ROLES); if (!role.allowed) return role.errorResponse!;
    if (Buffer.byteLength(event.body || '') > 8192) return apiResponse(413, { message: 'Dados excedem o tamanho permitido.' }, headers);
    const body = method === 'PUT' ? JSON.parse(event.body || '{}') : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) return apiResponse(400, { message: 'Dados inválidos.' }, headers);
    const query = event.queryStringParameters || {}, header = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === 'x-organization-id')?.[1];
    const org = body.organization_id || query.organization_id || header;
    if (!recipientId(org) || [body.organization_id, query.organization_id, header].some(value => value !== undefined && value !== org)) return apiResponse(400, { message: 'Organização inválida ou inconsistente.' }, headers);
    const tenant = enforceTenant(auth.user, org); if (!tenant.allowed) return tenant.errorResponse!;
    const headerCampus = Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === 'x-campus-id')?.[1];
    const campuses = [body.campus_id, query.campus_id, headerCampus].filter(value => value !== undefined && value !== null && value !== 'all');
    if (campuses.some(value => value !== campuses[0]) || method === 'PUT' && body.campus_id === null && campuses.length || method === 'PUT' && query.event_id !== undefined && query.event_id !== body.event_id) return apiResponse(400, { message: 'O escopo financeiro informado é inconsistente.' }, headers);
    const rate = await checkRateLimit(event, { maxRequests: 30, windowSeconds: 60, identifierPrefix: 'event-financial-binding' }); if (!rate.allowed) return rate.errorResponse!;
    const path = ((event as any).rawPath || event.path || '').replace(/\/$/, '');
    if (!path.endsWith('/event-finance/bindings')) return apiResponse(404, { message: 'Rota não encontrada.' }, headers);
    if (method === 'GET') return apiResponse(200, await eventFinancialBindings.get(org, campuses[0] !== undefined ? normalizeReceiverCampus(campuses[0]) : null, query.event_id || null, auth.user), headers);
    if (method === 'PUT') return apiResponse(200, await eventFinancialBindings.save(org, body, auth.user, event), headers);
    return apiResponse(405, { message: 'Operação indisponível.' }, headers);
  } catch (error) {
    if (error instanceof EventReceiverRegistryError) return apiResponse(error.status, { code: error.code, message: error.message }, headers);
    if (error instanceof SyntaxError) return apiResponse(400, { message: 'Dados inválidos.' }, headers);
    console.error('Event financial binding failed', { name: error instanceof Error ? error.name : 'unknown' });
    return apiResponse(503, { message: 'Não foi possível consultar ou salvar o recebimento.' }, headers);
  }
}
