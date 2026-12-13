// LLM access behind one small interface, so agents never depend on a vendor SDK.
// GeminiProvider calls the Gemini REST API; MockProvider gives deterministic answers
// for tests and for the offline demo.

export interface JsonRequest {
  task: string; // names the job, e.g. "extract-invoice"; used for logs and mocks
  system: string;
  prompt: string;
  schema: Record<string, unknown>; // JSON Schema of the expected answer
  images?: { mimeType: string; base64: string }[];
}

export interface LlmProvider {
  readonly name: string;
  json<T = unknown>(req: JsonRequest): Promise<T>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
}

// Short waits inside one call; the orchestrator's step retries handle longer outages.
export interface RetryPolicy {
  maxRetries?: number; // extra attempts per call after a 429, a 5xx or a network error
  maxWaitMs?: number; // a longer suggested wait (such as a daily quota) fails the call instead
  timeoutMs?: number; // per request
  sleep?: (ms: number) => Promise<void>;
}

// Gemini puts the wait it wants in error.details[].retryDelay, such as "17s".
export function suggestedDelayMs(body: string): number | null {
  try {
    const parsed = JSON.parse(body) as { error?: { details?: { retryDelay?: string }[] } };
    for (const d of parsed.error?.details ?? []) {
      const m = /^(\d+(?:\.\d+)?)s$/.exec(d.retryDelay ?? '');
      if (m) return Math.ceil(Number(m[1]) * 1000);
    }
  } catch {
    // not JSON: use the default backoff
  }
  return null;
}

export class GeminiProvider implements LlmProvider {
  readonly name: string;
  private readonly retry: Required<RetryPolicy>;

  constructor(
    private readonly apiKey: string,
    private readonly model = 'gemini-flash-lite-latest',
    private readonly fetchFn: typeof fetch = fetch,
    retry: RetryPolicy = {},
  ) {
    this.name = `gemini:${model}`;
    this.retry = {
      maxRetries: 2,
      maxWaitMs: 20_000,
      timeoutMs: 90_000,
      sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      ...retry,
    };
  }

  async json<T = unknown>(req: JsonRequest): Promise<T> {
    const parts = [
      { text: req.prompt },
      ...(req.images ?? []).map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.base64 } })),
    ];
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: req.schema },
    });

    for (let attempt = 0; ; attempt++) {
      const backoff = 1000 * 2 ** attempt;
      let res: Response;
      try {
        res = await this.fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body,
          signal: AbortSignal.timeout(this.retry.timeoutMs),
        });
      } catch (err) {
        if (attempt < this.retry.maxRetries) {
          await this.retry.sleep(backoff);
          continue;
        }
        throw new LlmError(`Gemini unreachable on ${req.task}: ${err instanceof Error ? err.message : String(err)}`, 0, true);
      }

      if (!res.ok) {
        const detail = await res.text();
        const retryable = res.status === 429 || res.status >= 500;
        const wait = suggestedDelayMs(detail) ?? backoff;
        if (retryable && attempt < this.retry.maxRetries && wait <= this.retry.maxWaitMs) {
          await this.retry.sleep(wait);
          continue;
        }
        throw new LlmError(`Gemini ${res.status} on ${req.task}: ${detail.slice(0, 300)}`, res.status, retryable);
      }

      const data = (await res.json()) as GeminiResponse;
      const candidate = data.candidates?.[0];
      const text = (candidate?.content?.parts ?? []).map((p) => p.text ?? '').join('');
      try {
        return JSON.parse(text) as T;
      } catch {
        // At temperature 0 the same request gives the same answer, so this is not retried;
        // each agent has a safe fallback (review queue, template, no suggestion).
        const why = data.promptFeedback?.blockReason ?? candidate?.finishReason ?? 'no text';
        throw new LlmError(`Gemini returned no valid JSON on ${req.task} (${why})`, 200, false);
      }
    }
  }
}

export type MockHandler = (req: JsonRequest) => unknown;

export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly calls: JsonRequest[] = [];

  constructor(private readonly handlers: Record<string, MockHandler>) {}

  async json<T = unknown>(req: JsonRequest): Promise<T> {
    this.calls.push(req);
    const handler = this.handlers[req.task];
    if (!handler) throw new LlmError(`No mock answer for task ${req.task}`, 501, false);
    return handler(req) as T;
  }
}
