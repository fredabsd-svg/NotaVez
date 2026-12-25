// Auditoria, frente NF-e recebidas: recusa do certificado pela ACBr, prazos por dia de Brasília, lista com muitas notas,
// manifestação retificada, justificativa, ambiente da nota e renovação do token.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { criarAcbrSimulada } from './apoio/acbr-simulada.js';

const { criarApp } = await import('../src/app.js');
const { diasRestantesPrazo, diasRestantesCiencia, situacaoNota, ordenarManifestacoes } = await import('../src/nfe/regras.js');
const { criarAcbr } = await import('../src/nfe/acbr.js');

const DIA = 86_400_000;
const acbr = criarAcbrSimulada();
let app;
const consultarCnpj = async () => ({ email: 'contato@empresa-teste.example',
  endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA DAS FLORES', numero: '10', bairro: 'CENTRO' } });
before(async () => {
  Object.assign(process.env, acbr.env);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchAcbr: acbr.fetch, consultarCnpj });
});
after(async () => { await app.close(); });

const comDv = (base) => {
  const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); };
  const um = base + dv(base);
  return um + dv(um);
};
let n = 0;
// Uma conta nova com empresa, certificado e a busca de NF-e ativa.
async function empresaAtiva() {
  const k = ++n;
  const cnpj = comDv(`${String(20000000 + k)}0001`);
  let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.100.${k}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie'];
    if (sc) cookie = (Array.isArray(sc) ? sc : [sc]).map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  await ok('POST', '/api/conta/cadastrar', { email: `aud-nfe-${k}@exemplo.com`, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' });
  const enviarCert = async () => { const c = gerarCertificadoTeste({ cnpj }); await ok('POST', '/api/certificado', { pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true }); };
  await enviarCert();
  await ok('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'producao', intervaloHoras: 24 });
  const prestador = (await app.ctx.db.get('SELECT p.id FROM prestadores p JOIN usuarios u ON u.id = p.usuario_id WHERE u.email = ?', `aud-nfe-${k}@exemplo.com`)).id;
  return { api, ok, cnpj, prestador, enviarCert,
    atualizar: () => api('POST', '/api/nfe/recebidas/atualizar', {}),
    estado: async () => (await ok('GET', '/api/nfe/recebidas/configuracao')).estado,
    lista: async (q = '') => ok('GET', `/api/nfe/recebidas${q}`) };
}
const recusaCertificado = (status = 400) => acbr.falharSempre((m, c) => m === 'PUT' && c.endsWith('/certificado'), status);

test('A048: certificado novo recusado pela ACBr vira aviso, sem interromper a leitura', async () => {
  const e = await empresaAtiva();
  await e.enviarCert();
  acbr.novaNota(e.cnpj, { numero: 1 });
  const desfazer = recusaCertificado();
  try {
    for (const confirmada of [true, false]) {
      if (!confirmada) await app.ctx.db.run('UPDATE nfe_distribuicao SET acbr_confirmada_em = NULL WHERE prestador_id = ?', e.prestador);
      const r = await e.atualizar();
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const estado = await e.estado();
      assert.match(estado.ultimoErro, /não aceitou o certificado/);
      assert.match(estado.ultimoErro, /\. Sem ele, as notas/, 'a mensagem da ACBr termina em ponto antes da frase seguinte');
      assert.equal((await e.lista()).total, 1, 'a leitura aconteceu');
    }
    assert.ok((await app.ctx.db.get('SELECT acbr_confirmada_em AS x FROM nfe_distribuicao WHERE prestador_id = ?', e.prestador)).x, 'a automação foi publicada');
  } finally { desfazer(); }
  await e.atualizar();
  assert.equal((await e.estado()).ultimoErro, null);
});

test('A048: credencial recusada no envio do certificado não passa por leitura bem-sucedida', async () => {
  const e = await empresaAtiva();
  await e.enviarCert();
  const desfazer = recusaCertificado(403);
  try {
    assert.equal((await e.atualizar()).status, 422);
    assert.match((await e.estado()).ultimoErro, /recusou o acesso/);
  } finally { desfazer(); }
});

test('A080: certificado vencido aparece como problema da leitura', async () => {
  const e = await empresaAtiva();
  await app.ctx.db.run("UPDATE certificados SET valido_ate = '2020-01-01T00:00:00.000Z' WHERE prestador_id = ?", e.prestador);
  assert.equal((await e.atualizar()).status, 200);
  assert.match((await e.estado()).ultimoErro, /vencido/);
});

test('A050: dias contados pelo calendário de Brasília; passado o limite, nunca "vence hoje"', () => {
  const aut = '2026-09-01T12:00:00-03:00';
  const em = (s) => new Date(s);
  // Limite: 30/11/2026 às 12h.
  assert.equal(diasRestantesPrazo(aut, em('2026-11-30T11:00:00-03:00')), 0);
  assert.equal(diasRestantesPrazo(aut, em('2026-11-30T17:00:00-03:00')), -1);
  assert.equal(diasRestantesPrazo(aut, em('2026-11-29T23:30:00-03:00')), 1);
  assert.equal(diasRestantesPrazo(aut, em('2026-12-02T00:10:00-03:00')), -2);
  // Ciência: limite 11/09 às 12h.
  assert.ok(diasRestantesCiencia(aut, em('2026-09-11T20:00:00-03:00')) < 0);
  // Autorizada às 22h (já é o dia seguinte em UTC): vale o dia de Brasília.
  assert.equal(diasRestantesPrazo('2026-09-30T22:00:00-03:00', em('2026-12-29T08:00:00-03:00')), 0);
});

test('A159: vale a manifestação conclusiva mais recente', async () => {
  assert.equal(situacaoNota([], ordenarManifestacoes(['210200|2026-10-01T00:00:00Z', '210220|2026-10-02T00:00:00Z'])), 'desconhecida');
  assert.equal(situacaoNota([], ordenarManifestacoes(['210220|', '210200|2026-10-01T00:00:00Z'])), 'confirmada');
  const e = await empresaAtiva();
  const d = acbr.novaNota(e.cnpj, { numero: 2 });
  const fora = (tipo, quando) => acbr.estado.manifestacoes.push({ id: `${tipo}-${e.cnpj}`, status: 'registrado', cpf_cnpj_autor: e.cnpj, chave_acesso: d.chave_acesso, tipo_evento: tipo, data_registro: quando });
  fora('210200', '2026-10-01T10:00:00Z');
  fora('210240', '2026-10-05T10:00:00Z');
  await e.atualizar();
  assert.equal((await e.lista()).notas[0].situacao, 'nao_realizada');
});

test('A049/A079: as mais urgentes vêm primeiro, o alerta conta todas e a busca alcança além da página', async () => {
  const e = await empresaAtiva();
  const agora = Date.now();
  for (let i = 0; i < 110; i++) acbr.novaNota(e.cnpj, { numero: 100 + i, autorizadaEm: agora - DIA });
  const urgente = acbr.novaNota(e.cnpj, { numero: 7, nome: 'FORNECEDOR ANTIGO', autorizadaEm: agora - 87 * DIA });
  const vencida = acbr.novaNota(e.cnpj, { numero: 8, autorizadaEm: agora - 100 * DIA });
  await e.atualizar();
  const p1 = await e.lista('?situacao=pendentes&porPagina=100');
  assert.equal(p1.total, 112);
  assert.equal(p1.notas[0].chaveAcesso, urgente.chave_acesso);
  assert.equal(p1.totais.urgentes, 1);
  const p2 = await e.lista('?situacao=pendentes&porPagina=100&pagina=2');
  assert.equal(p2.notas.at(-1).chaveAcesso, vencida.chave_acesso, 'as vencidas depois das que ainda dá tempo');
  assert.equal(new Set([...p1.notas, ...p2.notas].map((x) => x.id)).size, 112);
  const b = await e.ok('POST', '/api/nfe/recebidas/pesquisar', { situacao: 'todas', q: urgente.chave_acesso, porPagina: 100 });
  assert.deepEqual(b.notas.map((x) => x.chaveAcesso), [urgente.chave_acesso]);
});

test('A282: justificativa com sinais do teclado é convertida; emoji é recusado antes de enviar', async () => {
  const e = await empresaAtiva();
  acbr.novaNota(e.cnpj, { numero: 3 });
  await e.atualizar();
  const { id } = (await e.lista()).notas[0];
  const envios = () => acbr.estado.chamadas.filter((c) => c.metodo === 'POST' && c.caminho === '/distribuicao/nfe/manifestacoes');
  const antes = envios().length;
  const mau = await e.api('POST', `/api/nfe/recebidas/${id}/manifestar`, { tipoEvento: '210240', justificativa: 'Mercadoria devolvida ao fornecedor 👍' });
  assert.equal(mau.status, 422);
  assert.equal(envios().length, antes);
  await e.ok('POST', `/api/nfe/recebidas/${id}/manifestar`, { tipoEvento: '210240', justificativa: 'Pedido “cancelado” – devolução total…' });
  assert.equal(envios().at(-1).corpo.justificativa, 'Pedido "cancelado" - devolução total...');
});

test('A283: nota lida em produção não é manifestada com a empresa em homologação', async () => {
  const e = await empresaAtiva();
  acbr.novaNota(e.cnpj, { numero: 4 });
  await e.atualizar();
  const { id } = (await e.lista()).notas[0];
  await e.ok('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'homologacao', intervaloHoras: 24 });
  const antes = acbr.estado.chamadas.length;
  const r = await e.api('POST', `/api/nfe/recebidas/${id}/manifestar`, { tipoEvento: '210200' });
  assert.equal(r.status, 409);
  assert.match(r.body.erro, /produção/);
  assert.equal((await e.api('POST', '/api/nfe/recebidas/buscar-sefaz', { documentoId: id })).status, 409);
  assert.equal(acbr.estado.chamadas.length, antes, 'nada foi pedido à ACBr');
});

test('A281: chamadas simultâneas sem token abrem uma transação só', async () => {
  let transacoes = 0;
  const falso = { get: async () => undefined, run: async () => ({ changes: 1 }),
    transacao: async (fn) => { transacoes++; await new Promise((r) => setTimeout(r, 20)); return fn(); } };
  const cliente = criarAcbr({ db: falso, fetch: acbr.fetch });
  const tokens = await Promise.all(Array.from({ length: 6 }, () => cliente.obterToken()));
  assert.equal(new Set(tokens).size, 1);
  assert.equal(transacoes, 1);
});
