// Abrir em outra aba (web/js/ui.js): com window.open normal, ausente, devolvendo null ou janela falsa, e lançando erro.
// A regra: ou a aba abre, ou a pessoa recebe o arquivo ou um aviso. No navegador de verdade, quem confere é o smoke-web.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

let cliques; let avisos; let ativo;
class No {
  constructor(tag) { this.tag = tag; this.filhos = []; this.attrs = {}; this.classList = { add() {}, remove() {} }; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener() {}
  append(...f) { this.filhos.push(...f); if (this.id === 'aviso') avisos.push(this.filhos.at(-1)); }
  remove() {}
  querySelector() { return null; }
  click() { cliques.push({ ...this.attrs }); }
  get texto() { return this.filhos.map((f) => (typeof f === 'string' ? f : f.texto)).join(''); }
  get links() { return [...(this.tag === 'a' ? [this] : []), ...this.filhos.flatMap((f) => (f instanceof No ? f.links : []))]; }
}
const caixa = Object.assign(new No('div'), { id: 'aviso' });
globalThis.Node = No;
globalThis.window = {};
globalThis.document = { body: new No('body'), documentElement: { dataset: {} }, createElement: (t) => new No(t), createTextNode: (t) => t, getElementById: () => caixa, querySelector: () => null };
Object.defineProperty(globalThis, 'navigator', { value: { get userActivation() { return { isActive: ativo }; } }, configurable: true });
URL.createObjectURL = () => 'blob:app/1'; URL.revokeObjectURL = () => {};
const { abrirAba, abrirArquivoEmAba } = await import('../../web/js/ui.js');

const pdf = async () => new File(['%PDF-'], 'DANFSe-1.pdf', { type: 'application/pdf' });
const recusa = async () => { throw new Error('O PDF ainda não pode ser gerado.'); };
function janela() { const j = { location: { href: '' }, opener: 'app', fechada: false, close() { j.fechada = true; } }; j.window = j; return j; }
const soSetter = () => { delete window.open; Object.defineProperty(window, 'open', { set() {}, configurable: true }); };
beforeEach(() => { cliques = []; avisos = []; ativo = true; delete window.open; });

test('window.open normal: a aba abre no toque, antes de o arquivo chegar, e nada mais acontece', async () => {
  const j = janela(); const pedidos = [];
  window.open = (...a) => { pedidos.push(a); return j; };
  const espera = abrirArquivoEmAba(pdf);
  assert.deepEqual(pedidos, [['', '_blank']]);
  await espera;
  assert.deepEqual([j.location.href, j.opener, j.fechada, cliques.length, avisos.length], ['blob:app/1', null, false, 0, 0]);
  abrirAba('https://wa.me/', 'Abrir o WhatsApp');
  assert.deepEqual([pedidos.at(-1), cliques.length, avisos.length], [['https://wa.me/', '_blank'], 0, 0]);
});

test('o servidor recusa: a aba vazia fecha e o motivo volta para a tela, com ou sem window.open', async () => {
  const j = janela(); window.open = () => j;
  await assert.rejects(abrirArquivoEmAba(recusa), /ainda não pode/);
  assert.equal(j.fechada, true);
  for (const modo of [soSetter, () => { delete window.open; window.open = () => null; }, () => { window.open = () => { throw new Error('x'); }; }]) {
    modo();
    await assert.rejects(abrirArquivoEmAba(recusa), /ainda não pode/);
  }
  assert.equal(cliques.length, 0);
});

for (const [nome, modo] of [['ausente', () => {}], ['só com setter (extensão)', soSetter], ['lança erro', () => { window.open = () => { throw new Error('bloqueado'); }; }]]) {
  test(`window.open ${nome}: abre por um link comum e avisa; passado o tempo do toque, baixa o arquivo ou mostra o link`, async () => {
    modo();
    await abrirArquivoEmAba(pdf); abrirAba('https://wa.me/', 'Abrir o WhatsApp');
    assert.deepEqual(cliques, [{ href: 'blob:app/1', target: '_blank', rel: 'noopener' }, { href: 'https://wa.me/', target: '_blank', rel: 'noopener' }]);
    assert.equal(avisos.length, 2);
    cliques = []; avisos = []; ativo = false;
    await abrirArquivoEmAba(pdf); abrirAba('https://wa.me/', 'Abrir o WhatsApp');
    assert.deepEqual(cliques, [{ href: 'blob:app/1', download: 'DANFSe-1.pdf' }]);
    assert.match(avisos[0].texto, /O arquivo foi baixado/);
    assert.deepEqual(avisos[1].links.map((a) => a.attrs.href), ['https://wa.me/']);
  });
}

for (const [nome, volta] of [['null (pop-up bloqueado)', null], ['uma janela falsa (bloqueador)', { close() {} }]]) {
  test(`window.open devolve ${nome}: o arquivo é baixado com aviso, e o WhatsApp vira um link para tocar`, async () => {
    window.open = () => volta;
    await abrirArquivoEmAba(pdf); abrirAba('https://wa.me/', 'Abrir o WhatsApp');
    assert.deepEqual(cliques, [{ href: 'blob:app/1', download: 'DANFSe-1.pdf' }]);
    assert.match(avisos[0].texto, /não deixou abrir outra aba. O arquivo foi baixado/);
    assert.deepEqual(avisos[1].links.map((a) => [a.texto, a.attrs.href, a.attrs.target, a.attrs.rel]), [['Abrir o WhatsApp', 'https://wa.me/', '_blank', 'noopener']]);
  });
}

test('nenhuma tela chama window.open direto: só a função única, em ui.js', () => {
  const raiz = new URL('../../web/js/', import.meta.url);
  const chamam = readdirSync(raiz, { recursive: true }).filter((f) => f.endsWith('.js') && /window\??\.open(\?\.)?\(/.test(readFileSync(new URL(f, raiz), 'utf8')));
  assert.deepEqual(chamam, ['ui.js']);
});
