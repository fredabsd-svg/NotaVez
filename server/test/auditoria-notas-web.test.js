// Auditoria (frente notas-web): o que a tela da nota e os cadastros pedem ao servidor.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const { criarApp } = await import('../src/app.js');

let app;
before(async () => { app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false }); });
after(async () => { await app.close(); });

let ip = 0;
async function contaPronta() {
  const remoteAddress = `203.0.113.${++ip}`;
  let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.json() };
  };
  await api('POST', '/api/conta/cadastrar', { email: `notasweb${ip}@exemplo.test`, senha: 'senha-segura' });
  assert.equal((await api('POST', '/api/empresas', { documento: '11222333000181', nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' })).status, 200);
  return api;
}
const endereco = { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '100', bairro: 'Sé' };

// A230: o rascunho guardava a cópia antiga do cliente, e a nota saía com os dados velhos.
test('corrigir o cadastro do cliente atualiza os rascunhos dele, e só os dele', async () => {
  const api = await contaPronta();
  const cliente = (await api('POST', '/api/clientes', { documento: '11.444.777/0001-61', nome: 'Nome Antigo', endereco })).body.cliente;
  const outro = (await api('POST', '/api/clientes', { documento: '529.982.247-25', nome: 'Outra Pessoa' })).body.cliente;
  const rascunho = async (clienteId) => (await api('POST', '/api/notas', { rascunho: { clienteId, cTribNac: '010101', descricao: 'Site', valor: '10,00' } })).body.nota;
  const nota = await rascunho(cliente.id);
  const alheia = await rascunho(outro.id);

  const put = await api('PUT', `/api/clientes/${cliente.id}`, { documento: '11.444.777/0001-61', nome: 'Nome Novo', endereco: { ...endereco, numero: '200' } });
  assert.equal(put.status, 200);

  const depois = (await api('GET', `/api/notas/${nota.id}`)).body.nota;
  assert.equal(depois.rascunho.tomador.nome, 'Nome Novo');
  assert.equal(depois.rascunho.tomador.endereco.numero, '200');
  assert.ok(depois.versao > nota.versao);
  assert.equal((await api('GET', `/api/notas/${alheia.id}`)).body.nota.versao, alheia.versao);

  // Salvar sem mudar nada não mexe na versão (o aparelho com o rascunho aberto não ganha um conflito à toa).
  await api('PUT', `/api/clientes/${cliente.id}`, { documento: '11.444.777/0001-61', nome: 'Nome Novo', endereco: { ...endereco, numero: '200' } });
  assert.equal((await api('GET', `/api/notas/${nota.id}`)).body.nota.versao, depois.versao);
});

// A356: "150,000" apagava o valor de costume e o app dizia "Serviço salvo".
test('valor de costume que não dá para ler é recusado, e o anterior continua', async () => {
  const api = await contaPronta();
  const base = { apelido: 'Mensal', cTribNac: '010101', descricao: 'Manutenção' };
  const s = (await api('POST', '/api/servicos', { ...base, valorPadrao: '1.500,00' })).body.servico;
  for (const valorPadrao of ['150,000', '1500 reais', '-100']) {
    const r = await api('PUT', `/api/servicos/${s.id}`, { ...base, valorPadrao });
    assert.equal(r.status, 422, valorPadrao);
    assert.ok(r.body.campos.valorPadrao, JSON.stringify(r.body));
  }
  assert.equal(Number((await api('GET', `/api/servicos/${s.id}`)).body.servico.valorPadrao), 1500);
  assert.equal((await api('PUT', `/api/servicos/${s.id}`, { ...base, valorPadrao: '' })).status, 200);
});
