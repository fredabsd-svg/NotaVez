// A cópia para o OneDrive anda sozinha até o fim: fila, repetição, falhas no meio, limites da Microsoft e parada sem progresso.
process.env.NODE_ENV = 'test';
process.env.CRON_SECRET = 'segredo-do-cron';

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { criarApp } = await import('../src/app.js');
const { cifrar, indiceCego } = await import('../src/security/cripto.js');
const { CopiaEmAndamento, criarFilaOneDrive, esperaDaEntrega, TOPICO } = await import('../src/onedrive/fila.js');
const { criarConsumidor } = await import('../src/onedrive/consumidor.js');
const { QueueClient } = await import('@vercel/queue');

const json = (status, corpo, headers = {}) => new Response(corpo === undefined ? '' : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...headers } });

// ---------------------------------------------------------------- Microsoft simulada
const nuvem = {};
async function fetchLogin(url) {
  if (!String(url).includes('/token')) return json(404, {});
  nuvem.renovacoes++;
  if (nuvem.loginFora) return json(502, {});
  if (nuvem.renovacaoRecusada) return json(400, { error: 'invalid_grant' });
  nuvem.valido = `acesso-${nuvem.renovacoes}`;
  return json(200, { access_token: nuvem.valido, expires_in: 3600, refresh_token: `rt-${nuvem.renovacoes}` });
}
async function fetchGraph(url, op) {
  const caminho = decodeURIComponent(new URL(url).pathname).replace(/^\/v1\.0\/me\/drive\/root:\/(.+):\/content$/, '$1');
  nuvem.juntas++; nuvem.maximo = Math.max(nuvem.maximo, nuvem.juntas);
  try {
    if (nuvem.demoraMs) await new Promise((r) => { setTimeout(r, nuvem.demoraMs); });
    if (op.headers.Authorization !== `Bearer ${nuvem.valido}`) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
    const resposta = await nuvem.antes?.(caminho, op);
    if (resposta) return resposta;
    nuvem.puts++;
    nuvem.vezes.set(caminho, (nuvem.vezes.get(caminho) || 0) + 1);
    nuvem.arquivos.set(caminho, op.body.length);
    return json(201, { id: 'x' });
  } finally { nuvem.juntas--; }
}

// ---------------------------------------------------------------- app com a fila nas mãos do teste
const fila = [];
let app; let db; let od; let fil;
before(async () => {
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchGraph, fetchEmailOAuth: fetchLogin, publicarNaFila: async (m, o = {}) => { if (nuvem.filaFora) throw new Error('fila fora'); fila.push({ ...m, ...o }); },
    emailOAuth: { microsoft: { clientId: 'x', clientSecret: 'y', tenant: 'common' } }, consultarCnpj: async () => ({ endereco: {} }) });
  ({ db, onedrive: od, filaOneDrive: fil } = app.ctx);
});
after(async () => { await app.close(); });
beforeEach(() => {
  fila.length = 0;
  Object.assign(nuvem, { arquivos: new Map(), vezes: new Map(), puts: 0, juntas: 0, maximo: 0, renovacoes: 0, valido: null, renovacaoRecusada: false, demoraMs: 0, antes: null, filaFora: false });
});

