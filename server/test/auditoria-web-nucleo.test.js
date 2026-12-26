// Núcleo do app no navegador (store.js, rascunho.js, api.js): duas abas, resposta perdida, rascunho emitido em outro
// aparelho, senha errada na exclusão, empresa excluída e aparelho que não consegue guardar. Sem servidor real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB, IDBObjectStore } from 'fake-indexeddb';

const A = { usuarioId: 'usuario-a', prestadorId: 'prestador-a' };
globalThis.indexedDB = indexedDB;
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
globalThis.CustomEvent = class extends Event { constructor(nome, opts) { super(nome); this.detail = opts?.detail; } };
globalThis.window = new EventTarget();
const elemento = { classList: { add() {}, remove() {} }, textContent: '', replaceChildren() {}, append() {}, remove() {} };
globalThis.document = { getElementById: () => elemento, createElement: () => ({ ...elemento, setAttribute() {}, addEventListener() {} }), createTextNode: (t) => t };
globalThis.requestAnimationFrame = () => {};
globalThis.Node = class {};
const store = await import('../../web/js/store.js');
const abaB = await import('../../web/js/store.js?aba=b');
const rascunho = await import('../../web/js/rascunho.js');
const { api } = await import('../../web/js/api.js');

let sessao = A;
let remotas = new Map(); // id -> nota na "conta"
let perderResposta = false;
let puts = [];
const eventos = [];
for (const nome of ['notavez:sessao-expirada', 'notavez:empresa-indisponivel']) window.addEventListener(nome, () => eventos.push(nome));
globalThis.fetch = async (url, opts) => {
  const corpo = opts.body ? JSON.parse(opts.body) : null;
  const caminho = url.split('?')[0];
  if (caminho === '/api/conta' && opts.method === 'GET') return Response.json(sessao);
  if (caminho === '/api/conta' && opts.method === 'DELETE') return Response.json({ erro: 'Senha incorreta. A conta não foi excluída.' }, { status: 401 });
  if (caminho === '/api/municipios-falsos') return Response.json({});
  if (caminho === '/api/tabelas/completas/municipios') {
    return Response.json({ versao: '1', municipios: [{ ibge: '1', nome: 'Ji-Paraná', uf: 'RO' }, { ibge: '2', nome: "Santa Bárbara d'Oeste", uf: 'SP' }, { ibge: '3', nome: 'Embu-Guaçu', uf: 'SP' },
      { ibge: '2923407', nome: 'Palmas de Monte Alto', uf: 'BA' }, { ibge: '4117602', nome: 'Palmas', uf: 'PR' }, { ibge: '1721000', nome: 'Palmas', uf: 'TO' }] });
  }
  if (caminho === '/api/tabelas/versoes') return Response.json({ tabelas: { anexoA: '1' } });
  const id = caminho.split('/')[3];
  const nota = remotas.get(id);
  if (opts.method === 'GET') return nota ? Response.json({ nota }) : Response.json({ erro: 'Nota não encontrado.' }, { status: 404 });
  if (opts.method === 'PUT') {
    puts.push(corpo);
    if (!['rascunho', 'rejeitada'].includes(nota.situacao) || corpo.versao !== nota.versao) return Response.json({ erro: 'alterado em outro aparelho' }, { status: 409 });
    // Como o servidor: completa o tomador do cliente e apara a descrição.
    const salvo = { ...corpo.rascunho, descricao: String(corpo.rascunho.descricao || '').trim(), tomador: corpo.rascunho.clienteId ? { nome: 'Do cadastro' } : null };
    remotas.set(id, { id, situacao: 'rascunho', versao: nota.versao + 1, rascunho: salvo });
    if (perderResposta) { perderResposta = false; throw new TypeError('caiu a rede'); }
    return Response.json({ nota: remotas.get(id) });
  }
  throw new Error(`pedido inesperado ${opts.method} ${url}`);
};
const naConta = (id, r, versao = 1, situacao = 'rascunho') => remotas.set(id, { id, situacao, versao, rascunho: r });
const base = { valor: '100.00', descricao: 'Serviço', clienteId: 'c1', competencia: '2026-12-01' };

await store.definirConta(A);

test('A070: a aba com a tela antiga não regrava por cima do que a outra mudou', async () => {
  naConta('duas-abas', base);
  await abaB.definirConta(A);
  const telaA = await rascunho.carregar('duas-abas');
  await abaB.salvarLocal('duas-abas', { ...base, valor: '5000.00' }, { noServidor: true, versao: 1 });
  await abaB.sincronizar('duas-abas');
  await assert.rejects(rascunho.salvar('duas-abas', { ...telaA.rascunho, descricao: 'Outra' }, {}), { status: 409 });
  await assert.rejects(rascunho.salvarAgora('duas-abas'), { status: 409 }); // "Revisar nota" também para
  assert.equal(remotas.get('duas-abas').rascunho.valor, '5000.00');
  assert.equal((await store.rascunhoLocal('duas-abas')).rascunho.valor, '5000.00');
  // Reaberta a tela, "Revisar nota" sem digitar nada volta a passar, e volta a salvar.
  const nova = await rascunho.carregar('duas-abas');
  await rascunho.salvarAgora('duas-abas');
  await rascunho.salvar('duas-abas', { ...nova.rascunho, descricao: 'Agora sim' }, {});
  await rascunho.salvarAgora('duas-abas');
  assert.equal(remotas.get('duas-abas').rascunho.descricao, 'Agora sim');
  assert.equal(remotas.get('duas-abas').rascunho.valor, '5000.00');
});

