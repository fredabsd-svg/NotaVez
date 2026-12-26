// Assistente de IA: escolha do provedor, da chave, do modelo e do modo de emissão.
import { h, campo, aviso, icone, ICONES, mostrarErros } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { ir } from '../app.js';

export async function configurar() {
  const [{ config }, { provedores }] = await Promise.all([api('GET', '/api/ia/config'), api('GET', '/api/ia/provedores')]);
  const atual = config.origem === 'conta' ? config : {};
  const porId = Object.fromEntries(provedores.map((p) => [p.id, p]));
  let provedor = atual.provedor || 'anthropic';

  const cProvedor = campo({ rotulo: 'Provedor de IA', valor: provedor, opcoes: provedores.map((p) => [p.id, p.nome]),
    onchange: (e) => {
      provedor = e.target.value;
      // Chave e endereço são de um provedor só: a chave digitada para um não pode ir para o endereço de outro (nem o
      // contrário). Voltar ao provedor salvo traz o endereço dele, e a chave guardada continua valendo.
      cChave.entrada.value = '';
      cBase.entrada.value = provedor === atual.provedor ? atual.baseUrl || '' : '';
      pedidoModelos++; botaoModelos.disabled = false; // a lista pedida ao provedor anterior não serve mais
      atualizar(true);
    } });
  // Modelo: lista vinda do provedor com a sua chave (ou as sugestões, até a lista chegar). "Outro" deixa digitar.
  const OUTRO = '__outro';
  const cModelo = campo({ rotulo: 'Modelo', ajuda: 'A lista vem da sua conta no provedor assim que a chave é informada.', valor: atual.modelo || '', opcoes: [[atual.modelo || '', atual.modelo || 'Escolha o modelo']],
    onchange: () => { cModeloLivre.hidden = cModelo.entrada.value !== OUTRO; if (!cModeloLivre.hidden) cModeloLivre.entrada.focus(); } });
  const cModeloLivre = campo({ rotulo: 'Nome exato do modelo', valor: '', atributos: { autocomplete: 'off', spellcheck: 'false', placeholder: 'ex.: claude-opus-5-6' } });
  cModeloLivre.hidden = true;
  const estadoModelos = h('p', { class: 'suave ia-estado-modelos', 'aria-live': 'polite' });
  const botaoModelos = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => carregarModelos(true) }, icone(ICONES.atualizar), 'Carregar modelos da minha conta');
  function preencherModelos(lista, escolhido) {
    const vistos = new Set();
    const opcoes = [];
    for (const m of lista) {
      if (!m?.id || vistos.has(m.id)) continue;
      vistos.add(m.id);
      opcoes.push(h('option', { value: m.id }, m.nome && m.nome !== m.id ? `${m.nome} — ${m.id}${m.obsoleto ? ' (antigo)' : ''}` : m.id));
    }
    if (escolhido && !vistos.has(escolhido)) opcoes.unshift(h('option', { value: escolhido }, `${escolhido} (atual)`));
    opcoes.push(h('option', { value: OUTRO }, 'Outro modelo (digitar o nome)…'));
    cModelo.entrada.replaceChildren(...opcoes);
    cModelo.entrada.value = escolhido && (vistos.has(escolhido) || opcoes.length) ? escolhido : (lista[0]?.id || OUTRO);
    cModeloLivre.hidden = cModelo.entrada.value !== OUTRO;
  }
  let pedidoModelos = 0;
  async function carregarModelos(manual = false) {
    const chave = cChave.entrada.value.trim();
    const guardada = atual.chaveFinal && atual.provedor === provedor;
    if (!chave && !guardada) { if (manual) estadoModelos.textContent = 'Cole a chave de API para carregar os modelos da sua conta.'; return; }
    const meu = ++pedidoModelos;
    const escolhido = cModelo.entrada.value !== OUTRO ? cModelo.entrada.value : cModeloLivre.entrada.value.trim();
    estadoModelos.textContent = 'Carregando os modelos da sua conta…';
    botaoModelos.disabled = true;
    try {
      const r = await api('POST', '/api/ia/modelos', { provedor, chave, baseUrl: cBase.entrada.value.trim() });
      if (meu !== pedidoModelos) return;
      const lista = r.modelos.length ? r.modelos : r.sugeridos.map((id) => ({ id, nome: id }));
      preencherModelos(lista, escolhido || r.modeloPadrao);
      estadoModelos.textContent = r.modelos.length
        ? `${r.modelos.length} modelo(s) disponível(is) na sua conta. Escolha qual o assistente vai usar.`
        : 'O provedor não informou a lista: mostrando as sugestões. Você pode digitar outro em "Outro modelo".';
    } catch (e) {
      if (meu !== pedidoModelos) return;
      estadoModelos.textContent = `Não foi possível carregar os modelos: ${e.message}`;
    } finally { if (meu === pedidoModelos) botaoModelos.disabled = false; }
  }
  const cChave = campo({ rotulo: 'Chave de API', tipo: 'password', ajuda: '', valor: '',
    onchange: () => { if (cChave.entrada.value.trim().length >= 8) carregarModelos(); },
    atributos: { autocomplete: 'off', spellcheck: 'false', placeholder: atual.chaveFinal ? `Guardada (${atual.chaveFinal}). Deixe em branco para manter.` : 'Cole a chave aqui' } });
  const cBase = campo({ rotulo: 'Endereço da API', ajuda: 'Só para provedor compatível com OpenAI que não está na lista, ou outro endereço (ex.: região da China). Use https://', valor: atual.baseUrl || '',
    atributos: { inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://…/v1' } });
  const cEsforco = campo({ rotulo: 'Profundidade do raciocínio', ajuda: 'Vale para Anthropic, OpenAI e OpenRouter. Mais profundo = respostas mais cuidadosas, mais lentas e mais caras.', valor: atual.esforco || '',
    opcoes: [['', 'Profunda (padrão)'], ['low', 'Rápida'], ['medium', 'Equilibrada'], ['high', 'Profunda'], ['xhigh', 'Muito profunda'], ['max', 'Máxima']] });
  const radio = (valor, texto, sub) => h('label', { class: 'ia-opcao' }, h('input', { type: 'radio', name: 'ia-modo', value: valor, checked: String(!!atual.emissaoAutonoma) === valor }),
    h('span', {}, h('strong', {}, texto), h('br'), h('span', { class: 'suave' }, sub)));
  const modo = h('fieldset', { class: 'ia-modos' }, h('legend', {}, 'Emissão de notas pelo assistente'),
    radio('false', 'Pedir minha confirmação (recomendado)', 'O assistente prepara e valida a nota; ela só é enviada quando você toca em "Emitir agora".'),
    radio('true', 'Emitir sozinho', 'Quando você pedir uma nota com os dados completos, o assistente envia direto à Receita. Em produção, é nota fiscal real.'));
  const onde = h('p', { class: 'suave' });
  const maisOpcoes = h('details', {}, h('summary', {}, 'Mais opções'), cBase);
  // O servidor pede a senha para ligar a emissão autônoma ou trocar o endereço da API: o campo só aparece nesses casos.
  const cSenha = campo({ rotulo: 'Senha da sua conta', tipo: 'password', ajuda: 'Pedida para ligar a emissão sozinha ou usar outro endereço da API. Entra só pelo gov.br e não tem senha? Deixe em branco.', valor: '',
    atributos: { autocomplete: 'current-password' } });
  const pedeSenha = () => (modo.querySelector('input[name="ia-modo"]:checked')?.value === 'true' && !atual.emissaoAutonoma)
    || (!!cBase.entrada.value.trim() && cBase.entrada.value.trim() !== (atual.baseUrl || ''));
  const conferirSenha = () => { cSenha.hidden = !pedeSenha(); };
  modo.addEventListener('change', conferirSenha);
  cBase.entrada.addEventListener('input', conferirSenha);

  function atualizar(trocou) {
    const p = porId[provedor];
    // Só a Anthropic recebe o nível profundo sem a pessoa escolher; nos demais, vale o do próprio modelo.
    cEsforco.entrada.options[0].textContent = provedor === 'anthropic' ? 'Profunda (padrão)' : 'Padrão do modelo';
    if (trocou || !atual.modelo) {
      preencherModelos((p?.modelos || []).map((id) => ({ id, nome: id })), trocou ? p?.modeloPadrao : (atual.modelo || p?.modeloPadrao));
      estadoModelos.textContent = '';
    }
    if (trocou) carregarModelos();
    onde.textContent = p ? `Onde obter a chave: ${p.ondeObterChave}` : '';
    if (p?.exigeBaseUrl) { maisOpcoes.open = true; }
    cChave.entrada.placeholder = atual.chaveFinal && provedor === atual.provedor ? `Guardada (${atual.chaveFinal}). Deixe em branco para manter.` : 'Cole a chave aqui';
    conferirSenha();
  }
  atualizar(false);
  if (atual.modelo) preencherModelos((porId[provedor]?.modelos || []).map((id) => ({ id, nome: id })), atual.modelo);
  carregarModelos(); // com a chave guardada, a lista da conta já aparece

  const erroGeral = h('p', { class: 'erro-campo', role: 'alert', hidden: true });
  const okTeste = h('p', { class: 'cartao cartao-ok', role: 'status', hidden: true });
  const salvar = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Salvar');
  const corpo = () => ({ provedor, modelo: cModelo.entrada.value === OUTRO ? cModeloLivre.entrada.value.trim() : cModelo.entrada.value.trim(), chave: cChave.entrada.value.trim(), baseUrl: cBase.entrada.value.trim(), esforco: cEsforco.entrada.value,
    emissaoAutonoma: modo.querySelector('input[name="ia-modo"]:checked')?.value === 'true',
    ...(pedeSenha() ? { senhaConta: cSenha.entrada.value } : {}) });
  async function gravar() {
    const b = corpo();
    if (b.emissaoAutonoma && !atual.emissaoAutonoma && !confirm('Com a emissão autônoma, o assistente envia notas fiscais à Receita sem pedir sua confirmação. Ativar?')) return false;
    erroGeral.hidden = true;
    try {
      const r = await api('PUT', '/api/ia/config', b);
      Object.assign(atual, r.config);
      cChave.entrada.value = '';
      cSenha.entrada.value = '';
      mostrarErros({ provedor: cProvedor, modelo: cModelo, chave: cChave, baseUrl: cBase, senhaConta: cSenha }, {});
      atualizar(false);
      return true;
    } catch (err) {
      if (err instanceof ErroApi && err.dados?.campos) { if (err.dados.campos.baseUrl) maisOpcoes.open = true; mostrarErros({ provedor: cProvedor, modelo: cModelo.entrada.value === OUTRO ? cModeloLivre : cModelo, chave: cChave, baseUrl: cBase, senhaConta: cSenha }, err.dados.campos); } else { erroGeral.textContent = err.message; erroGeral.hidden = false; }
      return false;
    }
  }
  const testar = h('button', { class: 'btn', type: 'button', onclick: async () => {
    testar.disabled = true; okTeste.hidden = true; erroGeral.hidden = true;
    try {
      if (!(await gravar())) return;
      const r = await api('POST', '/api/ia/config/testar', {});
      okTeste.textContent = `Conexão funcionando com ${r.modelo}. Resposta: "${r.resposta}"`;
      okTeste.hidden = false;
    } catch (err) { erroGeral.textContent = err.message; erroGeral.hidden = false; } finally { testar.disabled = false; }
  } }, 'Salvar e testar a conexão');

  const parte = (titulo, ...filhos) => h('div', { class: 'folha-parte folha-corpo' }, h('h2', {}, titulo), filhos);
  const form = h('form', { class: 'formulario-partes', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    salvar.disabled = true;
    try { if (await gravar()) { aviso('Assistente configurado.'); ir('/assistente'); } } finally { salvar.disabled = false; }
  } }, parte('Provedor e chave', cProvedor, onde, cChave),
  parte('Modelo e raciocínio', cModelo, cModeloLivre, h('div', { class: 'ia-carregar-modelos' }, botaoModelos, estadoModelos), cEsforco),
  parte('Emissão', modo, maisOpcoes, cSenha, erroGeral, okTeste),
  h('div', { class: 'folha-rodape rodape-fixo' }, salvar, testar));

  const remover = atual.chaveFinal ? h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
    if (!confirm('Remover a chave de API e a configuração do assistente?')) return;
    erroGeral.hidden = true; okTeste.hidden = true; remover.disabled = true;
    try { await api('DELETE', '/api/ia/config'); } catch (e) {
      erroGeral.textContent = `A chave não foi removida: ${e.message} Tente de novo.`; erroGeral.hidden = false; remover.disabled = false;
      return;
    }
    aviso('Chave removida.');
    ir('/assistente');
  } }, 'Remover a chave de API') : null;

  return {
    titulo: 'Configurar assistente', aba: 'assistente', voltar: true, tarefa: true,
    node: h('div', { class: 'folha folha-leitura' },
      h('div', { class: 'folha-corpo' },
        config.origem === 'servidor' ? h('p', {}, h('strong', {}, `Esta instalação já oferece um provedor padrão (${config.provedorNome}, ${config.modelo}). Configure aqui só se quiser usar a sua própria chave.`)) : null,
        h('p', { class: 'suave' }, 'A chave fica guardada cifrada no servidor e nunca volta para o aparelho. As mensagens e os dados que o assistente consulta (clientes, valores, notas) são enviados ao provedor escolhido, sob a política de privacidade dele.')),
      form, remover ? h('div', { class: 'folha-parte folha-corpo' }, remover) : null),
  };
}