const CNPJS = ['11222333000181', '45723174000110', '33000167000101'];
let n = 0;
const chaveDe = (i) => `35503081${'2'}${'11444777000161'}${String(i).padStart(13, '0')}2612${String(i).padStart(9, '0')}0`;
const xmlDe = (i, id = `NFS${chaveDe(i)}`) => `<NFSe><infNFSe Id="${id}"><nNFSe>${i}</nNFSe><emit><CNPJ>11444777000161</CNPJ><xNome>Fornecedor</xNome></emit><DPS><infDPS><dCompet>2026-12-01</dCompet><serv><cServ><xDescServ>Serviço ${i}</xDescServ></cServ></serv></infDPS></DPS></infNFSe></NFSe>`;
async function conta(empresas = 1, { conectar = true } = {}) {
  const usuarioId = `u-${++n}`;
  await db.run('INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES (?,?,?,?)', usuarioId, `${usuarioId}@x.test`, 'h', '2026-01-01');
  const ids = [];
  for (let i = 0; i < empresas; i++) {
    const id = `${usuarioId}-p${i}`;
    await db.run("INSERT INTO prestadores (id, usuario_id, documento_cifrado, documento_indice, tipo_documento, nome, criado_em, atualizado_em) VALUES (?,?,?,?,'CNPJ',?,?,?)", id, usuarioId, cifrar(CNPJS[i]), indiceCego(CNPJS[i]), `Empresa ${i + 1}`, `2026-01-0${i + 1}`, '2026-01-01');
    ids.push(id);
  }
  if (conectar) await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: `rt-inicial-${usuarioId}` });
  return { usuarioId, ids };
}
async function tomadas(prestadorId, de, ate, { xml = xmlDe, chave = chaveDe } = {}) {
  const linhas = [];
  for (let i = de; i <= ate; i++) linhas.push([`${prestadorId}-t${i}`, prestadorId, i, cifrar(chave(i)), indiceCego(chave(i)), cifrar({ emitente: { nome: 'Fornecedor' } }), String(i), `2026-${String(1 + (i % 12)).padStart(2, '0')}-05`, cifrar(xml(i))]);
  for (let k = 0; k < linhas.length; k += 100) {
    const parte = linhas.slice(k, k + 100);
    await db.run(`INSERT INTO notas_tomadas (id, prestador_id, ambiente, nsu, chave_cifrada, chave_indice, resumo_cifrado, n_nfse, competencia, xml_cifrado, baixada_em) VALUES ${parte.map(() => "(?,?,'producao',?,?,?,?,?,?,?,'2026-12-01')").join(',')}`, ...parte.flat());
  }
}
// Faz o papel da fila: entrega as mensagens, uma por vez, até não haver mais nenhuma. Ninguém toca em botão.
async function entregarTudo({ limite = 100 } = {}) {
  const feitas = [];
  while (fila.length) {
    assert.ok(feitas.length < limite, 'laço infinito na fila');
    feitas.push(await fil.receber({ conta: fila.shift().conta }));
  }
  return feitas;
}
const registrados = async (u) => (await db.get('SELECT COUNT(*)::int AS n FROM onedrive_envios e JOIN prestadores p ON p.id = e.prestador_id WHERE p.usuario_id = ? AND e.situacao IS NOT NULL', u)).n;
const comPrazo = (ms, f) => { const antigo = criarFilaOneDrive({ db, onedrive: od, publicar: async (m, o) => { fila.push({ ...m, ...o }); }, tempoMs: ms }); const guardada = fil; fil = antigo; return f().finally(() => { fil = guardada; }); };

// ---------------------------------------------------------------- histórico inteiro
test('mais de 1.000 notas numa empresa: termina sozinho, em várias mensagens, sem reenviar nada; até 4 notas ao mesmo tempo', { timeout: 110_000 }, async () => {
  const { usuarioId, ids } = await conta(2);
  await tomadas(ids[0], 1, 1050);
  await tomadas(ids[1], 5001, 5010);
  nuvem.demoraMs = 1;
  assert.equal(await fil.pedir(usuarioId), true);
  const feitas = await comPrazo(4000, () => entregarTudo());
  assert.ok(feitas.length > 1, `${feitas.length} mensagem`);
  assert.ok(feitas.slice(0, -1).every((r) => r.situacao === 'continua' && r.registrados > 0));
  assert.equal(feitas.at(-1).situacao, 'em_dia');
  assert.equal(await registrados(usuarioId), 2120);
  assert.equal(nuvem.arquivos.size, 2120);
  assert.equal(nuvem.puts, 2120, 'cada arquivo foi enviado uma vez só');
  assert.equal(nuvem.maximo, 4);
  const e = await od.estado(usuarioId);
  assert.equal(e.copia, 'em_dia');
  assert.deepEqual({ ...e.progresso, empresas: e.progresso.empresas.map((x) => [x.nome, x.copiados, x.total]) }, { total: 2120, copiados: 2120, faltam: 0, falhas: 0, vencidos: 0, empresas: [['Empresa 1', 2100, 2100], ['Empresa 2', 20, 20]] });
});

