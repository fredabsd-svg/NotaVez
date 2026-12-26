// Conversa com os serviços da SEFAZ (SOAP 1.2 sobre TLS mútuo): usada pela busca de NF-e recebidas e pela emissão de NFC-e,
// CT-e e NFCom. Só envia e devolve a resposta; o que cada código significa é de quem chama.
import https from 'node:https';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { XMLParser } from 'fast-xml-parser';

const TAMANHO_MAX_RESPOSTA = 40 * 1024 * 1024;
// Erros de rede que garantem que o pedido não chegou à SEFAZ.
const ANTES_DO_ENVIO = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

export const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const envelope = (corpo, cabecalho = '') => `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">${cabecalho ? `<soap12:Header>${cabecalho}</soap12:Header>` : ''}<soap12:Body>${corpo}</soap12:Body></soap12:Envelope>`;

// Autoridades aceitas para o servidor da SEFAZ: as do Node e as raízes da ICP-Brasil (as secretarias usam as duas).
let _autoridades;
function autoridades() {
  if (_autoridades) return _autoridades;
  const icp = JSON.parse(readFileSync(new URL('../data/icp-brasil.json', import.meta.url), 'utf8')).certificados
    .map((b64) => new X509Certificate(Buffer.from(b64, 'base64'))).filter((c) => c.subject === c.issuer).map((c) => c.toString());
  return (_autoridades = [...tls.rootCertificates, ...icp]);
}

// Conexão com o certificado de uma empresa. Feche com `fechar()`: a chave privada não fica na memória além do uso.
export function abrirConexao({ chavePem, certPem, cadeiaPem = [], ca = null, timeoutMs = 40_000 }) {
  const agente = new https.Agent({ key: chavePem, cert: [certPem, ...cadeiaPem].join('\n'), ca: ca ?? autoridades(), keepAlive: true, maxSockets: 3, minVersion: 'TLSv1.2' });
  // Devolve { status, texto } ou { erro, naoChegou }. `naoChegou`: certamente a SEFAZ não recebeu o pedido.
  const enviar = (url, acao, corpo, { cabecalho = '' } = {}) => new Promise((resolve) => {
    const dados = Buffer.from(envelope(corpo, cabecalho), 'utf8');
    let conectado = false;
    let relogio = null;
    const fim = (r) => { clearTimeout(relogio); resolve(r); };
    const falhou = (e, chegou) => fim({ erro: e, naoChegou: !chegou && (ANTES_DO_ENVIO.has(e.code) || /SSL|TLS|CERT|EPROTO/i.test(`${e.code} ${e.message}`)) });
    const req = https.request(new URL(url), { method: 'POST', agent: agente,
      headers: { 'Content-Type': `application/soap+xml; charset=utf-8${acao ? `; action="${acao}"` : ''}`, 'Content-Length': dados.length } }, (res) => {
      const partes = []; let total = 0;
      res.on('data', (p) => { total += p.length; if (total > TAMANHO_MAX_RESPOSTA) req.destroy(new Error('Resposta grande demais')); else partes.push(p); });
      res.on('end', () => fim({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
      res.on('error', (e) => falhou(e, true));
    });
    req.on('socket', (s) => { if (!s.connecting && s.encrypted) conectado = true; else s.once('secureConnect', () => { conectado = true; }); });
    req.on('error', (e) => falhou(e, conectado));
    relogio = setTimeout(() => req.destroy(Object.assign(new Error('Tempo de resposta esgotado'), { code: 'ETIMEDOUT' })), timeoutMs);
    req.end(dados);
  });
  return { enviar, fechar: () => agente.destroy() };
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
// Nó `raiz` da resposta, em objeto (null: não é a resposta esperada). DOCTYPE nunca é aceito.
export function lerResposta(texto, raiz) {
  if (!texto || /<!DOCTYPE/i.test(texto)) return null;
  try { return achar(leitor.parse(texto), raiz) ?? null; } catch { return null; }
}
export const textoDe = (v) => (v === undefined || v === null ? null : typeof v === 'object' ? textoDe(v['#']) : String(v));
export const inteiroDe = (v) => { const t = textoDe(v); return /^\d+$/.test(t ?? '') ? Number(t) : null; };
