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
export const chaveFormatada = (c) => (c ? c.replace(/(.{4})(?=.)/g, '$1 ') : '');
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

// `calado`: só visual (o leitor de tela ouve o mesmo por outra região).
export function aviso(texto, ms = 4000, { calado = false } = {}) {
  const caixa = document.getElementById('aviso');
  const m = h('div', calado ? { 'aria-hidden': 'true' } : {}, texto);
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

// ----- situação da nota: sempre palavra e ícone -----
// Cada forma é [d do caminho SVG, tracejado, espessura]; o desenho segue a cor do texto.
const CIRCULO = 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z';
const AMPULHETA = 'M6 3h12M6 21h12M7.5 3c0 5 3 6.5 4.5 9-1.5 2.5-4.5 4-4.5 9M16.5 3c0 5-3 6.5-4.5 9 1.5 2.5 4.5 4 4.5 9';
const FORMAS = {
  // Selo de carimbo: só para nota confirmada.
  emitida: [['M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 1 0 0-21z'], ['M12 4.4a7.6 7.6 0 1 0 0 15.2 7.6 7.6 0 1 0 0-15.2z', '1 1.4', '.9'], ['m8 12.4 2.8 2.8 5.3-6', null, '2.4']],
  pendente: [[AMPULHETA]],
  rejeitada: [[CIRCULO], ['m8.5 8.5 7 7M15.5 8.5l-7 7']],
  cancelada: [[CIRCULO], ['M5.8 5.8l12.4 12.4']],
  rascunho: [[CIRCULO, '3.6 3.5']],
  simulacao: [[CIRCULO, '3.6 3.5'], ['M7 17 17 7']],
  recusada: [['M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01']],
  certificado: [['M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11 12l8-8M16 7l3 3M14 9l2 2']],
};
FORMAS.enviando = FORMAS.pendente;
FORMAS.teste = FORMAS.simulacao;
const PALAVRAS = { emitida: 'Emitida', pendente: 'Pendente', enviando: 'Enviando', rejeitada: 'Rejeitada', cancelada: 'Cancelada', rascunho: 'Rascunho', simulacao: 'Simulação', teste: 'Teste', recusada: 'Procuração recusada', certificado: 'Sem certificado' };

export function desenhoSituacao(chave) {
  if (!FORMAS[chave]) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const [d, traco, espessura] of FORMAS[chave]) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    if (traco) p.setAttribute('stroke-dasharray', traco);
    if (espessura) p.setAttribute('stroke-width', espessura);
    svg.append(p);
  }
  return svg;
}

// Selo avulso (fila, carteira, folha): seloSituacao('recusada') ou seloSituacao('pendente', '2 notas pendentes').
export const seloSituacao = (chave, texto) => h('span', { class: `selo selo-${chave}` }, desenhoSituacao(chave), texto || PALAVRAS[chave] || chave);

// Modo demonstração (faixa "Receita simulada"): nada ali parece nota emitida. app.js escreve data-demo no <html>:
// "sim", "nao" ou vazio (ainda não se sabe). A marca azul do carimbo exige o "nao".
const demoMarcado = () => (typeof document !== 'undefined' ? document.documentElement?.dataset?.demo : undefined);
export const emDemonstracao = () => demoMarcado() === 'sim';

// O selo de uma nota. Emitida de teste ou de demonstração não leva o carimbo azul: fica cinza, com a palavra.
export function situacaoSelo(n) {
  const demo = emDemonstracao();
  if (n.situacao === 'emitida' && (n.homologacao || demo)) {
    return h('span', { class: 'selo selo-simulacao situacao' }, desenhoSituacao('simulacao'), `${n.rotulo || PALAVRAS.emitida} · ${demo ? 'simulação' : 'teste'}`);
  }
  // XML do Emissor Nacional que o app não conferiu com a Receita: sem o carimbo azul.
  if (n.situacao === 'emitida' && n.importadaConferida === false) {
    return h('span', { class: 'selo selo-simulacao situacao' }, desenhoSituacao('simulacao'), `${n.rotulo || PALAVRAS.emitida} · não conferida`);
  }
  return h('span', { class: `selo selo-${n.situacao} situacao s-${n.situacao}` }, desenhoSituacao(n.situacao), n.rotulo || PALAVRAS[n.situacao] || n.situacao);
}

