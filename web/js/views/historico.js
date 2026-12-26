import { h, anexar, moeda, data, dataHora, situacaoSelo, campo, nomeMes, vazio, icone, ICONES, plural, aviso, baixarCsv, valorCsv, recarregarTela, semAcento, avisoErro, limparAvisoErro, dataDeInstante, folha, tabela, alerta, etiquetaParado } from '../ui.js';
import { periodoDaRota, paramsDaRota, paramsDaApi, dentroDoPeriodo, temPeriodo, rotuloPeriodo, periodoNoArquivo, filtroPeriodo } from '../periodo.js';
import { baixarEmLote } from '../lote.js';
import { api } from '../api.js';
import { comCache, rascunhosLocais } from '../store.js';
import { ir, estado } from '../app.js';
import { botaoImportarXml } from './assistida.js';
import { rascunhoEmBranco } from '../rascunho.js';

const FILTROS = [['', 'Todas'], ['emitida', 'Emitidas'], ['pendente', 'Pendentes'], ['rejeitada', 'Rejeitadas'], ['rascunho', 'Rascunhos']];
const empresaEmTestes = () => estado.conta?.empresaAmbiente === 'producao_restrita';

// Uma nota numa linha: cliente e valor em destaque; número, competência e situação como apoio.
// No computador as mesmas partes viram colunas alinhadas (ver .linha-nota no CSS).
export function linhaNota(n, { compacta = false } = {}) {
  // Só nota já enviada tem ambiente; avisa quando ele não é o ambiente atual da empresa.
  const outroAmbiente = n.ambiente && !!n.homologacao !== empresaEmTestes() ? (n.homologacao ? 'testes' : 'produção') : null;
  return h('a', { class: `linha-nota${compacta ? ' compacta' : ''}${n.situacao === 'cancelada' ? ' cancelada' : ''}`, href: n.situacao === 'rascunho' && !n.erros?.length ? `#/nota/${n.id}` : `#/notas/${n.id}` },
    partesDaLinha({ cliente: n.clienteNome || 'Sem cliente', numero: n.nNfse ? `NFS-e nº ${n.nNfse}` : '',
      competencia: [data(n.competencia), outroAmbiente].filter(Boolean).join(' · '), situacao: situacaoSelo(n), valor: moeda(n.valor) }));
}

// Duas linhas no celular (cliente + valor; número · competência + situação); no computador, uma coluna para cada parte.
export const partesDaLinha = ({ cliente, numero, competencia, situacao, valor }) => [
  h('span', { class: 'ln-l1' }, h('span', { class: 'ln-cliente' }, cliente), h('span', { class: 'ln-valor' }, valor)),
  h('span', { class: 'ln-l2' },
    h('span', { class: 'ln-meta' }, h('span', { class: 'ln-num' }, numero), h('span', { class: 'ln-comp' }, competencia)),
    h('span', { class: 'ln-sit' }, situacao))];

// ----- peças das listas de trabalho (Notas, Tomadas, NF-e) -----
let seqLista = 0;

// No computador as ações ficam à vista na abertura; no celular, atrás de "Mais ações" (folha que sobe, fecha no toque
// fora e no Esc: é o popover do navegador).
export function maisAcoes(...itens) {
  const id = `mais-acoes-${++seqLista}`;
  const caixa = h('div', { class: 'mais-acoes-itens', id, popover: 'auto' }, itens);
  caixa.addEventListener('click', (e) => {
    const alvo = e.target.closest('button, a');
    if (!alvo || !caixa.matches('[popover]:popover-open')) return;
    if (!alvo.disabled) { caixa.hidePopover(); return; }
    // Ação demorada (o botão se desliga ao começar): a folha fica, com o andamento à vista, até ela terminar.
    new MutationObserver((_, o) => {
      if (alvo.disabled) return;
      o.disconnect();
      if (caixa.matches(':popover-open')) caixa.hidePopover();
    }).observe(alvo, { attributes: true, attributeFilter: ['disabled'] });
  });
  // Na parede a ação é um botão de papel; dentro da folha que sobe continua sendo o mesmo botão.
  return h('div', { class: 'mais-acoes' }, h('button', { class: 'btn mais-acoes-botao', type: 'button', popovertarget: id }, 'Mais ações'), caixa);
}

