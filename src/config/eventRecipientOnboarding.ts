import { normalizeReceiverCnpj, recipientId, ReceiverRegistryEnvironment } from './eventReceiverRegistry';
import type { EventAsaasEnvironment } from '../services/eventAsaasClient';

export class EventRecipientOnboardingError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export type RecipientProvisionState = 'NOT_PROVISIONED' | 'PROVISIONING' | 'PROVISIONING_UNCERTAIN' | 'PROVISIONED';
export interface RecipientOnboardingScope { organization_id: string; recipient_id: string; campus_id: string | null; environment: ReceiverRegistryEnvironment }
export interface EventOnboardingProfile {
  name: string; email: string; mobile_phone: string; income_value_cents: number;
  company_type: 'ASSOCIATION' | 'LIMITED' | 'INDIVIDUAL' | 'MEI';
  address: string; address_number: string; complement: string; province: string; postal_code: string;
}
export interface EventRecipientCredentials {
  purpose: 'EVENT_RECIPIENT_ISSUER'; environment: EventAsaasEnvironment; organization_id: string;
  recipient_id: string; account_id: string; wallet_id: string; parent_account_id: string; api_key: string; webhook_secret: string;
}
export interface EventRecipientAccountStatus { general: string; commercialInfo: string; documentation: string; bankAccountInfo: string }
export interface EventOnboardingDocument { id: string; title: string; status: string; onboarding_url: string | null; expires_at: string | null }
export interface EventRecipientRefreshFence { provider_event_id: string; lease_token: string }
export interface EventOnboardingPrivate {
  tax_id: string; profile: EventOnboardingProfile;
  credentials: EventRecipientCredentials | null; documents: EventOnboardingDocument[]; provisioning_webhook_secret?: string;
}
export interface EventOnboardingRecord extends RecipientOnboardingScope {
  revision: number; registry_revision: number; registry_current_revision: number; registry_status: string;
  state: RecipientProvisionState; encrypted_payload?: string; private_data: EventOnboardingPrivate;
  account_id: string | null; wallet_id: string | null; parent_account_id: string | null; attempt_id: string | null;
  provider_created_at: string | null; account_status: EventRecipientAccountStatus | null;
  commercial_info_expired: boolean | null; commercial_info_expires_at: string | null;
  last_synced_at: string | null; last_error_code: string | null;
}
const invalid = (message = 'Confira os dados de credenciamento.'): never => { throw new EventRecipientOnboardingError(400, 'INVALID_ONBOARDING_PROFILE', message); };
const text = (value: unknown, max: number, min = 1): string => {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) return invalid();
  return value.trim().normalize('NFC');
};
export function validateEventOnboardingProfile(raw: unknown): EventOnboardingProfile {
  const keys = ['name', 'email', 'mobile_phone', 'income_value_cents', 'company_type', 'address', 'address_number', 'complement', 'province', 'postal_code'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !keys.includes(key))) return invalid();
  const value = raw as Record<string, unknown>, email = text(value.email, 254).toLowerCase(), phone = text(value.mobile_phone, 20).replace(/[\s()+-]/g, ''), postal = text(value.postal_code, 10).replace(/[-\s]/g, '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{10,11}$/.test(phone) || !/^\d{8}$/.test(postal)
    || !Number.isSafeInteger(value.income_value_cents) || Number(value.income_value_cents) < 0 || Number(value.income_value_cents) > 999999999999
    || !['ASSOCIATION', 'LIMITED', 'INDIVIDUAL', 'MEI'].includes(String(value.company_type))) return invalid();
  return { name: text(value.name, 160, 2), email, mobile_phone: phone, income_value_cents: Number(value.income_value_cents), company_type: value.company_type as EventOnboardingProfile['company_type'],
    address: text(value.address, 160, 2), address_number: text(value.address_number, 20), complement: value.complement === undefined || value.complement === '' ? '' : text(value.complement, 100), province: text(value.province, 100, 2), postal_code: postal };
}
export function validateOnboardingScope(scope: RecipientOnboardingScope): void {
  if (!recipientId(scope.organization_id) || scope.organization_id === 'global' || !recipientId(scope.recipient_id)
    || !['development', 'staging', 'production'].includes(scope.environment)
    || scope.campus_id !== null && (!recipientId(scope.campus_id) || ['all', 'global'].includes(scope.campus_id))) invalid();
}
export function providerSubaccountPayload(profile: EventOnboardingProfile, taxId: string) {
  return { name: profile.name, email: profile.email, cpfCnpj: normalizeReceiverCnpj(taxId), mobilePhone: profile.mobile_phone,
    incomeValue: profile.income_value_cents / 100, companyType: profile.company_type,
    address: profile.address, addressNumber: profile.address_number, complement: profile.complement,
    province: profile.province, postalCode: profile.postal_code,
    accessTokenConfig: { name: 'Faith Hubs Eventos', permissions: [
      { name: 'ACCOUNT_INFO', scope: 'READ' }, { name: 'ACCOUNT_DOCUMENT', scope: 'READ' },
      { name: 'CUSTOMER', scope: 'READ_WRITE' }, { name: 'PAYMENT', scope: 'READ_WRITE' },
    ] } };
}
export const eventRecipientOnboardingSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS event_recipient_onboarding(organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,recipient_id VARCHAR(64) NOT NULL,campus_id VARCHAR(64) NULL,revision INT NOT NULL,registry_revision INT NOT NULL,state VARCHAR(32) NOT NULL DEFAULT 'NOT_PROVISIONED',encrypted_payload MEDIUMTEXT NOT NULL,account_id VARCHAR(128) NULL,wallet_id VARCHAR(128) NULL,parent_account_id VARCHAR(128) NULL,attempt_id VARCHAR(64) NULL,provider_created_at DATETIME(3) NULL,status_json JSON NULL,commercial_info_expired TINYINT NULL,commercial_info_expires_at DATETIME(3) NULL,last_synced_at DATETIME(3) NULL,last_error_code VARCHAR(80) NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),PRIMARY KEY(organization_id,environment,recipient_id),INDEX idx_event_onboarding_account(organization_id,environment,account_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS event_recipient_refresh_events(organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,recipient_id VARCHAR(64) NOT NULL,provider_event_id VARCHAR(200) NOT NULL,campus_id VARCHAR(64) NULL,account_id VARCHAR(128) NOT NULL,event_type VARCHAR(100) NOT NULL,status VARCHAR(20) NOT NULL DEFAULT 'QUEUED',attempts INT NOT NULL DEFAULT 0,available_at DATETIME(3) NOT NULL,lease_token VARCHAR(64) NULL,lease_until DATETIME(3) NULL,last_error_code VARCHAR(80) NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),PRIMARY KEY(organization_id,environment,recipient_id,provider_event_id),INDEX idx_event_recipient_refresh_pending(organization_id,environment,status,available_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
