// DANFE (modelo 55, A4 retrato) gerado a partir do XML da NF-e, conforme o Anexo do DANFE do Manual de
// Orientação do Contribuinte. A paginação é calculada antes do desenho: assim "FOLHA n/m" sai certa e
// nenhum texto é cortado nem cai em cima de outro quadro.
import PDFDocument from 'pdfkit';
import { largurasCodigo128 } from './codigo128.js';
import { MM, NEGRITO, Tela } from './desenho.js';
import {
  lerXmlNfe, lista, txt, moeda, quantidade, unitario, decimal, data, hora, documento, cep, fone, ie,
  chaveEmGrupos, enderecoLinha,
} from './leitura.js';

export { largurasCodigo128 };

const X = 5;
const L = 200; // largura útil (A4 = 210 mm)
const TOPO = 5;
const BASE = 292;
const LINHA = 7.5; // altura de uma linha de campos
const TITULO = 3.2; // título de quadro
const PASSO = 2.35; // entrelinha de 6 pt (itens e informações)
const CAB_ITENS = 6.5;
const ALTURA_EMITENTE = 32;
const LARG_INFO = 130;

const MOD_FRETE = {
  0: '0 - Por conta do remetente (CIF)', 1: '1 - Por conta do destinatário (FOB)', 2: '2 - Por conta de terceiros',
  3: '3 - Próprio, por conta do remetente', 4: '4 - Próprio, por conta do destinatário', 9: '9 - Sem ocorrência de transporte',
};
const CONTINGENCIA = {
  2: 'DANFE em contingência (FS-IA) - impresso em decorrência de problemas técnicos',
  3: 'NF-e emitida em contingência (SCAN)',
  4: 'DANFE impresso em contingência - EPEC regularmente recebido pela Receita Federal do Brasil',
  5: 'DANFE em contingência (FS-DA) - impresso em decorrência de problemas técnicos',
  6: 'NF-e emitida em contingência (SVC-AN)',
  7: 'NF-e emitida em contingência (SVC-RS)',
  9: 'NF-e emitida em contingência off-line',
};

// [título, largura, alinhamento]; somam 200 mm.
const COLUNAS = [
  ['CÓDIGO', 16, 'left'], ['DESCRIÇÃO DOS PRODUTOS / SERVIÇOS', 50, 'left'], ['NCM/SH', 12.5, 'center'], ['O/CST CSOSN', 7, 'center'],
  ['CFOP', 7, 'center'], ['UN', 7, 'center'], ['QUANT.', 15, 'right'], ['VALOR UNIT.', 17, 'right'], ['VALOR TOTAL', 15.5, 'right'],
  ['BC ICMS', 15, 'right'], ['VALOR ICMS', 13, 'right'], ['VALOR IPI', 11, 'right'], ['ALÍQ. ICMS', 7, 'right'], ['ALÍQ. IPI', 7, 'right'],
];

// ---------- conteúdo ----------

function item(det) {
  const p = det?.prod || {};
  // O grupo do ICMS muda de nome conforme a tributação (ICMS00, ICMSSN102...): vale o que vier.
  const icms = Object.values(det?.imposto?.ICMS || {}).find((v) => v && typeof v === 'object') || {};
  const ipi = det?.imposto?.IPI?.IPITrib || {};
  const cst = txt(icms.CST ?? icms.CSOSN);
  return [
    txt(p.cProd), [txt(p.xProd, 8000), txt(det?.infAdProd, 8000)].filter(Boolean).join('\n'), txt(p.NCM), cst ? `${txt(icms.orig)}${cst}` : '',
    txt(p.CFOP), txt(p.uCom), quantidade(p.qCom), unitario(p.vUnCom), moeda(p.vProd),
    moeda(icms.vBC), moeda(icms.vICMS), moeda(ipi.vIPI), decimal(icms.pICMS, 2, 4), decimal(ipi.pIPI, 2, 4),
  ];
}

