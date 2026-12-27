// Runs an explicit graph of steps in order, persisting each step's output.
// Retries only errors marked retryable (rate limits, server errors), with exponential
// backoff. Re-running a failed run resumes it: finished steps are loaded, not repeated.
import { LlmError } from '../llm/provider.js';
import type { RunStore } from './store.js';

export interface StepDef<S, C> {
  name: string;
  agent: string; // who does the work, for the audit trail
  run: (state: S, ctx: C) => Promise<Partial<S>> | Partial<S>;
}

export interface RunOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export type RunResult<S> =
  | { status: 'done'; state: S }
  | { status: 'failed'; state: S; failedStep: string; error: string };

export const isRetryable = (err: unknown) => err instanceof LlmError && err.retryable;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runSteps<S extends object, C>(
  store: RunStore,
  runId: string,
  steps: StepDef<S, C>[],
  initial: S,
  contextFor: (step: string) => C,
  options: RunOptions = {},
  toStored: (initial: S) => unknown = (s) => s, // what to persist as the run's input
): Promise<RunResult<S>> {
  const { maxAttempts = 3, baseDelayMs = 500, sleep = defaultSleep } = options;
  store.createRun(runId, toStored(initial));
  store.log(runId, null, 'run.started', { steps: steps.map((s) => s.name) });
  let state = { ...initial };

  for (const step of steps) {
    const saved = store.completedOutput(runId, step.name);
    if (saved !== undefined) {
      state = { ...state, ...(saved as Partial<S>) };
      store.log(runId, step.name, 'step.reused', { reason: 'finished in an earlier attempt' });
      continue;
    }

    for (let attempt = 1; ; attempt++) {
      store.startStep(runId, step.name, attempt);
      store.log(runId, step.name, 'step.started', { agent: step.agent, attempt });
      const started = Date.now();
      try {
        const output = await step.run(state, contextFor(step.name));
        store.finishStep(runId, step.name, output);
        store.log(runId, step.name, 'step.done', { ms: Date.now() - started });
        state = { ...state, ...output };
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const retry = isRetryable(err) && attempt < maxAttempts;
        store.log(runId, step.name, 'step.error', { attempt, message, willRetry: retry });
        if (!retry) {
          store.failStep(runId, step.name, message);
          store.finishRun(runId, 'failed');
          store.log(runId, null, 'run.failed', { step: step.name });
          return { status: 'failed', state, failedStep: step.name, error: message };
        }
        await sleep(baseDelayMs * 2 ** (attempt - 1));
      }
    }
  }

  store.finishRun(runId, 'done');
  store.log(runId, null, 'run.done', {});
  return { status: 'done', state };
}
