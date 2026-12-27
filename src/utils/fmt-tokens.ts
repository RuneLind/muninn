export function fmtTokens(n: number): string {
  if (n >= 999_950) return `${(n / 1e6).toFixed(1)}M`; // from here (n / 1000).toFixed(1) says 1000.0
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
}