function observacoes(nota, cortados) {
  const { inf } = nota;
  const ide = inf.ide;
  const saida = [];
  if (txt(ide.tpAmb) === '2') saida.push('NF-e emitida em ambiente de homologação - SEM VALOR FISCAL.');
  const tpEmis = txt(ide.tpEmis);
  if (tpEmis && tpEmis !== '1') {
    saida.push([CONTINGENCIA[tpEmis] || 'DANFE em contingência',
      txt(ide.dhCont) && `Entrada em contingência: ${data(ide.dhCont)} ${hora(ide.dhCont)}`,
      txt(ide.xJust) && `Justificativa: ${txt(ide.xJust)}`].filter(Boolean).join('. '));
  }
  const ad = inf.infAdic || {};
  if (txt(ad.infCpl)) saida.push(txt(ad.infCpl, 20000));
  if (txt(ad.infAdFisco)) saida.push(`Informações de interesse do fisco: ${txt(ad.infAdFisco, 8000)}`);
  for (const [grupo, rotulo] of [['retirada', 'Local de retirada'], ['entrega', 'Local de entrega']]) {
    const e = inf[grupo];
    if (!e) continue;
    saida.push(`${rotulo}: ${[txt(e.xNome), documento(e), enderecoLinha(e), txt(e.xBairro), [txt(e.xMun), txt(e.UF)].filter(Boolean).join('/'), cep(e.CEP)].filter(Boolean).join(' - ')}`);
  }
  const ibs = inf.total?.IBSCBSTot;
  if (ibs) {
    const partes = [
      ['Base de cálculo', ibs.vBCIBSCBS], ['IBS UF', ibs.gIBS?.gIBSUF?.vIBSUF], ['IBS Municipal', ibs.gIBS?.gIBSMun?.vIBSMun],
      ['IBS total', ibs.gIBS?.vIBS], ['CBS', ibs.gCBS?.vCBS], ['Valor total da NF-e com IBS/CBS/IS', inf.total.vNFTot],
    ].filter(([, v]) => txt(v)).map(([r, v]) => `${r}: R$ ${moeda(v)}`);
    if (partes.length) saida.push(`Totais IBS/CBS - ${partes.join('; ')}`);
  }
  // Campos que não couberam no quadro saem inteiros aqui.
  return [...saida, ...cortados].join('\n');
}