test('A070: só abrir o mesmo rascunho na outra aba, ou digitar em sequência, não acusa nada', async () => {
  naConta('so-abriu', base);
  const tela = await rascunho.carregar('so-abriu');
  const antes = (await store.rascunhoLocal('so-abriu')).revisaoLocal;
  await rascunho.carregar('so-abriu'); // mesma versão da conta: a revisão local não muda
  assert.equal((await store.rascunhoLocal('so-abriu')).revisaoLocal, antes);
  await Promise.all(['a', 'ab', 'abc'].map((descricao) => rascunho.salvar('so-abriu', { ...tela.rascunho, descricao }, {})));
  await rascunho.salvarAgora('so-abriu');
  assert.equal(remotas.get('so-abriu').rascunho.descricao, 'abc');
});

test('A196: PUT gravado com a resposta perdida não vira "alterado em outro aparelho"', async () => {
  naConta('perdido', base);
  await store.salvarLocal('perdido', { ...base, valor: '200.00', descricao: 'Fim com espaço ' }, { noServidor: true, versao: 1 });
  perderResposta = true;
  assert.equal(await store.sincronizar('perdido'), null);
  await store.salvarLocal('perdido', { ...base, valor: '300.00' });
  await store.sincronizar('perdido');
  const reg = await store.rascunhoLocal('perdido');
  assert.equal(reg.conflito, undefined);
  assert.equal(reg.sincronizado, true);
  assert.equal(remotas.get('perdido').rascunho.valor, '300.00');
});

test('A196: o que foi digitado durante a conferência da sessão também é reconhecido como envio nosso', async () => {
  naConta('durante', base);
  await store.salvarLocal('durante', { ...base, valor: '200.00' }, { noServidor: true, versao: 1 });
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (url.startsWith('/api/conta')) { globalThis.fetch = original; await store.salvarLocal('durante', { ...base, valor: '250.00' }); }
    return original(url, opts);
  };
  perderResposta = true;
  assert.equal(await store.sincronizar('durante'), null);
  assert.equal(remotas.get('durante').rascunho.valor, '250.00');
  await store.salvarLocal('durante', { ...base, valor: '260.00' });
  await store.sincronizar('durante');
  const reg = await store.rascunhoLocal('durante');
  assert.equal(reg.conflito, undefined);
  assert.equal(reg.sincronizado, true);
});

test('A196: alteração de verdade em outro aparelho continua sendo conflito', async () => {
  naConta('outro-aparelho', base);
  await store.salvarLocal('outro-aparelho', { ...base, valor: '200.00' }, { noServidor: true, versao: 1 });
  perderResposta = true;
  await store.sincronizar('outro-aparelho');
  naConta('outro-aparelho', { ...base, valor: '999.00' }, 2);
  await assert.rejects(store.sincronizar('outro-aparelho'), { status: 409 });
  assert.ok((await store.rascunhoLocal('outro-aparelho')).conflito);
  assert.equal(remotas.get('outro-aparelho').rascunho.valor, '999.00');
});

test('A198: 409 num registro que outra aba já sincronizou não marca conflito', async () => {
  naConta('duas-sincronias', base);
  await store.salvarLocal('duas-sincronias', { ...base, valor: '300.00' }, { noServidor: true, versao: 1 });
  await abaB.definirConta(A);
  await Promise.all([store.sincronizar('duas-sincronias'), abaB.sincronizar('duas-sincronias')]);
  const reg = await store.rascunhoLocal('duas-sincronias');
  assert.equal(reg.conflito, undefined);
  assert.equal(reg.sincronizado, true);
});

test('A071: rascunho emitido em outro aparelho pode ter a cópia local apagada; envio incerto, não', async () => {
  for (const [id, situacao] of [['emitida', 'emitida'], ['incerta', 'pendente']]) {
    naConta(id, base, 1);
    await store.salvarLocal(id, { ...base, valor: '7.00' }, { noServidor: true, versao: 1 });
    naConta(id, base, 2, situacao);
    await assert.rejects(store.sincronizar(id), { status: 409 });
    await assert.rejects(store.resolverConflito(id, true), { status: 409 });
  }
  assert.equal((await store.resolverConflito('emitida', false)).situacao, 'emitida');
  assert.equal(await store.rascunhoLocal('emitida'), undefined);
  await assert.rejects(store.resolverConflito('incerta', false), { status: 409 });
  assert.equal((await store.rascunhoLocal('incerta')).rascunho.valor, '7.00');
});

