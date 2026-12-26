// Verificação em duas etapas: nenhum caminho de entrada escapa do código, e nenhum código vale duas vezes.
process.env.NODE_ENV = 'test';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, createSign } from 'node:crypto';

const { criarApp } = await import('../src/app.js');
const { base32, codigoDoPasso, passoDoCodigo } = await import('../src/security/duas-etapas.js');

const BASE = 'https://sso.govbr.teste';
const CLIENTE = { clientId: 'nota-sem-stress', clientSecret: 'segredo', redirectUri: 'https://app.exemplo/api/conta/govbr/retorno', base: BASE };
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const gov = { pedidos: new Map() };
const TITULAR = { sub: '52998224725', name: 'Maria', email: 'gov@teste.invalid', email_verified: 'true' };
async function provedor(url, opts = {}) {
  if (url === `${BASE}/jwk`) return new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] }));
  const { nonce } = gov.pedidos.get(new URLSearchParams(opts.body).get('code'));
  const s = Math.floor(Date.now() / 1000);
  const dados = [{ alg: 'RS256', kid: 'k' }, { iss: BASE, aud: CLIENTE.clientId, nonce, iat: s, exp: s + 60, ...TITULAR }].map((o) => Buffer.from(JSON.stringify(o)).toString('base64url')).join('.');
  return new Response(JSON.stringify({ id_token: `${dados}.${createSign('RSA-SHA256').update(dados).sign(privateKey).toString('base64url')}` }));
}

// Aplicativo autenticador independente do código do servidor: lê a chave em base32 do endereço, como o celular faz.
function autenticador(endereco) {
  const u = new URL(endereco);
  const bits = [...u.searchParams.get('secret')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const chave = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  return (passos = 0) => {
    const c = Buffer.alloc(8);
    c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + passos));
    const m = createHmac('sha1', chave).update(c).digest();
    const i = m[19] & 15;
    return String((((m[i] & 127) << 24) | (m[i + 1] << 16) | (m[i + 2] << 8) | m[i + 3]) % 1e6).padStart(6, '0');
  };
}
const errado = (...certos) => ['000000', '111111', '222222', '333333', '444444'].find((c) => !certos.includes(c));

let ip = 0;
function navegador(app) {
  const remoteAddress = `198.19.${ip >> 8}.${++ip % 250}`;
  const cookies = new Map();
  const pedir = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    for (const c of [r.headers['set-cookie'] || []].flat()) { const [k, v] = c.split(';')[0].split('='); if (v) cookies.set(k, v); else cookies.delete(k); }
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers };
  };
  const viaGovbr = async (urlAutorizar) => {
    const u = new URL(urlAutorizar);
    const code = `code-${Math.random()}`;
    gov.pedidos.set(code, Object.fromEntries(u.searchParams));
    return pedir('GET', `/api/conta/govbr/retorno?code=${code}&state=${u.searchParams.get('state')}`);
  };
  return { pedir, viaGovbr, cookies };
}
const SENHA = 'senha-segura-1';
const entregas = [];
async function comApp(f) {
  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, govbr: { ...CLIENTE, buscar: provedor }, entregarRecuperacao: async (r) => entregas.push(r) });
  try { await f(app, app.ctx.db); } finally { await app.close(); }
}
const logado = async (n) => (await n.pedir('GET', '/api/conta')).status === 200;
async function contaComDuasEtapas(app, email = 'dona@teste.invalid') {
  const n = navegador(app);
  const c = await n.pedir('POST', '/api/conta/cadastrar', { email, senha: SENHA });
  const { body: i } = await n.pedir('POST', '/api/conta/duas-etapas/iniciar', { senha: SENHA });
  // No fim do intervalo, o código poderia virar entre calcular e enviar.
  const resta = 30_000 - (Date.now() % 30_000);
  if (resta < 1500) await new Promise((s) => { setTimeout(s, resta + 20); });
  const app6 = autenticador(i.endereco);
  // O código que liga é o do intervalo anterior: o atual e o próximo sobram para o teste.
  const a = await n.pedir('POST', '/api/conta/duas-etapas/ativar', { codigo: app6(-1) });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  return Object.assign(n, { usuarioId: c.body.usuarioId, email, recuperacao: c.body.codigoRecuperacao, codigo: app6, reserva: a.body.codigosReserva });
}
const comSenha = async (app, email, senha = SENHA, extra = {}) => {
  const n = navegador(app);
  return Object.assign(n, { r: await n.pedir('POST', '/api/conta/entrar', { usuario: email, senha, ...extra }) });
};
const confirmar = (n, codigo) => n.pedir('POST', '/api/conta/entrar/confirmar', { codigo });