export function carregando(texto = 'Carregando…') {
  return h('div', { class: 'carregando', role: 'status' }, h('div', { class: 'girando', 'aria-hidden': 'true' }), texto);
}

// Esqueleto de uma tela comum (uma folha com linhas): só é mostrado quando a tela demora a chegar.
export function esqueleto() {
  return h('div', { class: 'esqueleto', role: 'status', 'aria-label': 'Carregando…' },
    h('div', { class: 'esq esq-titulo' }), h('div', { class: 'esq esq-curta' }),
    h('div', { class: 'esq esq-bloco' }), h('div', { class: 'esq esq-bloco' }), h('div', { class: 'esq esq-bloco' }));
}

// Peça da família (/img/pecas): enfeite, sempre com alt vazio e tamanho declarado.
export const peca = (nome, lado = 160, classe) => h('img', { class: classe, src: `/img/pecas/${nome}.webp`, srcset: `/img/pecas/${nome}-p.webp 240w, /img/pecas/${nome}.webp 480w`, sizes: `${lado}px`, alt: '', width: String(lado), height: String(lado), loading: 'lazy' });

// Lista vazia: diz o que vai aparecer ali e oferece o próximo passo (nunca só "nada aqui").
// `peca`: nome em /img/pecas (padrão: "busca" para busca sem resultado, "vazio" no resto); false = só o ícone.
export function vazio({ icone: ic = ICONES.documento, peca: nome, titulo, texto, acoes = [] }) {
  const figura = nome === false ? h('div', { class: 'vazio-icone', 'aria-hidden': 'true' }, icone(ic))
    : peca(nome || (ic === ICONES.busca ? 'busca' : 'vazio'));
  return h('div', { class: 'vazio' }, figura,
    h('p', { class: 'vazio-titulo' }, titulo),
    texto ? h('p', { class: 'vazio-texto' }, texto) : null,
    acoes.length ? h('div', { class: 'vazio-acoes' }, acoes) : null);
}

// Tela que não abriu. tipo: 'erro' | 'semRede' | 'naoEncontrado' | 'semAcesso'.
const PECA_DO_ERRO = { erro: 'erro', semRede: 'erro', naoEncontrado: 'busca', semAcesso: 'sem-acesso' };
export function blocoErro({ tipo = 'erro', titulo, texto, acoes = [] }) {
  return h('div', { class: 'vazio', role: 'alert' }, peca(PECA_DO_ERRO[tipo] || 'erro'),
    titulo ? h('p', { class: 'vazio-titulo' }, titulo) : null,
    [texto].flat().filter(Boolean).map((t) => h('p', { class: 'vazio-texto' }, t)),
    h('div', { class: 'vazio-acoes' }, acoes));
}

// Aviso dentro da página. tipo: 'atencao' | 'erro' | 'info' | 'neutro'.
export function alerta(tipo, conteudo, { acoes, atributos = {} } = {}) {
  return h('div', { class: `alerta alerta-${tipo}`, role: tipo === 'erro' ? 'alert' : 'note', ...atributos }, h('div', {}, conteudo), acoes);
}

// Folha de papel: cabeçalho (título, texto quieto, ações à direita), conteúdo e rodapé. Nunca folha dentro de folha.
export function folha({ titulo, nivel = 'h2', quieto, acoes, rodape, classe = '', atributos = {} } = {}, ...conteudo) {
  const id = titulo ? `folha${++seq}` : undefined;
  return h('section', { class: `folha ${classe}`.trim(), 'aria-labelledby': id, ...atributos },
    titulo || quieto || acoes ? h('header', { class: 'folha-cab' }, titulo ? h(nivel, { id }, titulo) : null,
      quieto ? h('span', { class: 'quieto' }, quieto) : null, acoes ? h('div', { class: 'acoes' }, acoes) : null) : null,
    conteudo,
    rodape ? h('footer', { class: 'folha-rodape' }, rodape) : null);
}

