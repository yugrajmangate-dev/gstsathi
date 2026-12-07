import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider, LlmError, type JsonRequest } from '../src/llm/provider.js';

const REQ: JsonRequest = {
  task: 'extract-invoice',
  system: 'Read invoices.',
  prompt: 'Extract the fields.',
  schema: { type: 'object' },
  images: [{ mimeType: 'application/pdf', base64: 'JVBERi0=' }],
};
const ok = (value: unknown) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] }, finishReason: 'STOP' }] }));
const fail = (status: number, retryDelay?: string) =>
  new Response(JSON.stringify({ error: { code: status, details: retryDelay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] : [] } }), { status });

// A fake fetch that answers from a script and records what was sent.
function fakeFetch(answers: (Response | Error)[]) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init! });
    const next = answers.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, sent };
}

function provider(answers: (Response | Error)[]) {
  const waits: number[] = [];
  const f = fakeFetch(answers);
  const p = new GeminiProvider('test-key', 'gemini-test', f.fn, { sleep: async (ms) => void waits.push(ms) });
  return { p, waits, sent: f.sent };
}

test('a call sends the schema, the file and the key, and parses the JSON answer', async () => {
  const { p, sent } = provider([ok({ invoiceNo: 'A/1' })]);
  assert.deepEqual(await p.json(REQ), { invoiceNo: 'A/1' });
  assert.equal(sent[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
  assert.equal((sent[0]!.init.headers as Record<string, string>)['x-goog-api-key'], 'test-key');
  const body = JSON.parse(String(sent[0]!.init.body));
  assert.deepEqual(body.generationConfig, { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: { type: 'object' } });
  assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0=' } });
  assert.equal(p.name, 'gemini:gemini-test');
});

test('a rate limit waits as long as Gemini asks, then retries', async () => {
  const { p, waits } = provider([fail(429, '3.2s'), fail(503), ok({ ok: true })]);
  assert.deepEqual(await p.json(REQ), { ok: true });
  assert.deepEqual(waits, [3200, 2000]);
});

test('a long suggested wait, such as a daily quota, fails the call as retryable', async () => {
  const { p, waits } = provider([fail(429, '3600s')]);
  await assert.rejects(p.json(REQ), (err: unknown) => err instanceof LlmError && err.status === 429 && err.retryable);
  assert.deepEqual(waits, []);
});

test('client errors are not retried', async () => {
  const { p, waits } = provider([fail(400)]);
  await assert.rejects(p.json(REQ), (err: unknown) => err instanceof LlmError && err.status === 400 && !err.retryable);
  assert.deepEqual(waits, []);
});

test('network errors are retried, then reported as retryable', async () => {
  const flaky = provider([new TypeError('fetch failed'), ok({ ok: 1 })]);
  assert.deepEqual(await flaky.p.json(REQ), { ok: 1 });
  assert.deepEqual(flaky.waits, [1000]);
  const down = provider([new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed')]);
  await assert.rejects(down.p.json(REQ), (err: unknown) => err instanceof LlmError && err.retryable && /unreachable/.test(err.message));
  assert.deepEqual(down.waits, [1000, 2000]);
});

test('a blocked or empty answer is a permanent error with the reason', async () => {
  const { p } = provider([new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }))]);
  await assert.rejects(p.json(REQ), (err: unknown) => err instanceof LlmError && !err.retryable && /\(SAFETY\)/.test(err.message));
});
