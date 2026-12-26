// Notas emitidas direto na SEFAZ: NFC-e (venda ao consumidor), CT-e (frete) e NFCom (internet e telefonia). Aqui está o que é
// igual nas três: lista, configuração, revisão, resultado, cancelamento e produtos. O formulário de cada uma vem dos arquivos
// sefaz-nfce.js, sefaz-cte.js e sefaz-nfcom.js.
import { h, campo, moeda, dataHora, chaveFormatada, aviso, avisoErro, limparAvisoErro, icone, ICONES, plural, vazio, copiarTexto, recarregarTela, folha, tabela, alerta, buscaComSugestoes, situacaoSelo, lugarDoCarimbo, seloSituacao, lerValor } from '../ui.js';
import { api, ErroApi, cabecalhosIdentidade } from '../api.js';
import { buscarMunicipio, municipioPorCodigo } from '../store.js';
import { ir, estado } from '../app.js';
import { buscaRecolhivel, filtrosDaLista, ordemMantida, maisAcoes } from './historico.js';
import nfce from './sefaz-nfce.js';
import cte from './sefaz-cte.js';
import nfcom from './sefaz-nfcom.js';
import nfe from './sefaz-nfe.js';

const MODELOS = { 55: nfe, 65: nfce, 57: cte, 62: nfcom };
const TITULO = 'NF-e e outras notas';
const FILTROS = [['', 'Todas'], ['emitida', 'Emitidas'], ['rascunho', 'Rascunhos'], ['pendente', 'Sem resposta'], ['rejeitada', 'Recusadas'], ['cancelada', 'Canceladas']];
// O CT-e é masculino; a NFC-e e a NFCom, femininas.
const art = (v, a = 'a') => (v.artigo === 'o' ? { a: 'o', A: 'O', Nova: 'Novo', Nenhuma: 'Nenhum', da: 'do', desta: 'deste', esta: 'este', ligada: 'ligado', desligada: 'desligado', outra: 'outro' }[a] : a);
const AMBIENTES = [['homologacao', 'Homologação (testes, sem valor fiscal)'], ['producao', 'Produção (notas reais)']];

// ----------------------------------------------------------------- peças comuns
// Endereço com cidade da lista e preenchimento pelo CEP. ler() devolve o objeto; erros(mapa, prefixo) mostra cada um no campo.
export async function camposEndereco(e = {}) {
  let municipioIbge = e.municipioIbge || '';
  const mun = municipioIbge ? await municipioPorCodigo(municipioIbge) : null;
  const cep = campo({ rotulo: 'CEP', valor: e.cep ? e.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2') : '', atributos: { inputmode: 'numeric', maxlength: 9, autocomplete: 'off' } });
  const numero = campo({ rotulo: 'Número', valor: e.numero === 'S/N' ? '' : e.numero || '', atributos: { maxlength: 60 } });
  const logradouro = campo({ rotulo: 'Rua', valor: e.logradouro || '', atributos: { maxlength: 60 } });
  const complemento = campo({ rotulo: 'Complemento', valor: e.complemento || '', atributos: { maxlength: 60 } });
  const bairro = campo({ rotulo: 'Bairro', valor: e.bairro || '', atributos: { maxlength: 60 } });
  const municipio = buscaComSugestoes({ rotulo: 'Cidade', placeholder: 'Digite e escolha na lista', valorInicial: mun ? `${mun.nome} - ${mun.uf}` : '', buscar: buscarMunicipio, formatar: (m) => `${m.nome} - ${m.uf}`,
    aoEscolher: (m, c) => { municipioIbge = m.ibge; c.entrada.value = `${m.nome} - ${m.uf}`; } });
  municipio.entrada.addEventListener('input', () => { municipioIbge = ''; });
  let pedido = 0;
  cep.entrada.addEventListener('input', async () => {
    const c = cep.entrada.value.replace(/\D/g, ''); const meu = ++pedido;
    if (c.length !== 8) return;
    try {
      const { endereco: x } = await api('GET', `/api/cep/${c}`);
      if (meu !== pedido) return;
      if (x.logradouro && !logradouro.entrada.value.trim()) logradouro.entrada.value = x.logradouro;
      if (x.bairro && !bairro.entrada.value.trim()) bairro.entrada.value = x.bairro;
      const m = x.municipioIbge ? await municipioPorCodigo(x.municipioIbge) : null;
      if (m) { municipioIbge = m.ibge; municipio.entrada.value = `${m.nome} - ${m.uf}`; municipio.erro(''); }
    } catch { /* sem a consulta, a pessoa preenche */ }
  });
  const campos = { cep, numero, logradouro, complemento, bairro, municipioIbge: municipio };
  return { nos: [h('div', { class: 'linha' }, cep, numero), logradouro, complemento, bairro, municipio], campos,
    ler: () => ({ cep: cep.entrada.value.replace(/\D/g, ''), numero: numero.entrada.value.trim(), logradouro: logradouro.entrada.value.trim(), complemento: complemento.entrada.value.trim(), bairro: bairro.entrada.value.trim(), municipioIbge }) };
}
export const comPrefixo = (prefixo, campos) => Object.fromEntries(Object.entries(campos).map(([k, c]) => [`${prefixo}.${k}`, c]));
// Valor digitado ("1.234,56") para o servidor ("1234.56"); o que não dá para entender volta como foi digitado, e o servidor aponta.
export const decimalDigitado = (v) => { const t = String(v ?? '').trim(); if (!t) return ''; const n = lerValor(t); return n === null || Number.isNaN(n) ? t : String(n); };
export const paraDigitar = (v, casas = 2) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? v ?? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: 10 }));