test('o código é o do padrão (RFC 6238 e RFC 4648), com 30 s de folga para cada lado', () => {
  const chave = Buffer.from('12345678901234567890');
  assert.equal(base32(chave), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for (const [s, codigo] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
    const passo = Math.floor(s / 30);
    assert.equal(codigoDoPasso(chave, passo), codigo);
    if (passo > 2) for (const [folga, aceito] of [[-60, false], [-30, true], [0, true], [30, true], [60, false]]) assert.equal(passoDoCodigo(chave, codigo, { em: (passo * 30 + folga) * 1000 }) === passo, aceito, `${s} ${folga}`);
    assert.equal(passoDoCodigo(chave, codigo, { em: s * 1000, depoisDe: passo }), null);
  }
});

test('ligar: pede a senha, só vale depois de um código certo, e derruba as sessões que entraram só com a senha', async () => comApp(async (app, db) => {
  const n = navegador(app);
  const { body: { usuarioId } } = await n.pedir('POST', '/api/conta/cadastrar', { email: 'a@teste.invalid', senha: SENHA });
  const outra = await comSenha(app, 'a@teste.invalid');
  assert.ok(await logado(outra));
  assert.equal((await n.pedir('POST', '/api/conta/duas-etapas/iniciar', { senha: 'errada' })).status, 401);
  assert.equal((await n.pedir('POST', '/api/conta/duas-etapas/ativar', { codigo: '123456' })).status, 409);
  const { body: i } = await n.pedir('POST', '/api/conta/duas-etapas/iniciar', { senha: SENHA });
  const u = new URL(i.endereco);
  assert.equal(u.protocol, 'otpauth:');
  assert.equal(decodeURIComponent(u.pathname.slice(1).split('/').pop()), 'Nota Sem Stress:a@teste.invalid');
  assert.equal(u.searchParams.get('issuer'), 'Nota Sem Stress');
  assert.equal(u.searchParams.get('secret'), i.chave);
  assert.ok(i.qr.lado >= 21 && /^M0 0h7v1h-7z/.test(i.qr.desenho));
  // Guardada só cifrada.
  const guardado = JSON.stringify(await db.all('SELECT * FROM segundo_fator'));
  assert.ok(!guardado.includes(i.chave));
  // Sem o primeiro código, a conta continua entrando só com a senha.
  assert.equal((await comSenha(app, 'a@teste.invalid')).r.body.usuarioId, usuarioId);
  const codigo = autenticador(i.endereco);
  assert.equal((await n.pedir('POST', '/api/conta/duas-etapas/ativar', { codigo: errado(codigo(-1), codigo(), codigo(1)) })).status, 422);
  const a = await n.pedir('POST', '/api/conta/duas-etapas/ativar', { codigo: codigo() });
  assert.equal(a.status, 200);
  assert.equal(new Set(a.body.codigosReserva).size, 10);
  for (const c of a.body.codigosReserva) assert.match(c, /^\d{5}-\d{5}$/);
  assert.ok(await logado(n));
  assert.ok(!await logado(outra));
  const e = (await n.pedir('GET', '/api/conta')).body.duasEtapas;
  assert.equal(e.ativa, true); assert.equal(e.codigosRestantes, 10); assert.equal(e.ultimaFalhaEm, null);
  assert.equal((await n.pedir('POST', '/api/conta/duas-etapas/iniciar', { senha: SENHA })).status, 409);
  const reservas = JSON.stringify(await db.all('SELECT * FROM codigos_reserva'));
  for (const c of a.body.codigosReserva) assert.ok(!reservas.includes(c.replace('-', '')));
  // QR lido tarde demais não liga nada.
  const m = navegador(app);
  await m.pedir('POST', '/api/conta/cadastrar', { email: 'b@teste.invalid', senha: SENHA });
  const { body: j } = await m.pedir('POST', '/api/conta/duas-etapas/iniciar', { senha: SENHA });
  await db.run('UPDATE segundo_fator SET criado_em = ? WHERE ativado_em IS NULL', new Date(Date.now() - 31 * 60_000).toISOString());
  assert.equal((await m.pedir('POST', '/api/conta/duas-etapas/ativar', { codigo: autenticador(j.endereco)() })).status, 409);
}));

test('entrar: a senha sozinha não abre a sessão nem marca o aparelho; o código abre, uma vez só', async () => comApp(async (app, db) => {
  const dona = await contaComDuasEtapas(app);
  const n = await comSenha(app, dona.email, SENHA, { lembrar: false });
  assert.deepEqual(n.r.body, { ok: true, segundaEtapa: true });
  assert.deepEqual([...n.cookies.keys()], ['nv_etapa']);
  const cookie = [n.r.headers['set-cookie']].flat()[0];
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/i); assert.match(cookie, /Path=\/api\/conta\/entrar/);
  assert.ok(!await logado(n));
  // O token da etapa não serve de sessão.
  const fingida = navegador(app);
  fingida.cookies.set('nv_sessao', n.cookies.get('nv_etapa'));
  assert.ok(!await logado(fingida));
  const codigo = dona.codigo();
  const erro = await confirmar(n, errado(dona.codigo(-1), codigo, dona.codigo(1)));
  assert.equal(erro.status, 422); assert.ok(!await logado(n));
  const ok = await confirmar(n, ` ${codigo.slice(0, 3)} ${codigo.slice(3)} `);
  assert.equal(ok.status, 200); assert.equal(ok.body.usuarioId, dona.usuarioId);
  assert.ok(await logado(n)); assert.ok(!n.cookies.has('nv_etapa'));
  assert.ok([...n.cookies.keys()].some((k) => k.startsWith('nv_ap_')));
  // "Manter conectado" desmarcado na senha continua valendo depois do código.
  assert.equal((await db.get('SELECT lembrar FROM sessoes ORDER BY criado_em DESC LIMIT 1')).lembrar, 0);
  // O mesmo código, visto por cima do ombro, não entra de novo.
  const espiao = await comSenha(app, dona.email);
  assert.equal((await confirmar(espiao, codigo)).status, 422);
  assert.ok(!await logado(espiao));
  assert.ok((await dona.pedir('GET', '/api/conta')).body.duasEtapas.ultimaFalhaEm);
  const acoes = (await db.all("SELECT acao, detalhes FROM auditoria WHERE usuario_id = ? AND acao IN ('conta.entrada','conta.codigo_errado') ORDER BY id", dona.usuarioId));
  assert.deepEqual(acoes.map((a) => a.acao), ['conta.codigo_errado', 'conta.entrada', 'conta.codigo_errado']);
  assert.ok(!JSON.stringify(acoes).includes(codigo));
  // Sem ter passado pela senha, com etapa vencida ou de formato estranho: recomeça.
  assert.equal((await confirmar(navegador(app), dona.codigo(1))).body.codigo, 'ETAPA_EXPIRADA');
  await db.run("UPDATE entradas_pendentes SET expira_em = '2020-01-01T00:00:00.000Z'");
  assert.equal((await confirmar(espiao, dona.codigo(1))).status, 409);
  for (const estranho of [undefined, null, 123456, ['123456'], { a: 1 }, '', '12345', '1'.repeat(500)]) assert.equal((await confirmar(await comSenha(app, dona.email), estranho)).status, 422);
}));

