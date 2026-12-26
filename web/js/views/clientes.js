import { h, campo, mostrarErros, aviso, avisoErro, limparAvisoErro, mascaraDocumento, icone, ICONES, buscaComSugestoes, plural, iniciais, vazio, semAcento, folha, tabela } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { comCache, buscarMunicipio, municipioPorCodigo } from '../store.js';
import { aplicar } from '../rascunho.js';
import { ir } from '../app.js';
import { consultaAutomatica } from '../cnpj.js';
import { levarAoCampo } from '../corrigir.js';
import { ordemMantida } from './historico.js';

async function escolherParaNota(notaId, c) {
  try {
    await aplicar(notaId, { clienteId: c.id }, { cliente: { nome: c.nome, documentoExibicao: c.documentoExibicao, tipo: c.tipo } });
  } catch (e) {
    // Nota já enviada (ex.: voltou pelo histórico do navegador): mostra a nota, não um rascunho novo.
    if (e instanceof ErroApi && e.dados?.notaId) { aviso(e.message); ir(`/notas/${notaId}`, { substituir: true }); return; }
    throw e;
  }
  ir(`/nota/${notaId}`, { substituir: true });
}

export async function lista(_, query) {
  const para = query.para;
  const { clientes, total = clientes.length } = await comCache('clientes', () => api('GET', '/api/clientes'));
  // A conta manda só os mais recentes: com mais do que isso, o nome também é procurado no servidor.
  const cortada = total > clientes.length;
  const corpo = h('div', {});
  const comOrdem = ordemMantida();
  const contador = h('p', { role: 'status' });
  const novoCliente = `#/clientes/novo${para ? `?para=${para}` : ''}`;

  const linhaCliente = (c) => ({
    onclick: () => (para ? escolherParaNota(para, c) : ir(`/clientes/${c.id}`)),
    celulas: {
      cliente: h('span', { class: 'quem' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, iniciais(c.nome)), h('span', {}, c.nome)),
      doc: `${c.tipo} ${c.documentoExibicao}`,
      acao: para ? h('span', { class: 'marcador' }, 'Escolher') : null,
    },
  });

  function exibir(itens, filtrando) {
    contador.textContent = filtrando ? plural(itens.length, 'encontrado', 'encontrados')
      : cortada ? `${total} clientes. Aqui estão os ${itens.length} mais recentes: busque pelo nome para achar os outros.` : plural(itens.length, 'cliente', 'clientes');
    if (itens.length) {
      corpo.replaceChildren(comOrdem(tabela({ legenda: 'Clientes', classe: 'densa tabela-cadastro', linhas: itens.map(linhaCliente),
        colunas: [{ id: 'cliente', rotulo: 'Nome', ordenar: true }, { id: 'doc', rotulo: 'CPF ou CNPJ', ordenar: true }, ...(para ? [{ id: 'acao', rotulo: h('span', { class: 'visualmente-oculto' }, 'Ação') }] : [])] })));
      return;
    }
    corpo.replaceChildren(filtrando
      ? vazio({ icone: ICONES.busca, titulo: 'Nenhum cliente encontrado', texto: 'Confira o nome ou o CPF/CNPJ digitado, ou cadastre um cliente novo.',
        acoes: [h('a', { class: 'btn', href: novoCliente }, icone(ICONES.mais), 'Novo cliente')] })
      : vazio({ peca: 'clientes', titulo: 'Seus clientes aparecem aqui', texto: 'Cadastre uma vez e, nas próximas notas, é só escolher. Com o CNPJ, buscamos os dados na Receita.',
        acoes: [h('a', { class: 'btn btn-primario', href: novoCliente }, icone(ICONES.mais), 'Novo cliente')] }));
  }

  // Nome: filtra no aparelho. CPF/CNPJ (3+ dígitos): o servidor compara o documento completo.
  let espera;
  function mostrar(q = '') {
    const t = semAcento(q).trim();
    clearTimeout(espera);
    if (!t) return exibir(clientes, false);
    const digitos = t.replace(/[^0-9a-z]/g, '');
    const porDocumento = /\d{3}/.test(t.replace(/\D/g, ''));
    if ((porDocumento || cortada) && navigator.onLine) {
      // Enquanto o servidor não responde, o que está no aparelho já aparece (só na busca por nome).
      if (!porDocumento) filtrarAqui(t, digitos);
      espera = setTimeout(async () => {
        try { const r = await api('GET', `/api/clientes?q=${encodeURIComponent(q)}`); if (busca.entrada.value === q) exibir(r.clientes, true); } catch { /* mantém a lista */ }
      }, 300);
      return;
    }
    filtrarAqui(t, digitos);
  }
  function filtrarAqui(t, digitos) {
    exibir(clientes.filter((c) => semAcento(c.nome).includes(t) || (digitos.length >= 3 && semAcento(c.documentoExibicao).replace(/[^0-9a-z]/g, '').includes(digitos))), true);
  }

  const busca = campo({
    rotulo: 'Pesquisar clientes', rotuloOculto: true,
    atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar por nome, CPF ou CNPJ' },
    oninput: (e) => mostrar(e.target.value),
  });
  busca.classList.add('busca-icone');
  mostrar();
  return {
    titulo: para ? 'Escolher cliente' : 'Clientes', aba: 'clientes', voltar: !!para,
    // Lista vazia já oferece "Novo cliente" no meio dela: não repete na abertura.
    abertura: { tipo: 'lista', peca: 'clientes', acoes: clientes.length ? [h('a', { class: 'btn', href: novoCliente }, icone(ICONES.mais), 'Novo cliente')] : [] },
    node: folha({ classe: 'folha-lista', atributos: { 'aria-label': 'Clientes' } },
      h('div', { class: 'ferramentas' }, busca),
      corpo,
      clientes.length ? h('footer', { class: 'folha-rodape rodape-lista' }, contador) : null),
  };
}

