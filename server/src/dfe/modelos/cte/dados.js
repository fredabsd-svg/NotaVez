// Rascunho do CT-e: o que a tela manda vira só campos conhecidos (normalizar), a conferência aponta tudo de uma vez
// (validar) e o que dá para deduzir (percurso, CFOP, tributos) é calculado aqui, em centavos inteiros.
import { readFileSync } from 'node:fs';
import { municipio } from '../../../fiscal/tabelas.js';
import { lerDocumento, cnpjValido, cpfValido, formatarDocumento } from '../../../util/documentos.js';
import { semTipografia, caractereRecusado } from '../../../util/texto.js';
import { valorDecimal } from '../../../util/entrada.js';
import { FIM_REGRAS_2026 } from '../../../fiscal/regras/vigencia.js';
import { digitoDaChave, dataHoraNaUf } from '../../chave.js';

const { vigencias } = JSON.parse(readFileSync(new URL('./ibscbs.json', import.meta.url), 'utf8'));
export const vigenciaIbsCbs = (data) => vigencias.find((v) => data >= v.de && data <= v.ate) ?? null;

export const ATIVIDADES = { industria: '352', comercio: '353', transportadora: '351', comunicacao: '354', energia: '355', rural: '356' };
export const SITUACOES_ICMS = ['00', '20', '40', '41', '51', '60', '90'];
const COM_IMPOSTO = new Set(['00', '20', '60', '90']);
// UFs em que a SEFAZ não aceita a inscrição "ISENTO" para o tomador (rejeição 617).
const SEM_ISENTO = new Set(['AM', 'BA', 'CE', 'GO', 'MG', 'MS', 'MT', 'PE', 'RN', 'SE', 'SP']);
const TETO = 999_999_999; // R$ 9.999.999,99 (rejeição 650)
export const PAPEIS = { remetente: 'remetente', destinatario: 'destinatário', outro: 'quem paga o frete', expedidor: 'expedidor', recebedor: 'recebedor' };

// ----------------------------------------------------------------- normalizar
const texto = (v, max) => (typeof v === 'string' || typeof v === 'number' ? semTipografia(v).replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim().slice(0, max).trim() : '');
const digitos = (v, max) => texto(v, 40).replace(/\D/g, '').slice(0, max);
const objeto = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const dinheiro = (v) => valorDecimal(v) || texto(v, 20);
export function percentual(v) {
  const t = texto(v, 10).replace('%', '').trim().replace(',', '.');
  return /^\d{1,2}(\.\d{1,2})?$/.test(t) ? Number(t).toFixed(2) : t;
}
// Peso em kg, com até 4 casas. Sempre guardado com 4: "1.500" digitado é mil e quinhentos, "1.5000" é um e meio.
export function peso(v) {
  const t = texto(v, 20).replace(/\s|kg$/gi, '');
  let s = null;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,4})?$/.test(t)) s = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d+([.,]\d{1,4})?$/.test(t)) s = t.replace(',', '.');
  return s !== null && s.split('.')[0].length <= 11 ? Number(s).toFixed(4) : t;
}

function parte(p) {
  const o = objeto(p); const e = objeto(o.endereco);
  const bruto = texto(o.documento, 30).toUpperCase();
  const r = {
    documento: lerDocumento(bruto)?.numero ?? bruto.replace(/[^0-9A-Z]/g, '').slice(0, 14),
    nome: texto(o.nome, 60),
    ie: /^\s*isent[oa]\s*$/i.test(String(o.ie ?? '')) ? 'ISENTO' : texto(o.ie, 20).replace(/[.\-/\s]/g, '').slice(0, 14),
    fone: digitos(o.fone, 14),
    email: texto(o.email, 60).toLowerCase(),
    endereco: { logradouro: texto(e.logradouro, 60), numero: texto(e.numero, 60), complemento: texto(e.complemento, 60), bairro: texto(e.bairro, 60), cep: digitos(e.cep, 8), municipioIbge: digitos(e.municipioIbge, 7) },
  };
  return [r.documento, r.nome, r.ie, r.fone, r.email, ...Object.values(r.endereco)].some(Boolean) ? r : null;
}

