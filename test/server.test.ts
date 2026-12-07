import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gstinCheckChar } from '../src/core/gstin.js';
import { demoMonth } from '../src/demo/month.js';
import { LlmError, MockProvider, type JsonRequest, type LlmProvider } from '../src/llm/provider.js';
import { RunStore } from '../src/orchestrator/store.js';
import { createApp, type AppOptions } from '../src/server/app.js';
import type { FollowUpView, ProgressView, RunView } from '../src/server/view.js';

const make = (first14: string) => first14 + gstinCheckChar(first14);
const BUYER = make('27BBBBB1111B1Z');
const STEEL = make('27AAPFU0939F1Z');
const LOGI = make('29ABCDE1234F1Z');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not really an image')]);

// A stand-in for Gemini that reads every upload as the same invoice.
const liveMock = (over: Record<string, (req: JsonRequest) => unknown> = {}): LlmProvider =>
  new MockProvider({
    'extract-invoice': () => ({ supplierGstin: LOGI, supplierName: 'Deccan Logistics', buyerGstin: BUYER, invoiceNo: 'DL/77', invoiceDate: '2026-11-12', taxableValue: 20000, igst: 3600, cgst: 0, sgst: 0, confidence: 0.93 }),
    'classify-purchases': () => ({ items: [] }),
    'draft-followup': (req) => ({ subject: 'GST', body: `Please file ${(JSON.parse(req.prompt) as { invoices: { invoiceNo: string }[] }).invoices.map((i) => i.invoiceNo).join(', ')}.` }),
    ...over,
  });

async function start(options: Partial<AppOptions> = {}) {
  const store = options.store ?? new RunStore();
  const app = createApp({ store, scriptedLatencyMs: 0, runOptions: { sleep: async () => {} }, today: () => '2026-12-15', ...options });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const call = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const isJson = res.headers.get('content-type')?.includes('application/json');
    const raw = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, raw, json: (isJson ? JSON.parse(raw.toString('utf8')) : null) as T };
  };
  const close = () => new Promise<void>((resolve) => app.server.close(() => resolve()));
  return { app, store, call, close };
}

const upload = (over: Record<string, unknown> = {}) => ({
  dataset: 'upload',
  model: 'gemini',
  business: { name: 'Mangate Fabricators', gstin: BUYER, sector: 'manufacturing' },
  period: '2026-11',
  booksCsv: ['Supplier GSTIN,Supplier name,Invoice no,Invoice date,Taxable value,IGST,CGST,SGST,Description', `${STEEL},Shree Steel,SS/1,05-11-2026,10000,0,900,900,MS sheets`, `${STEEL},Shree Steel,SS/2,07-11-2026,5000,0,450,450,MS bars`].join('\n'),
  gstr2b: {
    data: {
      gstin: BUYER,
      rtnprd: '112026',
      docdata: {
        b2b: [
          { ctin: STEEL, trdnm: 'Shree Steel', inv: [{ inum: 'SS/1', dt: '05-11-2026', txval: 10000, igst: 0, cgst: 900, sgst: 900 }] },
          { ctin: LOGI, trdnm: 'Deccan Logistics', inv: [{ inum: 'DL/77', dt: '12-11-2026', txval: 20000, igst: 3600, cgst: 0, sgst: 0 }] },
        ],
      },
    },
  },
  documents: [{ name: 'deccan.png', mimeType: 'image/png', base64: PNG.toString('base64') }],
  ...over,
});

test('the sample month runs on the scripted model through the API', async () => {
  const { app, call, close } = await start();
  try {
    assert.deepEqual((await call('GET', '/api/health')).json, { ok: true, models: { scripted: 'scripted-demo', gemini: null } });
    const created = await call<{ id: string }>('POST', '/api/runs', { dataset: 'sample' });
    assert.equal(created.status, 202);
    const { id } = created.json;
    await app.idle();

    const run = (await call<RunView>('GET', `/api/runs/${id}`)).json;
    assert.equal(run.status, 'done');
    assert.equal(run.interrupted, false);
    assert.deepEqual(run.meta, { dataset: 'sample', model: 'scripted', label: 'Sahyadri Engineering Works (sample month)', warnings: [], modelName: 'scripted-demo' });
    assert.deepEqual([run.input.books, run.input.gstr2b, run.input.documents.length], [15, 16, 3]);
    assert.deepEqual(run.pipeline.map((s) => s.name), ['intake', 'reconcile', 'compliance', 'follow-up', 'report']);
    assert.deepEqual(run.steps.map((s) => [s.name, s.status]), run.pipeline.map((s) => [s.name, 'done']));
    assert.equal(run.state.report!.actions.length, 6);
    assert.deepEqual(run.state.followUps!.map((f) => f.status), ['draft', 'draft', 'draft', 'draft']);

    const all = (await call<ProgressView>('GET', `/api/runs/${id}/progress`)).json;
    assert.equal(all.events.at(-1)!.type, 'run.done');
    assert.equal(all.lastEventId, run.lastEventId);
    const none = (await call<ProgressView>('GET', `/api/runs/${id}/progress?after=${all.lastEventId}`)).json;
    assert.deepEqual([none.events, none.lastEventId], [[], all.lastEventId]);

    const pdf = await call('GET', `/api/runs/${id}/documents/doc-1`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(pdf.raw.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await call('GET', `/api/runs/${id}/documents/doc-9`)).status, 404);
    assert.equal((await call('GET', '/api/sample/documents/doc-2')).headers.get('content-type'), 'application/pdf');
    assert.equal(((await call('GET', '/api/sample')).json.books as unknown[]).length, 15);
  } finally {
    await close();
  }
});

