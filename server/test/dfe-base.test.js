// O que é comum a NF-e, NFC-e, CT-e e NFCom: isolamento entre contas, backup e restauração, exclusão, protocolo no XML certo e o que
// acontece quando a SEFAZ autoriza uma nota que parecia não ter chegado. SEFAZ simulada; nada vai à de verdade.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefazEmissaoSimulada } from './apoio/sefaz-emissao-simulada.js';

const { criarApp } = await import('../src/app.js');
const { exportarConta, validarConteudo, aplicarPlano, verificarRestauracao } = await import('../src/backup/dados.js');
const { criarServicoDfe } = await import('../src/dfe/servico.js');
const { montarChave, sortearCodigo, dataHoraNaUf, digitoDaChave } = await import('../src/dfe/chave.js');
const { MODELOS } = await import('../src/dfe/modelos/index.js');
const { chaveValida } = await import('../src/nfe/regras.js');

const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
let app; let sefaz; let base = Date.parse('2026-12-10T15:00:00Z'); const inicio = Date.now();
before(async () => {
  sefaz = await iniciarSefazEmissaoSimulada(cert);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, consultarCnpj: async () => ({ razaoSocial: 'LOJA FICTICIA LTDA', endereco: {} }),
    sefazDfe: { ...sefaz.opcoes, relogio: () => new Date(base + Date.now() - inicio), respTec: { cnpj: '11444777000161', contato: 'Suporte', email: 'suporte@exemplo.com.br', fone: '6332150000' } } });
});
after(async () => { await app.close(); await sefaz.fechar(); });
const db = () => app.ctx.db;

