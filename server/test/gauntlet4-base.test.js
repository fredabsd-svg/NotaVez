// Gauntlet, rodada 4 (base: banco, segurança, backup e assistente). Cada teste reproduz um defeito confirmado:
// falhava antes da correção. Os que só aparecem num PostgreSQL de verdade têm aqui o equivalente mais próximo.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
process.env.NOTAVEZ_TIMEOUT_SEFIN_MS = '1500';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { abrirBanco } = await import('../src/db/banco.js');
const { criarArquivo } = await import('../src/backup/formato.js');
const { exportarConta, hashLinhas, ESQUEMA, validarConteudo, aplicarPlano, verificarRestauracao, MAX_NUMERO_DPS, SALTO_NUMERO_DPS } = await import('../src/backup/dados.js');
const { criarLimites } = await import('../src/security/limites.js');
const { cifrar } = await import('../src/security/cripto.js');
const { chamarModelo } = await import('../src/ia/adaptadores.js');
const { criarServicoIa } = await import('../src/ia/servico.js');
const { extrairAnexo } = await import('../src/ia/anexos.js');
const { criarBackup, restaurarBackup } = await import('../scripts/backup.mjs');
const { zipSync, strToU8 } = await import('fflate');

const CNPJ = '11222333000181';
const OUTRO = '11444777000161';
const SENHA = 'senha-do-backup-2026';
const PARTE = 1_900_000;
const cert = gerarCertificadoTeste({ cnpj: CNPJ });
const esperar = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

let sefin; let app;
let modelo = null;         // o "modelo" de IA de cada teste
let antesDeEnviar = null;  // segura o envio da DPS à Receita simulada
const sondas = {};
const naoTratadas = [];
const aoRejeitar = (e) => naoTratadas.push(e);
before(async () => {
  process.on('unhandledRejection', aoRejeitar);
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, pausaEntreEmpresasMs: 0, intervaloSincronizacaoMs: 0, sondasBackup: sondas,
    chamarIa: async (op) => modelo(op),
    fabricaCliente: (o) => {
      const c = criarClienteSefin({ ...o, ca: sefin.ca });
      const enviar = c.enviarDps;
      c.enviarDps = async (...a) => { await antesDeEnviar?.(); return enviar.apply(c, a); };
      return c;
    } });
});
after(async () => { process.off('unhandledRejection', aoRejeitar); await app.close(); await sefin.fechar(); });

let ips = 0;
function sessao(a = app) {
  const remoteAddress = `203.0.113.${++ips}`;
  let cookie = '';
  return async (method, url, payload, headers = {}) => {
    const r = await a.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...headers } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    let body; try { body = r.json(); } catch { body = r.body; }
    return { status: r.statusCode, body };
  };
}
const certo = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400)); return r.body; };
// Conta com uma empresa, certificado, um cliente e um serviço.
async function conta(email, { cnpj = CNPJ, nome = 'Empresa Teste' } = {}) {
  const api = sessao();
  const { usuarioId } = certo(await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' }));
  const { empresaId } = certo(await api('POST', '/api/empresas', { documento: cnpj, nome, municipioIbge: '3550308', opSimpNac: '2' }));
  if (cnpj === CNPJ) certo(await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true }));
  const cliente = certo(await api('POST', '/api/clientes', { documento: '529.982.247-25', nome: `Maria de ${nome}`, email: 'maria@exemplo.com' })).cliente;
  const servico = certo(await api('POST', '/api/servicos', { apelido: 'Site', cTribNac: '010101', descricao: 'Criação de site', valorPadrao: '350,00' })).servico;
  return { api, usuarioId, empresaId, cliente, servico };
}
const comAssistente = async (c, extra = {}) => certo(await c.api('PUT', '/api/ia/config', { provedor: 'anthropic', modelo: 'modelo-teste', chave: 'chave-de-teste-123', senhaConta: 'senha-segura-1', ...extra }));
const novaConversa = async (c) => certo(await c.api('POST', '/api/ia/conversas', {})).conversa;
const rascunhoPronto = (c, valor = '350.00') => ({ clienteId: c.cliente.id, servicoId: c.servico.id, valor });
const contar = async (sql, ...p) => Number((await app.ctx.db.get(sql, ...p)).n);

