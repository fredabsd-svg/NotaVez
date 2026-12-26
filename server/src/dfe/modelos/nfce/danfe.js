// DANFE NFC-e em bobina de 80 mm, na ordem do Manual de Padrões do DANFE NFC-e e QR Code 6.1. A altura da página é a do
// conteúdo: o cupom é desenhado uma vez para medir e outra para valer. Tudo sai do XML autorizado.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { lerResposta, textoDe } from '../../transporte.js';
import { MM, NORMAL, NEGRITO, Tela, limpar } from '../../../nfe/danfe/desenho.js';
import { moeda, quantidade, documento, cep, chaveEmGrupos, enderecoLinha } from '../../../nfe/danfe/leitura.js';
import { FORMAS } from './calculo.js';

const LARGURA = 80;
const X = 4;
const L = LARGURA - 2 * X;
const QR = 36;

const lista = (v) => (v === undefined || v === null ? [] : [].concat(v));
const t = (v) => textoDe(v) ?? '';
// Data e hora no fuso em que a nota foi emitida (a SEFAZ pode devolver em outro).
function dataHora(iso, fuso) {
  const em = Date.parse(iso);
  if (Number.isNaN(em)) return '';
  const m = /([+-])(\d{2}):(\d{2})$/.exec(fuso);
  const desvio = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  const s = new Date(em + desvio * 60_000).toISOString();
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)} ${s.slice(11, 19)}`;
}
const endereco = (e) => [enderecoLinha(e), t(e?.xBairro), `${t(e?.xMun)}-${t(e?.UF)}`, e?.CEP ? `CEP ${cep(t(e.CEP))}` : ''].filter(Boolean).join(', ');

function desenhar(tela, d, { cancelada }) {
  let y = 4;
  const escrever = (texto, { tam = 7, fonte = NORMAL, alinhar = 'center', x = X, w = L, passo = tam * 0.42 } = {}) => {
    for (const linha of tela.quebrar(texto, w, tam, fonte)) { tela.linha(linha, x, y, w, { tam, fonte, alinhar }); y += passo; }
  };
  const forte = (texto, tam = 8) => escrever(texto, { tam, fonte: NEGRITO });
  const separar = () => { y += 0.8; tela.traco(X, y, X + L, y, { tracejado: true }); y += 1.6; };
  // Rótulo à esquerda e valor à direita, na mesma linha.
  const par = (rotulo, valor, { tam = 7, fonte = NORMAL } = {}) => {
    const v = limpar(valor);
    const lv = tela.largura(v, tam, fonte) + 0.5;
    tela.linha(v, X + L - lv, y, lv, { tam, fonte, alinhar: 'right' });
    escrever(rotulo, { tam, fonte, alinhar: 'left', w: L - lv - 2 });
  };

  const { ide, emit, dest, total, pag, infAdic } = d.inf;
  const homologacao = t(ide.tpAmb) === '2';
  if (cancelada) { forte('NFC-e CANCELADA', 13); forte('SEM VALOR FISCAL', 9); separar(); }

  // I - emitente
  forte(t(emit.xNome), 9);
  if (t(emit.xFant)) escrever(t(emit.xFant));
  escrever(`CNPJ ${documento({ CNPJ: t(emit.CNPJ) })}  IE ${t(emit.IE)}`);
  escrever(endereco(emit.enderEmit));
  separar();
  escrever('Documento Auxiliar da Nota Fiscal de Consumidor Eletrônica', { fonte: NEGRITO });
  separar();

  // II - itens
  escrever('Código  Descrição', { tam: 6.5, fonte: NEGRITO, alinhar: 'left' });
  par('Qtde  Un  x  Valor unit.', 'Valor total', { tam: 6.5, fonte: NEGRITO });
  const itens = lista(d.inf.det);
  for (const item of itens) {
    const p = item.prod;
    escrever(`${t(p.cProd)}  ${t(p.xProd)}`, { alinhar: 'left' });
    par(`${quantidade(t(p.qCom))} ${t(p.uCom)} x ${moeda(t(p.vUnCom).replace(/(\.\d\d)0+$/, '$1'))}`, moeda(t(p.vProd)));
  }
  separar();

  // III - totais e pagamento
  const tot = total.ICMSTot;
  par('Qtde. total de itens', String(itens.length));
  par('Valor total R$', moeda(t(tot.vProd)));
  if (Number(t(tot.vDesc))) par('Desconto R$', moeda(t(tot.vDesc)));
  if (Number(t(tot.vFrete))) par('Acréscimo (entrega) R$', moeda(t(tot.vFrete)));
  par('Valor a pagar R$', moeda(t(tot.vNF)), { tam: 9, fonte: NEGRITO });
  par('Forma de pagamento', 'Valor pago R$', { fonte: NEGRITO });
  for (const p of lista(pag.detPag)) par(t(p.xPag) || FORMAS[t(p.tPag)] || `Meio ${t(p.tPag)}`, moeda(t(p.vPag)));
  if (Number(t(pag.vTroco))) par('Troco R$', moeda(t(pag.vTroco)));
  const rtc = total.IBSCBSTot;
  if (rtc?.gCBS || rtc?.gIBS) {
    y += 1;
    escrever('TRIBUTOS MERAMENTE INFORMATIVOS', { tam: 6.5, fonte: NEGRITO, alinhar: 'left' });
    if (Number(t(rtc.gIBS?.vIBS))) par('IBS R$', moeda(t(rtc.gIBS.vIBS)), { tam: 6.5 });
    if (Number(t(rtc.gCBS?.vCBS))) par('CBS R$', moeda(t(rtc.gCBS.vCBS)), { tam: 6.5 });
  }
  separar();

  // IV - consulta pela chave
  escrever('Consulte pela Chave de Acesso em');
  escrever(t(d.supl.urlChave));
  const grupos = chaveEmGrupos(d.chave).split(' ');
  forte([grupos.slice(0, 6).join(' '), grupos.slice(6).join(' ')].join('\n'), 7.5);
  separar();

  // V - QR Code (nível M), com a margem em branco em volta
  const qr = QRCode.create(t(d.supl.qrCode), { errorCorrectionLevel: 'M' }).modules;
  const lado = QR / qr.size;
  const x0 = (LARGURA - QR) / 2;
  y += 3;
  for (let l = 0; l < qr.size; l++) for (let c = 0; c < qr.size; c++) if (qr.get(l, c)) tela.doc.rect((x0 + c * lado) * MM, (y + l * lado) * MM, lado * MM, lado * MM);
  tela.doc.fillColor('#000000').fill();
  y += QR + 4;

  // VI - consumidor
  if (dest && (t(dest.CNPJ) || t(dest.CPF))) {
    forte(`CONSUMIDOR ${t(dest.CNPJ) ? 'CNPJ' : 'CPF'}: ${documento({ CNPJ: t(dest.CNPJ), CPF: t(dest.CPF) })}`, 7.5);
    if (t(dest.xNome)) escrever(t(dest.xNome));
    if (dest.enderDest) escrever(`${t(ide.indPres) === '4' ? 'Entrega: ' : ''}${endereco(dest.enderDest)}`);
  } else forte('CONSUMIDOR NÃO IDENTIFICADO', 7.5);
  y += 1;

  // VII - identificação e autorização
  forte(`NFC-e nº ${t(ide.nNF)}  Série ${t(ide.serie)}`, 7.5);
  escrever(`Emissão ${dataHora(t(ide.dhEmi), t(ide.dhEmi))}`);
  if (d.prot) {
    escrever(`Protocolo de autorização: ${t(d.prot.nProt)}`);
    escrever(`Data de autorização ${dataHora(t(d.prot.dhRecbto), t(ide.dhEmi))}`);
  }

  // VIII - mensagens fiscais
  const mensagens = [t(infAdic?.infAdFisco), t(d.prot?.xMsg)].filter(Boolean);
  if (homologacao || mensagens.length || cancelada) {
    separar();
    if (homologacao) forte('EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL', 8);
    if (cancelada) forte('NFC-e CANCELADA', 10);
    for (const m of mensagens) escrever(m);
  }

  // IX - mensagem do contribuinte
  if (t(infAdic?.infCpl)) { separar(); escrever(t(infAdic.infCpl), { alinhar: 'left' }); }
  return y + 5;
}

export async function pdf(xmlAutorizado, { cancelada = false } = {}) {
  const proc = lerResposta(xmlAutorizado, 'nfeProc');
  const nfe = proc?.NFe;
  if (!nfe?.infNFe) throw new Error('XML da NFC-e incompleto.');
  const d = { inf: nfe.infNFe, supl: nfe.infNFeSupl, chave: nfe.infNFe['@Id'].slice(3), prot: proc.protNFe?.infProt ?? null };

  const novo = (altura) => new PDFDocument({ size: [LARGURA * MM, altura * MM], margin: 0, autoFirstPage: true, info: { Title: `NFC-e ${d.chave}` } });
  const medida = novo(5000);
  const altura = desenhar(new Tela(medida), d, { cancelada });
  medida.end();

  const doc = novo(altura);
  const partes = [];
  doc.on('data', (p) => partes.push(p));
  const pronto = new Promise((ok, falha) => { doc.on('end', () => ok(Buffer.concat(partes))); doc.on('error', falha); });
  desenhar(new Tela(doc), d, { cancelada });
  doc.end();
  return pronto;
}
