// Início: a abertura diz o que fazer primeiro na empresa aberta; o escritório vê a fila de todas as empresas, quem tem
// uma só vê a dela. À direita (no celular, embaixo), o que foi emitido.
import { h, moeda, data, icone, ICONES, plural, nomeMes, dataDeInstante, aviso, folha, filaPendencias, etiquetaParado, vazio } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { comCache, rascunhosLocais } from '../store.js';
import { estado, atualizarSelo, sair, entrarNaEmpresa } from '../app.js';
import { rascunhoEmBranco } from '../rascunho.js';
import { linhaNota } from './historico.js';
import { motivosDaEmpresa, lembrarLista, confirmarTroca } from '../trocar-empresa.js';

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

const ALTURA_BARRA = 80; // % do trilho que a maior barra ocupa (a folga é do rótulo)
// Valor curto para caber em cima de uma barra: "1,2 mil".
const compacto = (v) => Number(v).toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const soMes = (m) => nomeMes(m).split(' de ')[0];
const valorGrande = (v) => h('p', { class: `ini-total${moeda(v).length > 13 ? ' longo' : ''}` }, moeda(v));
const textoPct = (pct) => `${pct > 0 && pct < 1 ? 'menos de 1' : Math.round(pct)}%`;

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
  return h('section', { class: 'folha-parte folha-corpo limite', 'aria-label': 'Limite anual do MEI' },
    h('div', { class: 'limite-cabecalho' }, h('h3', {}, 'Limite anual do MEI'), h('span', {}, `${moeda(total)} de ${moeda(limite)} · ${texto}`)),
    h('div', { class: `medidor ${faixa}`, role: 'progressbar', 'aria-label': 'Parte do limite anual do MEI já emitida por aqui',
      'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.min(100, Math.round(pct))), 'aria-valuetext': `${moeda(total)} de ${moeda(limite)}` },
    h('div', { class: 'medidor-fill', style: `width:${Math.min(100, pct).toFixed(1)}%` })),
    h('p', { class: 'limite-nota' }, h('strong', {}, situacao[0]), situacao[1]),
    h('p', { class: 'limite-nota' }, `Conta só as notas emitidas por aqui: vendas sem nota também entram no limite. No ano de abertura do MEI, o limite é de ${moeda(pn.limiteAnual.porMesNoAnoDeAbertura)} por mês de atividade.`));
}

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

// ----- emitido: o mês, os seis meses e o ano, por competência, só do ambiente atual da empresa -----
function emitido(dados, { empresa }) {
  const pn = dados.painel;
  if (!pn?.meses?.length) return null; // cópia guardada por uma versão anterior do app
  if (!dados.emitidas) {
    return h('div', { class: 'folha-corpo' }, h('h2', {}, 'Emitido'),
      h('p', { class: 'quieto' }, 'Depois da primeira nota emitida desta empresa, o resumo do mês e o total do ano aparecem aqui, e você poderá cloná-la no mês seguinte.'));
  }
  const atual = pn.meses[pn.meses.length - 1];
  const anterior = pn.meses[pn.meses.length - 2];
  const maior = Math.max(...pn.meses.map((m) => Number(m.total)));
  const barra = (m) => {
    const descricao = `${nomeMes(m.mes)}: ${moeda(m.total)} em ${plural(m.qtd, 'nota emitida', 'notas emitidas')}`;
    const ehAtual = m === atual;
    return h('a', { class: `barra-mes${ehAtual ? ' atual' : ''}`, href: `#/notas?situacao=emitida&mes=${m.mes}`, title: descricao },
      h('span', { class: 'visualmente-oculto' }, descricao),
      h('span', { class: 'barra-trilho', 'aria-hidden': 'true' },
        // Um rótulo só (o mês atual): os demais valores estão no toque/ponteiro e na lista do mês.
        ehAtual && Number(m.total) > 0 ? h('span', { class: 'barra-valor' }, compacto(m.total)) : null,
        h('span', { class: 'barra-fill', style: `height:${maior > 0 && Number(m.total) > 0 ? Math.max(4, Math.round((Number(m.total) / maior) * ALTURA_BARRA)) : 0}%` })),
      h('span', { 'aria-hidden': 'true' }, nomeMes(m.mes, { curto: true })));
  };
  return h('div', { class: 'folha-corpo ini-emitido' },
    // No celular de quem tem uma empresa só, o total já abre a tela: aqui fica o título dos meses.
    h('h2', {}, h('span', { class: 'ini-do-mes' }, `Emitido em ${soMes(atual.mes)}`), h('span', { class: 'ini-por-mes' }, 'Emitido por mês')),
    empresa ? h('p', { class: 'ini-quem' }, empresa) : null,
    h('div', { class: 'ini-do-mes' }, valorGrande(atual.total)),
    h('p', { class: 'quieto' }, h('span', { class: 'ini-do-mes' }, `${plural(atual.qtd, 'nota', 'notas')} · `), `em ${soMes(anterior.mes)}: `, h('span', { class: 'inteiro' }, moeda(anterior.total))),
    pn.ambiente === 'producao_restrita' ? h('p', { class: 'quieto' }, 'Notas de teste, sem validade.') : null,
    h('div', { class: 'barras', role: 'group', 'aria-label': 'Emitido por mês, em R$ (últimos 6 meses): toque num mês para ver as notas' }, pn.meses.map(barra)),
    h('p', { class: 'ini-ano' }, h('span', {}, `Em ${pn.ano.ano} `, h('span', { class: 'quieto' }, plural(pn.ano.qtd, 'nota', 'notas'))), h('b', {}, moeda(pn.ano.total))));
}

