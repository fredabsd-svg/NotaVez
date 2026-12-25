// Auditoria, frente do assistente: listas e totais que cortavam em silêncio, confirmações que sumiam,
// custo da chave do servidor, parar no meio e a senha para ligar a emissão autônoma.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin, config } = await import('../src/config.js');
const { criarFerramentas, emitirConfirmada } = await import('../src/ia/ferramentas.js');
const { criarServicoIa, paraEnviar } = await import('../src/ia/servico.js');

const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
let sefin; let app; let modelo = null;

before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca }), chamarIa: async (op) => modelo(op) });
});
after(async () => { await app.close(); await sefin.fechar(); });

let contador = 0;
async function conta() {
  const n = ++contador;
  let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.100.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie'];
    if (sc) cookie = (Array.isArray(sc) ? sc : [sc]).map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.json() };
  };
  const r = await api('POST', '/api/conta/cadastrar', { email: `aud-ia-${n}@exemplo.com`, senha: 'senha-segura-1' });
  assert.equal(r.status, 200);
  return { api, id: r.body.usuarioId || (await api('GET', '/api/conta')).body.usuarioId };
}
async function contaComEmpresa() {
  const c = await conta();
  assert.equal((await c.api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' })).status, 200);
  assert.equal((await c.api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true })).status, 200);
  c.empresa = (await app.ctx.repo.listarPrestadores(c.id))[0];
  return c;
}
function ferramentas(c, { appCtx = app.ctx, pendentes = [] } = {}) {
  const executar = criarFerramentas({ app: appCtx, usuario: { id: c.id }, empresaPadrao: c.empresa, ip: '198.51.100.1', emissaoAutonoma: false, pendentes });
  return async (nome, args) => { const r = await executar(nome, args); return { erro: r.erro, dados: JSON.parse(r.conteudo), tamanho: r.conteudo.length }; };
}
const rascunho = (extra = {}) => ({ tomador: { tipo: 'CPF', documento: '52998224725', nome: 'Maria da Silva' }, cTribNac: '010101', descricao: 'Site', valor: '350.00', competencia: '2026-12-01', ...extra });
const diz = (texto) => ({ texto, chamadas: [], fim: 'fim', nativo: null, modeloUsado: 'roteiro' });
const pede = (...chamadas) => ({ texto: '', chamadas: chamadas.map(([nome, args], i) => ({ id: `t${i}_${Math.random()}`, nome, args })), fim: 'ferramentas', nativo: null, modeloUsado: 'roteiro' });
const comChave = async (c, extra = {}) => assert.equal((await c.api('PUT', '/api/ia/config', { provedor: 'anthropic', modelo: 'modelo-teste', chave: 'chave-de-teste-123', ...extra })).status, 200);
const conversa = async (c) => (await c.api('POST', '/api/ia/conversas', {})).body.conversa.id;

test('A038, A158: listar_empresas pagina, busca por nome e conta as rejeitadas', async () => {
  const c = await contaComEmpresa();
  const base = c.empresa;
  const lista = Array.from({ length: 200 }, (_, i) => ({ ...base, id: `e${i}`, nome: `Empresa ${String(i).padStart(3, '0')} Serviços de Consultoria Ltda`, pendentes: 0, rejeitadas: 0 }));
  lista.push({ ...base, id: 'zeta', nome: 'Zéta Ltda', documento: '99888777000166', rejeitadas: 2 });
  const f = ferramentas(c, { appCtx: { ...app.ctx, repo: { ...app.ctx.repo, listarPrestadores: async () => lista } } });
  const um = await f('listar_empresas', {});
  assert.ok(um.tamanho < 24_000, `cabe no resultado: ${um.tamanho}`);
  // Pior caso: nome comprido e todas com aviso da Receita.
  const cheias = lista.map((e) => ({ ...e, nome: 'Associação dos Prestadores de Serviços '.repeat(5), usaProcuracao: true, certificadoValidoAte: '2027-01-01T00:00:00.000Z', consultaRecusadaMotivo: 'x'.repeat(300) }));
  const pior = await ferramentas(c, { appCtx: { ...app.ctx, repo: { ...app.ctx.repo, listarPrestadores: async () => cheias } } })('listar_empresas', {});
  assert.ok(pior.tamanho < 24_000, `pior caso cabe: ${pior.tamanho}`);
  assert.deepEqual([um.dados.total, um.dados.paginas, um.dados.empresas.length], [201, 6, 35]);
  const fim = (await f('listar_empresas', { pagina: 6 })).dados.empresas.map((e) => e.id);
  assert.deepEqual([fim.length, fim.at(-1)], [26, 'zeta']);
  assert.deepEqual((await f('listar_empresas', { busca: 'zeta' })).dados.empresas.map((e) => [e.id, e.rejeitadas]), [['zeta', 2]]);
  assert.deepEqual((await f('listar_empresas', { busca: '99.888.777' })).dados.empresas.map((e) => e.id), ['zeta']);
  // A contagem real vem do banco.
  const id = await app.ctx.repo.criarNota(base.id, rascunho());
  await app.ctx.db.run("UPDATE notas SET situacao = 'rejeitada' WHERE id = ?", id);
  assert.equal((await ferramentas(c)('listar_empresas', {})).dados.empresas[0].rejeitadas, 1);
});

