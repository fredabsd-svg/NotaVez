// CT-e (frete rodoviário): formulário, configuração e conferência. Pergunta o mínimo; CFOP, percurso e a condição de quem paga
// são deduzidos pelo servidor. O que é raro fica em "Mais opções".
import { h, campo, moeda, mascaraDocumento, buscaComSugestoes, lerValor, folha, data, chaveFormatada } from '../ui.js';
import { api } from '../api.js';
import { buscarMunicipio, municipioPorCodigo } from '../store.js';
import { consultaAutomatica } from '../cnpj.js';
import { camposEndereco, comPrefixo, paraDigitar } from './sefaz.js';

const SITUACOES = [['00', 'Tributado normalmente (00)'], ['20', 'Com redução da base (20)'], ['40', 'Isento (40)'], ['41', 'Não tributado (41)'], ['51', 'Diferido (51)'], ['60', 'Substituição tributária: imposto retido do contratante (60)'], ['90', 'Outros (90)']];
const RAMOS = [['', 'Escolha…'], ['industria', 'Indústria'], ['comercio', 'Comércio'], ['transportadora', 'Transportadora'], ['comunicacao', 'Comunicação'], ['energia', 'Energia elétrica'], ['rural', 'Produtor rural']];
const PAGADORES = [['', 'Escolha…'], ['remetente', 'O remetente (quem envia)'], ['destinatario', 'O destinatário (quem recebe)'], ['outro', 'Outra empresa ou pessoa']];
const parteVazia = () => ({ documento: '', nome: '', ie: '', fone: '', email: '', endereco: {} });
const pct = (v) => String(v ?? '').replace('.', ',');
const quilos = (v) => (/^\d+\.\d{4}$/.test(v ?? '') ? Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 4 }) : v ?? '');
const chavesDe = (t) => t.split(/[\n;,]+/).map((x) => x.toUpperCase().replace(/[^0-9A-Z]/g, '')).filter(Boolean)
  .flatMap((c) => (c.length > 44 && c.length % 44 === 0 ? c.match(/.{44}/g) : [c]));
// Só para a contagem na tela; quem decide é o servidor.
function chaveOk(c) {
  if (!/^\d{6}[0-9A-Z]{12}\d{26}$/.test(c) || c.slice(20, 22) !== '55') return false;
  let soma = 0; let peso = 2;
  for (let i = 42; i >= 0; i--) { soma += (c.charCodeAt(i) - 48) * peso; peso = peso === 9 ? 2 : peso + 1; }
  return Number(c[43]) === (soma % 11 < 2 ? 0 : 11 - (soma % 11));
}
const opcional = (titulo, aberto, ...nos) => h('details', { class: 'folha', open: aberto || null }, h('summary', {}, titulo), h('div', { class: 'folha-corpo' }, nos));