// Erros do servidor ([{ campo, mensagem }]): cada um no seu campo; o que não tem campo na tela fica na lista de cima.
export function distribuirErros(erros, campos, lista) {
  const soltos = []; let primeiro = null;
  for (const c of Object.values(campos)) c?.erro?.('');
  for (const e of erros || []) {
    const c = e.campo ? campos[e.campo] : null;
    if (c?.erro) { c.erro(e.mensagem); primeiro ??= c.entrada; } else soltos.push(e.mensagem);
  }
  lista.replaceChildren(...(soltos.length ? [h('ul', {}, soltos.map((t) => h('li', {}, t)))] : []));
  lista.hidden = !soltos.length;
  for (let d = primeiro?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  if (primeiro) primeiro.focus(); else if (soltos.length) { lista.tabIndex = -1; lista.focus(); }
}

const situacaoDaNota = (d) => ({ ...d, homologacao: d.ambiente === 'homologacao' });
const seloTeste = (d) => (d.ambiente === 'homologacao' ? h('span', { class: 'marcador' }, 'Teste, sem valor fiscal') : null);
async function abrirArquivo(url, nomePadrao, { abrir = false } = {}) {
  const aba = abrir ? window.open('', '_blank') : null;
  if (aba) aba.opener = null;
  try {
    const r = await fetch(url, { credentials: 'same-origin', headers: cabecalhosIdentidade() });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.erro || 'Não foi possível obter o arquivo agora.');
    const nome = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || nomePadrao;
    const link = URL.createObjectURL(await r.blob());
    if (aba) aba.location.href = link; else { const a = h('a', { href: link, download: nome }); document.body.append(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(link), 60_000);
  } catch (e) { aba?.close(); aviso(e.message, 7000); }
}

// ----------------------------------------------------------------- lista
function apresentacao(config) {
  return h('div', {},
    h('p', { class: 'mesa-texto' }, 'Ligue só o que a empresa usa. A emissão vai direto do app para a SEFAZ, com o certificado A1 da própria empresa, sem custo por nota.'),
    config.pendencias.length ? alerta('atencao', [h('strong', {}, 'Antes de ligar:'), h('ul', {}, config.pendencias.map((p) => h('li', {}, p.texto)))],
      { acoes: config.pendencias.some((p) => p.id.startsWith('certificado')) ? h('a', { class: 'btn btn-pequeno', href: '#/perfil?secao=certificado' }, 'Abrir o certificado da empresa') : null }) : null,
    config.modelos.map((m) => folha({ titulo: `${m.nome}: ${MODELOS[m.modelo].paraQue}` }, h('div', { class: 'folha-corpo' },
      h('p', {}, MODELOS[m.modelo].explicacao), h('p', { class: 'suave' }, MODELOS[m.modelo].precisa),
      h('a', { class: 'btn', href: `#/sefaz/configurar/${m.modelo}` }, `Ligar ${art(MODELOS[m.modelo])} ${m.nome}`)))));
}

export async function lista(_, query) {
  const config = await api('GET', '/api/dfe/configuracao');
  const ligados = config.modelos.filter((m) => m.configurada);
  if (!ligados.length) return { titulo: TITULO, aba: 'sefaz', voltar: true, node: apresentacao(config) };
  const atual = ligados.find((m) => m.modelo === query.modelo) || ligados.find((m) => m.ativa) || ligados[0];
  const vista = MODELOS[atual.modelo];
  const situacao = FILTROS.some(([v]) => v === query.situacao) ? query.situacao : '';
  const mes = /^\d{4}-\d{2}$/.test(query.mes || '') ? query.mes : '';
  let termo = ''; let pagina = 1; let docs = []; let total = 0; let pedido = 0; let espera;
  const rota = (m = {}) => { const p = new URLSearchParams({ modelo: atual.modelo, situacao, mes, ...m }); for (const [k, v] of [...p]) if (!v) p.delete(k); return `/sefaz?${p}`; };
  const contador = h('p', { role: 'status' });
  const corpo = h('div', {});
  const comOrdem = ordemMantida();
  const mais = h('button', { class: 'btn btn-pequeno', type: 'button', hidden: true, onclick: () => carregar(pagina + 1) }, 'Carregar mais');
  const linha = (d) => ({ href: `#/sefaz/nota/${d.id}`, classe: `linha-nota linha-${d.situacao}`, celulas: {
    cliente: d.destinatario?.nome || vista.semDestinatario || 'Sem destinatário', num: d.numero ? `${d.serie}/${d.numero}` : null,
    data: { conteudo: dataHora(d.emitidoEm || d.criadoEm), ordem: d.emitidoEm || d.criadoEm }, sit: h('span', { class: 'marcas' }, situacaoSelo(situacaoDaNota(d)), seloTeste(d)),
    valor: { conteudo: moeda(d.valor), ordem: Number(d.valor || 0) } } });
  const mostrar = (r) => {
    contador.textContent = total ? `${total > docs.length ? `Mostrando ${docs.length} de ${total}` : plural(total, 'nota', 'notas')} · emitidas: ${moeda(r.totalEmitido)}` : '';
    mais.hidden = total <= docs.length;
    corpo.replaceChildren(docs.length ? comOrdem(tabela({ legenda: vista.nomeLista, classe: 'densa', linhas: docs.map(linha),
      colunas: [{ id: 'cliente', rotulo: vista.rotuloDestinatario, ordenar: true }, { id: 'num', rotulo: 'Série/nº', ordenar: true }, { id: 'data', rotulo: 'Data', ordenar: true }, { id: 'sit', rotulo: 'Situação', ordenar: true }, { id: 'valor', rotulo: 'Valor', ordenar: true }] }))
      : vazio(termo || situacao || mes ? { icone: ICONES.busca, titulo: 'Nada neste filtro', texto: 'Troque a situação, o mês ou a busca.' }
        : { peca: 'notas', titulo: `${art(vista, 'Nenhuma')} ${atual.nome} ainda`, texto: atual.ambiente === 'homologacao' ? 'Comece com uma nota de teste: ela vai para a SEFAZ de homologação e não tem valor fiscal.' : 'A primeira nota aparece aqui.',
          acoes: atual.ativa ? [h('a', { class: 'btn btn-primario', href: `#/sefaz/nova/${atual.modelo}` }, icone(ICONES.mais), `${art(vista, 'Nova')} ${atual.nome}`)] : [] }));
  };
  async function carregar(qual) {
    const meu = ++pedido;
    const r = await api('POST', '/api/dfe/pesquisar', { modelo: atual.modelo, situacao, mes, q: termo.trim(), pagina: qual });
    if (meu !== pedido) return;
    docs = qual === 1 ? r.documentos : [...docs, ...r.documentos]; total = r.total; pagina = qual; mostrar(r);
  }
  const busca = campo({ rotulo: 'Pesquisar', rotuloOculto: true, atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar nome, documento ou número' },
    oninput: (e) => { termo = e.target.value; clearTimeout(espera); espera = setTimeout(() => carregar(1).catch((x) => aviso(x.message)), 300); } });
  busca.classList.add('busca-icone');
  const filtroMes = campo({ rotulo: 'Mês', rotuloOculto: true, tipo: 'month', valor: mes, atributos: { dataset: { foco: 'mes' }, 'aria-label': 'Mês' }, onchange: (e) => ir(rota({ mes: e.target.value }), { substituir: true }) });
  await carregar(1);
  const troca = config.modelos.length > 1 ? h('div', { class: 'troca-recebidas', role: 'group', 'aria-label': 'Tipo de nota' },
    config.modelos.map((m) => h('a', { href: m.configurada ? `#/sefaz?modelo=${m.modelo}` : `#/sefaz/configurar/${m.modelo}`, 'aria-current': m.modelo === atual.modelo ? 'page' : null }, m.nome))) : null;
  return {
    titulo: TITULO, aba: 'sefaz',
    abertura: { tipo: 'lista', peca: 'notas', acoes: [atual.ativa ? h('a', { class: 'btn btn-primario', href: `#/sefaz/nova/${atual.modelo}` }, icone(ICONES.mais), `${art(vista, 'Nova')} ${atual.nome}`) : null,
      maisAcoes(vista.produtos ? h('a', { class: 'btn', href: `#/sefaz/produtos/${atual.modelo}` }, vista.produtos) : null, h('a', { class: 'btn', href: `#/sefaz/configurar/${atual.modelo}` }, 'Configuração'))].filter(Boolean) },
    node: h('div', {},
      atual.ativa ? null : alerta('atencao', `A emissão de ${atual.nome} está desligada nesta empresa. As notas já emitidas continuam aqui.`, { acoes: h('a', { class: 'btn btn-pequeno', href: `#/sefaz/configurar/${atual.modelo}` }, 'Ligar de novo') }),
      atual.ativa && atual.ambiente === 'homologacao' ? alerta('neutro', `${atual.nome} em ambiente de testes: nada aqui tem valor fiscal. Quando as notas de teste saírem certas, troque para produção na configuração.`) : null,
      folha({ classe: 'folha-lista', atributos: { 'aria-label': vista.nomeLista } },
        h('div', { class: 'ferramentas' }, troca, filtrosDaLista({ rotulo: 'Filtrar por situação', atual: situacao, aoEscolher: (v) => ir(rota({ situacao: v }), { substituir: true }), itens: FILTROS }), buscaRecolhivel(busca), filtroMes),
        corpo, h('footer', { class: 'folha-rodape rodape-lista' }, contador, mais))),
  };
}

// ----------------------------------------------------------------- configuração
export async function configurar({ modelo }) {
  const vista = MODELOS[modelo];
  const config = await api('GET', '/api/dfe/configuracao');
  const m = config.modelos.find((x) => x.modelo === modelo);
  if (!vista || !m) throw new ErroApi(404, 'Este tipo de nota não existe.');
  const e = config.emitente || (await api('GET', '/api/dfe/emitente-sugerido')).emitente;
  const nome = campo({ rotulo: 'Razão social', valor: e.nome, atributos: { maxlength: 60 } });
  const fantasia = campo({ rotulo: 'Nome fantasia', valor: e.fantasia, atributos: { maxlength: 60 } });
  const ie = campo({ rotulo: 'Inscrição estadual', ajuda: 'Só números. A empresa precisa estar inscrita e credenciada na SEFAZ do estado.', valor: e.ie, atributos: { maxlength: 14, autocomplete: 'off' } });
  const crt = campo({ rotulo: 'Regime tributário', valor: e.crt, opcoes: Object.entries(config.regimes) });
  const fone = campo({ rotulo: 'Telefone', valor: e.fone, tipo: 'tel', atributos: { maxlength: 15 } });
  const im = campo({ rotulo: 'Inscrição municipal', ajuda: 'Opcional.', valor: e.im, atributos: { maxlength: 15 } });
  const end = await camposEndereco(e.endereco);
  const ambiente = campo({ rotulo: 'Ambiente', ajuda: 'Comece pelos testes. As notas de teste vão para a SEFAZ e voltam autorizadas, mas não valem.', valor: m.ambiente, opcoes: AMBIENTES });
  const serie = campo({ rotulo: 'Série', valor: String(m.serie), atributos: { inputmode: 'numeric', maxlength: 3 } });
  const proximo = campo({ rotulo: 'Próximo número', ajuda: 'Se a empresa já emitia por outro sistema nesta série, informe o número seguinte ao da última nota.', valor: String(m.proximoNumero), atributos: { inputmode: 'numeric', maxlength: 9 } });
  let mexeuNoNumero = false;
  proximo.entrada.addEventListener('input', () => { mexeuNoNumero = true; });
  // O próximo número é de cada ambiente e série: trocou, o que está na tela deixa de valer.
  for (const c of [ambiente, serie]) c.entrada.addEventListener('change', () => { if (!mexeuNoNumero) proximo.entrada.value = ''; });
  const proprio = await vista.configuracao(m.dados, { emitente: e, uf: config.uf });
  const soltos = h('div', { class: 'cartao cartao-erro', role: 'alert', hidden: true });
  const campos = { 'emitente.nome': nome, 'emitente.fantasia': fantasia, 'emitente.ie': ie, 'emitente.crt': crt, 'emitente.fone': fone, 'emitente.im': im, ...comPrefixo('emitente.endereco', end.campos), ambiente, serie, proximoNumero: proximo, ...proprio.campos };
  const botao = h('button', { class: 'btn btn-primario', type: 'submit', disabled: config.pendencias.length > 0 }, m.ativa ? 'Salvar' : `Ligar ${art(vista)} ${m.nome}`);
  const enviar = async (ativa) => {
    await api('PUT', `/api/dfe/configuracao/${modelo}`, ativa ? { ativa: true, ambiente: ambiente.entrada.value, serie: Number(serie.entrada.value || 0), ...(mexeuNoNumero && proximo.entrada.value ? { proximoNumero: Number(proximo.entrada.value) } : {}), dados: proprio.ler(),
      emitente: { ...e, nome: nome.entrada.value, fantasia: fantasia.entrada.value, ie: ie.entrada.value, crt: crt.entrada.value, fone: fone.entrada.value, im: im.entrada.value, endereco: end.ler() } } : { ativa: false });
  };
  const form = h('form', { novalidate: true, onsubmit: async (ev) => {
    ev.preventDefault();
    if (ambiente.entrada.value === 'producao' && m.ambiente !== 'producao' && !confirm(`Passar ${art(vista)} ${m.nome} para produção? A partir de agora as notas emitidas aqui têm valor fiscal.`)) return;
    botao.disabled = true;
    try { await enviar(true); aviso(`${m.nome} ${art(vista, 'ligada')} nesta empresa.`); ir(`/sefaz?modelo=${modelo}`); } catch (err) {
      if (err instanceof ErroApi && err.dados?.erros) distribuirErros(err.dados.erros, campos, soltos); else { soltos.replaceChildren(err.message); soltos.hidden = false; }
    } finally { botao.disabled = config.pendencias.length > 0; }
  } },
  folha({ titulo: 'Dados da empresa para a SEFAZ', quieto: 'Valem para todas as notas desta área' }, h('div', { class: 'folha-corpo' }, nome, fantasia, h('div', { class: 'linha' }, ie, crt), h('div', { class: 'linha' }, fone, im), ...end.nos)),
  proprio.nos?.length ? folha({ titulo: `O que é próprio ${art(vista, 'da')} ${m.nome}` }, h('div', { class: 'folha-corpo' }, proprio.nos)) : null,
  folha({ titulo: 'Ambiente e numeração' }, h('div', { class: 'folha-corpo' }, ambiente, h('div', { class: 'linha' }, serie, proximo))),
  soltos, botao,
  m.ativa ? h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
    if (!confirm(`Desligar ${art(vista)} ${m.nome} desta empresa? As notas já emitidas continuam aqui.`)) return;
    try { await enviar(false); aviso(`${m.nome} ${art(vista, 'desligada')}.`); ir('/sefaz'); } catch (err) { aviso(err.message, 7000); }
  } }, `Desligar ${art(vista)} ${m.nome}`) : null);
  return { titulo: `Configurar ${m.nome}`, aba: 'sefaz', voltar: true, node: h('div', {},
    config.pendencias.length ? alerta('atencao', [h('strong', {}, 'Antes de ligar:'), h('ul', {}, config.pendencias.map((p) => h('li', {}, p.texto)))],
      { acoes: config.pendencias.some((p) => p.id.startsWith('certificado')) ? h('a', { class: 'btn btn-pequeno', href: '#/perfil?secao=certificado' }, 'Abrir o certificado da empresa') : null }) : null, form) };
}

