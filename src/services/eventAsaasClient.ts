import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

export type EventAsaasEnvironment = 'sandbox' | 'production';
export type EventApplicationEnvironment = 'development' | 'staging' | 'production';
export class EventAsaasFailure extends Error {
  constructor(public code: string, public uncertain: boolean, public httpStatus?: number) {
    super('A operação financeira precisa ser conferida.');
    this.name = 'EventAsaasFailure';
  }
}
export interface EventAsaasPlatformConfig {
  purpose: 'EVENT_COMMERCE_GATEWAY';
  enabled: true;
  app_environment: EventApplicationEnvironment;
  environment: EventAsaasEnvironment;
  account_id: string;
  wallet_id: string;
  api_key: string;
  webhook_secret: string;
  webhook_url: string;
  notification_email: string;
  approval_reference: string;
  onboarding_enabled: boolean;
  split_enabled: boolean;
}
export interface EventAsaasClient {
  request<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T>;
}
const safeIdentifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const unavailable = (): never => { throw new EventAsaasFailure('EVENT_GATEWAY_UNAVAILABLE', false); };

/** Dedicated Events configuration only. Never reads the subscription-billing secret. */
export async function loadEventAsaasPlatformConfig(
  appEnvironment: EventApplicationEnvironment,
  readSecret?: (arn: string) => Promise<string>,
): Promise<EventAsaasPlatformConfig> {
  if (!['development', 'staging', 'production'].includes(appEnvironment)) return unavailable();
  const arn = process.env.EVENT_COMMERCE_GATEWAY_SECRET_ARN;
  if (!arn) return unavailable();
  try {
    const read = readSecret || (async (secretId: string) => {
      const response = await new SecretsManagerClient({ region: process.env.EVENT_COMMERCE_GATEWAY_SECRET_REGION || process.env.AWS_REGION || 'us-east-2' }).send(new GetSecretValueCommand({ SecretId: secretId }));
      if (!response.SecretString) return unavailable();
      return response.SecretString;
    });
    const value = JSON.parse(await read(arn));
    if (value.purpose !== 'EVENT_COMMERCE_GATEWAY' || value.enabled !== true || value.app_environment !== appEnvironment
      || value.environment !== (appEnvironment === 'production' ? 'production' : 'sandbox')
      || !safeIdentifier(value.account_id) || !safeIdentifier(value.wallet_id)
      || typeof value.api_key !== 'string' || value.api_key.length < 10 || value.api_key.length > 4096 || /[\r\n]/.test(value.api_key)
      || typeof value.webhook_secret !== 'string' || value.webhook_secret.length < 32 || value.webhook_secret.length > 255 || /[\r\n]/.test(value.webhook_secret)
      || typeof value.approval_reference !== 'string' || value.approval_reference.trim().length < 3 || value.approval_reference.length > 500
      || typeof value.notification_email !== 'string' || value.notification_email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.notification_email)
      || typeof value.onboarding_enabled !== 'boolean' || typeof value.split_enabled !== 'boolean') return unavailable();
    const webhook = new URL(value.webhook_url);
    if (webhook.protocol !== 'https:' || webhook.username || webhook.password || webhook.hash || webhook.search) return unavailable();
    return { purpose: 'EVENT_COMMERCE_GATEWAY', enabled: true, app_environment: appEnvironment, environment: value.environment,
      account_id: value.account_id, wallet_id: value.wallet_id, api_key: value.api_key, webhook_secret: value.webhook_secret,
      webhook_url: webhook.toString().replace(/\/$/, ''), notification_email: value.notification_email,
      approval_reference: value.approval_reference, onboarding_enabled: value.onboarding_enabled, split_enabled: value.split_enabled };
  } catch { return unavailable(); }
}

/** No implicit retries: callers persist an operation before any mutation. */
export function createEventAsaasClient(options: { apiKey: string; environment: EventAsaasEnvironment; fetch?: typeof fetch; timeoutMs?: number }): EventAsaasClient {
  if (!['sandbox', 'production'].includes(options.environment) || typeof options.apiKey !== 'string'
    || options.apiKey.length < 10 || options.apiKey.length > 4096 || /[\r\n]/.test(options.apiKey)) return unavailable();
  const origin = options.environment === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
  const send = options.fetch || fetch;
  return {
    async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method) || typeof path !== 'string' || !/^\/(?!\/)/.test(path)
        || /[\\#\u0000-\u0020\u007f]/.test(path) || path.length > 4000 || (method === 'GET' && body !== undefined)) {
        throw new EventAsaasFailure('INVALID_EVENT_GATEWAY_REQUEST', false);
      }
      const mutation = method !== 'GET';
      let response: Response;
      try {
        response = await send(origin + path, { method, redirect: 'error',
          headers: { access_token: options.apiKey, 'Content-Type': 'application/json', 'User-Agent': 'FaithHubs-EventCommerce/2.0' },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(options.timeoutMs || 12000) });
      } catch { throw new EventAsaasFailure('EVENT_GATEWAY_COMMUNICATION_FAILED', mutation); }
      if (!response.ok) throw new EventAsaasFailure('EVENT_GATEWAY_HTTP_' + response.status,
        mutation && (response.status >= 500 || [408, 409, 429].includes(response.status)), response.status);
      if (response.status === 204) return undefined as T;
      try { return await response.json() as T; }
      catch { throw new EventAsaasFailure('EVENT_GATEWAY_INVALID_RESPONSE', mutation); }
    },
  };
}