// Monta os quadros da primeira folha como linhas de células [rótulo, valor, largura, alinhamento].
function quadros(nota) {
  const { inf } = nota;
  const ide = inf.ide;
  const emit = inf.emit;
  const dest = inf.dest || {};
  const end = dest.enderDest || {};
  const tot = inf.total?.ICMSTot || {};
  const transp = inf.transp || {};
  const t = transp.transporta || {};
  const veic = transp.veicTransp || lista(transp.reboque)[0] || {};
  const vols = lista(transp.vol);
  const juntar = (campo) => [...new Set(vols.map((v) => txt(v?.[campo])).filter(Boolean))].join(', ');
  // Vários volumes: somam-se quantidades e pesos (em milésimos/décimos de milésimo inteiros, sem erro de arredondamento).
  const somar = (campo) => {
    const vs = vols.map((v) => txt(v?.[campo])).filter(Boolean);
    if (vs.length < 2) return vs[0] || '';
    const s = vs.reduce((a, v) => a + Math.round(Number(v) * 10000), 0) / 10000;
    return Number.isFinite(s) ? String(s) : '';
  };
  const peso = (campo) => (somar(campo) ? decimal(somar(campo), 3, 4) : '');
  const ufEmit = txt(emit.enderEmit?.UF);

  return {
    natureza: [
      [['NATUREZA DA OPERAÇÃO', txt(ide.natOp), 115],
        ['PROTOCOLO DE AUTORIZAÇÃO DE USO', nota.protocolo
          ? `${txt(nota.protocolo.nProt)} - ${data(nota.protocolo.dhRecbto)} ${hora(nota.protocolo.dhRecbto)}`
          : 'SEM PROTOCOLO DE AUTORIZAÇÃO', 85, 'center']],
      [['INSCRIÇÃO ESTADUAL', ie(emit.IE, ufEmit), 67], ['INSCRIÇÃO ESTADUAL DO SUBST. TRIBUTÁRIO', txt(emit.IEST), 67], ['CNPJ / CPF', documento(emit), 66]],
    ],
    destinatario: [
      [['NOME / RAZÃO SOCIAL', txt(dest.xNome), 125], ['CNPJ / CPF', documento(dest), 45], ['DATA DA EMISSÃO', data(ide.dhEmi ?? ide.dEmi), 30, 'center']],
      [['ENDEREÇO', enderecoLinha(end), 100], ['BAIRRO / DISTRITO', txt(end.xBairro), 48], ['CEP', cep(end.CEP), 22], ['DATA DA SAÍDA/ENTRADA', data(ide.dhSaiEnt ?? ide.dSaiEnt), 30, 'center']],
      [['MUNICÍPIO', txt(end.xMun), 85], ['UF', txt(end.UF), 10, 'center'], ['FONE / FAX', fone(end.fone), 40], ['INSCRIÇÃO ESTADUAL', ie(dest.IE, txt(end.UF)), 35],
        ['HORA DA SAÍDA/ENTRADA', hora(ide.dhSaiEnt) || txt(ide.hSaiEnt), 30, 'center']],
    ],
    imposto: [
      [['BASE DE CÁLCULO DO ICMS', moeda(tot.vBC), 40, 'right'], ['VALOR DO ICMS', moeda(tot.vICMS), 40, 'right'], ['BASE DE CÁLCULO DO ICMS ST', moeda(tot.vBCST), 40, 'right'],
        ['VALOR DO ICMS ST', moeda(tot.vST), 40, 'right'], ['VALOR TOTAL DOS PRODUTOS', moeda(tot.vProd), 40, 'right']],
      [['VALOR DO FRETE', moeda(tot.vFrete), 32, 'right'], ['VALOR DO SEGURO', moeda(tot.vSeg), 32, 'right'], ['DESCONTO', moeda(tot.vDesc), 32, 'right'],
        ['OUTRAS DESPESAS', moeda(tot.vOutro), 32, 'right'], ['VALOR DO IPI', moeda(tot.vIPI), 32, 'right'], ['VALOR TOTAL DA NOTA', moeda(tot.vNF), 40, 'right']],
    ],
    transporte: [
      [['RAZÃO SOCIAL DO TRANSPORTADOR', txt(t.xNome), 78], ['FRETE POR CONTA', MOD_FRETE[txt(transp.modFrete)] || txt(transp.modFrete), 45], ['CÓDIGO ANTT', txt(veic.RNTC), 22],
        ['PLACA DO VEÍCULO', txt(veic.placa), 20], ['UF', txt(veic.UF), 8, 'center'], ['CNPJ / CPF', documento(t), 27]],
      [['ENDEREÇO', txt(t.xEnder), 100], ['MUNICÍPIO', txt(t.xMun), 65], ['UF', txt(t.UF), 8, 'center'], ['INSCRIÇÃO ESTADUAL', ie(t.IE, txt(t.UF)), 27]],
      [['QUANTIDADE', quantidade(somar('qVol')), 25, 'right'], ['ESPÉCIE', juntar('esp'), 40], ['MARCA', juntar('marca'), 40], ['NUMERAÇÃO', juntar('nVol'), 41],
        ['PESO BRUTO (kg)', peso('pesoB'), 27, 'right'], ['PESO LÍQUIDO (kg)', peso('pesoL'), 27, 'right']],
    ],
    issqn: inf.total?.ISSQNtot ? [
      [['INSCRIÇÃO MUNICIPAL', txt(emit.IM), 50], ['VALOR TOTAL DOS SERVIÇOS', moeda(inf.total.ISSQNtot.vServ), 50, 'right'],
        ['BASE DE CÁLCULO DO ISSQN', moeda(inf.total.ISSQNtot.vBC), 50, 'right'], ['VALOR DO ISSQN', moeda(inf.total.ISSQNtot.vISS), 50, 'right']],
    ] : null,
  };
}

