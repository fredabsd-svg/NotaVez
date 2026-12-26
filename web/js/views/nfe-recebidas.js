// NF-e recebidas (mercadorias): notas que fornecedores emitiram contra o CNPJ da empresa ativa, trazidas direto da SEFAZ
// (sem custo) ou pela ACBr API, conforme a escolha da empresa. Mostra o prazo de manifestação (90 dias da autorização; Ciência em 10) com contagem regressiva e cor,
// e permite manifestar uma a uma ou em lote. Fica na aba "Tomadas", ao lado das NFS-e tomadas.
import { h, campo, moeda, dataHora, chaveFormatada, aviso, icone, ICONES, plural, vazio, copiarTexto, recarregarTela, folha, tabela, alerta } from '../ui.js';
import { api, ErroApi, cabecalhosIdentidade } from '../api.js';
import { ir } from '../app.js';
import { maisAcoes, buscaRecolhivel, filtrosDaLista, ordemMantida } from './historico.js';

const TIPOS = {
  210210: { nome: 'Ciência da Operação', botao: 'Ciência', justificativa: 'nao', conclusiva: false,
    efeito: 'Declara que a empresa sabe da nota, sem confirmá-la. Libera o XML completo e o DANFE, mas não encerra a pendência.' },
  210200: { nome: 'Confirmação da Operação', botao: 'Confirmar', justificativa: 'nao', conclusiva: true,
    efeito: 'Confirma que a operação ocorreu como descrita. Depois disso o emitente não pode mais cancelar a nota.' },
  210220: { nome: 'Desconhecimento da Operação', botao: 'Desconhecer', justificativa: 'opcional', conclusiva: true,
    efeito: 'Declara que a empresa não pediu esta operação (por exemplo, uso indevido do CNPJ: nota fria).' },
  210240: { nome: 'Operação não Realizada', botao: 'Não realizada', justificativa: 'obrigatoria', conclusiva: true,
    efeito: 'Reconhece a participação, mas declara que a operação não ocorreu como descrita (mercadoria devolvida, pedido cancelado).' },
};
const MANIFESTACAO = {
  sem_manifestacao: ['Sem manifestação', 'marcador-alerta'], ciencia: ['Ciência (falta a conclusiva)', 'marcador-alerta'],
  confirmada: ['Confirmada', 'marcador-ok'], desconhecida: ['Desconhecida', 'marcador-erro'], nao_realizada: ['Operação não realizada', 'marcador'],
  cancelada: ['Sem manifestação a fazer', 'marcador'], terceiro: ['De terceiros: outro destinatário', 'marcador'],
};
const FILTROS = [['pendentes', 'A manifestar'], ['vencidas', 'Prazo vencido'], ['ciencia', 'Só com ciência'], ['concluidas', 'Manifestadas'], ['canceladas', 'Canceladas'], ['todas', 'Todas']];
const PRAZOS = [['', 'Qualquer prazo'], ['5', 'Vence em até 5 dias'], ['15', 'Vence em até 15 dias'], ['30', 'Vence em até 30 dias']];
const INTERVALOS = [1, 2, 3, 4, 6, 8, 12, 24];
const NORMA = 'Ajuste SINIEF 14/2026';

const documentoFormatado = (d) => (d && d.length === 14 ? d.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d || '');
// Instante (autorização, emissão, prazo) no calendário de Brasília. `data()` corta o texto em UTC e, a partir das 21h,
// mostraria o dia seguinte.
const dia = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—');
const seloNota = (n) => h('span', { class: `situacao s-${n.cancelada ? 'cancelada' : 'normal'}` }, n.cancelada ? 'Cancelada pelo emitente' : 'Autorizada');
const seloManifestacao = (n) => { const [t, c] = MANIFESTACAO[n.situacao] || [n.situacao, 'marcador']; return h('span', { class: `marcador ${c}` }, n.emAndamento ? 'Manifestação em processamento' : t); };

// "Faltam 9 dias", "Vence hoje", "Vencida há 3 dias", com a cor da faixa (até 15 dias: atenção; até 5: urgente).
export function textoPrazo(dias) {
  if (dias === null || dias === undefined) return null;
  if (dias < 0) return `Vencida há ${plural(-dias, 'dia', 'dias')}`;
  if (dias === 0) return 'Vence hoje';
  return `Faltam ${plural(dias, 'dia', 'dias')}`;
}
const seloPrazo = (n) => (n.diasRestantes === null || n.diasRestantes === undefined ? null
  : h('span', { class: `prazo prazo-${n.faixaPrazo}`, title: n.limiteConclusiva ? `Prazo da manifestação conclusiva: até ${dia(n.limiteConclusiva)}` : undefined }, textoPrazo(n.diasRestantes)));

async function baixar(url, nomePadrao, { abrir = false } = {}) {
  // A aba é aberta já no toque: depois da espera pelo arquivo, o bloqueador de pop-up a impediria sem avisar.
  const aba = abrir ? window.open('', '_blank') : null;
  if (aba) aba.opener = null;
  try {
    const r = await fetch(url, { credentials: 'same-origin', headers: cabecalhosIdentidade() });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.erro || 'Não foi possível obter o arquivo agora.');
    const nome = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || nomePadrao;
    const link = URL.createObjectURL(await r.blob());
    if (aba) aba.location.href = link;
    else {
      const a = h('a', { href: link, download: nome }); document.body.append(a); a.click(); a.remove();
      if (abrir) aviso('O navegador não deixou abrir outra aba. O arquivo foi baixado.', 7000);
    }
    setTimeout(() => URL.revokeObjectURL(link), 60_000);
  } catch (e) { aba?.close(); throw e; }
}