// Backup da própria conta com o conteúdo adulterado: quem tem a senha consegue refazer o arquivo inteiro.
async function arquivoAdulterado(c, mexer) {
  const conteudo = await exportarConta(app.ctx.db, c.usuarioId);
  mexer(conteudo.tabelas);
  for (const [n, l] of Object.entries(conteudo.tabelas)) conteudo.manifesto[n] = { linhas: l.length, sha256: hashLinhas(l) };
  return conteudo;
}
async function restaurarArquivo(c, conteudo) {
  const arq = await criarArquivo(JSON.stringify(conteudo), SENHA, { criadoEm: conteudo.geradoEm, app: '0.1.0', esquema: ESQUEMA });
  const partes = Math.ceil(arq.texto.length / PARTE);
  const envio = certo(await c.api('POST', '/api/backup/envios', { nome: 'x.nsbackup', bytes: arq.bytes, sha256: arq.sha256, partes })).backup;
  for (let i = 0; i < partes; i++) certo(await c.api('PUT', `/api/backup/${envio.id}/partes/${i}`, { dados: arq.texto.slice(i * PARTE, (i + 1) * PARTE) }));
  return await c.api('POST', `/api/backup/${envio.id}/restaurar`, { senha: SENHA, senhaConta: 'senha-segura-1', confirmacao: 'RESTAURAR' });
}

// Modelo roteirizado: cada passo recebe o pedido montado pelo servidor.
const pede = (...chamadas) => ({ texto: '', chamadas: chamadas.map(([nome, args], i) => ({ id: `t${Date.now()}_${i}_${Math.random().toString(36).slice(2, 8)}`, nome, args })), fim: 'ferramentas', nativo: null, modeloUsado: 'roteiro' });
const diz = (texto) => ({ texto, chamadas: [], fim: 'fim', nativo: null, modeloUsado: 'roteiro' });
const ultimos = (op) => ([...op.historico].reverse().find((m) => m.papel === 'ferramentas')?.resultados || []).map((x) => ({ nome: x.nome, erro: x.erro, dados: JSON.parse(x.conteudo) }));

// ------------------------------------------------------------------ 1. isolamento entre contas
test('1) backup adulterado não faz a empresa passar pela de outra conta', async () => {
  const vitima = await conta('vitima@exemplo.com', { nome: 'Vítima' });
  const outro = await conta('invasor@exemplo.com', { cnpj: OUTRO, nome: 'Invasor' });
  const forjado = { id: vitima.empresaId, usuarioId: vitima.usuarioId, documento: CNPJ };
  for (const mexer of [
    (t) => { t.prestadores[0].config_fiscal = JSON.stringify(forjado); },
    (t) => { t.prestadores[0].contato_cifrado = JSON.stringify({ email: null, fone: null, id: vitima.empresaId }); },
  ]) {
    const r = await restaurarArquivo(outro, await arquivoAdulterado(outro, mexer));
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.equal(r.body.codigo, 'BACKUP_INVALIDO');
  }
  // Mesmo que uma linha assim já estivesse no banco, a leitura não a obedece.
  await app.ctx.db.run('UPDATE prestadores SET config_fiscal = ?, contato_cifrado = ? WHERE id = ?', JSON.stringify(forjado), cifrar(forjado), outro.empresaId);
  const p = await app.ctx.repo.prestadorDoUsuario(outro.usuarioId);
  assert.deepEqual([p.id, p.usuarioId, p.documento], [outro.empresaId, outro.usuarioId, OUTRO]);
  assert.deepEqual(certo(await outro.api('GET', '/api/clientes')).clientes.map((c) => c.nome), ['Maria de Invasor']);
  assert.equal(certo(await outro.api('GET', '/api/perfil')).certificado ?? null, null, 'não usa o certificado da outra conta');
});

test('1) campo desconhecido (backup de outra versão) sai com aviso e o resto volta', async () => {
  const c = await conta('campo-extra@exemplo.com');
  const r = await restaurarArquivo(c, await arquivoAdulterado(c, (t) => {
    t.prestadores[0].contato_cifrado = JSON.stringify({ email: 'fiscal@exemplo.com', fone: '11999990000', site: 'exemplo.com' });
  }));
  assert.ok(certo(r).avisos.some((a) => /contato_cifrado/.test(a) && /site/.test(a)), JSON.stringify(r.body.avisos));
  const p = await app.ctx.repo.prestadorDoUsuario(c.usuarioId);
  assert.deepEqual([p.email, p.fone, p.site], ['fiscal@exemplo.com', '11999990000', undefined]);
});