// Chaves coladas de qualquer jeito: uma por linha, separadas por vírgula ou em grupos de 4 (como no DANFE).
export function lerChaves(v) {
  const pedacos = (Array.isArray(v) ? v : String(v ?? '').split(/[\n;,]+/)).slice(0, 2100);
  const chaves = [];
  for (const p of pedacos) {
    const c = String(p ?? '').toUpperCase().replace(/^\s*NFE/, '').replace(/[^0-9A-Z]/g, '').slice(0, 44 * 2000);
    if (c.length > 44 && c.length % 44 === 0) chaves.push(...c.match(/.{44}/g)); else if (c) chaves.push(c.slice(0, 60));
  }
  return chaves.slice(0, 2001);
}

export function normalizar(rascunho) {
  const b = objeto(rascunho); const docs = objeto(b.documentos); const dec = objeto(docs.declaracao);
  const frete = objeto(b.frete); const carga = objeto(b.carga); const icms = objeto(b.icms); const difal = objeto(b.difal);
  return {
    pagador: ['remetente', 'destinatario', 'outro'].includes(b.pagador) ? b.pagador : '',
    atividade: Object.hasOwn(ATIVIDADES, b.atividade) ? b.atividade : '',
    remetente: parte(b.remetente), destinatario: parte(b.destinatario), outro: parte(b.outro), expedidor: parte(b.expedidor), recebedor: parte(b.recebedor),
    documentos: {
      tipo: docs.tipo === 'declaracao' ? 'declaracao' : 'nfe',
      chaves: lerChaves(docs.chaves),
      declaracao: { descricao: texto(dec.descricao, 100), numero: texto(dec.numero, 20), data: texto(dec.data, 10), valor: dinheiro(dec.valor) },
    },
    frete: {
      valor: dinheiro(frete.valor),
      componentes: (Array.isArray(frete.componentes) ? frete.componentes.slice(0, 20) : []).map((c) => ({ nome: texto(c?.nome, 15), valor: dinheiro(c?.valor) })).filter((c) => c.nome || c.valor),
    },
    carga: { valor: dinheiro(carga.valor), produto: texto(carga.produto, 60), peso: peso(carga.peso), volumes: texto(carga.volumes, 9).replace(/^0+(?=\d)/, ''), outras: texto(carga.outras, 30) },
    icms: { cst: SITUACOES_ICMS.includes(icms.cst) ? icms.cst : '', aliquota: percentual(icms.aliquota), reducao: percentual(icms.reducao), beneficio: texto(icms.beneficio, 10).toUpperCase() },
    difal: { naoSeAplica: difal.naoSeAplica === true, aliqInterna: percentual(difal.aliqInterna), fcp: percentual(difal.fcp) },
    inicioIbge: digitos(b.inicioIbge, 7), fimIbge: digitos(b.fimIbge, 7),
    observacao: texto(b.observacao, 1500),
  };
}

export function normalizarConfig(dados) {
  const b = objeto(dados); const icms = objeto(b.icms);
  return {
    rntrc: digitos(b.rntrc, 9), observacao: texto(b.observacao, 400),
    icms: { cst: SITUACOES_ICMS.includes(icms.cst) ? icms.cst : '', aliqInterna: percentual(icms.aliqInterna), aliqInterestadual: percentual(icms.aliqInterestadual), reducao: percentual(icms.reducao), beneficio: texto(icms.beneficio, 10).toUpperCase() },
  };
}

const regimeNormal = (crt) => crt === '2' || crt === '3';
const taxaValida = (v) => /^\d{1,2}\.\d{2}$/.test(v);
const beneficioValido = (v) => /^([!-ÿ]{8}|[!-ÿ]{10})$/.test(v);