test('durante a cópia, a tela diz quanto falta, por empresa e no total', async () => {
  const { usuarioId, ids } = await conta(2);
  await tomadas(ids[0], 1, 6); await tomadas(ids[1], 101, 104);
  await fil.pedir(usuarioId);
  let visto = null;
  nuvem.antes = async () => { if (!visto && nuvem.puts === 5) visto = await od.estado(usuarioId); };
  await entregarTudo();
  assert.equal(visto.copia, 'copiando');
  assert.equal(visto.progresso.total, 20);
  assert.ok(visto.progresso.copiados > 0 && visto.progresso.faltam === 20 - visto.progresso.copiados);
  assert.equal(visto.progresso.empresas.reduce((s, x) => s + x.faltam, 0), visto.progresso.faltam);
});

// ---------------------------------------------------------------- repetição e disputa
test('mensagem repetida: não duplica arquivo nem perde registro; ao mesmo tempo, a segunda espera a vez', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 12);
  nuvem.demoraMs = 5;
  const [a, b] = await Promise.allSettled([fil.receber({ conta: usuarioId }), fil.receber({ conta: usuarioId })]);
  const presa = [a, b].find((x) => x.status === 'rejected');
  assert.ok(presa.reason instanceof CopiaEmAndamento, 'a fila entrega de novo depois');
  assert.equal(esperaDaEntrega(presa.reason, 1), 60);
  assert.equal((await fil.receber({ conta: usuarioId })).registrados, 0);
  assert.equal((await fil.receber({ conta: usuarioId })).situacao, 'em_dia');
  assert.equal(nuvem.puts, 24);
  assert.ok([...nuvem.vezes.values()].every((v) => v === 1));
  assert.equal(await registrados(usuarioId), 24);
});

test('muitos pedidos juntos viram uma mensagem só; durante a cópia, uma nota nova pede outra', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 3);
  const r = await Promise.all(Array.from({ length: 8 }, () => fil.pedirDaEmpresa(ids[0])));
  assert.equal(r.filter(Boolean).length, 1);
  assert.deepEqual(fila, [{ conta: usuarioId, atrasoS: 0 }], 'a mensagem leva só o id da conta');
  let nova = false;
  nuvem.antes = async () => { if (!nova) { nova = true; await tomadas(ids[0], 50, 50); assert.equal(await fil.pedirDaEmpresa(ids[0]), true); } };
  const feitas = await entregarTudo();
  assert.equal(feitas.length, 2);
  assert.equal(await registrados(usuarioId), 8);
});

// ---------------------------------------------------------------- falhas
test('a função cai no meio: a entrega seguinte continua de onde parou, sem reenviar o que já foi registrado', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 20);
  // Queda: nada roda depois dela (nem o "finally"). A trava fica presa até o prazo dela.
  await od.exportarConta(usuarioId, { ateMs: Date.now() + 60_000, parar: () => nuvem.puts >= 14 });
  const antes = await registrados(usuarioId);
  assert.ok(antes >= 14 && antes < 40, String(antes));
  await db.run('UPDATE onedrive_config SET exportando_ate = ? WHERE usuario_id = ?', new Date(Date.now() + 60_000).toISOString(), usuarioId);
  await assert.rejects(fil.receber({ conta: usuarioId }), CopiaEmAndamento);
  assert.deepEqual((await fil.verificar()), { contas: 0, publicadas: 0 }, 'com a trava de pé, a rede de segurança não publica');
  await db.run('UPDATE onedrive_config SET exportando_ate = ? WHERE usuario_id = ?', new Date(Date.now() - 1000).toISOString(), usuarioId);
  assert.deepEqual((await fil.verificar()), { contas: 1, publicadas: 1 });
  await entregarTudo();
  assert.equal(await registrados(usuarioId), 40);
  assert.equal(nuvem.puts, 40);
});

test('arquivo gravado no OneDrive e queda antes do registro: vai de novo por cima do mesmo, sem duplicar', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 2);
  const { run } = db; let caiu = false;
  db.run = async (sql, ...a) => { if (!caiu && /INSERT INTO onedrive_envios/.test(sql)) { caiu = true; throw Object.assign(new Error('conexão perdida'), { code: '08006' }); } return run(sql, ...a); };
  try { await fil.receber({ conta: usuarioId }); } finally { db.run = run; }
  const e = await od.estado(usuarioId);
  assert.equal(e.falhas.length, 1);
  assert.ok(!e.falhas[0].motivo.includes('conexão perdida'), 'erro do banco não aparece cru');
  await db.run('UPDATE onedrive_envios SET proxima_em = NULL');
  await fil.receber({ conta: usuarioId });
  assert.equal(nuvem.arquivos.size, 4);
  assert.equal(await registrados(usuarioId), 4);
});