// ------------------------------------------------------------------ 2. numeração das DPS
test('2) backup não esgota a numeração de um CNPJ que outra conta também usa', async () => {
  const { repo } = app.ctx;
  await conta('numera@exemplo.com');
  const outro = await conta('numera-invasor@exemplo.com');
  const serie = '77';
  assert.equal(await repo.proximoNumeroDps(CNPJ, 'producao_restrita', serie), 1);
  const com = (ultimo, documento = CNPJ) => arquivoAdulterado(outro, (t) => { t.contadores_dps = [{ documento, ambiente: 'producao_restrita', serie, ultimo }]; });
  for (const ruim of [await com(2147483647), await com(-1), await com(5, '00000000000191')]) {
    const r = await restaurarArquivo(outro, ruim);
    assert.equal(r.status, 422, JSON.stringify(r.body));
  }
  assert.equal(await repo.proximoNumeroDps(CNPJ, 'producao_restrita', serie), 2, 'nada mudou');
  // Dentro da faixa, mas muito acima do usado aqui: avança só um salto, e a restauração avisa.
  const r = certo(await restaurarArquivo(outro, await com(MAX_NUMERO_DPS)));
  assert.ok(r.avisos.some((a) => /Numeração das DPS/.test(a)), JSON.stringify(r.avisos));
  assert.equal(await repo.proximoNumeroDps(CNPJ, 'producao_restrita', serie), 2 + SALTO_NUMERO_DPS + 1);
  // Avanço normal (o backup está um pouco à frente): vale o do arquivo, sem aviso.
  const perto = 2 + SALTO_NUMERO_DPS + 500;
  assert.deepEqual(certo(await restaurarArquivo(outro, await com(perto))).avisos, []);
  assert.equal(await repo.proximoNumeroDps(CNPJ, 'producao_restrita', serie), perto + 1);
  // Servidor novo (o emitente não existe lá): a numeração do arquivo vale inteira.
  const plano = validarConteudo(await com(1_234_567));
  const novo = await abrirBanco(':memory:', { url: '' });
  try {
    await novo.run("INSERT INTO usuarios (id, email, senha_hash, criado_em) VALUES ('u-novo', 'novo@exemplo.com', 'h', '2026-01-01')");
    const v = await novo.transacao(async () => { await aplicarPlano(novo, 'u-novo', plano); return await verificarRestauracao(novo, 'u-novo', plano); });
    // Servidor novo não sabe o que foi emitido depois do backup: avisa para conferir a numeração.
    assert.equal(v.avisos.length, 1);
    assert.match(v.avisos[0], /este servidor continua do número 1234567/);
    assert.equal((await novo.get('SELECT ultimo FROM contadores_dps WHERE serie = ?', serie)).ultimo, 1_234_567);
  } finally { await novo.fechar(); }
});

// ------------------------------------------------------------------ 3. conexão que cai
test('3) conexão encerrada pelo banco não derruba o servidor, parada no pool ou dentro de uma transação', async () => {
  // Um "PostgreSQL" mínimo: aceita a conexão, responde às consultas e encerra quando o teste manda.
  const abertas = new Set();
  const msg = (tipo, corpo) => { const b = Buffer.alloc(5 + corpo.length); b.write(tipo, 0); b.writeInt32BE(4 + corpo.length, 1); corpo.copy(b, 5); return b; };
  const pronto = msg('Z', Buffer.from('I'));
  const servidor = net.createServer((s) => {
    abertas.add(s); s.on('close', () => abertas.delete(s)); s.on('error', () => {});
    let inicio = true;
    s.on('data', () => {
      if (inicio) { inicio = false; s.write(Buffer.concat([msg('R', Buffer.alloc(4)), pronto])); } else s.write(Buffer.concat([msg('C', Buffer.from('SELECT 0\0')), pronto]));
    });
  });
  await new Promise((ok) => { servidor.listen(0, '127.0.0.1', ok); });
  const derrubar = async () => { for (const s of abertas) s.end(msg('E', Buffer.from('SFATAL\0C57P01\0Mterminating connection\0\0'))); await esperar(100); };
  const erroOriginal = console.error; console.error = () => {};
  const db = await abrirBanco(undefined, { url: `postgres://u@127.0.0.1:${servidor.address().port}/x?sslmode=disable`, esquema: false });
  try {
    await db.get('SELECT 1');
    await derrubar(); // parada no pool: sem ouvinte, o evento "error" encerrava o processo (aqui, reprova o teste)
    await db.get('SELECT 1');
    await assert.rejects(db.transacao(async () => { await db.get('SELECT 1'); await derrubar(); await db.get('SELECT 1'); }));
    await db.get('SELECT 1');
  } finally { console.error = erroOriginal; await db.fechar(); servidor.close(); }
});

