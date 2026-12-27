// The sample month: a Pune manufacturer's purchases for November 2026, with the problems a
// real month has. The scanned invoices are real PDFs, so the same month can run on the
// scripted model (offline, no key) or on Gemini.
import type { Business, Language } from '../agents/context.js';
import { gstinCheckChar } from '../core/gstin.js';
import { round2 } from '../core/money.js';
import { invoiceKey, type Invoice } from '../core/reconcile.js';
import type { MonthInput } from '../pipeline/month.js';
import { invoiceAmounts, renderInvoicePdf, type InvoiceSpec, type Party } from './invoice.js';

const gstin = (state: string, pan: string) => {
  const first14 = `${state}${pan}1Z`;
  return first14 + gstinCheckChar(first14);
};

interface Supplier extends Party {
  language: Language;
}
const supplier = (name: string, state: string, pan: string, address: string, language: Language): Supplier => ({
  name,
  gstin: gstin(state, pan),
  address,
  language,
});

export const DEMO_BUSINESS: Business = { gstin: gstin('27', 'ABCFS4821K'), name: 'Sahyadri Engineering Works', sector: 'manufacturing' };
const BUYER: Party = { name: DEMO_BUSINESS.name, gstin: DEMO_BUSINESS.gstin, address: 'Plot 14, MIDC Bhosari, Pune 411026, Maharashtra' };

export const DEMO_PERIOD = '2026-11';
export const DEMO_TODAY = '2026-12-15'; // GSTR-2B for November is ready on 14 December

export const SUPPLIERS = {
  steel: supplier('Shree Ganesh Steel Traders', '27', 'AQDPS7314M', 'Shop 7, Steel Market, Kalamboli, Navi Mumbai 410218', 'mr'),
  freight: supplier('Deccan Freight Carriers', '29', 'AAKFD2290L', '12 Transport Nagar, Peenya, Bengaluru 560058', 'en'),
  electrical: supplier('Kaveri Electricals Pvt Ltd', '33', 'AABCK6612R', '44 Avinashi Road, Coimbatore 641018', 'en'),
  packaging: supplier('Om Sai Packaging', '27', 'BCMPP4410Q', 'Gat 211, Chakan MIDC, Pune 410501', 'mr'),
  gases: supplier('Bharat Industrial Gases Ltd', '24', 'AAFCB9031N', 'GIDC Makarpura, Vadodara 390010', 'hi'),
  hotel: supplier('Hotel Shivneri', '27', 'AAHFH5530D', 'Nashik Phata, Pune 411034', 'en'),
  sweets: supplier('Annapurna Sweets & Hampers', '27', 'ADZPA8125B', 'Pimpri Camp, Pune 411017', 'mr'),
  software: supplier('Ledgerline Software Pvt Ltd', '07', 'AAGCL4471E', 'Okhla Phase II, New Delhi 110020', 'en'),
  lubricants: supplier('Pune Industrial Lubricants', '27', 'AAJFP6603H', 'Kasarwadi, Pune 411034', 'mr'),
  tools: supplier('Lakshmi Tools & Hardware', '27', 'AEKPL2287C', 'Shop 3, Bhosari Industrial Estate, Pune 411026', 'mr'),
  spares: supplier('Mehta Machine Spares', '24', 'ACMPM7719G', 'Naroda GIDC, Ahmedabad 382330', 'hi'),
  hardware: supplier('Vishwakarma Hardware', '27', 'AFJPV3346K', 'Pimpri Market, Pune 411018', 'mr'),
  welding: supplier('Sai Welding Supplies', '27', 'AGUPS9902L', 'Chinchwad Station Road, Pune 411019', 'mr'),
};
const S = SUPPLIERS;

function invoice(s: Supplier, invoiceNo: string, invoiceDate: string, taxableValue: number, rate: number): Invoice {
  const tax = round2((taxableValue * rate) / 100);
  const interState = s.gstin.slice(0, 2) !== DEMO_BUSINESS.gstin.slice(0, 2);
  return {
    supplierGstin: s.gstin,
    supplierName: s.name,
    invoiceNo,
    invoiceDate,
    taxableValue,
    igst: interState ? tax : 0,
    cgst: interState ? 0 : round2(tax / 2),
    sgst: interState ? 0 : round2(tax / 2),
  };
}

