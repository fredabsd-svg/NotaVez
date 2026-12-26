// Assistente de IA: a conversa. Cada conversa é de uma empresa; a resposta aparece ao vivo, com o raciocínio e cada
// consulta. A configuração (provedor, chave, modo de emissão) fica em assistente-config.js.
import { h, anexar, campo, aviso, moeda, icone, ICONES, semAcento, dataHora, peca } from '../ui.js';
import { api, apiAoVivo, ErroApi } from '../api.js';
import { estado, ir, entrarNaEmpresa } from '../app.js';
import { avatarEmpresa } from '../trocar-empresa.js';
import { ICONE_IA, ICONE_CLIPE, mensagem, trabalhoAoVivo, cartaoConfirmacao } from '../ia-partes.js';

const ICONE_MICROFONE = 'M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3M8 21h8';
const ICONE_ENVIAR = 'M12 19V5M6 11l6-6 6 6';
const ICONE_PARAR = 'M7 7h10v10H7z';
const ICONE_LIXEIRA = 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5';
const ICONE_FECHAR = 'M6 6l12 12M18 6L6 18';
const ICONE_HISTORICO = 'M3 12a9 9 0 109-9 9 9 0 00-6.4 2.6L3 8M3 3v5h5M12 7v5l3 2';
const ICONES_SUGESTAO = { ...ICONES, corrigir: ICONES.rascunho, grafico: 'M4 20V11M10 20V4M16 20v-7M2 20h20' };
// Arquivos aceitos no chat (o servidor confere de novo).
const ACEITOS = '.xlsx,.xlsm,.csv,.tsv,.pdf,.docx,.txt,.md,.xml,.json';
const LIMITE_TOTAL = 3 * 1024 * 1024;
const MAX_ARQUIVOS = 5;
const RETOMAR_MS = 12 * 3600_000; // ao abrir, volta à última conversa se ela é recente; senão, começa outra
const ACOMPANHAR_MS = 2_500;
const ESFORCOS = [['low', 'Rápido', 'Para consultas simples'], ['medium', 'Equilibrado', 'Bom para o dia a dia'], ['high', 'Profundo', 'Para emitir e tirar dúvidas fiscais']];
const NOME_ESFORCO = { low: 'Rápido', medium: 'Equilibrado', high: 'Profundo', xhigh: 'Muito profundo', max: 'Máximo' };

const tamanho = (b) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const paraBase64 = (arquivo) => new Promise((ok, falha) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || '');
  r.onerror = () => falha(new Error(`Não foi possível ler ${arquivo.name}.`));
  r.readAsDataURL(arquivo);
});
// A última conversa aberta, por empresa: ao trocar de empresa, cada uma volta à sua.
const chaveUltima = () => `nss-ia-conversa:${estado.conta?.usuarioId || ''}:${estado.conta?.prestadorId || ''}`;
const lembrar = (id) => { try { if (id) localStorage.setItem(chaveUltima(), id); else localStorage.removeItem(chaveUltima()); } catch { /* sem armazenamento */ } };
const ultimaLembrada = () => { try { return localStorage.getItem(chaveUltima()); } catch { return null; } };
// O aviso "ainda está respondendo" é para versões antigas do app: aqui aparece o andamento.
const semAvisoDeEspera = (c) => (c ? { ...c, itens: c.itens.filter((i) => !i.respondendo) } : c);
// Emissões confirmadas no chat que ainda esperam a Receita (contadas: pode haver mais de um cartão).
let emissoesNoChat = 0;
const nomeModelo = (id) => String(id || '').split('/').pop().replace(/^claude-/, 'Claude ').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/ (\p{L})/gu, (m) => m.toUpperCase());

function telaSemConfig() {
  return {
    titulo: 'Assistente', aba: 'assistente',
    node: h('div', {},
      h('section', { class: 'vazio ia-boas-vindas' }, peca('assistente'),
        h('h2', { class: 'vazio-titulo' }, 'Assistente fiscal com IA'),
        h('p', {}, 'Converse em português para emitir notas, tirar dúvidas de tributação (ISS, Simples, MEI, Presumido, retenções, IBS/CBS) e consultar o faturamento. O assistente lê os dados da empresa e usa as mesmas regras do app.'),
        h('p', { class: 'suave' }, 'Funciona com Anthropic (Claude), OpenAI, xAI (Grok), OpenRouter, DeepSeek, Qwen, Kimi, GLM, MiniMax, Doubao, ERNIE e outros compatíveis. Você usa a sua própria chave de API.'),
        h('a', { class: 'btn btn-primario', href: '#/assistente/configurar' }, 'Configurar o assistente'))),
  };
}

