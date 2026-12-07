import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type FollowUpView, type RunEvent, type RunView } from './api.js';
import { day, duration, inr, month, plural } from './format.js';
import { AuditTrail, CreditTable, FollowUps, InvoicesRead, ReconTable } from './parts.js';

const STEP_INFO: Record<string, string> = {
  intake: 'Reads the invoice files',
  reconcile: 'Matches books with GSTR-2B',
  compliance: 'Checks credit against the rules',
  'follow-up': 'Drafts supplier messages',
  report: 'Sums up what to do',
};

type Tab = 'follow-ups' | 'credit' | 'reconciliation' | 'invoices' | 'trail';

function stepLabel(view: RunView, name: string): { state: string; text: string } {
  const s = view.steps.find((x) => x.name === name);
  if (!s) return { state: 'waiting', text: view.status === 'running' && !view.interrupted ? 'Waiting' : 'Not run' };
  if (s.status === 'done') return { state: 'done', text: `Done in ${duration(s.startedAt, s.finishedAt)}${s.attempts > 1 ? ` · ${s.attempts} attempts` : ''}` };
  if (s.status === 'failed') return { state: 'failed', text: `Failed after ${plural(s.attempts, 'attempt')}` };
  if (view.interrupted) return { state: 'failed', text: 'Interrupted' };
  return { state: 'running', text: s.attempts > 1 ? `Retrying, attempt ${s.attempts}` : 'Working…' };
}