function faturas(inf) {
  const c = inf.cobr;
  if (!c) return [];
  const f = c.fat;
  const celulas = [];
  if (f) {
    const s = [['Fatura', txt(f.nFat)], ['Original', moeda(f.vOrig)], ['Desconto', moeda(f.vDesc)], ['Líquido', moeda(f.vLiq)]]
      .filter(([, v]) => v).map(([r, v]) => `${r}: ${v}`).join('    ');
    if (s) celulas.push({ inteira: true, texto: s });
  }
  for (const d of lista(c.dup).slice(0, 120)) celulas.push({ texto: [txt(d.nDup, 20), data(d.dVenc), moeda(d.vDup)].filter(Boolean).join('  ') });
  return celulas;
}

// Dispõe as células da fatura em grade de 6 colunas.
function gradeFaturas(tela, celulas) {
  const linhas = [];
  let atual = [];
  const w = L / 6;
  for (const c of celulas) {
    if (c.inteira) { linhas.push([{ x: 0, w: L, f: tela.ajustar(c.texto, L - 2, 3, 7) }]); continue; }
    atual.push({ x: atual.length * w, w, f: tela.ajustar(c.texto, w - 1.6, 4, 6) });
    if (atual.length === 6) { linhas.push(atual); atual = []; }
  }
  if (atual.length) linhas.push(atual);
  return linhas;
}
const alturaLinhaFatura = (linha) => Math.max(1, ...linha.map((c) => c.f.linhas.length)) * 2.4 + 0.7;
const ALTURA_FATURA_MAX = 66; // acima disso os itens da folha 1 ficariam sem lugar

// ---------- paginação ----------

function prepararItem(tela, det) {
  const celulas = item(det).map((v, i) => tela.quebrar(v, COLUNAS[i][1] - 0.9, 6));
  return { celulas, linhas: Math.max(1, ...celulas.map((c) => c.length)) };
}
const alturaItem = (linhas) => linhas * PASSO + 1.2;
const fatia = (it, de, ate) => ({ celulas: it.celulas.map((c) => c.slice(de, ate)), linhas: Math.min(it.linhas, ate) - de });
const alturaDeInfo = (n) => n * PASSO + 4.2; // rótulo + folga

// Distribui itens e informações complementares pelas folhas.
function paginar(itens, info, { topoItens, fimPagina1, topoSeguinte }) {
  const total = itens.reduce((s, i) => s + alturaItem(i.linhas), 0);
  // Folha 1: o quadro de dados adicionais cresce sobre o espaço que os itens não usam.
  const precisa = alturaDeInfo(info.length);
  const sobra = fimPagina1 - TITULO - topoItens - TITULO - CAB_ITENS - total;
  const hInfo = sobra >= 25 ? Math.max(25, Math.min(precisa, sobra)) : Math.max(25, Math.min(precisa, 40));
  const cabem = Math.floor((hInfo - 4.2) / PASSO + 1e-6);
  const resto = info.slice(cabem);
  const paginas = [{ itens: [], info: info.slice(0, cabem), hInfo, fimItens: fimPagina1 - TITULO - hInfo }];

  let pag = paginas[0];
  let y = topoItens + TITULO + CAB_ITENS;
  const nova = () => {
    pag = { itens: [], info: [], fimItens: BASE };
    paginas.push(pag);
    y = topoSeguinte + TITULO + CAB_ITENS;
  };
  const capacidade = BASE - topoSeguinte - TITULO - CAB_ITENS;
  for (let it of itens) {
    while (it) {
      const h = alturaItem(it.linhas);
      if (y + h <= pag.fimItens + 1e-6) { pag.itens.push(it); y += h; it = null; continue; }
      // Item mais alto que uma folha inteira: é o único caso em que ele é dividido.
      const n = Math.floor((pag.fimItens - y - 1.2) / PASSO);
      if (h > capacidade && n >= 1) { pag.itens.push(fatia(it, 0, n)); it = fatia(it, n, it.linhas); }
      nova();
    }
  }

  // O que não coube na folha 1 vai abaixo dos últimos itens ou em folha própria.
  let falta = resto;
  while (falta.length) {
    let topo = pag === paginas[0] ? null : (pag.itens.length ? y + 1 : topoSeguinte);
    if (topo === null || BASE - topo - TITULO < alturaDeInfo(Math.min(falta.length, 4))) { nova(); topo = topoSeguinte; }
    const n = Math.floor((BASE - topo - TITULO - 4.2) / PASSO);
    pag.info = falta.slice(0, n);
    pag.topoInfo = topo;
    pag.hInfo = pag.itens.length ? BASE - topo - TITULO : alturaDeInfo(pag.info.length);
    pag.hInfo = Math.min(Math.max(pag.hInfo, 25), BASE - topo - TITULO);
    if (pag.itens.length) pag.fimItens = y;
    falta = falta.slice(n);
    if (falta.length) { nova(); }
  }
  return paginas;
}

