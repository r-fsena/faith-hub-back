const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

test('split-core migration is a pure disabled plan with an explicit earlier prerequisite', async () => {
  const original = Module._load, output = [], log = console.log;
  try {
    Module._load = function(name, ...rest) { if (/db-admin|mysql|secrets-manager/.test(name)) throw Error('A plan must not load database or cloud credentials'); return original.call(this, name, ...rest); };
    console.log = value => output.push(value);
    const migration = require('../migrate_event_split_core.cjs');
    await migration.main([]);
    const plan = JSON.parse(output[0]);
    assert.equal(plan.mode, 'PLAN_ONLY');
    assert.equal(plan.prerequisiteMigration, '20261226_001_event_receiver_registry');
    assert.equal(plan.statements.length, 6);
    assert.ok(plan.flags.every(flag => flag.is_enabled === false));
    assert.ok(plan.columns.some(column => column.table === 'event_orders' && column.name === 'payment_flow'));
    assert.equal(plan.providerAccountsCreated, false); assert.equal(plan.paymentsCreated, false); assert.equal(plan.schedulesEnabled, false);
    await assert.rejects(migration.main(['--apply', '--target=isolated']), /RECORDED_SCHEMA_AUTHORIZATION/);
    await assert.rejects(migration.main(['--apply']), /RECORDED_SCHEMA_AUTHORIZATION/);
    for (const file of ['eventFeatures.ts', 'eventRecipientFeatures.ts']) {
      const baseline = path.join('/private/tmp/faith-events-phase2-20261226/baseline/faith-hub-backend/src/config', file);
      // Local audit only: CI does not depend on temporary files from this workstation.
      if (fs.existsSync(baseline)) assert.equal(fs.readFileSync(path.join(__dirname, '../src/config', file), 'utf8'), fs.readFileSync(baseline, 'utf8'));
    }
  } finally { Module._load = original; console.log = log; }
});
