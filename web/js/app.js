// Roteador e inicialização do PWA.
import { api, ErroApi, urlConta, saidaPendente, marcarSaida } from './api.js';
import { h, anexar, aviso, limparAvisoErro, esqueleto, blocoErro, dialogo, icone, ICONES } from './ui.js';
import { definirConta, recuperarContaOffline, sessaoEncerrada, temLegadoEmQuarentena, excluirDadosDaConta, sincronizarTodos, contaGuardada, contaNaoFoiGuardada, apagarCopiasDaConta, esquecerContaNestaAba } from './store.js';
import * as entrar from './views/entrar.js';
import * as conta from './views/conta.js';
import * as inicio from './views/inicio.js';
import * as clientes from './views/clientes.js';
import * as servicos from './views/servicos.js';
import * as nota from './views/nota.js';
import * as revisao from './views/revisao.js';
import * as resultado from './views/resultado.js';
import * as historico from './views/historico.js';
import * as perfil from './views/perfil.js';
import * as instalar from './views/instalar.js';
import * as empresas from './views/empresas.js';
import * as pendencias from './views/pendencias.js';
import * as tomadas from './views/tomadas.js';
import * as nfeRecebidas from './views/nfe-recebidas.js';
import * as sefaz from './views/sefaz.js';
import * as onedrive from './views/onedrive.js';
import * as assistida from './views/assistida.js';
import * as procurador from './views/procurador.js';
import * as assistente from './views/assistente.js';
import * as assistenteConfig from './views/assistente-config.js';
import * as empresasLote from './views/empresas-lote.js';
import * as backup from './views/backup.js';
import * as email from './views/email.js';
import { abrirTroca, fecharTroca, mostrarContagem, ATALHO } from './trocar-empresa.js';
import { periodoDaRota, paramsDaRota } from './periodo.js';

