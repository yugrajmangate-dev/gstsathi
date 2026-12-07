// HTTP API and static web UI, on Node's built-in http module.
// Runs execute in the background; the UI polls their progress and audit trail.
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { demoMonth } from '../demo/month.js';
import { ScriptedProvider } from '../demo/scripted.js';
import { BOOKS_TEMPLATE } from '../io/books.js';
import type { LlmProvider } from '../llm/provider.js';
import type { RunOptions } from '../orchestrator/runner.js';
import type { RunStore } from '../orchestrator/store.js';
import { runMonth, type MonthInput } from '../pipeline/month.js';
import { prepareRun, SECTORS, UPLOAD_LIMITS } from './request.js';
import { buildProgress, buildRunView, documentInfo, runInput, type FollowUpView, type ModelChoice, type RunMeta } from './view.js';

export interface LiveModel {
  name: string;
  create: () => LlmProvider;
}

export interface AppOptions {
  store: RunStore;
  publicDir?: string | null; // the built web UI
  liveModel?: LiveModel | null; // null when no Gemini key is set
  today?: () => string; // yyyy-mm-dd
  runOptions?: RunOptions;
  scriptedLatencyMs?: number;
  trustProxy?: boolean; // read the client address from X-Forwarded-For (behind Render's proxy)
  limits?: { bodyBytes?: number; liveRunsPerDay?: number; liveRunsPerIpPerHour?: number };
}

export interface App {
  server: Server;
  resumeInterrupted(): string[];
  idle(): Promise<void>;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

// India Standard Time, since GST dates are Indian dates.
export const todayInIndia = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' || Buffer.isBuffer(body) ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(res.req.method === 'HEAD' ? undefined : data);
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'json-only', 'Send the request as application/json.');
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) throw new HttpError(413, 'too-large', `The request is over ${Math.round(limit / 1024 / 1024)} MB.`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'too-large', `The request is over ${Math.round(limit / 1024 / 1024)} MB.`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad-json', 'The request body is not valid JSON.');
  }
}

// Caps runs on the shared Gemini key, so one visitor cannot use up the day's free quota.
class LiveQuota {
  private day = '';
  private usedToday = 0;
  private readonly recent = new Map<string, number[]>();

  constructor(
    private readonly perDay: number,
    private readonly perIpPerHour: number,
  ) {}

  take(ip: string, now = Date.now()): string | null {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.usedToday = 0;
      this.recent.clear();
    }
    const mine = (this.recent.get(ip) ?? []).filter((t) => now - t < 3_600_000);
    if (this.usedToday >= this.perDay) return "Today's Gemini runs on this demo are used up. The sample month still runs on the scripted model.";
    if (mine.length >= this.perIpPerHour) return `This demo allows ${this.perIpPerHour} Gemini runs an hour per visitor. Try again later.`;
    mine.push(now);
    this.recent.set(ip, mine);
    this.usedToday++;
    return null;
  }
}

class RunManager {
  private readonly active = new Map<string, Promise<void>>();

  constructor(
    private readonly store: RunStore,
    private readonly provider: (model: ModelChoice) => LlmProvider,
    private readonly runOptions?: RunOptions,
  ) {}

  isActive(id: string) {
    return this.active.has(id);
  }

  start(id: string, input: MonthInput, meta: RunMeta) {
    this.store.setMeta(id, meta as unknown as Record<string, unknown>);
    this.launch(id, input, meta.model);
  }

  // Runs (or resumes) a month in the background; finished steps are reused.
  launch(id: string, input: MonthInput, model: ModelChoice) {
    const task = runMonth(this.store, id, input, this.provider(model), this.runOptions)
      .then(
        () => undefined,
        (err: unknown) => {
          console.error(`Run ${id} stopped unexpectedly:`, err);
          this.store.log(id, null, 'run.crashed', { message: String(err).slice(0, 300) });
          this.store.finishRun(id, 'failed');
        },
      )
      .finally(() => this.active.delete(id));
    this.active.set(id, task);
  }

  async idle() {
    while (this.active.size) await Promise.allSettled([...this.active.values()]);
  }
}