test('A145: listar_notas conta todas e a busca acha a nota antiga', async () => {
  const c = await contaComEmpresa();
  await app.ctx.repo.criarNota(c.empresa.id, rascunho({ tomador: { tipo: 'CPF', documento: '52998224725', nome: 'Cliente Antigo' } }));
  await app.ctx.db.run("UPDATE notas SET atualizado_em = '2020-01-01T00:00:00.000Z' WHERE prestador_id = ?", c.empresa.id);
  for (let i = 0; i < 210; i++) await app.ctx.repo.criarNota(c.empresa.id, rascunho());
  const f = ferramentas(c);
  const todas = await f('listar_notas', {});
  assert.deepEqual([todas.dados.total, todas.dados.notas.length], [211, 20]);
  assert.equal((await f('listar_notas', { situacao: 'rascunho', competencia: '2026-12' })).dados.total, 211);
  assert.equal((await f('listar_notas', { busca: 'antigo' })).dados.total, 1);
});

test('A042: notas tomadas demais não viram total pela metade', async () => {
  const c = await contaComEmpresa();
  const repo = { ...app.ctx.repo, listarTomadas: async (p, a, { limite = 1000 }) => Array.from({ length: Math.min(limite, 6000) }, () => ({ valor: '100.00', valorLiquido: '100.00' })) };
  const tudo = await ferramentas(c, { appCtx: { ...app.ctx, repo } })('listar_notas_tomadas', {});
  assert.equal(tudo.erro, true);
  assert.equal(tudo.dados.totais, undefined);
  repo.listarTomadas = async (p, a, { limite = 1000 }) => Array.from({ length: Math.min(limite, 1500) }, () => ({ valor: '100.00', valorLiquido: '100.00' }));
  assert.equal((await ferramentas(c, { appCtx: { ...app.ctx, repo } })('listar_notas_tomadas', {})).dados.totais.valor, '150000.00');
});

test('A147: serviço que não existe não apaga a descrição e o valor do rascunho', async () => {
  const c = await contaComEmpresa();
  const id = await app.ctx.repo.criarNota(c.empresa.id, rascunho());
  const r = await ferramentas(c)('alterar_rascunho', { notaId: id, servicoId: 'nao-existe' });
  assert.equal(r.erro, true);
  const n = await app.ctx.repo.nota(c.empresa.id, id);
  assert.deepEqual([n.rascunho.descricao, n.rascunho.valor], ['Site', '350.00']);
});

test('A148: nenhuma nota perde o botão em silêncio; acima do teto, a resposta diz', async () => {
  const c = await contaComEmpresa();
  const pendentes = [];
  const f = ferramentas(c, { pendentes });
  let ultima;
  for (let i = 0; i < 31; i++) {
    const id = await app.ctx.repo.criarNota(c.empresa.id, rascunho({ competencia: '2026-12-01' }));
    ultima = await f('emitir_nota', { notaId: id });
    if (i < 30) assert.equal(ultima.dados.situacao, 'aguardando_confirmacao', JSON.stringify(ultima.dados));
  }
  assert.equal(pendentes.length, 30);
  assert.equal(ultima.dados.situacao, 'nao_enviada');
  // Emitida ou descartada por outra tela não tem mais cartão: não ocupa vaga.
  await app.ctx.db.run("UPDATE notas SET situacao = 'emitida' WHERE id = ?", pendentes[0].notaId);
  await app.ctx.repo.removerRascunho(c.empresa.id, pendentes[1].notaId);
  const nova = await app.ctx.repo.criarNota(c.empresa.id, rascunho());
  assert.equal((await f('emitir_nota', { notaId: nova })).dados.situacao, 'aguardando_confirmacao');
  assert.ok(pendentes.length <= 30);
});