test('token vence no meio, com 4 notas em andamento: renova uma vez só e termina', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 30);
  nuvem.demoraMs = 2;
  let venceu = false;
  nuvem.antes = async () => { if (!venceu && nuvem.puts === 20) { venceu = true; nuvem.valido = 'outro'; return json(401, { error: { code: 'InvalidAuthenticationToken' } }); } return null; };
  const r = await fil.receber({ conta: usuarioId });
  assert.deepEqual([r.situacao, r.falhas, r.registrados], ['em_dia', 0, 60]);
  assert.equal(nuvem.renovacoes, 2, 'a primeira da rodada e uma renovação');
});

test('conexão desfeita pela Microsoft: para, pede para conectar de novo e não insiste; conectar retoma sozinho', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 3);
  nuvem.renovacaoRecusada = true;
  await fil.pedir(usuarioId);
  const feitas = await entregarTudo();
  assert.deepEqual(feitas.map((r) => r.situacao), ['parou']);
  const e = await od.estado(usuarioId);
  assert.equal(e.copia, 'parada'); assert.match(e.ultimoErro, /Conecte de novo/);
  assert.deepEqual(await fil.verificar(), { contas: 0, publicadas: 0 });
  assert.equal(await fil.pedirDaEmpresa(ids[0]), false);
  nuvem.renovacaoRecusada = false;
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt-novo' });
  assert.equal(await fil.pedir(usuarioId), true);
  await entregarTudo();
  assert.equal(await registrados(usuarioId), 6);
});

test('OneDrive sem espaço: para na hora, guarda o que já foi, avisa e volta sozinho uma hora depois', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 20);
  let cheio = false;
  nuvem.antes = async () => { if (nuvem.puts >= 10) cheio = true; return cheio ? json(507, { error: { code: 'quotaLimitReached' } }) : null; };
  await fil.pedir(usuarioId);
  assert.deepEqual((await entregarTudo()).map((r) => r.situacao), ['parou'], 'mesmo tendo andado, não insiste com o OneDrive cheio');
  const e = await od.estado(usuarioId);
  assert.match(e.ultimoErro, /sem espaço/); assert.equal(e.copia, 'parada'); assert.ok(e.continuaEm > new Date(Date.now() + 50 * 60_000).toISOString());
  assert.equal(e.progresso.falhas, 0, 'não é culpa de nenhuma nota');
  assert.equal((await fil.verificar()).publicadas, 0);
  nuvem.antes = null;
  await db.run('UPDATE onedrive_config SET esperar_ate = ? WHERE usuario_id = ?', new Date(Date.now() - 1000).toISOString(), usuarioId);
  assert.equal((await fil.verificar()).publicadas, 1);
  await entregarTudo();
  assert.equal(await registrados(usuarioId), 40);
  assert.equal(nuvem.puts, 40);
});

test('429: Retry-After curto espera na própria rodada (e vai com menos notas por vez); longo, a mensagem seguinte já sai com o atraso', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 12);
  let vezes = 0; const horas = [];
  nuvem.antes = async () => { horas.push(Date.now()); if (nuvem.puts === 6 && !vezes++) return json(429, {}, { 'Retry-After': '1' }); return null; };
  const r = await fil.receber({ conta: usuarioId });
  assert.deepEqual([r.situacao, r.falhas], ['em_dia', 0]);
  assert.ok(horas.some((h, i) => i && h - horas[i - 1] >= 900), 'todas esperaram o segundo pedido');
  await tomadas(ids[0], 101, 112);
  const base = nuvem.puts; let pediu = false;
  nuvem.antes = async () => { if (nuvem.puts >= base + 6 && !pediu) { pediu = true; } return pediu ? json(429, {}, { 'Retry-After': '120' }) : null; };
  const l = await fil.receber({ conta: usuarioId });
  assert.equal(l.situacao, 'continua');
  assert.deepEqual(fila, [{ conta: usuarioId, atrasoS: 120 }]);
  assert.equal((await fil.verificar()).publicadas, 0, 'ninguém fura a espera');
});