export function validarConfig(c, { emitente }) {
  const erros = [];
  const falta = (campo, mensagem) => erros.push({ campo, mensagem });
  if (!/^\d{8}$/.test(c.rntrc)) falta('rntrc', 'Informe o RNTRC, o registro da transportadora na ANTT: são 8 números.');
  if (emitente.ie === 'ISENTO') falta('emitente.ie', 'Para emitir CT-e a empresa precisa de inscrição estadual (só números).');
  const recusado = caractereRecusado(c.observacao);
  if (recusado) falta('observacao', `A SEFAZ não aceita o sinal "${recusado}". Apague-o.`);
  if (!regimeNormal(emitente.crt)) return erros;
  const i = c.icms;
  if (!i.cst) falta('icms.cst', 'Escolha a situação do ICMS usada na maioria dos fretes (o contador confirma).');
  if (COM_IMPOSTO.has(i.cst)) {
    if (!taxaValida(i.aliqInterna)) falta('icms.aliqInterna', 'Informe a alíquota do ICMS para fretes dentro do estado (ex.: 20).');
    if (!taxaValida(i.aliqInterestadual)) falta('icms.aliqInterestadual', 'Informe a alíquota do ICMS para fretes para outro estado (ex.: 12).');
  }
  if (i.cst === '20' && !(taxaValida(i.reducao) && Number(i.reducao) > 0)) falta('icms.reducao', 'Informe quanto a base do ICMS é reduzida, em %.');
  if (i.reducao && !taxaValida(i.reducao)) falta('icms.reducao', 'Confira o percentual de redução.');
  if (i.beneficio && !beneficioValido(i.beneficio)) falta('icms.beneficio', 'O código de benefício tem 8 ou 10 caracteres. Deixe em branco se o seu estado não usa.');
  return erros;
}

// ----------------------------------------------------------------- contas
export const centavos = (v) => (/^\d{1,13}\.\d{2}$/.test(v ?? '') ? Number(v.replace('.', '')) : null);
export const reais = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
// base (centavos) x alíquota em percentual com até 4 casas, arredondando meio centavo para cima, sem ponto flutuante.
export function aplicar(base, aliquota) {
  const [i, d = ''] = String(aliquota).split('.');
  const p = BigInt(i) * 10000n + BigInt(d.padEnd(4, '0').slice(0, 4));
  return Number((BigInt(base) * p + 500000n) / 1000000n);
}

export function totalDoFrete(r) {
  const valores = [r.frete?.valor, ...(r.frete?.componentes ?? []).map((c) => c.valor)].map(centavos);
  return valores.reduce((s, v) => s + (v ?? 0), 0);
}

// Percurso, tomador e CFOP, sempre deduzidos dos dados.
export function derivar(r, { uf, emitente, config }) {
  const inicio = r.inicioIbge || r.expedidor?.endereco.municipioIbge || r.remetente?.endereco.municipioIbge || '';
  const fim = r.fimIbge || r.recebedor?.endereco.municipioIbge || r.destinatario?.endereco.municipioIbge || '';
  const [mIni, mFim] = [municipio(inicio), municipio(fim)];
  const interestadual = !!mIni && !!mFim && mIni.uf !== mFim.uf;
  const tomador = r.pagador ? r[r.pagador] : null;
  const indIEToma = !tomador?.ie ? '9' : tomador.ie === 'ISENTO' ? '2' : '1';
  const normal = regimeNormal(emitente.crt);
  const cfg = config?.icms ?? {};
  // ICMS devido ao estado onde o frete começa, diferente do estado da transportadora: CFOP x932 e, se tributado, "outra UF".
  const outraUf = !!mIni && mIni.uf !== uf;
  const cst = normal ? r.icms.cst || cfg.cst || '' : '';
  const da = (nota, padrao) => nota || (outraUf ? '' : padrao || '');
  const icms = !normal ? { grupo: 'ICMSSN' } : {
    grupo: ['40', '41', '51'].includes(cst) ? 'ICMS45' : cst === '60' ? 'ICMS60' : outraUf ? 'ICMSOutraUF' : `ICMS${cst}`,
    cst, outraUf,
    aliquota: da(r.icms.aliquota, interestadual ? cfg.aliqInterestadual : cfg.aliqInterna),
    reducao: r.icms.reducao || (cst === '20' || cst === '90' ? da('', cfg.reducao) : ''),
    beneficio: r.icms.beneficio || (cst === cfg.cst && !outraUf ? cfg.beneficio || '' : ''),
  };
  const sufixo = outraUf ? '932' : cst === '60' ? '360' : r.documentos.tipo === 'declaracao' ? '359' : indIEToma !== '1' ? '357' : ATIVIDADES[r.atividade] ?? '';
  return { inicio, fim, mIni, mFim, interestadual, tomador, indIEToma, icms, cfop: sufixo ? `${interestadual ? '6' : '5'}${sufixo}` : '', difal: emitente.crt === '3' && interestadual && indIEToma === '9' };
}