test('A151: "500.000" são quinhentos mil no cálculo do Simples', async () => {
  const c = await contaComEmpresa();
  const f = ferramentas(c);
  const r = await f('calcular_simples', { anexo: 'III', rbt12: '500.000' });
  assert.equal(r.dados.rbt12, '500000.00');
  assert.equal((await f('calcular_simples', { anexo: 'III', rbt12: 'meio milhão' })).erro, true);
});

test('A152: nota já emitida por outro caminho não vira "não enviada"', async () => {
  const c = await contaComEmpresa();
  const id = await app.ctx.repo.criarNota(c.empresa.id, rascunho());
  const emissao = { emitir: async () => { await app.ctx.db.run("UPDATE notas SET situacao = 'emitida' WHERE id = ?", id); const { ErroApp } = await import('../src/util/erros.js'); throw new ErroApp(409, 'Esta nota já foi emitida.'); } };
  const r = await emitirConfirmada({ app: { ...app.ctx, emissao }, usuario: { id: c.id } }, c.empresa, id, {});
  assert.deepEqual([r.situacao, r.jaEstava], ['emitida', true]);
  // Toque no cartão enquanto a tela de Revisão ainda confere a mesma nota (ela segue como rascunho no banco).
  const outra = await app.ctx.repo.criarNota(c.empresa.id, rascunho());
  const { versao, revisao } = await app.ctx.emissao.validarNota(c.empresa, outra);
  const emAndamento = app.ctx.emissao.emitir(c.empresa, outra, { versao, revisao }).catch(() => {});
  const s = await emitirConfirmada({ app: app.ctx, usuario: { id: c.id } }, c.empresa, outra, { versao, revisao });
  await emAndamento;
  assert.notEqual(s.situacao, 'nao_enviada', s.mensagem);
  assert.equal(s.jaEstava, true);
});

test('A153, A165: com a chave do servidor há cota diária; com a própria chave, não', async () => {
  const antes = { ...config.ia };
  Object.assign(config.ia, { provedor: 'anthropic', chave: 'sk-do-servidor-0000', cotaDiaria: 2 });
  try {
    const c = await conta();
    modelo = () => diz('ok');
    const id = await conversa(c);
    for (let i = 0; i < 2; i++) assert.equal((await c.api('POST', `/api/ia/conversas/${id}/mensagens`, { texto: 'oi' })).status, 200);
    const passou = await c.api('POST', `/api/ia/conversas/${id}/mensagens`, { texto: 'oi' });
    assert.equal(passou.status, 429);
    assert.match(passou.body.erro, /própria chave/);
    assert.equal((await c.api('POST', '/api/ia/config/testar', {})).status, 429);
    await comChave(c);
    assert.equal((await c.api('POST', `/api/ia/conversas/${id}/mensagens`, { texto: 'oi' })).status, 200);
    config.ia.cotaDiaria = 0;
    const d = await conta();
    assert.equal((await d.api('GET', '/api/ia/config')).body.config.configurado, false);
  } finally { Object.assign(config.ia, antes); }
});

test('A154: apagar a conversa no meio impede as ferramentas seguintes', async () => {
  const c = await contaComEmpresa();
  await comChave(c);
  const id = await conversa(c);
  const servico = (apelido) => ['cadastrar_servico', { apelido, cTribNac: '010101', descricao: apelido }];
  const salvar = app.ctx.repo.salvarServico;
  app.ctx.repo.salvarServico = async (...a) => { const r = await salvar(...a); await app.ctx.db.run('DELETE FROM ia_conversas WHERE id = ?', id); return r; };
  try {
    modelo = () => pede(servico('um'), servico('dois'), servico('três'));
    await c.api('POST', `/api/ia/conversas/${id}/mensagens`, { texto: 'cadastre' });
  } finally { app.ctx.repo.salvarServico = salvar; }
  assert.deepEqual((await app.ctx.repo.listarServicos(c.empresa.id)).map((s) => s.apelido), ['um']);
});