// ----- a folha da nota: a peça única (Nova nota, Revisão, Emitida, Pendente, Rejeitada, Simulação) -----
const DEPOIS_DO_ENVIO = new Set(['emitida', 'pendente', 'rejeitada', 'cancelada', 'simulacao']);

// O lugar do carimbo. A marca azul só com "emitida", fora da demonstração e do ambiente de testes.
export function lugarDoCarimbo(situacao, { simulacao = false, teste = false } = {}) {
  const img = (arquivo, alt) => h('img', { src: `/img/${arquivo}.svg`, alt, width: '132', height: '132' });
  const palavra = (t) => h('b', { class: 'carimbo-palavra' }, t);
  const sim = simulacao || situacao === 'simulacao' || (situacao === 'emitida' && emDemonstracao());
  const tst = teste && situacao === 'emitida';
  const conteudo = sim || tst ? [img('marca-simulacao', sim ? 'Carimbo de simulação' : 'Carimbo de teste'), palavra(sim ? 'Simulação' : 'Teste')]
    : situacao === 'emitida' && demoMarcado() === 'nao' ? [img('marca', 'Carimbo de nota emitida')]
      : situacao === 'pendente' || situacao === 'enviando' ? [img('marca-vazia', 'Lugar do carimbo, vazio: aguardando a Receita'), desenhoSituacao('pendente')]
        : situacao === 'cancelada' ? [img('marca-vazia', 'Lugar do carimbo, vazio'), palavra('Cancelada')]
          : [img('marca-vazia', 'Lugar do carimbo, vazio')];
  return h('div', { class: 'carimbo-lugar', dataset: { situacao } }, conteudo);
}