let k = 0;
const comDv = (b) => { const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); }; const um = b + dv(b); return um + dv(um); };
const EMITENTE = { nome: 'Loja Fictícia Ltda', ie: '290000000', crt: '1', fone: '6332150000', endereco: { logradouro: 'Quadra 104 Sul', numero: '10', bairro: 'Centro', cep: '77020000', municipioIbge: '1721000' } };
const VENDA = { itens: [{ codigo: '1', descricao: 'Café torrado 500 g', ncm: '09012100', unidade: 'UN', preco: '18,90', origem: '0', csosn: '102', quantidade: '2' }], pagamentos: [{ forma: '01', recebido: '50,00' }] };
async function conta() {
  const n = ++k; const cnpj = comDv(`${60000000 + n}0001`); let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `203.0.113.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const email = `dfe-base-${n}@exemplo.com`;
  await ok('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: `Loja ${n}`, municipioIbge: '1721000', opSimpNac: '2' });
  const c = gerarCertificadoTeste({ cnpj });
  await ok('POST', '/api/certificado', { pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true });
  await ok('PUT', '/api/dfe/configuracao/65', { ativa: true, emitente: EMITENTE, ambiente: 'producao', serie: 1, dados: {} });
  const usuario = (await db().get('SELECT id FROM usuarios WHERE email = ?', email)).id;
  const criar = async (r = VENDA) => (await ok('POST', '/api/dfe/documentos', { modelo: '65', rascunho: r })).documento;
  const emitir = (id) => api('POST', `/api/dfe/documentos/${id}/emitir`, { confirmado: true });
  return { api, ok, cnpj, email, usuario, criar, emitir, ver: async (id) => (await ok('GET', `/api/dfe/documentos/${id}`)).documento };
}
const envios = (chave) => sefaz.estado.pedidos.filter((p) => p.servico === 'autorizacao' && p.chave === chave).length;

test('os quatro modelos estão ligados à base, e a revisão mostra o que o app calculou', async () => {
  assert.deepEqual(Object.keys(MODELOS).sort(), ['55', '57', '62', '65']);
  for (const m of Object.values(MODELOS)) for (const f of ['normalizar', 'validar', 'validarConfig', 'resumo', 'previa', 'montar', 'pedidoAutorizacao', 'pedidoConsulta', 'pedidoCancelamento', 'lerAutorizacao', 'lerConsulta', 'lerEvento', 'juntar', 'pdf']) assert.equal(typeof m[f], 'function', `${m.nome}.${f}`);
  const e = await conta();
  const c = await e.ok('GET', '/api/dfe/configuracao');
  assert.deepEqual(c.modelos.map((m) => m.nome), ['NF-e', 'NFC-e', 'CT-e', 'NFCom']);
  const d = await e.criar();
  const r = await e.ok('GET', `/api/dfe/documentos/${d.id}/revisao`);
  assert.deepEqual(r.erros, []);
  assert.deepEqual(r.calculado.map(([a]) => a), ['CFOP', 'ICMS', 'Troco']);
  assert.equal(r.calculado[2][1], 'R$ 12,20');
});

test('sem confirmação, com rascunho vazio ou com o servidor desligado, nada é enviado', async () => {
  const e = await conta();
  const d = await e.criar();
  const antes = sefaz.estado.pedidos.length;
  assert.equal((await e.api('POST', `/api/dfe/documentos/${d.id}/emitir`, {})).status, 422);
  assert.equal((await e.emitir((await e.criar({})).id)).status, 422);
  const p = await app.ctx.repo.prestadorDoUsuario(e.usuario);
  const desligado = criarServicoDfe({ db: db(), repo: app.ctx.repo, consultarCnpj: async () => ({}), ligada: false, producaoLiberada: true });
  await assert.rejects(desligado.emitir(e.usuario, p, d.id, { confirmado: true }), /desligada/);
  // Servidor só de ensaio (NOTAVEZ_PRODUCAO_LIBERADA=0): nem liga em produção, nem emite o que já estava em produção.
  const ensaio = criarServicoDfe({ db: db(), repo: app.ctx.repo, consultarCnpj: async () => ({}), ...sefaz.opcoes, producaoLiberada: false });
  await assert.rejects(ensaio.emitir(e.usuario, p, d.id, { confirmado: true }), /só saem notas de teste/);
  await assert.rejects(ensaio.configurar(e.usuario, p, '65', { ativa: true, emitente: EMITENTE, ambiente: 'producao', serie: 1, dados: {} }), (x) => x.extra.erros[0].campo === 'ambiente');
  assert.equal(sefaz.estado.pedidos.length, antes);
});

test('uma conta não vê, não altera, não emite e não cancela a nota da outra', async () => {
  const a = await conta(); const b = await conta();
  const d = await a.criar();
  assert.equal((await a.emitir(d.id)).body.documento.situacao, 'emitida');
  for (const [m, u, c] of [['GET', ''], ['GET', '/revisao'], ['GET', '/xml'], ['GET', '/pdf'], ['PUT', '', { rascunho: VENDA }], ['DELETE', ''], ['POST', '/clonar', {}], ['POST', '/emitir', { confirmado: true }], ['POST', '/verificar', {}], ['POST', '/cancelar', { confirmado: true, justificativa: 'Tentativa de outra conta' }]]) {
    assert.equal((await b.api(m, `/api/dfe/documentos/${d.id}${u}`, c)).status, 404, `${m} ${u}`);
  }
  assert.equal((await b.ok('POST', '/api/dfe/pesquisar', { modelo: '65' })).total, 0);
  const p = (await a.ok('POST', '/api/dfe/produtos/65', { codigo: 'A', descricao: 'Pão', ncm: '19059090', unidade: 'KG', preco: '15', origem: '0', csosn: '102' })).produto;
  assert.equal((await b.api('PUT', `/api/dfe/produtos/65/${p.id}`, { codigo: 'A', descricao: 'X', ncm: '19059090', unidade: 'KG', preco: '1', origem: '0', csosn: '102' })).status, 404);
  await b.api('DELETE', `/api/dfe/produtos/65/${p.id}`);
  assert.equal((await a.ok('GET', '/api/dfe/produtos/65')).produtos.length, 1);
});

test('nota que parecia não ter chegado e foi autorizada: o protocolo entra no XML que a SEFAZ autorizou', async () => {
  const e = await conta();
  const d = await e.criar();
  sefaz.estado.falhas.push('timeout_sem_processar');
  let n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'pendente');
  const primeira = await db().get('SELECT chave_indice, xml_cifrado FROM dfe_documentos WHERE id = ?', d.id);
  // A SEFAZ diz que não consta; passou da hora de reenviar o mesmo XML: volta para a pessoa, com o número reservado.
  base += 10 * 60_000;
  await db().run("UPDATE dfe_documentos SET enviado_em = ? WHERE id = ?", new Date(Date.now() - 10 * 60_000).toISOString(), d.id);
  n = (await e.ok('POST', `/api/dfe/documentos/${d.id}/verificar`, {})).documento;
  assert.equal(n.situacao, 'rejeitada'); assert.equal(n.erros[0].codigo, 'NAO_CHEGOU'); assert.equal(n.numero, 1);
  // Enquanto isso, o primeiro envio acabou sendo processado. A nova tentativa tem a mesma chave: vale o primeiro XML.
  const { decifrar } = await import('../src/security/cripto.js');
  const xml1 = decifrar(primeira.xml_cifrado); const chave = /Id="NFe(\d{44})"/.exec(xml1)[1];
  sefaz.estado.autorizadas.set(chave, { xml: xml1, protocolo: '317260000099999', em: '2026-12-10T12:00:00-03:00', cancelada: false });
  n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  assert.equal(n.chaveAcesso, chave); assert.equal(n.protocolo, '317260000099999');
  const final = (await e.api('GET', `/api/dfe/documentos/${d.id}/xml`)).body;
  const digest = (x) => /<DigestValue>([^<]+)/.exec(x)[1];
  assert.equal(digest(final), digest(xml1), 'o XML guardado é o autorizado');
  assert.equal(digest(final), /<digVal>([^<]+)/.exec(final)[1]);
  assert.equal([...sefaz.estado.autorizadas.keys()].filter((c) => c.slice(6, 20) === e.cnpj).length, 1, 'uma nota só');
});

test('rodada automática confere a pendente e não reenvia sozinha', async () => {
  const e = await conta();
  const d = await e.criar();
  sefaz.estado.falhas.push('timeout_apos_processar');
  assert.equal((await e.emitir(d.id)).body.documento.situacao, 'pendente');
  await db().run("UPDATE dfe_documentos SET proxima_verificacao_em = '2020-01-01T00:00:00.000Z' WHERE id = ?", d.id);
  await app.ctx.dfe.verificarPendentes({ ateMs: Date.now() + 30_000 });
  const n = await e.ver(d.id);
  assert.equal(n.situacao, 'emitida'); assert.equal(envios(n.chaveAcesso), 1);
});

test('backup: leva configuração, notas e produtos; restaurar não desfaz nota já emitida nem repete número', async () => {
  const e = await conta();
  await e.ok('POST', '/api/dfe/produtos/65', { codigo: 'CAFE', descricao: 'Café', ncm: '09012100', unidade: 'UN', preco: '18,90', origem: '0', csosn: '102' });
  const a = await e.criar(); const b = await e.criar();
  assert.equal((await e.emitir(a.id)).body.documento.numero, 1);
  const conteudo = JSON.parse(JSON.stringify(await exportarConta(db(), e.usuario)));
  assert.equal(conteudo.tabelas.dfe_documentos.length, 2);
  assert.ok(!JSON.stringify(conteudo.tabelas.dfe_config).includes('PRIVATE KEY'));
  // Depois do backup, o rascunho b também foi emitido.
  assert.equal((await e.emitir(b.id)).body.documento.numero, 2);
  const plano = validarConteudo(conteudo);
  await db().transacao(async () => { await aplicarPlano(db(), e.usuario, plano); await verificarRestauracao(db(), e.usuario, plano); });
  const depois = await e.ver(b.id);
  assert.equal(depois.situacao, 'emitida', 'no backup era rascunho; a nota já existe na SEFAZ');
  assert.equal(depois.numero, 2);
  assert.equal((await e.ok('GET', '/api/dfe/produtos/65')).produtos.length, 1);
  assert.equal((await e.ok('GET', '/api/dfe/configuracao')).modelos.find((m) => m.modelo === '65').ativa, true);
  assert.equal((await e.emitir((await e.criar()).id)).body.documento.numero, 3);
});

test('conta e empresa com nota na SEFAZ: nada some com resultado em aberto', async () => {
  const e = await conta();
  const d = await e.criar();
  sefaz.estado.falhas.push('timeout_apos_processar');
  await e.emitir(d.id);
  const p = await app.ctx.repo.prestadorDoUsuario(e.usuario);
  assert.equal((await e.api('DELETE', `/api/empresas/${p.id}`)).status, 409);
  const { excluirConta } = await import('../src/conta/exclusao.js');
  await assert.rejects(excluirConta(db(), e.usuario), /ainda não confirmado/);
  await db().run("UPDATE dfe_documentos SET proxima_verificacao_em = '2020-01-01T00:00:00.000Z' WHERE id = ?", d.id);
  await app.ctx.dfe.verificarPendentes({ ateMs: Date.now() + 30_000 });
  assert.equal((await e.ver(d.id)).situacao, 'emitida');
  assert.equal((await excluirConta(db(), e.usuario)).ok, true);
  assert.equal(await db().get('SELECT id FROM dfe_documentos WHERE id = ?', d.id), undefined);
});

test('próximo número: respeita quem já emitia em outro sistema e nunca volta', async () => {
  const e = await conta();
  const configurar = (proximoNumero) => e.api('PUT', '/api/dfe/configuracao/65', { ativa: true, emitente: EMITENTE, ambiente: 'producao', serie: 1, proximoNumero, dados: {} });
  assert.equal((await configurar(1500)).status, 200);
  assert.equal((await e.emitir((await e.criar()).id)).body.documento.numero, 1500);
  const r = await configurar(1500);
  assert.equal(r.status, 422); assert.equal(r.body.erros[0].campo, 'proximoNumero');
  assert.equal((await e.ok('GET', '/api/dfe/configuracao')).modelos.find((m) => m.modelo === '65').proximoNumero, 1501);
});

test('trocar de testes para produção: a nota de teste recusada larga o número de teste; número de produção nunca vira teste', async () => {
  const e = await conta();
  const ambiente = (x) => e.ok('PUT', '/api/dfe/configuracao/65', { ativa: true, emitente: EMITENTE, ambiente: x, serie: 1, dados: {} });
  await ambiente('homologacao');
  const recusar = async () => { const d = await e.criar(); sefaz.estado.falhas.push({ cStat: 230, motivo: 'Rejeicao: IE do emitente nao cadastrada' }); const n = (await e.emitir(d.id)).body.documento; assert.equal(n.situacao, 'rejeitada', JSON.stringify(n)); return n; };
  const teste = await recusar();
  assert.equal(teste.ambiente, 'homologacao'); assert.equal(teste.numero, 1);
  await ambiente('producao');
  const r = await e.ok('GET', `/api/dfe/documentos/${teste.id}/revisao`);
  assert.equal(r.ambiente, 'producao'); assert.equal(r.documento.situacao, 'rascunho'); assert.equal(r.documento.chaveAcesso, null);
  const valendo = await recusar();
  assert.equal(valendo.ambiente, 'producao');
  await ambiente('homologacao');
  const r2 = await e.ok('GET', `/api/dfe/documentos/${valendo.id}/revisao`);
  assert.equal(r2.ambiente, 'producao'); assert.match(r2.avisos[0], /já tem número de produção/);
  assert.equal((await e.ver(teste.id)).ambiente, 'homologacao', 'rascunho sem número acompanha a configuração');
});

test('filtro por mês usa o horário do estado da empresa', async () => {
  const e = await conta(); const d = await e.criar(); await e.emitir(d.id);
  await db().run("UPDATE dfe_documentos SET emitido_em = '2027-01-01T01:00:00.000Z' WHERE id = ?", d.id);
  const total = async (mes) => (await e.ok('POST', '/api/dfe/pesquisar', { modelo: '65', mes })).total;
  assert.equal(await total('2026-12'), 1); assert.equal(await total('2027-01'), 0);
  assert.equal((await e.api('POST', '/api/dfe/pesquisar', { modelo: '65', mes: '2026-13' })).status, 422);
});

test('chave de acesso, código e fuso', () => {
  const c = montarChave({ uf: '17', emissao: '2026-12-10T12:00:00-03:00', cnpj: '11222333000181', modelo: '65', serie: 1, numero: 42, final: '87654321' });
  assert.equal(c.length, 44); assert.ok(chaveValida(c)); assert.equal(Number(c[43]), digitoDaChave(c.slice(0, 43)));
  assert.ok(chaveValida(montarChave({ uf: '17', emissao: '2026-12-10', cnpj: '12ABC34501DE35', modelo: '57', serie: 0, numero: 1, final: '87654321' })), 'CNPJ com letras');
  assert.throws(() => montarChave({ uf: '17', emissao: '2026-12-10', cnpj: '1', modelo: '65', serie: 1000, numero: 1, final: '1' }));
  for (let i = 0; i < 200; i++) { const s = sortearCodigo(5); assert.match(s, /^\d{8}$/); assert.ok(!/^(\d)\1+$/.test(s)); }
  assert.equal(dataHoraNaUf('TO', new Date('2027-01-01T02:59:00Z')), '2026-12-31T23:59:00-03:00');
  assert.equal(dataHoraNaUf('AC', new Date('2027-01-01T02:59:00Z')), '2026-12-31T21:59:00-05:00');
  assert.equal(dataHoraNaUf('AM', new Date('2027-01-01T02:59:00Z')), '2026-12-31T22:59:00-04:00');
});
