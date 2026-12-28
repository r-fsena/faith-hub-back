import { APIGatewayProxyEvent } from 'aws-lambda';
import { apiResponse } from '../db';
import { requireAuth, enforceRole, enforceTenant } from '../services/authMiddleware';
import { checkRateLimit } from '../services/rateLimiter';
import { EventReceiverRegistryError, recipientId } from '../config/eventReceiverRegistry';
import { EVENT_RECEIVER_ROLES, eventReceiverRegistry } from '../services/eventReceiverRegistryService';
import { eventRecipientOnboarding } from '../services/eventRecipientOnboardingService';
import { EventRecipientOnboardingError } from '../config/eventRecipientOnboarding';
import { corsPreflight } from './corsPreflight';

export function createEventReceiversHandler(overrides: Partial<{ auth: typeof requireAuth; role: typeof enforceRole; tenant: typeof enforceTenant; rate: typeof checkRateLimit; registry: typeof eventReceiverRegistry; onboarding: typeof eventRecipientOnboarding }> = {}) {
  const dep = { auth: requireAuth, role: enforceRole, tenant: enforceTenant, rate: checkRateLimit, registry: eventReceiverRegistry, onboarding: eventRecipientOnboarding, ...overrides };
  return async (event: APIGatewayProxyEvent) => {
    const method = (event.requestContext as any)?.http?.method || event.httpMethod;
    if (method === 'OPTIONS') return corsPreflight();
    try {
      const auth = await dep.auth(event); if ('errorResponse' in auth) return auth.errorResponse;
      const role = dep.role(auth.user, EVENT_RECEIVER_ROLES); if (!role.allowed) return role.errorResponse!;
      if (Buffer.byteLength(event.body || '', 'utf8') > 16384) return apiResponse(413, { error: 'PAYLOAD_TOO_LARGE', message: 'O cadastro excede o tamanho permitido.' });
      let body: any = {};
      if (method === 'POST' || method === 'PUT') { try { body = JSON.parse(event.body || '{}'); } catch { return apiResponse(400, { error: 'INVALID_JSON', message: 'Dados inválidos.' }); } }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return apiResponse(400, { error: 'INVALID_JSON', message: 'Dados inválidos.' });
      const header = (name: string) => Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === name)?.[1];
      const org = body.organization_id || event.queryStringParameters?.organization_id || header('x-organization-id');
      if (!recipientId(org) || org === 'global') return apiResponse(400, { error: 'ORGANIZATION_REQUIRED', message: 'Informe a organização.' });
      if ([body.organization_id, event.queryStringParameters?.organization_id, header('x-organization-id')].some(value => value && value !== org)) return apiResponse(400, { error: 'CONFLICTING_ORGANIZATION', message: 'A organização informada é inconsistente.' });
      const tenant = dep.tenant(auth.user, org); if (!tenant.allowed) return tenant.errorResponse!;
      const campuses = [body.campus_id, event.queryStringParameters?.campus_id, header('x-campus-id')].filter(value => value !== undefined && value !== null && value !== 'all');
      if (campuses.some(value => value !== campuses[0]) || ((method === 'POST' || method === 'PUT') && body.campus_id === null && campuses.length)) return apiResponse(400, { error: 'CONFLICTING_CAMPUS', message: 'A unidade informada é inconsistente.' });
      const rate = await dep.rate(event, { maxRequests: method === 'GET' ? 60 : 15, windowSeconds: 60, identifierPrefix: 'event_receiver_registry_' + auth.user.userId });
      if (!rate.allowed) return rate.errorResponse!;
      const path = ((event as any).rawPath || event.path || '').replace(/\/$/, ''), match = path.match(/\/event-recipients(?:\/([a-zA-Z0-9_-]{1,64}))?(\/(?:submit|onboarding|provision|sync))?$/);
      if (!match || match[2] && !match[1]) return apiResponse(404, { error: 'ROUTE_NOT_FOUND' });
      const headers = { 'Cache-Control': 'no-store' };
      const action = match[2]?.slice(1);
      if (match[1] && action === 'onboarding' && method === 'GET') return apiResponse(200, await dep.onboarding.get(org, match[1], campuses[0] || null, auth.user), headers);
      if (match[1] && action === 'onboarding' && method === 'PUT') return apiResponse(200, await dep.onboarding.saveProfile(org, match[1], body, auth.user, event), headers);
      if (match[1] && action === 'provision' && method === 'POST') return apiResponse(200, await dep.onboarding.provision(org, match[1], body, auth.user, event), headers);
      if (match[1] && action === 'sync' && method === 'POST') return apiResponse(200, await dep.onboarding.sync(org, match[1], body, auth.user, event), headers);
      if (method === 'GET' && !match[1]) return apiResponse(200, await dep.registry.list(org, event.queryStringParameters?.campus_id || header('x-campus-id'), auth.user), headers);
      if (method === 'POST' && !match[1]) return apiResponse(201, await dep.registry.save(org, null, body, auth.user, event), headers);
      if (method === 'PUT' && match[1] && !match[2]) return apiResponse(200, await dep.registry.save(org, match[1], body, auth.user, event), headers);
      if (method === 'POST' && match[1] && action === 'submit') return apiResponse(200, await dep.registry.submit(org, match[1], body, auth.user, event), headers);
      return apiResponse(405, { error: 'METHOD_NOT_ALLOWED', message: 'Operação indisponível.' });
    } catch (error) {
      if (error instanceof EventReceiverRegistryError || error instanceof EventRecipientOnboardingError) return apiResponse(error.status, { error: error.code, message: error.message }, { 'Cache-Control': 'no-store' });
      console.error('Event receiver registry failed', { name: error instanceof Error ? error.name : 'unknown' });
      return apiResponse(503, { error: 'RECIPIENT_REGISTRY_UNAVAILABLE', message: 'Não foi possível consultar ou salvar o cadastro agora.' }, { 'Cache-Control': 'no-store' });
    }
  };
}
export const eventReceiversHandler = createEventReceiversHandler();
