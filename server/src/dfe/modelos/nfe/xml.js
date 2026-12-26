// XML da NF-e 4.00 (modelo 55), na ordem do esquema oficial (o mesmo da NFC-e: xsd/nfce).
import { lerDocumento } from '../../../util/documentos.js';
import { municipio } from '../../../fiscal/tabelas.js';
import { centavos, reais, simples } from '../nfce/calculo.js';
import { HOMOLOGACAO_NOME, NS, contribuicao, endereco, ibscbs, limpo, pct, xml } from '../nfce/xml.js';
import { OUTRAS_SAIDAS, calcular } from './calculo.js';

const moeda = (c) => reais(c).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const taxa = (v) => String(v).replace('.', ',');

function icms(crt, i) {
  const { orig, CSOSN, CST } = { orig: i.origem || '0', CSOSN: i.csosn, CST: i.cst };
  const proprio = i.icms ? { modBC: '3', vBC: reais(i.icms.vBC), pICMS: pct(i.icms.aliquota), vICMS: reais(i.icms.vICMS) } : {};
  const comReducao = Number(i.reducao) > 0;
  if (simples(crt)) {
    if (CSOSN === '101') return { ICMSSN101: { orig, CSOSN, pCredSN: pct(i.credito.p), vCredICMSSN: reais(i.credito.v) } };
    if (CSOSN === '500') return { ICMSSN500: { orig, CSOSN } };
    if (CSOSN === '900') return { ICMSSN900: { orig, CSOSN, ...(i.icms ? { modBC: '3', vBC: proprio.vBC, pRedBC: comReducao ? pct(i.reducao) : '', pICMS: proprio.pICMS, vICMS: proprio.vICMS } : {}) } };
    return { ICMSSN102: { orig, CSOSN } };
  }
  if (CST === '00') return { ICMS00: { orig, CST, ...proprio } };
  if (CST === '20') return { ICMS20: { orig, CST, modBC: '3', pRedBC: pct(i.reducao), vBC: proprio.vBC, pICMS: proprio.pICMS, vICMS: proprio.vICMS } };
  if (CST === '51') return { ICMS51: { orig, CST } };
  if (CST === '60') return { ICMS60: { orig, CST } };
  if (CST === '90') return { ICMS90: { orig, CST, modBC: '3', vBC: proprio.vBC, pRedBC: comReducao ? pct(i.reducao) : '', pICMS: proprio.pICMS, vICMS: proprio.vICMS } };
  return { ICMS40: { orig, CST } }; // 40, 41 e 50
}
function ipi(x) {
  if (!x) return undefined;
  if (x.p !== undefined) return { cEnq: '999', IPITrib: { CST: x.cst, vBC: reais(x.vBC), pIPI: pct(x.p), vIPI: reais(x.v) } };
  return { cEnq: '999', IPINT: { CST: x.cst } };
}

function detalhe(i, n, crt) {
  const gtin = i.gtin || 'SEM GTIN'; const unidade = limpo(i.unidade, 6);
  const unitario = `${reais(centavos(i.preco))}00000000`;
  const v = (c) => (c ? reais(c) : '');
  const prod = {
    cProd: limpo(i.codigo, 60) || `ITEM${n + 1}`, cEAN: gtin, xProd: limpo(i.descricao, 120), NCM: i.ncm, CEST: i.cest, cBenef: i.cBenef, CFOP: i.cfop, uCom: unidade, qCom: pct(i.quantidade), vUnCom: unitario, vProd: reais(i.vProd),
    cEANTrib: gtin, uTrib: unidade, qTrib: pct(i.quantidade), vUnTrib: unitario, vFrete: v(i.vFrete), vSeg: v(i.vSeg), vDesc: v(i.vDesc), vOutro: v(i.vOutro), indTot: '1',
  };
  const x = i.difal;
  const imposto = {
    ICMS: icms(crt, i), IPI: ipi(i.ipi), PIS: contribuicao('PIS', i.pis), COFINS: contribuicao('COFINS', i.cofins),
    ICMSUFDest: x ? { vBCUFDest: reais(x.vBC), vBCFCPUFDest: reais(x.vBC), pFCPUFDest: pct(x.fcp), pICMSUFDest: pct(x.interna), pICMSInter: `${x.inter}.00`, pICMSInterPart: '100.0000', vFCPUFDest: reais(x.vFCP), vICMSUFDest: reais(x.v), vICMSUFRemet: '0.00' } : undefined,
    IBSCBS: ibscbs(i.ibscbs),
  };
  return xml({ det: { $: { nItem: n + 1 }, prod, imposto, impostoDevol: i.vIPIDevol ? { pDevol: '100.00', IPI: { vIPIDevol: reais(i.vIPIDevol) } } : undefined, infAdProd: limpo(i.detalhe, 500) } });
}

