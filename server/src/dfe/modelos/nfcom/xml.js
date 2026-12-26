// XML da NFCom 1.00 (modelo 62) na ordem do esquema oficial (xsd/nfcom). Sem espaços nem tag vazia.
import { esc } from '../../transporte.js';
import { semTipografia } from '../../../util/texto.js';
import { lerDocumento } from '../../../util/documentos.js';
import { municipio } from '../../../fiscal/tabelas.js';
import { calcular } from './calculo.js';
import { enderecos } from './tabelas.js';

export const NS = 'http://www.portalfiscal.inf.br/nfcom'; // minúsculo, como no esquema
export const reais = (c) => (c / 100).toFixed(2);
// Percentual com duas a quatro casas, como o leiaute pede.
const pct = (p) => { const [i, f = ''] = String(p || '0').split('.'); return `${Number(i)}.${f.padEnd(2, '0').slice(0, 4)}`; };
const limpo = (v, n) => semTipografia(v).replace(/\s+/g, ' ').trim().slice(0, n).trim();

// Objeto → XML: a ordem das chaves é a ordem do esquema; vazio some; lista repete a tag.
export function xml(o) {
  return Object.entries(o).map(([k, v]) => {
    if (v === undefined || v === null || v === '' || k === '$') return '';
    if (Array.isArray(v)) return v.map((i) => xml({ [k]: i })).join('');
    if (typeof v !== 'object') return `<${k}>${esc(v)}</${k}>`;
    const attrs = Object.entries(v.$ || {}).map(([a, x]) => ` ${a}="${esc(x).replace(/"/g, '&quot;')}"`).join('');
    return `<${k}${attrs}>${xml(v)}</${k}>`;
  }).join('');
}

export function autorizadorDe(uf) { return enderecos.autorizadorPorUF[uf] ?? enderecos.demais; }
export const urlDe = (uf, ambiente, servico) => enderecos.autorizadores[autorizadorDe(uf)]?.[ambiente === 'producao' ? 'producao' : 'homologacao']?.[servico] ?? null;

function endereco(e, { fone, email } = {}) {
  const m = municipio(e.municipioIbge);
  return { xLgr: limpo(e.logradouro, 60), nro: limpo(e.numero, 60) || 'S/N', xCpl: limpo(e.complemento, 60), xBairro: limpo(e.bairro, 60), cMun: e.municipioIbge, xMun: limpo(m.nome, 60), CEP: e.cep, UF: m.uf,
    fone: /^\d{7,12}$/.test(fone || '') ? fone : '', email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email || '') && email.length <= 60 ? email : '' };
}

function imposto(x) {
  if (!x.icmsCalc) return { indSemCST: 1 };
  const t = x.icmsCalc;
  const fcp = t.pFCP ? { pFCP: pct(t.pFCP), vFCP: reais(t.vFCP) } : {};
  const deson = t.cBenef ? { vICMSDeson: reais(t.vDeson), cBenef: t.cBenef } : {};
  const base = t.grupo === 'ICMSSN' ? null : { vBC: reais(t.vBC), pICMS: pct(t.pICMS), vICMS: reais(t.vICMS) };
  const grupo = {
    ICMSSN: () => ({ CST: '90', indSN: 1 }),
    ICMS00: () => ({ CST: '00', ...base, ...fcp }),
    ICMS20: () => ({ CST: '20', pRedBC: pct(t.pRedBC), ...base, ...deson, ...fcp }),
    ICMS40: () => ({ CST: t.cst, ...deson }),
    ICMS51: () => ({ CST: '51', ...deson }),
    ICMS90: () => ({ CST: '90', ...(t.vBC ? base : {}), ...deson, ...fcp }),
  }[t.grupo]();
  const b = x.ibscbs;
  return {
    [t.grupo]: grupo,
    PIS: x.pis && { CST: x.pis.cst, vBC: reais(x.pis.vBC), pPIS: pct(x.pis.p), vPIS: reais(x.pis.v) },
    COFINS: x.cofins && { CST: x.cofins.cst, vBC: reais(x.cofins.vBC), pCOFINS: pct(x.cofins.p), vCOFINS: reais(x.cofins.v) },
    FUST: x.fust && { vBC: reais(x.fust.vBC), pFUST: pct(x.fust.p), vFUST: reais(x.fust.v) },
    FUNTTEL: x.funttel && { vBC: reais(x.funttel.vBC), pFUNTTEL: pct(x.funttel.p), vFUNTTEL: reais(x.funttel.v) },
    IBSCBS: b && { CST: '000', cClassTrib: '000001', gIBSCBS: {
      vBC: reais(b.vBC),
      gIBSUF: { pIBSUF: b.pIBSUF, vIBSUF: reais(b.vIBSUF) },
      gIBSMun: { pIBSMun: b.pIBSMun, vIBSMun: reais(b.vIBSMun) },
      vIBS: reais(b.vIBSUF + b.vIBSMun),
      gCBS: { pCBS: b.pCBS, vCBS: reais(b.vCBS) },
    } },
  };
}

export const urlQrCode = (uf, ambiente, chave) => `${urlDe(uf, ambiente, 'QRCode')}?chNFCom=${chave}&tpAmb=${ambiente === 'producao' ? 1 : 2}`;

