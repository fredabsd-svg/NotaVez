// NFC-e: venda no balcão, pensada para o celular. A lista, a revisão e o envio são comuns (sefaz.js).
import { h, campo, moeda, buscaComSugestoes, folha, semAcento, mascaraDocumento } from '../ui.js';
import { camposEndereco, comPrefixo, decimalDigitado, paraDigitar } from './sefaz.js';

const FORMAS = [['01', 'Dinheiro'], ['17', 'Pix'], ['04', 'Cartão de débito'], ['03', 'Cartão de crédito'], ['05', 'Crédito da loja (fiado)'], ['15', 'Boleto'], ['99', 'Outros']];
const BANDEIRAS = [['', 'Não informar'], ['01', 'Visa'], ['02', 'Mastercard'], ['03', 'American Express'], ['06', 'Elo'], ['07', 'Hipercard'], ['05', 'Diners'], ['99', 'Outra']];
const ORIGENS = [['0', '0 - Nacional'], ['1', '1 - Importada direto pela empresa'], ['2', '2 - Importada, comprada no Brasil'], ['3', '3 - Nacional, com mais de 40% importado'], ['4', '4 - Nacional, processo produtivo básico'],
  ['5', '5 - Nacional, com até 40% importado'], ['6', '6 - Importada direto, sem similar nacional'], ['7', '7 - Importada no Brasil, sem similar nacional'], ['8', '8 - Nacional, com mais de 70% importado']];
const CSOSN = [['102', '102 - Tributada pelo Simples, sem crédito'], ['103', '103 - Isenta pela faixa de receita'], ['300', '300 - Imune'], ['400', '400 - Não tributada'], ['500', '500 - ICMS já pago por substituição tributária']];
const CST = [['00', '00 - Tributada integralmente'], ['20', '20 - Com redução da base'], ['40', '40 - Isenta'], ['41', '41 - Não tributada'], ['60', '60 - ICMS já pago por substituição tributária']];
const PIS = [['01', '01 - Tributado, alíquota normal'], ['04', '04 - Monofásico, revenda sem imposto'], ['06', '06 - Alíquota zero'], ['07', '07 - Isento'], ['08', '08 - Sem incidência'], ['09', '09 - Suspenso'], ['49', '49 - Outras saídas'], ['99', '99 - Outras operações']];
const IBS = [['000', '000 - Tributação integral'], ['200', '200 - Alíquota reduzida'], ['400', '400 - Isenção'], ['410', '410 - Imunidade ou não incidência']];
const CFOPS = [['', 'Automático (5102, ou 5405 com substituição tributária)'], ['5101', '5101 - Produção própria'], ['5102', '5102 - Revenda'], ['5103', '5103 - Produção própria, fora da loja'],
  ['5104', '5104 - Revenda fora da loja'], ['5115', '5115 - Venda de consignação'], ['5405', '5405 - Revenda com substituição tributária']];
const escolher = (lista) => [['', 'Escolha'], ...lista];
export const simples = (crt) => crt === '1' || crt === '4';
export const nomeDe = (lista, v) => lista.find(([c]) => c === v)?.[1] ?? v;

// Quantidade e alíquota como a pessoa digita ("0,350") para o servidor ("0.350").
const numero = (v) => { const t = String(v ?? '').trim(); return t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t; };
export const comVirgula = (v) => String(v ?? '').replace('.', ',');
// Contas da tela em centavos, iguais às do servidor (que é quem vale).
export const centavos = (v) => Math.round(Number(v || 0) * 100) || 0;
export const valorDoItem = (i) => Math.round((Math.round(Number(i.quantidade || 0) * 10_000) * centavos(i.preco)) / 10_000) || 0;
const totalDe = (r) => r.itens.reduce((s, i) => s + valorDoItem(i) - centavos(i.desconto), 0) + (r.entrega ? centavos(r.frete) : 0);
export const dinheiro = (c) => moeda(c / 100);
const cfopDe = (i) => i.cfop || (i.csosn === '500' || i.cst === '60' ? '5405' : '5102');