test('sem progresso, para: a rede de segurança tenta depois, e nenhuma mensagem fica se chamando', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 5);
  nuvem.antes = async () => json(503, {}, { 'Retry-After': '30' });
  await fil.pedir(usuarioId);
  const feitas = await entregarTudo({ limite: 3 });
  assert.equal(feitas.length, 1);
  assert.deepEqual([feitas[0].situacao, feitas[0].registrados, feitas[0].restantes], ['parou', 0, true]);
  assert.equal(await registrados(usuarioId), 0);
});

test('PDF que não dá para gerar: não trava o resto, e a tela diz qual nota, de que empresa e o motivo; "Tentar novamente" devolve à fila', async () => {
  const { usuarioId, ids } = await conta();
  const curta = chaveDe(7).slice(0, 47);
  await tomadas(ids[0], 1, 6);
  await tomadas(ids[0], 7, 7, { xml: (i) => xmlDe(i, `NFS${curta}`), chave: () => curta });
  await fil.pedir(usuarioId);
  assert.deepEqual((await entregarTudo()).map((r) => [r.situacao, r.registrados, r.falhas]), [['em_dia', 13, 1]]);
  const e = await od.estado(usuarioId);
  assert.equal(e.copia, 'com_falha');
  assert.deepEqual([e.progresso.total, e.progresso.copiados, e.progresso.faltam, e.progresso.falhas], [14, 13, 1, 1]);
  const [f] = e.falhas;
  assert.deepEqual([f.empresa, f.tipo, f.numero, f.arquivo, f.emitente], ['Empresa 1', 'NFS-e Tomadas', '7', 'pdf', 'Fornecedor']);
  assert.match(f.motivo, /tem 47 posições, e o padrão da Receita são 50/);
  assert.ok(!JSON.stringify(e).includes(curta), 'a chave não vai para a tela');
  assert.equal((await db.get('SELECT chave_irregular AS c FROM notas_tomadas WHERE id = ?', `${ids[0]}-t7`)).c, 1, 'marcada para achar a chave oficial na Receita');
  assert.equal((await fil.verificar()).contas, 0, 'espera a próxima tentativa');
  await od.liberarFalhas(usuarioId);
  assert.equal((await od.estado(usuarioId)).copia, 'aguardando', 'a tela já não diz "com falha"');
  assert.equal((await fil.verificar()).publicadas, 1);
});

for (const [caso, resposta] of [['recusado (403)', () => json(403, { error: { code: 'accessDenied' } })], ['sempre com 503', () => json(503, {}, { 'Retry-After': '60' })], ['sem resposta', () => { throw new Error('rede'); }]]) {
  test(`o primeiro arquivo da fila ${caso}: espera a vez dele, e todo o resto é copiado`, async () => {
    const { usuarioId, ids } = await conta();
    await tomadas(ids[0], 1, 10);
    const ruim = `NFS-e 1 - ${chaveDe(1)}`;
    await db.run("UPDATE notas_tomadas SET competencia = '2020-01-01' WHERE id = ?", `${ids[0]}-t1`); // a primeira na ordem da cópia
    nuvem.antes = async (caminho) => (caminho.includes(ruim) ? resposta() : null);
    for (let hora = 0; hora < 3; hora++) { await db.run('UPDATE onedrive_config SET esperar_ate = NULL, na_fila_ate = NULL WHERE usuario_id = ?', usuarioId); await fil.verificar(); await entregarTudo(); }
    assert.equal(await registrados(usuarioId), 18);
    const e = await od.estado(usuarioId);
    assert.deepEqual([...new Set(e.falhas.map((f) => f.numero))], ['1']);
    assert.notEqual((await od.situacao(usuarioId))?.estado, 'reconectar');
  });
}

test('erro da conta sem prazo (login da Microsoft fora do ar): a tela mostra o motivo e quando tenta de novo', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 1);
  nuvem.loginFora = true;
  await fil.pedir(usuarioId); await entregarTudo();
  nuvem.loginFora = false;
  const e = await od.estado(usuarioId);
  assert.deepEqual([e.copia, e.progresso.falhas], ['parada', 0]);
  assert.match(e.ultimoErro, /não respondeu/); assert.ok(e.continuaEm);
});

