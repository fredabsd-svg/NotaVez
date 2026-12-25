// Auditoria do e-mail das notas: senha SMTP não segue para outro servidor, "Para" só com o cadastro atual, IA não sai
// sozinha com a chave do servidor, resultado incerto, token renovado/revogado, remetente com pontuação e servidor hostil.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
process.env.NOTAVEZ_TIMEOUT_SEFIN_MS = '1500';
process.env.NOTAVEZ_IA_PROVEDOR = 'anthropic';
process.env.NOTAVEZ_IA_CHAVE = 'sk-ant-do-servidor-123456';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import forge from 'node-forge';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const smtp = await import('../src/security/smtp.js');
const { fatosDaNota } = await import('../src/email/nota.js');
const { criarOAuthEmail } = await import('../src/email/oauth.js');
const { criarServicoEmail } = await import('../src/email/servico.js');

const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
const chaveTls = forge.pki.rsa.generateKeyPair(2048);
const certTls = (() => {
  const c = forge.pki.createCertificate();
  c.publicKey = chaveTls.publicKey; c.serialNumber = '01';
  c.validity.notBefore = new Date(Date.now() - 86400_000); c.validity.notAfter = new Date(Date.now() + 86400_000);
  c.setSubject([{ name: 'commonName', value: 'localhost' }]); c.setIssuer([{ name: 'commonName', value: 'localhost' }]);
  c.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }]);
  c.sign(chaveTls.privateKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(c);
})();
const opcoesTls = { cert: certTls, key: forge.pki.privateKeyToPem(chaveTls.privateKey) };

