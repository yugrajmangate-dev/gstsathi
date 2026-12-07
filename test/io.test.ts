import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gstinCheckChar } from '../src/core/gstin.js';
import { BOOKS_TEMPLATE, importBooks } from '../src/io/books.js';
import { importGstr2b } from '../src/io/gstr2b.js';
import { parseAmount, parseCsv, parseDate } from '../src/io/values.js';

const make = (first14: string) => first14 + gstinCheckChar(first14);
const STEEL = make('27AAPFU0939F1Z');
const LOGI = make('29ABCDE1234F1Z');

test('dates and amounts from Indian accounting exports', () => {
  for (const raw of ['2026-11-05', '2026/11/05', '05-11-2026', '5/11/26', '05.11.2026', '05-Nov-2026', '5 November 2026']) {
    assert.equal(parseDate(raw), '2026-11-05', raw);
  }
  for (const raw of ['31-02-2026', '2026-13-01', 'yesterday', '', '11/2026']) assert.equal(parseDate(raw), null, raw);
  assert.equal(parseAmount('₹1,85,000.50'), 185000.5);
  assert.equal(parseAmount('Rs. 1200'), 1200);
  assert.equal(parseAmount(1200), 1200);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('12a'), null);
});

test('CSV with quotes, doubled quotes, CRLF, a BOM and semicolons', () => {
  assert.deepEqual(parseCsv('﻿a,b,c\r\n"1,5","say ""hi""",x\r\n\r\n'), [
    ['a', 'b', 'c'],
    ['1,5', 'say "hi"', 'x'],
  ]);
  assert.deepEqual(parseCsv('a;b\n1;2'), [
    ['a', 'b'],
    ['1', '2'],
  ]);
});

test('the purchase register is read with loose column names, and bad rows are reported', () => {
  const csv = [
    'GSTIN of Supplier,Party Name,Bill No,Bill Date,Taxable Value (₹),Integrated Tax,Central Tax,State Tax,Particulars,Payment Date,Language',
    `${STEEL},Shree Steel,SS/1,05-11-2026,"10,000",0,900,900,MS sheets,20-11-2026,Marathi`,
    `${LOGI},Deccan Logistics,DL/76,12/11/2026,20000,3600,,,Freight,,`,
    `${STEEL},Shree Steel,SS/1,05-11-2026,10000,0,900,900,MS sheets,,`,
    `${STEEL},Shree Steel,SS/2,31-02-2026,5000,0,450,450,,,`,
    '27AAPFU0939F1ZX,Typo Traders,TT/9,06-11-2026,1000,0,90,90,,soon,',
  ].join('\n');
  const books = importBooks(csv);
  assert.deepEqual(
    books.invoices.map((i) => [i.supplierGstin, i.supplierName, i.invoiceNo, i.invoiceDate, i.taxableValue, i.igst, i.cgst, i.sgst]),
    [
      [STEEL, 'Shree Steel', 'SS/1', '2026-11-05', 10000, 0, 900, 900],
      [LOGI, 'Deccan Logistics', 'DL/76', '2026-11-12', 20000, 3600, 0, 0],
      ['27AAPFU0939F1ZX', 'Typo Traders', 'TT/9', '2026-11-06', 1000, 0, 90, 90],
    ],
  );
  assert.deepEqual(books.descriptions, { [`${STEEL}|SS/1`]: 'MS sheets', [`${LOGI}|DL/76`]: 'Freight' });
  assert.deepEqual(books.payments, { [`${STEEL}|SS/1`]: '2026-11-20' });
  assert.deepEqual(books.languages, { [STEEL]: 'mr' });
  assert.deepEqual(books.errors, ['Row 5 skipped: date "31-02-2026" is not a date.']);
  assert.equal(books.warnings.length, 3);
  assert.match(books.warnings[0]!, /Row 4 repeats invoice SS\/1 from row 2/);
  assert.match(books.warnings[1]!, /Row 6: supplier GSTIN 27AAPFU0939F1ZX: Check digit/);
  assert.match(books.warnings[2]!, /Row 6: payment date "soon"/);
});

test('a purchase register without the needed columns is refused', () => {
  const books = importBooks('Supplier,Amount\nShree Steel,100');
  assert.equal(books.invoices.length, 0);
  assert.deepEqual(books.errors, [
    'The purchase register needs these columns: Supplier GSTIN, Invoice no, Invoice date, Taxable value.',
    'The purchase register needs tax columns: IGST, or CGST and SGST.',
  ]);
});

test('the downloadable template imports cleanly', () => {
  const books = importBooks(BOOKS_TEMPLATE);
  assert.equal(books.invoices.length, 2);
  assert.deepEqual([books.errors, books.warnings], [[], []]);
});

test('GSTR-2B JSON from the portal, in each known layout', () => {
  const portal = {
    data: {
      gstin: '27BBBBB1111B1ZZ',
      rtnprd: '112026',
      docdata: {
        b2b: [
          {
            ctin: STEEL,
            trdnm: 'Shree Steel',
            inv: [
              { inum: 'SS/1', dt: '05-11-2026', val: 11800, txval: 10000, igst: 0, cgst: 900, sgst: 900, itcavl: 'Y' },
              { inum: 'SS/2', dt: '07-11-2026', txval: 5000, iamt: 0, camt: 450, samt: 450, itcavl: 'N', rsn: 'P' },
            ],
          },
          {
            ctin: LOGI,
            trdnm: 'Deccan Logistics',
            inv: [{ inum: 'DL/77', dt: '12-11-2026', items: [{ txval: 15000, igst: 2700 }, { txval: 5000, igst: 900 }], rev: 'Y' }],
          },
        ],
        cdnr: [{ ctin: STEEL, nt: [] }],
      },
    },
  };
  const g = importGstr2b(portal);
  assert.equal(g.gstin, '27BBBBB1111B1ZZ');
  assert.equal(g.period, '2026-11');
  assert.deepEqual(g.errors, []);
  assert.deepEqual(
    g.invoices.map((i) => [i.supplierGstin, i.invoiceNo, i.invoiceDate, i.taxableValue, i.igst, i.cgst, i.sgst]),
    [
      [STEEL, 'SS/1', '2026-11-05', 10000, 0, 900, 900],
      [STEEL, 'SS/2', '2026-11-07', 5000, 0, 450, 450],
      [LOGI, 'DL/77', '2026-11-12', 20000, 3600, 0, 0],
    ],
  );
  assert.equal(g.warnings.length, 3);
  assert.match(g.warnings[0]!, /SS\/2 .*not available \(P\)/);
  assert.match(g.warnings[1]!, /DL\/77 .*reverse charge/);
  assert.match(g.warnings[2]!, /credit or debit notes \(CDNR\)/);
});

test('GSTR-2B as a plain list, and input that is neither', () => {
  const g = importGstr2b([
    { supplierGstin: STEEL, invoiceNo: 'SS/1', invoiceDate: '2026-11-05', taxableValue: 10000, cgst: 900, sgst: 900 },
    { supplierGstin: STEEL, invoiceNo: 'SS/3', invoiceDate: '2026-11-05', taxableValue: 'lots' },
  ]);
  assert.deepEqual(g.invoices.map((i) => [i.invoiceNo, i.igst, i.cgst]), [['SS/1', 0, 900]]);
  assert.deepEqual(g.errors, ['Entry 2 skipped: it needs supplierGstin, invoiceNo, invoiceDate and amounts.']);
  assert.match(importGstr2b('hello').errors[0]!, /JSON file from the GST portal/);
  assert.match(importGstr2b({ data: { docdata: {} } }).errors[0]!, /No B2B invoices found/);
});
