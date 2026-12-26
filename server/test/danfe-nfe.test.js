// DANFE gerado localmente a partir do XML da NF-e (dados fictícios, sem rede).
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractText, getDocumentProxy } from 'unpdf';
import { gerarDanfeNfe, largurasCodigo128 } from '../src/nfe/danfe/index.js';
import { PADROES } from '../src/nfe/danfe/codigo128.js';
import { decimal, lerXmlNfe } from '../src/nfe/danfe/leitura.js';
import { chaveValida } from '../src/nfe/regras.js';
import { cnpjValido } from '../src/util/documentos.js';
import { nfeXml, EMITENTE, EMITENTE_ALFA, DESTINATARIO } from './apoio/nfe-xml.js';

async function paginas(pdf) {
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: false });
  return text.map((t) => t.replace(/\s+/g, ' '));
}
const gerar = async (opcoes, op) => {
  const n = nfeXml(opcoes);
  const pdf = await gerarDanfeNfe(n.xml, op);
  const folhas = await paginas(pdf);
  return { ...n, pdf, folhas, texto: folhas.join(' ') };
};
const grupos = (c) => c.match(/.{4}/g).join(' ');
const contar = (texto, trecho) => texto.split(trecho).length - 1;
function conferirFolhas(folhas) {
  folhas.forEach((f, i) => assert.ok(f.includes(`FOLHA ${i + 1}/${folhas.length}`), `folha ${i + 1} de ${folhas.length}`));
}

test('dados fictícios dos testes têm dígitos verificadores válidos', () => {
  for (const c of [EMITENTE, EMITENTE_ALFA, DESTINATARIO]) assert.ok(cnpjValido(c), c);
  assert.ok(chaveValida(nfeXml().chave));
  assert.ok(chaveValida(nfeXml({ emitente: EMITENTE_ALFA }).chave));
});

