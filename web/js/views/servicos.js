import { h, campo, mostrarErros, aviso, avisoErro, limparAvisoErro, moeda, icone, ICONES, buscaComSugestoes, codigoServico, vazio, semAcento, folha, tabela as tabelaDeLista, plural } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { comCache, buscarServicoNacional, servicoNacionalPorCodigo, tabela } from '../store.js';
import { aplicar } from '../rascunho.js';
import { ir } from '../app.js';
import { ordemMantida } from './historico.js';

// O que o serviço salvo preenche na nota. O valor só entra se a pessoa ainda não digitou um (vazio, ou igual ao
// valor de costume do serviço que estava escolhido).
export function camposDoServico(s, r, servicos = []) {
  const doAnterior = servicos.find((x) => x.id === r.servicoId)?.valorPadrao;
  const semValorDigitado = !r.valor || (doAnterior && Number(doAnterior) === Number(r.valor));
  return {
    servicoId: s.id || null, cTribNac: s.cTribNac, cTribMun: s.cTribMun || null, cNBS: s.cNBS || null, cIndOp: s.cIndOp || null, cClassTrib: s.cClassTrib || null,
    descricao: s.descricao || '',
    ...(s.valorPadrao && semValorDigitado ? { valor: Number(s.valorPadrao).toFixed(2) } : {}),
  };
}

export const PERGUNTA_DESCRICAO = 'Você já escreveu a descrição desta nota.\n\nOK: trocar pela descrição do serviço.\nCancelar: manter a sua.';
// A descrição da nota foi escrita pela pessoa? Vazia, igual à nova ou igual à que um serviço preencheu não conta.
export function descricaoEditada(s, r, servicos = [], nacional = null) {
  const limpa = (t) => String(t || '').replace(/\r\n/g, '\n').trim();
  const atual = limpa(r.descricao);
  if (!atual || atual === limpa(s.descricao)) return false;
  return ![servicos.find((x) => x.id === r.servicoId)?.descricao, nacional?.descricao].some((t) => limpa(t) === atual);
}
// Trocar o valor do serviço leva junto a retenção que era o percentual do valor anterior (botões de 11% e 4,65%).
function retencoesNoNovoValor(rf, antes, depois) {
  const sobre = (v, taxa) => (Number(v) * taxa / 100).toFixed(2);
  const novas = { ...rf };
  for (const [k, taxa] of [['cp', 11], ['valorContribuicoes', 4.65]]) if (antes && rf[k] === sobre(antes, taxa)) novas[k] = sobre(depois, taxa);
  return novas;
}
export async function usarNaNota(notaId, s, servicos = []) {
  const nac = await servicoNacionalPorCodigo(s.cTribNac);
  const nacionais = await tabela('servicos');
  await aplicar(notaId, (r) => {
    const patch = camposDoServico(s, r, servicos);
    // A descrição que veio da lista nacional também não é texto da pessoa.
    if (descricaoEditada(s, r, servicos, nacionais.find((x) => x.codigo === r.cTribNac)) && !confirm(PERGUNTA_DESCRICAO)) delete patch.descricao;
    if (patch.valor && r.retencoesFederais) patch.retencoesFederais = retencoesNoNovoValor(r.retencoesFederais, r.valor, patch.valor);
    return patch;
  }, { servicoNacional: nac, servicoApelido: s.apelido || null });
}

