// Rascunho, configuração e produto da NFC-e: o que entra (normalizar) e o que falta ou está errado (validar).
import { lerDocumento, somenteDigitos } from '../../../util/documentos.js';
import { semTipografia, caractereRecusado } from '../../../util/texto.js';
import { valorDecimal } from '../../../util/entrada.js';
import { municipio } from '../../../fiscal/tabelas.js';
import { dataHoraNaUf } from '../../chave.js';
import { tabelas, antesDaVirada, totais, pagamentos, valorDoItem, centavos, inteiro, reais, simples, substituicaoTributaria, cfopDoItem, FORMAS } from './calculo.js';

export const CSOSN = ['102', '103', '300', '400', '500'];
export const CST_ICMS = ['00', '20', '40', '41', '60'];
export const CST_PIS = ['01', '04', '06', '07', '08', '09', '49', '99'];
export const CST_IBS = ['000', '200', '400', '410'];
export const CFOPS = ['5101', '5102', '5103', '5104', '5115', '5405'];

// ---------------------------------------------------------------- normalização
export const objeto = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// Corta bem acima do limite do leiaute: o excesso é apontado, para nada sumir da nota em silêncio.
export const texto = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? semTipografia(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const dig = (v, max) => somenteDigitos(texto(v)).slice(0, max);
export const escolha = (v, lista) => (lista.includes(String(v ?? '')) ? String(v) : '');
export const dinheiro = (v) => { const t = texto(v, 20); return t ? valorDecimal(t) || t : ''; };
// Quantidade e alíquota: até quatro casas; vírgula ou ponto como separador decimal.
export function fracao(v) {
  const t = texto(v, 20).replace('%', '').trim();
  const n = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const m = /^(\d{1,9})(?:\.(\d{0,4}))?$/.exec(n);
  if (!m) return t;
  const casas = (m[2] || '').replace(/0+$/, '');
  return `${Number(m[1])}${casas ? `.${casas}` : ''}`;
}
export function endereco(v) {
  const e = objeto(v);
  return { cep: dig(e.cep, 8), municipioIbge: dig(e.municipioIbge, 7), logradouro: texto(e.logradouro), numero: texto(e.numero), complemento: texto(e.complemento), bairro: texto(e.bairro) };
}
function tributacao(x) {
  return {
    origem: escolha(x.origem, ['0', '1', '2', '3', '4', '5', '6', '7', '8']), cfop: escolha(x.cfop, CFOPS),
    csosn: escolha(x.csosn, CSOSN), cst: escolha(x.cst, CST_ICMS), aliquota: fracao(x.aliquota), reducao: fracao(x.reducao),
    pisCst: escolha(x.pisCst, CST_PIS), pisAliquota: fracao(x.pisAliquota), cofinsCst: escolha(x.cofinsCst, CST_PIS), cofinsAliquota: fracao(x.cofinsAliquota),
    ibsCst: escolha(x.ibsCst, CST_IBS), cClassTrib: dig(x.cClassTrib, 6), ibsReducao: fracao(x.ibsReducao),
  };
}
export function mercadoria(x) {
  const i = objeto(x);
  return { codigo: texto(i.codigo, 80), descricao: texto(i.descricao, 300), gtin: dig(i.gtin, 20), ncm: dig(i.ncm, 10), cest: dig(i.cest, 9), unidade: texto(i.unidade, 10).toUpperCase(), preco: dinheiro(i.preco), ...tributacao(i) };
}
const item = (x) => ({ ...mercadoria(x), quantidade: fracao(objeto(x).quantidade ?? '1'), desconto: dinheiro(objeto(x).desconto) });
export const documentoDigitado = (v) => lerDocumento(v)?.numero ?? texto(v, 30);

export function normalizar(rascunho) {
  const r = objeto(rascunho);
  const d = objeto(r.destinatario); const t = objeto(r.entregador);
  return {
    entrega: r.entrega === true,
    destinatario: { clienteId: d.clienteId ? texto(d.clienteId, 64) : '', documento: documentoDigitado(d.documento), nome: texto(d.nome, 300), email: texto(d.email, 80).toLowerCase(), fone: dig(d.fone, 14), endereco: endereco(d.endereco) },
    itens: (Array.isArray(r.itens) ? r.itens : []).slice(0, 990).map(item),
    frete: r.entrega === true ? dinheiro(r.frete) : '',
    entregador: { proprio: t.proprio !== false, documento: documentoDigitado(t.documento), nome: texto(t.nome, 300) },
    pagamentos: (Array.isArray(r.pagamentos) ? r.pagamentos : []).slice(0, 20).map((x) => {
      const p = objeto(x);
      const forma = escolha(p.forma, Object.keys(FORMAS));
      return { forma, valor: dinheiro(p.valor), recebido: forma === '01' ? dinheiro(p.recebido) : '', descricao: forma === '99' ? texto(p.descricao, 100) : '',
        bandeira: escolha(p.bandeira, ['01', '02', '03', '05', '06', '07', '99']), autorizacao: texto(p.autorizacao, 130) };
    }),
    informacoes: texto(r.informacoes, 3000),
  };
}

export function normalizarConfig(dados) {
  const c = objeto(dados);
  return { baseSemIcms: escolha(c.baseSemIcms, ['sim', 'nao']), informacoes: texto(c.informacoes, 1000) };
}
export const normalizarProduto = (p) => mercadoria(p);

// ---------------------------------------------------------------- validação
export function coletor() {
  const erros = [];
  const erro = (campo, mensagem) => { erros.push({ campo, mensagem }); };
  const exigir = (ok, campo, mensagem) => { if (!ok) erro(campo, mensagem); return !!ok; };
  // Texto do XML: tamanho do leiaute e só os sinais que a SEFAZ aceita.
  const escrito = (v, campo, nome, { min = 0, max }) => {
    if (v.length < min) return erro(campo, v ? `${nome}: escreva pelo menos ${min} letras.` : `Informe ${nome[0].toLowerCase()}${nome.slice(1)}.`);
    if (v.length > max) return erro(campo, `${nome}: use no máximo ${max} letras.`);
    const c = caractereRecusado(v);
    if (c) erro(campo, `${nome}: a SEFAZ não aceita o sinal "${c}" (como emoji). Apague e escreva de outro jeito.`);
  };
  return { erros, erro, exigir, escrito };
}

export function gtinValido(g) {
  if (!/^(\d{8}|\d{12,14})$/.test(g)) return false;
  let soma = 0;
  for (let i = g.length - 2, peso = 3; i >= 0; i--, peso = 4 - peso) soma += Number(g[i]) * peso;
  return (10 - (soma % 10)) % 10 === Number(g.at(-1));
}
export const aliquotaValida = (v) => /^\d{1,2}(\.\d{1,4})?$/.test(v);

// Regras comuns ao item da venda e ao produto do cadastro. `prefixo`: "itens.0." ou "".
function validarMercadoria(k, i, crt, prefixo, quem) {
  const campo = (n) => `${prefixo}${n}`;
  k.escrito(i.descricao, campo('descricao'), `${quem}descrição`, { min: 1, max: 120 });
  k.escrito(i.codigo, campo('codigo'), `${quem}código`, { max: 60 });
  k.exigir(!i.gtin || gtinValido(i.gtin), campo('gtin'), `${quem}o código de barras (GTIN) não confere. Digite os 8, 12, 13 ou 14 números, ou deixe em branco.`);
  k.exigir(/^\d{8}$/.test(i.ncm) && i.ncm !== '00000000', campo('ncm'), `${quem}informe o NCM com 8 números (está na nota de compra ou pergunte ao contador).`);
  k.exigir(!i.cest || /^\d{7}$/.test(i.cest), campo('cest'), `${quem}o CEST tem 7 números.`);
  k.escrito(i.unidade, campo('unidade'), `${quem}unidade (UN, KG...)`, { min: 1, max: 6 });
  k.exigir(centavos(i.preco) > 0 && centavos(i.preco) <= 99_999_999_00, campo('preco'), `${quem}informe o preço, maior que zero.`);
  k.exigir(crt === '4' || i.origem, campo('origem'), `${quem}escolha a origem da mercadoria.`);

  if (simples(crt)) {
    if (crt === '4') k.exigir(['102', '300'].includes(i.csosn), campo('csosn'), `${quem}MEI usa só CSOSN 102 (tributada sem crédito) ou 300 (imune).`);
    else k.exigir(!!i.csosn, campo('csosn'), `${quem}escolha a situação do ICMS (CSOSN). O contador confirma qual.`);
  } else if (k.exigir(!!i.cst, campo('cst'), `${quem}escolha a situação do ICMS (CST). O contador confirma qual.`)) {
    if (i.cst === '00' || i.cst === '20') k.exigir(aliquotaValida(i.aliquota) && Number(i.aliquota) > 0, campo('aliquota'), `${quem}informe a alíquota do ICMS (em %). O contador confirma.`);
    if (i.cst === '20') k.exigir(aliquotaValida(i.reducao) && Number(i.reducao) > 0, campo('reducao'), `${quem}informe quanto a base do ICMS é reduzida (em %).`);
  }
  const st = substituicaoTributaria(crt, i);
  const cfop = cfopDoItem(crt, i);
  if (crt === '4') k.exigir(cfop === '5102', campo('cfop'), `${quem}MEI usa só o CFOP 5102.`);
  else if (i.cst || i.csosn) k.exigir(st ? cfop === '5405' : cfop !== '5405', campo('cfop'), st ? `${quem}com substituição tributária o CFOP é 5405.` : `${quem}o CFOP 5405 só vale com substituição tributária.`);

  if (!simples(crt)) {
    for (const [sigla, nome] of [['pis', 'PIS'], ['cofins', 'Cofins']]) {
      const cst = i[`${sigla}Cst`];
      if (!k.exigir(!!cst, campo(`${sigla}Cst`), `${quem}escolha a situação do ${nome} (CST). O contador confirma.`)) continue;
      if (['01', '49', '99'].includes(cst)) k.exigir(aliquotaValida(i[`${sigla}Aliquota`]), campo(`${sigla}Aliquota`), `${quem}informe a alíquota do ${nome} (em %), mesmo que seja zero.`);
    }
  }
  if (crt === '3') {
    k.exigir(!!i.ibsCst, campo('ibsCst'), `${quem}escolha a situação do IBS/CBS (CST). O contador confirma.`);
    k.exigir(/^\d{6}$/.test(i.cClassTrib) && (!i.ibsCst || i.cClassTrib.startsWith(i.ibsCst)), campo('cClassTrib'),
      `${quem}informe a classificação do IBS/CBS (cClassTrib): 6 números que começam pelo CST escolhido. O contador confirma.`);
    if (i.ibsCst === '200') k.exigir(/^(100|\d{1,2})(\.\d{1,4})?$/.test(i.ibsReducao) && Number(i.ibsReducao) > 0 && Number(i.ibsReducao) <= 100, campo('ibsReducao'), `${quem}informe a redução da alíquota do IBS/CBS (em %) prevista para essa classificação.`);
  }
}

export function validarProduto(p, { emitente }) {
  const k = coletor();
  const crt = emitente?.crt;
  if (!k.exigir(!!crt, null, 'Ligue a NF-e ou a NFC-e desta empresa antes de cadastrar produtos.')) return k.erros;
  k.exigir(!!p.codigo, 'codigo', 'Dê um código ao produto (o que a loja já usa, ou 1, 2, 3...).');
  validarMercadoria(k, p, crt, '', '');
  return k.erros;
}

export function validarConfig(dados, { emitente }) {
  const k = coletor();
  if (emitente.crt === '2' || emitente.crt === '3') k.exigir(!!dados.baseSemIcms, 'dados.baseSemIcms', 'Diga se o ICMS sai da base do PIS e da Cofins. O contador confirma.');
  if (dados.informacoes) k.escrito(dados.informacoes, 'dados.informacoes', 'Mensagem do cupom', { max: 500 });
  return k.erros;
}

export const limiteIdentificacao = (uf) => centavos(tabelas.identificacao.porUf[uf]?.valor ?? tabelas.identificacao.padrao);

export function validar(ctx) {
  const k = coletor();
  const r = ctx.rascunho; const e = ctx.emitente; const crt = e.crt; const uf = ctx.uf;

  k.exigir(/^\d{2,14}$/.test(e.ie), null, 'A NFC-e exige inscrição estadual: informe o número em Configuração (isento não emite).');
  if (crt === '2' || crt === '3') k.exigir(!!ctx.config.baseSemIcms, null, 'Falta dizer, na Configuração da NFC-e, se o ICMS sai da base do PIS e da Cofins.');
  const rt = ctx.respTec;
  const respOk = rt && /^\w{14}$/.test(rt.cnpj) && rt.contato.length >= 2 && rt.contato.length <= 60 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rt.email) && rt.email.length <= 60 && /^\d{6,14}$/.test(rt.fone);
  if (tabelas.respTecObrigatorio.ufs.includes(uf)) k.exigir(respOk, null, 'Neste estado a SEFAZ exige o responsável técnico do sistema: quem administra o servidor precisa informar NOTAVEZ_RESPTEC_CNPJ, _CONTATO, _EMAIL e _FONE.');

  // ---- itens
  k.exigir(r.itens.length > 0, 'itens', 'Inclua pelo menos um produto na venda.');
  r.itens.forEach((i, n) => {
    const quem = `Item ${n + 1}: `;
    validarMercadoria(k, i, crt, `itens.${n}.`, quem);
    const qtd = inteiro(i.quantidade, 4);
    k.exigir(qtd > 0 && qtd <= 99_999_999_999, `itens.${n}.quantidade`, `${quem}informe a quantidade, maior que zero (até 4 casas).`);
    k.exigir(!i.desconto || /^\d+\.\d{2}$/.test(i.desconto), `itens.${n}.desconto`, `${quem}confira o desconto.`);
    if (qtd > 0 && centavos(i.preco) > 0) {
      k.exigir(valorDoItem(i) > 0, `itens.${n}.quantidade`, `${quem}o valor do item ficou zero. Confira quantidade e preço.`);
      k.exigir(centavos(i.desconto) <= valorDoItem(i), `itens.${n}.desconto`, `${quem}o desconto é maior que o valor do item.`);
    }
  });

  // ---- total e limites
  const t = totais(r);
  if (r.itens.length) k.exigir(t.vNF > 0, 'itens', 'O total da venda precisa ser maior que zero.');
  k.exigir(t.vNF < centavos(tabelas.identificacao.teto), 'itens', 'Vendas de R$ 200.000,00 ou mais não podem sair em NFC-e: emita NF-e.');

  // ---- cliente
  const d = r.destinatario;
  const doc = lerDocumento(d.documento);
  const limite = limiteIdentificacao(uf);
  const acimaDoPadrao = t.vNF >= centavos(tabelas.identificacao.padrao);
  if (d.documento) k.exigir(!!doc, 'destinatario.documento', 'CPF ou CNPJ inválido. Confira os números ou apague.');
  else if (r.entrega) k.erro('destinatario.documento', 'Na entrega em domicílio a SEFAZ exige o CPF ou CNPJ do cliente.');
  else if (t.vNF >= limite) k.erro('destinatario.documento', `Em vendas a partir de R$ ${reais(limite).replace('.', ',')} é preciso informar o CPF ou CNPJ do cliente.`);
  if (doc) k.exigir(doc.numero !== ctx.prestador.documento, 'destinatario.documento', 'O CNPJ do cliente é o da própria empresa. Confira.');
  if (d.nome || r.entrega || acimaDoPadrao) k.escrito(d.nome, 'destinatario.nome', 'O nome do cliente', { min: 2, max: 60 });
  if (d.nome || d.email || d.fone) k.exigir(!!d.documento, 'destinatario.documento', 'Para pôr os dados do cliente na nota, informe o CPF ou CNPJ.');
  if (d.email) k.exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email) && d.email.length <= 60, 'destinatario.email', 'Confira o e-mail.');
  if (d.fone) k.exigir(/^\d{6,14}$/.test(d.fone), 'destinatario.fone', 'Confira o telefone, com DDD.');
  const en = d.endereco;
  const temEndereco = Object.values(en).some(Boolean);
  if (r.entrega || acimaDoPadrao || temEndereco) {
    k.exigir(!!d.documento, 'destinatario.documento', 'Para pôr o endereço na nota, informe o CPF ou CNPJ.');
    k.exigir(/^\d{8}$/.test(en.cep), 'destinatario.endereco.cep', 'O CEP tem 8 números.');
    k.escrito(en.logradouro, 'destinatario.endereco.logradouro', 'A rua', { min: 2, max: 60 });
    k.escrito(en.numero, 'destinatario.endereco.numero', 'O número do endereço (ou S/N)', { min: 1, max: 60 });
    k.escrito(en.complemento, 'destinatario.endereco.complemento', 'O complemento', { max: 60 });
    k.escrito(en.bairro, 'destinatario.endereco.bairro', 'O bairro', { min: 2, max: 60 });
    const m = municipio(en.municipioIbge);
    if (k.exigir(!!m, 'destinatario.endereco.municipioIbge', 'Escolha a cidade na lista.')) {
      k.exigir(m.uf === uf, 'destinatario.endereco.municipioIbge', 'NFC-e não vale para cliente de outro estado: emita NF-e.');
    }
  }

  // ---- entrega
  if (r.entrega) {
    k.exigir(!r.frete || /^\d+\.\d{2}$/.test(r.frete), 'frete', 'Confira a taxa de entrega.');
    if (!r.entregador.proprio) {
      k.exigir(!!lerDocumento(r.entregador.documento), 'entregador.documento', 'Informe o CPF ou CNPJ de quem faz a entrega.');
      k.escrito(r.entregador.nome, 'entregador.nome', 'Nome de quem entrega', { min: 2, max: 60 });
    }
  }

  // ---- pagamento
  k.exigir(r.pagamentos.length > 0, 'pagamentos', 'Escolha como o cliente pagou.');
  const pag = pagamentos(r, t.vNF);
  r.pagamentos.forEach((p, n) => {
    const campo = (c) => `pagamentos.${n}.${c}`;
    k.exigir(!!p.forma, campo('forma'), 'Escolha a forma de pagamento.');
    k.exigir(!p.valor || /^\d+\.\d{2}$/.test(p.valor), campo('valor'), 'Confira o valor do pagamento.');
    if (p.forma === '01' && p.recebido) {
      if (k.exigir(/^\d+\.\d{2}$/.test(p.recebido), campo('recebido'), 'Confira o valor recebido.')) {
        k.exigir(centavos(p.recebido) >= pag.lista[n].valor, campo('recebido'), `O valor recebido é menor que os R$ ${reais(pag.lista[n].valor).replace('.', ',')} pagos em dinheiro.`);
      }
    }
    if (p.forma === '99') k.escrito(p.descricao, campo('descricao'), 'Qual foi a forma de pagamento', { min: 2, max: 60 });
    if (p.autorizacao) k.escrito(p.autorizacao, campo('autorizacao'), 'Código de autorização', { max: 128 });
    if (t.vNF > 0) k.exigir(pag.lista[n].valor > 0, campo('valor'), 'Este pagamento ficou sem valor. Informe quanto foi ou remova.');
  });
  if (r.pagamentos.length && t.vNF > 0) {
    k.exigir(pag.emAberto <= 1, 'pagamentos', 'Informe o valor de cada forma de pagamento (só uma pode ficar em branco, com o restante).');
    if (pag.emAberto <= 1) k.exigir(pag.soma === t.vNF, 'pagamentos', `Os pagamentos somam R$ ${reais(pag.soma).replace('.', ',')}, mas a venda é de R$ ${reais(t.vNF).replace('.', ',')}.`);
  }

  if (r.informacoes) k.escrito(r.informacoes, 'informacoes', 'Observações', { max: 2000 });
  return k.erros;
}

