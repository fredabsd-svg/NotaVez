// Chave de acesso de 44 posições dos documentos da SEFAZ (NF-e, NFC-e, CT-e, NFCom) e datas no fuso de cada estado.
import { randomInt } from 'node:crypto';
import { municipio } from '../fiscal/tabelas.js';

// Código da UF no IBGE (os dois primeiros dígitos do município).
export const codigoUf = (municipioIbge) => String(municipioIbge || '').slice(0, 2);
export const siglaUf = (municipioIbge) => municipio(municipioIbge)?.uf ?? null;

// Dígito verificador, módulo 11. O CNPJ pode ter letras (valem o código ASCII menos 48).
export function digitoDaChave(base43) {
  let soma = 0; let peso = 2;
  for (let i = base43.length - 1; i >= 0; i--) { soma += (base43.charCodeAt(i) - 48) * peso; peso = peso === 9 ? 2 : peso + 1; }
  return soma % 11 < 2 ? 0 : 11 - (soma % 11);
}

// `final`: o que vem depois do tipo de emissão (código numérico de 8 posições; na NFCom, o site autorizador mais 7).
export function montarChave({ uf, emissao, cnpj, modelo, serie, numero, tpEmis = '1', final }) {
  const base = `${uf}${emissao.slice(2, 4)}${emissao.slice(5, 7)}${cnpj.padStart(14, '0')}${modelo}${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}${tpEmis}${final}`;
  if (!/^\d{6}[0-9A-Z]{12}\d{25}$/.test(base)) throw new Error('Dados inválidos para a chave de acesso.');
  return base + digitoDaChave(base);
}

// Código numérico sorteado: diferente do número da nota e das sequências que a SEFAZ recusa (todos iguais, 12345678…).
export function sortearCodigo(numero, tamanho = 8) {
  for (;;) {
    const c = String(randomInt(0, 10 ** tamanho)).padStart(tamanho, '0');
    if (!/^(\d)\1+$/.test(c) && !'0123456789012345678'.includes(c) && Number(c) !== Number(numero)) return c;
  }
}

// Fuso de cada estado. Municípios com fuso próprio (Fernando de Noronha, sudoeste do Amazonas) seguem o do estado: a SEFAZ
// confere o instante, e o fuso vai escrito na data.
const FUSO_4 = new Set(['AM', 'RO', 'RR', 'MT', 'MS']);
export const fusoDaUf = (uf) => (uf === 'AC' ? 5 : FUSO_4.has(uf) ? 4 : 3);
export function dataHoraNaUf(uf, em = new Date()) {
  const f = fusoDaUf(uf);
  return `${new Date(em.getTime() - f * 3600_000).toISOString().slice(0, 19)}-0${f}:00`;
}
