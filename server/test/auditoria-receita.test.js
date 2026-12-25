// Auditoria, frente "receita": cancelamentos, busca no ADN e respostas estranhas da Receita.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { gzipSync } from 'node:zlib';
import forge from 'node-forge';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { criarServicoTomadas, chaveCancelada } = await import('../src/fiscal/tomadas.js');
const { ambientesSefin } = await import('../src/config.js');
const { hojeBrasilia } = await import('../src/fiscal/dps.js');
const { ErroApp } = await import('../src/util/erros.js');
const { config } = await import('../src/config.js');
const { criarFerramentas } = await import('../src/ia/ferramentas.js');

const EMPRESA = '11222333000181';
const CLIENTE = '22333444000181';
const cert = gerarCertificadoTeste({ cnpj: EMPRESA, nome: 'EMPRESA TESTE' });
let sefin; let app; let falso; let respostaFalsa;
// Troca pontual de métodos do cliente da Sefin (respostas que a simulada não produz).
const forcar = {};

// Servidor HTTPS que responde o que o teste mandar, para as respostas fora do combinado.
async function iniciarFalso() {
  const { pki } = forge;
  const k = pki.rsa.generateKeyPair(2048);
  const c = pki.createCertificate();
  c.publicKey = k.publicKey;
  c.serialNumber = '11';
  c.validity.notBefore = new Date(Date.now() - 86400_000);
  c.validity.notAfter = new Date(Date.now() + 86400_000);
  c.setSubject([{ name: 'commonName', value: 'localhost' }]);
  c.setIssuer(pki.certificateFromPem(cert.caPem).subject.attributes);
  c.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }]);
  c.sign(pki.privateKeyFromPem(cert.caChavePem), forge.md.sha256.create());
  const s = https.createServer({ key: pki.privateKeyToPem(k.privateKey), cert: pki.certificateToPem(c) }, (req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(respostaFalsa.status, { Connection: 'close' }); res.end(respostaFalsa.corpo); });
  });
  await new Promise((ok) => s.listen(0, ok));
  const url = `https://localhost:${s.address().port}`;
  const cliente = criarClienteSefin({ baseUrl: url, baseAdn: url, chavePem: cert.chavePem, certPem: cert.certPem, cadeiaPem: [], ca: cert.caPem, timeoutMs: 1500 });
  return { cliente, fechar: () => { cliente.fechar(); s.closeAllConnections(); s.close(); } };
}

before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, pausaEntreEmpresasMs: 0, intervaloSincronizacaoMs: 0,
    fabricaCliente: (o) => {
      const real = criarClienteSefin({ ...o, ca: sefin.ca, timeoutMs: 1500 });
      return { ...real,
        registrarEvento: (...a) => (forcar.registrarEvento || real.registrarEvento)(...a),
        consultarEvento: (...a) => (forcar.consultarEvento || real.consultarEvento)(...a) };
    } });
  falso = await iniciarFalso();
});
after(async () => { falso.fechar(); await app.close(); await sefin.fechar(); });

