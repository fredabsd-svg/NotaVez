// Adaptadores dos dois dialetos de API de IA para um formato único de conversa.
//
// Histórico neutro (o que fica guardado, cifrado, na conversa):
//   { papel: 'usuario', texto }
//   { papel: 'aviso', texto }                       mensagem automática do app (ex.: "você confirmou a emissão")
//   { papel: 'assistente', texto, chamadas: [{ id, nome, args }], nativo? }
//   { papel: 'ferramentas', resultados: [{ id, nome, conteudo, erro }] }
// `nativo` guarda a resposta original do provedor quando ela precisa voltar intacta na
// próxima chamada (blocos de raciocínio da Anthropic; reasoning_content do DeepSeek/Kimi).
//
// Com `aoEvento`, a resposta é transmitida enquanto é escrita:
//   { tipo: 'pensamento' | 'texto', texto }   um pedaço do raciocínio resumido ou da resposta
//   { tipo: 'preparando', nome }              o modelo começou a pedir uma ferramenta
//   { tipo: 'recomeco' }                      a chamada foi refeita: o que chegou desta etapa não vale
// `sinal` (AbortSignal) interrompe a chamada: a pessoa tocou em "Parar".
import Anthropic from '@anthropic-ai/sdk';
import { ErroApp } from '../util/erros.js';
import { PROVEDORES } from './provedores.js';
import { anexoParaModelo } from './anexos.js';

const LIMITE_SAIDA = 16000;
const LIMITE_SAIDA_AO_VIVO = 32000; // o raciocínio conta no limite; transmitindo, não há risco de a rede cair por espera
const TEMPO_MS = 150_000;          // cada tentativa
const PRAZO_MS = 240_000;          // todas as tentativas de uma chamada: a Vercel encerra a função aos 300 s

export class ErroIA extends ErroApp {
  constructor(mensagem, extra = {}) { super(502, mensagem, { codigo: 'IA_PROVEDOR', ...extra }); }
}

// A pessoa pediu para parar: não é falha do provedor.
export class ErroParada extends Error {}
const paradaPedida = (sinal) => { if (sinal?.aborted) throw new ErroParada('Interrompido pela pessoa.'); };

// Mensagem do usuário com o texto extraído dos arquivos que ele anexou.
const textoDoUsuario = (m) => `${m.texto}${(m.anexos || []).map(anexoParaModelo).join('')}`;
const AVISO = (t) => `[Mensagem automática do aplicativo Nota Sem Stress, não digitada pelo usuário]\n${t}`;
// A Anthropic só aceita identificadores de ferramenta com letras, números, "_" e "-".
const idAnthropic = (id) => String(id || 'chamada').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

function mensagemDeErro(status, corpo, nomeProvedor) {
  const detalhe = String(corpo?.error?.message || corpo?.message || corpo?.error || '').slice(0, 300);
  if (status >= 300 && status < 400) return `O provedor ${nomeProvedor} mandou o pedido para outro endereço (${status}), e o app não segue. Em Assistente › Configurar, informe o endereço final da API.`;
  if (status === 401 || status === 403) return `O provedor ${nomeProvedor} recusou a chave de API (${status}). Confira a chave em Assistente › Configurar.`;
  if (status === 404) return `O provedor ${nomeProvedor} não encontrou o modelo informado. Confira o nome do modelo em Assistente › Configurar.${detalhe ? ` Detalhe: ${detalhe}` : ''}`;
  if (status === 402) return `O provedor ${nomeProvedor} informou falta de créditos na conta da chave de API.`;
  if (status === 429) return `O provedor ${nomeProvedor} limitou as chamadas (muitas seguidas ou sem créditos). Aguarde um pouco e tente de novo.`;
  if (status === 400 || status === 422) return `O provedor ${nomeProvedor} recusou o pedido.${detalhe ? ` Detalhe: ${detalhe}` : ''}`;
  if (status >= 500) return `O provedor ${nomeProvedor} está com instabilidade (${status}). Tente de novo em instantes.`;
  return `Não foi possível falar com o provedor ${nomeProvedor}.${detalhe ? ` Detalhe: ${detalhe}` : ''}`;
}

