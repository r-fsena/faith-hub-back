const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, file);
const { simulateEventSplit } = require('../src/config/eventSplitSimulation.ts');
const input = (gross_cents, platform_fee_bps, gateway_deduction_cents, external_cost_cents = 0) => ({ gross_cents, platform_fee_bps, gateway_deduction_cents, external_cost_cents });

test('gross commercial commission preserves organizer due while Faith absorbs the gateway', () => {
  const result = simulateEventSplit(input(10000, 500, 200));
  assert.equal(result.kind, 'SIMULATION');
  assert.equal(result.platform_fee_cents, 500);
  assert.equal(result.organizer_due_cents, 9500);
  assert.equal(result.platform_cash_cents, 300);
  assert.equal(result.available_cents, 9800);
  assert.equal(result.funding_gap_cents, 0);
  assert.equal(result.cash_distribution_feasible, true);
  assert.equal(result.costs_covered, true);
});

test('insufficient commission exposes funding without reducing organizer entitlement', () => {
  const result = simulateEventSplit(input(10000, 100, 200));
  assert.equal(result.organizer_due_cents, 9900);
  assert.equal(result.platform_cash_cents, -100);
  assert.equal(result.funding_gap_cents, 100);
  assert.equal(result.cash_distribution_feasible, false);
  assert.equal(result.costs_covered, false);
});

test('distribution feasibility and final margin are independent when external costs exist', () => {
  const result = simulateEventSplit(input(10000, 500, 200, 400));
  assert.equal(result.cash_distribution_feasible, true);
  assert.equal(result.platform_cash_cents, 300);
  assert.equal(result.platform_result_cents, -100);
  assert.equal(result.costs_covered, false);
  assert.equal(result.funding_gap_cents, 0);
});

test('discounted caravan total and half-cent rounding match commercial snapshots', () => {
  assert.equal(simulateEventSplit(input(45000, 500, 200)).organizer_due_cents, 42750);
  assert.equal(simulateEventSplit(input(1, 5000, 0)).platform_fee_cents, 1);
  assert.equal(simulateEventSplit(input(1000, 375, 0)).platform_fee_cents, 38);
  assert.equal(simulateEventSplit(input(0, 500, 0)).organizer_due_cents, 0);
});

test('rejects ambiguous money, invalid rates and amounts beyond safe cent representation', () => {
  for (const value of [NaN, Infinity, -1, 1.5, '100', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => simulateEventSplit(input(value, 500, 0)));
    assert.throws(() => simulateEventSplit(input(10000, 500, value)));
    assert.throws(() => simulateEventSplit(input(10000, 500, 0, value)));
  }
  for (const bps of [-1, 10001, 1.5, NaN, '500']) assert.throws(() => simulateEventSplit(input(10000, bps, 0)));
  assert.throws(() => simulateEventSplit(input(100, 500, 101)));
  assert.throws(() => simulateEventSplit(input(Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER, 1)));
});

test('keeps exact arithmetic and conservation at safe integer limits', () => {
  for (const gross of [0, 1, 99, 1001, 1000000, Number.MAX_SAFE_INTEGER]) {
    for (const bps of [0, 1, 375, 500, 5000, 9999, 10000]) {
      const result = simulateEventSplit(input(gross, bps, Math.min(gross, 200)));
      assert.equal(BigInt(result.platform_fee_cents) + BigInt(result.organizer_due_cents), BigInt(gross));
      assert.equal(BigInt(result.organizer_due_cents) + BigInt(result.platform_cash_cents), BigInt(result.available_cents));
      assert.equal(result.platform_fee_cents, Number((BigInt(gross) * BigInt(bps) + 5000n) / 10000n));
    }
  }
});

