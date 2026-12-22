// Espera antes de tentar de novo, nas rodadas automáticas, o que já falhou `n` vezes: 30 min, 1 h, 2 h… até uma vez por dia.
const PRIMEIRA_MS = 30 * 60_000;
const MAXIMA_MS = 24 * 3600_000;
export const esperaDepoisDe = (n) => Math.min(MAXIMA_MS, PRIMEIRA_MS * 2 ** Math.min(Math.max(n, 1) - 1, 10));
export const proximaTentativa = (n) => new Date(Date.now() + esperaDepoisDe(n)).toISOString();