const temValor = (v) => !(v === undefined || v === null || v === false || v === '' || (Array.isArray(v) && !v.length));
// `dados` (textos já prontos ou Nodes): emitente {nome, documento, local}, assinatura {titulo, detalhe}, cliente {nome, documento, endereco},
// substitui, servico, descricao, competencia (aaaa-mm-dd), local, obra, imovel, tributacao, cTribMun, cNbs, valor,
// confira: ['competencia', 'valor', 'descricao', 'tributacao'] (nota clonada), simulacao, teste.
// Cada dado leva data-campo com o nome acima: a tela acha e atualiza sem remontar a folha.
export function folhaDaNota(dados = {}, situacao = 'rascunho', { titulo = 'Nota de serviço', quieto, rotulo, nivel = 'h2' } = {}) {
  const depois = DEPOIS_DO_ENVIO.has(situacao);
  const demo = emDemonstracao();
  const simulacao = !!dados.simulacao || situacao === 'simulacao' || (situacao === 'emitida' && demo);
  // Antes do envio vale o ambiente da empresa aberta (app.js escreve data-ambiente); depois, o que a própria nota diz.
  const teste = !!dados.teste || (!depois && typeof document !== 'undefined' && document.documentElement?.dataset?.ambiente === 'producao_restrita');
  const confira = new Set(dados.confira || []);
  const campoNota = (nome, rot, conteudo, classe = '') => h('div', { class: `nota-campo ${classe}`.trim(), dataset: { campo: nome } },
    h('dt', {}, rot, confira.has(nome) ? h('span', { class: 'etiqueta-confira' }, 'confira: nota clonada') : null),
    h('dd', {}, temValor(conteudo) ? conteudo : '—'));
  const opcional = (nome, rot, conteudo, classe) => (temValor(conteudo) ? campoNota(nome, rot, conteudo, classe) : null);
  const sub = (t) => (temValor(t) ? h('span', { class: 'nota-sub' }, t) : null);

  const em = dados.emitente || {};
  const emitente = campoNota('emitente', 'Emitente (você)', em.nome ? [h('b', {}, em.nome), sub(em.documento), sub(em.local)] : null, 'nota-meia');
  const assinatura = dados.assinatura ? campoNota('assinatura', 'Assinatura', [h('b', {}, dados.assinatura.titulo), sub(dados.assinatura.detalhe)], 'nota-meia') : null;
  const c = dados.cliente;
  const cliente = campoNota('cliente', 'Cliente (tomador)', c?.nome ? [h('b', { class: 'nota-cliente' }, c.nome), sub(c.documento), sub(c.endereco)] : null, depois ? 'nota-p-cliente' : 'nota-larga');
  const competencia = campoNota('competencia', 'Competência', dados.competencia ? h('b', {}, data(dados.competencia)) : null, depois ? 'nota-p-comp' : 'nota-meia');
  const corpo = [
    opcional('substitui', 'Substitui', dados.substitui, 'nota-larga'),
    campoNota('servico', 'Serviço (lista nacional)', dados.servico, 'nota-meia'),
    campoNota('descricao', 'Descrição na nota', dados.descricao ? h('span', { class: 'nota-texto' }, dados.descricao) : null, (dados.descricao || '').length > 140 ? 'nota-larga' : 'nota-meia'), // texto comprido usa a linha toda
    depois ? null : competencia,
    campoNota('local', 'Local da prestação', dados.local, 'nota-meia'),
    opcional('obra', 'Obra', dados.obra, 'nota-larga'),
    opcional('imovel', 'Imóvel (IBS/CBS)', dados.imovel, 'nota-larga'),
    campoNota('tributacao', 'Tributação', dados.tributacao, 'nota-larga'),
    opcional('cTribMun', 'Código municipal', dados.cTribMun, 'nota-meia'),
    opcional('cNbs', 'Código NBS', dados.cNbs, 'nota-meia'),
  ];
  const valor = campoNota('valor', 'Valor do serviço', temValor(dados.valor) ? moeda(dados.valor) : null, 'nota-valor');
  const carimbo = h('div', { class: 'nota-campo nota-carimbo', dataset: { campo: 'carimbo' } }, h('dt', { class: 'visualmente-oculto' }, 'Carimbo'),
    h('dd', {}, lugarDoCarimbo(situacao, { simulacao, teste })));
  const faixa = simulacao || (!depois && demo) ? h('p', { class: 'nota-faixa' }, 'SIMULAÇÃO: esta nota não vale como nota fiscal')
    : teste ? h('p', { class: 'nota-faixa' }, 'AMBIENTE DE TESTES: nota sem validade jurídica') : null;
  const id = `nota${++seq}`;
  const selo = situacao === 'emitida' && (simulacao || teste) ? seloSituacao(simulacao ? 'simulacao' : 'teste', rotulo)
    : situacao === 'enviando' ? seloSituacao('enviando', rotulo) : seloSituacao(situacao, rotulo || (situacao === 'pendente' ? 'Pendente de confirmação' : undefined));
  const cab = h('header', { class: `nota-cab${depois ? ' nota-claro' : ''}` }, h(nivel, { id }, titulo), quieto ? h('p', {}, quieto) : null, selo);
  return h('article', { class: `nota nota-${situacao}${depois ? ' nota-resultado' : ''}`, 'aria-labelledby': id }, faixa, cab,
    depois
      ? [h('dl', { class: 'nota-resumo nota-claro' }, cliente, competencia, valor, carimbo),
        h('div', { class: 'nota-picote nota-divisa' }),
        h('dl', { class: 'nota-campos' }, emitente, assinatura, corpo)]
      : [h('dl', { class: 'nota-campos' }, emitente, assinatura, cliente, corpo),
        h('div', { class: 'nota-picote nota-divisa' }),
        h('dl', { class: 'nota-pe nota-claro' }, valor, carimbo)]);
}