// Campo ligado a um objeto do rascunho: o que se digita já vai para ele, no formato do servidor.
export function ligado(objeto, nome, props, { converter = (v) => v, mostrar = (v) => v ?? '', aoMudar }) {
  const c = campo({ ...props, valor: mostrar(objeto[nome]) });
  const gravar = () => { objeto[nome] = converter(c.entrada.value); c.erro(''); aoMudar(); };
  c.entrada.addEventListener(props.opcoes ? 'change' : 'input', gravar);
  return c;
}
// Funções, e não referências: sefaz.js e este arquivo se importam um ao outro.
export const emDinheiro = { converter: (v) => decimalDigitado(v), mostrar: (v) => paraDigitar(v) };
export const emNumero = { converter: numero, mostrar: comVirgula };
export const curto = (max, extra = {}) => ({ maxlength: max, autocomplete: 'off', ...extra });
export const decimal = { inputmode: 'decimal' };

// O que só a NF-e aceita. O CFOP dela sai do destino e da operação; aqui só se diz se a empresa revende ou fabrica.
const ORIGEM_DA_VENDA = [['', 'Comprado para revenda'], ['5101', 'Fabricado pela empresa'], ['5102', 'Comprado para revenda (5102)'], ['5103', 'Fabricado, vendido fora da loja'], ['5104', 'Revenda fora da loja'], ['5115', 'Consignação'], ['5405', 'Revenda com substituição tributária']];
const CSOSN_NFE = [CSOSN[0], ['101', '101 - Tributada pelo Simples, com crédito'], ...CSOSN.slice(1), ['900', '900 - Outros (ex.: devolução com destaque)']];
const CST_NFE = [...CST.slice(0, 4), ['50', '50 - Suspensão'], ['51', '51 - Diferimento'], CST[4], ['90', '90 - Outras']];
const PIS_ENTRADA = [['50', '50 - Entrada com direito a crédito'], ['70', '70 - Entrada sem direito a crédito'], ['98', '98 - Outras entradas'], ['99', '99 - Outras']];

// Dados da mercadoria e tributação, iguais no produto e no item avulso. Devolve { nos, campos }. `nfe`: listas da NF-e.
export function mercadoria(o, crt, aoMudar, { nfe = false, entrada = false } = {}) {
  const op = { aoMudar };
  const c = {};
  const novo = (nome, props, extra = {}) => (c[nome] = ligado(o, nome, props, { ...op, ...extra }));
  novo('ncm', { rotulo: 'NCM', ajuda: '8 números. Está na nota de compra do produto.', atributos: curto(10, { inputmode: 'numeric' }) });
  novo('unidade', { rotulo: 'Unidade', ajuda: 'UN, KG, CX...', atributos: curto(6) });
  novo('codigo', { rotulo: 'Código', ajuda: 'O da loja.', atributos: curto(60) });
  novo('gtin', { rotulo: 'Código de barras', ajuda: 'Se não tiver, deixe em branco.', atributos: curto(14, { inputmode: 'numeric' }) });
  novo('cest', { rotulo: 'CEST', ajuda: 'Só para mercadoria com substituição tributária.', atributos: curto(7, { inputmode: 'numeric' }) });
  o.origem ||= '0';
  novo('origem', { rotulo: 'Origem da mercadoria', opcoes: ORIGENS });
  const nos = [h('div', { class: 'linha' }, c.ncm, c.unidade), h('div', { class: 'linha' }, c.codigo, c.gtin), h('div', { class: 'linha' }, c.cest, c.origem)];
  if (simples(crt)) {
    const lista = nfe ? CSOSN_NFE : crt === '4' ? CSOSN.filter(([v]) => v === '102' || v === '300') : CSOSN;
    nos.push(novo('csosn', { rotulo: 'Situação do ICMS (CSOSN)', ajuda: '102 é o mais comum no comércio; 500 quando o ICMS já veio pago na compra. O contador confirma.', opcoes: escolher(lista) }));
    if (nfe) {
      const destaque = h('div', { class: 'linha' }, novo('aliquota', { rotulo: 'ICMS destacado (%)', ajuda: 'Só no 900. Na devolução, o da nota de origem.', atributos: curto(7, decimal) }, emNumero), novo('reducao', { rotulo: 'Redução da base (%)', atributos: curto(7, decimal) }, emNumero));
      const mostrar = () => { destaque.hidden = o.csosn !== '900'; };
      c.csosn.entrada.addEventListener('change', mostrar); mostrar(); nos.push(destaque);
    }
  } else {
    nos.push(novo('cst', { rotulo: 'Situação do ICMS (CST)', ajuda: 'O contador confirma, produto a produto.', opcoes: escolher(nfe ? CST_NFE : CST) }));
    const aliquota = novo('aliquota', { rotulo: 'Alíquota do ICMS (%)', ajuda: nfe ? 'A de dentro do estado. Para fora, o app usa a da lei.' : 'A do estado para este produto.', atributos: curto(7, decimal) }, emNumero);
    const reducao = novo('reducao', { rotulo: 'Redução da base (%)', atributos: curto(7, decimal) }, emNumero);
    const mostrar = () => { aliquota.hidden = !['00', '20', '90'].includes(o.cst); reducao.hidden = o.cst !== '20' && o.cst !== '90'; };
    c.cst.entrada.addEventListener('change', mostrar); mostrar();
    nos.push(h('div', { class: 'linha' }, aliquota, reducao));
    for (const [sigla, nome] of [['pis', 'PIS'], ['cofins', 'Cofins']]) {
      nos.push(h('div', { class: 'linha' },
        novo(`${sigla}Cst`, { rotulo: `${nome}: situação (CST)`, opcoes: escolher(entrada ? PIS_ENTRADA : PIS) }),
        novo(`${sigla}Aliquota`, { rotulo: `${nome}: alíquota (%)`, ajuda: entrada ? 'Pode ser zero.' : 'Só em 01, 49 e 99.', atributos: curto(7, decimal) }, emNumero)));
    }
  }
  if (crt === '3') {
    nos.push(novo('ibsCst', { rotulo: 'IBS e CBS: situação (CST)', ajuda: '000 é o caso geral; cesta básica e outros têm redução. O contador confirma.', opcoes: escolher(IBS) }),
      h('div', { class: 'linha' },
        novo('cClassTrib', { rotulo: 'Classificação (cClassTrib)', ajuda: '6 números que começam pelo CST.', atributos: curto(6, { inputmode: 'numeric' }) }),
        novo('ibsReducao', { rotulo: 'Redução do IBS/CBS (%)', ajuda: 'Só no CST 200.', atributos: curto(7, decimal) }, emNumero)));
  }
  nos.push(novo('cfop', nfe ? { rotulo: 'Este produto é', opcoes: ORIGEM_DA_VENDA } : { rotulo: 'CFOP', opcoes: CFOPS }));
  return { nos, campos: c };
}

