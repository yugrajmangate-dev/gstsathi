// Imports GSTR-2B: the JSON downloaded from the GST portal, or a plain list of invoices.
// Portal exports differ in wrapping and field names (txval/igst or iamt/camt/samt, invoice
// totals or item rows), so the reader accepts each known variant and reports what it skips.
import type { Invoice } from '../core/reconcile.js';
import { capMessages, parseAmount, parseDate, round2 } from './values.js';

export interface Gstr2bImport {
  invoices: Invoice[];
  gstin?: string; // whose GSTR-2B this is
  period?: string; // yyyy-mm
  errors: string[];
  warnings: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

const OTHER_SECTIONS: Record<string, string> = {
  b2ba: 'amended invoices (B2BA)',
  cdnr: 'credit or debit notes (CDNR)',
  cdnra: 'amended credit or debit notes (CDNRA)',
  isd: 'ISD credits',
  isda: 'amended ISD credits',
  impg: 'imports of goods (IMPG)',
  impgsez: 'imports from SEZ (IMPGSEZ)',
};

// First amount found under any of the names: null if none is present, NaN if it is not a number.
function amount(o: Obj, names: string[]): number | null {
  for (const n of names) {
    if (o[n] === undefined || o[n] === '') continue;
    return parseAmount(typeof o[n] === 'number' ? o[n] : str(o[n])) ?? NaN;
  }
  return null;
}

function totals(inv: Obj): { taxableValue: number; igst: number; cgst: number; sgst: number } | null {
  const own = {
    taxableValue: amount(inv, ['txval']),
    igst: amount(inv, ['igst', 'iamt']),
    cgst: amount(inv, ['cgst', 'camt']),
    sgst: amount(inv, ['sgst', 'samt']),
  };
  if (own.taxableValue !== null) {
    if ([own.igst, own.cgst, own.sgst].some((v) => v !== null && Number.isNaN(v))) return null;
    return { taxableValue: own.taxableValue, igst: own.igst ?? 0, cgst: own.cgst ?? 0, sgst: own.sgst ?? 0 };
  }
  // No invoice totals: add up the item rows (items[], or itms[].itm_det as in GSTR-2A).
  const rows = Array.isArray(inv.items) ? inv.items : Array.isArray(inv.itms) ? inv.itms.map((i) => (isObj(i) ? i.itm_det : null)) : [];
  if (!rows.length) return null;
  const sum = { taxableValue: 0, igst: 0, cgst: 0, sgst: 0 };
  for (const row of rows) {
    if (!isObj(row)) return null;
    const t = amount(row, ['txval']);
    if (t === null) return null;
    sum.taxableValue += t;
    sum.igst += amount(row, ['igst', 'iamt']) ?? 0;
    sum.cgst += amount(row, ['cgst', 'camt']) ?? 0;
    sum.sgst += amount(row, ['sgst', 'samt']) ?? 0;
  }
  return { taxableValue: round2(sum.taxableValue), igst: round2(sum.igst), cgst: round2(sum.cgst), sgst: round2(sum.sgst) };
}

function fromList(rows: unknown[], out: Gstr2bImport) {
  rows.forEach((row, i) => {
    const r = isObj(row) ? row : {};
    const invoiceDate = parseDate(str(r.invoiceDate));
    const amounts = ['taxableValue', 'igst', 'cgst', 'sgst'].map((f) => (r[f] === undefined || r[f] === '' ? (f === 'taxableValue' ? null : 0) : amount(r, [f])));
    if (!str(r.supplierGstin) || !str(r.invoiceNo) || !invoiceDate || amounts.some((a) => a === null || Number.isNaN(a) || a < 0)) {
      out.errors.push(`Entry ${i + 1} skipped: it needs supplierGstin, invoiceNo, invoiceDate and amounts.`);
      return;
    }
    const [taxableValue, igst, cgst, sgst] = amounts as number[];
    out.invoices.push({
      supplierGstin: str(r.supplierGstin).toUpperCase(),
      ...(str(r.supplierName) ? { supplierName: str(r.supplierName) } : {}),
      invoiceNo: str(r.invoiceNo),
      invoiceDate,
      taxableValue: taxableValue!,
      igst: igst!,
      cgst: cgst!,
      sgst: sgst!,
    });
  });
}

function fromPortal(raw: Obj, out: Gstr2bImport) {
  const root = isObj(raw.data) ? raw.data : raw;
  const docdata = isObj(root.docdata) ? root.docdata : root;
  if (str(root.gstin)) out.gstin = str(root.gstin).toUpperCase();
  const rtnprd = /^(\d{2})(\d{4})$/.exec(str(root.rtnprd));
  if (rtnprd) out.period = `${rtnprd[2]}-${rtnprd[1]}`;

  if (!Array.isArray(docdata.b2b)) {
    out.errors.push('No B2B invoices found. Upload the GSTR-2B JSON downloaded from the GST portal (it has data.docdata.b2b).');
    return;
  }
  for (const supplier of docdata.b2b) {
    if (!isObj(supplier)) continue;
    const ctin = str(supplier.ctin).toUpperCase();
    const name = str(supplier.trdnm);
    for (const inv of Array.isArray(supplier.inv) ? supplier.inv : []) {
      if (!isObj(inv)) continue;
      const invoiceNo = str(inv.inum);
      const invoiceDate = parseDate(str(inv.dt));
      const t = totals(inv);
      if (!ctin || !invoiceNo || !invoiceDate || !t || Object.values(t).some((v) => Number.isNaN(v) || v < 0)) {
        out.errors.push(`Invoice ${invoiceNo || '(no number)'} from ${name || ctin || 'an unknown supplier'} skipped: missing number, date or amounts.`);
        continue;
      }
      out.invoices.push({ supplierGstin: ctin, ...(name ? { supplierName: name } : {}), invoiceNo, invoiceDate, ...t });
      if (str(inv.itcavl).toUpperCase() === 'N') {
        out.warnings.push(`Invoice ${invoiceNo} from ${name || ctin}: GSTR-2B marks the credit as not available${str(inv.rsn) ? ` (${str(inv.rsn)})` : ''}.`);
      }
      if (str(inv.rev).toUpperCase() === 'Y') out.warnings.push(`Invoice ${invoiceNo} from ${name || ctin} is under reverse charge: pay that tax in cash before claiming it.`);
    }
  }
  for (const [key, label] of Object.entries(OTHER_SECTIONS)) {
    const section = docdata[key];
    if (Array.isArray(section) && section.length) out.warnings.push(`This GSTR-2B also has ${label}; GSTSathi reconciles B2B invoices only for now.`);
  }
}

export function importGstr2b(raw: unknown, maxInvoices = 5000): Gstr2bImport {
  const out: Gstr2bImport = { invoices: [], errors: [], warnings: [] };
  if (Array.isArray(raw)) fromList(raw, out);
  else if (isObj(raw)) fromPortal(raw, out);
  else out.errors.push('GSTR-2B must be the JSON file from the GST portal or a list of invoices.');
  if (out.invoices.length > maxInvoices) {
    out.errors.push(`GSTR-2B has ${out.invoices.length} invoices; the limit is ${maxInvoices}.`);
    out.invoices = [];
  }
  if (!out.invoices.length && !out.errors.length) out.errors.push('GSTR-2B has no B2B invoices for this period.');
  out.errors = capMessages(out.errors);
  out.warnings = capMessages(out.warnings);
  return out;
}