// ----- tabela de trabalho ordenável -----
// colunas: [{ id: 'cliente', rotulo: 'Cliente', ordenar: true }] → classe col-<id> (cliente, desc, num, data, sit, valor).
// linhas: [{ href | onclick, classe: 'linha-pendente', celulas: { cliente: texto|Node, valor: { conteudo, ordem: 1200.5 } } }]
// grupos (em vez de linhas): [{ titulo, extra, linhas }]. A ordem de chegada é a da tela até a pessoa tocar num cabeçalho.
export function tabela({ legenda, colunas, linhas = [], grupos, cartoes = true, classe = '' }) {
  const celula = (l, col, i) => {
    const v = l.celulas?.[col.id];
    const par = v && typeof v === 'object' && !(v instanceof Node) && !Array.isArray(v);
    let conteudo = par ? v.conteudo : v;
    const ordem = par ? v.ordem : undefined;
    if (i === 0 && (l.href || l.onclick)) conteudo = l.href ? h('a', { class: 'abre', href: l.href, onclick: l.onclick }, conteudo) : h('button', { class: 'abre', type: 'button', onclick: l.onclick }, conteudo);
    return h('td', { class: `col-${col.id}`, 'data-v': ordem === undefined || ordem === null ? null : String(ordem) }, conteudo);
  };
  const linha = (l) => h('tr', { class: l.classe, dataset: { linha: '1' } }, colunas.map((col, i) => celula(l, col, i)));
  const corpo = (g) => h('tbody', {}, g.titulo ? h('tr', { class: 'grupo' }, h('th', { colspan: String(colunas.length), scope: 'rowgroup' }, h('b', {}, g.titulo), g.extra)) : null, g.linhas.map(linha));
  const t = h('table', { class: `tabela${cartoes ? ' cartoes' : ''} ${classe}`.trim() },
    legenda ? h('caption', { class: 'visualmente-oculto' }, legenda) : null,
    h('thead', {}, h('tr', {}, colunas.map((col) => h('th', { class: `col-${col.id}`, scope: 'col' },
      col.ordenar ? h('button', { class: 'ordenar', type: 'button', onclick: (e) => ordenar(t, e.currentTarget.closest('th')) }, col.rotulo) : col.rotulo)))),
    (grupos || [{ linhas }]).map(corpo));
  return t;
}
function ordenar(t, th) {
  const k = th.cellIndex;
  const sobe = th.getAttribute('aria-sort') !== 'ascending';
  for (const x of t.querySelectorAll('th[aria-sort]')) x.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', sobe ? 'ascending' : 'descending');
  const chave = (tr) => tr.cells[k].dataset.v ?? tr.cells[k].textContent.trim();
  const comparar = (a, b) => {
    const x = chave(a); const y = chave(b);
    return x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y)) ? Number(x) - Number(y) : x.localeCompare(y, 'pt-BR', { numeric: true });
  };
  for (const corpo of t.tBodies) corpo.append(...[...corpo.querySelectorAll('tr[data-linha]')].sort((a, b) => (sobe ? 1 : -1) * comparar(a, b)));
}

// ----- fila do que está parado na empresa aberta -----
// itens: [{ situacao, rotulo, motivo, detalhe, acao: { texto, href } }].
export function filaPendencias(itens) {
  return h('ul', { class: 'fila' }, itens.map((i) => h('li', { class: `fila-item fila-${i.situacao}` }, seloSituacao(i.situacao, i.rotulo),
    h('div', { class: 'fila-motivo' }, i.motivo, i.detalhe ? h('span', {}, i.detalhe) : null),
    i.acao ? h('a', { class: 'btn', href: i.acao.href }, i.acao.texto) : null)));
}

// Etiqueta do que está parado, na abertura: etiquetaParado('pendente', '1 nota espera a Receita: não emita de novo', '#/notas?situacao=pendente').
export function etiquetaParado(situacao, texto, href) {
  return typeof href === 'string'
    ? h('a', { class: `parado parado-${situacao}`, href }, desenhoSituacao(situacao), texto)
    : h('button', { class: `parado parado-${situacao}`, type: 'button', onclick: href }, desenhoSituacao(situacao), texto);
}

