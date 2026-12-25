// Arquivos que a pessoa manda no chat do assistente: planilhas (xlsx/csv), PDF, Word (docx), texto e XML.
// O conteúdo vira texto aqui no servidor e entra na conversa como DADO (nunca como instrução).
import { unzipSync, strFromU8 } from 'fflate';
import { ErroApp, invalido } from '../util/erros.js';

export const LIMITE_BYTES = 3 * 1024 * 1024;        // por arquivo (a Vercel aceita até 4,5 MB por requisição)
export const LIMITE_TOTAL_BYTES = 3 * 1024 * 1024;  // por mensagem
export const MAX_ARQUIVOS = 5;
const MAX_CARACTERES = 80_000;                      // por arquivo, depois de extraído
const MAX_LINHAS_ABA = 3000;
const MAX_COLUNAS = 16384;                          // o limite do próprio Excel (coluna XFD)
const MAX_XML_PLANILHA = 30 * 1024 * 1024;          // XML descompactado, somando tudo que é lido
const MAX_XML_WORD = 20 * 1024 * 1024;
const MAX_ENTRADAS_ZIP = 20_000;                    // um xlsx ou docx de verdade tem algumas centenas
const MAX_PAGINAS_PDF = 300;
const PRAZO_PDF_MS = 20_000;

const TIPOS = {
  xlsx: 'planilha', xlsm: 'planilha', csv: 'planilha', tsv: 'planilha',
  pdf: 'pdf', docx: 'documento', txt: 'texto', md: 'texto', xml: 'xml', json: 'texto',
};
const extensao = (nome) => String(nome || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] || '';

const entidades = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// Número fora da faixa do Unicode (arquivo malformado) fica como veio, em vez de derrubar a leitura.
const caractere = (n, original) => (n >= 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : original);
const desfazer = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => (e[0] === '#'
  ? caractere(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)), `&${e};`) : entidades[e.toLowerCase()]));

function texto(buf) {
  // Arquivos salvos pelo Excel em português costumam vir em Windows-1252: se não for UTF-8 válido, é ele.
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); } catch { return new TextDecoder('windows-1252').decode(buf); }
}
// Descompacta só o XML que vai ser lido, com teto: um arquivo de poucos KB pode se expandir em gigabytes e derrubar o
// servidor de todos. O que o zip declara não é de confiança: a entrada sem compressão é copiada pelo tamanho gravado
// (não pelo declarado), várias entradas podem apontar para os mesmos bytes e o índice pode anunciar bilhões delas.
function zip(buf, querido, teto) {
  let entradas = 0;
  let total = 0;
  let gravado = 0;
  const danificado = () => invalido('Não foi possível abrir o arquivo: ele parece corrompido ou não é do tipo indicado.');
  try {
    return unzipSync(new Uint8Array(buf), {
      filter: (f) => {
        if (++entradas > MAX_ENTRADAS_ZIP) throw danificado();
        if (!querido(f.name)) return false;
        total += Math.max(f.originalSize, f.size);
        if (total > teto) throw invalido('O arquivo é grande demais por dentro para ser lido. Apague abas ou conteúdo que não precisa e envie de novo, ou exporte em CSV.');
        gravado += f.size;
        if (gravado > buf.length) throw danificado(); // entradas sobrepostas
        return true;
      },
    });
  } catch (e) {
    if (e instanceof ErroApp) throw e;
    throw danificado();
  }
}
const lerXml = (arquivos, caminho) => (arquivos[caminho] ? strFromU8(arquivos[caminho]) : '');