// ------------------------------------------------------------------ 4. limite na confirmação de emissão
test('4) passar do limite ao tocar em "Emitir agora" responde 429, não emite e mantém o cartão', async () => {
  const c = await conta('limite-ia@exemplo.com');
  await comAssistente(c);
  modelo = (op) => { const u = ultimos(op)[0]; return !u ? pede(['criar_rascunho', rascunhoPronto(c)]) : u.nome === 'criar_rascunho' ? pede(['emitir_nota', { notaId: u.dados.nota.id }]) : diz('Confira e toque.'); };
  const conv = await novaConversa(c);
  const { pendentes } = certo(await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'emita' })).conversa;
  assert.equal(pendentes.length, 1);
  const chave = `custo:${c.usuarioId}`;
  for (let i = 0; i < 30; i++) await app.ctx.limites.consumir(chave, 30, 60_000).catch(() => {});
  const antes = sefin.estado.geradas.size; naoTratadas.length = 0;
  const r = await c.api('POST', `/api/ia/conversas/${conv.id}/emissao`, { notaId: pendentes[0].id, revisao: pendentes[0].revisao, emitir: true });
  await esperar(50);
  assert.equal(r.status, 429, JSON.stringify(r.body).slice(0, 200));
  assert.deepEqual(naoTratadas, [], 'promessa rejeitada sem tratamento derruba o processo');
  assert.equal(sefin.estado.geradas.size, antes);
  assert.equal(certo(await c.api('GET', `/api/ia/conversas/${conv.id}`)).conversa.pendentes.length, 1);
  await app.ctx.db.run('DELETE FROM limites_requisicoes');
  assert.equal(certo(await c.api('POST', `/api/ia/conversas/${conv.id}/emissao`, { notaId: pendentes[0].id, revisao: pendentes[0].revisao, emitir: true })).resultado.situacao, 'emitida');
});

