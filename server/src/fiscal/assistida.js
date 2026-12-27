// Emissão assistida pelo Emissor Nacional: para quem não tem certificado A1.
// A API da Receita só aceita o certificado do emitente; o site e o app oficiais
// aceitam usuário/senha ou gov.br. O Nota Sem Stress monta o roteiro com os
// mesmos valores que mandaria na DPS (mesmos pacotes de regras), a pessoa emite
// no site oficial e depois importa o XML da NFS-e para o histórico.
// O app nunca pede nem guarda a senha do Portal ou do gov.br.
import { XMLParser } from 'fast-xml-parser';
import { SignedXml } from 'xml-crypto';
import forge from 'node-forge';
import { municipio, servicoNacional } from './tabelas.js';
import { formatarDocumento, somenteDigitos, chaveNfseValida } from '../util/documentos.js';
import { MOTIVOS_SUBSTITUICAO } from '../util/entrada.js';
import { ErroApp } from '../util/erros.js';
import { validarXsdQualquer } from './xsd.js';

const moedaBr = (v) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numeroBr = (v) => Number(v).toFixed(2).replace('.', ',');
const dataBr = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const nomeMunicipio = (ibge) => { const m = municipio(ibge); return m ? `${m.nome} - ${m.uf}` : ''; };
// Campo do roteiro: `valor` é o que aparece; `copiar` é o que vai para a área de transferência
// (sem máscara quando o site já aplica a dele).
const campo = (rotulo, valor, { copiar, ajuda } = {}) => (valor === undefined || valor === null || valor === ''
  ? null : { rotulo, valor: String(valor), copiar: copiar === undefined ? String(valor) : copiar === false ? null : String(copiar), ajuda: ajuda || null });
const secao = (titulo, descricao, campos) => ({ titulo, descricao, campos: campos.filter(Boolean) });

const SIMPLES = { 1: 'Não optante', 2: 'Optante — Microempreendedor Individual (MEI)', 3: 'Optante — Microempresa ou Empresa de Pequeno Porte (ME/EPP)' };
const APURACAO_SN = {
  1: 'Tributos federais e municipal (ISSQN) pelo Simples Nacional',
  2: 'Tributos federais pelo Simples Nacional; ISSQN fora do Simples',
  3: 'Tributos federais e municipal fora do Simples Nacional',
};
const TRIB_ISSQN = { 1: 'Operação tributável', 2: 'Imunidade', 3: 'Exportação de serviço', 4: 'Não incidência' };
const RETENCAO_ISSQN = { 1: 'Não retido', 2: 'Retido pelo tomador', 3: 'Retido pelo intermediário' };
const CST_PIS_COFINS = { '01': '01 — Operação tributável com alíquota básica', '06': '06 — Alíquota zero', '08': '08 — Sem incidência', '09': '09 — Com suspensão' };
const codigoTrib = (c) => (c ? `${c.slice(0, 2)}.${c.slice(2, 4)}.${c.slice(4, 6)}` : '');

