// GSTIN format and checksum validation.
// A GSTIN has 15 characters: 2-digit state code, 10-character PAN, entity number,
// a default "Z", and a mod-36 check character over the first 14 characters.

const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARSET.indexOf(first14.charAt(i));
    if (value < 0) throw new Error(`Invalid GSTIN character: ${first14.charAt(i)}`);
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET.charAt((36 - (sum % 36)) % 36);
}

export type GstinCheck = { valid: true; stateCode: string; pan: string } | { valid: false; reason: string };

export function validateGstin(raw: string): GstinCheck {
  const gstin = raw.trim().toUpperCase();
  if (!PATTERN.test(gstin)) return { valid: false, reason: 'Wrong format (expected 15 characters like 27AAPFU0939F1ZV)' };
  const state = Number(gstin.slice(0, 2));
  if (state < 1 || state > 38) return { valid: false, reason: `Unknown state code ${gstin.slice(0, 2)}` };
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin.charAt(14)) return { valid: false, reason: 'Check digit does not match (likely a typo)' };
  return { valid: true, stateCode: gstin.slice(0, 2), pan: gstin.slice(2, 12) };
}
