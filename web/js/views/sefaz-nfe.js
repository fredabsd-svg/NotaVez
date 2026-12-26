// NF-e (modelo 55): nota de produto para empresa ou pessoa, dentro ou fora do estado, devolução e outras saídas. O CFOP, a
// alíquota entre estados e o DIFAL saem do servidor; aqui só se pergunta o que ele não tem como saber.
import { h, campo, moeda, data, buscaComSugestoes, folha, semAcento, mascaraDocumento, aviso, chaveFormatada } from '../ui.js';
import { api } from '../api.js';
import { municipioPorCodigo } from '../store.js';
import { consultaAutomatica } from '../cnpj.js';
import { camposEndereco, comPrefixo } from './sefaz.js';
import nfce, { centavos, comVirgula, curto, decimal, dinheiro, emDinheiro, emNumero, ligado, mercadoria, nomeDe, simples, valorDoItem } from './sefaz-nfce.js';

const OPERACOES = [['venda', 'Venda'], ['devolucao_compra', 'Devolução de compra, para o fornecedor'], ['devolucao_venda', 'Devolução de venda, de cliente que não emite nota'], ['outra', 'Outra saída (conserto, brinde, demonstração…)']];
const SAIDAS = [['', 'Escolha'], ['915', 'Remessa para conserto'], ['916', 'Retorno de conserto'], ['912', 'Remessa para demonstração'], ['913', 'Retorno de demonstração'], ['910', 'Bonificação, doação ou brinde'],
  ['911', 'Amostra grátis'], ['908', 'Remessa em comodato'], ['909', 'Retorno de comodato'], ['949', 'Outra saída']];
const CONTRIBUINTE = [['', 'Escolha'], ['1', 'Sim, tem inscrição estadual'], ['9', 'Não (pessoa ou empresa sem inscrição)'], ['2', 'É isento de inscrição (raro)']];
const PRESENCA = [['9', 'À distância (telefone, mensagem, representante…)'], ['1', 'Presencial'], ['2', 'Internet'], ['3', 'Teleatendimento']];
const FRETE = [['9', 'Sem transporte'], ['0', 'Por conta de quem vende (CIF)'], ['1', 'Por conta do cliente (FOB)'], ['3', 'Veículo próprio de quem vende'], ['4', 'Veículo próprio do cliente'], ['2', 'Por conta de terceiros']];
const FORMAS = [['17', 'Pix'], ['15', 'Boleto'], ['01', 'Dinheiro'], ['18', 'Transferência'], ['03', 'Cartão de crédito'], ['04', 'Cartão de débito'], ['16', 'Depósito'], ['14', 'Duplicata'], ['05', 'Crédito da loja'], ['02', 'Cheque'], ['99', 'Outros']];
const IPI = [['', 'Não se aplica'], ['50', '50 - Tributado'], ['51', '51 - Alíquota zero'], ['52', '52 - Isento'], ['53', '53 - Não tributado'], ['54', '54 - Imune'], ['55', '55 - Suspenso'], ['99', '99 - Outras saídas']];
const devolucao = (r) => r.operacao === 'devolucao_compra' || r.operacao === 'devolucao_venda';
const semPagamento = (r) => r.operacao !== 'venda';
const totalDe = (r) => (r.itens || []).reduce((s, i) => {
  const base = valorDoItem(i) - centavos(i.desconto);
  return s + base + (devolucao(r) ? centavos(i.ipiDevolvido) : 0) + (['50', '99'].includes(i.ipiCst) ? Math.round((base * Number(i.ipiAliquota || 0)) / 100) : 0);
}, 0) + centavos(r.frete) + centavos(r.seguro) + centavos(r.outras);

// Mês seguinte no mesmo dia; no mês curto, o último dia ("31/01" → "28/02").
function maisMeses(iso, n) {
  const [a, m, d] = iso.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(a, m - 1 + n, Math.min(d, ultimo))).toISOString().slice(0, 10);
}
const hoje = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