export async function lista(_, query) {
  const para = query.para;
  const { servicos } = await comCache('servicos', () => api('GET', '/api/servicos'));
  const novo = `#/servicos/novo${para ? `?para=${para}` : ''}`;
  const corpo = h('div', {});
  const contador = h('p', { role: 'status' });
  const comOrdem = ordemMantida();
  const linhaServico = (s) => ({
    onclick: async () => {
      if (para) { await usarNaNota(para, s, servicos); ir(`/nota/${para}`, { substituir: true }); } else ir(`/servicos/${s.id}`);
    },
    celulas: {
      cliente: s.apelido,
      num: codigoServico(s.cTribNac),
      desc: s.descricao,
      valor: { conteudo: s.valorPadrao ? moeda(s.valorPadrao) : null, ordem: s.valorPadrao ? Number(s.valorPadrao) : '' },
    },
  });
  const mostrar = (q = '') => {
    const t = semAcento(q).trim();
    const itens = servicos.filter((s) => !t || [s.apelido, s.descricao, codigoServico(s.cTribNac), s.cTribNac].some((x) => semAcento(x).includes(t)));
    contador.textContent = plural(itens.length, t ? 'encontrado' : 'serviço', t ? 'encontrados' : 'serviços');
    corpo.replaceChildren(itens.length
      ? comOrdem(tabelaDeLista({ legenda: 'Serviços salvos', classe: 'densa tabela-cadastro tabela-servicos', linhas: itens.map(linhaServico),
        colunas: [{ id: 'cliente', rotulo: 'Nome curto', ordenar: true }, { id: 'num', rotulo: 'Código', ordenar: true }, { id: 'desc', rotulo: 'Descrição', ordenar: true }, { id: 'valor', rotulo: 'Valor de costume', ordenar: true }] }))
      : t ? vazio({ icone: ICONES.busca, titulo: 'Nenhum serviço encontrado', texto: 'Confira o nome, o código ou a descrição digitados.' })
        : vazio({ peca: 'servicos', titulo: 'Seus serviços salvos aparecem aqui', texto: 'Salve o código, a descrição e o valor de cada serviço que você presta. Na nota, um toque preenche tudo.',
          acoes: [h('a', { class: 'btn btn-primario', href: novo }, icone(ICONES.mais), 'Novo serviço')] }));
  };
  const busca = campo({ rotulo: 'Pesquisar serviços', rotuloOculto: true,
    atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar nome, código ou texto' }, oninput: (e) => mostrar(e.target.value) });
  busca.classList.add('busca-icone');
  mostrar();
  return {
    titulo: para ? 'Escolher serviço' : 'Serviços salvos', aba: 'servicos', voltar: true,
    abertura: { tipo: 'lista', peca: 'servicos', frase: 'Guarde os serviços que você presta com frequência. Na nota, é só escolher.',
      acoes: servicos.length ? [h('a', { class: 'btn', href: novo }, icone(ICONES.mais), 'Novo serviço')] : [] },
    node: folha({ classe: 'folha-lista', atributos: { 'aria-label': 'Serviços salvos' } },
      servicos.length ? h('div', { class: 'ferramentas' }, busca) : null,
      corpo,
      servicos.length ? h('footer', { class: 'folha-rodape rodape-lista' }, contador) : null),
  };
}

export async function formulario({ id }, query) {
  const para = query.para;
  let s = { apelido: '', cTribNac: '', descricao: '', valorPadrao: '', cTribMun: '', cNBS: '' };
  if (id) s = (await api('GET', `/api/servicos/${id}`)).servico;
  let nacional = s.cTribNac ? await servicoNacionalPorCodigo(s.cTribNac) : null;

  const apelido = campo({ rotulo: 'Nome curto', ajuda: 'Só para você reconhecer. Ex.: "Manutenção mensal"', valor: s.apelido, atributos: { maxlength: 80, required: true } });
  const escolhido = h('p', { class: 'suave', 'aria-live': 'polite' });
  const mostrarEscolhido = () => {
    escolhido.replaceChildren(nacional ? h('span', {}, 'Escolhido: ', h('strong', {}, `${codigoServico(nacional.codigo)} — ${nacional.descricao}`)) : 'Nenhum código escolhido.');
    if (nacional?.grupoExigido) escolhido.append(h('span', { class: 'erro-campo bloco' }, 'Atenção: este código exige dados de obra/evento, ainda não suportados. Use o Emissor Nacional para ele.'));
  };
  mostrarEscolhido();
  const codigo = buscaComSugestoes({
    rotulo: 'Tipo de serviço (lista nacional)',
    ajuda: 'Digite uma palavra (ex.: "manutenção", "design") ou o código',
    placeholder: 'Buscar na lista nacional',
    buscar: buscarServicoNacional,
    formatar: (x) => `${codigoServico(x.codigo)} — ${x.descricao}`,
    aoEscolher: (x, c) => {
      nacional = x;
      c.entrada.value = '';
      mostrarEscolhido();
      if (!descricao.entrada.value.trim()) descricao.entrada.value = x.descricao;
    },
  });
  codigo.append(escolhido);
  const descricao = campo({ rotulo: 'Descrição que vai na nota', valor: s.descricao, area: true, atributos: { maxlength: 1000, required: true } });
  const valor = campo({ rotulo: 'Valor de costume', ajuda: 'Opcional. Você pode mudar em cada nota.', valor: s.valorPadrao ? Number(s.valorPadrao).toFixed(2).replace('.', ',') : '', atributos: { inputmode: 'decimal', placeholder: '0,00' } });
  const cTribMun = campo({ rotulo: 'Código de tributação municipal', ajuda: 'Só se a sua prefeitura exigir (3 dígitos).', valor: s.cTribMun || '', atributos: { inputmode: 'numeric', maxlength: 3 } });
  const cNBS = campo({ rotulo: 'Código NBS', ajuda: 'Opcional (9 dígitos).', valor: s.cNBS || '', atributos: { inputmode: 'numeric', maxlength: 12 } });

  const erroGeral = h('p', { class: 'erro-campo', role: 'alert', tabindex: '-1', hidden: true });
  const salvar = h('button', { class: 'btn btn-primario', type: 'submit' }, para ? 'Salvar e usar na nota' : 'Salvar serviço');
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      salvar.disabled = true;
      erroGeral.hidden = true;
      try {
        const r = await api(id ? 'PUT' : 'POST', id ? `/api/servicos/${id}` : '/api/servicos', {
          apelido: apelido.entrada.value, cTribNac: nacional?.codigo || '', descricao: descricao.entrada.value,
          valorPadrao: valor.entrada.value, cTribMun: cTribMun.entrada.value, cNBS: cNBS.entrada.value,
        });
        aviso('Serviço salvo.');
        if (para) {
          // Com a lista (e este serviço como era antes), o texto e o valor que um serviço preencheu são reconhecidos.
          const salvos = await comCache('servicos', () => api('GET', '/api/servicos')).then((x) => x.servicos).catch(() => []);
          await usarNaNota(para, r.servico, [...(id ? [s] : []), ...salvos]);
          ir(`/nota/${para}`, { substituir: true });
        } else history.back();
      } catch (err) {
        if (err instanceof ErroApi && err.dados?.campos) mostrarErros({ apelido, cTribNac: codigo, descricao, valorPadrao: valor, cNBS, cTribMun }, err.dados.campos);
        else { erroGeral.textContent = err.status === 0 ? 'Sem internet: salvar serviços precisa de conexão.' : err.message; erroGeral.hidden = false; erroGeral.focus(); }
      } finally {
        salvar.disabled = false;
        // Desabilitar o botão focado joga o foco para o topo da página: devolve.
        if (document.activeElement === document.body && salvar.isConnected) salvar.focus();
      }
    },
  }, apelido, codigo, descricao, valor, h('details', { class: 'ficha-mais' }, h('summary', {}, 'Mais opções'), h('div', { class: 'linha' }, cTribMun, cNBS)), erroGeral);

  const excluir = id ? h('button', {
    class: 'btn btn-texto btn-perigo ficha-excluir', type: 'button',
    onclick: async () => {
      if (!confirm(`Excluir o serviço "${s.apelido}"?`)) return;
      limparAvisoErro();
      try { await api('DELETE', `/api/servicos/${id}`); aviso('Serviço excluído.'); history.back(); } catch (e) { avisoErro(e.status === 0 ? 'Sem internet: excluir precisa de conexão.' : e.message); }
    },
  }, 'Excluir serviço') : null;
  form.append(h('div', { class: 'rodape-fixo ficha-rodape' }, salvar, excluir));
  return { titulo: id ? 'Editar serviço' : 'Novo serviço', tarefa: true, aba: 'servicos', voltar: true,
    node: folha({ classe: 'ficha', atributos: { 'aria-label': 'Ficha do serviço' } }, form) };
}