/** Roteiro para o Emissor Nacional, a partir do rascunho validado pelos pacotes de regras. */
export function roteiroEmissor({ prestador, nota, validacao }) {
  const r = nota.rascunho || {};
  const ctx = { prestador, nota: r, ...(validacao.contexto || {}) };
  const pacote = validacao.pacote;
  const reg = pacote ? pacote.regTrib(ctx) : { opSimpNac: prestador.opSimpNac };
  const trib = pacote ? pacote.tributacao(ctx) : {};
  const ex = validacao.exigencias || {};
  const t = r.tomador && r.tomador.tipo && r.tomador.tipo !== 'NENHUM' ? r.tomador : null;
  const end = t?.endereco;
  const nac = servicoNacional(r.cTribNac);
  const local = r.localPrestacaoIbge || prestador.municipioIbge;

  const pessoas = secao('Pessoas', 'Primeira tela da emissão: data, emitente e tomador.', [
    campo('Data de competência', dataBr(r.competencia)),
    campo('Emitente (você)', `${prestador.nome || ''} — ${formatarDocumento(prestador.tipoDocumento, prestador.documento)}`, { copiar: prestador.documento, ajuda: 'Confira no canto superior direito do site se você está nesta empresa. Contador ou procurador: o site mostra que você está "atuando em nome de" esta empresa.' }),
    campo('Situação no Simples Nacional', SIMPLES[reg.opSimpNac], { copiar: false }),
    reg.regApTribSN ? campo('Regime de apuração (Simples)', APURACAO_SN[reg.regApTribSN], { copiar: false }) : null,
    t ? campo('Tomador', t.tipo === 'CNPJ' ? 'Brasil — pessoa jurídica (CNPJ)' : 'Brasil — pessoa física (CPF)', { copiar: false }) : campo('Tomador', 'Não informado', { copiar: false, ajuda: 'Nota sem tomador identificado.' }),
    t ? campo(t.tipo, formatarDocumento(t.tipo, t.documento), { copiar: t.documento }) : null,
    t ? campo('Nome / razão social', t.nome) : null,
    t?.inscricaoMunicipal ? campo('Inscrição municipal do tomador', t.inscricaoMunicipal) : null,
    t?.email ? campo('E-mail do tomador', t.email) : null,
    t?.fone ? campo('Telefone do tomador', t.fone) : null,
    end?.cep ? campo('CEP', end.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2'), { copiar: end.cep }) : null,
    end?.municipioIbge ? campo('Município do tomador', nomeMunicipio(end.municipioIbge), { copiar: municipio(end.municipioIbge)?.nome }) : null,
    end?.logradouro ? campo('Logradouro', end.logradouro) : null,
    end?.numero ? campo('Número', end.numero) : null,
    end?.complemento ? campo('Complemento', end.complemento) : null,
    end?.bairro ? campo('Bairro', end.bairro) : null,
  ]);

  const servico = secao('Serviço', 'Segunda tela: onde foi prestado e qual serviço.', [
    campo('Local da prestação', nomeMunicipio(local), { copiar: municipio(local)?.nome }),
    campo('Código de tributação nacional', nac ? `${codigoTrib(r.cTribNac)} — ${nac.descricao}` : codigoTrib(r.cTribNac), { copiar: codigoTrib(r.cTribNac), ajuda: 'Digite o código ou parte da descrição e escolha na lista do Emissor Nacional.' }),
    r.cTribMun ? campo('Código de tributação municipal', r.cTribMun) : null,
    campo('Descrição do serviço', r.descricao),
    (r.cNBS || ex.ibscbs?.grupo?.cNBS) ? campo('Item da NBS', r.cNBS || ex.ibscbs.grupo.cNBS) : null,
    ...camposObra(r, nac),
  ]);

  const valores = [
    campo('Valor do serviço prestado', `R$ ${moedaBr(r.valor)}`, { copiar: numeroBr(r.valor) }),
    campo('Tributação do ISSQN', TRIB_ISSQN[trib.tribISSQN] || TRIB_ISSQN[1], { copiar: false }),
    campo('Retenção do ISSQN', RETENCAO_ISSQN[trib.tpRetISSQN] || RETENCAO_ISSQN[1], { copiar: false }),
  ];
  const aliqCadastro = r.pAliq ?? (reg.opSimpNac === '3' ? prestador.aliqIssSN : prestador.aliqIss);
  if (trib.pAliq) valores.push(campo('Alíquota do ISSQN (%)', numeroBr(trib.pAliq)));
  else if (ex.aliquota?.modo === 'indefinida' || ex.aliquota?.modo === 'opcional') {
    valores.push(campo('Alíquota do ISSQN', 'Deixe o Emissor Nacional preencher', {
      copiar: aliqCadastro ? numeroBr(aliqCadastro) : false,
      ajuda: `O site usa a alíquota cadastrada pelo município.${aliqCadastro ? ` Se ele pedir, informe ${numeroBr(aliqCadastro)}% (do seu cadastro).` : ''}`,
    }));
  } else if (ex.aliquota?.modo === 'proibida') valores.push(campo('Alíquota do ISSQN', 'Não informar', { copiar: false, ajuda: ex.aliquota.motivo }));

  const pc = trib.tribFed?.piscofins;
  // Simples (CST 00): só o tipo de retenção; a apuração própria de PIS/COFINS fica no DAS.
  if (pc && pc.CST !== '00') {
    valores.push(campo('PIS/COFINS — situação tributária', CST_PIS_COFINS[pc.CST] || pc.CST, { copiar: pc.CST }));
    if (pc.vBCPisCofins) {
      valores.push(campo('Base de cálculo PIS/COFINS', `R$ ${moedaBr(pc.vBCPisCofins)}`, { copiar: numeroBr(pc.vBCPisCofins) }),
        campo('Alíquota do PIS (%)', numeroBr(pc.pAliqPis)), campo('Alíquota da COFINS (%)', numeroBr(pc.pAliqCofins)),
        campo('Valor do PIS', `R$ ${moedaBr(pc.vPis)}`, { copiar: numeroBr(pc.vPis) }), campo('Valor da COFINS', `R$ ${moedaBr(pc.vCofins)}`, { copiar: numeroBr(pc.vCofins) }));
    }
  }
  // Retenções federais feitas pelo cliente (Presumido/Real e ME/EPP do Simples).
  if (trib.tribFed) {
    const rf = r.retencoesFederais || {};
    const retidos = ['pis', 'cofins', 'csll'].filter((k) => rf[k]).map((k) => k.toUpperCase());
    valores.push(campo('PIS/COFINS/CSLL retidos pelo tomador', retidos.length ? retidos.join(', ') : 'Nenhum', { copiar: false }));
    if (trib.tribFed.vRetCSLL) valores.push(campo('Valor retido de PIS/COFINS/CSLL', `R$ ${moedaBr(trib.tribFed.vRetCSLL)}`, { copiar: numeroBr(trib.tribFed.vRetCSLL) }));
    if (trib.tribFed.vRetIRRF) valores.push(campo('IRRF retido', `R$ ${moedaBr(trib.tribFed.vRetIRRF)}`, { copiar: numeroBr(trib.tribFed.vRetIRRF) }));
    if (trib.tribFed.vRetCP) valores.push(campo('Contribuição previdenciária retida', `R$ ${moedaBr(trib.tribFed.vRetCP)}`, { copiar: numeroBr(trib.tribFed.vRetCP) }));
  }
  const tt = trib.totTrib || {};
  if (tt.indTotTrib !== undefined) valores.push(campo('Valor aproximado dos tributos', 'Não informar (MEI)', { copiar: false }));
  else if (tt.pTotTribSN) valores.push(campo('Percentual aproximado dos tributos do Simples (%)', numeroBr(tt.pTotTribSN)));
  else if (tt.pTotTrib) {
    valores.push(campo('Tributos aproximados — federais (%)', numeroBr(tt.pTotTrib.pTotTribFed)),
      campo('Tributos aproximados — estaduais (%)', numeroBr(tt.pTotTrib.pTotTribEst)),
      campo('Tributos aproximados — municipais (%)', numeroBr(tt.pTotTrib.pTotTribMun)));
  }
  const ibs = ex.ibscbs?.grupo;
  if (ibs) {
    valores.push(campo('IBS/CBS — indicador da operação', ibs.cIndOp), campo('IBS/CBS — classificação tributária', `${ibs.cClassTrib} (CST ${ibs.CST})`, { copiar: ibs.cClassTrib }),
      campo('Consumidor final (uso pessoal)', ibs.indFinal === '1' ? 'Sim' : 'Não', { copiar: false }));
    // Operação com imóvel fora da construção civil: o IBS/CBS identifica o imóvel (E0932).
    if (ibs.imovel) valores.push(...camposImovel(ibs.imovel.cib ? { tipo: 'cib', ...ibs.imovel } : { tipo: 'endereco', ...ibs.imovel }, 'do imóvel', 'IBS/CBS — imóvel — '));
  }

  // Substituição: no site ela parte da nota original. Emitida como nota comum, as duas ficariam valendo.
  const s = r.substituicao;
  const substituicao = s ? secao('Substituição', 'Não faça uma emissão comum: no site, abra a NFS-e original em "Notas emitidas" e escolha "Substituir". Emitida como nota nova, as duas ficam valendo.', [
    s.nNfse ? campo('NFS-e a substituir (número)', s.nNfse) : null,
    campo('NFS-e a substituir (chave de acesso)', s.chave),
    campo('Motivo', MOTIVOS_SUBSTITUICAO[s.cMotivo] || MOTIVOS_SUBSTITUICAO['99'], { copiar: false }),
    s.xMotivo ? campo('Descrição do motivo', s.xMotivo) : null,
  ]) : null;

  return [...(substituicao ? [substituicao] : []), pessoas, servico, secao('Valores', 'Terceira tela: valor e tributação. Confira os totais calculados pelo site.', valores),
    secao('Emitir', 'Última tela: confira o resumo, emita e baixe o XML da NFS-e para trazer aqui.', [])];
}

// ---------- Importação do XML emitido no Emissor Nacional ----------
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, htmlEntities: true });
const txt = (v) => (v === undefined || v === null ? null : String(typeof v === 'object' ? v['#text'] ?? '' : v).trim() || null);
const docDe = (o) => (o?.CNPJ ? { tipo: 'CNPJ', documento: txt(o.CNPJ) } : o?.CPF ? { tipo: 'CPF', documento: txt(o.CPF) } : null);

