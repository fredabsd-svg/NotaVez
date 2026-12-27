// Correções da auditoria na frente de backup: senha da conta, isolamento do Id da DPS, limite de memória ao abrir,
// retenção do backup de segurança, envios acumulados, auditoria da exclusão, cópia do banco (servidor) e OneDrive.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { criarApp } = await import('../src/app.js');
const { abrirBanco } = await import('../src/db/banco.js');
const { cifrar, indiceCego } = await import('../src/security/cripto.js');
const formato = await import('../src/backup/formato.js');
const { criarBackup, restaurarBackup } = await import('../scripts/backup.mjs');
const { hashLinhas } = await import('../src/backup/dados.js');

const CNPJ = '11222333000181';
const OUTRO = '11444777000161';
const SENHA = 'senha-do-backup-2026';
const CONTA = 'senha-segura-1';

let app;
const sondas = {};
// Microsoft Graph simulado: guarda o que foi gravado; `falhar` roda antes de cada gravação.
const ms = { arquivos: [], antes: null };
const fetchGraph = async (url) => {
  await ms.antes?.();
  ms.arquivos.push(decodeURIComponent(String(url).split('root:/')[1]?.split(':/content')[0] || ''));
  return new Response(JSON.stringify({ id: 'x' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
};
const oauth = { disponivel: () => true, acesso: async () => ({ accessToken: 't' }) };
before(async () => {
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, sondasBackup: sondas, fetchGraph });
});
after(async () => { await app.close(); });

let ips = 0;
function sessao() {
  const remoteAddress = `203.0.113.${++ips}`;
  let cookie = '';
  return async (method, url, payload, headers = {}) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...headers } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    let body = r.body; // o arquivo do backup (partes) fica como texto
    if (!(method === 'GET' && url.includes('/partes/') && r.statusCode === 200)) { try { body = r.json(); } catch { /* texto */ } }
    return { status: r.statusCode, body };
  };
}
const certo = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300)); return r.body; };
async function conta(email, documento = CNPJ) {
  const api = sessao();
  const { usuarioId } = certo(await api('POST', '/api/conta/cadastrar', { email, senha: CONTA }));
  const { empresaId } = certo(await api('POST', '/api/empresas', { documento, nome: 'Empresa', municipioIbge: '3550308', opSimpNac: '2' }));
  return { api, usuarioId, empresaId };
}
const gerar = async (api) => certo(await api('POST', '/api/backup', { senha: SENHA, senhaConta: CONTA })).backup;
const restaurar = (api, id) => api('POST', `/api/backup/${id}/restaurar`, { senha: SENHA, senhaConta: CONTA, confirmacao: 'RESTAURAR' });
async function enviar(api, texto) {
  const { backup } = certo(await api('POST', '/api/backup/envios', { nome: 'x.nsbackup', bytes: texto.length, sha256: createHash('sha256').update(texto).digest('hex'), partes: 1 }));
  certo(await api('PUT', `/api/backup/${backup.id}/partes/0`, { dados: texto }));
  return backup.id;
}

