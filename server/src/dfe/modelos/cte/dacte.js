// DACTE (A4 retrato) do CT-e rodoviário, a partir do XML autorizado (cteProc), com os quadros do Anexo II do MOC CT-e 4.00.
// Nada aqui é inventado: campo que não está no XML fica em branco. O que não cabe continua nas folhas seguintes.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { XMLParser } from 'fast-xml-parser';
import { largurasCodigo128 } from '../../../nfe/danfe/codigo128.js';
import { MM, NEGRITO, NORMAL, Tela } from '../../../nfe/danfe/desenho.js';
import { lista, txt, moeda, data, hora, documento, cep, fone, decimal, chaveEmGrupos, enderecoLinha } from '../../../nfe/danfe/leitura.js';

const X = 5; const L = 200; const TOPO = 5; const BASE = 292;
const LP = 2.6; // entrelinha das observações
const TOMADORES = { 0: 'rem', 1: 'exped', 2: 'receb', 3: 'dest' };
const ENDER = { rem: 'enderReme', exped: 'enderExped', receb: 'enderReceb', dest: 'enderDest', toma4: 'enderToma' };
const CST = { '00': '00 - Tributação normal', 20: '20 - Com redução de base', 40: '40 - Isento', 41: '41 - Não tributado', 51: '51 - Diferido', 60: '60 - ICMS por substituição tributária', 90: '90 - Outros' };
const UNIDADES = { '00': 'm³', '01': 'kg', '02': 't', '03': 'un', '04': 'l', '05': 'MMBTU' };

function ler(xml) {
  if (/<!(DOCTYPE|ENTITY)/i.test(xml)) throw new Error('XML não aceito.');
  const r = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, trimValues: true }).parse(xml);
  const cte = r?.cteProc?.CTe ?? r?.CTe;
  if (!cte?.infCte) throw new Error('O XML não é um CT-e.');
  return { inf: cte.infCte, qr: txt(cte.infCTeSupl?.qrCodCTe), prot: r?.cteProc?.protCTe?.infProt ?? null, chave: txt(cte.infCte['@Id']).replace(/^CTe/, '') };
}

// Campo com rótulo pequeno em cima. Devolve false quando o valor não coube inteiro.
function campo(tela, x, y, w, h, rotulo, valor, { tam = 8, fonte = NORMAL, alinhar = 'left' } = {}) {
  tela.caixa(x, y, w, h);
  if (rotulo) tela.linha(tela.ajustar(rotulo, w - 1.2, 1, 5).linhas[0], x + 0.6, y + 0.4, w - 1.2, { tam: 5 });
  const topo = y + (rotulo ? 2.6 : 0.8);
  const max = Math.max(1, Math.floor((h - (topo - y)) / 2.4));
  const f = tela.ajustar(valor, w - 1.6, max, tam, fonte);
  f.linhas.forEach((s, i) => tela.linha(s, x + 0.8, topo + i * 2.4, w - 1.6, { tam: f.tam, fonte, alinhar }));
  return !f.cortado;
}
const titulo = (tela, texto, y) => { tela.caixa(X, y, L, 3.4); tela.linha(texto, X, y + 0.7, L, { tam: 6, fonte: NEGRITO, alinhar: 'center' }); return y + 3.4; };

function codigoBarras(doc, chave, x, y, w, h) {
  const larguras = largurasCodigo128(chave);
  const modulo = w / (larguras.reduce((s, n) => s + n, 0) + 20);
  let pos = x + 10 * modulo;
  larguras.forEach((n, i) => { if (i % 2 === 0) doc.rect(pos * MM, y * MM, n * modulo * MM, h * MM); pos += n * modulo; });
  doc.fill('#000000');
}
function qrCode(doc, texto, x, y, lado) {
  const { modules } = QRCode.create(texto, { errorCorrectionLevel: 'M' });
  const m = lado / modules.size;
  for (let l = 0; l < modules.size; l++) for (let c = 0; c < modules.size; c++) if (modules.get(l, c)) doc.rect((x + c * m) * MM, (y + l * m) * MM, m * MM, m * MM);
  doc.fill('#000000');
}