// Alternância entre NFS-e tomadas e NF-e recebidas (mesma aba).
export function trocaRecebidas(atual) {
  return h('div', { class: 'troca-recebidas', role: 'group', 'aria-label': 'Tipo de nota recebida' },
    h('a', { href: '#/tomadas', 'aria-current': atual === 'nfse' ? 'page' : null }, 'NFS-e (serviços)'),
    h('a', { href: '#/nfe-recebidas', 'aria-current': atual === 'nfe' ? 'page' : null }, 'NF-e (mercadorias)'));
}

// ----------------------------------------------------------------- ativação (empresa ainda sem a busca de NF-e)
const CREDITO = ' Consome 1 crédito da ACBr.';
const horario = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

function telaAtivacao(estado, { reabrir }) {
  const pend = estado.pendencias || [];
  // Direto na SEFAZ é o caminho normal. A escolha só aparece onde o servidor também tem a ACBr configurada.
  const temEscolha = !!(estado.fontes?.sefaz && (estado.fontes.acbr || estado.fonte === 'acbr'));
  const fonte = campo({ rotulo: 'De onde buscar', valor: estado.fonte, opcoes: [['sefaz', 'Direto na SEFAZ (sem custo)'], ['acbr', 'Pela ACBr API (consome créditos)']] });
  const email = campo({ rotulo: 'E-mail da empresa', ajuda: 'A ACBr exige um e-mail no cadastro da empresa.', tipo: 'email', valor: estado.email || '', atributos: { autocomplete: 'email' } });
  const ambiente = campo({ rotulo: 'Ambiente', valor: estado.ambiente || 'producao', opcoes: [['producao', 'Produção (notas reais dos fornecedores)'], ['homologacao', 'Homologação (testes)']] });
  const intervalo = campo({ rotulo: 'Buscar na SEFAZ a cada', valor: String(estado.configurada ? estado.intervaloHoras : estado.fonte === 'acbr' ? 24 : 1), opcoes: INTERVALOS.map((x) => [String(x), x === 1 ? '1 hora' : `${x} horas`]),
    ajuda: 'A busca é automática. A SEFAZ bloqueia por 1 hora quem consulta antes do tempo, e o app respeita essa espera.' });
  const ciencia = h('input', { type: 'checkbox', id: 'nfe-ciencia-auto', checked: !!estado.cienciaAutomatica });
  const custoCiencia = h('span', {}, ' Cada Ciência consome 1 crédito da ACBr.');
  // Autorização própria: a chave privada da empresa passa a ficar guardada em um terceiro.
  const aceite = h('input', { type: 'checkbox', id: 'nfe-aceite-acbr', checked: !!estado.aceiteAcbrEm, 'aria-describedby': 'nfe-aceite-erro' });
  const caixaAceite = h('label', { class: 'caixa', for: 'nfe-aceite-acbr' }, aceite, h('span', {}, 'Autorizo o envio do certificado digital A1 desta empresa e da senha dele à ACBr API, uma empresa de fora que consulta a SEFAZ com eles. Os dois ficam guardados lá, e remover o certificado aqui no app não apaga essa cópia.'));
  const erroAceite = h('p', { class: 'erro-campo', id: 'nfe-aceite-erro', role: 'alert', hidden: true }, 'Marque a autorização para continuar.');
  aceite.addEventListener('change', () => { erroAceite.hidden = true; });
  const explicaFonte = h('p', { class: 'suave' });
  const atual = () => (temEscolha ? fonte.entrada.value : estado.fonte);
  // "Servidor sem a integração" é da fonte em uso: não impede de escolher a outra.
  const impedido = () => pend.some((p) => p.id !== 'servidor' || atual() === estado.fonte);
  const mostrarFonte = () => {
    const acbr = atual() === 'acbr';
    email.hidden = caixaAceite.hidden = custoCiencia.hidden = !acbr;
    erroAceite.hidden = true;
    botao.disabled = impedido();
    explicaFonte.textContent = acbr
      ? 'O certificado A1 da empresa e a senha dele são enviados à ACBr, junto com o cadastro. Eles continuam lá mesmo que você desative a busca ou exclua a empresa ou a conta.'
      : estado.configurada && estado.fonte === 'acbr'
        ? 'Ao salvar, a busca automática desta empresa na ACBr é desligada e o app passa a consultar a SEFAZ. As notas já lidas e os prazos continuam aqui. O certificado que já foi enviado à ACBr continua lá.'
        : 'O app consulta a SEFAZ com o certificado A1 da própria empresa. Ele não sai daqui para nenhuma outra empresa, e a SEFAZ não cobra pela consulta.';
  };
  const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, estado.configurada ? 'Salvar e ativar' : 'Ativar a busca de NF-e');
  // Na SEFAZ não há custo: de hora em hora. Na ACBr cada consulta consome crédito.
  let mexeuNoIntervalo = false;
  intervalo.entrada.addEventListener('change', () => { mexeuNoIntervalo = true; });
  fonte.entrada.addEventListener('change', () => {
    if (!mexeuNoIntervalo) intervalo.entrada.value = estado.configurada && atual() === estado.fonte ? String(estado.intervaloHoras) : atual() === 'acbr' ? '24' : '1';
    mostrarFonte();
  });
  mostrarFonte();
  const erro = h('p', { class: 'erro-campo', role: 'alert', hidden: true });
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    erro.hidden = true;
    const escolhida = atual();
    if (escolhida === 'acbr' && !aceite.checked) { erroAceite.hidden = false; aceite.focus(); return; }
    botao.disabled = true;
    try {
      await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, fonte: escolhida, ambiente: ambiente.entrada.value, intervaloHoras: Number(intervalo.entrada.value), cienciaAutomatica: ciencia.checked,
        ...(escolhida === 'acbr' ? { email: email.entrada.value.trim(), aceiteAcbr: aceite.checked } : {}) });
      aviso(escolhida === 'acbr' ? 'Busca de NF-e ativada. As notas aparecem aqui depois da primeira consulta da ACBr à SEFAZ.'
        : 'Busca de NF-e ativada. Toque em "Buscar na SEFAZ" para a primeira consulta, ou espere a busca automática.', 7000);
      reabrir();
    } catch (err) {
      if (err instanceof ErroApi && err.dados?.campos?.email) email.erro(err.dados.campos.email);
      erro.textContent = err.message; erro.hidden = false;
    } finally { botao.disabled = impedido(); }
  } }, temEscolha ? fonte : null, explicaFonte, email, ambiente, intervalo,
  h('label', { class: 'caixa', for: 'nfe-ciencia-auto' }, ciencia, h('span', {}, h('strong', {}, 'Ciência da Operação automática'),
    h('span', { class: 'ajuda' }, 'Registra a Ciência sozinha em toda nota que chegar: libera o XML completo e o DANFE. Não é a manifestação definitiva (confirmação ou desconhecimento), que continua com você.', custoCiencia))),
  caixaAceite, erroAceite, erro, botao);
  return [
    h('div', { class: 'folha-corpo folha-parte' },
      h('h2', {}, 'NF-e recebidas (mercadorias)'),
      h('p', {}, 'O app traz da SEFAZ as NF-e emitidas contra o CNPJ desta empresa, mostra o prazo de manifestação de cada uma e permite manifestar uma a uma ou em lote.'),
      h('p', {}, 'A SEFAZ guarda as notas por 90 dias e só começa a separar as de um CNPJ depois da primeira consulta dele. ',
        h('a', { href: '/privacidade.html' }, 'O que é feito com os dados.')),
      h('p', { class: 'suave' }, `Prazos (${NORMA}): a manifestação conclusiva vai até 90 dias da autorização da NF-e e a Ciência, até 10 dias. Sem manifestação conclusiva no prazo, a operação passa a valer como confirmada, inclusive uma nota fria contra o CNPJ.`)),
    pend.length ? alerta('atencao', [h('strong', {}, 'Antes de ativar:'), h('ul', {}, pend.map((p) => h('li', {}, p.texto)))],
      { atributos: { role: 'status' }, acoes: pend.some((p) => p.id.startsWith('certificado')) ? h('a', { class: 'btn btn-pequeno', href: '#/perfil?secao=certificado' }, 'Abrir o certificado da empresa') : null }) : null,
    h('div', { class: 'folha-corpo folha-parte configurar-busca' }, h('h2', {}, 'Configurar a busca'), form),
  ];
}