// No celular a busca é um botão que abre o campo; no computador o campo fica sempre à vista.
export function buscaRecolhivel(busca) {
  const caixa = h('div', { class: `busca-caixa${busca.entrada.value ? ' aberta' : ''}` });
  const botao = h('button', { class: 'btn busca-abrir', type: 'button', 'aria-expanded': String(!!busca.entrada.value), onclick: () => {
    const abrir = !caixa.classList.contains('aberta');
    caixa.classList.toggle('aberta', abrir);
    botao.setAttribute('aria-expanded', String(abrir));
    if (abrir) busca.entrada.focus();
    else if (busca.entrada.value) { busca.entrada.value = ''; busca.entrada.dispatchEvent(new Event('input')); }
  } }, icone(ICONES.busca), 'Buscar');
  caixa.append(botao, busca);
  return caixa;
}

// Situações (ou recortes) da lista, com a contagem só quando se sabe qual é. O número fica fora do nome do botão.
// No celular, quando os botões não cabem numa linha, viram uma caixa de escolha: nada fica escondido fora da tela.
const apertadas = new Set(); // a tela redesenhada já nasce como estava, e o foco volta para a caixa
export function filtrosDaLista({ rotulo, itens, atual, aoEscolher }) {
  const botoes = h('div', { class: 'filtros', role: 'group', 'aria-label': rotulo }, itens.map(([v, t, n]) => {
    const id = `conta-${++seqLista}`;
    return h('button', { type: 'button', dataset: { foco: `situacao:${v}`, valor: v }, 'aria-pressed': String(v === atual), 'aria-describedby': n === undefined ? null : id, onclick: () => aoEscolher(v) },
      t, n === undefined ? null : h('small', { id, class: 'contagem', 'aria-hidden': 'true' }, String(n)));
  }));
  const escolha = campo({ rotulo, rotuloOculto: true, valor: atual, opcoes: itens.map(([v, t, n]) => [v, n === undefined ? t : `${t} (${n})`]),
    atributos: { dataset: { foco: 'situacao-caixa' } }, onchange: (e) => aoEscolher(e.target.value) });
  const caixa = h('div', { class: `filtros-caixa${apertadas.has(rotulo) ? ' sem-espaco' : ''}` }, botoes, escolha);
  // Antes de trocar pela caixa, os botões tentam caber apertados.
  const medir = () => {
    if (!caixa.isConnected) return;
    const sobra = () => botoes.scrollWidth > botoes.clientWidth + 1;
    caixa.classList.remove('sem-espaco', 'justas');
    if (sobra()) caixa.classList.add('justas');
    const nao = sobra();
    caixa.classList.toggle('sem-espaco', nao);
    if (nao) apertadas.add(rotulo); else apertadas.delete(rotulo);
  };
  requestAnimationFrame(() => {
    if (!caixa.parentElement) return;
    medir();
    document.fonts?.ready.then(medir);
    // Só a largura interessa (virar o aparelho, aumentar a letra).
    let largura = caixa.parentElement.clientWidth;
    new ResizeObserver(() => {
      const nova = caixa.parentElement?.clientWidth;
      if (!nova || nova === largura) return;
      largura = nova;
      requestAnimationFrame(medir);
    }).observe(caixa.parentElement);
  });
  return caixa;
}

// A tabela é redesenhada a cada tecla da busca: a ordem que a pessoa escolheu continua.
export function ordemMantida() {
  let escolha = null;
  return (t) => {
    if (escolha) {
      const botao = t.querySelector(`thead th.col-${escolha.col} .ordenar`);
      botao?.click();
      if (botao && escolha.sentido === 'descending') botao.click();
    }
    t.tHead.addEventListener('click', (e) => {
      const th = e.target.closest('th[aria-sort]');
      if (th) escolha = { col: th.className.replace('col-', ''), sentido: th.getAttribute('aria-sort') };
    });
    return t;
  };
}

