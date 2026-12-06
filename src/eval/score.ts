// Scores reconciliation output against the synthetic ground truth.
import { reconcile, type MatchStatus } from '../core/reconcile.js';
import { caseKey, synthesize } from './synth.js';

export const STATUSES: MatchStatus[] = ['matched', 'amount_mismatch', 'date_mismatch', 'probable_match', 'missing_in_2b', 'missing_in_books'];

export interface Score {
  total: number;
  accuracy: number;
  perClass: Record<MatchStatus, { precision: number; recall: number; support: number }>;
  errors: { key: string; expected: MatchStatus; got: MatchStatus }[];
}

export function score(seed = 42, count = 300): Score {
  const { books, gstr2b, truth } = synthesize(seed, count);
  const { results } = reconcile(books, gstr2b);
  const pairs = results.map((res) => {
    const inv = res.books ?? res.gstr2b!;
    return { key: caseKey(inv), expected: truth.get(caseKey(inv))!, got: res.status };
  });
  const perClass = {} as Score['perClass'];
  for (const s of STATUSES) {
    const predicted = pairs.filter((p) => p.got === s).length;
    const actual = pairs.filter((p) => p.expected === s).length;
    const correct = pairs.filter((p) => p.got === s && p.expected === s).length;
    perClass[s] = { precision: predicted ? correct / predicted : 1, recall: actual ? correct / actual : 1, support: actual };
  }
  const errors = pairs.filter((p) => p.expected !== p.got);
  return { total: pairs.length, accuracy: (pairs.length - errors.length) / pairs.length, perClass, errors };
}

// `npm run eval` prints a table.
if (import.meta.url === `file://${process.argv[1]}`) {
  const s = score(Number(process.argv[2] ?? 42), Number(process.argv[3] ?? 300));
  console.log(`cases ${s.total}  accuracy ${(s.accuracy * 100).toFixed(1)}%`);
  for (const [k, v] of Object.entries(s.perClass)) {
    console.log(`${k.padEnd(17)} precision ${(v.precision * 100).toFixed(1).padStart(5)}%  recall ${(v.recall * 100).toFixed(1).padStart(5)}%  n=${v.support}`);
  }
  for (const e of s.errors.slice(0, 10)) console.log(`miss: ${e.key} expected ${e.expected} got ${e.got}`);
}
