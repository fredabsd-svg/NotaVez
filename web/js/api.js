// Cliente da API do servidor Nota Sem Stress. Sem internet → ErroApi(0).
export class ErroApi extends Error {
  constructor(status, dados) {
    super(dados?.erro || (status === 0 ? 'Sem conexão com a internet.' : 'Não foi possível concluir.'));
    this.status = status;
    this.dados = dados || {};
  }
}

let identidade = null;
let epoca = 0;
export function definirIdentidadeApi(conta) {
  const proxima = conta?.usuarioId ? { usuarioId: conta.usuarioId, prestadorId: conta.prestadorId || null } : null;
  if (JSON.stringify(proxima) !== JSON.stringify(identidade)) epoca++;
  identidade = proxima;
}

// Cabeçalhos de identidade para downloads feitos com fetch fora de api().
export function cabecalhosIdentidade() {
  return identidade ? { 'X-NotaVez-Usuario': identidade.usuarioId, 'X-NotaVez-Prestador': identidade.prestadorId || '' } : {};
}
// Links abertos pelo navegador (sem cabeçalhos) dizem a empresa na URL.
export const comEmpresa = (url) => (identidade?.prestadorId ? `${url}${url.includes('?') ? '&' : '?'}empresa=${encodeURIComponent(identidade.prestadorId)}` : url);
export const urlConta = (empresa) => (empresa ? `/api/conta?empresa=${encodeURIComponent(empresa)}` : '/api/conta');

// Leitura sem resposta não prende a tela no esqueleto: depois disto vale como falta de conexão (cópia guardada ou "Tentar de novo").
const PRAZO_LEITURA_MS = 45_000;

// "Sair" que não chegou ao servidor: o cookie continua valendo lá. A marca fica no aparelho até a saída se
// completar (app.js reenvia) ou até alguém entrar de novo, que troca o cookie.
const SAIDA = 'nss-saida-pendente';
let saidaNaMemoria = false;
export function saidaPendente() {
  try { return localStorage.getItem(SAIDA) === '1'; } catch { return saidaNaMemoria; }
}
export function marcarSaida(pendente) {
  saidaNaMemoria = pendente;
  try { if (pendente) localStorage.setItem(SAIDA, '1'); else localStorage.removeItem(SAIDA); } catch { /* sem armazenamento: vale nesta aba */ }
}

export async function api(metodo, url, corpo) {
  if (!navigator.onLine) throw new ErroApi(0);
  const identidadePedido = identidade;
  const epocaPedido = epoca;
  const descoberta = (metodo === 'GET' && /^\/api\/conta(\?|$)/.test(url)) || /^\/api\/conta\/(entrar|entrar\/confirmar|cadastrar|recuperar|redefinir|sair)$/.test(url);
  let r;
  try {
    r = await fetch(url, {
      method: metodo,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(!descoberta && identidadePedido ? { 'X-NotaVez-Usuario': identidadePedido.usuarioId, 'X-NotaVez-Prestador': identidadePedido.prestadorId || '' } : {}), ...(metodo !== 'GET' ? { 'X-NotaVez': '1' } : {}),
        // Só com corpo: o servidor recusa (400) um pedido que se diz JSON e vem vazio, e era o caso de todo "excluir".
        ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      ...(metodo === 'GET' && AbortSignal.timeout ? { signal: AbortSignal.timeout(PRAZO_LEITURA_MS) } : {}),
    });
  } catch (e) {
    throw new ErroApi(0, e?.name === 'TimeoutError' ? { erro: 'O servidor demorou demais para responder. Tente de novo.' } : undefined);
  }
  const tipo = r.headers.get('content-type') || '';
  const dados = tipo.includes('json') ? await r.json() : null;
  if (!descoberta && epocaPedido !== epoca) {
    throw new ErroApi(401, { erro: identidade && identidadePedido?.usuarioId === identidade.usuarioId
      ? 'Você trocou de empresa enquanto isto terminava. O resultado está na empresa anterior.' : 'A conta mudou durante esta operação.' });
  }
  recusar(r, dados, url, metodo);
  // Entrou de novo: o cookie é outro, e a saída que faltava não pode derrubar esta sessão.
  // Senha certa mas falta o código do autenticador: ainda é o cookie antigo.
  if (metodo === 'POST' && /^\/api\/conta\/(entrar|entrar\/confirmar|cadastrar)$/.test(url) && !dados?.segundaEtapa) marcarSaida(false);
  return dados;
}

function recusar(r, dados, url, metodo) {
  if (!r.ok) {
    // Excluir a conta com a senha errada também responde 401: a sessão continua, e a tela precisa mostrar o motivo.
    // Sem `erro` no corpo, o 401 não é do nosso servidor (filtro ou proxy no caminho) e não encerra nada.
    const semSessao = r.status === 401 && !!dados?.erro && !url.includes('/api/conta/') && !(metodo === 'DELETE' && url === '/api/conta');
    if (semSessao || dados?.codigo === 'CONTA_ALTERADA') window.dispatchEvent(new CustomEvent('notavez:sessao-expirada'));
    if (dados?.codigo === 'EMPRESA_INDISPONIVEL') window.dispatchEvent(new CustomEvent('notavez:empresa-indisponivel'));
    throw new ErroApi(r.status, dados);
  }
}

// Pedido com resposta ao vivo (Server-Sent Events): `aoEvento` recebe cada acontecimento, e a promessa resolve com o
// resultado final. Conexão perdida depois de começar: ErroApi(0) com `dados.comecou` (o servidor continua e grava).
export async function apiAoVivo(url, corpo, aoEvento) {
  if (!navigator.onLine) throw new ErroApi(0, { naoEnviado: true });
  let comecou = false;
  try {
    const r = await fetch(url, { method: 'POST', credentials: 'same-origin', body: JSON.stringify(corpo),
      headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', 'X-NotaVez': '1', ...cabecalhosIdentidade() } });
    if (!(r.headers.get('content-type') || '').includes('event-stream')) {
      const dados = await r.json().catch(() => null);
      recusar(r, dados, url);
      return dados;
    }
    const leitor = r.body.getReader();
    const texto = new TextDecoder();
    let resto = '';
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      resto += texto.decode(value, { stream: true });
      const partes = resto.split('\n\n');
      resto = partes.pop();
      for (const p of partes) {
        if (!p.startsWith('data: ')) continue; // sinal de vida
        const ev = JSON.parse(p.slice(6));
        comecou = true;
        if (ev.tipo === 'fim') return ev;
        if (ev.tipo === 'erro') throw new ErroApi(ev.status || 500, ev);
        aoEvento(ev);
      }
    }
  } catch (e) {
    if (e instanceof ErroApi) throw e;
    if (!(e instanceof TypeError) && e?.name !== 'AbortError') console.error(e);
  }
  throw new ErroApi(0, comecou ? { comecou: true, erro: 'A conexão caiu no meio da resposta.' } : undefined);
}