// Nenhuma chamada segue redirecionamento: o endereço é conferido antes (provedores.js), e um servidor público
// poderia mandar o app para a rede interna e devolver a resposta à pessoa (SSRF).
const semRedirecionar = (buscar) => (url, opcoes) => (buscar || globalThis.fetch)(url, { ...opcoes, redirect: 'manual' });

// ---------------------------------------------------------------- Anthropic (SDK oficial)
// Modelos que aceitam o fallback do servidor quando uma recusa de segurança acontece.
const COM_FALLBACK = /^claude-(opus-5-[56]|opus-5|sonnet-5-[56]|fable-5-[12])$/;
// Modelos com raciocínio ligado por padrão (família 5 em diante, Fable, Mythos). Neles o bloco de raciocínio fica
// preso ao começo exato da conversa (system, ferramentas e mensagens anteriores: "preserved thinking"). Pedimos à API
// para DESCARTAR o bloco que não valer mais, em vez de recusar o pedido inteiro (conversa cortada por tamanho,
// prompt ou ferramentas que mudaram numa versão nova do app, troca de modelo, conversas de antes desta correção).
const RACIOCINIO_PADRAO = /^claude-(fable|mythos)-|^claude-(opus|sonnet|haiku)-[5-9](-|$)/;
// Aceitam o raciocínio adaptativo (os 4.6 a 4.8 só raciocinam se for pedido). O resumo do raciocínio vem ligado para a
// pessoa acompanhar: sem pedir, a API devolve os blocos vazios.
const RACIOCINIO_ADAPTATIVO = /^claude-(opus|sonnet)-4-[6-9](-|$)/;
const ACEITA_ESFORCO = /^claude-opus-4-5(-|$)/;
export function esforcoAnthropic(modelo, esforco) {
  if (!esforco || !(RACIOCINIO_PADRAO.test(modelo) || RACIOCINIO_ADAPTATIVO.test(modelo) || ACEITA_ESFORCO.test(modelo))) return null;
  if (ACEITA_ESFORCO.test(modelo) && ['xhigh', 'max'].includes(esforco)) return 'high';
  return esforco === 'xhigh' && /^claude-(opus|sonnet)-4-6(-|$)/.test(modelo) ? 'high' : esforco;
}
const BETA_VINCULO = 'thinking-binding-controls-2026-08-01';
// Contexto do emissor guardado com a mensagem do usuário: volta igual em todas as chamadas seguintes.
const CONTEXTO = (c) => `[Contexto do emissor lido pelo aplicativo no momento desta mensagem; não foi digitado pelo usuário]\n${c}`;
const semRaciocinio = (conteudo) => conteudo.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking');

function historicoAnthropic(historico, { contextoNasMensagens = false, removerRaciocinio = false } = {}) {
  const msgs = [];
  for (const m of historico) {
    if (m.papel === 'usuario') {
      msgs.push({ role: 'user', content: contextoNasMensagens && m.contexto
        ? [{ type: 'text', text: CONTEXTO(m.contexto) }, { type: 'text', text: textoDoUsuario(m) }]
        : textoDoUsuario(m) });
    }
    else if (m.papel === 'aviso') msgs.push({ role: 'user', content: AVISO(m.texto) });
    else if (m.papel === 'assistente') {
      const nativo = m.nativo?.dialeto === 'anthropic' && Array.isArray(m.nativo.conteudo) ? (removerRaciocinio ? semRaciocinio(m.nativo.conteudo) : m.nativo.conteudo) : [];
      if (nativo.length) {
        msgs.push({ role: 'assistant', content: nativo }); // intacto: blocos de raciocínio voltam como vieram
      } else {
        const conteudo = [];
        if (m.texto) conteudo.push({ type: 'text', text: m.texto });
        for (const c of m.chamadas || []) conteudo.push({ type: 'tool_use', id: idAnthropic(c.id), name: c.nome, input: c.args || {} });
        if (conteudo.length) msgs.push({ role: 'assistant', content: conteudo });
      }
    } else if (m.papel === 'ferramentas') {
      // Todos os resultados de uma rodada numa única mensagem.
      msgs.push({ role: 'user', content: m.resultados.map((r) => ({ type: 'tool_result', tool_use_id: idAnthropic(r.id), content: r.conteudo, ...(r.erro ? { is_error: true } : {}) })) });
    }
  }
  return msgs;
}

