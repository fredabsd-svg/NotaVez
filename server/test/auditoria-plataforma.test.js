// Regressões da auditoria, frente "plataforma": banco real protegido, log sem documentos, saúde, subida.
process.env.NODE_ENV = 'test';
process.env.CRON_SECRET = 'segredo-do-cron';
process.env.NOTAVEZ_SINCRONIZACAO_HORAS = '720';
const { randomBytes, createCipheriv } = await import('node:crypto');
process.env.NOTAVEZ_MASTER_KEY = randomBytes(32).toString('base64');

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { criarApp } = await import('../src/app.js');
const { abrirBanco, urlDoBanco } = await import('../src/db/banco.js');
const { config } = await import('../src/config.js');
const { conferirChaveMestra } = await import('../src/security/chave-mestra.js');
const { cifrar } = await import('../src/security/cripto.js');
const { lerDocumento } = await import('../src/util/documentos.js');
const { naoEncontrado } = await import('../src/util/erros.js');
const { criarBackup, restaurarEmBancoVazio } = await import('../scripts/backup.mjs');

const raiz = fileURLToPath(new URL('../', import.meta.url));
const FECHADO = 'postgres://ninguem@127.0.0.1:1/producao?sslmode=disable'; // porta fechada: quem tentar usar, falha
const subir = (extra = {}) => criarApp({ banco: ':memory:', logger: false, servirWeb: false, ...extra });