// ---------- desenho ----------

function campo(tela, [rotulo, , , alinhar = 'left'], f, x, y, w, h = LINHA) {
  tela.caixa(x, y, w, h);
  tela.linha(rotulo, x + 0.7, y + 0.4, w - 1.4, { tam: 5 });
  f.linhas.forEach((s, i) => tela.linha(s, x + 0.8, y + 2.7 + i * 2.25, w - 1.6, { tam: f.tam, fonte: f.fonte, alinhar }));
}

function desenharQuadro(tela, linhas, y) {
  for (const linha of linhas) {
    let x = X;
    for (const c of linha) { campo(tela, c.def, c.f, x, y, c.def[2]); x += c.def[2]; }
    y += LINHA;
  }
  return y;
}

const titulo = (tela, s, y) => { tela.linha(s, X, y + 0.8, L, { tam: 6, fonte: NEGRITO }); return y + TITULO; };

function codigoDeBarras(tela, chave, x, y, w, h) {
  const larguras = largurasCodigo128(chave);
  // 10 módulos de margem clara de cada lado, exigência para a leitura.
  const modulo = w / (larguras.reduce((a, b) => a + b, 0) + 20);
  let xx = x + 10 * modulo;
  larguras.forEach((n, i) => {
    if (i % 2 === 0) tela.doc.rect(xx * MM, y * MM, n * modulo * MM, h * MM);
    xx += n * modulo;
  });
  tela.doc.fillColor('#000000').fill();
}

