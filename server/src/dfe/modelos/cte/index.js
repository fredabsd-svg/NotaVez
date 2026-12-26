// CT-e (modelo 57, leiaute 4.00): transporte rodoviário de carga, CT-e normal, serviço normal, emissão normal.
// Endereços dos serviços em enderecos.json; alíquotas de IBS/CBS por vigência em ibscbs.json.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { lerResposta, textoDe, inteiroDe } from '../../transporte.js';
import { brl, ibsCbs, linhas, pct } from '../../previa.js';
import { avisos, calcular, normalizar, normalizarConfig, resumo, validar, validarConfig } from './dados.js';
import { montar, xml, NS } from './xml.js';
import { gerarDacte } from './dacte.js';

const enderecos = JSON.parse(readFileSync(new URL('./enderecos.json', import.meta.url), 'utf8'));
const enderecoDe = (uf, ambiente, servico) => enderecos.autorizadoras[enderecos.ufs[uf]]?.[ambiente === 'producao' ? 'producao' : 'homologacao']?.[servico] ?? null;

const WSDL = 'http://www.portalfiscal.inf.br/cte/wsdl/';
const pedido = (servico, web, metodo, dados) => ({ servico, acao: `${WSDL}${web}/${metodo}`, corpo: `<cteDadosMsg xmlns="${WSDL}${web}">${dados}</cteDadosMsg>` });

// Elemento da resposta, cortado do texto original (é ele que entra no XML guardado), sem o prefixo que o servidor usar.
function trecho(texto, nome) {
  const t = texto.match(new RegExp(`<((?:[\\w.-]+:)?)${nome}[\\s>][\\s\\S]*?</\\1${nome}>`));
  if (!t) return null;
  return t[1] ? t[0].replace(new RegExp(`(</?)${t[1]}`, 'g'), '$1') : t[0];
}
function protocoloDe(resposta, texto) {
  const inf = resposta.protCTe?.infProt;
  if (!inf) return null;
  return { cStat: inteiroDe(inf.cStat), motivo: textoDe(inf.xMotivo), numero: textoDe(inf.nProt), em: textoDe(inf.dhRecbto), chave: textoDe(inf.chCTe), xml: trecho(texto, 'protCTe') };
}
function lerRetorno(texto, raiz) {
  const r = lerResposta(texto, raiz);
  const cStat = inteiroDe(r?.cStat);
  return cStat === null ? null : { cStat, motivo: textoDe(r.xMotivo), protocolo: protocoloDe(r, texto) };
}

const AJUDA = {
  203: 'A empresa ainda não está credenciada para emitir CT-e neste estado (homologação e produção são separadas). Peça o credenciamento na SEFAZ.',
  209: 'Confira a inscrição estadual da empresa na configuração.',
  213: 'O certificado enviado é de outra empresa: use o A1 do mesmo CNPJ.',
  228: 'A data da nota ficou antiga. Emita de novo.',
  230: 'A SEFAZ não encontrou a inscrição estadual da empresa. Confira na configuração.',
  231: 'A inscrição estadual informada não é deste CNPJ. Confira na configuração.',
  232: 'O destinatário tem inscrição estadual: informe-a nos dados dele.',
  481: 'Informe a inscrição estadual de quem paga o frete.',
  519: 'Confira as cidades de início e fim do frete.',
  585: 'A inscrição da empresa não está autorizada para CT-e rodoviário. Fale com a SEFAZ ou com o contador.',
  617: 'Neste estado, deixe em branco a inscrição de quem paga o frete em vez de escrever ISENTO.',
  661: 'Uma das NF-e não existe na SEFAZ: confira as chaves.',
  675: 'Confira a alíquota do ICMS.',
  678: 'A SEFAZ bloqueou por excesso de tentativas. Espere uma hora e corrija antes de enviar de novo.',
  716: 'O remetente tem inscrição estadual: informe-a nos dados dele.',
  719: 'Quem paga o frete tem inscrição estadual: informe-a.',
  746: 'Quando outra transportadora paga o frete, o caso costuma ser subcontratação ou redespacho, que o app ainda não emite.',
  219: 'A carga já teve circulação registrada: não dá mais para cancelar. Fale com o contador.',
  220: 'Passaram-se os 7 dias para cancelar. Fale com o contador.',
  528: 'Cancele primeiro o MDF-e que usa este CT-e; depois cancele o CT-e.',
  862: 'Há comprovante de entrega registrado: ele precisa ser cancelado antes.',
};