// ----------------------------------------------------------------- nova nota e edição
export async function nova({ modelo }) {
  const vista = MODELOS[modelo];
  if (!vista) throw new ErroApi(404, 'Este tipo de nota não existe.');
  const { documento } = await api('POST', '/api/dfe/documentos', { modelo, rascunho: vista.novo() });
  ir(`/sefaz/nota/${documento.id}`, { substituir: true });
  return { titulo: `${art(vista, 'Nova')} ${vista.nome}`, aba: 'sefaz', voltar: true, node: h('div', {}) };
}

const listaErros = (d) => (d.erros?.length ? alerta('erro', [h('strong', {}, d.situacao === 'pendente' ? 'Última resposta da SEFAZ:' : 'A SEFAZ recusou esta nota:'),
  h('ul', {}, d.erros.map((e) => h('li', {}, e.mensagem, /^\d+$/.test(e.codigo) ? ` (código ${e.codigo})` : '', e.ajuda ? h('span', { class: 'nota-sub' }, e.ajuda) : null)))]) : null);

async function editar(d) {
  const vista = MODELOS[d.modelo];
  const config = await api('GET', '/api/dfe/configuracao');
  const produtos = vista.produtos ? (await api('GET', `/api/dfe/produtos/${d.modelo}`)).produtos : [];
  const m = config.modelos.find((x) => x.modelo === d.modelo);
  let versao = d.versao; let relogio = null; let salvando = null; let mudou = false;
  const situacao = h('p', { class: 'suave', role: 'status' }, 'Salvo na sua conta');
  const soltos = h('div', { class: 'cartao cartao-erro', role: 'alert', hidden: true });
  const f = await vista.formulario(d.rascunho, { config: m.dados, emitente: config.emitente, produtos, aoMudar: () => { mudou = true; situacao.textContent = 'Alterações ainda não salvas'; clearTimeout(relogio); relogio = setTimeout(() => salvar().catch(() => {}), 1200); } });
  async function salvar() {
    clearTimeout(relogio);
    if (salvando) await salvando.catch(() => {});
    if (!mudou) return;
    mudou = false;
    salvando = api('PUT', `/api/dfe/documentos/${d.id}`, { rascunho: f.ler(), versao }).then(({ documento }) => { versao = documento.versao; situacao.textContent = 'Salvo na sua conta'; },
      (e) => { mudou = true; situacao.textContent = `Não salvo: ${e.message}`; throw e; });
    return salvando;
  }
  const revisar = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
    revisar.disabled = true; limparAvisoErro();
    try {
      await salvar();
      const r = await api('GET', `/api/dfe/documentos/${d.id}/revisao`);
      if (r.erros.length) distribuirErros(r.erros, f.campos(), soltos); else ir(`/sefaz/nota/${d.id}/revisao`);
    } catch (e) { avisoErro(e.message); } finally { revisar.disabled = false; }
  } }, 'Revisar nota');
  const excluir = d.situacao === 'rascunho' && !d.numero ? h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
    if (!confirm('Excluir este rascunho?')) return;
    try { clearTimeout(relogio); mudou = false; await api('DELETE', `/api/dfe/documentos/${d.id}`); ir(`/sefaz?modelo=${d.modelo}`, { substituir: true }); } catch (e) { aviso(e.message, 7000); }
  } }, 'Excluir rascunho') : null;
  // O erro de um campo some assim que a pessoa mexe nele.
  const limpar = (e) => { for (const c of new Set(Object.values(f.campos()))) if (c?.contains?.(e.target)) c.erro?.(''); };
  for (const tipo of ['input', 'change']) f.node.addEventListener(tipo, limpar);
  return { titulo: d.numero ? `${vista.nome} nº ${d.numero}` : `${art(vista, 'Nova')} ${vista.nome}`, aba: 'sefaz', voltar: true, tarefa: true, node: h('div', { class: 'formulario-sefaz' },
    d.situacao === 'rejeitada' ? listaErros(d) : null, (d.numero ? d.ambiente : m.ambiente) === 'homologacao' ? alerta('neutro', 'Ambiente de testes: esta nota não terá valor fiscal.') : null,
    f.node, soltos, situacao, h('div', { class: 'acoes-registro' }, revisar, excluir)) };
}

