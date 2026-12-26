// XML do CT-e 4.00 (rodoviário, normal). A ordem dos elementos é a do esquema oficial.
import { municipio } from '../../../fiscal/tabelas.js';
import { semTipografia } from '../../../util/texto.js';
import { esc } from '../../transporte.js';
import { calcular, reais } from './dados.js';

export const NS = 'http://www.portalfiscal.inf.br/cte';
export const HOMOLOGACAO = 'CTE EMITIDO EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';

// Objeto → XML. Vazio não vira tag (a SEFAZ recusa tag vazia).
export function xml(obj) {
  return Object.entries(obj).map(([tag, v]) => {
    if (v === undefined || v === null || v === '') return '';
    if (Array.isArray(v)) return v.map((x) => xml({ [tag]: x })).join('');
    if (typeof v === 'object') { const dentro = xml(v); return dentro ? `<${tag}>${dentro}</${tag}>` : ''; }
    return `<${tag}>${esc(v)}</${tag}>`;
  }).join('');
}

const limpo = (v, max = 60) => semTipografia(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
function endereco(e) {
  const m = municipio(e.municipioIbge);
  return { xLgr: limpo(e.logradouro), nro: limpo(e.numero) || 'S/N', xCpl: limpo(e.complemento), xBairro: limpo(e.bairro), cMun: e.municipioIbge, xMun: limpo(m?.nome), CEP: e.cep, UF: m?.uf };
}
const documento = (d) => (d.length === 11 ? { CPF: d } : { CNPJ: d });
function pessoa(p, grupoEndereco, teste, { email = true } = {}) {
  if (!p) return undefined;
  return { ...documento(p.documento), IE: p.ie, xNome: teste ? HOMOLOGACAO : p.nome, fone: p.fone, [grupoEndereco]: endereco(p.endereco), ...(email ? { email: p.email } : {}) };
}

function icms({ imp }) {
  if (imp.grupo === 'ICMSSN') return { ICMSSN: { CST: '90', indSN: '1' } };
  const beneficio = imp.cBenef && imp.vICMSDeson ? { vICMSDeson: reais(imp.vICMSDeson), cBenef: imp.cBenef } : {};
  const red = imp.pRedBC && Number(imp.pRedBC) > 0 ? imp.pRedBC : undefined;
  const base = { vBC: reais(imp.vBC), pICMS: imp.pICMS, vICMS: reais(imp.vICMS) };
  switch (imp.grupo) {
    case 'ICMS00': return { ICMS00: { CST: '00', ...base } };
    case 'ICMS20': return { ICMS20: { CST: '20', pRedBC: imp.pRedBC, ...base, ...beneficio } };
    case 'ICMS45': return { ICMS45: { CST: imp.cst, ...beneficio } };
    case 'ICMS60': return { ICMS60: { CST: '60', vBCSTRet: reais(imp.vBC), vICMSSTRet: reais(imp.vICMS), pICMSSTRet: imp.pICMS, ...beneficio } };
    case 'ICMS90': return { ICMS90: { CST: '90', pRedBC: red, ...base, ...beneficio } };
    default: return { ICMSOutraUF: { CST: '90', pRedBCOutraUF: red, vBCOutraUF: reais(imp.vBC), pICMSOutraUF: imp.pICMS, vICMSOutraUF: reais(imp.vICMS), ...beneficio } };
  }
}

function ibscbs({ ibs }) {
  if (!ibs) return undefined;
  return { CST: '000', cClassTrib: '000001', gIBSCBS: {
    vBC: reais(ibs.vBC),
    gIBSUF: { pIBSUF: ibs.pIBSUF, vIBSUF: reais(ibs.vIBSUF) },
    gIBSMun: { pIBSMun: ibs.pIBSMun, vIBSMun: reais(ibs.vIBSMun) },
    vIBS: reais(ibs.vIBS),
    gCBS: { pCBS: ibs.pCBS, vCBS: reais(ibs.vCBS) },
  } };
}

export function montar(ctx, urlQrCode) {
  const { rascunho: r, emitente, config: cfg, prestador, chave, numero, serie, codigo, emissao, ambiente, respTec } = ctx;
  const c = calcular(ctx);
  const teste = ambiente !== 'producao';
  const e = emitente.endereco;
  const cidade = (prefixo, ibge) => { const m = municipio(ibge); return { [`cMun${prefixo}`]: ibge, [`xMun${prefixo}`]: limpo(m.nome), [`UF${prefixo}`]: m.uf }; };
  const obs = [r.observacao, cfg.observacao].map((t) => limpo(t, 1500)).filter(Boolean).join(' | ').slice(0, 2000).trim();
  const dec = r.documentos.declaracao;
  const t = c.tomador;
  const responsavel = respTec?.cnpj && respTec.contato && respTec.email && /^\d{6,14}$/.test(respTec.fone ?? '')
    ? { CNPJ: respTec.cnpj, xContato: limpo(respTec.contato), email: limpo(respTec.email), fone: respTec.fone } : undefined;

  const inf = xml({
    ide: {
      cUF: chave.slice(0, 2), cCT: codigo, CFOP: c.cfop, natOp: 'PRESTACAO DE SERVICO DE TRANSPORTE', mod: '57', serie: String(serie), nCT: String(numero),
      dhEmi: emissao, tpImp: '1', tpEmis: '1', cDV: chave.slice(-1), tpAmb: teste ? '2' : '1', tpCTe: '0', procEmi: '0', verProc: limpo(ctx.versaoApp || 'NotaSemStress', 20),
      ...cidade('Env', e.municipioIbge), modal: '01', tpServ: '0', ...cidade('Ini', c.inicio), ...cidade('Fim', c.fim),
      retira: '1', indIEToma: c.indIEToma,
      ...(r.pagador === 'outro'
        ? { toma4: { toma: '4', ...documento(t.documento), IE: t.ie, xNome: t.nome, fone: t.fone, enderToma: endereco(t.endereco), email: t.email } }
        : { toma3: { toma: r.pagador === 'destinatario' ? '3' : '0' } }),
    },
    compl: { xObs: obs },
    emit: {
      CNPJ: prestador.documento, IE: emitente.ie, xNome: limpo(emitente.nome), xFant: limpo(emitente.fantasia).length > 1 ? limpo(emitente.fantasia) : '',
      enderEmit: { ...endereco(e), fone: /^\d{6,14}$/.test(emitente.fone ?? '') ? emitente.fone : '' }, CRT: emitente.crt,
    },
    rem: pessoa(r.remetente, 'enderReme', teste),
    exped: pessoa(r.expedidor, 'enderExped', teste),
    receb: pessoa(r.recebedor, 'enderReceb', teste),
    dest: pessoa(r.destinatario, 'enderDest', teste),
    vPrest: { vTPrest: reais(c.total), vRec: reais(c.total), Comp: [{ nome: 'FRETE PESO', valor: r.frete.valor }, ...r.frete.componentes].map((p) => ({ xNome: limpo(p.nome, 15), vComp: p.valor })) },
    imp: {
      ICMS: icms(c),
      ICMSUFFim: c.difal ? { vBCUFFim: reais(c.difal.vBC), pFCPUFFim: c.difal.pFCP, pICMSUFFim: c.difal.pInterna, pICMSInter: c.difal.pInter,
        vFCPUFFim: reais(c.difal.vFCP), vICMSUFFim: reais(c.difal.vFim), vICMSUFIni: '0.00' } : undefined,
      IBSCBS: ibscbs(c),
      vTotDFe: reais(c.vTotDFe),
    },
    infCTeNorm: {
      infCarga: {
        vCarga: r.carga.valor, proPred: limpo(r.carga.produto), xOutCat: limpo(r.carga.outras, 30),
        infQ: [{ cUnid: '01', tpMed: 'PESO BRUTO', qCarga: r.carga.peso }, ...(r.carga.volumes ? [{ cUnid: '03', tpMed: 'VOLUMES', qCarga: `${r.carga.volumes}.0000` }] : [])],
      },
      infDoc: r.documentos.tipo === 'nfe' ? { infNFe: r.documentos.chaves.map((ch) => ({ chave: ch })) }
        : { infOutros: { tpDoc: '00', descOutros: limpo(dec.descricao, 100), nDoc: limpo(dec.numero, 20), dEmi: dec.data, vDocFisc: dec.valor } },
      infModal: '__MODAL__',
    },
    infRespTec: responsavel,
  }).replace('<infModal>__MODAL__</infModal>', `<infModal versaoModal="4.00">${xml({ rodo: { RNTRC: cfg.rntrc } })}</infModal>`);

  const qr = `${urlQrCode}?chCTe=${chave}&tpAmb=${teste ? '2' : '1'}`;
  return `<CTe xmlns="${NS}"><infCte Id="CTe${chave}" versao="4.00">${inf}</infCte><infCTeSupl><qrCodCTe>${esc(qr)}</qrCodCTe></infCTeSupl></CTe>`;
}
