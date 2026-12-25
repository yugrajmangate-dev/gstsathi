import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devanagariShare } from '../src/agents/followup.js';
import { coerceExtraction } from '../src/agents/intake.js';
import { gstinCheckChar } from '../src/core/gstin.js';
import { invoiceKey, type Invoice } from '../src/core/reconcile.js';
import { LlmError, MockProvider, type JsonRequest, type MockHandler } from '../src/llm/provider.js';
import { RunStore } from '../src/orchestrator/store.js';
import { loadMonthInput, runMonth, type MonthInput } from '../src/pipeline/month.js';

const make = (first13: string) => first13 + 'Z' + gstinCheckChar(first13 + 'Z');
const BUYER = make('27BBBBB1111B1'); // Maharashtra
const STEEL = make('27AAPFU0939F1'); // supplier in Maharashtra
const LOGI = make('29ABCDE1234F1'); // supplier in Karnataka

const steel = (invoiceNo: string, over: Partial<Invoice> = {}): Invoice => ({
  supplierGstin: STEEL, supplierName: 'Shree Steel', invoiceNo, invoiceDate: '2026-11-05', taxableValue: 10000, igst: 0, cgst: 900, sgst: 900, ...over,
});
const logistics = (invoiceNo: string): Invoice => ({
  supplierGstin: LOGI, supplierName: 'Deccan Logistics', invoiceNo, invoiceDate: '2026-11-12', taxableValue: 20000, igst: 3600, cgst: 0, sgst: 0,
});

const b64 = (s: string) => Buffer.from(s).toString('base64');
// What the model reads from each scanned invoice.
const SCANS: Record<string, unknown> = {
  [b64('scan-1')]: {
    supplierGstin: LOGI, supplierName: 'Deccan Logistics', buyerGstin: BUYER, invoiceNo: 'DL/77', invoiceDate: '2026-11-12',
    description: 'Freight Pune to Bengaluru', taxableValue: '20,000', igst: 3600, cgst: 0, sgst: 0, confidence: 0.95,
  },
  [b64('scan-2')]: { supplierGstin: STEEL, invoiceNo: 'SS/9', invoiceDate: '2026-11-20', taxableValue: 5000, igst: 0, cgst: 450, sgst: 450, confidence: 0.55 },
};

function monthInput(): MonthInput {
  return {
    period: '2026-11',
    today: '2026-12-07',
    business: { gstin: BUYER, name: 'Mangate Fabricators', sector: 'manufacturing' },
    books: [steel('SS/1'), steel('SS/2'), steel('SS/3'), logistics('DL/76')],
    documents: [
      { id: 'scan-1', mimeType: 'image/jpeg', base64: b64('scan-1') },
      { id: 'scan-2', mimeType: 'image/jpeg', base64: b64('scan-2') },
    ],
    gstr2b: [steel('SS/1'), steel('SS/2', { taxableValue: 5000, cgst: 450, sgst: 450 }), steel('SS/3'), logistics('DL/77')],
    descriptions: { [invoiceKey(steel('SS/3'))]: 'Diwali gifts for dealers' },
    supplierLanguages: { [STEEL]: 'mr' },
  };
}

const invoiceNos = (req: JsonRequest) => (JSON.parse(req.prompt) as { invoices: { invoiceNo: string }[] }).invoices.map((i) => i.invoiceNo).join(', ');

// A model that reads the scans, classifies nothing as blocked and drafts grounded messages.
function handlers(over: Record<string, MockHandler> = {}): Record<string, MockHandler> {
  return {
    'extract-invoice': (req: JsonRequest) => SCANS[req.images![0]!.base64],
    'classify-purchases': () => ({ items: [] }),
    'draft-followup': (req: JsonRequest) => {
      const invoices = invoiceNos(req);
      return /Write in Marathi/.test(req.system)
        ? { subject: 'GST पाठपुरावा', body: `नमस्कार, कृपया ${invoices} तपासा.` }
        : { subject: 'GST follow-up', body: `Please check ${invoices}.` };
    },
    ...over,
  };
}

const noSleep = { sleep: async () => {} };