// ----- o que está parado -----
// Pendentes e rejeitadas da empresa aberta, com cliente e valor: primeiro o que o Início já trouxe; a lista filtrada
// só é pedida quando falta alguma (uma chamada por situação, nunca por empresa).
async function notasParadas(dados, situacao, total) {
  if (!total) return [];
  const achadas = [...new Map([dados.ultima, ...(dados.recentes || [])].filter((n) => n?.situacao === situacao).map((n) => [n.id, n])).values()];
  if (achadas.length >= total || total > 2) return achadas;
  try { return (await api('GET', `/api/notas?situacao=${situacao}`)).notas; } catch { return achadas; }
}

const clienteEValor = (n) => [`${n.clienteNome || 'Sem cliente'} · `, h('span', { class: 'inteiro' }, moeda(n.valor))];
// O botão diz a ação; o leitor de tela ouve também de qual empresa ou nota.
const nomeNaFila = (t) => h('span', { class: 'ini-nome' }, t);
const acaoCom = (texto, alvo, resto) => ({ texto: [texto, h('span', { class: 'visualmente-oculto' }, ` ${alvo}`)], ...resto });

// Linhas de pendente e rejeitada da empresa aberta. `quem`: nome da empresa (só no escritório).
function itensDaAberta(dados, paradas, quem) {
  const linhas = [];
  for (const [situacao, total] of [['pendente', dados.pendentes], ['rejeitada', dados.rejeitadas]]) {
    if (!total) continue;
    const notas = paradas[situacao];
    const pendente = situacao === 'pendente';
    const texto = pendente ? 'Verificar' : 'Abrir nota';
    const rotulo = pendente ? 'Pendente' : 'Rejeitada';
    if (total <= 2 && notas.length === total) {
      for (const n of notas) {
        linhas.push({ situacao, rotulo, quem,
          motivo: pendente ? h('b', {}, 'Não emita de novo.') : n.erros?.[0]?.mensagem || 'A Receita recusou. Nenhuma nota foi emitida.',
          detalhe: clienteEValor(n),
          acao: acaoCom(texto, `de ${n.clienteNome || 'sem cliente'}`, { href: `#/notas/${n.id}` }) });
      }
    } else {
      linhas.push({ situacao, rotulo, quem,
        motivo: pendente ? [h('b', {}, 'Não emita de novo. '), `${plural(total, 'nota aguarda', 'notas aguardam')} a Receita.`] : plural(total, 'nota rejeitada', 'notas rejeitadas'),
        acao: acaoCom(pendente ? 'Verificar' : 'Abrir', quem || '', { href: `#/notas?situacao=${situacao}` }) });
    }
  }
  return linhas;
}

