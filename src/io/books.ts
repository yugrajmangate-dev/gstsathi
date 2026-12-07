// Imports the purchase register ("books") from a CSV export, such as a Tally or Excel report.
// Column names are matched loosely; rows that cannot be used are reported, not guessed.
import type { Language } from '../agents/context.js';
import { gstinCheckChar, validateGstin } from '../core/gstin.js';
import { invoiceKey, type Invoice } from '../core/reconcile.js';
import { capMessages, parseAmount, parseCsv, parseDate } from './values.js';

export interface BooksImport {
  invoices: Invoice[];
  descriptions: Record<string, string>; // invoice key -> what was bought
  payments: Record<string, string>; // invoice key -> date paid
  reverseCharge: string[];
  languages: Record<string, Language>; // supplier GSTIN -> language for follow-ups
  errors: string[]; // problems that stop the import or drop a row
  warnings: string[]; // rows kept, with something to check
}

type Field =
  | 'supplierGstin'
  | 'supplierName'
  | 'invoiceNo'
  | 'invoiceDate'
  | 'taxableValue'
  | 'igst'
  | 'cgst'
  | 'sgst'
  | 'description'
  | 'paidOn'
  | 'reverseCharge'
  | 'language';

const normalize = (h: string) =>
  h
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const ALIASES: Record<Field, string[]> = {
  supplierGstin: ['supplier gstin', 'gstin', 'gstin of supplier', 'gstin uin of supplier', 'gstin uin', 'party gstin', 'supplier gstin uin'],
  supplierName: ['supplier name', 'supplier', 'party name', 'party', 'trade name', 'name of supplier'],
  invoiceNo: ['invoice no', 'invoice number', 'invoice', 'bill no', 'bill number', 'supplier invoice no', 'inv no', 'voucher no'],
  invoiceDate: ['invoice date', 'date', 'bill date', 'inv date'],
  taxableValue: ['taxable value', 'taxable amount', 'taxable', 'assessable value'],
  igst: ['igst', 'igst amount', 'integrated tax', 'integrated tax amount'],
  cgst: ['cgst', 'cgst amount', 'central tax', 'central tax amount'],
  sgst: ['sgst', 'sgst amount', 'state tax', 'state ut tax', 'sgst utgst', 'utgst', 'state tax amount'],
  description: ['description', 'item', 'items', 'particulars', 'narration', 'goods description'],
  paidOn: ['paid on', 'payment date', 'date paid'],
  reverseCharge: ['reverse charge', 'rcm'],
  language: ['language', 'supplier language'],
};
const LABELS: Partial<Record<Field, string>> = {
  supplierGstin: 'Supplier GSTIN',
  invoiceNo: 'Invoice no',
  invoiceDate: 'Invoice date',
  taxableValue: 'Taxable value',
};
const LANGUAGES: Record<string, Language> = { en: 'en', english: 'en', hi: 'hi', hindi: 'hi', 'हिंदी': 'hi', 'हिन्दी': 'hi', mr: 'mr', marathi: 'mr', 'मराठी': 'mr' };

const exampleGstin = (first14: string) => first14 + gstinCheckChar(first14);
export const BOOKS_TEMPLATE = [
  'Supplier GSTIN,Supplier name,Invoice no,Invoice date,Taxable value,IGST,CGST,SGST,Description,Paid on,Language',
  `${exampleGstin('27AAPFU0939F1Z')},Example Steel Traders,EST/101,05-11-2026,10000,0,900,900,MS sheets,20-11-2026,mr`,
  `${exampleGstin('29AAKFE2290L1Z')},Example Logistics,EL/77,12-11-2026,20000,3600,0,0,Freight Pune to Bengaluru,,en`,
].join('\n');