test('/api/saude: a cópia só conta como terminada quando terminou; conta parada por erro ou fila sem resposta não', async () => {
  const quando = async () => (await db.get("SELECT concluida_em AS x FROM tarefas_agendadas WHERE nome = 'onedrive'"))?.x ?? null;
  await db.run('DELETE FROM onedrive_config'); await db.run("DELETE FROM tarefas_agendadas WHERE nome = 'onedrive'");
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 1);
  assert.equal((await fil.verificar()).publicadas, 1);
  assert.equal(await quando(), null, 'publicar não é copiar');
  await fil.verificar();
  assert.equal(await quando(), null, 'mensagem ainda na fila');
  nuvem.renovacaoRecusada = true;
  await entregarTudo(); await fil.verificar();
  assert.equal(await quando(), null, 'conexão desfeita');
  nuvem.renovacaoRecusada = false;
  await od.liberarFalhas(usuarioId); await fil.pedir(usuarioId); await entregarTudo();
  assert.ok(await quando());
  await db.run("DELETE FROM tarefas_agendadas WHERE nome = 'onedrive'");
  assert.deepEqual(await fil.verificar(), { contas: 0, publicadas: 0 });
  assert.ok(await quando(), 'tudo em dia: a rede de segurança também atesta');
});

test('Início: nota nova depois de dias parados não vira aviso de "parada" enquanto a cópia dela está na fila', async () => {
  const { usuarioId, ids } = await conta();
  await db.run('UPDATE onedrive_config SET ultima_exportacao_em = ? WHERE usuario_id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), usuarioId);
  await tomadas(ids[0], 1, 1);
  assert.equal((await od.situacao(usuarioId)).estado, 'parada');
  await fil.pedir(usuarioId);
  assert.equal(await od.situacao(usuarioId), null);
});

// ---------------------------------------------------------------- disparos e rede de segurança
test('a fila fora do ar não segura quem emitiu, e a rede de segurança publica depois', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 1);
  nuvem.filaFora = true;
  assert.equal(await fil.pedirDaEmpresa(ids[0]), false);
  nuvem.filaFora = false;
  assert.deepEqual(await fil.verificar(), { contas: 1, publicadas: 1 });
  assert.equal(fila[0].conta, usuarioId);
});

test('conta sem OneDrive, pausada ou mensagem sem sentido: nada é publicado nem copiado; reativar retoma', async () => {
  const sem = await conta(1, { conectar: false });
  await tomadas(sem.ids[0], 1, 1);
  assert.equal(await fil.pedirDaEmpresa(sem.ids[0]), false);
  assert.equal((await fil.receber({ conta: sem.usuarioId })).situacao, 'desconectada');
  for (const m of [null, {}, { conta: 5 }, 'x']) assert.equal((await fil.receber(m)).situacao, 'ignorada');
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 1);
  await od.configurar(usuarioId, { ativo: false });
  assert.equal(await fil.pedir(usuarioId), false);
  assert.equal((await fil.receber({ conta: usuarioId })).situacao, 'desligada');
  assert.equal((await fil.verificar()).contas, 0);
  await od.configurar(usuarioId, { ativo: true });
  assert.equal(await fil.pedir(usuarioId), true);
  assert.equal(nuvem.puts, 0);
});

