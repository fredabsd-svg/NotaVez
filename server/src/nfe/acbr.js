// Cliente da ACBr API (provedor que fala com a SEFAZ pela empresa: distribuição de NF-e e manifestação do
// destinatário). Trazido do app de NF-e para o app unificado, com o mesmo comportamento:
//
// - Token OAuth2 (client_credentials): a ACBr emite no máximo 4 por hora e cada um vale ~30 dias. Ele fica guardado
//   cifrado no banco e é compartilhado por todas as instâncias; pedir um novo acontece sob trava no banco, e uma
//   falha recente não é repetida por 3 minutos (para não estourar o limite).
// - Consultas (GET/PUT) são repetidas em falhas de rede e erros 5xx. O que cria algo na SEFAZ (POST de distribuição
//   e de manifestação) NUNCA é repetido sozinho: falha de comunicação vira erro "incerto", conferido depois.
// - 401 renova o token uma vez; 429 respeita o Retry-After; 402 = créditos da ACBr esgotados.
//
// As credenciais ficam só nas variáveis de ambiente do servidor (ACBR_CLIENT_ID e ACBR_CLIENT_SECRET).
import { createHash } from 'node:crypto';
import { cifrar, decifrar } from '../security/cripto.js';
import { agora } from '../db/banco.js';
import { ErroApp } from '../util/erros.js';

export const URL_AUTENTICACAO_ACBR = 'https://auth.acbr.api.br/realms/ACBrAPI/protocol/openid-connect/token';
export const URL_API_ACBR = 'https://prod.acbr.api.br';
// "distribuicao-nfe" é o escopo da distribuição de NF-e; "nfe" e "empresa" servem à emissão e ao cadastro.
export const ESCOPOS_ACBR = 'empresa nfe distribuicao-nfe';

export function configAcbr(env = process.env) {
  const clientId = env.ACBR_CLIENT_ID?.trim();
  const clientSecret = env.ACBR_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    apiUrl: (env.ACBR_API_URL?.trim() || URL_API_ACBR).replace(/\/+$/, ''),
    authUrl: env.ACBR_AUTH_URL?.trim() || URL_AUTENTICACAO_ACBR,
    clientId, clientSecret,
    escopos: (env.ACBR_SCOPES?.trim() || ESCOPOS_ACBR).replace(/\s+/g, ' '),
  };
}
export const acbrConfigurada = () => configAcbr() !== null;

// Erro da ACBr com mensagem pronta para a pessoa. motivo: nao_configurada | autenticacao | creditos | limite |
// nao_encontrado | recusado | incerto (operação que altera algo, resultado desconhecido) | comunicacao.
export class ErroAcbr extends ErroApp {
  constructor(motivo, mensagem, statusAcbr) {
    super(motivo === 'nao_encontrado' ? 404 : motivo === 'creditos' || motivo === 'limite' ? 429 : motivo === 'incerto' || motivo === 'comunicacao' ? 503 : 422,
      mensagem, { codigo: `ACBR_${motivo.toUpperCase()}` });
    this.motivo = motivo;
    this.statusAcbr = statusAcbr;
  }
}
export const erroNaoConfigurada = () => new ErroAcbr('nao_configurada',
  'A integração com a ACBr API ainda não foi configurada neste servidor (ACBR_CLIENT_ID e ACBR_CLIENT_SECRET nas variáveis de ambiente do servidor).');

