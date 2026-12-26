// NFC-e (modelo 65): venda ao consumidor, presencial ou com entrega, em emissão normal.
import { lerResposta, textoDe, inteiroDe, esc } from '../../transporte.js';
import { lerDocumento } from '../../../util/documentos.js';
import { normalizar, normalizarConfig, normalizarProduto, validar, validarConfig, validarProduto, avisos } from './dados.js';
import { brl, ibsCbs, linhas } from '../../previa.js';
import { dataHoraNaUf } from '../../chave.js';
import { antesDaVirada, calcular, simples, totais, reais } from './calculo.js';
import { NS, montar, urlDe } from './xml.js';
import { pdf } from './danfe.js';

const SERVICOS = {
  autorizacao: ['NFeAutorizacao4', 'nfeAutorizacaoLote'], consulta: ['NFeConsultaProtocolo4', 'nfeConsultaNF'], evento: ['NFeRecepcaoEvento4', 'nfeRecepcaoEvento'],
};
const DECLARACAO = '<?xml version="1.0" encoding="UTF-8"?>';
export const semDeclaracao = (xml) => xml.replace(/^<\?xml[^>]*\?>/, '');

export function pedido(servico, dados) {
  const [nome, metodo] = SERVICOS[servico];
  const wsdl = `${NS}/wsdl/${nome}`;
  return { servico, acao: `${wsdl}/${metodo}`, corpo: `<nfeDadosMsg xmlns="${wsdl}">${dados}</nfeDadosMsg>` };
}

// Trecho ORIGINAL da resposta (sem o prefixo), para guardar junto da nota.
export function cortar(texto, nome) {
  const m = texto.match(new RegExp(`<((?:[\\w-]+:)?)${nome}[\\s>][\\s\\S]*?</(?:[\\w-]+:)?${nome}>`));
  if (!m) return null;
  return m[1] ? m[0].replace(new RegExp(`<(/?)${m[1]}`, 'g'), '<$1') : m[0];
}

// Autorização e consulta: mesmo formato, muda a raiz. Com alerta (cStat 120), o texto da SEFAZ vai junto do motivo.
export function lerProtocolado(texto, raiz) {
  const ret = lerResposta(texto, raiz);
  const cStat = inteiroDe(ret?.cStat);
  if (cStat === null) return null;
  const inf = ret.protNFe?.infProt;
  let protocolo = null;
  if (inf) {
    const xMsg = textoDe(inf.xMsg);
    protocolo = { cStat: inteiroDe(inf.cStat), motivo: [textoDe(inf.xMotivo), xMsg].filter(Boolean).join(' - '), xMsg, numero: textoDe(inf.nProt), em: textoDe(inf.dhRecbto), chave: textoDe(inf.chNFe), xml: cortar(texto, 'protNFe') };
  }
  return { cStat, motivo: textoDe(ret.xMotivo), protocolo };
}

export const EXPLICACOES = {
  203: 'A empresa ainda não está credenciada para emitir nesta SEFAZ. Peça o credenciamento de NFC-e.',
  209: 'Confira a inscrição estadual da empresa na configuração.',
  213: 'O certificado precisa ser do mesmo CNPJ (mesma raiz) da empresa.',
  215: 'Algum campo está fora do formato. Se o texto não disser qual, chame o suporte.',
  225: 'Algum campo está fora do formato. Se o texto não disser qual, chame o suporte.',
  230: 'A inscrição estadual não está no cadastro da SEFAZ. Confira o número e o credenciamento.',
  252: 'Confira o ambiente (testes ou produção) na configuração.',
  280: 'A SEFAZ não aceitou o certificado digital. Confira se ele está válido e não foi revogado.',
  297: 'A assinatura não conferiu. Chame o suporte.',
  373: 'Nos testes o nome do primeiro item é trocado pelo app. Chame o suporte.',
  383: 'A situação do ICMS (CSOSN) não vale na NFC-e. Confira com o contador.',
  384: 'Este estado não aceita esse CSOSN. Confira com o contador.',
  386: 'O CFOP não combina com a situação do ICMS. Confira o item.',
  395: 'Endereço de consulta do QR Code recusado: chame o suporte.',
  407: 'Este estado não aceitou o QR Code do app: chame o suporte.',
  481: 'O regime tributário é diferente do cadastrado na SEFAZ. Confira na configuração.',
  539: 'Este número já foi usado. Informe o próximo número na configuração.',
  656: 'A SEFAZ bloqueou por excesso de pedidos repetidos. Espere uma hora antes de tentar de novo.',
  704: 'A data de emissão ficou antiga. Emita de novo.',
  725: 'O CFOP não é aceito na NFC-e. Confira o item.',
  750: 'O valor exige o CPF ou CNPJ do cliente.',
  778: 'O NCM não existe. Confira os 8 números do produto.',
  781: 'A empresa não está habilitada para emitir NFC-e. Peça o credenciamento na SEFAZ do estado.',
  806: 'Falta o CEST do produto com substituição tributária.',
  865: 'A soma dos pagamentos é menor que o total.',
  972: 'A SEFAZ exige o responsável técnico: quem administra o servidor precisa configurar.',
  501: 'O prazo para cancelar terminou. Para desfazer a venda, fale com o contador.',
  580: 'Só dá para cancelar nota autorizada.',
};

