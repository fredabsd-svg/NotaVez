// Auditoria, frente empresas-web: autorização para mandar o A1 à ACBr, "procuração aceita" só com o certificado que
// assina hoje e total de falhas da busca em todas as empresas.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { criarAcbrSimulada } from './apoio/acbr-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarServicoTomadas } = await import('../src/fiscal/tomadas.js');

const CNPJ = '11222333000181';
const certEmpresa = gerarCertificadoTeste({ cnpj: CNPJ });
const certEscritorio = gerarCertificadoTeste({ cnpj: '11444777000161', nome: 'ESCRITORIO' });
const outroEscritorio = gerarCertificadoTeste({ cnpj: '33444555000181', nome: 'OUTRO ESCRITORIO' });
const acbr = criarAcbrSimulada();
let app; let receita; let tomadas;
const consultarCnpj = async () => ({ razaoSocial: 'EMPRESA TESTE LTDA', email: 'contato@empresa-teste.example',
  endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA DAS FLORES', numero: '10', bairro: 'CENTRO' } });

before(async () => {
  Object.assign(process.env, acbr.env);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchAcbr: acbr.fetch, consultarCnpj,
    fabricaCliente: () => ({ distribuirDfe: async () => receita, fechar() {} }) });
  tomadas = criarServicoTomadas({ repo: app.ctx.repo, emissao: app.ctx.emissao, intervaloMinimoMs: 0 });
});
after(async () => { await app.close(); });

let n = 0;
async function contaComEmpresa(email) {
  const remoteAddress = `198.51.100.${++n}`;
  let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.json() };
  };
  assert.equal((await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' })).status, 200);
  const p = await api('PUT', '/api/perfil', { documento: CNPJ, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal((await api('POST', '/api/certificado', pfx(certEmpresa))).status, 200);
  return { api, empresaId: p.body.empresaId };
}
const pfx = (c) => ({ pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true });

test('A083: sem a autorização própria, o certificado e a senha não vão para a ACBr', async () => {
  const { api, empresaId } = await contaComEmpresa('aceite@exemplo.com');
  const corpo = { ativa: true, ambiente: 'producao', intervaloHoras: 24 };
  const recusado = await api('PUT', '/api/nfe/recebidas/configuracao', corpo);
  assert.equal(recusado.status, 422, JSON.stringify(recusado.body));
  assert.ok(recusado.body.campos?.aceiteAcbr);
  assert.equal(acbr.estado.certificados.size, 0, 'nada de certificado na ACBr');
  assert.equal(acbr.estado.chamadas.length, 0);

  const aceito = await api('PUT', '/api/nfe/recebidas/configuracao', { ...corpo, aceiteAcbr: true });
  assert.equal(aceito.status, 200, JSON.stringify(aceito.body));
  assert.ok(aceito.body.estado.aceiteAcbrEm);
  const registro = await app.ctx.db.get("SELECT detalhes FROM auditoria WHERE prestador_id = ? AND acao = 'nfe_recebidas.aceite_certificado_acbr'", empresaId);
  assert.match(String(registro?.detalhes), /versao/);
  // Desligar não pede autorização.
  assert.equal((await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: false, intervaloHoras: 24 })).status, 200);
});

test('A084: resposta dada a outro certificado não vira "procuração aceita" (nem recusada)', async () => {
  const { api, empresaId } = await contaComEmpresa('procuracao@exemplo.com');
  const empresa = async () => (await api('GET', '/api/empresas')).body.empresas[0];
  const situacao = async () => (await api('GET', '/api/perfil')).body.receita;
  const sincronizar = async () => tomadas.sincronizar(await app.ctx.repo.prestador(empresaId));
  const procuracao = (ativa) => api('PUT', '/api/procurador/empresas', { empresas: [empresaId], ativa });

  receita = { tipo: 'ok', http: 200, documentos: [] };
  const resposta = await api('POST', '/api/notas/sincronizar', {}); // com o certificado da própria empresa
  assert.equal(resposta.status, 200);
  assert.equal(resposta.body.certificado, undefined, 'o CPF/CNPJ de quem assina não sai na resposta');
  assert.ok((await empresa()).sincronizadoEm);

  assert.equal((await api('POST', '/api/procurador/certificado', pfx(certEscritorio))).status, 200);
  assert.equal((await procuracao(true)).status, 200);
  assert.equal((await empresa()).sincronizadoEm, null, 'a consulta foi com o certificado da empresa');
  assert.equal((await situacao()).consultadaEm, null);

  await sincronizar();
  assert.ok((await empresa()).sincronizadoEm, 'agora sim, com o do escritório');
  assert.ok((await situacao()).consultadaEm);

  // Trocado o certificado do escritório por outro CNPJ, a resposta antiga deixa de valer.
  assert.equal((await api('POST', '/api/procurador/certificado', pfx(outroEscritorio))).status, 200);
  assert.equal((await empresa()).sincronizadoEm, null);
  assert.equal((await situacao()).consultadaEm, null);

  receita = { tipo: 'falha', http: 403, erros: [{ descricao: 'Procuração não localizada.' }] };
  await assert.rejects(sincronizar());
  assert.ok((await empresa()).consultaRecusadaEm);
  assert.match((await situacao()).recusaMotivo, /não localizada/);
  // O sucesso anterior foi com outro certificado: a recusa de agora não o transforma em aceite deste.
  assert.equal((await situacao()).consultadaEm, null);
  assert.equal((await empresa()).sincronizadoEm, null);
  assert.ok((await api('GET', '/api/notas')).body.sincronizacao.recusadaEm);
  // A recusa foi ao escritório: voltando ao certificado próprio, ela não se aplica.
  assert.equal((await procuracao(false)).status, 200);
  assert.equal((await empresa()).consultaRecusadaEm, null);
  assert.equal((await situacao()).recusadaEm, null);
  // As telas de Notas e Tomadas seguem o mesmo critério.
  const { sincronizacao } = (await api('GET', '/api/notas')).body;
  assert.deepEqual([sincronizacao.recusadaEm, sincronizacao.recusaMotivo, sincronizacao.certificadoAtual], [null, null, false]);
});

test('A214: a busca em todas conta todas as falhas, mesmo listando só 50', async () => {
  const empresas = Array.from({ length: 60 }, (_, i) => ({ id: `e${i}`, nome: `Empresa ${i}`, ambiente: 'producao_restrita' }));
  const servico = criarServicoTomadas({ pausaEntreEmpresasMs: 0, emissao: {}, repo: {
    prestadoresComCertificado: async () => empresas, ultimasConsultasAdn: async () => new Map(),
    registrarTentativaAdn: async () => { throw new Error('falhou'); },
  } });
  const s = await servico.iniciarLote('conta', { aguardar: true });
  assert.equal(s.falhas.length, 50);
  assert.equal(s.falharam, 60);
});
