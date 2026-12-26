// Contas da NFC-e, sempre em centavos inteiros (quantidade em décimos de milésimo e alíquota com quatro casas).
import { readFileSync } from 'node:fs';
import { FIM_REGRAS_2026 } from '../../../fiscal/regras/vigencia.js';

export const tabelas = JSON.parse(readFileSync(new URL('./tabelas.json', import.meta.url), 'utf8'));
// PIS e Cofins vão até a virada registrada em fiscal/regras/vigencia.js. As alíquotas de IBS e CBS mudam antes, em 01/01/2027
// (até a virada são destaque de teste: não somam no total). Depois da virada a base já barra a emissão (dfe/servico.js).
export const antesDaVirada = (data) => data <= FIM_REGRAS_2026;
export const aliquotasIbsCbs = (data) => (data <= tabelas.ibscbs.ate2026.ate ? tabelas.ibscbs.ate2026 : tabelas.ibscbs.de2027);

export const FORMAS = {
  '01': 'Dinheiro', 17: 'Pix', '04': 'Cartão de débito', '03': 'Cartão de crédito', '05': 'Crédito da loja', 15: 'Boleto', 99: 'Outros',
};
export const COM_CARTAO = new Set(['03', '04', '17']);

// Número já normalizado ("12.5") → inteiro na escala pedida; o que não dá para ler vale zero (validar aponta).
export function inteiro(v, casas) {
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(String(v ?? ''));
  if (!m || (m[2] || '').length > casas) return 0;
  return Number(m[1] + (m[2] || '').padEnd(casas, '0'));
}
export const centavos = (v) => inteiro(v, 2);
export const reais = (c) => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;
// a × b ÷ divisor, arredondando a metade para cima, sem perder precisão.
export const mulDiv = (a, b, divisor) => Number((BigInt(a) * BigInt(b) + BigInt(divisor) / 2n) / BigInt(divisor));
export const porcento = (base, aliquota) => mulDiv(base, inteiro(aliquota, 4), 1_000_000);

export const simples = (crt) => crt === '1' || crt === '4';
export const substituicaoTributaria = (crt, i) => (simples(crt) ? i.csosn === '500' : i.cst === '60');
export const cfopDoItem = (crt, i) => i.cfop || (substituicaoTributaria(crt, i) ? '5405' : '5102');

export const valorDoItem = (i) => mulDiv(inteiro(i.quantidade, 4), centavos(i.preco), 10_000);