test('dois pedidos ao mesmo tempo com o mesmo código abrem uma sessão só', async () => comApp(async (app) => {
  const dona = await contaComDuasEtapas(app);
  for (const codigo of [dona.codigo(), dona.reserva[0]]) {
    const ns = await Promise.all([1, 2, 3, 4].map(() => comSenha(app, dona.email)));
    const rs = await Promise.all(ns.map((n) => confirmar(n, codigo)));
    assert.equal(rs.filter((r) => r.status === 200).length, 1, codigo.length === 6 ? 'autenticador' : 'reserva');
  }
}));

test('código de reserva: entra sem o celular, vale uma vez e é só daquela conta', async () => comApp(async (app) => {
  const dona = await contaComDuasEtapas(app);
  const vizinha = await contaComDuasEtapas(app, 'vizinha@teste.invalid');
  const v = await comSenha(app, vizinha.email);
  assert.equal((await confirmar(v, dona.reserva[0])).status, 422);
  const n = await comSenha(app, dona.email);
  const ok = await confirmar(n, dona.reserva[0]);
  assert.equal(ok.status, 200); assert.equal(ok.body.codigosRestantes, 9);
  assert.equal((await confirmar(await comSenha(app, dona.email), dona.reserva[0])).status, 422);
  // Trocar os códigos pede senha e código; os antigos deixam de valer.
  const pedir = (corpo) => n.pedir('POST', '/api/conta/duas-etapas/codigos', corpo);
  assert.equal((await pedir({ senha: SENHA })).status, 422);
  assert.equal((await pedir({ senha: 'errada', codigo: dona.codigo() })).status, 401);
  const novos = await pedir({ senha: SENHA, codigo: dona.codigo() });
  assert.equal(novos.body.codigosReserva.length, 10);
  assert.equal((await confirmar(await comSenha(app, dona.email), dona.reserva[1])).status, 422);
  assert.equal((await confirmar(await comSenha(app, dona.email), novos.body.codigosReserva[0])).status, 200);
}));