export function calcular(ctx) {
  const { rascunho: r, emitente } = ctx;
  const d = derivar(r, ctx);
  const total = totalDoFrete(r);
  const i = d.icms;
  const imp = { grupo: i.grupo, cst: i.cst, vBC: 0, pICMS: i.aliquota, pRedBC: i.reducao, vICMS: 0, vICMSDeson: 0, cBenef: i.beneficio };
  if (i.grupo !== 'ICMSSN') {
    const taxa = taxaValida(i.aliquota) ? i.aliquota : '0';
    const cheio = aplicar(total, taxa);
    imp.vBC = i.reducao && ['ICMS20', 'ICMS90', 'ICMSOutraUF'].includes(i.grupo) ? total - aplicar(total, taxaValida(i.reducao) ? i.reducao : '0') : total;
    imp.vICMS = i.grupo === 'ICMS45' ? 0 : aplicar(imp.vBC, taxa);
    if (i.beneficio && ['ICMS20', 'ICMS45'].includes(i.grupo)) imp.vICMSDeson = i.grupo === 'ICMS45' ? cheio : cheio - imp.vICMS;
  }
  let difal = null;
  if (d.difal && !r.difal.naoSeAplica) {
    const interna = taxaValida(r.difal.aliqInterna) ? r.difal.aliqInterna : '0';
    const fcp = taxaValida(r.difal.fcp) ? r.difal.fcp : '0.00';
    const inter = taxaValida(i.aliquota) ? i.aliquota : '0.00';
    const base = imp.vBC || total;
    difal = { vBC: base, pFCP: fcp, pInterna: interna === '0' ? '0.00' : interna, pInter: inter, vFCP: aplicar(base, fcp), vFim: Math.max(0, aplicar(base, interna) - aplicar(base, inter)) };
  }
  let ibs = null;
  const data = dataHoraNaUf(ctx.uf, ctx.em).slice(0, 10);
  const v = emitente.crt === '3' ? vigenciaIbsCbs(data) : null;
  if (v) {
    // O ICMS não entra na base do IBS/CBS (LC 214/2025, art. 12).
    const base = Math.max(0, total - (i.grupo === 'ICMS60' ? 0 : imp.vICMS) - (difal ? difal.vFim + difal.vFCP : 0));
    const [uf, mun, cbs] = [aplicar(base, v.pIBSUF), aplicar(base, v.pIBSMun), aplicar(base, v.pCBS)];
    ibs = { ...v, vBC: base, vIBSUF: uf, vIBSMun: mun, vIBS: uf + mun, vCBS: cbs };
  }
  return { ...d, data, total, imp, difal, ibs, vTotDFe: total + (ibs?.somaNoTotal ? ibs.vIBS + ibs.vCBS : 0) };
}

// ----------------------------------------------------------------- validar
export function chaveNfeValida(c) {
  if (!/^\d{6}[0-9A-Z]{12}\d{26}$/.test(c)) return false;
  const mes = Number(c.slice(4, 6));
  return mes >= 1 && mes <= 12 && c.slice(20, 22) === '55' && Number(c.slice(25, 34)) > 0 && Number(c.at(-1)) === digitoDaChave(c.slice(0, 43));
}
export const emitenteDaChave = (c) => { const d = c.slice(6, 20); return cnpjValido(d) ? d : d.startsWith('000') && cpfValido(d.slice(3)) ? d.slice(3) : d; };

