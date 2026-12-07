// Turns an untrusted "start a run" request into the month's input, or a list of problems.
import type { InvoiceDocument } from '../agents/intake.js';
import { validateGstin } from '../core/gstin.js';
import { demoMonth } from '../demo/month.js';
import { importBooks } from '../io/books.js';
import { importGstr2b } from '../io/gstr2b.js';
import type { MonthInput } from '../pipeline/month.js';
import type { ModelChoice, RunMeta } from './view.js';

export const UPLOAD_LIMITS = { documents: 10, documentBytes: 5 * 1024 * 1024 };

export const SECTORS = [
  'manufacturing',
  'trading',
  'services',
  'restaurant',
  'catering',
  'construction',
  'transport',
  'travel',
  'healthcare',
  'salon',
  'insurance',
  'vehicle-dealer',
  'driving-school',
] as const;

// File types the model can read, checked by their first bytes as well as the declared type.
const FILE_TYPES: Record<string, { label: string; matches: (b: Buffer) => boolean }> = {
  'application/pdf': { label: 'PDF', matches: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  'image/png': { label: 'PNG', matches: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { label: 'JPEG', matches: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { label: 'WebP', matches: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};

export interface PreparedRun {
  input: MonthInput;
  meta: Omit<RunMeta, 'modelName'>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function readDocuments(raw: unknown, errors: string[]): InvoiceDocument[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push('documents must be a list of files.');
    return [];
  }
  if (raw.length > UPLOAD_LIMITS.documents) {
    errors.push(`Upload at most ${UPLOAD_LIMITS.documents} invoice files at a time.`);
    return [];
  }
  const documents: InvoiceDocument[] = [];
  raw.forEach((entry, i) => {
    const d = isObj(entry) ? entry : {};
    const name = str(d.name).replace(/[^\w.\- ()]/g, '_').slice(0, 120) || `invoice-${i + 1}`;
    const type = FILE_TYPES[str(d.mimeType)];
    const base64 = typeof d.base64 === 'string' ? d.base64 : '';
    if (!type) return void errors.push(`${name}: only PDF, PNG, JPEG and WebP files can be read.`);
    if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return void errors.push(`${name}: the file is not base64 encoded.`);
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > UPLOAD_LIMITS.documentBytes) return void errors.push(`${name}: a file can be at most ${UPLOAD_LIMITS.documentBytes / 1024 / 1024} MB.`);
    if (!type.matches(bytes)) return void errors.push(`${name}: the content is not a ${type.label} file.`);
    documents.push({ id: `doc-${i + 1}`, name, mimeType: str(d.mimeType), base64 });
  });
  return documents;
}

export function prepareRun(body: unknown, today: string): { ok: true; run: PreparedRun } | { ok: false; errors: string[] } {
  if (!isObj(body)) return { ok: false, errors: ['Send a JSON object.'] };
  const model: ModelChoice | null = body.model === undefined || body.model === 'scripted' ? 'scripted' : body.model === 'gemini' ? 'gemini' : null;
  if (!model) return { ok: false, errors: ['model must be "scripted" or "gemini".'] };

  if (body.dataset === 'sample') {
    const { input } = demoMonth();
    return { ok: true, run: { input, meta: { dataset: 'sample', model, label: `${input.business.name} (sample month)`, warnings: [] } } };
  }
  if (body.dataset !== undefined && body.dataset !== 'upload') return { ok: false, errors: ['dataset must be "sample" or "upload".'] };
  if (model === 'scripted') return { ok: false, errors: ['The scripted model only knows the sample month. Use Gemini for your own data.'] };

  const errors: string[] = [];
  const business = isObj(body.business) ? body.business : {};
  const name = str(business.name).slice(0, 120);
  const gstin = str(business.gstin).toUpperCase();
  const sector = str(business.sector);
  if (!name) errors.push('Business name is required.');
  const check = validateGstin(gstin);
  if (!check.valid) errors.push(`Your GSTIN ${gstin || '(empty)'}: ${check.reason}.`);
  if (sector && !(SECTORS as readonly string[]).includes(sector)) errors.push(`Unknown sector "${sector}".`);

  const books = importBooks(typeof body.booksCsv === 'string' ? body.booksCsv : '');
  errors.push(...books.errors.map((e) => `Purchase register: ${e}`));
  const g = importGstr2b(body.gstr2b);
  errors.push(...g.errors.map((e) => `GSTR-2B: ${e}`));
  if (g.gstin && check.valid && g.gstin !== gstin) errors.push(`This GSTR-2B belongs to ${g.gstin}, not to ${gstin}.`);

  const period = str(body.period) || g.period || '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) errors.push('Period must be a month such as 2026-11.');
  else if (g.period && g.period !== period) errors.push(`This GSTR-2B is for ${g.period}, not ${period}.`);
  else if (period > today.slice(0, 7)) errors.push(`Period ${period} has not started yet.`);

  const documents = readDocuments(body.documents, errors);
  if (errors.length) return { ok: false, errors };

  const warnings = [...books.warnings.map((w) => `Purchase register: ${w}`), ...g.warnings.map((w) => `GSTR-2B: ${w}`)];
  const outside = books.invoices.filter((i) => !i.invoiceDate.startsWith(period)).length;
  if (outside) {
    warnings.push(`Purchase register: ${outside} invoice${outside === 1 ? ' is' : 's are'} dated outside ${period}; they show as missing from GSTR-2B if the supplier reported them in another month.`);
  }
  return {
    ok: true,
    run: {
      input: {
        period,
        today,
        business: { gstin, name, ...(sector ? { sector } : {}) },
        books: books.invoices,
        documents,
        gstr2b: g.invoices,
        payments: books.payments,
        descriptions: books.descriptions,
        reverseCharge: books.reverseCharge,
        supplierLanguages: books.languages,
      },
      meta: { dataset: 'upload', model, label: `${name}, ${period}`, warnings },
    },
  };
}