const rotas = [
  ['/entrar', entrar.tela],
  ['/conta', conta.tela],
  ['/', inicio.tela],
  ['/nova', nota.nova],
  ['/clonar', nota.clonarUltima],
  ['/nota/:id', nota.tela],
  ['/nota/:id/revisao', revisao.tela],
  ['/nota/:id/resultado', resultado.tela],
  ['/nota/:id/assistida', assistida.tela],
  ['/notas', historico.tela],
  ['/notas/:id', resultado.detalhe],
  ['/notas/:id/email', email.enviar],
  ['/clientes', clientes.lista],
  ['/clientes/novo', clientes.formulario],
  ['/clientes/:id', clientes.formulario],
  ['/servicos', servicos.lista],
  ['/servicos/novo', servicos.formulario],
  ['/servicos/:id', servicos.formulario],
  ['/perfil', perfil.tela],
  ['/instalar', instalar.tela],
  ['/empresas', empresas.lista],
  ['/pendencias', pendencias.tela],
  ['/empresas/nova', empresas.nova],
  ['/empresas/lote', empresasLote.tela],
  ['/backup', backup.tela],
  ['/email', email.configurar],
  ['/procurador', procurador.tela],
  ['/tomadas', tomadas.lista],
  ['/tomadas/:id', tomadas.detalhe],
  ['/nfe-recebidas', nfeRecebidas.lista],
  ['/nfe-recebidas/:id', nfeRecebidas.detalhe],
  ['/sefaz', sefaz.lista],
  ['/sefaz/configurar/:modelo', sefaz.configurar],
  ['/sefaz/nova/:modelo', sefaz.nova],
  ['/sefaz/nota/:id', sefaz.nota],
  ['/sefaz/nota/:id/revisao', sefaz.revisao],
  ['/sefaz/produtos/:modelo', sefaz.produtos],
  ['/sefaz/produtos/:modelo/:id', sefaz.produto],
  ['/onedrive', onedrive.tela],
  ['/assistente', assistente.tela],
  ['/assistente/configurar', assistenteConfig.configurar],
  ['/assistente/:id', assistente.tela],
];
// Áreas que existem em qualquer empresa: ao trocar de empresa, a pessoa continua na mesma área
// (das notas tomadas de uma para as notas tomadas da outra), em vez de voltar ao Início.
export const AREAS_DA_EMPRESA = ['/', '/notas', '/tomadas', '/nfe-recebidas', '/sefaz', '/clientes', '/servicos', '/perfil', '/assistente'];
export const areaDe = (caminho) => { const a = `/${String(caminho || '').split('/')[1] || ''}`; return AREAS_DA_EMPRESA.includes(a) ? a : '/'; };
// Fechar o mês de dezenas de empresas: a troca leva junto o período e a situação escolhidos na lista.
// Busca digitada e o registro aberto ficam para trás: são daquela empresa.
export function destinoDaTroca(hash) {
  const [caminho, qs] = (String(hash || '').replace(/^#/, '') || '/').split('?');
  const area = areaDe(caminho);
  if (caminho !== area) return area; // tela de um registro (nota, cliente…): volta à lista da área
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  const manter = area === '/notas' ? { ...(query.situacao ? { situacao: query.situacao } : {}), ...paramsDaRota(periodoDaRota(query)) }
    : area === '/tomadas' ? paramsDaRota(periodoDaRota(query))
      : area === '/nfe-recebidas' ? Object.fromEntries(['situacao', 'vence'].filter((k) => query[k]).map((k) => [k, query[k]]))
        : area === '/sefaz' ? Object.fromEntries(['modelo', 'situacao', 'mes'].filter((k) => query[k]).map((k) => [k, query[k]])) : {};
  const p = new URLSearchParams(manter).toString();
  return `${area}${p ? `?${p}` : ''}`;
}
// Lista de onde vem um registro aberto ("/nota/abc" é das notas); vazio se o caminho não é de um registro.
const listaDo = (caminho) => { const area = areaDe(String(caminho).replace(/^\/nota\//, '/notas/')); return area !== '/' && area !== caminho ? area : ''; };
// Telas de um registro que pertence a uma empresa: não existem na outra.
const REGISTRO_DA_EMPRESA = /^\/(nota|notas|clientes|servicos|tomadas|nfe-recebidas|sefaz)\/(?!novo$)[^/]+/;

// Empresas abertas há pouco neste aparelho (só os identificadores), para a troca rápida do escritório.
const chaveRecentes = () => `nss-empresas-recentes:${estado.conta?.usuarioId || ''}`;
export function empresasRecentes() {
  try { const v = JSON.parse(localStorage.getItem(chaveRecentes()) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
function lembrarEmpresa(id) {
  try { localStorage.setItem(chaveRecentes(), JSON.stringify([id, ...empresasRecentes().filter((x) => x !== id)].slice(0, 6))); } catch { /* armazenamento indisponível: segue sem a lista */ }
}

// Telas que funcionam sem uma empresa escolhida.
const SEM_EMPRESA = new Set(['/entrar', '/conta', '/instalar', '/empresas', '/pendencias', '/empresas/nova', '/empresas/lote', '/backup', '/email', '/onedrive', '/procurador', '/assistente', '/assistente/configurar']);
const semEmpresa = (caminho) => SEM_EMPRESA.has(caminho) || caminho.startsWith('/assistente/');

// `emitindo`: há uma nota a caminho da Receita nesta aba (não é hora de trocar de empresa).
export const estado = { conta: null, inicio: null, emitindo: false };

function casar(caminho) {
  for (const [padrao, fn] of rotas) {
    const nomes = [];
    const re = new RegExp(`^${padrao.replace(/:(\w+)/g, (_, n) => { nomes.push(n); return '([^/]+)'; })}$`);
    const m = caminho.match(re);
    if (m) return { fn, params: Object.fromEntries(nomes.map((n, i) => [n, decodeURIComponent(m[i + 1])])) };
  }
  return null;
}

export const ir = (hash, { substituir = false } = {}) => {
  if (substituir) location.replace(`#${hash}`); else location.hash = hash;
};

// Voltar para uma lista devolve a pessoa ao ponto em que estava (ex.: histórico longo de notas).
// Só vale para "voltar/avançar" de verdade: abrir uma tela por um link começa sempre do alto.
const rolagens = new Map();
let enderecoNaTela = null;
// Momento do último "voltar/avançar". Vale por instantes: se a volta sair do app (outra página) e não houver
// troca de tela aqui, a marca não pode sobrar para o próximo toque num link.
let voltouEm = -Infinity;
const marcarVolta = () => { voltouEm = performance.now(); };
window.navigation?.addEventListener('navigate', (e) => { if (e.navigationType === 'traverse') marcarVolta(); });
if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; // a posição é devolvida aqui, depois que a tela chega

// ----- a abertura: a parede com o título, em cima da mesa -----
// Toda view devolve { titulo, node, aba, voltar, tarefa, semAbas, daEmpresa, erro, abertura }. `abertura` é opcional:
//   { tipo: 'inicio'|'momento'|'lista'|'trabalho'|'entrada', titulo (h1, quando difere do título da página), sobre, frase,
//     acoes: Node[], peca: 'notas', cena: 'limpa'|'marca', classe }
// Sem ela, a moldura monta a da rota. 'lista' tem a peça pequena em pé no tampo; 'momento' com `peca` e sem `cena`
// mostra a peça no lugar da cena. A cena com a marca só vale para nota confirmada, fora de demonstração e testes.
const ABERTURAS = {
  '/': { tipo: 'inicio' }, '/entrar': { tipo: 'entrada' },
  '/notas': { tipo: 'lista', peca: 'carimbo', nome: 'Notas' }, '/tomadas': { tipo: 'lista', peca: 'escaninho', nome: 'Notas tomadas' },
  '/nfe-recebidas': { tipo: 'lista', peca: 'nfe', nome: 'Notas tomadas', titulo: 'Notas tomadas' }, '/empresas': { tipo: 'lista', peca: 'fichario', nome: 'Empresas' },
  '/sefaz': { tipo: 'lista', peca: 'notas', nome: 'NF-e e outras notas' },
  '/clientes': { tipo: 'lista', peca: 'clientes', nome: 'Clientes' }, '/servicos': { tipo: 'lista', peca: 'servicos', nome: 'Serviços salvos' },
  '/pendencias': { tipo: 'lista', peca: 'ampulheta', nome: 'Pendências' },
};
const aberturaDaRota = (caminho) => ABERTURAS[caminho] || { tipo: 'trabalho' };
const no = (id) => document.getElementById(id);

function mostrarAbertura(a) {
  const { tipo = 'trabalho', peca: nome } = a;
  const acoes = [a.acoes].flat().filter(Boolean);
  const marca = a.cena === 'marca' && estado.demo === false && estado.conta?.empresaAmbiente !== 'producao_restrita';
  const objeto = tipo === 'momento' && !!nome && !a.cena;
  const el = no('abertura');
  el.className = ['abertura', `abertura-${tipo}`, marca ? 'com-marca' : '', objeto ? 'momento-objeto' : '', a.classe || ''].filter(Boolean).join(' ');
  for (const [id, conteudo] of [['abertura-sobre', a.sobre], ['abertura-frase', a.frase], ['abertura-acoes', acoes]]) {
    const alvo = no(id);
    alvo.replaceChildren();
    anexar(alvo, conteudo ?? []);
    alvo.hidden = !alvo.childNodes.length;
  }
  // Peça: enfeite pequeno na lista (240 px) e grande no momento; nas outras aberturas a cena já é o desenho.
  const img = no('abertura-peca');
  const usa = !!nome && (tipo === 'lista' || objeto);
  img.hidden = !usa;
  if (usa) {
    const [l, a2] = nome === 'carimbo' ? (objeto ? [584, 900] : [156, 240]) : (objeto ? [480, 480] : [240, 240]);
    img.width = l; img.height = a2;
    const src = `/img/pecas/${nome}${objeto ? '' : '-p'}.webp`;
    if (img.getAttribute('src') !== src) img.src = src;
  }
  document.body.classList.toggle('tela-entrada', tipo === 'entrada');
  no('conteudo').className = tipo === 'inicio' || tipo === 'momento' ? 'mesa mesa-sobre' : 'mesa';
}

// ----- "Mais" (celular): o que não cabe na barra de baixo, numa folha que sobe -----
const NO_MAIS = [['/pendencias', 'pendencias', 'Pendências'], ['/sefaz', 'sefaz', 'NF-e de produtos, NFC-e e CT-e'], ['/clientes', 'clientes', 'Clientes'], ['/servicos', 'servicos', 'Serviços'], ['/assistente', 'assistente', 'Assistente'],
  ['/empresas', 'empresas', 'Empresas'], ['/conta', 'conta', 'Conta'], ['/nfe-recebidas', null, 'NF-e recebidas', ICONES.recebida], ['/perfil', null, 'Dados da empresa', ICONES.ajustes]];
// "Pendências" junta todas as empresas: com uma só, o Início já mostra tudo.
const variasEmpresas = () => (estado.conta?.empresas || 0) > 1;
let folhaMais = null;
function abrirMais() {
  if (folhaMais?.open) return;
  const aqui = `/${(location.hash.slice(2) || '').split(/[/?]/)[0]}`;
  const itens = NO_MAIS.filter(([, aba]) => aba !== 'pendencias' || variasEmpresas()).map(([rota, aba, rotulo, desenho]) => h('li', {}, h('a', { href: `#${rota}`, 'aria-current': aqui === rota ? 'page' : null, onclick: () => folhaMais.close() },
    aba ? document.querySelector(`.abas a[data-aba="${aba}"] svg`).cloneNode(true) : icone(desenho), rotulo,
    aba === 'pendencias' ? document.querySelector('#aba-pendencias .aba-conta').cloneNode(true) : null)));
  folhaMais = dialogo({
    titulo: 'Mais', baixo: true,
    conteudo: [h('ul', { class: 'menu-folha' }, itens,
      h('li', {}, h('button', { type: 'button', onclick: () => { folhaMais.close(); sair(); } }, icone('M14 4H5v16h9M10 12h11M17 8l4 4-4 4'), 'Sair da conta'))),
    h('p', { class: 'menu-folha-pe' }, `Conectado como ${estado.conta?.documentoFormatado || estado.conta?.email || 'você'}`)],
  });
}

// No celular a barra de baixo vem depois do conteúdo, para o Tab e o leitor de tela seguirem o que se vê;
// no computador ela é o meio do menu lateral.
const celular = window.matchMedia('(max-width: 56.1875em)');
function posicionarAbas() {
  if (celular.matches) no('conteudo').after(no('abas')); else no('menu').append(no('abas'));
}
celular.addEventListener('change', posicionarAbas);
posicionarAbas();

// ----- demonstração -----
// Nada pode parecer nota emitida antes de se saber se a Receita é simulada. O último valor visto neste aparelho vale
// na hora; `data-demo` no <html> ("sim" | "nao" | vazio = não se sabe) é o que ui.js e o CSS consultam.
const CHAVE_DEMO = 'nss-demo';
function marcarDemo(demo) {
  estado.demo = demo;
  document.documentElement.dataset.demo = demo === true ? 'sim' : demo === false ? 'nao' : '';
  no('faixa-demo').hidden = demo !== true;
}
let digitou = false; // há algo digitado nesta tela que um redesenho apagaria
let saude = null;
function consultarSaude() {
  let guardado = null;
  try { guardado = localStorage.getItem(CHAVE_DEMO); } catch { /* armazenamento indisponível */ }
  marcarDemo(guardado === '1' ? true : guardado === '0' ? false : undefined);
  saude = fetch('/api/saude').then((r) => r.json()).then((s) => {
    if (typeof s?.demo !== 'boolean') return;
    const mudou = estado.demo !== s.demo;
    marcarDemo(s.demo);
    try { localStorage.setItem(CHAVE_DEMO, s.demo ? '1' : '0'); } catch { /* segue sem guardar */ }
    // A resposta chegou depois de a tela ser desenhada: desenha de novo, se isso não apagar nada.
    if (mudou && renderizando && !digitou && !estado.emitindo) renderizar();
  }).catch(() => {});
}

let renderizando = 0;
let chaveNaTela = null;
async function renderizar() {
  const meu = ++renderizando;
  if (enderecoNaTela !== null) {
    rolagens.delete(enderecoNaTela); // reinsere no fim: o Map guarda as 50 telas mais recentes
    rolagens.set(enderecoNaTela, window.scrollY);
    if (rolagens.size > 50) rolagens.delete(rolagens.keys().next().value);
    enderecoNaTela = null;
  }
  const rolagem = performance.now() - voltouEm < 1000 ? rolagens.get(location.hash) || 0 : 0;
  voltouEm = -Infinity;
  const [caminho, qs] = (location.hash.slice(1) || '/').split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  const main = document.getElementById('conteudo');
  if (!estado.conta && caminho !== '/entrar' && caminho !== '/instalar') return ir('/entrar', { substituir: true });
  if (estado.conta && !estado.conta.prestadorId && !semEmpresa(caminho)) return ir(estado.conta.empresas ? '/empresas' : '/empresas/nova', { substituir: true });
  // "Voltar" para um registro aberto quando a empresa era outra: mostra a mesma área da empresa de agora,
  // em vez de "não encontrado". (Só entradas já visitadas têm a empresa anotada no histórico.)
  const empresaAgora = estado.conta?.prestadorId || null;
  if (empresaAgora && history.state?.empresa && history.state.empresa !== empresaAgora && REGISTRO_DA_EMPRESA.test(caminho)) {
    aviso('Aquela tela era de outra empresa. Estes são os dados da empresa aberta agora.', 5000);
    return ir(areaDe(caminho), { substituir: true });
  }
  if (empresaAgora && history.state?.empresa !== empresaAgora) history.replaceState({ ...history.state, empresa: empresaAgora }, '');
  // A barra da empresa muda junto com a empresa, sem esperar a tela nova carregar.
  if (barraDe !== `${empresaAgora}`) mostrarEmpresa();

  const rota = casar(caminho) || casar('/');
  // Filtro mudado pelo teclado: depois de redesenhar, o foco volta ao mesmo filtro (e não ao começo da tela).
  const focoAntes = document.activeElement?.dataset.foco || null;
  // Tela nova ou empresa nova: nada da anterior fica na parede enquanto a resposta não chega (o caminho sozinho não
  // basta: a troca de empresa acontece sem mudar de endereço). A parede já toma a forma da tela que vem.
  const chave = `${caminho}|${empresaAgora}`;
  if (chaveNaTela !== null && chaveNaTela !== chave) {
    const previa = aberturaDaRota(caminho);
    const inicial = caminho === '/' ? estado.conta?.empresaNome : null;
    mostrarAbertura(inicial ? { ...previa, classe: 'titulo-da-empresa' } : previa);
    const titulo = previa.nome || inicial || 'Carregando…';
    no('titulo').textContent = titulo;
    document.title = `${titulo === 'Carregando…' ? '' : `${titulo} · `}Nota Sem Stress`;
    no('voltar').hidden = true;
    digitou = false;
  }
  chaveNaTela = chave;
  // O esqueleto entra escondido e só aparece se a tela demorar: telas rápidas não piscam.
  // (Por tempo, não por animação: vale também para quem pediu "reduzir movimento".)
  const espera = esqueleto();
  espera.hidden = true;
  main.replaceChildren(espera);
  setTimeout(() => { espera.hidden = false; }, 250);
  // Só na primeira visita do aparelho: espera saber se é demonstração antes de desenhar uma nota.
  if (estado.demo === undefined) await Promise.race([saude, new Promise((ok) => { setTimeout(ok, 1500); })]);
  if (meu !== renderizando) return;
  let tela;
  try {
    tela = await rota.fn(rota.params, query);
  } catch (e) {
    // Sem internet não é erro: tela neutra, com o que dá para fazer agora e "Tentar de novo".
    const semRede = e instanceof ErroApi && e.status === 0;
    tela = {
      titulo: semRede ? 'Sem internet' : 'Não foi possível abrir', erro: true, abertura: { tipo: 'trabalho' },
      node: h('div', {}, blocoErro({
        tipo: semRede ? 'semRede' : e.status === 404 ? 'naoEncontrado' : e.status === 403 ? 'semAcesso' : 'erro',
        texto: [semRede ? 'Esta tela precisa de conexão. Você pode continuar preparando notas: elas ficam salvas como rascunho neste aparelho.'
          : e instanceof ErroApi ? e.message : 'Não foi possível abrir esta tela.',
        e.status === 404 && listaDo(caminho) ? 'O registro pode ter sido apagado ou ser de outra empresa. Confira a empresa aberta e procure na lista.' : null],
        acoes: [
          // Veio de um rascunho (escolher cliente/serviço): o caminho principal é voltar a ele, não abrir outro.
          semRede && query.para ? h('a', { class: 'btn btn-primario', href: `#/nota/${encodeURIComponent(query.para)}` }, 'Voltar ao rascunho') : null,
          // Registro que não existe nesta empresa: tentar de novo dá o mesmo erro; o caminho é a lista da área.
          e.status === 404 && listaDo(caminho) ? h('a', { class: 'btn btn-primario', href: `#${listaDo(caminho)}` }, 'Ver a lista')
            : h('button', { class: `btn ${semRede ? '' : 'btn-primario'}`, type: 'button', onclick: () => renderizar() }, 'Tentar de novo'),
          semRede && !query.para && estado.conta?.prestadorId ? h('a', { class: 'btn btn-primario', href: '#/nova' }, 'Preparar uma nota') : null,
          h('a', { class: 'btn btn-texto', href: '#/' }, 'Voltar ao início'),
        ].filter(Boolean),
      })),
    };
    if (!(e instanceof ErroApi)) console.error(e);
  }
  if (meu !== renderizando || !tela) return; // navegação mais nova em andamento
  estado.telaComErro = !!tela.erro;
  const abertura = tela.abertura || aberturaDaRota(caminho);
  // No Início o título da parede é o nome completo da empresa aberta (no celular ele já está no alto).
  const nomeNoInicio = !tela.erro && abertura.tipo === 'inicio' && !abertura.titulo ? estado.conta?.empresaNome : null;
  mostrarAbertura(nomeNoInicio ? { ...abertura, classe: `${abertura.classe || ''} titulo-da-empresa` } : abertura);
  // As duas abas de Tomadas (NFS-e e NF-e) têm o mesmo título, para a troca não parecer outra área.
  const nome = (!tela.erro && ABERTURAS[caminho]?.titulo) || tela.titulo;
  document.getElementById('titulo').textContent = abertura.titulo || nomeNoInicio || nome || 'Nota Sem Stress';
  document.title = `${nome ? `${nome} · ` : ''}Nota Sem Stress`;
  document.getElementById('voltar').hidden = !tela.voltar;
  // Telas de conta/escritório não são de uma empresa; telas de tarefa (nova nota, revisão…) escondem as abas no celular.
  // `daEmpresa`: a tela também abre sem empresa, mas agora mostra dados da que está aberta (conversas do assistente).
  const naEmpresa = !!estado.conta?.prestadorId && (!semEmpresa(caminho) || !!tela.daEmpresa) && !tela.semAbas;
  document.getElementById('abas').hidden = !estado.conta || !estado.conta.prestadorId || tela.semAbas;
  document.body.classList.toggle('sem-abas', !!tela.tarefa || !!tela.semAbas);
  document.body.classList.toggle('sem-menu', !estado.conta?.prestadorId || !!tela.semAbas);
  // Na Revisão a "Nova nota" do menu recua (na Pendente, o CSS faz o mesmo ao ver a nota pendente).
  document.body.classList.toggle('nova-rebaixada', /\/revisao$/.test(caminho) || !!tela.novaRebaixada);
  document.body.dataset.tela = caminho.split('/')[1] || 'inicio';
  document.body.classList.toggle('sem-empresa', !estado.conta?.prestadorId || !!tela.semAbas);
  const empresa = document.getElementById('empresa-ativa');
  // No computador a empresa aberta mora no alto da barra lateral e está sempre à vista; no celular, só nas telas dela.
  empresa.hidden = !estado.conta?.prestadorId || !!tela.semAbas;
  empresa.classList.toggle('fora-da-empresa', !naEmpresa);
  no('conectado').textContent = estado.conta?.documentoFormatado || estado.conta?.email || 'você';
  mostrarEmpresa();
  no('aba-pendencias').hidden = !variasEmpresas();
  mostrarContagem();
  // js/arranque.js usa isto para a moldura já abrir com (ou sem) o menu, sem pular.
  try { localStorage.setItem('nss-menu', estado.conta?.prestadorId ? '1' : '0'); } catch { /* segue sem guardar */ }
  if (NO_MAIS.some(([, aba]) => aba && aba === tela.aba) || tela.aba === 'perfil') no('mais').setAttribute('aria-current', 'true');
  else no('mais').removeAttribute('aria-current');
  for (const a of document.querySelectorAll('.abas a')) {
    // Só destinos com data-aba (a marca da barra lateral não é um): tela sem aba não marca nada.
    if (a.dataset.aba && a.dataset.aba === tela.aba) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  main.replaceChildren(tela.node);
  digitou = false;
  const mesmoFiltro = focoAntes ? [...document.querySelectorAll('#abertura [data-foco], #conteudo [data-foco]')].find((x) => x.dataset.foco === focoAntes) : null;
  (mesmoFiltro || main).focus({ preventScroll: true });
  window.scrollTo(0, rolagem);
  enderecoNaTela = location.hash;
}

// Nome, CNPJ e cor da empresa aberta. Empresa atendida por procuração: quem assina e consulta é o certificado do escritório.
let barraDe = null;
function mostrarEmpresa() {
  const c = estado.conta;
  const el = document.getElementById('empresa-ativa');
  barraDe = `${c?.prestadorId || null}`;
  if (!c?.prestadorId) return;
  el.querySelector('.ctx-atalho').textContent = ATALHO;
  el.querySelector('.ctx-nome').textContent = c.empresaNome || 'Empresa';
  el.querySelector('.ctx-cnpj').textContent = c.empresaDocumentoFormatado || '';
  const porProcuracao = !!c.empresaPorProcuracao;
  el.querySelector('.ctx-proc').hidden = !porProcuracao;
  mostrarAmbiente(el.querySelector('.ctx-ambiente'), c.empresaAmbiente);
  el.title = `${c.empresaNome || 'Empresa'}\nTrocar de empresa (${ATALHO})`;
}

// Produção é o normal e não leva selo; o que foge do normal (ambiente de testes, notas sem validade) aparece.
function mostrarAmbiente(amb, ambiente) {
  document.documentElement.dataset.ambiente = ambiente || ''; // ui.js: faixa de teste na folha da nota
  amb.hidden = ambiente !== 'producao_restrita';
  amb.textContent = 'Testes';
  amb.className = 'selo ctx-ambiente selo-teste';
}

// O ambiente aparece na barra da empresa; o selo do topo fica só para quando não há empresa aberta.
export async function atualizarSelo() {
  const ambiente = estado.inicio?.perfil?.ambiente;
  document.getElementById('selo-ambiente').hidden = true;
  if (ambiente && estado.conta && estado.conta.empresaAmbiente !== ambiente) {
    estado.conta = { ...estado.conta, empresaAmbiente: ambiente };
    const amb = document.querySelector('#empresa-ativa .ctx-ambiente');
    if (amb) mostrarAmbiente(amb, ambiente);
  }
}

// `empresa`: a empresa que esta aba quer abrir (padrão: a que já estava aberta).
// Vale sempre o último pedido: uma resposta atrasada (da empresa anterior) não desfaz a troca mais nova.
let ordemConta = 0;
let empresaPedida = null; // troca em andamento: quem recarregar a conta no meio dela pede a mesma empresa
// `aceitar(conta)`: última conferência antes de valer; se ela lançar, nada muda nesta aba.
export async function carregarConta({ permitirOffline = true, substituirTitular = false, usuarioEsperado, empresa, aceitar } = {}) {
  // Quem saiu sem internet continua com o cookie: completa a saída antes de perguntar quem está conectado.
  if (saidaPendente() && !(await concluirSaida())) {
    if (estado.conta) { estado.conta = null; esquecerContaNestaAba(); }
    if (!permitirOffline) throw new ErroApi(0);
    return null;
  }
  const ordem = ++ordemConta;
  try {
    const desejada = empresa !== undefined ? empresa : empresaPedida ?? estado.conta?.prestadorId ?? (await contaGuardada().catch(() => null))?.prestadorId ?? null;
    const conta = await api('GET', urlConta(desejada));
    if (ordem !== ordemConta) return estado.conta;
    // Resposta que não é a do nosso servidor (página de filtro ou proxy) não diz nada sobre a sessão.
    if (!conta?.usuarioId) throw new ErroApi(502, { erro: 'Não foi possível confirmar o titular da conta.' });
    if (usuarioEsperado && usuarioEsperado !== conta.usuarioId) throw new ErroApi(401, { erro: 'A conta mudou em outra aba. Entre novamente.' });
    if (!substituirTitular && estado.conta && estado.conta.usuarioId !== conta.usuarioId) {
      window.dispatchEvent(new CustomEvent('notavez:sessao-expirada'));
      // Outra conta entrou noutra aba: o tratador do evento cuida desta aba sem apagar a conta guardada da outra.
      throw new ErroApi(401, { erro: 'A conta mudou em outra aba. Entre novamente.', trocaTitular: true });
    }
    aceitar?.(conta);
    estado.inicio = null;
    estado.conta = await definirConta(conta);
  } catch (e) {
    if (ordem !== ordemConta) { if (!permitirOffline) throw e; return estado.conta; }
    // Sem rede, servidor fora (5xx), limite (429) ou resposta estranha não encerram a sessão:
    // só a resposta "sessão inválida" (401/403) encerra; conta trocada é tratada pelo evento.
    const recusa = e instanceof ErroApi && [401, 403].includes(e.status);
    // 401/403 sem `erro` no corpo veio do caminho (filtro, firewall), não do servidor: vale como sem conexão.
    const semRede = e instanceof ErroApi && (e.status === 0 || e.status === 429 || e.status >= 500 || (recusa && !e.dados?.erro));
    const encerra = recusa && !!e.dados?.erro && !e.dados?.trocaTitular;
    if (semRede || !(e instanceof ErroApi)) { if (permitirOffline || !estado.conta) estado.conta = await recuperarContaOffline(); }
    else if (encerra) estado.conta = await definirConta(null);
    if (!permitirOffline) throw e;
  }
  return estado.conta;
}

// Entra no ambiente de uma empresa: rascunhos e cópias locais são separados por empresa.
// Devolve false quando outra troca, mais nova, tomou o lugar desta.
let trocas = 0;
const naoDuranteEmissao = () => { if (estado.emitindo) throw new ErroApi(409, { erro: 'Aguarde a resposta da Receita para trocar de empresa.' }); };
// A pessoa fechou o painel antes de a empresa abrir: a resposta que ainda vem não muda mais nada.
export function cancelarTroca() { trocas++; ordemConta++; empresaPedida = null; }
export async function entrarNaEmpresa(id, destino = '/', { substituir = false } = {}) {
  naoDuranteEmissao();
  const meu = ++trocas;
  // O que foi digitado na empresa de agora sobe para a conta antes de sair dela (sem prender a troca numa rede ruim).
  if (estado.conta?.prestadorId && estado.conta.prestadorId !== id) {
    await Promise.race([sincronizarTodos().catch(() => {}), new Promise((ok) => { setTimeout(ok, 2000); })]);
    if (meu !== trocas) return false;
  }
  empresaPedida = id;
  try {
    await carregarConta({ permitirOffline: false, empresa: id, aceitar: (c) => {
      naoDuranteEmissao(); // a pessoa pode ter tocado em "Emitir nota" enquanto a resposta vinha
      if (c.prestadorId !== id) throw new ErroApi(409, { erro: 'Esta empresa não está mais disponível na sua conta.' });
    } });
  } finally { if (meu === trocas) empresaPedida = null; }
  // Cancelada, ou trocada por outra mais nova. Se a conta já mudou (cancelamento tarde demais), a tela acompanha.
  if (meu !== trocas && (empresaPedida || estado.conta?.prestadorId !== id)) return false;
  renderizando++; // a tela da empresa anterior, se ainda estava carregando, não aparece mais
  limparAvisoErro(); // erro de uma empresa não fica por cima da outra
  window.dispatchEvent(new CustomEvent('notavez:empresa-trocada')); // encerra o que era só da empresa anterior (ex.: download em lote)
  lembrarEmpresa(id);
  sincronizarTodos().catch(() => {});
  // Na mesma área o endereço não muda: desenha direto.
  if (`#${destino}` === (location.hash || '#/')) renderizar(); else ir(destino, { substituir });
  return true;
}

// Encerra a sessão no servidor. false = não chegou lá: a marca fica e o app tenta de novo.
let saindo = null;
function concluirSaida() {
  saindo ??= (async () => {
    try {
      const r = await Promise.race([api('POST', '/api/conta/sair', {}), new Promise((_, nao) => { setTimeout(() => nao(new ErroApi(0)), 8000); })]);
      if (r?.ok) marcarSaida(false);
    } catch (e) {
      // Recusa do próprio servidor (fora o limite de pedidos): não há sessão a encerrar.
      if (e instanceof ErroApi && e.status >= 400 && e.status < 500 && e.status !== 429 && e.dados.erro) marcarSaida(false);
    }
    return !saidaPendente();
  })().finally(() => { saindo = null; });
  return saindo;
}

export async function sair() {
  const usuario = estado.conta?.usuarioId;
  // Marca antes de enviar: fechar o app no meio do pedido não esquece a saída.
  marcarSaida(true);
  const concluiu = await concluirSaida();
  let limpou = true;
  await definirConta(null);
  if (contaNaoFoiGuardada()) limpou = false;
  try { await apagarCopiasDaConta(usuario); } catch { limpou = false; }
  // A lista de empresas abertas há pouco não fica no aparelho depois da saída.
  try { localStorage.removeItem(chaveRecentes()); } catch { /* armazenamento indisponível */ }
  estado.conta = null;
  estado.inicio = null;
  estado.ultimoResultado = null;
  limparAvisoErro(); // um erro fixo da conta que saiu não fica para a próxima
  if (!limpou) aviso('Não foi possível limpar os dados deste aparelho. Apague o armazenamento do site antes de emprestá-lo.', 10000);
  else if (!concluiu) aviso('Sem conexão: a saída só termina quando a internet voltar. Abra o app com internet antes de emprestar este aparelho.', 10000);
  else aviso('Você saiu. Rascunhos que ainda não subiram para a conta ficam neste aparelho e só aparecem ao entrar na mesma conta.');
  ir('/entrar');
}

function atualizarOnline() {
  document.getElementById('faixa-offline').hidden = navigator.onLine;
  if (navigator.onLine && !estado.conta && saidaPendente()) concluirSaida();
  if (!navigator.onLine || !estado.conta || empresaPedida) return; // trocando de empresa: a própria troca recarrega a conta
  const antes = `${estado.conta.usuarioId}:${estado.conta.prestadorId}`;
  // Re-desenha só se a conta ou a empresa mudaram: não apaga o que a pessoa está digitando.
  carregarConta({ permitirOffline: false })
    .then(() => { if (estado.telaComErro || `${estado.conta?.usuarioId}:${estado.conta?.prestadorId}` !== antes) renderizar(); return sincronizarTodos(); })
    // Servidor em 5xx/429 não encerra a sessão: só volta a "Entrar" quem de fato ficou sem conta.
    .catch((e) => { if (!(e instanceof ErroApi && e.status === 0) && !estado.conta) ir('/entrar'); });
}

// O roteador é por hash: seguir "#conteudo" trocaria de tela e apagaria o formulário. Só leva o foco ao conteúdo.
document.querySelector('.pular').addEventListener('click', (e) => { e.preventDefault(); document.getElementById('conteudo').focus(); });
document.getElementById('empresa-ativa').addEventListener('click', abrirTroca);
document.getElementById('mais').addEventListener('click', abrirMais);
document.getElementById('sair-menu').addEventListener('click', sair);
document.getElementById('voltar').addEventListener('click', () => {
  // Navegadores sem a API de navegação: o botão Voltar do app também devolve a posição da lista.
  if (history.length > 1) { marcarVolta(); history.back(); } else ir('/');
});
// Navegação de verdade fecha a troca de empresa; a tela que só se redesenha (busca terminada) não mexe no painel aberto.
window.addEventListener('hashchange', (e) => { if (e.isTrusted) { fecharTroca(); folhaMais?.close(); } renderizar(); });
window.addEventListener('online', atualizarOnline);
window.addEventListener('offline', atualizarOnline);
// "Sair" sem internet numa aba vale para as outras na hora (com internet, o 401 já as encerra).
window.addEventListener('storage', (e) => {
  if (e.key !== 'nss-saida-pendente' || !e.newValue || !estado.conta) return;
  estado.conta = null;
  estado.inicio = null;
  estado.ultimoResultado = null;
  esquecerContaNestaAba();
  ir('/entrar');
});
// Entrar com gov.br troca o cookie por fora do app: a saída que faltava vai antes, para não derrubar a sessão nova.
document.addEventListener('click', (e) => {
  const link = e.target.closest?.('a[href="/api/conta/govbr/entrar"]');
  if (!link || !saidaPendente()) return;
  e.preventDefault();
  concluirSaida().then((ok) => { if (ok) location.href = link.href; else aviso('Sem conexão com o servidor. Tente entrar de novo em instantes.'); });
});
window.addEventListener('notavez:sessao-expirada', async () => {
  // Abrir o app sem sessão (primeiro acesso) não é "sessão terminou".
  const tinhaSessao = !!estado.conta;
  const usuario = estado.conta?.usuarioId;
  estado.conta = null;
  estado.inicio = null;
  estado.ultimoResultado = null;
  renderizando++;
  limparAvisoErro();
  // O IndexedDB é de todas as abas: uma aba antiga não pode encerrar a conta que outra abriu.
  try {
    const guardada = await contaGuardada();
    if (!guardada || !usuario || guardada.usuarioId === usuario) await definirConta(null); else esquecerContaNestaAba();
  } catch { /* identidade em memória já encerrada */ }
  if (tinhaSessao) aviso('Sua sessão terminou. Seus rascunhos continuam guardados para a mesma conta. Entre novamente.');
  // Já na tela de entrada (ex.: retorno do gov.br com mensagem): não perde o que veio no endereço.
  if (!location.hash.startsWith('#/entrar')) ir('/entrar');
});

window.addEventListener('notavez:empresa-indisponivel', async () => {
  if (!estado.conta?.prestadorId) return;
  renderizando++;
  try { await carregarConta({ permitirOffline: false, empresa: null }); } catch {
    // Sem resposta do servidor: a empresa sai da sessão desta aba mesmo assim (evita repetir o pedido em laço).
    if (estado.conta?.prestadorId) estado.conta = await definirConta({ ...estado.conta, prestadorId: null, empresaNome: null });
  }
  aviso('Esta empresa não está mais disponível na sua conta. Escolha outra.');
  // Já em #/empresas o hash não muda: desenha direto.
  if (location.hash === '#/empresas') renderizar(); else ir('/empresas', { substituir: true });
});

window.addEventListener('notavez:conta-excluida', async (e) => {
  const titular = e.detail?.usuarioId || estado.conta?.usuarioId;
  if (estado.conta?.usuarioId === titular) renderizando++;
  let falhouLimpeza = false;
  try { await excluirDadosDaConta(titular); } catch { falhouLimpeza = true; }
  if (estado.conta?.usuarioId === titular) {
    estado.conta = null;
    estado.inicio = null;
    estado.ultimoResultado = null;
    await definirConta(null);
    if (contaNaoFoiGuardada()) falhouLimpeza = true;
    ir('/entrar');
  }
  if (falhouLimpeza) aviso('Conta excluída. Não foi possível limpar os dados locais: apague o armazenamento deste site nas configurações do navegador.');
});

let pedidoInstalacao = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedidoInstalacao = e; });
export const pedirInstalacao = () => pedidoInstalacao;
export const consumirPedidoInstalacao = (usado) => { if (pedidoInstalacao === usado) pedidoInstalacao = null; }; // não apaga um mais novo

// O rascunho da nota se salva sozinho; os outros formulários, não.
document.getElementById('conteudo').addEventListener('input', (e) => { if (e.target.type !== 'search') digitou = true; });
window.addEventListener('hashchange', () => { digitou = false; });

// ----- versão nova do app -----
// O app abre da cópia guardada (rápido, e com todos os arquivos da mesma versão). Quando uma versão nova termina de
// ser guardada: se a pessoa acabou de abrir e ainda não tocou em nada, recarrega; senão, oferece.
if ('serviceWorker' in navigator) {
  const aberto = performance.now();
  let mexeu = false;
  for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => { mexeu = true; }, { once: true, capture: true });
  const jaControlada = !!navigator.serviceWorker.controller; // primeira visita: não é versão nova
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!jaControlada) return;
    if (!mexeu && performance.now() - aberto < 15_000) { location.reload(); return; }
    document.getElementById('faixa-versao').hidden = false;
  });
  document.getElementById('atualizar-versao').addEventListener('click', () => {
    if (estado.emitindo) { aviso('Aguarde a resposta da Receita antes de atualizar.'); return; }
    if (digitou && !/^#\/nota\//.test(location.hash) && !confirm('O que você digitou nesta tela ainda não foi salvo e vai se perder. Atualizar mesmo assim?')) return;
    location.reload();
  });
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    // App instalado fica dias aberto: confere ao voltar para ele, no máximo uma vez por hora.
    let conferido = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - conferido < 3600_000) return;
      conferido = Date.now();
      reg.update().catch(() => {});
    });
  }).catch(() => {});
}

document.getElementById('faixa-offline').hidden = navigator.onLine;
consultarSaude(); // em paralelo: a primeira tela só espera quando este aparelho nunca soube a resposta
if (saidaPendente()) await concluirSaida();
// Volta do gov.br: há um cookie novo, apesar da marca "sessão encerrada" que este aparelho guardava.
const voltouGovbr = /[?&]govbr=entrou/.test(location.hash);
if (voltouGovbr || !(await sessaoEncerrada().catch(() => false))) await carregarConta();
if (voltouGovbr && estado.conta) history.replaceState(history.state, '', `${location.pathname}${location.search}#/`);
if (estado.conta && navigator.onLine) sincronizarTodos().catch(() => {});
renderizar();
temLegadoEmQuarentena().then((ha) => { if (ha) aviso('Há rascunhos antigos sem titular identificado. Eles foram preservados separadamente e não serão exibidos nem enviados por outra conta.'); }).catch(() => {});
document.documentElement.dataset.pronto = '1'; // js/arranque.js: o app abriu
