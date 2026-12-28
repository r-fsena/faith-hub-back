/** Economic simulation only: this never builds a gateway request or authorizes a payout. */
export interface EventSplitSimulationInput {
  gross_cents: number;
  platform_fee_bps: number;
  gateway_deduction_cents: number;
  external_cost_cents?: number;
}

export interface EventSplitSimulation {
  kind: 'SIMULATION';
  gross_cents: number;
  platform_fee_bps: number;
  platform_fee_cents: number;
  gateway_deduction_cents: number;
  external_cost_cents: number;
  available_cents: number;
  organizer_due_cents: number;
  platform_cash_cents: number;
  platform_result_cents: number;
  funding_gap_cents: number;
  cash_distribution_feasible: boolean;
  costs_covered: boolean;
}

const safeCents = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

export function simulateEventSplit(input: EventSplitSimulationInput): EventSplitSimulation {
  const external = input.external_cost_cents ?? 0;
  if (!safeCents(input.gross_cents) || !safeCents(input.gateway_deduction_cents)
    || !safeCents(external) || input.gateway_deduction_cents > input.gross_cents
    || !Number.isInteger(input.platform_fee_bps) || input.platform_fee_bps < 0 || input.platform_fee_bps > 10000) {
    throw new Error('Informe valores válidos em centavos e um percentual de 0 a 100%.');
  }
  const gross = BigInt(input.gross_cents);
  const deduction = BigInt(input.gateway_deduction_cents);
  const fee = (gross * BigInt(input.platform_fee_bps) + 5000n) / 10000n;
  const cash = fee - deduction;
  const result = cash - BigInt(external);
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (result < -limit) throw new Error('Os custos ultrapassam o limite de cálculo.');
  return {
    kind: 'SIMULATION',
    gross_cents: input.gross_cents,
    platform_fee_bps: input.platform_fee_bps,
    platform_fee_cents: Number(fee),
    gateway_deduction_cents: input.gateway_deduction_cents,
    external_cost_cents: external,
    available_cents: Number(gross - deduction),
    organizer_due_cents: Number(gross - fee),
    platform_cash_cents: Number(cash),
    platform_result_cents: Number(result),
    funding_gap_cents: Number(cash < 0n ? -cash : 0n),
    cash_distribution_feasible: cash >= 0n,
    costs_covered: result >= 0n,
  };
}