function sessao() {
  let cookie = '';
  return async (method, url, payload, headers = {}) => {
    const r = await app.inject({ method, url, payload, remoteAddress: '192.0.2.90', headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...headers } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
}

async function contaComEmpresa(email) {
  sefin.estado.distribuicao.length = 0;
  const api = sessao();
  await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  const { empresaId } = (await api('POST', '/api/empresas', { documento: EMPRESA, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' })).body;
  const h = { 'x-notavez-prestador': empresaId };
  assert.equal((await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true }, h)).status, 200);
  return { api, h, empresaId, p: await app.ctx.repo.prestador(empresaId) };
}

async function emitir({ api, h }) {
  const nota = (await api('POST', '/api/notas', { rascunho: { tomador: { tipo: 'CPF', documento: '52998224725', nome: 'Maria' }, cTribNac: '010101', descricao: 'Site', valor: '200,00' } }, h)).body.nota;
  const v = await api('POST', `/api/notas/${nota.id}/validar`, { versao: nota.versao }, h);
  return (await api('POST', `/api/notas/${nota.id}/emitir`, { versao: v.body.versao, revisao: v.body.revisao }, h)).body.nota;
}

// Serviço de busca com um ADN de mentira: `responder(nsu, chamada)` devolve a resposta.
function servicoCom(responder, extra = {}) {
  let chamadas = 0;
  const eventos = [];
  const emissao = { distribuirDfe: async (_p, nsu) => responder(nsu, ++chamadas) };
  const servico = criarServicoTomadas({ repo: app.ctx.repo, emissao, registrar: (e) => eventos.push(e), pausaEntreEmpresasMs: 0, ...extra });
  return { servico, eventos, chamadas: () => chamadas };
}
const loteCheio = (nsu) => ({ tipo: 'ok', documentos: Array.from({ length: 50 }, (_, i) => ({ nsu: nsu + i + 1, tipoDocumento: 'EVENTO', xml: `<evento><infEvento><pedRegEvento><infPedReg><chNFSe>${'1'.repeat(50)}</chNFSe><e205208/></infPedReg></pedRegEvento></infEvento></evento>` })) });

async function capturarAvisos(fn) {
  const original = console.warn;
  const linhas = [];
  console.warn = (...a) => linhas.push(a.join(' '));
  try { await fn(); } finally { console.warn = original; }
  return linhas.join('\n');
}

const eventoDe = (chave, codigo = 'e101101') => `<evento><infEvento><pedRegEvento><infPedReg><chNFSe>${chave}</chNFSe><${codigo}><xDesc>x</xDesc></${codigo}></infPedReg></pedRegEvento></infEvento></evento>`;

test('A029: cancelamento de ofício (e305101) cancela a nota; o bloqueio (e305102) não', async () => {
  const chave = '3'.repeat(50);
  assert.equal(chaveCancelada(eventoDe(chave, 'e305101')), chave);
  assert.equal(chaveCancelada(eventoDe(chave, 'e305102')), null);

  const { api, h, p } = await contaComEmpresa('oficio@exemplo.com');
  const fora = sefin.adicionarTomada({ prestador: EMPRESA, tomador: CLIENTE, valor: '400.00', competencia: hojeBrasilia() });
  assert.equal((await api('POST', '/api/notas/sincronizar', {}, h)).body.emitidas, 1);
  sefin.cancelarTomada(fora.chave);
  const ev = sefin.estado.distribuicao.at(-1);
  ev.xml = ev.xml.replace(/<(\/?)e101101>/g, '<$1e305101>');
  // Fila já lida pela versão anterior, que ignorou o evento: a versão 4 relê uma vez.
  const tentativa = await app.ctx.repo.registrarTentativaAdn(p.id, p.ambiente, p.documento);
  await app.ctx.repo.gravarDistribuicao(p.id, p.ambiente, p.documento, ev.nsu, tentativa);
  await app.ctx.db.run('UPDATE distribuicao_dfe SET leitura = 2 WHERE prestador_id = ?', p.id);
  assert.equal((await api('POST', '/api/notas/sincronizar', {}, h)).body.emitidasCanceladas, 1);
  assert.equal((await api('GET', '/api/inicio', undefined, h)).body.painel.ano.total, '0.00');
});

test('A124: recusa sem conseguir consultar o evento não afirma que a nota continua válida', async () => {
  const c = await contaComEmpresa('incerto@exemplo.com');
  const nota = await emitir(c);
  assert.equal(nota.situacao, 'emitida');
  const pedido = { cMotivo: '1', xMotivo: 'Erro no valor informado na nota', confirmacao: 'CANCELAR' };
  forcar.registrarEvento = async () => ({ tipo: 'recusado', http: 400, erros: [{ codigo: 'E0840', descricao: 'Já existe evento.' }] });
  forcar.consultarEvento = async () => ({ tipo: 'falha', detalhe: 'ETIMEDOUT' });
  try {
    const r = await c.api('POST', `/api/notas/${nota.id}/cancelar`, pedido, c.h);
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.codigo, 'CANCELAMENTO_INCERTO');
    assert.doesNotMatch(r.body.erro, /continua válida/);
    assert.equal(r.body.erros.length, 1, 'o motivo da Receita não se perde');
    // Com a resposta explícita de que não há evento, a recusa vale.
    forcar.consultarEvento = async () => ({ tipo: 'nao_encontrado' });
    const s = await c.api('POST', `/api/notas/${nota.id}/cancelar`, pedido, c.h);
    assert.equal(s.status, 422);
    assert.match(s.body.erro, /continua válida/);
    // Um pedido sem resposta seguido de outro que nem saiu: o primeiro pode ter cancelado a nota.
    forcar.registrarEvento = async () => ({ tipo: 'incerto', motivo: 'rede' });
    forcar.consultarEvento = async () => ({ tipo: 'falha', detalhe: 'ETIMEDOUT' });
    assert.equal((await c.api('POST', `/api/notas/${nota.id}/cancelar`, pedido, c.h)).body.codigo, 'CANCELAMENTO_INCERTO');
    forcar.registrarEvento = async () => ({ tipo: 'nao_enviado', motivo: 'conexao' });
    const t = await c.api('POST', `/api/notas/${nota.id}/cancelar`, pedido, c.h);
    assert.equal(t.body.codigo, 'CANCELAMENTO_INCERTO', JSON.stringify(t.body));
    assert.doesNotMatch(t.body.erro, /continua válida/);
  } finally { delete forcar.registrarEvento; delete forcar.consultarEvento; }
});

test('A125: a verificação só de consulta não reenvia a DPS; o botão "Verificar situação" continua reenviando', async () => {
  const c = await contaComEmpresa('so-consulta@exemplo.com');
  sefin.estado.cenario.push('timeout_sem_processar');
  const nota = await emitir(c);
  assert.equal(nota.situacao, 'pendente');
  const antes = sefin.estado.recebidas.length;
  const r = await app.ctx.emissao.verificar(c.p, nota.id, { reenviar: false });
  assert.equal(r.situacao, 'pendente');
  assert.equal(sefin.estado.recebidas.length, antes, 'nada enviado');
  // A ferramenta do assistente usa esse modo: consulta e não reenvia.
  const executar = criarFerramentas({ app: app.ctx, usuario: { id: c.p.usuarioId }, empresaPadrao: c.p, ip: '192.0.2.90' });
  const ia = await executar('verificar_nota', { notaId: nota.id });
  assert.equal(ia.erro, false, ia.conteudo);
  assert.match(ia.conteudo, /não envia nada/);
  assert.equal(sefin.estado.recebidas.length, antes, 'nada enviado pelo assistente');
  const v = await c.api('POST', `/api/notas/${nota.id}/verificar`, {}, c.h);
  assert.equal(v.body.nota.situacao, 'emitida');
  assert.equal(sefin.estado.recebidas.length, antes + 1);
});

test('A128: resposta 2xx sem o XML do evento não vira cancelamento registrado', async () => {
  const chave = '4'.repeat(50);
  const gz = (x) => JSON.stringify({ eventoXmlGZipB64: gzipSync(Buffer.from(x)).toString('base64') });
  for (const corpo of ['<html>manutenção</html>', '', '{}', gz(eventoDe('5'.repeat(50))), gz(eventoDe(chave).slice(0, -9))]) {
    respostaFalsa = { status: 200, corpo };
    assert.equal((await falso.cliente.registrarEvento(chave, '<x/>')).tipo, 'incerto', corpo);
    assert.equal((await falso.cliente.consultarEvento(chave, '101101')).tipo, 'falha', corpo);
  }
  respostaFalsa = { status: 201, corpo: gz(eventoDe(chave)) };
  assert.equal((await falso.cliente.registrarEvento(chave, '<x/>')).tipo, 'registrado');
  respostaFalsa.status = 200;
  assert.equal((await falso.cliente.consultarEvento(chave, '101101')).tipo, 'encontrado');
});

test('A267: 404 que não é do ADN não vale como "nenhum documento"', async () => {
  for (const corpo of ['<html>Not Found</html>', '', '{"message":"Not Found"}']) {
    respostaFalsa = { status: 404, corpo };
    assert.equal((await falso.cliente.distribuirDfe(0, EMPRESA)).tipo, 'falha', corpo);
  }
  for (const corpo of ['{"StatusProcessamento":"NENHUM_DOCUMENTO_LOCALIZADO","LoteDFe":[]}', '{"TipoAmbiente":2}']) {
    respostaFalsa = { status: 404, corpo };
    assert.equal((await falso.cliente.distribuirDfe(0, EMPRESA)).tipo, 'ok', corpo);
  }
});

test('A132 e A134: fila maior que os limites, prazo estourado ou falha no meio saem como busca incompleta', async () => {
  const { p } = await contaComEmpresa('incompleta@exemplo.com');
  const semIntervalo = { intervaloMinimoMs: 0 };

  const limite = servicoCom((nsu) => loteCheio(nsu), semIntervalo);
  assert.equal((await limite.servico.sincronizar(p)).incompleta, true);
  assert.equal(limite.chamadas(), 20);

  const falha = servicoCom((nsu, i) => (i === 3 ? { tipo: 'falha', detalhe: 'ETIMEDOUT' } : loteCheio(nsu)), semIntervalo);
  await capturarAvisos(async () => assert.equal((await falha.servico.sincronizar(p)).incompleta, true));

  const lento = servicoCom(async (nsu) => { await new Promise((r) => { setTimeout(r, 100); }); return loteCheio(nsu); }, semIntervalo);
  assert.equal((await lento.servico.sincronizar(p, { ateMs: Date.now() + 250 })).incompleta, true);
  assert.ok(lento.chamadas() < 5, `parou no prazo: ${lento.chamadas()}`);

  // Na função com tempo máximo, a busca de uma empresa só (sem prazo de quem chamou) também para antes.
  const agoraReal = Date.now;
  let adiantado = 0;
  const naTela = servicoCom((nsu) => { adiantado += 100_000; return loteCheio(nsu); }, semIntervalo);
  Date.now = () => agoraReal() + adiantado;
  config.serverless = true;
  try {
    assert.equal((await naTela.servico.sincronizar(p)).incompleta, true);
  } finally { config.serverless = false; Date.now = agoraReal; }
  assert.ok(naTela.chamadas() < 5, `parou antes do tempo da função: ${naTela.chamadas()}`);

  const completa = servicoCom(() => ({ tipo: 'ok', documentos: [] }), semIntervalo);
  assert.equal((await completa.servico.sincronizar(p)).incompleta, false);
});

test('A133: instabilidade da Receita não é gravada como recusa nem culpa a procuração', async () => {
  const { p } = await contaComEmpresa('instavel@exemplo.com');
  for (const http of [500, 503, 429, 408]) {
    const { servico } = servicoCom(() => ({ tipo: 'falha', http, erros: [{ codigo: 'X', descricao: 'Erro interno' }] }), { intervaloMinimoMs: 0 });
    await capturarAvisos(() => assert.rejects(servico.sincronizar({ ...p, usaProcuracao: true }),
      (e) => e.status === 502 && !/procura|recusou/i.test(e.message)));
  }
  assert.equal((await app.ctx.repo.distribuicao(p.id, p.ambiente, p.documento)).recusadaEm, null);
});

test('A135: documento ilegível é contado, registrado na auditoria e no log, sem travar a fila', async () => {
  const { p } = await contaComEmpresa('ilegivel@exemplo.com');
  const { servico, eventos } = servicoCom(() => ({ tipo: 'ok', documentos: [
    { nsu: 7, tipoDocumento: 'NFSE', xml: null }, { nsu: 8, tipoDocumento: 'NFSE', xml: '<lixo/>' }, { nsu: 9, tipoDocumento: 'EVENTO', xml: '<evento><quebrado' },
  ] }));
  let r;
  const log = await capturarAvisos(async () => { r = await servico.sincronizar(p); });
  assert.equal(r.ilegiveis, 3);
  assert.equal(r.ultimoNsu, 9);
  assert.match(log, /NSU 7, 8, 9/);
  assert.deepEqual(eventos.find((e) => e.acao === 'distribuicao.documento_ilegivel').detalhes.nsus, [7, 8, 9]);
});

test('A136: erro de certificado (403) não faz a segunda tentativa dizer que as notas já foram consultadas', async () => {
  const { p } = await contaComEmpresa('vencido@exemplo.com');
  const { servico } = servicoCom(() => { throw new ErroApp(403, 'Envie um certificado válido.'); });
  await assert.rejects(servico.sincronizar(p), { status: 403 });
  await assert.rejects(servico.sincronizar(p), { status: 403 });
});

test('A137: a busca de todas as empresas conta todas as falhas, mesmo listando só 50', async () => {
  const empresas = Array.from({ length: 60 }, (_, i) => ({ id: `e${i}`, ambiente: 'producao_restrita', documento: EMPRESA, nome: `E${i}` }));
  const repo = { prestadoresComCertificado: async () => empresas, ultimasConsultasAdn: async () => new Map(),
    registrarTentativaAdn: async () => { throw new ErroApp(403, 'certificado'); } };
  const servico = criarServicoTomadas({ repo, emissao: {}, pausaEntreEmpresasMs: 0 });
  const r = await servico.iniciarLote('u', { aguardar: true });
  assert.equal(r.falhas.length, 50);
  assert.equal(r.falharam, 60);
});

test('A270: o log da distribuição mascara CNPJ com letras e documentos com pontuação', async () => {
  const { p } = await contaComEmpresa('mascara@exemplo.com');
  const corpo = 'contribuinte 12ABC34501DE35, 11.222.333/0001-81, 12.ABC.345/01DE-35, 123.456.789-09 e 11222333000181';
  const { servico } = servicoCom(() => ({ tipo: 'falha', http: 400, corpo, erros: [] }));
  const log = await capturarAvisos(() => assert.rejects(servico.sincronizar(p)));
  assert.match(log, /\*\*\*/);
  assert.doesNotMatch(log, /12ABC|11\.222|12\.ABC|123\.456|11222333/);
});
