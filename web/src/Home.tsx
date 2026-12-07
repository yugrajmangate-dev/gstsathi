import { useEffect, useState, type FormEvent } from 'react';
import { validateGstin } from '../../src/core/gstin.js';
import { api, ApiError, openRun, recentRuns, rememberRun, type Health, type SampleInfo, type UploadInfo } from './api.js';
import { day, inr, month, size, tax } from './format.js';

const STEPS = [
  ['Intake agent', 'Reads invoice PDFs and photos; rules check every field'],
  ['Reconciliation agent', 'Matches your books with GSTR-2B, typos included'],
  ['Compliance agent', 'Applies Sections 16 and 17(5) to every rupee of credit'],
  ['Follow-up agent', 'Drafts supplier messages in English, Hindi or Marathi'],
  ['Report', 'What to claim, what to chase, what to leave'],
];

export function Home({ health }: { health: Health | null }) {
  const [sample, setSample] = useState<SampleInfo | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gemini = health?.models.gemini ?? null;
  const recent = recentRuns();

  useEffect(() => {
    api.sample().then(setSample, () => setSample(null));
  }, []);

  async function runSample(model: 'scripted' | 'gemini') {
    setStarting(model);
    setError(null);
    try {
      const { id } = await api.startRun({ dataset: 'sample', model });
      rememberRun({ id, label: 'Sample month', model: model === 'gemini' ? (gemini ?? 'gemini') : 'offline demo model', at: new Date().toISOString() });
      openRun(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStarting(null);
    }
  }

  const sampleTax = sample ? sample.books.reduce((s, i) => s + tax(i), 0) : 0;

  return (
    <div className="stack-lg">
      <section className="hero">
        <h1>Close your GST month in minutes, not days.</h1>
        <p>
          GSTSathi is a team of AI agents for Indian small businesses. They read purchase invoices, match your books with GSTR-2B, check each rupee of input tax credit
          against the GST rules, and draft follow-ups to suppliers in their language. Rules make every decision about money; the model reads and writes; you approve.
        </p>
        <ol className="flow">
          {STEPS.map(([name, what]) => (
            <li key={name}>
              <strong>{name}</strong>
              <span>{what}</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="split">
        <section className="card stack">
          <div>
            <h2>Try the sample month</h2>
            <p className="muted">
              {sample ? (
                <>
                  {sample.business.name}, Pune · {month(sample.period)} · as of {day(sample.today)}
                </>
              ) : (
                'Loading…'
              )}
            </p>
          </div>
          {sample && (
            <>
              <div className="mini-stats">
                <div>
                  <b>{sample.books.length}</b> invoices in the books ({inr(sampleTax)} of tax)
                </div>
                <div>
                  <b>{sample.documents.length}</b> invoice PDFs still to read
                </div>
                <div>
                  <b>{sample.gstr2b.length}</b> invoices in GSTR-2B
                </div>
              </div>
              <p>
                Hidden in it: a short-filed invoice, a mistyped invoice number, two invoices the supplier never filed, a misprinted GSTIN, an invoice billed to someone else, a
                staff lunch and a box of festive hampers.
              </p>
              <p className="small">
                Sample files:{' '}
                {sample.documents.map((d, i) => (
                  <span key={d.id}>
                    {i > 0 && ', '}
                    <a href={`/api/sample/documents/${d.id}`} target="_blank" rel="noreferrer">
                      {d.name}
                    </a>
                  </span>
                ))}
              </p>
            </>
          )}
          <div className="row">
            <button className="btn btn-primary" disabled={!!starting} onClick={() => runSample('scripted')}>
              {starting === 'scripted' ? 'Starting…' : 'Run on the offline model'}
            </button>
            <button className="btn" disabled={!gemini || !!starting} onClick={() => runSample('gemini')} title={gemini ? `Uses ${gemini}` : 'This server has no Gemini API key'}>
              {starting === 'gemini' ? 'Starting…' : 'Run on Gemini'}
            </button>
          </div>
          {error && <p className="notice bad">{error}</p>}
          <p className="small muted">
            The offline model gives scripted answers for the three sample invoices, so the demo needs no API key. Everything around it is the real system: matching, GST rules,
            retries, the audit trail and your approvals.
          </p>
        </section>

        <UploadForm gemini={gemini} />
      </div>

      {recent.length > 0 && (
        <section className="card">
          <h2>Your recent runs</h2>
          <ul className="recent">
            {recent.map((r) => (
              <li key={r.id}>
                <a href={`#/runs/${r.id}`}>{r.label}</a>
                <span className="muted small">
                  {r.model} · {new Date(r.at).toLocaleString('en-IN')}
                </span>
              </li>
            ))}
          </ul>
          <p className="small muted">Runs are deleted from the server after 24 hours.</p>
        </section>
      )}
    </div>
  );
}

const TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function UploadForm({ gemini }: { gemini: string | null }) {
  const [info, setInfo] = useState<UploadInfo | null>(null);
  const [name, setName] = useState('');
  const [gstin, setGstin] = useState('');
  const [sector, setSector] = useState('manufacturing');
  const [period, setPeriod] = useState('');
  const [books, setBooks] = useState<File | null>(null);
  const [gstr2b, setGstr2b] = useState<File | null>(null);
  const [documents, setDocuments] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(() => {
    api.uploadInfo().then(setInfo, () => setInfo(null));
  }, []);

  const gstinCheck = gstin.length >= 15 ? validateGstin(gstin) : null;
  const maxDocs = info?.maxDocuments ?? 10;
  const maxBytes = info?.maxDocumentBytes ?? 5 * 1024 * 1024;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problems: string[] = [];
    if (!books) problems.push('Choose your purchase register (CSV).');
    if (!gstr2b) problems.push('Choose your GSTR-2B (JSON from the GST portal).');
    if (documents.length > maxDocs) problems.push(`Choose at most ${maxDocs} invoice files.`);
    for (const f of documents) {
      if (f.size > maxBytes) problems.push(`${f.name} is ${size(f.size)}; the limit is ${size(maxBytes)}.`);
      if (!TYPES[f.name.split('.').pop()?.toLowerCase() ?? '']) problems.push(`${f.name}: only PDF, PNG, JPEG and WebP files can be read.`);
    }
    let gstr2bJson: unknown = null;
    if (gstr2b) {
      try {
        gstr2bJson = JSON.parse(await gstr2b.text());
      } catch {
        problems.push(`${gstr2b.name} is not valid JSON.`);
      }
    }
    setErrors(problems);
    if (problems.length) return;

    setBusy(true);
    try {
      const files = await Promise.all(
        documents.map(async (f) => ({ name: f.name, mimeType: TYPES[f.name.split('.').pop()!.toLowerCase()]!, base64: await toBase64(f) })),
      );
      const { id } = await api.startRun({
        dataset: 'upload',
        model: 'gemini',
        business: { name, gstin: gstin.toUpperCase(), sector },
        period: period || undefined,
        booksCsv: await books!.text(),
        gstr2b: gstr2bJson,
        documents: files,
      });
      rememberRun({ id, label: `${name}${period ? `, ${month(period)}` : ''}`, model: gemini ?? 'gemini', at: new Date().toISOString() });
      openRun(id);
    } catch (err) {
      setErrors(err instanceof ApiError && err.details.length ? err.details : [err instanceof Error ? err.message : String(err)]);
      setBusy(false);
    }
  }

  return (
    <section className="card stack">
      <div>
        <h2>Use your own month</h2>
        <p className="muted">Your purchase register, the GSTR-2B JSON from the GST portal, and any invoices not yet entered.</p>
      </div>
      <form className="form" onSubmit={submit}>
        <div className="grid-2">
          <label className="field">
            <span>Business name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="Sahyadri Engineering Works" />
          </label>
          <label className="field">
            <span>Your GSTIN</span>
            <input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase().trim())} required maxLength={15} placeholder="27ABCFS4821K1Z0" />
            {gstinCheck && <em className={gstinCheck.valid ? 'ok-text' : 'bad-text'}>{gstinCheck.valid ? 'Valid GSTIN' : gstinCheck.reason}</em>}
          </label>
          <label className="field">
            <span>Business type</span>
            <select value={sector} onChange={(e) => setSector(e.target.value)}>
              {(info?.sectors ?? ['manufacturing', 'trading', 'services']).map((s) => (
                <option key={s} value={s}>
                  {s.replace('-', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Month</span>
            <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
            <em className="muted">Optional: taken from GSTR-2B if empty</em>
          </label>
        </div>
        <label className="field">
          <span>
            Purchase register (CSV) · <a href="/api/templates/purchase-register.csv">download the template</a>
          </span>
          <input type="file" accept=".csv,text/csv" onChange={(e) => setBooks(e.target.files?.[0] ?? null)} />
        </label>
        <label className="field">
          <span>GSTR-2B (JSON from the GST portal)</span>
          <input type="file" accept=".json,application/json" onChange={(e) => setGstr2b(e.target.files?.[0] ?? null)} />
        </label>
        <label className="field">
          <span>Invoices to read (PDF or photo, up to {maxDocs}, optional)</span>
          <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(e) => setDocuments([...(e.target.files ?? [])])} />
        </label>
        {errors.length > 0 && (
          <ul className="notice bad">
            {errors.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
        <div className="row">
          <button className="btn btn-primary" type="submit" disabled={!gemini || busy}>
            {busy ? 'Uploading…' : 'Run on Gemini'}
          </button>
          {!gemini && <span className="small muted">Needs a Gemini API key on this server.</span>}
        </div>
        <p className="small muted">
          Files are read by Google Gemini and kept on this server for {info?.retentionHours ?? 24} hours, then deleted. Upload only data you may share.
        </p>
      </form>
    </section>
  );
}
