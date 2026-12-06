// GST rules used by the intake and compliance agents.
// Encodes the law as of December 2026: GST 2.0 rates from 22 Sep 2025 (tobacco from
// 1 Feb 2026), ITC conditions of Section 16 and blocked credits of Section 17(5).
// Decision support, not legal advice; sources in docs/NOTES.md.
import { validateGstin } from './gstin.js';
import { daysBetween, totalTax, type Invoice, type MatchResult } from './reconcile.js';

export interface Finding {
  rule: string;
  severity: 'error' | 'warning' | 'info';
  section?: string;
  message: string;
}

// Rates in percent, by the date they took effect.
const RATE_TABLE: { from: string; rates: number[] }[] = [
  { from: '2017-07-01', rates: [0, 0.25, 3, 5, 12, 18, 28] },
  { from: '2025-09-22', rates: [0, 0.25, 3, 5, 18, 28, 40] }, // 28% stays for tobacco until 1 Feb 2026
  { from: '2026-02-01', rates: [0, 0.25, 3, 5, 18, 40] },
];

export function ratesOn(date: string): number[] {
  let rates = RATE_TABLE[0]!.rates;
  for (const row of RATE_TABLE) if (date >= row.from) rates = row.rates;
  return rates;
}

export const stateOf = (gstin: string) => gstin.slice(0, 2);
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface ExtractedInvoice extends Invoice {
  buyerGstin?: string;
  description?: string;
}

export interface ValidationContext {
  buyerGstin: string;
  period: string; // yyyy-mm being reconciled
  today: string; // yyyy-mm-dd
}

export function validateInvoice(inv: ExtractedInvoice, ctx: ValidationContext): Finding[] {
  const out: Finding[] = [];
  const supplier = validateGstin(inv.supplierGstin);
  if (!supplier.valid) out.push({ rule: 'supplier-gstin', severity: 'error', message: `Supplier GSTIN ${inv.supplierGstin}: ${supplier.reason}.` });
  if (inv.buyerGstin && inv.buyerGstin.toUpperCase() !== ctx.buyerGstin.toUpperCase()) {
    out.push({ rule: 'buyer-gstin', severity: 'error', message: `Billed to ${inv.buyerGstin}, not your GSTIN ${ctx.buyerGstin}. Only the GSTIN on the invoice can claim the credit.` });
  }
  if (inv.invoiceDate > ctx.today) out.push({ rule: 'future-date', severity: 'error', message: `Invoice date ${inv.invoiceDate} is in the future.` });
  if (!inv.invoiceDate.startsWith(ctx.period)) {
    out.push({ rule: 'period', severity: 'warning', message: `Invoice date ${inv.invoiceDate} is outside the ${ctx.period} period being reconciled.` });
  }

  const intraState = stateOf(inv.supplierGstin) === stateOf(ctx.buyerGstin);
  if (intraState && inv.igst > 0) {
    out.push({ rule: 'place-of-supply', severity: 'error', message: 'The supplier is in your state, so the invoice should charge CGST + SGST, not IGST.' });
  }
  if (!intraState && (inv.cgst > 0 || inv.sgst > 0)) {
    out.push({ rule: 'place-of-supply', severity: 'error', message: 'The supplier is in another state, so the invoice should charge IGST, not CGST + SGST.' });
  }
  if (Math.abs(inv.cgst - inv.sgst) > 1) {
    out.push({ rule: 'cgst-sgst', severity: 'error', message: `CGST (${inv.cgst}) and SGST (${inv.sgst}) should be equal.` });
  }

  if (inv.taxableValue > 0) {
    const tax = totalTax(inv);
    const allowed = ratesOn(inv.invoiceDate);
    const fits = allowed.some((r) => Math.abs((r / 100) * inv.taxableValue - tax) <= 1);
    if (!fits) {
      const rate = round2((tax / inv.taxableValue) * 100);
      out.push({
        rule: 'tax-rate',
        severity: 'warning',
        message: `Tax is ${rate}% of the taxable value, which is not a GST rate on ${inv.invoiceDate} (${allowed.join(', ')}%). Check the amounts, or whether the invoice mixes rates.`,
      });
    }
  }
  return out;
}