// Servidor SMTP mínimo: `final` é a resposta depois da mensagem (null = recebe tudo e fica calado).
async function servidor(final, saudacao = (s) => s.write('220 oi\r\n')) {
  const recebidas = [];
  const soquetes = new Set();
  const srv = tls.createServer(opcoesTls, (s) => {
    soquetes.add(s); s.on('error', () => {});
    let buffer = ''; let dados = null;
    saudacao(s);
    s.on('data', (d) => {
      buffer += d.toString();
      let i;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const l = buffer.slice(0, i); buffer = buffer.slice(i + 2);
        if (dados !== null) {
          if (l === '.') { recebidas.push(dados); dados = null; if (final) s.write(`${final}\r\n`); } else dados += `${l}\r\n`;
        } else if (l === 'DATA') { dados = ''; s.write('354 envie\r\n'); } else s.write('250 ok\r\n');
      }
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { porta: srv.address().port, recebidas, fechar: () => { for (const s of soquetes) s.destroy(); return new Promise((ok) => srv.close(ok)); } };
}
const base = (porta) => ({ host: 'localhost', porta, de: 'a@b.test', para: ['c@d.test'], assunto: 'x', texto: 'y', ca: certTls, permitirRedeLocal: true });

// ------------------------------------------------------------------ SMTP
test('A183: remetente com vírgula, parênteses, dois-pontos ou aspas vai entre aspas', () => {
  const de = (nomeRemetente) => /^From: (.*)$/m.exec(smtp.montarMensagem({ de: 'a@b.test', nomeRemetente, para: ['c@d.test'], assunto: 'x', texto: 'y' }))[1].trim();
  assert.equal(de('Silva, Souza & Cia (Contabil)'), '"Silva, Souza & Cia (Contabil)" <a@b.test>');
  assert.equal(de('A: "B" \\ c@d'), '"A: \\"B\\" \\\\ c@d" <a@b.test>');
  assert.equal(de('Estudio Web'), '"Estudio Web" <a@b.test>');
  assert.equal(de(''), '<a@b.test>');
});

test('A186: sem resposta depois da mensagem é resultado incerto; recusa explícita continua sendo recusa', async () => {
  const mudo = await servidor(null);
  const recusa = await servidor('554 recusada');
  try {
    await assert.rejects(smtp.enviarEmail({ ...base(mudo.porta), timeoutMs: 800 }), (e) => e.etapa === 'incerto' && /pode|Não sabemos/.test(e.message));
    assert.equal(mudo.recebidas.length, 1);
    await assert.rejects(smtp.enviarEmail(base(recusa.porta)), (e) => e.etapa === 'envio' && /recusou a mensagem/.test(e.message));
  } finally { await mudo.fechar(); await recusa.fechar(); }
});

test('A185: resposta sem fim, respostas em excesso e conversa a conta-gotas são cortadas', { timeout: 20_000 }, async () => {
  const semFim = await servidor(null, (s) => { const t = setInterval(() => s.write('x'.repeat(8000)), 5); s.on('close', () => clearInterval(t)); });
  const enxurrada = await servidor(null, (s) => { const t = setInterval(() => s.write('220 oi\r\n'.repeat(100)), 5); s.on('close', () => clearInterval(t)); });
  const gotas = await servidor(null, (s) => { s.write('220-oi\r\n'); const t = setInterval(() => s.write('220-mais\r\n'), 200); s.on('close', () => clearInterval(t)); });
  try {
    await assert.rejects(smtp.enviarEmail({ ...base(semFim.porta), timeoutMs: 5000 }), /conexão|inválida/i);
    await assert.rejects(smtp.enviarEmail({ ...base(enxurrada.porta), timeoutMs: 5000 }));
    const inicio = Date.now();
    await assert.rejects(smtp.enviarEmail({ ...base(gotas.porta), timeoutMs: 5000, prazoTotalMs: 1500 }));
    assert.ok(Date.now() - inicio < 5000);
  } finally { await semFim.fechar(); await enxurrada.fechar(); await gotas.fechar(); }
});

test('A257: código 1 com CSLL retida não é chamado só de PIS/COFINS', () => {
  const xml = '<NFSe><infNFSe Id="NFS1"><valores/><DPS><infDPS><valores><vServPrest><vServ>1000.00</vServ></vServPrest><trib><tribFed><piscofins><vPis>6.50</vPis><vCofins>30.00</vCofins><tpRetPisCofins>1</tpRetPisCofins></piscofins><vRetCSLL>10.00</vRetCSLL></tribFed></trib></valores></infDPS></DPS></infNFSe></NFSe>';
  const f = fatosDaNota(xml, { prestador: {} });
  assert.deepEqual(f.retencao.itens.map((i) => i.tributo), ['PIS/COFINS/CSLL']);
});

// ------------------------------------------------------------------ OAuth
const resp = (status, corpo) => new Response(JSON.stringify(corpo), { status });
const CRED = { microsoft: { clientId: 'id', clientSecret: 's' }, google: { clientId: 'id', clientSecret: 's' } };
const msg = { para: ['c@d.test'], assunto: 'a', texto: 't' };

test('A116: 401 no envio renova o token e repete uma vez, guardando o refresh token novo', async () => {
  let tokens = 0; let envios = 0; const guardados = [];
  const oauth = criarOAuthEmail({ credenciais: CRED, fetch: async (url) => {
    if (url.includes('/token')) { tokens++; return resp(200, { access_token: `a${tokens}`, expires_in: 3600, refresh_token: `rt${tokens + 1}` }); }
    envios++;
    return envios === 1 ? resp(401, {}) : new Response(null, { status: 202 });
  } });
  await oauth.enviar({ tipo: 'microsoft', refreshToken: 'rt1' }, msg, { aoRenovar: (novo, anterior) => guardados.push([anterior, novo]) });
  assert.equal(tokens, 2);
  assert.equal(envios, 2);
  assert.deepEqual(guardados, [['rt1', 'rt2'], ['rt2', 'rt3']]);
});

test('A258: segredo do app inválido não manda a pessoa reconectar; A186: sem resposta no envio é incerto', async () => {
  const com = (fetch) => criarOAuthEmail({ credenciais: CRED, fetch });
  const cfg = { tipo: 'microsoft', refreshToken: 'x' };
  await assert.rejects(com(async () => resp(401, { error: 'invalid_client' })).acesso(cfg), (e) => e.status !== 409 && e.extra.codigo === 'EMAIL_OAUTH_INDISPONIVEL');
  await assert.rejects(com(async () => resp(400, { error: 'invalid_grant' })).acesso(cfg), (e) => e.extra.codigo === 'EMAIL_RECONECTAR');
  const cai = com(async (url) => { if (url.includes('/token')) return resp(200, { access_token: 'a' }); throw new Error('timeout'); });
  await assert.rejects(cai.enviar(cfg, msg), (e) => e.extra.codigo === 'EMAIL_INCERTO');
  const gateway = com(async (url) => (url.includes('/token') ? resp(200, { access_token: 'a' }) : resp(504, {})));
  await assert.rejects(gateway.enviar({ ...cfg, refreshToken: 'y' }, msg), (e) => e.extra.codigo === 'EMAIL_INCERTO');
});

// ------------------------------------------------------------------ app
let sefin; let app; let falhaEnvio = null; const enviados = []; const chamadasIa = [];
before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca, timeoutMs: 1500 }),
    chamarIa: async (o) => { chamadasIa.push(o); return { texto: '{"servicos": "serviços de sites"}', chamadas: [], fim: 'fim', nativo: null, modeloUsado: 'm' }; },
    enviarEmail: async (o) => { if (falhaEnvio) throw falhaEnvio; enviados.push(o); } });
});
after(async () => { await app.close(); await sefin.fechar(); });