// O que a busca na Receita (ADN) trouxe, numa frase. Serve a Notas e a Notas tomadas: é a mesma busca.
export function resumoDaBusca(r) {
  const cancelamentos = (r.canceladas || 0) + (r.emitidasCanceladas || 0);
  const partes = [
    r.emitidas ? `${plural(r.emitidas, 'nota emitida fora do app entrou', 'notas emitidas fora do app entraram')} em Notas` : null,
    r.novas ? plural(r.novas, 'nota tomada nova', 'notas tomadas novas') : null,
    cancelamentos ? plural(cancelamentos, 'cancelamento', 'cancelamentos') : null,
  ].filter(Boolean);
  // Busca incompleta ou documento ilegível nunca aparecem como "nada de novo": a pessoa pode fechar o mês em cima disso.
  const ressalvas = [
    r.incompleta ? 'A busca não terminou: pode haver mais notas na Receita. Busque de novo em um minuto.' : null,
    r.incompletas ? `A busca não terminou em ${plural(r.incompletas, 'empresa', 'empresas')}. Busque de novo em um minuto.` : null,
    r.ilegiveis ? `Não foi possível ler ${plural(r.ilegiveis, 'documento', 'documentos')} da Receita. Confira no Emissor Nacional.` : null,
  ].filter(Boolean);
  const achados = partes.length ? `${partes.join(' · ')}.` : ressalvas.length ? '' : 'Nada de novo na Receita desde a última busca.';
  return [achados, ...ressalvas].filter(Boolean).join(' ');
}

// Lista em CSV para o contador (também vai dentro do ZIP do download em lote).
const CSV_NOTAS = ['Competência', 'Número da NFS-e', 'Cliente', 'Situação', 'Valor (R$)', 'Chave de acesso', 'Ambiente'];
const linhasCsv = (lista) => lista.map((n) => [data(n.competencia), n.nNfse || '', n.clienteNome || '', n.rotulo || n.situacao, valorCsv(n.valor), n.chaveAcesso || '', n.ambiente ? (n.homologacao ? 'Testes' : 'Produção') : '']);
function exportarCsv(lista, nomeArquivo) {
  baixarCsv(nomeArquivo, CSV_NOTAS, linhasCsv(lista));
}
const soDigitos = (s) => String(s || '').replace(/\D/g, '');
// Pasta dentro do ZIP do download em lote (serve às emitidas e às tomadas).
export const pastaDaNota = (n) => `${n.homologacao ? 'testes/' : ''}${n.situacao === 'cancelada' ? 'canceladas/' : ''}`;

const COLUNAS = [
  { id: 'cliente', rotulo: 'Cliente', ordenar: true }, { id: 'desc', rotulo: 'Descrição', ordenar: true }, { id: 'num', rotulo: 'Número', ordenar: true },
  { id: 'data', rotulo: 'Competência', ordenar: true }, { id: 'sit', rotulo: 'Situação', ordenar: true }, { id: 'valor', rotulo: 'Valor', ordenar: true },
];
const numeroOuNada = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));

function linhaDaTabela(n) {
  // Só nota já enviada tem ambiente; avisa quando ele não é o ambiente atual da empresa.
  const outroAmbiente = n.ambiente && !!n.homologacao !== empresaEmTestes() ? (n.homologacao ? 'testes' : 'produção') : null;
  const classe = { cancelada: 'linha-cancelada', rascunho: 'linha-rascunho', pendente: 'linha-pendente', enviando: 'linha-pendente' }[n.situacao];
  return {
    href: n.situacao === 'rascunho' && !n.erros?.length ? `#/nota/${n.id}` : `#/notas/${n.id}`,
    classe: `linha-nota${classe ? ` ${classe}` : ''}`,
    celulas: {
      cliente: n.clienteNome || 'Sem cliente',
      desc: n.descricao ? h('span', { title: n.descricao }, n.descricao) : null,
      num: { conteudo: n.nNfse ? `NFS-e nº ${n.nNfse}` : null, ordem: n.nNfse || '' },
      data: { conteudo: [data(n.competencia), outroAmbiente ? h('span', { class: 'sob' }, outroAmbiente) : null], ordem: String(n.competencia || '') },
      sit: situacaoSelo(n),
      valor: { conteudo: moeda(n.valor), ordem: numeroOuNada(n.valor) },
    },
  };
}

