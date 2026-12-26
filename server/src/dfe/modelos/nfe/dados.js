// Rascunho e configuração da NF-e: o que entra (normalizar) e o que falta ou está errado (validar).
import { lerDocumento } from '../../../util/documentos.js';
import { municipio } from '../../../fiscal/tabelas.js';
import { dataHoraNaUf } from '../../chave.js';
import { antesDaVirada, centavos, inteiro, reais, simples, substituicaoTributaria, tabelas, valorDoItem } from '../nfce/calculo.js';
import { aliquotaValida, coletor, dig, dinheiro, documentoDigitado, endereco, escolha, fracao, gtinValido, mercadoria, objeto, texto } from '../nfce/dados.js';
import { OPERACOES, OUTRAS_SAIDAS, calcular, cfopDoItem, consumidorFinal, interestadual, ufDoDestino } from './calculo.js';

export { normalizarProduto, validarProduto } from '../nfce/dados.js'; // o mesmo cadastro de produtos da NFC-e

export const CSOSN = ['101', '102', '103', '300', '400', '500', '900'];
export const CST_ICMS = ['00', '20', '40', '41', '50', '51', '60', '90'];
const CST_PIS = ['01', '04', '06', '07', '08', '09', '49', '50', '70', '98', '99'];
const CST_IPI = ['50', '51', '52', '53', '54', '55', '99'];
export const FORMAS = ['01', '02', '03', '04', '05', '14', '15', '16', '17', '18', '99'];
// CFOP de devolução aceitos na finalidade 4 (e só nela): rejeições 327 e 328.
const DEVOLUCAO = new Set(['201', '202', '410', '411', '553', '556']);
const DEVOLUCAO_MEI = new Set(['1202', '1553', '2202', '2553', '5202', '6202']); // rejeição 1179
// Estados que não aceitam "contribuinte isento de inscrição" (rejeição 805).
const SEM_ISENTO = new Set(['AM', 'BA', 'CE', 'GO', 'MG', 'MS', 'MT', 'PA', 'PE', 'RN', 'SE', 'SP']);
const DATA = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const chaves = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[\n;,]+/)).slice(0, 200).map((c) => String(c ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^NFE(?=\d{44}$)/, '').slice(0, 60)).filter(Boolean);
export const chaveOk = (c) => {
  if (!/^\d{6}[0-9A-Z]{12}\d{26}$/.test(c)) return false;
  let soma = 0; let peso = 2;
  for (let i = 42; i >= 0; i--) { soma += (c.charCodeAt(i) - 48) * peso; peso = peso === 9 ? 2 : peso + 1; }
  return Number(c[43]) === (soma % 11 < 2 ? 0 : 11 - (soma % 11));
};

function item(x) {
  const i = objeto(x); const m = mercadoria(i);
  return { ...m, quantidade: fracao(i.quantidade ?? '1'), desconto: dinheiro(i.desconto),
    // Listas da NF-e, maiores que as da NFC-e.
    csosn: escolha(i.csosn, CSOSN), cst: escolha(i.cst, CST_ICMS), pisCst: escolha(i.pisCst, CST_PIS), cofinsCst: escolha(i.cofinsCst, CST_PIS),
    cfopFixo: dig(i.cfopFixo, 4), cBenef: texto(i.cBenef, 12).toUpperCase(), ipiCst: escolha(i.ipiCst, CST_IPI), ipiAliquota: fracao(i.ipiAliquota), ipiDevolvido: dinheiro(i.ipiDevolvido), detalhe: texto(i.detalhe, 600) };
}
function transporte(v) {
  const t = objeto(v); const q = objeto(t.transportador);
  return {
    modalidade: escolha(t.modalidade, ['0', '1', '2', '3', '4', '9']) || '9',
    transportador: { documento: documentoDigitado(q.documento), nome: texto(q.nome, 200), ie: texto(q.ie, 20).toUpperCase().replace(/[.\-/\s]/g, ''), endereco: texto(q.endereco, 200), municipioIbge: dig(q.municipioIbge, 7) },
    placa: texto(t.placa, 10).toUpperCase().replace(/[^0-9A-Z]/g, ''), placaUf: texto(t.placaUf, 2).toUpperCase(),
    volumes: texto(t.volumes, 15).replace(/\D/g, ''), especie: texto(t.especie, 80), pesoLiquido: peso(t.pesoLiquido), pesoBruto: peso(t.pesoBruto),
  };
}
// Peso em quilos, guardado com vírgula e três casas ("1500,000"): "1.500" digitado é mil e quinhentos, "1.5" é um e meio.
function peso(v) {
  const t = texto(v, 20).replace(/\s|kg$/gi, '');
  const n = /^\d{1,3}(\.\d{3})+(,\d{1,3})?$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : /^\d{1,12}([.,]\d{1,3})?$/.test(t) ? t.replace(',', '.') : null;
  return n === null ? t : Number(n).toFixed(3).replace('.', ',');
}

