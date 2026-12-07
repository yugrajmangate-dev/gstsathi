import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGstin } from '../src/core/gstin.js';
import { demoMonth, SUPPLIERS } from '../src/demo/month.js';
import { ScriptedProvider } from '../src/demo/scripted.js';
import { RunStore } from '../src/orchestrator/store.js';
import { runMonth } from '../src/pipeline/month.js';

const noSleep = { sleep: async () => {} };

test('the sample invoices are well-formed PDFs with a valid cross-reference table', () => {
  for (const doc of demoMonth().documents) {
    const text = doc.pdf.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4\n'), doc.name);
    assert.ok(text.endsWith('%%EOF\n'), doc.name);
    const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
    assert.ok(text.startsWith('xref\n0 8\n', startxref), 'startxref points at the xref table');
    const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    assert.equal(offsets.length, 7);
    offsets.forEach((offset, i) => assert.ok(text.startsWith(`${i + 1} 0 obj\n`, offset), `object ${i + 1} offset`));
    const stream = /<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(text)!;
    assert.equal(Number(stream[1]), stream[2]!.length, 'stream length');
  }
});

test('the sample month has the faults it is meant to show', () => {
  const { input, readings } = demoMonth();
  assert.equal(validateGstin(input.business.gstin).valid, true);
  for (const s of Object.values(SUPPLIERS)) assert.equal(validateGstin(s.gstin).valid, true, s.name);
  assert.equal(validateGstin(String(readings['doc-2']!.supplierGstin)).valid, false, 'doc-2 misprints the supplier GSTIN');
  assert.equal(validateGstin(String(readings['doc-3']!.buyerGstin)).valid, true, 'doc-3 is billed to another valid GSTIN');
  assert.notEqual(readings['doc-3']!.buyerGstin, input.business.gstin);
});

test('the sample month runs end to end on the scripted model', async () => {
  const demo = demoMonth();
  const store = new RunStore();
  const llm = new ScriptedProvider(demo, { simulateRateLimit: true });
  const result = await runMonth(store, 'demo', demo.input, llm, noSleep);
  assert.equal(result.status, 'done');
  const { intake, reconciliation, compliance, followUps, report } = result.state;

  assert.deepEqual(intake!.invoices.map((i) => i.invoiceNo), ['LTH/0941']);
  assert.deepEqual(
    intake!.review.map((r) => [r.documentId, r.findings.map((f) => f.rule)]),
    [
      ['doc-2', ['supplier-gstin']],
      ['doc-3', ['buyer-gstin']],
    ],
  );

  assert.deepEqual(reconciliation!.summary.counts, { matched: 11, amount_mismatch: 1, date_mismatch: 1, probable_match: 1, missing_in_2b: 2, missing_in_books: 2 });
  assert.deepEqual(compliance!.totals, { eligible: 117531, atRisk: 29280, blocked: 700 });
  const verdict = (no: string) => compliance!.items.find((i) => i.invoiceNo === no)!.assessment;
  assert.equal(verdict('HS/5521').verdict, 'blocked');
  assert.equal(verdict('ASH/1093').verdict, 'at_risk');
  assert.match(verdict('ASH/1093').reasons.at(-1)!.message, /suggested by AI/);

  assert.deepEqual(
    followUps!.map((f) => [f.supplierName, f.invoices, f.language, f.source, f.atRisk]),
    [
      ['Deccan Freight Carriers', ['DFC/1187'], 'en', 'model', 1200],
      ['Om Sai Packaging', ['OSP/318'], 'mr', 'model', 6912],
      ['Bharat Industrial Gases Ltd', ['BIG/N/7781'], 'hi', 'model', 9360],
      ['Shree Ganesh Steel Traders', ['SGT/2638'], 'mr', 'model', 3240],
    ],
  );
  const bodyOf = (name: string) => followUps!.find((f) => f.supplierName === name)!.body;
  assert.match(bodyOf('Shree Ganesh Steel Traders'), /^नमस्कार/);
  assert.match(bodyOf('Shree Ganesh Steel Traders'), /₹22,410/);
  assert.match(bodyOf('Bharat Industrial Gases Ltd'), /^नमस्ते/);
  assert.match(bodyOf('Deccan Freight Carriers'), /shows it as DFC\/1137/);

  assert.deepEqual(report!.actions, [
    'Check 2 invoices in the review queue before they enter the books.',
    'Check 2 invoices that are in GSTR-2B but not in your books (₹6,768 of credit); record them if they are yours.',
    'Approve and send 4 supplier follow-ups to recover ₹20,712 of credit.',
    'Confirm how 1 purchase flagged by AI was used (₹1,800) before claiming it.',
    'Do not claim ₹700 of blocked or time-barred credit.',
    'Claim ₹1,17,531 of eligible credit in GSTR-3B for 2026-11.',
  ]);

  // The simulated rate limit was retried at the follow-up step.
  const errors = store.events('demo').filter((e) => e.type === 'step.error');
  assert.deepEqual(errors.map((e) => [e.step, e.data.willRetry]), [['follow-up', true]]);
});

test('the scripted model refuses documents that are not in the sample month', async () => {
  const demo = demoMonth();
  const input = { ...demo.input, documents: [{ id: 'mine', mimeType: 'application/pdf', base64: Buffer.from('%PDF-1.4 other').toString('base64') }] };
  const result = await runMonth(new RunStore(), 'other', input, new ScriptedProvider(demo), noSleep);
  assert.equal(result.status, 'done');
  assert.deepEqual(result.state.intake!.review.map((r) => [r.documentId, r.findings[0]!.rule]), [['mine', 'unreadable']]);
});
