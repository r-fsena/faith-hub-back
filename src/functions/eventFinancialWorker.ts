import { commerceId } from '../config/eventCommerce';
import { eventFinancialReconciliation } from '../services/eventFinancialReconciliation';
import { eventCommerce } from '../services/eventCommerceService';

/** EventBridge target only. No public API route and no production schedule enabled by default. */
export async function eventFinancialWorker(event: { organization_id?: string; kind?: string }) {
  if (!commerceId(event?.organization_id) || event.organization_id === 'global') throw Error('EXPLICIT_EVENT_FINANCIAL_ORGANIZATION_REQUIRED');
  const org = event.organization_id!;
  if (event.kind === 'ACCOUNTS') {
    const { eventRecipientRefresh } = await import('../services/eventRecipientRefreshService');
    return eventRecipientRefresh.processBatch(org);
  }
  if (event.kind === 'PAYMENTS') return eventFinancialReconciliation.processBatch(org);
  if (event.kind === 'ORDERS') return eventCommerce.reconcileOrganization(org);
  throw Error('EXPLICIT_EVENT_FINANCIAL_JOB_KIND_REQUIRED');
}