async function chamarAnthropic({ modelo, chave, baseUrl, esforco, sistemaFixo, sistemaVariavel, historico, ferramentas, contextoNasMensagens = false, prazoMs = PRAZO_MS, fetch, log, aoEvento = null, sinal = null }) {
  const prazo = AbortSignal.any([AbortSignal.timeout(prazoMs), ...(sinal ? [sinal] : [])]);
  const client = new Anthropic({ apiKey: chave, ...(baseUrl ? { baseURL: baseUrl } : {}), timeout: TEMPO_MS, maxRetries: 2, fetch: semRedirecionar(fetch) });
  const fallback = COM_FALLBACK.test(modelo);
  const vinculo = RACIOCINIO_PADRAO.test(modelo);
  const betas = [...(fallback ? ['server-side-fallback-2026-07-01'] : []), ...(vinculo ? [BETA_VINCULO] : [])];
  const adaptativo = vinculo || RACIOCINIO_ADAPTATIVO.test(modelo);
  const nivel = esforcoAnthropic(modelo, esforco);
  const corpo = (removerRaciocinio) => ({
    model: modelo,
    max_tokens: aoEvento ? LIMITE_SAIDA_AO_VIVO : LIMITE_SAIDA,
    // Ordem estável para o cache: ferramentas → instruções fixas (com marca de cache) → conversa.
    // Com o contexto nas mensagens, o system não muda entre chamadas: a conversa só cresce (append-only).
    system: [
      { type: 'text', text: sistemaFixo, cache_control: { type: 'ephemeral' } },
      ...(contextoNasMensagens || !sistemaVariavel ? [] : [{ type: 'text', text: sistemaVariavel }]),
    ],
    cache_control: { type: 'ephemeral' },
    ...(ferramentas.length ? { tools: ferramentas.map((f) => ({ name: f.nome, description: f.descricao, input_schema: f.parametros })), tool_choice: { type: 'auto' } } : {}),
    messages: historicoAnthropic(historico, { contextoNasMensagens, removerRaciocinio }),
    ...(nivel ? { output_config: { effort: nivel } } : {}),
    ...(adaptativo ? { thinking: { type: 'adaptive', display: 'summarized', ...(vinculo ? { block_binding: { prefix_mismatch_behavior: 'drop_block' } } : {}) } } : {}),
    ...(betas.length ? { betas } : {}),
    ...(fallback ? { fallbacks: 'default' } : {}),
  });
  async function pedido(removerRaciocinio) {
    if (!aoEvento) return client.beta.messages.create(corpo(removerRaciocinio), { signal: prazo });
    const fluxo = client.beta.messages.stream(corpo(removerRaciocinio), { signal: prazo });
    for await (const ev of fluxo) {
      if (ev.type === 'content_block_start') {
        if (ev.content_block.type === 'thinking') aoEvento({ tipo: 'pensamento', texto: '' });
        else if (ev.content_block.type === 'tool_use') aoEvento({ tipo: 'preparando', nome: ev.content_block.name });
      } else if (ev.type === 'content_block_delta') {
        if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) aoEvento({ tipo: 'pensamento', texto: ev.delta.thinking });
        else if (ev.delta.type === 'text_delta' && ev.delta.text) aoEvento({ tipo: 'texto', texto: ev.delta.text });
      } else if (ev.type === 'content_block_stop') aoEvento({ tipo: 'fim_bloco' });
    }
    return fluxo.finalMessage();
  }
  let r;
  try {
    try {
      r = await pedido(false);
    } catch (e) {
      // Último recurso: o provedor ainda recusou um bloco de raciocínio do histórico. Repete UMA vez sem os blocos
      // de raciocínio (texto e chamadas de ferramenta continuam); a resposta sai sem aquele raciocínio anterior.
      if (!(e instanceof Anthropic.BadRequestError && /thinking/i.test(e.message) && /signature/i.test(e.message))) throw e;
      log?.warn?.({ modelo }, 'IA: blocos de raciocínio recusados pela Anthropic; repetindo sem eles');
      aoEvento?.({ tipo: 'recomeco' });
      r = await pedido(true);
    }
  } catch (e) {
    paradaPedida(sinal);
    if (e instanceof Anthropic.APIConnectionError || e instanceof Anthropic.APIUserAbortError) throw new ErroIA('Sem resposta do provedor Anthropic (rede ou tempo esgotado). Tente de novo.');
    if (e instanceof Anthropic.APIError) throw new ErroIA(mensagemDeErro(e.status, e.error, 'Anthropic'));
    // Transmitida, a queda no meio da resposta não vira APIError. Nada desta etapa foi executado.
    if (aoEvento) { log?.error?.(e); throw new ErroIA('A conexão com o provedor Anthropic caiu no meio da resposta. Tente de novo.'); }
    throw e;
  }
  // Monitoramento: blocos de raciocínio que a API descartou (só contagem e motivo, nunca conteúdo).
  const descartes = (r.input_transformations || []).filter((t) => t?.type === 'thinking_dropped');
  if (descartes.length) log?.info?.({ modelo, descartados: descartes.length, motivos: [...new Set(descartes.map((t) => t.reason))] }, 'IA: raciocínio anterior descartado pela API');
  // Recusa no meio da resposta com modelo de reserva: o raciocínio e os pedidos de ferramenta de antes do último
  // bloco "fallback" são do modelo que desistiu. A documentação manda não devolvê-los, e eles não são executados.
  const troca = r.content.findLastIndex((b) => b.type === 'fallback');
  const conteudo = r.content.filter((b, i) => i > troca || !['tool_use', 'thinking', 'redacted_thinking', 'connector_text'].includes(b.type));
  const texto = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  const chamadas = conteudo.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, nome: b.name, args: b.input && typeof b.input === 'object' ? b.input : {} }));
  const fim = r.stop_reason === 'tool_use' && chamadas.length ? 'ferramentas'
    : r.stop_reason === 'refusal' ? 'recusa' : ['end_turn', 'stop_sequence'].includes(r.stop_reason) ? 'fim' : 'limite'; // max_tokens, janela cheia…
  // Cortada no meio de um pedido de ferramenta: ele não é executado nem volta ao modelo (exigiria um resultado).
  const cortada = fim !== 'ferramentas' && chamadas.length > 0;
  return {
    texto, chamadas: cortada ? [] : chamadas, fim,
    // A resposta inteira volta na próxima chamada (inclusive blocos de raciocínio e de fallback).
    nativo: cortada ? null : { dialeto: 'anthropic', modelo: r.model, conteudo },
    uso: { entrada: r.usage?.input_tokens ?? null, saida: r.usage?.output_tokens ?? null, cache: r.usage?.cache_read_input_tokens ?? null },
    modeloUsado: r.model,
  };
}