let ips = 0;
async function conta(email) {
  const remoteAddress = `198.51.100.${++ips}`;
  let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    let body; try { body = r.json(); } catch { body = r.body; }
    return { status: r.statusCode, body };
  };
  assert.equal((await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' })).status, 200);
  const usuarioId = (await app.ctx.db.get('SELECT id FROM usuarios WHERE email = ?', email)).id;
  return { api, usuarioId };
}
const SMTP = { host: 'smtp.exemplo.test', porta: 465, seguranca: 'ssl', usuario: 'eu@estudio.test', senha: 'segredo', remetenteEmail: 'eu@estudio.test' };

test('A024: a senha guardada não vai para outro servidor nem para outro usuário', async () => {
  const { api } = await conta('senha@exemplo.test');
  assert.equal((await api('PUT', '/api/email/config', SMTP)).status, 200);
  for (const troca of [{ host: 'smtp.atacante.test' }, { usuario: 'outro@estudio.test' }]) {
    const r = await api('PUT', '/api/email/config', { ...SMTP, ...troca, senha: '' });
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.match(r.body.campos.senha, /Digite a senha de novo/);
  }
  assert.equal((await api('PUT', '/api/email/config', { ...SMTP, porta: 587, seguranca: 'starttls', senha: '' })).status, 200);
});

test('A119 e A259: renovação não ressuscita a conta desconectada; Google só é revogado pela última conta', async () => {
  const a = await conta('um@exemplo.test'); const b = await conta('dois@exemplo.test');
  const revogados = []; let noMeio = async () => {};
  const email = criarServicoEmail(app.ctx, { oauth: { revogar: async (c) => revogados.push(c.refreshToken),
    enviar: async (c, m, { aoRenovar }) => { await noMeio(); await aoRenovar('rt-novo', c.refreshToken); } } });
  const ms = { provedor: 'microsoft', conta: 'x@outlook.test', refreshToken: 'rt-velho' };
  await email.conectarOAuth(a.usuarioId, ms);
  noMeio = () => email.removerConfig(a.usuarioId);
  await email.testar(a.usuarioId);
  assert.equal((await email.configPublica(a.usuarioId)).configurado, false);
  await email.conectarOAuth(a.usuarioId, ms);
  noMeio = () => email.salvarPreferencias(a.usuarioId, { responderPara: 'novo@estudio.test' });
  await email.testar(a.usuarioId);
  assert.equal((await email.configPublica(a.usuarioId)).responderPara, 'novo@estudio.test');

  await email.conectarOAuth(a.usuarioId, { provedor: 'google', conta: 'fin@gmail.test', refreshToken: 'g-a' });
  await email.conectarOAuth(b.usuarioId, { provedor: 'google', conta: 'fin@gmail.test', refreshToken: 'g-b' });
  revogados.length = 0;
  await email.removerConfig(a.usuarioId);
  assert.deepEqual(revogados, []);
  await email.removerConfig(b.usuarioId);
  assert.deepEqual(revogados, ['g-b']);
});

async function contaComNota(login) {
  const c = await conta(login);
  const { api } = c;
  assert.equal((await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', nome: 'ESTUDIO WEB LTDA', municipioIbge: '3550308', opSimpNac: '3', regApTribSN: '1', pTotTribSN: '6,00', aliqIssSN: '2,00' })).status, 200);
  assert.equal((await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true })).status, 200);
  const dados = { documento: '11.444.777/0001-61', nome: 'PADARIA CENTRAL LTDA', email: 'antigo@padaria.test',
    endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '100', bairro: 'Sé' } };
  const cli = (await api('POST', '/api/clientes', dados)).body.cliente;
  const serv = (await api('POST', '/api/servicos', { apelido: 'Site', cTribNac: '010101', descricao: 'Manutenção de site', valorPadrao: '100,00' })).body.servico;
  const n = (await api('POST', '/api/notas', { rascunho: { clienteId: cli.id, servicoId: serv.id, competencia: '2026-10-31' } })).body.nota;
  const v = await api('POST', `/api/notas/${n.id}/validar`);
  const e = await api('POST', `/api/notas/${n.id}/emitir`, { versao: v.body.versao, revisao: v.body.revisao });
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body).slice(0, 400));
  const atualizado = await api('PUT', `/api/clientes/${cli.id}`, { ...dados, email: 'novo@padaria.test' });
  assert.equal(atualizado.status, 200, JSON.stringify(atualizado.body));
  return { ...c, nota: e.body.nota };
}