test('A052: criar, baixar e restaurar pedem a senha da conta; conta só com gov.br segue sem ela', async () => {
  const { api, usuarioId } = await conta('senha@exemplo.test');
  assert.equal(certo(await api('GET', '/api/backup')).pedeSenhaConta, true);
  for (const senhaConta of [undefined, 'errada-errada']) {
    const r = await api('POST', '/api/backup', { senha: SENHA, senhaConta });
    assert.equal(r.status, 403);
    assert.equal(r.body.codigo, 'BACKUP_SENHA_CONTA');
  }
  const b = await gerar(api);
  certo(await api('GET', `/api/backup/${b.id}/partes/0`)); // quem acabou de criar baixa sem repetir a senha
  // Outra sessão da mesma conta (ex.: cookie roubado) não baixa nem restaura sem a senha.
  const outra = sessao();
  certo(await outra('POST', '/api/conta/entrar', { usuario: 'senha@exemplo.test', senha: CONTA }));
  assert.equal((await outra('GET', `/api/backup/${b.id}/partes/0`)).body.codigo, 'BACKUP_SENHA_CONTA');
  assert.equal((await outra('POST', `/api/backup/${b.id}/restaurar`, { senha: SENHA, confirmacao: 'RESTAURAR' })).status, 403);
  assert.equal((await outra('POST', `/api/backup/${b.id}/liberar`, { senhaConta: 'errada-errada' })).status, 403);
  certo(await outra('POST', `/api/backup/${b.id}/liberar`, { senhaConta: CONTA }));
  certo(await outra('GET', `/api/backup/${b.id}/partes/0`));
  // Só gov.br (senha aleatória que ninguém sabe).
  await app.ctx.db.run("UPDATE usuarios SET documento_origem = 'govbr_conta', govbr_indice = 'g1' WHERE id = ?", usuarioId);
  assert.equal(certo(await api('GET', '/api/backup')).pedeSenhaConta, false);
  certo(await api('POST', '/api/backup', { senha: SENHA }));
  // Depois de definir uma senha, ela passa a ser pedida, mesmo com o gov.br vinculado de novo.
  await app.ctx.db.run("UPDATE usuarios SET documento_origem = 'govbr_senha' WHERE id = ?", usuarioId);
  assert.equal((await api('POST', '/api/backup', { senha: SENHA })).status, 403);
});

test('A052: em https (cookie __Host-) o backup criado e o do histórico são baixados depois da senha', async () => {
  const { config } = await import('../src/config.js');
  const antes = config.cookieSeguro;
  config.cookieSeguro = true;
  try {
    const { api } = await conta('https@exemplo.test');
    const b = await gerar(api);
    assert.equal((await api('GET', `/api/backup/${b.id}/partes/0`)).status, 200);
    await app.ctx.db.run('UPDATE sessoes SET backup_liberado = NULL');
    assert.equal((await api('GET', `/api/backup/${b.id}/partes/0`)).status, 403);
    certo(await api('POST', `/api/backup/${b.id}/liberar`, { senhaConta: CONTA }));
    assert.equal((await api('GET', `/api/backup/${b.id}/partes/0`)).status, 200);
  } finally { config.cookieSeguro = antes; }
});

test('A052: senha errada muitas vezes bloqueia as tentativas', async () => {
  const { api } = await conta('forca@exemplo.test', '45723174000110');
  for (let i = 0; i < 9; i++) assert.equal((await api('POST', '/api/backup/x/liberar', { senhaConta: 'errada-errada' })).status, 403);
  await api('POST', '/api/backup/x/liberar', { senhaConta: 'errada-errada' });
  assert.equal((await api('POST', '/api/backup/x/liberar', { senhaConta: CONTA })).status, 429);
});

test('A052: falha ao liberar o download não vira "não foi feito" num backup ou numa restauração concluídos', async () => {
  const { api } = await conta('liberar@exemplo.test', '45723174000110');
  const original = app.ctx.auth.liberarBackup;
  app.ctx.auth.liberarBackup = async () => { throw new Error('banco fora no último passo'); };
  try {
    const b = await gerar(api);
    certo(await restaurar(api, b.id));
  } finally { app.ctx.auth.liberarBackup = original; }
});