test('a person approves or rejects each follow-up, and the decision is in the audit trail', async () => {
  const { app, call, store, close } = await start();
  try {
    const { id } = (await call<{ id: string }>('POST', '/api/runs', { dataset: 'sample' })).json;
    await app.idle();
    const [first, second] = (await call<RunView>('GET', `/api/runs/${id}`)).json.state.followUps!;
    const approved = await call<FollowUpView>('POST', `/api/runs/${id}/follow-ups/${first!.supplierGstin}`, { action: 'approve' });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, 'approved');
    assert.ok(approved.json.decidedAt);
    await call('POST', `/api/runs/${id}/follow-ups/${second!.supplierGstin}`, { action: 'reject' });
    const statuses = (await call<RunView>('GET', `/api/runs/${id}`)).json.state.followUps!.map((f) => f.status);
    assert.deepEqual(statuses, ['approved', 'rejected', 'draft', 'draft']);
    assert.deepEqual(
      store.events(id).filter((e) => e.type === 'decision').map((e) => e.data.action),
      ['approved', 'rejected'],
    );
    assert.equal((await call('POST', `/api/runs/${id}/follow-ups/${first!.supplierGstin}`, { action: 'send' })).status, 400);
    assert.equal((await call('POST', `/api/runs/${id}/follow-ups/${BUYER}`, { action: 'approve' })).status, 404);
  } finally {
    await close();
  }
});

test('your own data runs on the live model: CSV books, portal GSTR-2B and an invoice image', async () => {
  const { app, call, close } = await start({ liveModel: { name: 'gemini:test', create: () => liveMock() } });
  try {
    const created = await call<{ id: string }>('POST', '/api/runs', upload());
    assert.equal(created.status, 202, JSON.stringify(created.json));
    await app.idle();
    const run = (await call<RunView>('GET', `/api/runs/${created.json.id}`)).json;
    assert.equal(run.status, 'done');
    assert.deepEqual(run.meta, { dataset: 'upload', model: 'gemini', label: 'Mangate Fabricators, 2026-11', warnings: [], modelName: 'gemini:test' });
    assert.deepEqual(run.input.documents, [{ id: 'doc-1', name: 'deccan.png', mimeType: 'image/png', bytes: PNG.length }]);
    assert.deepEqual(run.state.reconciliation!.summary.counts, { matched: 2, amount_mismatch: 0, date_mismatch: 0, probable_match: 0, missing_in_2b: 1, missing_in_books: 0 });
    assert.deepEqual(run.state.followUps!.map((f) => [f.supplierName, f.invoices, f.source]), [['Shree Steel', ['SS/2'], 'model']]);
  } finally {
    await close();
  }
});

test('requests are checked before anything runs', async () => {
  const { call, close } = await start({ liveModel: { name: 'gemini:test', create: () => liveMock() } });
  try {
    const bad = await call<{ error: string; details: string[] }>(
      'POST',
      '/api/runs',
      upload({ business: { name: '', gstin: '27ABC' }, booksCsv: 'Supplier,Amount', period: '2027-02', documents: [{ name: 'x.pdf', mimeType: 'application/pdf', base64: PNG.toString('base64') }] }),
    );
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'invalid-request');
    for (const expected of [/Business name is required/, /Your GSTIN 27ABC: Wrong format/, /Purchase register: The purchase register needs these columns/, /This GSTR-2B is for 2026-11, not 2027-02/, /x\.pdf: the content is not a PDF file/]) {
      assert.ok(bad.json.details.some((d) => expected.test(d)), `${expected} in ${JSON.stringify(bad.json.details)}`);
    }
    const other = await call<{ details: string[] }>('POST', '/api/runs', upload({ business: { name: 'Other', gstin: STEEL } }));
    assert.match(other.json.details.join(' '), /This GSTR-2B belongs to 27BBBBB1111B1Z., not to 27AAPFU0939F1Z./);
    assert.match((await call<{ details: string[] }>('POST', '/api/runs', upload({ model: 'scripted' }))).json.details[0]!, /only knows the sample month/);
    assert.equal((await call('POST', '/api/runs', 'not json', { 'content-type': 'application/json' })).status, 400);
    assert.equal((await call('POST', '/api/runs', undefined, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await call('GET', '/api/runs/nope')).status, 404);
    assert.equal((await call('GET', '/api/runs')).status, 405);
    assert.equal((await call('GET', '/api/nothing')).status, 404);
  } finally {
    await close();
  }
});

