// Contas da NF-e (modelo 55), em centavos inteiros. O que é igual à NFC-e vem de lá; aqui ficam CFOP pelo destino, alíquota
// interestadual, crédito do Simples, IPI, diferencial de alíquota (DIFAL) e parcelas.
import { municipio } from '../../../fiscal/tabelas.js';
import { aliquotasIbsCbs, antesDaVirada, centavos, inteiro, mulDiv, porcento, ratear, reais4, simples, substituicaoTributaria, valorDoItem } from '../nfce/calculo.js';

// Operações do app. `entrada`: nota de entrada emitida pela própria empresa (devolução de quem não emite nota).
export const OPERACOES = {
  venda: { natureza: 'VENDA DE MERCADORIA', finalidade: '1' },
  devolucao_compra: { natureza: 'DEVOLUCAO DE COMPRA', finalidade: '4', semPagamento: true },
  devolucao_venda: { natureza: 'DEVOLUCAO DE VENDA', finalidade: '4', semPagamento: true, entrada: true },
  outra: { natureza: 'OUTRAS SAIDAS', finalidade: '1', semPagamento: true },
};
// Saídas sem venda. Os três últimos dígitos do CFOP; o primeiro (5 ou 6) vem do destino.
export const OUTRAS_SAIDAS = {
  910: 'REMESSA EM BONIFICACAO, DOACAO OU BRINDE', 911: 'REMESSA DE AMOSTRA GRATIS', 912: 'REMESSA PARA DEMONSTRACAO', 913: 'RETORNO DE MERCADORIA RECEBIDA PARA DEMONSTRACAO',
  915: 'REMESSA PARA CONSERTO OU REPARO', 916: 'RETORNO DE MERCADORIA RECEBIDA PARA CONSERTO OU REPARO', 908: 'REMESSA DE BEM POR CONTRATO DE COMODATO', 909: 'RETORNO DE BEM RECEBIDO EM COMODATO', 949: 'OUTRA SAIDA DE MERCADORIA',
};
const SUL_SUDESTE = new Set(['PR', 'RS', 'SC', 'MG', 'RJ', 'SP']); // sem o Espírito Santo
const IMPORTADA = new Set(['1', '2', '3', '8']);

export const ufDoDestino = (r) => municipio(r.destinatario?.endereco?.municipioIbge)?.uf ?? null;
export const interestadual = (r, uf) => { const d = ufDoDestino(r); return !!d && d !== uf; };
// Alíquota entre estados (Resoluções do Senado 22/1989 e 13/2012; rejeições 693, 697 e 698).
export function aliquotaInterestadual(origem, de, para) {
  if (IMPORTADA.has(origem)) return '4';
  return SUL_SUDESTE.has(de) && !SUL_SUDESTE.has(para) ? '7' : '12';
}
// Consumidor final: sempre, quando o cliente não é contribuinte (rejeição 696).
export const consumidorFinal = (r) => r.destinatario.indIEDest === '9' || r.consumidorFinal;

// CFOP do item. O cadastro guarda o de dentro do estado (5102, 5101, 5405); o app troca pelo da operação e do destino.
export function cfopDoItem(r, i, { uf, crt }) {
  const fora = interestadual(r, uf);
  const entrada = !!OPERACOES[r.operacao]?.entrada;
  const digito = entrada ? (fora ? '2' : '1') : fora ? '6' : '5';
  if (i.cfopFixo) return i.cfopFixo;
  if (r.operacao === 'outra') return r.saida ? `${digito}${r.saida}` : '';
  const st = substituicaoTributaria(crt, i);
  const propria = i.cfop === '5101' || i.cfop === '5103';
  if (r.operacao === 'venda') {
    if (fora && !st && r.destinatario.indIEDest === '9') return propria ? '6107' : '6108';
    if (st) return fora ? '6404' : '5405';
    return `${digito}${i.cfop && i.cfop !== '5405' ? i.cfop.slice(1) : '102'}`;
  }
  return `${digito}${st ? (propria ? '410' : '411') : propria ? '201' : '202'}`;
}
// 102 vira 101 quando a empresa dá crédito de ICMS e quem compra pode usar (contribuinte, não consumidor final).
export function csosnDoItem(r, i, config) {
  return i.csosn === '102' && config?.creditoSimples && r.operacao === 'venda' && r.destinatario.indIEDest === '1' && !consumidorFinal(r) ? '101' : i.csosn;
}