test('A188: senha errada ao excluir a conta mostra o motivo e não encerra a sessão', async () => {
  eventos.length = 0;
  await assert.rejects(api('DELETE', '/api/conta', { senha: 'x' }), { status: 401, message: 'Senha incorreta. A conta não foi excluída.' });
  assert.deepEqual(eventos, []);
});

test('A319: empresa excluída em outra tela não é tratada como troca de conta', async () => {
  eventos.length = 0;
  await store.salvarLocal('sem-empresa', base);
  sessao = { ...A, prestadorId: null };
  await assert.rejects(store.sincronizar('sem-empresa'), (e) => e.dados.codigo === 'EMPRESA_INDISPONIVEL');
  assert.deepEqual(eventos, ['notavez:empresa-indisponivel']);
  assert.equal((await store.rascunhoLocal('sem-empresa')).conflito, undefined);
  sessao = A;
});

test('A199: cidade com hífen ou apóstrofo é achada pelo nome inteiro, com ou sem a UF', async () => {
  const nomes = async (q) => (await store.buscarMunicipio(q)).map((m) => m.nome);
  for (const q of ['Ji-Paraná', 'ji parana', 'Ji-Paraná - RO', 'ji-pa', 'ji, ro']) assert.deepEqual(await nomes(q), ['Ji-Paraná'], q);
  assert.deepEqual(await nomes('Santa Bárbara d’Oeste'), ["Santa Bárbara d'Oeste"]);
  assert.deepEqual(await nomes('embu-guacu/sp'), ['Embu-Guaçu']);
  assert.deepEqual(await nomes('embu-guacu/ro'), []);
});

test('cidade: o nome exato vem primeiro e, entre iguais, a do estado da empresa', async () => {
  const lista = async (q) => (await store.buscarMunicipio(q)).map((m) => `${m.nome}/${m.uf}`);
  await store.definirConta({ ...A, empresaMunicipioIbge: '1721000' });
  assert.deepEqual(await lista('palmas'), ['Palmas/TO', 'Palmas/PR', 'Palmas de Monte Alto/BA']);
  await store.definirConta({ ...A, empresaMunicipioIbge: '4106902' });
  assert.deepEqual(await lista('palmas'), ['Palmas/PR', 'Palmas/TO', 'Palmas de Monte Alto/BA']);
  await store.definirConta(A);
});

test('A195: quando não há mais nada a enviar, a tela diz "conta", não "sem internet"', async (t) => {
  naConta('em-dia', base);
  const tela = await rascunho.carregar('em-dia');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const estados = [];
  await rascunho.salvar('em-dia', { ...tela.rascunho, descricao: 'x' }, {}, (onde) => estados.push(onde));
  await store.sincronizar('em-dia'); // outro caminho já levou o texto
  t.mock.timers.tick(700);
  t.mock.timers.reset();
  for (let i = 0; i < 50 && !estados.length; i++) await new Promise((ok) => { setTimeout(ok, 10); });
  assert.deepEqual(estados, ['conta']);
});

test('A190: ao sair, listas e rascunhos já enviados saem do aparelho; o que não subiu fica', async () => {
  await store.kvGravar('clientes', { clientes: ['Fulano'] });
  await store.salvarLocal('ja-na-conta', base, { sincronizado: true, noServidor: true, versao: 1 });
  await store.salvarLocal('so-aqui', base);
  await store.apagarCopiasDaConta(A.usuarioId);
  assert.equal(await store.kvLer('clientes'), undefined);
  assert.equal(await store.rascunhoLocal('ja-na-conta'), undefined);
  assert.ok(await store.rascunhoLocal('so-aqui'));
});

test('A191: aparelho que não grava não derruba o app, e nada aparece como salvo sem estar', async (t) => {
  t.mock.method(IDBObjectStore.prototype, 'put', () => { throw new DOMException('cheio', 'QuotaExceededError'); });
  assert.deepEqual(await store.definirConta(A), A);
  await store.kvGravar('clientes', { clientes: [] });
  assert.deepEqual(await store.comCache('clientes', async () => ({ ok: 1 })), { ok: 1 });
  // Com internet: fica na memória só até subir para a conta.
  naConta('cheio', base);
  const tela = await rascunho.carregar('cheio');
  await rascunho.salvar('cheio', { ...tela.rascunho, valor: '42.00' }, {});
  await rascunho.salvarAgora('cheio');
  assert.equal(remotas.get('cheio').rascunho.valor, '42.00');
  // Sem internet: falha com aviso.
  navigator.onLine = false;
  await assert.rejects(store.salvarLocal('cheio-offline', base), { status: 507 });
  assert.equal(await store.rascunhoLocal('cheio-offline'), undefined);
  navigator.onLine = true;
});