// ---------------------------------------------------------------- Formato OpenAI (Chat Completions)
// Modelos que escrevem o raciocínio dentro da própria resposta, entre <think> e </think> (MiniMax e vários abertos):
// separa os dois, também quando a marca chega cortada entre dois pedaços da transmissão.
export function separadorDeRaciocinio(aoPensar, aoEscrever) {
  let modo = 'inicio'; // inicio → pensando → escrevendo ("<think>" citado no meio de um texto é texto)
  let resto = '';
  const passar = (final) => {
    if (modo === 'inicio') {
      const t = resto.trimStart();
      if (t.startsWith('<think>')) { modo = 'pensando'; resto = t.slice(7); } else if (!final && '<think>'.startsWith(t)) return; else modo = 'escrevendo';
    }
    if (modo === 'pensando') {
      const i = resto.indexOf('</think>');
      // Segura só o pedaço do fim que ainda pode virar a marca.
      let segura = 0;
      if (i < 0 && !final) for (let n = Math.min(7, resto.length); n > 0 && !segura; n--) if ('</think>'.startsWith(resto.slice(-n))) segura = n;
      const pensado = i >= 0 ? resto.slice(0, i) : resto.slice(0, resto.length - segura);
      if (pensado) aoPensar(pensado);
      if (i < 0) { resto = segura ? resto.slice(-segura) : ''; return; }
      modo = 'escrevendo'; resto = resto.slice(i + 8).trimStart();
    }
    if (resto) { aoEscrever(resto); resto = ''; }
  };
  return { mandar(t) { resto += t; passar(false); }, fim() { passar(true); } };
}

