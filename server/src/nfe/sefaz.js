// Cliente dos serviços da NF-e no Ambiente Nacional da SEFAZ, sem intermediário e sem custo por consulta:
//
// - NFeDistribuicaoDFe (NT 2014.002 v1.40): entrega as NF-e e os eventos de interesse do CNPJ;
// - NFeRecepcaoEvento4: registra a manifestação do destinatário.
//
// A conexão usa o certificado A1 da própria empresa (TLS mútuo): a SEFAZ não aceita procuração neste serviço. Aqui só há
// o pedido e a resposta; as regras de espera (uma hora sem nota nova, 20 consultas pontuais por hora) ficam em busca-sefaz.js.
import https from 'node:https';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import { ErroApp } from '../util/erros.js';
import { assinarEventoNfe } from '../fiscal/assinatura.js';

export const enderecosSefaz = JSON.parse(readFileSync(new URL('./sefaz-enderecos.json', import.meta.url), 'utf8'));

const NS = 'http://www.portalfiscal.inf.br/nfe';
const WSDL = `${NS}/wsdl`;
const TAMANHO_MAX_RESPOSTA = 40 * 1024 * 1024;
const TAMANHO_MAX_DOCUMENTO = 12 * 1024 * 1024;
// Erros de rede que garantem que o pedido não chegou à SEFAZ.
const ANTES_DO_ENVIO = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
// Rejeições do certificado apresentado (NT 2014.002, item 3.8, e regras H04 e H05).
const REJEICOES_CERTIFICADO = new Set([280, 281, 283, 284, 285, 286, 472, 473, 593]);

// motivo: comunicacao (a SEFAZ não respondeu; `enviado` diz se o pedido pode ter chegado) | incerto (envio sem resposta) |
// certificado | recusado | espera (a SEFAZ só aceita outra consulta depois de `proximaEm`) | desligada.
export class ErroSefaz extends ErroApp {
  constructor(motivo, mensagem, { cStat = null, enviado = false, proximaEm = null } = {}) {
    super(motivo === 'espera' ? 429 : motivo === 'comunicacao' || motivo === 'incerto' || motivo === 'desligada' ? 503 : 422, mensagem,
      { codigo: `SEFAZ_${motivo.toUpperCase()}`, ...(proximaEm ? { proximaEm } : {}) });
    this.motivo = motivo; this.cStat = cStat; this.enviado = enviado;
  }
}
export const ehRejeicaoDeCertificado = (cStat) => REJEICOES_CERTIFICADO.has(cStat);

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const envelope = (corpo) => `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body>${corpo}</soap12:Body></soap12:Envelope>`;
export const nsuCom15 = (n) => String(n).padStart(15, '0');

// Data e hora de Brasília com o fuso, como pede o leiaute (AAAA-MM-DDThh:mm:ss-03:00).
export function dataHoraBrasilia(em = new Date()) {
  return `${new Date(em.getTime() - 3 * 3600_000).toISOString().slice(0, 19)}-03:00`;
}

const DESCRICAO_EVENTO = { 210200: 'Confirmacao da Operacao', 210210: 'Ciencia da Operacao', 210220: 'Desconhecimento da Operacao', 210240: 'Operacao nao Realizada' };

// Pedido de distribuição. tipo: distNSU | consNSU | consChNFe.
export function montarDistribuicao({ ambiente, cnpj, uf, tipo, valor }) {
  const consulta = tipo === 'distNSU' ? `<distNSU><ultNSU>${nsuCom15(valor)}</ultNSU></distNSU>`
    : tipo === 'consNSU' ? `<consNSU><NSU>${nsuCom15(valor)}</NSU></consNSU>` : `<consChNFe><chNFe>${esc(valor)}</chNFe></consChNFe>`;
  return `<distDFeInt xmlns="${NS}" versao="1.01"><tpAmb>${ambiente === 'producao' ? 1 : 2}</tpAmb>${uf ? `<cUFAutor>${esc(uf)}</cUFAutor>` : ''}`
    + `<CNPJ>${esc(cnpj)}</CNPJ>${consulta}</distDFeInt>`;
}

// Evento da manifestação, já assinado. O Id (tipo + chave + sequência 01) identifica o evento na SEFAZ: repetir o mesmo não
// registra outro, a SEFAZ responde "duplicidade" (573). É o que torna seguro repetir um envio que ficou sem resposta.
export function montarEvento({ ambiente, cnpj, chave, tipo, justificativa = null, em = new Date() }, { chavePem, certPem }) {
  const xml = `<evento xmlns="${NS}" versao="1.00"><infEvento Id="ID${tipo}${esc(chave)}01"><cOrgao>91</cOrgao><tpAmb>${ambiente === 'producao' ? 1 : 2}</tpAmb>`
    + `<CNPJ>${esc(cnpj)}</CNPJ><chNFe>${esc(chave)}</chNFe><dhEvento>${dataHoraBrasilia(em)}</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>1</nSeqEvento>`
    + `<verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>${DESCRICAO_EVENTO[tipo]}</descEvento>${justificativa ? `<xJust>${esc(justificativa)}</xJust>` : ''}</detEvento></infEvento></evento>`;
  return `<envEvento xmlns="${NS}" versao="1.00"><idLote>${em.getTime()}</idLote>${assinarEventoNfe(xml, { chavePem, certPem })}</envEvento>`;
}

