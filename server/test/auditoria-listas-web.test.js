// Auditoria, frente "listas-web": o que o servidor entrega para as listas de notas, notas tomadas e a
// trilha de auditoria do DANFSe.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { hojeBrasilia } = await import('../src/fiscal/dps.js');

const EMPRESA = '11222333000181';
const CLIENTE = '22333444000181';
const cert = gerarCertificadoTeste({ cnpj: EMPRESA, nome: 'EMPRESA TESTE' });
let sefin; let app;
before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  // Sem espera entre buscas: os testes consultam a mesma empresa várias vezes seguidas.
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, pausaEntreEmpresasMs: 0, intervaloSincronizacaoMs: 0,
    fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca, timeoutMs: 1500 }) });
});
after(async () => { await app.close(); await sefin.fechar(); });

function sessao() {
  let cookie = '';
  return async (method, url, payload, headers = {}) => {
    const r = await app.inject({ method, url, payload, remoteAddress: '192.0.2.88', headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...headers } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
}
const pfx = (c) => ({ pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true });

// Cada teste começa com a fila do ADN vazia: todos usam o mesmo CNPJ (o do certificado aceito pela
// Receita simulada) e, sem isso, a empresa de um teste receberia as notas emitidas nos anteriores.
const filaVazia = () => { sefin.estado.distribuicao.length = 0; };

async function contaComEmpresa(email) {
  filaVazia();
  const api = sessao();
  await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  const { empresaId } = (await api('POST', '/api/empresas', { documento: EMPRESA, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' })).body;
  const h = { 'x-notavez-prestador': empresaId };
  assert.equal((await api('POST', '/api/certificado', pfx(cert), h)).status, 200);
  return { api, h, empresaId };
}

async function emitir(api, h) {
  const nota = (await api('POST', '/api/notas', { rascunho: { tomador: { tipo: 'CPF', documento: '52998224725', nome: 'João' }, cTribNac: '010101', descricao: 'Site', valor: '200,00' } }, h)).body.nota;
  const v = await api('POST', `/api/notas/${nota.id}/validar`, { versao: nota.versao }, h);
  return (await api('POST', `/api/notas/${nota.id}/emitir`, { versao: v.body.versao, revisao: v.body.revisao }, h)).body.nota;
}

test('A222: o filtro "Pendentes" lista também a nota que ficou em "enviando", como o alerta do Início conta', async () => {
  const { api, h } = await contaComEmpresa('enviando@exemplo.com');
  const n = await emitir(api, h);
  // A função foi encerrada no meio do envio: a nota ficou em "enviando".
  await app.ctx.db.run("UPDATE notas SET situacao = 'enviando' WHERE id = ?", n.id);
  assert.equal((await api('GET', '/api/inicio', undefined, h)).body.pendentes, 1);
  const lista = (await api('GET', '/api/notas?situacao=pendente', undefined, h)).body;
  assert.deepEqual(lista.notas.map((x) => x.id), [n.id]);
  assert.equal(lista.notas[0].situacao, 'enviando', 'continua se apresentando como enviando, nunca como emitida');
  assert.deepEqual(lista.meses, [n.competencia.slice(0, 7)], 'o mês dela aparece no filtro de competência');
  assert.equal((await api('GET', '/api/notas?situacao=emitida', undefined, h)).body.notas.length, 0);
});

test('A354: o PDF só preparado para o WhatsApp não é registrado como baixado', async () => {
  const { api, h, empresaId } = await contaComEmpresa('preparo@exemplo.com');
  const n = await emitir(api, h);
  const acoes = async () => (await app.ctx.db.all("SELECT acao FROM auditoria WHERE prestador_id = ? AND acao LIKE 'nota.danfse%' ORDER BY acao", empresaId)).map((r) => r.acao);
  assert.equal((await api('GET', `/api/notas/${n.id}/danfse?preparo=1`, undefined, h)).status, 200);
  assert.deepEqual(await acoes(), ['nota.danfse_preparado']);
  assert.equal((await api('GET', `/api/notas/${n.id}/danfse`, undefined, h)).status, 200);
  assert.deepEqual(await acoes(), ['nota.danfse_baixado', 'nota.danfse_preparado']);
});

test('A357: nota tomada é achada pelo número, mesmo com um ou dois dígitos', async () => {
  const { api, h } = await contaComEmpresa('numero@exemplo.com');
  sefin.adicionarTomada({ tomador: EMPRESA, nome: 'FORNECEDOR', valor: '90.00' });
  assert.equal((await api('POST', '/api/tomadas/sincronizar', {}, h)).status, 200);
  const [t] = (await api('GET', '/api/tomadas', undefined, h)).body.tomadas;
  assert.ok(t.nNfse && t.nNfse.length < 3, `a nota simulada precisa de número curto: ${t.nNfse}`);
  assert.deepEqual((await api('GET', `/api/tomadas?q=${t.nNfse}`, undefined, h)).body.tomadas.map((x) => x.id), [t.id]);
  assert.equal((await api('GET', '/api/tomadas?q=99', undefined, h)).body.tomadas.length, 0);
});