function quadroEmitente(tela, nota, emitente, y, folha, folhas) {
  const { inf, chave } = nota;
  tela.caixa(X, y, L, ALTURA_EMITENTE);
  tela.traco(X + 80, y, X + 80, y + ALTURA_EMITENTE);
  tela.traco(X + 115, y, X + 115, y + ALTURA_EMITENTE);

  tela.linha('IDENTIFICAÇÃO DO EMITENTE', X + 0.7, y + 0.5, 78, { tam: 5 });
  const cheio = emitente.nome.linhas.length + emitente.endereco.length > 6;
  let yy = y + (cheio ? 3 : 5);
  for (const s of emitente.nome.linhas) { tela.linha(s, X + 2, yy, 76, { tam: emitente.nome.tam, fonte: NEGRITO, alinhar: 'center' }); yy += emitente.nome.tam * 0.42; }
  yy += 1.5;
  for (const { s, tam } of emitente.endereco) { tela.linha(s, X + 2, yy, 76, { tam: cheio ? 6 : tam, alinhar: 'center' }); yy += cheio ? 2.4 : 2.9; }

  const meio = X + 80;
  tela.linha('DANFE', meio, y + 1.2, 35, { tam: 13, fonte: NEGRITO, alinhar: 'center' });
  ['Documento Auxiliar da', 'Nota Fiscal Eletrônica'].forEach((s, i) => tela.linha(s, meio, y + 6.3 + i * 2.5, 35, { tam: 7, alinhar: 'center' }));
  tela.linha('0 - ENTRADA', meio + 4, y + 12.5, 20, { tam: 7 });
  tela.linha('1 - SAÍDA', meio + 4, y + 15.5, 20, { tam: 7 });
  tela.caixa(meio + 25, y + 12.3, 6, 6);
  tela.linha(txt(inf.ide.tpNF, 1), meio + 25, y + 13.4, 6, { tam: 11, fonte: NEGRITO, alinhar: 'center' });
  tela.linha(`Nº ${txt(inf.ide.nNF, 9).padStart(9, '0').replace(/\B(?=(\d{3})+$)/g, '.')}`, meio, y + 20.2, 35, { tam: 9, fonte: NEGRITO, alinhar: 'center' });
  tela.linha(`SÉRIE ${txt(inf.ide.serie, 3)}`, meio, y + 24, 35, { tam: 9, fonte: NEGRITO, alinhar: 'center' });
  tela.linha(`FOLHA ${folha}/${folhas}`, meio, y + 27.8, 35, { tam: 9, fonte: NEGRITO, alinhar: 'center' });

  const dir = X + 115;
  codigoDeBarras(tela, chave, dir + 1, y + 1.5, 83, 11);
  tela.traco(dir, y + 14, X + L, y + 14);
  tela.linha('CHAVE DE ACESSO', dir + 0.7, y + 14.4, 83, { tam: 5 });
  tela.linha(chaveEmGrupos(chave), dir, y + 17.1, 85, { tam: 7.5, fonte: NEGRITO, alinhar: 'center' });
  tela.traco(dir, y + 21.5, X + L, y + 21.5);
  ['Consulta de autenticidade no portal nacional da NF-e', 'www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora']
    .forEach((s, i) => tela.linha(s, dir, y + 24 + i * 3, 85, { tam: 7, alinhar: 'center' }));
  return y + ALTURA_EMITENTE;
}

function canhoto(tela, nota, texto) {
  const { inf } = nota;
  const y = TOPO;
  tela.caixa(X, y, 165, 17);
  tela.traco(X, y + 8.5, X + 165, y + 8.5);
  texto.forEach((s, i) => tela.linha(s, X + 0.8, y + 1 + i * 2.35, 163, { tam: 6 }));
  tela.traco(X + 40, y + 8.5, X + 40, y + 17);
  tela.linha('DATA DE RECEBIMENTO', X + 0.7, y + 8.9, 38, { tam: 5 });
  tela.linha('IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR', X + 40.7, y + 8.9, 120, { tam: 5 });
  tela.caixa(X + 165, y, 35, 17);
  tela.linha('NF-e', X + 165, y + 1.5, 35, { tam: 11, fonte: NEGRITO, alinhar: 'center' });
  tela.linha(`Nº ${txt(inf.ide.nNF, 9)}`, X + 165, y + 7.5, 35, { tam: 9, fonte: NEGRITO, alinhar: 'center' });
  tela.linha(`SÉRIE ${txt(inf.ide.serie, 3)}`, X + 165, y + 11.8, 35, { tam: 9, fonte: NEGRITO, alinhar: 'center' });
  tela.traco(X, y + 18.7, X + L, y + 18.7, { tracejado: true });
}

function tabelaItens(tela, pag, y) {
  y = titulo(tela, 'DADOS DOS PRODUTOS / SERVIÇOS', y);
  const fim = pag.fimItens;
  tela.caixa(X, y, L, fim - y);
  tela.traco(X, y + CAB_ITENS, X + L, y + CAB_ITENS);
  let x = X;
  for (const [nome, w] of COLUNAS) {
    if (x > X) tela.traco(x, y, x, fim);
    const linhas = tela.quebrar(nome, w - 0.6, 5);
    linhas.forEach((s, i) => tela.linha(s, x, y + (CAB_ITENS - linhas.length * 2) / 2 + i * 2, w, { tam: 5, alinhar: 'center' }));
    x += w;
  }
  let yy = y + CAB_ITENS;
  pag.itens.forEach((it, n) => {
    if (n) tela.traco(X, yy, X + L, yy, { tracejado: true, espessura: 0.25, cor: '#808080' });
    let xx = X;
    it.celulas.forEach((linhas, i) => {
      const [, w, alinhar] = COLUNAS[i];
      linhas.forEach((s, k) => tela.linha(s, xx + 0.45, yy + 0.75 + k * PASSO, w - 0.9, { alinhar }));
      xx += w;
    });
    yy += alturaItem(it.linhas);
  });
}