// A NFS-e vem assinada pela Receita (Signature irmã de infNFSe). Confere a integridade
// com o certificado embutido e devolve quem assinou; não substitui a Consulta Pública.
function assinaturaNfse(xml, chave) {
  const depois = xml.slice(xml.lastIndexOf('infNFSe>'));
  const bloco = depois.match(/<(?:\w+:)?Signature[\s>][\s\S]*?<\/(?:\w+:)?Signature>/)?.[0];
  if (!bloco) return { presente: false };
  const cert64 = bloco.match(/<(?:\w+:)?X509Certificate>([^<]+)</)?.[1]?.replace(/\s+/g, '');
  if (!cert64) return { presente: true, valida: false };
  const pem = `-----BEGIN CERTIFICATE-----\n${cert64.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`;
  try {
    const v = new SignedXml({ publicCert: pem });
    v.loadSignature(bloco);
    // A assinatura precisa cobrir o infNFSe (e não outro trecho do arquivo).
    // Uma única referência, apontando para o infNFSe desta chave (o mesmo nó lido abaixo).
    const refs = v.getReferences();
    const valida = refs.length === 1 && refs[0].uri === `#NFS${chave}` && v.checkSignature(xml);
    return { presente: true, valida, titular: forge.pki.certificateFromPem(pem).subject.getField('CN')?.value || null };
  } catch { return { presente: true, valida: false }; }
}