function transporte(t) {
  const q = t.transportador; const doc = lerDocumento(q.documento); const m = municipio(q.municipioIbge);
  const temQuem = doc || q.nome;
  const peso = (v) => (/^\d+,\d{3}$/.test(v) ? v.replace(',', '.') : '');
  const temVolume = t.volumes || t.especie || t.pesoLiquido || t.pesoBruto;
  return {
    modFrete: t.modalidade,
    transporta: temQuem && t.modalidade !== '9' ? { ...(doc ? { [doc.tipo]: doc.numero } : {}), xNome: limpo(q.nome, 60), IE: q.ie, xEnder: limpo(q.endereco, 60), xMun: m ? limpo(m.nome, 60) : '', UF: m?.uf } : undefined,
    veicTransp: t.placa && t.modalidade !== '9' ? { placa: t.placa, UF: t.placaUf } : undefined,
    vol: temVolume ? { qVol: t.volumes, esp: limpo(t.especie, 60), pesoL: peso(t.pesoLiquido), pesoB: peso(t.pesoBruto) } : undefined,
  };
}

// Frases que a legislação do Simples pede na nota (Resolução CGSN 140/2018, art. 59 e 60).
function frases(crt, t, config) {
  if (!simples(crt)) return [];
  return ['DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE IPI.',
    t.vCred ? `PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R$ ${moeda(t.vCred)}, CORRESPONDENTE A ALIQUOTA DE ${taxa(config.creditoSimples)}%, NOS TERMOS DO ART. 23 DA LEI COMPLEMENTAR 123, DE 2006.` : ''];
}

export const naturezaDe = (r, op) => limpo(r.natureza, 60) || (r.operacao === 'outra' ? OUTRAS_SAIDAS[r.saida] : op.natureza) || op.natureza;

