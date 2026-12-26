// Rascunho, configuração e produto da NFCom: o que entra (normalizar) e o que falta ou está errado (validar).
import { lerDocumento, somenteDigitos } from '../../../util/documentos.js';
import { semTipografia, caractereRecusado } from '../../../util/texto.js';
import { valorDecimal } from '../../../util/entrada.js';
import { municipio } from '../../../fiscal/tabelas.js';
import { calcular } from './calculo.js';
import { classes, regras, vigente, TIPOS_ASSINANTE, TIPOS_SERVICO, UNIDADES, CFOP_POR_ATIVIDADE, UF_SEM_ISENTO, CST_ICMS, CST_PIS_COFINS } from './tabelas.js';

// ---------------------------------------------------------------- normalização
// Sem cortar no tamanho do leiaute: o que passa do limite é apontado, para nada sumir da nota em silêncio.
const texto = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? semTipografia(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const dig = (v, max) => somenteDigitos(texto(v)).slice(0, max);
const dataIso = (v) => texto(v, 20);
// Número como texto com ponto; o que não dá para ler fica como foi digitado.
function decimal(v, casas = 2) {
  const t = texto(v, 20).replace('%', '').trim();
  if (!t) return '';
  if (casas === 2) return valorDecimal(t) || t;
  const n = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return /^\d{1,9}(\.\d{1,4})?$/.test(n) ? n.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : t;
}
const objeto = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const escolha = (v, lista) => (lista.includes(String(v ?? '')) ? String(v) : '');

function tributacao(b) {
  return { cst: escolha(b.cst, CST_ICMS), aliquota: decimal(b.aliquota, 4), reducao: decimal(b.reducao, 4), cBenef: texto(b.cBenef, 20), fcp: decimal(b.fcp, 4) };
}
function item(x) {
  const i = objeto(x);
  return {
    codigo: texto(i.codigo), descricao: texto(i.descricao, 300), cClass: dig(i.cClass, 7), telecom: i.telecom !== false, unidade: escolha(i.unidade, Object.keys(UNIDADES)) || '4',
    quantidade: decimal(i.quantidade ?? '1', 4), preco: decimal(i.preco), desconto: decimal(i.desconto), icms: tributacao(objeto(i.icms)),
  };
}

export function normalizar(rascunho) {
  const r = objeto(rascunho);
  const d = objeto(r.destinatario); const e = objeto(d.endereco); const a = objeto(r.assinante); const f = objeto(r.fatura);
  const doc = lerDocumento(d.documento);
  const tipoDoc = doc?.tipo ?? null;
  return {
    destinatario: {
      clienteId: d.clienteId ? texto(d.clienteId, 64) : '',
      documento: doc?.numero ?? texto(d.documento, 30), nome: texto(d.nome, 300), email: texto(d.email, 80).toLowerCase(), fone: dig(d.fone, 14),
      indIEDest: tipoDoc === 'CPF' ? '9' : escolha(d.indIEDest, ['1', '2', '9']) || '9',
      ie: texto(d.ie, 20).toUpperCase().replace(/[^0-9A-Z]/g, ''), atividade: escolha(d.atividade, Object.keys(CFOP_POR_ATIVIDADE)),
      endereco: { cep: dig(e.cep, 8), municipioIbge: dig(e.municipioIbge, 7), logradouro: texto(e.logradouro), numero: texto(e.numero) || 'S/N', complemento: texto(e.complemento), bairro: texto(e.bairro) },
    },
    assinante: {
      codigo: texto(a.codigo, 60), tipo: escolha(a.tipo, Object.keys(TIPOS_ASSINANTE)) || (tipoDoc === 'CNPJ' ? '1' : '3'), tipoServico: escolha(a.tipoServico, Object.keys(TIPOS_SERVICO)) || '4',
      contrato: texto(a.contrato, 60), contratoInicio: dataIso(a.contratoInicio), contratoFim: dataIso(a.contratoFim), terminal: dig(a.terminal, 14),
    },
    itens: (Array.isArray(r.itens) ? r.itens : []).slice(0, 990).map(item),
    fatura: {
      competencia: texto(f.competencia, 7), vencimento: dataIso(f.vencimento), periodoInicio: dataIso(f.periodoInicio), periodoFim: dataIso(f.periodoFim),
      semBoleto: f.semBoleto === true, linhaDigitavel: texto(f.linhaDigitavel, 80).replace(/[\s.-]/g, ''), formaQuitacao: texto(f.formaQuitacao, 100),
      pix: texto(f.pix, 2100),
    },
    informacoes: texto(r.informacoes, 2000),
  };
}

export function normalizarConfig(dados) {
  const c = objeto(dados);
  return {
    pisCst: escolha(c.pisCst, CST_PIS_COFINS), pisAliquota: decimal(c.pisAliquota, 4), cofinsCst: escolha(c.cofinsCst, CST_PIS_COFINS), cofinsAliquota: decimal(c.cofinsAliquota, 4),
    baseSemIcms: escolha(c.baseSemIcms, ['sim', 'nao']), fust: decimal(c.fust, 4), funttel: decimal(c.funttel, 4),
  };
}

export function normalizarProduto(p) {
  const i = item(p);
  return { codigo: i.codigo, descricao: i.descricao, cClass: i.cClass, telecom: i.telecom, unidade: i.unidade, preco: i.preco, icms: i.icms };
}

// ---------------------------------------------------------------- validação
const percentual = (v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) < 100;
const dataValida = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v) && v >= '1900';