export async function nota({ id }) {
  const { documento: d } = await api('GET', `/api/dfe/documentos/${encodeURIComponent(id)}`);
  return ['rascunho', 'rejeitada'].includes(d.situacao) ? editar(d) : detalhe(d);
}

// ----------------------------------------------------------------- revisão
export async function revisao({ id }) {
  const r = await api('GET', `/api/dfe/documentos/${encodeURIComponent(id)}/revisao`);
  const d = r.documento; const vista = MODELOS[d.modelo];
  if (!['rascunho', 'rejeitada'].includes(d.situacao)) { ir(`/sefaz/nota/${id}`, { substituir: true }); return { titulo: 'Revisão', node: h('div', {}) }; }
  const teste = r.ambiente === 'homologacao';
  const certeza = h('input', { type: 'checkbox', id: 'dfe-conferi' });
  const erro = h('div', { class: 'cartao cartao-erro', role: 'alert', hidden: true });
  const impedido = r.erros.length > 0 || r.pendencias.length > 0;
  const emitir = h('button', { class: 'btn btn-primario', type: 'button', disabled: impedido, onclick: async () => {
    if (!certeza.checked) { aviso('Marque que você conferiu os dados.'); certeza.focus(); return; }
    emitir.disabled = true; emitir.textContent = 'Enviando à SEFAZ… Não feche o app.'; erro.hidden = true; estado.emitindo = true;
    try { await api('POST', `/api/dfe/documentos/${id}/emitir`, { confirmado: true }); ir(`/sefaz/nota/${id}`, { substituir: true }); } catch (e) {
      // Sem resposta do servidor: a nota pode ter saído. A tela dela diz a situação verdadeira.
      if (e.status === 0 || e.status >= 500) { aviso('A resposta não chegou. Veja a situação da nota antes de tentar de novo.', 8000); ir(`/sefaz/nota/${id}`, { substituir: true }); return; }
      erro.replaceChildren(h('strong', {}, e.message), e.dados?.erros?.length ? h('ul', {}, e.dados.erros.map((x) => h('li', {}, x.mensagem))) : ''); erro.hidden = false;
      emitir.disabled = false; emitir.textContent = rotulo;
    } finally { estado.emitindo = false; }
  } });
  const rotulo = teste ? 'Enviar nota de teste' : 'Emitir nota';
  emitir.textContent = rotulo;
  return { titulo: `Revisar ${vista.nome}`, aba: 'sefaz', voltar: true, tarefa: true, node: h('div', {},
    r.pendencias.length ? alerta('erro', h('ul', {}, r.pendencias.map((p) => h('li', {}, p.texto)))) : null,
    r.erros.length ? alerta('erro', [h('strong', {}, 'Falta corrigir:'), h('ul', {}, r.erros.map((e) => h('li', {}, e.mensagem)))], { acoes: h('a', { class: 'btn btn-pequeno', href: `#/sefaz/nota/${id}` }, 'Voltar e corrigir') }) : null,
    r.avisos.map((t) => alerta('atencao', t)),
    folha({ titulo: vista.nomeLongo, quieto: `Série ${r.serie}, nº ${r.proximoNumero}${teste ? ' · teste, sem valor fiscal' : ''}` }, h('div', { class: 'folha-corpo' }, h('div', { class: 'resumo-sefaz' }, vista.resumo(d.rascunho)),
      h('p', { class: 'nota-valor-sefaz' }, h('span', { class: 'suave' }, vista.rotuloValor), h('strong', { class: 'valor-grande' }, moeda(d.valor))))),
    r.calculado?.length ? folha({ titulo: 'Calculado pelo app', quieto: 'Confira com o contador na primeira nota' }, h('dl', { class: 'registro folha-corpo' }, r.calculado.map(([rotulo, valor]) => h('div', {}, h('dt', {}, rotulo), h('dd', {}, valor))))) : null,
    impedido ? null : h('label', { class: 'caixa', for: 'dfe-conferi' }, certeza, h('span', {}, teste ? 'Conferi os dados. Quero enviar esta nota de teste à SEFAZ.' : 'Conferi os dados. Quero emitir esta nota, com valor fiscal.')),
    erro, h('div', { class: 'acoes-registro' }, impedido ? null : emitir, h('a', { class: 'btn btn-texto', href: `#/sefaz/nota/${id}` }, 'Voltar e corrigir'))) };
}

