// De quem é o CNPJ na ACBr: a conta ACBr é uma só no servidor, então ler, manifestar ou desligar a busca de um CNPJ só
// pode quem comprovou, com o certificado da ICP-Brasil, que ele é da empresa.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { criarAcbrSimulada } from './apoio/acbr-simulada.js';
import { restaurarAlterado } from './apoio/backup-alterado.js';

const { criarApp } = await import('../src/app.js');
const { conferirCadeiaIcp } = await import('../src/fiscal/icp-brasil.js');
const { lerCertificado } = await import('../src/fiscal/certificado.js');

const CNPJ = '11222333000181';
const verdadeiro = gerarCertificadoTeste({ cnpj: CNPJ });
const forjado = gerarCertificadoTeste({ cnpj: CNPJ, senha: 'forjado' });
const pemVerdadeiro = lerCertificado(verdadeiro.pfx, verdadeiro.senha).certPem;
const acbr = criarAcbrSimulada();
let app;
before(async () => {
  Object.assign(process.env, acbr.env);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchAcbr: acbr.fetch,
    conferirCadeia: (i) => (i.certPem === pemVerdadeiro ? 'comprovada' : 'desconhecida'),
    consultarCnpj: async () => ({ razaoSocial: 'EMPRESA', email: 'contato@empresa.example', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA A', numero: '1', bairro: 'CENTRO' } }) });
});
after(() => app.close());

let ip = 0;
async function conta(email, cert) {
  const remoteAddress = `203.0.113.${++ip}`; let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  assert.equal((await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' })).status, 200);
  assert.equal((await api('PUT', '/api/perfil', { documento: CNPJ, nome: 'Empresa', municipioIbge: '3550308', opSimpNac: '2' })).status, 200);
  if (cert) assert.equal((await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true })).status, 200);
  return api;
}
const ligar = (api, ativa = true) => api('PUT', '/api/nfe/recebidas/configuracao', { ativa, aceiteAcbr: true, ambiente: 'producao', intervaloHoras: 24 });

test('certificado feito em casa não passa por ICP-Brasil só porque escreve o nome', () => {
  const i = lerCertificado(verdadeiro.pfx, verdadeiro.senha);
  assert.equal(i.icpBrasil, true, 'o texto está lá');
  assert.equal(conferirCadeiaIcp(i), 'falsa', 'mas nenhuma autoridade oficial assinou');
});

test('outra conta com o mesmo CNPJ não lê, não manifesta e não desliga: nem com backup alterado, nem com certificado forjado', async () => {
  const dono = await conta('dono@nfe.example', verdadeiro);
  assert.equal((await ligar(dono)).status, 200);
  acbr.novaNota(CNPJ, { nome: 'FORNECEDOR DO DONO', valor: 98765.43 });
  assert.equal((await dono('POST', '/api/nfe/recebidas/atualizar', {})).status, 200);
  assert.equal((await dono('GET', '/api/nfe/recebidas?situacao=todas')).body.notas.length, 1);

  const intruso = await conta('intruso@nfe.example');
  const em = new Date().toISOString();
  const r = await restaurarAlterado(intruso, (c) => {
    c.tabelas.nfe_distribuicao = [{ prestador_id: c.tabelas.prestadores[0].id, ativa: 1, ambiente: 'producao', ciencia_automatica: 0, intervalo_horas: 24, cadastro_cifrado: null,
      empresa_cadastrada_em: em, certificado_enviado_id: null, certificado_enviado_em: null, configurada_em: em, ultima_sincronizacao_em: null, ultimo_nsu: 0, criado_em: em, atualizado_em: em }];
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const antes = acbr.estado.chamadas.length;
  for (const [m, u, c] of [['POST', '/api/nfe/recebidas/atualizar', {}], ['POST', '/api/nfe/recebidas/buscar-sefaz', {}]]) {
    const x = await intruso(m, u, c);
    assert.equal(x.status, 403, `${u}: ${JSON.stringify(x.body)}`);
    assert.equal(x.body.codigo, 'NFE_SEM_TITULARIDADE');
  }
  assert.equal((await ligar(intruso, false)).status, 200, 'desligar aqui é permitido…');
  assert.equal(acbr.estado.chamadas.length, antes, '…mas nada é pedido à ACBr por esse CNPJ');
  assert.equal((await intruso('GET', '/api/nfe/recebidas?situacao=todas')).body.notas.length, 0);
  assert.equal(acbr.estado.configuracoes.get(CNPJ).distribuicao_automatica, true, 'a busca do dono continua ligada');

  // Certificado com o CNPJ da empresa, mas que a ICP-Brasil não emitiu; e a busca do dono desligada (o caso mais favorável).
  assert.equal((await ligar(dono, false)).status, 200);
  const falso = await conta('falso@nfe.example', forjado);
  const t = await ligar(falso);
  assert.equal(t.status, 403, JSON.stringify(t.body));
  assert.notEqual(acbr.estado.certificados.get(CNPJ).password, 'forjado', 'o certificado do dono na ACBr não foi trocado');
  assert.equal((await ligar(dono)).status, 200, 'o dono volta a ligar quando quiser');
});

test('mudança de contador: com o certificado verdadeiro, a nova conta assume depois que a anterior desliga', async () => {
  const novo = await conta('novo-contador@nfe.example', verdadeiro);
  assert.equal((await ligar(novo)).status, 409, 'a anterior ainda está ativa');
  const u = await app.ctx.db.get("SELECT id FROM usuarios WHERE email = 'dono@nfe.example'");
  await app.ctx.db.run('UPDATE nfe_distribuicao SET ativa = 0 WHERE prestador_id IN (SELECT id FROM prestadores WHERE usuario_id = ?)', u.id);
  assert.equal((await ligar(novo)).status, 200);
  assert.equal((await novo('POST', '/api/nfe/recebidas/atualizar', {})).status, 200);
});
