import { useState } from 'react';
import type { ComplianceItem, ComplianceOutput } from '../../src/agents/compliance.js';
import type { IntakeOutput } from '../../src/agents/intake.js';
import type { MatchStatus, Reconciliation } from '../../src/core/reconcile.js';
import type { Verdict } from '../../src/core/rules.js';
import type { DocumentInfo, FollowUpView, RunEvent } from './api.js';
import { clock, day, inr, tax } from './format.js';

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

const MATCH: Record<MatchStatus, [string, Tone]> = {
  missing_in_2b: ['Not in GSTR-2B', 'bad'],
  amount_mismatch: ['Amount differs', 'warn'],
  probable_match: ['Number differs', 'warn'],
  missing_in_books: ['Not in your books', 'warn'],
  date_mismatch: ['Date differs', 'info'],
  matched: ['Matched', 'ok'],
};
const MATCH_ORDER = Object.keys(MATCH) as MatchStatus[];

const VERDICT: Record<Verdict, [string, Tone]> = { blocked: ['Blocked', 'bad'], at_risk: ['At risk', 'warn'], eligible: ['Eligible', 'ok'] };
const VERDICT_ORDER: Verdict[] = ['blocked', 'at_risk', 'eligible'];

const LANGUAGE: Record<string, string> = { en: 'English', hi: 'हिन्दी · Hindi', mr: 'मराठी · Marathi' };

const Chip = ({ tone, children }: { tone: Tone; children: React.ReactNode }) => <span className={`chip ${tone}`}>{children}</span>;
const amount = (n: number) => (n ? inr(n) : '—');

// "taxableValue: books 142500 vs 2B 124500" -> "Taxable value: books ₹1,42,500, GSTR-2B ₹1,24,500"
function humanize(difference: string): string {
  const m = /^(taxableValue|igst|cgst|sgst): books ([\d.]+) vs 2B ([\d.]+)$/.exec(difference);
  if (!m) return difference.replace(/\b2B\b/g, 'GSTR-2B');
  const field = { taxableValue: 'Taxable value', igst: 'IGST', cgst: 'CGST', sgst: 'SGST' }[m[1] as 'igst'];
  return `${field}: books ${inr(Number(m[2]))}, GSTR-2B ${inr(Number(m[3]))}`;
}