// ---------------------------------------------------------------- leitura das respostas
const leitor = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false,
  trimValues: true, isArray: (nome) => nome === 'docZip' || nome === 'retEvento' });
function achar(no, nome) {
  if (!no || typeof no !== 'object') return undefined;
  if (Object.hasOwn(no, nome)) return no[nome];
  for (const v of Object.values(no)) { const r = achar(v, nome); if (r !== undefined) return r; }
  return undefined;
}
const inteiro = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : null);
const textoDe = (v) => (v === undefined || v === null ? null : typeof v === 'object' ? textoDe(v['#']) : String(v));
function lerResposta(texto, raiz) {
  if (!texto || /<!DOCTYPE/i.test(texto)) return null;
  try { return achar(leitor.parse(texto), raiz) ?? null; } catch { return null; }
}
// Documento da distribuição: GZip em Base64. Ilegível = null (quem chama guarda o NSU para tentar de novo).
function abrirDocumento(base64) {
  try {
    const xml = gunzipSync(Buffer.from(base64, 'base64'), { maxOutputLength: TAMANHO_MAX_DOCUMENTO }).toString('utf8').replace(/^\uFEFF/, '');
    return xml.trim().startsWith('<') ? xml : null;
  } catch { return null; }
}

export function lerDistribuicao(texto) {
  const r = lerResposta(texto, 'retDistDFeInt');
  const cStat = inteiro(textoDe(r?.cStat));
  if (cStat === null) return null;
  return {
    cStat, motivo: textoDe(r.xMotivo) || '', ultNSU: inteiro(textoDe(r.ultNSU)), maxNSU: inteiro(textoDe(r.maxNSU)),
    documentos: (r.loteDistDFeInt?.docZip ?? []).map((d) => ({
      nsu: inteiro(typeof d === 'object' ? d['@NSU'] : null), esquema: String((typeof d === 'object' && d['@schema']) || '').replace(/\.xsd$/i, '').slice(0, 60), xml: abrirDocumento(textoDe(d) || ''),
    })),
  };
}
export function lerRetornoEvento(texto) {
  const r = lerResposta(texto, 'retEnvEvento');
  if (inteiro(textoDe(r?.cStat)) === null) return null;
  const inf = r.retEvento?.[0]?.infEvento;
  return {
    lote: { cStat: inteiro(textoDe(r.cStat)), motivo: textoDe(r.xMotivo) || '' },
    evento: inf ? { cStat: inteiro(textoDe(inf.cStat)), motivo: textoDe(inf.xMotivo) || '', protocolo: textoDe(inf.nProt), registradoEm: textoDe(inf.dhRegEvento), chave: textoDe(inf.chNFe), tipo: textoDe(inf.tpEvento) } : null,
  };
}

// Autoridades aceitas para o servidor da SEFAZ: as do Node e as raízes da ICP-Brasil (o governo já usou as duas).
let _autoridades;
function autoridades() {
  if (_autoridades) return _autoridades;
  const icp = JSON.parse(readFileSync(new URL('../data/icp-brasil.json', import.meta.url), 'utf8')).certificados
    .map((b64) => new X509Certificate(Buffer.from(b64, 'base64'))).filter((c) => c.subject === c.issuer).map((c) => c.toString());
  return (_autoridades = [...tls.rootCertificates, ...icp]);
}

