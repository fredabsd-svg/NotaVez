// Auditoria: notas, importação de XML, lista de empresas, clientes e serviços.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignedXml } from 'xml-crypto';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { lerCertificado } = await import('../src/fiscal/certificado.js');
const { marcaDaguaDanfse } = await import('../src/routes/notas.js');
const { indiceCego, cifrar } = await import('../src/security/cripto.js');

const CNPJ = '11222333000181';
const CLIENTE = '11444777000161';
const receita = gerarCertificadoTeste({ cnpj: '00394460005887', nome: 'RECEITA SIMULADA' });
const material = lerCertificado(receita.pfx, receita.senha);
let sefin; let app;
before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: receita.caPem, caChavePem: receita.caChavePem, certClientePem: receita.certPem });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false });
});
after(async () => { await app.close(); await sefin.fechar(); });

const cert64 = (pem) => pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
function assinar(xml) {
  const sig = new SignedXml({
    privateKey: material.chavePem, publicCert: material.certPem,
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', canonicalizationAlgorithm: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    getKeyInfoContent: () => `<X509Data><X509Certificate>${cert64(material.certPem)}</X509Certificate></X509Data>`,
  });
  sig.addReference({ xpath: "//*[local-name(.)='infNFSe']", transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'], digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256' });
  sig.computeSignature(xml, { location: { reference: "//*[local-name(.)='infNFSe']", action: 'after' } });
  return sig.getSignedXml();
}
// NFS-e do site oficial. `ajustar` mexe no XML antes de assinar.
function nfse(extra = {}, ajustar = (x) => x) {
  const doc = sefin.adicionarTomada({ prestador: CNPJ, tomador: CLIENTE, nome: 'EMPRESA TESTE', valor: '1000.00', competencia: '2026-10-01', cTribNac: '010101', descricao: 'Criação de site', ...extra });
  return { chave: doc.chave, xml: assinar(ajustar(doc.xml)) };
}

let ip = 0;
async function conta() {
  const remoteAddress = `203.0.113.${++ip}`;
  let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  await api('POST', '/api/conta/cadastrar', { email: `auditoria${ip}@exemplo.test`, senha: 'senha-segura' });
  const e = await api('POST', '/api/empresas', { documento: CNPJ, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '3', regApTribSN: '1', pTotTribSN: '6,00', aliqIssSN: '2,00' });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  const empresaId = e.body.empresaId;
  const usuarioId = (await app.ctx.repo.prestador(empresaId)).usuarioId;
  const endereco = { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '100', bairro: 'Sé' };
  const novoCliente = async (documento, nome) => (await api('POST', '/api/clientes', { documento, nome, email: 'contato@cliente.test', endereco })).body.cliente.id;
  const rascunho = async (clienteId, extra = {}) => (await api('POST', '/api/notas', { rascunho: { clienteId, cTribNac: '010101', descricao: 'Criação de site', valor: '1000,00', competencia: '2026-10-01', ...extra } })).body.nota;
  return { api, empresaId, usuarioId, novoCliente, rascunho, endereco };
}
const sql = (texto, ...p) => app.ctx.db.run(texto, ...p);
const listaEmpresa = async (c) => (await c.api('GET', '/api/empresas')).body.empresas.find((x) => x.id === c.empresaId);

test('A058: XML de outro cliente não entra no rascunho sem confirmação e, confirmado, não leva o cliente errado', async () => {
  const c = await conta();
  const clienteId = await c.novoCliente('11444777000161', 'Cliente A');
  const nota = await c.rascunho(clienteId);
  const { xml } = nfse({ tomador: '45997418000153' });
  const r = await c.api('POST', '/api/notas/importar', { xml, notaId: nota.id });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.codigo, 'TOMADOR_DIFERENTE');
  assert.equal(r.body.notaId, undefined, 'a tela não pode navegar embora');
  assert.equal((await c.api('GET', `/api/notas/${nota.id}`)).body.nota.situacao, 'rascunho');
  const ok = await c.api('POST', '/api/notas/importar', { xml, notaId: nota.id, confirmar: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.nota.rascunho.clienteId, null);
  assert.equal(ok.body.nota.rascunho.tomador.documento, '45997418000153');
});

