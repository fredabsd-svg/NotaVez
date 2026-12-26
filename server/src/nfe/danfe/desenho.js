// Primitivas de desenho do DANFE. Medidas em milímetros; fontes em pontos.
export const MM = 72 / 25.4;
export const NORMAL = 'Helvetica';
export const NEGRITO = 'Helvetica-Bold';

// Helvetica padrão do PDF só tem WinAnsi: o resto (emoji, outros alfabetos) vira "?".
const FORA_WINANSI = /[^\n\x20-\x7e\xa0-\xffŒœŠšŸŽžƒˆ˜–—‘’‚“”„†‡•…‰‹›€™]/gu;
export const limpar = (s) => String(s ?? '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
  .replace(/[\u200b-\u200f\ufe00-\ufe0f]/g, '').replace(FORA_WINANSI, '?');

export class Tela {
  constructor(doc) { this.doc = doc; this.cache = new Map(); }

  // Soma das larguras por caractere (em cache): rápido mesmo com texto enorme.
  largura(s, tam, fonte = NORMAL) {
    let total = 0;
    for (const ch of s) {
      const k = fonte + ch;
      let w = this.cache.get(k);
      if (w === undefined) { w = this.doc.font(fonte).fontSize(100).widthOfString(ch) / 100; this.cache.set(k, w); }
      total += w * tam;
    }
    return total / MM;
  }

  // Quebra em linhas que cabem em `w` mm; palavra maior que a linha é partida. Nada se perde.
  quebrar(texto, w, tam, fonte = NORMAL) {
    const saida = [];
    const espaco = this.largura(' ', tam, fonte);
    for (const paragrafo of limpar(texto).split('\n')) {
      let linha = '';
      let usado = 0;
      for (const palavra of paragrafo.split(' ').filter(Boolean)) {
        const lp = this.largura(palavra, tam, fonte);
        if (linha && usado + espaco + lp <= w) { linha += ` ${palavra}`; usado += espaco + lp; continue; }
        if (linha) saida.push(linha);
        linha = ''; usado = 0;
        if (lp <= w) { linha = palavra; usado = lp; continue; }
        for (const ch of palavra) {
          const lc = this.largura(ch, tam, fonte);
          if (linha && usado + lc > w) { saida.push(linha); linha = ''; usado = 0; }
          linha += ch; usado += lc;
        }
      }
      if (linha) saida.push(linha);
    }
    return saida;
  }

  // Ajusta um valor à caixa: diminui a letra até 6 pt, depois usa mais linhas. `cortado` avisa
  // que sobrou texto, para ele ir inteiro às informações complementares.
  ajustar(valor, w, maxLinhas, tam = 8, fonte = NORMAL) {
    const s = limpar(valor).replace(/\n/g, ' ');
    for (let t = tam; t >= 6; t -= 0.5) {
      if (this.largura(s, t, fonte) <= w) return { linhas: s ? [s] : [], tam: t, fonte, cortado: false };
    }
    const linhas = this.quebrar(s, w, 6, fonte);
    if (linhas.length <= maxLinhas) return { linhas, tam: 6, fonte, cortado: false };
    const ficam = linhas.slice(0, maxLinhas);
    let ultima = ficam[maxLinhas - 1];
    while (ultima && this.largura(`${ultima}...`, 6, fonte) > w) ultima = ultima.slice(0, -1);
    ficam[maxLinhas - 1] = `${ultima}...`;
    return { linhas: ficam, tam: 6, fonte, cortado: true };
  }

  // Uma linha já medida, na posição (x, y) com largura w.
  linha(s, x, y, w, { tam = 6, fonte = NORMAL, alinhar = 'left' } = {}) {
    if (!s) return;
    let xx = x;
    if (alinhar !== 'left') {
      const sobra = w - this.doc.font(fonte).fontSize(tam).widthOfString(s) / MM;
      xx += alinhar === 'right' ? sobra : sobra / 2;
    }
    this.doc.font(fonte).fontSize(tam).fillColor('#000000').text(s, xx * MM, y * MM, { lineBreak: false });
  }

  caixa(x, y, w, h) {
    this.doc.lineWidth(0.5).strokeColor('#000000').rect(x * MM, y * MM, w * MM, h * MM).stroke();
  }

  traco(x1, y1, x2, y2, { tracejado = false, espessura = 0.5, cor = '#000000' } = {}) {
    this.doc.save().lineWidth(espessura).strokeColor(cor);
    if (tracejado) this.doc.dash(2, { space: 2 });
    this.doc.moveTo(x1 * MM, y1 * MM).lineTo(x2 * MM, y2 * MM).stroke().restore();
  }
}