export function avisos(ctx) {
  const lista = [];
  const r = ctx.rascunho; const t = totais(r);
  const data = dataHoraNaUf(ctx.uf, ctx.em).slice(0, 10);
  const uf = tabelas.identificacao.porUf[ctx.uf];
  if (uf && !uf.confirmado && t.vNF >= centavos(uf.valor) && t.vNF < centavos(tabelas.identificacao.padrao)) lista.push(`O app pede o CPF ou CNPJ a partir de R$ ${uf.valor.replace('.', ',')} neste estado, mas esse limite ainda não foi confirmado na SEFAZ.`);
  if (r.itens.some((i) => substituicaoTributaria(ctx.emitente.crt, i) && !i.cest)) lista.push('Há item com substituição tributária sem CEST. A lei costuma exigir: confirme o código com o contador.');
  if (r.itens.some((i) => substituicaoTributaria(ctx.emitente.crt, i))) lista.push('O app não informa o ICMS-ST retido na compra. Se o seu estado exigir esses valores, a SEFAZ vai recusar: fale com o contador.');
  if (ctx.emitente.crt === '3' && antesDaVirada(data)) lista.push('IBS e CBS aparecem na nota como teste (até 28/02/2027): não são cobrados do cliente nem somam no total.');
  if (r.entrega) lista.push('Venda por aplicativo ou site de terceiros (com intermediador) ainda não é atendida: esta nota sai como venda direta da empresa.');
  return lista;
}