// `enderecos` e `ca` são trocados nos testes por uma SEFAZ simulada. Sem `ligada`, nada sai daqui (testes e demonstração).
export function criarSefaz({ enderecos = enderecosSefaz, ca = null, ligada = true, timeoutMs = 40_000 } = {}) {
  // Sessão com o certificado de uma empresa. Feche com `fechar()`: a chave privada não fica na memória além do uso.
  function abrir({ chavePem, certPem, cadeiaPem = [], ambiente, cnpj, uf }) {
    if (!ligada) throw new ErroSefaz('desligada', 'A busca direta na SEFAZ está desligada neste servidor (demonstração ou testes).');
    const agente = new https.Agent({ key: chavePem, cert: [certPem, ...cadeiaPem].join('\n'), ca: ca ?? autoridades(), keepAlive: true, maxSockets: 3, minVersion: 'TLSv1.2' });

    const enviar = (servico, acao, corpo) => new Promise((resolve) => {
      const dados = Buffer.from(envelope(corpo), 'utf8');
      let conectado = false;
      let relogio = null;
      const fim = (r) => { clearTimeout(relogio); resolve(r); };
      const req = https.request(new URL(enderecos[ambiente][servico]), { method: 'POST', agent: agente,
        headers: { 'Content-Type': `application/soap+xml; charset=utf-8; action="${acao}"`, 'Content-Length': dados.length } }, (res) => {
        const partes = []; let total = 0;
        res.on('data', (p) => { total += p.length; if (total > TAMANHO_MAX_RESPOSTA) req.destroy(new Error('Resposta grande demais')); else partes.push(p); });
        res.on('end', () => fim({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
        res.on('error', (e) => fim({ erro: e, conectado: true }));
      });
      req.on('socket', (s) => { if (!s.connecting && s.encrypted) conectado = true; else s.once('secureConnect', () => { conectado = true; }); });
      req.on('error', (e) => fim({ erro: e, conectado }));
      relogio = setTimeout(() => req.destroy(Object.assign(new Error('Tempo de resposta esgotado'), { code: 'ETIMEDOUT' })), timeoutMs);
      req.end(dados);
    });
    const naoChegou = (r) => r.erro && !r.conectado && (ANTES_DO_ENVIO.has(r.erro.code) || /SSL|TLS|CERT|EPROTO/i.test(`${r.erro.code} ${r.erro.message}`));
    const certificadoRecusado = () => new ErroSefaz('certificado', 'A SEFAZ não aceitou o certificado digital da empresa nesta conexão. Confira se o A1 é do próprio CNPJ, está válido e não foi revogado.');

    // Consulta (não altera nada na SEFAZ). Devolve o cStat e os documentos; quem chama decide o que fazer com cada resposta.
    async function consultar(tipo, valor) {
      const r = await enviar('distribuicao', `${WSDL}/NFeDistribuicaoDFe/nfeDistDFeInteresse`,
        `<nfeDistDFeInteresse xmlns="${WSDL}/NFeDistribuicaoDFe"><nfeDadosMsg>${montarDistribuicao({ ambiente, cnpj, uf, tipo, valor })}</nfeDadosMsg></nfeDistDFeInteresse>`);
      if (r.erro) throw new ErroSefaz('comunicacao', 'A SEFAZ não respondeu. O app tenta de novo sozinho.', { enviado: !naoChegou(r) });
      const lido = lerDistribuicao(r.texto);
      if (lido) return lido;
      if (r.status === 403) throw certificadoRecusado();
      throw new ErroSefaz('comunicacao', `A SEFAZ está instável (resposta ${r.status}). O app tenta de novo sozinho.`, { enviado: true });
    }

    // Registra a manifestação. Devolve { registrado, cStat, motivo, protocolo, registradoEm } quando a SEFAZ respondeu;
    // sem resposta clara, lança 'incerto' (pode ter sido registrada) ou 'comunicacao' (certamente não chegou lá).
    async function manifestar({ chave, tipo, justificativa }) {
      const r = await enviar('evento', `${WSDL}/NFeRecepcaoEvento4/nfeRecepcaoEventoNF`,
        `<nfeDadosMsg xmlns="${WSDL}/NFeRecepcaoEvento4">${montarEvento({ ambiente, cnpj, chave, tipo, justificativa }, { chavePem, certPem })}</nfeDadosMsg>`);
      if (r.erro && naoChegou(r)) throw new ErroSefaz('comunicacao', 'Não foi possível conectar à SEFAZ. Nada foi enviado: tente de novo em alguns minutos.');
      const lido = r.erro ? null : lerRetornoEvento(r.texto);
      if (!lido && r.status === 403) throw certificadoRecusado();
      if (!lido) throw new ErroSefaz('incerto', 'A SEFAZ não respondeu a tempo. A manifestação pode ter sido registrada: envie a mesma de novo em alguns minutos para conferir (a SEFAZ não registra duas vezes).', { enviado: true });
      const e = lido.evento;
      // O retorno tem de ser desta nota e deste evento; de outra coisa, não prova nada.
      if (e && ((e.chave && e.chave !== chave) || (e.tipo && e.tipo !== String(tipo)))) throw new ErroSefaz('incerto', 'A SEFAZ devolveu a resposta de outro evento. Confira antes de repetir.', { enviado: true });
      const { cStat, motivo } = e ?? lido.lote;
      // 135/136: registrado agora. 573: já estava registrado (envio repetido ou feito fora do app).
      return { registrado: !!e && [135, 136, 573].includes(cStat), jaEstava: cStat === 573, cStat, motivo, protocolo: e?.protocolo ?? null, registradoEm: e?.registradoEm ?? null };
    }
    return { consultar, manifestar, fechar: () => agente.destroy() };
  }
  return { abrir, ligada };
}