export function montar(ctx) {
  const { rascunho: r, emitente: e, prestador, chave, ambiente } = ctx;
  const c = calcular(ctx);
  const d = r.destinatario; const doc = lerDocumento(d.documento); const a = r.assinante; const f = r.fatura;
  const t = c.total;
  const info = [f.semBoleto && `Fatura sem boleto. Forma de pagamento: ${f.formaQuitacao}.`, r.informacoes].filter(Boolean).map((x) => limpo(x, 3000));
  const corpo = {
    ide: {
      cUF: ctx.cUF, tpAmb: ambiente === 'producao' ? 1 : 2, mod: 62, serie: ctx.serie, nNF: ctx.numero, cNF: ctx.codigo, cDV: chave.slice(-1), dhEmi: ctx.emissao, tpEmis: 1, nSiteAutoriz: 0,
      cMunFG: d.endereco.municipioIbge, finNFCom: 0, tpFat: 0, verProc: limpo(ctx.versaoApp, 20) || '1',
    },
    emit: { CNPJ: prestador.documento, IE: e.ie, CRT: e.crt, xNome: limpo(e.nome, 60), xFant: limpo(e.fantasia, 60), enderEmit: endereco(e.endereco, { fone: e.fone, email: e.email }) },
    dest: {
      xNome: limpo(d.nome, 60), [doc.tipo]: doc.numero, indIEDest: d.indIEDest, IE: d.indIEDest === '1' ? d.ie : d.indIEDest === '2' ? 'ISENTO' : '',
      enderDest: endereco(d.endereco, { fone: d.fone, email: d.email }),
    },
    assinante: {
      iCodAssinante: limpo(a.codigo, 30), tpAssinante: a.tipo, tpServUtil: a.tipoServico, nContrato: limpo(a.contrato, 20), dContratoIni: a.contratoInicio, dContratoFim: a.contratoFim,
      // O telefone do contrato tem de ser da UF que autoriza (rejeição 535).
      NroTermPrinc: a.terminal, cUFPrinc: a.terminal ? ctx.cUF : '',
    },
    det: c.itens.map((x, n) => ({
      $: { nItem: n + 1 },
      prod: { cProd: limpo(x.codigo, 60), xProd: limpo(x.descricao, 120), cClass: x.cClass, CFOP: x.cfop, uMed: x.unidade, qFaturada: x.quantidade.includes('.') ? Number(x.quantidade).toFixed(4) : x.quantidade,
        vItem: reais(x.vItem), vDesc: x.vDesc ? reais(x.vDesc) : '', vProd: reais(x.vProd) },
      imposto: imposto(x),
    })),
    total: {
      vProd: reais(t.vProd),
      ICMSTot: { vBC: reais(t.vBC), vICMS: reais(t.vICMS), vICMSDeson: reais(t.vDeson), vFCP: reais(t.vFCP) },
      vCOFINS: reais(t.vCOFINS), vPIS: reais(t.vPIS), vFUNTTEL: reais(t.vFUNTTEL), vFUST: reais(t.vFUST),
      vRetTribTot: { vRetPIS: '0.00', vRetCofins: '0.00', vRetCSLL: '0.00', vIRRF: '0.00' },
      vDesc: reais(t.vDesc), vOutro: '0.00', vNF: reais(t.vNF),
      IBSCBSTot: c.temIbsCbs ? {
        vBCIBSCBS: reais(t.vBCIBS),
        gIBS: { gIBSUF: { vDif: '0.00', vDevTrib: '0.00', vIBSUF: reais(t.vIBSUF) }, gIBSMun: { vDif: '0.00', vDevTrib: '0.00', vIBSMun: reais(t.vIBSMun) }, vIBS: reais(t.vIBSUF + t.vIBSMun) },
        gCBS: { vDif: '0.00', vDevTrib: '0.00', vCBS: reais(t.vCBS) },
      } : null,
      vTotDFe: c.vTotDFe === null ? '' : reais(c.vTotDFe),
    },
    gFat: {
      CompetFat: f.competencia.replace('-', ''), dVencFat: f.vencimento, dPerUsoIni: f.periodoInicio, dPerUsoFim: f.periodoFim,
      // Sem boleto o campo continua obrigatório no leiaute: vai zerado e a forma de pagamento nas observações.
      codBarras: f.semBoleto ? '0'.repeat(47) : f.linhaDigitavel,
      gPIX: f.pix ? { urlQRCodePIX: f.pix } : null,
    },
    infAdic: info.length ? { infCpl: info } : null,
    gRespTec: ctx.respTec?.contato && ctx.respTec.email && /^\d{7,12}$/.test(ctx.respTec.fone) ? { CNPJ: ctx.respTec.cnpj, xContato: limpo(ctx.respTec.contato, 60), email: ctx.respTec.email, fone: ctx.respTec.fone } : null,
  };
  return `<NFCom xmlns="${NS}"><infNFCom Id="NFCom${chave}" versao="1.00">${xml(corpo)}</infNFCom>`
    + `<infNFComSupl><qrCodNFCom>${esc(urlQrCode(ctx.uf, ambiente, chave))}</qrCodNFCom></infNFComSupl></NFCom>`;
}