test('a rota da rede de segurança exige o segredo e só publica: não copia nada', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 2);
  assert.equal((await app.inject({ url: '/api/cron/onedrive' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/cron/onedrive', headers: { authorization: 'Bearer errado' } })).statusCode, 401);
  const r = await app.inject({ url: '/api/cron/onedrive', headers: { authorization: 'Bearer segredo-do-cron' } });
  assert.deepEqual(r.json(), { ok: true, contas: 1, publicadas: 1 });
  assert.equal(nuvem.puts, 0);
  assert.equal(fila[0].conta, usuarioId);
});

test('fora da Vercel: o mesmo laço roda no próprio servidor, até o fim', async () => {
  const { usuarioId, ids } = await conta();
  await tomadas(ids[0], 1, 60);
  nuvem.demoraMs = 3;
  const local = criarFilaOneDrive({ db, onedrive: od, tempoMs: 60 });
  assert.equal(await local.pedir(usuarioId), true);
  await local.ociosa();
  assert.equal(await registrados(usuarioId), 120);
  assert.equal(nuvem.puts, 120);
  await local.parar();
});

// ---------------------------------------------------------------- Vercel
test('a função da fila (Node puro) entende a mensagem do Vercel Queues, confirma e devolve com espera quando a cópia está ocupada', async () => {
  const chamadas = []; let erro = null;
  const cliente = new QueueClient({ region: 'gru1', token: 't', deploymentId: 'dpl_teste', resolveBaseUrl: () => new URL('https://fila.teste') });
  const original = globalThis.fetch;
  globalThis.fetch = async (url, op = {}) => { chamadas.push([op.method, new URL(url).pathname, op.body ? String(op.body) : null]); return new Response(op.method === 'DELETE' ? null : '{"success":true}', { status: op.method === 'DELETE' ? 204 : 200, headers: { 'content-type': 'application/json' } }); };
  const recebidas = [];
  const funcao = criarConsumidor({ cliente, servidor: async () => ({ ctx: { filaOneDrive: { receber: async (m) => { recebidas.push(m); if (erro) throw erro; } } } }) });
  const entregar = async () => {
    const r = { codigo: null, corpo: null };
    const res = { status(c) { r.codigo = c; return this; }, json(x) { r.corpo = x; return this; }, end() { return this; }, setHeader() {} };
    await funcao({ method: 'POST', body: { conta: 'u-1' }, headers: { 'content-type': 'application/json', 'ce-type': 'com.vercel.queue.v2beta', 'ce-vqsqueuename': TOPICO, 'ce-vqsconsumergroup': 'grupo', 'ce-vqsmessageid': 'msg-1',
      'ce-vqsreceipthandle': 'recibo-1', 'ce-vqsdeliverycount': '1', 'ce-vqscreatedat': new Date().toISOString(), 'ce-vqsexpiresat': new Date(Date.now() + 3600_000).toISOString(), 'ce-vqsregion': 'gru1',
      'ce-vqsvisibilitydeadline': new Date(Date.now() + 300_000).toISOString() } }, res);
    return r;
  };
  try {
    assert.equal((await entregar()).codigo, 200);
    assert.deepEqual(recebidas, [{ conta: 'u-1' }]);
    assert.equal(chamadas.at(-1)[0], 'DELETE', 'confirmada: não volta');
    chamadas.length = 0;
    erro = new CopiaEmAndamento();
    await entregar();
    assert.ok(!chamadas.some((c) => c[0] === 'DELETE'), 'não confirmada');
    assert.match(chamadas.at(-1)[2], /60/, 'volta em 60 segundos');
  } finally { globalThis.fetch = original; }
});

test('vercel.json: agenda e gatilho da fila de acordo com o que o código espera; nenhum "crons" sobrou', () => {
  const v = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.equal(v.crons, undefined, 'com os dois, tudo rodaria em dobro');
  assert.deepEqual(Object.fromEntries(Object.entries(v.schedules).map(([k, x]) => [k, [x.schedule, x.path, x.requestMethod]])), {
    onedrive: ['7,37 * * * *', '/api/cron/onedrive', 'GET'], sincronizar: ['7 * * * *', '/api/cron/sincronizar', 'GET'], pendentes: ['17 11 * * *', '/api/cron/pendentes', 'GET'] });
  // Hobby: 5.000 execuções por mês, agendadas ou manuais.
  assert.ok(31 * (24 * 2 + 24 + 1) < 2500);
  const f = v.functions['api/onedrive-fila.mjs'];
  assert.equal(f.maxDuration, 300);
  assert.equal(f.includeFiles, v.functions['api/index.mjs'].includeFiles, 'o PDF depende destes arquivos');
  assert.deepEqual(f.experimentalTriggers, [{ type: 'queue/v2beta', topic: TOPICO, maxConcurrency: 1, maxDeliveries: 8, retryAfterSeconds: 60 }]);
  // O pacote mora em server/node_modules: é de lá (server/src) que ele é importado, nunca de api/.
  assert.ok(createRequire(new URL('../src/onedrive/consumidor.js', import.meta.url)).resolve('@vercel/queue').includes('/server/node_modules/'));
  assert.ok(!/@vercel\/queue/.test(readFileSync(new URL('../../api/onedrive-fila.mjs', import.meta.url), 'utf8').replace(/^\/\/.*$/gm, '')));
});
