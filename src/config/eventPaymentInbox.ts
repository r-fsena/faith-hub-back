/** Additive schema: imported only by a reviewed migration, never executed on request startup. */
export const eventPaymentInboxSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS event_payment_inbox(organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,id VARCHAR(64) NOT NULL,receiver_id VARCHAR(100) NOT NULL,issuer_account_id VARCHAR(100) NOT NULL,provider_event_id VARCHAR(128) NOT NULL,order_id VARCHAR(64) NOT NULL,campus_id VARCHAR(64) NULL,payment_id VARCHAR(100) NOT NULL,split_id VARCHAR(100) NULL,event_type VARCHAR(80) NOT NULL,event_digest CHAR(64) NOT NULL,status VARCHAR(20) NOT NULL DEFAULT 'READY',attempts INT NOT NULL DEFAULT 0,next_attempt_at DATETIME(3) NOT NULL,lease_token VARCHAR(64) NULL,lease_until DATETIME(3) NULL,last_error_code VARCHAR(80) NULL,created_at DATETIME(3) NOT NULL,updated_at DATETIME(3) NOT NULL,processed_at DATETIME(3) NULL,PRIMARY KEY(organization_id,environment,id),UNIQUE KEY uq_event_payment_inbox_event(organization_id,environment,issuer_account_id,provider_event_id),INDEX idx_event_payment_inbox_work(organization_id,environment,status,next_attempt_at,lease_until)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS event_payment_split_states(organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,issuer_account_id VARCHAR(100) NOT NULL,payment_id VARCHAR(100) NOT NULL,split_id VARCHAR(100) NOT NULL,order_id VARCHAR(64) NOT NULL,campus_id VARCHAR(64) NULL,wallet_id VARCHAR(100) NOT NULL,provider_status VARCHAR(64) NOT NULL,status VARCHAR(20) NOT NULL,amount_cents BIGINT NULL,availability VARCHAR(20) NOT NULL DEFAULT 'UNKNOWN',reason_code VARCHAR(100) NULL,observed_at DATETIME(3) NOT NULL,PRIMARY KEY(organization_id,environment,issuer_account_id,payment_id,split_id),INDEX idx_event_payment_split_order(organization_id,environment,order_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export type EventPaymentInboxEnvironment = 'development' | 'staging' | 'production';
export type EventPaymentInboxStatus = 'READY' | 'PROCESSING' | 'RETRY' | 'PROCESSED' | 'REVIEW';
export interface EventPaymentInboxSource {
  organization_id: string;
  environment: EventPaymentInboxEnvironment;
  receiver_id: string;
  issuer_account_id: string;
}
export interface EventPaymentNotice {
  provider_event_id: string;
  event_type: string;
  payment_id: string;
  split_id: string | null;
  external_reference: string;
  order_id: string;
  event_digest: string;
}
export interface EventPaymentInboxEntry extends EventPaymentInboxSource, EventPaymentNotice {
  id: string;
  campus_id: string | null;
  status: EventPaymentInboxStatus;
  attempts: number;
  lease_token: string;
}
export class EventPaymentInboxError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