// OpenRouter: os pedaços do raciocínio precisam voltar montados, na ordem, na próxima chamada.
function juntarDetalhes(lista, novos) {
  for (const d of novos || []) {
    const igual = lista.findLast((x) => x.index === d.index && x.type === d.type);
    if (!igual || d.index === undefined) { lista.push({ ...d }); continue; }
    for (const k of ['text', 'summary', 'data']) if (typeof d[k] === 'string') igual[k] = `${igual[k] || ''}${d[k]}`;
    for (const k of ['signature', 'id', 'format']) if (d[k]) igual[k] = d[k];
  }
}

function historicoOpenAI(historico, { devolverRaciocinio, provedor }) {
  const msgs = [];
  for (const m of historico) {
    if (m.papel === 'usuario') msgs.push({ role: 'user', content: textoDoUsuario(m) });
    else if (m.papel === 'aviso') msgs.push({ role: 'user', content: AVISO(m.texto) });
    else if (m.papel === 'assistente') {
      const msg = { role: 'assistant', content: m.texto || '' };
      if (m.chamadas?.length) msg.tool_calls = m.chamadas.map((c) => ({ id: c.id, type: 'function', function: { name: c.nome, arguments: JSON.stringify(c.args || {}) } }));
      if (devolverRaciocinio && m.nativo?.dialeto === 'openai' && m.nativo.raciocinio) msg.reasoning_content = m.nativo.raciocinio;
      if (provedor === 'openrouter' && m.nativo?.detalhes?.length) msg.reasoning_details = m.nativo.detalhes;
      // Quem raciocina dentro do texto espera receber de volta do mesmo jeito.
      if (m.nativo?.noTexto && m.chamadas?.length) msg.content = `<think>${m.nativo.raciocinio}</think>\n${msg.content}`;
      if (!msg.content && !msg.tool_calls) continue;
      if (!msg.content && msg.tool_calls) msg.content = null;
      msgs.push(msg);
    } else if (m.papel === 'ferramentas') {
      for (const r of m.resultados) msgs.push({ role: 'tool', tool_call_id: r.id, content: r.erro ? `ERRO: ${r.conteudo}` : r.conteudo });
    }
  }
  return msgs;
}

const NIVEL_OPENAI = /^(gpt-[5-9]|o\d)/;
// O modelo aceita escolher a profundidade do raciocínio? (A tela só oferece quando a escolha chega ao provedor.)
export const aceitaNivel = (provedor, modelo) => (provedor === 'anthropic' ? !!esforcoAnthropic(modelo, 'high') : provedor === 'openai' ? NIVEL_OPENAI.test(modelo) : provedor === 'openrouter');
// Motivos que dizem "a resposta terminou". Qualquer outro (length, insufficient_system_resource, network_error, nenhum…)
// é resposta cortada: uma ferramenta pedida nela pode estar pela metade e não é executada.
const TERMINOU = new Set(['stop', 'tool_calls', 'function_call', 'tool_use', 'end_turn', 'stop_sequence', 'eos']);

const textoDe = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : '');