// Diálogo modal: título, corpo e rodapé; Esc, o × e o toque fora fecham e o foco volta a quem abriu.
// `baixo`: folha que sobe do pé da tela (o "Mais" do celular).
export function dialogo({ titulo, conteudo, rodape, baixo = false, classe = '' }) {
  const id = `dlg${++seq}`;
  const d = h('dialog', { class: `dialogo${baixo ? ' dialogo-baixo' : ''} ${classe}`.trim(), 'aria-labelledby': id },
    h('header', {}, h('h2', { id }, titulo), h('button', { class: 'btn-icone', type: 'button', 'aria-label': 'Fechar', onclick: () => d.close() }, icone('M6 6l12 12M18 6L6 18'))),
    h('div', { class: 'dialogo-corpo' }, conteudo),
    rodape ? h('footer', {}, rodape) : null);
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  // "Voltar" do navegador ou do aparelho leva a outra tela: o diálogo não pode ficar sobre ela (um "Enviar agora"
  // ainda enviaria). O redesenho da mesma tela (hashchange criado pelo app) não mexe nele.
  const aoNavegar = (e) => { if (e.isTrusted) d.close(); };
  window.addEventListener('hashchange', aoNavegar);
  d.addEventListener('close', () => { window.removeEventListener('hashchange', aoNavegar); d.remove(); });
  document.body.append(d);
  d.showModal();
  return d;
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

// ---------- abrir em outra aba ----------
// O navegador pode não ter window.open (há extensão que o troca), lançar erro ou não abrir nada (pop-up bloqueado: devolve null
// ou, com alguns bloqueadores, uma janela falsa). Toda tela abre abas por aqui: ou a aba abre, ou a pessoa recebe o arquivo ou
// um aviso. Nunca fica em silêncio.
function tentarAba(url) {
  if (typeof window.open !== 'function') return { aba: null, semFuncao: true };
  try {
    const aba = window.open(url, '_blank');
    if (!aba || aba.window !== aba) return { aba: null, semFuncao: false };
    aba.opener = null; // a página aberta não alcança o app
    return { aba, semFuncao: false };
  } catch { return { aba: null, semFuncao: true }; }
}
// Alternativa sem window.open: um link comum. O navegador só o aceita logo depois do toque; passado esse tempo, devolve false.
function abrirPorLink(url) {
  if (navigator.userActivation?.isActive === false) return false;
  const a = h('a', { href: url, target: '_blank', rel: 'noopener' });
  document.body.append(a); a.click(); a.remove();
  aviso('Aberto em outra aba. Se ela não apareceu, permita pop-ups deste site no navegador.', 7000);
  return true;
}

// Endereço já conhecido (ex.: WhatsApp). Bloqueado, o aviso traz o link: o toque nele o navegador aceita.
export function abrirAba(url, nome) {
  const { aba, semFuncao } = tentarAba(url);
  if (aba || (semFuncao && abrirPorLink(url))) return;
  avisoErro(['O navegador não deixou abrir outra aba. ', h('a', { href: url, target: '_blank', rel: 'noopener', onclick: () => setTimeout(limparAvisoErro) }, nome)]);
}

// Arquivo que ainda vem do servidor. A aba abre já no toque: depois da espera, o navegador a bloquearia.
// `buscar` devolve um File; se ele falhar (ex.: o servidor recusou), a aba vazia fecha e o erro volta para a tela mostrar.
export async function abrirArquivoEmAba(buscar) {
  const { aba, semFuncao } = tentarAba('');
  let arquivo;
  try { arquivo = await buscar(); } catch (e) { aba?.close(); throw e; }
  const url = URL.createObjectURL(arquivo);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  if (aba) { aba.location.href = url; return; }
  if (semFuncao && abrirPorLink(url)) return;
  baixarArquivo(arquivo.name, arquivo, arquivo.type);
  aviso('O navegador não deixou abrir outra aba. O arquivo foi baixado.', 7000);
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
