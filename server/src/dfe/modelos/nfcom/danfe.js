// DANFE-COM em A4 (MOC NFCom, Anexo II): as divisões obrigatórias, o QR Code da consulta e o quadro de pagamento com o
// código de barras do boleto e o Pix. Só o que está no XML, mais o protocolo.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { MM, NORMAL, NEGRITO, Tela } from '../../../nfe/danfe/desenho.js';
import { lerResposta, textoDe } from '../../transporte.js';
import { ehDeducao, enderecos } from './tabelas.js';
import { autorizadorDe } from './xml.js';

const X = 8;
const L = 194;
const TOPO = 8;
const BASE = 287;
const TAM = 7;
const PASSO = 3;

const t = (v) => textoDe(v) ?? '';
const lista = (v) => (v === undefined || v === null ? [] : [].concat(v));
const moeda = (v) => (t(v) === '' ? '' : Number(t(v)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const numero = (v) => (t(v) === '' ? '' : Number(t(v)).toLocaleString('pt-BR', { maximumFractionDigits: 4 }));
const data = (v) => t(v).replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, '$3/$2/$1');
const documento = (p) => t(p?.CNPJ).replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\w{2})$/, '$1.$2.$3/$4-$5') || t(p?.CPF).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') || t(p?.idOutros);
const fone = (v) => t(v).replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');
const endereco = (e) => [[t(e?.xLgr), t(e?.nro), t(e?.xCpl)].filter(Boolean).join(', '), t(e?.xBairro), [t(e?.xMun), t(e?.UF)].filter(Boolean).join('/'), t(e?.CEP) && `CEP ${t(e.CEP).replace(/^(\d{5})(\d{3})$/, '$1-$2')}`].filter(Boolean).join(' - ');
const UNID = { 1: 'MIN', 2: 'MB', 3: 'GB', 4: 'UN' };

// Data e hora no horário local que a própria SEFAZ escreveu.
const dataHora = (v) => `${data(v)} ${t(v).slice(11, 19)}`;

function qr(doc, texto, x, y, lado) {
  const { modules } = QRCode.create(texto, { errorCorrectionLevel: 'M' });
  const margem = lado * 0.1; // zona de silêncio
  const m = (lado - 2 * margem) / modules.size;
  doc.save().fillColor('#000000');
  for (let l = 0; l < modules.size; l++) for (let c = 0; c < modules.size; c++) if (modules.get(l, c)) doc.rect((x + margem + c * m) * MM, (y + margem + l * m) * MM, m * MM + 0.15, m * MM + 0.15);
  doc.fill().restore();
}

// Código de barras do boleto (2 de 5 intercalado, 44 dígitos) montado a partir da linha digitável.
export function barrasDoBoleto(linha) {
  if (/^0+$/.test(linha)) return null;
  if (/^\d{47}$/.test(linha)) return linha.slice(0, 4) + linha[32] + linha.slice(33, 47) + linha.slice(4, 9) + linha.slice(10, 20) + linha.slice(21, 31);
  if (/^8\d{47}$/.test(linha)) return linha.slice(0, 11) + linha.slice(12, 23) + linha.slice(24, 35) + linha.slice(36, 47);
  return null;
}
const I25 = ['00110', '10001', '01001', '11000', '00101', '10100', '01100', '00011', '10010', '01010'];
function intercalado(doc, digitos, x, y, altura) {
  const fino = 0.254; // 103 mm para 44 dígitos, como nos boletos
  const larguras = [1, 1, 1, 1];
  for (let i = 0; i < digitos.length; i += 2) for (let k = 0; k < 5; k++) larguras.push(I25[digitos[i]][k] === '1' ? 3 : 1, I25[digitos[i + 1]][k] === '1' ? 3 : 1);
  larguras.push(3, 1, 1);
  let xx = x;
  doc.save().fillColor('#000000');
  larguras.forEach((n, i) => { if (i % 2 === 0) doc.rect(xx * MM, y * MM, n * fino * MM, altura * MM); xx += n * fino; });
  doc.fill().restore();
}
const linhaFormatada = (l) => (/^\d{47}$/.test(l) ? l.replace(/^(\d{5})(\d{5})(\d{5})(\d{6})(\d{5})(\d{6})(\d)(\d{14})$/, '$1.$2 $3.$4 $5.$6 $7 $8')
  : /^\d{48}$/.test(l) ? l.match(/.{12}/g).map((b) => `${b.slice(0, 11)}-${b[11]}`).join(' ') : l);