// Lê a transmissão (Server-Sent Events) e devolve a resposta montada no mesmo formato da resposta comum.
async function lerFluxoOpenAI(corpo, aoEvento, nomeProvedor) {
  const msg = { content: '', reasoning_content: '', tool_calls: [], reasoning_details: [] };
  let motivo = null; let modelo = null; let uso = null; let terminou = false; let pendente = '';
  const porIndice = new Map();
  const visivel = separadorDeRaciocinio((t) => aoEvento({ tipo: 'pensamento', texto: t }), (t) => aoEvento({ tipo: 'texto', texto: t }));
  const linha = (l) => {
    if (!l.startsWith('data:')) return;
    const bruto = l.slice(5).trim();
    if (bruto === '[DONE]') { terminou = true; return; }
    let d; try { d = JSON.parse(bruto); } catch { return; }
    if (d.error) throw new ErroIA(mensagemDeErro(Number(d.error.code) || 0, d, nomeProvedor));
    modelo ||= d.model; uso = d.usage || uso;
    const e = d.choices?.[0];
    if (!e) return;
    if (e.finish_reason) motivo = e.finish_reason;
    const x = e.delta || {};
    const pensado = x.reasoning_content || (typeof x.reasoning === 'string' ? x.reasoning : '');
    if (pensado) { msg.reasoning_content += pensado; aoEvento({ tipo: 'pensamento', texto: pensado }); }
    juntarDetalhes(msg.reasoning_details, x.reasoning_details);
    const escrito = textoDe(x.content);
    if (escrito) { msg.content += escrito; visivel.mandar(escrito); }
    for (const c of x.tool_calls || []) {
      const i = c.index ?? (c.id ? msg.tool_calls.length : Math.max(0, msg.tool_calls.length - 1));
      // Duas chamadas com o mesmo índice e ids diferentes são duas chamadas (há provedor que manda tudo com índice 0).
      let t = porIndice.get(i);
      if (!t || (c.id && t.id && c.id !== t.id)) { t = { id: '', function: { name: '', arguments: '' } }; msg.tool_calls.push(t); porIndice.set(i, t); }
      if (c.id) t.id = c.id;
      if (c.function?.name && !t.function.name) { t.function.name = c.function.name; aoEvento({ tipo: 'preparando', nome: c.function.name }); }
      if (typeof c.function?.arguments === 'string') t.function.arguments += c.function.arguments;
      else if (c.function?.arguments) t.function.arguments = JSON.stringify(c.function.arguments);
    }
  };
  const leitor = new TextDecoder();
  for await (const pedaco of corpo) {
    pendente += leitor.decode(pedaco, { stream: true });
    const linhas = pendente.split(/\r?\n/);
    pendente = linhas.pop();
    for (const l of linhas) linha(l);
  }
  if (pendente) linha(pendente);
  visivel.fim();
  // Acabou sem o sinal de fim: a resposta veio cortada, e uma ferramenta pedida pela metade não pode ser executada.
  if (!terminou && !motivo) throw new Error('fluxo interrompido');
  return { transmitida: true, model: modelo, usage: uso, choices: [{ message: msg, finish_reason: motivo }] };
}

