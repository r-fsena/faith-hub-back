import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { EventReceiverRegistryError, ReceiverPrivateData, ReceiverRegistryEnvironment } from '../config/eventReceiverRegistry';

export interface ReceiverDataKey { key: Buffer; id: string; previousKeys?: Record<string, Buffer> }
export interface ReceiverDataScope { organization_id: string; environment: ReceiverRegistryEnvironment; id: string; revision: number }
const unavailable = (): never => { throw new EventReceiverRegistryError(503, 'RECIPIENT_DATA_UNAVAILABLE', 'O cadastro protegido de recebedores ainda não está disponível neste ambiente.'); };
export async function loadReceiverDataKey(environment: ReceiverRegistryEnvironment, readSecret?: (arn: string) => Promise<string>): Promise<ReceiverDataKey> {
  const arn = process.env.EVENT_RECEIVER_DATA_SECRET_ARN;
  if (!arn) return unavailable();
  try {
    const read = readSecret || (async (secretId: string) => {
      const value = await new SecretsManagerClient({ region: process.env.EVENT_RECEIVER_DATA_SECRET_REGION || process.env.AWS_REGION || 'us-east-2' }).send(new GetSecretValueCommand({ SecretId: secretId }));
      if (!value.SecretString) return unavailable(); return value.SecretString;
    });
    const secret = JSON.parse(await read(arn));
    if (secret.purpose !== 'EVENT_RECEIVER_DATA' || secret.environment !== environment || typeof secret.key_base64 !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(secret.key_base64)) return unavailable();
    const key = Buffer.from(secret.key_base64, 'base64'), id = secret.key_id || 'v1';
    if (key.length !== 32 || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)) return unavailable();
    const previousKeys: Record<string, Buffer> = Object.create(null);
    if (secret.previous_keys !== undefined) {
      if (!secret.previous_keys || typeof secret.previous_keys !== 'object' || Array.isArray(secret.previous_keys) || Object.keys(secret.previous_keys).length > 20) return unavailable();
      for (const [oldId, encoded] of Object.entries(secret.previous_keys)) {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(oldId) || ['__proto__', 'prototype', 'constructor'].includes(oldId) || oldId === id || typeof encoded !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return unavailable();
        const previous = Buffer.from(encoded, 'base64'); if (previous.length !== 32) return unavailable(); previousKeys[oldId] = previous;
      }
    }
    return { key, id, previousKeys };
  } catch { return unavailable(); }
}
const aad = (s: ReceiverDataScope) => Buffer.from(JSON.stringify(['EVENT_RECEIVER_DATA', s.organization_id, s.environment, s.id, s.revision]));
export function encryptReceiverData(data: ReceiverPrivateData, scope: ReceiverDataScope, material: ReceiverDataKey): string {
  if (material.key.length !== 32) return unavailable();
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', material.key, iv);
  cipher.setAAD(aad(scope));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return JSON.stringify({ version: 1, key_id: material.id, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
}
export function decryptReceiverData(encrypted: string, scope: ReceiverDataScope, material: ReceiverDataKey): ReceiverPrivateData {
  try {
    const value = JSON.parse(encrypted);
    if (value.version !== 1 || typeof value.key_id !== 'string') return unavailable();
    const key = value.key_id === material.id ? material.key : material.previousKeys && Object.hasOwn(material.previousKeys, value.key_id) ? material.previousKeys[value.key_id] : null;
    if (!key || key.length !== 32) return unavailable();
    const iv = Buffer.from(value.iv, 'base64'), tag = Buffer.from(value.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) return unavailable();
    const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAAD(aad(scope)); decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
  } catch { return unavailable(); }
}