// Section 17(5): credit is blocked for these, unless the business supplies the same thing.
export interface BlockedCategory {
  id: string;
  section: string;
  label: string;
  pattern: RegExp;
  exemptSectors: string[];
}

export const BLOCKED_CATEGORIES: BlockedCategory[] = [
  { id: 'motor-vehicle', section: '17(5)(a)', label: 'Motor vehicle for personal transport', pattern: /\b(car|sedan|suv|hatchback|motor ?cycle|scooter|two[- ]wheeler)\b/i, exemptSectors: ['vehicle-dealer', 'transport', 'driving-school'] },
  { id: 'food-catering', section: '17(5)(b)(i)', label: 'Food, beverages or outdoor catering', pattern: /\b(food|meals?|lunch|dinner|catering|restaurant|snacks|beverages?)\b/i, exemptSectors: ['restaurant', 'catering'] },
  { id: 'beauty-health', section: '17(5)(b)(i)', label: 'Beauty treatment, health services or cosmetic surgery', pattern: /\b(salon|spa|beauty|cosmetic|plastic surgery|health ?check)\b/i, exemptSectors: ['salon', 'healthcare'] },
  { id: 'club-fitness', section: '17(5)(b)(ii)', label: 'Club, health or fitness centre membership', pattern: /\b(club membership|gym|fitness (centre|center))\b/i, exemptSectors: [] },
  { id: 'rent-a-cab', section: '17(5)(b)(i)', label: 'Rent-a-cab', pattern: /\b(cab|taxi|car rental|rent[- ]a[- ]cab)\b/i, exemptSectors: ['travel', 'transport'] },
  { id: 'insurance', section: '17(5)(b)(i)', label: 'Life or health insurance', pattern: /\b(life insurance|health insurance|mediclaim)\b/i, exemptSectors: ['insurance'] },
  { id: 'travel-benefit', section: '17(5)(b)(iii)', label: 'Leave or vacation travel for employees', pattern: /\b(leave travel|ltc|holiday package|vacation)\b/i, exemptSectors: ['travel'] },
  { id: 'construction', section: '17(5)(c)-(d)', label: 'Construction of immovable property on own account', pattern: /\b(construction|civil works?|works contract)\b/i, exemptSectors: ['construction'] },
  { id: 'gifts-samples', section: '17(5)(h)', label: 'Gifts or free samples', pattern: /\b(gifts?|free samples?)\b/i, exemptSectors: [] },
];

export function blockedCategoryFor(description: string, sector?: string): BlockedCategory | null {
  const hit = BLOCKED_CATEGORIES.find((c) => c.pattern.test(description));
  if (!hit || (sector && hit.exemptSectors.includes(sector))) return null;
  return hit;
}

// Indian financial year runs April to March.
export function financialYearEnd(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return `${month >= 4 ? year + 1 : year}-03-31`;
}

// Section 16(4): 30 November after the end of the financial year, or the annual return if earlier.
export function itcDeadline(invoiceDate: string, annualReturnFiledOn?: string): string {
  const statutory = `${financialYearEnd(invoiceDate).slice(0, 4)}-11-30`;
  return annualReturnFiledOn && annualReturnFiledOn < statutory ? annualReturnFiledOn : statutory;
}

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export type Verdict = 'eligible' | 'at_risk' | 'blocked';

export interface Assessment {
  verdict: Verdict;
  eligible: number;
  atRisk: number;
  blocked: number;
  reasons: Finding[];
}

export interface AssessContext {
  today: string;
  paidOn?: string | null; // date the supplier was paid, if paid
  description?: string; // what was bought
  sector?: string; // the buyer's business, for 17(5) exceptions
  reverseCharge?: boolean;
  annualReturnFiledOn?: string;
}