// Leitura do XML em uma passada só. Expressões regulares do tipo <x>…</x> voltam ao começo a cada abertura sem
// fechamento (tempo quadrático): um arquivo minúsculo travava o servidor por minutos.
function fimDaTag(xml, de) { // o ">" que fecha a tag, fora de aspas
  for (let i = de; i < xml.length; i++) {
    if (xml[i] === '>') return i;
    if (xml[i] === '"') { i = xml.indexOf('"', i + 1); if (i < 0) return -1; }
  }
  return -1;
}
function* elementos(xml, nome) {
  const abre = `<${nome}`;
  const fecha = `</${nome}>`;
  let i = 0;
  while ((i = xml.indexOf(abre, i)) >= 0) {
    const depois = i + abre.length;
    if (!/[\s/>]/.test(xml.charAt(depois))) { i = depois; continue; } // <c> não é <col>
    const f = fimDaTag(xml, depois);
    if (f < 0) return;
    if (xml[f - 1] === '/') { yield { attrs: xml.slice(depois, f - 1), corpo: '' }; i = f + 1; continue; }
    const fim = xml.indexOf(fecha, f + 1);
    if (fim < 0) return;
    yield { attrs: xml.slice(depois, f), corpo: xml.slice(f + 1, fim) };
    i = fim + fecha.length;
  }
}
const textosT = (xml) => Array.from(elementos(xml, 't'), (t) => t.corpo).join('');