export function normalizar(rascunho) {
  const r = objeto(rascunho); const d = objeto(r.destinatario); const difal = objeto(r.difal);
  const operacao = Object.hasOwn(OPERACOES, r.operacao) ? r.operacao : 'venda';
  return {
    operacao, saida: operacao === 'outra' && Object.hasOwn(OUTRAS_SAIDAS, r.saida) ? String(r.saida) : '', natureza: texto(r.natureza, 100),
    consumidorFinal: r.consumidorFinal === true, presenca: escolha(r.presenca, ['1', '2', '3', '9']) || '9',
    referencias: chaves(r.referencias),
    destinatario: { clienteId: d.clienteId ? texto(d.clienteId, 64) : '', documento: documentoDigitado(d.documento), nome: texto(d.nome, 300), email: texto(d.email, 80).toLowerCase(), fone: dig(d.fone, 14),
      indIEDest: escolha(d.indIEDest, ['1', '2', '9']), ie: texto(d.ie, 20).toUpperCase().replace(/[.\-/\s]/g, ''), endereco: endereco(d.endereco) },
    itens: (Array.isArray(r.itens) ? r.itens : []).slice(0, 990).map(item),
    frete: dinheiro(r.frete), seguro: dinheiro(r.seguro), outras: dinheiro(r.outras),
    transporte: transporte(r.transporte),
    difal: { aliqInterna: fracao(difal.aliqInterna), fcp: fracao(difal.fcp) },
    parcelas: OPERACOES[operacao].semPagamento ? [] : (Array.isArray(r.parcelas) ? r.parcelas : []).slice(0, 120).map((x) => { const p = objeto(x); return { vencimento: texto(p.vencimento, 10), valor: dinheiro(p.valor) }; }),
    pagamentos: OPERACOES[operacao].semPagamento ? [] : (Array.isArray(r.pagamentos) ? r.pagamentos : []).slice(0, 20).map((x) => {
      const p = objeto(x); const forma = escolha(p.forma, FORMAS);
      return { forma, valor: dinheiro(p.valor), descricao: forma === '99' ? texto(p.descricao, 100) : '' };
    }),
    pedido: texto(r.pedido, 80), informacoes: texto(r.informacoes, 5000),
  };
}

export function normalizarConfig(dados) {
  const c = objeto(dados);
  return { baseSemIcms: escolha(c.baseSemIcms, ['sim', 'nao']), creditoSimples: fracao(c.creditoSimples), informacoes: texto(c.informacoes, 1500),
    autorizados: (Array.isArray(c.autorizados) ? c.autorizados : String(c.autorizados ?? '').split(/[\n,;]+/)).slice(0, 12).map((x) => documentoDigitado(String(x ?? '').trim())).filter(Boolean) };
}
export function validarConfig(c, { emitente, prestador }) {
  const k = coletor();
  if (emitente.ie === 'ISENTO') k.erro('emitente.ie', 'A NF-e exige o número da inscrição estadual.');
  if (emitente.crt === '2' || emitente.crt === '3') k.exigir(!!c.baseSemIcms, 'dados.baseSemIcms', 'Diga se o ICMS sai da base do PIS e da Cofins. O contador confirma.');
  if (c.creditoSimples) k.exigir(emitente.crt === '1' && aliquotaValida(c.creditoSimples) && Number(c.creditoSimples) > 0 && Number(c.creditoSimples) < 5, 'dados.creditoSimples', emitente.crt === '1' ? 'O crédito do Simples fica entre 1,25% e 3,95%. O contador informa o do mês.' : 'O crédito só vale para empresa do Simples Nacional. Deixe em branco.');
  k.exigir(c.autorizados.length <= 10, 'dados.autorizados', 'São no máximo 10 CPF ou CNPJ.');
  for (const a of c.autorizados) if (!lerDocumento(a) || lerDocumento(a).numero === prestador?.documento) { k.erro('dados.autorizados', 'Confira os CPF ou CNPJ autorizados: um por linha, sem o da própria empresa.'); break; }
  if (c.informacoes) k.escrito(c.informacoes, 'dados.informacoes', 'Observação', { max: 1000 });
  return k.erros;
}

