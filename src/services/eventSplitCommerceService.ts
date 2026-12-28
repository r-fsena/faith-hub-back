import { query } from '../db';
import { EventCommerceError } from '../config/eventCommerce';
import { eventEnvironment } from './eventFeatureService';
import { eventFinancialBindings } from './eventFinancialBindingService';
import { getIssuerRuntime } from './eventRecipientOnboardingRepository';
import { loadEventAsaasPlatformConfig } from './eventAsaasClient';
import type { EventReceiver } from './eventCommercePayments';
import type { EventSettlementSnapshot } from './eventSettlementService';

const fail = (code: string, message: string): never => { throw new EventCommerceError(503, code, message); };
interface Dependencies { read: typeof query; bindings: typeof eventFinancialBindings; runtime: typeof getIssuerRuntime; platform: typeof loadEventAsaasPlatformConfig; environment: typeof eventEnvironment }
export function createEventSplitCommerce(overrides: Partial<Dependencies> = {}) {
  const d = { read: query, bindings: eventFinancialBindings, runtime: getIssuerRuntime, platform: loadEventAsaasPlatformConfig, environment: eventEnvironment, ...overrides };
  async function prepareReceiver(org: string, event: any): Promise<EventReceiver> {
    const binding = await d.bindings.resolve(org, event), environment = d.environment();
    const [runtime, platform] = await Promise.all([d.runtime(org, binding.recipient_id, environment as any), d.platform(environment as any)]);
    if (!platform.split_enabled || !runtime.charges_eligible || runtime.organization_id !== org || runtime.parent_account_id !== platform.account_id || runtime.account_id === platform.account_id || runtime.wallet_id === platform.wallet_id) return fail('EVENT_SPLIT_UNAVAILABLE', 'O recebimento com split precisa ser revisado.');
    return { id: binding.recipient_id, organization_id: org, provider: 'ASAAS', ownership_type: 'TENANT_SPLIT', account_id: runtime.account_id, secret_arn: '', enabled: 1, reservation_minutes: 15, max_pix_validity_minutes: 1440,
      split_context: { binding, runtime, platform } };
  }
  async function persistOrder(connection: any, receiver: EventReceiver, order: { id: string; event_id: string; campus_id: string | null }, settlement: EventSettlementSnapshot) {
    const context = receiver.split_context;
    if (receiver.ownership_type !== 'TENANT_SPLIT' || !context?.binding || !context.runtime || !context.platform) return fail('EVENT_SPLIT_CONTEXT_REQUIRED', 'As condições financeiras precisam ser atualizadas.');
    const { binding, runtime, platform } = context;
    await d.bindings.assertCurrent(connection, binding);
    const [rows]: any = await connection.query('SELECT r.revision,r.status AS registry_status,o.revision AS onboarding_revision,o.registry_revision,o.account_id,o.state FROM event_receiver_registry r INNER JOIN event_recipient_onboarding o ON o.organization_id=r.organization_id AND o.environment=r.environment AND o.recipient_id=r.id WHERE r.organization_id = ? AND r.environment = ? AND r.id = ? FOR UPDATE', [receiver.organization_id, binding.environment, receiver.id]);
    if (rows.length !== 1 || rows[0].state !== 'PROVISIONED' || rows[0].registry_status !== 'SUBMITTED' || rows[0].account_id !== runtime.account_id || Number(rows[0].onboarding_revision) !== Number(runtime.onboarding_revision) || Number(rows[0].revision) !== Number(runtime.registry_revision) || Number(rows[0].registry_revision) !== Number(rows[0].revision)) throw new EventCommerceError(409, 'EVENT_RECIPIENT_CHANGED', 'O cadastro de recebimento mudou. Atualize antes de comprar.');
    const snapshot = { version: 1, kind: 'CHARGE_PIX', commission_bps: settlement.platform_fee_bps, policy_revision: settlement.policy_revision, binding, recipient_registry_revision: Number(rows[0].revision), onboarding_revision: Number(rows[0].onboarding_revision), issuer_account_id: runtime.account_id, issuer_wallet_id: runtime.wallet_id, platform_wallet_id: platform.wallet_id, gross_cents: settlement.gross_cents, platform_fee_cents: settlement.platform_fee_cents, organizer_due_cents: settlement.church_net_cents };
    await connection.query('INSERT INTO event_order_financials(organization_id,environment,order_id,campus_id,event_id,recipient_id,registry_revision,onboarding_revision,issuer_account_id,issuer_wallet_id,platform_wallet_id,binding_id,binding_revision,gross_cents,platform_fee_cents,organizer_due_cents,snapshot_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [receiver.organization_id, binding.environment, order.id, order.campus_id, order.event_id, receiver.id, Number(rows[0].revision), Number(rows[0].onboarding_revision), runtime.account_id, runtime.wallet_id, platform.wallet_id, binding.binding_id, binding.binding_revision, settlement.gross_cents, settlement.platform_fee_cents, settlement.church_net_cents, JSON.stringify(snapshot)]);
  }
  async function receiverForOrder(org: string, order: any): Promise<EventReceiver | null> {
    const environment = d.environment(), records = (await d.read('SELECT recipient_id,issuer_account_id FROM event_order_financials WHERE organization_id = ? AND environment = ? AND order_id = ?', [org, environment, order.id])).rows;
    if (records.length !== 1 || records[0].recipient_id !== order.receiver_id) return null;
    const frozen = records[0];
    const [runtime, platform] = await Promise.all([d.runtime(org, frozen.recipient_id, environment as any, { forExistingOrder: true, expectedAccountId: frozen.issuer_account_id }), d.platform(environment as any)]);
    if (runtime.organization_id !== org || runtime.account_id !== frozen.issuer_account_id || runtime.parent_account_id !== platform.account_id) return fail('EVENT_ISSUER_CHANGED', 'A conta emissora original precisa ser conciliada.');
    return { id: frozen.recipient_id, organization_id: org, provider: 'ASAAS', ownership_type: 'TENANT_SPLIT', account_id: runtime.account_id, secret_arn: '', enabled: 1, reservation_minutes: 15, split_context: { runtime, platform } };
  }
  return { prepareReceiver, persistOrder, receiverForOrder };
}
export const eventSplitCommerce = createEventSplitCommerce();