async function entrar(e, destino) {
  try { if (await entrarNaEmpresa(e.id, destino)) confirmarTroca(e); } catch (err) { aviso(err.message); }
}

const LINHAS_POR_TIPO = 6;
const NOMES_POR_LINHA = 8;

// A fila do escritório: todos os motivos de todas as empresas, do mais urgente ao menos urgente; a aberta vem primeiro.
function itensDaCarteira(empresas, dados, paradas, locais) {
  const aberta = estado.conta?.prestadorId;
  const ordenadas = [...empresas].sort((a, b) => (b.id === aberta) - (a.id === aberta) || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'));
  const motivos = ordenadas.flatMap((e) => motivosDaEmpresa(e).map(([situacao, texto, tipo]) => ({ e, situacao, texto, tipo })));
  const nome = (e) => e.nome || e.documentoFormatado || 'Empresa sem nome';
  // Empresa aberta: link (a tela é dela); outra: entra nela antes.
  const ir = (e, destino) => (e.id === aberta ? { href: `#${destino}` } : { onclick: () => entrar(e, destino) });
  const resto = (n) => ({ nome: nomeNaFila(`e mais ${plural(n, 'empresa', 'empresas')}`), href: '#/empresas?filtro=atencao' });
  const grupo = (lista, situacao, rotulo, destino, rotular = (m) => nome(m.e)) => (lista.length ? [{ situacao, rotulo,
    grupo: [...lista.slice(0, NOMES_POR_LINHA).map((m) => ({ nome: nomeNaFila(rotular(m)), ...ir(m.e, destino) })), ...(lista.length > NOMES_POR_LINHA ? [resto(lista.length - NOMES_POR_LINHA)] : [])] }] : []);
  const doTipo = (tipo) => motivos.filter((m) => m.tipo === tipo);

  const porSituacao = (tipo, total, rotulo) => {
    const outras = doTipo(tipo).filter((m) => m.e.id !== aberta);
    const linhas = outras.slice(0, LINHAS_POR_TIPO).map((m) => ({ situacao: tipo, rotulo, quem: nome(m.e),
      motivo: tipo === 'pendente' ? [h('b', {}, 'Não emita de novo. '), `${plural(m.e.pendentes, 'nota aguarda', 'notas aguardam')} a Receita.`] : total(m.e),
      acao: acaoCom(tipo === 'pendente' ? 'Verificar' : 'Abrir', nome(m.e), ir(m.e, `/notas?situacao=${tipo}`)) }));
    return [...linhas, ...grupo(outras.slice(LINHAS_POR_TIPO), tipo, rotulo, `/notas?situacao=${tipo}`)];
  };
  const daAberta = itensDaAberta(dados, paradas, nome(empresas.find((e) => e.id === aberta) || { nome: estado.conta?.empresaNome }));

  // Certificado do escritório vencido ou por vencer atinge todas as procurações: uma linha só, não uma por empresa.
  const doEscritorio = motivos.filter((m) => (m.tipo === 'vencido' || m.tipo === 'vence') && m.e.porProcuracao);
  const linhaEscritorio = doEscritorio.length ? [{ situacao: doEscritorio[0].tipo === 'vencido' ? 'recusada' : 'certificado', rotulo: doEscritorio[0].texto,
    quem: 'Certificado do escritório', motivo: plural(doEscritorio.length, 'empresa por procuração', 'empresas por procuração'),
    acao: acaoCom('Trocar', 'o certificado do escritório', { href: '#/procurador' }) }] : [];
  const proprios = (tipo) => doTipo(tipo).filter((m) => !m.e.porProcuracao);

  const recusadas = doTipo('recusa');
  const linhasRecusa = recusadas.length > LINHAS_POR_TIPO
    ? grupo(recusadas, 'recusada', 'Recusadas pela Receita', '/perfil')
    : recusadas.map((m) => ({ situacao: 'recusada', rotulo: m.e.porProcuracao ? 'Procuração recusada' : 'Consulta recusada', quem: nome(m.e),
      motivo: h('span', {}, m.e.consultaRecusadaMotivo || 'A Receita recusou a última consulta. Confira antes de emitir.'),
      // Na empresa aberta, a linha faz o papel do aviso: diz também o que conferir.
      detalhe: m.e.id !== aberta ? null : m.e.porProcuracao ? 'Confira se a procuração eletrônica NFS-e para o escritório está vigente antes de emitir.' : 'Confira o certificado antes de emitir.',
      acao: acaoCom('Abrir', nome(m.e), ir(m.e, '/perfil')) }));

  const rascunhos = ordenadas.map((e) => ({ e, conta: (e.rascunhos || 0) + (e.id === aberta ? locais : 0) })).filter((m) => m.conta);
  const linhaRascunho = rascunhos.length ? [{ situacao: 'rascunho', grupo: [
    ...rascunhos.slice(0, NOMES_POR_LINHA).map((m) => ({ nome: nomeNaFila(nome(m.e)), conta: m.conta, ...ir(m.e, '/notas?situacao=rascunho') })),
    ...(rascunhos.length > NOMES_POR_LINHA ? [resto(rascunhos.length - NOMES_POR_LINHA)] : [])] }] : [];

  return [
    ...daAberta.filter((i) => i.situacao === 'pendente'), ...porSituacao('pendente', null, 'Pendente'),
    ...daAberta.filter((i) => i.situacao === 'rejeitada'), ...porSituacao('rejeitada', (e) => plural(e.rejeitadas, 'nota rejeitada', 'notas rejeitadas'), 'Rejeitada'),
    ...linhasRecusa,
    ...linhaEscritorio,
    ...grupo(proprios('vencido'), 'recusada', 'Certificado vencido', '/perfil'),
    ...grupo(doTipo('semcert'), 'certificado', 'Sem certificado', '/perfil'),
    ...grupo(proprios('vence'), 'certificado', 'Certificado vencendo', '/perfil', (m) => `${nome(m.e)} (${dataDeInstante(m.e.certificadoValidoAte)})`),
    ...grupo(doTipo('nfe'), 'certificado', 'Certificado da NF-e', '/perfil', (m) => `${nome(m.e)} (${dataDeInstante(m.e.certificadoNfeValidoAte)})`),
    ...linhaRascunho,
  ];
}

// O que impede ou ameaça a emissão pelo app na empresa aberta: um aviso só, do mais urgente ao menos urgente.
function avisoDaEmissao(dados, { recusaNaFila }) {
  const p = dados.perfil;
  const linha = (href, texto, acao) => h('a', { class: 'alerta-linha', href }, h('span', {}, texto), h('b', { class: 'alerta-acao' }, acao));
  if (dados.elegibilidade && !dados.elegibilidade.podeEmitir) {
    // Uma linha no Início; a lista completa fica em Dados da empresa.
    const n = dados.elegibilidade.pendencias.length;
    return linha('#/perfil', dados.elegibilidade.pendencias[0]?.id === 'certificado'
      ? `Para emitir pelo app, falta o certificado digital (o da empresa ou o do escritório, por procuração)${n > 1 ? ` e mais ${plural(n - 1, 'item', 'itens')}` : ''}. Enquanto isso, prepare a nota e emita pelo Emissor Nacional.`
      : `Falta pouco para emitir pelo app: ${plural(n, 'item pendente', 'itens pendentes')}. Enquanto isso, prepare a nota e emita pelo Emissor Nacional.`, 'Ver ›');
  }
  // A Receita recusou a última consulta das notas: por procuração, é o sinal de que ela não está vigente
  // (e as notas desta empresa seriam recusadas). Aparece antes de a pessoa tentar emitir.
  if (dados.receita?.recusadaEm && !recusaNaFila) {
    return linha('#/perfil', p.usaProcuracao
      ? 'A Receita recusou a última consulta por procuração desta empresa. Confira se a procuração eletrônica NFS-e para o escritório está vigente antes de emitir.'
      : 'A Receita recusou a última consulta das notas desta empresa. Confira o certificado antes de emitir.', 'Ver ›');
  }
  // Certificado usado na emissão (da empresa ou do escritório, por procuração): avisa com 30 dias de antecedência
  // e também quando já venceu (a cópia guardada do Início pode ser anterior ao vencimento).
  const validade = dados.certificadoValidoAte ? new Date(dados.certificadoValidoAte) - Date.now() : null;
  const dias = validade === null ? null : Math.floor(validade / 86400_000); // negativo: já venceu
  if (dias !== null && dias <= 30) {
    const qual = dados.certificadoDoEscritorio ? 'O certificado do escritório' : 'Seu certificado digital';
    return linha(dados.certificadoDoEscritorio ? '#/procurador' : '#/perfil', dias < 0
      ? `${qual} venceu em ${dataDeInstante(dados.certificadoValidoAte)}. Envie o novo para voltar a emitir pelo app.`
      : `${qual} vence ${dias === 0 ? 'em menos de 24 horas' : `em ${plural(dias, 'dia', 'dias')}`} (${dataDeInstante(dados.certificadoValidoAte)}). Sem ele, o app não emite: envie o novo antes.`, 'Trocar ›');
  }
  // Certificado próprio de quem emite por procuração: serve à NF-e e também vence.
  const diasNfe = dados.certificadoNfeValidoAte ? Math.floor((new Date(dados.certificadoNfeValidoAte) - Date.now()) / 86400_000) : null;
  if (diasNfe !== null && diasNfe <= 30) {
    return linha('#/perfil', `O certificado desta empresa, usado na NF-e, ${diasNfe < 0 ? 'venceu' : 'vence'} em ${dataDeInstante(dados.certificadoNfeValidoAte)}. Envie o novo para continuar recebendo as NF-e.`, 'Trocar ›');
  }
  return null;
}

// Quem está conectado e a saída. No computador o menu já diz (o CSS esconde).
const contaNoPe = () => h('div', { class: 'ini-conta' },
  h('span', {}, `Conectado como ${estado.conta?.documentoFormatado || estado.conta?.email || 'você'}`),
  h('button', { class: 'btn btn-texto', type: 'button', onclick: sair }, 'Sair da conta'));

const guardadoEm = new Map();
export async function tela() {
  let dados;
  let falha = null;
  // Quem cuida de mais de uma empresa vê a carteira; a lista é a mesma da troca de empresa.
  const escritorio = (estado.conta?.empresas || 0) > 1;
  const pedidoCarteira = escritorio ? comCache('empresas', () => api('GET', '/api/empresas')).then((r) => r.empresas, () => null) : null;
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

  // O resumo não chegou (sem internet e sem cópia guardada, ou servidor fora): "Nova nota" continua no menu.
  if (falha && estado.conta?.prestadorId) {
    return {
      titulo: 'Início', aba: 'inicio', abertura: { tipo: 'trabalho', titulo: 'Início' },
      node: h('div', {},
        h('div', { class: 'cartao cartao-alerta', role: 'alert' },
          h('p', {}, falha.status === 0
            ? 'Sem internet: o resumo e as últimas notas aparecem quando a conexão voltar. Você pode preparar notas agora; elas ficam como rascunho neste aparelho e ainda não foram emitidas.'
            : 'Não foi possível carregar o resumo agora. Suas notas não foram alteradas.'),
          h('button', { class: 'btn', type: 'button', onclick: () => window.dispatchEvent(new HashChangeEvent('hashchange')) }, 'Tentar de novo')),
        contaNoPe()),
    };
  }

  if (!dados.perfil) {
    return {
      titulo: 'Início', aba: 'inicio',
      abertura: { tipo: 'momento', peca: 'empresa', titulo: 'Cadastre a primeira empresa', frase: 'Pelo CNPJ: buscamos os dados na Receita para você.' },
      node: h('div', {}, vazio({ peca: false, icone: ICONES.empresa, titulo: 'Ainda não há empresa nesta conta', texto: 'Depois do cadastro, o Início mostra as notas dela.',
        acoes: [h('a', { class: 'btn btn-primario', href: '#/empresas/nova' }, 'Cadastrar empresa')] })),
    };
  }

  const p = dados.perfil;
  const regime = p.opSimpNac === '2' ? 'MEI' : p.opSimpNac === '3' ? 'Simples Nacional' : p.apuracao === 'real' ? 'Lucro Real' : 'Lucro Presumido';
  const rascunhos = (dados.rascunhos || 0) + locais;
  const empresas = pedidoCarteira ? await pedidoCarteira : null;
  if (empresas) lembrarLista(empresas);
  const [pendentes, rejeitadas] = await Promise.all([notasParadas(dados, 'pendente', dados.pendentes), notasParadas(dados, 'rejeitada', dados.rejeitadas)]);
  const paradas = { pendente: pendentes, rejeitada: rejeitadas };

  // A linha do que fazer primeiro: só a empresa aberta, do mais urgente ao menos; no máximo duas.
  // No celular do escritório as etiquetas são curtas, lado a lado: a fila logo abaixo repete cada uma por extenso.
  const curta = (longo, curto, aviso = '') => (escritorio
    ? h('span', {}, h('span', { class: 'so-largo' }, longo), h('span', { class: 'so-estreito' }, curto, aviso ? h('span', { class: 'visualmente-oculto' }, aviso) : null))
    : longo);
  const etiquetas = [
    dados.pendentes ? etiquetaParado('pendente', curta(`${plural(dados.pendentes, 'nota espera', 'notas esperam')} a Receita: não emita de novo`, plural(dados.pendentes, 'pendente', 'pendentes'), ': não emita de novo'), '#/notas?situacao=pendente') : null,
    dados.rejeitadas ? etiquetaParado('rejeitada', curta(plural(dados.rejeitadas, 'nota voltou rejeitada', 'notas voltaram rejeitadas'), plural(dados.rejeitadas, 'rejeitada', 'rejeitadas')), '#/notas?situacao=rejeitada') : null,
    rascunhos ? etiquetaParado('rascunho', curta(`${plural(rascunhos, 'rascunho', 'rascunhos')} para terminar`, plural(rascunhos, 'rascunho', 'rascunhos')), '#/notas?situacao=rascunho') : null,
  ].filter(Boolean).slice(0, 2);
  const parados = etiquetas.length ? h('div', { class: 'parados', role: dados.pendentes ? 'alert' : null }, etiquetas)
    : h('p', { class: 'ini-nada' }, 'Nenhuma nota pendente ou rejeitada nesta empresa.');

  const clonavel = dados.ultimaEmitida || (dados.ultima?.situacao === 'emitida' ? dados.ultima : null);
  const clonar = (classe) => (dados.podeClonar ? h('a', { class: `btn btn-papel ini-clonar ${classe}`, href: '#/clonar' }, icone(ICONES.clonar),
    h('span', {}, h('b', {}, 'Clonar a última emitida'), clonavel ? h('small', {}, `${clonavel.clienteNome || 'Sem cliente'} · `, h('span', { class: 'inteiro' }, moeda(clonavel.valor))) : null)) : null);

  // Celular de quem tem uma empresa só: o total do mês abre a tela.
  const pn = dados.painel;
  const atual = pn?.meses?.[pn.meses.length - 1];
  const pct = pctLimiteMei(dados);
  const resumo = !escritorio && atual && dados.emitidas ? h('div', { class: 'ini-resumo' },
    valorGrande(atual.total),
    h('p', {}, `emitidos em ${soMes(atual.mes)}, em ${plural(atual.qtd, 'nota', 'notas')}`),
    pct === null ? null : h('p', {}, `${textoPct(pct)} do limite anual do MEI`),
    pct === null ? null : h('div', { class: `medidor ${pct > 100 ? 'excedido' : pct >= 80 ? 'atencao' : ''}`, 'aria-hidden': 'true' }, h('div', { class: 'medidor-fill', style: `width:${Math.min(100, pct).toFixed(1)}%` }))) : null;

  const recusaNaFila = !!empresas?.find((e) => e.id === estado.conta?.prestadorId)?.consultaRecusadaEm;
  const avisoEmissao = avisoDaEmissao(dados, { recusaNaFila });
  const avisos = [avisoDasRegras(dados.avisoRegras), avisoEmissao].filter(Boolean);

  // A fila: no escritório, a carteira inteira; com uma empresa só (ou se a carteira não carregou), o que falta
  // resolver na empresa aberta, com o nome dela no escritório.
  const itens = empresas ? itensDaCarteira(empresas, dados, paradas, locais) : [
    ...itensDaAberta(dados, paradas, escritorio ? estado.conta?.empresaNome : null),
    ...(rascunhos ? [{ situacao: 'rascunho', rotulo: 'Rascunho',
      motivo: [dados.rascunhos ? `${plural(dados.rascunhos, 'rascunho salvo', 'rascunhos salvos')} na conta` : null, locais ? `${locais} só neste aparelho` : null].filter(Boolean).join(' · '),
      detalhe: rascunhos === 1 ? 'Ainda não é nota fiscal.' : 'Ainda não são notas fiscais.',
      acao: acaoCom('Ver', 'os rascunhos', { href: '#/notas?situacao=rascunho' }) }] : []),
  ];
  const fila = escritorio
    ? folha({ titulo: 'Na carteira hoje', acoes: [h('a', { href: '#/empresas' }, empresas ? `Ver as ${empresas.length} empresas` : 'Ver as empresas')], classe: 'ini-fila' },
      !empresas ? [itens.length ? filaPendencias(itens) : null,
        h('p', { class: 'folha-corpo quieto' }, `A lista das empresas não carregou agora${itens.length ? `: acima está só o que há em ${estado.conta?.empresaNome || 'a empresa aberta'}` : ''}.`)]
        : itens.length ? filaPendencias(itens) : h('p', { class: 'folha-corpo quieto' }, 'Nenhuma nota parada, certificado ou procuração a resolver nas suas empresas.'))
    : itens.length ? folha({ titulo: 'Para resolver', classe: 'ini-fila' }, filaPendencias(itens, { curta: true })) : null;

  const recentes = dados.recentes?.length
    ? folha({ titulo: 'Notas recentes', quieto: 'desta empresa', acoes: [h('a', { href: '#/notas' }, 'Ver todas')], classe: 'ini-recentes' },
      h('ul', {}, dados.recentes.map((n) => h('li', {}, linhaNota(n, { compacta: true })))))
    : vazio({ peca: 'notas', titulo: 'Nenhuma nota nesta empresa ainda', texto: 'A primeira começa pelo cliente e pelo serviço.',
      acoes: [h('a', { class: 'btn btn-primario', href: '#/nova' }, icone(ICONES.mais), 'Nova nota')] });

  return {
    titulo: 'Início', aba: 'inicio',
    abertura: { tipo: 'inicio', classe: escritorio ? 'ini ini-escritorio' : 'ini ini-uma',
      sobre: [regime, p.municipio ? `${p.municipio.nome} - ${p.municipio.uf}` : null].filter(Boolean).join(' · '),
      frase: [resumo, parados], acoes: [clonar('ini-clonar-alto')] },
    node: h('div', { class: 'colunas ini-colunas' },
      h('div', { class: 'coluna' },
        avisos.length ? h('div', { class: 'ini-avisos', role: dados.receita?.recusadaEm ? 'alert' : null }, avisos) : null,
        // No celular, o clonar do escritório fica logo abaixo da abertura, antes da fila comprida; o de uma empresa, depois.
        escritorio ? clonar('ini-clonar-mesa') : null, fila, escritorio ? null : clonar('ini-clonar-mesa'), recentes),
      h('div', { class: 'coluna coluna-apoio' },
        h('section', { class: 'folha ini-apoio', 'aria-label': 'Emitido e atalhos' },
          emitido(dados, { empresa: escritorio ? estado.conta?.empresaNome : null }),
          dados.emitidas && pn?.limiteAnual && p.opSimpNac === '2' ? cartaoLimite(pn) : null,
          h('ul', { class: 'folha-parte atalhos' }, h('li', {}, h('a', { class: 'item item-seta', href: '#/perfil' }, icone(ICONES.ajustes),
            h('div', { class: 'item-corpo' }, h('div', { class: 'item-titulo' }, 'Dados da empresa'), h('div', { class: 'item-sub' }, 'Regime, certificado e endereço')))))),
        contaNoPe())),
  };
}