async function chamarOpenAI({ provedor, modelo, chave, baseUrl, esforco, sistemaFixo, sistemaVariavel, historico, ferramentas, prazoMs = PRAZO_MS, fetch = globalThis.fetch, aoEvento = null, sinal = null }) {
  const prazo = AbortSignal.any([AbortSignal.timeout(prazoMs), ...(sinal ? [sinal] : [])]);
  const def = PROVEDORES[provedor] || PROVEDORES.personalizado;
  const base = (baseUrl || def.baseUrl).replace(/\/+$/, '');
  const corpo = {
    model: modelo,
    messages: [{ role: 'system', content: `${sistemaFixo}\n\n${sistemaVariavel}` }, ...historicoOpenAI(historico, { devolverRaciocinio: ['deepseek', 'moonshot'].includes(provedor), provedor })],
    ...(aoEvento ? { stream: true } : {}),
    ...(ferramentas.length ? { tools: ferramentas.map((f) => ({ type: 'function', function: { name: f.nome, description: f.descricao, parameters: f.parametros } })), tool_choice: 'auto' } : {}),
    ...(def.campoLimite ? { [def.campoLimite]: LIMITE_SAIDA } : {}),
    // Só os modelos de raciocínio da OpenAI aceitam o nível; os outros recusariam o pedido inteiro.
    ...(esforco && provedor === 'openai' && NIVEL_OPENAI.test(modelo) ? { reasoning_effort: esforco === 'max' || esforco === 'xhigh' ? 'high' : esforco } : {}),
    ...(esforco && provedor === 'openrouter' ? { reasoning: { effort: esforco } } : {}),
  };
  let resp; let dados;
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      resp = await semRedirecionar(fetch)(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: aoEvento ? 'text/event-stream' : 'application/json', Authorization: `Bearer ${chave}` },
        body: JSON.stringify(corpo), signal: aoEvento ? prazo : AbortSignal.any([prazo, AbortSignal.timeout(TEMPO_MS)]),
      });
    } catch {
      paradaPedida(sinal);
      if (tentativa === 0 && !prazo.aborted) { await new Promise((ok) => setTimeout(ok, 800)); continue; }
      throw new ErroIA(`Sem resposta do provedor ${def.nome} (rede ou tempo esgotado). Tente de novo.`);
    }
    if (aoEvento && resp.ok && /event-stream/i.test(resp.headers?.get?.('content-type') || '')) {
      try { dados = await lerFluxoOpenAI(resp.body, aoEvento, def.nome); } catch (e) {
        paradaPedida(sinal);
        if (e instanceof ErroApp) throw e;
        throw new ErroIA(`A conexão com o provedor ${def.nome} caiu no meio da resposta. Tente de novo.`);
      }
      break;
    }
    dados = await resp.json().catch(() => null);
    paradaPedida(sinal);
    // Modelo que não aceita o nível de raciocínio junto com ferramentas: repete sem ele, em vez de não responder.
    if (resp.status === 400 && (corpo.reasoning_effort || corpo.reasoning) && /reasoning/i.test(JSON.stringify(dados || ''))) { delete corpo.reasoning_effort; delete corpo.reasoning; tentativa = -1; continue; }
    if (resp.ok || !(resp.status === 429 || resp.status >= 500) || tentativa === 1) break;
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  if (!resp.ok) throw new ErroIA(mensagemDeErro(resp.status, dados, def.nome));
  const escolha = dados?.choices?.[0];
  if (!escolha?.message) throw new ErroIA(`O provedor ${def.nome} devolveu uma resposta em formato inesperado.`);
  const m = escolha.message;
  let raciocinio = m.reasoning_content || (typeof m.reasoning === 'string' ? m.reasoning : '') || '';
  let texto = textoDe(m.content);
  let noTexto = false;
  if (!raciocinio && /^\s*<think>/.test(texto)) {
    const partes = { pensado: '', escrito: '' };
    const s = separadorDeRaciocinio((t) => { partes.pensado += t; }, (t) => { partes.escrito += t; });
    s.mandar(texto); s.fim();
    raciocinio = partes.pensado.trim(); texto = partes.escrito; noTexto = true;
  }
  // Provedor que não transmite: a resposta inteira chega de uma vez.
  if (aoEvento && !dados.transmitida) { if (raciocinio) aoEvento({ tipo: 'pensamento', texto: raciocinio }); if (texto) aoEvento({ tipo: 'texto', texto }); }
  const chamadas = (m.tool_calls || []).filter((c) => c?.function?.name).map((c, i) => {
    let args = {}; let invalidos = false;
    // Há provedor que manda os argumentos já como objeto, não como texto.
    const bruto = c.function.arguments;
    try { args = typeof bruto === 'string' ? (bruto ? JSON.parse(bruto) : {}) : bruto ?? {}; if (!args || typeof args !== 'object' || Array.isArray(args)) { args = {}; invalidos = true; } } catch { invalidos = true; }
    return { id: c.id || `chamada_${Date.now()}_${i}`, nome: c.function.name, args, ...(invalidos ? { argsInvalidos: true } : {}) };
  });
  const motivo = escolha.finish_reason;
  const fim = motivo === 'content_filter' ? 'recusa' : TERMINOU.has(motivo) ? (chamadas.length ? 'ferramentas' : 'fim')
    // Alguns provedores não dizem o motivo: um texto vale; uma ferramenta, não.
    : !motivo && !chamadas.length ? 'fim' : 'limite';
  return {
    texto: texto.trim(), chamadas: fim === 'ferramentas' ? chamadas : [], fim,
    nativo: raciocinio || m.reasoning_details?.length ? { dialeto: 'openai', raciocinio, ...(noTexto ? { noTexto: true } : {}), ...(m.reasoning_details?.length ? { detalhes: m.reasoning_details } : {}) } : null,
    uso: { entrada: dados.usage?.prompt_tokens ?? null, saida: dados.usage?.completion_tokens ?? null, cache: dados.usage?.prompt_tokens_details?.cached_tokens ?? null },
    modeloUsado: dados.model || modelo,
  };
}

