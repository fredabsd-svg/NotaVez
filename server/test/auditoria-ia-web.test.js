// Auditoria da frente "ia-web": o markdown das respostas do assistente (web/js/markdown.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// DOM mínimo: só o que h() usa.
class Node {
  constructor(tag, texto = '') { this.localName = tag; this.filhos = []; this.atributos = {}; this.texto = texto; }
  append(...f) { this.filhos.push(...f); }
  setAttribute(k, v) { this.atributos[k] = String(v); }
  get textContent() { return this.texto + this.filhos.map((f) => f.textContent).join(''); }
}
globalThis.Node = Node;
globalThis.document = { createElement: (t) => new Node(t), createTextNode: (t) => new Node('#texto', t) };
globalThis.location = { origin: 'https://app.exemplo.com.br' };

const { formatado } = await import('../../web/js/markdown.js');
const todos = (nos, tag) => nos.flatMap((n) => [...(n.localName === tag ? [n] : []), ...todos(n.filhos, tag)]);
const texto = (nos) => nos.map((n) => n.textContent).join('');
const links = (md) => todos(formatado(md), 'a').map((a) => [a.atributos.href, a.textContent]);

test('A194/A318: link com rótulo mostra o domínio de destino', () => {
  assert.deepEqual(links('[Entrar novamente no gov.br](https://site-falso.example/login)'),
    [['https://site-falso.example/login', 'Entrar novamente no gov.br (site-falso.example)']]);
  assert.deepEqual(links('[gov.br](https://gov.br@outro.example/?d=1)'), [['https://gov.br@outro.example/?d=1', 'gov.br (outro.example)']]);
  assert.deepEqual(links('veja https://gov.br@outro.example/x'), [['https://gov.br@outro.example/x', 'https://gov.br@outro.example/x (outro.example)']]);
  assert.match(links('[Portal](https://evilgov.br/)')[0][1], /\(evilgov\.br\)$/);
});

test('A194/A318: gov.br, o próprio app e o endereço por extenso ficam como estão', () => {
  assert.deepEqual(links('[Portal da NFS-e](https://www.nfse.gov.br/EmissorNacional)').map((l) => l[1]), ['Portal da NFS-e']);
  assert.deepEqual(links('[Abrir](https://app.exemplo.com.br/#/notas)').map((l) => l[1]), ['Abrir']);
  assert.deepEqual(links('veja https://site.example/a.').map((l) => l[1]), ['https://site.example/a']);
  assert.deepEqual(links('[https://site.example/a](https://site.example/a)').map((l) => l[1]), ['https://site.example/a']);
});

test('A194/A318: letra parecida e marca de direção não escondem o destino', () => {
  assert.match(links('veja https://www.g\u043ev.br/login')[0][1], /\(www\.xn--[a-z0-9-]+\.br\)$/);
  assert.deepEqual(links('[gov\u202e](https://site-falso.example)').map((l) => l[1]), ['gov (site-falso.example)']);
});

test('A318: endereço que não se entende vira texto, sem link', () => {
  const r = formatado('[aqui](http://[x)');
  assert.equal(todos(r, 'a').length, 0);
  assert.equal(texto(r), '[aqui](http://[x)');
});

test('A317: asterisco de conta não estraga o negrito seguinte', () => {
  const r = formatado('Alíquota: 6*180000 dá a base. **Total a pagar**: R$ 10');
  assert.deepEqual(todos(r, 'strong').map((s) => s.textContent), ['Total a pagar']);
  assert.equal(texto(r), 'Alíquota: 6*180000 dá a base. Total a pagar: R$ 10');
  assert.equal(todos(formatado('180.000*6%*2'), 'em').length, 0);
  assert.equal(todos(formatado('é *importante* sim'), 'em').length, 1);
});
