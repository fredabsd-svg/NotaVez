import { h, moeda, icone, ICONES, plural, nomeMes, dataDeInstante } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { comCache, rascunhosLocais } from '../store.js';
import { estado, atualizarSelo, sair } from '../app.js';
import { rascunhoEmBranco } from '../rascunho.js';
import { linhaNota } from './historico.js';

export function pendenciasCartao(eleg, { compacto = false } = {}) {
  if (!eleg || eleg.podeEmitir) return null;
  return h('section', { class: 'cartao cartao-alerta', 'aria-labelledby': 'falta' },
    h('h2', { id: 'falta', style: 'font-size:19px;margin-top:0' }, 'Falta pouco para emitir'),
    h('p', {}, 'Você já pode preparar notas. Elas ficam como rascunho até tudo estar pronto:'),
    h('ul', { class: 'check' }, eleg.pendencias.map((p) => h('li', {}, h('span', { class: 'nao', 'aria-hidden': 'true' }, '✕'),
      h('span', {}, h('strong', {}, p.titulo), h('br'), h('span', { class: 'suave' }, p.comoResolver))))),
    // Sem A1 ainda dá para emitir: pelo certificado do escritório (procuração) ou no site oficial, com usuário e senha ou gov.br.
    eleg.pendencias.some((p) => p.id === 'certificado')
      ? h('p', { class: 'suave' }, 'Sem o certificado da empresa? O escritório pode emitir com o certificado dele, por procuração eletrônica: ',
        h('a', { href: '#/procurador' }, 'Certificado do escritório'), '. Ou emita pelo Emissor Nacional com usuário e senha ou gov.br: crie a nota e, na revisão, toque em "Emitir pelo Emissor Nacional".')
      : eleg.pendencias.some((p) => String(p.id).startsWith('cert'))
        ? h('p', { class: 'suave' }, 'Enquanto isso, você pode emitir pelo Emissor Nacional com usuário e senha ou gov.br: crie a nota e, na revisão, toque em "Emitir pelo Emissor Nacional".')
        : null,
    compacto ? null : h('a', { class: 'btn btn-pequeno', href: '#/perfil' }, 'Resolver nos dados da empresa'));
}

const ALTURA_BARRA = 72; // px da maior barra (o trilho tem folga para o rótulo)
// Valor curto para caber em cima de uma barra: "1,2 mil".
const compacto = (v) => Number(v).toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const soMes = (m) => nomeMes(m).split(' de ')[0];

