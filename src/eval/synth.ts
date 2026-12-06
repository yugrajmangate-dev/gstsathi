// Deterministic synthetic month of purchases with injected, labelled faults.
// Used to measure reconciliation quality (see src/eval/score.ts).
import { gstinCheckChar } from '../core/gstin.js';
import type { Invoice, MatchStatus } from '../core/reconcile.js';

export function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Dataset {
  books: Invoice[];
  gstr2b: Invoice[];
  truth: Map<string, MatchStatus>; // key: gstin|invoiceNo of the books invoice (or of the 2B one if books has none)
}

export { invoiceKey as caseKey } from '../core/reconcile.js';
import { invoiceKey as caseKey } from '../core/reconcile.js';

const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const OWN_STATE = '27'; // the buyer is in Maharashtra

export function synthesize(seed = 42, count = 300): Dataset {
  const r = rng(seed);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(r() * arr.length)]!;
  const suppliers = Array.from({ length: 15 }, () => {
    const pan = Array.from({ length: 5 }, () => pick(LETTERS)).join('') + String(1000 + Math.floor(r() * 9000)) + pick(LETTERS);
    const first14 = pick(['27', '27', '29', '24', '07', '33']) + pan + '1Z';
    return first14 + gstinCheckChar(first14);
  });

  const books: Invoice[] = [];
  const gstr2b: Invoice[] = [];
  const truth = new Map<string, MatchStatus>();

  for (let i = 0; i < count; i++) {
    const supplierGstin = pick(suppliers);
    const taxableValue = Math.round(1000 + r() * 99000);
    // GST 2.0 slabs (from 22 Sep 2025); 18% is the most common rate for B2B purchases.
    const tax = Math.round(taxableValue * pick([0.05, 0.18, 0.18, 0.4]) * 100) / 100;
    const inter = supplierGstin.slice(0, 2) !== OWN_STATE;
    const day = 1 + Math.floor(r() * 25);
    const inv: Invoice = {
      supplierGstin,
      invoiceNo: `INV/${1000 + i}/26-27`,
      invoiceDate: `2026-11-${String(day).padStart(2, '0')}`,
      taxableValue,
      igst: inter ? tax : 0,
      cgst: inter ? 0 : tax / 2,
      sgst: inter ? 0 : tax / 2,
    };
    const roll = r();
    if (roll < 0.7) {
      books.push(inv); gstr2b.push({ ...inv }); truth.set(caseKey(inv), 'matched');
    } else if (roll < 0.76) {
      // Supplier filed a lower amount (short-filed by 10%).
      const f = 0.9;
      books.push(inv);
      gstr2b.push({ ...inv, taxableValue: Math.round(taxableValue * f), igst: inv.igst * f, cgst: inv.cgst * f, sgst: inv.sgst * f });
      truth.set(caseKey(inv), 'amount_mismatch');
    } else if (roll < 0.81) {
      books.push(inv);
      gstr2b.push({ ...inv, invoiceDate: `2026-11-${String(day + 2).padStart(2, '0')}` });
      truth.set(caseKey(inv), 'date_mismatch');
    } else if (roll < 0.86) {
      // OCR-style typo in the number the supplier reported: digit 1 read as letter I.
      books.push(inv);
      gstr2b.push({ ...inv, invoiceNo: inv.invoiceNo.replace('/1', '/I') });
      truth.set(caseKey(inv), 'probable_match');
    } else if (roll < 0.92) {
      books.push(inv); truth.set(caseKey(inv), 'missing_in_2b');
    } else if (roll < 0.96) {
      // Twin bills: same supplier, day and amount, numbers one character apart; only the
      // second was filed. Guards against a typo match stealing the exact match.
      const twin = { ...inv, invoiceNo: inv.invoiceNo.replace('/26-27', 'A/26-27') };
      books.push(inv, twin);
      gstr2b.push({ ...twin });
      truth.set(caseKey(inv), 'missing_in_2b');
      truth.set(caseKey(twin), 'matched');
    } else {
      gstr2b.push(inv); truth.set(caseKey(inv), 'missing_in_books');
    }
  }
  return { books, gstr2b, truth };
}
