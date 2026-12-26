import { lerValor, h, anexar, campo, aviso, hoje, moeda, data as dataBr, buscaComSugestoes, icone, ICONES, codigoServico, avisoErro, limparAvisoErro, folhaDaNota } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { salvarLocal, removerLocal, rascunhoLocal, sincronizar, rascunhosLocais, resolverConflito, contextoConta, conferirContexto, comCache, kvLer, buscarServicoNacional, buscarMunicipio, municipioPorCodigo, servicoNacionalPorCodigo } from '../store.js';
import { carregar, salvar, salvarAgora, rascunhoVazio, rascunhoEmBranco } from '../rascunho.js';
import { camposDoServico, descricaoEditada, PERGUNTA_DESCRICAO } from './servicos.js';
import { ir, estado } from '../app.js';
import { destinoDoErro, levarAoCampo } from '../corrigir.js';
import { textoObra, enderecoEmLinha, regimeDaEmpresa } from './revisao.js';

const UM_DIA = 86_400_000;
export async function nova() {
  const endereco = location.hash;
  const id = crypto.randomUUID();
  // Só fica no aparelho até a primeira escolha: abrir "Emitir" e voltar não deixa rascunho vazio na conta.
  // Rascunhos em branco abandonados saem depois de um dia (antes disso, podem estar abertos noutra aba).
  for (const r of await rascunhosLocais()) if (r.emBranco === true && !r.noServidor && Date.now() - Date.parse(r.atualizadoEm) > UM_DIA) await removerLocal(r.id).catch(() => {});
  await salvarLocal(id, rascunhoVazio(), { meta: {}, emBranco: true });
  if (location.hash !== endereco) return null; // a pessoa já foi para outra tela
  ir(`/nota/${id}`, { substituir: true });
  return null;
}

export async function clonarUltima() {
  const endereco = location.hash;
  try {
    const { nota } = await api('POST', '/api/notas/clonar-ultima', {});
    await salvarLocal(nota.id, nota.rascunho, {
      noServidor: true, versao: nota.versao, sincronizado: true,
      meta: { cliente: nota.tomadorExibicao && { nome: nota.tomadorExibicao.nome, documentoExibicao: nota.tomadorExibicao.documentoExibicao, tipo: nota.tomadorExibicao.tipo }, servicoNacional: nota.servicoNacional, clonadaDe: nota.origemId, naoCopiado: nota.naoCopiado },
    });
    // Em rede lenta a pessoa pode já estar preenchendo outra coisa: não a tira de lá.
    if (location.hash !== endereco) { aviso('O rascunho clonado foi criado. Ele está em Notas.', 6000); return null; }
    aviso('Nova nota criada a partir da última. Confira os campos destacados.');
    ir(`/nota/${nota.id}`, { substituir: true });
    return null;
  } catch (e) {
    if (e instanceof ErroApi && e.status === 0) {
      return { titulo: 'Clonar', voltar: true, node: h('div', { class: 'cartao cartao-alerta' }, h('p', {}, 'Para clonar, conecte-se à internet: precisamos confirmar qual foi a sua última nota emitida.'), h('a', { class: 'btn', href: '#/nova' }, 'Começar uma nota em branco')) };
    }
    throw e;
  }
}

// Rascunho deste aparelho cuja nota já saiu do rascunho na conta: não há o que editar.
function telaJaEnviada(id, situacao, ctx) {
  const incerta = ['enviando', 'pendente'].includes(situacao);
  return {
    titulo: incerta ? 'Envio em andamento' : 'Nota já emitida', voltar: true, aba: 'emitir',
    node: h('div', { class: 'cartao cartao-alerta', role: 'alert' },
      h('p', {}, incerta ? 'Esta nota foi enviada em outro aparelho e o resultado ainda não foi confirmado. Não crie outra: consulte a situação.'
        : 'Esta nota já foi emitida. A edição que ficou neste aparelho não entrou nela.'),
      h('a', { class: 'btn btn-primario', href: `#/notas/${id}` }, incerta ? 'Consultar a situação na conta' : 'Ver a nota emitida'),
      incerta ? null : h('button', { class: 'btn btn-texto', type: 'button', onclick: async () => {
        if (!confirm('Apagar a cópia deste aparelho? A edição feita aqui se perde. A nota emitida não muda.')) return;
        try { conferirContexto(ctx); await resolverConflito(id, false); aviso('Cópia apagada.'); ir(`/notas/${id}`, { substituir: true }); }
        catch (e) { aviso(e.message); }
      } }, 'Apagar a cópia deste aparelho')),
  };
}

// Atualiza a folha ao lado sem remontar: troca só o que mudou dentro de cada campo (o foco não sai do formulário).
function atualizarFolha(atual, nova) {
  const listas = atual.querySelectorAll('dl');
  nova.querySelectorAll('dl').forEach((dlNova, i) => {
    const dl = listas[i];
    const antigos = new Map([...dl.children].map((c) => [c.dataset.campo, c]));
    let anterior = null;
    for (const campoNovo of [...dlNova.children]) {
      const velho = antigos.get(campoNovo.dataset.campo);
      antigos.delete(campoNovo.dataset.campo);
      if (!velho) dl.insertBefore(campoNovo, anterior ? anterior.nextSibling : dl.firstChild);
      else if (!velho.isEqualNode(campoNovo)) velho.replaceChildren(...campoNovo.childNodes);
      anterior = velho || campoNovo;
    }
    for (const sobra of antigos.values()) sobra.remove();
  });
}

const REVISAO = { competencia: 'a data da competência', valor: 'o valor', descricao: 'a descrição', tributacao: 'a tributação' };