function validarItem(k, ctx, i, n) {
  const { rascunho: r, uf } = ctx; const crt = ctx.emitente.crt; const op = OPERACOES[r.operacao];
  const campo = (c) => `itens.${n}.${c}`; const quem = `Item ${n + 1}: `;
  k.escrito(i.descricao, campo('descricao'), `${quem}descrição`, { min: 1, max: 120 });
  k.escrito(i.codigo, campo('codigo'), `${quem}código`, { max: 60 });
  k.exigir(!i.gtin || gtinValido(i.gtin), campo('gtin'), `${quem}o código de barras (GTIN) não confere. Corrija ou deixe em branco.`);
  k.exigir(/^\d{8}$/.test(i.ncm) && i.ncm !== '00000000', campo('ncm'), `${quem}informe o NCM com 8 números.`);
  k.exigir(!i.cest || /^\d{7}$/.test(i.cest), campo('cest'), `${quem}o CEST tem 7 números.`);
  k.escrito(i.unidade, campo('unidade'), `${quem}unidade (UN, KG...)`, { min: 1, max: 6 });
  k.exigir(centavos(i.preco) > 0 && centavos(i.preco) <= 99_999_999_00, campo('preco'), `${quem}informe o preço, maior que zero.`);
  k.exigir(!!i.origem, campo('origem'), `${quem}escolha a origem da mercadoria.`);
  if (i.detalhe) k.escrito(i.detalhe, campo('detalhe'), `${quem}informação adicional`, { max: 500 });
  const qtd = inteiro(i.quantidade, 4);
  k.exigir(qtd > 0 && qtd <= 99_999_999_999, campo('quantidade'), `${quem}informe a quantidade, maior que zero (até 4 casas).`);
  k.exigir(!i.desconto || /^\d+\.\d{2}$/.test(i.desconto), campo('desconto'), `${quem}confira o desconto.`);
  if (qtd > 0 && centavos(i.preco) > 0) {
    k.exigir(valorDoItem(i) > 0, campo('quantidade'), `${quem}o valor do item ficou zero. Confira quantidade e preço.`);
    k.exigir(centavos(i.desconto) <= valorDoItem(i), campo('desconto'), `${quem}o desconto é maior que o valor do item.`);
  }

  // ICMS
  const naoContribuinte = r.destinatario.indIEDest === '9';
  const taxa = (c, nome) => k.exigir(aliquotaValida(i[c]) && Number(i[c]) > 0, campo(c), `${quem}informe ${nome} (em %). O contador confirma.`);
  if (simples(crt)) {
    k.exigir(!!i.csosn, campo('csosn'), `${quem}escolha a situação do ICMS (CSOSN). O contador confirma qual.`);
    if (i.csosn === '101') k.exigir(!!ctx.config.creditoSimples, campo('csosn'), `${quem}para o CSOSN 101, informe na configuração da NF-e o percentual de crédito do Simples.`);
    if (naoContribuinte && !op.entrada && !['915', '916', '912', '913'].includes(r.saida)) k.exigir(!['101', '900'].includes(i.csosn), campo('csosn'), `${quem}para cliente sem inscrição estadual use 102, 103, 300, 400 ou 500.`);
    if (i.csosn === '900' && i.aliquota) taxa('aliquota', 'a alíquota do ICMS');
  } else {
    k.exigir(!!i.cst, campo('cst'), `${quem}escolha a situação do ICMS (CST). O contador confirma qual.`);
    const automatica = interestadual(r, uf) && op.finalidade === '1';
    if (['00', '20', '90'].includes(i.cst) && !automatica) taxa('aliquota', 'a alíquota do ICMS');
    if (i.cst === '20') taxa('reducao', 'quanto a base do ICMS é reduzida');
    if (naoContribuinte && !op.entrada && r.operacao === 'venda') k.exigir(!['50', '51'].includes(i.cst), campo('cst'), `${quem}suspensão e diferimento não valem para cliente sem inscrição estadual.`);
    if (r.destinatario.indIEDest === '2') k.exigir(!['50', '51'].includes(i.cst) || ['915', '916', '912', '913'].includes(r.saida), campo('cst'), `${quem}suspensão e diferimento não valem para contribuinte isento de inscrição.`);
  }
  if (i.reducao) k.exigir(aliquotaValida(i.reducao), campo('reducao'), `${quem}confira a redução da base.`);
  if (i.cBenef) k.exigir(/^([0-9A-Z]{8}|[0-9A-Z]{10}|SEM CBENEF)$/.test(i.cBenef), campo('cBenef'), `${quem}o código de benefício tem 8 ou 10 caracteres.`);
  if (substituicaoTributaria(crt, i)) k.exigir(!!i.cest, campo('cest'), `${quem}com substituição tributária a SEFAZ exige o CEST (7 números).`);

  // CFOP
  const cfop = cfopDoItem(r, i, { uf, crt });
  const inicial = op.entrada ? (interestadual(r, uf) ? '2' : '1') : interestadual(r, uf) ? '6' : '5';
  if (!cfop) { if (r.operacao !== 'outra') k.erro(campo('cfopFixo'), `${quem}informe o CFOP.`); } else {
    const certo = /^\d{4}$/.test(cfop) && cfop[0] === inicial;
    k.exigir(certo, campo('cfopFixo'), `${quem}para este destino o CFOP começa com ${inicial}.`);
    const deDevolucao = DEVOLUCAO.has(cfop.slice(1)) || (op.entrada && naoContribuinte && cfop.slice(1) === '949');
    if (certo && op.finalidade === '4') k.exigir(crt === '4' ? DEVOLUCAO_MEI.has(cfop) : deDevolucao, campo('cfopFixo'), `${quem}o CFOP ${cfop} não é de devolução.${crt === '4' ? ' O MEI usa 5202 ou 6202.' : ''}`);
    if (certo && op.finalidade === '1') k.exigir(!DEVOLUCAO.has(cfop.slice(1)), campo('cfopFixo'), `${quem}o CFOP ${cfop} é de devolução. Escolha a operação "Devolução".`);
  }

  // IPI
  if (['50', '99'].includes(i.ipiCst)) k.exigir(aliquotaValida(i.ipiAliquota), campo('ipiAliquota'), `${quem}informe a alíquota do IPI (em %), mesmo que seja zero.`);
  if (i.ipiDevolvido) k.exigir(op.finalidade === '4' && /^\d+\.\d{2}$/.test(i.ipiDevolvido), campo('ipiDevolvido'), `${quem}o IPI devolvido só vale na devolução.`);

  // PIS, Cofins, IBS e CBS (fora do Simples)
  if (!simples(crt)) {
    for (const [sigla, nome] of [['pis', 'PIS'], ['cofins', 'Cofins']]) {
      const cst = i[`${sigla}Cst`];
      if (!k.exigir(!!cst, campo(`${sigla}Cst`), `${quem}escolha a situação do ${nome} (CST). O contador confirma.`)) continue;
      k.exigir(op.entrada ? Number(cst) >= 50 : Number(cst) < 50 || cst === '99', campo(`${sigla}Cst`), op.entrada ? `${quem}na nota de entrada o CST do ${nome} é 50, 70, 98 ou 99.` : `${quem}o CST ${cst} do ${nome} é de entrada. Escolha um de saída.`);
      if (['01', '49', '50', '70', '98', '99'].includes(cst)) k.exigir(aliquotaValida(i[`${sigla}Aliquota`]), campo(`${sigla}Aliquota`), `${quem}informe a alíquota do ${nome} (em %), mesmo que seja zero.`);
    }
  }
  if (crt === '3') {
    k.exigir(!!i.ibsCst, campo('ibsCst'), `${quem}escolha a situação do IBS/CBS (CST). O contador confirma.`);
    k.exigir(/^\d{6}$/.test(i.cClassTrib) && (!i.ibsCst || i.cClassTrib.startsWith(i.ibsCst)), campo('cClassTrib'), `${quem}informe a classificação do IBS/CBS (cClassTrib): 6 números que começam pelo CST escolhido.`);
    if (i.ibsCst === '200') k.exigir(/^(100|\d{1,2})(\.\d{1,4})?$/.test(i.ibsReducao) && Number(i.ibsReducao) > 0 && Number(i.ibsReducao) <= 100, campo('ibsReducao'), `${quem}informe a redução da alíquota do IBS/CBS (em %).`);
  }
}