test('a month runs end to end through all four agents', async () => {
  const store = new RunStore();
  const llm = new MockProvider(handlers());
  const result = await runMonth(store, 'nov', monthInput(), llm, noSleep);
  assert.equal(result.status, 'done');
  const { intake, reconciliation, compliance, followUps, report } = result.state;

  // Intake: one scan accepted (amount "20,000" coerced), one sent to review for low confidence.
  assert.deepEqual(intake!.invoices.map((i) => i.invoiceNo), ['DL/77']);
  assert.deepEqual(intake!.review.map((r) => r.findings.map((f) => f.rule)), [['low-confidence']]);

  // Reconciliation: DL/76 is missing and DL/77 matches exactly (not paired as a typo).
  const statuses = Object.fromEntries(reconciliation!.results.map((r) => [r.books!.invoiceNo, r.status]));
  assert.deepEqual(statuses, { 'SS/1': 'matched', 'SS/2': 'amount_mismatch', 'SS/3': 'matched', 'DL/76': 'missing_in_2b', 'DL/77': 'matched' });

  // Compliance: gifts are blocked under 17(5)(h); short-filed and missing credit is at risk.
  assert.deepEqual(compliance!.totals, { eligible: 6300, atRisk: 4500, blocked: 1800 });
  const gifts = compliance!.items.find((i) => i.invoiceNo === 'SS/3')!;
  assert.equal(gifts.assessment.reasons[0]!.section, '17(5)(h)');

  // Follow-ups: one per supplier, grounded, in the supplier's language.
  assert.deepEqual(followUps!.map((f) => [f.supplierName, f.invoices, f.language, f.source, f.status]), [
    ['Shree Steel', ['SS/2'], 'mr', 'model', 'draft'],
    ['Deccan Logistics', ['DL/76'], 'en', 'model', 'draft'],
  ]);

  assert.deepEqual(report!.actions, [
    'Check 1 invoice in the review queue before they enter the books.',
    'Approve and send 2 supplier follow-ups to recover ₹4,500 of credit.',
    'Do not claim ₹1,800 of blocked or time-barred credit.',
    'Claim ₹6,300 of eligible credit in GSTR-3B for 2026-11.',
  ]);

  // The model was asked about the one purchase the keyword rules did not recognise.
  const classify = llm.calls.filter((c) => c.task === 'classify-purchases');
  assert.equal(classify.length, 1);
  assert.match(classify[0]!.prompt, /Freight Pune to Bengaluru/);
  assert.doesNotMatch(classify[0]!.prompt, /Diwali gifts/);

  // Audit trail: every step started and finished.
  const trail = store.events('nov').map((e) => `${e.step ?? '-'}:${e.type}`);
  for (const step of ['intake', 'reconcile', 'compliance', 'follow-up', 'report']) {
    assert.ok(trail.includes(`${step}:step.done`), step);
  }
});

test('a rate-limited model is retried and the run still completes', async () => {
  let failures = 1;
  const llm = new MockProvider(
    handlers({
      'draft-followup': (req) => {
        if (failures-- > 0) throw new LlmError('quota', 429, true);
        return handlers()['draft-followup']!(req);
      },
    }),
  );
  const store = new RunStore();
  const result = await runMonth(store, 'nov', monthInput(), llm, noSleep);
  assert.equal(result.status, 'done');
  assert.ok(store.events('nov').some((e) => e.step === 'follow-up' && e.type === 'step.error' && e.data.willRetry === true));
  assert.equal(llm.calls.filter((c) => c.task === 'extract-invoice').length, 2, 'earlier steps were not repeated');
});

test('an AI suggestion moves credit to "at risk" but never blocks it, and is ignored for unknown keys', async () => {
  const dl77 = invoiceKey(logistics('DL/77'));
  const llm = new MockProvider(
    handlers({
      'classify-purchases': () => ({
        items: [
          { key: dl77, category: 'food-catering', reason: 'looks like a meal' },
          { key: invoiceKey(steel('SS/1')), category: 'gifts-samples' }, // not asked about
        ],
      }),
    }),
  );
  const result = await runMonth(new RunStore(), 'nov', monthInput(), llm, noSleep);
  const items = result.state.compliance!.items;
  const flagged = items.find((i) => i.invoiceNo === 'DL/77')!.assessment;
  assert.deepEqual([flagged.verdict, flagged.eligible, flagged.atRisk, flagged.blocked], ['at_risk', 0, 3600, 0]);
  assert.match(flagged.reasons.at(-1)!.message, /suggested by AI: looks like a meal/);
  assert.equal(items.find((i) => i.invoiceNo === 'SS/1')!.assessment.verdict, 'eligible');
});

test('ungrounded drafts and a missing classifier fall back safely', async () => {
  const llm = new MockProvider({
    'extract-invoice': handlers()['extract-invoice']!,
    // no 'classify-purchases' handler: the classifier is unavailable
    'draft-followup': () => ({ subject: 'Hello', body: 'Please file your invoices.' }), // names no invoice
  });
  const store = new RunStore();
  const result = await runMonth(store, 'nov', monthInput(), llm, noSleep);
  assert.equal(result.status, 'done');
  assert.deepEqual(result.state.followUps!.map((f) => [f.source, f.language]), [['template', 'en'], ['template', 'en']]);
  assert.match(result.state.followUps![0]!.body, /SS\/2 dated 2026-11-05/);
  const types = store.events('nov').map((e) => e.type);
  assert.ok(types.includes('compliance.classifier-unavailable'));
  assert.ok(types.includes('followup.ungrounded'));
});