function coletor() {
  const erros = [];
  const erro = (campo, mensagem) => erros.push({ campo, mensagem });
  const exigir = (ok, campo, mensagem) => { if (!ok) erro(campo, mensagem); return !!ok; };
  // Texto que vai para o XML: obrigatório (ou não), tamanho e só o que a SEFAZ aceita.
  const escrito = (v, campo, nome, max, { min = 1, opcional = false } = {}) => {
    if (!v) { if (!opcional) erro(campo, `Falta preencher: ${nome}.`); return; }
    const ruim = caractereRecusado(v);
    if (ruim) erro(campo, `${nome}: o sinal "${ruim}" não é aceito pela SEFAZ. Apague e escreva sem ele.`);
    else if (v.length > max) erro(campo, `${nome}: use até ${max} letras (tem ${v.length}).`);
    else if (v.length < min) erro(campo, `${nome}: escreva pelo menos ${min} letras.`);
  };
  return { erros, erro, exigir, escrito };
}

const regimeNormal = (crt) => crt === '2' || crt === '3';

function validarTributacao(v, icms, caminho) {
  if (!v.exigir(CST_ICMS.includes(icms.cst), `${caminho}.icms.cst`, 'Escolha a situação do ICMS (CST). Pergunte ao contador.')) return;
  if (['00', '20'].includes(icms.cst)) v.exigir(percentual(icms.aliquota) && Number(icms.aliquota) > 0, `${caminho}.icms.aliquota`, 'Informe a alíquota do ICMS (%).');
  if (icms.cst === '20') v.exigir(percentual(icms.reducao) && Number(icms.reducao) > 0, `${caminho}.icms.reducao`, 'Informe o percentual de redução da base (%).');
  if (icms.aliquota) v.exigir(percentual(icms.aliquota), `${caminho}.icms.aliquota`, 'A alíquota do ICMS vai de 0 a 99,99%.');
  if (icms.fcp) v.exigir(percentual(icms.fcp), `${caminho}.icms.fcp`, 'O percentual do fundo de pobreza (FCP) vai de 0 a 99,99%.');
  if (icms.cBenef) v.exigir(/^([!-ÿ]{8}|[!-ÿ]{10})$/.test(icms.cBenef), `${caminho}.icms.cBenef`, 'O código de benefício fiscal tem 8 ou 10 caracteres.');
}

function validarClasse(v, cClass, caminho) {
  const c = classes.get(cClass);
  if (!v.exigir(c, `${caminho}.cClass`, 'Escolha a classificação (cClass) na lista.')) return;
  v.exigir(!c.recusado, `${caminho}.cClass`, `O app ainda não emite ${c.recusado}. Escolha outra classificação.`);
}

export function validarProduto(p, { emitente } = {}) {
  const v = coletor();
  v.escrito(p.codigo, 'codigo', 'código do plano ou serviço', 60);
  v.escrito(p.descricao, 'descricao', 'descrição', 120);
  validarClasse(v, p.cClass, '');
  v.exigir(!p.preco || (/^\d{1,11}\.\d{2}$/.test(p.preco)), 'preco', 'Confira o preço.');
  if (p.telecom && regimeNormal(emitente?.crt)) validarTributacao(v, p.icms, '');
  return v.erros.map((e) => ({ ...e, campo: e.campo.replace(/^\./, '') }));
}