export function validar(ctx) {
  const k = coletor();
  const r = ctx.rascunho; const { uf } = ctx; const crt = ctx.emitente.crt; const op = OPERACOES[r.operacao];
  k.exigir(/^\d{2,14}$/.test(ctx.emitente.ie), null, 'A NF-e exige inscrição estadual: informe o número na configuração.');
  if (crt === '2' || crt === '3') k.exigir(!!ctx.config.baseSemIcms, null, 'Falta dizer, na configuração da NF-e, se o ICMS sai da base do PIS e da Cofins.');
  const rt = ctx.respTec;
  const respOk = rt && /^\w{14}$/.test(rt.cnpj) && rt.contato.length >= 2 && rt.contato.length <= 60 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rt.email) && rt.email.length <= 60 && /^\d{6,14}$/.test(rt.fone);
  if (tabelas.respTecObrigatorio.ufs.includes(uf)) k.exigir(respOk, null, 'Neste estado a SEFAZ exige o responsável técnico do sistema: quem administra o servidor precisa informar NOTAVEZ_RESPTEC_CNPJ, _CONTATO, _EMAIL e _FONE.');

  if (r.operacao === 'outra') k.exigir(!!r.saida, 'saida', 'Escolha o tipo de saída (brinde, conserto, demonstração…).');
  if (r.natureza) k.escrito(r.natureza, 'natureza', 'Natureza da operação', { max: 60 });

  // ---- cliente
  const d = r.destinatario; const doc = lerDocumento(d.documento); const en = d.endereco; const m = municipio(en.municipioIbge);
  k.exigir(!!doc, 'destinatario.documento', 'Informe o CPF ou CNPJ do cliente.');
  if (doc) k.exigir(doc.numero !== ctx.prestador.documento, 'destinatario.documento', 'O CNPJ do cliente é o da própria empresa. Confira.');
  k.escrito(d.nome, 'destinatario.nome', 'O nome do cliente', { min: 2, max: 60 });
  if (d.email) k.exigir(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email) && d.email.length <= 60, 'destinatario.email', 'Confira o e-mail.');
  if (d.fone) k.exigir(/^\d{6,14}$/.test(d.fone), 'destinatario.fone', 'Confira o telefone, com DDD.');
  k.exigir(/^\d{8}$/.test(en.cep), 'destinatario.endereco.cep', 'O CEP tem 8 números.');
  k.escrito(en.logradouro, 'destinatario.endereco.logradouro', 'A rua', { min: 2, max: 60 });
  k.escrito(en.numero, 'destinatario.endereco.numero', 'O número do endereço (ou S/N)', { min: 1, max: 60 });
  k.escrito(en.complemento, 'destinatario.endereco.complemento', 'O complemento', { max: 60 });
  k.escrito(en.bairro, 'destinatario.endereco.bairro', 'O bairro', { min: 2, max: 60 });
  k.exigir(!!m, 'destinatario.endereco.municipioIbge', 'Escolha a cidade na lista.');
  if (k.exigir(!!d.indIEDest, 'destinatario.indIEDest', 'Diga se o cliente é contribuinte do ICMS (tem inscrição estadual).')) {
    if (d.indIEDest === '1') k.exigir(/^\d{2,14}$/.test(d.ie), 'destinatario.ie', 'Informe a inscrição estadual do cliente, só números.');
    else k.exigir(!d.ie, 'destinatario.ie', 'Cliente sem inscrição estadual: deixe este campo em branco ou marque que é contribuinte.');
    if (d.indIEDest === '2' && m) k.exigir(!SEM_ISENTO.has(m.uf), 'destinatario.indIEDest', `A SEFAZ de ${m.uf} não aceita "isento de inscrição". Escolha "Não é contribuinte" ou informe a inscrição.`);
  }

  // ---- itens
  k.exigir(r.itens.length > 0, 'itens', 'Inclua pelo menos um produto.');
  r.itens.forEach((i, n) => validarItem(k, ctx, i, n));
  for (const [c, nome] of [['frete', 'o frete'], ['seguro', 'o seguro'], ['outras', 'as outras despesas']]) k.exigir(!r[c] || /^\d+\.\d{2}$/.test(r[c]), c, `Confira ${nome}.`);

  // ---- notas de origem
  if (op.finalidade === '4') k.exigir(r.referencias.length > 0, 'referencias', 'Informe a chave de acesso (44 números) da nota que está sendo devolvida.');
  const ruins = r.referencias.map((c, n) => (chaveOk(c) ? null : n + 1)).filter(Boolean);
  if (ruins.length) k.erro('referencias', `Confira a ${ruins[0]}ª chave: são 44 posições, com dígito verificador.`);
  else k.exigir(new Set(r.referencias).size === r.referencias.length, 'referencias', 'Há chave repetida.');

  // ---- diferencial de alíquota
  const data = dataHoraNaUf(uf, ctx.em).slice(0, 10);
  const c = calcular({ rascunho: r, emitente: ctx.emitente, config: ctx.config, data, uf });
  if (c.total.difal) {
    k.exigir(aliquotaValida(r.difal.aliqInterna) && Number(r.difal.aliqInterna) > 0, 'difal.aliqInterna', `Venda para consumidor de outro estado: informe a alíquota interna do ICMS em ${ufDoDestino(r)} (em %).`);
    k.exigir(!r.difal.fcp || aliquotaValida(r.difal.fcp), 'difal.fcp', 'Confira o percentual do fundo de pobreza (FCP) do destino. Se não houver, deixe em branco.');
  }

  // ---- transporte
  const t = r.transporte; const q = t.transportador;
  if (q.documento) k.exigir(!!lerDocumento(q.documento), 'transporte.transportador.documento', 'Confira o CPF ou CNPJ da transportadora.');
  if (q.nome) k.escrito(q.nome, 'transporte.transportador.nome', 'Nome da transportadora', { min: 2, max: 60 });
  if (q.endereco) k.escrito(q.endereco, 'transporte.transportador.endereco', 'Endereço da transportadora', { max: 60 });
  if (q.ie) { k.exigir(/^(\d{2,14}|ISENTO)$/.test(q.ie), 'transporte.transportador.ie', 'A inscrição estadual da transportadora tem só números.'); k.exigir(!!municipio(q.municipioIbge), 'transporte.transportador.municipioIbge', 'Com a inscrição estadual, informe a cidade da transportadora.'); }
  if (t.placa) k.exigir(/^([A-Z]{3}\d[0-9A-Z]\d{2}|[A-Z0-9]{2,4}\d{3,4})$/.test(t.placa) && t.placa.length === 7, 'transporte.placa', 'Confira a placa (ex.: ABC1D23).');
  if (t.placaUf) k.exigir(/^[A-Z]{2}$/.test(t.placaUf), 'transporte.placaUf', 'Confira a UF da placa.');
  if (t.especie) k.escrito(t.especie, 'transporte.especie', 'Espécie dos volumes', { max: 60 });
  for (const [campo, nome] of [['pesoLiquido', 'líquido'], ['pesoBruto', 'bruto']]) k.exigir(!t[campo] || /^\d{1,12},\d{3}$/.test(t[campo]), `transporte.${campo}`, `Confira o peso ${nome}, em quilos.`);

  // ---- total, pagamento e parcelas
  const total = c.total.vNF;
  if (r.itens.length) k.exigir(total > 0, 'itens', 'O total da nota precisa ser maior que zero.');
  if (!op.semPagamento) {
    k.exigir(r.pagamentos.length > 0, 'pagamentos', 'Escolha como o cliente paga.');
    r.pagamentos.forEach((p, n) => {
      k.exigir(!!p.forma, `pagamentos.${n}.forma`, 'Escolha a forma de pagamento.');
      k.exigir(!p.valor || /^\d+\.\d{2}$/.test(p.valor), `pagamentos.${n}.valor`, 'Confira o valor.');
      if (p.forma === '99') k.escrito(p.descricao, `pagamentos.${n}.descricao`, 'Qual foi a forma de pagamento', { min: 2, max: 60 });
    });
    if (r.pagamentos.length && total > 0) k.exigir(c.pag.abertas <= 1 && c.pag.soma === total, 'pagamentos', `Os pagamentos somam R$ ${virgula(c.pag.soma)}, mas a nota é de R$ ${virgula(total)}.`);
    r.parcelas.forEach((p, n) => {
      const campo = `parcelas.${n}.vencimento`;
      if (!k.exigir(DATA.test(p.vencimento), campo, `Informe o vencimento da ${n + 1}ª parcela.`)) return;
      k.exigir(p.vencimento >= data, campo, 'O vencimento não pode ser antes da emissão.');
      if (n) k.exigir(p.vencimento >= r.parcelas[n - 1].vencimento, campo, 'As parcelas ficam em ordem de vencimento.');
      k.exigir(!p.valor || /^\d+\.\d{2}$/.test(p.valor), `parcelas.${n}.valor`, 'Confira o valor da parcela.');
      if (total > 0) k.exigir(c.parcelas.lista[n].vValor > 0, `parcelas.${n}.valor`, 'Informe o valor desta parcela.');
    });
    if (r.parcelas.length && total > 0) k.exigir(c.parcelas.abertas <= 1 && c.parcelas.soma === total, 'parcelas', `As parcelas somam R$ ${virgula(c.parcelas.soma)}, mas a nota é de R$ ${virgula(total)}.`);
  }
  if (r.pedido) k.escrito(r.pedido, 'pedido', 'Número do pedido', { max: 60 });
  if (r.informacoes) k.escrito(r.informacoes, 'informacoes', 'Observações', { max: 3000 });
  return k.erros;
}
const virgula = (c) => reais(c).replace('.', ',');

export function avisos(ctx) {
  const lista = []; const r = ctx.rascunho; const crt = ctx.emitente.crt;
  const data = dataHoraNaUf(ctx.uf, ctx.em).slice(0, 10);
  if (r.itens.some((i) => substituicaoTributaria(crt, i))) lista.push('Há item com ICMS já pago por substituição tributária. O app não informa o valor retido na compra: se o seu estado exigir, a SEFAZ recusa (códigos 906 ou 938). Fale com o contador.');
  if (interestadual(r, ctx.uf) && !consumidorFinal(r) && r.operacao === 'venda') lista.push('Venda para outro estado: alguns produtos têm substituição tributária no destino, que o app ainda não calcula. Confirme com o contador.');
  if (crt === '2') lista.push('Empresa acima do sublimite do Simples: confirme com o contador a frase que precisa sair nas observações.');
  if (crt === '3' && antesDaVirada(data)) lista.push('IBS e CBS aparecem na nota como teste (até 28/02/2027): não são cobrados do cliente nem somam no total.');
  if (r.presenca === '2' && r.operacao === 'venda') lista.push('Venda por aplicativo ou site de terceiros (com intermediador) ainda não é atendida: esta nota sai como venda direta da empresa.');
  return lista;
}
