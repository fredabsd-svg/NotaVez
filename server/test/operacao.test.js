process.env.NODE_ENV = 'test';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { abrirBanco } = await import('../src/db/banco.js');
const { criarLimites } = await import('../src/security/limites.js');
const { criarBackup, restaurarBackup } = await import('../scripts/backup.mjs');
const { cifrar, decifrar } = await import('../src/security/cripto.js');
const { criarApp } = await import('../src/app.js');

test('limites persistem após reabrir banco, expiram e não guardam chave literal', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-limites-'));
  let db;
  try {
    let tempo = 100;
    db = await abrirBanco(pasta);
    await criarLimites(db, { agora: () => tempo }).consumir('email@exemplo.com', 1, 1000);
    assert.notEqual((await db.get('SELECT chave FROM limites_requisicoes')).chave, 'email@exemplo.com');
    await db.fechar(); db = await abrirBanco(pasta);
    const limites = criarLimites(db, { agora: () => tempo });
    await assert.rejects(limites.consumir('email@exemplo.com', 1, 1000), (e) => e.status === 429);
    tempo = 1100;
    await assert.doesNotReject(limites.consumir('email@exemplo.com', 1, 1000));
  } finally { await db?.fechar(); await rm(pasta, { recursive: true, force: true }); }
});

test('backup lógico restaura dados cifrados num banco novo sem incluir a chave', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-backup-'));
  let db; let restaurado;
  try {
    db = await abrirBanco(':memory:');
    await db.run("INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES ('u1', 'a@exemplo.com', 'h', '2026-01-01')");
    await db.run("INSERT INTO prestadores (id, usuario_id, documento_cifrado, nome, criado_em, atualizado_em) VALUES ('p1', 'u1', ?, 'Empresa', '2026-01-01', '2026-01-01')", cifrar('11222333000181'));
    await db.run("INSERT INTO auditoria (acao, criado_em) VALUES ('teste', '2026-01-01')");
    const destino = join(pasta, 'snapshot');
    const manifesto = await criarBackup(db, destino);
    assert.equal(manifesto.chaveIncluida, false);
    assert.doesNotMatch(await readFile(join(destino, 'manifesto.json'), 'utf8'), /MASTER_KEY/);
    assert.doesNotMatch(await readFile(join(destino, 'prestadores.jsonl'), 'utf8'), /11222333000181/);
    await assert.rejects(criarBackup(db, destino), { code: 'EEXIST' });
    restaurado = await abrirBanco(':memory:');
    await restaurarBackup(restaurado, destino);
    assert.equal(decifrar((await restaurado.get("SELECT documento_cifrado d FROM prestadores WHERE id = 'p1'")).d), '11222333000181');
    await restaurado.run("INSERT INTO auditoria (acao, criado_em) VALUES ('depois', '2026-01-02')");
    assert.equal((await restaurado.get('SELECT count(*) n FROM auditoria')).n, 2, 'a sequência continua depois do restaurado');
  } finally { await restaurado?.fechar(); await db?.fechar(); await rm(pasta, { recursive: true, force: true }); }
});

test('IP encaminhado não contorna limite quando proxy não é confiado', async () => {
  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, proxiesConfiaveis: false });
  try {
    for (let i = 0; i < 10; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/conta/cadastrar', headers: { 'x-notavez': '1', 'x-forwarded-for': `198.51.100.${i}` }, payload: { email: `inv-${i}`, senha: 'x' } });
      assert.equal(r.statusCode, 422);
    }
    const r = await app.inject({ method: 'POST', url: '/api/conta/cadastrar', headers: { 'x-notavez': '1', 'x-forwarded-for': '203.0.113.2' }, payload: { email: 'nova@example.com', senha: 'senha-segura' } });
    assert.equal(r.statusCode, 429);
  } finally { await app.close(); }
});