// Uma pessoa do frete (remetente, destinatário…): CNPJ ou cliente salvo preenchem o resto.
async function blocoPessoa(p, aoMudar) {
  const dados = { ...parteVazia(), ...p };
  const doc = campo({ rotulo: 'CPF ou CNPJ', valor: mascaraDocumento(dados.documento), atributos: { maxlength: 18, autocomplete: 'off', autocapitalize: 'characters' },
    oninput: (e) => { e.target.value = mascaraDocumento(e.target.value); } });
  const nome = campo({ rotulo: 'Nome ou razão social', valor: dados.nome, atributos: { maxlength: 60, autocomplete: 'off' } });
  const ie = campo({ rotulo: 'Inscrição estadual', ajuda: 'Só se tiver. Isento de inscrição: escreva ISENTO.', valor: dados.ie, atributos: { maxlength: 18, autocomplete: 'off' } });
  const fone = campo({ rotulo: 'Telefone', ajuda: 'Opcional.', valor: dados.fone, tipo: 'tel', atributos: { maxlength: 15 } });
  const email = campo({ rotulo: 'E-mail', ajuda: 'Opcional.', valor: dados.email, tipo: 'email', atributos: { maxlength: 60 } });
  let end = await camposEndereco(dados.endereco || {});
  const lugar = h('div', {}, end.nos);
  const trocarEndereco = async (e) => { end = await camposEndereco(e || {}); lugar.replaceChildren(...end.nos); aoMudar(); };
  const salvo = buscaComSugestoes({
    rotulo: 'Usar um cliente salvo', ajuda: 'Opcional. Digite o nome ou o documento.',
    buscar: async (q) => (q.trim().length < 2 ? [] : (await api('GET', `/api/clientes?q=${encodeURIComponent(q.trim())}`).catch(() => ({ clientes: [] }))).clientes.slice(0, 8)),
    formatar: (c) => `${c.nome} (${c.documentoExibicao})`,
    aoEscolher: async (c, cmp) => {
      cmp.entrada.value = '';
      const { cliente } = await api('GET', `/api/clientes/${encodeURIComponent(c.id)}`);
      doc.entrada.value = mascaraDocumento(cliente.documento); nome.entrada.value = cliente.nome.slice(0, 60);
      fone.entrada.value = cliente.fone || ''; email.entrada.value = cliente.email || '';
      await trocarEndereco(cliente.endereco);
    },
  });
  const consulta = consultaAutomatica(doc.entrada, { inicial: dados.documento, aoEncontrar: async (d) => {
    nome.entrada.value = (d.razaoSocial || '').slice(0, 60);
    await trocarEndereco(d.endereco);
  } });
  return {
    nos: [salvo, doc, consulta, nome, ie, lugar, h('div', { class: 'linha' }, fone, email)],
    campos: (prefixo) => ({ ...comPrefixo(prefixo, { documento: doc, nome, ie, fone, email }), ...comPrefixo(`${prefixo}.endereco`, end.campos) }),
    ie: () => ie.entrada.value.trim(),
    uf: () => end.ler().municipioIbge.slice(0, 2),
    ler: () => ({ documento: doc.entrada.value, nome: nome.entrada.value, ie: ie.entrada.value, fone: fone.entrada.value, email: email.entrada.value, endereco: end.ler() }),
  };
}

// Cidade opcional (quando o frete não começa ou não termina no endereço das partes).
async function campoCidade(rotulo, ajuda, ibge) {
  let codigo = ibge || '';
  const m = codigo ? await municipioPorCodigo(codigo) : null;
  const c = buscaComSugestoes({ rotulo, ajuda, valorInicial: m ? `${m.nome} - ${m.uf}` : '', buscar: buscarMunicipio, formatar: (x) => `${x.nome} - ${x.uf}`,
    aoEscolher: (x, cmp) => { codigo = x.ibge; cmp.entrada.value = `${x.nome} - ${x.uf}`; } });
  c.entrada.addEventListener('input', () => { codigo = ''; });
  return { c, ler: () => codigo };
}