// ------------------------------------------------------------------ 5. backup bruto do servidor
test('5) backup bruto do servidor volta inteiro: com backup de conta guardado e colunas com número no nome', async () => {
  const pasta = await mkdtemp(join(tmpdir(), 'nv-g4-'));
  const a = await criarApp({ banco: ':memory:', logger: false, servirWeb: false });
  let novo;
  try {
    const api = sessao(a);
    certo(await api('POST', '/api/conta/cadastrar', { email: 'bruto@exemplo.com', senha: 'senha-segura-1' }));
    const { empresaId } = certo(await api('POST', '/api/empresas', { documento: CNPJ, nome: 'Bruta', municipioIbge: '3550308', opSimpNac: '2' }));
    const { backup } = certo(await api('POST', '/api/backup', { senha: SENHA, senhaConta: 'senha-segura-1' }));
    await a.ctx.db.run("INSERT INTO nfe_documentos (id, prestador_id, ambiente, acbr_id, esquema, tipo_documento, xml_sha256, criado_em) VALUES ('d1', ?, 'producao', 'a1', 'procNFe', 'nota', 'abc123', '2026-01-01')", empresaId);
    const nota = certo(await api('POST', '/api/notas', { rascunho: { valor: '10.00' } })).nota;
    await a.ctx.repo.registrarEnvioEmail(empresaId, nota.id, { para: ['x@exemplo.com'] });
    await criarBackup(a.ctx.db, join(pasta, 'copia'));
    novo = await abrirBanco(':memory:', { url: '' });
    const manifesto = await restaurarBackup(novo, join(pasta, 'copia'));
    for (const [t, m] of Object.entries(manifesto.arquivos)) assert.equal(Number((await novo.get(`SELECT count(*) n FROM ${t}`)).n), m.linhas, t);
    assert.equal((await novo.get("SELECT xml_sha256 x FROM nfe_documentos WHERE id = 'd1'")).x, 'abc123');
    assert.equal((await novo.get('SELECT sha256 x FROM backups WHERE id = ?', backup.id)).x, backup.sha256);
  } finally { await novo?.fechar(); await a.close(); await rm(pasta, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ 6. restauração com o app em uso
test('6) envio que começa durante a restauração a cancela: a nota emitida não some do app', async () => {
  const c = await conta('restaura-envio@exemplo.com');
  const { backup } = certo(await c.api('POST', '/api/backup', { senha: SENHA, senhaConta: 'senha-segura-1' }));
  const { nota } = certo(await c.api('POST', '/api/notas', { rascunho: rascunhoPronto(c) }));
  const v = certo(await c.api('POST', `/api/notas/${nota.id}/validar`, {}));
  let emissao;
  sondas.antesDaTransacao = async () => {
    let noAr; const enviando = new Promise((ok) => { noAr = ok; });
    antesDeEnviar = async () => { noAr(); await esperar(400); };
    emissao = c.api('POST', `/api/notas/${nota.id}/emitir`, { versao: v.versao, revisao: v.revisao });
    await enviando;
  };
  try {
    const r = await c.api('POST', `/api/backup/${backup.id}/restaurar`, { senha: SENHA, senhaConta: 'senha-segura-1', confirmacao: 'RESTAURAR' });
    assert.equal(r.status, 409, JSON.stringify(r.body).slice(0, 200));
    assert.equal(r.body.codigo, 'BACKUP_NOTA_EM_ENVIO');
    assert.equal(certo(await emissao).nota.situacao, 'emitida');
    assert.equal(certo(await c.api('GET', `/api/notas/${nota.id}`)).nota.situacao, 'emitida');
  } finally { delete sondas.antesDaTransacao; antesDeEnviar = null; }
});

for (const [caso, depoisDoBackup] of [['com posição mais nova que a do backup', 4], ['com a mesma posição do backup', 0]]) {
  test(`6) busca na Receita no meio da restauração não pula notas (${caso})`, async () => {
    sefin.estado.distribuicao.length = 0;
    const c = await conta(`restaura-busca-${depoisDoBackup}@exemplo.com`);
    const { repo, emissao, tomadas } = app.ctx;
    const p = await repo.prestador(c.empresaId);
    const tomar = (n) => { for (let i = 0; i < n; i++) sefin.adicionarTomada({ tomador: CNPJ }); };
    tomar(3); await tomadas.sincronizar(p);
    const { backup } = certo(await c.api('POST', '/api/backup', { senha: SENHA, senhaConta: 'senha-segura-1' }));
    if (depoisDoBackup) { tomar(depoisDoBackup); await tomadas.sincronizar(p); }
    tomar(2);
    // A busca já guardou as notas novas e ainda não avançou a posição quando a restauração acontece.
    const original = repo.gravarDistribuicao; let vez = 0;
    repo.gravarDistribuicao = async (...a) => {
      if (vez++ === 0) certo(await c.api('POST', `/api/backup/${backup.id}/restaurar`, { senha: SENHA, senhaConta: 'senha-segura-1', confirmacao: 'RESTAURAR' }));
      return original(...a);
    };
    try { await tomadas.sincronizar(p); } finally { repo.gravarDistribuicao = original; }
    await tomadas.sincronizar(p);
    assert.equal((await repo.listarTomadas(p.id, p.ambiente)).length, 5 + depoisDoBackup, 'todas as notas da fila');
  });
}

test('6) fila longa: vários lotes numa busca só, com a posição avançando a cada um', async () => {
  sefin.estado.distribuicao.length = 0;
  const c = await conta('fila-longa@exemplo.com');
  const p = await app.ctx.repo.prestador(c.empresaId);
  for (let i = 0; i < 120; i++) sefin.adicionarTomada({ tomador: CNPJ });
  const antes = sefin.estado.consultasDistribuicao.length;
  const r = await app.ctx.tomadas.sincronizar(p);
  assert.equal(r.novas, 120);
  assert.equal(r.ultimoNsu, 120);
  assert.ok(sefin.estado.consultasDistribuicao.length - antes >= 3);
});

// ------------------------------------------------------------------ 7 e 11. conversa do assistente
test('7) função encerrada no meio da resposta: a conversa mostra o que já foi feito e o modelo fica sabendo', async () => {
  const c = await conta('ia-queda@exemplo.com');
  await comAssistente(c, { emissaoAutonoma: true });
  const conv = await novaConversa(c);
  let parou; const travou = new Promise((ok) => { parou = ok; });
  modelo = async (op) => {
    const u = ultimos(op)[0];
    if (!u) return pede(['criar_rascunho', rascunhoPronto(c)]);
    if (u.nome === 'criar_rascunho') return pede(['emitir_nota', { notaId: u.dados.nota.id }]);
    parou(); return await new Promise(() => {}); // o provedor não responde e a plataforma encerra a função
  };
  c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'emita a nota da Maria' });
  await travou;
  const meio = certo(await c.api('GET', `/api/ia/conversas/${conv.id}`)).conversa;
  assert.match(meio.itens.at(-1).texto, /ainda está respondendo/);
  assert.equal((await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'de novo' })).status, 409, 'uma resposta por vez');
  // A reserva vence sozinha: a conversa volta a aceitar mensagens.
  await app.ctx.db.run("UPDATE ia_conversas SET ocupada_ate = '2020-01-01T00:00:00.000Z' WHERE id = ?", conv.id);
  const depois = certo(await c.api('GET', `/api/ia/conversas/${conv.id}`)).conversa;
  assert.deepEqual(depois.itens.map((i) => i.tipo), ['usuario', 'assistente', 'aviso']);
  assert.deepEqual(depois.itens[1].notas.map((n) => n.situacao), ['emitida']);
  assert.match(depois.itens[2].texto, /parou antes de terminar/);
  let recebido; modelo = (op) => { recebido = op.historico; return diz('A nota da Maria já saiu.'); };
  certo(await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'e aí?' }));
  assert.ok(recebido.some((m) => m.papel === 'ferramentas' && m.resultados.some((r) => r.nome === 'emitir_nota' && /"emitida"/.test(r.conteudo))));
});

