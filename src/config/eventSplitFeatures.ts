/** A separate rollout contract: never modify the checksums of earlier migrations. */
export const EVENT_SPLIT_FEATURES: Record<string, string> = {
  'events.recipient_onboarding': 'Credenciamento e acompanhamento cadastral dos recebedores de eventos',
  'events.financial_bindings': 'Vínculo financeiro por organização, unidade e evento',
  'events.split_payments': 'Cobranças Pix de eventos com comissão distribuída por split',
  'events.payment_inbox': 'Recebimento durável e conciliação assíncrona de pagamentos de eventos',
};