export default {
  codigo: '65', nome: 'NFC-e', nomeLongo: 'Nota Fiscal de Consumidor Eletrônica', elemento: 'infNFe',
  configPadrao: () => ({ baseSemIcms: '', informacoes: '' }),
  normalizarConfig, validarConfig, normalizarProduto, validarProduto, normalizar, validar, avisos,

  resumo(r) {
    const doc = lerDocumento(r.destinatario.documento);
    return { valor: reais(Math.max(0, totais(r).vNF)), destinatario: r.destinatario.nome || doc ? { nome: r.destinatario.nome, documento: doc?.numero ?? '' } : null };
  },

  previa(ctx) {
    const data = dataHoraNaUf(ctx.uf, ctx.em).slice(0, 10);
    const c = calcular({ ...ctx, data }); const t = c.total; const crt = ctx.emitente.crt;
    const distintos = (campo) => [...new Set(c.itens.map((i) => i[campo]).filter(Boolean))].join(', ');
    return linhas(['CFOP', distintos('cfop')],
      ['ICMS', simples(crt) ? `${crt === '4' ? 'MEI' : 'Simples Nacional'}: recolhido no DAS (CSOSN ${distintos('csosn')})` : `Situação ${distintos('cst')}: ${brl(t.vICMS)} sobre ${brl(t.vBC)}`],
      !simples(crt) && (t.vPIS || t.vCOFINS) ? ['PIS e Cofins', `${brl(t.vPIS)} e ${brl(t.vCOFINS)}`] : null,
      ...(t.rtc ? ibsCbs({ vIBSUF: t.vIBSUF, vIBSMun: t.vIBSMun, vCBS: t.vCBS, vBC: t.bcRtc }, !antesDaVirada(data)) : []),
      c.pag.troco ? ['Troco', brl(c.pag.troco)] : null);
  },

  finalDaChave: (codigo) => codigo,
  montar,
  xsd: { pasta: 'nfce', raiz: 'nfe_v4.00.xsd' },
  endereco: (uf, ambiente, servico) => urlDe(uf, ambiente, servico),

  // Uma nota por lote, com resposta na hora (indSinc=1).
  pedidoAutorizacao: (xml) => pedido('autorizacao', `<enviNFe xmlns="${NS}" versao="4.00"><idLote>1</idLote><indSinc>1</indSinc>${semDeclaracao(xml)}</enviNFe>`),
  pedidoConsulta: (chave, ctx) => pedido('consulta', `<consSitNFe xmlns="${NS}" versao="4.00"><tpAmb>${ctx.ambiente === 'producao' ? 1 : 2}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${chave}</chNFe></consSitNFe>`),
  pedidoCancelamento({ chave, protocolo, justificativa }, ctx, assinar) {
    const xml = `<evento xmlns="${NS}" versao="1.00"><infEvento Id="ID110111${chave}01"><cOrgao>${chave.slice(0, 2)}</cOrgao><tpAmb>${ctx.ambiente === 'producao' ? 1 : 2}</tpAmb>`
      + `<CNPJ>${chave.slice(6, 20)}</CNPJ><chNFe>${chave}</chNFe><dhEvento>${ctx.emissao}</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>`
      + `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>${protocolo}</nProt><xJust>${esc(justificativa)}</xJust></detEvento></infEvento></evento>`;
    const xmlEvento = semDeclaracao(assinar(xml, 'infEvento'));
    return { ...pedido('evento', `<envEvento xmlns="${NS}" versao="1.00"><idLote>1</idLote>${xmlEvento}</envEvento>`), xmlEvento };
  },

  lerAutorizacao: (texto) => lerProtocolado(texto, 'retEnviNFe'),
  lerConsulta: (texto) => lerProtocolado(texto, 'retConsSitNFe'),
  lerEvento(texto) {
    const ret = lerResposta(texto, 'retEnvEvento');
    if (!ret) return null;
    const inf = [].concat(ret.retEvento ?? [])[0]?.infEvento;
    // Lote recusado por inteiro não traz o evento: vale o código do lote.
    if (!inf) { const cStat = inteiroDe(ret.cStat); return cStat === null || cStat === 128 ? null : { cStat, motivo: textoDe(ret.xMotivo), protocolo: null, em: null, xml: null }; }
    const cStat = inteiroDe(inf.cStat);
    return cStat === null ? null : { cStat, motivo: textoDe(inf.xMotivo), protocolo: textoDe(inf.nProt), em: textoDe(inf.dhRegEvento), xml: cortar(texto, 'retEvento') };
  },

  juntar: (xmlAssinado, protocoloXml) => `${DECLARACAO}<nfeProc xmlns="${NS}" versao="4.00">${semDeclaracao(xmlAssinado)}${protocoloXml}</nfeProc>`,
  juntarEvento: (xmlEvento, retorno) => `${DECLARACAO}<procEventoNFe xmlns="${NS}" versao="1.00">${xmlEvento}${retorno ?? ''}</procEventoNFe>`,
  pdf,

  // A SEFAZ recusa NFC-e emitida há mais de 5 minutos (rejeição 704).
  prazoReenvioMs: 4 * 60_000,
  explicar: (cStat) => EXPLICACOES[cStat] ?? null,
  limiteCancelamento(autorizadoEm) {
    const t = Date.parse(autorizadoEm);
    return Number.isNaN(t) ? null : new Date(t + 30 * 60_000);
  },
};