export async function formulario({ id }, query) {
  const para = query.para;
  let c = { tipo: 'CPF', documento: '', nome: '', email: '', fone: '', endereco: null };
  if (id) c = (await api('GET', `/api/clientes/${id}`)).cliente;
  const end = c.endereco || {};
  const mun = end.municipioIbge ? await municipioPorCodigo(end.municipioIbge) : null;

  const doc = campo({
    rotulo: 'CPF ou CNPJ', valor: mascaraDocumento(c.documento),
    atributos: { inputmode: 'text', autocomplete: 'off', autocapitalize: 'characters', required: true },
    oninput: (e) => { e.target.value = mascaraDocumento(e.target.value); atualizarEndereco(); },
  });
  const nome = campo({ rotulo: 'Nome ou razão social', valor: c.nome, atributos: { autocomplete: 'off', required: true, maxlength: 300 } });
  nome.classList.add('largo'); // razão social pode ter 150 caracteres: a linha inteira
  const email = campo({ rotulo: 'E-mail', ajuda: 'Opcional', tipo: 'email', valor: c.email || '', atributos: { inputmode: 'email', maxlength: 80 } });
  const fone = campo({ rotulo: 'Telefone', ajuda: 'Opcional. DDD + número', tipo: 'tel', valor: c.fone || '', atributos: { inputmode: 'tel', maxlength: 20 } });
  const cep = campo({ rotulo: 'CEP', valor: end.cep || '', atributos: { inputmode: 'numeric', maxlength: 9, autocomplete: 'postal-code' } });
  let municipioIbge = end.municipioIbge || '';
  const municipio = buscaComSugestoes({
    rotulo: 'Cidade', placeholder: 'Digite o nome da cidade', valorInicial: mun ? `${mun.nome} - ${mun.uf}` : '',
    buscar: buscarMunicipio, formatar: (m) => `${m.nome} - ${m.uf}`,
    aoEscolher: (m, cmp) => { municipioIbge = m.ibge; cmp.entrada.value = `${m.nome} - ${m.uf}`; },
  });
  municipio.entrada.addEventListener('input', () => { municipioIbge = ''; });
  const logradouro = campo({ rotulo: 'Rua / avenida', valor: end.logradouro || '', atributos: { autocomplete: 'address-line1', maxlength: 255 } });
  const numero = campo({ rotulo: 'Número', valor: end.numero || '', atributos: { maxlength: 60 } });
  const complemento = campo({ rotulo: 'Complemento', ajuda: 'Opcional', valor: end.complemento || '', atributos: { maxlength: 156 } });
  const bairro = campo({ rotulo: 'Bairro', valor: end.bairro || '', atributos: { maxlength: 60 } });

  const blocoEndereco = h('details', { class: 'ficha-endereco', open: !!c.endereco },
    h('summary', {}, 'Endereço'),
    h('p', { class: 'suave', id: 'endereco-ajuda' }, ''),
    h('div', { class: 'linha' }, cep, numero), municipio, logradouro, complemento, bairro);
  function atualizarEndereco() {
    const cnpj = doc.entrada.value.replace(/[^0-9A-Z]/gi, '').length > 11;
    blocoEndereco.querySelector('#endereco-ajuda').textContent = cnpj
      ? 'Obrigatório para CNPJ (a Receita exige o endereço do cliente empresa).'
      : 'Opcional para CPF, salvo quando o serviço exigir.';
    if (cnpj) blocoEndereco.open = true;
  }
  atualizarEndereco();

  // CNPJ completo: nome, contato e endereço vêm da base pública da Receita.
  // Lembra o que veio da consulta: ao corrigir o CNPJ, e-mail e telefone da empresa errada são trocados.
  const preenchido = { email: null, fone: null, nome: null, endereco: null, cnpj: null };
  const camposEndereco = () => [cep, numero, logradouro, complemento, bairro, municipio];
  const trocarSeAutomatico = (cmp, chave, valor) => {
    if (!cmp.entrada.value || cmp.entrada.value === preenchido[chave]) { cmp.entrada.value = valor || ''; preenchido[chave] = cmp.entrada.value || null; }
  };
  const consulta = consultaAutomatica(doc.entrada, {
    inicial: c.tipo === 'CNPJ' ? c.documento : null,
    aoFalhar: (_, cnpjFalhou) => {
      if (cnpjFalhou && cnpjFalhou === preenchido.cnpj) return;
      preenchido.cnpj = null;
      if (preenchido.nome && nome.entrada.value === preenchido.nome) nome.entrada.value = '';
      for (const [cmp, k] of [[email, 'email'], [fone, 'fone']]) if (preenchido[k] && cmp.entrada.value === preenchido[k]) { cmp.entrada.value = ''; preenchido[k] = null; }
      // Do endereço, só sai o que ainda é exatamente o que a consulta trouxe; o digitado à mão fica.
      if (preenchido.endereco) {
        camposEndereco().forEach((cmp, i) => { if (cmp.entrada.value === preenchido.endereco.valores[i]) cmp.entrada.value = ''; });
        if (municipioIbge === preenchido.endereco.municipioIbge && !municipio.entrada.value) municipioIbge = '';
        preenchido.endereco = null;
      }
      preenchido.nome = null;
    },
    aoEncontrar: async (d, cnpjAchado) => {
      preenchido.cnpj = cnpjAchado;
      nome.entrada.value = d.razaoSocial;
      preenchido.nome = d.razaoSocial;
      trocarSeAutomatico(email, 'email', d.email);
      trocarSeAutomatico(fone, 'fone', d.fone);
      const e = d.endereco || {};
      cep.entrada.value = e.cep || '';
      numero.entrada.value = e.numero || '';
      logradouro.entrada.value = e.logradouro || '';
      complemento.entrada.value = e.complemento || '';
      bairro.entrada.value = e.bairro || '';
      municipioIbge = e.municipioIbge || '';
      const m = municipioIbge ? await municipioPorCodigo(municipioIbge) : null;
      municipio.entrada.value = m ? `${m.nome} - ${m.uf}` : '';
      preenchido.endereco = { valores: camposEndereco().map((cmp) => cmp.entrada.value), municipioIbge };
      blocoEndereco.open = true;
    },
  });

  const erroGeral = h('p', { class: 'erro-campo', role: 'alert', tabindex: '-1', hidden: true });
  const salvar = h('button', { class: 'btn btn-primario', type: 'submit' }, para ? 'Salvar e usar na nota' : 'Salvar cliente');
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      salvar.disabled = true;
      erroGeral.hidden = true;
      for (const x of camposEndereco()) x.erro?.('');
      const temEndereco = [cep, logradouro, numero, bairro].some((x) => x.entrada.value.trim()) || municipioIbge;
      const corpo = {
        documento: doc.entrada.value, nome: nome.entrada.value, email: email.entrada.value, fone: fone.entrada.value,
        endereco: temEndereco ? { cep: cep.entrada.value, municipioIbge, logradouro: logradouro.entrada.value, numero: numero.entrada.value, complemento: complemento.entrada.value, bairro: bairro.entrada.value } : null,
        // A tela não mostra a inscrição municipal: volta como veio, e só para o mesmo CPF/CNPJ.
        inscricaoMunicipal: doc.entrada.value.toUpperCase().replace(/[^0-9A-Z]/g, '') === c.documento ? c.inscricaoMunicipal : null,
      };
      try {
        const r = await api(id ? 'PUT' : 'POST', id ? `/api/clientes/${id}` : '/api/clientes', corpo);
        aviso('Cliente salvo.');
        if (para) {
          await aplicar(para, { clienteId: r.cliente.id }, { cliente: { nome: r.cliente.nome, documentoExibicao: r.cliente.documentoExibicao, tipo: r.cliente.tipo } });
          ir(`/nota/${para}`, { substituir: true });
        } else history.back();
      } catch (err) {
        if (err instanceof ErroApi && err.dados?.campos) {
          const cmp = err.dados.campos;
          mostrarErros({ documento: doc, nome, email, fone }, cmp);
          if (cmp.endereco) {
            blocoEndereco.open = true; erroGeral.textContent = cmp.endereco; erroGeral.hidden = false;
            // Marca o que falta (ou está incompleto) e leva até o primeiro.
            const falta = [[cep, cep.entrada.value.replace(/\D/g, '').length !== 8, 'Informe o CEP com 8 números.'],
              [numero, !numero.entrada.value.trim(), 'Informe o número.'], [municipio, !municipioIbge, 'Escolha a cidade na lista.'],
              [logradouro, !logradouro.entrada.value.trim(), 'Informe a rua.'], [bairro, !bairro.entrada.value.trim(), 'Informe o bairro.']].filter(([, vazio]) => vazio);
            for (const [x, , texto] of falta) x.erro?.(texto);
            if (!['documento', 'nome', 'email', 'fone'].some((k) => cmp[k])) falta[0]?.[0].entrada.focus();
          }
        } else if (err instanceof ErroApi && err.status === 409 && err.dados?.clienteId) {
          erroGeral.replaceChildren(err.message, ' ', h('a', { href: `#/clientes/${err.dados.clienteId}` }, 'Abrir cadastro'));
          erroGeral.hidden = false;
          erroGeral.focus();
        } else {
          erroGeral.textContent = err.status === 0 ? 'Sem internet: o cadastro de clientes precisa de conexão.' : err.message;
          erroGeral.hidden = false;
          erroGeral.focus();
        }
      } finally {
        salvar.disabled = false;
        // Desabilitar o botão focado joga o foco para o topo da página: devolve.
        if (document.activeElement === document.body && salvar.isConnected) salvar.focus();
      }
    },
  }, doc, consulta, nome, email, fone, blocoEndereco, erroGeral);

  const excluir = id ? h('button', {
    class: 'btn btn-texto btn-perigo ficha-excluir', type: 'button',
    onclick: async () => {
      if (!confirm(`Excluir o cliente "${c.nome}"? As notas já emitidas não são afetadas.`)) return;
      limparAvisoErro();
      try { await api('DELETE', `/api/clientes/${id}`); aviso('Cliente excluído.'); history.back(); } catch (e) { avisoErro(e.status === 0 ? 'Sem internet: excluir precisa de conexão.' : e.message); }
    },
  }, 'Excluir cliente') : null;

  form.append(h('div', { class: 'rodape-fixo ficha-rodape' }, salvar, excluir));

  // Vindo de um erro da nota: abre o endereço ou põe o cursor no campo que corrige.
  if (query.campo === 'endereco') { blocoEndereco.open = true; levarAoCampo(cep.entrada); } else if (query.campo === 'documento') levarAoCampo(doc.entrada);
  else if (query.campo === 'email') levarAoCampo(email.entrada); else if (query.campo === 'fone') levarAoCampo(fone.entrada);

  return { titulo: id ? 'Editar cliente' : 'Novo cliente', tarefa: true, aba: 'clientes', voltar: true,
    node: folha({ classe: 'ficha', atributos: { 'aria-label': 'Ficha do cliente' } }, form) };
}