test('identidade esperada recusa mutação após troca de cookie', async () => {
  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false });
  try {
    const cadastrar = async (email) => app.inject({ method: 'POST', url: '/api/conta/cadastrar', headers: { 'x-notavez': '1' }, payload: { email, senha: 'senha-segura' } });
    await cadastrar('a@example.com');
    const idA = (await app.ctx.db.get('SELECT id FROM usuarios WHERE email = ?', 'a@example.com')).id;
    const b = await cadastrar('b@example.com');
    const cookie = [b.headers['set-cookie']].flat().find((c) => c.startsWith('nv_sessao=')).split(';')[0];
    const r = await app.inject({ method: 'PUT', url: '/api/perfil', headers: { cookie, 'x-notavez': '1', 'x-notavez-usuario': idA }, payload: {} });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().codigo, 'CONTA_ALTERADA');
    assert.equal((await app.ctx.db.get('SELECT count(*) n FROM prestadores')).n, 0);
    const del = await app.inject({ method: 'DELETE', url: '/api/conta', headers: { cookie, 'x-notavez': '1', 'x-notavez-usuario': idA }, payload: { senha: 'senha-segura' } });
    assert.equal(del.statusCode, 409, 'DELETE conta também confere identidade, mesmo quando as senhas coincidem');
    assert.equal((await app.ctx.db.get('SELECT count(*) n FROM usuarios')).n, 2);
  } finally { await app.close(); }
});

test('erro inesperado não afirma ausência de emissão; DAL não configurado é 404', async () => {
  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: true });
  app.get('/falha-teste', async () => { throw new Error('falha depois do envio'); });
  try {
    const r = await app.inject('/falha-teste');
    assert.equal(r.statusCode, 500);
    assert.doesNotMatch(r.json().erro, /nada foi emitido/i);
    assert.match(r.json().erro, /consulte a situação/i);
    assert.equal((await app.inject('/.well-known/assetlinks.json')).statusCode, 404);
  } finally { await app.close(); }
});

test('banco embutido: o segundo processo é recusado, a trava de quem morreu não segura, e o backup vazio nunca diz "concluído"', async () => {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, existsSync } = await import('node:fs');
  const raiz = await mkdtemp(join(tmpdir(), 'nv-trava-'));
  const pasta = join(raiz, 'banco');
  const backup = (destino, env) => {
    const ambiente = { ...process.env, ...env }; for (const k of ['DATABASE_URL', 'NOTAVEZ_DB']) if (!env[k]) delete ambiente[k];
    const r = spawnSync(process.execPath, ['scripts/backup.mjs', join(raiz, destino)], { cwd: new URL('../', import.meta.url), env: ambiente, encoding: 'utf8' });
    return { codigo: r.status, texto: r.stdout + r.stderr };
  };
  let db;
  try {
    db = await abrirBanco(pasta);
    await db.run("INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES ('u1', 'a@exemplo.com', 'h', '2026-01-01')");
    await assert.rejects(abrirBanco(pasta), (e) => e.code === 'BANCO_EM_USO');
    const ligado = backup('com-servidor-ligado', { NOTAVEZ_DB: pasta });
    assert.equal(ligado.codigo, 1); assert.match(ligado.texto, /pare o serviço/);
    await db.fechar(); db = null;
    assert.equal(existsSync(`${pasta}.trava`), false);
    const parado = backup('com-servidor-parado', { NOTAVEZ_DB: pasta });
    assert.equal(parado.codigo, 0, parado.texto); assert.match(parado.texto, /Backup concluído/);
    // Processo morto à força deixa a trava: a próxima abertura a reconhece.
    writeFileSync(`${pasta}.trava`, JSON.stringify({ pid: 2 ** 22 - 1, maquina: null }));
    db = await abrirBanco(pasta); await db.fechar(); db = null;
    for (const env of [{}, { NOTAVEZ_DB: join(raiz, 'pasta-errada') }]) {
      const r = backup(`vazio-${Object.keys(env).length}`, env);
      assert.equal(r.codigo, 1, r.texto); assert.doesNotMatch(r.texto, /Backup concluído/);
    }
  } finally { await db?.fechar(); await rm(raiz, { recursive: true, force: true }); }
});