const MARGEM_MS = 10 * 60_000;
const ESPERA_APOS_FALHA_MS = 3 * 60_000;
const ESPERA_MAXIMA_429_MS = 15_000;
// Recusas claras: o pedido não foi processado. Qualquer outra resposta a um envio deixa o resultado em dúvida.
const RECUSAS_CLARAS = [400, 401, 402, 403, 404, 422, 429];
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export function criarAcbr({ db, fetch: buscar = (...a) => globalThis.fetch(...a) }) {
  const memoria = new Map(); // chave -> { token, expiraEm }
  const pedindo = new Map(); // chave e tipo de pedido -> promessa do token em andamento nesta instância
  // Inclui o segredo (só pelo hash): corrigir uma credencial errada não herda a falha anterior.
  const chaveDe = (c) => createHash('sha256').update(`${c.authUrl}\n${c.clientId}\n${c.escopos}\n${c.clientSecret}`).digest('hex');

  const tokenValido = (l) => {
    if (!l?.token_cifrado || !l.expira_em || Date.parse(l.expira_em) - MARGEM_MS <= Date.now()) return null;
    try { return { token: decifrar(l.token_cifrado), expiraEm: Date.parse(l.expira_em) }; } catch { return null; } // chave do servidor trocada
  };

  async function pedirToken(c) {
    let r;
    try {
      r = await buscar(c.authUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret, scope: c.escopos }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ErroAcbr('comunicacao', 'Não foi possível conectar ao serviço de autenticação da ACBr API. Tente de novo em instantes.');
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      if (r.status === 429) throw new ErroAcbr('limite', 'Limite de emissão de tokens da ACBr API atingido (4 por hora). Tente de novo mais tarde.', 429);
      const escopo = j.error === 'invalid_scope' ? ` Escopo recusado (${c.escopos}): confira se a conta ACBr tem acesso a todos os serviços.` : '';
      throw new ErroAcbr('autenticacao', `A ACBr API recusou as credenciais (${j.error_description || j.error || `HTTP ${r.status}`}).${escopo}`, r.status);
    }
    return { token: j.access_token, expiraEm: Date.now() + Math.max(60, Number(j.expires_in) || 3600) * 1000 };
  }

  async function obterToken({ renovar = false } = {}) {
    const c = configAcbr();
    if (!c) throw erroNaoConfigurada();
    const chave = chaveDe(c);
    if (!renovar) {
      const m = memoria.get(chave);
      if (m && m.expiraEm - MARGEM_MS > Date.now()) return m.token;
      const salvo = tokenValido(await db.get('SELECT * FROM acbr_tokens WHERE chave = ?', chave));
      if (salvo) { memoria.set(chave, salvo); return salvo.token; }
    }
    memoria.delete(chave);
    // Quem espera a trava do banco segura uma conexão: várias chamadas juntas esgotariam o pool. Nesta instância, todas
    // esperam o mesmo pedido (quem precisa renovar não aproveita um pedido sem renovação).
    const id = `${chave}:${renovar}`;
    if (!pedindo.has(id)) pedindo.set(id, pedirSobTrava(c, chave, renovar).finally(() => pedindo.delete(id)));
    return pedindo.get(id);
  }

  async function pedirSobTrava(c, chave, renovar) {
    // Trava no banco: só uma instância pede token de cada vez (as outras reaproveitam o que ela obtiver). READ COMMITTED:
    // quem esperou a trava precisa enxergar o token que a outra acabou de gravar.
    const resultado = await db.transacao(async () => {
      await db.get('SELECT pg_advisory_xact_lock(hashtext(?)) AS ok', `acbr-token:${chave}`);
      const atual = await db.get('SELECT * FROM acbr_tokens WHERE chave = ?', chave);
      const recente = atual && Date.now() - Date.parse(atual.atualizado_em) < 10 * 60_000;
      const reaproveitavel = tokenValido(atual);
      // Token emitido há pouco (outra instância ou renovação anterior): não pede outro (protege o limite de 4/hora).
      if (reaproveitavel && (!renovar || recente)) return { ok: reaproveitavel };
      if (atual?.falha_em && Date.now() - Date.parse(atual.falha_em) < ESPERA_APOS_FALHA_MS) {
        return { erro: new ErroAcbr('autenticacao', atual.falha_mensagem || 'Falha recente de autenticação na ACBr API. Aguarde alguns minutos.') };
      }
      let novo;
      try { novo = await pedirToken(c); } catch (e) {
        await db.run(`INSERT INTO acbr_tokens (chave, falha_em, falha_mensagem, atualizado_em) VALUES (?,?,?,?)
          ON CONFLICT (chave) DO UPDATE SET falha_em = EXCLUDED.falha_em, falha_mensagem = EXCLUDED.falha_mensagem, atualizado_em = EXCLUDED.atualizado_em`,
        chave, agora(), String(e.message || 'Falha de autenticação na ACBr API.').slice(0, 500), agora());
        return { erro: e };
      }
      await db.run(`INSERT INTO acbr_tokens (chave, token_cifrado, expira_em, falha_em, falha_mensagem, atualizado_em) VALUES (?,?,?,NULL,NULL,?)
        ON CONFLICT (chave) DO UPDATE SET token_cifrado = EXCLUDED.token_cifrado, expira_em = EXCLUDED.expira_em, falha_em = NULL, falha_mensagem = NULL,
        atualizado_em = EXCLUDED.atualizado_em`, chave, cifrar(novo.token), new Date(novo.expiraEm).toISOString(), agora());
      return { ok: novo };
    }, { isolamento: 'READ COMMITTED' });
    if (resultado.erro) throw resultado.erro;
    memoria.set(chave, resultado.ok);
    return resultado.ok.token;
  }

  async function mensagemDeErro(r) {
    const texto = await r.text().catch(() => '');
    try {
      const j = JSON.parse(texto);
      const erro = j.error;
      const lista = j.errors || (typeof erro === 'object' ? erro?.errors : undefined);
      const principal = (typeof erro === 'object' ? erro?.message : erro) ?? j.message ?? j.mensagem ?? j.title ?? j.detail;
      const detalhes = (lista || []).map((x) => x?.message ?? x?.mensagem).filter(Boolean);
      const partes = [principal, ...detalhes].filter(Boolean);
      if (partes.length) return [...new Set(partes)].join(' ').slice(0, 500);
    } catch { /* não é JSON */ }
    return texto.replace(/\s+/g, ' ').trim().slice(0, 300) || `HTTP ${r.status}`;
  }
  const tempoDeEspera = (r) => {
    const s = Number(r.headers.get('retry-after') ?? r.headers.get('x-retry-in') ?? '');
    return Number.isFinite(s) && s > 0 ? s * 1000 : 2000;
  };

  // metodo: GET | POST | PUT | DELETE. resposta: json (padrão) | texto (XML) | binario (PDF).
  // tentativas: quantas vezes insistir numa leitura sem resposta ou com erro 5xx.
  async function chamar(metodo, caminho, { query = {}, corpo, resposta = 'json', idempotente = metodo !== 'POST', timeoutMs = 30_000, tentativas = 3 } = {}) {
    const c = configAcbr();
    if (!c) throw erroNaoConfigurada();
    const url = new URL(c.apiUrl + caminho);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    let tentativa = 0;
    let renovou = false;
    for (;;) {
      tentativa++;
      const token = await obterToken();
      let r;
      try {
        r = await buscar(url, {
          method: metodo,
          headers: { Authorization: `Bearer ${token}`, Accept: resposta === 'json' ? 'application/json' : '*/*', ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
        // O corpo também pode não chegar inteiro: vale o mesmo que ficar sem resposta.
        if (r.ok) {
          if (r.status === 204) return undefined;
          if (resposta === 'binario') return Buffer.from(await r.arrayBuffer());
          const texto = await r.text();
          return resposta === 'texto' ? texto : texto.trim() ? JSON.parse(texto) : undefined;
        }
      } catch {
        if (idempotente && tentativa < tentativas) { await esperar(500 * tentativa); continue; }
        throw idempotente
          ? new ErroAcbr('comunicacao', 'A ACBr API não respondeu. Tente de novo em instantes.')
          : new ErroAcbr('incerto', 'A ACBr API não respondeu a tempo. A operação pode ter sido registrada: o app confere antes de repetir.');
      }
      if (r.status === 401 && !renovou) {
        renovou = true;
        memoria.clear();
        await obterToken({ renovar: true });
        continue;
      }
      if (r.status === 429) {
        const espera = tempoDeEspera(r);
        if (espera <= ESPERA_MAXIMA_429_MS && tentativa < 3) { await esperar(espera); continue; }
        throw new ErroAcbr('limite', `Limite de requisições da ACBr API atingido. Tente de novo em ${Math.ceil(espera / 1000)} segundos.`, 429);
      }
      if (r.status >= 500 || (!idempotente && !RECUSAS_CLARAS.includes(r.status))) {
        if (idempotente && tentativa < tentativas) { await esperar(800 * tentativa); continue; }
        const msg = await mensagemDeErro(r);
        throw idempotente
          ? new ErroAcbr('comunicacao', `A ACBr API está instável (${msg}). Tente de novo em instantes.`, r.status)
          : new ErroAcbr('incerto', `A ACBr API falhou ao processar (${msg}). A operação pode ter sido registrada: o app confere antes de repetir.`, r.status);
      }
      const msg = await mensagemDeErro(r);
      if (r.status === 402) throw new ErroAcbr('creditos', `Créditos ou cota da ACBr API esgotados: ${msg}`, 402);
      if (r.status === 401 || r.status === 403) throw new ErroAcbr('autenticacao', `A ACBr API recusou o acesso: ${msg}`, r.status);
      if (r.status === 404) throw new ErroAcbr('nao_encontrado', `ACBr API: ${msg}`, 404);
      throw new ErroAcbr('recusado', `ACBr API: ${msg}`, r.status);
    }
  }

  return { chamar, obterToken, esquecerToken: () => memoria.clear() };
}

export const ambienteAcbr = (ambiente) => (ambiente === 'producao' ? 'producao' : 'homologacao');