async function formulario(rascunho, { emitente, produtos, aoMudar }) {
  const crt = emitente?.crt || '1';
  const r = structuredClone(rascunho);
  r.operacao ||= 'venda'; r.destinatario ||= {}; r.destinatario.endereco ||= {}; r.itens ||= []; r.transporte ||= { modalidade: '9' }; r.transporte.transportador ||= {}; r.difal ||= {}; r.parcelas ||= []; r.pagamentos ||= [];
  if (!r.pagamentos.length) r.pagamentos.push({ forma: '17' });
  const d = r.destinatario; const t = r.transporte; const q = t.transportador;
  let camposItens = {}; let camposParcelas = {};
  const mudou = () => { atualizar(); aoMudar(); };
  const op = { aoMudar: mudou };

  // ---- operação
  const operacao = ligado(r, 'operacao', { rotulo: 'O que é esta nota?', opcoes: OPERACOES }, { aoMudar: () => { desenharItens(); mudou(); } });
  const saida = ligado(r, 'saida', { rotulo: 'Tipo de saída', opcoes: SAIDAS }, op);
  const referencias = campo({ rotulo: 'Chave da nota de origem', ajuda: 'As 44 posições da nota devolvida. Mais de uma: uma por linha.', area: true, valor: (r.referencias || []).join('\n'), atributos: { rows: 2, spellcheck: 'false', autocomplete: 'off' } });
  referencias.entrada.addEventListener('input', () => { r.referencias = referencias.entrada.value.split(/[\n;,]+/).map((x) => x.trim()).filter(Boolean); referencias.erro(''); mudou(); });

  // ---- cliente
  const documento = ligado(d, 'documento', { rotulo: 'CPF ou CNPJ', atributos: curto(18) }, { ...op, mostrar: (v) => mascaraDocumento(v || '') });
  documento.entrada.addEventListener('input', () => { documento.entrada.value = mascaraDocumento(documento.entrada.value); d.documento = documento.entrada.value; });
  const nome = ligado(d, 'nome', { rotulo: 'Nome ou razão social', atributos: curto(60) }, op);
  const indIEDest = ligado(d, 'indIEDest', { rotulo: 'É contribuinte do ICMS?', ajuda: 'Pessoa física quase sempre é "Não".', opcoes: CONTRIBUINTE }, op);
  const ie = ligado(d, 'ie', { rotulo: 'Inscrição estadual', atributos: curto(18) }, op);
  const uso = h('input', { type: 'checkbox', id: 'nfe-consumidor', checked: r.consumidorFinal === true, onchange: () => { r.consumidorFinal = uso.checked; mudou(); } });
  const blocoUso = h('label', { class: 'caixa', for: 'nfe-consumidor' }, uso, h('span', {}, 'É para uso próprio do cliente, não para revenda'));
  const email = ligado(d, 'email', { rotulo: 'E-mail', ajuda: 'Opcional.', tipo: 'email', atributos: curto(60) }, op);
  const fone = ligado(d, 'fone', { rotulo: 'Telefone', ajuda: 'Opcional.', tipo: 'tel', atributos: curto(15) }, { ...op, converter: (v) => v.replace(/\D/g, '') });
  let end = await camposEndereco(d.endereco);
  const lerEndereco = () => { const novo = end.ler(); if (JSON.stringify(novo) !== JSON.stringify(d.endereco)) { d.endereco = novo; mudou(); } };
  const lugar = h('div', { oninput: lerEndereco, onfocusout: lerEndereco, onclick: lerEndereco }, end.nos);
  const trocarEndereco = async (e) => { end = await camposEndereco(e || {}); lugar.replaceChildren(...end.nos); d.endereco = end.ler(); };
  const pessoa = async (x) => {
    d.documento = x.documento; documento.entrada.value = mascaraDocumento(x.documento); d.nome = nome.entrada.value = (x.nome || '').slice(0, 60);
    if (x.email !== undefined) { d.email = email.entrada.value = x.email || ''; d.fone = fone.entrada.value = (x.fone || '').replace(/\D/g, ''); }
    if (String(x.documento).replace(/\W/g, '').length === 11 && !d.indIEDest) d.indIEDest = indIEDest.entrada.value = '9';
    await trocarEndereco(x.endereco);
    for (const c of [documento, nome]) c.erro('');
    mudou();
  };
  const salvo = buscaComSugestoes({ rotulo: 'Buscar nos seus clientes', ajuda: 'Opcional: preenche os dados abaixo.',
    buscar: async (texto) => (texto.trim().length < 2 ? [] : (await api('GET', `/api/clientes?q=${encodeURIComponent(texto.trim())}`).catch(() => ({ clientes: [] }))).clientes.slice(0, 8)),
    formatar: (c) => `${c.nome} (${c.documentoExibicao})`,
    aoEscolher: async (c, alvo) => {
      alvo.entrada.value = '';
      try { const { cliente } = await api('GET', `/api/clientes/${encodeURIComponent(c.id)}`); d.clienteId = cliente.id; await pessoa(cliente); } catch (e) { aviso(e.message); }
    } });
  const consulta = consultaAutomatica(documento.entrada, { inicial: d.documento, aoEncontrar: (x) => pessoa({ documento: documento.entrada.value, nome: x.razaoSocial, endereco: x.endereco }) });

  // ---- produtos
  const listaItens = h('ul', { class: 'lista-simples' });
  function desenharItens() {
    camposItens = {};
    listaItens.replaceChildren(...r.itens.map((i, n) => {
      const valor = h('strong', {}, dinheiro(valorDoItem(i) - centavos(i.desconto)));
      const doItem = { aoMudar: () => { valor.textContent = dinheiro(valorDoItem(i) - centavos(i.desconto)); mudou(); } };
      const c = {
        descricao: ligado(i, 'descricao', { rotulo: `Item ${n + 1}`, atributos: curto(120, { placeholder: 'Nome do produto' }) }, doItem),
        quantidade: ligado(i, 'quantidade', { rotulo: 'Quantidade', atributos: curto(12, decimal) }, { ...doItem, ...emNumero }),
        preco: ligado(i, 'preco', { rotulo: 'Preço', atributos: curto(14, decimal) }, { ...doItem, ...emDinheiro }),
        desconto: ligado(i, 'desconto', { rotulo: 'Desconto (R$)', atributos: curto(14, decimal) }, { ...doItem, ...emDinheiro }),
        cfopFixo: ligado(i, 'cfopFixo', { rotulo: 'CFOP', ajuda: 'Em branco, o app escolhe pelo destino e pela operação.', atributos: curto(4, { inputmode: 'numeric' }) }, doItem),
        cBenef: ligado(i, 'cBenef', { rotulo: 'Código de benefício', ajuda: 'Só se o estado exigir.', atributos: curto(10) }, doItem),
        detalhe: ligado(i, 'detalhe', { rotulo: 'Informação adicional', ajuda: 'Lote, série, validade…', atributos: curto(500) }, doItem),
      };
      const extras = [h('div', { class: 'linha' }, c.cfopFixo, c.cBenef)];
      if (devolucao(r)) extras.push(c.ipiDevolvido = ligado(i, 'ipiDevolvido', { rotulo: 'IPI devolvido (R$)', ajuda: 'Só se a nota de origem tinha IPI.', atributos: curto(14, decimal) }, { ...doItem, ...emDinheiro }));
      else {
        c.ipiCst = ligado(i, 'ipiCst', { rotulo: 'IPI', ajuda: 'Só para indústria e importador.', opcoes: IPI }, doItem);
        c.ipiAliquota = ligado(i, 'ipiAliquota', { rotulo: 'IPI (%)', atributos: curto(7, decimal) }, { ...doItem, ...emNumero });
        const mostrar = () => { c.ipiAliquota.hidden = !['50', '99'].includes(i.ipiCst); };
        c.ipiCst.entrada.addEventListener('change', mostrar); mostrar();
        extras.push(h('div', { class: 'linha' }, c.ipiCst, c.ipiAliquota));
      }
      const m = mercadoria(i, crt, doItem.aoMudar, { nfe: true, entrada: r.operacao === 'devolucao_venda' });
      Object.assign(camposItens, comPrefixo(`itens.${n}`, { ...c, ...m.campos }));
      const incompleto = !i.ncm || !(i.csosn || i.cst);
      return h('li', {}, c.descricao, h('div', { class: 'linha' }, c.quantidade, c.preco, c.desconto), h('p', {}, 'Valor do item: ', valor),
        h('details', { class: 'folha', open: incompleto }, h('summary', {}, incompleto ? 'Dados fiscais deste item (preencha)' : 'Dados fiscais e mais opções'), h('div', { class: 'folha-corpo' }, m.nos, extras, c.detalhe)),
        h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', 'aria-label': `Remover o item ${n + 1}`, onclick: () => { r.itens.splice(n, 1); desenharItens(); mudou(); busca.entrada.focus(); } }, 'Remover'));
    }));
  }
  const incluir = (p) => {
    const copia = { codigo: '', descricao: '', gtin: '', ncm: '', cest: '', unidade: 'UN', preco: '', origem: '0', ...p, quantidade: '1', desconto: '' };
    delete copia.id; delete copia.modelo;
    const fora = simples(crt) ? ['cst', 'aliquota', 'reducao', 'pisCst', 'pisAliquota', 'cofinsCst', 'cofinsAliquota'] : ['csosn'];
    for (const c of crt === '3' ? fora : [...fora, 'ibsCst', 'cClassTrib', 'ibsReducao']) delete copia[c];
    r.itens.push(copia); desenharItens(); mudou();
  };
  const busca = buscaComSugestoes({ rotulo: 'Buscar produto', ajuda: 'Por nome, código ou código de barras. Um toque inclui.', placeholder: 'Digite para buscar',
    buscar: async (texto) => { const x = semAcento(texto).trim(); return x ? produtos.filter((p) => semAcento(p.descricao).includes(x) || semAcento(p.codigo).startsWith(x) || (p.gtin || '').startsWith(x)).slice(0, 20) : []; },
    formatar: (p) => `${p.descricao} · ${moeda(p.preco)}`, aoEscolher: (p, c) => { c.entrada.value = ''; incluir(p); } });
  const avulso = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { incluir({}); camposItens[`itens.${r.itens.length - 1}.descricao`].entrada.focus(); } }, 'Digitar item avulso');

  // ---- transporte e outros valores
  const modalidade = ligado(t, 'modalidade', { rotulo: 'Transporte', opcoes: FRETE }, op);
  const frete = ligado(r, 'frete', { rotulo: 'Frete cobrado (R$)', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
  const seguro = ligado(r, 'seguro', { rotulo: 'Seguro (R$)', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
  const outras = ligado(r, 'outras', { rotulo: 'Outras despesas (R$)', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
  const tr = {
    documento: ligado(q, 'documento', { rotulo: 'CPF ou CNPJ da transportadora', atributos: curto(18) }, { ...op, mostrar: (v) => mascaraDocumento(v || '') }), nome: ligado(q, 'nome', { rotulo: 'Nome da transportadora', atributos: curto(60) }, op),
    ie: ligado(q, 'ie', { rotulo: 'Inscrição estadual da transportadora', atributos: curto(18) }, op), endereco: ligado(q, 'endereco', { rotulo: 'Endereço da transportadora', atributos: curto(60) }, op),
  };
  const cidadeTr = q.municipioIbge ? await municipioPorCodigo(q.municipioIbge) : null;
  const { buscarMunicipio } = await import('../store.js');
  const municipioTr = buscaComSugestoes({ rotulo: 'Cidade da transportadora', placeholder: 'Digite e escolha na lista', valorInicial: cidadeTr ? `${cidadeTr.nome} - ${cidadeTr.uf}` : '', buscar: buscarMunicipio, formatar: (m) => `${m.nome} - ${m.uf}`,
    aoEscolher: (m, c) => { q.municipioIbge = m.ibge; c.entrada.value = `${m.nome} - ${m.uf}`; mudou(); } });
  municipioTr.entrada.addEventListener('input', () => { q.municipioIbge = ''; });
  const placa = ligado(t, 'placa', { rotulo: 'Placa', atributos: curto(8, { autocapitalize: 'characters' }) }, op); const placaUf = ligado(t, 'placaUf', { rotulo: 'UF da placa', atributos: curto(2, { autocapitalize: 'characters' }) }, op);
  const volumes = ligado(t, 'volumes', { rotulo: 'Volumes', atributos: curto(9, { inputmode: 'numeric' }) }, op); const especie = ligado(t, 'especie', { rotulo: 'Espécie', ajuda: 'Caixa, fardo…', atributos: curto(60) }, op);
  const pesoBruto = ligado(t, 'pesoBruto', { rotulo: 'Peso bruto (kg)', atributos: curto(16, decimal) }, op); const pesoLiquido = ligado(t, 'pesoLiquido', { rotulo: 'Peso líquido (kg)', atributos: curto(16, decimal) }, op);
  const blocoTransporte = h('details', { class: 'folha', open: !!(q.nome || q.documento || t.placa) }, h('summary', {}, 'Transportadora, placa e volumes'), h('div', { class: 'folha-corpo' }, tr.documento, tr.nome, h('div', { class: 'linha' }, tr.ie, tr.endereco), municipioTr,
    h('div', { class: 'linha' }, placa, placaUf), h('div', { class: 'linha' }, volumes, especie), h('div', { class: 'linha' }, pesoBruto, pesoLiquido)));

  // ---- diferencial de alíquota
  const aliqInterna = ligado(r.difal, 'aliqInterna', { rotulo: 'Alíquota interna do estado do cliente (%)', ajuda: 'A do produto no estado de destino.', atributos: curto(7, decimal) }, { ...op, ...emNumero });
  const fcp = ligado(r.difal, 'fcp', { rotulo: 'Fundo de pobreza do destino, FCP (%)', ajuda: 'Se não houver, deixe em branco.', atributos: curto(7, decimal) }, { ...op, ...emNumero });
  const folhaDifal = folha({ titulo: 'Diferencial de alíquota (DIFAL)' }, h('div', { class: 'folha-corpo' }, h('p', { class: 'suave' }, 'Venda para consumidor de outro estado: a empresa recolhe a diferença do ICMS para o estado dele.'), h('div', { class: 'linha' }, aliqInterna, fcp)));

  // ---- pagamento
  const resumoTotal = h('p', { class: 'nota-valor-sefaz', role: 'status' });
  const forma = ligado(r.pagamentos[0], 'forma', { rotulo: 'Forma de pagamento', opcoes: FORMAS }, op);
  const qualForma = ligado(r.pagamentos[0], 'descricao', { rotulo: 'Qual forma?', atributos: curto(60) }, op);
  const quantas = campo({ rotulo: 'Parcelas', valor: String(r.parcelas.length), opcoes: [['0', 'À vista'], ...Array.from({ length: 24 }, (_, n) => [String(n + 1), n ? `${n + 1} parcelas` : '1 parcela (a prazo)'])] });
  const primeiro = campo({ rotulo: 'Primeiro vencimento', tipo: 'date', valor: r.parcelas[0]?.vencimento || maisMeses(hoje(), 1) });
  const listaParcelas = h('ul', { class: 'lista-simples' });
  const desenharParcelas = () => {
    camposParcelas = {};
    listaParcelas.replaceChildren(...r.parcelas.map((p, n) => {
      const c = { vencimento: ligado(p, 'vencimento', { rotulo: `${n + 1}ª parcela: vencimento`, tipo: 'date' }, op), valor: ligado(p, 'valor', { rotulo: 'Valor (R$)', atributos: curto(14, decimal) }, { ...op, ...emDinheiro }) };
      Object.assign(camposParcelas, comPrefixo(`parcelas.${n}`, c));
      return h('li', {}, h('div', { class: 'linha' }, c.vencimento, c.valor));
    }));
    primeiro.hidden = !r.parcelas.length;
  };
  // Partes iguais; os centavos que sobram vão na primeira. A pessoa pode mudar depois.
  let valoresAutomaticos = !r.parcelas.length || r.parcelas.every((p) => !p.valor);
  const repartir = () => {
    const total = totalDe(r); const n = r.parcelas.length; if (!n) return;
    const parte = Math.floor(total / n);
    r.parcelas.forEach((p, k) => { p.valor = total ? ((k ? parte : total - parte * (n - 1)) / 100).toFixed(2) : ''; });
  };
  const gerar = () => {
    const n = Number(quantas.entrada.value); const inicio = primeiro.entrada.value || maisMeses(hoje(), 1);
    r.parcelas = Array.from({ length: n }, (_, k) => ({ vencimento: maisMeses(inicio, k), valor: '' }));
    valoresAutomaticos = true; repartir(); desenharParcelas(); mudou();
  };
  quantas.entrada.addEventListener('change', gerar); primeiro.entrada.addEventListener('change', gerar);
  listaParcelas.addEventListener('input', () => { valoresAutomaticos = false; });
  const folhaPagamento = folha({ titulo: 'Pagamento' }, h('div', { class: 'folha-corpo' }, forma, qualForma, quantas, primeiro, listaParcelas));

  // ---- mais opções
  const natureza = ligado(r, 'natureza', { rotulo: 'Natureza da operação', ajuda: 'Em branco, o app usa a da operação escolhida.', atributos: curto(60) }, op);
  const presenca = ligado(r, 'presenca', { rotulo: 'Como foi a venda', opcoes: PRESENCA }, op);
  const pedido = ligado(r, 'pedido', { rotulo: 'Número do pedido', ajuda: 'Opcional.', atributos: curto(60) }, op);
  const informacoes = ligado(r, 'informacoes', { rotulo: 'Observações na nota', ajuda: 'As frases do Simples Nacional o app já põe.', area: true, atributos: { maxlength: 3000, rows: 3 } }, op);

  const minhaUf = String(emitente?.endereco?.municipioIbge || '').slice(0, 2);
  let totalAnterior = null;
  function atualizar() {
    const total = totalDe(r);
    resumoTotal.replaceChildren(h('span', { class: 'suave' }, 'Total da nota'), h('strong', { class: 'valor-grande' }, dinheiro(total)));
    if (totalAnterior !== null && total !== totalAnterior && valoresAutomaticos && r.parcelas.length) { repartir(); desenharParcelas(); }
    totalAnterior = total;
    saida.hidden = r.operacao !== 'outra'; referencias.hidden = !devolucao(r);
    ie.hidden = d.indIEDest !== '1'; blocoUso.hidden = d.indIEDest !== '1' && d.indIEDest !== '2'; if (ie.hidden) d.ie = '';
    const destino = String(d.endereco?.municipioIbge || '').slice(0, 2);
    folhaDifal.hidden = simples(crt) || r.operacao !== 'venda' || d.indIEDest !== '9' || !destino || destino === minhaUf;
    blocoTransporte.hidden = t.modalidade === '9';
    folhaPagamento.hidden = semPagamento(r); qualForma.hidden = r.pagamentos[0].forma !== '99'; presenca.hidden = r.operacao !== 'venda';
  }

  desenharItens(); desenharParcelas(); atualizar();
  const node = h('div', {},
    folha({ titulo: 'Operação' }, h('div', { class: 'folha-corpo' }, operacao, saida, referencias)),
    folha({ titulo: 'Cliente' }, h('div', { class: 'folha-corpo' }, salvo, documento, consulta, nome, h('div', { class: 'linha' }, indIEDest, ie), blocoUso, lugar, h('div', { class: 'linha' }, email, fone))),
    folha({ titulo: 'Produtos' }, h('div', { class: 'folha-corpo' }, busca, avulso, listaItens)),
    folha({ titulo: 'Frete e total' }, h('div', { class: 'folha-corpo' }, modalidade, h('div', { class: 'linha' }, frete, seguro, outras), blocoTransporte, resumoTotal)),
    folhaDifal, folhaPagamento,
    h('details', { class: 'folha' }, h('summary', {}, 'Observações, pedido e natureza da operação'), h('div', { class: 'folha-corpo' }, informacoes, pedido, natureza, presenca)));

  return {
    node,
    campos: () => ({ itens: busca, pagamentos: forma, parcelas: quantas, ...camposItens, ...camposParcelas, operacao, saida, referencias, natureza, presenca, pedido, informacoes, frete, seguro, outras,
      'destinatario.documento': documento, 'destinatario.nome': nome, 'destinatario.email': email, 'destinatario.fone': fone, 'destinatario.indIEDest': indIEDest, 'destinatario.ie': ie, ...comPrefixo('destinatario.endereco', end.campos),
      'difal.aliqInterna': aliqInterna, 'difal.fcp': fcp, 'pagamentos.0.forma': forma, 'pagamentos.0.descricao': qualForma, ...comPrefixo('transporte.transportador', { ...tr, municipioIbge: municipioTr }), ...comPrefixo('transporte', { modalidade, placa, placaUf, volumes, especie, pesoBruto, pesoLiquido }) }),
    ler: () => { d.endereco = end.ler(); return structuredClone(r); },
  };
}

// Tudo o que vai na nota, para a pessoa conferir.
function resumo(r) {
  const d = r.destinatario || {}; const e = d.endereco || {}; const t = r.transporte || {}; const q = t.transportador || {};
  const par = (rotulo, valor, classe) => (valor ? h('div', { class: classe }, h('dt', {}, rotulo), h('dd', {}, valor)) : null);
  const cidade = h('span', {});
  if (e.municipioIbge) municipioPorCodigo(e.municipioIbge).then((m) => { if (m) cidade.textContent = `, ${m.nome}/${m.uf}`; }, () => {});
  const itens = (r.itens || []).map((i) => h('li', {}, h('strong', {}, i.descricao || 'Sem descrição'),
    h('span', { class: 'nota-sub' }, `${comVirgula(i.quantidade)} ${i.unidade} × ${moeda(i.preco)}${centavos(i.desconto) ? ` − desconto ${moeda(i.desconto)}` : ''} = ${dinheiro(valorDoItem(i) - centavos(i.desconto))}`),
    h('span', { class: 'nota-sub' }, [`NCM ${i.ncm}`, i.cest && `CEST ${i.cest}`, i.cfopFixo && `CFOP ${i.cfopFixo}`, i.csosn && `CSOSN ${i.csosn}`, i.cst && `ICMS CST ${i.cst}`, Number(i.aliquota) > 0 && `${comVirgula(i.aliquota)}% no estado`, Number(i.reducao) > 0 && `redução ${comVirgula(i.reducao)}%`,
      i.ipiCst && `IPI ${i.ipiCst}${i.ipiAliquota ? ` (${comVirgula(i.ipiAliquota)}%)` : ''}`, i.ipiDevolvido && `IPI devolvido ${moeda(i.ipiDevolvido)}`, i.pisCst && `PIS ${i.pisCst} (${comVirgula(i.pisAliquota || '0')}%)`, i.cofinsCst && `Cofins ${i.cofinsCst} (${comVirgula(i.cofinsAliquota || '0')}%)`,
      i.ibsCst && `IBS/CBS ${i.ibsCst} ${i.cClassTrib}`, i.cBenef && `benefício ${i.cBenef}`, `origem ${i.origem || '0'}`].filter(Boolean).join(' · ')),
    i.detalhe ? h('span', { class: 'nota-sub' }, i.detalhe) : null));
  return [h('dl', { class: 'registro' },
    par('Operação', r.operacao === 'outra' ? nomeDe(SAIDAS, r.saida) : nomeDe(OPERACOES, r.operacao)),
    par('Cliente', [h('strong', {}, d.nome || 'Sem nome'), h('span', { class: 'nota-sub' }, `${mascaraDocumento(d.documento)}${d.ie ? ` · IE ${d.ie}` : d.indIEDest === '2' ? ' · isento de inscrição' : ' · não contribuinte'}${r.consumidorFinal && d.indIEDest !== '9' ? ' · para uso próprio' : ''}`),
      h('span', { class: 'nota-sub' }, [e.logradouro, e.numero, e.complemento, e.bairro].filter(Boolean).join(', '), cidade)], 'largo'),
    r.referencias?.length ? par('Nota de origem', h('ul', { class: 'lista-simples' }, r.referencias.map((c) => h('li', {}, h('span', { class: 'chave' }, chaveFormatada(c))))), 'largo') : null),
  h('h3', {}, 'Produtos'), h('ul', { class: 'lista-simples' }, itens),
  h('dl', { class: 'registro' },
    par('Frete', centavos(r.frete) ? moeda(r.frete) : null), par('Seguro', centavos(r.seguro) ? moeda(r.seguro) : null), par('Outras despesas', centavos(r.outras) ? moeda(r.outras) : null),
    par('Transporte', nomeDe(FRETE, t.modalidade || '9')), par('Transportadora', [q.nome, q.documento && mascaraDocumento(q.documento)].filter(Boolean).join(' · ')), par('Placa', [t.placa, t.placaUf].filter(Boolean).join(' - ')),
    par('Volumes', [t.volumes, t.especie, t.pesoBruto && `bruto ${t.pesoBruto} kg`, t.pesoLiquido && `líquido ${t.pesoLiquido} kg`].filter(Boolean).join(' · ')),
    semPagamento(r) ? par('Pagamento', 'Sem pagamento') : par('Pagamento', (r.pagamentos || []).map((p) => (p.forma === '99' ? p.descricao : nomeDe(FORMAS, p.forma))).join(', ')),
    r.parcelas?.length ? par('Parcelas', r.parcelas.map((p) => `${p.vencimento ? data(p.vencimento) : 'sem data'}: ${p.valor ? moeda(p.valor) : 'o restante'}`).join(' · '), 'largo') : null,
    par('Pedido', r.pedido), par('Observações', r.informacoes, 'largo'))];
}

export default {
  codigo: '55', nome: 'NF-e', nomeLongo: 'Nota Fiscal Eletrônica (produtos)', nomeLista: 'NF-e emitidas',
  paraQue: 'venda de produtos',
  explicacao: 'Para vender mercadoria a empresas ou pessoas, dentro ou fora do estado. Também faz devolução, remessa para conserto, brinde e outras saídas.',
  precisa: 'A empresa precisa de inscrição estadual, credenciamento de NF-e na SEFAZ do estado e certificado A1.',
  rotuloDestinatario: 'Cliente', semDestinatario: 'Ainda sem cliente', rotuloValor: 'Total da nota', verPdf: 'Ver DANFE',
  sobreCancelar: 'O prazo é de 24 horas, e só se a mercadoria não saiu. Depois disso, faça uma nota de devolução ou fale com o contador.',
  correcao: 'Serve para acertar transportadora, peso, volumes, observações e outros dados. Não vale para valor, quantidade, imposto, data nem para trocar o cliente. A carta nova substitui a anterior: escreva nela tudo o que precisa ser corrigido.',
  novo: () => ({ operacao: 'venda', presenca: '9', destinatario: { documento: '', nome: '', indIEDest: '', ie: '', endereco: {} }, itens: [], transporte: { modalidade: '9', transportador: {} }, difal: {}, parcelas: [], pagamentos: [{ forma: '17' }], referencias: [], informacoes: '' }),

  async configuracao(dados, { emitente }) {
    const normal = emitente?.crt === '2' || emitente?.crt === '3';
    const base = campo({ rotulo: 'Tirar o ICMS da base do PIS e da Cofins?', ajuda: 'Só no regime normal ou acima do sublimite. O contador confirma.', valor: dados.baseSemIcms || '', opcoes: [['', 'Escolha'], ['sim', 'Sim'], ['nao', 'Não']] });
    const credito = campo({ rotulo: 'Crédito de ICMS do Simples (%)', ajuda: 'Opcional. Se a empresa dá crédito ao cliente que revende, informe o percentual do mês (o contador calcula). O app usa o CSOSN 101 e a frase da lei.', valor: comVirgula(dados.creditoSimples || ''), atributos: curto(5, decimal) });
    const autorizados = campo({ rotulo: 'Quem pode baixar o XML', ajuda: 'Opcional. CPF ou CNPJ do contador, um por linha: ele recebe a nota direto da SEFAZ.', area: true, valor: (dados.autorizados || []).map(mascaraDocumento).join('\n'), atributos: { rows: 2 } });
    const informacoes = campo({ rotulo: 'Observação em todas as notas', ajuda: 'Opcional.', area: true, valor: dados.informacoes || '', atributos: { maxlength: 1000, rows: 2 } });
    return {
      nos: [normal ? base : null, normal ? null : credito, autorizados, informacoes, normal ? null : h('details', { class: 'folha' }, h('summary', {}, 'Só para regime normal'), h('div', { class: 'folha-corpo' }, base))].filter(Boolean),
      campos: { 'dados.baseSemIcms': base, 'dados.creditoSimples': credito, 'dados.autorizados': autorizados, 'dados.informacoes': informacoes },
      ler: () => ({ baseSemIcms: base.entrada.value, creditoSimples: normal ? '' : credito.entrada.value.replace(',', '.'), autorizados: autorizados.entrada.value.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean), informacoes: informacoes.entrada.value }),
    };
  },
  formulario,
  resumo,

  // O cadastro de produtos é o mesmo da NFC-e.
  produtos: 'Produtos', novoProduto: 'Novo produto', textoProdutos: 'Cadastre o que a empresa vende, com NCM e tributação. O mesmo cadastro serve à NF-e e à NFC-e.',
  colunaProduto: { rotulo: 'NCM', valor: (p) => p.ncm },
  produtoNovo: () => nfce.produtoNovo(),
  formularioProduto: (...a) => nfce.formularioProduto(...a),
};