// De quando é a lista e quando vem a próxima busca.
function rodapeDaBusca(e) {
  if (e.fonte !== 'sefaz') return e.ultimaSincronizacaoEm ? `Lido da ACBr em ${dataHora(e.ultimaSincronizacaoEm)}${e.ativa ? ` · a ACBr consulta a SEFAZ a cada ${plural(e.intervaloHoras, 'hora', 'horas')}.` : '.'}` : 'Ainda não lido da ACBr.';
  const quando = e.ultimaSincronizacaoEm ? `Última consulta à SEFAZ em ${dataHora(e.ultimaSincronizacaoEm)}` : 'Ainda não consultado na SEFAZ';
  return `${quando}${e.ativa ? ` · busca automática a cada ${plural(e.intervaloHoras, 'hora', 'horas')}` : ''}${e.ativa && e.proximaBuscaEm ? ` · próxima consulta permitida depois das ${horario(e.proximaBuscaEm)}` : ''}.`;
}

// ----------------------------------------------------------------- lista
export async function lista(_, query) {
  const situacao = FILTROS.some(([v]) => v === query.situacao) ? query.situacao : 'pendentes';
  const vence = PRAZOS.some(([v]) => v && v === query.vence) ? query.vence : '';
  let termo = query.q || '';
  const POR_PAGINA = 100;
  const qs = new URLSearchParams({ situacao, porPagina: String(POR_PAGINA), ...(vence ? { vence } : {}) });
  const dados = await api('GET', `/api/nfe/recebidas?${qs}`);
  const estado = dados.estado;
  const daTela = h('span', { hidden: true }); // marca esta tela: ação que termina depois de a pessoa sair não recarrega outra
  const reabrir = () => recarregarTela(daTela);
  const rota = (mudar = {}) => { const p = new URLSearchParams({ situacao, ...(vence ? { vence } : {}), ...(termo ? { q: termo } : {}), ...mudar }); for (const [k, v] of [...p]) if (!v) p.delete(k); return `/nfe-recebidas?${p}`; };

  // Busca desligada (ou certificado removido) não esconde o que já foi lido nem os prazos.
  if (!estado.ativa && !estado.configurada && !estado.totais?.notas) {
    return { titulo: 'Notas tomadas', aba: 'tomadas', node: h('div', {}, daTela,
      folha({ classe: 'folha-lista folha-ativacao', atributos: { 'aria-label': 'NF-e recebidas' } }, h('div', { class: 'ferramentas' }, trocaRecebidas('nfe')), telaAtivacao(estado, { reabrir }))) };
  }

  // Direto na SEFAZ há uma ação só: buscar (o app não consulta antes da hora permitida). Pela ACBr são duas: ler o que ela já
  // trouxe (não consome créditos) e pedir uma consulta à SEFAZ agora (consome).
  const direta = estado.fonte === 'sefaz';
  const buscarDireto = h('button', { class: 'btn', type: 'button', onclick: async () => {
    buscarDireto.disabled = true; buscarDireto.textContent = 'Consultando a SEFAZ…';
    try {
      const { resultado: r } = await api('POST', '/api/nfe/recebidas/atualizar', {});
      const quando = r.proximaEm ? ` A próxima consulta pode ser feita depois das ${horario(r.proximaEm)}.` : '';
      aviso(r.situacao === 'em_andamento' ? 'Uma busca já está em andamento.'
        : r.situacao === 'bloqueada' ? `A SEFAZ pediu para esperar 1 hora antes da próxima consulta deste CNPJ.${quando}`
          : r.documentosNovos ? `${plural(r.documentosNovos, 'documento novo', 'documentos novos')} da SEFAZ.${r.situacao === 'parcial' ? ' Ainda há mais: toque de novo ou espere a busca automática.' : ''}`
            : r.situacao === 'aguardando' ? `A SEFAZ só aceita uma consulta por hora para cada CNPJ.${quando}`
              : r.primeira ? `Primeira consulta feita. A SEFAZ passa a separar as notas deste CNPJ a partir de agora.${quando}` : `A SEFAZ não tinha notas novas.${quando}`, 8000);
      reabrir();
    } catch (e) { aviso(e.message, 8000); buscarDireto.disabled = false; buscarDireto.textContent = 'Buscar na SEFAZ'; }
  } }, icone(ICONES.atualizar), 'Buscar na SEFAZ');
  const atualizar = h('button', { class: 'btn', type: 'button', onclick: async () => {
    atualizar.disabled = true; atualizar.textContent = 'Atualizando…';
    try {
      const { resultado: r } = await api('POST', '/api/nfe/recebidas/atualizar', {});
      aviso(r.situacao === 'em_andamento' ? 'Uma atualização já está em andamento.' : r.documentosNovos ? `${plural(r.documentosNovos, 'documento novo', 'documentos novos')}.`
        : estado.pendencias?.length ? 'Nada novo. Veja o aviso no alto da tela.' : 'Nada novo desde a última leitura.');
      reabrir();
    } catch (e) { aviso(e.message, 7000); atualizar.disabled = false; atualizar.textContent = 'Atualizar'; }
  } }, icone(ICONES.atualizar), 'Atualizar');
  const buscarSefaz = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!confirm('Pedir à SEFAZ agora as notas novas desta empresa? Consome créditos da ACBr. A SEFAZ só aceita uma consulta por hora para cada CNPJ.')) return;
    buscarSefaz.disabled = true; buscarSefaz.textContent = 'Consultando a SEFAZ…';
    try {
      const { resultado: r } = await api('POST', '/api/nfe/recebidas/buscar-sefaz', {});
      aviso(r.status === 'concluido' ? (r.documentos ? `${plural(r.documentos, 'documento recebido', 'documentos recebidos')} da SEFAZ.` : 'A SEFAZ não tinha notas novas.') : `SEFAZ: ${r.motivo || r.status}`, 7000);
      reabrir();
    } catch (e) { aviso(e.message, 8000); buscarSefaz.disabled = false; buscarSefaz.textContent = 'Buscar na SEFAZ agora'; }
  } }, 'Buscar na SEFAZ agora');

  const filtros = filtrosDaLista({ rotulo: 'Filtrar por situação', atual: situacao, aoEscolher: (v) => ir(rota({ situacao: v }), { substituir: true }),
    itens: FILTROS.map(([v, t]) => [v, t, dados.totais?.[v] || undefined]) });
  const filtroPrazo = campo({ rotulo: 'Prazo', rotuloOculto: true, valor: vence, opcoes: PRAZOS, atributos: { dataset: { foco: 'prazo' } }, onchange: (e) => ir(rota({ vence: e.target.value }), { substituir: true }) });
  const busca = campo({ rotulo: 'Pesquisar NF-e', rotuloOculto: true, valor: termo,
    atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar fornecedor, CNPJ, número ou chave' },
    // A busca é no servidor, sobre todas as notas (e não só as que já estão na tela), sem recarregar a tela inteira.
    oninput: (e) => { termo = e.target.value; pedido++; clearTimeout(espera); espera = setTimeout(() => carregar(1), 300); } });
  busca.classList.add('busca-icone');

  // Seleção para manifestar em lote (só as notas que ainda aceitam manifestação). Guarda a nota: a seleção continua
  // valendo quando a busca troca o que está na tela.
  const selecionadas = new Map();
  const contador = h('p', { role: 'status' });
  const corpo = h('div', {});
  const comOrdem = ordemMantida();
  let notas = dados.notas;
  let total = dados.total;
  let pagina = 1;
  let pedido = 0; // só a resposta do último pedido vale
  let espera;
  let aplicado = ''; // busca que produziu o que está na tela
  const mais = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => carregar(pagina + 1) }, 'Carregar mais notas');
  async function carregar(qual) {
    const meu = ++pedido;
    const q = qual === 1 ? termo.trim() : aplicado;
    mais.disabled = true;
    try {
      const r = await api('POST', '/api/nfe/recebidas/pesquisar', { situacao, vence, q, pagina: qual, porPagina: POR_PAGINA });
      if (meu !== pedido) return;
      const ja = new Set(qual === 1 ? [] : notas.map((n) => n.id));
      notas = qual === 1 ? r.notas : [...notas, ...r.notas.filter((n) => !ja.has(n.id))];
      total = r.total; pagina = qual; aplicado = q;
      mostrar();
    } catch (e) { if (meu === pedido) aviso(e.message, 7000); } finally { if (meu === pedido) mais.disabled = false; }
  }

  const barra = h('div', { class: 'barra-lote rodape-fixo', hidden: true });
  const progresso = h('p', { class: 'suave', role: 'status', 'aria-live': 'polite' });
  function atualizarBarra() {
    const n = selecionadas.size;
    barra.hidden = n === 0;
    if (!n) return;
    const escolhidas = [...selecionadas.values()];
    const comum = Object.keys(TIPOS).filter((c) => escolhidas.every((x) => x.possiveis.includes(c)));
    barra.replaceChildren(
      h('p', { class: 'barra-lote-titulo' }, h('strong', {}, plural(n, 'nota selecionada', 'notas selecionadas')),
        h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: () => {
          selecionadas.clear(); mostrar(); atualizarBarra();
          corpo.querySelector('.marcar input')?.focus(); // a barra (e o botão) sumiu: o foco não pode cair no nada
        } }, 'Limpar')),
      h('div', { class: 'barra-lote-acoes' }, comum.length ? comum.map((c) => h('button', { class: `btn btn-pequeno${c === '210200' ? ' btn-primario' : ''}`, type: 'button', onclick: () => manifestarLote(c, escolhidas) }, TIPOS[c].botao))
        : h('span', { class: 'suave' }, 'As notas escolhidas não aceitam a mesma manifestação.')),
      progresso);
  }

  // A barra fica presa embaixo: a linha que ganha o foco pelo teclado sobe até aparecer inteira acima dela.
  corpo.addEventListener('focusin', (e) => requestAnimationFrame(() => {
    if (barra.hidden || !e.target.matches(':focus-visible')) return;
    const falta = (e.target.closest('tr') || e.target).getBoundingClientRect().bottom - barra.getBoundingClientRect().top;
    if (falta > 0) window.scrollBy(0, Math.ceil(falta) + 4);
  }));

  async function manifestarLote(codigo, notas) {
    const t = TIPOS[codigo];
    let justificativa = '';
    if (t.justificativa === 'obrigatoria') {
      justificativa = (prompt(`${t.nome}: escreva a justificativa (de 15 a 255 caracteres). Ela vai igual para as ${notas.length} notas.`) || '').trim();
      if (justificativa.length < 15) { aviso('A justificativa precisa ter ao menos 15 caracteres. Nada foi enviado.'); return; }
    }
    if (!confirm(`Registrar "${t.nome}" em ${plural(notas.length, 'nota', 'notas')}? ${t.efeito}${direta ? '' : ' Cada manifestação consome 1 crédito da ACBr.'}`)) return;
    for (const b of barra.querySelectorAll('button')) b.disabled = true;
    // HTTP 200 não quer dizer registrada: a SEFAZ pode rejeitar ou ainda estar processando.
    const falhas = [];
    const processando = [];
    const incertas = [];
    let ok = 0;
    for (const [i, n] of notas.entries()) {
      progresso.textContent = `Enviando ${i + 1} de ${notas.length}… Não feche o app.`;
      const nome = `${n.emitente.nome || 'Fornecedor'} (NF-e ${n.numero || `${chaveFormatada(n.chaveAcesso).slice(0, 14)}…`})`;
      try {
        const { manifestacao: m } = await api('POST', `/api/nfe/recebidas/${n.id}/manifestar`, { tipoEvento: codigo, ...(justificativa ? { justificativa } : {}) });
        if (m.situacao === 'registrado') ok++;
        else if (m.situacao === 'pendente') processando.push(nome);
        else falhas.push(`${nome}: ${m.motivoStatus || 'a SEFAZ não aceitou.'}`);
      } catch (e) {
        // A mesma justificativa vai para todas: se ela não serve, para na primeira.
        if (i === 0 && e.dados?.campos?.justificativa) { aviso(e.message, 8000); progresso.textContent = ''; atualizarBarra(); return; }
        // 401: a empresa ou a conta mudou enquanto a resposta chegava, e o envio pode já ter sido feito.
        const semResposta = e.status === 0 || e.status === 401 || ['ACBR_INCERTO', 'SEFAZ_INCERTO'].includes(e.dados?.codigo) || (e.status >= 500 && e.status !== 503);
        (semResposta ? incertas : falhas).push(`${nome}: ${e.message}`);
      }
    }
    selecionadas.clear();
    aviso([plural(ok, 'manifestação registrada', 'manifestações registradas'),
      processando.length ? `${processando.length} em processamento` : null,
      falhas.length ? plural(falhas.length, 'não registrada', 'não registradas') : null,
      incertas.length ? `${incertas.length} sem confirmação` : null].filter(Boolean).join('; ') + '.', 8000);
    const partes = [
      falhas.length ? `Não registradas:\n${falhas.join('\n')}` : null,
      incertas.length ? `Sem confirmação (confira a situação da nota antes de repetir):\n${incertas.join('\n')}` : null,
      processando.length ? `Em processamento (a situação aparece na lista em instantes):\n${processando.join('\n')}` : null,
    ].filter(Boolean);
    if (partes.length) alert(partes.join('\n\n'));
    reabrir();
  }

  const linha = (n) => {
    const nome = n.emitente.nome || 'Fornecedor';
    const cx = n.possiveis.length ? h('label', { class: 'marcar' }, h('input', { type: 'checkbox', 'aria-label': `Selecionar a NF-e de ${n.emitente.nome || 'fornecedor'} de ${moeda(n.valor)}`, checked: selecionadas.has(n.id),
      onchange: (e) => { if (e.target.checked) selecionadas.set(n.id, n); else selecionadas.delete(n.id); atualizarBarra(); } })) : null;
    // O prazo é o que mais importa: a linha vencida ou urgente também muda de fundo.
    const faixa = { vencido: 'linha-vencida', urgente: 'linha-vencida', atencao: 'linha-pendente' }[n.faixaPrazo] || '';
    return { classe: `linha-nfe ${n.cancelada ? 'linha-cancelada' : faixa}`.trim(), celulas: {
      marca: cx,
      cliente: [h('a', { class: 'abre', href: `#/nfe-recebidas/${n.id}` }, nome),
        h('span', { class: 'sob' }, [documentoFormatado(n.emitente.documento), n.numero ? `NF-e nº ${n.numero}` : null].filter(Boolean).join(' · '))],
      prazo: { conteudo: seloPrazo(n), ordem: n.diasRestantes ?? '' },
      data: { conteudo: dia(n.dataEmissao || n.dataAutorizacao), ordem: String(n.dataEmissao || n.dataAutorizacao || '') },
      sit: h('span', { class: 'marcas' }, seloNota(n), seloManifestacao(n)),
      valor: { conteudo: moeda(n.valor), ordem: Number(n.valor || 0) },
    } };
  };

  function mostrar() {
    contador.textContent = total > notas.length ? `Mostrando ${notas.length} de ${total} notas` : plural(total, 'nota', 'notas');
    mais.hidden = total <= notas.length;
    if (!notas.length) {
      corpo.replaceChildren(aplicado
        ? vazio({ icone: ICONES.busca, titulo: 'Nenhuma NF-e encontrada', texto: 'Confira o fornecedor, o CNPJ, o número ou a chave digitados.' })
        : vazio({ peca: 'nfe', titulo: situacao === 'pendentes' ? 'Nenhuma NF-e a manifestar' : 'Nenhuma NF-e neste filtro',
          texto: dados.totais?.todas ? 'Escolha outro filtro para ver as demais notas.'
            : !direta ? 'As notas aparecem depois da primeira consulta da ACBr à SEFAZ. Toque em "Atualizar" para ler o que já chegou.'
              : estado.semFilaNaSefaz ? 'A SEFAZ começou a separar as notas deste CNPJ na primeira consulta. As próximas chegam sozinhas.'
                : estado.ultimaSincronizacaoEm ? 'A SEFAZ não tem notas para este CNPJ nos últimos 90 dias.' : 'Toque em "Buscar na SEFAZ" para trazer as notas dos últimos 90 dias.' }));
      return;
    }
    // A ordem vem do servidor (prazo mais curto primeiro) e a lista chega aos poucos: ordenar pelo cabeçalho só quando
    // todas já estão na tela, para não parecer que a primeira da lista é a primeira de todas.
    const inteira = total <= notas.length;
    const t = tabela({ legenda: inteira ? 'NF-e recebidas' : 'NF-e recebidas, na ordem do servidor. A ordenação fica disponível com todas carregadas.', classe: 'densa tabela-nfe',
      colunas: [{ id: 'marca', rotulo: h('span', { class: 'visualmente-oculto' }, 'Selecionar') }, { id: 'cliente', rotulo: 'Fornecedor', ordenar: inteira },
        { id: 'prazo', rotulo: 'Prazo', ordenar: inteira }, { id: 'data', rotulo: 'Emissão', ordenar: inteira }, { id: 'sit', rotulo: 'Situação', ordenar: inteira }, { id: 'valor', rotulo: 'Valor', ordenar: inteira }],
      linhas: notas.map(linha) });
    corpo.replaceChildren(comOrdem(t));
  }
  mostrar();
  if (termo.trim()) await carregar(1);

  // Pendências (certificado vencido, por exemplo) param a busca na SEFAZ: aparecem na lista, e não só na ativação.
  const pendencias = estado.pendencias || [];
  const avisoPendencias = pendencias.length ? alerta('erro', [h('strong', {}, estado.ativa ? 'As notas novas podem não estar chegando:' : 'Antes de ligar a busca de novo:'),
    h('ul', {}, pendencias.map((p) => h('li', {}, p.texto)))],
  { acoes: pendencias.some((p) => p.id.startsWith('certificado')) ? h('a', { class: 'btn btn-pequeno', href: '#/perfil?secao=certificado' }, 'Abrir o certificado da empresa') : null }) : null;

  const avisoErro = estado.ultimoErro && !pendencias.some((p) => p.texto === estado.ultimoErro) ? alerta('erro', h('p', {}, h('strong', {}, 'Problema na última leitura: '), estado.ultimoErro,
    estado.ultimoErroEm ? h('span', { class: 'suave' }, ` (${dataHora(estado.ultimoErroEm)})`) : null)) : null;
  const urgentes = dados.totais?.urgentes || 0;
  const configuracao = h('details', { class: 'folha configuracao-busca' }, h('summary', {}, 'Configuração da busca'), telaAtivacao(estado, { reabrir }).at(-1),
    estado.ativa ? h('div', { class: 'folha-corpo folha-parte' }, h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
      if (!confirm('Desligar a busca de NF-e desta empresa? As notas já lidas continuam aqui.')) return;
      try { await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: false, ambiente: estado.ambiente, intervaloHoras: estado.intervaloHoras }); aviso('Busca de NF-e desligada.'); reabrir(); } catch (e) { aviso(e.message); }
    } }, 'Desligar a busca de NF-e')) : null);

  return {
    titulo: 'Notas tomadas', aba: 'tomadas',
    abertura: { tipo: 'lista', peca: 'nfe', acoes: direta ? (estado.ativa ? [buscarDireto] : []) : [maisAcoes(atualizar, estado.ativa ? buscarSefaz : null)] },
    node: h('div', {}, daTela,
      estado.ativa ? null : alerta('atencao', 'A busca de NF-e desta empresa está desligada: notas novas não chegam. As já lidas e os prazos continuam aqui. Para ligar de novo, abra "Configuração da busca".', { atributos: { role: 'status' } }),
      avisoPendencias,
      estado.ativa ? null : configuracao,
      avisoErro,
      // Busca ligada antes de a autorização existir: a pessoa fica sabendo sem a busca parar.
      direta || estado.aceiteAcbrEm ? null : alerta('atencao', 'O certificado A1 e a senha desta empresa são enviados à ACBr API e ficam guardados lá. Para registrar sua autorização, abra "Configuração da busca", no fim da tela, marque a caixa e salve.'),
      estado.certificadoDesatualizado && !pendencias.length && !estado.ultimoErro ? alerta('atencao', 'O certificado da empresa mudou: ele é enviado à ACBr na próxima atualização.') : null,
      estado.notasPorBuscar ? alerta('neutro', `Outro programa buscou as NF-e deste CNPJ antes do app. Faltam até ${plural(estado.notasPorBuscar, 'documento', 'documentos')}: o app traz alguns por hora, dentro do limite da SEFAZ, dos mais novos para os mais antigos.`) : null,
      urgentes ? alerta('atencao', h('p', {}, `${plural(urgentes, 'nota vence', 'notas vencem')} em até 5 dias. Sem manifestação conclusiva, a operação passa a valer como confirmada.`), { atributos: { role: 'alert' } }) : null,
      folha({ classe: 'folha-lista', atributos: { 'aria-label': 'NF-e recebidas' } },
        h('div', { class: 'ferramentas' }, trocaRecebidas('nfe'), filtros, buscaRecolhivel(busca), filtroPrazo),
        corpo,
        h('footer', { class: 'folha-rodape rodape-lista' }, contador, mais,
          h('span', {}, rodapeDaBusca(estado)))),
      h('p', { class: 'suave nota-da-lista' }, `Prazo: dias que faltam para a manifestação conclusiva, que vai até 90 dias da autorização da NF-e (${NORMA}, desde 01/06/2026). A Ciência vai até 10 dias e não encerra a pendência. Sem manifestação conclusiva no prazo, a operação passa a valer como confirmada.`),
      estado.ativa ? configuracao : null,
      barra),
  };
}

