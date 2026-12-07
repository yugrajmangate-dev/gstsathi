// Renders a GST tax invoice as a one-page PDF (layout of a typical Indian B2B invoice).
import { PdfPage, type Rgb } from './pdf.js';

export interface Party {
  name: string;
  gstin: string;
  address: string;
}

export interface InvoiceLine {
  description: string;
  hsn: string;
  qty: number;
  unit: string;
  rate: number;
}

export interface InvoiceSpec {
  supplier: Party;
  buyer: Party;
  invoiceNo: string;
  invoiceDate: string; // yyyy-mm-dd
  lines: InvoiceLine[];
  gstRate: number; // percent
  printedSupplierGstin?: string; // set when the invoice misprints a GSTIN
  printedBuyerGstin?: string;
}

export const STATE_NAMES: Record<string, string> = {
  '07': 'Delhi',
  '24': 'Gujarat',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '33': 'Tamil Nadu',
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const displayDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function invoiceAmounts(spec: InvoiceSpec) {
  const taxableValue = round2(spec.lines.reduce((sum, l) => sum + l.qty * l.rate, 0));
  const tax = round2((taxableValue * spec.gstRate) / 100);
  const interState = spec.supplier.gstin.slice(0, 2) !== spec.buyer.gstin.slice(0, 2);
  return {
    taxableValue,
    igst: interState ? tax : 0,
    cgst: interState ? 0 : round2(tax / 2),
    sgst: interState ? 0 : round2(tax / 2),
    total: round2(taxableValue + tax),
    interState,
  };
}

export function renderInvoicePdf(spec: InvoiceSpec): Buffer {
  const page = new PdfPage();
  const L = 40;
  const R = 555;
  const ink: Rgb = [0.11, 0.14, 0.2];
  const muted: Rgb = [0.4, 0.44, 0.52];
  const band: Rgb = [0.93, 0.95, 0.97];
  const accent: Rgb = [0.06, 0.46, 0.43];
  const a = invoiceAmounts(spec);
  const buyerState = spec.buyer.gstin.slice(0, 2);

  page.rect(0, 0, page.width, 6, accent);
  page.text(L, 56, spec.supplier.name, { size: 18, bold: true, color: ink });
  page.text(L, 74, spec.supplier.address, { size: 9, color: muted });
  page.text(L, 88, `GSTIN: ${spec.printedSupplierGstin ?? spec.supplier.gstin}`, { size: 9, color: ink });
  page.text(R, 56, 'TAX INVOICE', { size: 14, bold: true, color: accent, align: 'right' });
  page.text(R, 72, 'Original for recipient', { size: 8, color: muted, align: 'right' });
  page.line(L, 104, R, 104);

  const field = (x: number, label: string, value: string) => {
    page.text(x, 124, label, { size: 8, color: muted });
    page.text(x, 138, value, { size: 10, bold: true, color: ink });
  };
  field(L, 'Invoice No.', spec.invoiceNo);
  field(195, 'Invoice Date', displayDate(spec.invoiceDate));
  field(315, 'Place of Supply', `${buyerState}-${STATE_NAMES[buyerState] ?? ''}`);
  field(470, 'Reverse Charge', 'No');
  page.line(L, 154, R, 154);

  page.text(L, 174, 'Bill To', { size: 8, color: muted });
  page.text(L, 189, spec.buyer.name, { size: 11, bold: true, color: ink });
  page.text(L, 203, spec.buyer.address, { size: 9, color: muted });
  page.text(L, 217, `GSTIN: ${spec.printedBuyerGstin ?? spec.buyer.gstin}`, { size: 9, color: ink });

  const col = { no: L + 8, desc: L + 26, hsn: 318, qty: 398, rate: 472, amount: R - 8 };
  let y = 238;
  page.rect(L, y, R - L, 22, band);
  const head = { size: 8.5, bold: true, color: muted };
  page.text(col.no, y + 15, '#', head);
  page.text(col.desc, y + 15, 'Description of goods', head);
  page.text(col.hsn, y + 15, 'HSN', head);
  page.text(col.qty, y + 15, 'Qty', { ...head, align: 'right' });
  page.text(col.rate, y + 15, 'Rate', { ...head, align: 'right' });
  page.text(col.amount, y + 15, 'Amount', { ...head, align: 'right' });
  y += 22;
  spec.lines.forEach((line, i) => {
    y += 20;
    const cell = { size: 9.5, color: ink };
    page.text(col.no, y, String(i + 1), cell);
    page.text(col.desc, y, line.description, cell);
    page.text(col.hsn, y, line.hsn, cell);
    page.text(col.qty, y, `${line.qty} ${line.unit}`, { ...cell, align: 'right' });
    page.text(col.rate, y, money(line.rate), { ...cell, align: 'right' });
    page.text(col.amount, y, money(round2(line.qty * line.rate)), { ...cell, align: 'right' });
  });
  y += 14;
  page.line(L, y, R, y);

  const total = (label: string, value: number, bold = false) => {
    y += 18;
    page.text(380, y, label, { size: 9.5, bold, color: bold ? ink : muted });
    page.text(col.amount, y, money(value), { size: 9.5, bold, color: ink, align: 'right' });
  };
  total('Taxable value', a.taxableValue);
  if (a.interState) {
    total(`IGST @ ${spec.gstRate}%`, a.igst);
  } else {
    total(`CGST @ ${spec.gstRate / 2}%`, a.cgst);
    total(`SGST @ ${spec.gstRate / 2}%`, a.sgst);
  }
  y += 8;
  page.line(380, y, R, y);
  total('Invoice total (Rs.)', a.total, true);

  page.text(L, y + 48, 'Certified that the particulars given above are true and correct.', { size: 8.5, color: muted });
  page.text(R, y + 48, `For ${spec.supplier.name}`, { size: 9, bold: true, color: ink, align: 'right' });
  page.text(R, y + 92, 'Authorised Signatory', { size: 8.5, color: muted, align: 'right' });
  page.text(page.width / 2, 812, 'This is a computer-generated invoice.', { size: 8, color: muted, align: 'center' });
  return page.toPdf(`Tax invoice ${spec.invoiceNo}`);
}