test('A014: rascunho restaurado com o Id de DPS de outra conta não a impede de gravar o dela', async () => {
  const vitima = await conta('vitima@exemplo.test');
  const invasor = await conta('invasor@exemplo.test', OUTRO);
  const idDps = `DPS355030821122233300018100001${'0'.repeat(14)}7`;
  certo(await invasor.api('POST', '/api/notas', { rascunho: { valor: '10.00' } }));
  const b = await gerar(invasor.api);
  const texto = (await invasor.api('GET', `/api/backup/${b.id}/partes/0`)).body;
  const c = JSON.parse((await formato.abrirArquivo(texto, SENHA)).conteudo);
  c.tabelas.notas[0].id_dps_cifrado = idDps; c.tabelas.notas[0].ambiente = 'producao_restrita';
  c.manifesto.notas = { linhas: 1, sha256: hashLinhas(c.tabelas.notas) };
  const alterado = await formato.criarArquivo(JSON.stringify(c), SENHA, { criadoEm: c.geradoEm, app: c.app, esquema: c.esquema });
  certo(await restaurar(invasor.api, await enviar(invasor.api, alterado.texto)));
  const { nota } = certo(await vitima.api('POST', '/api/notas', { rascunho: { valor: '10.00' } }));
  // O que a emissão faz: gravar o Id da DPS na nota.
  await app.ctx.db.run("UPDATE notas SET ambiente = 'producao_restrita', id_dps_indice = ? WHERE id = ?", indiceCego(idDps), nota.id);
});

test('A015: arquivo pequeno cheio de itens é recusado antes de virar objetos', async () => {
  const denso = `[${'1,'.repeat(formato.MAX_ITENS)}1]`;
  await assert.rejects(formato.criarArquivo(denso, SENHA, { criadoEm: 'x', app: 'x', esquema: 1 }), (e) => e.extra.codigo === 'BACKUP_GRANDE');
  assert.equal(formato.contarItens(Buffer.from('{"a":"[1\\u002c2]"}')), 3, 'vírgula escrita como \\u002c também conta');
  // Poucos KB que virariam centenas de MB: recusado pelo cabeçalho, e um cabeçalho que mente não passa do que declarou.
  const bomba = await formato.criarArquivo(`"${'a'.repeat(formato.RAZAO_LIVRE)}"`, SENHA, { criadoEm: 'x', app: 'x', esquema: 1 });
  assert.ok(bomba.bytes < 200_000);
  assert.throws(() => formato.lerCabecalho(bomba.texto), (e) => e.extra.codigo === 'BACKUP_GRANDE');
  // O backup de um escritório grande continua cabendo (400 MB de conteúdo são dezenas de milhares de notas).
  assert.ok(formato.MAX_CONTEUDO >= 400 * 1024 * 1024);
});

test('A016: restaurações que falham não apagam o backup de segurança que se tenta restaurar', async () => {
  const { api } = await conta('volta@exemplo.test');
  certo(await restaurar(api, (await gerar(api)).id));
  const seguranca = certo(await api('GET', '/api/backup')).backups.find((x) => x.tipo === 'seguranca');
  sondas.antesDaVerificacao = async () => { throw new Error('falha no meio'); };
  try {
    for (let i = 0; i < 5; i++) assert.equal((await restaurar(api, seguranca.id)).status, 500);
  } finally { delete sondas.antesDaVerificacao; }
  certo(await restaurar(api, seguranca.id));
  // Depois do sucesso a retenção volta a valer, sem levar o que foi restaurado.
  const lista = certo(await api('GET', '/api/backup')).backups.filter((x) => x.tipo === 'seguranca');
  assert.equal(lista.filter((x) => x.disponivel).length, 4);
  assert.ok(lista.find((x) => x.id === seguranca.id).disponivel);
});

test('A247 e A248: um envio guardado por conta; excluir um backup fica na auditoria', async () => {
  const { api, usuarioId } = await conta('envios@exemplo.test');
  const b = await gerar(api);
  const texto = (await api('GET', `/api/backup/${b.id}/partes/0`)).body;
  await enviar(api, texto);
  const ultimo = await enviar(api, texto);
  const guardados = await app.ctx.db.all("SELECT id FROM backups WHERE usuario_id = ? AND tipo = 'enviado' AND situacao <> 'removido'", usuarioId);
  assert.deepEqual(guardados.map((x) => x.id), [ultimo]);
  certo(await api('DELETE', `/api/backup/${b.id}`));
  const a = await app.ctx.db.get("SELECT entidade_id, ip FROM auditoria WHERE usuario_id = ? AND acao = 'backup.excluido'", usuarioId);
  assert.equal(a.entidade_id, b.id);
  assert.ok(a.ip);
});

