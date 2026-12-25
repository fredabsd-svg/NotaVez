// Utilitários de interface: criação de elementos sem innerHTML (evita XSS),
// formatação em pt-BR e componentes simples e acessíveis.
export function h(tag, attrs = {}, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v; // via CSSOM: permitido pela CSP
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat(Infinity)) {
    if (f === null || f === undefined || f === false) continue;
    el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  }
  return el;
}

// Element.append nativo converte null em texto "null": use este para filhos opcionais.
export const anexar = (el, ...filhos) => { el.append(...filhos.flat().filter((f) => f !== null && f !== undefined && f !== false)); return el; };

export const moeda = (v) => (v === null || v === undefined || v === '' ? '—'
  : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
// Valor em reais digitado: "1500", "1.500", "1.500,00", "1500,5". Ponto seguido de três dígitos é milhar.
// Mesma leitura do servidor (server/src/util/entrada.js). O que não dá para ler com certeza volta vazio.
export function lerValor(v) {
  const s = String(v ?? '').trim().replace(/[R$\s]/g, '').replace(/[.,]$/, '');
  let n = null;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s) || /^\d*,\d{1,2}$/.test(s)) n = Number(s.replace(/\./g, '').replace(',', '.'));
  else if (/^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(s)) n = Number(s.replace(/,/g, ''));
  else if (/^(\d+(\.\d+)?|\.\d+)$/.test(s)) n = Number(s);
  return n !== null && Number.isFinite(n) ? n.toFixed(2) : '';
}
export const data = (iso) => {
  if (!iso) return '—';
  const [a, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
};
// Data de um instante (ex.: validade do certificado) no horário de Brasília. data() corta o texto e serve a datas
// puras (competência); num instante em UTC, ela mostraria um dia a mais à noite.
export const dataDeInstante = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—');
// Formatos do Emissor Nacional: código de tributação 01.07.01 e CEP 01001-000.
export const codigoServico = (c) => (/^\d{6}$/.test(String(c || '')) ? String(c).replace(/^(\d{2})(\d{2})(\d{2})$/, '$1.$2.$3') : (c || ''));
export const cep = (c) => (/^\d{8}$/.test(String(c || '')) ? String(c).replace(/^(\d{5})(\d{3})$/, '$1-$2') : (c || ''));
// Texto sem acento e em minúsculas, para buscas.
export const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Plural de verdade: plural(3, 'nota pendente', 'notas pendentes') → "3 notas pendentes".
export const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
export const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
export const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
export const chaveFormatada = (c) => (c ? c.replace(/(\d{4})(?=\d)/g, '$1 ') : '');
// "2026-11" → "novembro de 2026" (ou "nov", na forma curta dos gráficos).
export const nomeMes = (m, { curto = false } = {}) => {
  const [a, mm] = String(m || '').split('-').map(Number);
  if (!a || !mm) return '';
  const d = new Date(a, mm - 1, 1);
  return curto ? d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') : d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
};
// Iniciais para o círculo ao lado do nome ("Padaria Pão Quente Ltda" → "PP").
export const iniciais = (nome) => {
  const p = String(nome || '').trim().split(/\s+/).filter((x) => /^[\p{L}\p{N}]/u.test(x) && !/^(de|da|do|das|dos|e)$/i.test(x));
  return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || '?';
};

export function mascaraDocumento(v) {
  const s = String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 14);
  if (s.length <= 11 && /^\d*$/.test(s)) {
    return s.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
  }
  return s.replace(/^(\w{2})(\w)/, '$1.$2').replace(/^(\w{2})\.(\w{3})(\w)/, '$1.$2.$3')
    .replace(/\.(\w{3})(\w)/, '.$1/$2').replace(/(\w{4})(\d{1,2})$/, '$1-$2');
}

export function aviso(texto, ms = 4000) {
  const caixa = document.getElementById('aviso');
  const m = h('div', {}, texto);
  caixa.append(m);
  setTimeout(() => m.remove(), ms);
}

// Falha de operação importante (emitir, cancelar, enviar, excluir, buscar na Receita): fica até a pessoa fechar, para
// dar tempo de ler. Uma por vez: a mais nova substitui a anterior.
export function avisoErro(texto) {
  limparAvisoErro();
  const m = h('div', { class: 'aviso-fixo' }, h('span', {}, texto),
    h('button', { type: 'button', class: 'aviso-fechar', onclick: () => m.remove() }, 'Fechar'));
  document.getElementById('aviso').append(m);
}
export const limparAvisoErro = () => document.querySelector('#aviso .aviso-fixo')?.remove();