export function assessItc(r: MatchResult, ctx: AssessContext): Assessment {
  const reasons: Finding[] = [];
  const done = (verdict: Verdict, eligible: number, atRisk: number, blocked: number): Assessment => ({
    verdict,
    eligible: round2(eligible),
    atRisk: round2(atRisk),
    blocked: round2(blocked),
    reasons,
  });

  if (r.status === 'missing_in_books' || !r.books) {
    reasons.push({ rule: 'not-in-books', severity: 'warning', section: '16(2)', message: 'In your GSTR-2B but not in your purchase register. Record it if it is your purchase; if not, ask the supplier to correct their GSTR-1.' });
    return done('at_risk', 0, r.gstr2b ? totalTax(r.gstr2b) : 0, 0);
  }

  const inv = r.books;
  const tax = totalTax(inv);

  const category = blockedCategoryFor(ctx.description ?? '', ctx.sector);
  if (category) {
    reasons.push({ rule: 'blocked-credit', severity: 'error', section: category.section, message: `${category.label}: credit is blocked under Section ${category.section} unless an exception applies.` });
    return done('blocked', 0, 0, tax);
  }

  const deadline = itcDeadline(inv.invoiceDate, ctx.annualReturnFiledOn);
  if (ctx.today > deadline) {
    reasons.push({ rule: 'time-limit', severity: 'error', section: '16(4)', message: `Time-barred: credit for this invoice had to be claimed by ${deadline}.` });
    return done('blocked', 0, 0, tax);
  }

  let eligible = tax;
  let atRisk = 0;
  if (r.status === 'missing_in_2b') {
    eligible = 0;
    atRisk = tax;
    reasons.push({ rule: 'not-in-2b', severity: 'error', section: '16(2)(aa)', message: 'Not in your GSTR-2B: the supplier has not reported it in GSTR-1, so the credit cannot be claimed yet. Ask them to file it.' });
  } else if (r.status === 'probable_match') {
    eligible = 0;
    atRisk = tax;
    reasons.push({ rule: 'number-mismatch', severity: 'warning', section: '16(2)(aa)', message: `Probably the same invoice, but the supplier reported number ${r.gstr2b?.invoiceNo}. Confirm it and ask them to amend.` });
  } else if (r.status === 'amount_mismatch' && r.gstr2b) {
    const reported = totalTax(r.gstr2b);
    eligible = Math.min(tax, reported);
    atRisk = Math.max(0, tax - reported);
    reasons.push({ rule: 'amount-mismatch', severity: 'warning', section: '16(2)(aa)', message: `The supplier reported ₹${reported} tax against ₹${tax} in your books. Only ₹${round2(eligible)} is safe to claim until they amend.` });
  }

  if (!ctx.reverseCharge && !ctx.paidOn) {
    const due = addDays(inv.invoiceDate, 180);
    if (ctx.today > due) {
      atRisk += eligible;
      eligible = 0;
      reasons.push({ rule: 'payment-180-days', severity: 'error', section: '16(2) second proviso, Rule 37', message: `The supplier was not paid within 180 days (by ${due}). Reverse this credit in GSTR-3B Table 4(B)(2) with interest; re-claim it after paying.` });
    } else if (daysBetween(ctx.today, due) <= 15) {
      reasons.push({ rule: 'payment-due', severity: 'warning', section: '16(2) second proviso', message: `Pay the supplier by ${due} to keep this credit.` });
    }
  }
  if (daysBetween(ctx.today, deadline) <= 30) {
    reasons.push({ rule: 'deadline-near', severity: 'warning', section: '16(4)', message: `Claim by ${deadline} or the credit lapses.` });
  }

  return done(atRisk > 0 ? 'at_risk' : 'eligible', eligible, atRisk, 0);
}
