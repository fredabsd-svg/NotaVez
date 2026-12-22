// Texto que vai para o XML da Receita: o leiaute (TSString) só aceita caracteres até "ÿ" (U+00FF).
// Texto colado do Word ou do WhatsApp traz aspas curvas, travessão, reticências e marcadores: aqui viram
// os equivalentes comuns. O que sobrar (emoji, outro alfabeto) é apontado na revisão, campo a campo.
const EQUIVALENTES = [
  [/[\u2010-\u2015\u2212]/g, '-'], [/[\u2018\u2019\u201A\u2032]/g, "'"], [/[\u201C\u201D\u201E\u2033]/g, '"'], [/\u2026/g, '...'],
  [/[\u2022\u2023\u25AA\u25CF\u2043]/g, '-'], [/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' '], [/[\u200B-\u200F\u2060\uFEFF\uFE0F]/g, ''], [/\u20AC/g, 'EUR'], [/\u2122/g, '(TM)'],
];
export const semTipografia = (s) => EQUIVALENTES.reduce((t, [de, para]) => t.replace(de, para), String(s ?? '').normalize('NFC'));

/** Primeiro caractere que a Receita não aceita, já descontados os equivalentes (ou null). */
export const caractereRecusado = (s) => semTipografia(s).match(/[^\u0000-\u00FF]/u)?.[0] ?? null;