export function importBooks(csv: string, maxRows = 5000): BooksImport {
  const out: BooksImport = { invoices: [], descriptions: {}, payments: {}, reverseCharge: [], languages: {}, errors: [], warnings: [] };
  const [header, ...rows] = parseCsv(csv);
  if (!header) {
    out.errors.push('The purchase register is empty.');
    return out;
  }
  const names = header.map(normalize);
  const column = {} as Record<Field, number>;
  for (const field of Object.keys(ALIASES) as Field[]) column[field] = names.findIndex((n) => ALIASES[field].includes(n));

  const missing = (['supplierGstin', 'invoiceNo', 'invoiceDate', 'taxableValue'] as Field[]).filter((f) => column[f] < 0);
  if (missing.length) out.errors.push(`The purchase register needs these columns: ${missing.map((f) => LABELS[f]).join(', ')}.`);
  if (column.igst < 0 && column.cgst < 0 && column.sgst < 0) out.errors.push('The purchase register needs tax columns: IGST, or CGST and SGST.');
  if (rows.length > maxRows) out.errors.push(`The purchase register has ${rows.length} rows; the limit is ${maxRows}.`);
  if (out.errors.length) return out;

  const seen = new Map<string, number>();
  rows.forEach((cells, i) => {
    const rowNo = i + 2; // as numbered in a spreadsheet, after the header row
    const cell = (f: Field) => (column[f] >= 0 ? (cells[column[f]] ?? '').trim() : '');
    const problems: string[] = [];

    const supplierGstin = cell('supplierGstin').toUpperCase();
    const invoiceNo = cell('invoiceNo');
    const invoiceDate = parseDate(cell('invoiceDate'));
    const taxableValue = parseAmount(cell('taxableValue'));
    if (!supplierGstin) problems.push('no supplier GSTIN');
    if (!invoiceNo) problems.push('no invoice number');
    if (!invoiceDate) problems.push(`date "${cell('invoiceDate')}" is not a date`);
    if (taxableValue === null || taxableValue < 0) problems.push(`taxable value "${cell('taxableValue')}" is not an amount`);
    const tax = (f: 'igst' | 'cgst' | 'sgst') => {
      const raw = cell(f);
      const value = raw === '' ? 0 : parseAmount(raw);
      if (value === null || value < 0) problems.push(`${f.toUpperCase()} "${raw}" is not an amount`);
      return value ?? 0;
    };
    const [igst, cgst, sgst] = [tax('igst'), tax('cgst'), tax('sgst')];
    if (problems.length) {
      out.errors.push(`Row ${rowNo} skipped: ${problems.join('; ')}.`);
      return;
    }

    const inv: Invoice = { supplierGstin, invoiceNo, invoiceDate: invoiceDate!, taxableValue: taxableValue!, igst, cgst, sgst };
    const name = cell('supplierName');
    if (name) inv.supplierName = name;
    const key = invoiceKey(inv);
    const first = seen.get(key);
    if (first) {
      out.warnings.push(`Row ${rowNo} repeats invoice ${invoiceNo} from row ${first} and was skipped: claiming it twice would double the credit.`);
      return;
    }
    seen.set(key, rowNo);

    const check = validateGstin(supplierGstin);
    if (!check.valid) out.warnings.push(`Row ${rowNo}: supplier GSTIN ${supplierGstin}: ${check.reason}.`);
    out.invoices.push(inv);

    const description = cell('description');
    if (description) out.descriptions[key] = description.slice(0, 300);
    const paid = cell('paidOn');
    if (paid) {
      const paidOn = parseDate(paid);
      if (paidOn) out.payments[key] = paidOn;
      else out.warnings.push(`Row ${rowNo}: payment date "${paid}" is not a date and was ignored.`);
    }
    if (/^(y|yes|true|1)$/i.test(cell('reverseCharge'))) out.reverseCharge.push(key);
    const language = LANGUAGES[cell('language').toLowerCase()];
    if (language) out.languages[supplierGstin] = language;
  });

  if (!out.invoices.length && !out.errors.length) out.errors.push('The purchase register has no invoice rows.');
  out.errors = capMessages(out.errors);
  out.warnings = capMessages(out.warnings);
  return out;
}