export const icone = (d) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return h('span', { class: 'icone' }, svg);
};
export const ICONES = {
  mais: 'M12 5v14M5 12h14',
  clonar: 'M8 8h12v12H8zM4 16V4h12',
  pessoas: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21a7 7 0 0114 0M16 3a4 4 0 010 8M22 21a7 7 0 00-5-6.7',
  lista: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  compartilhar: 'M4 12v8h16v-8M12 3v13M7 8l5-5 5 5',
  baixar: 'M12 3v13M7 11l5 5 5-5M4 21h16',
  abrir: 'M14 3h7v7M10 14L21 3M21 14v7H3V3h7',
  copiar: 'M9 9h11v11H9zM5 15H4V4h11v1',
  atualizar: 'M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5',
  documento: 'M6 2h9l5 5v15H6zM14 2v6h6M9 13h8M9 17h5',
  recebida: 'M6 2h9l5 5v15H6zM14 2v6h6M12 11v7M9 15l3 3 3-3',
  empresa: 'M4 21V5a1 1 0 011-1h9a1 1 0 011 1v16M15 9h4a1 1 0 011 1v11M3 21h18M8 8h3M8 12h3M8 16h3',
  rascunho: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  ajustes: 'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M7 16v4',
  servico: 'M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z',
  busca: 'M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-5-5',
  email: 'M3 5h18v14H3zM3 6l9 7 9-7',
  conversa: 'M21 12a8 8 0 01-11.6 7.1L3 21l1.9-6.4A8 8 0 1121 12z',
};

// Campo de formulário com rótulo, ajuda e mensagem de erro associadas (acessível).
let seq = 0;
// `rotuloOculto`: rótulo só para leitores de tela (busca e filtros de lista, que já se explicam pelo conteúdo).
export function campo({ rotulo, ajuda, erro, tipo = 'text', valor = '', nome, oninput, onchange, atributos = {}, area = false, opcoes, rotuloOculto = false }) {
  const id = `c${++seq}`;
  const idAjuda = ajuda ? `${id}-a` : undefined;
  const idErro = `${id}-e`;
  const props = {
    id, name: nome, 'aria-describedby': [idAjuda, idErro].filter(Boolean).join(' '),
    'aria-invalid': erro ? 'true' : undefined, oninput, onchange, ...atributos,
  };
  let entrada;
  if (opcoes) {
    entrada = h('select', props, opcoes.map(([v, t]) => h('option', { value: v, selected: String(v) === String(valor) }, t)));
  } else if (area) {
    entrada = h('textarea', props);
    entrada.value = valor ?? '';
  } else {
    entrada = h('input', { type: tipo, ...props });
    entrada.value = valor ?? '';
  }
  const msgErro = h('p', { class: 'erro-campo', id: idErro, hidden: !erro }, erro || '');
  const wrap = h('div', { class: 'campo' },
    h('label', { for: id, class: rotuloOculto ? 'visualmente-oculto' : null }, rotulo, ajuda ? h('span', { class: 'ajuda', id: idAjuda }, ajuda) : null),
    entrada, msgErro);
  wrap.entrada = entrada;
  wrap.erro = (m) => {
    msgErro.textContent = m || '';
    msgErro.hidden = !m;
    if (m) entrada.setAttribute('aria-invalid', 'true'); else entrada.removeAttribute('aria-invalid');
  };
  return wrap;
}

export function mostrarErros(campos, erros = {}) {
  let primeiro = null;
  for (const [k, c] of Object.entries(campos)) {
    c.erro(erros[k]);
    if (erros[k] && !primeiro) primeiro = c.entrada;
  }
  // Campo dentro de um <details> fechado: abre, senão o erro fica escondido e o Salvar parece não fazer nada.
  for (let d = primeiro?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  primeiro?.focus();
}

export const situacaoSelo = (n) => h('span', { class: `situacao s-${n.situacao}` }, n.rotulo || n.situacao);

export function carregando(texto = 'Carregando…') {
  return h('div', { class: 'carregando', role: 'status' }, h('div', { class: 'girando', 'aria-hidden': 'true' }), texto);
}

// Esqueleto de uma tela comum (título e linhas): só é mostrado quando a tela demora a chegar.
export function esqueleto() {
  return h('div', { class: 'esqueleto', role: 'status', 'aria-label': 'Carregando…' },
    h('div', { class: 'esq esq-titulo' }), h('div', { class: 'esq esq-curta' }),
    h('div', { class: 'esq esq-bloco' }), h('div', { class: 'esq esq-bloco' }), h('div', { class: 'esq esq-bloco' }));
}

// Lista vazia: diz o que vai aparecer ali e oferece o próximo passo (nunca só "nada aqui").
export function vazio({ icone: ic = ICONES.documento, titulo, texto, acoes = [] }) {
  return h('div', { class: 'vazio' },
    h('div', { class: 'vazio-icone', 'aria-hidden': 'true' }, icone(ic)),
    h('p', { class: 'vazio-titulo' }, titulo),
    texto ? h('p', { class: 'vazio-texto' }, texto) : null,
    acoes);
}

// Planilha em CSV para o contador: ponto e vírgula e vírgula decimal, como as planilhas em português esperam.
// CSV no padrão do Excel brasileiro (ponto e vírgula, UTF-8 com BOM).
export function textoCsv(cabecalho, linhas) {
  // Texto que começa com = + - @ seria lido como fórmula pela planilha: vai com apóstrofo na frente.
  const celula = (v) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
  return `\uFEFF${[cabecalho, ...linhas].map((l) => l.map(celula).join(';')).join('\r\n')}\r\n`;
}
export function baixarCsv(nome, cabecalho, linhas) {
  baixarArquivo(nome, textoCsv(cabecalho, linhas), 'text/csv;charset=utf-8');
}
export const valorCsv = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toFixed(2).replace('.', ','));