test('A157: passado o prazo, a ferramenta seguinte da mesma rodada não começa', async () => {
  const c = await contaComEmpresa();
  await comChave(c);
  const id = await conversa(c);
  const lento = criarServicoIa(app.ctx, { prazoMs: 300, chamar: async () => { await new Promise((ok) => setTimeout(ok, 500)); return pede(['cadastrar_servico', { apelido: 'tarde', cTribNac: '010101', descricao: 'x' }]); } });
  await lento.enviarMensagem({ usuario: { id: c.id }, empresa: c.empresa, conversaId: id, texto: 'cadastre' });
  assert.equal((await app.ctx.repo.listarServicos(c.empresa.id)).length, 0);
});

test('A155: anexos antigos saem do que vai ao modelo, e o histórico tem teto de tamanho', () => {
  const com = (n) => ({ papel: 'usuario', texto: `m${n}`, anexos: [{ nome: `${n}.txt`, tipo: 'texto', detalhe: '', texto: 'x'.repeat(80_000) }] });
  const historico = [];
  for (let i = 0; i < 6; i++) historico.push(com(i), { papel: 'assistente', texto: 'ok', chamadas: [] });
  const enviado = paraEnviar(historico);
  const textos = enviado.filter((m) => m.anexos).map((m) => m.anexos[0].texto.length);
  assert.equal(textos.at(-1), 80_000, 'o da última mensagem vai inteiro');
  assert.ok(textos[0] < 200);
  assert.equal(historico[0].anexos[0].texto.length, 80_000, 'o guardado não muda');
  const longo = [{ papel: 'usuario', texto: 'a', contexto: 'CONTEXTO COMPLETO' }];
  for (let i = 0; i < 40; i++) longo.push({ papel: 'ferramentas', resultados: [{ conteudo: 'y'.repeat(24_000) }] }, { papel: 'usuario', texto: `p${i}`, contexto: 'hora', contextoResumido: true });
  const cortado = paraEnviar(longo);
  assert.equal(cortado[0].papel, 'usuario');
  assert.match(cortado[0].contexto, /CONTEXTO COMPLETO/);
  assert.equal(cortado.at(-1).texto, 'p39');
  assert.ok(JSON.stringify(cortado).length < 520_000);
});

test('N-ia-conversa-2: ligar a emissão autônoma ou trocar o endereço pede a senha', async () => {
  const c = await conta();
  await comChave(c);
  const base = { provedor: 'anthropic', modelo: 'modelo-teste', chave: 'chave-de-teste-123' };
  // App antigo (sem o campo): a mensagem vem sem `campos`, para aparecer na tela dele.
  const antigo = await c.api('PUT', '/api/ia/config', { ...base, emissaoAutonoma: true });
  assert.deepEqual([antigo.status, antigo.body.campos], [422, undefined]);
  const sem = await c.api('PUT', '/api/ia/config', { ...base, emissaoAutonoma: true, senhaConta: '' });
  assert.equal(sem.status, 422);
  assert.ok(sem.body.campos.senhaConta);
  assert.equal((await c.api('PUT', '/api/ia/config', { ...base, emissaoAutonoma: true, senhaConta: 'errada-errada' })).status, 422);
  const endereco = { ...base, provedor: 'personalizado', baseUrl: 'https://llm.exemplo.com/v1' };
  assert.equal((await c.api('PUT', '/api/ia/config', endereco)).status, 422);
  assert.equal((await c.api('GET', '/api/ia/config')).body.config.emissaoAutonoma, false);
  assert.equal((await c.api('PUT', '/api/ia/config', { ...endereco, emissaoAutonoma: true, senhaConta: 'senha-segura-1' })).status, 200);
  // Já ligada e mesmo endereço: salvar de novo não pede.
  assert.equal((await c.api('PUT', '/api/ia/config', { ...endereco, chave: '', emissaoAutonoma: true })).status, 200);
});

test('datas para o modelo saem no dia de Brasília, e data pura não recua', async () => {
  const { diaBrasilia } = await import('../src/fiscal/dps.js');
  assert.equal(diaBrasilia('2027-01-01T01:30:00Z'), '2026-12-31');
  assert.equal(diaBrasilia('2026-12-31T22:30:00-03:00'), '2026-12-31');
  assert.equal(diaBrasilia('2026-12-10'), '2026-12-10');
  assert.equal(diaBrasilia(null), '');
});