// ----------------------------------------------------------------- resultado e registro
function detalhe(d) {
  const vista = MODELOS[d.modelo];
  const daTela = h('span', { hidden: true });
  const reabrir = () => recarregarTela(daTela);
  const par = (r, ...v) => h('div', {}, h('dt', {}, r), h('dd', {}, ...v));
  const teste = d.ambiente === 'homologacao';
  const pendente = ['enviando', 'pendente'].includes(d.situacao);
  const verificar = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
    verificar.disabled = true; verificar.textContent = 'Consultando a SEFAZ…';
    try { const { documento: n } = await api('POST', `/api/dfe/documentos/${d.id}/verificar`, {}); aviso(n.situacao === 'emitida' ? 'A SEFAZ confirmou: nota emitida.' : n.situacao === 'rejeitada' ? 'Veja o que a SEFAZ respondeu.' : 'A SEFAZ ainda não confirmou. O app continua conferindo sozinho.', 7000); reabrir(); } catch (e) { aviso(e.message, 7000); verificar.disabled = false; verificar.textContent = 'Verificar situação'; }
  } }, 'Verificar situação');
  const clonar = h('button', { class: 'btn', type: 'button', onclick: async () => {
    try { const { documento: n } = await api('POST', `/api/dfe/documentos/${d.id}/clonar`, {}); aviso('Rascunho criado com os mesmos dados. Confira valores, datas e tributação antes de emitir.', 7000); ir(`/sefaz/nota/${n.id}`); } catch (e) { aviso(e.message, 7000); }
  } }, icone(ICONES.clonar), 'Fazer outra igual');
  // Cancelamento
  const c = d.cancelamento;
  const motivo = campo({ rotulo: 'Motivo do cancelamento', area: true, ajuda: 'De 15 a 255 caracteres. Vai para a SEFAZ.', valor: c?.situacao === 'incerto' ? c.justificativa : '', atributos: { maxlength: 255, rows: 3 } });
  const certeza = h('input', { type: 'checkbox', id: 'dfe-cancelar' });
  const botaoCancelar = h('button', { class: 'btn btn-perigo', type: 'submit' }, `Cancelar ${art(vista, 'esta')} ${vista.nome}`);
  const formCancelar = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (motivo.entrada.value.trim().length < 15) { motivo.erro('Escreva o motivo, com pelo menos 15 letras.'); motivo.entrada.focus(); return; }
    if (!certeza.checked) { aviso('Marque a confirmação para cancelar.'); certeza.focus(); return; }
    botaoCancelar.disabled = true; botaoCancelar.textContent = 'Pedindo o cancelamento…'; motivo.erro('');
    try { await api('POST', `/api/dfe/documentos/${d.id}/cancelar`, { justificativa: motivo.entrada.value.trim(), confirmado: true }); aviso('Nota cancelada na SEFAZ.', 6000); reabrir(); } catch (err) {
      if (err.dados?.campos?.justificativa) motivo.erro(err.dados.campos.justificativa); else aviso(err.message, 9000);
      botaoCancelar.disabled = false; botaoCancelar.textContent = `Cancelar ${art(vista, 'esta')} ${vista.nome}`;
    }
  } }, motivo, h('label', { class: 'caixa', for: 'dfe-cancelar' }, certeza, h('span', {}, 'Entendo que o cancelamento é definitivo.')), botaoCancelar);
  // Carta de correção (só a NF-e tem).
  const cartas = d.correcoes || []; const incerta = cartas.find((x) => ['incerta', 'enviando'].includes(x.situacao)); const vale = cartas.filter((x) => x.situacao === 'registrada').at(-1);
  const correcao = campo({ rotulo: 'O que precisa ser corrigido', area: true, ajuda: 'De 15 a 1.000 letras.', valor: (incerta || vale)?.texto || '', atributos: { maxlength: 1000, rows: 4, readonly: incerta ? true : null } });
  const certezaCorrecao = h('input', { type: 'checkbox', id: 'dfe-corrigir' });
  const rotuloCorrecao = incerta ? 'Conferir com a SEFAZ' : 'Enviar carta de correção';
  const botaoCorrecao = h('button', { class: 'btn btn-primario', type: 'submit' }, rotuloCorrecao);
  const formCorrecao = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (correcao.entrada.value.trim().length < 15) { correcao.erro('Escreva a correção, com pelo menos 15 letras.'); correcao.entrada.focus(); return; }
    if (!certezaCorrecao.checked) { aviso('Marque a confirmação para enviar.'); certezaCorrecao.focus(); return; }
    botaoCorrecao.disabled = true; botaoCorrecao.textContent = 'Enviando à SEFAZ…'; correcao.erro('');
    try { await api('POST', `/api/dfe/documentos/${d.id}/corrigir`, { texto: correcao.entrada.value.trim(), confirmado: true }); aviso('Carta de correção registrada na SEFAZ.', 6000); reabrir(); } catch (err) {
      if (err.dados?.campos?.texto) correcao.erro(err.dados.campos.texto); else aviso(err.message, 9000);
      if (err.dados?.codigo === 'SEFAZ_INCERTO') { reabrir(); return; }
      botaoCorrecao.disabled = false; botaoCorrecao.textContent = rotuloCorrecao;
    }
  } }, h('p', { class: 'suave' }, vista.correcao || ''), incerta ? alerta('atencao', 'A última carta ficou sem resposta e pode ter sido registrada. Confira antes de escrever outra.') : null, correcao,
  h('label', { class: 'caixa', for: 'dfe-corrigir' }, certezaCorrecao, h('span', {}, 'Conferi: não muda valor, quantidade, imposto, data nem o cliente.')), botaoCorrecao);
  const ultima = cartas.at(-1);
  const folhaCorrecoes = cartas.length ? folha({ titulo: 'Cartas de correção', quieto: 'Vale a mais nova' }, h('div', { class: 'folha-corpo' }, ultima.situacao === 'recusada' ? alerta('erro', `A última carta não foi aceita: ${ultima.motivo || 'sem detalhe'}`) : null,
    h('ul', { class: 'lista-simples resumo-cartas' }, cartas.filter((x) => x.situacao === 'registrada').reverse().map((x) => h('li', {}, h('strong', {}, `Carta ${x.sequencia}`), h('span', { class: 'nota-sub' }, `${dataHora(x.em)}${x.protocolo ? ` · protocolo ${x.protocolo}` : ''}`), h('p', {}, x.texto),
      h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', 'aria-label': `Baixar o XML da carta ${x.sequencia}`, onclick: () => abrirArquivo(`/api/dfe/documentos/${d.id}/xml?correcao=${x.sequencia}`, 'correcao.xml') }, 'Baixar XML')))))) : null;
  const limite = d.limiteCancelamento ? new Date(d.limiteCancelamento) : null;
  const arquivos = d.situacao === 'emitida' || d.situacao === 'cancelada' ? folha({ titulo: 'Arquivos' }, h('div', { class: 'folha-corpo acoes-registro' },
    h('button', { class: `btn${d.situacao === 'emitida' ? ' btn-primario' : ''}`, type: 'button', onclick: () => abrirArquivo(`/api/dfe/documentos/${d.id}/pdf`, 'nota.pdf', { abrir: true }) }, icone(ICONES.documento), vista.verPdf),
    h('button', { class: 'btn', type: 'button', onclick: () => abrirArquivo(`/api/dfe/documentos/${d.id}/xml`, 'nota.xml') }, icone(ICONES.baixar), 'Baixar XML'),
    d.situacao === 'cancelada' ? h('button', { class: 'btn', type: 'button', onclick: () => abrirArquivo(`/api/dfe/documentos/${d.id}/xml?evento=1`, 'cancelamento.xml') }, icone(ICONES.baixar), 'XML do cancelamento') : null, clonar)) : null;
  return { titulo: d.numero ? `${vista.nome} nº ${d.numero}` : vista.nome, aba: 'sefaz', voltar: true, node: h('div', {}, daTela,
    pendente ? alerta('atencao', ['A SEFAZ ainda não confirmou esta nota. ', h('strong', {}, 'Não emita outra igual.'), ' O app confere pela chave antes de qualquer novo envio.']) : null, pendente ? listaErros(d) : null,
    c?.situacao === 'recusado' && d.situacao === 'emitida' ? alerta('erro', `O último pedido de cancelamento não foi aceito: ${c.motivo || 'sem detalhe'}.`) : null,
    c?.situacao === 'incerto' ? alerta('atencao', 'O pedido de cancelamento ficou sem resposta e pode ter sido registrado. Repita o pedido abaixo para conferir: a SEFAZ não cancela duas vezes.') : null,
    h('div', { class: 'colunas colunas-registro' }, h('div', { class: 'coluna' },
      folha({ classe: 'folha-registro', atributos: { 'aria-label': 'Dados da nota' } },
        h('div', { class: 'marcas registro-selos' }, situacaoSelo(situacaoDaNota(d)), seloTeste(d)),
        h('div', { class: 'registro-topo' },
          h('dl', { class: 'registro-quem' }, par(vista.rotuloDestinatario, d.destinatario?.nome || vista.semDestinatario || '—')),
          h('dl', { class: 'registro-valor' }, par(vista.rotuloValor, h('span', { class: `valor-grande${d.situacao === 'cancelada' ? ' riscado' : ''}` }, moeda(d.valor)))),
          d.situacao === 'emitida' ? lugarDoCarimbo('emitida', { simulacao: estado.demo === true, teste }) : null),
        h('dl', { class: 'registro' }, par('Série e número', d.numero ? `${d.serie} / ${d.numero}` : '—'), par('Emissão', dataHora(d.emitidoEm)), d.protocolo ? par('Protocolo de autorização', d.protocolo) : null, d.autorizadoEm ? par('Autorizada em', dataHora(d.autorizadoEm)) : null,
          c?.situacao === 'registrado' ? par('Cancelada em', `${dataHora(c.em)}${c.protocolo ? ` · protocolo ${c.protocolo}` : ''}`) : null, c?.situacao === 'registrado' ? par('Motivo', c.justificativa) : null,
          d.chaveAcesso ? h('div', { class: 'largo' }, h('dt', {}, 'Chave de acesso'), h('dd', {}, h('span', { class: 'chave' }, chaveFormatada(d.chaveAcesso)), h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: (e) => copiarTexto(d.chaveAcesso, e.currentTarget) }, icone(ICONES.copiar), 'Copiar chave'))) : null))),
    h('div', { class: 'coluna coluna-apoio' }, pendente ? verificar : null, arquivos,
      d.podeCorrigir ? h('details', { class: 'folha', open: !!incerta }, h('summary', {}, vale ? 'Nova carta de correção' : 'Carta de correção'), h('div', { class: 'folha-corpo' }, formCorrecao)) : null,
      d.situacao === 'emitida' ? h('details', { class: 'folha', open: c?.situacao === 'incerto' }, h('summary', {}, 'Cancelar esta nota'), h('div', { class: 'folha-corpo' },
        limite ? h('p', { class: 'suave' }, limite > new Date() ? `Prazo normal: até ${dataHora(d.limiteCancelamento)}.` : `O prazo normal terminou em ${dataHora(d.limiteCancelamento)}. A SEFAZ pode recusar.`) : null, h('p', { class: 'suave' }, vista.sobreCancelar), formCancelar)) : null),
    h('div', { class: 'coluna' }, folhaCorrecoes, folha({ titulo: 'O que foi enviado' }, h('div', { class: 'folha-corpo resumo-sefaz' }, vista.resumo(d.rascunho)))))) };
}

// ----------------------------------------------------------------- produtos
export async function produtos({ modelo }) {
  const vista = MODELOS[modelo];
  if (!vista?.produtos) throw new ErroApi(404, 'Este tipo de nota não usa cadastro de produtos.');
  const { produtos: itens } = await api('GET', `/api/dfe/produtos/${modelo}`);
  const comOrdem = ordemMantida();
  return { titulo: vista.produtos, aba: 'sefaz', voltar: true, abertura: { tipo: 'lista', peca: 'servicos', acoes: [h('a', { class: 'btn', href: `#/sefaz/produtos/${modelo}/novo` }, icone(ICONES.mais), vista.novoProduto)] },
    node: folha({ classe: 'folha-lista', atributos: { 'aria-label': vista.produtos } }, itens.length
      ? [comOrdem(tabela({ legenda: vista.produtos, classe: 'densa', colunas: [{ id: 'cliente', rotulo: 'Descrição', ordenar: true }, { id: 'num', rotulo: 'Código', ordenar: true }, { id: 'desc', rotulo: vista.colunaProduto.rotulo }, { id: 'valor', rotulo: 'Preço', ordenar: true }],
        linhas: itens.map((p) => ({ href: `#/sefaz/produtos/${modelo}/${p.id}`, celulas: { cliente: p.descricao, num: p.codigo, desc: vista.colunaProduto.valor(p), valor: { conteudo: p.preco ? moeda(p.preco) : null, ordem: Number(p.preco || 0) } } })) })),
      h('footer', { class: 'folha-rodape rodape-lista' }, h('p', {}, plural(itens.length, 'item', 'itens')))]
      : vazio({ peca: 'servicos', titulo: 'Nada cadastrado ainda', texto: vista.textoProdutos, acoes: [h('a', { class: 'btn btn-primario', href: `#/sefaz/produtos/${modelo}/novo` }, icone(ICONES.mais), vista.novoProduto)] })) };
}
export async function produto({ modelo, id }) {
  const vista = MODELOS[modelo];
  const novo = !id || id === 'novo';
  const [{ produtos: itens }, config] = await Promise.all([api('GET', `/api/dfe/produtos/${modelo}`), api('GET', '/api/dfe/configuracao')]);
  const p = novo ? vista.produtoNovo() : itens.find((x) => x.id === id);
  if (!p) throw new ErroApi(404, 'Produto não encontrado.');
  const f = await vista.formularioProduto(p, { emitente: config.emitente });
  const soltos = h('div', { class: 'cartao cartao-erro', role: 'alert', hidden: true });
  const salvar = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Salvar');
  return { titulo: novo ? vista.novoProduto : p.descricao, aba: 'sefaz', voltar: true, node: h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); salvar.disabled = true;
    try { await api(novo ? 'POST' : 'PUT', `/api/dfe/produtos/${modelo}${novo ? '' : `/${id}`}`, f.ler()); aviso('Salvo.'); ir(`/sefaz/produtos/${modelo}`, { substituir: true }); } catch (err) {
      if (err.dados?.erros) distribuirErros(err.dados.erros, f.campos, soltos); else { soltos.replaceChildren(err.message); soltos.hidden = false; }
    } finally { salvar.disabled = false; }
  } }, folha({}, h('div', { class: 'folha-corpo' }, f.nos)), soltos, h('div', { class: 'acoes-registro' }, salvar, novo ? null : h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
    if (!confirm('Excluir este item do cadastro? As notas já emitidas não mudam.')) return;
    await api('DELETE', `/api/dfe/produtos/${modelo}/${id}`).catch((err) => aviso(err.message)); ir(`/sefaz/produtos/${modelo}`, { substituir: true });
  } }, 'Excluir'))) };
}