function dadosAdicionais(tela, linhas, y, h, continuacao) {
  y = titulo(tela, continuacao ? 'DADOS ADICIONAIS (CONTINUAÇÃO)' : 'DADOS ADICIONAIS', y);
  tela.caixa(X, y, LARG_INFO, h);
  tela.caixa(X + LARG_INFO, y, L - LARG_INFO, h);
  tela.linha('INFORMAÇÕES COMPLEMENTARES', X + 0.7, y + 0.5, LARG_INFO, { tam: 5 });
  tela.linha('RESERVADO AO FISCO', X + LARG_INFO + 0.7, y + 0.5, 60, { tam: 5 });
  linhas.forEach((s, i) => tela.linha(s, X + 1, y + 3 + i * PASSO, LARG_INFO - 2));
}

function marcaDagua(doc, marcas) {
  if (!marcas.length) return;
  const cx = 105 * MM;
  const cy = 165 * MM;
  doc.save().rotate(-52, { origin: [cx, cy] }).font(NEGRITO).fillColor('#808080').fillOpacity(0.3);
  marcas.forEach((m, i) => {
    doc.fontSize(58);
    doc.text(m, cx - doc.widthOfString(m) / 2, cy - 29 + (i - (marcas.length - 1) / 2) * 75, { lineBreak: false });
  });
  doc.restore();
}

/**
 * Gera o DANFE em PDF.
 * @param {string|Buffer} xml XML da NF-e completa (nfeProc: NFe + protNFe)
 * @param {{ cancelada?: boolean }} opcoes cancelada: marca-d'água "CANCELADA"
 * @returns {Promise<Buffer>}
 */
