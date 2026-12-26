// Troca rápida de empresa: um painel sobre a tela atual (clique na empresa aberta ou Ctrl/⌘ + K).
// A lista abre na hora com a última cópia em memória e se atualiza por trás. A pessoa continua na
// mesma área (e no mesmo período) em que estava: Notas de novembro de uma → Notas de novembro da outra.
import { h, aviso, icone, iniciais, plural, semAcento, dataDeInstante, seloSituacao } from './ui.js';
import { api } from './api.js';
import { comCache } from './store.js';
import { estado, entrarNaEmpresa, cancelarTroca, empresasRecentes, destinoDaTroca } from './app.js';

// ----- identidade visual: a mesma empresa tem sempre a mesma cor (ajuda a notar que se está na errada) -----
const corDa = (id) => { let n = 0; for (const c of String(id || '')) n = (n * 31 + c.charCodeAt(0)) >>> 0; return (n % 8) + 1; };
export const avatarEmpresa = (e, classe = '') => h('span', { class: `avatar-empresa cor-${corDa(e.id)} ${classe}`.trim(), 'aria-hidden': 'true' }, iniciais(e.nome));

// ----- situação de uma empresa em uma etiqueta: só o mais urgente -----
const MES = 30 * 86400_000;
export const venceEmBreve = (e) => !!e.certificadoValidoAte && !e.certificadoVencido && new Date(e.certificadoValidoAte) - Date.now() < MES;
// Certificado próprio de quem emite por procuração, usado só na NF-e.
const nfeVencendo = (e) => !!e.certificadoNfeValidoAte && new Date(e.certificadoNfeValidoAte) - Date.now() < MES;
export const precisaAtencao = (e) => e.pendentes > 0 || e.rejeitadas > 0 || nfeVencendo(e) || e.certificadoVencido || !e.certificadoValidoAte || !!e.consultaRecusadaEm || venceEmBreve(e);
export function sinalDaEmpresa(e) {
  if (e.pendentes) return [plural(e.pendentes, 'nota pendente', 'notas pendentes'), 'marcador-alerta'];
  if (e.certificadoVencido) return ['Certificado vencido', 'marcador-erro'];
  // A Receita recusou a última consulta: por procuração, é o sinal de que ela não está vigente.
  if (e.consultaRecusadaEm) return [e.porProcuracao ? 'Procuração recusada pela Receita' : 'Consulta recusada pela Receita', 'marcador-erro'];
  // Sem certificado (da empresa ou do escritório, por procuração) a empresa não emite pelo app.
  if (!e.certificadoValidoAte) return [e.porProcuracao ? 'Sem certificado do escritório' : 'Sem certificado', 'marcador-alerta'];
  if (e.rejeitadas) return [plural(e.rejeitadas, 'nota rejeitada', 'notas rejeitadas'), 'marcador-erro'];
  if (venceEmBreve(e)) return [`Certificado vence ${dataDeInstante(e.certificadoValidoAte)}`, 'marcador-alerta'];
  if (e.certificadoNfeVencido) return ['Certificado da NF-e vencido', 'marcador-erro'];
  if (nfeVencendo(e)) return [`Certificado da NF-e vence ${dataDeInstante(e.certificadoNfeValidoAte)}`, 'marcador-alerta'];
  return null;
}

// Todos os motivos de uma empresa, na mesma ordem de urgência: na carteira, quem tem dois problemas mostra os dois.
export function motivosDaEmpresa(e) {
  return [
    e.pendentes ? ['pendente', plural(e.pendentes, 'nota pendente', 'notas pendentes')] : null,
    e.certificadoVencido ? ['recusada', 'Certificado vencido'] : null,
    e.consultaRecusadaEm ? ['recusada', e.porProcuracao ? 'Procuração recusada pela Receita' : 'Consulta recusada pela Receita'] : null,
    !e.certificadoVencido && !e.certificadoValidoAte ? ['certificado', e.porProcuracao ? 'Sem certificado do escritório' : 'Sem certificado'] : null,
    e.rejeitadas ? ['rejeitada', plural(e.rejeitadas, 'nota rejeitada', 'notas rejeitadas')] : null,
    venceEmBreve(e) ? ['certificado', `Certificado vence ${dataDeInstante(e.certificadoValidoAte)}`] : null,
    e.certificadoNfeVencido ? ['recusada', 'Certificado da NF-e vencido']
      : nfeVencendo(e) ? ['certificado', `Certificado da NF-e vence ${dataDeInstante(e.certificadoNfeValidoAte)}`] : null,
  ].filter(Boolean);
}

