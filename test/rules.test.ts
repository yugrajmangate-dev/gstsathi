import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gstinCheckChar } from '../src/core/gstin.js';
import { reconcile, type Invoice } from '../src/core/reconcile.js';
import { assessItc, blockedCategoryFor, itcDeadline, ratesOn, validateInvoice } from '../src/core/rules.js';

const make = (first13: string) => first13 + 'Z' + gstinCheckChar(first13 + 'Z');
const BUYER = make('27BBBBB1111B1'); // Maharashtra
const LOCAL = make('27AAPFU0939F1'); // Maharashtra supplier
const KARNATAKA = make('29ABCDE1234F1');
const ctx = { buyerGstin: BUYER, period: '2026-11', today: '2026-12-07' };

const inv = (over: Partial<Invoice & { buyerGstin: string }> = {}) => ({
  supplierGstin: LOCAL, invoiceNo: 'INV/1', invoiceDate: '2026-11-05', taxableValue: 10000, igst: 0, cgst: 900, sgst: 900, ...over,
});

test('rate slabs follow the date of the invoice', () => {
  assert.deepEqual(ratesOn('2025-01-10'), [0, 0.25, 3, 5, 12, 18, 28]);
  assert.ok(ratesOn('2025-10-01').includes(40) && ratesOn('2025-10-01').includes(28) && !ratesOn('2025-10-01').includes(12));
  assert.deepEqual(ratesOn('2026-11-05'), [0, 0.25, 3, 5, 18, 40]);
});

test('a correct local 18% invoice passes validation', () => {
  assert.deepEqual(validateInvoice(inv({ buyerGstin: BUYER }), ctx), []);
});

test('place of supply, CGST/SGST split and buyer GSTIN are enforced', () => {
  const igstLocal = validateInvoice(inv({ igst: 1800, cgst: 0, sgst: 0 }), ctx).map((f) => f.rule);
  assert.ok(igstLocal.includes('place-of-supply'));
  const cgstInterstate = validateInvoice(inv({ supplierGstin: KARNATAKA }), ctx).map((f) => f.rule);
  assert.ok(cgstInterstate.includes('place-of-supply'));
  assert.ok(validateInvoice(inv({ cgst: 1000, sgst: 800 }), ctx).some((f) => f.rule === 'cgst-sgst'));
  assert.ok(validateInvoice(inv({ buyerGstin: make('27CCCCC2222C1') }), ctx).some((f) => f.rule === 'buyer-gstin'));
});

test('a 12% invoice dated after GST 2.0 is flagged, the same one in early 2025 is not', () => {
  const twelve = { cgst: 600, sgst: 600 };
  assert.ok(validateInvoice(inv(twelve), ctx).some((f) => f.rule === 'tax-rate'));
  const old = validateInvoice(inv({ ...twelve, invoiceDate: '2025-03-10' }), { ...ctx, period: '2025-03' });
  assert.ok(!old.some((f) => f.rule === 'tax-rate'));
});

test('dates in the future or outside the period are reported', () => {
  const rules = validateInvoice(inv({ invoiceDate: '2026-12-20' }), ctx).map((f) => `${f.rule}:${f.severity}`);
  assert.ok(rules.includes('future-date:error'));
  assert.ok(rules.includes('period:warning'));
});

test('ITC deadline is 30 November after the financial year, or the annual return if earlier', () => {
  assert.equal(itcDeadline('2026-11-05'), '2027-11-30');
  assert.equal(itcDeadline('2026-03-15'), '2026-11-30');
  assert.equal(itcDeadline('2026-03-15', '2026-10-20'), '2026-10-20');
});

test('blocked credits respect the business sector exception', () => {
  assert.equal(blockedCategoryFor('Team lunch at restaurant')?.section, '17(5)(b)(i)');
  assert.equal(blockedCategoryFor('Team lunch at restaurant', 'restaurant'), null);
  assert.equal(blockedCategoryFor('Diwali gifts for clients')?.id, 'gifts-samples');
  assert.equal(blockedCategoryFor('Cable and cardboard cartons'), null, 'no partial-word matches');
});

const results = (books: Invoice[], twoB: Invoice[]) => reconcile(books, twoB).results;

test('ITC verdicts: eligible, missing from 2B, mismatched, blocked, time-barred', () => {
  const today = '2026-12-07';
  const [matched] = results([inv()], [inv()]);
  assert.deepEqual(assessItc(matched!, { today, paidOn: '2026-11-20' }), { verdict: 'eligible', eligible: 1800, atRisk: 0, blocked: 0, reasons: [] });

  const [missing] = results([inv()], []);
  const m = assessItc(missing!, { today, paidOn: '2026-11-20' });
  assert.equal(m.verdict, 'at_risk');
  assert.equal(m.atRisk, 1800);
  assert.equal(m.reasons[0]!.section, '16(2)(aa)');

  const [short] = results([inv()], [inv({ cgst: 450, sgst: 450, taxableValue: 5000 })]);
  const s = assessItc(short!, { today, paidOn: '2026-11-20' });
  assert.deepEqual([s.verdict, s.eligible, s.atRisk], ['at_risk', 900, 900]);

  const [lunch] = results([inv()], [inv()]);
  assert.equal(assessItc(lunch!, { today, paidOn: '2026-11-20', description: 'Client dinner, catering' }).verdict, 'blocked');

  const [old] = results([inv({ invoiceDate: '2024-05-01' })], [inv({ invoiceDate: '2024-05-01' })]);
  const o = assessItc(old!, { today, paidOn: '2024-05-10' });
  assert.deepEqual([o.verdict, o.blocked, o.reasons[0]!.section], ['blocked', 1800, '16(4)']);
});

test('unpaid after 180 days must be reversed, except under reverse charge', () => {
  const [r] = results([inv({ invoiceDate: '2026-05-01' })], [inv({ invoiceDate: '2026-05-01' })]);
  const unpaid = assessItc(r!, { today: '2026-12-07' });
  assert.equal(unpaid.verdict, 'at_risk');
  assert.ok(unpaid.reasons.some((x) => x.rule === 'payment-180-days' && x.message.includes('2026-10-28')));
  assert.equal(assessItc(r!, { today: '2026-12-07', reverseCharge: true }).verdict, 'eligible');
  assert.equal(assessItc(r!, { today: '2026-12-07', paidOn: '2026-06-01' }).verdict, 'eligible');
});

test('a purchase missing from the books is surfaced, not claimed', () => {
  const all = results([], [inv({ invoiceNo: 'X/1' })]);
  assert.equal(all.length, 1);
  const a = assessItc(all[0]!, { today: '2026-12-07' });
  assert.deepEqual([a.verdict, a.eligible, a.atRisk], ['at_risk', 0, 1800]);
});
