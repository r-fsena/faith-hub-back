import { EventPaymentInboxProcessor, createEventPaymentInboxService } from '../services/eventPaymentInboxService';

/** Called only by an explicitly tenant-scoped scheduler; no public maintenance HTTP endpoint. */
export function createEventPaymentWorker(dependencies: { inbox: Pick<ReturnType<typeof createEventPaymentInboxService>, 'processBatch'>; process: EventPaymentInboxProcessor }) {
  return async (event: { organization_id: string; limit?: number }) => {
    const result = await dependencies.inbox.processBatch(event.organization_id, dependencies.process, event.limit ?? 20);
    const counts: Record<string, number> = {};
    for (const item of result.results) counts[item.status] = (counts[item.status] || 0) + 1;
    // No sale feature gate: switching off new sales must not abandon existing financial obligations.
    console.info('Event payment inbox batch completed', { organization_id: result.organization_id, environment: result.environment, count: result.results.length, counts });
    return result;
  };
}