// Ao trocar o XML trazido pela pessoa pela versão oficial da Receita, o vínculo com o cliente e o
// serviço salvos só fica se forem o mesmo tomador e o mesmo código da nota oficial.
export async function manterVinculos(repo, prestadorId, anterior, rascunhoOficial) {
  const cliente = anterior?.clienteId ? await repo.cliente(prestadorId, anterior.clienteId) : null;
  const servico = anterior?.servicoId ? await repo.servico(prestadorId, anterior.servicoId) : null;
  const documento = rascunhoOficial?.tomador?.documento;
  return { ...rascunhoOficial,
    clienteId: cliente && documento && String(cliente.documento) === String(documento) ? cliente.id : null,
    servicoId: servico && servico.cTribNac === rascunhoOficial?.cTribNac ? servico.id : null };
}

/**
 * Lê e confere o XML da NFS-e; devolve os dados para o histórico e um rascunho equivalente (para clonar).
 * `fonteOficial`: o XML veio da própria Receita (ADN, por conexão com certificado), não de um arquivo
 * trazido pela pessoa. Aí o leiaute e a assinatura não barram a leitura (uma versão nova do leiaute
 * não pode fazer a nota sumir do histórico); a chave continua tendo de bater com o conteúdo.
 */
// Grupo serv/obra (ou IBSCBS/imovel, de mesmos campos) da NFS-e → dados da obra/imóvel do rascunho
// (nota emitida fora do app, clonada depois).
function obraDoXml(o, municipioIbge = '') {
  if (!o || typeof o !== 'object') return null;
  const inscImobFisc = txt(o.inscImobFisc) || null;
  if (txt(o.cObra)) return { tipo: 'cno', inscImobFisc, cno: somenteDigitos(txt(o.cObra)), cib: null, endereco: null };
  if (txt(o.cCIB)) return { tipo: 'cib', inscImobFisc, cib: txt(o.cCIB), cno: null, endereco: null };
  if (o.end && txt(o.end.CEP)) {
    return { tipo: 'endereco', inscImobFisc, cib: null, cno: null,
      endereco: { cep: somenteDigitos(txt(o.end.CEP)), municipioIbge: municipioIbge || '', logradouro: txt(o.end.xLgr) || '', numero: txt(o.end.nro) || '', complemento: txt(o.end.xCpl) || '', bairro: txt(o.end.xBairro) || '' } };
  }
  return null;
}

