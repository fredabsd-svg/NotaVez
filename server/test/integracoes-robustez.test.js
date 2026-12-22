// Robustez das integrações (ACBr, OneDrive e e-mail): o que acontece quando uma peça falha no meio, quando a empresa sai do
// app ou muda de conta, e se uma empresa, um documento ou um arquivo com problema atrapalha os outros.
process.env.NODE_ENV = 'test';
process.env.CRON_SECRET = 'segredo-do-cron';

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { criarAcbrSimulada } from './apoio/acbr-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarAcbr } = await import('../src/nfe/acbr.js');
const { exportarConta, validarConteudo, aplicarPlano } = await import('../src/backup/dados.js');
const { cifrar, decifrar, indiceCego } = await import('../src/security/cripto.js');

const acbr = criarAcbrSimulada();
Object.assign(process.env, acbr.env);
const cert = gerarCertificadoTeste({});
const json = (status, corpo, headers = {}) => new Response(corpo === undefined ? '' : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...headers } });

// Microsoft (login e OneDrive) e Google simulados.
const nuvem = { arquivos: new Map(), acessos: 0, validos: new Set(), aoGravar: null, revogados: [] };
async function fetchLogin(url, op = {}) {
  if (url.includes('oauth2.googleapis.com/revoke')) { nuvem.revogados.push(new URLSearchParams(op.body).get('token')); return json(200, {}); }
  const acesso = `acesso-${++nuvem.acessos}`;
  nuvem.validos.add(acesso);
  return json(200, { access_token: acesso, expires_in: 3600, refresh_token: `rt-${nuvem.acessos}` });
}
async function fetchGraph(url, op = {}) {
  if (!nuvem.validos.has(String(op.headers?.Authorization || '').replace('Bearer ', ''))) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
  const caminho = /root:\/(.+):\/content/.exec(url)[1].split('/').map(decodeURIComponent).join('/');
  nuvem.arquivos.set(caminho, Buffer.from(op.body).toString('utf8'));
  await nuvem.aoGravar?.(caminho);
  return json(201, { id: 'x' });
}
const noOneDrive = (re) => [...nuvem.arquivos.keys()].filter((k) => re.test(k)).sort();