async function formulario(rascunho, { emitente, produtos, aoMudar }) {
  const crt = emitente?.crt || '1';
  const uf = String(emitente?.endereco?.municipioIbge || '').startsWith('17') ? 'TO' : '';
  const r = structuredClone(rascunho);
  r.destinatario ||= {}; r.destinatario.endereco ||= {}; r.itens ||= []; r.entregador ||= { proprio: true }; r.pagamentos ||= [];
  if (!r.pagamentos.length) r.pagamentos.push({ forma: '01' });

  let camposItens = {}; let camposPagamentos = {};
  const resumoTotal = h('p', { class: 'nota-valor-sefaz', role: 'status' });
  const troco = h('p', { class: 'suave', role: 'status' });
  const atualizar = () => {
    const total = totalDe(r);
    resumoTotal.replaceChildren(h('span', { class: 'suave' }, 'Total da venda'), h('strong', { class: 'valor-grande' }, dinheiro(total)));
    const informado = r.pagamentos.reduce((s, p) => s + (p.valor ? centavos(p.valor) : 0), 0);
    const abertos = r.pagamentos.filter((p) => !p.valor).length;
    const volta = r.pagamentos.reduce((s, p) => {
      const parte = p.valor ? centavos(p.valor) : abertos === 1 ? Math.max(0, total - informado) : 0;
      return s + (p.forma === '01' && p.recebido ? Math.max(0, centavos(p.recebido) - parte) : 0);
    }, 0);
    const falta = abertos ? 0 : total - informado;
    troco.textContent = falta > 0 ? `Falta informar ${dinheiro(falta)}.` : falta < 0 ? `Os pagamentos passam do total em ${dinheiro(-falta)}.` : volta > 0 ? `Troco: ${dinheiro(volta)}` : '';
  };
  const mudou = () => { atualizar(); aoMudar(); };

  // ---- itens
  const listaItens = h('ul', { class: 'lista-simples' });
  const desenharItens = () => {
    camposItens = {};
    listaItens.replaceChildren(...r.itens.map((i, n) => {
      const c = {};
      const valor = h('strong', {}, dinheiro(valorDoItem(i) - centavos(i.desconto)));
      const op = { aoMudar: () => { valor.textContent = dinheiro(valorDoItem(i) - centavos(i.desconto)); mudou(); } };
      c.descricao = ligado(i, 'descricao', { rotulo: `Item ${n + 1}`, atributos: curto(120, { placeholder: 'O que foi vendido' }) }, op);
      c.quantidade = ligado(i, 'quantidade', { rotulo: 'Quantidade', atributos: curto(12, decimal) }, { ...op, ...emNumero });
      c.preco = ligado(i, 'preco', { rotulo: 'Preço', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
      c.desconto = ligado(i, 'desconto', { rotulo: 'Desconto (R$)', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
      const m = mercadoria(i, crt, op.aoMudar);
      Object.assign(c, m.campos);
      Object.assign(camposItens, comPrefixo(`itens.${n}`, c));
      const incompleto = !i.ncm || !(i.csosn || i.cst);
      return h('li', {}, c.descricao, h('div', { class: 'linha' }, c.quantidade, c.preco, c.desconto),
        h('p', {}, 'Valor do item: ', valor),
        h('details', { class: 'folha', open: incompleto }, h('summary', {}, incompleto ? 'Dados fiscais deste item (preencha)' : 'Mais opções'), h('div', { class: 'folha-corpo' }, m.nos)),
        h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', 'aria-label': `Remover o item ${n + 1}`, onclick: () => { r.itens.splice(n, 1); desenharItens(); mudou(); busca.entrada.focus(); } }, 'Remover'));
    }));
  };
  const incluir = (p) => {
    const copia = { codigo: '', descricao: '', gtin: '', ncm: '', cest: '', unidade: 'UN', preco: '', origem: '0', ...p, quantidade: '1', desconto: '' };
    delete copia.id; delete copia.modelo;
    // Só a tributação do regime atual vai para a venda: o produto pode ter sobras de um regime anterior.
    const fora = simples(crt) ? ['cst', 'aliquota', 'reducao', 'pisCst', 'pisAliquota', 'cofinsCst', 'cofinsAliquota'] : ['csosn'];
    for (const c of crt === '3' ? fora : [...fora, 'ibsCst', 'cClassTrib', 'ibsReducao']) delete copia[c];
    r.itens.push(copia);
    desenharItens(); mudou();
  };
  const busca = buscaComSugestoes({
    rotulo: 'Buscar produto', ajuda: 'Por nome, código ou código de barras. Um toque inclui.', placeholder: 'Digite para buscar',
    buscar: async (q) => {
      const t = semAcento(q).trim();
      return t ? produtos.filter((p) => semAcento(p.descricao).includes(t) || semAcento(p.codigo).startsWith(t) || (p.gtin || '').startsWith(t)).slice(0, 20) : [];
    },
    formatar: (p) => `${p.descricao} · ${moeda(p.preco)}`,
    aoEscolher: (p, c) => { c.entrada.value = ''; incluir(p); },
  });
  const avulso = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { incluir({}); camposItens[`itens.${r.itens.length - 1}.descricao`].entrada.focus(); } }, 'Digitar item avulso');

  // ---- cliente e entrega
  const d = r.destinatario;
  const op = { aoMudar: mudou };
  const documento = ligado(d, 'documento', { rotulo: 'CPF ou CNPJ do cliente', ajuda: `Opcional. Obrigatório na entrega e em vendas a partir de ${uf === 'TO' ? 'R$ 2.000,00 (limite a confirmar)' : 'R$ 10.000,00'}.`, atributos: curto(18) },
    { ...op, mostrar: (v) => mascaraDocumento(v || '') });
  documento.entrada.addEventListener('input', () => { documento.entrada.value = mascaraDocumento(documento.entrada.value); d.documento = documento.entrada.value; });
  const nome = ligado(d, 'nome', { rotulo: 'Nome do cliente', atributos: curto(60) }, op);
  const email = ligado(d, 'email', { rotulo: 'E-mail', tipo: 'email', atributos: curto(60) }, op);
  const fone = ligado(d, 'fone', { rotulo: 'Telefone', tipo: 'tel', atributos: curto(15) }, { ...op, converter: (v) => v.replace(/\D/g, '') });
  const end = await camposEndereco(d.endereco);
  const lerEndereco = () => { d.endereco = end.ler(); mudou(); };
  const blocoEndereco = h('div', { oninput: lerEndereco, onfocusout: lerEndereco }, end.nos);

  const entregar = h('input', { type: 'checkbox', id: 'nfce-entrega', checked: r.entrega === true });
  const frete = ligado(r, 'frete', { rotulo: 'Taxa de entrega (R$)', ajuda: 'Se não cobrar, deixe em branco.', atributos: curto(12, decimal) }, { ...op, ...emDinheiro });
  const quem = campo({ rotulo: 'Quem entrega', valor: r.entregador.proprio === false ? 'outro' : 'propria', opcoes: [['propria', 'A própria empresa'], ['outro', 'Outra pessoa ou empresa']] });
  const docEntregador = ligado(r.entregador, 'documento', { rotulo: 'CPF ou CNPJ de quem entrega', atributos: curto(18) }, op);
  const nomeEntregador = ligado(r.entregador, 'nome', { rotulo: 'Nome de quem entrega', atributos: curto(60) }, op);
  const outro = h('div', {}, docEntregador, nomeEntregador);
  const blocoEntrega = h('div', {}, frete, quem, outro);
  const detalhesCliente = h('details', { class: 'folha' }, h('summary', {}, 'Endereço e contato do cliente'), h('div', { class: 'folha-corpo' }, blocoEndereco, h('div', { class: 'linha' }, email, fone)));
  const aoEntregar = () => { blocoEntrega.hidden = !r.entrega; outro.hidden = r.entregador.proprio !== false; if (r.entrega) detalhesCliente.open = true; };
  entregar.addEventListener('change', () => { r.entrega = entregar.checked; aoEntregar(); mudou(); });
  quem.entrada.addEventListener('change', () => { r.entregador.proprio = quem.entrada.value !== 'outro'; aoEntregar(); mudou(); });
  aoEntregar();

  // ---- pagamento
  const listaPagamentos = h('ul', { class: 'lista-simples' });
  const desenharPagamentos = () => {
    camposPagamentos = {};
    listaPagamentos.replaceChildren(...r.pagamentos.map((p, n) => {
      const c = {};
      c.forma = ligado(p, 'forma', { rotulo: n ? `Forma de pagamento ${n + 1}` : 'Forma de pagamento', opcoes: FORMAS }, op);
      c.forma.entrada.addEventListener('change', () => { desenharPagamentos(); camposPagamentos[`pagamentos.${n}.forma`].entrada.focus(); atualizar(); });
      c.valor = ligado(p, 'valor', { rotulo: 'Valor nesta forma (R$)', ajuda: 'Em branco: o total (ou o que falta).', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
      const partes = [c.forma];
      if (p.forma === '01') {
        c.recebido = ligado(p, 'recebido', { rotulo: 'Valor recebido (R$)', ajuda: 'Para calcular o troco.', atributos: curto(14, decimal) }, { ...op, ...emDinheiro });
        partes.push(c.recebido);
      }
      if (p.forma === '99') { c.descricao = ligado(p, 'descricao', { rotulo: 'Qual forma?', atributos: curto(60) }, op); partes.push(c.descricao); }
      const mais = [c.valor];
      if (['03', '04', '17'].includes(p.forma)) {
        c.bandeira = ligado(p, 'bandeira', { rotulo: 'Bandeira do cartão', opcoes: BANDEIRAS }, op);
        c.autorizacao = ligado(p, 'autorizacao', { rotulo: 'Código de autorização', ajuda: 'Opcional. Está no comprovante da maquininha.', atributos: curto(128) }, op);
        if (p.forma !== '17') mais.push(c.bandeira);
        mais.push(c.autorizacao);
      }
      partes.push(h('details', { class: 'folha', open: r.pagamentos.length > 1 }, h('summary', {}, 'Mais opções'), h('div', { class: 'folha-corpo' }, mais)));
      if (r.pagamentos.length > 1) partes.push(h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', 'aria-label': `Remover o pagamento ${n + 1}`, onclick: () => { r.pagamentos.splice(n, 1); desenharPagamentos(); mudou(); } }, 'Remover'));
      Object.assign(camposPagamentos, comPrefixo(`pagamentos.${n}`, c));
      return h('li', {}, partes);
    }));
  };
  const outraForma = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { r.pagamentos.push({ forma: '17' }); desenharPagamentos(); mudou(); camposPagamentos[`pagamentos.${r.pagamentos.length - 1}.forma`].entrada.focus(); } }, 'Dividir o pagamento');

  const informacoes = ligado(r, 'informacoes', { rotulo: 'Observações no cupom', area: true, atributos: { maxlength: 2000, rows: 2 } }, op);

  desenharItens(); desenharPagamentos(); atualizar();
  const node = h('div', {},
    folha({ titulo: 'Produtos' }, h('div', { class: 'folha-corpo' }, busca, avulso, listaItens)),
    folha({ titulo: 'Cliente' }, h('div', { class: 'folha-corpo' }, documento, nome, h('label', { class: 'caixa', for: 'nfce-entrega' }, entregar, h('span', {}, 'Entregar no endereço do cliente')), blocoEntrega, detalhesCliente)),
    folha({ titulo: 'Pagamento' }, h('div', { class: 'folha-corpo' }, resumoTotal, listaPagamentos, troco, outraForma)),
    h('details', { class: 'folha' }, h('summary', {}, 'Observações'), h('div', { class: 'folha-corpo' }, informacoes)));

  return {
    node,
    campos: () => ({ itens: busca, pagamentos: camposPagamentos['pagamentos.0.forma'], ...camposItens, ...camposPagamentos,
      'destinatario.documento': documento, 'destinatario.nome': nome, 'destinatario.email': email, 'destinatario.fone': fone, ...comPrefixo('destinatario.endereco', end.campos),
      frete, 'entregador.documento': docEntregador, 'entregador.nome': nomeEntregador, informacoes }),
    ler: () => { d.endereco = end.ler(); return structuredClone(r); },
  };
}

// Tudo o que vai na nota, para a pessoa conferir.
function resumo(r) {
  const d = r.destinatario || {}; const e = d.endereco || {};
  const linhas = (r.itens || []).map((i) => h('li', {},
    h('strong', {}, i.descricao || 'Sem descrição'), h('span', { class: 'nota-sub' }, `${comVirgula(i.quantidade)} ${i.unidade} × ${moeda(i.preco)}${centavos(i.desconto) ? ` − desconto ${moeda(i.desconto)}` : ''} = ${dinheiro(valorDoItem(i) - centavos(i.desconto))}`),
    h('span', { class: 'nota-sub' }, [`NCM ${i.ncm}`, i.cest && `CEST ${i.cest}`, `CFOP ${cfopDe(i)}`, i.csosn && `CSOSN ${i.csosn}`, i.csosn && 'PIS e Cofins no DAS (CST 49, sem valor)', i.cst && `ICMS CST ${i.cst}`, (i.cst === '00' || i.cst === '20') && `alíquota ${comVirgula(i.aliquota)}%`,
      i.cst === '20' && `redução ${comVirgula(i.reducao)}%`, i.pisCst && `PIS ${i.pisCst} (${comVirgula(i.pisAliquota || '0')}%)`, i.cofinsCst && `Cofins ${i.cofinsCst} (${comVirgula(i.cofinsAliquota || '0')}%)`,
      i.ibsCst && `IBS/CBS ${i.ibsCst} ${i.cClassTrib}`, i.ibsCst === '200' && `redução ${comVirgula(i.ibsReducao)}%`, `origem ${i.origem || '0'}`].filter(Boolean).join(' · '))));
  const pagos = (r.pagamentos || []).map((p) => h('li', {}, `${p.forma === '99' ? p.descricao : nomeDe(FORMAS, p.forma)}: ${p.valor ? moeda(p.valor) : 'o restante'}`,
    p.recebido ? ` · recebido ${moeda(p.recebido)}` : '', p.bandeira ? ` · ${nomeDe(BANDEIRAS, p.bandeira)}` : '', p.autorizacao ? ` · autorização ${p.autorizacao}` : ''));
  const total = totalDe(r);
  const emDinheiroRecebido = (r.pagamentos || []).find((p) => p.forma === '01' && p.recebido);
  const outros = (r.pagamentos || []).reduce((s, p) => s + (p === emDinheiroRecebido ? 0 : centavos(p.valor)), 0);
  const volta = emDinheiroRecebido ? centavos(emDinheiroRecebido.recebido) - (emDinheiroRecebido.valor ? centavos(emDinheiroRecebido.valor) : total - outros) : 0;
  return [
    h('h3', {}, 'Itens'), h('ul', { class: 'lista-simples' }, linhas),
    h('h3', {}, 'Cliente'), h('p', {}, d.documento ? `${d.nome || 'Sem nome'} · ${mascaraDocumento(d.documento)}` : 'Consumidor não identificado'),
    e.logradouro ? h('p', {}, `${e.logradouro}, ${e.numero || 'S/N'}${e.complemento ? `, ${e.complemento}` : ''} - ${e.bairro}, CEP ${e.cep}`) : null,
    d.email || d.fone ? h('p', { class: 'suave' }, [d.email, d.fone].filter(Boolean).join(' · ')) : null,
    r.entrega ? h('p', {}, `Entrega em domicílio${centavos(r.frete) ? `, taxa de ${moeda(r.frete)}` : ''} · ${r.entregador?.proprio === false ? `entregador: ${r.entregador.nome}` : 'feita pela própria empresa'}`) : h('p', {}, 'Venda presencial'),
    h('h3', {}, 'Pagamento'), h('ul', { class: 'lista-simples' }, pagos), volta > 0 ? h('p', {}, `Troco: ${dinheiro(volta)}`) : null,
    r.informacoes ? h('p', {}, `Observações: ${r.informacoes}`) : null,
  ].filter(Boolean);
}

export default {
  codigo: '65', nome: 'NFC-e', nomeLongo: 'Nota Fiscal de Consumidor Eletrônica', nomeLista: 'NFC-e emitidas',
  paraQue: 'venda ao consumidor',
  explicacao: 'Para lojas, mercados, lanchonetes e outros que vendem mercadoria direto ao consumidor, no balcão ou com entrega.',
  precisa: 'A empresa precisa de inscrição estadual, credenciamento de NFC-e na SEFAZ do estado e certificado A1.',
  rotuloDestinatario: 'Cliente', semDestinatario: 'Consumidor não identificado', rotuloValor: 'Total da nota', verPdf: 'Ver DANFE',
  sobreCancelar: 'Cancele só se a mercadoria não saiu. O prazo de referência é de 30 minutos; alguns estados aceitam até 24 horas, e o app deixa tentar: quem decide é a SEFAZ.',
  novo: () => ({ entrega: false, destinatario: { documento: '', nome: '', endereco: {} }, itens: [], frete: '', entregador: { proprio: true, documento: '', nome: '' }, pagamentos: [{ forma: '01' }], informacoes: '' }),

  async configuracao(dados, { emitente }) {
    const base = campo({ rotulo: 'Tirar o ICMS da base do PIS e da Cofins?', ajuda: 'Só no regime normal ou acima do sublimite. O contador confirma.', valor: dados.baseSemIcms || '', opcoes: [['', 'Escolha'], ['sim', 'Sim'], ['nao', 'Não']] });
    const informacoes = campo({ rotulo: 'Mensagem no rodapé do cupom', ajuda: 'Opcional. Sai em todas as vendas.', valor: dados.informacoes || '', atributos: { maxlength: 500 } });
    const regimeNormal = emitente?.crt === '2' || emitente?.crt === '3';
    return {
      nos: [regimeNormal ? base : h('details', { class: 'folha' }, h('summary', {}, 'Só para regime normal'), h('div', { class: 'folha-corpo' }, base)), informacoes],
      campos: { 'dados.baseSemIcms': base, 'dados.informacoes': informacoes },
      ler: () => ({ baseSemIcms: base.entrada.value, informacoes: informacoes.entrada.value }),
    };
  },
  formulario,
  resumo,

  produtos: 'Produtos', novoProduto: 'Novo produto', textoProdutos: 'Cadastre o que a loja vende, com NCM e tributação. Na venda, um toque inclui o produto.',
  colunaProduto: { rotulo: 'NCM', valor: (p) => p.ncm },
  produtoNovo: () => ({ codigo: '', descricao: '', gtin: '', ncm: '', cest: '', unidade: 'UN', preco: '', origem: '0' }),
  async formularioProduto(p, { emitente }) {
    const o = structuredClone(p);
    delete o.id; delete o.modelo;
    const nada = () => {};
    const descricao = ligado(o, 'descricao', { rotulo: 'Descrição', atributos: curto(120) }, { aoMudar: nada });
    const preco = ligado(o, 'preco', { rotulo: 'Preço de venda (R$)', atributos: curto(14, decimal) }, { aoMudar: nada, ...emDinheiro });
    const m = mercadoria(o, emitente?.crt || '1', nada);
    return { nos: [descricao, preco, ...m.nos], campos: { descricao, preco, ...m.campos }, ler: () => structuredClone(o) };
  },
};