// Dados da obra no roteiro do Emissor Nacional (bloco "Informações do imóvel/obra" da tela do serviço).
function camposObra(r, nac) {
  return nac?.grupoExigido === 'obra' && r.obra ? camposImovel(r.obra, 'da obra') : [];
}
function camposImovel(o, de, prefixo = '') {
  const e = o.endereco || {};
  const ident = o.tipo === 'cib' ? [campo(`${prefixo}Opção`, 'Código do Cadastro Imobiliário Brasileiro - CIB', { copiar: false }), campo(`${prefixo}CIB`, o.cib)]
    : o.tipo === 'cno' ? [campo(`${prefixo}Opção`, 'Código da obra (CNO/CEI)', { copiar: false }), campo(`${prefixo}CNO/CEI`, o.cno)]
      : [campo(`${prefixo}Opção`, 'Endereço no Brasil', { copiar: false }),
        campo(`${prefixo}CEP ${de}`, String(e.cep || '').replace(/^(\d{5})(\d{3})$/, '$1-$2'), { copiar: e.cep, ajuda: 'Toque na lupa ao lado do CEP para o site preencher o município.' }),
        campo(`${prefixo}Logradouro ${de}`, e.logradouro), campo(`${prefixo}Número`, e.numero), e.complemento ? campo(`${prefixo}Complemento`, e.complemento) : null, campo(`${prefixo}Bairro`, e.bairro)];
  return [...ident, o.inscImobFisc ? campo(`${prefixo}Inscrição imobiliária fiscal`, o.inscImobFisc) : null];
}

// Retenções federais, IBS/CBS e percentual do Simples que a nota já tem: a substituta e o clone partem deles.
// tpRetPisCofins (NT 007): 3 = os três; 4 = PIS/COFINS; 5 = PIS; 6 = COFINS; 7 = COFINS/CSLL; 8 = CSLL; 9 = PIS/CSLL, sempre
// somados em vRetCSLL. Nos códigos antigos (1 = PIS/COFINS retidos, 2 = não retidos), vRetCSLL é só a CSLL, e o retido de
// PIS/COFINS é o próprio vPis + vCofins. Sem o tipo (opcional no leiaute), vRetCSLL maior que zero é CSLL retida.
const RETIDOS = { 1: 'pc', 3: 'pcl', 4: 'pc', 5: 'p', 6: 'c', 7: 'cl', 8: 'l', 9: 'pl' };
function retencoesDoXml(fed) {
  if (!fed) return null;
  const pc = fed.piscofins || {};
  const tipo = txt(pc.tpRetPisCofins);
  const vRetCSLL = Number(txt(fed.vRetCSLL)) || 0;
  const codigoNovo = Number(tipo) >= 3;
  const quais = `${RETIDOS[tipo] || ''}${!codigoNovo && vRetCSLL > 0 ? 'l' : ''}`;
  const contribuicoes = vRetCSLL + (tipo === '1' ? (Number(txt(pc.vPis)) || 0) + (Number(txt(pc.vCofins)) || 0) : 0);
  const reais = (v) => (Number(v) > 0 ? Number(v).toFixed(2) : null);
  const r = { pis: quais.includes('p'), cofins: quais.includes('c'), csll: quais.includes('l'),
    valorContribuicoes: quais ? reais(contribuicoes) : null, irrf: reais(txt(fed.vRetIRRF)), cp: reais(txt(fed.vRetCP)) };
  return quais || r.irrf || r.cp ? r : null;
}

