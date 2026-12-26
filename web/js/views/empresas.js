// Lista de empresas da conta (escritórios cuidam de dezenas) e cadastro de nova empresa.
import { h, anexar, campo, aviso, dataHora, icone, ICONES, plural, dataDeInstante, folha, tabela, seloSituacao } from '../ui.js';
import { motivosDaEmpresa, precisaAtencao, filtrarEmpresas, lembrarLista } from '../trocar-empresa.js';
import { api } from '../api.js';
import { comCache } from '../store.js';
import { estado, entrarNaEmpresa, sair, carregarConta, AREAS_DA_EMPRESA, empresasRecentes } from '../app.js';
import { formularioEmpresa } from './perfil.js';
import { resumoDaBusca, maisAcoes, filtrosDaLista } from './historico.js';

const FILTROS = [['', 'Todas'], ['atencao', 'Precisam de atenção'], ['mei', 'MEI'], ['simples', 'Simples'], ['lucro', 'Presumido/Real']];

// Todos os motivos de cada empresa, na ordem de urgência, depois os rascunhos.
const marcas = (e) => [
  ...motivosDaEmpresa(e).map(([situacao, texto]) => seloSituacao(situacao, texto)),
  e.rascunhos ? seloSituacao('rascunho', plural(e.rascunhos, 'rascunho', 'rascunhos')) : null,
  // Ambiente só quando foge do comum: produção é o normal.
  e.ambiente === 'producao_restrita' && !todasEmTestes ? seloSituacao('teste') : null,
].filter(Boolean);
const URGENCIA = ['pendente', 'vencido', 'recusa', 'semcert', 'rejeitada', 'vence', 'nfe'];
const urgencia = (e) => { const i = URGENCIA.indexOf(motivosDaEmpresa(e)[0]?.[2]); return i >= 0 ? i : e.rascunhos ? URGENCIA.length : URGENCIA.length + 1; };

let todasEmTestes = false;

// No celular as ações menos usadas vão para "Mais ações"; a tela se rearruma quando a largura muda.
const celular = matchMedia('(max-width: 56.1875em)');
let arrumar = null;
celular.addEventListener('change', () => arrumar?.());

// Resultado da última busca em todas as empresas. Na Vercel ele só vem na resposta do pedido (outra instância não o
// conhece), então fica guardado aqui para a tela nova mostrar, só para quem pediu.
let ultimaBusca = null; // { usuarioId, s }
export function guardarBusca(s) { if (s?.terminadaEm && s.total) ultimaBusca = { usuarioId: estado.conta?.usuarioId, s }; }
const buscaGuardada = () => (ultimaBusca && ultimaBusca.usuarioId === estado.conta?.usuarioId ? ultimaBusca.s : null);

