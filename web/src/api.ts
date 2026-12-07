// Calls to the GSTSathi API. Types come from the server, so the two cannot drift apart.
import type { Business } from '../../src/agents/context.js';
import type { Invoice } from '../../src/core/reconcile.js';
import type { RunEvent } from '../../src/orchestrator/store.js';
import type { DocumentInfo, FollowUpView, ProgressView, RunView } from '../../src/server/view.js';

export type { Business, DocumentInfo, FollowUpView, Invoice, ProgressView, RunEvent, RunView };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { message?: string; details?: string[] } | null;
  if (!res.ok) throw new ApiError(data?.message ?? `The server answered ${res.status}.`, res.status, data?.details ?? []);
  return data as T;
}

export interface Health {
  ok: boolean;
  models: { scripted: string; gemini: string | null };
}

export interface SampleInfo {
  business: Business;
  period: string;
  today: string;
  books: Invoice[];
  gstr2b: Invoice[];
  descriptions: Record<string, string>;
  documents: DocumentInfo[];
}

export interface UploadInfo {
  sectors: string[];
  maxDocuments: number;
  maxDocumentBytes: number;
  retentionHours: number;
}

export const api = {
  health: () => request<Health>('GET', '/api/health'),
  sample: () => request<SampleInfo>('GET', '/api/sample'),
  uploadInfo: () => request<UploadInfo>('GET', '/api/upload-info'),
  startRun: (body: unknown) => request<{ id: string }>('POST', '/api/runs', body),
  run: (id: string) => request<RunView>('GET', `/api/runs/${id}`),
  progress: (id: string, after: number) => request<ProgressView>('GET', `/api/runs/${id}/progress?after=${after}`),
  resume: (id: string) => request<{ id: string }>('POST', `/api/runs/${id}/resume`),
  decide: (id: string, gstin: string, action: 'approve' | 'reject') => request<FollowUpView>('POST', `/api/runs/${id}/follow-ups/${gstin}`, { action }),
};

// Runs started in this browser, newest first. The server keeps no list of runs.
export interface RecentRun {
  id: string;
  label: string;
  model: string;
  at: string;
}
const RECENT_KEY = 'gstsathi.recent-runs';

export function recentRuns(): RecentRun[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as RecentRun[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function rememberRun(run: RecentRun) {
  const list = [run, ...recentRuns().filter((r) => r.id !== run.id)].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

export const openRun = (id: string) => {
  window.location.hash = `#/runs/${id}`;
};
