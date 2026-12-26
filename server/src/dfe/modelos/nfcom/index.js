// NFCom (modelo 62): internet e telefonia. Faturamento normal, um assinante por nota.
import { gzipSync } from 'node:zlib';
import { esc, lerResposta, textoDe, inteiroDe } from '../../transporte.js';
import { lerDocumento } from '../../../util/documentos.js';
import { dataNaUf, normalizar, normalizarConfig, normalizarProduto, validar, validarConfig, validarProduto } from './dados.js';
import { calcular } from './calculo.js';
import { brl, ibsCbs, linhas } from '../../previa.js';
import { NS, montar, urlDe, reais } from './xml.js';
import { regras, vigente } from './tabelas.js';
import { pdf } from './danfe.js';

const SERVICOS = { autorizacao: 'NFComRecepcao', consulta: 'NFComConsulta', evento: 'NFComRecepcaoEvento', status: 'NFComStatusServico' };
const METODOS = { NFComRecepcao: 'nfcomRecepcao', NFComConsulta: 'nfcomConsultaNF', NFComRecepcaoEvento: 'nfcomRecepcaoEvento' };
const DECLARACAO = '<?xml version="1.0" encoding="UTF-8"?>';

function pedido(servico, dados) {
  const nome = SERVICOS[servico];
  const wsdl = `${NS}/wsdl/${nome}`;
  return { servico, acao: `${wsdl}/${METODOS[nome]}`, corpo: `<nfcomDadosMsg xmlns="${wsdl}">${dados}</nfcomDadosMsg>` };
}

// Trecho ORIGINAL da resposta (sem o prefixo), para guardar junto da nota.
function cortar(texto, nome) {
  const m = texto.match(new RegExp(`<((?:[\\w-]+:)?)${nome}[\\s>][\\s\\S]*?</(?:[\\w-]+:)?${nome}>`));
  if (!m) return null;
  return m[1] ? m[0].replace(new RegExp(`<(/?)${m[1]}`, 'g'), '<$1') : m[0];
}

// Resposta da autorização e da consulta: o mesmo formato, muda a raiz.
function lerProtocolado(texto, raiz) {
  const ret = lerResposta(texto, raiz);
  const cStat = inteiroDe(ret?.cStat);
  if (cStat === null) return null;
  const inf = ret.protNFCom?.infProt;
  return { cStat, motivo: textoDe(ret.xMotivo), protocolo: inf ? { cStat: inteiroDe(inf.cStat), motivo: textoDe(inf.xMotivo), numero: textoDe(inf.nProt), em: textoDe(inf.dhRecbto), chave: textoDe(inf.chNFCom), xml: cortar(texto, 'protNFCom') } : null };
}

const EXPLICACOES = {
  203: 'A empresa ainda não está credenciada para emitir NFCom nesta SEFAZ. Peça o credenciamento de NFCom (em homologação e em produção).',
  207: 'Confira o CNPJ da empresa.',
  209: 'Confira a inscrição estadual da empresa na configuração.',
  213: 'O certificado precisa ser do mesmo CNPJ (mesma raiz) da empresa.',
  215: 'Algum campo está fora do formato. Se o texto não disser qual, chame o suporte.',
  228: 'A data de emissão ficou antiga. Emita de novo.',
  230: 'A inscrição estadual não está no cadastro da SEFAZ. Confira o número.',
  231: 'A inscrição estadual não é deste CNPJ.',
  232: 'Informe a inscrição estadual do cliente.',
  252: 'Confira o ambiente (testes ou produção) na configuração.',
  276: 'A classificação (cClass) do item não é aceita. Escolha outra.',
  405: 'A cidade não combina com o estado. Escolha a cidade na lista.',
  426: 'O cliente marcado como contribuinte precisa da inscrição estadual.',
  427: 'Confira a inscrição estadual do cliente.',
  433: 'O CFOP não é aceito. Confira o estado e a atividade do cliente.',
  444: 'Confira a alíquota e a base do ICMS do item.',
  464: 'Endereço de consulta do QR Code recusado: chame o suporte.',
  539: 'Este número já foi usado. Informe o próximo número na configuração.',
  678: 'A SEFAZ bloqueou por excesso de pedidos repetidos. Espere uma hora antes de tentar de novo.',
  220: 'O prazo de cancelamento terminou (120 horas depois do fim do mês da autorização). Fale com o contador.',
  222: 'O protocolo não confere com o da SEFAZ.',
  525: 'Há uma nota de ajuste ligada a esta: cancele o ajuste primeiro.',
};