// O que a nota tem e este app não sabe emitir. Substituí-la aqui trocaria uma nota certa por outra incompleta.
function gruposNaoReproduzidos(dps) {
  const mun = dps.valores?.trib?.tribMun || {};
  const ibs = dps.IBSCBS || {};
  const ibsTrib = ibs.valores?.trib || {};
  const tem = (o) => o !== undefined && o !== null;
  const temValor = (o) => !!o && typeof o === 'object' && Object.values(o).some((v) => Number(txt(v)) > 0);
  return [
    [tem(dps.toma?.NIF) || tem(dps.toma?.cNaoNIF) || tem(dps.toma?.end?.endExt), 'cliente no exterior'],
    [tem(dps.interm), 'intermediário do serviço'],
    [!['1', null].includes(txt(dps.tpEmit)), 'emissão feita pelo tomador ou pelo intermediário'],
    [!['0', null].includes(txt(dps.prest?.regTrib?.regEspTrib)), 'regime especial de tributação'],
    [tem(dps.serv?.comExt), 'comércio exterior'],
    [tem(dps.serv?.atvEvento), 'dados de evento'],
    // Desconto zerado (alguns sistemas mandam o grupo vazio) não é desconto.
    [temValor(dps.valores?.vDescCondIncond), 'desconto'],
    [tem(dps.valores?.vDedRed) || tem(dps.valores?.vAjusteBC), 'dedução ou redução da base do ISS'],
    [tem(dps.serv?.locPrest?.cPaisPrestacao), 'serviço prestado no exterior'],
    [!['1', null].includes(txt(mun.tribISSQN)), 'imunidade, exportação ou não incidência do ISS'],
    [tem(mun.exigSusp), 'exigibilidade do ISS suspensa'],
    [tem(mun.BM), 'benefício municipal'],
    [txt(mun.tpRetISSQN) === '3', 'ISS retido pelo intermediário'],
    [tem(ibs.dest) || tem(dps.dest) || !['0', null].includes(txt(ibs.indDest)) || !['0', null].includes(txt(dps.indDest)) || tem(ibs.valores?.gReeRepRes) || tem(ibsTrib.gIBSCBS?.gTribRegular) || tem(ibsTrib.gIBSCBS?.gDif)
      || tem(ibs.tpOper) || tem(ibs.gRefNFSe) || tem(ibs.tpEnteGov) || tem(ibsTrib.gIBSCBS?.cCredPres), 'grupos especiais do IBS/CBS'],
  ].filter(([ha]) => ha).map(([, nome]) => nome);
}