export async function tela({ id } = {}) {
  const alvo = id || ultimaLembrada();
  const [abertura, lembrada] = await Promise.all([api('GET', '/api/ia/abertura'),
    alvo ? api('GET', `/api/ia/conversas/${encodeURIComponent(alvo)}`).then((r) => r.conversa).catch((e) => { if (e instanceof ErroApi && e.status === 404) return null; throw e; }) : null]);
  const { config, sugestoes } = abertura;
  if (!config.configurado) return telaSemConfig();
  const empresa = estado.conta?.prestadorId ? { id: estado.conta.prestadorId, nome: estado.conta.empresaNome || 'esta empresa' } : null;
  const vazia = () => ({ id: null, titulo: 'Nova conversa', empresaId: empresa?.id || null, itens: [], pendentes: [] });
  let { conversas, emOutrasEmpresas } = abertura;
  let conversa = lembrada && (id || lembrada.respondendo || Date.now() - Date.parse(lembrada.atualizadoEm) < RETOMAR_MS) ? lembrada : vazia();
  let ocupado = null; // { id, trabalho, comecou }: a resposta em andamento nesta tela
  // Conversa sem empresa (começada antes de cadastrar a primeira) continua em qualquer uma: a próxima mensagem a adota.
  const deOutra = () => !!conversa.id && !!conversa.empresaId && (conversa.empresaRemovida || conversa.empresaId !== (empresa?.id || null));
  if (conversa.id && !deOutra()) lembrar(conversa.id);

  const lista = h('div', { class: 'ia-chat', role: 'log', 'aria-live': 'off', 'aria-label': 'Conversa com o assistente' });
  const confirmacoes = h('div', { class: 'ia-pendentes' });
  const erro = h('div', { class: 'ia-erro', role: 'alert', hidden: true });
  const titulo = h('h2', { class: 'ia-titulo' });
  const mostrarErro = (texto, acao) => { erro.replaceChildren(h('p', {}, texto), ...(acao ? [acao] : [])); erro.hidden = false; };

  // ---------------- rolagem: acompanha a resposta enquanto a pessoa está no fim; se ela subiu para ler, não puxa
  const pagina = () => document.scrollingElement;
  let colado = true;
  const noFim = () => pagina().scrollHeight - window.innerHeight - window.scrollY < 120;
  const irAoFim = () => {
    colado = true; window.scrollTo(0, pagina().scrollHeight);
    // Confirmação mais alta que a tela: para no começo dela, onde estão o valor, o cliente e a empresa.
    const cartao = confirmacoes.firstElementChild;
    if (cartao && cartao.getBoundingClientRect().top < 0) { cartao.scrollIntoView({ block: 'start' }); colado = false; paraOFim.hidden = false; }
  };
  const acompanhar = () => { if (colado && telaNode.isConnected) window.scrollTo(0, pagina().scrollHeight); };
  const paraOFim = h('button', { class: 'ia-para-o-fim', type: 'button', hidden: true, 'aria-label': 'Ir para o fim da conversa', onclick: irAoFim }, icone('M12 5v14M6 13l6 6 6-6'));
  const aoRolar = () => { if (!telaNode.isConnected) { window.removeEventListener('scroll', aoRolar); return; } colado = noFim(); paraOFim.hidden = colado; };
  window.addEventListener('scroll', aoRolar, { passive: true });

  // ---------------- desenho da conversa
  function desenhar(recebida, { rolar = true } = {}) {
    const c = semAvisoDeEspera(recebida);
    conversa = c;
    erro.hidden = true;
    titulo.textContent = c.titulo;
    const contexto = { pendentes: c.pendentes, aoResponder: deOutra() ? null : (t) => enviarTexto(t) };
    if (!c.itens.length) lista.replaceChildren(inicioDaConversa());
    else lista.replaceChildren(...c.itens.map((i) => mensagem(i, contexto)));
    confirmacoes.replaceChildren(...(deOutra() ? [] : c.pendentes.map((n) => cartaoConfirmacao(n, { aoDecidir: decidirEmissao, aoCorrigir: corrigir }))));
    barraOutra.replaceChildren(...(deOutra() ? [avisoDeOutraEmpresa()] : []));
    form.hidden = deOutra(); rodape.hidden = deOutra();
    if (c.respondendo && !deOutra()) retomar(c);
    marcarHistorico();
    if (rolar) requestAnimationFrame(irAoFim);
  }

  function inicioDaConversa() {
    return h('div', { class: 'ia-vazio' },
      h('div', { class: 'ia-avatar grande', 'aria-hidden': 'true' }, icone(ICONE_IA)),
      h('p', { class: 'ia-vazio-titulo' }, empresa ? `O que vamos resolver na ${empresa.nome}?` : 'O que vamos resolver?'),
      h('div', { class: 'ia-sugestoes' }, sugestoes.map((s) => h('button', { class: 'ia-sugestao', type: 'button',
        onclick: () => { if (s.enviar) enviarTexto(s.mensagem, s.titulo); else escrever(s.mensagem); } },
      icone(ICONES_SUGESTAO[s.icone] || ICONE_IA), h('span', {}, h('strong', {}, s.titulo), s.detalhe ? h('span', { class: 'ia-sugestao-detalhe' }, s.detalhe) : null)))));
  }

  // Continuar aqui seria emitir pela empresa errada: ou a pessoa abre a empresa da conversa, ou começa outra.
  function avisoDeOutraEmpresa() {
    const botao = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
      botao.disabled = true;
      try { await entrarNaEmpresa(conversa.empresaId, `/assistente/${encodeURIComponent(conversa.id)}`); } catch (e) { aviso(e.message); botao.disabled = false; }
    } }, `Abrir ${conversa.empresaNome || 'a empresa'} e continuar`);
    return h('section', { class: 'cartao ia-outra-empresa' },
      h('p', {}, conversa.empresaRemovida ? 'A empresa desta conversa não está mais na sua conta. Você ainda pode ler o que foi feito.' : [h('strong', {}, `Esta conversa é da empresa ${conversa.empresaNome || 'sem nome'}. `), empresa ? `Agora está aberta a ${empresa.nome}.` : 'Nenhuma empresa está aberta.']),
      h('div', { class: 'ia-outra-acoes' }, conversa.empresaRemovida || !conversa.empresaId ? null : botao, h('button', { class: 'btn', type: 'button', onclick: () => novaConversa() }, 'Nova conversa')));
  }

  // ---------------- trocar de conversa sem recarregar a tela
  const endereco = (c, substituir) => { const url = c ? `#/assistente/${encodeURIComponent(c)}` : '#/assistente'; if (location.hash !== url) history[substituir ? 'replaceState' : 'pushState']({ ...history.state }, '', url); };
  function novaConversa() {
    painelCelular.close?.();
    pedidoAbrir++; calarDitado();
    lembrar(null); ocupado = null; colado = true;
    endereco(null); desenhar(vazia(), { rolar: false }); atualizarBotao(); window.scrollTo(0, 0); entrada.focus();
  }
  // A última escolha vence: a resposta atrasada de uma conversa tocada antes não troca a tela.
  let pedidoAbrir = 0;
  async function abrir(c) {
    painelCelular.close?.();
    const meu = ++pedidoAbrir;
    const vale = () => meu === pedidoAbrir && telaNode.isConnected;
    if (c.id !== conversa.id) calarDitado();
    if (c.empresaId !== (empresa?.id || null) && c.empresaNome) { try { await entrarNaEmpresa(c.empresaId, `/assistente/${encodeURIComponent(c.id)}`); } catch (e) { aviso(e.message); } return; }
    if (c.id === conversa.id) return;
    lista.setAttribute('aria-busy', 'true');
    try {
      const r = await api('GET', `/api/ia/conversas/${encodeURIComponent(c.id)}`);
      if (!vale()) return;
      ocupado = null; endereco(c.id); lembrar(c.id); desenhar(r.conversa); atualizarBotao();
    } catch (e) { if (vale()) aviso(e.message); } finally { lista.removeAttribute('aria-busy'); }
  }
  async function apagar(c) {
    if (!confirm(`Apagar a conversa "${c.titulo}"? As notas criadas ou emitidas continuam no app.`)) return;
    try { await api('DELETE', `/api/ia/conversas/${encodeURIComponent(c.id)}`); } catch (e) { aviso(e.message); return; }
    conversas = conversas.filter((x) => x.id !== c.id); if (todas) todas = todas.filter((x) => x.id !== c.id);
    if (c.id === conversa.id) novaConversa();
    desenharHistorico();
  }

  // ---------------- histórico: as conversas desta empresa e, à parte, as das outras
  let todas = null; let verOutras = false; let termo = '';
  const paineis = [];
  const DIA = 86400_000;
  function periodo(em) {
    const meiaNoite = new Date(); meiaNoite.setHours(0, 0, 0, 0);
    const t = Date.parse(em);
    return t >= meiaNoite.getTime() ? 'Hoje' : t >= meiaNoite.getTime() - DIA ? 'Ontem' : t >= meiaNoite.getTime() - 7 * DIA ? 'Últimos 7 dias' : 'Mais antigas';
  }
  const linhaConversa = (c) => h('li', { class: 'ia-conversa', dataset: { id: c.id } },
    h('a', { href: `#/assistente/${encodeURIComponent(c.id)}`, title: `${c.titulo}\n${dataHora(c.atualizadoEm)}`, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); abrir(c); } }, c.titulo),
    h('button', { class: 'ia-conversa-apagar', type: 'button', 'aria-label': `Apagar a conversa ${c.titulo}`, title: 'Apagar', onclick: () => apagar(c) }, icone(ICONE_LIXEIRA)));
  function gruposDoHistorico() {
    const t = semAcento(termo).trim();
    const combina = (c) => !t || semAcento(`${c.titulo} ${verOutras ? c.empresaNome || '' : ''}`).includes(t);
    const base = (verOutras ? (todas || []).filter((c) => c.empresaId !== (empresa?.id || null)) : conversas).filter(combina);
    const grupos = new Map();
    for (const c of base) { const k = verOutras ? c.empresaId || '-' : periodo(c.atualizadoEm); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(c); }
    if (!base.length) return [h('p', { class: 'suave ia-historico-vazio' }, t ? 'Nenhuma conversa com esse texto.' : 'As conversas desta empresa aparecem aqui.')];
    return [...grupos].map(([k, cs]) => h('section', {},
      verOutras ? h('h3', { class: 'ia-historico-empresa' }, cs[0].empresaNome ? avatarEmpresa({ id: k, nome: cs[0].empresaNome }) : null, h('span', {}, cs[0].empresaNome || (k === '-' ? 'Sem empresa' : 'Empresa removida'))) : h('h3', {}, k),
      h('ul', {}, cs.map(linhaConversa))));
  }
  function criarPainel() {
    const corpo = h('div', { class: 'ia-historico-lista' });
    const busca = h('input', { type: 'search', class: 'ia-historico-busca', placeholder: 'Buscar conversa', 'aria-label': 'Buscar conversa', oninput: (e) => { termo = e.target.value; desenharHistorico(); } });
    const alternar = h('button', { class: 'ia-historico-outras', type: 'button', onclick: async () => {
      verOutras = !verOutras; termo = ''; for (const p of paineis) p.busca.value = '';
      if (verOutras && !todas) { try { todas = (await api('GET', '/api/ia/conversas?todas=1')).conversas; } catch (e) { verOutras = false; aviso(e.message); } }
      desenharHistorico();
    } });
    const el = h('div', { class: 'ia-historico' }, h('button', { class: 'btn ia-nova', type: 'button', onclick: () => novaConversa() }, icone(ICONES.mais), 'Nova conversa'), busca, corpo, alternar);
    paineis.push({ el, corpo, busca, alternar });
    return el;
  }
  function desenharHistorico() {
    for (const p of paineis) {
      p.corpo.replaceChildren(...gruposDoHistorico());
      p.busca.hidden = !termo && (verOutras ? (todas || []).length : conversas.length) < 8;
      p.alternar.hidden = !verOutras && !emOutrasEmpresas;
      p.alternar.replaceChildren(icone(verOutras ? 'M15 6l-6 6 6 6' : ICONES.empresa), verOutras ? `Voltar para ${empresa?.nome || 'esta empresa'}` : `Conversas de outras empresas (${emOutrasEmpresas})`);
    }
    marcarHistorico();
  }
  const marcarHistorico = () => { for (const p of paineis) for (const li of p.corpo.querySelectorAll('.ia-conversa')) { const a = li.firstElementChild; if (li.dataset.id === conversa.id) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); } };
  const painelCelular = h('dialog', { class: 'troca ia-painel', 'aria-label': 'Conversas' },
    h('div', { class: 'troca-topo' }, h('h2', { tabindex: '-1', autofocus: true }, 'Conversas'), h('button', { class: 'troca-fechar', type: 'button', 'aria-label': 'Fechar', onclick: () => painelCelular.close() }, icone(ICONE_FECHAR))),
    criarPainel());
  painelCelular.addEventListener('click', (e) => { if (e.target === painelCelular) painelCelular.close(); });
  const lateral = h('aside', { class: 'ia-lateral', 'aria-label': 'Conversas' }, h('h2', { class: 'visualmente-oculto' }, 'Conversas'), criarPainel());
  function subirNoHistorico(c) {
    const linha = { id: c.id, titulo: c.titulo, empresaId: c.empresaId, empresaNome: c.empresaNome, atualizadoEm: c.atualizadoEm || new Date().toISOString() };
    conversas = [linha, ...conversas.filter((x) => x.id !== c.id)];
    desenharHistorico();
  }

  // ---------------- confirmação de emissão
  async function decidirEmissao(n, emitir) {
    erro.hidden = true;
    const c = conversa.id;
    // Nota a caminho da Receita: como na tela de revisão, o app não troca de empresa até a resposta.
    if (emitir) { emissoesNoChat++; estado.emitindo = true; }
    try {
      // `revisao`: identifica o que este cartão mostrava. Se a nota mudou, o servidor recusa e o cartão é redesenhado.
      const r = await api('POST', `/api/ia/conversas/${c}/emissao`, { notaId: n.id, revisao: n.revisao, emitir });
      if (conversa.id === c && telaNode.isConnected) {
        desenhar(r.conversa);
        // O cartão saiu da tela: o foco vai para o resultado, e o leitor de tela o ouve.
        const fim = lista.lastElementChild;
        if (fim) { fim.tabIndex = -1; fim.focus({ preventScroll: true }); document.getElementById('anuncio').textContent = r.conversa.itens.at(-1)?.texto || ''; }
      }
      if (r.resultado?.situacao === 'emitida') aviso('NFS-e emitida.');
      else if (r.resultado) aviso(r.resultado.mensagem || `Situação: ${r.resultado.situacao}`, 7000);
      estado.inicio = null;
    } catch (e) {
      // Resposta perdida no meio da emissão: a nota pode ter saído. Nunca dizer que não saiu, nem oferecer emitir de novo às cegas.
      const incerto = emitir && (e.status === 0 || e.status >= 500);
      const texto = incerto ? 'A resposta se perdeu no caminho e a nota pode ter sido emitida. Não peça a emissão de novo: confira a situação dela em Notas.' : e.message;
      const naTela = () => telaNode.isConnected && conversa.id === c;
      if (naTela() && (incerto || e.dados?.codigo === 'RESUMO_ANTIGO')) {
        try { const atual = await api('GET', `/api/ia/conversas/${c}`); if (naTela()) desenhar(atual.conversa); } catch { /* sem conexão: o aviso abaixo já orienta */ }
      }
      // Depois do redesenho, que limpa os avisos. A pessoa saiu daqui: o erro não pode sumir.
      if (naTela()) mostrarErro(texto); else aviso(texto, 7000);
    } finally { if (emitir && !--emissoesNoChat) estado.emitindo = false; }
  }
  const corrigir = (n) => escrever(`Na nota de ${moeda(n.valor)} para ${String(n.cliente).replace(/ \(.*\)$/, '')}, mude `);

  // ---------------- anexos: clipe, arrastar e soltar, colar
  let anexos = [];
  const chips = h('ul', { class: 'ia-anexos ia-anexos-novos', 'aria-label': 'Arquivos para enviar', hidden: true });
  function desenharChips() {
    chips.hidden = !anexos.length;
    chips.replaceChildren(...anexos.map((a, i) => h('li', {}, icone(ICONE_CLIPE), h('span', {}, a.name), h('span', { class: 'ia-anexo-detalhe' }, tamanho(a.size)),
      h('button', { type: 'button', class: 'ia-anexo-remover', 'aria-label': `Remover ${a.name}`, onclick: () => {
        anexos.splice(i, 1); desenharChips();
        // O botão tocado saiu da tela: o foco vai para o próximo "Remover" (ou o anterior), ou para "Anexar".
        const restantes = chips.querySelectorAll('.ia-anexo-remover');
        (restantes[Math.min(i, restantes.length - 1)] || clipe).focus();
      } }, '×'))));
    atualizarBotao();
  }
  function adicionar(arquivos) {
    for (const f of Array.from(arquivos || [])) {
      const ext = (f.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
      if (ext === 'xls' || ext === 'doc') { aviso(`${f.name}: salve como .${ext}x no ${ext === 'xls' ? 'Excel' : 'Word'} e envie de novo.`, 6000); continue; }
      if (!ACEITOS.split(',').includes(`.${ext}`)) { aviso(`${f.name}: envie Excel (.xlsx), CSV, PDF, Word (.docx), XML ou texto.`, 6000); continue; }
      if (anexos.length >= MAX_ARQUIVOS) { aviso(`Até ${MAX_ARQUIVOS} arquivos por mensagem.`); break; }
      if (anexos.reduce((t, a) => t + a.size, 0) + f.size > LIMITE_TOTAL) { aviso('Os arquivos de uma mensagem podem somar até 3 MB.', 6000); continue; }
      anexos.push(f);
    }
    desenharChips();
    entrada.focus();
  }
  const seletor = h('input', { type: 'file', multiple: true, accept: ACEITOS, hidden: true, onchange: (e) => { adicionar(e.target.files); e.target.value = ''; } });
  const clipe = h('button', { class: 'ia-ferramenta', type: 'button', title: 'Anexar Excel, PDF, Word, XML ou texto', 'aria-label': 'Anexar arquivo', onclick: () => seletor.click() }, icone(ICONE_CLIPE), h('span', {}, 'Anexar'));

  // ---------------- microfone: ditado em português pelo próprio navegador
  const Reconhecimento = window.SpeechRecognition || window.webkitSpeechRecognition;
  let ditado = null;
  // Desliga o microfone sem deixar um resultado atrasado escrever de novo na caixa.
  const calarDitado = () => { if (ditado) { ditado.onresult = null; ditado.abort(); } };
  const rotuloMicrofone = h('span', {}, 'Falar');
  // O nome que o leitor de tela e o controle por voz usam começa pelo texto que se vê.
  const rotularMicrofone = (visivel, acao) => { rotuloMicrofone.textContent = visivel; microfone.setAttribute('aria-label', `${visivel}: ${acao}`); };
  const microfone = h('button', { class: 'ia-ferramenta', type: 'button', title: 'Falar em vez de digitar', 'aria-label': 'Falar: ditar mensagem pelo microfone', 'aria-pressed': 'false', hidden: !Reconhecimento,
    onclick: () => {
      if (ditado) { ditado.stop(); return; }
      ditado = new Reconhecimento();
      // Saiu da conversa: o microfone não continua ligado. Trocar de empresa redesenha a tela sem mudar o endereço.
      window.addEventListener('hashchange', calarDitado);
      const vigia = new MutationObserver(() => { if (!entrada.isConnected) calarDitado(); });
      vigia.observe(document.body, { childList: true, subtree: true });
      const soltar = () => { window.removeEventListener('hashchange', calarDitado); vigia.disconnect(); };
      ditado.lang = 'pt-BR'; ditado.interimResults = true; ditado.continuous = true;
      const antes = entrada.value ? `${entrada.value.replace(/\s+$/, '')} ` : '';
      let final = '';
      ditado.onresult = (ev) => {
        let parcial = '';
        for (let k = ev.resultIndex; k < ev.results.length; k++) {
          if (ev.results[k].isFinal) final += ev.results[k][0].transcript; else parcial += ev.results[k][0].transcript;
        }
        entrada.value = `${antes}${final}${parcial}`.replace(/\s{2,}/g, ' ');
        ajustarEntrada();
      };
      ditado.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') aviso('Permita o uso do microfone para este site nas configurações do navegador.', 6000);
        else if (ev.error !== 'aborted' && ev.error !== 'no-speech') aviso('O ditado parou. Toque no microfone para falar de novo.');
      };
      ditado.onend = () => { ditado = null; microfone.classList.remove('gravando'); rotularMicrofone('Falar', 'ditar mensagem pelo microfone'); microfone.setAttribute('aria-pressed', 'false'); soltar(); if (document.body.contains(entrada)) entrada.focus(); };
      try { ditado.start(); microfone.classList.add('gravando'); rotularMicrofone('Ouvindo…', 'parar o ditado'); microfone.setAttribute('aria-pressed', 'true'); } catch { ditado = null; soltar(); }
    } }, icone(ICONE_MICROFONE), rotuloMicrofone);

  // ---------------- modelo e raciocínio, num painel só
  const rotuloModelo = h('span', {});
  const mostrarModelo = () => { rotuloModelo.textContent = [nomeModelo(config.modelo).replace(/^Claude /, ''), NOME_ESFORCO[config.raciocinio?.nivel]].filter(Boolean).join(' · '); };
  const botaoModelo = h('button', { class: 'ia-ferramenta ia-modelo', type: 'button', title: 'Modelo de IA e profundidade do raciocínio', onclick: () => abrirModelo() }, rotuloModelo, icone('M6 9l6 6 6-6'));
  function abrirModelo() {
    const cModelo = campo({ rotulo: 'Modelo', valor: config.modelo, opcoes: [[config.modelo, nomeModelo(config.modelo)]] });
    const estadoLista = h('p', { class: 'suave', role: 'status' }, 'Carregando os modelos da sua conta…');
    const { ajustavel, nivel: atual } = config.raciocinio || { ajustavel: false, nivel: '' };
    const niveis = !atual || ESFORCOS.some(([v]) => v === atual) ? ESFORCOS : [...ESFORCOS, [atual, NOME_ESFORCO[atual], 'Escolhido na configuração']];
    const grupo = h('fieldset', { class: 'ia-niveis' }, h('legend', {}, 'Raciocínio'), niveis.map(([v, t, d]) => h('label', {}, h('input', { type: 'radio', name: 'ia-nivel', value: v, checked: v === atual }), h('span', {}, h('strong', {}, t), h('span', {}, d)))));
    if (!ajustavel) grupo.replaceChildren(h('legend', {}, 'Raciocínio'), h('p', { class: 'suave' }, 'Neste provedor, a profundidade é a do próprio modelo.'));
    const falha = h('p', { class: 'erro-campo', role: 'alert', hidden: true });
    const salvar = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
      const esforco = d.querySelector('input[name="ia-nivel"]:checked')?.value || atual;
      if (cModelo.entrada.value === config.modelo && esforco === atual) { d.close(); return; }
      salvar.disabled = true;
      try { const r = await api('PUT', '/api/ia/config/modelo', { modelo: cModelo.entrada.value, ...(esforco !== atual ? { esforco } : {}) }); Object.assign(config, r.config); mostrarModelo(); d.close(); } catch (e) { falha.textContent = e.message; falha.hidden = false; salvar.disabled = false; }
    } }, 'Usar');
    const d = h('dialog', { class: 'ia-dialogo', 'aria-labelledby': 'ia-modelo-titulo' }, h('h2', { id: 'ia-modelo-titulo' }, 'Modelo e raciocínio'), cModelo, estadoLista, grupo,
      ajustavel ? h('p', { class: 'suave' }, 'Quanto mais profundo, mais cuidadosa, mais demorada e mais cara é a resposta. A cobrança é da sua chave.') : null, falha,
      h('div', { class: 'ia-dialogo-acoes' }, h('a', { class: 'link', href: '#/assistente/configurar', onclick: () => d.close() }, 'Provedor, chave e emissão'), h('button', { class: 'btn btn-texto', type: 'button', onclick: () => d.close() }, 'Cancelar'), salvar));
    d.addEventListener('close', () => { d.remove(); botaoModelo.focus(); });
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    document.body.append(d); d.showModal();
    api('POST', '/api/ia/modelos', { provedor: config.provedor, baseUrl: config.baseUrl || '' }).then((r) => {
      const ids = r.modelos.length ? r.modelos.filter((m) => !m.obsoleto || m.id === config.modelo) : r.sugeridos.map((m) => ({ id: m, nome: m }));
      if (!ids.some((m) => m.id === config.modelo)) ids.unshift({ id: config.modelo, nome: nomeModelo(config.modelo) });
      const escolhido = cModelo.entrada.value;
      cModelo.entrada.replaceChildren(...ids.map((m) => h('option', { value: m.id, selected: m.id === escolhido }, m.nome && m.nome !== m.id ? m.nome : nomeModelo(m.id))));
      estadoLista.remove();
    }).catch((e) => { estadoLista.textContent = `Não foi possível carregar os modelos: ${e.message}`; });
  }

  // ---------------- caixa de mensagem
  const ajustarEntrada = () => { entrada.style.height = 'auto'; entrada.style.height = `${Math.min(entrada.scrollHeight + 2, 220)}px`; atualizarBotao(); };
  const entrada = h('textarea', { class: 'ia-entrada', rows: 1, maxlength: 8000, placeholder: 'Peça uma nota ou tire uma dúvida', 'aria-label': 'Mensagem para o assistente',
    oninput: () => ajustarEntrada(),
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!ocupado) form.requestSubmit(); }
      if (e.key === 'Escape' && ocupado) { e.preventDefault(); parar(); }
    },
    onpaste: (e) => { if (e.clipboardData?.files?.length) { e.preventDefault(); adicionar(e.clipboardData.files); } } });
  const enviar = h('button', { class: 'ia-enviar', type: 'submit', 'aria-label': 'Enviar' }, icone(ICONE_ENVIAR));
  function atualizarBotao() {
    const respondendo = !!ocupado;
    enviar.classList.toggle('parar', respondendo);
    enviar.setAttribute('aria-label', respondendo ? 'Parar a resposta' : 'Enviar');
    enviar.title = respondendo ? 'Parar (Esc)' : 'Enviar (Enter)';
    enviar.replaceChildren(icone(respondendo ? ICONE_PARAR : ICONE_ENVIAR));
    enviar.disabled = respondendo ? !!ocupado.parando : !entrada.value.trim() && !anexos.length;
  }
  function escrever(texto) { entrada.value = texto; ajustarEntrada(); entrada.focus(); entrada.setSelectionRange(texto.length, texto.length); }
  // Sugestões e respostas prontas vão direto, sem mexer no que a pessoa já estava digitando.
  // `nome`: o pedido da sugestão é longo; no histórico fica o título dela.
  const enviarTexto = (texto, nome = '') => { if (!ocupado) pedir({ texto, nome }); };
  // Insiste até o servidor confirmar (o pedido pode ainda estar subindo, com um arquivo pesado) ou a resposta terminar.
  async function parar() {
    if (!ocupado || ocupado.parando) return;
    const este = ocupado; este.parando = true; este.trabalho.parando(); atualizarBotao();
    let falhas = 0;
    while (ocupado === este && telaNode.isConnected) {
      if (este.id) {
        try { if ((await api('POST', `/api/ia/conversas/${este.id}/parar`, {})).ok) return; falhas = 0; } catch { if (++falhas === 3) aviso('Ainda não consegui avisar o servidor para parar. Tentando de novo…', 6000); }
      }
      await new Promise((ok) => { setTimeout(ok, 500); });
    }
  }

  // A conversa foi aberta (ou a conexão caiu) no meio de uma resposta: acompanha pelo que o servidor já gravou.
  function retomar(c) {
    if (ocupado?.id === c.id) return;
    const ultimo = c.itens.at(-1);
    const trabalho = trabalhoAoVivo({ aoMudar: acompanhar, iniciais: ultimo?.tipo === 'assistente' ? ultimo.passos : [] });
    if (ultimo?.tipo === 'assistente') lista.lastElementChild.remove();
    lista.append(trabalho.el);
    const este = { id: c.id, trabalho }; ocupado = este; atualizarBotao();
    const conferir = async () => {
      if (ocupado !== este || !telaNode.isConnected) { trabalho.encerrar(); return; }
      const nova = await api('GET', `/api/ia/conversas/${encodeURIComponent(c.id)}`).then((r) => semAvisoDeEspera(r.conversa)).catch(() => null);
      if (ocupado !== este || !telaNode.isConnected) { trabalho.encerrar(); return; }
      if (nova && (!nova.respondendo || nova.itens.length !== c.itens.length || nova.itens.at(-1)?.passos?.length !== ultimo?.passos?.length)) {
        trabalho.encerrar(!nova.respondendo && nova.itens.at(-1)?.tipo !== 'aviso'); ocupado = null; atualizarBotao(); desenhar(nova, { rolar: colado }); if (!nova.respondendo) subirNoHistorico(nova);
      } else setTimeout(conferir, ACOMPANHAR_MS);
    };
    setTimeout(conferir, ACOMPANHAR_MS);
  }

  async function pedir({ texto, nome = '', enviando = [], daCaixa = false }) {
    pedidoAbrir++; // uma conversa ainda abrindo não pode apagar da tela o que acabou de ser enviado
    erro.hidden = true;
    lista.querySelector('.ia-vazio')?.remove();
    lista.querySelector('.ia-opcoes')?.remove(); // a pergunta foi respondida
    const minha = mensagem({ tipo: 'usuario', texto: texto || (enviando.length === 1 ? `Analise o arquivo ${enviando[0].name}.` : 'Analise os arquivos anexados.'), anexos: enviando.map((a) => ({ nome: a.name, detalhe: tamanho(a.size) })) });
    const trabalho = trabalhoAoVivo({ aoMudar: acompanhar });
    const este = { id: conversa.id, trabalho }; ocupado = este;
    lista.append(minha, trabalho.el);
    atualizarBotao(); irAoFim();
    const visivel = () => ocupado === este && telaNode.isConnected;
    const terminar = (respondeu) => { trabalho.encerrar(respondeu); if (ocupado === este) { ocupado = null; atualizarBotao(); } };
    // O pedido é da conta e da empresa de quando a pessoa enviou. Trocou enquanto um arquivo era lido: nada sai.
    const dono = `${estado.conta?.usuarioId}:${estado.conta?.prestadorId || ''}`;
    const mesmoDono = () => `${estado.conta?.usuarioId}:${estado.conta?.prestadorId || ''}` === dono;
    const conferirDono = () => { if (!mesmoDono()) throw new ErroApi(409, { erro: 'Você trocou de empresa antes de o pedido sair. Nada foi enviado ao assistente.', trocou: true }); };
    const devolver = () => { // nada foi feito: a conversa volta a como estava, e o texto, para a caixa
      minha.remove(); trabalho.el.remove();
      if (!lista.childElementCount) lista.replaceChildren(inicioDaConversa()); else if (conversa.itens.at(-1)?.opcoes?.length) desenhar(conversa, { rolar: false });
      if ((daCaixa || nome) && !entrada.value) entrada.value = texto;
      if (enviando.length && !anexos.length) anexos = enviando;
      desenharChips(); ajustarEntrada();
    };
    try {
      const arquivos = await Promise.all(enviando.map(async (a) => ({ nome: a.name, tipo: a.type, base64: await paraBase64(a) })));
      conferirDono();
      if (!este.id) { // a conversa nasce com a primeira mensagem: abrir a tela não enche o histórico de conversas vazias
        const nova = (await api('POST', '/api/ia/conversas', {})).conversa;
        conferirDono();
        este.id = nova.id;
        if (visivel()) { conversa = { ...conversa, id: nova.id, empresaId: nova.empresaId }; endereco(nova.id, true); lembrar(nova.id); }
      }
      if (este.parando) throw new ErroApi(499, { parado: true }); // parou antes de sair daqui
      este.enviado = true;
      const r = await apiAoVivo(`/api/ia/conversas/${este.id}/mensagens`, { texto, ...(nome ? { titulo: nome } : {}), ...(arquivos.length ? { anexos: arquivos } : {}) }, (ev) => {
        if (ev.tipo === 'inicio') { este.comecou = true; if (visivel()) { titulo.textContent = ev.titulo; subirNoHistorico({ id: este.id, titulo: ev.titulo, empresaId: conversa.empresaId, empresaNome: empresa?.nome }); } }
        trabalho.evento(ev);
        if (este.parando) trabalho.parando();
      });
      if (!mesmoDono()) { terminar(); if (estado.conta?.usuarioId === dono.split(':')[0]) aviso('O assistente terminou a resposta na outra empresa.', 6000); return; }
      estado.inicio = null; // o resumo do Início pode ter mudado (nota emitida)
      const naTela = visivel();
      terminar(!r.erro && !este.parando);
      subirNoHistorico(r.conversa);
      if (naTela) { desenhar(r.conversa, { rolar: colado }); if (r.erro) mostrarErro(r.erro, h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => enviarTexto('Continue de onde parou.') }, 'Tentar de novo')); }
      else if (!telaNode.isConnected) aviso(`O assistente terminou: ${r.conversa.titulo}`, 6000);
    } catch (err) {
      const naTela = visivel();
      terminar();
      if (err.dados?.trocou) { if (estado.conta) aviso(err.message, 6000); return; }
      if (!naTela) { // a pessoa foi para outra conversa ou tela: a falha não pode sumir em silêncio
        if (err.dados?.parado || !estado.conta) return;
        const recusado = !este.enviado || err.dados?.naoEnviado || (!este.comecou && err.status >= 400 && err.status < 500);
        aviso(recusado ? `O pedido ao assistente não foi enviado: ${err.message}`
          : 'A resposta do assistente falhou, mas o pedido pode ter chegado. Abra a conversa e confira antes de repetir.', 7000);
        return;
      }
      if (err.dados?.parado) { devolver(); return; }
      if (err instanceof ErroApi && err.dados?.codigo === 'IA_NAO_CONFIGURADA') { ir('/assistente/configurar'); return; }
      // Sem resposta, o pedido pode ter chegado: o servidor continua e grava cada passo. Só volta para a caixa o que
      // comprovadamente não chegou, porque repetir o pedido poderia repetir uma nota.
      const talvezChegou = este.enviado && !err.dados?.naoEnviado && (err.status === 0 || err.status >= 500);
      if (talvezChegou && !(await conferirChegada(este, minha, trabalho, devolver, err))) return;
      if (!talvezChegou) devolver();
      mostrarErro(err.status === 0 ? 'Sem internet: o pedido não chegou ao assistente.' : err.status === 413 ? 'Arquivos grandes demais para enviar de uma vez.' : err.message);
    } finally {
      // Devolve o foco só a quem estava na caixa (ou ficou sem foco): quem está lendo ou em outro botão continua onde está.
      const f = document.activeElement;
      if (telaNode.isConnected && matchMedia('(hover: hover)').matches && (!f || f === document.body || form.contains(f))) entrada.focus({ preventScroll: true });
    }
  }
  // Devolve true quando o pedido comprovadamente NÃO chegou (e já o devolveu à caixa).
  async function conferirChegada(este, minha, trabalho, devolver, err) {
    const antes = conversa.itens.length;
    const ler = () => api('GET', `/api/ia/conversas/${este.id}`).then((r) => semAvisoDeEspera(r.conversa)).catch(() => null);
    // Conversa longa: o servidor apara o começo do histórico, e o total de itens não cresce. Vale também o "começou a
    // responder" e a data da última gravação.
    const gravadaDesde = conversa.atualizadoEm;
    const chegou = (g) => g.itens.length > antes || (g.itens.length > 0 && (este.comecou || (!!gravadaDesde && g.atualizadoEm !== gravadaDesde)));
    let gravada = await ler();
    // Nada ainda? O pedido pode estar terminando de entrar: olha outra vez antes de dizer que não chegou.
    if (gravada && !gravada.respondendo && !chegou(gravada)) { await new Promise((ok) => { setTimeout(ok, 1500); }); gravada = await ler(); }
    if (conversa.id !== este.id || !telaNode.isConnected) return false;
    if (gravada && chegou(gravada)) { estado.inicio = null; subirNoHistorico(gravada); desenhar(gravada); if (!gravada.respondendo && err.status >= 500) mostrarErro(err.message); return false; }
    if (gravada && !gravada.respondendo) { devolver(); return true; }
    trabalho.el.remove(); minha.classList.add('ia-incerta');
    const ver = async () => { window.removeEventListener('online', ver); if (telaNode.isConnected && conversa.id === este.id && !ocupado) { erro.hidden = true; if (await conferirChegada(este, minha, trabalho, devolver, err)) mostrarErro('O pedido não chegou ao assistente. Ele voltou para a caixa: envie de novo.'); } };
    window.addEventListener('online', ver);
    mostrarErro('A conexão caiu, e o pedido pode ter chegado ao assistente. Confira antes de repetir, para não fazer duas vezes a mesma coisa.', h('button', { class: 'btn btn-pequeno', type: 'button', onclick: ver }, 'Conferir agora'));
    return false;
  }

  const form = h('form', { class: 'ia-compor', onsubmit: (e) => {
    e.preventDefault();
    if (ocupado) { parar(); return; }
    const texto = entrada.value.trim();
    if (!texto && !anexos.length) { ditado?.stop(); return; } // nada na caixa ainda: deixa o ditado entregar
    calarDitado(); // vai o que está na caixa; o resultado que chegasse depois a preencheria de novo
    const enviando = anexos;
    entrada.value = ''; anexos = []; desenharChips(); ajustarEntrada();
    pedir({ texto, enviando, daCaixa: true });
  } }, chips, entrada, h('div', { class: 'ia-compor-barra' }, clipe, seletor, microfone, h('span', { class: 'ia-espaco' }), config.origem === 'conta' ? botaoModelo : null, enviar));

  const rodape = h('p', { class: 'suave ia-rodape' }, config.emissaoAutonoma
    ? [h('strong', {}, 'Emite sozinho: '), 'envia notas à Receita sem pedir confirmação. ', h('a', { href: '#/assistente/configurar' }, 'Mudar')]
    : 'A IA pode errar. Nenhuma nota é emitida sem o seu toque em "Emitir agora".');
  const barraOutra = h('div', {});
  const zonaSoltar = h('div', { class: 'ia-soltar', 'aria-hidden': 'true' }, icone(ICONE_CLIPE), h('strong', {}, 'Solte os arquivos para enviar ao assistente'), h('span', {}, 'Excel, CSV, PDF, Word, XML ou texto — até 3 MB'));
  let arrastando = 0;
  const temArquivos = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const telaNode = h('div', { class: 'ia-tela',
    ondragenter: (e) => { if (!temArquivos(e)) return; e.preventDefault(); arrastando++; telaNode.classList.add('arrastando'); },
    ondragover: (e) => { if (temArquivos(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } },
    ondragleave: () => { arrastando = Math.max(0, arrastando - 1); if (!arrastando) telaNode.classList.remove('arrastando'); },
    ondrop: (e) => { if (!temArquivos(e)) return; e.preventDefault(); arrastando = 0; telaNode.classList.remove('arrastando'); adicionar(e.dataTransfer.files); } });
  anexar(telaNode, zonaSoltar, lateral, painelCelular,
    h('div', { class: 'ia-coluna' },
      h('div', { class: 'ia-barra' }, titulo,
        h('button', { class: 'ia-acao ia-so-celular', type: 'button', onclick: () => { desenharHistorico(); painelCelular.showModal(); } }, icone(ICONE_HISTORICO), 'Conversas'),
        h('button', { class: 'ia-acao ia-so-celular', type: 'button', onclick: () => novaConversa() }, icone(ICONES.mais), 'Nova'),
        h('a', { class: 'ia-acao ia-acao-icone', href: '#/assistente/configurar', 'aria-label': 'Configurar o assistente', title: 'Configurar o assistente' }, icone(ICONES.ajustes))),
      lista, confirmacoes, barraOutra, erro,
      h('div', { class: 'ia-base' }, paraOFim, form, rodape)));
  mostrarModelo();
  desenharHistorico();
  desenhar(conversa, { rolar: false });
  atualizarBotao();
  requestAnimationFrame(() => { if (conversa.itens.length) irAoFim(); if (matchMedia('(hover: hover)').matches && !form.hidden) entrada.focus({ preventScroll: true }); });
  return { titulo: 'Assistente', aba: 'assistente', daEmpresa: true, node: telaNode };
}