test('A171: XML de testes não conclui rascunho de empresa em produção', async () => {
  const c = await conta();
  const nota = await c.rascunho(await c.novoCliente(CLIENTE, 'Cliente A'));
  await sql("UPDATE prestadores SET ambiente = 'producao' WHERE id = ?", c.empresaId);
  const r = await c.api('POST', '/api/notas/importar', { xml: nfse().xml, notaId: nota.id });
  assert.equal(r.status, 422, JSON.stringify(r.body));
  assert.match(r.body.erro, /testes/);
  assert.equal((await c.api('GET', `/api/notas/${nota.id}`)).body.nota.situacao, 'rascunho');
});

const substituindo = (chave) => (x) => x.replace('</cLocEmi>', `</cLocEmi><subst><chSubstda>${chave}</chSubstda><cMotivo>01</cMotivo></subst>`);
async function conferirSubstituida(c, idOriginal, idSubstituta) {
  const original = (await c.api('GET', `/api/notas/${idOriginal}`)).body.nota;
  assert.equal(original.situacao, 'cancelada');
  assert.equal(original.rotulo, 'Substituída');
  assert.match(original.aviso, /não conferiu/);
  assert.equal((await c.api('GET', `/api/notas/${idSubstituta}`)).body.nota.situacao, 'emitida');
  assert.equal((await listaEmpresa(c)).id, c.empresaId);
  assert.equal(marcaDaguaDanfse(await app.ctx.repo.nota(c.empresaId, idOriginal)), 'SUBSTITUÍDA');
}

test('A060/A287: substituta importada sem certificado tira a original dos totais (nas duas ordens)', async () => {
  const c = await conta();
  const original = nfse();
  const o = await c.api('POST', '/api/notas/importar', { xml: original.xml });
  const sub = await c.api('POST', '/api/notas/importar', { xml: nfse({ valor: '900.00' }, substituindo(original.chave)).xml });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.conferida, false);
  assert.match(sub.body.aviso, /marcada como substituída/);
  await conferirSubstituida(c, o.body.nota.id, sub.body.nota.id);

  const d = await conta();
  const primeira = nfse();
  const s2 = await d.api('POST', '/api/notas/importar', { xml: nfse({ valor: '900.00' }, substituindo(primeira.chave)).xml });
  const o2 = await d.api('POST', '/api/notas/importar', { xml: primeira.xml });
  assert.match(o2.body.aviso, /marcada como substituída/);
  await conferirSubstituida(d, o2.body.nota.id, s2.body.nota.id);
});

test('A110/A111: a lista de empresas conta rejeitadas e não soma nota de teste como emitida do mês', async () => {
  const c = await conta();
  const nota = await c.rascunho(await c.novoCliente(CLIENTE, 'Cliente A'));
  await sql("UPDATE notas SET situacao = 'rejeitada' WHERE id = ?", nota.id);
  await c.api('POST', '/api/notas/importar', { xml: nfse().xml });
  const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  await sql("UPDATE notas SET competencia = ? WHERE prestador_id = ? AND situacao = 'emitida'", `${mes}-01`, c.empresaId);
  assert.equal((await listaEmpresa(c)).emitidasNoMes, 1);
  await sql("UPDATE prestadores SET ambiente = 'producao' WHERE id = ?", c.empresaId);
  const e = await listaEmpresa(c);
  assert.equal(e.rejeitadas, 1);
  assert.equal(e.emitidasNoMes, 0);
  assert.equal(e.ultimaEmissao, null);
});