export async function tela(_, query) {
  const filtro = query.situacao || '';
  const periodo = periodoDaRota(query);
  const { mes } = periodo;
  const comPeriodo = temPeriodo(periodo);
  // Competência (mês ou período de/até) filtrada no servidor: com centenas de notas, o período escolhido vem completo.
  const buscarNotas = (situacao) => {
    const qs = new URLSearchParams({ ...(situacao ? { situacao } : {}), ...paramsDaApi(periodo) }).toString();
    return comCache(`notas:${qs}`, () => api('GET', `/api/notas${qs ? `?${qs}` : ''}`));
  };
  // As contagens por situação saem da lista inteira do período; com um filtro aplicado, ela é pedida à parte.
  const [resposta, inteira] = await Promise.all([buscarNotas(filtro), filtro ? buscarNotas('').catch(() => null) : null]);
  const { notas, limitado, meses: mesesServidor, sincronizacao, temCertificado, certificadoVencidoEm, canceladas, porProcuracao } = resposta;
  const todas = filtro ? inteira : resposta;
  const rota = (situacao, per) => { const p = new URLSearchParams({ ...(situacao ? { situacao } : {}), ...paramsDaRota(per) }).toString(); return `/notas${p ? `?${p}` : ''}`; };
  // Rascunhos que ainda não chegaram à conta (feitos sem internet): entram em "Todas" e "Rascunhos" e seguem a competência escolhida.
  const locaisDoPeriodo = (await rascunhosLocais()).filter((r) => !r.noServidor && !rascunhoEmBranco(r) && (!comPeriodo || dentroDoPeriodo(periodo, r.rascunho.competencia)));
  const soAparelho = !filtro || filtro === 'rascunho' ? locaisDoPeriodo : [];
  // Lista cortada: contar só as mais recentes diria menos do que há. Sem número.
  const conta = todas && !todas.limitado ? todas.notas.reduce((c, n) => {
    const s = n.situacao === 'enviando' ? 'pendente' : n.situacao;
    c[s] = (c[s] || 0) + 1;
    return c;
  }, {}) : null;
  if (conta) {
    conta[''] = todas.notas.length + locaisDoPeriodo.length;
    conta.rascunho = (conta.rascunho || 0) + locaisDoPeriodo.length;
  }

  // Competência (mês) e busca: o contador fecha o mês olhando a lista e o total.
  const meses = mesesServidor || [...new Set(notas.map((n) => String(n.competencia || '').slice(0, 7)).filter(Boolean))].sort().reverse();
  if (mes && !meses.includes(mes)) meses.unshift(mes);
  let termo = '';
  let visiveis = notas;
  const resumo = h('div', { class: 'resumo-lista', role: 'status' });
  const corpo = h('div', {});
  const comOrdem = ordemMantida();
  // Total só do ambiente atual da empresa: notas de testes não somam com as de produção.
  const totalEmitido = (lista) => {
    const emitidas = lista.filter((n) => n.situacao === 'emitida' && !!n.homologacao === empresaEmTestes());
    return { qtd: emitidas.length, total: emitidas.reduce((soma, n) => soma + Math.round(Number(n.valor || 0) * 100), 0) / 100 };
  };
  const mostrar = () => {
    // Sem acento e em minúsculas nos dois lados: "joao" acha "João", e a chave com letras (CNPJ alfanumérico) também casa.
    const t = semAcento(termo).trim();
    visiveis = notas.filter((n) => (!t || semAcento(n.clienteNome).includes(t) || (n.nNfse || '').includes(t) || semAcento(n.chaveAcesso).includes(t.replace(/\s/g, ''))));
    // A busca vale também para os rascunhos só do aparelho.
    const locais = soAparelho.filter((r) => !t || semAcento(r.meta?.cliente?.nome).includes(t));
    const grupoLocal = locais.length ? [{ titulo: 'Só neste aparelho (sem internet)', linhas: locais.map((r) => ({
      href: `#/nota/${r.id}`, classe: 'linha-nota linha-rascunho',
      celulas: {
        cliente: r.meta?.cliente?.nome || 'Rascunho sem cliente',
        data: { conteudo: r.rascunho.competencia ? data(r.rascunho.competencia) : null, ordem: String(r.rascunho.competencia || '') },
        sit: h('span', { class: 'situacao s-rascunho' }, 'Rascunho · não emitida'),
        valor: { conteudo: moeda(r.rascunho.valor), ordem: numeroOuNada(r.rascunho.valor) },
      },
    })) }] : [];
    // Um bloco por competência, da mais recente para a mais antiga; dentro do mês, a ordem do servidor (última alteração)
    // até a pessoa tocar num cabeçalho (a ordenação é dentro de cada mês).
    const porMes = new Map();
    for (const n of visiveis) { const m = String(n.competencia || '').slice(0, 7); if (!porMes.has(m)) porMes.set(m, []); porMes.get(m).push(n); }
    const grupos = [...porMes.entries()].sort(([a], [b]) => (a === b ? 0 : !a ? -1 : !b ? 1 : b.localeCompare(a))).map(([m, lista]) => {
      const e = totalEmitido(lista);
      // Com a lista cortada (mais de 200), o total do mês poderia sair incompleto: fica só a contagem.
      return { titulo: m ? nomeMes(m) : 'Sem competência', extra: h('span', { class: 'grupo-extra' }, e.qtd && !limitado ? `${moeda(e.total)} em ${plural(e.qtd, 'emitida', 'emitidas')}` : plural(lista.length, 'nota', 'notas')), linhas: lista.map(linhaDaTabela) };
    });
    if (visiveis.length || locais.length) {
      corpo.replaceChildren(comOrdem(tabela({ legenda: 'Notas separadas por mês de competência. A ordenação vale dentro de cada mês.', colunas: COLUNAS, grupos: [...grupoLocal, ...grupos], classe: 'densa tabela-notas' })));
    } else {
      corpo.replaceChildren(notas.length || comPeriodo || filtro || t
        ? vazio({ icone: ICONES.busca, titulo: 'Nenhuma nota com estes filtros', texto: 'Mude a situação, o período ou o texto da busca.',
          acoes: [h('a', { class: 'btn', href: '#/notas' }, 'Limpar filtros')] })
        : vazio({ peca: 'notas', titulo: 'Suas notas aparecem aqui', texto: 'Emitidas, pendentes, rejeitadas e rascunhos desta empresa ficam nesta lista, separados por mês.' }));
    }
    const e = totalEmitido(visiveis);
    resumo.replaceChildren(); anexar(resumo, h('span', {}, h('strong', {}, String(visiveis.length)), visiveis.length === 1 ? ' nota' : ' notas'),
      // Lista cortada: a soma seria só de parte das notas e poderia ir para a apuração. Melhor não mostrar.
      e.qtd && !limitado ? h('span', {}, mes ? 'Emitidas no mês: ' : comPeriodo ? 'Emitidas no período: ' : 'Emitidas: ', h('strong', {}, moeda(e.total))) : null,
      limitado ? h('span', {}, `Mostrando as ${notas.length} mais recentes, por isso sem o total: escolha o mês ou um período menor.`) : null);
    exportar.hidden = !visiveis.length;
    lote?.atualizar();
  };
  const exportar = h('button', { class: 'btn', type: 'button', title: 'Baixa a lista mostrada em planilha (CSV), para você ou para o contador',
    onclick: () => {
      exportarCsv(visiveis, `notas-${periodoNoArquivo(periodo)}${filtro ? `-${filtro}` : ''}.csv`);
      aviso(`${plural(visiveis.length, 'nota exportada', 'notas exportadas')}.${limitado ? ' A lista traz só as mais recentes: escolha o mês ou o período para exportar tudo.' : ''}`, limitado ? 8000 : 4000);
    } }, icone(ICONES.baixar), 'Exportar CSV');
  // XML e PDF de todas as notas da lista num ZIP. Só emitidas e canceladas têm XML oficial.
  const comXml = () => visiveis.filter((n) => ['emitida', 'cancelada'].includes(n.situacao) && n.chaveAcesso);
  const lote = !filtro || ['emitida', 'cancelada'].includes(filtro) ? baixarEmLote({
    notas: comXml,
    url: (n, tipo) => `/api/notas/${encodeURIComponent(n.id)}/${tipo === 'xml' ? 'xml' : 'danfse?baixar=1'}`,
    nomePadrao: (n, tipo) => (tipo === 'xml' ? `NFSe-${n.chaveAcesso}.xml` : `DANFSe-${n.chaveAcesso}.pdf`),
    rotulo: (n) => `NFS-e nº ${n.nNfse || '?'} — ${n.clienteNome || 'sem cliente'} — chave ${n.chaveAcesso}`,
    nomeZip: () => `notas-emitidas_${soDigitos(estado.conta?.empresaDocumentoFormatado) || 'empresa'}_${periodoNoArquivo(periodo)}${limitado ? '_mais-recentes' : ''}.zip`,
    planilha: () => ({ cabecalho: CSV_NOTAS, linhas: linhasCsv(comXml()) }),
    // Canceladas e de teste não podem ser importadas junto com as válidas: o XML sozinho não diz que foi cancelada.
    pasta: pastaDaNota,
    observacao: `Só emitidas e canceladas têm XML: rascunhos, pendentes e rejeitadas ficam de fora. Canceladas e notas de teste vão em pastas separadas.${limitado ? ' A lista traz só as mais recentes: escolha o mês ou o período para baixar tudo.' : ''}`,
  }) : null;
  // Mês, atalho (últimos 3 meses, este ano, ano passado) ou datas digitadas.
  const { seletor: seletorMes, datas: datasPeriodo } = filtroPeriodo({ meses, periodo, todas: 'Todos os meses', aoMudar: (p) => ir(rota(filtro, p), { substituir: true }) });
  // Com certificado (da empresa ou do escritório), as notas emitidas fora do app vêm da Receita.
  // São dois botões iguais: no rodapé da lista (computador) e em "Mais ações" (celular); só um aparece.
  const botaoBuscar = (classe) => {
    const b = h('button', { class: classe, type: 'button', onclick: async () => {
      b.disabled = true;
      limparAvisoErro();
      b.textContent = 'Consultando a Receita…';
      try {
        aviso(resumoDaBusca(await api('POST', '/api/notas/sincronizar', {})), 6000);
        recarregarTela(corpo);
      } catch (e) {
        avisoErro(e.status === 0 ? 'Sem internet: a busca na Receita precisa de conexão.' : e.message);
        b.disabled = false;
        b.textContent = 'Buscar na Receita agora';
      }
    } }, 'Buscar na Receita agora');
    return b;
  };
  const busca = campo({ rotulo: 'Pesquisar notas', rotuloOculto: true,
    atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar cliente, número ou chave' }, oninput: (e) => { termo = e.target.value; mostrar(); } });
  busca.classList.add('busca-icone');
  mostrar();

  // "Canceladas" só aparece para quem tem nota cancelada (vinda da Receita).
  const filtros = filtrosDaLista({ rotulo: 'Filtrar por situação', atual: filtro, aoEscolher: (v) => ir(rota(v, periodo), { substituir: true }),
    itens: [...FILTROS, ...(canceladas || filtro === 'cancelada' ? [['cancelada', 'Canceladas']] : [])]
      .map(([v, t]) => [v, t, conta ? conta[v] || 0 : v === filtro && !limitado ? notas.length + soAparelho.length : undefined]) });

  // O que está parado, no alto: contado na mesma lista que a tela mostra. Lista cortada (mais de 200 notas) não dá a
  // contagem: pendentes e rejeitadas são pedidas à parte, para o aviso não sumir justo na empresa com mais notas.
  const cortadas = todas?.limitado ? await Promise.all(['pendente', 'rejeitada'].map((s) => buscarNotas(s).catch(() => null))) : [];
  const quantas = (situacao, i) => conta?.[situacao] || cortadas[i]?.notas.length || 0;
  const parado = (situacao, longo, curto) => etiquetaParado(situacao,
    h('span', {}, h('span', { class: 'so-largo' }, longo), h('span', { class: 'so-estreito' }, curto)), `#${rota(situacao, periodo)}`);
  const pendentes = quantas('pendente', 0);
  const rejeitadas = quantas('rejeitada', 1);
  // Se até a lista só de uma situação veio cortada, fica sem o número.
  const nomeado = (n, i, um, varios) => (cortadas[i]?.limitado ? `Há ${varios}` : plural(n, um, varios));
  const textoPendentes = nomeado(pendentes, 0, 'pendente', 'pendentes');
  const textoRejeitadas = nomeado(rejeitadas, 1, 'rejeitada', 'rejeitadas');
  const parados = pendentes || rejeitadas ? h('div', { class: 'parados' },
    pendentes ? parado('pendente', `${textoPendentes}: não emita de novo`, textoPendentes) : null,
    rejeitadas ? parado('rejeitada', textoRejeitadas, textoRejeitadas) : null) : null;

  // Recusa da Receita (por procuração: procuração não vigente) fica à vista até uma consulta dar certo.
  const recusa = temCertificado && sincronizacao?.recusadaEm
    ? alerta('erro', `A Receita recusou a consulta de ${dataHora(sincronizacao.recusadaEm)}${sincronizacao.recusaMotivo ? `: ${sincronizacao.recusaMotivo}` : '.'}${porProcuracao ? ' Confira a procuração desta empresa.' : ''}`) : null;
  const consultada = temCertificado && !sincronizacao?.recusadaEm
    ? (sincronizacao?.sincronizadoEm ? `Receita consultada em ${dataHora(sincronizacao.sincronizadoEm)}${porProcuracao && sincronizacao.certificadoAtual ? ', por procuração' : ''}.` : 'A Receita ainda não foi consultada para esta empresa.') : null;

  return {
    titulo: 'Notas', aba: 'notas',
    abertura: { tipo: 'lista', peca: 'carimbo', frase: parados,
      // Notas emitidas direto no Emissor Nacional também entram no histórico pelo XML.
      acoes: [maisAcoes(botaoImportarXml({ texto: 'Importar XML', classe: 'btn' }), exportar, lote?.botao, temCertificado ? botaoBuscar('btn so-celular-acao') : null)] },
    node: h('div', {},
      certificadoVencidoEm ? alerta('atencao', `A busca automática parou porque o certificado venceu em ${dataDeInstante(certificadoVencidoEm)}. Envie o novo. Enquanto isso, traga o XML das notas emitidas fora do app.`) : null,
      recusa,
      folha({ classe: 'folha-lista', atributos: { 'aria-label': 'Lista de notas' } },
        h('div', { class: 'ferramentas' }, filtros, buscaRecolhivel(busca), seletorMes),
        datasPeriodo,
        lote?.painel,
        comPeriodo && !mes ? h('h2', { class: 'secao titulo-mes titulo-periodo' }, rotuloPeriodo(periodo)) : null,
        corpo,
        h('footer', { class: 'folha-rodape rodape-lista' }, resumo,
          consultada ? h('span', {}, consultada) : null,
          temCertificado ? botaoBuscar('link so-computador-acao') : null)),
      certificadoVencidoEm ? null : h('p', { class: 'suave nota-da-lista' }, temCertificado
        ? 'Notas emitidas fora do app (no Emissor Nacional, por exemplo) entram aqui sozinhas: o app consulta a Receita sozinho, de hora em hora, e também quando você toca em "Buscar na Receita agora". Se preferir, traga o XML.'
        : 'Emitiu uma nota direto no Emissor Nacional? Traga o XML para ter o histórico, o PDF e poder clonar. Com o certificado enviado, essas notas passam a entrar sozinhas.')),
  };
}