test('a Hindi or Marathi draft in Latin letters is asked for again, then replaced by the template', async () => {
  // Marathi written in Latin letters, as the model sometimes does.
  const latin = (req: JsonRequest) => ({ subject: 'GST follow-up', body: `Namaskar, kripaya ${invoiceNos(req)} tapasa.` });
  const wrongScript = (store: RunStore) =>
    store.events('nov').filter((e) => e.type === 'followup.wrong-script').map((e) => [e.data.language, e.data.willRetry]);

  // Fixed when asked again.
  let llm = new MockProvider(handlers({ 'draft-followup': (req) => (/not in Devanagari/.test(req.system) ? handlers()['draft-followup']!(req) : latin(req)) }));
  let store = new RunStore();
  let result = await runMonth(store, 'nov', monthInput(), llm, noSleep);
  assert.deepEqual(result.state.followUps!.map((f) => [f.supplierName, f.language, f.source]), [
    ['Shree Steel', 'mr', 'model'],
    ['Deccan Logistics', 'en', 'model'],
  ]);
  assert.match(result.state.followUps![0]!.body, /कृपया SS\/2/);
  assert.equal(llm.calls.filter((c) => c.task === 'draft-followup').length, 3, 'one extra request, for the Marathi draft only');
  assert.match(llm.calls.find((c) => c.task === 'draft-followup')!.system, /Write in Marathi, in Devanagari script/);
  assert.deepEqual(wrongScript(store), [['mr', true]]);

  // Still in Latin letters: the template is used, and labelled English.
  llm = new MockProvider(handlers({ 'draft-followup': latin }));
  store = new RunStore();
  result = await runMonth(store, 'nov', monthInput(), llm, noSleep);
  assert.deepEqual(result.state.followUps!.map((f) => [f.supplierName, f.language, f.source]), [
    ['Shree Steel', 'en', 'template'],
    ['Deccan Logistics', 'en', 'model'],
  ]);
  assert.deepEqual(wrongScript(store), [['mr', true], ['mr', false]]);
});

test('the Devanagari share ignores names, invoice numbers and GST terms', () => {
  assert.equal(devanagariShare('Namaskar, kripaya SS/2 tapasa.'), 0);
  assert.equal(devanagariShare('Dear Shree Steel team, please check SS/2.', ['Shree Steel', 'SS/2']), 0);
  assert.equal(devanagariShare('नमस्कार Shree Steel टीम, GSTR-2B मध्ये SS/2 नाही. GST', ['Shree Steel', 'SS/2']), 1);
  assert.equal(devanagariShare(''), 0);
});

test('model output is coerced or rejected, never trusted', () => {
  const ok = coerceExtraction({ supplierGstin: ' 27aapfu0939f1zv ', invoiceNo: 'A/1', invoiceDate: '2026-11-01', taxableValue: '₹1,000.50', igst: 0, cgst: '90.05', sgst: 90.05, confidence: 2 });
  assert.equal(ok?.supplierGstin, '27AAPFU0939F1ZV');
  assert.equal(ok?.taxableValue, 1000.5);
  assert.equal(ok?.confidence, 1);
  assert.equal(coerceExtraction({ invoiceNo: 'A/1', invoiceDate: '01/11/2026', taxableValue: 1, igst: 0, cgst: 0, sgst: 0 }), null);
  assert.equal(coerceExtraction({ invoiceNo: 'A/1', invoiceDate: '2026-11-01', taxableValue: -5, igst: 0, cgst: 0, sgst: 0 }), null);
  assert.equal(coerceExtraction('not json'), null);
});

test('a run stores its files once, apart from its input, and gets them back for a resume', async () => {
  const store = new RunStore();
  const input = monthInput();
  await runMonth(store, 'files', input, new MockProvider(handlers()), noSleep);
  const stored = store.initialState<{ input: { documents: Record<string, unknown>[] } }>('files')!.input;
  assert.deepEqual(stored.documents, [
    { id: 'scan-1', mimeType: 'image/jpeg', bytes: 6 },
    { id: 'scan-2', mimeType: 'image/jpeg', bytes: 6 },
  ]);
  assert.equal(store.file('files', 'scan-2')?.base64, b64('scan-2'));
  assert.deepEqual(loadMonthInput(store, 'files'), input);
});
