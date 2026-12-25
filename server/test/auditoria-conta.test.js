// Auditoria, frente "conta": senha, sessões, recuperação, vínculo gov.br, limites de tentativa e trilha.
process.env.NODE_ENV = 'test';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';

const { criarApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');

const BASE = 'https://sso.govbr.teste';
const CLIENTE = { clientId: 'nota-sem-stress', clientSecret: 'segredo', redirectUri: 'https://app.exemplo/api/conta/govbr/retorno', base: BASE };
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const gov = { pedidos: new Map(), titular: null };
async function provedor(url, opts = {}) {
  if (url === `${BASE}/jwk`) return new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] }));
  const pedido = gov.pedidos.get(new URLSearchParams(opts.body).get('code'));
  const agora = Math.floor(Date.now() / 1000);
  const dados = [{ alg: 'RS256', kid: 'k' }, { iss: BASE, aud: CLIENTE.clientId, nonce: pedido.nonce, iat: agora, exp: agora + 60, ...gov.titular }]
    .map((o) => Buffer.from(JSON.stringify(o)).toString('base64url')).join('.');
  return new Response(JSON.stringify({ id_token: `${dados}.${createSign('RSA-SHA256').update(dados).sign(privateKey).toString('base64url')}` }));
}

function cpf(base) {
  const d = String(base).split('').map(Number);
  for (const n of [9, 10]) { const s = d.slice(0, n).reduce((t, x, i) => t + x * (n + 1 - i), 0); d.push((s * 10) % 11 % 10); }
  return d.join('');
}

let ip = 0;
function navegador(app) {
  const remoteAddress = `198.18.${ip >> 8}.${++ip % 250}`;
  const cookies = new Map();
  const pedir = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    for (const c of [r.headers['set-cookie'] || []].flat()) {
      const [k, v] = c.split(';')[0].split('=');
      if (v) cookies.set(k, v); else cookies.delete(k);
    }
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers };
  };
  const viaGovbr = async (urlAutorizar) => {
    const u = new URL(urlAutorizar);
    const code = `code-${Math.random()}`;
    gov.pedidos.set(code, Object.fromEntries(u.searchParams));
    return pedir('GET', `/api/conta/govbr/retorno?code=${code}&state=${u.searchParams.get('state')}`);
  };
  return { pedir, viaGovbr, cookies, entrarGovbr: async () => viaGovbr((await pedir('GET', '/api/conta/govbr/entrar')).headers.location) };
}