// ----------------------------------------------------------------- detalhe
export async function detalhe({ id }) {
  const { detalhe: d } = await api('GET', `/api/nfe/recebidas/${encodeURIComponent(id)}`);
  const n = d.nota;
  const daTela = h('span', { hidden: true }); // marca esta tela: ação que termina depois de a pessoa sair não recarrega outra
  const reabrir = () => recarregarTela(daTela);
  const linha = (rotulo, ...valor) => h('div', {}, h('dt', {}, rotulo), h('dd', {}, ...valor));

  const alertaPrazo = n.diasRestantes === null ? null : alerta(n.diasRestantes < 0 ? 'erro' : n.faixaPrazo === 'normal' ? 'neutro' : 'atencao',
    h('p', {}, n.diasRestantes < 0
      ? `O prazo de 90 dias da autorização para a manifestação conclusiva venceu há ${plural(-n.diasRestantes, 'dia', 'dias')}. Sem ela, a operação passa a valer como confirmada (${NORMA}).`
      : `${textoPrazo(n.diasRestantes)}${n.limiteConclusiva ? ` (até ${dia(n.limiteConclusiva)})` : ''} para a manifestação conclusiva: confirmação, desconhecimento ou operação não realizada. Sem ela, a operação passa a valer como confirmada (${NORMA}).`),
    { atributos: { role: n.diasRestantes < 0 || n.faixaPrazo !== 'normal' ? 'alert' : 'note' } });

  const direta = d.fonte === 'sefaz'; // pela ACBr, cada pedido consome créditos
  // Ações de manifestação possíveis.
  const erro = h('p', { class: 'erro-campo', role: 'alert', hidden: true });
  const justificativa = campo({ rotulo: 'Justificativa', area: true, ajuda: 'De 15 a 255 caracteres. Obrigatória em "Operação não Realizada"; opcional no "Desconhecimento".', atributos: { maxlength: 255, rows: 3 } });
  const precisaJust = n.possiveis.some((c) => TIPOS[c].justificativa !== 'nao');
  const acoes = n.possiveis.map((c) => {
    const t = TIPOS[c];
    const b = h('button', { class: `btn${c === '210200' ? ' btn-primario' : c === '210220' ? ' btn-perigo' : ''}`, type: 'button', onclick: async () => {
      const j = justificativa.entrada.value.trim();
      if (t.justificativa === 'obrigatoria' && j.length < 15) { justificativa.erro('Escreva a justificativa (de 15 a 255 caracteres).'); justificativa.entrada.focus(); return; }
      if (!confirm(`Registrar "${t.nome}"? ${t.efeito}${direta ? '' : CREDITO}`)) return;
      erro.hidden = true;
      for (const x of acoesEl.querySelectorAll('button')) x.disabled = true;
      try {
        const { manifestacao: m } = await api('POST', `/api/nfe/recebidas/${n.id}/manifestar`, { tipoEvento: c, ...(t.justificativa !== 'nao' && j ? { justificativa: j } : {}) });
        aviso(m.situacao === 'registrado' ? `${t.nome} registrada na SEFAZ.` : m.situacao === 'pendente' ? 'Enviada. A SEFAZ ainda está processando: a situação aparece aqui em instantes.' : `Situação: ${m.situacao}. ${m.motivoStatus || ''}`, 7000);
        reabrir();
      } catch (e) {
        if (e instanceof ErroApi && e.dados?.campos?.justificativa) justificativa.erro(e.dados.campos.justificativa);
        erro.textContent = e.message; erro.hidden = false;
        for (const x of acoesEl.querySelectorAll('button')) x.disabled = false;
      }
    } }, t.nome);
    return h('div', { class: 'acao-manifestacao' }, b, h('p', { class: 'suave' }, t.efeito));
  });
  const acoesEl = h('div', {}, ...acoes);
  const cienciaForaDoPrazo = n.possiveis.includes('210210') && !n.cienciaNoPrazo;

  const docs = d.documentos.filter((x) => x.tipoDocumento === 'nota');
  const eventos = d.documentos.filter((x) => x.tipoDocumento === 'evento');
  const completa = docs.find((x) => x.temPdf);
  const nomesEvento = { 110110: 'Carta de Correção', 110111: 'Cancelamento pelo emitente', 110112: 'Cancelamento por substituição', 210200: 'Confirmação da Operação',
    210210: 'Ciência da Operação', 210220: 'Desconhecimento da Operação', 210240: 'Operação não Realizada' };

  const buscarCompleta = !completa && !n.cancelada && d.buscaAtiva ? h('button', { class: 'btn btn-texto', type: 'button', onclick: async () => {
    if (!confirm(`Pedir à SEFAZ a NF-e completa desta chave?${direta ? '' : ' Consome créditos da ACBr.'} Normalmente ela chega sozinha na próxima busca depois da Ciência.`)) return;
    try { const { resultado: r } = await api('POST', '/api/nfe/recebidas/buscar-sefaz', { documentoId: n.id }); aviso(r.motivo || 'Consulta feita.', 6000); reabrir(); } catch (e) { aviso(e.message, 7000); }
  } }, 'Buscar a NF-e completa na SEFAZ') : null;

  const manifestar = n.possiveis.length ? folha({ titulo: 'Manifestação do destinatário' }, h('div', { class: 'folha-corpo' },
    h('p', { class: 'suave' }, 'A Ciência (até 10 dias da autorização) libera o XML completo, mas não encerra a pendência: registre a manifestação conclusiva em até 90 dias da autorização.'),
    cienciaForaDoPrazo ? alerta('atencao', `O prazo da Ciência (10 dias da autorização) terminou${d.limiteCiencia ? ` em ${dia(d.limiteCiencia)}` : ''}: a SEFAZ pode recusá-la${direta ? '' : ', e o envio consome crédito'}. A manifestação conclusiva continua possível${n.diasRestantes >= 0 ? ` até ${dia(n.limiteConclusiva)}` : ''}.`) : null,
    precisaJust ? justificativa : null, acoesEl, erro)) : null;
  const arquivos = folha({ titulo: 'Arquivos' }, h('div', { class: 'folha-corpo acoes-registro' },
    completa ? h('button', { class: 'btn', type: 'button', onclick: () => baixar(`/api/nfe/documentos/${completa.id}/pdf`, 'DANFE.pdf', { abrir: true }).catch((e) => aviso(e.message)) }, icone(ICONES.documento), 'Ver DANFE') : null,
    h('button', { class: 'btn', type: 'button', onclick: () => baixar(`/api/nfe/documentos/${(completa || docs[0]).id}/xml`, 'NFe.xml').catch((e) => aviso(e.message)) }, icone(ICONES.baixar), completa ? 'Baixar XML' : 'Baixar XML (resumo)'),
    completa ? null : h('p', { class: 'suave' }, 'Por enquanto só o resumo da nota chegou. O XML completo e o DANFE ficam disponíveis depois da Ciência ou da Confirmação.'),
    buscarCompleta));
  const historico = eventos.length || d.manifestacoes.length ? h('details', { class: 'folha', open: d.manifestacoes.some((m) => m.situacao !== 'registrado') },
    h('summary', {}, 'Eventos e manifestações'),
    h('ul', { class: 'lista-simples folha-corpo' },
      d.manifestacoes.map((m) => h('li', { class: 'suave' }, `${dataHora(m.dataRegistro || m.criadoEm)} · ${m.nome}${m.automatica ? ' (automática ou fora do app)' : ''}: ${m.situacao}${m.numeroProtocolo ? ` · protocolo ${m.numeroProtocolo}` : ''}${m.motivoStatus && m.situacao !== 'registrado' ? ` · ${m.motivoStatus}` : ''}`)),
      eventos.filter((e) => !String(e.tipoEvento).startsWith('2102')).map((e) => h('li', { class: 'suave' }, `${dataHora(e.dataEvento || e.dataAutorizacao)} · ${nomesEvento[e.tipoEvento] || `Evento ${e.tipoEvento}`}`)))) : null;

  return {
    titulo: n.numero ? `NF-e nº ${n.numero}` : 'NF-e recebida', aba: 'tomadas', voltar: true,
    node: h('div', {}, daTela,
      n.terceiro ? alerta('neutro', 'O destinatário desta NF-e é outro CNPJ ou CPF. A SEFAZ também entrega a nota à transportadora e a quem o emitente autorizou a baixar o XML (por exemplo, o escritório de contabilidade). Para esta empresa não há prazo nem manifestação a fazer.') : null,
      n.cancelada && !n.terceiro ? alerta('erro', 'O emitente cancelou esta nota. Não há manifestação a fazer. Se ela já foi lançada, estorne o lançamento.') : null,
      alertaPrazo,
      h('div', { class: 'colunas' },
        h('div', { class: 'coluna' },
          folha({ classe: 'folha-registro', atributos: { 'aria-label': 'Dados da NF-e' } },
            h('div', { class: 'marcas registro-selos' }, seloNota(n), seloManifestacao(n), seloPrazo(n), d.ambiente === 'homologacao' ? h('span', { class: 'marcador' }, 'Homologação') : null),
            h('div', { class: 'registro-topo' },
              h('dl', { class: 'registro-quem' }, linha('Fornecedor (emitente)', n.emitente.nome || '—', h('br'), h('span', { class: 'suave' }, [documentoFormatado(n.emitente.documento), n.emitente.ie ? `IE ${n.emitente.ie}` : null].filter(Boolean).join(' · ')))),
              h('dl', { class: 'registro-valor' }, linha('Valor total', h('span', { class: `valor-grande${n.cancelada ? ' riscado' : ''}` }, moeda(n.valor))))),
            h('dl', { class: 'registro' },
              linha('Emissão', dataHora(n.dataEmissao)),
              linha('Autorização', dataHora(n.dataAutorizacao)),
              d.numeroProtocolo ? linha('Protocolo', d.numeroProtocolo) : null,
              h('div', { class: 'largo' }, h('dt', {}, 'Chave de acesso'), h('dd', {}, h('span', { class: 'chave' }, chaveFormatada(n.chaveAcesso)),
                h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: (e) => copiarTexto(n.chaveAcesso, e.currentTarget) }, icone(ICONES.copiar), 'Copiar chave'))))),
          manifestar),
        h('div', { class: 'coluna coluna-apoio' }, arquivos, historico)),
      h('a', { class: 'btn btn-texto', href: '#/nfe-recebidas' }, 'Voltar às NF-e recebidas')),
  };
}
