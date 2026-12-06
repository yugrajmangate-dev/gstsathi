import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score } from '../src/eval/score.js';
import { synthesize } from '../src/eval/synth.js';
import { validateGstin } from '../src/core/gstin.js';

test('synthetic suppliers all have valid GSTINs', () => {
  const { books, gstr2b } = synthesize(7, 100);
  for (const inv of [...books, ...gstr2b]) assert.equal(validateGstin(inv.supplierGstin).valid, true);
});

test('reconciliation is exact on three different synthetic months', () => {
  for (const seed of [1, 42, 2026]) {
    const s = score(seed, 300);
    assert.equal(s.errors.length, 0, `seed ${seed}: ${JSON.stringify(s.errors.slice(0, 3))}`);
    for (const v of Object.values(s.perClass)) assert.ok(v.support > 0, 'every fault type is represented');
  }
});