const endereco = (p, grupo) => p?.[grupo] ?? {};
function blocoParte(tela, x, y, w, rotulo, p, grupo) {
  const e = endereco(p, grupo);
  tela.caixa(x, y, w, 19);
  const linhas = [
    [rotulo, txt(p?.xNome)],
    ['ENDEREÇO', [enderecoLinha(e), txt(e.xBairro)].filter(Boolean).join(' - ')],
    ['MUNICÍPIO', [[txt(e.xMun), txt(e.UF)].filter(Boolean).join(' - '), cep(e.CEP) && `CEP ${cep(e.CEP)}`].filter(Boolean).join('   ')],
    ['CNPJ/CPF', [documento(p), `IE: ${txt(p?.IE)}`, fone(p?.fone) && `FONE: ${fone(p.fone)}`].filter(Boolean).join('   ')],
  ];
  linhas.forEach(([r, v], i) => {
    const yy = y + 0.8 + i * 4.5;
    tela.linha(r, x + 0.8, yy + 0.5, 20, { tam: 5 });
    const f = tela.ajustar(v, w - 18, 2, 7);
    f.linhas.forEach((s, n) => tela.linha(s, x + 17, yy + n * 2.2, w - 18, { tam: f.tam }));
  });
}

function documentos(inf) {
  const d = inf.infCTeNorm?.infDoc ?? {};
  const nfe = lista(d.infNFe).map((n) => {
    const c = txt(n.chave);
    const emit = c.slice(6, 20);
    return ['NF-e', c, emit.startsWith('000') ? documento({ CPF: emit.slice(3) }) : documento({ CNPJ: emit }), `${Number(c.slice(22, 25))} / ${Number(c.slice(25, 34))}`];
  });
  const outros = lista(d.infOutros).map((o) => [o.tpDoc === '00' ? 'Declaração' : 'Outros', [txt(o.descOutros), data(o.dEmi), o.vDocFisc && `R$ ${moeda(o.vDocFisc)}`].filter(Boolean).join(' - '), '', txt(o.nDoc)]);
  return [...nfe, ...outros];
}