export function calcular({ rascunho: r, emitente, config, data, uf }) {
  const crt = emitente.crt; const op = OPERACOES[r.operacao] ?? OPERACOES.venda;
  const fora = interestadual(r, uf); const para = ufDoDestino(r);
  const ehConsumidor = consumidorFinal(r);
  const liquido = r.itens.map((i) => Math.max(0, valorDoItem(i) - centavos(i.desconto)));
  const partes = Object.fromEntries(['frete', 'seguro', 'outras'].map((k) => [k, ratear(centavos(r[k]), liquido)]));
  const comPisCofins = antesDaVirada(data);
  const rtc = crt === '3' ? aliquotasIbsCbs(data) : null; // o Simples e o MEI não informam IBS e CBS até a virada
  const t = { vProd: 0, vDesc: 0, vFrete: 0, vSeg: 0, vOutro: 0, vBC: 0, vICMS: 0, vIPI: 0, vIPIDevol: 0, vPIS: 0, vCOFINS: 0, vFCPUFDest: 0, vICMSUFDest: 0, vCred: 0, difal: false, rtc: false, bcRtc: 0, vIBSUF: 0, vIBSMun: 0, vCBS: 0 };

  const itens = r.itens.map((i, k) => {
    const vProd = valorDoItem(i); const vDesc = centavos(i.desconto);
    const vFrete = partes.frete[k]; const vSeg = partes.seguro[k]; const vOutro = partes.outras[k];
    const operacao = Math.max(0, vProd - vDesc + vFrete + vSeg + vOutro);
    const csosn = csosnDoItem(r, i, config);

    let ipi = null;
    if (['50', '99'].includes(i.ipiCst)) ipi = { cst: i.ipiCst, vBC: operacao, p: i.ipiAliquota, v: porcento(operacao, i.ipiAliquota) };
    else if (i.ipiCst) ipi = { cst: i.ipiCst, v: 0 };
    const vIPI = ipi?.v ?? 0;
    const vIPIDevol = op.finalidade === '4' ? centavos(i.ipiDevolvido) : 0;

    let icms = null;
    const tributado = simples(crt) ? csosn === '900' && inteiro(i.aliquota, 4) > 0 : ['00', '20', '90'].includes(i.cst);
    if (tributado) {
      // Entre estados, na saída normal, a alíquota é a da lei; na devolução, a da nota de origem (a pessoa informa).
      const aliquota = fora && op.finalidade === '1' && !simples(crt) ? aliquotaInterestadual(i.origem, uf, para) : i.aliquota;
      // O IPI entra na base do ICMS quando quem compra é consumidor final.
      const cheia = operacao + (ehConsumidor ? vIPI : 0);
      const vBC = i.cst === '20' || (inteiro(i.reducao, 4) > 0 && (i.cst === '90' || csosn === '900')) ? cheia - porcento(cheia, i.reducao) : cheia;
      icms = { aliquota, vBC, vICMS: porcento(vBC, aliquota) };
    }
    const vICMS = icms?.vICMS ?? 0;
    const credito = csosn === '101' ? { p: config.creditoSimples, v: porcento(operacao, config.creditoSimples) } : null;

    // DIFAL: venda para fora do estado a consumidor final não contribuinte, fora do Simples (rejeições 694 e 695).
    let difal = null;
    if (fora && ehConsumidor && r.destinatario.indIEDest === '9' && op.finalidade === '1' && !op.entrada && !simples(crt) && !['40', '41', '50'].includes(i.cst) && r.operacao === 'venda') {
      const inter = aliquotaInterestadual(i.origem, uf, para);
      const vBC = icms?.vBC || operacao;
      difal = { vBC, inter, interna: r.difal.aliqInterna, fcp: r.difal.fcp || '0', vFCP: porcento(vBC, r.difal.fcp || '0'), v: Math.max(0, porcento(vBC, r.difal.aliqInterna) - porcento(vBC, inter)) };
      t.difal = true; t.vFCPUFDest += difal.vFCP; t.vICMSUFDest += difal.v;
    }

    const baseContribuicao = operacao - (config?.baseSemIcms === 'sim' ? vICMS : 0);
    const contribuicao = (cst, aliquota) => {
      if (!comPisCofins) return null;
      if (simples(crt)) return { cst: op.entrada ? '98' : '49', vBC: 0, p: '0', v: 0, grupo: 'Outr' };
      if (['04', '06', '07', '08', '09'].includes(cst)) return { cst, v: 0, grupo: 'NT' };
      return { cst, vBC: baseContribuicao, p: aliquota, v: porcento(baseContribuicao, aliquota), grupo: cst === '01' ? 'Aliq' : 'Outr' };
    };
    const pis = contribuicao(i.pisCst, i.pisAliquota); const cofins = contribuicao(i.cofinsCst, i.cofinsAliquota);

    let ibscbs = null;
    if (rtc) {
      ibscbs = { cst: i.ibsCst, cClassTrib: i.cClassTrib };
      if (i.ibsCst === '000' || i.ibsCst === '200') {
        // Base: valor da operação sem ICMS (o próprio e o do destino), PIS e Cofins (LC 214/2025, art. 12).
        const vBC = Math.max(0, operacao - vICMS - (difal ? difal.v + difal.vFCP : 0) - (pis?.v ?? 0) - (cofins?.v ?? 0));
        const reducao = i.ibsCst === '200' ? inteiro(i.ibsReducao, 4) : 0;
        const tributo = (p) => { const efetiva = mulDiv(inteiro(p, 4), 1_000_000 - reducao, 1_000_000); return { p, efetiva: reais4(efetiva), v: mulDiv(vBC, efetiva, 1_000_000) }; };
        ibscbs = { ...ibscbs, vBC, reducao: i.ibsCst === '200' ? i.ibsReducao : null, uf: tributo(rtc.pIBSUF), mun: tributo(rtc.pIBSMun), cbs: tributo(rtc.pCBS) };
        t.bcRtc += vBC; t.vIBSUF += ibscbs.uf.v; t.vIBSMun += ibscbs.mun.v; t.vCBS += ibscbs.cbs.v;
      }
      t.rtc = true;
    }
    t.vProd += vProd; t.vDesc += vDesc; t.vFrete += vFrete; t.vSeg += vSeg; t.vOutro += vOutro; t.vBC += icms?.vBC ?? 0; t.vICMS += vICMS; t.vIPI += vIPI; t.vIPIDevol += vIPIDevol;
    t.vPIS += pis?.v ?? 0; t.vCOFINS += cofins?.v ?? 0; t.vCred += credito?.v ?? 0;
    return { ...i, csosn, vProd, vDesc, vFrete, vSeg, vOutro, cfop: cfopDoItem(r, i, { uf, crt }), icms, credito, ipi, vIPIDevol, difal, pis, cofins, ibscbs };
  });
  t.vNF = t.vProd - t.vDesc + t.vFrete + t.vSeg + t.vOutro + t.vIPI + t.vIPIDevol;
  return { itens, total: t, fora, consumidor: ehConsumidor, operacao: op, parcelas: parcelas(r, t.vNF), pag: formas(r, t.vNF) };
}

// Uma linha sem valor fica com o que falta (parcelas e formas de pagamento).
function comResto(lista, total) {
  const dado = lista.map((x) => (x.valor ? centavos(x.valor) : null));
  const abertas = dado.filter((v) => v === null).length; const informado = dado.reduce((s, v) => s + (v ?? 0), 0);
  const saida = lista.map((x, k) => ({ ...x, vValor: dado[k] ?? (abertas === 1 ? Math.max(0, total - informado) : 0) }));
  return { lista: saida, abertas, soma: saida.reduce((s, x) => s + x.vValor, 0) };
}
const parcelas = (r, vNF) => comResto(r.parcelas, vNF);
const formas = (r, vNF) => comResto(r.pagamentos, vNF);