test('recuperar a senha (link ou código) não escapa da segunda etapa e mata entradas pela metade', async () => comApp(async (app, db) => {
  const dona = await contaComDuasEtapas(app);
  const pelaMetade = await comSenha(app, dona.email);
  const r = await dona.pedir('POST', '/api/conta/redefinir-codigo', { usuario: dona.email, codigo: dona.recuperacao, senha: 'nova-senha-2' });
  assert.equal(r.status, 200);
  assert.equal((await confirmar(pelaMetade, dona.codigo())).status, 409);
  const n = await comSenha(app, dona.email, 'nova-senha-2');
  assert.deepEqual(n.r.body, { ok: true, segundaEtapa: true }); assert.ok(!await logado(n));
  await navegador(app).pedir('POST', '/api/conta/recuperar', { usuario: dona.email });
  for (let i = 0; i < 50 && !entregas.some((e) => e.email === dona.email); i++) await new Promise((s) => { setTimeout(s, 10); });
  await navegador(app).pedir('POST', '/api/conta/redefinir', { token: entregas.at(-1).token, senha: 'nova-senha-3' });
  const m = await comSenha(app, dona.email, 'nova-senha-3');
  assert.equal(m.r.body.segundaEtapa, true);
  assert.equal((await confirmar(m, dona.codigo())).status, 200);
  // Trocar a senha logado também derruba quem parou no código; um QR não confirmado some junto.
  const parado = await comSenha(app, dona.email, 'nova-senha-3');
  assert.equal((await m.pedir('POST', '/api/conta/senha', { senhaAtual: 'nova-senha-3', senhaNova: SENHA })).status, 200);
  assert.equal((await confirmar(parado, dona.codigo(1))).status, 409);
  assert.equal((await m.pedir('GET', '/api/conta')).body.duasEtapas.ativa, true);
  const b = navegador(app);
  await b.pedir('POST', '/api/conta/cadastrar', { email: 'b@teste.invalid', senha: SENHA });
  await b.pedir('POST', '/api/conta/duas-etapas/iniciar', { senha: SENHA });
  await b.pedir('POST', '/api/conta/senha', { senhaAtual: SENHA, senhaNova: 'outra-senha-9' });
  assert.equal((await db.get('SELECT count(*) AS n FROM segundo_fator WHERE ativado_em IS NULL')).n, 0);
}));

test('gov.br: substitui a senha, não o código', async () => comApp(async (app) => {
  const dona = await contaComDuasEtapas(app);
  const { body: v } = await dona.pedir('POST', '/api/conta/govbr/vincular', { senha: SENHA });
  assert.match((await dona.viaGovbr(v.url)).headers.location, /govbr=vinculado/);
  const n = navegador(app);
  const volta = await n.viaGovbr((await n.pedir('GET', '/api/conta/govbr/entrar')).headers.location);
  assert.equal(volta.headers.location, '/#/entrar?etapa=codigo');
  assert.ok(!await logado(n));
  assert.equal((await confirmar(n, dona.codigo())).status, 200);
  assert.ok(await logado(n));
  // Conta que só entra pelo gov.br não tem senha para confirmar: não liga por aqui.
  await dona.pedir('DELETE', '/api/conta', { senha: SENHA });
  const s = navegador(app);
  await s.viaGovbr((await s.pedir('GET', '/api/conta/govbr/entrar')).headers.location);
  assert.ok(await logado(s));
  assert.equal((await s.pedir('POST', '/api/conta/duas-etapas/iniciar', {})).status, 409);
}));