test('teste não usa DATABASE_URL; o Postgres de teste tem variável própria', async () => {
  const antes = { url: process.env.DATABASE_URL, teste: process.env.NOTAVEZ_TESTE_DATABASE_URL };
  process.env.DATABASE_URL = FECHADO;
  delete process.env.NOTAVEZ_TESTE_DATABASE_URL;
  try {
    assert.equal(urlDoBanco(), undefined);
    const db = await abrirBanco(':memory:');
    assert.equal(db.tipo, 'pglite');
    await db.fechar();
    process.env.NOTAVEZ_TESTE_DATABASE_URL = 'postgres://teste';
    assert.equal(urlDoBanco(), 'postgres://teste');
  } finally {
    for (const [k, v] of [['DATABASE_URL', antes.url], ['NOTAVEZ_TESTE_DATABASE_URL', antes.teste]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('scripts que gravam dados fictícios apagam DATABASE_URL antes de abrir o banco', async () => {
  for (const f of ['smoke-web.mjs', 'capturar-telas.mjs', 'demo.js', 'testar.mjs']) {
    assert.match(await readFile(join(raiz, 'scripts', f), 'utf8'), /delete (process\.env|ambiente)\.DATABASE_URL/, f);
  }
});

test('demonstração com DATABASE_URL no terminal sobe na própria pasta', { timeout: 90_000 }, async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-demo-'));
  const doApp = join(pasta, 'banco-do-app'); // como num servidor próprio com NOTAVEZ_DB exportada
  const env = { ...process.env, DATABASE_URL: FECHADO, NOTAVEZ_DB: doApp, NOTAVEZ_DEMO_DADOS: pasta, PORT: '0', HOST: '127.0.0.1', NODE_ENV: '' };
  const filho = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/demo.js'], { cwd: raiz, env });
  let saida = '';
  try {
    await new Promise((ok, falha) => {
      const ler = (d) => { saida += d; if (saida.includes('MODO DEMONSTRAÇÃO')) ok(); };
      filho.stdout.on('data', ler); filho.stderr.on('data', ler);
      filho.on('exit', () => falha(new Error(`a demonstração não subiu: ${saida}`)));
    });
    assert.match(saida, /DATABASE_URL ignorada/);
    assert.match(saida, /NOTAVEZ_DB ignorada/);
    assert.equal(existsSync(doApp), false, 'a demonstração não toca o banco do app');
  } finally {
    filho.removeAllListeners('exit');
    const saiu = new Promise((ok) => { filho.on('exit', ok); });
    filho.kill('SIGKILL'); await saiu;
    await rm(pasta, { recursive: true, force: true });
  }
});

test('filtro de testes que não casa nada termina com erro', () => {
  const r = spawnSync(process.execPath, ['scripts/testar.mjs', 'zzz-nao-existe'], { cwd: raiz, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test('o log não leva CPF, CNPJ, nomes nem códigos que vão na URL', async () => {
  let log = '';
  const app = await subir({ logger: { stream: { write: (l) => { log += l; } } } });
  try {
    for (const url of ['/api/clientes?q=52998224725', '/api/cnpj/11222333000181', '/api/conta/govbr/retorno?code=codigo-secreto&state=x', '/nada/52998224725?nome=Fulano']) {
      await app.inject({ method: 'GET', url });
    }
    assert.match(log, /\/api\/clientes/);
    assert.match(log, /\/api\/cnpj\/:cnpj/);
    assert.doesNotMatch(log, /52998224725|11222333000181|codigo-secreto|Fulano/);
  } finally { await app.close(); }
});

test('saúde: informa a última rodada de cada tarefa e responde 503 com o banco fora', async () => {
  const app = await subir();
  let aberto = true;
  try {
    let r = await app.inject({ url: '/api/saude' });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json().tarefas, {});
    assert.equal((await app.inject({ url: '/api/cron/pendentes', headers: { authorization: 'Bearer segredo-do-cron' } })).statusCode, 200);
    await app.ctx.anotarRodadas({ notas: { falhas: 3, empresas: 0, emDia: 0 }, nfe: { configurada: false }, onedrive: { contas: 0, arquivos: 0, falhas: 0 } });
    r = await app.inject({ url: '/api/saude' });
    assert.deepEqual(Object.keys(r.json().tarefas).sort(), ['onedrive', 'pendentes'], 'rodada que falhou inteira ou sem configuração não conta');
    await app.ctx.db.fechar(); aberto = false;
    r = await app.inject({ url: '/api/saude', headers: { cookie: 'notavez_sessao=qualquer' } });
    assert.equal(r.statusCode, 503);
    assert.equal(r.json().ok, false);
  } finally { if (!aberto) app.ctx.db.fechar = async () => {}; await app.close(); }
});

test('saúde: rodada sem nada feito (conta parada ou tempo esgotado) não vira "concluída"', async () => {
  const app = await subir();
  try {
    await app.ctx.anotarRodadas({ notas: { total: 2, empresas: 0, emDia: 0, falhas: 0, faltaram: 2 },
      nfe: { empresas: 3, concluidas: 0, falhas: 0, restantes: 3 }, onedrive: { contas: 1, emDia: 0, arquivos: 0, falhas: 1, restantes: 0 } });
    assert.deepEqual((await app.inject({ url: '/api/saude' })).json().tarefas, {});
    // Uma conta parada entre outras em dia: a tarefa rodou.
    await app.ctx.anotarRodadas({ onedrive: { contas: 2, emDia: 1, arquivos: 0, falhas: 1, restantes: 0 } });
    assert.deepEqual(Object.keys((await app.inject({ url: '/api/saude' })).json().tarefas), ['onedrive']);
  } finally { await app.close(); }
});

test('restaurar pela linha de comando sem dizer o banco não finge que deu certo', () => {
  const env = { ...process.env }; delete env.DATABASE_URL; delete env.NOTAVEZ_DB;
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/backup.mjs', '--restaurar', '/nao/existe'], { cwd: raiz, env, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /Diga qual é o banco novo/);
});

test('falha ao entregar o link de recuperação fica no log, sem dado da pessoa', async () => {
  const app = await subir({ entregarRecuperacao: async () => { throw new Error('SMTP recusou pessoa@exemplo.com'); } });
  const registros = [];
  const original = console.error;
  try {
    const post = (url, payload) => app.inject({ method: 'POST', url, payload, headers: { 'x-notavez': '1' } });
    assert.equal((await post('/api/conta/cadastrar', { email: 'pessoa@exemplo.com', senha: 'senha-segura-1' })).statusCode, 200);
    console.error = (...a) => registros.push(a.join(' '));
    assert.equal((await post('/api/conta/recuperar', { email: 'pessoa@exemplo.com' })).statusCode, 200);
    for (let i = 0; i < 50 && !registros.length; i++) await new Promise((ok) => { setTimeout(ok, 20); });
  } finally { console.error = original; await app.close(); }
  assert.match(registros.join('\n'), /\[recuperacao\]/);
  assert.doesNotMatch(registros.join('\n'), /pessoa@exemplo\.com/);
});

test('assetlinks ausente não derruba o servidor: só a rota responde 404', async () => {
  const original = console.error; console.error = () => {};
  let app;
  try { app = await subir({ assetlinksArquivo: '/nao/existe/assetlinks.json' }); } finally { console.error = original; }
  try {
    assert.equal((await app.inject({ url: '/.well-known/assetlinks.json' })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/saude' })).statusCode, 200);
  } finally { await app.close(); }
});

test('chave mestra diferente da que cifrou o banco: o servidor não sobe', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-chave-'));
  const deOutraChave = () => {
    const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', randomBytes(32), iv);
    const enc = Buffer.concat([c.update('11222333000181'), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), enc]).toString('base64');
  };
  const inserir = (db, id, doc) => db.run("INSERT INTO prestadores (id, usuario_id, documento_cifrado, nome, criado_em, atualizado_em) VALUES (?, 'u1', ?, 'E', '2026-01-01', '2026-01-01')", id, doc);
  try {
    let db = await abrirBanco(pasta);
    await conferirChaveMestra(db); // banco vazio
    await db.run("INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES ('u1', 'a@exemplo.com', 'h', '2026-01-01')");
    await inserir(db, 'p1', deOutraChave());
    await db.fechar();
    await assert.rejects(criarApp({ banco: pasta, logger: false, servirWeb: false }), /NOTAVEZ_MASTER_KEY/);
    db = await abrirBanco(pasta);
    await inserir(db, 'p2', cifrar('11222333000181'));
    await conferirChaveMestra(db); // um dado corrompido entre outros não derruba
    await db.fechar();
  } finally { await rm(pasta, { recursive: true, force: true }); }
});

test('restauração pela linha de comando só em banco vazio', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-rest-'));
  const origem = await abrirBanco(':memory:'); const novo = await abrirBanco(':memory:');
  try {
    await origem.run("INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES ('u1', 'a@exemplo.com', 'h', '2026-01-01')");
    await criarBackup(origem, join(pasta, 'copia'));
    await assert.rejects(restaurarEmBancoVazio(origem, join(pasta, 'copia')), /não está vazio/);
    await restaurarEmBancoVazio(novo, join(pasta, 'copia'));
    assert.equal((await novo.get('SELECT email FROM usuarios')).email, 'a@exemplo.com');
  } finally { await origem.fechar(); await novo.fechar(); await rm(pasta, { recursive: true, force: true }); }
});

test('intervalo de sincronização tem teto (acima dele o Node dispararia a cada 1 ms)', () => {
  assert.equal(config.sincronizacaoHoras, 596);
});

test('CNPJ com letras digitado errado não vira CPF', () => {
  assert.equal(lerDocumento('10.ABC.000/2613-27'), null);
  assert.deepEqual(lerDocumento('CPF 529.982.247-25'), { tipo: 'CPF', numero: '52998224725' });
});

test('mensagem de "não encontrado" concorda com o gênero', () => {
  assert.equal(naoEncontrado('Nota').message, 'Nota não encontrada.');
  assert.equal(naoEncontrado('Conversa').message, 'Conversa não encontrada.');
  assert.equal(naoEncontrado('Cliente').message, 'Cliente não encontrado.');
});