export default {
  codigo: '57', artigo: 'o', nome: 'CT-e', nomeLongo: 'Conhecimento de Transporte Eletrônico', nomeLista: 'CT-e emitidos',
  paraQue: 'frete (transporte de carga)',
  explicacao: 'Para transportadoras: o documento de cada frete rodoviário, emitido antes de a carga sair.',
  precisa: 'A empresa precisa de inscrição estadual, atividade de transporte de carga, RNTRC na ANTT e credenciamento para CT-e na SEFAZ do estado.',
  rotuloDestinatario: 'Quem paga o frete', semDestinatario: 'Ainda sem pagador', rotuloValor: 'Valor do frete', verPdf: 'Ver DACTE',
  sobreCancelar: 'O prazo é de 7 dias. Se houver MDF-e para este CT-e, cancele o MDF-e antes. Depois que a carga circulou ou houve comprovante de entrega, a SEFAZ recusa.',

  novo: () => ({ pagador: '', atividade: '', documentos: { tipo: 'nfe', chaves: [], declaracao: {} }, frete: { valor: '', componentes: [] }, carga: {}, icms: {}, difal: {} }),

  async configuracao(dados, { emitente }) {
    const d = dados || {}; const i = d.icms || {};
    const rntrc = campo({ rotulo: 'RNTRC', ajuda: 'Registro da transportadora na ANTT: são 8 números.', valor: d.rntrc || '', atributos: { inputmode: 'numeric', maxlength: 9 } });
    const cst = campo({ rotulo: 'Situação do ICMS mais comum', ajuda: 'O contador confirma.', valor: i.cst || '', opcoes: [['', 'Escolha…'], ...SITUACOES] });
    const interna = campo({ rotulo: 'ICMS dentro do estado (%)', ajuda: 'Alíquota do frete que começa e termina no estado. Confira com o contador.', valor: pct(i.aliqInterna), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const inter = campo({ rotulo: 'ICMS para outro estado (%)', ajuda: 'Costuma ser 12 ou 7, conforme o destino. Dá para trocar em cada CT-e.', valor: pct(i.aliqInterestadual), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const red = campo({ rotulo: 'Redução da base (%)', ajuda: 'Só para a situação 20.', valor: pct(i.reducao), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const ben = campo({ rotulo: 'Código do benefício fiscal', ajuda: 'Opcional. Só se o estado exigir (8 ou 10 caracteres).', valor: i.beneficio || '', atributos: { maxlength: 10 } });
    const obs = campo({ rotulo: 'Observação em todos os CT-e', ajuda: 'Opcional. Ex.: a frase do Simples Nacional que o contador indicar.', area: true, valor: d.observacao || '', atributos: { maxlength: 400, rows: 2 } });
    const normal = ['2', '3'].includes(emitente?.crt);
    return {
      nos: [rntrc, h('details', { open: normal || null }, h('summary', {}, 'ICMS (só para Regime Normal ou excesso de sublimite)'), cst, h('div', { class: 'linha' }, interna, inter), red, ben), obs],
      campos: { rntrc, observacao: obs, 'icms.cst': cst, 'icms.aliqInterna': interna, 'icms.aliqInterestadual': inter, 'icms.reducao': red, 'icms.beneficio': ben },
      ler: () => ({ rntrc: rntrc.entrada.value, observacao: obs.entrada.value, icms: { cst: cst.entrada.value, aliqInterna: interna.entrada.value, aliqInterestadual: inter.entrada.value, reducao: red.entrada.value, beneficio: ben.entrada.value } }),
    };
  },

  async formulario(rascunho, { emitente, aoMudar }) {
    const r = rascunho || {}; const docs = r.documentos || {}; const dec = docs.declaracao || {};
    const carga = r.carga || {}; const icms = r.icms || {}; const difal = r.difal || {};
    const crt = emitente?.crt;
    let pronto = false;
    const mudou = () => { if (pronto) { atualizar(); aoMudar(); } };

    const pessoas = {};
    for (const papel of ['remetente', 'destinatario', 'outro', 'expedidor', 'recebedor']) pessoas[papel] = await blocoPessoa(r[papel], mudou);
    const [inicio, fim] = [await campoCidade('Cidade onde o frete começa', 'Deixe em branco para usar a cidade do remetente (ou do expedidor).', r.inicioIbge),
      await campoCidade('Cidade onde o frete termina', 'Deixe em branco para usar a cidade do destinatário (ou do recebedor).', r.fimIbge)];

    const pagador = campo({ rotulo: 'Quem paga o frete?', valor: r.pagador || '', opcoes: PAGADORES });
    const atividade = campo({ rotulo: 'Ramo de quem paga o frete', ajuda: 'Define o código fiscal (CFOP).', valor: r.atividade || '', opcoes: RAMOS });
    const folhaOutro = folha({ titulo: 'Quem paga o frete' }, h('div', { class: 'folha-corpo' }, pessoas.outro.nos));

    const tipoDoc = campo({ rotulo: 'O que acompanha a carga', valor: docs.tipo || 'nfe', opcoes: [['nfe', 'Nota fiscal eletrônica (NF-e)'], ['declaracao', 'Sem nota fiscal (declaração)']] });
    const chaves = campo({ rotulo: 'Chaves de acesso das NF-e', ajuda: 'Cole as 44 posições de cada nota, uma por linha. Todas do mesmo emitente.', area: true, valor: (docs.chaves || []).join('\n'), atributos: { rows: 4, spellcheck: 'false', autocomplete: 'off' } });
    const contagem = h('p', { class: 'suave', role: 'status' });
    const descricao = campo({ rotulo: 'Descrição do documento', ajuda: 'Ex.: declaração de conteúdo.', valor: dec.descricao || '', atributos: { maxlength: 100 } });
    const numeroDoc = campo({ rotulo: 'Número do documento', ajuda: 'Opcional.', valor: dec.numero || '', atributos: { maxlength: 20 } });
    const dataDoc = campo({ rotulo: 'Data do documento', ajuda: 'Opcional.', tipo: 'date', valor: dec.data || '' });
    const valorDoc = campo({ rotulo: 'Valor do documento (R$)', ajuda: 'Opcional.', valor: paraDigitar(dec.valor), atributos: { inputmode: 'decimal' } });
    const semNota = h('div', {}, descricao, h('div', { class: 'linha' }, numeroDoc, dataDoc), valorDoc);
    const comNota = h('div', {}, chaves, contagem);

    const vCarga = campo({ rotulo: 'Valor da mercadoria (R$)', valor: paraDigitar(carga.valor), atributos: { inputmode: 'decimal' } });
    const produto = campo({ rotulo: 'Produto principal', ajuda: 'Ex.: alimentos, cimento, móveis.', valor: carga.produto || '', atributos: { maxlength: 60 } });
    const pesoBruto = campo({ rotulo: 'Peso bruto (kg)', valor: quilos(carga.peso), atributos: { inputmode: 'decimal', maxlength: 20 } });
    const volumes = campo({ rotulo: 'Volumes', ajuda: 'Opcional.', valor: carga.volumes || '', atributos: { inputmode: 'numeric', maxlength: 9 } });
    const outras = campo({ rotulo: 'Cuidados da carga', ajuda: 'Opcional. Ex.: refrigerada, frágil.', valor: carga.outras || '', atributos: { maxlength: 30 } });

    const frete = campo({ rotulo: 'Valor do frete (R$)', valor: paraDigitar(r.frete?.valor), atributos: { inputmode: 'decimal' } });
    const total = h('p', { class: 'suave', role: 'status' });
    const lista = h('ul', { class: 'lista-simples' });
    let extras = [];
    const renumerar = () => extras.forEach((x, i) => { x.tirar.setAttribute('aria-label', `Remover o valor ${i + 1}`); });
    const incluir = (c = {}) => {
      const x = { nome: campo({ rotulo: 'Nome', ajuda: 'Ex.: PEDAGIO, GRIS, SEGURO.', valor: c.nome || '', atributos: { maxlength: 15 } }), valor: campo({ rotulo: 'Valor (R$)', valor: paraDigitar(c.valor), atributos: { inputmode: 'decimal' } }) };
      x.tirar = h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: () => { extras = extras.filter((y) => y !== x); x.li.remove(); renumerar(); mudou(); botaoMais.focus(); } }, 'Remover');
      x.li = h('li', {}, h('div', { class: 'linha' }, x.nome, x.valor), x.tirar);
      extras.push(x); lista.append(x.li); renumerar();
    };
    const botaoMais = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { incluir(); extras.at(-1).nome.entrada.focus(); mudou(); } }, 'Acrescentar pedágio, GRIS ou outro valor');
    for (const c of r.frete?.componentes || []) incluir(c);

    const cst = campo({ rotulo: 'Situação do ICMS neste CT-e', valor: icms.cst || '', opcoes: [['', 'A da configuração'], ...SITUACOES] });
    const aliq = campo({ rotulo: 'Alíquota do ICMS neste CT-e (%)', ajuda: 'Em branco, usa a da configuração.', valor: pct(icms.aliquota), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const red = campo({ rotulo: 'Redução da base (%)', ajuda: 'Opcional.', valor: pct(icms.reducao), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const ben = campo({ rotulo: 'Código do benefício', ajuda: 'Opcional.', valor: icms.beneficio || '', atributos: { maxlength: 10 } });
    const observacao = campo({ rotulo: 'Observação', ajuda: 'Opcional. Sai no DACTE.', area: true, valor: r.observacao || '', atributos: { maxlength: 1500, rows: 3 } });

    const naoSeAplica = h('input', { type: 'checkbox', id: 'cte-sem-difal' });
    naoSeAplica.checked = difal.naoSeAplica === true;
    const interna = campo({ rotulo: 'Alíquota interna do estado de destino (%)', valor: pct(difal.aliqInterna), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const fcp = campo({ rotulo: 'Adicional de combate à pobreza do destino (%)', ajuda: 'Se não houver, 0.', valor: pct(difal.fcp), atributos: { inputmode: 'decimal', maxlength: 6 } });
    const folhaDifal = folha({ titulo: 'Diferencial de alíquota (DIFAL)' }, h('div', { class: 'folha-corpo' },
      h('p', { class: 'suave' }, 'Este frete vai para outro estado e quem paga não é contribuinte do ICMS. Informe os dados do destino ou marque que não se aplica.'),
      h('label', { class: 'caixa', for: 'cte-sem-difal' }, naoSeAplica, h('span', {}, 'Não se aplica (o contador confirmou)')), interna, fcp));

    const folhaExp = opcional('Mais opções: quem entrega e quem recebe no lugar das partes', !!(r.expedidor || r.recebedor),
      h('p', { class: 'suave' }, 'Só se a carga sai de outro lugar (expedidor) ou é entregue a outra pessoa (recebedor).'),
      h('h3', {}, 'Expedidor'), pessoas.expedidor.nos, h('h3', {}, 'Recebedor'), pessoas.recebedor.nos);
    const maisOpcoes = opcional('Mais opções: percurso, imposto e observação', !!(r.inicioIbge || r.fimIbge || r.observacao || icms.cst || icms.aliquota),
      inicio.c, fim.c, outras, ['2', '3'].includes(crt) ? [cst, aliq, h('div', { class: 'linha' }, red, ben)] : null, observacao);

    function atualizar() {
      const quem = pagador.entrada.value;
      folhaOutro.hidden = quem !== 'outro';
      const ie = quem ? pessoas[quem].ie() : '';
      atividade.hidden = !/\d/.test(ie);
      const nfe = tipoDoc.entrada.value === 'nfe';
      comNota.hidden = !nfe; semNota.hidden = nfe;
      const lidas = chavesDe(chaves.entrada.value);
      const ruins = lidas.map((c, i) => (chaveOk(c) ? 0 : i + 1)).filter(Boolean);
      contagem.textContent = !lidas.length ? '' : ruins.length ? `Confira a chave ${ruins.slice(0, 5).join(', ')}: não é uma chave de NF-e válida.` : `${lidas.length} ${lidas.length === 1 ? 'chave conferida' : 'chaves conferidas'}.`;
      const soma = [frete, ...extras.map((x) => x.valor)].reduce((s, c) => s + Math.round(Number(lerValor(c.entrada.value) || 0) * 100), 0);
      total.textContent = `Total do frete: ${moeda(soma / 100)}`;
      const de = inicio.ler().slice(0, 2) || pessoas.expedidor.uf() || pessoas.remetente.uf();
      const para = fim.ler().slice(0, 2) || pessoas.recebedor.uf() || pessoas.destinatario.uf();
      folhaDifal.hidden = !(crt === '3' && de && para && de !== para && quem && !ie);
    }

    const node = h('div', {},
      folha({ titulo: 'Remetente', quieto: 'quem envia a carga' }, h('div', { class: 'folha-corpo' }, pessoas.remetente.nos)),
      folha({ titulo: 'Destinatário', quieto: 'quem recebe a carga' }, h('div', { class: 'folha-corpo' }, pessoas.destinatario.nos)),
      folha({ titulo: 'Pagamento do frete' }, h('div', { class: 'folha-corpo' }, pagador, atividade)),
      folhaOutro,
      folha({ titulo: 'Documentos da carga' }, h('div', { class: 'folha-corpo' }, tipoDoc, comNota, semNota)),
      folha({ titulo: 'Carga' }, h('div', { class: 'folha-corpo' }, produto, vCarga, h('div', { class: 'linha' }, pesoBruto, volumes))),
      folha({ titulo: 'Valor' }, h('div', { class: 'folha-corpo' }, frete, lista, botaoMais, total)),
      folhaDifal, folhaExp, maisOpcoes);
    // Escolha numa lista de sugestões não dispara "input": o clique avisa.
    node.addEventListener('input', mudou);
    node.addEventListener('change', mudou);
    node.addEventListener('click', (e) => { if (e.target.closest('[role="option"]')) mudou(); });
    atualizar();
    pronto = true;

    const vazia = (p) => !Object.values(p.ler()).some((v) => (typeof v === 'object' ? Object.values(v).some(Boolean) : v));
    const parteOuNada = (papel) => (vazia(pessoas[papel]) ? null : pessoas[papel].ler());
    return {
      node,
      campos: () => ({
        pagador, atividade, ...pessoas.remetente.campos('remetente'), ...pessoas.destinatario.campos('destinatario'), ...pessoas.outro.campos('outro'), ...pessoas.expedidor.campos('expedidor'), ...pessoas.recebedor.campos('recebedor'),
        'documentos.chaves': chaves, 'documentos.declaracao.descricao': descricao, 'documentos.declaracao.numero': numeroDoc, 'documentos.declaracao.data': dataDoc, 'documentos.declaracao.valor': valorDoc,
        'carga.valor': vCarga, 'carga.produto': produto, 'carga.peso': pesoBruto, 'carga.volumes': volumes, 'carga.outras': outras,
        'frete.valor': frete, ...Object.fromEntries(extras.flatMap((x, i) => [[`frete.componentes.${i}.nome`, x.nome], [`frete.componentes.${i}.valor`, x.valor]])),
        'icms.cst': cst, 'icms.aliquota': aliq, 'icms.reducao': red, 'icms.beneficio': ben, 'difal.aliqInterna': interna, 'difal.fcp': fcp, inicioIbge: inicio.c, fimIbge: fim.c, observacao,
      }),
      ler: () => ({
        pagador: pagador.entrada.value, atividade: atividade.entrada.value,
        remetente: parteOuNada('remetente'), destinatario: parteOuNada('destinatario'), outro: parteOuNada('outro'), expedidor: parteOuNada('expedidor'), recebedor: parteOuNada('recebedor'),
        documentos: { tipo: tipoDoc.entrada.value, chaves: chavesDe(chaves.entrada.value), declaracao: { descricao: descricao.entrada.value, numero: numeroDoc.entrada.value, data: dataDoc.entrada.value, valor: valorDoc.entrada.value } },
        frete: { valor: frete.entrada.value, componentes: extras.map((x) => ({ nome: x.nome.entrada.value, valor: x.valor.entrada.value })) },
        carga: { valor: vCarga.entrada.value, produto: produto.entrada.value, peso: pesoBruto.entrada.value, volumes: volumes.entrada.value, outras: outras.entrada.value },
        icms: { cst: cst.entrada.value, aliquota: aliq.entrada.value, reducao: red.entrada.value, beneficio: ben.entrada.value },
        difal: { naoSeAplica: naoSeAplica.checked, aliqInterna: interna.entrada.value, fcp: fcp.entrada.value },
        inicioIbge: inicio.ler(), fimIbge: fim.ler(), observacao: observacao.entrada.value,
      }),
    };
  },

  // Tudo o que a pessoa informou, para conferir antes de enviar.
  resumo(r = {}) {
    const par = (rotulo, valor, classe) => (valor ? h('div', { class: classe }, h('dt', {}, rotulo), h('dd', {}, valor)) : null);
    const pessoa = (p) => {
      if (!p) return null;
      const e = p.endereco || {};
      const cidade = h('span', {});
      if (e.municipioIbge) municipioPorCodigo(e.municipioIbge).then((m) => { if (m) cidade.textContent = ` - ${m.nome}/${m.uf}`; }, () => {});
      return [h('strong', {}, p.nome || 'Sem nome'), h('span', { class: 'nota-sub' }, `${mascaraDocumento(p.documento)}${p.ie ? ` · IE ${p.ie}` : ' · sem inscrição estadual'}`),
        h('span', { class: 'nota-sub' }, [e.logradouro, e.numero, e.complemento, e.bairro].filter(Boolean).join(', '), cidade)];
    };
    const docs = r.documentos || {}; const dec = docs.declaracao || {}; const c = r.carga || {};
    const quem = { remetente: 'O remetente', destinatario: 'O destinatário', outro: 'Outra empresa ou pessoa' }[r.pagador];
    const icms = r.icms || {}; const difal = r.difal || {};
    const cidade = (ibge) => { if (!ibge) return null; const s = h('span', {}, ibge); municipioPorCodigo(ibge).then((m) => { if (m) s.textContent = `${m.nome}/${m.uf}`; }, () => {}); return s; };
    return h('dl', { class: 'registro' },
      par('Remetente', pessoa(r.remetente), 'largo'), par('Destinatário', pessoa(r.destinatario), 'largo'),
      par('Quem paga o frete', quem), r.pagador === 'outro' ? par('Pagador', pessoa(r.outro), 'largo') : null,
      par('Expedidor', pessoa(r.expedidor), 'largo'), par('Recebedor', pessoa(r.recebedor), 'largo'),
      par('Início do frete', cidade(r.inicioIbge)), par('Fim do frete', cidade(r.fimIbge)),
      docs.tipo === 'declaracao'
        ? par('Sem nota fiscal', [dec.descricao, dec.numero && ` nº ${dec.numero}`, dec.data && ` de ${data(dec.data)}`, dec.valor && ` · ${moeda(dec.valor)}`].filter(Boolean).join(''), 'largo')
        : par(`NF-e (${(docs.chaves || []).length})`, h('ul', { class: 'lista-simples' }, (docs.chaves || []).map((x) => h('li', {}, h('span', { class: 'chave' }, chaveFormatada(x))))), 'largo'),
      par('Produto principal', c.produto), par('Valor da mercadoria', c.valor ? moeda(c.valor) : null), par('Peso bruto', c.peso ? `${quilos(c.peso)} kg` : null), par('Volumes', c.volumes), par('Cuidados', c.outras),
      par('Frete', r.frete?.valor ? moeda(r.frete.valor) : null), (r.frete?.componentes || []).map((x) => par(x.nome, moeda(x.valor))),
      par('ICMS desta nota', [icms.cst && `situação ${icms.cst}`, icms.aliquota && `alíquota ${pct(icms.aliquota)}%`, icms.reducao && `redução ${pct(icms.reducao)}%`, icms.beneficio && `benefício ${icms.beneficio}`].filter(Boolean).join(', ')),
      par('DIFAL', difal.naoSeAplica ? 'Marcado como não se aplica' : difal.aliqInterna ? `Destino ${pct(difal.aliqInterna)}% · FCP ${pct(difal.fcp)}%` : null),
      par('Observação', r.observacao, 'largo'));
  },
};