export function validar(ctx) {
  const { rascunho: r, emitente, config: cfg, prestador } = ctx;
  const erros = [];
  const falta = (campo, mensagem) => erros.push({ campo, mensagem });
  const seguro = (campo, v, rotulo) => { const c = caractereRecusado(v); if (c) falta(campo, `${rotulo}: a SEFAZ não aceita o sinal "${c}". Apague-o.`); };
  const c = calcular(ctx);

  if (!/^\d{8}$/.test(cfg.rntrc ?? '')) falta(null, 'Falta o RNTRC da transportadora na configuração do CT-e.');
  if (emitente.ie === 'ISENTO') falta(null, 'Para emitir CT-e a empresa precisa de inscrição estadual. Corrija na configuração.');
  if (!r.pagador) falta('pagador', 'Diga quem paga o frete.');

  const obrigatorias = ['remetente', 'destinatario', ...(r.pagador === 'outro' ? ['outro'] : [])];
  for (const papel of ['remetente', 'destinatario', 'outro', 'expedidor', 'recebedor']) {
    const p = r[papel];
    if (papel === 'outro' && r.pagador !== 'outro') continue;
    const nome = PAPEIS[papel];
    if (!p) { if (obrigatorias.includes(papel)) falta(`${papel}.documento`, `Informe os dados de ${nome === 'quem paga o frete' ? nome : `quem é o ${nome}`}.`); continue; }
    const em = (campo) => `${papel}.${campo}`;
    const de = `(${nome})`;
    if (!lerDocumento(p.documento)) falta(em('documento'), `Confira o CPF ou CNPJ ${de}.`);
    if (p.nome.length < 2) falta(em('nome'), `Informe o nome ${de}.`);
    if (p.ie && !/^(\d{2,14}|ISENTO)$/.test(p.ie)) falta(em('ie'), `A inscrição estadual ${de} tem só números. Sem inscrição, deixe em branco.`);
    if (p.fone && !/^\d{6,14}$/.test(p.fone)) falta(em('fone'), `Confira o telefone ${de}, com DDD.`);
    if (p.email && !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(p.email)) falta(em('email'), `Confira o e-mail ${de}.`);
    const e = p.endereco;
    if (e.logradouro.length < 2) falta(em('endereco.logradouro'), `Informe a rua ${de}.`);
    if (!e.numero) falta(em('endereco.numero'), `Informe o número do endereço ${de}. Sem número, escreva S/N.`);
    if (e.bairro.length < 2) falta(em('endereco.bairro'), `Informe o bairro ${de}.`);
    if (e.cep && e.cep.length !== 8) falta(em('endereco.cep'), `O CEP ${de} tem 8 números.`);
    if (!municipio(e.municipioIbge)) falta(em('endereco.municipioIbge'), `Escolha a cidade ${de}.`);
    for (const [campo, v] of [['nome', p.nome], ['email', p.email], ['endereco.logradouro', e.logradouro], ['endereco.numero', e.numero], ['endereco.complemento', e.complemento], ['endereco.bairro', e.bairro]]) seguro(em(campo), v, `Campo ${de}`);
  }
  for (const [campo, v] of [['inicioIbge', r.inicioIbge], ['fimIbge', r.fimIbge]]) if (v && !municipio(v)) falta(campo, 'Escolha a cidade da lista ou deixe em branco.');

  const t = c.tomador;
  if (t && c.indIEToma === '1' && !ATIVIDADES[r.atividade] && !c.icms.outraUf && c.icms.cst !== '60' && r.documentos.tipo === 'nfe') falta('atividade', 'Escolha o ramo de quem paga o frete (indústria, comércio…).');
  if (t && c.indIEToma === '2' && SEM_ISENTO.has(municipio(t.endereco.municipioIbge)?.uf)) falta(`${r.pagador}.ie`, `A SEFAZ de ${municipio(t.endereco.municipioIbge).uf} não aceita "ISENTO" para quem paga o frete. Deixe a inscrição em branco.`);
  if (r.pagador === 'outro' && r.outro) {
    const igual = ['remetente', 'destinatario', 'expedidor', 'recebedor'].find((p) => r[p]?.documento && r[p].documento === r.outro.documento);
    if (igual) falta('pagador', `Quem paga o frete tem o mesmo CPF/CNPJ do ${PAPEIS[igual]}. Escolha o ${PAPEIS[igual]} como pagador.`);
  }

  const docs = r.documentos;
  if (docs.tipo === 'nfe') {
    if (!docs.chaves.length) falta('documentos.chaves', 'Cole a chave de acesso (44 posições) de pelo menos uma NF-e. Sem nota fiscal, escolha "Sem nota fiscal".');
    if (docs.chaves.length > 2000) falta('documentos.chaves', 'Um CT-e leva no máximo 2.000 notas.');
    const ruins = docs.chaves.map((ch, i) => (chaveNfeValida(ch) ? null : i + 1)).filter(Boolean);
    if (ruins.length) falta('documentos.chaves', `Confira a ${ruins.length === 1 ? `${ruins[0]}ª chave` : `${ruins.slice(0, 5).join('ª, ')}ª chaves`}: cada chave de NF-e (modelo 55) tem 44 posições e um dígito verificador.`);
    if (new Set(docs.chaves).size !== docs.chaves.length) falta('documentos.chaves', 'Há chave repetida: cada NF-e entra uma vez só.');
    if (!ruins.length && new Set(docs.chaves.map((ch) => ch.slice(6, 20))).size > 1) falta('documentos.chaves', 'As notas são de emitentes diferentes. Faça um CT-e para cada emitente.');
  } else {
    const d = docs.declaracao;
    if (d.descricao.length < 2) falta('documentos.declaracao.descricao', 'Descreva o documento que acompanha a carga (ex.: declaração de conteúdo).');
    if (d.data && !/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d.data)) falta('documentos.declaracao.data', 'Confira a data.');
    if (d.valor && !(centavos(d.valor) > 0)) falta('documentos.declaracao.valor', 'Confira o valor ou deixe em branco.');
    seguro('documentos.declaracao.descricao', d.descricao, 'Descrição do documento');
    seguro('documentos.declaracao.numero', d.numero, 'Número do documento');
  }

  if (!(centavos(r.frete.valor) > 0)) falta('frete.valor', 'Informe o valor do frete (ex.: 1.500,00).');
  r.frete.componentes.forEach((p, i) => {
    if (!p.nome) falta(`frete.componentes.${i}.nome`, 'Dê um nome ao valor (ex.: PEDAGIO).');
    if (!(centavos(p.valor) > 0)) falta(`frete.componentes.${i}.valor`, 'Informe o valor ou remova a linha.');
    seguro(`frete.componentes.${i}.nome`, p.nome, 'Nome do valor');
  });
  if (c.total > TETO) falta('frete.valor', 'O total do frete passa do limite da SEFAZ (R$ 9.999.999,99).');

  const carga = r.carga;
  if (!(centavos(carga.valor) > 0)) falta('carga.valor', 'Informe o valor da mercadoria transportada.');
  if (carga.produto.length < 1) falta('carga.produto', 'Diga qual é o produto principal da carga.');
  if (!(/^\d{1,11}\.\d{4}$/.test(carga.peso) && Number(carga.peso) > 0)) falta('carga.peso', 'Informe o peso bruto em quilos (ex.: 1.500 ou 12,5).');
  if (carga.volumes && !/^[1-9]\d{0,8}$/.test(carga.volumes)) falta('carga.volumes', 'A quantidade de volumes é um número inteiro.');
  seguro('carga.produto', carga.produto, 'Produto'); seguro('carga.outras', carga.outras, 'Características');

  const i = c.icms;
  if (regimeNormal(emitente.crt)) {
    if (!i.cst) falta('icms.cst', 'Escolha a situação do ICMS nesta nota ou na configuração do CT-e.');
    else if (COM_IMPOSTO.has(i.cst)) {
      if (!taxaValida(i.aliquota)) falta('icms.aliquota', i.outraUf ? `O frete começa em ${c.mIni.uf}, fora do estado da empresa: informe a alíquota do ICMS de lá (o contador confirma).` : 'Informe a alíquota do ICMS (nesta nota ou na configuração).');
      if (i.cst === '20' && !(taxaValida(i.reducao) && Number(i.reducao) > 0)) falta('icms.reducao', 'Informe o percentual de redução da base do ICMS.');
    }
    if (i.reducao && !taxaValida(i.reducao)) falta('icms.reducao', 'Confira o percentual de redução.');
    if (i.beneficio && !beneficioValido(i.beneficio)) falta('icms.beneficio', 'O código de benefício tem 8 ou 10 caracteres.');
    if (i.beneficio && i.grupo === 'ICMS45' && !taxaValida(i.aliquota)) falta('icms.aliquota', 'Com código de benefício, informe a alíquota para o app calcular o ICMS dispensado.');
  }
  if (c.difal && !r.difal.naoSeAplica) {
    if (!(taxaValida(r.difal.aliqInterna) && Number(r.difal.aliqInterna) > 0)) falta('difal.aliqInterna', `Frete para outro estado a quem não é contribuinte: informe a alíquota interna de ${c.mFim.uf} ou marque que o diferencial (DIFAL) não se aplica.`);
    if (!taxaValida(r.difal.fcp)) falta('difal.fcp', 'Informe o adicional de combate à pobreza (FCP) do destino. Se não houver, 0.');
    if (!taxaValida(i.aliquota)) falta('icms.aliquota', 'Para calcular o DIFAL, informe a alíquota interestadual do ICMS.');
  }

  if (emitente.crt !== '4') {
    if (emitente.crt === '3' && !vigenciaIbsCbs(c.data)) falta(null, 'O app ainda não tem as alíquotas de IBS e CBS desta data: atualize o app antes de emitir.');
    // Depois da virada o Simples também destaca IBS e CBS, com grupos que o app ainda não gera.
    if (emitente.crt !== '3' && c.data > FIM_REGRAS_2026) falta(null, 'A partir de março de 2027 o Simples Nacional informa IBS e CBS no CT-e: atualize o app para as regras de 2027 antes de emitir.');
  }
  if (!/^[0-9A-Z]{12}\d{2}$/.test(prestador.documento ?? '')) falta(null, 'O CT-e é emitido por empresa com CNPJ.');
  seguro('observacao', r.observacao, 'Observação');
  return erros;
}