export async function lista(_, query) {
  const { empresas, producaoLiberada, procurador } = await comCache('empresas', () => api('GET', '/api/empresas'));
  lembrarLista(empresas); // a troca rápida abre já com esta lista
  // Com a produção liberada, ambiente de testes é a exceção e leva marcador; num servidor só de testes, não.
  todasEmTestes = !producaoLiberada && empresas.every((e) => e.ambiente === 'producao_restrita');
  const filtro = FILTROS.some(([v]) => v === query.filtro) ? query.filtro : '';
  const resultado = h('div', { class: 'emp-resultado' });
  // Primeiro o que precisa de atenção, depois por nome.
  const ordenadas = [...empresas].sort((a, b) => (precisaAtencao(b) - precisaAtencao(a)) || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'));
  const contador = h('p', { class: 'emp-contagem', role: 'status' });
  let termo = '';
  let visiveisAgora = [];
  // Veio da barra da empresa: depois de escolher, volta para a mesma área (notas tomadas → notas tomadas).
  const destino = AREAS_DA_EMPRESA.includes(query.voltar) ? query.voltar : '/';
  const endereco = (f) => { const p = new URLSearchParams({ ...(f ? { filtro: f } : {}), ...(destino !== '/' ? { voltar: destino } : {}) }).toString(); return `#/empresas${p ? `?${p}` : ''}`; };

  async function abrir(e) {
    try { await entrarNaEmpresa(e.id, destino); } catch (err) { aviso(err.message); }
  }
  const linha = (e) => {
    const aberta = e.id === estado.conta?.prestadorId;
    const lista = marcas(e);
    return {
      onclick: () => abrir(e), classe: aberta ? 'linha-aberta' : '',
      celulas: {
        cliente: [h('span', { class: 'emp-nome' }, e.nome || 'Empresa sem nome'), aberta ? h('span', { class: 'selo selo-neutro' }, 'Aberta agora') : null],
        doc: [h('span', { class: 'inteiro num' }, e.documentoFormatado), e.porProcuracao && e.certificadoValidoAte ? h('span', { class: 'sob' }, 'por procuração') : null],
        regime: [h('span', { class: 'emp-regime' }, e.regime), e.municipio ? h('span', { class: 'sob' }, `${e.municipio.nome} - ${e.municipio.uf}`) : null],
        mes: { conteudo: e.emitidasNoMes ? String(e.emitidasNoMes) : '', ordem: e.emitidasNoMes || 0 },
        marcas: { conteudo: lista.length ? h('span', { class: 'marcadores' }, lista) : '', ordem: urgencia(e) },
      },
    };
  };
  const COLUNAS = [['cliente', 'Empresa'], ['doc', 'CNPJ'], ['regime', 'Regime e cidade'], ['mes', 'Emitidas no mês'], ['marcas', 'Situação']]
    .map(([id, rotulo]) => ({ id, rotulo, ordenar: true }));

  function mostrar() {
    const visiveis = filtrarEmpresas(ordenadas, termo).filter((e) => (filtro === 'atencao' ? precisaAtencao(e)
      : filtro === 'mei' ? e.opSimpNac === '2' : filtro === 'simples' ? e.opSimpNac === '3' : filtro === 'lucro' ? e.opSimpNac === '1' : true));
    visiveisAgora = visiveis;
    contador.textContent = `${visiveis.length} de ${plural(empresas.length, 'empresa', 'empresas')}`;
    const grupo = (titulo, lista) => ({ titulo: lista.length ? titulo : null, extra: h('span', { class: 'quieto' }, String(lista.length)), linhas: lista.map(linha) });
    // Com texto na busca, a ordem é a do achado (a primeira é a que o Enter abre); sem busca, os dois grupos.
    const comAtencao = visiveis.filter(precisaAtencao);
    const grupos = termo.trim() || !comAtencao.length ? [{ linhas: visiveis.map(linha) }]
      : [grupo('Precisam de atenção', comAtencao), grupo('Demais empresas', visiveis.filter((e) => !precisaAtencao(e)))].filter((g) => g.linhas.length);
    resultado.replaceChildren(visiveis.length
      ? tabela({ legenda: 'Empresas da conta', colunas: COLUNAS, grupos, cartoes: false, classe: 'emp-tabela' })
      : h('p', { class: 'folha-corpo quieto' }, 'Nenhuma empresa encontrada.'));
  }
  if (empresas.length) mostrar();

  const atencao = empresas.filter(precisaAtencao).length;
  const busca = empresas.length > 3 ? campo({ rotulo: 'Pesquisar empresa', rotuloOculto: true,
    atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar por nome, CNPJ ou cidade', enterkeyhint: 'go' }, oninput: (e) => { termo = e.target.value; mostrar(); } }) : null;
  busca?.classList.add('busca-icone');
  // Enter abre a primeira empresa encontrada: digitar parte do nome e confirmar basta para trocar.
  busca?.entrada.addEventListener('keydown', (e) => { if (e.key === 'Enter' && termo.trim() && visiveisAgora.length) { e.preventDefault(); abrir(visiveisAgora[0]); } });
  // No computador o cursor já fica na busca (no celular isso abriria o teclado sem ninguém pedir).
  if (busca && matchMedia('(hover: hover) and (pointer: fine)').matches) setTimeout(() => { if (document.body.contains(busca)) busca.entrada.focus({ preventScroll: true }); }, 60);

  // Empresas abertas há pouco neste aparelho: um toque para voltar a elas.
  const recentes = empresas.length > 4
    ? empresasRecentes().map((id) => empresas.find((e) => e.id === id)).filter((e) => e && e.id !== estado.conta?.prestadorId).slice(0, 4) : [];

  // Busca na Receita (ADN) de todas as empresas com certificado válido: roda no servidor, a tela só acompanha.
  const comCertificado = empresas.filter((e) => e.certificadoValidoAte && !e.certificadoVencido).length;
  const andamento = h('p', { class: 'emp-andamento', role: 'status' });
  const falhas = h('div', { class: 'emp-falhas' });
  const botaoLote = h('button', { class: 'btn btn-pequeno', type: 'button' });
  // O andamento também no botão: no celular o rodapé da lista fica longe.
  const rotuloLote = (texto) => botaoLote.replaceChildren(...(texto ? [texto] : [icone(ICONES.atualizar), 'Buscar notas de todas na Receita']));
  rotuloLote();
  function mostrarResultado(s) {
    if (!s.terminadaEm) return;
    andamento.textContent = `Última busca em todas as empresas (${dataHora(s.terminadaEm)}): ${resumoDaBusca({ novas: s.tomadas, emitidas: s.emitidas, canceladas: s.canceladas, ilegiveis: s.ilegiveis, incompletas: s.incompletas })}${s.faltaram ? ` ${plural(s.faltaram, 'empresa ficou', 'empresas ficaram')} para a busca automática (de hora em hora), por causa do tempo.` : ''}`;
    falhas.replaceChildren(...(s.falhas.length ? [h('div', { class: 'cartao cartao-alerta' },
      h('strong', {}, `${plural(s.falharam ?? s.falhas.length, 'empresa não pôde ser consultada', 'empresas não puderam ser consultadas')}${s.falharam > s.falhas.length ? ` (a lista mostra as ${s.falhas.length} primeiras; o filtro "Precisam de atenção" mostra as recusadas)` : ''}:`),
      h('ul', {}, s.falhas.map((f) => h('li', {}, h('strong', {}, f.empresa), ': ', f.motivo))))] : []));
  }
  let acompanhando = false;
  async function acompanhar(s) {
    if (acompanhando) return;
    acompanhando = true;
    botaoLote.disabled = true;
    try {
      while (s.emAndamento && document.body.contains(andamento)) {
        andamento.textContent = `Consultando a Receita: ${s.feitas} de ${plural(s.total, 'empresa', 'empresas')}…`;
        rotuloLote(`Consultando: ${s.feitas} de ${s.total}…`);
        await new Promise((r) => { setTimeout(r, 1500); });
        s = await api('GET', '/api/empresas/sincronizacao');
      }
      // Terminou com a tela aberta: recarrega a lista (pendências e contagens podem ter mudado).
      // Com a pessoa no meio de uma busca por nome, só o resultado aparece: o que ela digitou não se perde.
      if (!s.emAndamento) guardarBusca(s);
      if (!s.emAndamento && document.body.contains(andamento)) {
        if (termo.trim()) mostrarResultado(s); else window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
    } catch (e) { andamento.textContent = e.status === 0 ? 'Sem internet: não foi possível acompanhar a busca.' : e.message; } finally { acompanhando = false; rotuloLote(); botaoLote.disabled = false; }
  }
  botaoLote.addEventListener('click', async () => {
    botaoLote.disabled = true;
    // Na Vercel a resposta só chega no fim (pode levar minutos): a espera precisa de texto.
    andamento.textContent = 'Consultando a Receita…';
    rotuloLote('Consultando a Receita…');
    try {
      const s = await api('POST', '/api/empresas/sincronizar', {});
      if (!s.total) { andamento.textContent = ''; aviso('Nenhuma empresa com certificado válido para consultar a Receita.'); rotuloLote(); botaoLote.disabled = false; return; }
      acompanhar(s);
    } catch (e) { andamento.textContent = ''; aviso(e.status === 0 ? 'Sem internet: a busca na Receita precisa de conexão.' : e.message, 7000); rotuloLote(); botaoLote.disabled = false; }
  });
  // O escritório trabalha por procuração: o certificado dele abre a tela, com quantas empresas o usam.
  const porProcuracao = empresas.filter((e) => e.porProcuracao).length;
  const vencimento = procurador ? new Date(procurador.validoAte) - Date.now() : null;
  const certificado = procurador
    ? h('a', { class: `emp-certificado${vencimento < 30 * 86400_000 ? ' atencao' : ''}`, href: '#/procurador' },
      h('b', {}, 'Certificado do escritório (procuração)'),
      h('span', {}, [
        vencimento <= 0 ? `Venceu em ${dataDeInstante(procurador.validoAte)}: envie o novo` : `Válido até ${dataDeInstante(procurador.validoAte)}`,
        `${porProcuracao} de ${plural(empresas.length, 'empresa', 'empresas')} por procuração`,
      ].join(' · ')))
    : h('a', { class: 'emp-certificado', href: '#/procurador' },
      h('b', {}, 'Atende as empresas por procuração?'),
      h('span', {}, 'Envie uma vez o certificado do escritório: ele emite e busca as notas de todas que deram a procuração.'));

  // Empresas ainda no ambiente de testes da Receita, com a produção liberada: as notas delas não valem.
  const emTestes = producaoLiberada ? empresas.filter((e) => e.ambiente === 'producao_restrita') : [];
  const passarParaProducao = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: async () => {
    if (!confirm(`Passar ${plural(emTestes.length, 'empresa', 'empresas')} para a produção? A partir daí, as notas emitidas por ${emTestes.length === 1 ? 'ela' : 'elas'} são notas fiscais de verdade. As notas de teste já emitidas continuam marcadas como teste.`)) return;
    passarParaProducao.disabled = true;
    try {
      const r = await api('PUT', '/api/empresas/ambiente', { empresas: emTestes.map((e) => e.id), ambiente: 'producao' });
      aviso(`${plural(r.alteradas, 'empresa passou', 'empresas passaram')} para a produção.`, 6000);
      // A empresa aberta pode ser uma delas: a barra do topo acompanha.
      await carregarConta({ permitirOffline: false }).catch(() => {});
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } catch (e) { aviso(e.status === 0 ? 'Sem internet: tente de novo quando a conexão voltar.' : e.message, 7000); passarParaProducao.disabled = false; }
  } }, 'Passar para produção');
  const cartaoTestes = emTestes.length ? h('div', { class: 'cartao cartao-alerta' },
    h('p', {}, h('strong', {}, `${plural(emTestes.length, 'empresa está', 'empresas estão')} no ambiente de testes. `), 'As notas emitidas ali não têm validade jurídica.'),
    passarParaProducao) : null;

  // Ao abrir a tela: retoma uma busca em andamento ou mostra o resultado da última.
  const guardada = buscaGuardada();
  if (guardada) mostrarResultado(guardada);
  if (comCertificado > 1 && navigator.onLine) {
    api('GET', '/api/empresas/sincronizacao').then((s) => {
      if (s.emAndamento) acompanhar(s);
      // O servidor pode conhecer uma busca mais nova; uma mais antiga não troca a que está na tela.
      else if (!guardada || s.terminadaEm > guardada.terminadaEm) mostrarResultado(s);
    }).catch(() => {});
  }
  // Quem está conectado e a saída. No computador o menu já diz (o CSS esconde).
  const conta = h('div', { class: 'ini-conta' },
    h('a', { href: '#/conta' }, 'Minha conta'),
    h('span', {}, estado.conta?.documentoFormatado || estado.conta?.email || ''),
    h('button', { class: 'btn btn-texto', type: 'button', onclick: sair }, 'Sair da conta'));
  const adicionar = h('a', { class: `btn ${empresas.length ? 'btn-pequeno' : 'btn-primario'}`, href: '#/empresas/nova' }, icone(ICONES.mais), 'Adicionar empresa');
  const emLote = h('a', { class: 'btn btn-pequeno', href: '#/empresas/lote' }, icone(ICONES.empresa), 'Cadastrar em lote');

  // Conta sem empresas: o escritório começa pelo certificado dele e depois cadastra as empresas.
  if (!empresas.length) {
    return {
      titulo: 'Empresas', aba: 'empresas',
      abertura: { tipo: 'momento', peca: 'fichario', frase: 'Cadastre a primeira empresa pelo CNPJ: os dados vêm da Receita.' },
      node: h('div', {},
        folha({ titulo: 'Comece por aqui' },
          h('div', { class: 'folha-corpo' },
            h('ol', { class: 'passos' },
              h('li', {}, h('strong', {}, 'Certificado do escritório. '), procurador
                ? `Enviado: válido até ${dataDeInstante(procurador.validoAte)}.`
                : 'Envie uma única vez o certificado do escritório (ou do contador): ele emite e busca as notas de todas as empresas que concederam a procuração eletrônica NFS-e na Receita. ',
              procurador ? null : h('a', { class: 'btn btn-pequeno', href: '#/procurador' }, 'Enviar certificado do escritório')),
              h('li', {}, h('strong', {}, 'Empresas. '), 'Digite o CNPJ de cada empresa (ou cole a lista toda em "Cadastrar em lote"): buscamos razão social, município e enquadramento (MEI, Simples, Presumido ou Real) na Receita para você. ',
                procurador ? 'Elas já nascem por procuração.' : 'Sem o certificado do escritório, cada empresa precisa do próprio certificado A1.')),
            h('div', { class: 'acoes' }, adicionar, emLote))),
        conta),
    };
  }

  const filtros = empresas.length > 1 ? filtrosDaLista({ rotulo: 'Filtrar empresas', atual: filtro, aoEscolher: (v) => { location.replace(endereco(v)); },
    itens: FILTROS.map(([v, t]) => [v, v === 'atencao' ? `${t} (${atencao})` : t]) }) : null;
  const chips = recentes.length ? h('div', { class: 'emp-recentes', role: 'group', 'aria-label': 'Empresas abertas há pouco' },
    h('span', { class: 'quieto' }, 'Abertas há pouco:'),
    recentes.map((e) => h('button', { class: 'chip', type: 'button', title: `${e.nome || ''} · ${e.documentoFormatado || ''}`, onclick: () => abrir(e) }, e.nome || 'Empresa'))) : null;

  const lugarBuscar = h('div', { class: 'emp-acao' });
  const menu = maisAcoes();
  const noMenu = menu.querySelector('.mais-acoes-itens');
  const lugarChips = h('div', {});
  const buscar = comCertificado > 1 ? botaoLote : null;
  arrumar = () => {
    // Na largura do celular o texto longo da busca não cabe.
    if (busca) busca.entrada.placeholder = celular.matches ? 'Nome, CNPJ ou cidade' : 'Buscar por nome, CNPJ ou cidade';
    if (celular.matches) {
      anexar(noMenu, adicionar, emLote, buscar, chips);
      lugarBuscar.replaceChildren();
    } else {
      anexar(noMenu, adicionar, emLote);
      lugarBuscar.replaceChildren(...[buscar].filter(Boolean));
      anexar(lugarChips, chips);
    }
  };
  arrumar();

  const node = h('div', { class: 'emp' },
    cartaoTestes,
    folha({ classe: 'emp-folha', atributos: { 'aria-label': 'Empresas da conta' } },
      h('div', { class: 'emp-ferramentas' }, filtros, busca, lugarBuscar),
      lugarChips,
      falhas,
      resultado,
      h('footer', { class: 'folha-rodape' }, contador, andamento)),
    conta);
  return { titulo: 'Empresas', aba: 'empresas', node, abertura: { tipo: 'lista', peca: 'fichario', frase: certificado, acoes: [menu] } };
}

export async function nova() {
  // Sem estas respostas, não dá para cadastrar: chutar "testes" faria a empresa nascer emitindo nota sem validade, e
  // esconderia a procuração. A falha leva à tela com "Tentar de novo".
  const [{ producaoLiberada, ambientePadrao }, procurador] = await Promise.all([api('GET', '/api/perfil'), api('GET', '/api/procurador')]);
  // Escritório com certificado: a empresa nova já nasce por procuração (é como o escritório trabalha);
  // quem tiver o certificado A1 da própria empresa desmarca.
  const porProcuracao = procurador.certificado ? h('input', { type: 'checkbox', id: 'nova-por-procuracao', checked: true }) : null;
  const form = formularioEmpresa({
    producaoLiberada, ambientePadrao, textoBotao: 'Cadastrar empresa', passos: true,
    salvarDados: async (corpo) => {
      const usaProcuracao = !!porProcuracao?.checked;
      const { empresaId } = await api('POST', '/api/empresas', { ...corpo, ...(usaProcuracao ? { usaProcuracao: true } : {}) });
      aviso(usaProcuracao
        ? 'Empresa cadastrada por procuração: ela usa o certificado do escritório para emitir e buscar notas.'
        : 'Empresa cadastrada. Envie o certificado A1 dela para emitir notas e baixar as tomadas.', 6000);
      // Por procuração não há certificado a enviar: a empresa abre pronta para a primeira nota.
      await entrarNaEmpresa(empresaId, usaProcuracao ? '/' : '/perfil');
    },
  });
  // A primeira empresa da conta é um momento: a peça, a frase e um caminho só.
  const primeira = !estado.conta?.prestadorId;
  return {
    titulo: 'Nova empresa', aba: 'empresas', voltar: true,
    abertura: { tipo: primeira ? 'momento' : 'trabalho', peca: primeira ? 'empresa' : undefined,
      titulo: primeira ? 'Primeira empresa' : 'Nova empresa',
      frase: 'Comece pelo CNPJ: o restante vem dos dados públicos da Receita. Confira antes de salvar.' },
    // Uma folha em passos: quem assina, o CNPJ e a conferência.
    node: h('div', { class: 'folha folha-leitura passo-a-passo' },
      h('div', { class: 'folha-parte folha-corpo' }, h('h2', {}, 'Quem assina as notas'),
        porProcuracao ? h('label', { class: 'caixa', for: 'nova-por-procuracao' }, porProcuracao,
          h('span', {}, h('strong', {}, 'Usar o certificado do escritório (procuração eletrônica)'),
            h('span', { class: 'ajuda' }, 'Para empresas que concederam a procuração NFS-e ao escritório no Portal de Serviços da Receita. Sem marcar, a empresa precisa do próprio certificado A1.')))
          // Sem o certificado do escritório, a procuração começa por ele.
          : [h('p', {}, h('strong', {}, 'Vai atender esta empresa por procuração?')),
            h('p', { class: 'suave' }, 'Envie antes o certificado do escritório (ou do contador): as empresas já nascem prontas para emitir e buscar notas, sem o certificado de cada uma.'),
            h('a', { class: 'btn btn-pequeno', href: '#/procurador' }, 'Enviar certificado do escritório')]),
      form),
  };
}
