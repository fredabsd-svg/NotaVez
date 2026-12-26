// XML da NFC-e 4.00 (modelo 65) na ordem do esquema oficial (xsd/nfce). Sem espaços nem tag vazia.
import { readFileSync } from 'node:fs';
import { esc } from '../../transporte.js';
import { lerDocumento } from '../../../util/documentos.js';
import { semTipografia } from '../../../util/texto.js';
import { municipio } from '../../../fiscal/tabelas.js';
import { calcular, reais, inteiro, centavos, simples, COM_CARTAO } from './calculo.js';

export const NS = 'http://www.portalfiscal.inf.br/nfe';
export const HOMOLOGACAO_ITEM = 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
export const HOMOLOGACAO_NOME = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
export const enderecos = JSON.parse(readFileSync(new URL('./enderecos.json', import.meta.url), 'utf8')).ufs;
const ambienteDe = (uf, ambiente) => enderecos[uf]?.[ambiente === 'producao' ? 'producao' : 'homologacao'] ?? null;
export const urlDe = (uf, ambiente, servico) => ambienteDe(uf, ambiente)?.[servico] ?? null;

// Objeto → XML: a ordem das chaves é a ordem do esquema; vazio some; lista repete a tag.
export function xml(o) {
  return Object.entries(o).map(([k, v]) => {
    if (v === undefined || v === null || v === '' || k === '$') return '';
    if (Array.isArray(v)) return v.map((i) => xml({ [k]: i })).join('');
    if (typeof v !== 'object') return `<${k}>${esc(v)}</${k}>`;
    const attrs = Object.entries(v.$ || {}).map(([a, x]) => ` ${a}="${esc(x)}"`).join('');
    return `<${k}${attrs}>${xml(v)}</${k}>`;
  }).join('');
}
export const limpo = (v, n) => semTipografia(v).replace(/\s+/g, ' ').trim().slice(0, n).trim();
// Alíquota e quantidade com quatro casas.
export const pct = (p) => { const n = inteiro(p, 4); return `${Math.floor(n / 10_000)}.${String(n % 10_000).padStart(4, '0')}`; };
const quantidade = pct;

export function endereco(e, fone) {
  const m = municipio(e.municipioIbge);
  return { xLgr: limpo(e.logradouro, 60), nro: limpo(e.numero, 60) || 'S/N', xCpl: limpo(e.complemento, 60), xBairro: limpo(e.bairro, 60), cMun: e.municipioIbge, xMun: limpo(m.nome, 60), UF: m.uf, CEP: e.cep,
    cPais: '1058', xPais: 'BRASIL', fone: /^\d{6,14}$/.test(fone || '') ? fone : '' };
}

function icms(crt, i) {
  const orig = i.origem || (crt === '4' ? '0' : '');
  if (simples(crt)) return i.csosn === '500' ? { ICMSSN500: { orig, CSOSN: '500' } } : { ICMSSN102: { orig, CSOSN: i.csosn } };
  if (i.cst === '00') return { ICMS00: { orig, CST: '00', modBC: '3', vBC: reais(i.icms.vBC), pICMS: pct(i.aliquota), vICMS: reais(i.icms.vICMS) } };
  if (i.cst === '20') return { ICMS20: { orig, CST: '20', modBC: '3', pRedBC: pct(i.reducao), vBC: reais(i.icms.vBC), pICMS: pct(i.aliquota), vICMS: reais(i.icms.vICMS) } };
  if (i.cst === '60') return { ICMS60: { orig, CST: '60' } };
  return { ICMS40: { orig, CST: i.cst } };
}
// PIS e Cofins têm o mesmo formato; `sigla` é PIS ou COFINS.
export function contribuicao(sigla, c) {
  if (!c) return undefined;
  if (c.grupo === 'NT') return { [`${sigla}NT`]: { CST: c.cst } };
  return { [`${sigla}${c.grupo}`]: { CST: c.cst, vBC: reais(c.vBC), [`p${sigla}`]: pct(c.p), [`v${sigla}`]: reais(c.v) } };
}
export function ibscbs(b) {
  if (!b) return undefined;
  if (!b.uf) return { CST: b.cst, cClassTrib: b.cClassTrib };
  const parte = (nome, sufixo, t) => ({ [`p${nome}`]: pct(t.p), gRed: b.reducao === null ? undefined : { pRedAliq: pct(b.reducao), pAliqEfet: t.efetiva }, [`v${sufixo}`]: reais(t.v) });
  return { CST: b.cst, cClassTrib: b.cClassTrib, gIBSCBS: {
    vBC: reais(b.vBC), gIBSUF: parte('IBSUF', 'IBSUF', b.uf), gIBSMun: parte('IBSMun', 'IBSMun', b.mun), vIBS: reais(b.uf.v + b.mun.v), gCBS: parte('CBS', 'CBS', b.cbs),
  } };
}

