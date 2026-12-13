// Compliance agent: per invoice, how much credit is safe to claim, at risk or blocked.
// Deterministic rules decide. The model only suggests Section 17(5) categories for
// purchases the keyword rules do not recognise, and a suggestion only ever moves
// credit to "at risk" for a person to confirm; it never blocks credit by itself.
import { invoiceKey, type MatchStatus, type Reconciliation } from '../core/reconcile.js';
import { assessItc, BLOCKED_CATEGORIES, type Assessment } from '../core/rules.js';
import { LlmError } from '../llm/provider.js';
import type { AgentContext } from './context.js';

export interface ComplianceFacts {
  payments?: Record<string, string>; // invoice key -> date the supplier was paid
  descriptions?: Record<string, string>; // invoice key -> what was bought
  reverseCharge?: string[]; // invoice keys taxed under reverse charge
}

export interface ComplianceItem {
  key: string;
  supplierGstin: string;
  supplierName?: string;
  invoiceNo: string;
  invoiceDate: string;
  status: MatchStatus;
  assessment: Assessment;
}

export interface ComplianceOutput {
  items: ComplianceItem[];
  totals: { eligible: number; atRisk: number; blocked: number };
}

const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          category: { type: 'string', enum: [...BLOCKED_CATEGORIES.map((c) => c.id), 'none'] },
          reason: { type: 'string' },
        },
        required: ['key', 'category'],
      },
    },
  },
  required: ['items'],
};

const CLASSIFY_SYSTEM =
  "You classify business purchases under Section 17(5) of India's CGST Act (blocked input tax credit). " +
  'Answer "none" unless a purchase clearly falls in a category. Purchases used to make the same kind of ' +
  'supply as the business (for example food bought by a restaurant) are not blocked.';

type Suggestion = { id: string; reason: string };

async function suggestCategories(purchases: { key: string; description: string }[], ctx: AgentContext) {
  const suggestions = new Map<string, Suggestion>();
  if (!purchases.length) return suggestions;
  const answer = await ctx.llm.json<{ items?: { key?: string; category?: string; reason?: string }[] }>({
    task: 'classify-purchases',
    system: CLASSIFY_SYSTEM,
    prompt: JSON.stringify({
      sector: ctx.business.sector ?? 'general trade',
      categories: BLOCKED_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
      purchases,
    }),
    schema: CLASSIFY_SCHEMA,
  });
  const asked = new Set(purchases.map((p) => p.key));
  for (const item of answer?.items ?? []) {
    if (!item.key || !asked.has(item.key) || !BLOCKED_CATEGORIES.some((c) => c.id === item.category)) continue;
    suggestions.set(item.key, { id: item.category!, reason: item.reason ?? '' });
  }
  return suggestions;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export async function runCompliance(recon: Reconciliation, facts: ComplianceFacts, ctx: AgentContext): Promise<ComplianceOutput> {
  const descriptions = facts.descriptions ?? {};
  const rows = recon.results.map((r) => {
    const inv = (r.books ?? r.gstr2b)!;
    return { r, inv, key: invoiceKey(inv) };
  });

  const unrecognised = rows
    .filter(({ r, key }) => r.books && descriptions[key] && !BLOCKED_CATEGORIES.some((c) => c.pattern.test(descriptions[key]!)))
    .map(({ key }) => ({ key, description: descriptions[key]! }));

  let suggestions = new Map<string, Suggestion>();
  try {
    suggestions = await suggestCategories(unrecognised, ctx);
  } catch (err) {
    if (err instanceof LlmError && err.retryable) throw err; // the orchestrator retries the step
    ctx.log('compliance.classifier-unavailable', { message: String(err) });
  }

  const items: ComplianceItem[] = rows.map(({ r, inv, key }) => {
    const assessment = assessItc(r, {
      today: ctx.today,
      paidOn: facts.payments?.[key] ?? null,
      description: descriptions[key],
      sector: ctx.business.sector,
      reverseCharge: facts.reverseCharge?.includes(key),
    });
    const suggestion = suggestions.get(key);
    const category = suggestion && BLOCKED_CATEGORIES.find((c) => c.id === suggestion.id);
    if (category && assessment.verdict !== 'blocked') {
      assessment.atRisk = round2(assessment.atRisk + assessment.eligible);
      assessment.eligible = 0;
      assessment.verdict = 'at_risk';
      assessment.reasons.push({
        rule: 'possibly-blocked',
        severity: 'warning',
        section: category.section,
        message: `Possibly ${category.label.toLowerCase()} (Section ${category.section}), suggested by AI${suggestion.reason ? `: ${suggestion.reason.replace(/[.\s]+$/, '')}` : ''}. Confirm how it is used before claiming.`,
      });
    }
    return {
      key,
      supplierGstin: inv.supplierGstin,
      supplierName: inv.supplierName,
      invoiceNo: inv.invoiceNo,
      invoiceDate: inv.invoiceDate,
      status: r.status,
      assessment,
    };
  });

  const totals = { eligible: 0, atRisk: 0, blocked: 0 };
  for (const { assessment: a } of items) {
    totals.eligible += a.eligible;
    totals.atRisk += a.atRisk;
    totals.blocked += a.blocked;
  }
  const rounded = { eligible: round2(totals.eligible), atRisk: round2(totals.atRisk), blocked: round2(totals.blocked) };
  ctx.log('compliance.done', { ...rounded, aiSuggestions: suggestions.size });
  return { items, totals: rounded };
}
