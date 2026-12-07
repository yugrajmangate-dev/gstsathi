// Intake agent: invoice images or PDFs -> validated invoices, or the human review queue.
// The model only reads the document; every value is then checked by deterministic rules.
import { validateInvoice, type ExtractedInvoice, type Finding } from '../core/rules.js';
import { LlmError } from '../llm/provider.js';
import type { AgentContext } from './context.js';

export interface InvoiceDocument {
  id: string;
  name?: string; // file name, for people
  mimeType: string;
  base64: string;
}

export type AcceptedInvoice = ExtractedInvoice & { documentId: string; findings: Finding[] };

export interface ReviewItem {
  documentId: string;
  invoice: ExtractedInvoice | null;
  findings: Finding[];
}

export interface IntakeOutput {
  invoices: AcceptedInvoice[];
  review: ReviewItem[];
}

export const MIN_CONFIDENCE = 0.8;

export const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    supplierGstin: { type: 'string', description: '15-character GSTIN of the seller' },
    supplierName: { type: 'string' },
    buyerGstin: { type: 'string', description: 'GSTIN of the buyer, if printed' },
    invoiceNo: { type: 'string' },
    invoiceDate: { type: 'string', description: 'Invoice date as YYYY-MM-DD' },
    description: { type: 'string', description: 'Short summary of what was bought' },
    taxableValue: { type: 'number' },
    igst: { type: 'number' },
    cgst: { type: 'number' },
    sgst: { type: 'number' },
    confidence: { type: 'number', description: 'From 0 to 1: how sure you are that every field was read correctly' },
  },
  required: ['supplierGstin', 'invoiceNo', 'invoiceDate', 'taxableValue', 'igst', 'cgst', 'sgst', 'confidence'],
};

const SYSTEM =
  'You read Indian GST tax invoices. Copy values exactly as printed. Never guess a GSTIN or an amount: ' +
  'if a field is unreadable, return an empty string or 0 and lower the confidence. Dates as YYYY-MM-DD. ' +
  'Amounts as plain numbers in rupees.';

const num = (v: unknown): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && v.trim()) return Number(v.replace(/[₹,\s]/g, ''));
  return NaN;
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

// Model output is untrusted: coerce it into an invoice or reject it.
export function coerceExtraction(raw: unknown): (ExtractedInvoice & { confidence: number }) | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const amounts = [num(r.taxableValue), num(r.igst ?? 0), num(r.cgst ?? 0), num(r.sgst ?? 0)];
  const invoiceNo = str(r.invoiceNo);
  const invoiceDate = str(r.invoiceDate);
  if (!invoiceNo || !/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) || amounts.some((n) => Number.isNaN(n) || n < 0)) return null;
  const [taxableValue, igst, cgst, sgst] = amounts as [number, number, number, number];
  return {
    supplierGstin: str(r.supplierGstin).toUpperCase(),
    supplierName: str(r.supplierName) || undefined,
    buyerGstin: str(r.buyerGstin).toUpperCase() || undefined,
    invoiceNo,
    invoiceDate,
    description: str(r.description) || undefined,
    taxableValue,
    igst,
    cgst,
    sgst,
    confidence: Math.min(1, Math.max(0, num(r.confidence) || 0)),
  };
}

export async function runIntake(documents: InvoiceDocument[], ctx: AgentContext): Promise<IntakeOutput> {
  const out: IntakeOutput = { invoices: [], review: [] };
  for (const doc of documents) {
    let raw: unknown;
    try {
      raw = await ctx.llm.json({
        task: 'extract-invoice',
        system: SYSTEM,
        prompt: 'Extract the fields of this invoice.',
        schema: EXTRACTION_SCHEMA,
        images: [{ mimeType: doc.mimeType, base64: doc.base64 }],
      });
    } catch (err) {
      // Rate limits and outages fail the step so the orchestrator retries it; a file the
      // model rejects goes to a person instead of stopping the whole month.
      if (err instanceof LlmError && err.retryable) throw err;
      const message = err instanceof Error ? err.message : String(err);
      out.review.push({ documentId: doc.id, invoice: null, findings: [{ rule: 'unreadable', severity: 'error', message: 'The model could not read this file; enter the invoice by hand.' }] });
      ctx.log('intake.model-error', { documentId: doc.id, message: message.slice(0, 200) });
      continue;
    }
    const extracted = coerceExtraction(raw);
    if (!extracted) {
      out.review.push({ documentId: doc.id, invoice: null, findings: [{ rule: 'unreadable', severity: 'error', message: 'Could not read the invoice fields; enter them by hand.' }] });
      ctx.log('intake.unreadable', { documentId: doc.id });
      continue;
    }
    const { confidence, ...invoice } = extracted;
    const findings = validateInvoice(invoice, { buyerGstin: ctx.business.gstin, period: ctx.period, today: ctx.today });
    if (confidence < MIN_CONFIDENCE) {
      findings.push({ rule: 'low-confidence', severity: 'warning', message: `Read with ${Math.round(confidence * 100)}% confidence; check the fields.` });
    }
    const needsReview = confidence < MIN_CONFIDENCE || findings.some((f) => f.severity === 'error');
    if (needsReview) out.review.push({ documentId: doc.id, invoice, findings });
    else out.invoices.push({ ...invoice, documentId: doc.id, findings });
    ctx.log('intake.read', { documentId: doc.id, invoiceNo: invoice.invoiceNo, confidence, findings: findings.map((f) => f.rule), needsReview });
  }
  return out;
}