const entregas = [];
async function comApp(f, opcoes = {}) {
  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, govbr: { ...CLIENTE, buscar: provedor }, entregarRecuperacao: async (r) => entregas.push(r), ...opcoes });
  try { await f(app, app.ctx.db); } finally { await app.close(); }
}
const SENHA = 'senha-segura-1';
async function cadastrar(app, email, extra = {}) {
  const n = navegador(app);
  const r = await n.pedir('POST', '/api/conta/cadastrar', { email, senha: SENHA, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return Object.assign(n, { usuarioId: r.body.usuarioId, codigo: r.body.codigoRecuperacao });
}
const entrar = async (app, email, senha = SENHA) => {
  const n = navegador(app);
  const r = await n.pedir('POST', '/api/conta/entrar', { usuario: email, senha });
  return Object.assign(n, { status: r.status });
};

test('trocar a senha logado: pede a atual, encerra as outras sessões e troca o código de recuperação', async () => comApp(async (app) => {
  const dono = await cadastrar(app, 'troca@exemplo.test');
  const outro = await entrar(app, 'troca@exemplo.test');
  assert.equal((await dono.pedir('POST', '/api/conta/senha', { senhaAtual: 'errada-errada', senhaNova: 'nova-senha-99' })).status, 401);
  assert.equal((await outro.pedir('GET', '/api/conta')).status, 200);
  const r = await dono.pedir('POST', '/api/conta/senha', { senhaAtual: SENHA, senhaNova: 'nova-senha-99' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.notEqual(r.body.codigoRecuperacao, dono.codigo);
  assert.equal((await dono.pedir('GET', '/api/conta')).status, 200, 'quem trocou continua dentro');
  assert.equal((await outro.pedir('GET', '/api/conta')).status, 401);
  assert.equal((await entrar(app, 'troca@exemplo.test')).status, 401);
  assert.equal((await entrar(app, 'troca@exemplo.test', 'nova-senha-99')).status, 200);
  assert.equal((await navegador(app).pedir('POST', '/api/conta/redefinir-codigo', { usuario: 'troca@exemplo.test', codigo: dono.codigo, senha: 'do-invasor-1' })).status, 422);
}));

test('sessões abertas: lista sem IP, encerra uma ou todas as outras, e nunca a de outra conta', async () => comApp(async (app) => {
  const dono = await cadastrar(app, 'sessoes@exemplo.test');
  const a = await entrar(app, 'sessoes@exemplo.test');
  const b = await entrar(app, 'sessoes@exemplo.test');
  const vizinho = await cadastrar(app, 'vizinho@exemplo.test');
  const { sessoes } = (await dono.pedir('GET', '/api/conta/sessoes')).body;
  assert.equal(sessoes.length, 3);
  assert.equal(sessoes.filter((s) => s.atual).length, 1);
  assert.ok(sessoes.every((s) => s.criadaEm && s.ultimoUsoEm && !('ip' in s) && !('token_hash' in s)));
  const alvo = sessoes.find((s) => !s.atual).id;
  assert.equal((await vizinho.pedir('DELETE', `/api/conta/sessoes/${alvo}`)).status, 404);
  assert.equal((await dono.pedir('DELETE', `/api/conta/sessoes/${alvo}`)).status, 200);
  assert.equal([(await a.pedir('GET', '/api/conta')).status, (await b.pedir('GET', '/api/conta')).status].sort().join(), '200,401');
  assert.equal((await dono.pedir('DELETE', '/api/conta/sessoes')).body.encerradas, 1);
  assert.equal((await dono.pedir('GET', '/api/conta')).status, 200);
  assert.equal((await vizinho.pedir('GET', '/api/conta')).status, 200);
}));

test('recuperar a senha mata o código antigo, a emissão autônoma, o provedor próprio e conexões pela metade', async () => comApp(async (app, db) => {
  const dono = await cadastrar(app, 'recupera@exemplo.test');
  const ia = (provedorIa, baseUrl) => db.run('INSERT INTO ia_config (usuario_id, provedor, modelo, base_url, emissao_autonoma, atualizado_em) VALUES (?,?,?,?,1,?) ON CONFLICT (usuario_id) DO UPDATE SET provedor = excluded.provedor, base_url = excluded.base_url, emissao_autonoma = 1',
    dono.usuarioId, provedorIa, 'modelo-x', baseUrl, new Date().toISOString());
  const redefinir = async () => {
    await navegador(app).pedir('POST', '/api/conta/recuperar', { usuario: 'recupera@exemplo.test' });
    assert.equal((await navegador(app).pedir('POST', '/api/conta/redefinir', { token: entregas.at(-1).token, senha: SENHA })).status, 200);
  };
  await ia('personalizado', 'https://invasor.exemplo/v1');
  await db.run("INSERT INTO email_oauth_fluxos (token_hash, usuario_id, provedor, state, verificador_cifrado, redirect_uri, expira_em) VALUES ('f',?,'google','s','v','r','2999-01-01')", dono.usuarioId);
  await redefinir();
  assert.equal(await db.get('SELECT 1 FROM ia_config WHERE usuario_id = ?', dono.usuarioId), undefined);
  assert.equal(await db.get('SELECT 1 FROM email_oauth_fluxos WHERE usuario_id = ?', dono.usuarioId), undefined);
  assert.equal((await navegador(app).pedir('POST', '/api/conta/redefinir-codigo', { usuario: 'recupera@exemplo.test', codigo: dono.codigo, senha: 'do-invasor-1' })).status, 422);
  // Provedor conhecido fica (só perde a emissão sozinha); conhecido apontado para outro endereço sai.
  await ia('anthropic', null);
  await redefinir();
  assert.equal((await db.get('SELECT emissao_autonoma AS e FROM ia_config WHERE usuario_id = ?', dono.usuarioId)).e, 0);
  await ia('openai', 'https://invasor.exemplo/v1');
  await redefinir();
  assert.equal(await db.get('SELECT 1 FROM ia_config WHERE usuario_id = ?', dono.usuarioId), undefined);
}));

test('vincular e desvincular o gov.br pedem a senha, e um vínculo não é trocado por cima', async () => comApp(async (app) => {
  const dono = await cadastrar(app, 'vinculo@exemplo.test');
  assert.equal((await dono.pedir('POST', '/api/conta/govbr/vincular', { senha: 'errada-errada' })).status, 401);
  // Dois fluxos abertos antes do primeiro vínculo: o segundo não passa por cima.
  const f1 = (await dono.pedir('POST', '/api/conta/govbr/vincular', { senha: SENHA })).body.url;
  const cookie1 = dono.cookies.get('nv_govbr');
  const f2 = (await dono.pedir('POST', '/api/conta/govbr/vincular', { senha: SENHA })).body.url;
  const cookie2 = dono.cookies.get('nv_govbr');
  gov.titular = { sub: cpf('101202303') };
  dono.cookies.set('nv_govbr', cookie1);
  assert.equal((await dono.viaGovbr(f1)).headers.location, '/#/conta?govbr=vinculado');
  gov.titular = { sub: cpf('404505606') };
  dono.cookies.set('nv_govbr', cookie2);
  assert.equal((await dono.viaGovbr(f2)).headers.location, '/#/entrar?govbr=ja-vinculada');
  assert.equal((await dono.pedir('POST', '/api/conta/govbr/vincular', { senha: SENHA })).status, 409);
  assert.equal((await dono.pedir('DELETE', '/api/conta/govbr')).status, 401);
  assert.equal((await dono.pedir('DELETE', '/api/conta/govbr', { senha: SENHA })).status, 200);
}));

test('conta criada pelo gov.br com e-mail é "sem senha": não desvincula; autenticação antiga não exclui', async () => comApp(async (app, db) => {
  gov.titular = { sub: cpf('707808909'), email: 'sogov@exemplo.test', email_verified: true };
  const n = navegador(app);
  await n.entrarGovbr();
  const conta = (await n.pedir('GET', '/api/conta')).body;
  assert.equal(conta.semSenha, true);
  assert.equal((await n.pedir('DELETE', '/api/conta/govbr', { senha: 'qualquer-coisa' })).status, 409);
  const ini = (await n.pedir('POST', '/api/conta/govbr/excluir', {})).body.url;
  assert.equal(new URL(ini).searchParams.get('prompt'), 'login');
  gov.titular = { ...gov.titular, auth_time: Math.floor(Date.now() / 1000) - 3600 };
  assert.equal((await n.viaGovbr(ini)).headers.location, '/#/conta?govbr=reautenticar');
  assert.ok(await db.get('SELECT 1 FROM usuarios WHERE id = ?', conta.usuarioId));
  gov.titular = { ...gov.titular, auth_time: Math.floor(Date.now() / 1000) };
  assert.match((await n.viaGovbr((await n.pedir('POST', '/api/conta/govbr/excluir', {})).body.url)).headers.location, /govbr=excluida/);
  // Quem cria a senha pela recuperação deixa de ser "sem senha", mesmo vinculando de novo.
  gov.titular = { sub: cpf('121314151'), email: 'vira@exemplo.test', email_verified: true };
  const m = navegador(app);
  await m.entrarGovbr();
  await m.pedir('POST', '/api/conta/recuperar', { usuario: 'vira@exemplo.test' });
  await m.pedir('POST', '/api/conta/redefinir', { token: entregas.at(-1).token, senha: SENHA });
  const d = await entrar(app, 'vira@exemplo.test');
  await d.viaGovbr((await d.pedir('POST', '/api/conta/govbr/vincular', { senha: SENHA })).body.url);
  const depois = (await d.pedir('GET', '/api/conta')).body;
  assert.equal(depois.govbr, true);
  assert.equal(depois.semSenha, false);
}));

test('rajada paralela não passa do teto de tentativas; grafia e tipo do usuário não criam contador novo', async () => comApp(async (app) => {
  await cadastrar(app, 'rajada@exemplo.test', { documento: cpf('161718192') });
  const tentar = (usuario, remoteAddress) => app.inject({ method: 'POST', url: '/api/conta/entrar', remoteAddress, headers: { 'x-notavez': '1' }, payload: { usuario, senha: 'errada-errada' } }).then((r) => r.statusCode);
  assert.equal(await tentar(['rajada@exemplo.test'], '203.0.113.9'), 422);
  // Vários IPs ao mesmo tempo: o teto da conta (100) vale.
  const status = await Promise.all(Array.from({ length: 140 }, (_, i) => tentar('rajada@exemplo.test', `203.0.113.${10 + (i % 14)}`)));
  assert.equal(status.filter((s) => s === 401).length, 100, `${status.filter((s) => s === 401).length} passaram`);
  assert.equal(status.filter((s) => s === 429).length, 40);
  // Outras grafias do mesmo CPF caem no mesmo contador por IP.
  await cadastrar(app, 'grafia@exemplo.test', { documento: cpf('262728293') });
  const n = cpf('262728293').replace(/\D/g, '');
  const grafias = [n, `CPF ${n}`, `${n.slice(0, 3)}.${n.slice(3, 6)}.${n.slice(6, 9)}-${n.slice(9)}`, ` ${n} `];
  const vistas = [];
  for (let i = 0; i < 20; i++) vistas.push(await tentar(grafias[i % grafias.length], '203.0.113.200'));
  assert.deepEqual(vistas, Array.from({ length: 20 }, (_, i) => (i < 15 ? 401 : 429)));
  // CPF com letras sobrando não é o CPF: não alcança a conta nem com a senha certa (não há como driblar o contador).
  const comLetra = await app.inject({ method: 'POST', url: '/api/conta/entrar', remoteAddress: '203.0.113.201', headers: { 'x-notavez': '1' }, payload: { usuario: `${n}A`, senha: SENHA } });
  assert.equal(comLetra.statusCode, 401);
}));

test('logins corretos não gastam o limite, e o limite de requisições não guarda hash sem chave', async () => comApp(async (app, db) => {
  await cadastrar(app, 'certos@exemplo.test');
  for (let i = 0; i < 4; i++) assert.equal((await entrar(app, 'certos@exemplo.test')).status, 200);
  assert.equal((await db.get('SELECT COALESCE(SUM(quantidade), 0)::int AS n FROM limites_conta WHERE quantidade > 0 AND chave_hash NOT IN (SELECT chave_hash FROM limites_conta WHERE quantidade = 1)')).n, 0);
  const { createHash } = await import('node:crypto');
  await navegador(app).pedir('POST', '/api/conta/recuperar', { usuario: 'certos@exemplo.test' });
  assert.equal(await db.get('SELECT 1 FROM limites_requisicoes WHERE chave = ?', createHash('sha256').update('conta:/api/conta/recuperar:certos@exemplo.test').digest('hex')), undefined);
}));

test('recuperar não espera o envio do e-mail (o tempo não denuncia a conta)', async () => {
  let soltar;
  const preso = new Promise((ok) => { soltar = ok; });
  await comApp(async (app) => {
    await cadastrar(app, 'tempo@exemplo.test');
    const r = await Promise.race([navegador(app).pedir('POST', '/api/conta/recuperar', { usuario: 'tempo@exemplo.test' }), new Promise((ok) => setTimeout(() => ok({ status: 'preso' }), 3000))]);
    soltar();
    assert.equal(r.status, 200);
  }, { entregarRecuperacao: async () => preso });
});

test('em https o cookie de sessão é __Host-; sessão antiga migra e a nova não vale no nome antigo', async () => comApp(async (app, db) => {
  const antes = config.cookieSeguro;
  config.cookieSeguro = true;
  try {
    const n = await cadastrar(app, 'host@exemplo.test');
    const token = n.cookies.get('__Host-nv_sessao');
    assert.ok(token);
    assert.equal(n.cookies.get('nv_sessao'), undefined);
    const plantado = await app.inject({ url: '/api/conta', headers: { cookie: `nv_sessao=${token}` } });
    assert.equal(plantado.statusCode, 401, 'sessão nova não é aceita pelo nome antigo');
    await db.run('UPDATE sessoes SET cookie_novo = 0');
    const migra = await app.inject({ url: '/api/conta', headers: { cookie: `nv_sessao=${token}` } });
    assert.equal(migra.statusCode, 200);
    assert.ok([migra.headers['set-cookie']].flat().some((c) => c.startsWith(`__Host-nv_sessao=${token}`) && /Secure/.test(c)));
    const sair = await n.pedir('POST', '/api/conta/sair');
    assert.ok([sair.headers['set-cookie']].flat().some((c) => /^__Host-nv_sessao=;.*Secure/.test(c)));
    assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM sessoes')).n, 0);
  } finally { config.cookieSeguro = antes; }
}));

// Em https o nome do cookie muda: uma rota que o leia pelo nome antigo funciona nos testes e falha só em produção.
test('nenhuma rota lê o cookie da sessão pelo nome: todas usam req.tokenSessao', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const raiz = new URL('../src/', import.meta.url);
  for (const f of (await readdir(raiz, { recursive: true })).filter((x) => x.endsWith('.js') && !x.endsWith('security/autenticacao.js'))) {
    assert.doesNotMatch(await readFile(new URL(f, raiz), 'utf8'), /cookies\??\.?\[(COOKIE|'nv_sessao')\]|cookies\.nv_sessao/, f);
  }
});

test('editar rascunho e mexer em serviços fica na trilha, sem uma linha por toque', async () => comApp(async (app, db) => {
  const n = await cadastrar(app, 'trilha@exemplo.test');
  const p = await n.pedir('PUT', '/api/perfil', { tipoDocumento: 'CNPJ', documento: '11222333000181', nome: 'Empresa Teste', municipioIbge: '1721000', opSimpNac: '2' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const s = await n.pedir('POST', '/api/servicos', { apelido: 'Manutenção', cTribNac: '010101', descricao: 'Serviço de teste' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  await n.pedir('PUT', `/api/servicos/${s.body.servico.id}`, { apelido: 'Manutenção 2', cTribNac: '010101', descricao: 'Serviço de teste' });
  await n.pedir('DELETE', `/api/servicos/${s.body.servico.id}`);
  const nota = (await n.pedir('POST', '/api/notas', { rascunho: { descricao: 'a', valor: '10.00' } })).body.nota;
  let versao = nota.versao;
  const salvar = async (rascunho) => {
    const r = await n.pedir('PUT', `/api/notas/${nota.id}`, { versao, rascunho: { ...nota.rascunho, ...rascunho } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    versao = r.body.nota.versao;
  };
  for (const d of ['ab', 'abc', 'abcd']) await salvar({ descricao: d });
  await salvar({ descricao: 'abcd', valor: '99.00' });
  await salvar({ descricao: 'abcde', valor: '98.00' });
  const linhas = await db.all("SELECT acao, detalhes FROM auditoria WHERE acao LIKE 'servico.%' OR acao = 'rascunho.editado' ORDER BY id");
  assert.deepEqual(linhas.map((l) => l.acao), ['servico.criado', 'servico.editado', 'servico.removido', 'rascunho.editado', 'rascunho.editado']);
  assert.deepEqual(JSON.parse(linhas.at(-1).detalhes).campos.sort(), ['descricao', 'valor']);
  assert.doesNotMatch(JSON.stringify(linhas), /abcd|99/);
  // A edição feita pelo assistente também fica registrada.
  const { criarFerramentas } = await import('../src/ia/ferramentas.js');
  const empresa = await app.ctx.repo.prestadorDoUsuarioPorId(n.usuarioId, (await db.get('SELECT id FROM prestadores WHERE usuario_id = ?', n.usuarioId)).id);
  const assistente = criarFerramentas({ app: app.ctx, usuario: { id: n.usuarioId }, empresaPadrao: empresa, ip: '198.18.0.1', pendentes: [] });
  await assistente('alterar_rascunho', { notaId: nota.id, valor: '55.00' });
  const ultima = await db.get("SELECT detalhes FROM auditoria WHERE acao = 'rascunho.editado' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(JSON.parse(ultima.detalhes), { via: 'ia', campos: ['valor'] });
}));

test('excluir a conta revoga a autorização do Google', async () => {
  const chamadas = [];
  await comApp(async (app) => {
    const n = await cadastrar(app, 'google@exemplo.test');
    await app.ctx.email.conectarOAuth(n.usuarioId, { provedor: 'google', conta: 'x@gmail.test', nome: 'X', refreshToken: 'token-do-google' });
    assert.equal((await n.pedir('DELETE', '/api/conta', { senha: SENHA })).status, 200);
    assert.ok(chamadas.some((c) => c.includes('/revoke')), chamadas.join());
  }, { emailOAuth: { google: { clientId: 'i', clientSecret: 's' } }, fetchEmailOAuth: async (url) => { chamadas.push(String(url)); return new Response('{}'); } });
});

test('erro do primeiro acesso diz qual campo', async () => comApp(async (app) => {
  const r = await navegador(app).pedir('POST', '/api/conta/cadastrar', { email: 'ruim', senha: SENHA });
  assert.equal(r.status, 422);
  assert.ok(r.body.campos.email);
}));