export async function lerNfseImportada(xml, { exigirAssinatura = true, fonteOficial = false } = {}) {
  if (typeof xml !== 'string' || xml.length < 200 || xml.length > 900_000) throw new ErroApp(422, 'Envie o arquivo XML da NFS-e baixado do Emissor Nacional.');
  let doc;
  try { doc = parser.parse(xml.replace(/^﻿/, '')); } catch { doc = null; }
  const inf = doc?.NFSe?.infNFSe;
  const dps = inf?.DPS?.infDPS;
  const chave = String(inf?.['@Id'] || '').replace(/^NFS/, '');
  if (!inf || !dps || !chaveNfseValida(chave)) throw new ErroApp(422, 'Este arquivo não é o XML de uma NFS-e do padrão nacional. No Emissor Nacional, use "Baixar XML" na nota emitida.');
  // Estrutura do leiaute oficial (NFSe = um infNFSe + a assinatura): impede esconder outro
  // infNFSe ao lado do assinado e ler dados de um nó que a assinatura não cobre.
  const comAssinatura = /<(\w+:)?Signature[\s>]/.test(xml.slice(xml.lastIndexOf('infNFSe>')));
  if (!fonteOficial && (comAssinatura || exigirAssinatura)) {
    const xsd = await validarXsdQualquer(xml.replace(/^\uFEFF/, ''), 'NFSe_v1.01.xsd');
    if (!xsd.valido) throw new ErroApp(422, 'Este arquivo não segue o leiaute oficial da NFS-e. Baixe o XML da nota emitida no Emissor Nacional.', { detalhes: xsd.erros.slice(0, 3) });
  }
  // A chave carrega o município emissor, a inscrição do emitente e o número da NFS-e:
  // precisam bater com o próprio conteúdo (chave inventada ou trocada é recusada).
  const emit = docDe(inf.emit) || docDe(dps.prest);
  const inscricao = emit ? String(emit.documento).padStart(14, '0') : null;
  if ((inscricao && chave.slice(9, 23) !== inscricao) || (txt(inf.nNFSe) && Number(chave.slice(23, 36)) !== Number(txt(inf.nNFSe)))
    || (txt(dps.cLocEmi) && chave.slice(0, 7) !== txt(dps.cLocEmi))) {
    throw new ErroApp(422, 'A chave de acesso deste XML não corresponde ao emitente, ao município ou ao número da nota. Baixe o XML de novo no Emissor Nacional.');
  }
  const assinatura = assinaturaNfse(xml, chave);
  if (!fonteOficial && assinatura.presente && !assinatura.valida) throw new ErroApp(422, 'A assinatura deste XML não confere: o arquivo foi alterado depois de emitido. Baixe de novo no Emissor Nacional.');
  if (!fonteOficial && !assinatura.presente && exigirAssinatura) throw new ErroApp(422, 'Este XML não está assinado. Baixe o XML da nota emitida no Emissor Nacional (não o da DPS).');

  const toma = dps.toma || {};
  const tomDoc = docDe(toma);
  const end = toma.end || {};
  const vServ = txt(dps.valores?.vServPrest?.vServ);
  const tpRet = txt(dps.valores?.trib?.tribMun?.tpRetISSQN);
  return {
    chaveAcesso: chave,
    idDps: dps['@Id'] ? String(dps['@Id']) : null,
    nNfse: txt(inf.nNFSe),
    emitidaEm: txt(inf.dhProc) || txt(dps.dhEmi),
    ambiente: txt(dps.tpAmb) === '1' ? 'producao' : 'producao_restrita',
    emitente: docDe(inf.emit) || docDe(dps.prest),
    assinatura,
    naoReproduz: gruposNaoReproduzidos(dps),
    // Texto livre que não vai para a substituta nem para o clone (não muda imposto: a tela só avisa).
    temInfoComplementar: dps.serv?.infoCompl !== undefined,
    rascunho: {
      clienteId: null,
      tomador: tomDoc ? {
        ...tomDoc, nome: txt(toma.xNome) || '', email: txt(toma.email), fone: somenteDigitos(txt(toma.fone)) || null, inscricaoMunicipal: txt(toma.IM),
        endereco: end.endNac ? { cep: somenteDigitos(txt(end.endNac.CEP)), municipioIbge: txt(end.endNac.cMun), logradouro: txt(end.xLgr) || '', numero: txt(end.nro) || '', complemento: txt(end.xCpl) || '', bairro: txt(end.xBairro) || '' } : null,
      } : { tipo: 'NENHUM' },
      servicoId: null,
      cTribNac: txt(dps.serv?.cServ?.cTribNac) || '',
      cTribMun: txt(dps.serv?.cServ?.cTribMun),
      cNBS: txt(dps.serv?.cServ?.cNBS),
      descricao: txt(dps.serv?.cServ?.xDescServ) || '',
      competencia: txt(dps.dCompet) || '',
      valor: vServ ? Number(vServ).toFixed(2) : '',
      localPrestacaoIbge: txt(dps.serv?.locPrest?.cLocPrestacao),
      // Obra (serv/obra) ou imóvel do IBS/CBS (IBSCBS/imovel): o mesmo bloco do rascunho.
      // NT 009: o imóvel do IBS/CBS fica em imovel/gUnidImob (com o município em imovel/cMun).
      obra: obraDoXml(dps.serv?.obra) || obraDoXml(dps.IBSCBS?.imovel) || obraDoXml([].concat(dps.IBSCBS?.imovel?.gUnidImob || [])[0], txt(dps.IBSCBS?.imovel?.cMun)),
      issRetido: !!tpRet && tpRet !== '1',
      pAliq: txt(dps.valores?.trib?.tribMun?.pAliq),
      pTotTribSN: txt(dps.valores?.trib?.totTrib?.pTotTribSN),
      retencoesFederais: retencoesDoXml(dps.valores?.trib?.tribFed),
      // cClassTrib: dentro de gIBSCBS no leiaute atual; direto em trib na NT 009.
      cIndOp: txt(dps.IBSCBS?.cIndOp),
      cClassTrib: txt(dps.IBSCBS?.valores?.trib?.gIBSCBS?.cClassTrib) || txt(dps.IBSCBS?.valores?.trib?.cClassTrib),
      indFinal: txt(dps.IBSCBS?.indFinal),
      // Nota que já nasceu substituindo outra: o vínculo aparece no histórico.
      substituicao: chaveNfseValida(txt(dps.subst?.chSubstda)) ? { notaId: null, chave: txt(dps.subst.chSubstda), nNfse: null, cMotivo: txt(dps.subst.cMotivo) || '99', xMotivo: txt(dps.subst.xMotivo) } : null,
      revisar: [],
    },
  };
}
