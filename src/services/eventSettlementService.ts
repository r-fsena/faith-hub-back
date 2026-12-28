import { query } from '../db';
import { EventCommerceError } from '../config/eventCommerce';
import { eventEnvironment } from './eventFeatureService';

export interface EventSettlementPolicy { environment: string; revision: number; platform_fee_bps: number; enabled: boolean }
export interface EventSettlementSnapshot {
  schema_version: 1; environment: string; policy_revision: number; platform_fee_bps: number;
  gross_cents: number; platform_fee_cents: number; church_net_cents: number;
  items: { amount_cents: number; platform_fee_cents: number; church_net_cents: number }[];
}
/** Environment-wide commercial policy. Only the platform administrator can change it. */
export async function loadEventSettlementPolicy(_organizationId: string): Promise<EventSettlementPolicy> {
  const { rows } = await query('SELECT revision,platform_fee_bps,enabled FROM event_platform_policies WHERE organization_id = ? AND environment = ?', ['global', eventEnvironment()]);
  const p = rows[0];
  if (!p || !Number(p.enabled) || !Number.isInteger(p.platform_fee_bps) || p.platform_fee_bps < 0 || p.platform_fee_bps > 10000) throw new EventCommerceError(503, 'EVENT_COLLECTION_POLICY_REQUIRED', 'O recebimento e o percentual da igreja precisam ser configurados pela plataforma.');
  return { environment: eventEnvironment(), revision: Number(p.revision), platform_fee_bps: p.platform_fee_bps, enabled: true };
}
export function buildEventSettlementSnapshot(policy: EventSettlementPolicy, amounts: number[]): EventSettlementSnapshot {
  if (!Number.isInteger(policy.platform_fee_bps) || policy.platform_fee_bps < 0 || policy.platform_fee_bps > 10000 || !amounts.length || amounts.some(n => !Number.isSafeInteger(n) || n < 0)) throw new EventCommerceError(400, 'INVALID_SETTLEMENT', 'Condições financeiras inválidas.');
  const gross = amounts.reduce((a,b)=>a+b,0);
  if (!Number.isSafeInteger(gross) || !Number.isSafeInteger(gross*policy.platform_fee_bps)) throw new EventCommerceError(400, 'INVALID_SETTLEMENT', 'Valor inválido.');
  const fee = Math.round(gross*policy.platform_fee_bps/10000);
  const shares = amounts.map(amount=>Math.floor(amount*policy.platform_fee_bps/10000));
  const ranking = amounts.map((amount,i)=>({i,remainder:amount*policy.platform_fee_bps%10000})).sort((a,b)=>b.remainder-a.remainder||a.i-b.i);
  const remaining = fee-shares.reduce((a,b)=>a+b,0);
  for(let i=0;i<remaining;i++) shares[ranking[i].i]++;
  return { schema_version:1,environment:policy.environment,policy_revision:policy.revision,platform_fee_bps:policy.platform_fee_bps,gross_cents:gross,platform_fee_cents:fee,church_net_cents:gross-fee,
    items:amounts.map((amount,i)=>({amount_cents:amount,platform_fee_cents:shares[i],church_net_cents:amount-shares[i]})) };
}
export async function persistEventSettlement(connection: any, org: string, order: string, snapshot: EventSettlementSnapshot, itemIds: string[]) {
  if(itemIds.length!==snapshot.items.length) throw new EventCommerceError(409,'SETTLEMENT_ITEMS_MISMATCH','Confira os itens da compra.');
  await connection.query(`INSERT INTO event_order_settlements(organization_id,order_id,environment,policy_revision,platform_fee_bps,gross_cents,platform_fee_cents,church_net_cents,status) VALUES(?,?,?,?,?,?,?,?,'PENDING')`,
    [org,order,snapshot.environment,snapshot.policy_revision,snapshot.platform_fee_bps,snapshot.gross_cents,snapshot.platform_fee_cents,snapshot.church_net_cents]);
  for(let i=0;i<itemIds.length;i++) {
    const item=snapshot.items[i];
    await connection.query("INSERT INTO event_item_settlements(organization_id,item_id,order_id,gross_cents,platform_fee_cents,church_net_cents,status) VALUES(?,?,?,?,?,?,'PENDING')",[org,itemIds[i],order,item.amount_cents,item.platform_fee_cents,item.church_net_cents]);
  }
}
export async function confirmEventSettlement(connection: any, org: string, order: string, paymentId: string, gatewayCostCents?: number) {
  const cost = Number.isSafeInteger(gatewayCostCents) && gatewayCostCents! >= 0 ? gatewayCostCents : null;
  await connection.query("UPDATE event_order_settlements SET status='PAID',payment_id=?,gateway_cost_cents=COALESCE(gateway_cost_cents,?),confirmed_at=UTC_TIMESTAMP(3) WHERE organization_id = ? AND order_id = ? AND status='PENDING'",[paymentId,cost,org,order]);
  await connection.query("UPDATE event_item_settlements SET status='PAID' WHERE organization_id = ? AND order_id = ? AND status='PENDING'",[org,order]);
}
export async function holdEventSettlement(connection: any, org: string, order: string) {
  await connection.query("UPDATE event_order_settlements SET status='HELD_FOR_REVIEW' WHERE organization_id = ? AND order_id = ? AND status IN ('PAID','PENDING','PARTIALLY_REFUNDED')",[org,order]);
}
/** An unpaid, authoritatively closed charge creates no receivable. Never cancels a paid ledger. */
export async function cancelEventSettlement(connection: any, org: string, order: string) {
  await connection.query("UPDATE event_order_settlements SET status='CANCELLED' WHERE organization_id = ? AND order_id = ? AND status='PENDING'", [org, order]);
  await connection.query("UPDATE event_item_settlements SET status='CANCELLED' WHERE organization_id = ? AND order_id = ? AND status='PENDING'", [org, order]);
}
/** Reverse the original item allocation only after a verified monetary refund. */
export async function refundEventSettlementItem(connection: any, org: string, order: string, itemId: string) {
  await connection.query("UPDATE event_item_settlements SET status='REFUNDED' WHERE organization_id = ? AND order_id = ? AND item_id = ? AND status IN ('PAID','PENDING')",[org,order,itemId]);
  await connection.query(`UPDATE event_order_settlements s SET
    refunded_gross_cents=(SELECT COALESCE(SUM(i.gross_cents),0) FROM event_item_settlements i WHERE i.organization_id = ? AND i.order_id = ? AND i.status='REFUNDED'),
    refunded_fee_cents=(SELECT COALESCE(SUM(i.platform_fee_cents),0) FROM event_item_settlements i WHERE i.organization_id = ? AND i.order_id = ? AND i.status='REFUNDED'),
    status=CASE WHEN (SELECT COUNT(*) FROM event_item_settlements i WHERE i.organization_id = ? AND i.order_id = ? AND i.status!='REFUNDED')=0 THEN 'REFUNDED' WHEN s.status='HELD_FOR_REVIEW' THEN 'HELD_FOR_REVIEW' ELSE 'PARTIALLY_REFUNDED' END
    WHERE s.organization_id = ? AND s.order_id = ?`,[org,order,org,order,org,order,org,order]);
}

export { eventSettlementSchemaStatements } from '../config/eventSettlementSchema';