// Taxa de entrega dividida entre os itens na proporção do valor de cada um; os centavos que sobram vão aos maiores restos.
export function ratear(total, pesos) {
  const soma = pesos.reduce((a, b) => a + b, 0);
  if (!total || !soma) return pesos.map(() => 0);
  const partes = pesos.map((p) => Number((BigInt(total) * BigInt(p)) / BigInt(soma)));
  const restos = pesos.map((p, i) => [Number((BigInt(total) * BigInt(p)) % BigInt(soma)), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0, falta = total - partes.reduce((a, b) => a + b, 0); k < falta; k++) partes[restos[k % restos.length][1]]++;
  return partes;
}

// O total da venda não depende de tributo.
export function totais(r) {
  const vProd = r.itens.reduce((s, i) => s + valorDoItem(i), 0);
  const vDesc = r.itens.reduce((s, i) => s + centavos(i.desconto), 0);
  const vFrete = r.entrega ? centavos(r.frete) : 0;
  return { vProd, vDesc, vFrete, vNF: vProd - vDesc + vFrete };
}

// Quanto de cada forma abate do total, o que foi entregue em dinheiro e o troco. A forma sem valor fica com o restante.
export function pagamentos(r, vNF) {
  const dado = r.pagamentos.map((p) => (p.valor ? centavos(p.valor) : null));
  const informado = dado.reduce((s, v) => s + (v ?? 0), 0);
  const emAberto = dado.filter((v) => v === null).length;
  const lista = r.pagamentos.map((p, k) => {
    const valor = dado[k] ?? (emAberto === 1 ? Math.max(0, vNF - informado) : 0);
    const recebido = p.forma === '01' && p.recebido ? centavos(p.recebido) : 0;
    return { ...p, valor, recebido, vPag: Math.max(valor, recebido) };
  });
  const soma = lista.reduce((s, p) => s + p.valor, 0);
  const vPag = lista.reduce((s, p) => s + p.vPag, 0);
  return { lista, soma, emAberto, troco: vPag - soma };
}

// Tributos item a item. `data` (AAAA-MM-DD, no fuso do emitente) escolhe as regras vigentes.
export function calcular({ rascunho: r, emitente, config, data }) {
  const crt = emitente.crt;
  const t = totais(r);
  const fretes = ratear(t.vFrete, r.itens.map((i) => Math.max(0, valorDoItem(i) - centavos(i.desconto))));
  const comPisCofins = antesDaVirada(data);
  const rtc = crt === '3' ? aliquotasIbsCbs(data) : null; // Simples e MEI não enviam IBS/CBS
  const soma = { vBC: 0, vICMS: 0, vPIS: 0, vCOFINS: 0, rtc: false, bcRtc: 0, vIBSUF: 0, vIBSMun: 0, vCBS: 0 };

  const itens = r.itens.map((i, k) => {
    const vProd = valorDoItem(i); const vDesc = centavos(i.desconto); const vFrete = fretes[k];
    const operacao = vProd - vDesc + vFrete;
    let icms = null;
    if (!simples(crt) && (i.cst === '00' || i.cst === '20')) {
      const vBC = i.cst === '20' ? operacao - porcento(operacao, i.reducao) : operacao;
      icms = { vBC, vICMS: porcento(vBC, i.aliquota) };
    }
    const vICMS = icms?.vICMS ?? 0;
    const baseContribuicao = operacao - (config.baseSemIcms === 'sim' ? vICMS : 0);
    const contribuicao = (cst, aliquota) => {
      if (!comPisCofins) return null;
      if (simples(crt)) return { cst: '49', vBC: 0, p: '0', v: 0, grupo: 'Outr' };
      if (['04', '06', '07', '08', '09'].includes(cst)) return { cst, v: 0, grupo: 'NT' };
      return { cst, vBC: baseContribuicao, p: aliquota, v: porcento(baseContribuicao, aliquota), grupo: cst === '01' ? 'Aliq' : 'Outr' };
    };
    const pis = contribuicao(i.pisCst, i.pisAliquota);
    const cofins = contribuicao(i.cofinsCst, i.cofinsAliquota);

    let ibscbs = null;
    if (rtc) {
      ibscbs = { cst: i.ibsCst, cClassTrib: i.cClassTrib };
      if (i.ibsCst === '000' || i.ibsCst === '200') {
        // Base: valor da operação sem ICMS, PIS e Cofins (LC 214/2025, art. 12).
        const vBC = Math.max(0, operacao - vICMS - (pis?.v ?? 0) - (cofins?.v ?? 0));
        const reducao = i.ibsCst === '200' ? inteiro(i.ibsReducao, 4) : 0;
        const tributo = (p) => {
          const efetiva = mulDiv(inteiro(p, 4), 1_000_000 - reducao, 1_000_000);
          return { p, efetiva: reais4(efetiva), v: mulDiv(vBC, efetiva, 1_000_000) };
        };
        ibscbs = { ...ibscbs, vBC, reducao: i.ibsCst === '200' ? i.ibsReducao : null, uf: tributo(rtc.pIBSUF), mun: tributo(rtc.pIBSMun), cbs: tributo(rtc.pCBS) };
        soma.bcRtc += vBC; soma.vIBSUF += ibscbs.uf.v; soma.vIBSMun += ibscbs.mun.v; soma.vCBS += ibscbs.cbs.v;
      }
      soma.rtc = true;
    }
    soma.vBC += icms?.vBC ?? 0; soma.vICMS += vICMS; soma.vPIS += pis?.v ?? 0; soma.vCOFINS += cofins?.v ?? 0;
    return { ...i, vProd, vDesc, vFrete, cfop: cfopDoItem(crt, i), icms, pis, cofins, ibscbs };
  });

  return { itens, total: { ...t, ...soma }, pag: pagamentos(r, t.vNF) };
}
// Alíquota com quatro casas, a partir do inteiro em décimos de milésimo.
export const reais4 = (n) => `${Math.floor(n / 10_000)}.${String(n % 10_000).padStart(4, '0')}`;