export async function tela({ id }, query = {}) {
  const ctx = contextoConta();
  const dados = await carregar(id);
  if (!['rascunho', 'rejeitada'].includes(dados.situacao)) { ir(`/notas/${id}`, { substituir: true }); return null; }
  // Edição que ficou só neste aparelho: a conta pode já ter emitido esta nota em outro. Vale a situação de agora
  // (sem internet, a que foi anotada no conflito).
  if (dados.local) {
    let naConta = dados.conflito;
    if (navigator.onLine && (dados.conflito || (await rascunhoLocal(id))?.noServidor)) {
      try { naConta = (await api('GET', `/api/notas/${id}`)).nota; } catch { /* segue com o que há */ }
    }
    if (naConta?.situacao && !['rascunho', 'rejeitada'].includes(naConta.situacao)) return telaJaEnviada(id, naConta.situacao, ctx);
  }
  const r = { ...rascunhoVazio(), ...dados.rascunho };
  const meta = { ...dados.meta };
  // Perfil atual da empresa (o regime pode ter mudado); sem internet, a última cópia.
  const [perfil, servicos] = await Promise.all([
    comCache('perfil', () => api('GET', '/api/perfil?leve=1')).then((x) => x.perfil)
      .catch(async () => estado.inicio?.perfil || (await kvLer('inicio'))?.perfil || (await kvLer('perfil'))?.perfil),
    comCache('servicos', () => api('GET', '/api/servicos')).then((x) => x.servicos).catch(() => []), // sem cópia guardada
    (async () => { if (!meta.servicoNacional && r.cTribNac) meta.servicoNacional = await servicoNacionalPorCodigo(r.cTribNac); })(),
  ]);

  const status = h('p', { class: 'salvo', role: 'status', 'aria-live': 'polite' }, dados.local ? 'Salvo neste aparelho' : 'Salvo');
  // Chegou aqui com uma escolha ainda a caminho da conta (cliente, serviço): o aviso acompanha.
  // (O rascunho em branco não: ele só vai para a conta depois da primeira edição.)
  if (dados.local && !dados.conflito && navigator.onLine && !rascunhoEmBranco(await rascunhoLocal(id))) sincronizar(id).then((n) => { if (n && status.textContent === 'Salvo neste aparelho') status.textContent = 'Salvo na sua conta'; }).catch(() => {});
  let pintar = () => {}; // a folha ao lado (definida depois de todos os campos)
  const persistir = () => {
    pintar();
    conferirContexto(ctx);
    status.textContent = 'Salvando…';
    salvar(id, r, meta, (onde, _n, erro) => {
      if (onde === 'conta') status.textContent = 'Salvo na sua conta';
      else if (onde === 'aparelho') status.textContent = 'Salvo neste aparelho (sem internet) — ainda não emitida';
      else if (erro?.status === 507) status.textContent = erro.message;
      else if (erro?.status === 409) { status.textContent = 'Conflito: sua cópia foi preservada. Abra novamente este rascunho para escolher qual versão manter.'; } else status.textContent = 'Salvo neste aparelho';
    }, ctx).catch((e) => { status.textContent = e.message || 'Não foi possível salvar. Sua conta mudou.'; });
  };
  const revisado = (campoNome) => {
    if (!r.revisar.includes(campoNome)) return;
    r.revisar = r.revisar.filter((x) => x !== campoNome);
    marcadores[campoNome]?.remove();
    persistir();
  };
  // Texto que o app não conseguiu ler (data pela metade, "1.1500,00", alíquota 375): a nota não segue com outro valor no
  // lugar. O campo avisa ao sair dele, e "Revisar nota" leva até ele.
  const conferencias = [];
  const exigir = (c, vale, mensagem) => {
    const problema = () => (c.isConnected && !c.hidden && !vale(c.entrada.value) ? { campo: c, mensagem } : null);
    conferencias.push(problema);
    c.entrada.addEventListener('blur', () => { if (problema()) c.erro(mensagem); });
    c.entrada.addEventListener('input', () => { if (!problema()) c.erro(''); });
    return c;
  };
  const vazioOu = (ler) => (texto) => !texto.trim() || ler(texto) !== null;
  const valorLegivel = vazioOu((t) => lerValor(t) || null);
  const NAO_ENTENDI = 'Não entendi este valor. Use, por exemplo, 1.500,00.';
  const marcadores = {};
  const marcador = (campoNome) => {
    if (!r.revisar.includes(campoNome)) return null;
    const cx = h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) revisado(campoNome); } });
    marcadores[campoNome] = h('label', { class: 'caixa revisar' }, cx, h('span', {}, h('strong', {}, r.substituicao ? 'Nota substituta: ' : 'Nota clonada: '), `confira ${REVISAO[campoNome]} e marque aqui.`));
    return marcadores[campoNome];
  };

  // Retenção que saiu dos botões acompanha o valor do serviço (definido no bloco das retenções).
  let acompanharValor = () => {};

  // ----- Cliente e valor (o que a pessoa sabe de cabeça vem primeiro) -----
  const valor = campo({
    rotulo: 'Valor do serviço (R$)', valor: r.valor ? Number(r.valor).toFixed(2).replace('.', ',') : '',
    atributos: { inputmode: 'decimal', placeholder: '0,00', autocomplete: 'off' },
    oninput: (e) => {
      r.valor = lerValor(e.target.value);
      previa.textContent = r.valor ? moeda(r.valor) : '';
      acompanharValor();
      revisado('valor'); persistir();
    },
  });
  const previa = h('p', { class: 'suave', 'aria-live': 'polite' }, r.valor ? moeda(r.valor) : '');
  exigir(valor, valorLegivel, NAO_ENTENDI);
  const cliente = meta.cliente || (r.tomador && r.tomador.nome ? { nome: r.tomador.nome, documentoExibicao: '', tipo: r.tomador.tipo } : null);
  const blocoCliente = h('section', { class: 'folha-parte', 'aria-labelledby': 'h-cliente', dataset: { campo: 'cliente' } },
    h('h2', { id: 'h-cliente', class: 'secao' }, '1. Cliente e valor'),
    cliente
      ? h('a', { class: 'item selecionado', href: `#/clientes?para=${id}` },
        h('div', { class: 'item-corpo' }, h('div', { class: 'item-titulo' }, cliente.nome), h('div', { class: 'item-sub' }, `${cliente.tipo || ''} ${cliente.documentoExibicao || ''}`)),
        h('span', { class: 'trocar' }, 'Trocar'))
      : h('a', { class: 'btn', href: `#/clientes?para=${id}` }, icone(ICONES.pessoas), 'Escolher cliente'),
    valor, previa, marcador('valor'));

  // ----- Serviço -----
  const nacionalTexto = h('p', { class: 'suave', 'aria-live': 'polite' });
  const avisoLocal = h('div');
  const descricao = campo({
    rotulo: 'Descrição do serviço', ajuda: 'Como vai aparecer na nota. Até 1.000 caracteres.', area: true, valor: r.descricao,
    atributos: { maxlength: 1000 },
    oninput: (e) => { r.descricao = e.target.value; revisado('descricao'); persistir(); },
  });
  let mostrarCodigos = () => {}; // código municipal e NBS na tela (campos criados mais abaixo)
  let atualizarIbs = null; // definido na seção de tributação (Lucro Presumido/Real)
  let blocoObra = null; // dados da obra (construção civil) ou do imóvel (IBS/CBS de serviço sobre imóvel), definido mais abaixo
  let imovelNoIbs = false; // Presumido/Real: o indicador da operação do IBS/CBS é de imóvel fora da construção civil (E0932)
  let modoObra = () => {}; // ajusta o bloco ao caso (obra, imóvel ou nenhum)
  const mostrarNacional = () => {
    atualizarIbs?.();
    const n = meta.servicoNacional;
    nacionalTexto.replaceChildren(n ? h('span', {}, 'Código nacional: ', h('strong', {}, `${codigoServico(n.codigo)} — ${n.descricao}`)) : 'Escolha um serviço salvo ou busque na lista nacional.');
    if (n?.grupoExigido === 'atvEvento') nacionalTexto.append(h('span', { class: 'erro-campo nota-sub' }, 'Este serviço exige dados do evento, ainda não suportados. Use o Emissor Nacional para ele.'));
    modoObra();
    pintar();
    blocoLocal.open = n?.incidencia === 'LP';
    avisoLocal.replaceChildren(n?.incidencia === 'LP'
      ? h('p', { class: 'cartao cartao-alerta' }, 'Para este serviço, o ISS é devido na cidade onde ele foi prestado. Confirme a cidade abaixo.')
      : '');
  };
  // Escolher o serviço muda a nota na hora, aqui mesmo: a pessoa já pode estar digitando o valor, e recarregar os
  // campos depois misturaria o que ela digitou com o que veio do serviço.
  async function usarServico(s) {
    conferirContexto(ctx);
    const patch = camposDoServico(s, r, servicos);
    // Descrição que a pessoa escreveu (contrato, parcela, mês) só é trocada se ela quiser.
    if (descricaoEditada(s, r, servicos, meta.servicoNacional) && !confirm(PERGUNTA_DESCRICAO)) delete patch.descricao;
    Object.assign(r, patch);
    descricao.entrada.value = r.descricao;
    if (patch.valor) { valor.entrada.value = Number(r.valor).toFixed(2).replace('.', ','); previa.textContent = moeda(r.valor); acompanharValor(); }
    for (const b of chips.querySelectorAll('.chip')) b.setAttribute('aria-pressed', String(!!r.servicoId && b.dataset.id === r.servicoId));
    sugestao.replaceChildren();
    meta.servicoApelido = s.apelido || null;
    mostrarCodigos();
    persistir();
    const nac = await servicoNacionalPorCodigo(s.cTribNac);
    if (r.cTribNac !== s.cTribNac) return; // já escolheu outro
    meta.servicoNacional = nac;
    mostrarNacional();
    persistir();
  }
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Serviços salvos' }, servicos.map((s) => h('button', {
    class: 'chip', type: 'button', 'aria-pressed': String(r.servicoId === s.id),
    onclick: () => usarServico(s).catch((e) => aviso(e.message)),
    dataset: { id: s.id },
  }, s.apelido)));
  const buscaNacional = buscaComSugestoes({
    rotulo: 'Ou busque na lista nacional', placeholder: 'Ex.: manutenção, design, aula',
    buscar: buscarServicoNacional, formatar: (x) => `${codigoServico(x.codigo)} — ${x.descricao}`,
    aoEscolher: (x, c) => {
      c.entrada.value = '';
      if (r.cTribNac !== x.codigo) { r.cNBS = null; r.cIndOp = null; r.cClassTrib = null; }
      r.cTribNac = x.codigo; r.servicoId = null; meta.servicoNacional = x;
      if (!r.descricao) { r.descricao = x.descricao; descricao.entrada.value = x.descricao; }
      for (const b of chips.querySelectorAll('.chip')) b.setAttribute('aria-pressed', 'false');
      sugestao.replaceChildren();
      mostrarCodigos();
      mostrarNacional(); persistir();
    },
  });
  // Serviço sugerido: com o cliente escolhido e nenhum serviço ainda, o da última nota emitida para ele.
  const sugestao = h('div', { 'aria-live': 'polite' });
  async function sugerirServico() {
    if (!r.clienteId || r.cTribNac || !navigator.onLine) return;
    let s = null;
    try { s = (await api('GET', `/api/clientes/${encodeURIComponent(r.clienteId)}/sugestao`)).sugestao; } catch { return; }
    if (!s || r.cTribNac) return;
    const nac = await servicoNacionalPorCodigo(s.cTribNac);
    const nome = s.apelido || (nac ? `${codigoServico(nac.codigo)} — ${nac.descricao}` : codigoServico(s.cTribNac));
    const usar = h('button', {
      class: 'btn btn-pequeno', type: 'button',
      onclick: () => usarServico({ id: s.servicoId, apelido: s.apelido, cTribNac: s.cTribNac, cTribMun: s.cTribMun, cNBS: s.cNBS, cIndOp: s.cIndOp, cClassTrib: s.cClassTrib,
        descricao: s.descricao || nac?.descricao || '', valorPadrao: s.valor })
        .then(() => aviso('Serviço preenchido como na última nota deste cliente. Confira a descrição.')).catch((e) => aviso(e.message)),
    }, 'Usar este serviço');
    sugestao.replaceChildren(h('div', { class: 'cartao sugestao-servico' },
      h('p', {}, h('strong', {}, 'Sugestão: '), `o serviço da última nota para este cliente${s.nNfse ? ` (nº ${s.nNfse}` : ''}${s.nNfse && s.valor ? `, ${moeda(s.valor)})` : s.nNfse ? ')' : ''}.`),
      h('p', { class: 'sugestao-nome' }, nome),
      usar));
  }
  const blocoServico = h('section', { class: 'folha-parte', 'aria-labelledby': 'h-servico', dataset: { campo: 'servico' } },
    h('h2', { id: 'h-servico', class: 'secao' }, '2. Serviço'),
    sugestao,
    servicos.length ? chips : h('p', { class: 'suave' }, 'Dica: ', h('a', { href: `#/servicos/novo?para=${id}` }, 'salve este serviço'), ' para usar nas próximas notas.'),
    buscaNacional, nacionalTexto, descricao, marcador('descricao'));
  sugerirServico();

  // ----- Quando e quanto -----
  // dd/mm/aaaa digitado: o seletor de data nativo segue o idioma do aparelho (ex.: 11/01/2026 em inglês).
  const competencia = campo({
    rotulo: 'Competência', ajuda: 'Data em que o serviço foi prestado, dd/mm/aaaa (não pode ser futura).', valor: dataBr(r.competencia) === '—' ? '' : dataBr(r.competencia),
    atributos: { inputmode: 'numeric', placeholder: 'dd/mm/aaaa', autocomplete: 'off', maxlength: '10' },
    oninput: (e) => {
      // A máscara só reescreve quando se digita no fim: reescrever no meio joga o cursor para o fim e embaralha a data.
      const noFim = e.target.selectionStart === e.target.value.length;
      let d = e.target.value.replace(/\D/g, '');
      if (noFim) {
        d = d.slice(0, 8);
        e.target.value = [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('/');
      } else if (!/^\d{2}\/?\d{2}\/?\d{4}$/.test(e.target.value)) return;
      if (d.length !== 8) return;
      const iso = `${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}`;
      const valida = !Number.isNaN(Date.parse(`${iso}T12:00:00Z`)) && new Date(`${iso}T12:00:00Z`).toISOString().slice(0, 10) === iso;
      if (!valida) { competencia.erro('Data inválida.'); return; }
      if (iso > hoje()) { competencia.erro('A competência não pode ser uma data futura.'); return; }
      competencia.erro('');
      r.competencia = iso; revisado('competencia'); persistir();
      atualizarIbs?.(); // antes de 2026 a nota não leva IBS/CBS
    },
  });
  // Data corrigida no meio do texto (ou sem as barras) volta ao formato ao sair do campo.
  competencia.entrada.addEventListener('blur', () => {
    const texto = competencia.entrada.value;
    if (/^\d{2}\/?\d{2}\/?\d{4}$/.test(texto) && texto.replace(/\D/g, '') === dataBr(r.competencia).replace(/\D/g, '')) competencia.entrada.value = dataBr(r.competencia);
  });
  exigir(competencia, (texto) => texto === dataBr(r.competencia), 'Confira a data (dd/mm/aaaa, não futura): a nota só segue com ela completa.');
  const blocoQuando = h('section', { class: 'folha-parte', 'aria-labelledby': 'h-quando' }, h('h2', { id: 'h-quando', class: 'secao' }, '3. Competência'),
    competencia, marcador('competencia'));

  // ----- Tributação (depende do regime do perfil) -----
  const blocoTrib = h('section', { class: 'folha-parte', 'aria-labelledby': 'h-trib' }, h('h2', { id: 'h-trib', class: 'secao' }, '4. Tributação'));
  const pctTexto = (v) => (v ? Number(v).toFixed(2).replace('.', ',') : '');
  const lerPct = (v) => {
    const n = Number(String(v).replace('%', '').replace(',', '.'));
    return String(v).trim() && Number.isFinite(n) && n >= 0 && n < 100 ? n.toFixed(2) : null;
  };
  const exigirPct = (c) => exigir(c, vazioOu(lerPct), 'Não entendi este percentual. Use, por exemplo, 2,50.');
  // Retenções federais feitas pelo cliente empresa (NT 007: PIS, COFINS e CSLL retidos vão SOMADOS em um só valor).
  // Vale para o Lucro Presumido/Real e para a ME/EPP do Simples (ex.: INSS de 11% na construção civil).
  function blocoRetencoesFederais() {
    const rf = { pis: false, cofins: false, csll: false, valorContribuicoes: null, irrf: null, cp: null, ...(r.retencoesFederais || {}) };
    const salvarRf = () => { r.retencoesFederais = { ...rf }; revisado('tributacao'); persistir(); };
    const valorTexto = (v) => (v ? Number(v).toFixed(2).replace('.', ',') : '');
    const lerRetido = (v) => { const n = lerValor(v); return Number(n) > 0 ? n : null; };
    const sobreOValor = (base, taxa) => (Number(base) * taxa / 100).toFixed(2);
    // Calculado sobre o valor da nota (pelo botão) e não mexido depois. O rascunho não guarda a origem: ao reabrir,
    // vale o valor que é exatamente o percentual do serviço.
    const doValor = {
      cp: !!r.valor && rf.cp === sobreOValor(r.valor, 11),
      valorContribuicoes: !!r.valor && rf.valorContribuicoes === sobreOValor(r.valor, 4.65),
    };
    const recalculado = h('p', { class: 'suave', role: 'status' });
    const caixa = (k, rotulo) => h('label', { class: 'caixa' },
      h('input', { type: 'checkbox', checked: !!rf[k], onchange: (e) => { rf[k] = e.target.checked; salvarRf(); } }), h('span', {}, rotulo));
    const vContrib = campo({ rotulo: 'Valor retido de PIS/COFINS/CSLL, somados (R$)', valor: valorTexto(rf.valorContribuicoes), atributos: { inputmode: 'decimal', placeholder: '0,00' },
      oninput: (e) => { rf.valorContribuicoes = lerRetido(e.target.value); doValor.valorContribuicoes = false; recalculado.textContent = ''; salvarRf(); } });
    const calc465 = h('button', {
      class: 'btn btn-pequeno btn-texto', type: 'button',
      onclick: () => {
        if (!r.valor) return aviso('Informe o valor do serviço primeiro.');
        const v = sobreOValor(r.valor, 4.65);
        doValor.valorContribuicoes = true;
        vContrib.entrada.value = v.replace('.', ','); vContrib.erro(''); rf.valorContribuicoes = v; rf.pis = rf.cofins = rf.csll = true;
        for (const cx of bloco.querySelectorAll('.ret-contrib input[type=checkbox]')) cx.checked = true;
        salvarRf();
      },
    }, 'Preencher 4,65% (PIS 0,65% + COFINS 3% + CSLL 1%)');
    const vIrrf = campo({ rotulo: 'IRRF retido (R$)', valor: valorTexto(rf.irrf), atributos: { inputmode: 'decimal', placeholder: '0,00' }, oninput: (e) => { rf.irrf = lerRetido(e.target.value); salvarRf(); } });
    const vCp = campo({ rotulo: 'INSS retido (contribuição previdenciária) (R$)', valor: valorTexto(rf.cp), atributos: { inputmode: 'decimal', placeholder: '0,00' }, oninput: (e) => { rf.cp = lerRetido(e.target.value); doValor.cp = false; recalculado.textContent = ''; salvarRf(); } });
    // INSS de 11% sobre a mão de obra (construção civil e cessão de mão de obra): base editável, padrão = valor da nota.
    const baseInss = campo({ rotulo: 'Base do INSS: valor da mão de obra (R$)', ajuda: 'Em branco = valor do serviço. Com materiais e equipamentos discriminados na nota, a base pode ser menor (IN RFB 2.110/2022).',
      valor: '', atributos: { inputmode: 'decimal', placeholder: r.valor ? Number(r.valor).toFixed(2).replace('.', ',') : '0,00' } });
    const calc11 = h('button', {
      class: 'btn btn-pequeno btn-texto', type: 'button',
      onclick: () => {
        if (!valorLegivel(baseInss.entrada.value)) { baseInss.erro(NAO_ENTENDI); baseInss.entrada.focus(); return undefined; }
        const base = lerRetido(baseInss.entrada.value) || r.valor;
        if (!base) return aviso('Informe o valor do serviço primeiro.');
        const v = sobreOValor(base, 11);
        doValor.cp = !lerRetido(baseInss.entrada.value); // sobre a mão de obra digitada, não segue o valor da nota
        vCp.entrada.value = v.replace('.', ','); vCp.erro(''); rf.cp = v; salvarRf();
      },
    }, 'Calcular INSS de 11%');
    for (const c of [vContrib, vIrrf, vCp, baseInss]) exigir(c, valorLegivel, NAO_ENTENDI);
    acompanharValor = () => {
      baseInss.entrada.placeholder = r.valor ? valorTexto(r.valor) : '0,00';
      if (!r.valor) return; // valor sendo redigitado
      let mudou = false;
      for (const [k, taxa, cmp] of [['cp', 11, vCp], ['valorContribuicoes', 4.65, vContrib]]) {
        if (!doValor[k]) continue;
        rf[k] = sobreOValor(r.valor, taxa);
        cmp.entrada.value = valorTexto(rf[k]);
        cmp.erro('');
        mudou = true;
      }
      if (!mudou) return;
      r.retencoesFederais = { ...rf };
      recalculado.textContent = 'Retenção recalculada para o novo valor do serviço. Confira.';
    };
    const obra = meta.servicoNacional?.grupoExigido === 'obra';
    const dispensada = perfil.opSimpNac === '3' && String(perfil.regApTribSN || '1') !== '3';
    const bloco = h('details', { open: !!(rf.pis || rf.cofins || rf.csll || rf.irrf || rf.cp) || obra },
      h('summary', {}, 'Retenções federais (cliente empresa)'),
      h('p', { class: 'suave' }, 'Marque o que o cliente vai reter. As alíquotas dependem do serviço e do cliente: confirme com seu contador.'),
      recalculado,
      h('h4', { class: 'ret-titulo' }, 'INSS (contribuição previdenciária)'),
      h('p', { class: 'suave' }, 'Construção civil e cessão de mão de obra: o cliente retém 11% sobre a mão de obra (Lei 8.212/1991, art. 31), inclusive de empresas do Simples tributadas pelo Anexo IV.'),
      vCp, baseInss, calc11,
      h('h4', { class: 'ret-titulo' }, 'Imposto de renda'), vIrrf,
      h('h4', { class: 'ret-titulo' }, 'PIS, COFINS e CSLL'),
      // Simples com federais no DAS: o cliente em regra não retém (Lei 10.833/2003, art. 32, III), então não há atalho.
      dispensada ? h('p', { class: 'suave' }, 'Empresa do Simples em regra não sofre retenção de PIS, COFINS, CSLL nem IRRF. Preencha só se o seu contador confirmar.') : null,
      h('div', { class: 'ret-contrib' }, caixa('pis', 'PIS retido'), caixa('cofins', 'COFINS retida'), caixa('csll', 'CSLL retida')), vContrib, dispensada ? null : calc465);
    return bloco;
  }

  if (perfil?.opSimpNac === '3') {
    const reg = String(perfil.regApTribSN || '1');
    const explicacao = {
      1: 'Simples Nacional: tributos federais e ISS pagos no DAS.',
      2: 'Simples Nacional: tributos federais no DAS; ISS fora do Simples, pela regra do município.',
      3: 'Tributos federais e ISS fora do Simples, pela regra de cada tributo.',
    }[reg];
    const avisoRet = h('p', { class: 'suave', 'aria-live': 'polite' });
    const aliq = campo({
      rotulo: reg === '1' ? 'Alíquota do ISS no Simples (%)' : 'Alíquota do ISS do município (%)',
      ajuda: reg === '1'
        ? `Obrigatória quando o cliente retém o ISS (entre 1,8% e 5%).${perfil.aliqIssSN ? ` Se deixar em branco, usamos a do perfil: ${pctTexto(perfil.aliqIssSN)}%.` : ''}`
        : 'Só vai na nota se o município onde o ISS é devido não for conveniado ao Sistema Nacional. Conferimos na revisão.',
      valor: pctTexto(r.pAliq), atributos: { inputmode: 'decimal', placeholder: reg === '1' ? pctTexto(perfil.aliqIssSN) || '2,00' : 'Ex.: 3,00' },
      oninput: (e) => { r.pAliq = lerPct(e.target.value); revisado('tributacao'); persistir(); },
    });
    const retido = h('input', {
      type: 'checkbox', id: 'iss-retido', checked: !!r.issRetido,
      onchange: (e) => { r.issRetido = e.target.checked; atualizarAliq(); revisado('tributacao'); persistir(); },
    });
    const atualizarAliq = () => {
      aliq.hidden = reg === '1' && !r.issRetido;
      const cpf = (meta.cliente?.tipo || r.tomador?.tipo) === 'CPF';
      avisoRet.textContent = r.issRetido && cpf ? 'Atenção: nesta versão, só clientes com CNPJ podem reter o ISS.' : '';
    };
    const pTot = campo({
      rotulo: 'Percentual aproximado de tributos (%)',
      ajuda: perfil.pTotTribSN ? `Do perfil: ${pctTexto(perfil.pTotTribSN)}%. Mude só se a alíquota do mês for outra.` : 'Sua alíquota efetiva do Simples no mês.',
      valor: pctTexto(r.pTotTribSN), atributos: { inputmode: 'decimal', placeholder: pctTexto(perfil.pTotTribSN) || 'Ex.: 6,00' },
      oninput: (e) => { r.pTotTribSN = lerPct(e.target.value); revisado('tributacao'); persistir(); },
    });
    exigirPct(aliq); exigirPct(pTot);
    anexar(blocoTrib,
      h('p', {}, h('strong', {}, 'ME/EPP: '), explicacao),
      h('label', { class: 'caixa', for: 'iss-retido' }, retido, h('span', {}, h('strong', {}, 'O cliente vai reter o ISS'), h('span', { class: 'ajuda' }, 'Marque se o cliente desconta o ISS e recolhe ao município.'))),
      avisoRet, aliq, pTot, blocoRetencoesFederais(), marcador('tributacao'));
    atualizarAliq();
  } else if (perfil?.opSimpNac === '1') {
    // ISS: retenção pelo cliente; alíquota só vale se o município de incidência não for conveniado (E0617/E0619).
    const retidoIss = h('input', { type: 'checkbox', id: 'iss-retido', checked: !!r.issRetido, onchange: (e) => { r.issRetido = e.target.checked; revisado('tributacao'); persistir(); } });
    const aliqIss = campo({
      rotulo: 'Alíquota do ISS do município (%)',
      ajuda: `Só vai na nota se o município onde o ISS é devido não for conveniado ao Sistema Nacional.${perfil.aliqIss ? ` Em branco = ${pctTexto(perfil.aliqIss)}% do perfil.` : ''}`,
      valor: pctTexto(r.pAliq), atributos: { inputmode: 'decimal', placeholder: pctTexto(perfil.aliqIss) || 'Ex.: 5,00' },
      oninput: (e) => { r.pAliq = lerPct(e.target.value); revisado('tributacao'); persistir(); },
    });
    exigirPct(aliqIss);

    const blocoRet = blocoRetencoesFederais();

    // IBS/CBS (opções oficiais do Anexo VIII para o serviço escolhido).
    const blocoIbs = h('div', { class: 'bloco-ibs' });
    atualizarIbs = async () => {
      const cod = r.cTribNac;
      if (r.competencia && r.competencia < '2026-01-01') { imovelNoIbs = false; modoObra(); blocoIbs.replaceChildren(h('p', { class: 'suave' }, 'Serviço prestado antes de 2026: a nota não leva IBS e CBS.')); return; }
      if (!cod) { imovelNoIbs = false; modoObra(); blocoIbs.replaceChildren(h('p', { class: 'suave' }, 'Escolha o serviço para ver as opções de IBS/CBS.')); return; }
      let info;
      let falha = null;
      try { info = await comCache(`ibscbs:${cod}`, () => api('GET', `/api/tabelas/ibscbs/${cod}`)); } catch (e) { info = null; falha = e; }
      if (cod !== r.cTribNac) return; // já escolheu outro serviço: a resposta atrasada não vale
      if (!info) {
        if (falha && falha.status !== 0) {
          blocoIbs.replaceChildren(h('p', { class: 'erro-campo', role: 'alert' }, `Não foi possível carregar as opções de IBS/CBS. ${falha.message}`),
            h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => atualizarIbs() }, 'Tentar de novo'));
          return;
        }
        blocoIbs.replaceChildren(h('p', { class: 'suave' }, 'Sem internet: as opções de IBS/CBS aparecem quando a conexão voltar.')); return;
      }
      const cab = h('p', {}, h('strong', {}, 'IBS/CBS: '), `obrigatório na nota a partir de ${dataBr(info.obrigatorioDesde)} (Atos Conjuntos RFB/CGIBS nº 4, 7 e 27/2026). A Receita calcula os valores; você informa a classificação.`);
      if (!info.opcoes.length) { imovelNoIbs = false; modoObra(); blocoIbs.replaceChildren(cab, h('p', { class: 'erro-campo' }, 'Este serviço não tem correlação oficial de IBS/CBS (Anexo VIII). Use o Emissor Nacional ou outro código.')); return; }
      const nbsAtual = r.cNBS || (info.opcoes.length === 1 ? info.opcoes[0].nbs : '');
      const entrada = info.opcoes.find((o) => o.nbs === nbsAtual);
      // Serviço sobre imóvel (fora da construção civil): o IBS/CBS identifica o imóvel no bloco "Dados do imóvel".
      const conferirImovel = () => {
        const cInd = r.cIndOp || (entrada?.cIndOp.length === 1 ? entrada.cIndOp[0].codigo : null);
        imovelNoIbs = !!entrada?.cIndOp.find((c) => c.codigo === cInd)?.exigeImovel;
        avisoImovel.hidden = !imovelNoIbs;
        modoObra();
      };
      const avisoImovel = h('p', { class: 'cartao cartao-alerta', hidden: true }, 'Serviço sobre imóvel: o IBS/CBS exige identificar o imóvel. Preencha "Dados do imóvel", logo depois do serviço.');
      const selNbs = campo({
        rotulo: 'Código NBS do serviço', valor: nbsAtual,
        opcoes: [['', 'Escolha…'], ...info.opcoes.map((o) => [o.nbs, `${o.nbs.replace(/^(\d)(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3.$4')} — ${o.descricao}`])],
        onchange: (e) => { r.cNBS = e.target.value || null; r.cIndOp = null; r.cClassTrib = null; revisado('tributacao'); persistir(); atualizarIbs(); },
      });
      const partes = [cab, selNbs];
      if (entrada && entrada.cIndOp.length > 1) {
        partes.push(campo({
          rotulo: 'Como o serviço é prestado', valor: r.cIndOp || '', ajuda: 'Define onde o IBS/CBS é devido (Anexo VII).',
          opcoes: [['', 'Escolha…'], ...entrada.cIndOp.map((c) => [c.codigo, `${c.caracteristica || c.tipo || c.codigo}`])],
          onchange: (e) => { r.cIndOp = e.target.value || null; revisado('tributacao'); persistir(); conferirImovel(); },
        }));
      }
      if (entrada && entrada.cClassTrib.length > 1) {
        partes.push(campo({
          rotulo: 'Classificação tributária do IBS/CBS', valor: r.cClassTrib || (entrada.cClassTrib.some((c) => c.codigo === '000001') ? '000001' : ''),
          opcoes: [['', 'Escolha…'], ...entrada.cClassTrib.map((c) => [c.codigo, `${c.codigo} — ${c.nome}`])],
          onchange: (e) => { r.cClassTrib = e.target.value || null; revisado('tributacao'); persistir(); },
        }));
      } else if (entrada) {
        partes.push(h('p', { class: 'suave' }, `Classificação: ${entrada.cClassTrib[0].codigo} — ${entrada.cClassTrib[0].nome}`));
      }
      const tipoCliente = meta.cliente?.tipo || r.tomador?.tipo;
      const indFinal = r.indFinal ?? (tipoCliente === 'CPF' ? '1' : '0');
      const radio = (v, t) => h('label', { class: 'caixa' },
        h('input', { type: 'radio', name: 'ind-final', value: v, checked: indFinal === v, onchange: () => { r.indFinal = v; revisado('tributacao'); persistir(); } }), h('span', {}, t));
      partes.push(h('fieldset', { class: 'opcoes-obra' },
        h('legend', { class: 'rotulo' }, 'O serviço é para uso ou consumo pessoal do cliente?'),
        radio('1', 'Sim (em geral, pessoa física)'), radio('0', 'Não (uso na atividade da empresa)')));
      partes.push(avisoImovel);
      // Escolher o NBS redesenha o bloco: quem estava no campo (teclado, leitor de tela) continua nele.
      const noNbs = document.activeElement?.dataset.campoIbs === 'nbs' && blocoIbs.contains(document.activeElement);
      selNbs.entrada.dataset.campoIbs = 'nbs';
      blocoIbs.replaceChildren(...partes);
      if (noNbs) selNbs.entrada.focus({ preventScroll: true });
      conferirImovel();
    };

    anexar(blocoTrib,
      h('p', {}, h('strong', {}, `Lucro ${perfil.apuracao === 'real' ? 'Real' : 'Presumido'}: `), 'ISS, PIS/COFINS do perfil e IBS/CBS.'),
      h('label', { class: 'caixa', for: 'iss-retido' }, retidoIss, h('span', {}, h('strong', {}, 'O cliente vai reter o ISS'), h('span', { class: 'ajuda' }, 'Só para cliente com CNPJ.'))),
      aliqIss, blocoRet, blocoIbs, marcador('tributacao'));
    atualizarIbs();
  } else if (perfil?.opSimpNac === '2') {
    anexar(blocoTrib,
      h('p', {}, h('strong', {}, 'MEI: '), 'o ISS e os impostos federais já são pagos no DAS mensal.'),
      h('p', { class: 'suave' }, 'A nota sai como operação tributável, sem alíquota e sem retenção de ISS, como exige a Receita para MEI.'),
      marcador('tributacao'));
  } else {
    // Sem o cadastro da empresa não se sabe o regime: dizer "MEI" esconderia as retenções de quem as tem.
    anexar(blocoTrib, h('p', { class: 'cartao cartao-alerta' }, 'Não foi possível carregar o regime da empresa. Confira a internet e abra esta nota de novo para preencher a tributação.'),
      marcador('tributacao'));
  }

  // ----- Local e opções (só quando necessário) -----
  const localAtual = r.localPrestacaoIbge ? await municipioPorCodigo(r.localPrestacaoIbge) : null;
  const localPerfil = perfil?.municipio;
  const local = buscaComSugestoes({
    rotulo: 'Cidade onde o serviço foi prestado',
    ajuda: `Se nada for escolhido, usamos ${localPerfil ? `${localPerfil.nome} - ${localPerfil.uf}` : 'a cidade do seu perfil'}.`,
    placeholder: 'Digite a cidade', valorInicial: localAtual ? `${localAtual.nome} - ${localAtual.uf}` : '',
    buscar: buscarMunicipio, formatar: (m) => `${m.nome} - ${m.uf}`,
    aoEscolher: (m, c) => { r.localPrestacaoIbge = m.ibge; c.entrada.value = `${m.nome} - ${m.uf}`; persistir(); },
  });
  // Vale a cidade escolhida na lista: ao digitar outra, a anterior deixa de valer (é ela que define onde o ISS é devido).
  local.entrada.addEventListener('input', () => { local.erro(''); if (r.localPrestacaoIbge) { r.localPrestacaoIbge = null; persistir(); } });
  conferencias.push(() => (local.entrada.value.trim() && !r.localPrestacaoIbge ? { campo: local, mensagem: 'Escolha a cidade na lista, ou apague para usar a do seu perfil.' } : null));
  local.entrada.addEventListener('blur', () => setTimeout(() => {
    if (local.entrada.value.trim() && !r.localPrestacaoIbge && !local.contains(document.activeElement)) local.erro('Escolha a cidade na lista que aparece ao digitar.');
  }, 150));
  // Os dois acompanham o serviço escolhido (ver usarServico).
  const cMun = campo({ rotulo: 'Código de tributação municipal', ajuda: 'Só se a prefeitura exigir (3 dígitos).', valor: r.cTribMun || '', atributos: { inputmode: 'numeric', maxlength: 3 }, oninput: (e) => { r.cTribMun = e.target.value.replace(/\D/g, '') || null; persistir(); } });
  // 12 posições: cabe o código colado com pontos (1.1502.10.00), como a lista o mostra.
  const cNbs = campo({ rotulo: 'Código NBS', ajuda: 'Opcional (9 dígitos).', valor: r.cNBS || '', atributos: { inputmode: 'numeric', maxlength: 12 }, oninput: (e) => { r.cNBS = e.target.value.replace(/\D/g, '').slice(0, 9) || null; persistir(); } });
  mostrarCodigos = () => { cMun.entrada.value = r.cTribMun || ''; cNbs.entrada.value = r.cNBS || ''; };
  const blocoLocal = h('details', { class: 'folha-parte' }, h('summary', {}, 'Local da prestação e outras opções'), avisoLocal, local, cMun, cNbs);

  // ----- Dados da obra (construção civil: exigidos pela Receita, regra E0370) ou do imóvel -----
  // Endereço no Brasil (o mais comum), CIB ou CNO/CEI (só obra), e a inscrição imobiliária (opcional). Nos serviços
  // sobre imóvel do Presumido/Real (limpeza, jardinagem, administração ou intermediação de imóveis etc.), os mesmos
  // dados identificam o imóvel no IBS/CBS (E0932).
  const o = r.obra && typeof r.obra === 'object' ? { ...r.obra, endereco: { ...(r.obra.endereco || {}) } } : { tipo: 'endereco', endereco: {} };
  const gravarObra = () => {
    r.obra = { tipo: o.tipo, inscImobFisc: o.inscImobFisc || null, cib: o.tipo === 'cib' ? o.cib || '' : null, cno: o.tipo === 'cno' ? o.cno || '' : null,
      endereco: o.tipo === 'endereco' ? { ...o.endereco } : null };
    persistir();
  };
  const textoObra = (rotulo, chave, extra = {}) => campo({ rotulo, valor: (chave.startsWith('end.') ? o.endereco[chave.slice(4)] : o[chave]) || '', ...extra,
    oninput: (e) => { if (chave.startsWith('end.')) o.endereco[chave.slice(4)] = e.target.value; else o[chave] = e.target.value; gravarObra(); } });
  const cepTela = (v) => String(v || '').replace(/\D/g, '').slice(0, 8).replace(/^(\d{5})(\d)/, '$1-$2');
  const municipioObra = h('p', { class: 'suave', 'aria-live': 'polite' });
  let modoAtual = null; // 'obra' | 'imovel' | null
  const ehObra = () => modoAtual !== 'imovel';
  const daObra = () => (ehObra() ? 'da obra' : 'do imóvel');
  // Na obra o local da prestação é sempre o município da obra (E0380); no imóvel, só quando o ISS é devido onde o serviço é prestado.
  const cepDefineLocal = () => ehObra() || meta.servicoNacional?.incidencia === 'LP';
  const oLogradouro = textoObra('Logradouro', 'end.logradouro', { atributos: { maxlength: 255, autocomplete: 'off' } });
  const oNumero = textoObra('Número', 'end.numero', { ajuda: 'Sem número: escreva S/N.', atributos: { maxlength: 60, autocomplete: 'off' } });
  const oComplemento = textoObra('Complemento (opcional)', 'end.complemento', { atributos: { maxlength: 156, autocomplete: 'off' } });
  const oBairro = textoObra('Bairro', 'end.bairro', { atributos: { maxlength: 60, autocomplete: 'off' } });
  let ultimaBusca = '';
  const mostrarMunicipioObra = async () => {
    const m = o.endereco.municipioIbge ? await municipioPorCodigo(o.endereco.municipioIbge) : null;
    municipioObra.textContent = !m ? '' : ehObra() ? `Município da obra: ${m.nome} - ${m.uf}. É o local da prestação (onde o ISS da obra é devido).`
      : `Município do imóvel: ${m.nome} - ${m.uf}.${cepDefineLocal() ? ' É o local da prestação (onde o ISS é devido).' : ''}`;
  };
  // O que a busca do CEP preencheu: outro CEP troca só isso; o que foi digitado à mão fica.
  const doCep = {};
  // CEP a que pertencem a rua e o bairro da tela (o último completo).
  let cepDoEndereco = String(o.endereco.cep || '').length === 8 ? String(o.endereco.cep) : '';
  const avisoEndereco = h('p', { class: 'erro-campo', role: 'status', hidden: true });
  const trocarEndereco = (c, e) => {
    const outro = !!cepDoEndereco && cepDoEndereco !== c;
    let mantido = !!o.endereco.numero;
    for (const [k, cmp] of [['logradouro', oLogradouro], ['bairro', oBairro]]) {
      const atual = o.endereco[k] || '';
      if (atual && atual !== doCep[k]) { mantido = true; continue; }
      o.endereco[k] = e[k] || '';
      cmp.entrada.value = o.endereco[k];
      doCep[k] = o.endereco[k];
    }
    cepDoEndereco = c;
    if (outro && mantido) {
      avisoEndereco.textContent = 'O CEP mudou. Confira a rua, o número e o bairro: o que já estava escrito continua.';
      avisoEndereco.hidden = false;
    }
  };
  async function buscarCep() {
    const c = String(o.endereco.cep || '').replace(/\D/g, '');
    if (c.length !== 8 || c === ultimaBusca) return;
    ultimaBusca = c;
    municipioObra.textContent = 'Buscando o CEP…';
    // Resposta de um CEP que já não está no campo não grava nada.
    const passou = () => c !== String(o.endereco.cep || '');
    try {
      const { endereco: e } = await api('GET', `/api/cep/${c}`);
      const m = e.municipioIbge ? await municipioPorCodigo(e.municipioIbge) : null;
      if (passou()) return;
      trocarEndereco(c, e);
      o.endereco.municipioIbge = e.municipioIbge || '';
      // O CEP da obra precisa ser do município do local da prestação (E0380): o local passa a ser a cidade da obra.
      if (e.municipioIbge && cepDefineLocal()) {
        r.localPrestacaoIbge = e.municipioIbge;
        if (m) local.entrada.value = `${m.nome} - ${m.uf}`;
      }
      gravarObra();
      await mostrarMunicipioObra();
      if (!passou() && !e.municipioIbge) municipioObra.textContent = `CEP de ${e.municipio || 'município não identificado'}${e.uf ? ` - ${e.uf}` : ''}.${cepDefineLocal() ? ` Confira o local da prestação abaixo: deve ser a cidade ${daObra()}.` : ''}`;
    } catch (err) {
      if (passou()) return;
      ultimaBusca = '';
      // Sem resposta para um CEP diferente, a rua e o bairro do anterior não podem ficar. No mesmo CEP, ficam.
      if (cepDoEndereco !== c) { trocarEndereco(c, {}); gravarObra(); }
      municipioObra.textContent = err instanceof ErroApi && err.status === 0 ? `Sem internet: preencha o endereço à mão${cepDefineLocal() ? ` e confira o local da prestação (cidade ${daObra()})` : ''}.` : err.message;
    }
  }
  const oCep = campo({ rotulo: 'CEP da obra', valor: cepTela(o.endereco.cep), atributos: { inputmode: 'numeric', maxlength: 9, autocomplete: 'off', placeholder: '00000-000' },
    oninput: (e) => {
      e.target.value = cepTela(e.target.value);
      const novo = e.target.value.replace(/\D/g, '');
      if (novo !== String(o.endereco.cep || '')) {
        // CEP alterado: o município anterior deixa de valer, e o mesmo CEP redigitado é buscado de novo.
        o.endereco.municipioIbge = '';
        ultimaBusca = '';
        municipioObra.textContent = '';
        avisoEndereco.hidden = true;
      }
      o.endereco.cep = novo;
      gravarObra();
      if (novo.length === 8) buscarCep();
    } });
  const oCib = textoObra('Código CIB', 'cib', { ajuda: 'Cadastro Imobiliário Brasileiro: 8 caracteres.', atributos: { maxlength: 8, autocomplete: 'off', spellcheck: 'false' } });
  const oCno = textoObra('CNO ou CEI', 'cno', { ajuda: 'Cadastro Nacional de Obras (ou o antigo CEI): 12 números.', atributos: { inputmode: 'numeric', maxlength: 15, autocomplete: 'off' } });
  const oInsc = textoObra('Inscrição imobiliária fiscal (opcional)', 'inscImobFisc', { ajuda: 'Código do imóvel na prefeitura (o do IPTU), se tiver.', atributos: { maxlength: 30, autocomplete: 'off' } });
  const partesObra = { endereco: h('div', {}, oCep, municipioObra, avisoEndereco, oLogradouro, oNumero, oComplemento, oBairro), cib: oCib, cno: oCno };
  const mostrarTipoObra = () => { for (const [k, el] of Object.entries(partesObra)) el.hidden = k !== o.tipo; };
  const radios = {};
  const opcaoObra = (valor, texto) => {
    const texto0 = h('span', {}, texto);
    radios[valor] = h('label', { class: 'caixa' }, h('input', { type: 'radio', name: `obra-${id}`, value: valor, checked: o.tipo === valor,
      onchange: () => { o.tipo = valor; mostrarTipoObra(); gravarObra(); } }), texto0);
    radios[valor].texto = texto0;
    return radios[valor];
  };
  const tituloObra = h('h2', { id: 'h-obra', class: 'secao' }, 'Dados da obra');
  const explicacaoObra = h('p', { class: 'suave' });
  const legendaObra = h('legend', { class: 'visualmente-oculto' }, 'Como identificar a obra');
  const rotular = (c, t) => { c.querySelector('label').firstChild.textContent = t; };
  blocoObra = h('section', { 'aria-labelledby': 'h-obra', class: 'folha-parte' },
    tituloObra, explicacaoObra,
    h('fieldset', { class: 'opcoes-obra' }, legendaObra,
      opcaoObra('endereco', 'Endereço da obra no Brasil'), opcaoObra('cib', 'Código do Cadastro Imobiliário Brasileiro (CIB)'), opcaoObra('cno', 'CNO ou CEI da obra')),
    partesObra.endereco, partesObra.cib, partesObra.cno, oInsc);
  modoObra = () => {
    const novo = meta.servicoNacional?.grupoExigido === 'obra' ? 'obra' : imovelNoIbs ? 'imovel' : null;
    blocoObra.hidden = !novo;
    if (!novo || novo === modoAtual) return;
    modoAtual = novo;
    const obra = novo === 'obra';
    tituloObra.textContent = obra ? 'Dados da obra' : 'Dados do imóvel';
    explicacaoObra.textContent = obra ? 'Serviço de construção civil: a Receita exige identificar a obra. Escolha uma das opções.'
      : 'Serviço sobre imóvel: no IBS/CBS a Receita exige identificar o imóvel onde o serviço é prestado. Escolha uma das opções.';
    legendaObra.textContent = obra ? 'Como identificar a obra' : 'Como identificar o imóvel';
    radios.endereco.texto.textContent = obra ? 'Endereço da obra no Brasil' : 'Endereço do imóvel no Brasil';
    radios.cno.hidden = !obra; // no IBS/CBS o imóvel é identificado só pelo endereço ou pelo CIB
    rotular(oCep, obra ? 'CEP da obra' : 'CEP do imóvel');
    if (!obra && o.tipo === 'cno') { o.tipo = 'endereco'; radios.endereco.querySelector('input').checked = true; mostrarTipoObra(); gravarObra(); }
    mostrarMunicipioObra();
  };
  mostrarTipoObra();
  mostrarMunicipioObra();
  mostrarNacional();

  const rejeitada = dados.situacao === 'rejeitada' && dados.nota?.erros?.length
    ? h('div', { class: 'cartao cartao-erro', role: 'alert' }, h('strong', {}, 'A Receita recusou o envio anterior. Nenhuma nota foi emitida.'),
      h('ul', {}, dados.nota.erros.map((e) => {
        const d = destinoDoErro(e, { notaId: id, clienteId: r.clienteId, porProcuracao: !!estado.conta?.empresaPorProcuracao });
        // Campo desta tela: o toque leva até ele; cliente e empresa abrem a própria tela.
        const aqui = d?.href.startsWith(`#/nota/${encodeURIComponent(id)}?`);
        return h('li', { class: 'erro-item' }, e.mensagem, ' ', h('span', { class: 'suave' }, `(${e.codigo})`),
          d ? h('a', { class: 'erro-corrigir', href: d.href, onclick: aqui ? (ev) => { ev.preventDefault(); focarCampo(new URLSearchParams(d.href.split('?')[1]).get('campo')); } : undefined }, `${d.rotulo} ›`) : null);
      })))
    : null;

  // Vindo de um erro (revisão ou recusa da Receita): abre a seção certa e põe o cursor no campo.
  function focarCampo(c) {
    const raiz = String(c || '').split('.')[0];
    if (['localPrestacao', 'cTribMun', 'cNBS'].includes(raiz)) blocoLocal.open = true;
    const ret = blocoTrib.querySelector('details');
    if (raiz === 'retencoes' && ret) ret.open = true;
    const alvo = { valor: valor.entrada, competencia: competencia.entrada, descricao: descricao.entrada, servico: buscaNacional.entrada, localPrestacao: local.entrada }[raiz]
      || { tomador: blocoCliente, obra: blocoObra, imovel: blocoObra, tributacao: blocoTrib, retencoes: ret || blocoTrib, ibscbs: blocoTrib, cTribMun: blocoLocal, cNBS: blocoLocal }[raiz];
    levarAoCampo(alvo);
  }
  if (query.campo) focarCampo(query.campo);

  // ----- a folha da nota ao lado, preenchida com o que foi digitado (nada é calculado aqui) -----
  const pct = (v) => `${Number(v).toFixed(2).replace('.', ',')}%`;
  function tributacaoDigitada() {
    const sob = (...x) => h('span', { class: 'nota-sub' }, ...x);
    if (perfil?.opSimpNac === '2') return [h('b', {}, 'ISS tributável, sem retenção. MEI: impostos pagos no DAS (sem alíquota na nota).')];
    const simples = perfil?.opSimpNac === '3';
    if (!simples && perfil?.opSimpNac !== '1') return null;
    const reg = { 1: 'tudo pelo Simples', 2: 'federais pelo Simples, ISS fora', 3: 'tudo fora do Simples' }[perfil.regApTribSN || '1'];
    const regime = simples ? `ME/EPP (${reg})` : `Lucro ${perfil.apuracao === 'real' ? 'Real' : 'Presumido'}`;
    const rf = r.retencoesFederais || {};
    const retidas = ['pis', 'cofins', 'csll'].filter((k) => rf[k]).map((k) => k.toUpperCase()).join('/');
    const retencoes = [rf.cp ? `INSS ${moeda(rf.cp)}` : null, rf.irrf ? `IRRF ${moeda(rf.irrf)}` : null, rf.valorContribuicoes ? `${retidas || 'PIS/COFINS/CSLL'} ${moeda(rf.valorContribuicoes)}` : null].filter(Boolean);
    const total = r.pTotTribSN ?? perfil.pTotTribSN;
    return [h('b', {}, `${regime}. ISS ${r.issRetido ? 'retido pelo cliente' : 'não retido'}.`),
      r.pAliq && (r.issRetido || !simples) ? sob(`Alíquota do ISS informada: ${pct(r.pAliq)}`) : null,
      simples ? sob(`Tributos aproximados (Simples): ${total ? pct(total) : 'falta informar'}`) : null,
      retencoes.length ? sob(`Retenções federais: ${retencoes.join(' · ')}.`) : null];
  }
  function montarFolha() {
    const t = dados.nota?.tomadorExibicao;
    const c = meta.cliente || (r.tomador?.nome ? { nome: r.tomador.nome, tipo: r.tomador.tipo } : null);
    const doCadastro = t && t.nome === c?.nome ? t : r.tomador;
    const cidade = localPerfil ? `${localPerfil.nome} - ${localPerfil.uf}` : '';
    const onde = r.localPrestacaoIbge || local.entrada.value.trim() ? (r.localPrestacaoIbge ? local.entrada.value : null) : cidade;
    return folhaDaNota({
      emitente: perfil ? { nome: perfil.nome || perfil.documentoFormatado, documento: perfil.documentoFormatado, local: [cidade, regimeDaEmpresa(perfil)].filter(Boolean).join(' · ') } : null,
      assinatura: estado.conta?.empresaPorProcuracao ? { titulo: 'Por procuração eletrônica', detalhe: 'Certificado do escritório' } : null,
      cliente: c ? { nome: c.nome, documento: [c.tipo, c.documentoExibicao].filter(Boolean).join(' '), endereco: enderecoEmLinha(doCadastro?.endereco) } : null,
      substitui: r.substituicao?.chave ? `NFS-e nº ${r.substituicao.nNfse || '—'}: ao emitir esta, a Receita cancela a original.` : null,
      servico: meta.servicoNacional ? `${codigoServico(meta.servicoNacional.codigo)} — ${meta.servicoNacional.descricao}` : null,
      descricao: r.descricao,
      // Data pela metade não vira a data anterior na folha.
      competencia: competencia.entrada.value === dataBr(r.competencia) ? r.competencia : null,
      local: onde,
      obra: modoAtual === 'obra' && !blocoObra.hidden ? textoObra(r.obra) : null,
      imovel: modoAtual === 'imovel' && !blocoObra.hidden ? textoObra(r.obra) : null,
      tributacao: tributacaoDigitada(),
      cTribMun: r.cTribMun,
      cNbs: r.cNBS,
      valor: r.valor,
      confira: r.revisar,
      simulacao: estado.demo === true,
      teste: (perfil?.ambiente || estado.conta?.empresaAmbiente) === 'producao_restrita',
    }, 'rascunho', { quieto: 'Ainda não é nota fiscal.' });
  }
  const folha = montarFolha();
  const valorNoBotao = h('span', { class: 'no-celular' }, r.valor ? ` · ${moeda(r.valor)}` : '');
  let marcado = false;
  pintar = () => {
    if (marcado) return;
    marcado = true; // uma vez por quadro, depois que o campo já mudou
    requestAnimationFrame(() => {
      marcado = false;
      atualizarFolha(folha, montarFolha());
      valorNoBotao.textContent = r.valor ? ` · ${moeda(r.valor)}` : '';
    });
  };

  const revisar = h('button', {
    class: 'btn btn-primario btn-grande', type: 'button',
    onclick: async () => {
      const p = conferencias.map((f) => f()).find(Boolean);
      if (p) { const dobra = p.campo.closest('details'); if (dobra) dobra.open = true; p.campo.erro(p.mensagem); p.campo.entrada.focus(); return; }
      try { conferirContexto(ctx); await salvarAgora(id); } catch (e) { if (e.status !== 0) { aviso(e.message); window.dispatchEvent(new HashChangeEvent('hashchange')); return; } }
      ir(`/nota/${id}/revisao`);
    },
  }, 'Revisar nota', valorNoBotao);
  const descartar = h('button', {
    class: 'btn btn-texto btn-perigo', type: 'button',
    onclick: async () => {
      conferirContexto(ctx);
      if (!confirm('Descartar este rascunho?')) return;
      limparAvisoErro();
      // Primeiro na conta: se ela não confirmar, o rascunho continua aqui (e não volta sozinho depois).
      try { await api('DELETE', `/api/notas/${id}`); } catch (e) {
        const local = await rascunhoLocal(id);
        // Já descartado em outro aparelho: a conta não o tem mais, e a cópia daqui também pode sair.
        const naConta = e.status === 409 && await api('GET', `/api/notas/${id}`).then(() => true).catch((x) => x.status !== 404);
        if (!(local && !local.noServidor) && (e.status !== 409 || naConta)) { avisoErro(e.status === 0 ? 'Sem internet: para descartar um rascunho que já está na conta, conecte-se.' : e.message); return; }
      }
      await removerLocal(id);
      aviso('Rascunho descartado.');
      ir('/', { substituir: true });
    },
  }, 'Descartar rascunho');
  const salvoSozinho = 'Tudo é salvo automaticamente. Pode sair e continuar depois.';
  return {
    titulo: dados.meta?.clonadaDe || dados.nota?.origemId ? 'Nova nota (clonada)' : (dados.local && !dados.noServidor) || !dados.nota ? 'Nova nota' : 'Rascunho', tarefa: true, voltar: true, aba: 'emitir',
    // "Salvo" no alto: no rodapé ele cobria o campo de descrição.
    abertura: { tipo: 'trabalho', frase: salvoSozinho, acoes: [status], classe: 'abertura-nota abertura-nova' },
    node: h('div', { class: 'nova' },
      // Aqui é a nota de serviço; quem veio atrás da de produto acha o caminho.
      !dados.nota && !dados.meta?.clonadaDe ? h('p', { class: 'suave' }, 'Esta é a nota de serviço (NFS-e). ', h('a', { href: '#/sefaz' }, 'Vai vender produto? Emita NF-e ou NFC-e')) : null,
      rejeitada,
      dados.conflito ? h('div', { class: 'cartao cartao-alerta', role: 'alert' },
        h('h2', {}, 'Rascunho alterado em outro aparelho'),
        h('p', {}, 'Sua edição neste aparelho foi preservada. Escolha qual versão manter antes de revisar e emitir.'),
        dados.conflito.rascunho ? h('p', {}, 'Na conta: ', moeda(dados.conflito.rascunho.valor), ' · ', dados.conflito.rascunho.descricao || 'Sem descrição') : null,
        h('a', { class: 'btn btn-texto', href: `#/notas/${id}` }, 'Consultar a situação na conta'),
        h('button', { class: 'btn', type: 'button', onclick: async () => {
          try { conferirContexto(ctx); await resolverConflito(id, true); window.dispatchEvent(new HashChangeEvent('hashchange')); }
          catch (e) { aviso(e.message); }
        } }, 'Manter minha edição deste aparelho'),
        h('button', { class: 'btn btn-texto', type: 'button', onclick: async () => {
          if (!confirm('Substituir a edição deste aparelho pela versão atual da conta?')) return;
          try { conferirContexto(ctx); await resolverConflito(id, false); window.dispatchEvent(new HashChangeEvent('hashchange')); }
          catch (e) { aviso(e.message); }
        } }, 'Usar versão da conta')) : null,
      // O que a nota de origem tinha e não veio junto: fica à vista até a emissão.
      meta.naoCopiado ? h('div', { class: 'cartao cartao-alerta', role: 'alert' }, h('strong', {}, 'Nem tudo da nota original veio'), h('p', {}, meta.naoCopiado)) : null,
      // Nota substituta: deixa claro o que acontece com a original ao emitir esta.
      r.substituicao?.chave ? h('div', { class: 'cartao cartao-alerta' },
        h('strong', {}, `Nota substituta da NFS-e nº ${r.substituicao.nNfse || ''}`.trim()),
        h('p', {}, 'Os dados vieram da nota original. Corrija o que precisar e emita: ao emitir esta, a Receita cancela a original automaticamente (cancelamento por substituição).')) : null,
      h('div', { class: 'colunas colunas-nova', oninput: () => pintar(), onchange: () => pintar(), onclick: () => pintar() },
        h('div', { class: 'coluna' },
          h('div', { class: 'folha formulario' }, blocoCliente, blocoServico, blocoObra, blocoQuando, blocoTrib, blocoLocal),
          h('p', { class: 'suave nova-salvo' }, salvoSozinho),
          descartar),
        h('div', { class: 'coluna coluna-apoio nova-apoio' },
          h('div', { class: 'nova-previa', role: 'region', tabindex: '0', 'aria-label': 'Como a nota está ficando' }, folha),
          h('div', { class: 'rodape-fixo' }, revisar)))),
  };
}
