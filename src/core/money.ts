// Rupee amounts are kept to paise: round once, the same way, everywhere.
export const round2 = (n: number) => Math.round(n * 100) / 100;