test('DANFE de um item: uma folha com emitente, destinatário, chave, protocolo, totais e item', async () => {
  const d = await gerar();
  assert.equal(d.pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(d.folhas.length, 1);
  conferirFolhas(d.folhas);
  for (const trecho of [
    'Ferragens Exemplo Indústria & Comércio Ltda', 'Comércio Destinatário de Teste Ltda', grupos(d.chave), '135260000000999 - 10/12/2026 23:31:05',
    '11.222.333/0001-81', '44.555.666/0001-81', '10/12/2026', '11/12/2026', '08:15:00', '(11) 3333-4444', '13010-000', '1.336,29', '1.234,56', '222,22',
    'PRD0001', 'Parafuso sextavado de aço inox 1/4 x 2"', '73181500', '123,456', '000', '5102', '9 - Sem ocorrência de transporte', 'www.nfe.fazenda.gov.br/portal',
  ]) assert.ok(d.texto.includes(trecho), trecho);
  for (const ausente of ['SEM VALOR FISCAL', 'CANCELADA', 'SEM PROTOCOLO', 'FATURA', 'ISSQN', 'IBS', '&amp;']) assert.ok(!d.texto.includes(ausente), ausente);
});

test('120 itens de descrição longa: várias folhas, cada item exatamente uma vez', async () => {
  const d = await gerar({ itens: 120, descricao: 'Conjunto de fixação industrial em aço inoxidável com arruela e porca autotravante '.repeat(2).trim(), infAdProd: 'Lote 2026-A' });
  assert.ok(d.folhas.length > 2);
  conferirFolhas(d.folhas);
  for (let i = 1; i <= 120; i += 1) assert.equal(contar(d.texto, `PRD${String(i).padStart(4, '0')}`), 1, `item ${i}`);
  assert.equal(contar(d.texto, 'Lote 2026-A'), 120);
  for (const f of d.folhas) assert.ok(f.includes(grupos(d.chave)) && f.includes('135260000000999'), 'chave e protocolo em todas as folhas');
});

test('item mais alto que a folha é dividido sem perder texto', async () => {
  const palavras = Array.from({ length: 1000 }, (_, i) => `p${String(i).padStart(4, '0')}`);
  const d = await gerar({ itens: 2, descricao: palavras.join(' ') });
  conferirFolhas(d.folhas);
  for (const p of [palavras[0], palavras[700], palavras[999]]) assert.equal(contar(d.texto, p), 2, p);
});

test('informações complementares de 5000 caracteres continuam sem perder nada', async () => {
  const marcas = Array.from({ length: 625 }, (_, i) => `ic${String(i).padStart(4, '0')}`);
  for (const itens of [1, 40]) {
    const d = await gerar({ itens, infCpl: marcas.join(' ').padEnd(5000, '.'), infAdFisco: 'Regime especial 123/2026.' });
    if (itens > 1) assert.ok(d.folhas.length > 1);
    conferirFolhas(d.folhas);
    for (const m of marcas) assert.equal(contar(d.texto, m), 1, `${m} com ${itens} itens`);
    assert.ok(d.texto.includes('Regime especial 123/2026.'));
  }
});

test('duplicatas, transporte, ISSQN e totais de IBS/CBS', async () => {
  const d = await gerar({ itens: 4, duplicatas: 120, transporte: true, issqn: true, ibscbs: true });
  conferirFolhas(d.folhas);
  for (const trecho of [
    'FATURA / DUPLICATAS', '001 01/01/2027 500,00', '120 08/01/2027 500,00', 'Transportes Fictícios Ltda', 'ABC1D23', '1 - Por conta do destinatário (FOB)',
    '77.888.999/0001-81', 'CAIXA', '162,750', '150,500', 'CÁLCULO DO ISSQN', '998877', '800,00',
    'Totais IBS/CBS - Base de cálculo: R$ 1.000,00; IBS UF: R$ 1,00; IBS total: R$ 1,00; CBS: R$ 9,00',
  ]) assert.ok(d.texto.includes(trecho), trecho);
  assert.ok(!d.texto.includes('IBS Municipal'), 'valor ausente não é inventado');
});

// Posição (em pontos, de baixo para cima) de um trecho na primeira folha.
async function alturaDe(pdf, trecho) {
  const pagina = await (await getDocumentProxy(new Uint8Array(pdf))).getPage(1);
  const item = (await pagina.getTextContent()).items.find((i) => i.str.includes(trecho));
  assert.ok(item, trecho);
  return item.transform[5];
}

test('120 duplicatas não empurram a tabela de itens para cima do ISSQN', async () => {
  const d = await gerar({ itens: 14, duplicatas: 120, transporte: true, issqn: true, infCpl: 'Texto de conferência. '.repeat(220) });
  conferirFolhas(d.folhas);
  // O primeiro item sai na folha 1, abaixo do cabeçalho da tabela e acima do quadro do ISSQN.
  assert.ok(await alturaDe(d.pdf, 'PRD0001') > await alturaDe(d.pdf, 'CÁLCULO DO ISSQN') + 4);
  assert.ok(await alturaDe(d.pdf, 'DADOS DOS PRODUTOS') > await alturaDe(d.pdf, 'PRD0001') + 12);
  for (let i = 1; i <= 14; i += 1) assert.equal(contar(d.texto, `PRD${String(i).padStart(4, '0')}`), 1);
});

test('homologação, cancelada, contingência e nota sem protocolo', async () => {
  const h = await gerar({ tpAmb: '2', tpEmis: '6' });
  assert.ok(h.texto.includes('SEM VALOR FISCAL'));
  assert.ok(h.texto.includes('NF-e emitida em ambiente de homologação'));
  assert.ok(h.texto.includes('contingência (SVC-AN)'));
  const c = await gerar({ itens: 90 }, { cancelada: true });
  for (const f of c.folhas) assert.ok(f.includes('CANCELADA'));
  for (const opcoes of [{ semProtocolo: true }, { cStat: '302' }]) {
    const s = await gerar(opcoes);
    assert.ok(s.texto.includes('SEM PROTOCOLO DE AUTORIZAÇÃO'));
    assert.ok(!s.texto.includes('135260000000999'));
  }
  // 120: autorizada com alerta (desde 05/10/2026); 150: autorizada fora de prazo.
  for (const cStat of ['120', '150']) assert.ok((await gerar({ cStat })).texto.includes('135260000000999'), cStat);
});

test('texto longo demais para o campo vai inteiro às informações complementares; emoji não quebra o PDF', async () => {
  const nome = `${'Cooperativa Agroindustrial dos Produtores Reunidos '.repeat(8)}FIMDONOME`;
  const d = await gerar({ nomeEmitente: nome, descricao: 'Caneca 🎉 & Ω <especial>', infCpl: 'Obrigado 😀 &#231;' });
  assert.ok(d.texto.includes('Emitente (completo):'));
  assert.ok(d.texto.includes('FIMDONOME'));
  assert.ok(d.texto.includes('Caneca ? & ? <especial>'));
  assert.ok(d.texto.includes('Obrigado ? &#231;'), 'texto escapado no XML é decodificado uma vez só');
});

test('formatação decimal sem arredondar e sem zeros à toa', () => {
  assert.equal(decimal('1234567.5', 2, 2), '1.234.567,50');
  assert.equal(decimal('10.0000', 0, 4), '10');
  assert.equal(decimal('0.1234567891', 2, 10), '0,1234567891');
  assert.equal(decimal('', 2, 2), '');
});

// Decodificador de CODE-128 (conjuntos B e C) a partir das larguras das barras.
function decodificar(larguras) {
  const s = larguras.join('');
  const valores = [];
  let i = 0;
  while (i < s.length) {
    const n = s.length - i === 7 ? 7 : 6;
    const v = PADROES.indexOf(s.slice(i, i + n));
    assert.ok(v >= 0, `padrão desconhecido na posição ${i}`);
    valores.push(v);
    i += n;
  }
  assert.equal(valores.pop(), 106, 'STOP');
  const dv = valores.pop();
  assert.equal(valores.reduce((t, x, k) => t + x * (k || 1), 0) % 103, dv, 'verificador módulo 103');
  let conjunto = { 104: 'B', 105: 'C' }[valores.shift()];
  let texto = '';
  for (const v of valores) {
    if (conjunto === 'C' && v === 100) conjunto = 'B';
    else if (conjunto === 'B' && v === 99) conjunto = 'C';
    else if (conjunto === 'C') { assert.ok(v < 100); texto += String(v).padStart(2, '0'); } else { assert.ok(v < 95); texto += String.fromCharCode(v + 32); }
  }
  return texto;
}

test('CODE-128: chave numérica em C e chave alfanumérica com troca para B', async () => {
  // Tabela: 107 padrões distintos, cada um com 11 módulos (STOP com 13).
  assert.equal(new Set(PADROES).size, 107);
  PADROES.forEach((p, i) => assert.equal([...p].reduce((a, b) => a + Number(b), 0), i === 106 ? 13 : 11));
  const numerica = nfeXml().chave;
  assert.equal(decodificar(largurasCodigo128(numerica)), numerica);
  assert.equal(largurasCodigo128(numerica).length, 6 * 24 + 7, '22 pares, início, verificador e STOP');
  const alfa = nfeXml({ emitente: EMITENTE_ALFA }).chave;
  for (const c of [alfa, 'A'.repeat(44), '1234567A12345B1', 'AB123', '1A2B3C4D', '123456789']) assert.equal(decodificar(largurasCodigo128(c)), c);
  const d = await gerar({ emitente: EMITENTE_ALFA });
  assert.ok(d.texto.includes(grupos(alfa)));
  assert.ok(d.texto.includes('12.ABC.345/01DE-35'));
});

test('recusa o que não é NF-e completa, com mensagem clara', async () => {
  const casos = [
    ['', /vazio/], [undefined, /vazio/], ['texto solto', /não é uma NF-e completa/], ['<resNFe><chNFe>1</chNFe></resNFe>', /resumo/],
    ['<procEventoNFe><evento/></procEventoNFe>', /evento/], ['<NFSe/>', /não é uma NF-e completa/],
    ['<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><nfeProc>&e;</nfeProc>', /DOCTYPE/],
    [nfeXml().xml.replace('<mod>55</mod>', '<mod>65</mod>'), /modelo 55/],
    [nfeXml({ itens: 991 }).xml, /mais de 990 itens/], ['<a>'.repeat(5000), /NF-e/], [`<a>${'x'.repeat(9 * 1024 * 1024)}</a>`, /grande demais/],
  ];
  for (const [xml, erro] of casos) await assert.rejects(gerarDanfeNfe(xml), erro);
  assert.equal(lerXmlNfe(Buffer.from(nfeXml().xml)).itens.length, 1);
});

test('990 itens (o máximo da NF-e) sai em tempo razoável', async () => {
  const inicio = Date.now();
  const d = await gerar({ itens: 990 });
  conferirFolhas(d.folhas);
  assert.equal(contar(d.texto, 'PRD0990'), 1);
  assert.ok(Date.now() - inicio < 30_000);
});
