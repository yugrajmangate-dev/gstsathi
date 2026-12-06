import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gstinCheckChar, validateGstin } from '../src/core/gstin.js';
import { normalizeInvoiceNo, reconcile, type Invoice } from '../src/core/reconcile.js';

const make = (first13: string) => first13 + 'Z' + gstinCheckChar(first13 + 'Z');
const SUPPLIER_A = make('27AAPFU0939F1');
const SUPPLIER_B = make('29ABCDE1234F1');

test('a GSTIN with a correct check digit is valid', () => {
  const r = validateGstin(SUPPLIER_A.toLowerCase());
  assert.equal(r.valid, true);
  if (r.valid) {
    assert.equal(r.stateCode, '27');
    assert.equal(r.pan, 'AAPFU0939F');
  }
});

test('a one-character typo in a GSTIN is caught by the check digit', () => {
  const typo = SUPPLIER_A.slice(0, 5) + (SUPPLIER_A[5] === 'X' ? 'Y' : 'X') + SUPPLIER_A.slice(6);
  const r = validateGstin(typo);
  assert.equal(r.valid, false);
});

test('bad format and unknown state codes are rejected with a reason', () => {
  assert.deepEqual(validateGstin('1234'), { valid: false, reason: 'Wrong format (expected 15 characters like 27AAPFU0939F1ZV)' });
  const r = validateGstin(make('99AAPFU0939F1'));
  assert.equal(r.valid, false);
});

test('invoice numbers written differently normalize to the same key', () => {
  assert.equal(normalizeInvoiceNo('INV/0042/2024-25'), normalizeInvoiceNo('inv-42/24-25'));
  assert.notEqual(normalizeInvoiceNo('INV/42'), normalizeInvoiceNo('INV/43'));
});

const inv = (over: Partial<Invoice>): Invoice => ({
  supplierGstin: SUPPLIER_A, invoiceNo: 'INV/1', invoiceDate: '2026-11-05', taxableValue: 10000, igst: 0, cgst: 900, sgst: 900, ...over,
});

test('reconciliation classifies every case and totals the credit at risk', () => {
  const books = [
    inv({ invoiceNo: 'INV/0001/2026-27' }), // matched
    inv({ invoiceNo: 'INV/2', cgst: 1800, sgst: 1800, taxableValue: 20000 }), // 2B shows a lower amount
    inv({ invoiceNo: 'INV/3', invoiceDate: '2026-11-07' }), // date differs only
    inv({ invoiceNo: 'INV/45', supplierGstin: SUPPLIER_B, igst: 1800, cgst: 0, sgst: 0 }), // typo in 2B number
    inv({ invoiceNo: 'INV/9' }), // supplier never filed
  ];
  const gstr2b = [
    inv({ invoiceNo: 'inv-1/26-27' }),
    inv({ invoiceNo: 'INV/2', cgst: 900, sgst: 900, taxableValue: 10000 }),
    inv({ invoiceNo: 'INV/3' }),
    inv({ invoiceNo: 'INV/46', supplierGstin: SUPPLIER_B, igst: 1800, cgst: 0, sgst: 0 }),
    inv({ invoiceNo: 'INV/77' }), // not in books
  ];
  const { results, summary } = reconcile(books, gstr2b);
  assert.deepEqual(results.map((r) => r.status), ['matched', 'amount_mismatch', 'date_mismatch', 'probable_match', 'missing_in_2b', 'missing_in_books']);
  assert.deepEqual(summary.counts, { matched: 1, amount_mismatch: 1, date_mismatch: 1, probable_match: 1, missing_in_2b: 1, missing_in_books: 1 });
  // at risk: 1800 (INV/2 shortfall) + 1800 (probable match until confirmed) + 1800 (INV/9 not filed)
  assert.equal(summary.itcAtRisk, 5400);
  // eligible: 1800 (matched) + 1800 (INV/2 lower of two) + 1800 (date mismatch only)
  assert.equal(summary.eligibleItc, 5400);
});

test('an invoice is never matched twice', () => {
  const { results } = reconcile([inv({}), inv({})], [inv({})]);
  assert.deepEqual(results.map((r) => r.status), ['matched', 'missing_in_2b']);
});

test('monthly bills with the same amount are not paired as typos', () => {
  const { results } = reconcile(
    [inv({ invoiceNo: 'RENT/11', invoiceDate: '2026-11-01' })],
    [inv({ invoiceNo: 'RENT/10', invoiceDate: '2026-10-01' })],
  );
  assert.deepEqual(results.map((r) => r.status), ['missing_in_2b', 'missing_in_books']);
});

test('an exact match later in the books wins over an earlier typo match', () => {
  // DL/76 was never filed by the supplier; DL/77 was. Same supplier, date and amount.
  const { results } = reconcile([inv({ invoiceNo: 'DL/76' }), inv({ invoiceNo: 'DL/77' })], [inv({ invoiceNo: 'DL/77' })]);
  assert.deepEqual(results.map((r) => `${r.books?.invoiceNo}:${r.status}`), ['DL/76:missing_in_2b', 'DL/77:matched']);
});
