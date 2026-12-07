// What the HTTP API returns for a run. The web UI imports these types.
import type { ComplianceOutput } from '../agents/compliance.js';
import type { Business } from '../agents/context.js';
import type { FollowUpDraft } from '../agents/followup.js';
import type { IntakeOutput, InvoiceDocument } from '../agents/intake.js';
import type { Reconciliation } from '../core/reconcile.js';
import type { RunEvent, RunStatus, RunStore, StepRecord } from '../orchestrator/store.js';
import { MONTH_STEPS, type MonthInput, type MonthReport, type MonthState } from '../pipeline/month.js';

export type ModelChoice = 'scripted' | 'gemini';

export interface DocumentInfo {
  id: string;
  name: string;
  mimeType: string;
  bytes: number;
}

export interface RunMeta {
  dataset: 'sample' | 'upload';
  model: ModelChoice;
  modelName: string;
  label: string;
  warnings: string[]; // from the importers: rows kept, with something to check
}

export type FollowUpStatus = 'draft' | 'approved' | 'rejected';

export interface FollowUpView extends Omit<FollowUpDraft, 'status'> {
  status: FollowUpStatus;
  decidedAt: string | null;
}

export interface RunState {
  intake?: IntakeOutput;
  reconciliation?: Reconciliation;
  compliance?: ComplianceOutput;
  followUps?: FollowUpView[];
  report?: MonthReport;
}

export interface RunView {
  id: string;
  status: RunStatus;
  interrupted: boolean; // was running when the server stopped; it can be resumed
  createdAt: string;
  finishedAt: string | null;
  meta: RunMeta;
  input: { business: Business; period: string; today: string; books: number; gstr2b: number; documents: DocumentInfo[] };
  pipeline: { name: string; agent: string }[];
  steps: StepRecord[];
  state: RunState;
  lastEventId: number;
}

export interface ProgressView {
  status: RunStatus;
  interrupted: boolean;
  steps: StepRecord[];
  events: RunEvent[];
  lastEventId: number;
}

export const documentInfo = (d: InvoiceDocument): DocumentInfo => ({
  id: d.id,
  name: d.name ?? d.id,
  mimeType: d.mimeType,
  bytes: Buffer.byteLength(d.base64, 'base64'),
});

export const PIPELINE = MONTH_STEPS.map((s) => ({ name: s.name, agent: s.agent }));

export function runInput(store: RunStore, id: string): MonthInput | null {
  return store.initialState<MonthState>(id)?.input ?? null;
}

export function buildRunView(store: RunStore, id: string, active: boolean): RunView | null {
  const run = store.run(id);
  const input = runInput(store, id);
  if (!run || !input) return null;
  const merged = Object.assign({}, ...Object.values(store.outputs(id))) as Omit<MonthState, 'input'>;
  const decisions = store.decisions(id).filter((d) => d.kind === 'follow-up');
  const followUps = merged.followUps?.map((f): FollowUpView => {
    const decision = decisions.find((d) => d.ref === f.supplierGstin);
    return { ...f, status: (decision?.action as FollowUpStatus | undefined) ?? 'draft', decidedAt: decision?.at ?? null };
  });
  return {
    id,
    status: run.status,
    interrupted: run.status === 'running' && !active,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
    meta: run.meta as unknown as RunMeta,
    input: {
      business: input.business,
      period: input.period,
      today: input.today,
      books: input.books.length,
      gstr2b: input.gstr2b.length,
      documents: input.documents.map(documentInfo),
    },
    pipeline: PIPELINE,
    steps: store.steps(id),
    state: {
      intake: merged.intake,
      reconciliation: merged.reconciliation,
      compliance: merged.compliance,
      followUps,
      report: merged.report,
    },
    lastEventId: store.events(id).at(-1)?.id ?? 0,
  };
}

export function buildProgress(store: RunStore, id: string, active: boolean, after: number): ProgressView | null {
  const status = store.runStatus(id);
  if (!status) return null;
  const events = store.events(id, after);
  return { status, interrupted: status === 'running' && !active, steps: store.steps(id), events, lastEventId: events.at(-1)?.id ?? after };
}
