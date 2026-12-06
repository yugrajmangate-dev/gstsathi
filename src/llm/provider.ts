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
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

export class GeminiProvider implements LlmProvider {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly model = 'gemini-flash-latest',
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.name = `gemini:${model}`;
  }

  async json<T = unknown>(req: JsonRequest): Promise<T> {
    const parts = [
      { text: req.prompt },
      ...(req.images ?? []).map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.base64 } })),
    ];
    const res = await this.fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: req.schema },
      }),
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new LlmError(`Gemini ${res.status} on ${req.task}: ${detail}`, res.status, res.status === 429 || res.status >= 500);
    }
    const data = (await res.json()) as GeminiResponse;
    const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new LlmError(`Gemini returned invalid JSON on ${req.task}`, 200, true);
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