// Nome, cidade ou CNPJ (com ou sem pontuação). Várias palavras: todas precisam aparecer, em qualquer ordem.
export function filtrarEmpresas(empresas, termo) {
  const t = semAcento(termo).trim();
  if (!t) return empresas;
  const dig = t.replace(/[^0-9a-z]/g, '');
  const palavras = t.split(/\s+/);
  // Quem casa pelo nome ou pelo CNPJ vem antes de quem só casa com a ajuda da cidade: o Enter abre a primeira, e
  // "oficina sao" não pode abrir a OFICINA BOA VISTA só porque ela fica em São Paulo. Em cada grupo, a ordem recebida.
  const peloNome = [];
  const pelaCidade = [];
  for (const e of empresas) {
    const nome = semAcento(e.nome);
    const texto = `${nome} ${semAcento(e.municipio?.nome)}`;
    if (palavras.every((p) => nome.includes(p))
      || (dig.length >= 3 && /\d/.test(dig) && semAcento(e.documentoFormatado).replace(/[^0-9a-z]/g, '').includes(dig))) peloNome.push(e);
    else if (palavras.every((p) => texto.includes(p))) pelaCidade.push(e);
  }
  return [...peloNome, ...pelaCidade];
}

// ----- lista em memória, por conta -----
let copia = null; // { usuarioId, empresas }
export function lembrarLista(empresas) { if (estado.conta) copia = { usuarioId: estado.conta.usuarioId, empresas }; }
const listaEmMemoria = () => (copia && copia.usuarioId === estado.conta?.usuarioId ? copia.empresas : null);
async function buscarLista() {
  const usuario = estado.conta?.usuarioId;
  const { empresas } = await comCache('empresas', () => api('GET', '/api/empresas'));
  if (usuario === estado.conta?.usuarioId) lembrarLista(empresas);
  return empresas;
}

// A porta-etiqueta confirma a troca (um realce curto e o recado com o nome completo); o leitor de tela ouve o nome.
function confirmarTroca(e) {
  const barra = document.getElementById('empresa-ativa');
  barra.classList.remove('trocou');
  requestAnimationFrame(() => { barra.classList.add('trocou'); setTimeout(() => barra.classList.remove('trocou'), 1600); });
  document.getElementById('anuncio').textContent = `Empresa aberta: ${e.nome || e.documentoFormatado || ''}`;
  aviso(`Agora em: ${e.nome || e.documentoFormatado || ''}`, 3000, { calado: true });
}

const teclaMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
export const ATALHO = teclaMac ? '⌘ K' : 'Ctrl K';
let aberto = null;

