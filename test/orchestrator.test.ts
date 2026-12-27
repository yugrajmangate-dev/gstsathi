import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LlmError } from '../src/llm/provider.js';
import { runSteps, type StepDef } from '../src/orchestrator/runner.js';
import { RunStore } from '../src/orchestrator/store.js';

type S = { a?: number; b?: number; c?: number };
const noSleep = async () => {};

// Three steps; step b fails `times` times with a retryable or permanent error.
function counterSteps(fail: { times: number; retryable: boolean }) {
  const calls = { a: 0, b: 0, c: 0 };
  const steps: StepDef<S, null>[] = [
    { name: 'a', agent: 'A', run: () => (calls.a++, { a: 1 }) },
    {
      name: 'b',
      agent: 'B',
      run: (s) => {
        calls.b++;
        if (fail.times > 0) {
          fail.times--;
          throw new LlmError('model busy', fail.retryable ? 429 : 400, fail.retryable);
        }
        return { b: (s.a ?? 0) + 1 };
      },
    },
    { name: 'c', agent: 'C', run: (s) => (calls.c++, { c: (s.b ?? 0) + 1 }) },
  ];
  return { steps, calls };
}

test('retryable errors are retried with exponential backoff', async () => {
  const store = new RunStore();
  const { steps, calls } = counterSteps({ times: 2, retryable: true });
  const delays: number[] = [];
  const result = await runSteps(store, 'r1', steps, {}, () => null, { baseDelayMs: 100, sleep: async (ms) => void delays.push(ms) });
  assert.equal(result.status, 'done');
  assert.deepEqual(result.state, { a: 1, b: 2, c: 3 });
  assert.deepEqual(delays, [100, 200]);
  assert.equal(calls.b, 3);
  assert.deepEqual(
    store.steps('r1').map((s) => [s.name, s.status, s.attempts]),
    [['a', 'done', 1], ['b', 'done', 3], ['c', 'done', 1]],
  );
});

test('a run stops after the last attempt and records the failure', async () => {
  const store = new RunStore();
  const { steps, calls } = counterSteps({ times: 5, retryable: true });
  const result = await runSteps(store, 'r2', steps, {}, () => null, { maxAttempts: 2, sleep: noSleep });
  assert.equal(result.status, 'failed');
  assert.equal(store.runStatus('r2'), 'failed');
  assert.equal(calls.c, 0);
});

test('a failed run resumes at the failed step, even from a new process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gstsathi-'));
  const file = join(dir, 'runs.db');
  try {
    const first = counterSteps({ times: 1, retryable: false });
    let store = new RunStore(file);
    const failed = await runSteps(store, 'r3', first.steps, {}, () => null, { sleep: noSleep });
    assert.equal(failed.status === 'failed' ? failed.failedStep : null, 'b');
    assert.equal(first.calls.b, 1, 'permanent errors are not retried');
    store.close();

    store = new RunStore(file); // reopen the same database, as after a restart
    const second = counterSteps({ times: 0, retryable: false });
    const resumed = await runSteps(store, 'r3', second.steps, {}, () => null, { sleep: noSleep });
    assert.equal(resumed.status, 'done');
    assert.deepEqual(resumed.state, { a: 1, b: 2, c: 3 });
    assert.deepEqual(second.calls, { a: 0, b: 1, c: 1 }, 'step a was reused, not repeated');
    const trail = store.events('r3').map((e) => `${e.step ?? '-'}:${e.type}`);
    for (const expected of ['b:step.error', '-:run.failed', 'a:step.reused', '-:run.done']) assert.ok(trail.includes(expected), expected);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('old runs are deleted with everything recorded about them, files included', () => {
  const store = new RunStore();
  store.createRun('old', { x: 1 });
  store.saveFiles('old', [{ id: 'doc-1', name: 'a.pdf', mimeType: 'application/pdf', base64: 'JVBERi0=' }]);
  store.log('old', null, 'run.started');
  store.setMeta('old', { label: 'old' });
  const cutoff = new Date(Date.now() + 1000).toISOString();
  assert.equal(store.deleteRunsBefore(cutoff), 1);
  assert.equal(store.run('old'), null);
  assert.equal(store.file('old', 'doc-1'), null);
  assert.deepEqual(store.events('old'), []);
  assert.equal(store.lastEventId('old'), 0);
});
