// Follow-up agent: one draft per supplier whose filings hold back your credit.
// Drafts are never sent automatically; a person approves each one. A model draft is
// used only if it names every invoice and, for Hindi or Marathi, is written in Devanagari
// (the model is asked once more if not); otherwise a plain template is used.
import { round2 } from '../core/money.js';
import { LlmError } from '../llm/provider.js';
import type { ComplianceItem, ComplianceOutput } from './compliance.js';
import type { AgentContext, Language } from './context.js';

const SUPPLIER_RULES = new Set(['not-in-2b', 'number-mismatch', 'amount-mismatch']);
const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', hi: 'Hindi', mr: 'Marathi' };
// The model sometimes writes a Hindi or Marathi draft in Latin letters, or in English.
const MIN_DEVANAGARI_SHARE = 0.5;
const SCRIPT_REMINDER =
  'Your last draft was not in Devanagari script. Write the whole message in Devanagari; ' +
  'only names, invoice numbers and GST terms may stay in Latin letters.';

export interface FollowUpDraft {
  supplierGstin: string;
  supplierName?: string;
  language: Language;
  subject: string;
  body: string;
  invoices: string[];
  atRisk: number;
  source: 'model' | 'template';
  status: 'draft';
}

const DRAFT_SCHEMA = {
  type: 'object',
  properties: { subject: { type: 'string' }, body: { type: 'string' } },
  required: ['subject', 'body'],
};

type ModelDraft = { subject?: string; body?: string };

const supplierIssues = (item: ComplianceItem) => item.assessment.reasons.filter((r) => SUPPLIER_RULES.has(r.rule));

// Share of Devanagari among the letters of a text, after removing what may stay in Latin
// letters: the given names and invoice numbers, and GST terms such as GSTR-2B.
export function devanagariShare(text: string, latinAllowed: string[] = []): number {
  let rest = text;
  for (const s of latinAllowed) if (s) rest = rest.split(s).join(' ');
  rest = rest.replace(/\bGST(?:IN|R-?\w+)?\b/g, ' ');
  const devanagari = rest.match(/[\u0900-\u097F]/g)?.length ?? 0;
  const latin = rest.match(/[A-Za-z]/g)?.length ?? 0;
  return devanagari + latin ? devanagari / (devanagari + latin) : 0;
}

export function templateDraft(items: ComplianceItem[], ctx: AgentContext): { subject: string; body: string } {
  const name = items[0]?.supplierName ?? 'Sir or Madam';
  const lines = items.map((i) => `- ${i.invoiceNo} dated ${i.invoiceDate}: ${supplierIssues(i).map((r) => r.message).join(' ')}`);
  return {
    subject: `GST follow-up for ${ctx.period}: ${items.length} invoice${items.length === 1 ? '' : 's'}`,
    body: [
      `Dear ${name},`,
      '',
      `While reconciling our GSTR-2B for ${ctx.period}, we found:`,
      ...lines,
      '',
      'Please file or amend these in your next GSTR-1 so that we can claim the input tax credit.',
      '',
      'Thank you,',
      ctx.business.name,
    ].join('\n'),
  };
}

export async function runFollowUps(
  compliance: ComplianceOutput,
  ctx: AgentContext,
  languages: Record<string, Language> = {},
): Promise<FollowUpDraft[]> {
  const bySupplier = new Map<string, ComplianceItem[]>();
  for (const item of compliance.items) {
    if (!supplierIssues(item).length) continue;
    bySupplier.set(item.supplierGstin, [...(bySupplier.get(item.supplierGstin) ?? []), item]);
  }

  const drafts: FollowUpDraft[] = [];
  for (const [gstin, items] of bySupplier) {
    const wanted = languages[gstin] ?? 'en';
    let draft = templateDraft(items, ctx);
    let source: FollowUpDraft['source'] = 'template';
    const system =
      `You write short, polite messages from an Indian small business to a supplier about GST filings. ` +
      `Write in ${LANGUAGE_NAMES[wanted]}${wanted === 'en' ? '' : ', in Devanagari script'}. ` +
      'Mention every invoice number exactly as given, and only the facts given. ' +
      'No threats and no legal claims. Sign off with the business name.';
    const ask = (reminder?: string) =>
      ctx.llm.json<ModelDraft>({
        task: 'draft-followup',
        system: reminder ? `${system} ${reminder}` : system,
        prompt: JSON.stringify({
          business: ctx.business.name,
          supplier: items[0]?.supplierName ?? gstin,
          period: ctx.period,
          invoices: items.map((i) => ({ invoiceNo: i.invoiceNo, invoiceDate: i.invoiceDate, issues: supplierIssues(i).map((r) => r.message) })),
        }),
        schema: DRAFT_SCHEMA,
      });
    const grounded = (answer: ModelDraft | null | undefined): answer is Required<ModelDraft> => {
      const body = answer?.body ?? '';
      return !!answer?.subject && !!body && items.every((i) => body.includes(i.invoiceNo));
    };
    const latinAllowed = [items[0]?.supplierName ?? '', ctx.business.name, ...items.map((i) => i.invoiceNo)];
    const inScript = (body: string) => wanted === 'en' || devanagariShare(body, latinAllowed) >= MIN_DEVANAGARI_SHARE;
    try {
      let answer = await ask();
      if (grounded(answer) && !inScript(answer.body)) {
        ctx.log('followup.wrong-script', { supplierGstin: gstin, language: wanted, willRetry: true });
        answer = await ask(SCRIPT_REMINDER);
        if (grounded(answer) && !inScript(answer.body)) {
          ctx.log('followup.wrong-script', { supplierGstin: gstin, language: wanted, willRetry: false });
        }
      }
      if (grounded(answer) && inScript(answer.body)) {
        draft = { subject: answer.subject, body: answer.body };
        source = 'model';
      } else if (!grounded(answer)) {
        ctx.log('followup.ungrounded', { supplierGstin: gstin });
      }
    } catch (err) {
      if (err instanceof LlmError && err.retryable) throw err;
      ctx.log('followup.model-unavailable', { supplierGstin: gstin, message: String(err) });
    }
    const atRisk = round2(items.reduce((sum, i) => sum + i.assessment.atRisk, 0));
    drafts.push({
      supplierGstin: gstin,
      supplierName: items[0]?.supplierName,
      language: source === 'model' ? wanted : 'en',
      ...draft,
      invoices: items.map((i) => i.invoiceNo),
      atRisk,
      source,
      status: 'draft',
    });
  }
  ctx.log('followup.done', { drafts: drafts.length, fromModel: drafts.filter((d) => d.source === 'model').length });
  return drafts;
}