// The purchase register, with what each purchase was.
const BOOKS: [Invoice, string][] = [
  [invoice(S.software, 'LS/INV/88412', '2026-11-01', 12000, 18), 'ERP software subscription, November'],
  [invoice(S.hotel, 'HS/5521', '2026-11-02', 14000, 5), 'Staff lunch for the Diwali celebration'],
  [invoice(S.steel, 'SGT/2611', '2026-11-03', 185000, 18), 'MS sheets and plates'],
  [invoice(S.sweets, 'ASH/1093', '2026-11-04', 36000, 5), 'Diwali hampers for distributors'],
  [invoice(S.freight, 'DFC/1187', '2026-11-06', 24000, 5), 'Freight, Pune to Bengaluru'],
  [invoice(S.electrical, 'KE/26-27/0412', '2026-11-09', 96000, 18), 'Induction motors and control cables'],
  [invoice(S.packaging, 'OSP/318', '2026-11-12', 38400, 18), 'Corrugated boxes'],
  [invoice(S.gases, 'BIG/N/7781', '2026-11-14', 52000, 18), 'Industrial oxygen and argon cylinders'],
  [invoice(S.lubricants, 'PIL/772', '2026-11-16', 16800, 18), 'Hydraulic oil and grease'],
  [invoice(S.steel, 'SGT/2638', '2026-11-17', 142500, 18), 'MS round bars'],
  [invoice(S.freight, 'DFC/1204', '2026-11-20', 31500, 5), 'Freight, Pune to Hosur'],
  [invoice(S.electrical, 'KE/26-27/0436', '2026-11-23', 44500, 18), 'Contactors and relays'],
  [invoice(S.steel, 'SGT/2652', '2026-11-24', 98000, 18), 'MS angles and channels'],
  [invoice(S.packaging, 'OSP/327', '2026-11-26', 21600, 18), 'Stretch film and strapping'],
  [invoice(S.gases, 'BIG/N/7802', '2026-11-28', 18000, 18), 'Argon refill'],
];

// Invoices that arrived as files and still have to be read.
const SCANS: { id: string; name: string; spec: InvoiceSpec; description: string; confidence: number }[] = [
  {
    id: 'doc-1',
    name: 'lakshmi-tools-LTH-0941.pdf',
    description: 'Drill bits and carbide cutting inserts',
    confidence: 0.97,
    spec: {
      supplier: S.tools,
      buyer: BUYER,
      invoiceNo: 'LTH/0941',
      invoiceDate: '2026-11-19',
      gstRate: 18,
      lines: [
        { description: 'HSS drill bit set, 13 pieces', hsn: '8207', qty: 20, unit: 'set', rate: 690 },
        { description: 'Carbide cutting inserts', hsn: '8209', qty: 40, unit: 'pcs', rate: 350 },
      ],
    },
  },
  {
    // Two digits of the supplier's GSTIN are swapped on the printed invoice.
    id: 'doc-2',
    name: 'vishwakarma-hardware-VH-2210.pdf',
    description: 'Hex bolts and spring washers',
    confidence: 0.95,
    spec: {
      supplier: S.hardware,
      printedSupplierGstin: `27AFJPV3436K1Z${S.hardware.gstin.charAt(14)}`,
      buyer: BUYER,
      invoiceNo: 'VH/2210',
      invoiceDate: '2026-11-18',
      gstRate: 18,
      lines: [
        { description: 'Hex bolts M12 x 50, box of 100', hsn: '7318', qty: 8, unit: 'box', rate: 750 },
        { description: 'Spring washers M12, box of 500', hsn: '7318', qty: 6, unit: 'box', rate: 600 },
      ],
    },
  },
  {
    // Billed to another GSTIN (the supplier picked the wrong customer).
    id: 'doc-3',
    name: 'sai-welding-SWS-447.pdf',
    description: 'Welding electrodes and argon regulators',
    confidence: 0.96,
    spec: {
      supplier: S.welding,
      buyer: BUYER,
      printedBuyerGstin: gstin('27', 'ABCFS4812K'),
      invoiceNo: 'SWS/447',
      invoiceDate: '2026-11-25',
      gstRate: 18,
      lines: [
        { description: 'Welding electrodes E6013 3.15 mm, 5 kg', hsn: '8311', qty: 12, unit: 'pkt', rate: 1150 },
        { description: 'Argon gas regulator', hsn: '8481', qty: 2, unit: 'pcs', rate: 2400 },
      ],
    },
  },
];