export function abrirTroca() {
  if (!estado.conta || aberto?.open) return;
  aberto?.remove(); // fechado agora mesmo: o evento "close" dele ainda não chegou
  // Uma nota a caminho da Receita: trocar agora esconderia o resultado dela.
  if (estado.emitindo) { aviso('Aguarde a resposta da Receita para trocar de empresa.'); return; }
  const comPonteiro = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const atual = estado.conta.prestadorId;
  const destino = destinoDaTroca(location.hash);
  let empresas = listaEmMemoria();
  let opcoes = []; // [{ empresa, el }], na ordem da tela
  let ativa = 0;
  let trocando = false;

  const entrada = h('input', { type: 'search', class: 'troca-entrada', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'troca-lista', 'aria-autocomplete': 'list',
    'aria-label': 'Buscar empresa por nome, CNPJ ou cidade', placeholder: 'Buscar por nome, CNPJ ou cidade', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'go',
    autofocus: comPonteiro });
  const lista = h('div', { id: 'troca-lista', class: 'troca-lista', role: 'listbox', 'aria-label': 'Empresas' });
  const estadoLista = h('p', { class: 'troca-estado', role: 'status' });
  const dialogo = h('dialog', { class: 'troca', 'aria-labelledby': 'troca-titulo' },
    h('div', { class: 'troca-topo' },
      // No celular o foco começa no título: o teclado só sobe quando a pessoa toca na busca.
      h('h2', { id: 'troca-titulo', tabindex: '-1', autofocus: !comPonteiro }, 'Trocar de empresa'),
      h('button', { class: 'troca-fechar', type: 'button', 'aria-label': 'Fechar', onclick: () => dialogo.close() }, icone('M6 6l12 12M18 6L6 18'))),
    h('div', { class: 'campo busca-icone troca-busca' }, entrada),
    lista, estadoLista,
    h('div', { class: 'troca-pe' },
      h('a', { class: 'link', href: '#/empresas', onclick: () => dialogo.close() }, 'Todas as empresas'),
      h('a', { class: 'link', href: '#/empresas/nova', onclick: () => dialogo.close() }, 'Adicionar empresa'),
      h('span', { class: 'troca-teclas', 'aria-hidden': 'true' }, h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' escolher ', h('kbd', {}, 'Enter'), ' abrir ', h('kbd', {}, 'Esc'), ' fechar')));

  function marcar(i, { rolar = true } = {}) {
    if (!opcoes.length) { entrada.removeAttribute('aria-activedescendant'); return; }
    ativa = (i + opcoes.length) % opcoes.length;
    opcoes.forEach((o, n) => o.el.setAttribute('aria-selected', String(n === ativa)));
    entrada.setAttribute('aria-activedescendant', opcoes[ativa].el.id);
    if (rolar) opcoes[ativa].el.scrollIntoView({ block: 'nearest' });
  }

  async function escolher(o) {
    if (!o || trocando) return;
    if (o.empresa.id === atual) { dialogo.close(); return; }
    trocando = true;
    dialogo.setAttribute('aria-busy', 'true');
    o.el.classList.add('abrindo');
    estadoLista.textContent = `Abrindo ${o.empresa.nome || 'a empresa'}…`;
    try {
      const abriu = await entrarNaEmpresa(o.empresa.id, destino, { substituir: true });
      trocando = false;
      dialogo.close();
      if (abriu) confirmarTroca(o.empresa);
    } catch (e) {
      estadoLista.textContent = e.status === 0 ? 'Sem internet: não foi possível trocar de empresa agora.' : e.message;
      o.el.classList.remove('abrindo');
      dialogo.removeAttribute('aria-busy');
      trocando = false;
    }
  }

  const opcao = (e, n) => {
    const el = h('div', { class: 'troca-item', role: 'option', id: `troca-op-${n}`, 'aria-selected': 'false' },
      avatarEmpresa(e),
      h('span', { class: 'troca-nome' }, e.nome || 'Empresa sem nome'),
      h('span', { class: 'troca-sub' }, e.documentoFormatado, e.municipio ? ` · ${e.municipio.nome} - ${e.municipio.uf}` : null),
      h('span', { class: 'troca-motivos' }, e.id === atual ? h('span', { class: 'selo selo-neutro' }, 'Aberta') : null,
        motivosDaEmpresa(e).map(([situacao, texto]) => seloSituacao(situacao, texto))));
    const o = { empresa: e, el };
    el.addEventListener('click', () => escolher(o));
    // O ponteiro e as setas usam o mesmo destaque: nunca há duas linhas realçadas.
    el.addEventListener('pointermove', () => { const i = opcoes.indexOf(o); if (i !== ativa) marcar(i, { rolar: false }); });
    return o;
  };

  function mostrar() {
    if (!empresas) return;
    const termo = entrada.value;
    const porNome = [...empresas].sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'));
    const grupos = [];
    if (termo.trim()) grupos.push([null, filtrarEmpresas(porNome, termo)]);
    else {
      // Sem busca: as abertas há pouco primeiro. Abrir o painel e apertar Enter volta à empresa anterior.
      const recentes = empresas.length > 5 ? empresasRecentes().filter((id) => id !== atual).map((id) => empresas.find((e) => e.id === id)).filter(Boolean).slice(0, 4) : [];
      if (recentes.length) grupos.push(['Abertas há pouco', recentes]);
      // Depois, quem precisa de atenção; o resto, por nome.
      const outras = porNome.filter((e) => !recentes.includes(e));
      const atencao = outras.filter(precisaAtencao);
      grupos.push(['Precisam de atenção', atencao]);
      grupos.push([recentes.length || atencao.length ? 'Demais empresas' : null, outras.filter((e) => !atencao.includes(e))]);
    }
    opcoes = [];
    lista.replaceChildren(...grupos.filter(([, es]) => es.length).map(([titulo, es], g) => {
      const itens = es.map((e) => { const o = opcao(e, opcoes.length); opcoes.push(o); return o.el; });
      return titulo ? h('div', { role: 'group', 'aria-labelledby': `troca-g${g}` }, h('div', { class: 'troca-grupo', id: `troca-g${g}` }, titulo), itens) : itens;
    }).flat());
    estadoLista.textContent = !empresas.length ? 'Nenhuma empresa cadastrada.' : !opcoes.length ? `Nenhuma empresa com "${termo.trim()}".` : termo.trim() ? plural(opcoes.length, 'empresa encontrada', 'empresas encontradas') : '';
    // Começa na primeira que não é a atual: Enter sempre leva a algum lugar.
    const primeira = opcoes.findIndex((o) => o.empresa.id !== atual);
    marcar(primeira < 0 ? 0 : primeira, { rolar: false });
    lista.scrollTop = 0;
  }

  entrada.addEventListener('input', mostrar);
  dialogo.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    // Com texto na busca, o primeiro Esc do navegador só limparia o campo: no meio da troca, Esc é cancelar.
    if (e.key === 'Escape' && trocando) { e.preventDefault(); dialogo.close(); return; }
    const passo = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (passo && opcoes.length) {
      e.preventDefault();
      marcar(Math.abs(passo) === 1 ? ativa + passo : Math.min(opcoes.length - 1, Math.max(0, ativa + passo)));
    } else if (e.key === 'Enter' && (e.target === entrada || e.target.id === 'troca-titulo')) { e.preventDefault(); escolher(opcoes[ativa]); }
  });
  // Toque ou clique fora do painel fecha.
  dialogo.addEventListener('click', (e) => { if (e.target === dialogo) dialogo.close(); });
  dialogo.addEventListener('close', () => { if (trocando) cancelarTroca(); if (aberto === dialogo) aberto = null; dialogo.remove(); });

  aberto = dialogo;
  document.body.append(dialogo);
  if (empresas) mostrar(); else estadoLista.textContent = 'Carregando empresas…';
  dialogo.showModal();
  buscarLista().then((novas) => {
    if (aberto !== dialogo || trocando) return;
    const primeiraVez = !empresas;
    const mudou = JSON.stringify(novas) !== JSON.stringify(empresas);
    empresas = novas;
    if (!mudou) return;
    // A atualização não tira a pessoa da linha em que ela já está.
    const marcada = primeiraVez ? null : opcoes[ativa]?.empresa.id;
    const rolagem = lista.scrollTop;
    mostrar();
    const i = opcoes.findIndex((o) => o.empresa.id === marcada);
    if (i >= 0) { marcar(i, { rolar: false }); lista.scrollTop = rolagem; }
  }).catch((e) => {
    if (aberto !== dialogo || empresas) return;
    estadoLista.textContent = e.status === 0 ? 'Sem internet: a lista de empresas aparece quando a conexão voltar.' : e.message;
  });
}
export const fecharTroca = () => aberto?.close();

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && estado.conta?.usuarioId) {
    e.preventDefault();
    if (aberto?.open) aberto.close(); else abrirTroca();
  }
});
