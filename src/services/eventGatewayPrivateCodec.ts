import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ReceiverDataKey } from './eventReceiverDataCodec';
import { EventRecipientOnboardingError } from '../config/eventRecipientOnboarding';

export interface EventGatewayPrivateScope { organization_id: string; environment: string; id: string; revision: number; purpose: 'EVENT_RECIPIENT_ONBOARDING' | 'EVENT_PAYMENT_PRIVATE' }
const fail = (): never => { throw new EventRecipientOnboardingError(503, 'EVENT_PRIVATE_DATA_UNAVAILABLE', 'Os dados protegidos precisam ser conferidos.'); };
const aad = (scope: EventGatewayPrivateScope) => Buffer.from(JSON.stringify(['EVENT_GATEWAY_PRIVATE', scope.purpose, scope.organization_id, scope.environment, scope.id, scope.revision]));
export function encryptEventGatewayPrivate<T>(data: T, scope: EventGatewayPrivateScope, material: ReceiverDataKey): string {
  if (material.key.length !== 32) return fail();
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', material.key, iv);
  cipher.setAAD(aad(scope));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return JSON.stringify({ version: 1, key_id: material.id, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: encrypted.toString('base64') });
}
export function decryptEventGatewayPrivate<T>(encrypted: string, scope: EventGatewayPrivateScope, material: ReceiverDataKey): T {
  try {
    const value = JSON.parse(encrypted);
    if (value.version !== 1 || typeof value.key_id !== 'string') return fail();
    const key = value.key_id === material.id ? material.key : material.previousKeys && Object.hasOwn(material.previousKeys, value.key_id) ? material.previousKeys[value.key_id] : null;
    if (!key || key.length !== 32) return fail();
    const iv = Buffer.from(value.iv, 'base64'), tag = Buffer.from(value.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) return fail();
    const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAAD(aad(scope)); decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString('utf8')) as T;
  } catch { return fail(); }
}