export async function gerarDanfeNfe(xml, { cancelada = false } = {}) {
  const nota = lerXmlNfe(xml);
  const { inf, chave } = nota;
  const doc = new PDFDocument({
    size: 'A4', margin: 0, autoFirstPage: false, compress: true,
    info: { Title: `DANFE ${chave}`, Subject: 'Documento Auxiliar da Nota Fiscal Eletrônica', Creator: 'Nota Sem Stress', Producer: 'Nota Sem Stress' },
  });
  const partes = [];
  doc.on('data', (b) => partes.push(b));
  const fim = new Promise((ok, erro) => { doc.on('end', ok); doc.on('error', erro); });
  const tela = new Tela(doc);

  // 1) Ajusta todos os campos, guardando o que não couber para as informações complementares.
  const cortados = [];
  const ajustar = (rotulo, valor, w, max, tam, fonte) => {
    const f = tela.ajustar(valor, w, max, tam, fonte);
    if (f.cortado) cortados.push(`${rotulo} (completo): ${valor}`);
    return f;
  };
  const blocos = quadros(nota);
  for (const [nome, linhas] of Object.entries(blocos)) {
    if (linhas) blocos[nome] = linhas.map((l) => l.map((def) => ({ def, f: ajustar(def[0], def[1], def[2] - 1.6, 2, 8) })));
  }
  const e = inf.emit.enderEmit || {};
  const emitente = {
    nome: ajustar('Emitente', txt(inf.emit.xNome), 76, 3, 11, NEGRITO),
    endereco: [
      enderecoLinha(e), [txt(e.xBairro), cep(e.CEP) && `CEP ${cep(e.CEP)}`].filter(Boolean).join(' - '),
      [[txt(e.xMun), txt(e.UF)].filter(Boolean).join(' - '), fone(e.fone) && `Fone: ${fone(e.fone)}`].filter(Boolean).join('  '),
    ].filter(Boolean).flatMap((texto) => {
      const f = ajustar('Endereço do emitente', texto, 76, 2, 7);
      return f.linhas.map((s) => ({ s, tam: f.tam }));
    }),
  };
  const total = moeda(inf.total?.ICMSTot?.vNF);
  const textoCanhoto = ajustar('Canhoto', `RECEBEMOS DE ${txt(inf.emit.xNome)} OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA AO LADO. `
    + `EMISSÃO: ${data(inf.ide.dhEmi ?? inf.ide.dEmi)}  VALOR TOTAL: R$ ${total}  DESTINATÁRIO: ${txt(inf.dest?.xNome)}`, 161, 3, 6).linhas;
  const celulas = faturas(inf);
  let grade = gradeFaturas(tela, celulas);
  // Numeração de duplicata fora do comum: a lista vai para as informações complementares, sem perder nada.
  if (grade.reduce((s, l) => s + alturaLinhaFatura(l), 0) > ALTURA_FATURA_MAX) {
    cortados.push(`Fatura / duplicatas: ${celulas.map((c) => c.texto).join('; ')}`);
    grade = [];
  }

  // 2) Mede e pagina.
  const info = tela.quebrar(observacoes(nota, cortados), LARG_INFO - 2.5, 6);
  const itens = nota.itens.map((d) => prepararItem(tela, d));
  const alturaFatura = grade.length ? TITULO + grade.reduce((s, l) => s + alturaLinhaFatura(l), 0) : 0;
  const inicio1 = 25;
  const topoItens = inicio1 + ALTURA_EMITENTE + LINHA * 2 + TITULO + LINHA * 3 + alturaFatura + TITULO + LINHA * 2 + TITULO + LINHA * 3;
  const alturaIssqn = blocos.issqn ? TITULO + LINHA : 0;
  const topoSeguinte = TOPO + ALTURA_EMITENTE + LINHA * 2;
  const paginas = paginar(itens, info, { topoItens, fimPagina1: BASE - alturaIssqn, topoSeguinte });

  // 3) Desenha.
  const marcas = [cancelada && 'CANCELADA', txt(inf.ide.tpAmb) === '2' && 'SEM VALOR FISCAL'].filter(Boolean);
  paginas.forEach((pag, n) => {
    doc.addPage();
    let y = TOPO;
    if (n === 0) { canhoto(tela, nota, textoCanhoto); y = inicio1; }
    y = quadroEmitente(tela, nota, emitente, y, n + 1, paginas.length);
    y = desenharQuadro(tela, blocos.natureza, y);
    if (n === 0) {
      y = desenharQuadro(tela, blocos.destinatario, titulo(tela, 'DESTINATÁRIO / REMETENTE', y));
      if (grade.length) {
        y = titulo(tela, 'FATURA / DUPLICATAS', y);
        for (const linha of grade) {
          const h = alturaLinhaFatura(linha);
          for (const c of linha) {
            tela.caixa(X + c.x, y, c.w, h);
            c.f.linhas.forEach((s, i) => tela.linha(s, X + c.x + 0.8, y + 0.55 + i * 2.4, c.w - 1.6, { tam: c.f.tam }));
          }
          y += h;
        }
      }
      y = desenharQuadro(tela, blocos.imposto, titulo(tela, 'CÁLCULO DO IMPOSTO', y));
      y = desenharQuadro(tela, blocos.transporte, titulo(tela, 'TRANSPORTADOR / VOLUMES TRANSPORTADOS', y));
      tabelaItens(tela, pag, y);
      if (blocos.issqn) desenharQuadro(tela, blocos.issqn, titulo(tela, 'CÁLCULO DO ISSQN', pag.fimItens));
      dadosAdicionais(tela, pag.info, BASE - pag.hInfo - TITULO, pag.hInfo, false);
    } else {
      if (pag.itens.length) tabelaItens(tela, pag, y);
      if (pag.info.length) dadosAdicionais(tela, pag.info, pag.topoInfo, pag.hInfo, true);
    }
    marcaDagua(doc, marcas);
  });

  doc.end();
  await fim;
  return Buffer.concat(partes);
}