test('without a Gemini key the live model is refused, and the key is rationed when set', async () => {
  const none = await start();
  try {
    const refused = await none.call<{ error: string }>('POST', '/api/runs', { dataset: 'sample', model: 'gemini' });
    assert.deepEqual([refused.status, refused.json.error], [400, 'model-unavailable']);
  } finally {
    await none.close();
  }
  const rationed = await start({ liveModel: { name: 'gemini:test', create: () => liveMock() }, limits: { liveRunsPerIpPerHour: 1, bodyBytes: 200_000 } });
  try {
    assert.equal((await rationed.call('POST', '/api/runs', upload())).status, 202);
    const second = await rationed.call<{ error: string }>('POST', '/api/runs', upload());
    assert.deepEqual([second.status, second.json.error], [429, 'rate-limited']);
    assert.equal((await rationed.call('POST', '/api/runs', { dataset: 'sample' })).status, 202, 'the scripted model is not rationed');
    const big = await rationed.call('POST', '/api/runs', { padding: 'x'.repeat(300_000) });
    assert.equal(big.status, 413);
    await rationed.app.idle();
  } finally {
    await rationed.close();
  }
});

test('a failed run resumes at the failed step and reuses the finished ones', async () => {
  let broken = true;
  const flaky = () =>
    liveMock({
      'draft-followup': (req) => {
        if (broken) throw new LlmError('quota', 429, true);
        return { subject: 'GST', body: `Please file ${(JSON.parse(req.prompt) as { invoices: { invoiceNo: string }[] }).invoices.map((i) => i.invoiceNo).join(', ')}.` };
      },
    });
  const { app, call, store, close } = await start({ liveModel: { name: 'gemini:test', create: flaky } });
  try {
    const { id } = (await call<{ id: string }>('POST', '/api/runs', upload())).json;
    await app.idle();
    const failed = (await call<RunView>('GET', `/api/runs/${id}`)).json;
    assert.equal(failed.status, 'failed');
    assert.deepEqual(failed.steps.map((s) => [s.name, s.status, s.attempts]), [
      ['intake', 'done', 1],
      ['reconcile', 'done', 1],
      ['compliance', 'done', 1],
      ['follow-up', 'failed', 3],
    ]);

    broken = false;
    assert.equal((await call('POST', `/api/runs/${id}/resume`)).status, 202);
    await app.idle();
    const done = (await call<RunView>('GET', `/api/runs/${id}`)).json;
    assert.equal(done.status, 'done');
    const reused = store.events(id).filter((e) => e.type === 'step.reused').map((e) => e.step);
    assert.deepEqual(reused, ['intake', 'reconcile', 'compliance']);
    assert.equal((await call<{ error: string }>('POST', `/api/runs/${id}/resume`)).status, 409);
  } finally {
    await close();
  }
});

test('runs left unfinished by a restart are resumed, or closed if they cannot be', async () => {
  const store = new RunStore();
  const { input } = demoMonth();
  store.createRun('left-running', { input });
  store.setMeta('left-running', { dataset: 'sample', model: 'scripted', modelName: 'scripted-demo', label: 'sample', warnings: [] });
  store.createRun('needs-gemini', { input });
  store.setMeta('needs-gemini', { dataset: 'sample', model: 'gemini', modelName: 'gemini:x', label: 'sample', warnings: [] });

  const { app, call, close } = await start({ store });
  try {
    const before = (await call<RunView>('GET', '/api/runs/left-running')).json;
    assert.equal(before.interrupted, true);
    assert.deepEqual(app.resumeInterrupted(), ['left-running']);
    await app.idle();
    assert.equal((await call<RunView>('GET', '/api/runs/left-running')).json.status, 'done');
    assert.equal((await call<RunView>('GET', '/api/runs/needs-gemini')).json.status, 'failed');
    assert.ok(store.events('needs-gemini').some((e) => e.type === 'run.interrupted'));
  } finally {
    await close();
  }
});

test('the web UI is served with a content security policy, and paths cannot escape it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gstsathi-public-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>GSTSathi</title>');
  const { call, close } = await start({ publicDir: dir });
  try {
    const page = await call('GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(page.raw.toString(), '<!doctype html><title>GSTSathi</title>');
    assert.equal((await call('GET', '/assets/..%2f..%2fpackage.json')).status, 404);
    assert.equal((await call('GET', '/missing.js')).status, 404);
    const csv = await call('GET', '/api/templates/purchase-register.csv');
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});