// [título, largura, alinhamento]; somam 194 mm.
const COLUNAS = [['ITENS DA FATURA', 60, 'left'], ['UNID.', 9, 'center'], ['QUANT.', 14, 'right'], ['PREÇO UNIT. R$', 18, 'right'], ['VALOR R$', 19, 'right'],
  ['PIS/COFINS R$', 19, 'right'], ['BASE ICMS R$', 20, 'right'], ['ALÍQ. %', 13, 'right'], ['ICMS R$', 22, 'right']];

export async function pdf(xmlAutorizado, { cancelada = false } = {}) {
  const proc = lerResposta(xmlAutorizado, 'nfcomProc');
  const inf = proc.NFCom.infNFCom;
  const prot = proc.protNFCom?.infProt ?? {};
  const { ide, emit, dest, assinante, total } = inf;
  const fat = inf.gFat ?? {};
  const chave = t(inf['@Id']).replace(/^NFCom/, '');
  const teste = t(ide.tpAmb) === '2';
  const urlQr = t(proc.NFCom.infNFComSupl?.qrCodNFCom);
  const uf = t(emit.enderEmit.UF);
  const consulta = enderecos.consultaPorChave[autorizadorDe(uf)];

  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, bufferPages: true, compress: true,
    info: { Title: `DANFE-COM ${chave}`, Subject: 'Documento Auxiliar da NFCom', Creator: 'Nota Sem Stress', Producer: 'Nota Sem Stress' } });
  const partes = [];
  doc.on('data', (b) => partes.push(b));
  const fim = new Promise((ok, erro) => { doc.on('end', ok); doc.on('error', erro); });
  const tela = new Tela(doc);
  let y = TOPO;

  const novaPagina = () => {
    doc.addPage();
    y = TOPO;
    if (doc.bufferedPageRange().count > 1) {
      tela.linha(`${t(emit.xNome)} - NFCom ${t(ide.nNF)} série ${t(ide.serie)} - continuação`, X, y, L, { tam: 7, fonte: NEGRITO });
      tela.linha(`Chave de acesso: ${chave}`, X, y + 3.4, L, { tam: 7 });
      y += 9;
    }
  };
  const cabe = (h) => { if (y + h > BASE - 6) { novaPagina(); return false; } return true; };
  // Texto corrido numa largura; quebra de página quando preciso. Nada é cortado.
  const paragrafo = (texto, x = X + 1, w = L - 2, { tam = TAM, fonte = NORMAL, alinhar = 'left' } = {}) => {
    for (const linha of tela.quebrar(texto, w, tam, fonte)) { cabe(PASSO); tela.linha(linha, x, y, w, { tam, fonte, alinhar }); y += tam >= 9 ? PASSO + 1 : PASSO; }
  };
  const titulo = (texto) => { cabe(9); y += 1.5; tela.linha(texto, X, y, L, { tam: 7, fonte: NEGRITO }); y += 3.2; tela.traco(X, y, X + L, y); y += 1; };

  novaPagina();
  // Divisão I: emitente.
  paragrafo(t(emit.xNome), X, L, { tam: 12, fonte: NEGRITO });
  if (t(emit.xFant)) paragrafo(t(emit.xFant), X, L, { tam: 9 });
  paragrafo(`CNPJ: ${documento(emit)}   Inscrição Estadual: ${t(emit.IE)}`, X, L, { tam: 8 });
  paragrafo([endereco(emit.enderEmit), fone(emit.enderEmit.fone) && `Fone: ${fone(emit.enderEmit.fone)}`].filter(Boolean).join(' - '), X, L, { tam: 8 });
  y += 1;
  paragrafo('Documento Auxiliar da Nota Fiscal de Fatura de Serviços de Comunicação Eletrônica', X, L, { tam: 9, fonte: NEGRITO, alinhar: 'center' });
  if (teste) paragrafo('EMITIDO EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL', X, L, { tam: 10, fonte: NEGRITO, alinhar: 'center' });
  if (cancelada) paragrafo('NFCom CANCELADA', X, L, { tam: 10, fonte: NEGRITO, alinhar: 'center' });
  tela.traco(X, y + 0.5, X + L, y + 0.5);
  y += 2.5;

  // Divisões II e III lado a lado: assinante à esquerda; identificação, protocolo e QR Code à direita.
  const topo = y;
  const par = (rotulo, valor, x, w) => {
    if (!valor) return;
    tela.linha(rotulo, x, y, w, { tam: 5.5 }); y += 2.3;
    for (const l of tela.quebrar(valor, w, 8, NEGRITO)) { tela.linha(l, x, y, w, { tam: 8, fonte: NEGRITO }); y += 3.2; }
    y += 0.6;
  };
  const W1 = 92;
  par('NOME DO DESTINATÁRIO', t(dest.xNome), X, W1);
  par('CPF / CNPJ', documento(dest), X, W1);
  if (t(dest.IE)) par('INSCRIÇÃO ESTADUAL', t(dest.IE), X, W1);
  par('ENDEREÇO', endereco(dest.enderDest), X, W1);
  par('Nº DO CLIENTE', t(assinante.iCodAssinante), X, W1);
  par('CONTRATO', t(assinante.nContrato), X, W1);
  if (t(assinante.NroTermPrinc)) par('TELEFONE PRINCIPAL', fone(assinante.NroTermPrinc), X, W1);
  const yEsquerda = y;

  y = topo;
  const X2 = X + 96; const W2 = L - 96;
  const competencia = t(fat.CompetFat).replace(/^(\d{4})(\d{2})$/, '$2/$1');
  const quadro = y;
  [['REFERÊNCIA', competencia], ['VENCIMENTO', data(fat.dVencFat)], ['TOTAL EM REAIS', `R$ ${moeda(total.vNF)}`]].forEach(([r, v], i) => {
    const x = X2 + i * (W2 / 3);
    tela.caixa(x, quadro, W2 / 3, 10);
    tela.linha(r, x + 1, quadro + 1, W2 / 3 - 2, { tam: 5.5 });
    const f = tela.ajustar(v, W2 / 3 - 2, 1, 11, NEGRITO);
    tela.linha(f.linhas[0] ?? '', x + 1, quadro + 4.5, W2 / 3 - 2, { tam: f.tam, fonte: NEGRITO });
  });
  y = quadro + 12;
  paragrafo(`NFCom nº ${t(ide.nNF)}   Série ${t(ide.serie)}   Emissão: ${data(ide.dhEmi)}`, X2, W2, { tam: 8, fonte: NEGRITO });
  const yQr = y;
  const LADO = 32;
  qr(doc, urlQr, X2 + W2 - LADO, yQr, LADO);
  const Wt = W2 - LADO - 2;
  paragrafo('Protocolo de autorização:', X2, Wt, { tam: 6.5 });
  paragrafo(t(prot.nProt) ? `${t(prot.nProt)} - ${dataHora(prot.dhRecbto)}` : 'SEM PROTOCOLO DE AUTORIZAÇÃO', X2, Wt, { tam: 7, fonte: NEGRITO });
  paragrafo('Consulte pela Chave de Acesso em', X2, Wt, { tam: 6.5 });
  paragrafo(consulta, X2, Wt, { tam: 6 });
  const blocos = chave.match(/.{1,4}/g);
  for (let i = 0; i < blocos.length; i += 4) paragrafo(blocos.slice(i, i + 4).join(' '), X2, Wt, { tam: 7.5, fonte: NEGRITO });
  y = Math.max(y, yQr + LADO, yEsquerda) + 1;

  // Divisão IV: itens.
  const cabecalhoItens = () => {
    let x = X;
    for (const [nome, w, alinhar] of COLUNAS) { tela.linha(nome, x + 0.5, y, w - 1, { tam: 5.5, fonte: NEGRITO, alinhar }); x += w; }
    y += 3; tela.traco(X, y, X + L, y); y += 1;
  };
  titulo('DETALHAMENTO');
  cabecalhoItens();
  const somaBase = { pc: 0 };
  for (const det of lista(inf.det)) {
    const p = det.prod; const imp = det.imposto ?? {};
    const icms = imp.ICMS00 ?? imp.ICMS20 ?? imp.ICMS40 ?? imp.ICMS51 ?? imp.ICMS90 ?? {};
    const sinal = ehDeducao(t(p.cClass)) ? '-' : '';
    const pisCofins = Math.round(Number(t(imp.PIS?.vPIS) || 0) * 100) + Math.round(Number(t(imp.COFINS?.vCOFINS) || 0) * 100);
    somaBase.pc += (sinal ? -1 : 1) * pisCofins;
    const aliq = t(icms.pICMS) ? numero((Number(t(icms.pICMS)) + Number(t(icms.pFCP) || 0)).toFixed(4)) : '';
    const vIcms = t(icms.vICMS) ? moeda(((Math.round(Number(t(icms.vICMS)) * 100) + Math.round(Number(t(icms.vFCP) || 0) * 100)) / 100).toFixed(2)) : '';
    const celulas = [`${t(p.xProd)}${t(p.vDesc) ? ` (desconto de R$ ${moeda(p.vDesc)})` : ''}`, UNID[t(p.uMed)] ?? '', numero(p.qFaturada), moeda(p.vItem), `${sinal}${moeda(p.vProd)}`,
      imp.PIS ? `${sinal}${moeda((pisCofins / 100).toFixed(2))}` : '', moeda(icms.vBC), aliq, vIcms];
    const linhas = celulas.map((c, i) => tela.quebrar(c, COLUNAS[i][1] - 1, 6.5));
    const altura = Math.max(1, ...linhas.map((l) => l.length));
    // Item mais alto que o resto da folha: passa inteiro para a próxima, com o cabeçalho.
    if (!cabe(altura * 2.8 + 1)) cabecalhoItens();
    let x = X;
    linhas.forEach((ls, i) => { ls.forEach((s, n) => tela.linha(s, x + 0.5, y + n * 2.8, COLUNAS[i][1] - 1, { tam: 6.5, alinhar: COLUNAS[i][2] })); x += COLUNAS[i][1]; });
    y += altura * 2.8 + 1;
  }
  cabe(6);
  tela.traco(X, y, X + L, y); y += 1;
  const icmsTot = total.ICMSTot;
  const totais = ['TOTAL', '', '', '', moeda(total.vNF), somaBase.pc ? moeda((somaBase.pc / 100).toFixed(2)) : '', moeda(icmsTot.vBC), '',
    moeda(((Math.round(Number(t(icmsTot.vICMS)) * 100) + Math.round(Number(t(icmsTot.vFCP)) * 100)) / 100).toFixed(2))];
  let x = X;
  totais.forEach((s, i) => { tela.linha(s, x + 0.5, y, COLUNAS[i][1] - 1, { tam: 7, fonte: NEGRITO, alinhar: COLUNAS[i][2] }); x += COLUNAS[i][1]; });
  y += 4;

  // Divisão V: os demais tributos.
  const tributos = [];
  const somar = (grupo, baseCampo, aliqCampo, valorCampo, nome) => {
    const porAliquota = new Map();
    for (const det of lista(inf.det)) {
      const g = det.imposto?.[grupo];
      if (!g) continue;
      const s = ehDeducao(t(det.prod.cClass)) ? -1 : 1;
      const a = t(g[aliqCampo]);
      const atual = porAliquota.get(a) ?? [0, 0];
      porAliquota.set(a, [atual[0] + s * Math.round(Number(t(g[baseCampo])) * 100), atual[1] + s * Math.round(Number(t(g[valorCampo])) * 100)]);
    }
    for (const [a, [b, v]] of porAliquota) tributos.push([nome, moeda((b / 100).toFixed(2)), numero(a), moeda((v / 100).toFixed(2))]);
  };
  somar('PIS', 'vBC', 'pPIS', 'vPIS', 'PIS');
  somar('COFINS', 'vBC', 'pCOFINS', 'vCOFINS', 'COFINS');
  somar('FUST', 'vBC', 'pFUST', 'vFUST', 'FUST');
  somar('FUNTTEL', 'vBC', 'pFUNTTEL', 'vFUNTTEL', 'FUNTTEL');
  const ibs = total.IBSCBSTot;
  if (ibs) {
    const g = lista(inf.det).map((d) => d.imposto?.IBSCBS?.gIBSCBS).find(Boolean);
    tributos.push(['IBS estadual', moeda(ibs.vBCIBSCBS), numero(g?.gIBSUF?.pIBSUF), moeda(ibs.gIBS.gIBSUF.vIBSUF)],
      ['IBS municipal', moeda(ibs.vBCIBSCBS), numero(g?.gIBSMun?.pIBSMun), moeda(ibs.gIBS.gIBSMun.vIBSMun)],
      ['CBS', moeda(ibs.vBCIBSCBS), numero(g?.gCBS?.pCBS), moeda(ibs.gCBS.vCBS)]);
  }
  if (tributos.length) {
    titulo('TRIBUTOS');
    const cols = [[X, 50, 'left'], [X + 50, 30, 'right'], [X + 80, 20, 'right'], [X + 100, 30, 'right']];
    for (const [i, linha] of [['TRIBUTO', 'BASE R$', 'ALÍQ. %', 'VALOR R$'], ...tributos].entries()) {
      cabe(PASSO);
      linha.forEach((s, k) => tela.linha(s, cols[k][0] + 0.5, y, cols[k][1] - 1, { tam: 6.5, fonte: i ? NORMAL : NEGRITO, alinhar: cols[k][2] }));
      y += PASSO;
    }
  }
  if (t(total.vTotDFe) && t(total.vTotDFe) !== t(total.vNF)) paragrafo(`Valor total do documento fiscal, com IBS e CBS: R$ ${moeda(total.vTotDFe)}`, X, L, { fonte: NEGRITO });

  // Divisões VI e VII: mensagens do fisco e do contribuinte.
  const fisco = t(inf.infAdic?.infAdFisco);
  if (fisco) { titulo('MENSAGEM DE INTERESSE DO FISCO'); paragrafo(fisco); }
  const info = lista(inf.infAdic?.infCpl).map(t).filter(Boolean);
  if (info.length) { titulo('INFORMAÇÕES COMPLEMENTARES'); for (const i of info) paragrafo(i); }

  // Divisão VIII: pagamento.
  const linhaDig = t(fat.codBarras);
  const pix = t(fat.gPIX?.urlQRCodePIX);
  const barras = barrasDoBoleto(linhaDig);
  cabe(pix ? 62 : barras ? 34 : 18);
  titulo('PAGAMENTO');
  paragrafo(`Vencimento: ${data(fat.dVencFat)}    Valor: R$ ${moeda(total.vNF)}${t(fat.dPerUsoIni) ? `    Período de uso: ${data(fat.dPerUsoIni)} a ${data(fat.dPerUsoFim)}` : ''}`, X, L, { tam: 8, fonte: NEGRITO });
  if (!/^0*$/.test(linhaDig)) {
    y += 1;
    paragrafo(`Linha digitável: ${linhaFormatada(linhaDig)}`, X, L, { tam: 9, fonte: NEGRITO });
    if (barras) { cabe(16); intercalado(doc, barras, X + 5, y + 1, 13); y += 16; }
  }
  if (pix) {
    cabe(42);
    paragrafo('Pix copia e cola:', X, L, { fonte: NEGRITO });
    const inicio = y;
    qr(doc, pix, X, inicio, 36);
    let yTexto = inicio + 2;
    // Código muito longo continua abaixo do QR Code.
    const linhasPix = tela.quebrar(pix, L - 40, 6.5);
    const aoLado = linhasPix.slice(0, 11);
    for (const s of aoLado) { tela.linha(s, X + 39, yTexto, L - 40, { tam: 6.5 }); yTexto += 2.8; }
    y = inicio + 37;
    for (const s of linhasPix.slice(11)) { cabe(2.8); tela.linha(s, X + 39, y, L - 40, { tam: 6.5 }); y += 2.8; }
  }

  // Em todas as folhas: numeração e a marca de teste ou de cancelamento.
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    tela.linha(`Folha ${i + 1}/${count}`, X, BASE, L, { tam: 6, alinhar: 'right' });
    if (teste) tela.linha('AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL', X, BASE, L - 20, { tam: 6, fonte: NEGRITO });
    const marcas = [cancelada && 'CANCELADA', teste && 'SEM VALOR FISCAL'].filter(Boolean);
    marcas.forEach((m, n) => {
      const cx = 105 * MM; const cy = (150 + n * 45) * MM;
      doc.save().rotate(-40, { origin: [cx, cy] }).font(NEGRITO).fontSize(54).fillColor('#808080').fillOpacity(0.25);
      doc.text(m, cx - doc.widthOfString(m) / 2, cy - 27, { lineBreak: false });
      doc.restore();
    });
  }
  doc.end();
  await fim;
  return Buffer.concat(partes);
}
