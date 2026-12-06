// Deterministic reconciliation of the purchase register ("books") against GSTR-2B.
// Agents call this as a tool; it never guesses, it classifies and explains.

export interface Invoice {
  supplierGstin: string;
  supplierName?: string;
  invoiceNo: string;
  invoiceDate: string; // ISO yyyy-mm-dd
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
}

export type MatchStatus = 'matched' | 'amount_mismatch' | 'date_mismatch' | 'probable_match' | 'missing_in_2b' | 'missing_in_books';

export interface MatchResult {
  status: MatchStatus;
  books?: Invoice;
  gstr2b?: Invoice;
  differences: string[];
  itcAtRisk: number; // tax credit that cannot be claimed safely until resolved
}

export interface Reconciliation {
  results: MatchResult[];
  summary: { eligibleItc: number; itcAtRisk: number; counts: Record<MatchStatus, number> };
}

const TOLERANCE = 1; // rupees, for rounding differences

export const totalTax = (inv: Invoice) => inv.igst + inv.cgst + inv.sgst;

// "INV/0042/24-25", "inv-42/2024-25" and "INV 42 24 25" normalize to comparable keys.
export function normalizeInvoiceNo(no: string): string {
  return no
    .toUpperCase()
    .replace(/20(\d{2})-(\d{2})/g, '$1$2') // 2024-25 -> 2425
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.replace(/^0+(?=\d)/, ''))
    .join('');
}

export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

export function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

function compare(books: Invoice, g: Invoice): string[] {
  const diffs: string[] = [];
  for (const field of ['taxableValue', 'igst', 'cgst', 'sgst'] as const) {
    if (Math.abs(books[field] - g[field]) > TOLERANCE) diffs.push(`${field}: books ${books[field]} vs 2B ${g[field]}`);
  }
  return diffs;
}

export function reconcile(books: Invoice[], gstr2b: Invoice[]): Reconciliation {
  const unused = new Set(gstr2b.map((_, i) => i));
  const results: MatchResult[] = [];

  for (const b of books) {
    const sameSupplier = [...unused].filter((i) => gstr2b[i]!.supplierGstin === b.supplierGstin);
    const key = normalizeInvoiceNo(b.invoiceNo);
    const exact = sameSupplier.find((i) => normalizeInvoiceNo(gstr2b[i]!.invoiceNo) === key);

    if (exact !== undefined) {
      unused.delete(exact);
      const g = gstr2b[exact]!;
      const diffs = compare(b, g);
      if (diffs.length) {
        results.push({ status: 'amount_mismatch', books: b, gstr2b: g, differences: diffs, itcAtRisk: Math.max(0, totalTax(b) - totalTax(g)) });
      } else if (b.invoiceDate !== g.invoiceDate) {
        results.push({ status: 'date_mismatch', books: b, gstr2b: g, differences: [`date: books ${b.invoiceDate} vs 2B ${g.invoiceDate}`], itcAtRisk: 0 });
      } else {
        results.push({ status: 'matched', books: b, gstr2b: g, differences: [], itcAtRisk: 0 });
      }
      continue;
    }

    // Fuzzy: same supplier and amounts, dates within 3 days, and invoice numbers that differ
    // by a typo (1 edit for short numbers, 2 for long ones). Dates keep monthly bills with
    // identical amounts (rent, subscriptions) from being paired with each other.
    const maxEdits = key.length >= 8 ? 2 : 1;
    const fuzzy = sameSupplier.find((i) => {
      const g = gstr2b[i]!;
      return (
        editDistance(normalizeInvoiceNo(g.invoiceNo), key) <= maxEdits &&
        daysBetween(b.invoiceDate, g.invoiceDate) <= 3 &&
        compare(b, g).length === 0
      );
    });
    if (fuzzy !== undefined) {
      unused.delete(fuzzy);
      const g = gstr2b[fuzzy]!;
      results.push({ status: 'probable_match', books: b, gstr2b: g, differences: [`invoice no: books ${b.invoiceNo} vs 2B ${g.invoiceNo}`], itcAtRisk: totalTax(b) });
      continue;
    }

    results.push({ status: 'missing_in_2b', books: b, differences: ['Supplier has not reported this invoice in GSTR-1'], itcAtRisk: totalTax(b) });
  }

  for (const i of unused) {
    results.push({ status: 'missing_in_books', gstr2b: gstr2b[i], differences: ['In GSTR-2B but not in your purchase register'], itcAtRisk: 0 });
  }

  const counts = { matched: 0, amount_mismatch: 0, date_mismatch: 0, probable_match: 0, missing_in_2b: 0, missing_in_books: 0 } as Record<MatchStatus, number>;
  let eligibleItc = 0;
  let itcAtRisk = 0;
  for (const r of results) {
    counts[r.status]++;
    itcAtRisk += r.itcAtRisk;
    if (r.books && (r.status === 'matched' || r.status === 'date_mismatch')) eligibleItc += totalTax(r.books);
    if (r.status === 'amount_mismatch' && r.books && r.gstr2b) eligibleItc += Math.min(totalTax(r.books), totalTax(r.gstr2b));
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return { results, summary: { eligibleItc: round(eligibleItc), itcAtRisk: round(itcAtRisk), counts } };
}