test('7) queda durante a própria ferramenta: a chamada sem resultado volta ao modelo como "pode ter sido feita"', async () => {
  const c = await conta('ia-queda-ferramenta@exemplo.com');
  await comAssistente(c, { emissaoAutonoma: true });
  const conv = await novaConversa(c);
  modelo = (op) => { const u = ultimos(op)[0]; return !u ? pede(['criar_rascunho', rascunhoPronto(c)]) : pede(['emitir_nota', { notaId: u.dados.nota.id }]); };
  let noAr; const enviando = new Promise((ok) => { noAr = ok; });
  antesDeEnviar = async () => { noAr(); await new Promise(() => {}); };
  try { c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'emita' }); await enviando; } finally { antesDeEnviar = null; }
  await app.ctx.db.run("UPDATE ia_conversas SET ocupada_ate = '2020-01-01T00:00:00.000Z' WHERE id = ?", conv.id);
  let recebido; modelo = (op) => { recebido = op.historico; return diz('Vou conferir.'); };
  certo(await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'foi?' }));
  const i = recebido.findIndex((m) => m.papel === 'assistente' && m.chamadas?.[0]?.nome === 'emitir_nota');
  assert.equal(recebido[i + 1].papel, 'ferramentas', 'toda chamada tem resultado, como o provedor exige');
  assert.equal(recebido[i + 1].resultados[0].id, recebido[i].chamadas[0].id);
  assert.match(recebido[i + 1].resultados[0].conteudo, /pode ou não ter sido feita/);
});

test('7) um prazo só para a resposta inteira, somando as tentativas ao provedor', async () => {
  const c = await conta('ia-prazo@exemplo.com');
  await comAssistente(c);
  const conv = await novaConversa(c);
  const prazos = [];
  const ia = criarServicoIa(app.ctx, { prazoMs: 10_250, chamar: async (op) => { prazos.push(op.prazoMs); await esperar(150); return pede(['listar_servicos', {}]); } });
  const r = await ia.enviarMensagem({ usuario: { id: c.usuarioId }, empresa: await app.ctx.repo.prestador(c.empresaId), conversaId: conv.id, texto: 'liste' });
  assert.ok(prazos.length < 5, `parou em ${prazos.length} etapa(s)`);
  assert.ok(prazos.every((p, i) => p <= 10_250 && (!i || p < prazos[i - 1])), JSON.stringify(prazos));
  assert.match(r.conversa.itens.at(-1).texto, /tempo máximo/);
  // Provedor que não responde: as novas tentativas não passam do prazo, nos dois formatos de API.
  const parado = (_u, o) => new Promise((_, falha) => { o.signal.addEventListener('abort', () => falha(o.signal.reason)); });
  for (const provedor of ['anthropic', 'openai']) {
    const inicio = Date.now();
    await assert.rejects(chamarModelo({ provedor, modelo: 'modelo-teste', chave: 'chave-de-teste-123', sistemaFixo: 'x', sistemaVariavel: '', historico: [{ papel: 'usuario', texto: 'oi' }], ferramentas: [], prazoMs: 300, fetch: parado }),
      (e) => e.status === 502 && /Sem resposta do provedor/.test(e.message), provedor);
    assert.ok(Date.now() - inicio < 3000, provedor);
  }
});