export async function chamarModelo(opcoes) {
  const def = PROVEDORES[opcoes.provedor];
  if (!def) throw new ErroApp(422, 'Provedor de IA desconhecido. Escolha outro em Assistente › Configurar.');
  return def.dialeto === 'anthropic' ? chamarAnthropic(opcoes) : chamarOpenAI(opcoes);
}

// ---------------------------------------------------------------- lista de modelos do provedor
// Modelos que não servem para conversar com ferramentas (embeddings, áudio, imagem, moderação…).
const FORA_DO_CHAT = /embed|whisper|tts|dall-?e|moderation|davinci|babbage|audio|realtime|transcribe|image|vision-preview|search|rerank|speech|ocr|sora|-instruct$/i;

// `created` costuma ser o número de segundos; há provedor que manda uma data em texto.
function criadoEm(m) {
  const d = m.created ? new Date(Number(m.created) * 1000) : null;
  if (d && !Number.isNaN(d.getTime())) return d.toISOString();
  return [m.created_at, m.created].find((x) => typeof x === 'string') || null;
}

export async function listarModelos({ provedor, chave, baseUrl, fetch: buscar }) {
  const def = PROVEDORES[provedor];
  if (!def) throw new ErroApp(422, 'Provedor de IA desconhecido.');
  if (!chave) throw new ErroApp(422, 'Informe a chave de API para carregar os modelos.');
  if (def.dialeto === 'anthropic') {
    const client = new Anthropic({ apiKey: chave, ...(baseUrl ? { baseURL: baseUrl } : {}), timeout: 20_000, maxRetries: 1, fetch: semRedirecionar(buscar) });
    const modelos = [];
    try {
      for await (const m of client.models.list({ limit: 100 })) {
        if (m.lifecycle === 'retired') continue;
        modelos.push({ id: m.id, nome: m.display_name || m.id, criadoEm: m.created_at || null, obsoleto: m.lifecycle === 'deprecated' });
      }
    } catch (e) {
      if (e instanceof Anthropic.APIConnectionError) throw new ErroIA('Sem resposta da Anthropic ao listar os modelos. Tente de novo.');
      if (e instanceof Anthropic.APIError) throw new ErroIA(mensagemDeErro(e.status, e.error, 'Anthropic'));
      throw e;
    }
    return modelos;
  }
  const base = (baseUrl || def.baseUrl).replace(/\/+$/, '');
  let resp;
  try {
    resp = await semRedirecionar(buscar)(`${base}/models`, { headers: { Accept: 'application/json', Authorization: `Bearer ${chave}` }, signal: AbortSignal.timeout(20_000) });
  } catch { throw new ErroIA(`Sem resposta do provedor ${def.nome} ao listar os modelos. Tente de novo.`); }
  const dados = await resp.json().catch(() => null);
  if (!resp.ok) throw new ErroIA(mensagemDeErro(resp.status, dados, def.nome));
  const lista = Array.isArray(dados?.data) ? dados.data : Array.isArray(dados?.models) ? dados.models : Array.isArray(dados) ? dados : [];
  return lista
    .map((m) => (typeof m === 'string' ? { id: m } : m))
    .filter((m) => m && typeof m.id === 'string' && !FORA_DO_CHAT.test(m.id))
    // OpenRouter informa os parâmetros aceitos: só entram os modelos que usam ferramentas (o assistente precisa delas).
    .filter((m) => !Array.isArray(m.supported_parameters) || m.supported_parameters.includes('tools'))
    .map((m) => ({ id: m.id, nome: m.name || m.display_name || m.id, criadoEm: criadoEm(m), obsoleto: false }))
    .sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')) || a.id.localeCompare(b.id))
    .slice(0, 400);
}
