// Markdown mínimo e seguro (sem innerHTML), para as respostas do assistente: parágrafos, títulos, listas (com um nível
// de recuo), tabelas, **negrito**, *itálico*, `código`, blocos de código, citações, linhas e links http(s).
import { h } from './ui.js';

const TRECHO = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s)<>]+|\*[^*\s][^*\n]*\*)/g;
const link = (url, texto) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, texto);

// O texto da resposta pode vir de um anexo ou de uma nota de terceiro: um link "gov.br" não pode esconder outro site.
// Fora do próprio app e do gov.br, o domínio de destino aparece junto do rótulo. Endereço que não se entende fica como texto.
function linkVisivel(url, rotulo, original) {
  let u;
  try { u = new URL(url); } catch { return original; }
  const oficial = u.hostname === 'gov.br' || u.hostname.endsWith('.gov.br') || u.origin === globalThis.location?.origin;
  // "https://gov.br@outro.site" parece gov.br mesmo escrito por inteiro: aí o domínio aparece sempre.
  const disfarcado = !!(u.username || u.password);
  // Letra parecida ("gоv.br" com "о" russo) vira "xn--" no endereço de verdade, mesmo quando o link aparece por extenso.
  const parecido = /(^|\.)xn--/.test(u.hostname) && !rotulo.includes(u.hostname);
  const mostrar = disfarcado || (!oficial && (parecido || (rotulo !== url && rotulo !== u.hostname)));
  // Marcas invisíveis de direção escreveriam ao contrário o domínio acrescentado depois do rótulo.
  const limpo = rotulo.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  return link(url, mostrar ? `${limpo} (${u.hostname})` : limpo);
}
export function trecho(texto) {
  const partes = [];
  let i = 0;
  // Cópia da expressão: trecho() chama a si mesmo, e a posição da busca não pode ser compartilhada.
  const busca = new RegExp(TRECHO);
  let m;
  while ((m = busca.exec(String(texto)))) {
    // "180.000*6%*2" é conta, não itálico. (Sem lookbehind: o Safari antigo recusaria o arquivo inteiro.)
    // Recusado, a busca volta ao caractere seguinte: o asterisco da conta não engole o "**negrito**" que vem depois.
    if (/^\*[^*]/.test(m[0]) && /[\p{L}\p{N}*]/u.test(`${texto[m.index - 1] || ''}${texto[m.index + m[0].length] || ''}`)) { busca.lastIndex = m.index + 1; continue; }
    if (m.index > i) partes.push(texto.slice(i, m.index));
    let t = m[0]; let sobra = '';
    if (t.startsWith('**')) partes.push(h('strong', {}, trecho(t.slice(2, -2))));
    else if (t.startsWith('`')) partes.push(h('code', {}, t.slice(1, -1)));
    else if (t.startsWith('[')) { const [, nome, url] = /^\[([^\]]+)\]\((.+)\)$/.exec(t); partes.push(linkVisivel(url, nome, t)); }
    else if (t.startsWith('*')) partes.push(h('em', {}, t.slice(1, -1)));
    else { sobra = /[.,;:!?]+$/.exec(t)?.[0] || ''; t = t.slice(0, t.length - sobra.length); partes.push(linkVisivel(t, t, t), sobra); }
    i = m.index + m[0].length;
  }
  if (i < texto.length) partes.push(texto.slice(i));
  return partes;
}

// Tabela (| a | b |): rola na horizontal no celular; coluna só de números e valores alinha à direita.
const NUMERO = /^(R\$\s*)?-?[\d.]+(,\d+)?\s*%?$|^—?$/;
function tabela(linhas) {
  const celulas = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const [cab, ...resto] = linhas.map(celulas).filter((l) => !separadora(l));
  const numerica = (cab || []).map((_, i) => resto.length > 0 && resto.every((l) => NUMERO.test((l[i] || '').replaceAll('**', ''))) && resto.some((l) => l[i]));
  const classe = (c, i) => [String(c).length <= 28 ? 'curta' : '', numerica[i] ? 'numero' : ''].filter(Boolean).join(' ') || null;
  return h('div', { class: 'ia-tabela', tabindex: '0', role: 'group', 'aria-label': 'Tabela' }, h('table', {},
    h('thead', {}, h('tr', {}, (cab || []).map((c, i) => h('th', { scope: 'col', class: numerica[i] ? 'numero' : null }, trecho(c))))),
    h('tbody', {}, resto.map((l) => h('tr', {}, l.map((c, i) => h('td', { class: classe(c, i) }, trecho(c))))))));
}

// Linha "|---|:-:|" (célula por célula: uma expressão só para a linha inteira travava a tela em tabelas comuns).
const separadora = (celulas) => celulas.length > 0 && celulas.every((c) => /^:?-+:?$/.test(c));

export function formatado(texto) {
  const blocos = [];
  const linhas = String(texto || '').split('\n');
  let lista = null; let paragrafo = null;
  const fechar = () => { lista = null; paragrafo = null; };
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (/^\s*```/.test(linha)) {
      const codigo = [];
      while (++i < linhas.length && !/^\s*```/.test(linhas[i])) codigo.push(linhas[i]);
      fechar(); blocos.push(h('pre', { tabindex: '0' }, h('code', {}, codigo.join('\n')))); continue;
    }
    if (/^\s*\|.*\|\s*$/.test(linha)) {
      const grupo = [];
      while (i < linhas.length && /^\s*\|.*\|?\s*$/.test(linhas[i])) grupo.push(linhas[i++]);
      i--;
      fechar(); blocos.push(tabela(grupo)); continue;
    }
    if (!linha.trim()) { paragrafo = null; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(linha)) { fechar(); blocos.push(h('hr')); continue; }
    const titulo = linha.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (titulo) { fechar(); blocos.push(h('p', { class: 'ia-titulo-bloco' }, h('strong', {}, trecho(titulo[1].replaceAll('**', ''))))); continue; }
    const item = linha.match(/^(\s*)([-*•]|\d+[.)])\s+(.*)$/);
    if (item) {
      const tipo = /\d/.test(item[2]) ? 'ol' : 'ul';
      const nova = () => h(tipo, tipo === 'ol' && parseInt(item[2], 10) > 1 ? { start: String(parseInt(item[2], 10)) } : {});
      const li = h('li', {}, trecho(item[3]));
      if (lista && item[1].length > lista.recuo + 1 && lista.el.lastElementChild) {
        const pai = lista.el.lastElementChild;
        if (pai.lastElementChild?.localName !== tipo) pai.append(nova());
        pai.lastElementChild.append(li);
      } else {
        if (!lista || lista.el.localName !== tipo) { lista = { el: nova(), recuo: item[1].length }; blocos.push(lista.el); }
        lista.el.append(li);
      }
      paragrafo = null; continue;
    }
    const citacao = linha.match(/^\s*>\s?(.*)$/);
    if (citacao) { fechar(); const ant = blocos.at(-1); const p = h('p', {}, trecho(citacao[1])); if (ant?.localName === 'blockquote') ant.append(p); else blocos.push(h('blockquote', {}, p)); continue; }
    // Linha recuada logo abaixo de um item continua o item.
    if (lista && /^\s{2,}/.test(linha) && lista.el.lastElementChild) { lista.el.lastElementChild.append(h('br'), ...trecho(linha.trim())); continue; }
    if (paragrafo) paragrafo.append(h('br'), ...trecho(linha)); else { fechar(); paragrafo = h('p', {}, trecho(linha)); blocos.push(paragrafo); }
  }
  return blocos;
}