// Limite anual de receita do MEI: o quanto já foi emitido por aqui no ano, com a faixa dita em texto.
function cartaoLimite(pn) {
  const limite = Number(pn.limiteAnual.valor);
  const total = Number(pn.ano.total);
  const pct = limite > 0 ? (total / limite) * 100 : 0;
  const faixa = pct > 100 ? 'excedido' : pct >= 80 ? 'atencao' : '';
  const ano = pn.ano.ano;
  const situacao = pct > 120
    ? ['Mais de 20% acima do limite. ', `Pela regra do MEI, nesse caso o desenquadramento vale desde janeiro de ${ano} (ou desde a abertura, se a empresa abriu neste ano). Procure seu contador.`]
    : pct > 100
      ? [`Acima do limite em ${moeda(total - limite)}. `, 'Pela regra do MEI, com até 20% de excesso a empresa deixa de ser MEI a partir de janeiro do ano seguinte e recolhe um DAS complementar sobre o excesso. Procure seu contador.']
      : pct >= 80
        ? [`Atenção: restam ${moeda(limite - total)} até o limite de ${ano}. `, 'Vale conversar com seu contador antes de passar.']
        : [`Ainda cabem ${moeda(limite - total)} em ${ano}. `, ''];
  const texto = `${pct > 0 && pct < 1 ? 'menos de 1' : Math.round(pct)}% do limite`;
  return h('section', { class: 'cartao largo', 'aria-label': 'Limite anual do MEI' },
    h('div', { class: 'limite-cabecalho' }, h('strong', {}, 'Limite anual do MEI'), h('span', {}, `${moeda(total)} de ${moeda(limite)} · ${texto}`)),
    h('div', { class: `medidor ${faixa}`, role: 'progressbar', 'aria-label': 'Parte do limite anual do MEI já emitida por aqui',
      'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.min(100, Math.round(pct))), 'aria-valuetext': `${moeda(total)} de ${moeda(limite)}` },
    h('div', { class: 'medidor-fill', style: `width:${Math.min(100, pct).toFixed(1)}%` })),
    h('p', { class: 'limite-nota' }, h('strong', {}, situacao[0]), situacao[1]),
    h('p', { class: 'limite-nota' }, `Conta só as notas emitidas por aqui: vendas sem nota também entram no limite. No ano de abertura do MEI, o limite é de ${moeda(pn.limiteAnual.porMesNoAnoDeAbertura)} por mês de atividade.`));
}

// O resumo fica recolhido por padrão (a tela abre pelo que se faz: alerta, nova nota, clonar e recentes);
// a escolha de abrir ou fechar fica guardada neste aparelho.
const CHAVE_RESUMO = 'notavez:inicio:resumo-aberto';
const resumoAbertoSalvo = () => { try { return localStorage.getItem(CHAVE_RESUMO) === '1'; } catch { return false; } };
const guardarResumoAberto = (v) => { try { localStorage.setItem(CHAVE_RESUMO, v ? '1' : '0'); } catch { /* sem armazenamento: só não lembra */ } };

// Fim das regras que o app conhece: avisado com antecedência, à parte dos alertas do dia.
function avisoDasRegras(a) {
  if (!a) return null;
  return h('p', { class: 'cartao cartao-alerta', role: 'note' }, a.jaBloqueia
    ? `O app ainda não emite notas com competência a partir de ${data(a.desde)}: falta uma atualização. Para essas, use o Emissor Nacional. Competências até ${data(a.ate)} continuam saindo.`
    : `A partir de ${data(a.desde)}, as regras das notas mudam. O app só vai emitir notas dessa competência depois de uma atualização. Se ela não chegar a tempo, use o Emissor Nacional.`);
}

// Percentual do limite anual do MEI já emitido por aqui (null quando não se aplica).
function pctLimiteMei(dados) {
  const pn = dados.painel;
  if (!pn?.limiteAnual || dados.perfil?.opSimpNac !== '2') return null;
  const limite = Number(pn.limiteAnual.valor);
  return limite > 0 ? (Number(pn.ano.total) / limite) * 100 : null;
}

// Resumo do mês e do ano, por competência, só do ambiente atual da empresa.
function painel(dados) {
  const pn = dados.painel;
  if (!pn?.meses?.length) return null; // cópia guardada por uma versão anterior do app
  if (!dados.emitidas) {
    return h('p', { class: 'cartao suave' }, 'Depois da primeira nota emitida desta empresa, o resumo do mês e o total do ano aparecem aqui, e você poderá cloná-la no mês seguinte.');
  }
  const atual = pn.meses[pn.meses.length - 1];
  const anterior = pn.meses[pn.meses.length - 2];
  const maior = Math.max(...pn.meses.map((m) => Number(m.total)));
  const testes = pn.ambiente === 'producao_restrita';
  const barra = (m) => {
    const descricao = `${nomeMes(m.mes)}: ${moeda(m.total)} em ${plural(m.qtd, 'nota emitida', 'notas emitidas')}`;
    const ehAtual = m === atual;
    return h('a', { class: `barra-mes${ehAtual ? ' atual' : ''}`, href: `#/notas?situacao=emitida&mes=${m.mes}`, title: descricao, 'aria-label': descricao },
      h('span', { class: 'barra-trilho', 'aria-hidden': 'true' },
        // Um rótulo só (o mês atual): os demais valores estão no toque/ponteiro e na lista do mês.
        ehAtual && Number(m.total) > 0 ? h('span', { class: 'barra-valor' }, compacto(m.total)) : null,
        h('span', { class: 'barra-fill', style: `height:${maior > 0 && Number(m.total) > 0 ? Math.max(4, Math.round((Number(m.total) / maior) * ALTURA_BARRA)) : 0}px` })),
      h('span', { 'aria-hidden': 'true' }, nomeMes(m.mes, { curto: true })));
  };
  const pct = pctLimiteMei(dados);
  // Perto do limite do MEI (80% ou mais), o cartão abre sozinho: o aviso não pode ficar escondido.
  const perto = pct !== null && pct >= 80;
  const textoPct = pct === null ? null : `${pct > 0 && pct < 1 ? 'menos de 1' : Math.round(pct)}% do limite do MEI`;
  return h('details', { class: 'resumo-inicio', open: perto || resumoAbertoSalvo(), ontoggle: (e) => { if (!perto) guardarResumoAberto(e.target.open); } },
    h('summary', {},
      h('span', { class: 'resumo-titulo' }, h('strong', {}, 'Resumo das notas emitidas'),
        h('span', { class: 'resumo-linha' }, [`${moeda(atual.total)} em ${soMes(atual.mes)}`, `${moeda(pn.ano.total)} em ${pn.ano.ano}`].join(' · '),
          textoPct ? h('span', { class: perto ? 'resumo-atencao' : '' }, ` · ${textoPct}`) : null))),
    testes ? h('p', { class: 'suave', style: 'margin:0' }, 'Notas de teste, sem validade.') : null,
    // Valores na casa do milhão não cabem lado a lado no celular: um indicador por linha.
    h('div', { class: `painel${[atual.total, pn.ano.total].some((v) => moeda(v).length > 13) ? ' uma-coluna' : ''}` },
      h('div', { class: 'cartao kpi' },
        h('div', { class: 'kpi-rotulo' }, `Em ${soMes(atual.mes)}`),
        h('div', { class: 'kpi-valor' }, moeda(atual.total)),
        h('div', { class: 'kpi-apoio' }, plural(atual.qtd, 'nota', 'notas')),
        h('div', { class: 'kpi-apoio' }, `Em ${soMes(anterior.mes)}: ${moeda(anterior.total)}`)),
      h('div', { class: 'cartao kpi' },
        h('div', { class: 'kpi-rotulo' }, `Em ${pn.ano.ano}`),
        h('div', { class: 'kpi-valor' }, moeda(pn.ano.total)),
        h('div', { class: 'kpi-apoio' }, plural(pn.ano.qtd, 'nota', 'notas'))),
      h('div', { class: 'cartao largo grafico' },
        h('p', { class: 'barras-titulo' }, 'Emitido por mês, em R$ (últimos 6 meses)'),
        h('div', { class: 'barras', role: 'group', 'aria-label': 'Emitido por mês: toque num mês para ver as notas' }, pn.meses.map(barra))),
      pn.limiteAnual && dados.perfil?.opSimpNac === '2' ? cartaoLimite(pn) : null));
}

const guardadoEm = new Map();
export async function tela() {
  let dados;
  let falha = null;
  try {
    dados = await comCache('inicio', () => api('GET', '/api/inicio'));
  } catch (e) {
    if (!(e instanceof ErroApi)) throw e;
    dados = { elegibilidade: null };
    // Só falha passageira (sem internet, servidor fora, limite) merece "Tentar de novo".
    if (e.status === 0 || e.status === 429 || e.status >= 500) falha = e;
  }
  estado.inicio = dados;
  atualizarSelo();
  // Deixa clientes, serviços e perfil guardados no aparelho: sem internet, a nota continua preparável.
  // Uma vez por empresa a cada 10 minutos: não a cada visita ao Início.
  const empresa = estado.conta?.prestadorId;
  if (navigator.onLine && empresa && Date.now() - (guardadoEm.get(empresa) || 0) > 600_000) {
    guardadoEm.set(empresa, Date.now());
    for (const [k, url] of [['clientes', '/api/clientes'], ['servicos', '/api/servicos'], ['perfil', '/api/perfil?leve=1']]) comCache(k, () => api('GET', url)).catch(() => {});
  }
  const locais = (await rascunhosLocais()).filter((r) => !r.noServidor && !rascunhoEmBranco(r)).length; // o que já está na conta vem em dados.rascunhos

  // O resumo não chegou (sem internet e sem cópia guardada, ou servidor fora): a ação principal continua à mão.
  if (falha && estado.conta?.prestadorId) {
    return {
      titulo: 'Início', aba: 'inicio',
      node: h('div', {},
        h('div', { class: 'acoes-inicio' }, h('a', { class: 'btn btn-primario btn-grande', href: '#/nova' }, icone(ICONES.mais), 'Nova nota')),
        h('div', { class: 'cartao cartao-alerta', role: 'alert' },
          h('p', {}, falha.status === 0
            ? 'Sem internet: o resumo e as últimas notas aparecem quando a conexão voltar. Você pode preparar notas agora; elas ficam como rascunho neste aparelho e ainda não foram emitidas.'
            : 'Não foi possível carregar o resumo agora. Suas notas não foram alteradas.'),
          h('button', { class: 'btn', type: 'button', onclick: () => window.dispatchEvent(new HashChangeEvent('hashchange')) }, 'Tentar de novo')),
        h('button', { class: 'btn btn-texto', type: 'button', onclick: sair }, 'Sair da conta')),
    };
  }

  if (!dados.perfil) {
    return {
      titulo: 'Início', aba: 'inicio',
      node: h('div', {},
        h('h2', {}, 'Bem-vindo ao Nota Sem Stress'),
        h('p', {}, 'Primeiro, cadastre a empresa pelo CNPJ: buscamos os dados na Receita para você.'),
        h('a', { class: 'btn btn-primario btn-grande', href: '#/empresas/nova' }, 'Cadastrar empresa')),
    };
  }

  const p0 = dados.perfil;
  // Uma rejeitada mais recente que a última emitida vira alerta; o botão de clonar diz qual nota ele copia.
  const rejeitadaRecente = dados.ultima && dados.ultima.situacao === 'rejeitada' ? dados.ultima : null;
  const clonavel = dados.ultimaEmitida || (dados.ultima?.situacao === 'emitida' ? dados.ultima : null);
  // Certificado usado na emissão (da empresa ou do escritório, por procuração): avisa com 30 dias de antecedência
  // e também quando já venceu (a cópia guardada do Início pode ser anterior ao vencimento).
  const validade = dados.certificadoValidoAte ? new Date(dados.certificadoValidoAte) - Date.now() : null;
  const diasCertificado = validade === null ? null : Math.floor(validade / 86400_000); // negativo: já venceu
  const doEscritorio = !!dados.certificadoDoEscritorio;
  const qualCertificado = doEscritorio ? 'O certificado do escritório' : 'Seu certificado digital';
  const alertaCertificado = diasCertificado === null || diasCertificado > 30 ? null
    : h('a', { class: 'alerta-linha', href: doEscritorio ? '#/procurador' : '#/perfil' },
      h('span', {}, diasCertificado < 0
        ? `${qualCertificado} venceu em ${dataDeInstante(dados.certificadoValidoAte)}. Envie o novo para voltar a emitir pelo app.`
        : `${qualCertificado} vence ${diasCertificado === 0 ? 'em menos de 24 horas' : `em ${plural(diasCertificado, 'dia', 'dias')}`} (${dataDeInstante(dados.certificadoValidoAte)}). Sem ele, o app não emite: envie o novo antes.`),
      h('b', { class: 'alerta-acao' }, 'Trocar ›'));

  // Certificado próprio de quem emite por procuração: serve à NF-e e também vence.
  const diasNfe = dados.certificadoNfeValidoAte ? Math.floor((new Date(dados.certificadoNfeValidoAte) - Date.now()) / 86400_000) : null;
  const alertaNfe = diasNfe === null || diasNfe > 30 ? null
    : h('a', { class: 'alerta-linha', href: '#/perfil' },
      h('span', {}, `O certificado desta empresa, usado na NF-e, ${diasNfe < 0 ? 'venceu' : 'vence'} em ${dataDeInstante(dados.certificadoNfeValidoAte)}. Envie o novo para continuar recebendo as NF-e.`),
      h('b', { class: 'alerta-acao' }, 'Trocar ›'));

  // A Receita recusou a última consulta das notas: por procuração, é o sinal de que ela não está vigente
  // (e as notas desta empresa seriam recusadas). Aparece antes de a pessoa tentar emitir.
  const recusa = dados.receita?.recusadaEm ? dados.receita : null;
  const alertaReceita = recusa ? h('a', { class: 'alerta-linha', href: '#/perfil', role: 'alert' },
    h('span', {}, p0.usaProcuracao
      ? 'A Receita recusou a última consulta por procuração desta empresa. Confira se a procuração eletrônica NFS-e para o escritório está vigente antes de emitir.'
      : 'A Receita recusou a última consulta das notas desta empresa. Confira o certificado antes de emitir.'),
    h('b', { class: 'alerta-acao' }, 'Ver ›')) : null;

  const atalho = (href, ic, titulo, sub) => h('li', {}, h('a', { class: 'item item-seta', href },
    icone(ic), h('div', { class: 'item-corpo' }, h('div', { class: 'item-titulo' }, titulo), sub ? h('div', { class: 'item-sub' }, sub) : null)));
  const p = dados.perfil;
  const regime = p.opSimpNac === '2' ? 'MEI' : p.opSimpNac === '3' ? 'Simples Nacional' : p.apuracao === 'real' ? 'Lucro Real' : 'Lucro Presumido';
  const rascunhos = (dados.rascunhos || 0) + locais;

  return {
    titulo: 'Início', aba: 'inicio',
    node: h('div', {},
      h('p', { class: 'suave', style: 'margin-top:0' }, [regime, p.municipio ? `${p.municipio.nome} - ${p.municipio.uf}` : null].filter(Boolean).join(' · ')),
      avisoDasRegras(dados.avisoRegras),
      // Um único alerta por vez, do mais urgente ao menos urgente.
      dados.pendentes
        ? h('a', { class: 'alerta-linha', href: '#/notas?situacao=pendente', role: 'alert' },
          h('span', {}, `${plural(dados.pendentes, 'nota aguarda', 'notas aguardam')} confirmação da Receita. Não emita de novo.`), h('b', { class: 'alerta-acao' }, 'Verificar ›'))
        : dados.elegibilidade && !dados.elegibilidade.podeEmitir
          // Uma linha no Início; a lista completa fica em Dados da empresa.
          ? h('a', { class: 'alerta-linha', href: '#/perfil' },
            h('span', {}, dados.elegibilidade.pendencias[0]?.id === 'certificado'
              ? `Para emitir pelo app, falta o certificado digital (o da empresa ou o do escritório, por procuração)${dados.elegibilidade.pendencias.length > 1 ? ` e mais ${plural(dados.elegibilidade.pendencias.length - 1, 'item', 'itens')}` : ''}. Enquanto isso, prepare a nota e emita pelo Emissor Nacional.`
              : `Falta pouco para emitir pelo app: ${plural(dados.elegibilidade.pendencias.length, 'item pendente', 'itens pendentes')}. Enquanto isso, prepare a nota e emita pelo Emissor Nacional.`), h('b', { class: 'alerta-acao' }, 'Ver ›'))
          : alertaReceita || alertaCertificado || alertaNfe,
      h('div', { class: 'acoes-inicio' },
        h('a', { class: 'btn btn-primario btn-grande', href: '#/nova' }, icone(ICONES.mais), 'Nova nota'),
        dados.podeClonar
          ? h('a', { class: 'btn btn-grande btn-duas-linhas', href: '#/clonar' }, icone(ICONES.clonar),
            h('span', {}, 'Clonar a última emitida', clonavel ? h('small', {}, `${clonavel.clienteNome || 'Sem cliente'} · ${moeda(clonavel.valor)}`) : null))
          : null),
      rejeitadaRecente ? h('a', { class: 'alerta-linha', href: `#/notas/${rejeitadaRecente.id}` },
        h('span', {}, `A última nota enviada (${rejeitadaRecente.clienteNome || 'sem cliente'}, ${moeda(rejeitadaRecente.valor)}) foi rejeitada.`), h('b', { class: 'alerta-acao' }, 'Corrigir ›')) : null,
      // Primeiro o que se faz todo dia (as notas recentes); o resumo com gráfico e limite do MEI vem recolhido depois.
      h('div', { class: 'inicio-colunas' },
        h('div', {},
          dados.recentes?.length
            ? h('section', { 'aria-labelledby': 'h-recentes' },
              h('div', { class: 'secao-titulo' }, h('h2', { id: 'h-recentes', class: 'secao' }, 'Notas recentes'), h('a', { href: '#/notas' }, 'Ver todas')),
              h('ul', { class: 'lista' }, dados.recentes.map((n) => h('li', {}, linhaNota(n, { compacta: true })))))
            : null,
          painel(dados)),
        h('section', { 'aria-labelledby': 'h-atalhos' },
          h('div', { class: 'secao-titulo' }, h('h2', { id: 'h-atalhos', class: 'secao' }, 'Atalhos')),
          h('ul', { class: 'atalhos' },
            rascunhos ? atalho('#/notas?situacao=rascunho', ICONES.rascunho, 'Rascunhos', [dados.rascunhos ? `${plural(dados.rascunhos, 'salvo', 'salvos')} na conta` : null, locais ? `${locais} só neste aparelho` : null].filter(Boolean).join(' · ')) : null,
            atalho('#/assistente', 'M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8zM19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9z', 'Assistente com IA', 'Emite notas e tira dúvidas fiscais conversando'),
            atalho('#/servicos', ICONES.servico, 'Serviços salvos', 'Descrições prontas para a nota'),
            atalho('#/perfil', ICONES.ajustes, 'Dados da empresa', 'Regime, certificado e endereço'),
            atalho('#/conta', ICONES.pessoas, 'Minha conta', `Conectado como ${estado.conta?.documentoFormatado || estado.conta?.email || 'você'}`)))),
      // O app fica conectado no aparelho; sair leva de volta à tela de usuário e senha.
      h('button', { class: 'btn btn-texto', type: 'button', onclick: sair }, 'Sair da conta')),
  };
}