function detalhe(i, n, ctx) {
  const gtin = i.gtin || 'SEM GTIN';
  const nome = ctx.ambiente !== 'producao' && n === 0 ? HOMOLOGACAO_ITEM : limpo(i.descricao, 120);
  const unitario = `${reais(centavos(i.preco))}00000000`;
  const prod = {
    cProd: limpo(i.codigo, 60) || `ITEM${n + 1}`, cEAN: gtin, xProd: nome, NCM: i.ncm, CEST: i.cest, CFOP: i.cfop, uCom: limpo(i.unidade, 6), qCom: quantidade(i.quantidade), vUnCom: unitario, vProd: reais(i.vProd),
    cEANTrib: gtin, uTrib: limpo(i.unidade, 6), qTrib: quantidade(i.quantidade), vUnTrib: unitario, vFrete: i.vFrete ? reais(i.vFrete) : '', vDesc: i.vDesc ? reais(i.vDesc) : '', indTot: '1',
  };
  const imposto = { ICMS: icms(ctx.emitente.crt, i), PIS: contribuicao('PIS', i.pis), COFINS: contribuicao('COFINS', i.cofins), IBSCBS: ibscbs(i.ibscbs) };
  return xml({ det: { $: { nItem: n + 1 }, prod, imposto } });
}

function pagamento(p) {
  const cartao = COM_CARTAO.has(p.forma) ? { tpIntegra: '2', tBand: p.bandeira, cAut: limpo(p.autorizacao, 128) } : undefined;
  return { tPag: p.forma, xPag: p.forma === '99' ? limpo(p.descricao, 60) : '', vPag: reais(p.vPag), card: cartao };
}