export async function gerarDacte(xml, { cancelada = false } = {}) {
  const { inf, qr, prot, chave } = ler(xml);
  const { ide, emit } = inf;
  const teste = txt(ide.tpAmb) === '2';
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, compress: true,
    info: { Title: `DACTE ${chave}`, Subject: 'Documento Auxiliar do Conhecimento de Transporte Eletrônico', Creator: 'Nota Sem Stress', Producer: 'Nota Sem Stress' } });
  const partes = [];
  doc.on('data', (b) => partes.push(b));
  const fim = new Promise((ok, erro) => { doc.on('end', ok); doc.on('error', erro); });
  const tela = new Tela(doc);
  const cortados = [];
  const cortar = (rotulo, valor) => cortados.push(`${rotulo} (completo): ${valor}`);

  const pessoa = (tag) => inf[tag] ?? null;
  const tomaTag = ide.toma4 ? 'toma4' : TOMADORES[txt(ide.toma3?.toma)];
  const tomador = ide.toma4 ?? pessoa(tomaTag);
  const docs = documentos(inf);
  const comp = lista(inf.vPrest?.Comp);
  const carga = inf.infCTeNorm?.infCarga ?? {};
  const icms = Object.values(inf.imp?.ICMS ?? {})[0] ?? {};
  const ibs = inf.imp?.IBSCBS?.gIBSCBS;
  const difal = inf.imp?.ICMSUFFim;
  const rodo = inf.infCTeNorm?.infModal?.rodo ?? {};
  const total = moeda(inf.vPrest?.vTPrest);

  // --------------- cabeçalho (todas as folhas)
  const protocolo = prot?.nProt ? `${txt(prot.nProt)}   ${data(prot.dhRecbto)} ${hora(prot.dhRecbto)}` : 'SEM PROTOCOLO DE AUTORIZAÇÃO';
  function cabecalho(y, folha, total_) {
    const e = emit.enderEmit ?? {};
    tela.caixa(X, y, 80, 36);
    let yy = y + 1.5;
    const nome = tela.ajustar(txt(emit.xNome), 77, 2, 11, NEGRITO);
    nome.linhas.forEach((s) => { tela.linha(s, X + 1.5, yy, 77, { tam: nome.tam, fonte: NEGRITO, alinhar: 'center' }); yy += nome.tam * 0.42; });
    for (const t of [txt(emit.xFant), [enderecoLinha(e), txt(e.xBairro)].filter(Boolean).join(' - '), [[txt(e.xMun), txt(e.UF)].filter(Boolean).join(' - '), cep(e.CEP) && `CEP ${cep(e.CEP)}`].filter(Boolean).join('   '),
      `CNPJ: ${documento(emit)}   IE: ${txt(emit.IE)}`, e.fone && `Fone: ${fone(e.fone)}`].filter(Boolean)) {
      const f = tela.ajustar(t, 77, 2, 7.5);
      for (const s of f.linhas) { tela.linha(s, X + 1.5, yy + 0.6, 77, { tam: f.tam, alinhar: 'center' }); yy += 3; }
    }
    campo(tela, X, y + 36, 80, 8, 'TIPO DO CT-e', 'Normal', { alinhar: 'center' });
    campo(tela, X, y + 44, 80, 8, 'TIPO DO SERVIÇO', 'Normal', { alinhar: 'center' });

    tela.caixa(85, y, 70, 11);
    tela.linha('DACTE', 85, y + 1, 70, { tam: 12, fonte: NEGRITO, alinhar: 'center' });
    tela.linha('Documento Auxiliar do Conhecimento', 85, y + 5.8, 70, { tam: 6.5, alinhar: 'center' });
    tela.linha('de Transporte Eletrônico', 85, y + 8.2, 70, { tam: 6.5, alinhar: 'center' });
    campo(tela, 155, y, 32, 11, 'MODAL', 'RODOVIÁRIO', { tam: 10, fonte: NEGRITO, alinhar: 'center' });
    campo(tela, 187, y, 18, 11, 'FOLHA', `${folha}/${total_}`, { tam: 10, alinhar: 'center' });
    let x = 85;
    for (const [r, v, w] of [['MODELO', txt(ide.mod), 12], ['SÉRIE', txt(ide.serie), 12], ['NÚMERO', txt(ide.nCT), 24], ['DATA E HORA DE EMISSÃO', `${data(ide.dhEmi)} ${hora(ide.dhEmi)}`, 40], ['INSC. SUFRAMA DO DEST.', txt(inf.dest?.ISUF), 32]]) {
      campo(tela, x, y + 11, w, 8, r, v, { alinhar: 'center' });
      x += w;
    }
    tela.caixa(85, y + 19, 85, 15);
    codigoBarras(doc, chave, 85.5, y + 20.5, 84, 12);
    campo(tela, 85, y + 34, 85, 8, 'CHAVE DE ACESSO', chaveEmGrupos(chave), { tam: 7.5, fonte: NEGRITO, alinhar: 'center' });
    tela.caixa(85, y + 42, 85, 3.5);
    tela.linha('Consulta em http://www.cte.fazenda.gov.br/portal', 85, y + 42.7, 85, { tam: 6, alinhar: 'center' });
    campo(tela, 85, y + 45.5, 85, 6.5, 'PROTOCOLO DE AUTORIZAÇÃO DE USO', protocolo, { tam: 7.5, alinhar: 'center' });
    tela.caixa(170, y + 19, 35, 33);
    if (qr) qrCode(doc, qr, 173, y + 21, 29);
    campo(tela, X, y + 52, L, 8, 'CFOP - NATUREZA DA OPERAÇÃO', `${txt(ide.CFOP)} - ${txt(ide.natOp)}`);
    let fimCab = y + 60;
    // Faixa própria, para nunca cair em cima de outro dado.
    for (const aviso of [cancelada && 'CANCELADA - CT-e CANCELADO NA SEFAZ', teste && 'EMITIDO EM AMBIENTE DE HOMOLOGAÇÃO - SEM VALOR FISCAL'].filter(Boolean)) {
      tela.caixa(X, fimCab, L, 6);
      tela.linha(aviso, X, fimCab + 1.2, L, { tam: 10, fonte: NEGRITO, alinhar: 'center' });
      fimCab += 6;
    }
    return fimCab;
  }
  const marcas = (cancelada ? 1 : 0) + (teste ? 1 : 0);
  const fimCabecalho = (y) => y + 60 + marcas * 6;

  // --------------- medidas da primeira folha
  const inicio1 = 27;
  const temExp = !!(inf.exped || inf.receb);
  const linhasComp = Math.max(3, Math.ceil(comp.length / 3));
  const hPartes = 19 * (temExp ? 2 : 1) + 11;
  const hImposto = 3.4 + 7.5 + (ibs ? 7.5 : 0) + (difal ? 7.5 : 0);
  const yDocs = fimCabecalho(inicio1) + 7.5 + hPartes + 15 + 3.4 + linhasComp * 3.6 + 2 + hImposto;
  const rodape1 = BASE - 9 - 3.4 - 14; // modal e uso do emissor/fisco

  const observacao = () => [txt(inf.compl?.xObs, 4000), inf.imp?.vTotDFe && inf.imp.vTotDFe !== inf.vPrest?.vTPrest ? `Valor total do documento com IBS e CBS: R$ ${moeda(inf.imp.vTotDFe)}.` : '', ...cortados].filter(Boolean).join('\n');
  // Os nomes longos só são conhecidos ao desenhar: mede antes, num ensaio, para o que foi cortado entrar nas observações.
  for (const [tag, rotulo] of [['rem', 'REMETENTE'], ['dest', 'DESTINATÁRIO'], ['exped', 'EXPEDIDOR'], ['receb', 'RECEBEDOR']]) {
    if (inf[tag] && tela.ajustar(txt(inf[tag].xNome), 82, 2, 7).cortado) cortar(rotulo, txt(inf[tag].xNome));
  }
  const obs = tela.quebrar(observacao(), L - 2, 7);

  const disponivel = rodape1 - yDocs - 3.4;
  const hObs = Math.max(12, Math.min(obs.length * LP + 4, 40, disponivel - 14));
  const cabemDocs1 = Math.max(0, Math.floor((disponivel - hObs - 3.2) / 3.2));
  const cabemObs1 = Math.floor((hObs - 3) / LP);
  // O que sobra vai para folhas adicionais: primeiro os documentos, depois as observações.
  const extras = [];
  let restoDocs = docs.slice(cabemDocs1); let restoObs = obs.slice(cabemObs1);
  const util = BASE - fimCabecalho(TOPO) - 7.5; // IE/CNPJ repetidos
  while (restoDocs.length || restoObs.length) {
    const pag = { docs: restoDocs.slice(0, Math.floor((util - 6.6) / 3.2)), obs: [] };
    restoDocs = restoDocs.slice(pag.docs.length);
    const usado = pag.docs.length ? 6.6 + pag.docs.length * 3.2 : 0;
    if (!restoDocs.length) { pag.obs = restoObs.slice(0, Math.max(0, Math.floor((util - usado - 6.4) / LP))); restoObs = restoObs.slice(pag.obs.length); }
    extras.push(pag);
  }
  const folhas = 1 + extras.length;

  function tabelaDocs(y, linhas, altura) {
    y = titulo(tela, 'DOCUMENTOS ORIGINÁRIOS', y);
    const cols = [['TIPO DOC.', 18], ['CHAVE DE ACESSO / DESCRIÇÃO', 112], ['CNPJ/CPF DO EMITENTE', 40], ['SÉRIE / Nº', 30]];
    tela.caixa(X, y, L, altura);
    let x = X;
    for (const [r, w] of cols) { tela.linha(r, x + 0.8, y + 0.6, w, { tam: 5 }); if (x > X) tela.traco(x, y, x, y + altura); x += w; }
    linhas.forEach((l, i) => {
      let xx = X;
      l.forEach((v, n) => { const f = tela.ajustar(v, cols[n][1] - 1.4, 1, 7); tela.linha(f.linhas[0], xx + 0.8, y + 3.2 + i * 3.2, cols[n][1] - 1.4, { tam: f.tam }); xx += cols[n][1]; });
    });
    return y + altura;
  }
  function quadroObs(y, linhas, h) {
    y = titulo(tela, 'OBSERVAÇÕES', y);
    tela.caixa(X, y, L, h);
    linhas.forEach((s, i) => tela.linha(s, X + 1, y + 1 + i * LP, L - 2, { tam: 7 }));
    return y + h;
  }
  function marcaDagua() {
    if (!cancelada) return;
    doc.save().rotate(-45, { origin: [105 * MM, 160 * MM] }).font(NEGRITO).fontSize(80).fillColor('#d0d0d0')
      .text('CANCELADA', 0, 145 * MM, { width: 210 * MM, align: 'center', lineBreak: false }).restore();
  }

  // --------------- folha 1
  doc.addPage();
  marcaDagua();
  // Canhoto
  tela.caixa(X, TOPO, L, 3.6);
  tela.linha('DECLARO QUE RECEBI OS VOLUMES DESTE CONHECIMENTO EM PERFEITO ESTADO PELO QUE DOU POR CUMPRIDO O PRESENTE CONTRATO DE TRANSPORTE', X, TOPO + 0.9, L, { tam: 6, fonte: NEGRITO, alinhar: 'center' });
  campo(tela, X, TOPO + 3.6, 55, 7, 'NOME', '');
  campo(tela, X, TOPO + 10.6, 55, 7, 'RG', '');
  campo(tela, 60, TOPO + 3.6, 55, 14, 'ASSINATURA / CARIMBO', '');
  campo(tela, 115, TOPO + 3.6, 50, 7, 'TÉRMINO DA PRESTAÇÃO - DATA/HORA', '');
  campo(tela, 115, TOPO + 10.6, 50, 7, 'INÍCIO DA PRESTAÇÃO - DATA/HORA', '');
  campo(tela, 165, TOPO + 3.6, 40, 14, 'CT-e Nº / SÉRIE', `${txt(ide.nCT)} / ${txt(ide.serie)}`, { tam: 10, fonte: NEGRITO, alinhar: 'center' });
  tela.traco(X, 25, X + L, 25, { tracejado: true });

  let y = cabecalho(inicio1, 1, folhas);
  campo(tela, X, y, 100, 7.5, 'INÍCIO DA PRESTAÇÃO', `${txt(ide.xMunIni)} - ${txt(ide.UFIni)}`);
  campo(tela, 105, y, 100, 7.5, 'TÉRMINO DA PRESTAÇÃO', `${txt(ide.xMunFim)} - ${txt(ide.UFFim)}`);
  y += 7.5;
  blocoParte(tela, X, y, 100, 'REMETENTE', inf.rem, ENDER.rem);
  blocoParte(tela, 105, y, 100, 'DESTINATÁRIO', inf.dest, ENDER.dest);
  y += 19;
  if (temExp) {
    blocoParte(tela, X, y, 100, 'EXPEDIDOR', inf.exped, ENDER.exped);
    blocoParte(tela, 105, y, 100, 'RECEBEDOR', inf.receb, ENDER.receb);
    y += 19;
  }
  {
    const e = endereco(tomador, ENDER[tomaTag]);
    campo(tela, X, y, L, 11, 'TOMADOR DO SERVIÇO', `${txt(tomador?.xNome)}   CNPJ/CPF: ${documento(tomador)}   IE: ${txt(tomador?.IE)}   ${[enderecoLinha(e), txt(e.xBairro), txt(e.xMun), txt(e.UF), cep(e.CEP)].filter(Boolean).join(' - ')}${tomador?.fone ? `   Fone: ${fone(tomador.fone)}` : ''}`, { tam: 7 });
    y += 11;
  }
  campo(tela, X, y, 105, 7.5, 'PRODUTO PREDOMINANTE', txt(carga.proPred));
  campo(tela, 110, y, 55, 7.5, 'OUTRAS CARACTERÍSTICAS DA CARGA', txt(carga.xOutCat));
  campo(tela, 165, y, 40, 7.5, 'VALOR TOTAL DA CARGA (R$)', moeda(carga.vCarga), { alinhar: 'right' });
  y += 7.5;
  const quantidades = lista(carga.infQ).slice(0, 4);
  for (let i = 0; i < 4; i++) {
    const q = quantidades[i];
    campo(tela, X + i * 40, y, 40, 7.5, q ? `${txt(q.tpMed)} (${UNIDADES[txt(q.cUnid)] ?? ''})` : 'QUANTIDADE', q ? decimal(q.qCarga, 0, 4) : '');
  }
  campo(tela, 165, y, 40, 7.5, 'RNTRC DA TRANSPORTADORA', txt(rodo.RNTRC), { alinhar: 'center' });
  y += 7.5;
  y = titulo(tela, 'COMPONENTES DO VALOR DA PRESTAÇÃO DO SERVIÇO', y);
  const hComp = linhasComp * 3.6 + 2;
  tela.caixa(X, y, 160, hComp);
  comp.forEach((c, i) => {
    const x = X + (i % 3) * 53.3; const yy = y + 1 + Math.floor(i / 3) * 3.6;
    tela.linha(tela.ajustar(txt(c.xNome), 30, 1, 7).linhas[0], x + 1, yy, 30, { tam: 7 });
    tela.linha(moeda(c.vComp), x + 31, yy, 21, { tam: 7, alinhar: 'right' });
  });
  campo(tela, 165, y, 40, hComp / 2, 'VALOR TOTAL DO SERVIÇO (R$)', total, { tam: 8, fonte: NEGRITO, alinhar: 'right' });
  campo(tela, 165, y + hComp / 2, 40, hComp / 2, 'VALOR A RECEBER (R$)', moeda(inf.vPrest?.vRec), { tam: 8, fonte: NEGRITO, alinhar: 'right' });
  y += hComp;
  y = titulo(tela, 'INFORMAÇÕES RELATIVAS AO IMPOSTO', y);
  const linha = (colunas) => { let x = X; for (const [r, v, w] of colunas) { campo(tela, x, y, w, 7.5, r, v); x += w; } y += 7.5; };
  const simples = !!inf.imp?.ICMS?.ICMSSN;
  linha([['CLASSIFICAÇÃO TRIBUTÁRIA DO SERVIÇO', simples ? '90 - Simples Nacional' : CST[txt(icms.CST)] ?? txt(icms.CST), 70],
    ['BASE DE CÁLCULO', moeda(icms.vBC ?? icms.vBCOutraUF ?? icms.vBCSTRet), 30], ['ALÍQ. ICMS (%)', decimal(icms.pICMS ?? icms.pICMSOutraUF ?? icms.pICMSSTRet, 2, 2), 22],
    ['VALOR DO ICMS', moeda(icms.vICMS ?? icms.vICMSOutraUF), 28], ['% RED. BC', decimal(icms.pRedBC ?? icms.pRedBCOutraUF, 2, 2), 20], ['ICMS ST', moeda(icms.vICMSSTRet), 30]]);
  if (ibs) linha([['CST / CLASS. IBS-CBS', `${txt(inf.imp.IBSCBS.CST)} / ${txt(inf.imp.IBSCBS.cClassTrib)}`, 40], ['BASE IBS/CBS', moeda(ibs.vBC), 35],
    ['IBS UF (%) / VALOR', `${decimal(ibs.gIBSUF?.pIBSUF, 2, 4)} / ${moeda(ibs.gIBSUF?.vIBSUF)}`, 40], ['IBS MUN. (%) / VALOR', `${decimal(ibs.gIBSMun?.pIBSMun, 2, 4)} / ${moeda(ibs.gIBSMun?.vIBSMun)}`, 40],
    ['CBS (%) / VALOR', `${decimal(ibs.gCBS?.pCBS, 2, 4)} / ${moeda(ibs.gCBS?.vCBS)}`, 45]]);
  if (difal) linha([['DIFAL: BASE NA UF DE TÉRMINO', moeda(difal.vBCUFFim), 50], ['ALÍQ. INTERNA / INTERESTADUAL (%)', `${decimal(difal.pICMSUFFim, 2, 2)} / ${decimal(difal.pICMSInter, 2, 2)}`, 60],
    ['FCP (%) / VALOR', `${decimal(difal.pFCPUFFim, 2, 2)} / ${moeda(difal.vFCPUFFim)}`, 45], ['ICMS PARA A UF DE TÉRMINO', moeda(difal.vICMSUFFim), 45]]);
  y = tabelaDocs(y, docs.slice(0, cabemDocs1), Math.max(3.2 + cabemDocs1 * 3.2, 6));
  quadroObs(y, obs.slice(0, cabemObs1), rodape1 - y - 3.4);
  y = titulo(tela, 'DADOS ESPECÍFICOS DO MODAL RODOVIÁRIO', rodape1);
  campo(tela, X, y, L, 9, '', `RNTRC da empresa: ${txt(rodo.RNTRC)}. Este conhecimento de transporte atende à legislação de transporte rodoviário em vigor.`, { tam: 7 });
  y += 9;
  campo(tela, X, y, 130, 14, 'USO EXCLUSIVO DO EMISSOR DO CT-e', extras.length ? 'CONTINUA NAS FOLHAS SEGUINTES' : '');
  campo(tela, 135, y, 70, 14, 'RESERVADO AO FISCO', '');

  // --------------- folhas adicionais
  extras.forEach((pag, i) => {
    doc.addPage();
    marcaDagua();
    let yy = cabecalho(TOPO, i + 2, folhas);
    campo(tela, X, yy, 100, 7.5, 'INSCRIÇÃO ESTADUAL', txt(emit.IE));
    campo(tela, 105, yy, 100, 7.5, 'CNPJ', documento(emit));
    yy += 7.5;
    if (pag.docs.length) yy = tabelaDocs(yy, pag.docs, 3.2 + pag.docs.length * 3.2);
    if (pag.obs.length) quadroObs(yy, pag.obs, pag.obs.length * LP + 3);
  });

  doc.end();
  await fim;
  return Buffer.concat(partes);
}