export function avisos(ctx) {
  const r = ctx.rascunho;
  const c = derivar(r, ctx);
  const saida = [];
  if (c.mIni && c.mFim && c.inicio !== c.fim) saida.push('Antes de o veículo sair, emita o MDF-e. Enquanto houver MDF-e autorizado, este CT-e não pode ser cancelado: cancele o MDF-e antes.');
  const emitentes = new Set(r.documentos.tipo === 'nfe' ? r.documentos.chaves.filter(chaveNfeValida).map(emitenteDaChave) : []);
  const rem = r.remetente?.documento;
  for (const e of emitentes) if (rem && e !== rem) saida.push(`A NF-e foi emitida por ${formatarDocumento(e.length === 11 ? 'CPF' : 'CNPJ', e)}, que não é o remetente informado. Confira se é isso mesmo.`);
  if (r.pagador === 'outro' && r.atividade === 'transportadora' && c.indIEToma === '1') saida.push('Quando outra transportadora contrata o frete, o comum é subcontratação ou redespacho, que o app ainda não emite. A SEFAZ pode recusar (código 746).');
  return saida;
}

export const resumo = (r) => {
  const t = r.pagador ? r[r.pagador] : null;
  return { valor: reais(totalDoFrete(r)), destinatario: t && (t.nome || t.documento) ? { nome: t.nome, documento: t.documento } : null };
};