export function validarConfig(dados, { emitente }) {
  const v = coletor();
  v.exigir(emitente.crt !== '4', 'emitente.crt', 'MEI não emite NFCom. Se a empresa saiu do MEI, troque o regime tributário.');
  if (emitente.crt === '3') {
    v.exigir(dados.pisCst, 'pisCst', 'Escolha a situação (CST) do PIS.');
    v.exigir(percentual(dados.pisAliquota), 'pisAliquota', 'Informe a alíquota do PIS (%). Se não paga, informe 0.');
    v.exigir(dados.cofinsCst, 'cofinsCst', 'Escolha a situação (CST) da Cofins.');
    v.exigir(percentual(dados.cofinsAliquota), 'cofinsAliquota', 'Informe a alíquota da Cofins (%). Se não paga, informe 0.');
    v.exigir(dados.baseSemIcms, 'baseSemIcms', 'Diga se o ICMS sai da base do PIS e da Cofins.');
    v.exigir(percentual(dados.fust), 'fust', 'Informe o percentual do FUST (se não paga, 0).');
    v.exigir(percentual(dados.funttel), 'funttel', 'Informe o percentual do FUNTTEL (se não paga, 0).');
  }
  return v.erros;
}

// Linha digitável do boleto: os três primeiros campos têm dígito próprio (módulo 10).
function modulo10(s) {
  let soma = 0;
  for (let i = s.length - 1, peso = 2; i >= 0; i--, peso = 3 - peso) { const n = Number(s[i]) * peso; soma += n > 9 ? n - 9 : n; }
  return (10 - (soma % 10)) % 10;
}
export function linhaDigitavelValida(l) {
  if (/^8\d{47}$/.test(l)) return true; // contas de arrecadação (48): o dígito varia com o convênio
  if (!/^\d{47}$/.test(l)) return false;
  return [[0, 9], [10, 20], [21, 31]].every(([de, ate]) => modulo10(l.slice(de, ate)) === Number(l[ate]));
}