export function montar(ctx) {
  const { rascunho: r, emitente: e, prestador, chave, ambiente, uf } = ctx; const crt = e.crt;
  const c = calcular({ rascunho: r, emitente: e, config: ctx.config, data: ctx.emissao.slice(0, 10), uf });
  const t = c.total; const d = r.destinatario; const doc = lerDocumento(d.documento); const op = c.operacao;
  const presenca = op.semPagamento ? '0' : r.presenca;

  const ide = {
    cUF: ctx.cUF, cNF: ctx.codigo, natOp: naturezaDe(r, op), mod: '55', serie: ctx.serie, nNF: ctx.numero, dhEmi: ctx.emissao, tpNF: op.entrada ? '0' : '1', idDest: c.fora ? '2' : '1', cMunFG: e.endereco.municipioIbge,
    tpImp: '1', tpEmis: '1', cDV: chave.slice(-1), tpAmb: ambiente === 'producao' ? '1' : '2', finNFe: op.finalidade, indFinal: c.consumidor ? '1' : '0', indPres: presenca, indIntermed: ['2', '3', '9'].includes(presenca) ? '0' : '',
    procEmi: '0', verProc: limpo(ctx.versaoApp, 20) || '1', NFref: r.referencias.map((x) => ({ refNFe: x })),
  };
  const emit = { CNPJ: prestador.documento, xNome: limpo(e.nome, 60), xFant: limpo(e.fantasia, 60), enderEmit: endereco(e.endereco, e.fone), IE: e.ie, CRT: crt };
  const dest = { [doc.tipo]: doc.numero, xNome: ambiente === 'producao' ? limpo(d.nome, 60) : HOMOLOGACAO_NOME, enderDest: endereco(d.endereco, d.fone), indIEDest: d.indIEDest, IE: d.indIEDest === '1' ? d.ie : '', email: d.email };
  const autXML = (ctx.config.autorizados ?? []).map(lerDocumento).filter((a) => a && a.numero !== prestador.documento).slice(0, 10).map((a) => ({ [a.tipo]: a.numero }));

  const comRtc = t.rtc && c.itens.some((i) => i.ibscbs?.uf);
  const total = {
    ICMSTot: {
      vBC: reais(t.vBC), vICMS: reais(t.vICMS), vICMSDeson: '0.00', vFCPUFDest: t.difal ? reais(t.vFCPUFDest) : '', vICMSUFDest: t.difal ? reais(t.vICMSUFDest) : '', vICMSUFRemet: t.difal ? '0.00' : '',
      vFCP: '0.00', vBCST: '0.00', vST: '0.00', vFCPST: '0.00', vFCPSTRet: '0.00', vProd: reais(t.vProd), vFrete: reais(t.vFrete), vSeg: reais(t.vSeg), vDesc: reais(t.vDesc), vII: '0.00',
      vIPI: reais(t.vIPI), vIPIDevol: reais(t.vIPIDevol), vPIS: reais(t.vPIS), vCOFINS: reais(t.vCOFINS), vOutro: reais(t.vOutro), vNF: reais(t.vNF),
    },
    IBSCBSTot: !t.rtc ? undefined : {
      vBCIBSCBS: reais(t.bcRtc),
      gIBS: comRtc ? { gIBSUF: { vDif: '0.00', vDevTrib: '0.00', vIBSUF: reais(t.vIBSUF) }, gIBSMun: { vDif: '0.00', vDevTrib: '0.00', vIBSMun: reais(t.vIBSMun) }, vIBS: reais(t.vIBSUF + t.vIBSMun), vCredPres: '0.00', vCredPresCondSus: '0.00' } : undefined,
      gCBS: comRtc ? { vDif: '0.00', vDevTrib: '0.00', vCBS: reais(t.vCBS), vCredPres: '0.00', vCredPresCondSus: '0.00' } : undefined,
    },
  };

  const parcelas = c.parcelas.lista;
  const cobr = parcelas.length ? { fat: { nFat: ctx.numero, vOrig: reais(t.vNF), vDesc: '0.00', vLiq: reais(t.vNF) }, dup: parcelas.map((p, n) => ({ nDup: String(n + 1).padStart(3, '0'), dVenc: p.vencimento, vDup: reais(p.vValor) })) } : undefined;
  const detPag = op.semPagamento ? [{ tPag: '90', vPag: '0.00' }] : c.pag.lista.map((p) => ({
    indPag: parcelas.length ? '1' : '0', tPag: p.forma, xPag: p.forma === '99' ? limpo(p.descricao, 60) : '', vPag: reais(p.vValor), card: ['03', '04', '17'].includes(p.forma) ? { tpIntegra: '2' } : undefined,
  }));

  const info = [r.informacoes, ctx.config.informacoes, ...frases(crt, t, ctx.config)].filter(Boolean).map((x) => limpo(x, 3000)).join(' - ');
  const rt = ctx.respTec;
  const respTec = rt && /^\w{14}$/.test(rt.cnpj) && rt.contato && rt.email && /^\d{6,14}$/.test(rt.fone) ? { CNPJ: rt.cnpj, xContato: limpo(rt.contato, 60), email: limpo(rt.email, 60), fone: rt.fone } : undefined;

  return `<NFe xmlns="${NS}"><infNFe Id="NFe${chave}" versao="4.00">${xml({ ide, emit, dest, autXML })}${c.itens.map((i, n) => detalhe(i, n, crt)).join('')}`
    + `${xml({ total, transp: transporte(r.transporte), cobr, pag: { detPag }, infAdic: info ? { infCpl: limpo(info, 5000) } : undefined, compra: r.pedido ? { xPed: limpo(r.pedido, 60) } : undefined, infRespTec: respTec })}</infNFe></NFe>`;
}