export function createApp(options: AppOptions): App {
  const { store, liveModel = null, today = todayInIndia, trustProxy = false } = options;
  const publicDir = options.publicDir ? resolve(options.publicDir) : null;
  const limits = { bodyBytes: 25 * 1024 * 1024, liveRunsPerDay: 25, liveRunsPerIpPerHour: 4, ...options.limits };
  const quota = new LiveQuota(limits.liveRunsPerDay, limits.liveRunsPerIpPerHour);
  const runs = new RunManager(
    store,
    (model) => (model === 'gemini' ? liveModel!.create() : new ScriptedProvider(demoMonth(), { latencyMs: options.scriptedLatencyMs ?? 500, simulateRateLimit: true })),
    options.runOptions,
  );

  const clientIp = (req: IncomingMessage) => {
    const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0]!.trim() : '';
    return forwarded || req.socket.remoteAddress || 'unknown';
  };

  const requireLive = (req: IncomingMessage) => {
    if (!liveModel) throw new HttpError(400, 'model-unavailable', 'This server has no Gemini API key. The sample month runs on the scripted model.');
    const refusal = quota.take(clientIp(req));
    if (refusal) throw new HttpError(429, 'rate-limited', refusal);
  };

  const findRun = (id: string) => {
    const run = store.run(id);
    if (!run) throw new HttpError(404, 'not-found', 'No run with this id. Runs are deleted after 24 hours.');
    return run;
  };

  type Handler = (req: IncomingMessage, res: ServerResponse, params: string[], url: URL) => Promise<void> | void;
  const routes: [string, RegExp, Handler][] = [
    ['GET', /^\/api\/health$/, (_req, res) => send(res, 200, { ok: true, models: { scripted: 'scripted-demo', gemini: liveModel?.name ?? null } })],

    [
      'GET',
      /^\/api\/sample$/,
      (_req, res) => {
        const { input } = demoMonth();
        send(res, 200, {
          business: input.business,
          period: input.period,
          today: input.today,
          books: input.books,
          gstr2b: input.gstr2b,
          descriptions: input.descriptions,
          documents: input.documents.map(documentInfo),
        });
      },
    ],

    [
      'GET',
      /^\/api\/sample\/documents\/([\w-]+)$/,
      (_req, res, [docId]) => {
        const doc = demoMonth().documents.find((d) => d.id === docId);
        if (!doc) throw new HttpError(404, 'not-found', 'No such sample document.');
        send(res, 200, doc.pdf, { 'Content-Type': doc.mimeType, 'Content-Disposition': `inline; filename="${doc.name}"`, 'Cache-Control': 'public, max-age=3600' });
      },
    ],

    [
      'GET',
      /^\/api\/upload-info$/,
      (_req, res) => send(res, 200, { sectors: SECTORS, maxDocuments: UPLOAD_LIMITS.documents, maxDocumentBytes: UPLOAD_LIMITS.documentBytes, retentionHours: 24 }),
    ],

    [
      'GET',
      /^\/api\/templates\/purchase-register\.csv$/,
      (_req, res) => send(res, 200, `${BOOKS_TEMPLATE}\n`, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="purchase-register-template.csv"' }),
    ],

    [
      'POST',
      /^\/api\/runs$/,
      async (req, res) => {
        const body = await readJson(req, limits.bodyBytes);
        const prepared = prepareRun(body, today());
        if (!prepared.ok) throw new HttpError(400, 'invalid-request', 'The data needs fixing before a run can start.', prepared.errors);
        const { input, meta } = prepared.run;
        if (meta.model === 'gemini') requireLive(req);
        const id = randomUUID();
        runs.start(id, input, { ...meta, modelName: meta.model === 'gemini' ? liveModel!.name : 'scripted-demo' });
        send(res, 202, { id });
      },
    ],

    [
      'GET',
      /^\/api\/runs\/([\w-]+)$/,
      (_req, res, [id]) => {
        const view = buildRunView(store, id!, runs.isActive(id!));
        if (!view) throw new HttpError(404, 'not-found', 'No run with this id. Runs are deleted after 24 hours.');
        send(res, 200, view);
      },
    ],

    [
      'GET',
      /^\/api\/runs\/([\w-]+)\/progress$/,
      (_req, res, [id], url) => {
        const after = Number(url.searchParams.get('after') ?? 0);
        if (!Number.isInteger(after) || after < 0) throw new HttpError(400, 'bad-request', 'after must be an event id.');
        const progress = buildProgress(store, id!, runs.isActive(id!), after);
        if (!progress) throw new HttpError(404, 'not-found', 'No run with this id.');
        send(res, 200, progress);
      },
    ],

    [
      'GET',
      /^\/api\/runs\/([\w-]+)\/documents\/([\w-]+)$/,
      (_req, res, [id, docId]) => {
        findRun(id!);
        const doc = runInput(store, id!)?.documents.find((d) => d.id === docId);
        if (!doc) throw new HttpError(404, 'not-found', 'No such document in this run.');
        const name = (doc.name ?? doc.id).replace(/"/g, '');
        send(res, 200, Buffer.from(doc.base64, 'base64'), {
          'Content-Type': doc.mimeType,
          'Content-Disposition': `inline; filename="${name}"`,
          'Cache-Control': 'private, max-age=3600',
          'X-Frame-Options': 'SAMEORIGIN',
        });
      },
    ],

    [
      'POST',
      /^\/api\/runs\/([\w-]+)\/resume$/,
      (req, res, [id]) => {
        const run = findRun(id!);
        if (runs.isActive(id!)) throw new HttpError(409, 'running', 'This run is still running.');
        if (run.status === 'done') throw new HttpError(409, 'finished', 'This run has already finished.');
        const meta = run.meta as unknown as RunMeta;
        if (meta.model === 'gemini') requireLive(req);
        runs.launch(id!, runInput(store, id!)!, meta.model);
        send(res, 202, { id });
      },
    ],

    [
      'POST',
      /^\/api\/runs\/([\w-]+)\/follow-ups\/([0-9A-Z]{15})$/,
      async (req, res, [id, gstin]) => {
        findRun(id!);
        const body = await readJson(req, 64 * 1024);
        const action = (body as { action?: unknown } | null)?.action;
        if (action !== 'approve' && action !== 'reject') throw new HttpError(400, 'bad-request', 'action must be "approve" or "reject".');
        const view = buildRunView(store, id!, runs.isActive(id!))!;
        if (!view.state.followUps?.some((f) => f.supplierGstin === gstin)) throw new HttpError(404, 'not-found', 'No follow-up draft for this supplier.');
        store.decide(id!, 'follow-up', gstin!, action === 'approve' ? 'approved' : 'rejected');
        const updated = buildRunView(store, id!, runs.isActive(id!))!.state.followUps!.find((f) => f.supplierGstin === gstin) as FollowUpView;
        send(res, 200, updated);
      },
    ],
  ];

  async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
    if (!publicDir || (req.method !== 'GET' && req.method !== 'HEAD')) throw new HttpError(404, 'not-found', 'Not found.');
    let path: string;
    try {
      path = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      throw new HttpError(400, 'bad-request', 'Malformed path.');
    }
    const file = resolve(publicDir, `.${path}`);
    if (!file.startsWith(publicDir + sep)) throw new HttpError(404, 'not-found', 'Not found.');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'not-found', 'Not found.');
    const type = CONTENT_TYPES[extname(file)] ?? 'application/octet-stream';
    const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
    if (type.startsWith('text/html')) Object.assign(headers, { 'Content-Security-Policy': PAGE_POLICY, 'X-Frame-Options': 'SAMEORIGIN' });
    send(res, 200, await readFile(file), headers);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (!url.pathname.startsWith('/api/')) return await serveStatic(req, res, url.pathname);
      const matching = routes.filter(([, pattern]) => pattern.test(url.pathname));
      const route = matching.find(([method]) => method === req.method || (method === 'GET' && req.method === 'HEAD'));
      if (!route) {
        if (matching.length) throw new HttpError(405, 'method-not-allowed', `Use ${matching.map(([m]) => m).join(' or ')}.`);
        throw new HttpError(404, 'not-found', 'No such API route.');
      }
      const params = route[1].exec(url.pathname)!.slice(1);
      await route[2](req, res, params, url);
    } catch (err) {
      if (res.headersSent) return void res.destroy();
      if (err instanceof HttpError) {
        send(res, err.status, { error: err.code, message: err.message, ...(err.details.length ? { details: err.details } : {}) }, err.status === 413 ? { Connection: 'close' } : {});
      } else {
        console.error(`${req.method} ${url.pathname} failed:`, err);
        send(res, 500, { error: 'internal', message: 'Something went wrong on the server.' });
      }
    }
  }

  const server = createServer((req, res) => void handle(req, res));

  return {
    server,
    // Restarts runs that were in progress when the server stopped; finished steps are reused.
    resumeInterrupted() {
      const resumed: string[] = [];
      for (const id of store.runIdsWithStatus('running')) {
        if (runs.isActive(id)) continue;
        const meta = store.run(id)?.meta as unknown as RunMeta | undefined;
        const input = runInput(store, id);
        if (!meta || !input || (meta.model === 'gemini' && !liveModel)) {
          store.log(id, null, 'run.interrupted', { reason: 'The server restarted and could not resume this run.' });
          store.finishRun(id, 'failed');
          continue;
        }
        store.log(id, null, 'run.resumed', { reason: 'The server restarted.' });
        runs.launch(id, input, meta.model);
        resumed.push(id);
      }
      return resumed;
    },
    idle: () => runs.idle(),
  };
}