export function montar(ctx) {
  const { rascunho: r, emitente: e, prestador, chave, ambiente, uf } = ctx;
  const c = calcular({ rascunho: r, emitente: e, config: ctx.config, data: ctx.emissao.slice(0, 10) });
  const t = c.total;
  const tpAmb = ambiente === 'producao' ? '1' : '2';
  const d = r.destinatario; const doc = lerDocumento(d.documento);
  const comEndereco = !!d.endereco.municipioIbge && !!d.endereco.logradouro;

  const ide = {
    cUF: ctx.cUF, cNF: ctx.codigo, natOp: 'VENDA DE MERCADORIA', mod: '65', serie: ctx.serie, nNF: ctx.numero, dhEmi: ctx.emissao, tpNF: '1', idDest: '1', cMunFG: e.endereco.municipioIbge,
    tpImp: '4', tpEmis: '1', cDV: chave.slice(-1), tpAmb, finNFe: '1', indFinal: '1', indPres: r.entrega ? '4' : '1', indIntermed: r.entrega ? '0' : '', procEmi: '0', verProc: limpo(ctx.versaoApp, 20) || '1',
  };
  const emit = { CNPJ: prestador.documento, xNome: limpo(e.nome, 60), xFant: limpo(e.fantasia, 60), enderEmit: endereco(e.endereco, e.fone), IE: e.ie, CRT: e.crt };
  const dest = doc ? {
    [doc.tipo]: doc.numero, xNome: ambiente !== 'producao' ? HOMOLOGACAO_NOME : limpo(d.nome, 60), enderDest: comEndereco ? endereco(d.endereco, d.fone) : undefined, indIEDest: '9', email: d.email,
  } : undefined;

  const comRtc = t.rtc && c.itens.some((i) => i.ibscbs?.uf);
  const total = {
    ICMSTot: {
      vBC: reais(t.vBC), vICMS: reais(t.vICMS), vICMSDeson: '0.00', vFCP: '0.00', vBCST: '0.00', vST: '0.00', vFCPST: '0.00', vFCPSTRet: '0.00', vProd: reais(t.vProd), vFrete: reais(t.vFrete), vSeg: '0.00',
      vDesc: reais(t.vDesc), vII: '0.00', vIPI: '0.00', vIPIDevol: '0.00', vPIS: reais(t.vPIS), vCOFINS: reais(t.vCOFINS), vOutro: '0.00', vNF: reais(t.vNF),
    },
    IBSCBSTot: !t.rtc ? undefined : {
      vBCIBSCBS: reais(t.bcRtc),
      gIBS: comRtc ? { gIBSUF: { vDif: '0.00', vDevTrib: '0.00', vIBSUF: reais(t.vIBSUF) }, gIBSMun: { vDif: '0.00', vDevTrib: '0.00', vIBSMun: reais(t.vIBSMun) }, vIBS: reais(t.vIBSUF + t.vIBSMun), vCredPres: '0.00', vCredPresCondSus: '0.00' } : undefined,
      gCBS: comRtc ? { vDif: '0.00', vDevTrib: '0.00', vCBS: reais(t.vCBS), vCredPres: '0.00', vCredPresCondSus: '0.00' } : undefined,
    },
  };

  // Entrega: a SEFAZ exige o transportador. Quando a própria empresa entrega, ele é o emitente.
  const entregador = r.entregador.proprio ? { tipo: 'CNPJ', numero: prestador.documento, nome: e.nome } : { ...lerDocumento(r.entregador.documento), nome: r.entregador.nome };
  const transp = r.entrega ? { modFrete: r.entregador.proprio ? '3' : '0', transporta: { [entregador.tipo]: entregador.numero, xNome: limpo(entregador.nome, 60) } } : { modFrete: '9' };

  const info = [r.informacoes, ctx.config.informacoes].filter(Boolean).join(' - ');
  const rt = ctx.respTec;
  const respTec = rt && /^\w{14}$/.test(rt.cnpj) && rt.contato && rt.email && /^\d{6,14}$/.test(rt.fone) ? { CNPJ: rt.cnpj, xContato: limpo(rt.contato, 60), email: limpo(rt.email, 60), fone: rt.fone } : undefined;

  const corpo = xml({ ide, emit, dest }) + c.itens.map((i, n) => detalhe(i, n, ctx)).join('')
    + xml({ total, transp, pag: { detPag: c.pag.lista.map(pagamento), vTroco: c.pag.troco > 0 ? reais(c.pag.troco) : '' }, infAdic: info ? { infCpl: limpo(info, 5000) } : undefined, infRespTec: respTec });

  // QR Code versão 3, emissão normal: chave, versão e ambiente (sem CSC).
  const qr = `${urlDe(uf, ambiente, 'qrcode')}?p=${chave}|3|${tpAmb}`;
  return `<NFe xmlns="${NS}"><infNFe Id="NFe${chave}" versao="4.00">${corpo}</infNFe>${xml({ infNFeSupl: { qrCode: qr, urlChave: urlDe(uf, ambiente, 'urlChave') } })}</NFe>`;
}