// What the suppliers reported in their GSTR-1, as GSTR-2B shows it.
function gstr2b(): Invoice[] {
  const books = new Map(BOOKS.map(([inv]) => [inv.invoiceNo, inv]));
  const same = (no: string) => ({ ...books.get(no)! });
  return [
    same('LS/INV/88412'),
    same('HS/5521'),
    same('SGT/2611'),
    same('ASH/1093'),
    { ...same('DFC/1187'), invoiceNo: 'DFC/1137' }, // number mistyped by the supplier
    { ...same('KE/26-27/0412'), invoiceDate: '2026-11-10' }, // date one day off
    // OSP/318 and BIG/N/7781 were not filed
    same('PIL/772'),
    { ...same('SGT/2638'), taxableValue: 124500, cgst: 11205, sgst: 11205 }, // short-filed
    same('DFC/1204'),
    same('KE/26-27/0436'),
    same('SGT/2652'),
    same('OSP/327'),
    same('BIG/N/7802'),
    invoice(S.tools, 'LTH/0941', '2026-11-19', 27800, 18),
    invoice(S.spares, 'MMS/2026/1180', '2026-11-21', 28000, 18), // not in the books
    invoice(S.hardware, 'VH/2210', '2026-11-18', 9600, 18), // the invoice with the misprinted GSTIN
  ];
}

export interface DemoDocument {
  id: string;
  name: string;
  mimeType: string;
  pdf: Buffer;
}

export interface DemoMonth {
  input: MonthInput;
  documents: DemoDocument[];
  // What a careful reader finds on each document, used by the scripted model.
  readings: Record<string, Record<string, unknown>>;
}

// The sample PDFs never change, so they are rendered once, on first use.
let rendered: { pdf: Buffer; base64: string }[] | null = null;
function renderedScans() {
  rendered ??= SCANS.map((s) => {
    const pdf = renderInvoicePdf(s.spec);
    return { pdf, base64: pdf.toString('base64') };
  });
  return rendered;
}

// Fresh objects on every call (callers may keep or change them); only the PDFs are shared.
export function demoMonth(): DemoMonth {
  const pdfs = renderedScans();
  const documents = SCANS.map((s, i) => ({ id: s.id, name: s.name, mimeType: 'application/pdf', pdf: pdfs[i]!.pdf }));
  const readings = Object.fromEntries(
    SCANS.map((s) => {
      const a = invoiceAmounts(s.spec);
      return [
        s.id,
        {
          supplierGstin: s.spec.printedSupplierGstin ?? s.spec.supplier.gstin,
          supplierName: s.spec.supplier.name,
          buyerGstin: s.spec.printedBuyerGstin ?? s.spec.buyer.gstin,
          invoiceNo: s.spec.invoiceNo,
          invoiceDate: s.spec.invoiceDate,
          description: s.description,
          taxableValue: a.taxableValue,
          igst: a.igst,
          cgst: a.cgst,
          sgst: a.sgst,
          confidence: s.confidence,
        },
      ];
    }),
  );
  const languages = Object.fromEntries(Object.values(SUPPLIERS).map((s) => [s.gstin, s.language]));
  return {
    input: {
      period: DEMO_PERIOD,
      today: DEMO_TODAY,
      business: { ...DEMO_BUSINESS },
      books: BOOKS.map(([inv]) => ({ ...inv })),
      documents: documents.map((d, i) => ({ id: d.id, name: d.name, mimeType: d.mimeType, base64: pdfs[i]!.base64 })),
      gstr2b: gstr2b(),
      descriptions: Object.fromEntries(BOOKS.map(([inv, what]) => [invoiceKey(inv), what])),
      supplierLanguages: languages,
    },
    documents,
    readings,
  };
}
