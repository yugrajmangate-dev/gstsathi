// The monthly GST close as an explicit agent graph:
// intake -> reconcile -> compliance -> follow-up -> report.
import { invoiceKey, reconcile, type Invoice, type MatchStatus, type Reconciliation } from '../core/reconcile.js';
import { runCompliance, type ComplianceOutput } from '../agents/compliance.js';
import type { AgentContext, Business, Language } from '../agents/context.js';
import { runFollowUps, type FollowUpDraft } from '../agents/followup.js';
import { runIntake, type IntakeOutput, type InvoiceDocument } from '../agents/intake.js';
import type { LlmProvider } from '../llm/provider.js';
import { runSteps, type RunOptions, type StepDef } from '../orchestrator/runner.js';
import type { RunStore } from '../orchestrator/store.js';

export interface MonthInput {
  period: string; // yyyy-mm
  today: string; // yyyy-mm-dd
  business: Business;
  books: Invoice[]; // purchase register rows already in the books
  documents: InvoiceDocument[]; // invoice images or PDFs to read
  gstr2b: Invoice[];
  payments?: Record<string, string>; // invoice key -> date paid
  descriptions?: Record<string, string>; // invoice key -> what was bought
  reverseCharge?: string[];
  supplierLanguages?: Record<string, Language>; // supplier GSTIN -> language for follow-ups
}

export interface MonthReport {
  period: string;
  invoicesInBooks: number;
  counts: Record<MatchStatus, number>;
  totals: { eligible: number; atRisk: number; blocked: number };
  reviewQueue: number;
  followUps: number;
  actions: string[];
}

export interface MonthState {
  input: MonthInput;
  intake?: IntakeOutput;
  reconciliation?: Reconciliation;
  compliance?: ComplianceOutput;
  followUps?: FollowUpDraft[];
  report?: MonthReport;
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function buildReport(state: MonthState): MonthReport {
  const { reconciliation, compliance, intake, followUps = [] } = state;
  const totals = compliance?.totals ?? { eligible: 0, atRisk: 0, blocked: 0 };
  const review = intake?.review.length ?? 0;
  const items = compliance?.items ?? [];
  const notInBooks = items.filter((i) => i.status === 'missing_in_books');
  const flagged = items.filter((i) => i.assessment.reasons.some((r) => r.rule === 'possibly-blocked'));
  const atRiskOf = (list: typeof items) => rupees(list.reduce((s, i) => s + i.assessment.atRisk, 0));
  const actions: string[] = [];
  if (review) actions.push(`Check ${review} invoice${review === 1 ? '' : 's'} in the review queue before they enter the books.`);
  if (notInBooks.length) {
    const one = notInBooks.length === 1;
    actions.push(
      `Check ${notInBooks.length} invoice${one ? ' that is' : 's that are'} in GSTR-2B but not in your books (${atRiskOf(notInBooks)} of credit); record ${one ? 'it if it is' : 'them if they are'} yours.`,
    );
  }
  if (followUps.length) actions.push(`Approve and send ${followUps.length} supplier follow-up${followUps.length === 1 ? '' : 's'} to recover ${rupees(followUps.reduce((s, f) => s + f.atRisk, 0))} of credit.`);
  if (flagged.length) {
    const one = flagged.length === 1;
    actions.push(`Confirm how ${flagged.length} purchase${one ? '' : 's'} flagged by AI ${one ? 'was' : 'were'} used (${atRiskOf(flagged)}) before claiming ${one ? 'it' : 'them'}.`);
  }
  if (totals.blocked) actions.push(`Do not claim ${rupees(totals.blocked)} of blocked or time-barred credit.`);
  if (totals.eligible) actions.push(`Claim ${rupees(totals.eligible)} of eligible credit in GSTR-3B for ${state.input.period}.`);
  return {
    period: state.input.period,
    invoicesInBooks: state.input.books.length + (intake?.invoices.length ?? 0),
    counts: reconciliation?.summary.counts ?? ({} as Record<MatchStatus, number>),
    totals,
    reviewQueue: review,
    followUps: followUps.length,
    actions,
  };
}

export const MONTH_STEPS: StepDef<MonthState, AgentContext>[] = [
  {
    name: 'intake',
    agent: 'Intake agent',
    run: async (s, ctx) => ({ intake: await runIntake(s.input.documents, ctx) }),
  },
  {
    name: 'reconcile',
    agent: 'Reconciliation agent',
    run: (s, ctx) => {
      const reconciliation = reconcile([...s.input.books, ...(s.intake?.invoices ?? [])], s.input.gstr2b);
      ctx.log('reconcile.done', { ...reconciliation.summary.counts });
      return { reconciliation };
    },
  },
  {
    name: 'compliance',
    agent: 'Compliance agent',
    run: async (s, ctx) => {
      const fromDocuments = Object.fromEntries(
        (s.intake?.invoices ?? []).filter((i) => i.description).map((i) => [invoiceKey(i), i.description!]),
      );
      const compliance = await runCompliance(
        s.reconciliation!,
        { payments: s.input.payments, descriptions: { ...fromDocuments, ...s.input.descriptions }, reverseCharge: s.input.reverseCharge },
        ctx,
      );
      return { compliance };
    },
  },
  {
    name: 'follow-up',
    agent: 'Follow-up agent',
    run: async (s, ctx) => ({ followUps: await runFollowUps(s.compliance!, ctx, s.input.supplierLanguages) }),
  },
  {
    name: 'report',
    agent: 'Orchestrator',
    run: (s) => ({ report: buildReport(s) }),
  },
];

// A document as the run's stored input keeps it: the file itself is in the store's files table.
export type StoredDocument = Omit<InvoiceDocument, 'base64'> & { bytes: number; base64?: string };
export type StoredMonthInput = Omit<MonthInput, 'documents'> & { documents: StoredDocument[] };

export const storedInput = (input: MonthInput): StoredMonthInput => ({
  ...input,
  documents: input.documents.map(({ base64, ...d }) => ({ ...d, bytes: Buffer.byteLength(base64, 'base64') })),
});

// The month a run was started with, with its files put back. Runs stored before files had
// their own table still carry them inline.
export function loadMonthInput(store: RunStore, runId: string): MonthInput | null {
  const input = store.initialState<{ input: StoredMonthInput }>(runId)?.input;
  if (!input) return null;
  const documents: InvoiceDocument[] = [];
  for (const { bytes: _bytes, base64, ...d } of input.documents) {
    const data = base64 ?? store.file(runId, d.id)?.base64;
    if (data === undefined) return null;
    documents.push({ ...d, base64: data });
  }
  return { ...input, documents };
}

export function runMonth(store: RunStore, runId: string, input: MonthInput, llm: LlmProvider, options?: RunOptions) {
  store.saveFiles(runId, input.documents);
  return runSteps<MonthState, AgentContext>(
    store,
    runId,
    MONTH_STEPS,
    { input },
    (step) => ({
      llm,
      business: input.business,
      period: input.period,
      today: input.today,
      log: (type, data) => store.log(runId, step, type, data),
    }),
    options,
    (state) => ({ ...state, input: storedInput(state.input) }),
  );
}