// Entrega um arquivo gerado no aparelho (ex.: a lista de notas em CSV).
export function baixarArquivo(nome, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = h('a', { href: url, download: nome });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Desenha de novo a tela atual (ex.: depois de uma busca). `no`: algo da tela que pediu; se a pessoa já saiu dela,
// nada acontece, para não apagar o que ela está digitando em outra.
export function recarregarTela(no) {
  if (!no || document.body.contains(no)) window.dispatchEvent(new HashChangeEvent('hashchange'));
}

// Busca com sugestões (usada para município e serviço nacional): setas escolhem, Enter confirma, Esc fecha.
export function buscaComSugestoes({ rotulo, ajuda, placeholder, buscar, formatar, aoEscolher, valorInicial = '' }) {
  const idLista = `sug${++seq}`;
  // tabindex -1: o navegador põe lista com rolagem na ordem do Tab, e o foco ficaria preso nela.
  const lista = h('ul', { class: 'sugestoes', role: 'listbox', id: idLista, tabindex: '-1', hidden: true });
  let itens = [];
  let ativo = -1;
  let pedido = 0;
  let consulta = ''; // o texto que produziu a lista atual
  const contagem = h('p', { class: 'visualmente-oculto', role: 'status' });
  const abrir = (sim) => {
    lista.hidden = !sim;
    c.entrada.setAttribute('aria-expanded', String(sim));
    if (!sim) marcar(-1);
  };
  const marcar = (i) => {
    ativo = i;
    [...lista.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i >= 0) { c.entrada.setAttribute('aria-activedescendant', lista.children[i].id); lista.children[i].scrollIntoView({ block: 'nearest' }); } else c.entrada.removeAttribute('aria-activedescendant');
  };
  const escolher = (i) => { const it = itens[i]; pedido++; itens = []; abrir(false); contagem.textContent = ''; c.erro(''); c.entrada.focus(); aoEscolher(it, c); };
  const c = campo({
    rotulo, ajuda, valor: valorInicial,
    atributos: { placeholder, autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': idLista },
    oninput: async (e) => {
      const meu = ++pedido; // a resposta de uma busca antiga não troca a lista da mais nova
      const achados = await buscar(e.target.value);
      if (meu !== pedido) return;
      itens = achados;
      consulta = e.target.value;
      lista.replaceChildren(...itens.map((it, i) => h('li', { role: 'option', id: `${idLista}-${i}`, 'aria-selected': 'false' },
        h('button', { type: 'button', tabIndex: -1, onclick: () => escolher(i) }, formatar(it)))));
      marcar(-1); // o item marcado era da lista anterior
      contagem.textContent = consulta.trim().length < 2 ? '' : !itens.length ? 'Nenhum resultado.'
        : `${plural(itens.length, 'resultado', 'resultados')}. Use as setas para escolher.`;
      // Quem já saiu do campo não vê a lista abrir por cima de outra coisa.
      abrir(itens.length > 0 && document.activeElement === c.entrada);
    },
  });
  // Saiu do campo: a lista fecha (senão parece que a opção ficou escolhida). Voltou sem escolher: reabre.
  c.addEventListener('focusout', (e) => { if (!c.contains(e.relatedTarget)) abrir(false); });
  c.entrada.addEventListener('focus', () => { if (itens.length && c.entrada.value === consulta) abrir(true); });
  // O toque ou clique numa opção não tira o foco do campo (no iPhone o botão não recebe foco, e a lista fecharia antes).
  lista.addEventListener('mousedown', (e) => e.preventDefault());
  c.entrada.addEventListener('keydown', (e) => {
    if (lista.hidden || e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const passo = e.key === 'ArrowDown' ? 1 : -1; marcar(ativo < 0 && passo < 0 ? itens.length - 1 : (ativo + passo + itens.length) % itens.length); } else if (e.key === 'Enter' && ativo >= 0) { e.preventDefault(); escolher(ativo); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); abrir(false); }
  });
  c.append(lista, contagem);
  return c;
}

// Copia para a área de transferência e confirma no próprio botão.
export async function copiarTexto(texto, botao) {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    const area = h('textarea', { style: 'position:fixed;opacity:0' });
    area.value = texto;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  if (botao) {
    const antes = botao.textContent;
    botao.textContent = 'Copiado ✓';
    setTimeout(() => { botao.textContent = antes; }, 1500);
  }
}
