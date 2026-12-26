// Contas da NFCom, em centavos inteiros. Cada total é a soma dos itens (deduções diminuem).
import { regras, vigente, ibsCbsEm, ehDeducao, CFOP_POR_ATIVIDADE } from './tabelas.js';
import { municipio } from '../../../fiscal/tabelas.js';

// Texto decimal ("17.5") em inteiro com `casas` decimais, sem ponto flutuante.
export function escalar(v, casas) {
  const [i = '0', f = ''] = String(v || '0').split('.');
  return BigInt(i || '0') * 10n ** BigInt(casas) + BigInt((f + '0'.repeat(casas)).slice(0, casas) || '0');
}
const centavos = (v) => Number(escalar(v, 2));
const meio = (n, d) => Number((n + d / 2n) / d); // arredonda meio para cima (só positivos)
// base (centavos) × percentual ("17.5"), em centavos.
export const percentualDe = (base, p) => meio(BigInt(base) * escalar(p, 4), 1_000_000n);

const ATIVIDADE_POR_TIPO = { 1: 'comercio', 2: 'industria', 4: 'rural', 6: 'comunicacao' };
export function cfopDe(ctx) {
  const d = ctx.rascunho.destinatario;
  const dentro = municipio(d.endereco.municipioIbge)?.uf === ctx.uf;
  if (d.indIEDest === '9') return dentro ? '5307' : '6307';
  const atividade = d.atividade || ATIVIDADE_POR_TIPO[ctx.rascunho.assinante.tipo] || 'comercio';
  return `${dentro ? 5 : 6}${CFOP_POR_ATIVIDADE[atividade]}`;
}

function icmsDoItem(crt, t, vProd) {
  if (crt === '1') return { grupo: 'ICMSSN', cst: '90' };
  const r = { grupo: `ICMS${t.cst === '41' ? '40' : t.cst}`, cst: t.cst, cBenef: t.cBenef || null, vBC: 0, pICMS: '0', vICMS: 0, vDeson: 0, vFCP: 0, pFCP: null, pRedBC: null };
  const tributa = t.cst === '00' || t.cst === '20' || (t.cst === '90' && Number(t.aliquota) > 0);
  if (tributa) {
    r.vBC = vProd;
    if (t.cst === '20') { r.pRedBC = t.reducao; r.vBC = vProd - percentualDe(vProd, t.reducao); }
    r.pICMS = t.aliquota;
    r.vICMS = percentualDe(r.vBC, t.aliquota);
    if (Number(t.fcp) > 0) { r.pFCP = t.fcp; r.vFCP = percentualDe(r.vBC, t.fcp); }
  }
  // Com benefício fiscal, o imposto que deixou de ser cobrado vai declarado.
  if (r.cBenef && t.cst !== '00' && t.cst !== '90' && t.aliquota && t.cst !== '51') r.vDeson = percentualDe(vProd, t.aliquota) - r.vICMS;
  return r;
}

export function calcular(ctx) {
  const { rascunho: r, emitente, config } = ctx;
  const data = ctx.data ?? ctx.emissao.slice(0, 10);
  const crt = emitente.crt;
  const normal = crt === '3';
  const temPisCofins = normal && vigente(regras.pisCofins, data);
  const aliquotas = normal ? ibsCbsEm(data) : null;
  const cfop = cfopDe(ctx);
  const chaves = ['vProd', 'vDesc', 'vNF', 'vBC', 'vICMS', 'vDeson', 'vFCP', 'vPIS', 'vCOFINS', 'vFUST', 'vFUNTTEL', 'vBCIBS', 'vIBSUF', 'vIBSMun', 'vCBS'];
  const total = Object.fromEntries(chaves.map((k) => [k, 0]));
  let temIbsCbs = false;

  const itens = r.itens.map((i) => {
    const vItem = centavos(i.preco);
    const bruto = meio(BigInt(vItem) * escalar(i.quantidade, 4), 10_000n);
    const vDesc = centavos(i.desconto);
    const vProd = bruto - vDesc;
    const x = { ...i, vItem, vDesc, vProd, cfop: i.telecom ? cfop : null, icmsCalc: null, pis: null, cofins: null, fust: null, funttel: null, ibscbs: null };
    const sinal = ehDeducao(i.cClass) ? -1 : 1;
    const somar = (k, v) => { total[k] += sinal * v; };
    somar('vProd', vProd); somar('vDesc', vDesc); somar('vNF', vProd);
    if (!i.telecom) return x; // SVA, locação: entra na fatura sem tributos (documento próprio)

    x.icmsCalc = icmsDoItem(crt, i.icms, vProd);
    const icms = (x.icmsCalc.vICMS ?? 0) + (x.icmsCalc.vFCP ?? 0);
    for (const [k, campo] of [['vBC', 'vBC'], ['vICMS', 'vICMS'], ['vDeson', 'vDeson'], ['vFCP', 'vFCP']]) somar(k, x.icmsCalc[campo] ?? 0);
    if (!normal) return x; // Simples: PIS, Cofins, FUST e FUNTTEL são recolhidos no DAS

    if (temPisCofins) {
      const base = config.baseSemIcms === 'sim' ? vProd - icms : vProd;
      x.pis = { cst: config.pisCst, vBC: base, p: config.pisAliquota, v: percentualDe(base, config.pisAliquota) };
      x.cofins = { cst: config.cofinsCst, vBC: base, p: config.cofinsAliquota, v: percentualDe(base, config.cofinsAliquota) };
      somar('vPIS', x.pis.v); somar('vCOFINS', x.cofins.v);
    }
    const liquida = vProd - icms - (x.pis?.v ?? 0) - (x.cofins?.v ?? 0);
    for (const [nome, campo, p] of [['fust', 'vFUST', config.fust], ['funttel', 'vFUNTTEL', config.funttel]]) {
      if (Number(p) > 0) { x[nome] = { vBC: liquida, p, v: percentualDe(liquida, p) }; somar(campo, x[nome].v); }
    }
    if (aliquotas) {
      temIbsCbs = true;
      x.ibscbs = { vBC: liquida, ...aliquotas, vIBSUF: percentualDe(liquida, aliquotas.pIBSUF), vIBSMun: percentualDe(liquida, aliquotas.pIBSMun), vCBS: percentualDe(liquida, aliquotas.pCBS) };
      somar('vBCIBS', liquida); somar('vIBSUF', x.ibscbs.vIBSUF); somar('vIBSMun', x.ibscbs.vIBSMun); somar('vCBS', x.ibscbs.vCBS);
    }
    return x;
  });
  const somaNoTotal = vigente(regras.totalDoDocumentoSomaIbsCbs, data);
  const vTotDFe = temIbsCbs ? total.vNF + (somaNoTotal ? total.vIBSUF + total.vIBSMun + total.vCBS : 0) : null;
  return { itens, total, temIbsCbs, vTotDFe };
}