export function RunPage({ id }: { id: string }) {
  const [view, setView] = useState<RunView | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [generation, setGeneration] = useState(0); // restarts polling after a resume
  const lastEvent = useRef(0);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let signature = '';
    lastEvent.current = 0;
    setEvents([]);
    async function tick() {
      try {
        const p = await api.progress(id, lastEvent.current);
        if (stopped) return;
        if (p.events.length) setEvents((list) => [...list, ...p.events]);
        lastEvent.current = p.lastEventId;
        const sig = `${p.status}|${p.interrupted}|${p.steps.map((s) => `${s.name}:${s.status}:${s.attempts}`).join(',')}`;
        if (sig !== signature) {
          signature = sig;
          const v = await api.run(id);
          if (stopped) return;
          setView(v);
        }
        if (p.status === 'running' && !p.interrupted) timer = window.setTimeout(tick, 600);
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : String(err));
      }
    }
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id, generation]);

  const refreshTrail = useCallback(async () => {
    const p = await api.progress(id, lastEvent.current);
    lastEvent.current = p.lastEventId;
    if (p.events.length) setEvents((list) => [...list, ...p.events]);
  }, [id]);

  const decide = useCallback(
    async (f: FollowUpView, action: 'approve' | 'reject') => {
      const updated = await api.decide(id, f.supplierGstin, action);
      setView((v) => v && { ...v, state: { ...v.state, followUps: v.state.followUps?.map((x) => (x.supplierGstin === updated.supplierGstin ? updated : x)) } });
      await refreshTrail();
    },
    [id, refreshTrail],
  );

  async function resume() {
    setError(null);
    try {
      await api.resume(id);
      setGeneration((g) => g + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!view) {
    return error ? (
      <div className="notice bad">
        {error} <a href="#/">Start a new run</a>
      </div>
    ) : (
      <p className="muted">Loading the run…</p>
    );
  }

  const { state, meta, input } = view;
  const running = view.status === 'running' && !view.interrupted;
  const failedStep = view.steps.find((s) => s.status === 'failed');
  const names = Object.fromEntries((state.followUps ?? []).map((f) => [f.supplierGstin, f.supplierName ?? f.supplierGstin]));
  const tabs: [Tab, string][] = [];
  if (state.followUps) tabs.push(['follow-ups', `Follow-ups (${state.followUps.length})`]);
  if (state.compliance) tabs.push(['credit', `Credit check (${state.compliance.items.length})`]);
  if (state.reconciliation) tabs.push(['reconciliation', `Reconciliation (${state.reconciliation.results.length})`]);
  if (input.documents.length) tabs.push(['invoices', `Invoices read (${input.documents.length})`]);
  tabs.push(['trail', `Audit trail (${events.length})`]);
  const defaultTab: Tab = view.status === 'done' ? (state.followUps?.length ? 'follow-ups' : 'credit') : 'trail';
  const active = tab && tabs.some(([t]) => t === tab) ? tab : defaultTab;
  const statusChip = view.interrupted ? ['Interrupted', 'bad'] : running ? ['Running', 'info'] : view.status === 'done' ? ['Done', 'ok'] : ['Failed', 'bad'];

  return (
    <div className="stack-lg">
      <div className="run-head">
        <div>
          <a href="#/" className="small">
            ← New run
          </a>
          <h1>{meta.label}</h1>
          <p className="muted">
            {month(input.period)} · as of {day(input.today)} · GSTIN {input.business.gstin} · model {meta.modelName}
          </p>
        </div>
        <span className={`chip big ${statusChip[1]}`}>{statusChip[0]}</span>
      </div>

      {(view.status === 'failed' || view.interrupted) && (
        <div className="notice bad row-between">
          <span>
            {view.interrupted
              ? 'The server restarted while this run was in progress.'
              : `Stopped at the ${failedStep?.name ?? 'last'} step${failedStep?.error ? `: ${failedStep.error}` : '.'}`}{' '}
            Finished steps are kept, so resuming continues where it stopped.
          </span>
          <button className="btn" onClick={resume}>
            Resume run
          </button>
        </div>
      )}
      {error && <div className="notice bad">{error}</div>}
      {meta.warnings.length > 0 && (
        <details className="notice warn">
          <summary>{plural(meta.warnings.length, 'note')} from reading your files</summary>
          <ul>
            {meta.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}

      <ol className="pipeline" aria-label="Agents">
        {view.pipeline.map((p, i) => {
          const s = stepLabel(view, p.name);
          return (
            <li key={p.name} className={`step ${s.state}`}>
              <span className="step-no">{i + 1}</span>
              <strong>{p.agent}</strong>
              <span className="small muted">{STEP_INFO[p.name]}</span>
              <span className="small step-meta">{s.text}</span>
            </li>
          );
        })}
      </ol>

      {state.report && state.compliance && (
        <>
          <section className="stats">
            <div className="stat ok">
              <span>Eligible credit</span>
              <b>{inr(state.compliance.totals.eligible)}</b>
              <em>Safe to claim in GSTR-3B</em>
            </div>
            <div className="stat warn">
              <span>At risk</span>
              <b>{inr(state.compliance.totals.atRisk)}</b>
              <em>Needs a supplier, or you, to act</em>
            </div>
            <div className="stat bad">
              <span>Blocked</span>
              <b>{inr(state.compliance.totals.blocked)}</b>
              <em>Not claimable under the rules</em>
            </div>
          </section>
          <section className="card">
            <h2>What to do now</h2>
            <ol className="actions">
              {state.report.actions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ol>
          </section>
        </>
      )}

      <section className="card tabs-card">
        <div className="tabs" role="tablist">
          {tabs.map(([t, label]) => (
            <button key={t} role="tab" aria-selected={active === t} className={active === t ? 'active' : ''} onClick={() => setTab(t)}>
              {label}
            </button>
          ))}
        </div>
        <div className="tab-body">
          {active === 'follow-ups' && state.followUps && <FollowUps followUps={state.followUps} onDecide={decide} />}
          {active === 'credit' && state.compliance && <CreditTable compliance={state.compliance} />}
          {active === 'reconciliation' && state.reconciliation && <ReconTable recon={state.reconciliation} />}
          {active === 'invoices' && <InvoicesRead runId={id} documents={input.documents} intake={state.intake} />}
          {active === 'trail' && <AuditTrail events={events} names={names} running={running} />}
        </div>
      </section>
    </div>
  );
}