test('11) duas instâncias do servidor na mesma conversa: a segunda espera, e nada é sobrescrito', async () => {
  const c = await conta('ia-instancias@exemplo.com');
  await comAssistente(c);
  const conv = await novaConversa(c);
  let soltar; const lento = new Promise((ok) => { soltar = ok; });
  const outra = criarServicoIa(app.ctx, { chamar: async () => { await lento; return diz('resposta lenta'); } });
  const pedido = { usuario: { id: c.usuarioId }, empresa: await app.ctx.repo.prestador(c.empresaId), conversaId: conv.id };
  const primeira = outra.enviarMensagem({ ...pedido, texto: 'pergunta longa' });
  await esperar(100);
  modelo = () => diz('resposta curta');
  assert.equal((await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'outra pergunta' })).status, 409);
  soltar(); await primeira;
  certo(await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'outra pergunta' }));
  const { itens } = certo(await c.api('GET', `/api/ia/conversas/${conv.id}`)).conversa;
  assert.deepEqual(itens.map((i) => i.texto), ['pergunta longa', 'resposta lenta', 'outra pergunta', 'resposta curta']);
});

// ------------------------------------------------------------------ 9 e 10. concorrência
test('9) limite de requisições: contagem exata com pedidos simultâneos e sem abrir transação', async () => {
  const { db } = app.ctx;
  let transacoes = 0; let tempo = 1000;
  const limites = criarLimites({ ...db, transacao: (fn) => { transacoes += 1; return db.transacao(fn); } }, { agora: () => tempo });
  const pedir = () => Promise.allSettled(Array.from({ length: 12 }, () => limites.consumir('g4:simultaneo', 5, 1000)));
  const r = await pedir();
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 5);
  assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason.status === 429));
  assert.equal(transacoes, 0, 'transação serializável aqui vira erro 500 com vários pedidos ao mesmo tempo');
  tempo = 2000; // janela vencida: conta de novo do zero
  assert.equal((await pedir()).filter((x) => x.status === 'fulfilled').length, 5);
});

test('10) o mesmo CNPJ cadastrado duas vezes ao mesmo tempo vira uma empresa só', async () => {
  const c = await conta('cnpj-duplo@exemplo.com');
  const perfil = { tipoDocumento: 'CNPJ', documento: '00000000000191', nome: 'Dupla', municipioIbge: '3550308', opSimpNac: '2' };
  const r = await Promise.allSettled([1, 2, 3].map(() => app.ctx.repo.salvarPrestador(c.usuarioId, null, perfil)));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.ok(r.filter((x) => x.status === 'rejected').every((x) => x.reason.status === 409));
  assert.equal(await contar("SELECT count(*) n FROM prestadores WHERE usuario_id = ? AND nome = 'Dupla'", c.usuarioId), 1);
});

test('10) cadastro que perde a corrida para outro pedido igual responde 409, não erro 500', async () => {
  const c = await conta('cadastro-duplo@exemplo.com');
  const { repo } = app.ctx;
  const joao = { documento: '111.444.777-35', nome: 'João' };
  certo(await c.api('POST', '/api/clientes', joao));
  // A conferência ainda não enxergava o cliente que o outro pedido acabou de gravar: quem barra é o índice único.
  const original = repo.clientePorDocumento;
  repo.clientePorDocumento = async () => undefined;
  try { assert.equal((await c.api('POST', '/api/clientes', joao)).status, 409); } finally { repo.clientePorDocumento = original; }
});