export default {
  codigo: '57',
  nome: 'CT-e',
  nomeLongo: 'Conhecimento de Transporte Eletrônico',
  elemento: 'infCte',
  tamanhoDoCodigo: 8,
  prazoReenvioMs: 167 * 3600_000, // a SEFAZ recusa emissão com mais de 168 horas
  xsd: [{ pasta: 'cte', raiz: 'cte_v4.00.xsd' }, { pasta: 'cte', raiz: 'cteModalRodoviario_v4.00.xsd', trecho: 'rodo' }],
  configPadrao: () => normalizarConfig({}),
  normalizarConfig,
  validarConfig,
  normalizar,
  validar,
  avisos,
  resumo,
  previa(ctx) {
    const c = calcular(ctx); const i = c.imp;
    const cidade = (m) => `${m.nome}/${m.uf}`;
    return linhas(['Percurso', c.mIni && c.mFim ? `${cidade(c.mIni)} a ${cidade(c.mFim)}` : null], ['CFOP', c.cfop],
      ['ICMS', i.grupo === 'ICMSSN' ? 'Simples Nacional: recolhido no DAS' : i.grupo === 'ICMS45' ? `Situação ${i.cst}, sem imposto` : `Situação ${i.cst}: ${pct(i.pICMS)} de ${brl(i.vBC)} = ${brl(i.vICMS)}${c.icms.outraUf ? ` (devido a ${c.mIni.uf})` : ''}`],
      c.difal ? ['Diferencial de alíquota (DIFAL)', `${brl(c.difal.vFim)} para ${c.mFim.uf}${c.difal.vFCP ? ` e FCP ${brl(c.difal.vFCP)}` : ''}`] : null,
      ...(c.ibs ? ibsCbs(c.ibs, c.ibs.somaNoTotal) : []));
  },
  finalDaChave: (codigo) => codigo,
  montar: (ctx) => montar(ctx, enderecoDe(ctx.uf, ctx.ambiente, 'qrCode')),
  endereco: enderecoDe,

  pedidoAutorizacao: (documento) => pedido('autorizacao', 'CTeRecepcaoSincV4', 'cteRecepcao', gzipSync(Buffer.from(documento, 'utf8')).toString('base64')),
  pedidoConsulta: (chave, ctx) => pedido('consulta', 'CTeConsultaV4', 'cteConsultaCT',
    `<consSitCTe xmlns="${NS}" versao="4.00">${xml({ tpAmb: ctx.ambiente === 'producao' ? '1' : '2', xServ: 'CONSULTAR', chCTe: chave })}</consSitCTe>`),
  pedidoCancelamento({ chave, protocolo, justificativa }, ctx, assinar) {
    const det = xml({ evCancCTe: { descEvento: 'Cancelamento', nProt: protocolo, xJust: justificativa.replace(/\s+/g, ' ').trim() } });
    const evento = `<eventoCTe xmlns="${NS}" versao="4.00"><infEvento Id="ID110111${chave}001">${xml({
      cOrgao: chave.slice(0, 2), tpAmb: ctx.ambiente === 'producao' ? '1' : '2', CNPJ: chave.slice(6, 20), chCTe: chave, dhEvento: ctx.emissao, tpEvento: '110111', nSeqEvento: '1',
    })}<detEvento versaoEvento="4.00">${det}</detEvento></infEvento></eventoCTe>`;
    const xmlEvento = assinar(evento, 'infEvento');
    return { ...pedido('evento', 'CTeRecepcaoEventoV4', 'cteRecepcaoEvento', xmlEvento), xmlEvento };
  },

  lerAutorizacao: (texto) => lerRetorno(texto, 'retCTe'),
  lerConsulta: (texto) => lerRetorno(texto, 'retConsSitCTe'),
  lerEvento(texto) {
    const r = lerResposta(texto, 'retEventoCTe');
    const inf = r?.infEvento ?? r; // recusa sem o grupo do evento traz o código na raiz
    const cStat = inteiroDe(inf?.cStat);
    if (cStat === null) return null;
    return { cStat, motivo: textoDe(inf.xMotivo), protocolo: textoDe(inf.nProt), em: textoDe(inf.dhRegEvento), xml: trecho(texto, 'retEventoCTe') };
  },
  juntar: (assinado, protocolo) => `<?xml version="1.0" encoding="UTF-8"?><cteProc xmlns="${NS}" versao="4.00">${assinado.replace(/^<\?xml[^>]*\?>/, '')}${protocolo}</cteProc>`,
  juntarEvento: (evento, retorno) => `<?xml version="1.0" encoding="UTF-8"?><procEventoCTe xmlns="${NS}" versao="4.00">${evento.replace(/^<\?xml[^>]*\?>/, '')}${retorno ?? ''}</procEventoCTe>`,
  pdf: gerarDacte,
  explicar: (cStat) => AJUDA[cStat] ?? (cStat === 215 || cStat === 580 ? `Algum dado saiu fora do formato. Se persistir, mande o texto ao suporte.` : null),
  limiteCancelamento: (autorizadoEm) => (autorizadoEm ? new Date(Date.parse(autorizadoEm) + 168 * 3600_000) : null),
};