export function validar(ctx) {
  const v = coletor();
  const r = ctx.rascunho; const emit = ctx.emitente; const crt = emit.crt;
  const data = dataNaUf(ctx);

  if (crt === '4') v.erro('emitente.crt', 'MEI não emite NFCom. Confira o regime tributário na configuração.');
  if (['1', '2'].includes(crt) && vigente(regras.simplesSemAtualizacao, data)) {
    v.erro('emitente.crt', 'Desde 01/03/2027 a NFCom do Simples Nacional exige novos campos de IBS e CBS que esta versão do app não tem. Atualize o app antes de emitir.');
  }
  v.exigir(/^\d{2,14}$/.test(emit.ie), 'emitente.ie', 'A inscrição estadual da empresa é obrigatória (só números).');
  v.exigir(emit.endereco.logradouro.length >= 2 && emit.endereco.bairro.length >= 2, 'emitente.endereco', 'Complete o endereço da empresa na configuração (rua e bairro com pelo menos 2 letras).');
  if (crt === '3') for (const e of validarConfig(ctx.config, { emitente: emit })) {
    // Com a CBS cobrada (01/03/2027) não há PIS nem Cofins: a configuração deles deixa de ser exigida.
    if (vigente(regras.pisCofins, data) || ['fust', 'funttel'].includes(e.campo)) v.erro(`config.${e.campo}`, `Na configuração da NFCom: ${e.mensagem}`);
  }

  const d = r.destinatario; const doc = lerDocumento(d.documento);
  v.exigir(doc, 'destinatario.documento', 'CPF ou CNPJ do assinante inválido. Confira os números.');
  v.escrito(d.nome, 'destinatario.nome', 'nome do assinante', 60, { min: 2 });
  const end = d.endereco; const mun = municipio(end.municipioIbge);
  v.exigir(/^\d{8}$/.test(end.cep), 'destinatario.endereco.cep', 'O CEP tem 8 números.');
  v.exigir(mun, 'destinatario.endereco.municipioIbge', 'Escolha a cidade na lista.');
  v.escrito(end.logradouro, 'destinatario.endereco.logradouro', 'rua', 60, { min: 2 });
  v.escrito(end.numero, 'destinatario.endereco.numero', 'número', 60);
  v.escrito(end.bairro, 'destinatario.endereco.bairro', 'bairro', 60, { min: 2 });
  v.escrito(end.complemento, 'destinatario.endereco.complemento', 'complemento', 60, { opcional: true });
  if (d.fone) v.exigir(/^\d{7,12}$/.test(d.fone), 'destinatario.fone', 'Confira o telefone, com DDD.');
  if (d.email) v.exigir(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email) && !caractereRecusado(d.email) && d.email.length <= 60, 'destinatario.email', 'Confira o e-mail.');
  if (d.indIEDest === '1') v.exigir(/^\d{2,14}$/.test(d.ie), 'destinatario.ie', 'Informe a inscrição estadual do cliente, ou marque que ele não é contribuinte.');
  if (d.indIEDest === '2') v.exigir(!UF_SEM_ISENTO.has(mun?.uf), 'destinatario.indIEDest', `O estado ${mun?.uf} não aceita "isento de inscrição". Escolha "não é contribuinte" ou informe a inscrição.`);

  const a = r.assinante;
  v.escrito(a.codigo, 'assinante.codigo', 'código do assinante', 30);
  v.escrito(a.contrato, 'assinante.contrato', 'número do contrato', 20);
  v.exigir(dataValida(a.contratoInicio), 'assinante.contratoInicio', 'Informe a data de início do contrato.');
  if (a.contratoFim) v.exigir(dataValida(a.contratoFim) && a.contratoFim >= a.contratoInicio, 'assinante.contratoFim', 'O fim do contrato não pode ser antes do início.');
  if (a.terminal) v.exigir(/^\d{7,12}$/.test(a.terminal), 'assinante.terminal', 'O telefone do contrato tem de 7 a 12 números, com DDD.');

  v.exigir(r.itens.length, 'itens', 'Inclua pelo menos um plano ou serviço.');
  r.itens.forEach((i, n) => {
    const p = `itens.${n}`;
    v.escrito(i.codigo, `${p}.codigo`, `código do item ${n + 1}`, 60);
    v.escrito(i.descricao, `${p}.descricao`, `descrição do item ${n + 1}`, 120);
    validarClasse(v, i.cClass, p);
    v.exigir(/^\d{1,7}(\.\d{1,4})?$/.test(i.quantidade) && Number(i.quantidade) > 0, `${p}.quantidade`, `Item ${n + 1}: informe a quantidade.`);
    const preco = v.exigir(/^\d{1,9}\.\d{2}$/.test(i.preco) && Number(i.preco) > 0, `${p}.preco`, `Item ${n + 1}: informe o preço, maior que zero.`);
    if (i.desconto) v.exigir(/^\d{1,9}\.\d{2}$/.test(i.desconto) && (!preco || Number(i.desconto) <= Number(i.preco) * Number(i.quantidade)), `${p}.desconto`, `Item ${n + 1}: o desconto não pode passar do valor do item.`);
    if (i.telecom && regimeNormal(crt)) validarTributacao(v, i.icms, p);
  });

  // Outro estado: CFOP 6xxx. Para quem não é contribuinte no regime normal há partilha do ICMS, que o app não calcula.
  if (crt === '3' && mun && mun.uf !== ctx.uf && d.indIEDest === '9' && r.itens.some((i) => i.telecom)) {
    v.erro('destinatario.endereco.municipioIbge', `O assinante é de outro estado (${mun.uf}) e não é contribuinte: há partilha do ICMS, que o app ainda não calcula.`);
  }

  const f = r.fatura;
  v.exigir(/^20\d{2}-(0[1-9]|1[0-2])$/.test(f.competencia), 'fatura.competencia', 'Informe o mês de referência da fatura.');
  v.exigir(dataValida(f.vencimento), 'fatura.vencimento', 'Informe o vencimento.');
  if (f.periodoInicio || f.periodoFim) {
    v.exigir(dataValida(f.periodoInicio), 'fatura.periodoInicio', 'Informe o início do período de uso (ou deixe os dois em branco).');
    v.exigir(dataValida(f.periodoFim) && f.periodoFim >= f.periodoInicio, 'fatura.periodoFim', 'O fim do período de uso não pode ser antes do início.');
  }
  if (f.semBoleto) v.escrito(f.formaQuitacao, 'fatura.formaQuitacao', 'como a fatura é paga', 100, { min: 3 });
  else v.exigir(linhaDigitavelValida(f.linhaDigitavel), 'fatura.linhaDigitavel', 'Confira a linha digitável do boleto (47 ou 48 números), ou marque "sem boleto".');
  if (f.pix) v.escrito(f.pix, 'fatura.pix', 'Pix copia e cola', 2000, { min: 2 });
  v.escrito(r.informacoes, 'informacoes', 'observações', 2000, { opcional: true });

  if (!v.erros.length) {
    const c = calcular({ ...ctx, data });
    v.exigir(c.total.vNF > 0 && c.itens.every((i) => i.vProd >= 0) && Object.values(c.total).every((x) => x >= 0),
      'itens', 'As deduções e os descontos não podem passar do valor cobrado: o total precisa ser maior que zero.');
    v.exigir(c.total.vNF < 1e11, 'itens', 'O total da nota é grande demais.');
  }
  return v.erros;
}

// Data de emissão (AAAA-MM-DD) no fuso do estado do emitente.
export function dataNaUf(ctx) {
  if (ctx.emissao) return ctx.emissao.slice(0, 10);
  const fuso = ctx.uf === 'AC' ? 5 : ['AM', 'RO', 'RR', 'MT', 'MS'].includes(ctx.uf) ? 4 : 3;
  return new Date(ctx.em.getTime() - fuso * 3600_000).toISOString().slice(0, 10);
}