test('A112: a recusa gravada para o CNPJ antigo some quando o CNPJ é corrigido', async () => {
  const c = await conta();
  await app.ctx.repo.registrarRecusaDistribuicao(c.empresaId, 'producao_restrita', CNPJ, 'sem procuração');
  assert.ok((await listaEmpresa(c)).consultaRecusadaEm);
  const perfil = (await c.api('GET', '/api/perfil')).body.perfil;
  const r = await c.api('PUT', '/api/perfil', { ...perfil, ...perfil.fiscal, documento: '45997418000153' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const e = await listaEmpresa(c);
  assert.equal(e.consultaRecusadaEm, null);
  assert.equal(e.consultaRecusadaMotivo, null);
});

test('A114: o mesmo Id de DPS em testes e produção não se confunde', async () => {
  const c = await conta();
  const nota = await c.rascunho(await c.novoCliente(CLIENTE, 'Cliente A'));
  await sql("UPDATE notas SET situacao = 'emitida', ambiente = 'producao_restrita', id_dps_indice = ? WHERE id = ?", indiceCego('DPSx'), nota.id);
  assert.equal((await app.ctx.repo.notaPorIdDps(c.empresaId, 'producao_restrita', 'DPSx')).id, nota.id);
  assert.equal(await app.ctx.repo.notaPorIdDps(c.empresaId, 'producao', 'DPSx'), undefined);
});

test('A170: corrigir o cliente atualiza os rascunhos e invalida a versão antiga', async () => {
  const c = await conta();
  const clienteId = await c.novoCliente(CLIENTE, 'Zuleica Antiga');
  const nota = await c.rascunho(clienteId);
  assert.equal((await c.api('PUT', `/api/clientes/${clienteId}`, { documento: CLIENTE, nome: 'Zuleica Nova', endereco: { ...c.endereco, logradouro: 'Rua Nova' } })).status, 200);
  const depois = (await c.api('GET', `/api/notas/${nota.id}`)).body.nota;
  assert.equal(depois.rascunho.tomador.nome, 'Zuleica Nova');
  assert.equal(depois.rascunho.tomador.endereco.logradouro, 'Rua Nova');
  assert.equal(depois.versao, nota.versao + 1);
});

test('A168: o clone de nota de fora avisa o que não veio junto', async () => {
  const c = await conta();
  const comDesconto = nfse({}, (x) => x.replace('</vServPrest>', '</vServPrest><vDescCondIncond><vDescIncond>100.00</vDescIncond></vDescCondIncond>'));
  const o = await c.api('POST', '/api/notas/importar', { xml: comDesconto.xml });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const clone = await c.api('POST', `/api/notas/${o.body.nota.id}/clonar`, {});
  assert.match(clone.body.nota.naoCopiado, /desconto/);
  assert.match((await c.api('GET', `/api/notas/${clone.body.nota.id}`)).body.nota.naoCopiado, /desconto/);
});

test('A166: a DPS enviada e o XML do cancelamento podem ser baixados (só da própria empresa)', async () => {
  const c = await conta();
  const nota = await c.rascunho(await c.novoCliente(CLIENTE, 'Cliente A'));
  assert.equal((await c.api('GET', `/api/notas/${nota.id}/dps.xml`)).status, 404);
  await sql("UPDATE notas SET situacao = 'cancelada', dps_xml_cifrado = ?, cancelamento_cifrado = ? WHERE id = ?",
    cifrar('<DPS/>'), cifrar({ tipo: 'cancelamento', cMotivo: '1', eventoXml: '<evento/>' }), nota.id);
  assert.equal((await c.api('GET', `/api/notas/${nota.id}/dps.xml`)).body, '<DPS/>');
  assert.equal((await c.api('GET', `/api/notas/${nota.id}/cancelamento.xml`)).body, '<evento/>');
  const outra = await conta();
  assert.equal((await outra.api('GET', `/api/notas/${nota.id}/dps.xml`)).status, 404);
});

test('A256: empresa com nota sincronizada cancelada pelo app não é removida', async () => {
  const c = await conta();
  const o = await c.api('POST', '/api/notas/importar', { xml: nfse().xml });
  await sql("UPDATE notas SET canal = 'sincronizada', situacao = 'cancelada', cancelamento_cifrado = ? WHERE id = ?", cifrar({ tipo: 'cancelamento' }), o.body.nota.id);
  assert.equal((await c.api('DELETE', `/api/empresas/${c.empresaId}`)).status, 409);
});

test('A023: certificado próprio de quem usa procuração e NF-e aparece antes de vencer', async () => {
  const c = await conta();
  const agora = new Date().toISOString();
  const validoAte = new Date(Date.now() + 5 * 86400_000).toISOString();
  await sql('UPDATE prestadores SET usa_procuracao = 1 WHERE id = ?', c.empresaId);
  await sql(`INSERT INTO certificados (id, prestador_id, pfx_cifrado, senha_cifrada, titular, documento_cifrado, emissor, valido_de, valido_ate, criado_em)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, `cert-${c.empresaId}`, c.empresaId, '', '', null, cifrar(CNPJ), 'AC TESTE', agora, validoAte, agora);
  assert.equal((await listaEmpresa(c)).certificadoNfeValidoAte, null, 'sem NF-e ligada, não interessa');
  await sql('INSERT INTO nfe_distribuicao (prestador_id, ativa, criado_em, atualizado_em) VALUES (?,1,?,?)', c.empresaId, agora, agora);
  assert.equal((await listaEmpresa(c)).certificadoNfeValidoAte, validoAte);
  assert.equal((await c.api('GET', '/api/inicio')).body.certificadoNfeValidoAte, validoAte);
});

test('A054: a lista de clientes diz o total quando vem cortada, e a busca por nome acha os antigos', async () => {
  const c = await conta();
  await c.novoCliente(CLIENTE, 'Antigo Raro');
  for (let i = 0; i < 100; i++) await app.ctx.repo.salvarCliente(c.empresaId, null, { tipo: 'CPF', documento: `${i}`.padStart(11, '0'), nome: `Cliente ${i}` });
  await sql('UPDATE clientes SET usado_em = ? WHERE prestador_id = ? AND documento_indice <> ?', new Date().toISOString(), c.empresaId, indiceCego(CLIENTE));
  const tudo = (await c.api('GET', '/api/clientes')).body;
  assert.equal(tudo.clientes.length, 100);
  assert.equal(tudo.total, 101);
  assert.equal((await c.api('GET', '/api/clientes?q=raro')).body.clientes.length, 1);
});

test('A288/A289/A174: busca sem acento, valor ilegível recusado e certificado vencido informado', async () => {
  const c = await conta();
  await c.rascunho(await c.novoCliente(CLIENTE, 'João Construção'));
  assert.equal((await c.api('GET', '/api/notas?q=joao%20construcao')).body.notas.length, 1);

  const servico = { apelido: 'Site', cTribNac: '010101', descricao: 'Criação de site' };
  const s = (await c.api('POST', '/api/servicos', { ...servico, valorPadrao: '100,00' })).body.servico;
  const r = await c.api('PUT', `/api/servicos/${s.id}`, { ...servico, valorPadrao: '1,500' });
  assert.equal(r.status, 422);
  assert.ok(r.body.campos.valorPadrao);
  assert.equal((await c.api('GET', `/api/servicos/${s.id}`)).body.servico.valorPadrao, '100.00');

  const vencido = '2026-01-01T00:00:00.000Z';
  const agora = new Date().toISOString();
  await sql(`INSERT INTO certificados (id, prestador_id, pfx_cifrado, senha_cifrada, titular, documento_cifrado, emissor, valido_de, valido_ate, criado_em)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, `cert-${c.empresaId}`, c.empresaId, cifrar('x'), cifrar('x'), null, cifrar(CNPJ), 'AC TESTE', '2025-01-01T00:00:00.000Z', vencido, agora);
  for (const url of ['/api/notas', '/api/tomadas']) assert.equal((await c.api('GET', url)).body.certificadoVencidoEm, vencido);
});

test('A060: cadeia de substituições não soma em dobro, em qualquer ordem de importação', async () => {
  for (const ordem of [['b', 'c', 'a'], ['c', 'a', 'b'], ['a', 'b', 'c'], ['c', 'b', 'a']]) {
    const c = await conta();
    const a = nfse();
    const b = nfse({ valor: '900.00' }, substituindo(a.chave));
    const docs = { a, b, c: nfse({ valor: '800.00' }, substituindo(b.chave)) };
    const ids = {};
    for (const k of ordem) ids[k] = (await c.api('POST', '/api/notas/importar', { xml: docs[k].xml })).body.nota.id;
    const situacoes = [];
    for (const k of ['a', 'b', 'c']) situacoes.push((await c.api('GET', `/api/notas/${ids[k]}`)).body.nota.situacao);
    assert.deepEqual(situacoes, ['cancelada', 'cancelada', 'emitida'], `ordem ${ordem.join(',')}`);
  }
});

test('A166: XML importado sobre uma nota recusada não oferece a DPS recusada como a enviada', async () => {
  const c = await conta();
  const nota = await c.rascunho(await c.novoCliente(CLIENTE, 'Cliente A'));
  await sql("UPDATE notas SET situacao = 'rejeitada', dps_xml_cifrado = ?, id_dps_cifrado = ? WHERE id = ?", cifrar('<DPS/>'), cifrar('DPSrecusada'), nota.id);
  const r = await c.api('POST', '/api/notas/importar', { xml: nfse().xml, notaId: nota.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.nota.documentos.dps, false);
  assert.equal((await c.api('GET', `/api/notas/${nota.id}/dps.xml`)).status, 404);
});