test('A120, A121, A186: "Para" do cadastro atual, IA não sai com a chave do servidor, envio incerto fica marcado', async () => {
  const { api, nota } = await contaComNota('nota@exemplo.test');
  const prep = (await api('GET', `/api/notas/${nota.id}/email`)).body;
  assert.deepEqual(prep.para, ['novo@padaria.test']);
  assert.deepEqual(prep.sugestoes, ['antigo@padaria.test']);
  assert.equal(prep.ia.naAbertura, false);

  chamadasIa.length = 0;
  const texto = await api('POST', `/api/notas/${nota.id}/email/texto`, {});
  assert.equal(texto.status, 200);
  assert.equal(chamadasIa.length, 0, 'com a chave do servidor nada vai à IA sem pedido');
  assert.equal((await api('PUT', '/api/ia/config', { provedor: 'anthropic', modelo: 'claude-opus-5-5', chave: 'sk-ant-da-conta-123456' })).status, 200);
  assert.equal((await api('GET', `/api/notas/${nota.id}/email`)).body.ia.naAbertura, true);
  await api('POST', `/api/notas/${nota.id}/email/texto`, {});
  assert.equal(chamadasIa.length, 1);

  assert.equal((await api('PUT', '/api/email/config', SMTP)).status, 200);
  falhaEnvio = new smtp.ErroSmtp(smtp.MSG_ENVIO_INCERTO, { etapa: 'incerto' });
  const teste = await api('POST', '/api/email/config/testar', {});
  assert.match(teste.body.erro, /não confirmou o teste/);
  assert.doesNotMatch(teste.body.erro, /cliente/);
  const r = await api('POST', `/api/notas/${nota.id}/email`, { para: ['novo@padaria.test'], assunto: 'a', corpo: 'b' });
  falhaEnvio = null;
  assert.equal(r.status, 502);
  assert.equal(r.body.codigo, 'EMAIL_INCERTO');
  assert.equal((await api('GET', `/api/notas/${nota.id}/email`)).body.envios[0].situacao, 'incerto');
  assert.deepEqual((await api('GET', `/api/notas/${nota.id}`)).body.nota.emails, [], 'a nota não diz que foi enviada');
});