export default {
  codigo: '62', nome: 'NFCom', nomeLongo: 'Nota Fiscal Fatura de Serviços de Comunicação Eletrônica', elemento: 'infNFCom',
  configPadrao: () => ({ pisCst: '', pisAliquota: '', cofinsCst: '', cofinsAliquota: '', baseSemIcms: '', fust: '', funttel: '' }),
  normalizarConfig, validarConfig, normalizarProduto, validarProduto, normalizar, validar,

  avisos(ctx) {
    const lista = [];
    const r = ctx.rascunho;
    if (r.itens.some((i) => !i.telecom)) lista.push('Itens que não são de telecomunicação (locação, serviços de valor adicionado) entram só para compor a fatura. O documento fiscal próprio deles (NFS-e, por exemplo) continua necessário.');
    if (ctx.emitente.crt === '3' && !vigente(regras.pisCofins, ctx.em.toISOString().slice(0, 10))) lista.push('A partir de março de 2027 a nota sai sem PIS e Cofins (substituídos pela CBS). Confirme as alíquotas de IBS e CBS com o contador.');
    if (r.fatura.vencimento && r.fatura.vencimento < ctx.em.toISOString().slice(0, 10)) lista.push('O vencimento já passou. Confira se é isso mesmo.');
    return lista;
  },

  previa(ctx) {
    const c = calcular({ ...ctx, data: dataNaUf(ctx) }); const t = c.total; const simples = ctx.emitente.crt === '1';
    const telecom = c.itens.filter((i) => i.telecom);
    return linhas(['CFOP', telecom[0]?.cfop], ['Itens com ICMS', `${telecom.length} de ${c.itens.length}`],
      ['ICMS', !telecom.length ? 'Nenhum item paga ICMS' : simples ? 'Simples Nacional: recolhido no DAS' : `${brl(t.vICMS)} sobre ${brl(t.vBC)}${t.vFCP ? `, mais FCP ${brl(t.vFCP)}` : ''}`],
      t.vPIS || t.vCOFINS ? ['PIS e Cofins', `${brl(t.vPIS)} e ${brl(t.vCOFINS)}`] : null, t.vFUST || t.vFUNTTEL ? ['FUST e FUNTTEL', `${brl(t.vFUST)} e ${brl(t.vFUNTTEL)}`] : null,
      ...(c.temIbsCbs ? ibsCbs({ ...t, vBC: t.vBCIBS }, c.vTotDFe !== t.vNF) : []));
  },
  resumo(r) {
    // O total não depende de tributo: preço × quantidade − desconto (deduções diminuem).
    const num = (v) => (/^\d+(\.\d+)?$/.test(v) && v.length <= 14 ? v : '0');
    const itens = r.itens.map((i) => ({ ...i, preco: num(i.preco), quantidade: num(i.quantidade), desconto: num(i.desconto), telecom: false }));
    const c = calcular({ rascunho: { ...r, itens }, emitente: { crt: '1' }, config: {}, data: '2026-01-01', uf: '' });
    const doc = lerDocumento(r.destinatario.documento);
    return { valor: reais(Math.max(0, c.total.vNF)), destinatario: r.destinatario.nome || doc ? { nome: r.destinatario.nome, documento: doc?.numero ?? '' } : null };
  },

  tamanhoDoCodigo: 7,
  finalDaChave: (codigo) => `0${codigo}`, // 0 = site único do autorizador
  montar,
  xsd: { pasta: 'nfcom', raiz: 'nfcom_v1.00.xsd' },
  endereco: (uf, ambiente, servico) => (uf ? urlDe(uf, ambiente, SERVICOS[servico]) : null),

  // Só a recepção vai compactada (GZip + Base64); os demais vão com o XML puro.
  pedidoAutorizacao: (xml) => pedido('autorizacao', gzipSync(Buffer.from(xml, 'utf8')).toString('base64')),
  pedidoConsulta: (chave, ctx) => pedido('consulta', `<consSitNFCom xmlns="${NS}" versao="1.00"><tpAmb>${ctx.ambiente === 'producao' ? 1 : 2}</tpAmb><xServ>CONSULTAR</xServ><chNFCom>${chave}</chNFCom></consSitNFCom>`),
  pedidoCancelamento({ chave, protocolo, justificativa }, ctx, assinar) {
    const xml = `<eventoNFCom xmlns="${NS}" versao="1.00"><infEvento Id="ID110111${chave}001"><cOrgao>${chave.slice(0, 2)}</cOrgao><tpAmb>${ctx.ambiente === 'producao' ? 1 : 2}</tpAmb>`
      + `<CNPJ>${chave.slice(6, 20)}</CNPJ><chNFCom>${chave}</chNFCom><dhEvento>${ctx.emissao}</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><detEvento versaoEvento="1.00">`
      + `<evCancNFCom><descEvento>Cancelamento</descEvento><nProt>${protocolo}</nProt><xJust>${esc(justificativa)}</xJust></evCancNFCom></detEvento></infEvento></eventoNFCom>`;
    const xmlEvento = assinar(xml, 'infEvento');
    return { ...pedido('evento', xmlEvento), xmlEvento };
  },

  lerAutorizacao: (texto) => lerProtocolado(texto, 'retNFCom'),
  lerConsulta: (texto) => lerProtocolado(texto, 'retConsSitNFCom'),
  lerEvento(texto) {
    // Recusa de todo o pedido pode vir sem o infEvento, só com o código na raiz.
    const ret = lerResposta(texto, 'retEventoNFCom');
    const inf = ret?.infEvento ?? ret;
    const cStat = inteiroDe(inf?.cStat);
    if (cStat === null) return null;
    return { cStat, motivo: textoDe(inf.xMotivo), protocolo: textoDe(inf.nProt), em: textoDe(inf.dhRegEvento), xml: cortar(texto, 'retEventoNFCom') };
  },

  juntar: (xmlAssinado, protocoloXml) => `${DECLARACAO}<nfcomProc xmlns="${NS}" versao="1.00">${xmlAssinado.replace(/^<\?xml[^>]*\?>/, '')}${protocoloXml}</nfcomProc>`,
  juntarEvento: (xmlEvento, retorno) => `${DECLARACAO}<procEventoNFCom xmlns="${NS}" versao="1.00">${xmlEvento}${retorno ?? ''}</procEventoNFCom>`,
  pdf,

  // O autorizador aceita até 120 h da data de emissão; a folga cobre relógio e fuso.
  prazoReenvioMs: 110 * 3600_000,
  explicar: (cStat) => EXPLICACOES[cStat] ?? null,
  // Até 120 h depois do último dia do mês da autorização (horário de Brasília).
  limiteCancelamento(autorizadoEm) {
    const t = Date.parse(autorizadoEm);
    if (Number.isNaN(t)) return null;
    const local = new Date(t - 3 * 3600_000);
    return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1, 3) + 120 * 3600_000 - 1000);
  },
};