// ------------------------------------------------------------------ 12. planilhas de outros programas
test('12) planilha com os atributos em outra ordem (openpyxl) é lida, com as datas', async () => {
  const x = (t) => strToU8(`<?xml version="1.0"?>${t}`);
  const base64 = Buffer.from(zipSync({
    'xl/workbook.xml': x('<workbook><sheets><sheet sheetId="1" state="visible" r:id="rId1" name="Clientes &amp; Cia"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': x('<Relationships><Relationship Type="worksheet" Target="/xl/worksheets/sheet1.xml" Id="rId1"/><Relationship Type="styles" Target="styles.xml" Id="rId2"/></Relationships>'),
    'xl/styles.xml': x('<styleSheet><numFmts><numFmt formatCode="[>0]dd/mm/yyyy" numFmtId="164"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet1.xml': x('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>11.222.333/0001-81</t></is></c><c r="B1" s="1" t="n"><v>46037</v></c></row></sheetData></worksheet>'),
  })).toString('base64');
  const a = await extrairAnexo({ nome: 'clientes.xlsx', base64 });
  assert.match(a.texto, /Aba "Clientes & Cia"/);
  assert.match(a.texto, /11\.222\.333\/0001-81\t15\/01\/2026/);
});

// ------------------------------------------------------------------ desempenho
test('desempenho: quantidade de consultas não cresce com as notas da conversa nem com as empresas', async () => {
  const c = await conta('consultas@exemplo.com');
  await comAssistente(c);
  const { db } = app.ctx;
  const conv = await novaConversa(c);
  const { all, get, run } = db; const sql = [];
  const medir = async (fn) => {
    sql.length = 0;
    for (const [k, f] of Object.entries({ all, get, run })) db[k] = (s, ...p) => { sql.push(s); return f(s, ...p); };
    try { return certo(await fn()); } finally { Object.assign(db, { all, get, run }); }
  };
  const usou = (t) => sql.filter((s) => new RegExp(`\\b${t}\\b`).test(s)).length;
  modelo = (op) => (op.historico.at(-1).papel === 'usuario' ? pede(...Array.from({ length: 8 }, () => ['criar_rascunho', rascunhoPronto(c)])) : diz('Prontos.'));
  certo(await c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'crie oito' }));
  const { conversa } = await medir(() => c.api('GET', `/api/ia/conversas/${conv.id}`));
  assert.equal(conversa.itens[1].notas.length, 8);
  assert.equal(conversa.itens[1].notas[0].empresaNome, 'Empresa Teste');
  assert.equal(conversa.itens[1].notas[0].cliente, 'Maria de Empresa Teste (529.982.247-25)');
  assert.ok(sql.length <= 5, `abrir a conversa: ${sql.length} consultas`);

  await medir(() => c.api('POST', '/api/empresas/lote/consultar', { cnpj: CNPJ }));
  assert.equal(usou('notas') + usou('notas_tomadas'), 0, 'consultar um CNPJ do lote não conta as notas da conta inteira');
  const proc = await medir(() => c.api('GET', '/api/procurador'));
  assert.deepEqual([proc.empresas, proc.empresasPorProcuracao, usou('notas')], [1, 0, 0]);
  modelo = () => diz('oi');
  await medir(() => c.api('POST', `/api/ia/conversas/${conv.id}/mensagens`, { texto: 'oi' }));
  assert.ok(!sql.some((s) => /SELECT \* FROM clientes/.test(s)), 'conta os clientes sem trazer nem decifrar cada um');
  await medir(() => c.api('GET', '/api/tomadas'));
  assert.ok(!sql.some((s) => /FROM notas_tomadas/.test(s) && /\*|xml_cifrado/.test(s)), 'a lista não traz os XMLs');
});

test('desempenho: índices das buscas por conta, empresa e nota; sessões vencidas saem na entrada', async () => {
  const { db } = app.ctx;
  const indices = new Set((await db.all("SELECT indexname n FROM pg_indexes WHERE schemaname = 'public'")).map((r) => r.n));
  for (const i of ['ix_chamadas_api_nota', 'ix_auditoria_usuario', 'ix_certificados_prestador', 'ix_servicos_prestador', 'ix_notas_emails_prestador']) assert.ok(indices.has(i), i);
  const c = await conta('sessoes@exemplo.com');
  await db.run("INSERT INTO sessoes (token_hash, usuario_id, criado_em, expira_em) VALUES ('velha', ?, '2020-01-01', '2020-04-01T00:00:00.000Z')", c.usuarioId);
  certo(await sessao()('POST', '/api/conta/entrar', { usuario: 'sessoes@exemplo.com', senha: 'senha-segura-1' }));
  assert.equal(await contar("SELECT count(*) n FROM sessoes WHERE token_hash = 'velha'"), 0);
  assert.equal(certo(await c.api('GET', '/api/conta')).usuarioId, c.usuarioId, 'a sessão em uso continua');
});

test('endereço de IA que não vale, vindo de um backup, não é usado (a chave não vai para ele)', async () => {
  const s = sessao();
  const { usuarioId } = (await s('POST', '/api/conta/cadastrar', { email: 'ia-interna@exemplo.test', senha: 'senha-segura-1' })).body;
  await app.ctx.db.run('INSERT INTO ia_config (usuario_id, provedor, modelo, chave_cifrada, base_url, emissao_autonoma, atualizado_em) VALUES (?,?,?,?,?,0,?)',
    usuarioId, 'openai', 'modelo-x', cifrar('chave-ficticia'), 'ftp://169.254.169.254/latest', new Date().toISOString());
  // (Em desenvolvimento e nos testes, http local é permitido; em produção, só https para um servidor público.)
  assert.equal(certo(await s('GET', '/api/ia/config')).config.configurado, false);
});