let app; let db; let nfe; let od;
before(async () => {
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchAcbr: acbr.fetch, fetchGraph, fetchEmailOAuth: fetchLogin,
    emailOAuth: { microsoft: { clientId: 'x', clientSecret: 'y', tenant: 'common' }, google: { clientId: 'x', clientSecret: 'y' } },
    consultarCnpj: async () => ({ email: 'contato@empresa.test', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA A', numero: '1', bairro: 'CENTRO' } }) });
  ({ db, nfeRecebidas: nfe, onedrive: od } = app.ctx);
});
after(async () => { await app.close(); });
// Cada teste usa contas e CNPJs próprios; as falhas programadas e o "OneDrive" começam limpos.
beforeEach(async () => { acbr.estado.falhas.length = 0; acbr.estado.manifestacaoPendente = false; nuvem.arquivos.clear(); nuvem.aoGravar = null;
  await db.run('UPDATE nfe_distribuicao SET ativa = 0, cursor = NULL'); await db.run('DELETE FROM acbr_desligamentos'); await db.run('DELETE FROM onedrive_config'); });

let n = 0;
async function conta() {
  const email = `robustez-${++n}@exemplo.com`;
  const cookies = new Map();
  const api = async (method, url, payload, headers = {}) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.100.${n}`, headers: { cookie: [...cookies].map((c) => c.join('=')).join('; '), ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...headers } });
    for (const c of [r.headers['set-cookie'] || []].flat()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); if (v) cookies.set(k, v); else cookies.delete(k); }
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers };
  };
  assert.equal((await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' })).status, 200);
  return { api, usuarioId: (await db.get('SELECT id FROM usuarios WHERE email = ?', email)).id };
}
let raiz = 10_000_000;
const cnpjNovo = () => {
  const base = `${++raiz}0001`;
  const dv = (b) => { let p = b.length === 12 ? 5 : 6; let s = 0; for (const c of b) { s += Number(c) * p; p = p === 2 ? 9 : p - 1; } const r = s % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dv(base); return `${base}${d1}${dv(base + d1)}`;
};
async function empresa(usuarioId, { documento = cnpjNovo(), nome = `EMPRESA ${raiz}`, ativar = {} } = {}) {
  const id = await app.ctx.repo.salvarPrestador(usuarioId, null, { tipoDocumento: 'CNPJ', documento, nome, municipioIbge: '3550308', opSimpNac: '2', ambiente: 'producao' });
  await app.ctx.repo.salvarCertificado(id, { pfx: cert.pfx, senha: cert.senha, info: { titular: nome, cnpj: documento, emissor: 'x', validoDe: new Date().toISOString(), validoAte: new Date(Date.now() + 864e7).toISOString() } });
  const p = await app.ctx.repo.prestador(id);
  if (ativar) await nfe.configurar(usuarioId, p, { ativa: true, intervaloHoras: 1, ...ativar });
  return p;
}
const naAcbr = (p) => acbr.estado.configuracoes.get(p.documento);
const envios = (chave) => acbr.estado.manifestacoes.filter((m) => m.chave_acesso === chave).length;
const notaDe = async (p, doc) => (await nfe.listar(p, { porPagina: 500 })).notas.find((x) => x.chaveAcesso === doc.chave_acesso);
const ler = (p) => nfe.sincronizar(p, { forcar: true });
const tomada = (p, i, xml = `<NFSe><infNFSe Id="NFS${String(i).padStart(50, '3')}"><nNFSe>7</nNFSe><DPS><infDPS><dCompet>2026-11-05</dCompet></infDPS></DPS></infNFSe></NFSe>`) => db.run(`INSERT INTO notas_tomadas (id, prestador_id, ambiente, nsu, chave_cifrada, chave_indice, resumo_cifrado, n_nfse, competencia, valor, situacao, xml_cifrado, baixada_em)
  VALUES (?, ?, 'producao', 1, ?, ?, ?, '7', '2026-11-05', '5', 'normal', ?, 'x')`, `tomada-${p.id}-${i}`, p.id, cifrar(String(i).padStart(50, '3')), indiceCego(`${p.id}-${i}`), cifrar({}), cifrar(xml));

// ------------------------------------------------------------------------------------------------ remoção
test('empresa removida: a busca e a Ciência automáticas são desligadas na ACBr; o cadastro e o certificado ficam lá', async () => {
  const { api, usuarioId } = await conta();
  const p = await empresa(usuarioId, { ativar: { cienciaAutomatica: true } });
  assert.equal(naAcbr(p).ciencia_automatica, true);
  assert.equal((await api('DELETE', `/api/empresas/${p.id}`)).status, 200);
  assert.deepEqual([naAcbr(p).distribuicao_automatica, naAcbr(p).ciencia_automatica], [false, false]);
  assert.ok(acbr.estado.certificados.has(p.documento) && acbr.estado.empresas.has(p.documento));
  assert.equal(acbr.estado.chamadas.filter((c) => c.metodo === 'DELETE').length, 0);
  assert.equal((await db.all('SELECT * FROM acbr_desligamentos')).length, 0);
});

test('conta excluída com a ACBr fora do ar: a exclusão não espera; a rodada automática desliga depois, com espera entre as tentativas', async () => {
  const { api, usuarioId } = await conta();
  const p1 = await empresa(usuarioId, { ativar: { cienciaAutomatica: true } });
  const p2 = await empresa(usuarioId);
  const voltar = acbr.falharSempre((m, c) => m === 'PUT' && c.endsWith('/distnfe'), 503);
  assert.equal((await api('DELETE', '/api/conta', { senha: 'senha-segura-1' })).status, 200);
  assert.equal(await db.get('SELECT 1 AS x FROM usuarios WHERE id = ?', usuarioId), undefined);
  const fila = await db.all('SELECT * FROM acbr_desligamentos ORDER BY documento_indice');
  assert.equal(fila.length, 2);
  assert.ok(fila.every((f) => f.tentativas === 1 && Date.parse(f.proxima_em) > Date.now() + 20 * 60_000));
  assert.ok(!JSON.stringify(fila).includes(p1.documento), 'o CNPJ fica cifrado');
  voltar();
  await nfe.sincronizarTodas({ ateMs: Date.now() + 30_000 });
  assert.equal(naAcbr(p1).distribuicao_automatica, true, 'ainda na espera');
  await db.run('UPDATE acbr_desligamentos SET proxima_em = ?', new Date(Date.now() - 1000).toISOString());
  const r = await nfe.sincronizarTodas({ ateMs: Date.now() + 30_000 });
  assert.equal(r.desligamentos.desligadas, 2);
  assert.ok([p1, p2].every((p) => naAcbr(p).distribuicao_automatica === false && naAcbr(p).ciencia_automatica === false));
  assert.equal((await db.all('SELECT * FROM acbr_desligamentos')).length, 0);
});

test('certificado removido: desliga na ACBr e no app; o mesmo CNPJ ativo em outra conta não é desligado', async () => {
  const a = await conta(); const b = await conta();
  const p = await empresa(a.usuarioId);
  assert.equal((await a.api('DELETE', '/api/certificado', undefined, { 'x-notavez-prestador': p.id })).status, 200);
  assert.equal(naAcbr(p).distribuicao_automatica, false);
  assert.equal((await nfe.estado(p)).ativa, false);
  // A empresa passou para outra conta e foi ativada lá; a fila antiga (ACBr fora do ar na remoção) não a desliga.
  const p2 = await empresa(a.usuarioId);
  const voltar = acbr.falharSempre((m, c) => m === 'PUT' && c.endsWith('/distnfe'), 503);
  assert.equal((await a.api('DELETE', `/api/empresas/${p2.id}`)).status, 200);
  assert.equal((await db.all('SELECT * FROM acbr_desligamentos')).length, 1);
  voltar();
  const nova = await empresa(b.usuarioId, { documento: p2.documento });
  assert.equal((await db.all('SELECT * FROM acbr_desligamentos')).length, 0, 'ativar tira o CNPJ da fila');
  await db.run(`INSERT INTO acbr_desligamentos (documento_indice, documento_cifrado, ambiente, intervalo_horas, proxima_em, criado_em) VALUES (?,?,'producao',1,'2026-01-01','2026-01-01')`,
    indiceCego(p2.documento), cifrar(p2.documento));
  await nfe.desligarRemovidas();
  assert.equal(naAcbr(nova).distribuicao_automatica, true);
  assert.equal((await db.all('SELECT * FROM acbr_desligamentos')).length, 0);
});

test('restaurar um backup sem a empresa que está ativa: ela sai da ACBr; a que continua ativa não é desligada', async () => {
  const { usuarioId } = await conta();
  const fica = await empresa(usuarioId);
  const conteudo = await exportarConta(db, usuarioId);
  const sai = await empresa(usuarioId);
  await db.transacao(() => aplicarPlano(db, usuarioId, validarConteudo(conteudo)));
  await nfe.desligarRemovidas();
  assert.equal(naAcbr(sai).distribuicao_automatica, false);
  assert.equal(naAcbr(fica).distribuicao_automatica, true);
  assert.equal((await nfe.estado(fica)).ativa, true);
  assert.equal((await db.all('SELECT * FROM acbr_desligamentos')).length, 0);
});

// ------------------------------------------------------------------------------------------------ manifestação
test('manifestação aceita pela ACBr e consulta do resultado com falha: fica pendente (nunca "rejeitada") e não aceita outra por cima', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  const doc = acbr.novaNota(p.documento, { numero: 11 });
  await ler(p);
  const nota = await notaDe(p, doc);
  acbr.estado.manifestacaoPendente = true;
  const voltar = acbr.falharSempre((m, c) => m === 'GET' && /\/manifestacoes\/man_/.test(c), 429);
  const m = await nfe.manifestar(usuarioId, p, nota.id, '210220', null);
  assert.equal(m.situacao, 'pendente');
  await assert.rejects(nfe.manifestar(usuarioId, p, nota.id, '210200', null), (e) => e.status === 409);
  assert.equal(envios(doc.chave_acesso), 1);
  voltar();
  acbr.estado.manifestacoes.at(-1).status = 'registrado';
  await ler(p);
  assert.equal((await notaDe(p, doc)).situacao, 'desconhecida');
  assert.equal((await db.all('SELECT 1 AS x FROM nfe_manifestacoes WHERE prestador_id = ?', p.id)).length, 1);
});

test('envio interrompido no meio ("enviando" sem dono): deixa de bloquear a nota, mas só depois de conferir com a ACBr', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  const [d1, d2] = [21, 22].map((numero) => acbr.novaNota(p.documento, { numero }));
  await ler(p);
  const orfa = async (doc, idadeMin) => {
    const x = await db.get('SELECT chave_cifrada, chave_indice FROM nfe_documentos WHERE prestador_id = ? AND acbr_id = ?', p.id, doc.id);
    const em = new Date(Date.now() - idadeMin * 60_000).toISOString();
    await db.run(`INSERT INTO nfe_manifestacoes (id, prestador_id, ambiente, chave_cifrada, chave_indice, tipo_evento, situacao, criado_em, atualizado_em)
      VALUES (?,?,'producao',?,?,'210220','enviando',?,?)`, `orfa-${doc.id}`, p.id, x.chave_cifrada, x.chave_indice, em, em);
  };
  await orfa(d1, 2);
  assert.deepEqual((await notaDe(p, d1)).possiveis, [], 'ainda pode estar sendo enviada');
  await db.run("UPDATE nfe_manifestacoes SET criado_em = ?, atualizado_em = ? WHERE id = ?", ...Array(2).fill(new Date(Date.now() - 30 * 60_000).toISOString()), `orfa-${d1.id}`);
  assert.equal((await notaDe(p, d1)).possiveis.length, 4);
  // Sem conseguir conferir, nada é enviado.
  const voltar = acbr.falharSempre((m, c) => m === 'GET' && c === '/distribuicao/nfe/manifestacoes', 429);
  await assert.rejects(nfe.manifestar(usuarioId, p, (await notaDe(p, d1)).id, '210220', null), (e) => e.status === 503 && /Nada foi enviado/.test(e.message));
  assert.equal(envios(d1.chave_acesso), 0);
  voltar();
  assert.equal((await nfe.manifestar(usuarioId, p, (await notaDe(p, d1)).id, '210220', null)).situacao, 'registrado');
  // A outra tinha chegado à ACBr: a conferência acha o registro mesmo atrás de mais de 100 já conhecidos, e nada é reenviado.
  await orfa(d2, 30);
  const reg = (id, chave, em) => ({ id, status: 'registrado', cpf_cnpj_autor: p.documento, chave_acesso: chave, tipo_evento: '210220', created_at: new Date(em).toISOString() });
  const lote = Array.from({ length: 130 }, (_, i) => acbr.novaNota(p.documento, { numero: 3000 + i }));
  acbr.estado.manifestacoes.unshift(...lote.map((d, i) => reg(`lote-${p.id}-${i}`, d.chave_acesso, Date.now() - i * 1000)), reg(`perdida-${p.id}`, d2.chave_acesso, Date.now() - 30 * 60_000));
  for (const [i, d] of lote.entries()) await db.run(`INSERT INTO nfe_manifestacoes (id, prestador_id, ambiente, chave_cifrada, chave_indice, tipo_evento, situacao, acbr_id, criado_em, atualizado_em)
    VALUES (?,?,'producao',?,?,'210220','registrado',?,'2026-01-01','2026-01-01')`, `l-${p.id}-${i}`, p.id, cifrar(d.chave_acesso), indiceCego(d.chave_acesso), `lote-${p.id}-${i}`);
  await assert.rejects(nfe.manifestar(usuarioId, p, (await notaDe(p, d2)).id, '210200', null), (e) => e.status === 409);
  assert.equal(envios(d2.chave_acesso), 1);
});

// ------------------------------------------------------------------------------------------------ leitura na ACBr
test('um XML que sempre falha não trava os outros nem as manifestações, e espera para ser tentado de novo', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  const docs = [31, 32, 33, 34, 35].map((numero) => acbr.novaNota(p.documento, { numero }));
  acbr.estado.manifestacoes.push({ id: `fora-${p.id}`, status: 'registrado', cpf_cnpj_autor: p.documento, chave_acesso: docs[0].chave_acesso, tipo_evento: '210200' });
  const ruim = `/distribuicao/nfe/documentos/${docs[4].id}/xml`;
  acbr.falharSempre((m, c) => c === ruim, 404);
  const r = await ler(p);
  assert.deepEqual([r.xmlsBaixados, r.xmlsComFalha], [4, 1]);
  assert.equal((await notaDe(p, docs[0])).situacao, 'confirmada');
  await ler(p); await ler(p);
  assert.equal(acbr.estado.chamadas.filter((c) => c.caminho === ruim).length, 1);
});

test('a empresa que falha não passa na frente das outras na rodada automática', async () => {
  const { usuarioId } = await conta();
  const ps = [await empresa(usuarioId), await empresa(usuarioId), await empresa(usuarioId)];
  acbr.falharSempre((m, c) => c === '/distribuicao/nfe/documentos', 402);
  const quando = async () => new Map((await db.all('SELECT prestador_id, ultima_tentativa_em AS em FROM nfe_distribuicao')).map((x) => [x.prestador_id, x.em]));
  await nfe.sincronizarTodas({ ateMs: Date.now() + 30_000 });
  const antes = await quando();
  assert.ok(ps.every((p) => antes.get(p.id)), 'a tentativa que falhou também conta');
  await db.run("UPDATE nfe_distribuicao SET ultima_tentativa_em = '2026-01-01T00:00:00.000Z' WHERE prestador_id = ?", ps[1].id);
  acbr.estado.chamadas.length = 0;
  await nfe.sincronizarTodas({ ateMs: Date.now() + 30_000 });
  assert.equal(acbr.estado.chamadas.find((c) => c.caminho === '/distribuicao/nfe/documentos').query.cpf_cnpj, ps[1].documento);
});

test('rodada sem nada novo: poucas consultas ao banco, por mais documentos que existam', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  for (let i = 0; i < 60; i++) {
    const d = acbr.novaNota(p.documento, { numero: 4000 + i });
    acbr.estado.manifestacoes.push({ id: `c-${p.id}-${i}`, status: 'registrado', cpf_cnpj_autor: p.documento, chave_acesso: d.chave_acesso, tipo_evento: '210210' });
  }
  for (let i = 0; i < 3; i++) await ler(p);
  let consultas = 0;
  const originais = { ...db };
  for (const k of ['get', 'all', 'run']) db[k] = (...a) => { consultas++; return originais[k](...a); };
  try { assert.equal((await ler(p)).documentosNovos, 0); } finally { Object.assign(db, originais); }
  assert.ok(consultas < 20, `${consultas} consultas`);
});

test('NF-e completa de outro destinatário (transportadora, autXML): fora das pendências e do OneDrive, visível em "Todas"', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  const minha = acbr.notaCompleta(acbr.novaNota(p.documento, { numero: 51 }));
  const terceiros = [52, 53].map((numero) => { const d = acbr.notaCompleta({ ...acbr.novaNota(p.documento, { numero }), _destinatario: '99888777000166' }); d._destinatario = p.documento; return d; });
  await ler(p);
  // A segunda é de uma leitura antiga, de quando o app ainda não conferia o destinatário.
  await db.run('UPDATE nfe_documentos SET terceiro = NULL WHERE prestador_id = ? AND acbr_id = ?', p.id, terceiros[1].id);
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  await od.exportarConta(usuarioId);
  assert.ok(noOneDrive(/NF-e 51 /).length === 2 && noOneDrive(/NF-e 5[23] /).length === 0, noOneDrive(/./).join('\n'));
  await ler(p);
  for (const d of terceiros) {
    const x = await notaDe(p, d);
    assert.deepEqual([x.situacao, x.terceiro, x.diasRestantes, x.possiveis], ['terceiro', true, null, []]);
    await assert.rejects(nfe.manifestar(usuarioId, p, x.id, '210200', null), (e) => e.status === 409 && /não é a destinatária/.test(e.message));
  }
  assert.equal((await notaDe(p, minha)).situacao, 'sem_manifestacao');
  assert.equal((await nfe.listar(p, { situacao: 'pendentes' })).total, 1);
});

test('emitente com CNPJ alfanumérico: o documento aparece inteiro (inclusive o guardado sem as letras) e a busca acha', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  const d = acbr.novaNota(p.documento, { numero: 61, emitente: '12ABC34501DE35', nome: 'FORNECEDOR ALFA' });
  await ler(p);
  assert.equal(JSON.parse(decifrar((await db.get('SELECT dados_cifrados AS x FROM nfe_documentos WHERE acbr_id = ?', d.id)).x)).emitenteDocumento, '12ABC34501DE35');
  await db.run('UPDATE nfe_documentos SET dados_cifrados = ? WHERE acbr_id = ?', cifrar({ emitenteDocumento: '123450135', emitenteNome: 'FORNECEDOR ALFA' }), d.id);
  assert.equal((await notaDe(p, d)).emitente.documento, '12ABC34501DE35');
  assert.equal((await nfe.listar(p, { busca: '12.ABC.345' })).total, 1);
});

test('trocar o ambiente da busca de NF-e recomeça a leitura (o NSU é de cada ambiente)', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId, { ativar: { ambiente: 'homologacao' } });
  await db.run(`UPDATE nfe_distribuicao SET ultimo_nsu = 900000, cursor = '{"nsu":900000,"pular":0,"maiorNsu":900000}' WHERE prestador_id = ?`, p.id);
  await nfe.configurar(usuarioId, p, { ativa: true, ambiente: 'homologacao', intervaloHoras: 2 });
  assert.equal((await db.get('SELECT ultimo_nsu AS x FROM nfe_distribuicao WHERE prestador_id = ?', p.id)).x, 900000, 'sem trocar o ambiente, continua de onde parou');
  await nfe.configurar(usuarioId, p, { ativa: true, ambiente: 'producao', intervaloHoras: 1 });
  for (let i = 0; i < 80; i++) acbr.novaNota(p.documento, { numero: 5000 + i });
  assert.equal((await ler(p)).documentosNovos, 80);
});

test('CNPJ que muda de conta: a manifestação feita fora do app entra também na conta nova', async () => {
  const a = await conta(); const b = await conta();
  const p = await empresa(a.usuarioId);
  const d = acbr.novaNota(p.documento, { numero: 71 });
  acbr.estado.manifestacoes.push({ id: `ext-${p.id}`, status: 'registrado', cpf_cnpj_autor: p.documento, chave_acesso: d.chave_acesso, tipo_evento: '210200' });
  await ler(p);
  await nfe.configurar(a.usuarioId, p, { ativa: false, intervaloHoras: 24 });
  const nova = await empresa(b.usuarioId, { documento: p.documento });
  await ler(nova);
  assert.equal((await notaDe(p, d)).situacao, 'confirmada');
  assert.equal((await notaDe(nova, d)).situacao, 'confirmada');
});

test('token da ACBr: a trava lê o que a outra instância gravou (READ COMMITTED) e nada é escrito depois de uma falha do banco', async () => {
  const escritas = []; let opcoes = null;
  const falso = { get: async () => undefined, transacao: async (fn, o) => { opcoes = o; return fn(); },
    run: async (sql) => { escritas.push(sql); throw Object.assign(new Error('could not serialize'), { code: '40001' }); } };
  await assert.rejects(criarAcbr({ db: falso, fetch: acbr.fetch }).obterToken(), (e) => e.code === '40001');
  assert.equal(opcoes?.isolamento, 'READ COMMITTED');
  assert.equal(escritas.length, 1);
});

// ------------------------------------------------------------------------------------------------ OneDrive
test('DANFE indisponível na ACBr: o XML vai assim mesmo, as outras empresas não esperam e o PDF não é pedido sem parar', async () => {
  const { usuarioId } = await conta();
  const p1 = await empresa(usuarioId, { nome: 'PRIMEIRA' }); const p2 = await empresa(usuarioId, { nome: 'SEGUNDA', ativar: null });
  for (let i = 0; i < 6; i++) acbr.notaCompleta(acbr.novaNota(p1.documento, { numero: 6000 + i }));
  await ler(p1);
  await tomada(p2, 1);
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  const pdfs = () => acbr.estado.chamadas.filter((c) => /\/pdf$/.test(c.caminho)).length;
  const antes = pdfs();
  const voltar = acbr.falharSempre((m, c) => /\/pdf$/.test(c), 402);
  const r = await od.exportarConta(usuarioId);
  assert.equal(r.falhas, 1);
  assert.equal(noOneDrive(/PRIMEIRA.*\.xml$/).length, 6);
  assert.equal(noOneDrive(/SEGUNDA.*NFS-e Tomadas/).length, 2);
  assert.equal(pdfs() - antes, 1, 'a primeira falha geral da ACBr encerra os DANFE da rodada');
  voltar();
  await od.exportarConta(usuarioId);
  assert.equal(noOneDrive(/PRIMEIRA.*\.pdf$/).length, 5, 'o que falhou espera; os outros vão');
  await db.run('UPDATE onedrive_envios SET proxima_em = ? WHERE proxima_em IS NOT NULL', new Date(Date.now() - 1000).toISOString());
  await od.exportarConta(usuarioId);
  assert.equal(noOneDrive(/PRIMEIRA.*\.pdf$/).length, 6);
  assert.equal((await od.estado(usuarioId)).enviados.nfe_entrada, 12);
});

test('rodízio: a rodada seguinte começa pela empresa depois da última atendida', async () => {
  const { usuarioId } = await conta();
  const ps = [await empresa(usuarioId, { nome: 'UM', ativar: null }), await empresa(usuarioId, { nome: 'DOIS', ativar: null })];
  for (const p of ps) for (let i = 1; i <= 3; i++) await tomada(p, i);
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  const umaNota = () => { let fim = false; nuvem.aoGravar = (c) => { if (c.endsWith('.pdf')) fim = true; }; const agora = Date.now; const ate = agora() + 60_000;
    Date.now = () => (fim ? ate + 1 : agora()); return od.exportarConta(usuarioId, { ateMs: ate }).finally(() => { Date.now = agora; nuvem.aoGravar = null; }); };
  assert.equal((await umaNota()).restantes, true);
  assert.deepEqual([noOneDrive(/\/UM - /).length, noOneDrive(/\/DOIS - /).length], [2, 0]);
  await db.run('UPDATE onedrive_config SET exportando_ate = NULL');
  await umaNota();
  assert.deepEqual([noOneDrive(/\/UM - /).length, noOneDrive(/\/DOIS - /).length], [2, 2]);
});

test('milhares de NF-e já copiadas: uma consulta por empresa (não uma por nota) e o prazo vale também entre empresas', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  for (let i = 0; i < 40; i++) acbr.novaNota(p.documento, { numero: 7000 + i });
  await nfe.sincronizar(p, { forcar: true, limiteXml: 100 });
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 40);
  let consultas = 0;
  const originais = { ...db };
  for (const k of ['get', 'all']) db[k] = (...a) => { consultas++; return originais[k](...a); };
  try { assert.equal((await od.exportarConta(usuarioId)).arquivos, 0); } finally { Object.assign(db, originais); }
  assert.ok(consultas < 15, `${consultas} consultas`);
  assert.equal((await od.exportarConta(usuarioId, { ateMs: Date.now() - 1 })).restantes, true);
});

test('outra conta Microsoft: tudo é copiado de novo; a mesma conta: não; a cópia em andamento da conexão antiga para', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId, { ativar: null });
  for (let i = 1; i <= 3; i++) await tomada(p, i);
  await od.conectar(usuarioId, { conta: 'pessoal@x', nome: 'P', refreshToken: 'rt-p' });
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 6);
  await od.conectar(usuarioId, { conta: 'pessoal@x', nome: 'P', refreshToken: 'rt-p2' });
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 0, 'conectar de novo a mesma conta não recopia');
  await od.desconectar(usuarioId);
  await od.conectar(usuarioId, { conta: 'escritorio@x', nome: 'E', refreshToken: 'rt-e' });
  // No meio desta cópia, a pessoa troca de conta outra vez.
  let trocou = false;
  nuvem.aoGravar = async () => { if (!trocou) { trocou = true; await new Promise((r) => setTimeout(r, 5)); await od.conectar(usuarioId, { conta: 'final@x', nome: 'F', refreshToken: 'rt-f' }); } };
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 0);
  nuvem.arquivos.clear();
  assert.equal((await od.estado(usuarioId)).conta, 'final@x');
  assert.equal((await od.estado(usuarioId)).ultimoErro, null, 'o fim da cópia antiga não mexe na conexão nova');
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 6);
  assert.equal(nuvem.arquivos.size, 6);
});

test('mês da NF-e pela data local do XML; matriz e filial de nome comprido em pastas separadas', async () => {
  const { usuarioId } = await conta();
  const nome = 'ASSOCIACAO DOS PRODUTORES RURAIS E AGRICULTORES FAMILIARES DO ASSENTAMENTO SANTA CLARA DO VALE DO RIO ARAGUAIA E REGIAO';
  const ps = [await empresa(usuarioId, { nome }), await empresa(usuarioId, { nome })];
  const d = acbr.novaNota(ps[0].documento, { numero: 81, autorizadaEm: '2026-11-30T22:31:00-03:00' });
  d._xml = d._xml.replace(/<dhEmi>[^<]*/, '<dhEmi>2026-11-30T22:30:00-03:00');
  acbr.novaNota(ps[1].documento, { numero: 82, emitidaEm: '2026-12-01T02:30:00Z', autorizadaEm: '2026-12-01T02:31:00Z' });
  await ler(ps[0]); await ler(ps[1]);
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  await od.exportarConta(usuarioId);
  assert.equal(noOneDrive(/NF-e Entrada\/2026-11\/NF-e 8[12] /).length, 2, noOneDrive(/./).join('\n'));
  const pastas = new Set(noOneDrive(/./).map((k) => k.split('/')[1]));
  assert.ok(ps.every((p) => [...pastas].some((x) => x.endsWith(` - ${p.documento}`) && x.length <= 120)), [...pastas].join('\n'));
});

test('nota importada que depois foi conferida com a Receita: o XML oficial substitui o que a pessoa trouxe', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId, { ativar: null });
  const xml = (d) => `<NFSe><infNFSe Id="NFS${'4'.repeat(50)}"><nNFSe>5</nNFSe><DPS><infDPS><dCompet>2026-11-01</dCompet><serv><cServ><xDescServ>${d}</xDescServ></cServ></serv></infDPS></DPS></infNFSe></NFSe>`;
  const rascunho = { valor: '10.00', competencia: '2026-11-01' };
  const id = await app.ctx.repo.registrarImportada(p.id, null, { rascunho, chaveAcesso: '4'.repeat(50), nNfse: '5', emitidaEm: '2026-11-05', ambiente: 'producao', xml: xml('DA PESSOA'), contexto: p });
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 2);
  assert.ok(await app.ctx.repo.reconferirImportada(p.id, id, { xml: xml('OFICIAL'), nNfse: '5', emitidaEm: '2026-11-05', ambiente: 'producao', rascunho }));
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 2);
  assert.match(nuvem.arquivos.get(noOneDrive(/\.xml$/)[0]), /OFICIAL/);
  assert.equal((await od.exportarConta(usuarioId)).arquivos, 0);
});

test('token do OneDrive recusado no meio da rodada: renova uma vez e continua, sem pedir para conectar de novo', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId, { ativar: null });
  for (let i = 1; i <= 2; i++) await tomada(p, i);
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: `rt-inicial-${p.id}` });
  let vencido = false;
  nuvem.aoGravar = () => { if (!vencido) { vencido = true; nuvem.validos.clear(); } };
  const r = await od.exportarConta(usuarioId);
  assert.deepEqual([r.arquivos, r.falhas], [4, 0], JSON.stringify(r));
  const e = await od.estado(usuarioId);
  assert.equal(e.ultimoErro, null);
  const guardado = JSON.parse(decifrar((await db.get('SELECT dados_cifrados AS x FROM onedrive_config WHERE usuario_id = ?', usuarioId)).x));
  assert.equal(guardado.refreshToken, `rt-${nuvem.acessos}`, 'o último refresh token fica guardado');
});

test('rodada do OneDrive: antes da cópia, lê as NF-e recebidas, com parte do tempo', async () => {
  const { usuarioId } = await conta();
  const p = await empresa(usuarioId);
  acbr.novaNota(p.documento, { numero: 91 });
  await od.conectar(usuarioId, { conta: 'a@x', nome: 'A', refreshToken: 'rt' });
  const r = await app.inject({ url: '/api/cron/onedrive', headers: { authorization: 'Bearer segredo-do-cron' } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().nfe.concluidas, 1);
  assert.equal(noOneDrive(/NF-e 91 .*resumo\.xml$/).length, 1, 'a nota lida agora já vai na mesma rodada');
});

// ------------------------------------------------------------------------------------------------ e-mail
test('conectar de novo a mesma conta Google não revoga (desfaria a conexão nova); outra conta revoga a anterior', async () => {
  const { usuarioId } = await conta();
  const ligar = (contaGoogle, refreshToken) => app.ctx.email.conectarOAuth(usuarioId, { provedor: 'google', conta: contaGoogle, nome: 'X', refreshToken });
  await ligar('a@gmail.test', 'g1');
  await ligar('a@gmail.test', 'g2');
  assert.deepEqual(nuvem.revogados, []);
  await ligar('b@gmail.test', 'g3');
  assert.deepEqual(nuvem.revogados, ['g2']);
});

test('conexão do OneDrive abandonada não muda para onde volta a conexão do e-mail', async () => {
  const { api } = await conta();
  await api('POST', '/api/onedrive/conectar', {});
  const r = await api('POST', '/api/email/oauth/microsoft/iniciar', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok([r.headers['set-cookie']].flat().some((c) => /^nv_oauth_destino=;/.test(c)));
});