test('chute: 10 erros em 15 minutos e 20 por dia; o aparelho de sempre e o código de reserva continuam abrindo', async () => comApp(async (app, db) => {
  const dona = await contaComDuasEtapas(app);
  // Aparelho onde a pessoa já entrou por completo.
  const casa = await comSenha(app, dona.email);
  await confirmar(casa, dona.reserva[0]);
  await casa.pedir('POST', '/api/conta/sair', {});
  const ruim = errado(dona.codigo(-1), dona.codigo(), dona.codigo(1), dona.codigo(2));
  const chutar = async (quantos) => {
    const n = await comSenha(app, dona.email);
    const st = [];
    for (let i = 0; i < quantos; i++) st.push((await confirmar(n, ruim)).status);
    return st;
  };
  assert.deepEqual(await chutar(11), [...Array(10).fill(422), 429]);
  // Outra entrada, de outro lugar, não ganha tentativas novas; e nem o código certo passa.
  const novo = await comSenha(app, dona.email);
  assert.equal((await confirmar(novo, dona.codigo())).status, 429);
  // Passados os 15 minutos, sobram só os 10 que faltam para o teto do dia.
  const quinze = Date.now() + 16 * 60_000;
  await db.run('DELETE FROM limites_conta WHERE ate_ms < ?', quinze);
  assert.deepEqual(await chutar(10), Array(10).fill(422));
  await db.run('DELETE FROM limites_conta WHERE ate_ms < ?', quinze);
  const teto = await confirmar(novo, dona.codigo());
  assert.equal(teto.status, 429); assert.match(teto.body.erro, /código de reserva/);
  assert.equal((await confirmar(novo, dona.reserva[1])).status, 200);
  assert.equal((await casa.pedir('POST', '/api/conta/entrar', { usuario: dona.email, senha: SENHA })).body.segundaEtapa, true);
  assert.equal((await confirmar(casa, dona.codigo())).status, 200);
}));

test('desligar pede senha e código; excluir a conta leva tudo; uma conta não mexe na outra', async () => comApp(async (app, db) => {
  const dona = await contaComDuasEtapas(app);
  const vizinha = await contaComDuasEtapas(app, 'vizinha@teste.invalid');
  const desligar = (corpo) => dona.pedir('POST', '/api/conta/duas-etapas/desligar', corpo);
  assert.equal((await desligar({ senha: SENHA })).status, 422);
  assert.equal((await desligar({ codigo: dona.codigo() })).status, 401);
  assert.equal((await desligar({ senha: SENHA, codigo: vizinha.reserva[0] })).status, 422);
  assert.equal((await desligar({ senha: SENHA, codigo: dona.codigo() })).status, 200);
  assert.deepEqual((await dona.pedir('GET', '/api/conta')).body.duasEtapas, { ativa: false });
  assert.equal((await desligar({ senha: SENHA, codigo: dona.codigo(1) })).status, 409);
  assert.ok(await logado(await comSenha(app, dona.email)));
  assert.equal((await comSenha(app, vizinha.email)).r.body.segundaEtapa, true);
  assert.equal((await db.get('SELECT count(*) AS n FROM codigos_reserva')).n, 10);
  assert.equal((await vizinha.pedir('DELETE', '/api/conta', { senha: SENHA })).status, 200);
  for (const t of ['segundo_fator', 'codigos_reserva', 'entradas_pendentes']) assert.equal((await db.get(`SELECT count(*) AS n FROM ${t}`)).n, 0, t);
  for (const rota of ['iniciar', 'ativar', 'desligar', 'codigos']) assert.equal((await navegador(app).pedir('POST', `/api/conta/duas-etapas/${rota}`, { senha: SENHA })).status, 401, rota);
}));