export function ReconTable({ recon }: { recon: Reconciliation }) {
  const rows = [...recon.results].sort((a, b) => MATCH_ORDER.indexOf(a.status) - MATCH_ORDER.indexOf(b.status));
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Supplier</th>
            <th>Invoice</th>
            <th>Date</th>
            <th className="num">Taxable</th>
            <th className="num">Tax</th>
            <th>Status</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const inv = (r.books ?? r.gstr2b)!;
            const [label, tone] = MATCH[r.status];
            return (
              <tr key={`${inv.supplierGstin}|${inv.invoiceNo}|${r.status}`}>
                <td>
                  {inv.supplierName ?? '—'}
                  <div className="mono small muted">{inv.supplierGstin}</div>
                </td>
                <td className="mono">{inv.invoiceNo}</td>
                <td className="nowrap">{day(inv.invoiceDate)}</td>
                <td className="num">{inr(inv.taxableValue)}</td>
                <td className="num">{inr(tax(inv))}</td>
                <td>
                  <Chip tone={tone}>{label}</Chip>
                </td>
                <td className="small">{r.status === 'matched' ? '' : r.differences.map(humanize).join('; ')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function CreditTable({ compliance }: { compliance: ComplianceOutput }) {
  const size = (i: ComplianceItem) => i.assessment.eligible + i.assessment.atRisk + i.assessment.blocked;
  const rows = [...compliance.items].sort((a, b) => VERDICT_ORDER.indexOf(a.assessment.verdict) - VERDICT_ORDER.indexOf(b.assessment.verdict) || size(b) - size(a));
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Invoice</th>
            <th>Verdict</th>
            <th className="num">Eligible</th>
            <th className="num">At risk</th>
            <th className="num">Blocked</th>
            <th>Why</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => {
            const [label, tone] = VERDICT[i.assessment.verdict];
            return (
              <tr key={i.key}>
                <td>
                  <span className="mono">{i.invoiceNo}</span>
                  <div className="small muted">{i.supplierName ?? i.supplierGstin}</div>
                </td>
                <td>
                  <Chip tone={tone}>{label}</Chip>
                </td>
                <td className="num">{amount(i.assessment.eligible)}</td>
                <td className="num">{amount(i.assessment.atRisk)}</td>
                <td className="num">{amount(i.assessment.blocked)}</td>
                <td className="small">
                  {i.assessment.reasons.length === 0 ? (
                    <span className="muted">All conditions met.</span>
                  ) : (
                    <ul className="reasons">
                      {i.assessment.reasons.map((r) => (
                        <li key={r.rule + r.message}>
                          {r.section && <span className="section">§{r.section}</span>} {r.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FollowUpCard({ f, onDecide }: { f: FollowUpView; onDecide: (f: FollowUpView, action: 'approve' | 'reject') => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const decide = async (action: 'approve' | 'reject') => {
    setBusy(true);
    try {
      await onDecide(f, action);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    await navigator.clipboard.writeText(`${f.subject}\n\n${f.body}`);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const mailto = `mailto:?subject=${encodeURIComponent(f.subject)}&body=${encodeURIComponent(f.body)}`;
  return (
    <article className={`draft ${f.status}`}>
      <header className="draft-head">
        <div>
          <strong>{f.supplierName ?? f.supplierGstin}</strong>
          <div className="small muted">
            {inr(f.atRisk)} of credit · invoice{f.invoices.length === 1 ? '' : 's'} {f.invoices.join(', ')}
          </div>
        </div>
        <div className="chips">
          <Chip tone="neutral">{LANGUAGE[f.language] ?? f.language}</Chip>
          <Chip tone={f.source === 'model' ? 'info' : 'neutral'}>{f.source === 'model' ? 'Written by AI, checked' : 'Template'}</Chip>
        </div>
      </header>
      <p className="draft-subject" lang={f.language}>
        {f.subject}
      </p>
      <pre className="draft-body" lang={f.language}>
        {f.body}
      </pre>
      <footer className="row">
        {f.status === 'draft' ? (
          <>
            <button className="btn btn-primary btn-small" disabled={busy} onClick={() => decide('approve')}>
              Approve
            </button>
            <button className="btn btn-small" disabled={busy} onClick={() => decide('reject')}>
              Reject
            </button>
          </>
        ) : (
          <>
            <Chip tone={f.status === 'approved' ? 'ok' : 'neutral'}>
              {f.status === 'approved' ? 'Approved' : 'Rejected'}
              {f.decidedAt ? ` · ${clock(f.decidedAt)}` : ''}
            </Chip>
            <button className="btn btn-ghost btn-small" disabled={busy} onClick={() => decide(f.status === 'approved' ? 'reject' : 'approve')}>
              {f.status === 'approved' ? 'Reject instead' : 'Approve instead'}
            </button>
          </>
        )}
        <span className="spacer" />
        <button className="btn btn-ghost btn-small" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        {f.status === 'approved' ? (
          <a className="btn btn-small" href={mailto}>
            Open in email
          </a>
        ) : (
          <button className="btn btn-small" disabled title="Approve the draft first">
            Open in email
          </button>
        )}
      </footer>
    </article>
  );
}

export function FollowUps({ followUps, onDecide }: { followUps: FollowUpView[]; onDecide: (f: FollowUpView, action: 'approve' | 'reject') => Promise<void> }) {
  if (!followUps.length) return <p className="muted">No supplier needs a follow-up this month.</p>;
  return (
    <div className="stack">
      <p className="small muted">
        Nothing is sent automatically. A model draft is used only if it names every invoice and is in the right script; otherwise a plain template is used. Approve a draft, then copy it or open it in
        your email app.
      </p>
      <div className="drafts">
        {followUps.map((f) => (
          <FollowUpCard key={f.supplierGstin} f={f} onDecide={onDecide} />
        ))}
      </div>
    </div>
  );
}

export function InvoicesRead({ runId, documents, intake }: { runId: string; documents: DocumentInfo[]; intake?: IntakeOutput }) {
  return (
    <div className="stack">
      <p className="small muted">
        The model only reads each file. Rules then check the GSTINs (including the check digit), the place of supply, the tax rate for the invoice date and the period. Anything
        doubtful goes to a person instead of the books.
      </p>
      {documents.map((doc) => {
        const accepted = intake?.invoices.find((i) => i.documentId === doc.id);
        const review = intake?.review.find((r) => r.documentId === doc.id);
        const invoice = accepted ?? review?.invoice ?? null;
        const findings = accepted?.findings ?? review?.findings ?? [];
        const src = `/api/runs/${runId}/documents/${doc.id}`;
        return (
          <div key={doc.id} className="doc">
            <div className="doc-preview">
              {doc.mimeType === 'application/pdf' ? <iframe src={`${src}#toolbar=0&view=FitH`} title={doc.name} loading="lazy" /> : <img src={src} alt={doc.name} />}
            </div>
            <div className="stack">
              <div className="row-between">
                <strong className="mono">{doc.name}</strong>
                {!intake ? <Chip tone="neutral">Waiting</Chip> : accepted ? <Chip tone="ok">Added to the books</Chip> : <Chip tone="warn">Needs a person</Chip>}
              </div>
              {invoice && (
                <table className="fields">
                  <tbody>
                    <tr>
                      <th>Supplier</th>
                      <td>
                        {invoice.supplierName ?? '—'} <span className="mono small">{invoice.supplierGstin}</span>
                      </td>
                    </tr>
                    {invoice.buyerGstin && (
                      <tr>
                        <th>Billed to</th>
                        <td className="mono">{invoice.buyerGstin}</td>
                      </tr>
                    )}
                    <tr>
                      <th>Invoice</th>
                      <td>
                        <span className="mono">{invoice.invoiceNo}</span> · {day(invoice.invoiceDate)}
                      </td>
                    </tr>
                    <tr>
                      <th>Taxable value</th>
                      <td>{inr(invoice.taxableValue)}</td>
                    </tr>
                    <tr>
                      <th>Tax</th>
                      <td>{invoice.igst ? `IGST ${inr(invoice.igst)}` : `CGST ${inr(invoice.cgst)} + SGST ${inr(invoice.sgst)}`}</td>
                    </tr>
                    {invoice.description && (
                      <tr>
                        <th>What</th>
                        <td>{invoice.description}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              )}
              {findings.length > 0 && (
                <ul className="findings">
                  {findings.map((f) => (
                    <li key={f.rule + f.message} className={f.severity}>
                      {f.message}
                    </li>
                  ))}
                </ul>
              )}
              {intake && accepted && !findings.length && <p className="small ok-text">Every check passed.</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const STATUS_WORDS: Record<string, string> = Object.fromEntries(Object.entries(MATCH).map(([k, [label]]) => [k, label.charAt(0).toLowerCase() + label.slice(1)]));

function describe(e: RunEvent, names: Record<string, string>): string {
  const d = e.data as Record<string, unknown>;
  const n = (k: string) => Number(d[k] ?? 0);
  switch (e.type) {
    case 'run.started':
      return `Plan: ${(d.steps as string[]).join(' → ')}`;
    case 'run.resumed':
    case 'run.interrupted':
      return String(d.reason ?? '');
    case 'step.started':
      return `${String(d.agent)} starts${n('attempt') > 1 ? ` (attempt ${n('attempt')})` : ''}`;
    case 'step.done':
      return `Finished in ${n('ms')} ms`;
    case 'step.reused':
      return 'Kept the result of an earlier attempt';
    case 'step.error':
      return `${String(d.message)}${d.willRetry ? '. Retrying with backoff.' : '. Stopping here.'}`;
    case 'intake.read':
      return `${String(d.documentId)}: read invoice ${String(d.invoiceNo)} (${Math.round(n('confidence') * 100)}% sure)${d.needsReview ? `, sent to a person: ${(d.findings as string[]).join(', ')}` : ', all checks passed'}`;
    case 'intake.unreadable':
      return `${String(d.documentId)}: could not read the fields, sent to a person`;
    case 'intake.model-error':
      return `${String(d.documentId)}: the model rejected the file, sent to a person`;
    case 'reconcile.done':
      return Object.entries(d)
        .filter(([, v]) => Number(v) > 0)
        .map(([k, v]) => `${String(v)} ${STATUS_WORDS[k] ?? k}`)
        .join(', ');
    case 'compliance.done':
      return `Eligible ${inr(n('eligible'))}, at risk ${inr(n('atRisk'))}, blocked ${inr(n('blocked'))}; ${n('aiSuggestions')} AI suggestion${n('aiSuggestions') === 1 ? '' : 's'}`;
    case 'compliance.classifier-unavailable':
      return 'The classifier was unavailable; keyword rules only';
    case 'followup.done':
      return `${n('drafts')} drafts, ${n('fromModel')} written by the model`;
    case 'followup.ungrounded':
      return `The model's draft to ${names[String(d.supplierGstin)] ?? String(d.supplierGstin)} left out an invoice; used the template`;
    case 'followup.wrong-script':
      return `The model's ${d.language === 'mr' ? 'Marathi' : 'Hindi'} draft to ${names[String(d.supplierGstin)] ?? String(d.supplierGstin)} was not in Devanagari script; ${d.willRetry ? 'asked again' : 'used the template'}`;
    case 'followup.model-unavailable':
      return `No model draft for ${names[String(d.supplierGstin)] ?? String(d.supplierGstin)}; used the template`;
    case 'decision':
      return `You ${String(d.action)} the follow-up to ${names[String(d.ref)] ?? String(d.ref)}`;
    case 'run.done':
      return 'Month closed';
    case 'run.failed':
      return `Stopped at the ${String(d.step)} step`;
    case 'run.crashed':
      return String(d.message ?? 'Stopped unexpectedly');
    default:
      return JSON.stringify(d);
  }
}

const eventTone = (type: string) => (type === 'step.error' || type === 'run.failed' || type === 'run.crashed' ? 'bad' : type === 'decision' ? 'info' : type === 'step.reused' ? 'muted' : '');

export function AuditTrail({ events, names, running }: { events: RunEvent[]; names: Record<string, string>; running: boolean }) {
  return (
    <div className="stack">
      <p className="small muted">Every step, model outcome, retry and human decision is recorded here and kept with the run.</p>
      <div className="table-wrap">
        <table className="table trail">
          <thead>
            <tr>
              <th>Time</th>
              <th>Step</th>
              <th>Event</th>
              <th>What happened</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id} className={eventTone(e.type)}>
                <td className="mono nowrap">{clock(e.at)}</td>
                <td className="nowrap">{e.step ?? 'run'}</td>
                <td className="mono small nowrap">{e.type}</td>
                <td>{describe(e, names)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {running && <p className="small muted live">Live: the agents are working…</p>}
    </div>
  );
}