// Atributos de cada <tag …>, em qualquer ordem: o Excel escreve Id antes de Target, e outros programas o contrário.
function tags(xml, nome) {
  const abre = `<${nome}`;
  const r = [];
  let i = 0;
  while ((i = xml.indexOf(abre, i)) >= 0) {
    const depois = i + abre.length;
    if (!/\s/.test(xml.charAt(depois))) { i = depois; continue; }
    const f = fimDaTag(xml, depois);
    if (f < 0) break;
    r.push(Object.fromEntries(Array.from(xml.slice(depois, f).matchAll(/(?<![\w:])([\w:]+)="([^"]*)"/g), (a) => [a[1], a[2]])));
    i = f + 1;
  }
  return r;
}

// ---------------------------------------------------------------- Excel (.xlsx)
// Partes que não são lidas (tabela dinâmica, gráficos, desenhos…) não contam no teto nem são descompactadas.
const parteDaPlanilha = (n) => n.startsWith('xl/') && /\.(xml|rels)$/i.test(n)
  && !/^xl\/(pivotCache|pivotTables|drawings|charts|externalLinks|theme|revisions|calcChain|comments|worksheets\/_rels)/i.test(n);
function colunaParaIndice(ref) {
  const letras = String(ref).match(/^[A-Z]+/)?.[0] || 'A';
  let n = 0;
  for (const c of letras) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}
function dataExcel(serial, base1904 = 0) {
  const ms = Math.round((Number(serial) + base1904 - 25569) * 86400_000); // 25569 = dias entre 30/12/1899 e 01/01/1970
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}`;
}

const limpar = (valor) => String(valor).replace(/[\t\r\n]+/g, ' ').trim().slice(0, MAX_CARACTERES);

function planilhaXlsx(buf, { maxCaracteres, maxLinhas }) {
  const a = zip(buf, parteDaPlanilha, MAX_XML_PLANILHA);
  const compartilhadas = Array.from(elementos(lerXml(a, 'xl/sharedStrings.xml'), 'si'), (si) => limpar(desfazer(textosT(si.corpo))));
  // Estilos de data: formatos internos 14–22 e 45–47, ou formatos próprios com dia/mês/ano.
  const estilos = lerXml(a, 'xl/styles.xml');
  // (um formato do Excel tem até 255 caracteres)
  const proprios = new Set(tags(estilos, 'numFmt')
    .filter((f) => /[dy]/i.test(desfazer(f.formatCode || '').slice(0, 255).replace(/"[^"]*"|\[[^\]]*\]/g, '')))
    .map((f) => Number(f.numFmtId)));
  const xfs = elementos(estilos, 'cellXfs').next().value?.corpo || '';
  const ehData = tags(xfs, 'xf').map((x) => {
    const id = Number(x.numFmtId);
    return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || proprios.has(id);
  });
  const rels = new Map(tags(lerXml(a, 'xl/_rels/workbook.xml.rels'), 'Relationship').map((r) => [r.Id, r.Target]));
  const livro = lerXml(a, 'xl/workbook.xml');
  // Planilhas do Excel antigo para Mac contam os dias a partir de 1904 (1462 dias depois).
  const base1904 = ['1', 'true'].includes(tags(livro, 'workbookPr')[0]?.date1904) ? 1462 : 0;
  const abas = tags(livro, 'sheet')
    .map((f) => ({ nome: desfazer(f.name || ''), caminho: `xl/${String(rels.get(f['r:id']) || '').replace(/^\/?xl\//, '').replace(/^\//, '')}` }));
  const saida = [];
  let cortado = false;
  const lidas = new Set(); // várias abas apontando para o mesmo XML não o relêem
  let total = 0;           // passou do limite de quem pediu a leitura, para de montar
  for (const aba of abas) {
    if (total > maxCaracteres) break;
    if (lidas.has(aba.caminho)) continue;
    lidas.add(aba.caminho);
    const xml = lerXml(a, aba.caminho);
    if (!xml) continue;
    const linhas = [];
    for (const r of elementos(xml, 'row')) {
      if (total > maxCaracteres) break;
      if (linhas.length >= maxLinhas) { cortado = true; linhas.push(`… (aba com mais de ${maxLinhas} linhas: o restante foi omitido)`); break; }
      const celulas = [];
      let proxima = 0;
      let tamanho = 0;
      for (const { attrs, corpo } of elementos(r.corpo, 'c')) {
        if (tamanho > MAX_CARACTERES) break;
        const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
        const i = ref ? colunaParaIndice(ref) : proxima;
        if (!(i < MAX_COLUNAS)) continue; // referência absurda criaria um vetor gigante
        proxima = i + 1;
        const t = attrs.match(/\bt="(\w+)"/)?.[1];
        const s = Number(attrs.match(/\bs="(\d+)"/)?.[1] ?? -1);
        const v = elementos(corpo, 'v').next().value?.corpo;
        let valor = '';
        if (t === 's') valor = compartilhadas[Number(v)] ?? '';
        else if (t === 'inlineStr') valor = limpar(desfazer(textosT(corpo)));
        else if (t === 'b') valor = v === '1' ? 'VERDADEIRO' : 'FALSO';
        else if (v !== undefined) valor = limpar(t !== 'str' && t !== 'e' && ehData[s] ? dataExcel(v, base1904) : desfazer(v));
        if (!valor) continue;
        celulas[i] = valor;
        tamanho += valor.length;
      }
      if (celulas.length) {
        const linha = Array.from(celulas, (x) => x ?? '').join('\t');
        linhas.push(linha);
        total += linha.length + 1;
      }
    }
    saida.push(`### Aba "${aba.nome}" (${linhas.length} linhas; colunas separadas por tabulação)\n${linhas.join('\n')}`);
  }
  if (total > maxCaracteres) cortado = true;
  if (!saida.length) throw invalido('A planilha não tem abas com dados legíveis.');
  return { texto: saida.join('\n\n'), detalhe: `${abas.length} aba(s)`, cortado };
}

// ---------------------------------------------------------------- Word (.docx)
// Só o texto que o Word mostra (<w:t> e o de fórmulas, <m:t>): o que foi excluído com controle de alterações
// (<w:delText>), o trecho movido (<w:moveFrom>) e os códigos de campo (<w:instrText>) ficam de fora. Sem isso,
// "de 1.000,00 para 2.500,00" chegava à IA como "1.000,002.500,00". Uma passada só pelo XML.
function textoDoWord(xml) {
  const partes = [];
  let i = 0;
  let emTexto = false;
  let fora = 0;   // dentro de um trecho excluído ou movido
  let celula = 0; // dentro de uma célula de tabela, parágrafo vira espaço (a célula fica numa linha só)
  while (i < xml.length) {
    const abre = xml.indexOf('<', i);
    if (abre < 0) break;
    if (emTexto && !fora) partes.push(xml.slice(i, abre));
    const fecha = xml.indexOf('>', abre + 1);
    if (fecha < 0) break;
    const tag = xml.slice(abre + 1, fecha);
    i = fecha + 1;
    const fim = tag.startsWith('/');
    const sozinha = tag.endsWith('/');
    const nome = tag.match(/^\/?([^\s/>]+)/)?.[1];
    if (nome === 'w:t' || nome === 'm:t') emTexto = !fim && !sozinha;
    else if ((nome === 'w:moveFrom' || nome === 'w:del') && !sozinha) fora += fim ? -1 : 1; // o excluído em fórmulas usa <m:t>
    else if (fora) continue;
    else if (tag === 'w:tab/') partes.push('\t');
    else if (tag === 'w:br/' || tag === 'w:cr/') partes.push('\n');
    else if (nome === 'w:tc') { if (fim) { celula -= 1; partes.push(' | '); } else if (!sozinha) celula += 1; }
    else if (nome === 'w:p' && fim) partes.push(celula > 0 ? ' ' : '\n');
    else if (nome === 'w:tr' && fim) partes.push('\n');
  }
  return partes.join('');
}

function documentoDocx(buf) {
  const a = zip(buf, (n) => n === 'word/document.xml', MAX_XML_WORD);
  const xml = lerXml(a, 'word/document.xml');
  if (!xml) throw invalido('O arquivo Word não tem conteúdo legível (use .docx; o formato antigo .doc não é aceito).');
  // Linha a linha: "[ \t]+\n" numa expressão só é quadrática num documento cheio de espaços.
  const textoFinal = desfazer(textoDoWord(xml)).split('\n').map((l) => l.replace(/ \| *$/, '').trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { texto: textoFinal, detalhe: `${textoFinal.split(/\s+/).filter(Boolean).length} palavras` };
}

// ---------------------------------------------------------------- PDF
// Página a página, parando no que vai ao modelo, no teto de páginas ou no prazo: um PDF pequeno pode ter milhares
// de páginas e segurar o processador por minutos.
async function documentoPdf(buf, { maxCaracteres }) {
  const { getDocumentProxy } = await import('unpdf');
  let pdf;
  try { pdf = await getDocumentProxy(new Uint8Array(buf)); } catch { throw invalido('Não foi possível abrir o PDF (corrompido ou protegido por senha).'); }
  const paginas = [];
  let tamanho = 0;
  let temTexto = false;
  const prazo = Date.now() + PRAZO_PDF_MS;
  try {
    for (let n = 1; n <= pdf.numPages && n <= MAX_PAGINAS_PDF && tamanho <= maxCaracteres && Date.now() < prazo; n++) {
      const pagina = await pdf.getPage(n);
      const t = (await pagina.getTextContent()).items.filter((x) => x.str != null).map((x) => x.str + (x.hasEOL ? '\n' : '')).join('');
      pagina.cleanup();
      temTexto ||= /\S/.test(t);
      paginas.push(`--- página ${n} ---\n${t.trim()}`);
      tamanho += t.length;
    }
  } catch { throw invalido('Não foi possível ler o PDF: ele parece corrompido.'); }
  const semTexto = !temTexto;
  const lidas = paginas.length;
  const parcial = lidas >= pdf.numPages ? '' : lidas === 1 ? 'só a primeira página foi lida' : `só as ${lidas} primeiras páginas foram lidas`;
  const textoFinal = `${paginas.join('\n\n').trim()}${parcial ? `\n… [${parcial}]` : ''}`;
  return { texto: semTexto ? '' : textoFinal, detalhe: `${pdf.numPages} página(s)${parcial ? `, ${parcial}` : ''}${semTexto ? ', sem texto (PDF digitalizado: a IA não lê imagens nesta versão)' : ''}`, cortado: !!parcial };
}

// ---------------------------------------------------------------- entrada
// Os limites de texto e de linhas existem para o chat (o que cabe na conversa com a IA). Quem lê o
// arquivo para outra coisa (cadastro em lote) passa limites maiores e confere `cortado`.
export async function extrairAnexo({ nome, base64 }, { maxCaracteres = MAX_CARACTERES, maxLinhas = MAX_LINHAS_ABA } = {}) {
  // "<" e ">" saem do nome: ele aparece no texto da conversa, ao lado da marca de arquivo anexado.
  const nomeLimpo = String(nome || 'arquivo').replace(/[\\/\0-\x1f<>]/g, '_').slice(0, 120);
  const ext = extensao(nomeLimpo);
  const tipo = TIPOS[ext];
  if (!tipo) {
    throw invalido(ext === 'xls' || ext === 'doc'
      ? `O formato antigo .${ext} não é aceito. Abra no ${ext === 'xls' ? 'Excel' : 'Word'} e salve como .${ext}x.`
      : 'Tipo de arquivo não aceito. Envie Excel (.xlsx), CSV, PDF, Word (.docx), XML ou texto.');
  }
  const buf = Buffer.from(String(base64 || ''), 'base64');
  if (!buf.length) throw invalido(`O arquivo ${nomeLimpo} está vazio.`);
  if (buf.length > LIMITE_BYTES) throw invalido(`O arquivo ${nomeLimpo} passa de 3 MB.`);
  let r;
  if (ext === 'xlsx' || ext === 'xlsm') r = planilhaXlsx(buf, { maxCaracteres, maxLinhas });
  else if (ext === 'docx') r = documentoDocx(buf);
  else if (ext === 'pdf') r = await documentoPdf(buf, { maxCaracteres });
  else { const t = texto(buf); r = { texto: t, detalhe: `${t.split('\n').length} linha(s)` }; }
  let conteudo = r.texto || '';
  const longo = conteudo.length > maxCaracteres;
  if (longo) conteudo = `${conteudo.slice(0, maxCaracteres)}\n… [arquivo cortado: só os primeiros ${maxCaracteres.toLocaleString('pt-BR')} caracteres foram lidos]`;
  return { nome: nomeLimpo, tipo, bytes: buf.length, caracteres: conteudo.length, detalhe: r.detalhe + (longo ? ', cortado' : ''), texto: conteudo, cortado: longo || !!r.cortado };
}

export async function lerAnexos(lista) {
  if (lista === undefined || lista === null) return [];
  if (!Array.isArray(lista)) throw invalido('Anexos em formato inválido.');
  if (lista.length > MAX_ARQUIVOS) throw invalido(`Envie até ${MAX_ARQUIVOS} arquivos por mensagem.`);
  const total = lista.reduce((s, a) => s + Math.floor(String(a?.base64 || '').length * 3 / 4), 0);
  if (total > LIMITE_TOTAL_BYTES) throw invalido('Os arquivos desta mensagem passam de 3 MB no total. Envie em mensagens separadas.');
  const r = [];
  for (const a of lista) r.push(await extrairAnexo(a || {}));
  return r;
}

// Como o anexo aparece para o modelo: delimitado e marcado como dado. O conteúdo (arquivo de terceiro) não pode
// fechar a marca e escrever fora dela como se fosse a pessoa: a "<" da marca vira "‹".
const semMarca = (s) => String(s).replace(/<(?=[\s/]*arquivo_anexado)/gi, '‹');
export const anexoParaModelo = (a) => `\n\n<arquivo_anexado nome="${a.nome.replace(/"/g, "'").replace(/[<>]/g, '_')}" tipo="${a.tipo}" detalhe="${a.detalhe}">\n${semMarca(a.texto || '(nenhum texto encontrado no arquivo)')}\n</arquivo_anexado>`;