test('A092 e A093: cópia do banco em linhas, lida aos poucos; comando de restaurar; formato antigo continua valendo', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-aud-'));
  const db = await abrirBanco(':memory:', { url: '' });
  try {
    await db.run("INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES ('u1', 'a@exemplo.com', 'h', '2026-01-01')");
    for (let i = 0; i < 1203; i++) await db.run('INSERT INTO auditoria (acao, detalhes, criado_em) VALUES (?,?,?)', 'teste', `linha ${i} \u2028 fim`, '2026-01-01');
    const copia = join(pasta, 'copia');
    const m = await criarBackup(db, copia);
    assert.equal(m.formato, 3);
    assert.equal(m.arquivos.auditoria.linhas, 1203);
    const env = { ...process.env, DATABASE_URL: '', NOTAVEZ_DB: join(pasta, 'banco') };
    const rodar = () => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/backup.mjs', '--restaurar', copia], { env, encoding: 'utf8', stdio: 'pipe', timeout: 120_000 });
    assert.match(rodar(), /Restauração concluída/);
    assert.throws(rodar, (e) => /não está vazio/.test(e.stderr));
    const novo = await abrirBanco(join(pasta, 'banco'), { url: '' });
    assert.equal(Number((await novo.get('SELECT count(*) n FROM auditoria')).n), 1203);
    await novo.fechar();

    // Formato 2 (um JSON por tabela) continua restaurando.
    const antiga = join(pasta, 'antiga');
    await mkdir(antiga);
    const conteudo = `${JSON.stringify([{ id: 'u2', email: 'b@exemplo.com', senha_hash: 'h', criado_em: '2026-01-01' }])}\n`;
    await writeFile(join(antiga, 'usuarios.json'), conteudo);
    await writeFile(join(antiga, 'manifesto.json'), JSON.stringify({ formato: 2, arquivos: { usuarios: { linhas: 1, sha256: createHash('sha256').update(conteudo).digest('hex') } } }));
    const b2 = await abrirBanco(':memory:', { url: '' });
    await restaurarBackup(b2, antiga);
    assert.equal((await b2.get('SELECT email FROM usuarios')).email, 'b@exemplo.com');
    await b2.fechar();
    // Arquivo alterado: nada entra.
    await writeFile(join(copia, 'usuarios.jsonl'), (await readFile(join(copia, 'usuarios.jsonl'), 'utf8')).replace('a@exemplo', 'z@exemplo'));
    const b3 = await abrirBanco(':memory:', { url: '' });
    await assert.rejects(restaurarBackup(b3, copia), /alterado ou corrompido/);
    assert.equal(Number((await b3.get('SELECT count(*) n FROM usuarios')).n), 0);
    await b3.fechar();
  } finally { await db.fechar(); await rm(pasta, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ OneDrive
const { criarOneDrive } = await import('../src/onedrive/servico.js');
const chaveNfe = (n) => `35261211444777000161550010000${String(n).padStart(5, '0')}1123456780`.slice(0, 44);
async function documentoNfe(prestadorId, n, { evento = null, xml = true } = {}) {
  const chave = chaveNfe(n);
  await app.ctx.db.run(`INSERT INTO nfe_documentos (id, prestador_id, ambiente, acbr_id, esquema, tipo_documento, tipo_evento, resumo, chave_cifrada, chave_indice, data_emissao, xml_cifrado, terceiro, criado_em)
    VALUES (?,?,'producao',?,?,?,?,0,?,?,'2026-12-10T12:00:00Z',?,0,'2026-12-10')`,
  `d-${prestadorId}-${n}-${evento || 'n'}`, prestadorId, `a-${n}-${evento || 'n'}`, evento ? 'procEventoNFe' : 'procNFe', evento ? 'evento' : 'nota', evento,
  cifrar(chave), indiceCego(chave), xml ? cifrar(evento ? '<procEventoNFe/>' : '<nfeProc/>') : null);
  return chave;
}
function oneDrive(nfe = {}) {
  return criarOneDrive({ db: app.ctx.db, repo: app.ctx.repo, oauth, fetch: fetchGraph,
    nfeRecebidas: { xml: async () => ({ xml: '<nfeProc/>' }), pdf: async () => ({ pdf: Buffer.from('%PDF-') }), ...nfe } });
}
async function contaComOneDrive(email, documento) {
  const c = await conta(email, documento);
  const od = oneDrive();
  await od.conectar(c.usuarioId, { conta: 'c@exemplo.com', nome: 'C', refreshToken: 'r' });
  return c;
}

test('A051: NF-e cancelada pelo emitente vai de novo, com um arquivo CANCELADA', async () => {
  const c = await contaComOneDrive('cancelada@exemplo.test', '45723174000110');
  await documentoNfe(c.empresaId, 1);
  const od = oneDrive();
  ms.arquivos = [];
  assert.equal((await od.exportarConta(c.usuarioId)).arquivos, 2);
  await documentoNfe(c.empresaId, 1, { evento: '110111' });
  ms.arquivos = [];
  assert.equal((await od.exportarConta(c.usuarioId)).arquivos, 3);
  assert.ok(ms.arquivos.some((a) => a.endsWith(' - CANCELADA (evento).xml')), ms.arquivos.join('\n'));
  assert.equal((await od.exportarConta(c.usuarioId)).arquivos, 0);
});

test('A161, A162 e A348: mais notas que um lote vão na mesma rodada, e XML de nota nova passa na frente de PDF que espera', async () => {
  const c = await contaComOneDrive('lote@exemplo.test', '45723174000110');
  for (let i = 0; i < 601; i++) await documentoNfe(c.empresaId, i);
  const semDanfe = () => { throw Object.assign(new Error('sem créditos'), { motivo: 'creditos', extra: { motivo: 'creditos' } }); };
  const od = oneDrive({ pdf: semDanfe });
  const r = await od.exportarConta(c.usuarioId, { ateMs: Date.now() + 500_000 });
  assert.deepEqual([r.falhas, r.restantes], [601, false], 'todos os DANFE foram tentados e esperam a próxima tentativa');
  const xmls = () => app.ctx.db.get("SELECT count(*)::int n FROM onedrive_envios WHERE prestador_id = ? AND arquivo = 'xml' AND situacao IS NOT NULL", c.empresaId);
  assert.equal((await xmls()).n, 601, 'lote atrás de lote na mesma rodada: a última entra mesmo com 600 PDF pendentes');
});

test('A285: empresa removida durante a cópia não derruba a rodada', async () => {
  const c = await contaComOneDrive('removida@exemplo.test', '45723174000110');
  const segunda = certo(await c.api('POST', '/api/empresas', { documento: OUTRO, nome: 'Segunda', municipioIbge: '3550308', opSimpNac: '2' })).empresaId;
  await documentoNfe(c.empresaId, 1);
  await documentoNfe(segunda, 2);
  ms.arquivos = [];
  ms.antes = async () => { ms.antes = null; await app.ctx.db.run('DELETE FROM prestadores WHERE id = ?', c.empresaId); };
  const r = await oneDrive().exportarConta(c.usuarioId);
  assert.equal(r.parou, undefined);
  assert.equal(r.falhas, 0);
  assert.ok(ms.arquivos.some((a) => a.includes('Segunda')), ms.arquivos.join('\n'));
  assert.equal((await app.ctx.db.get('SELECT ultimo_erro_cifrado e FROM onedrive_config WHERE usuario_id = ?', c.usuarioId)).e, null);
});
