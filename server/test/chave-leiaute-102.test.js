// Chave da NFS-e no leiaute 1.02 (NT 009 v1.02, item 2.17; em produção desde 08/12/2026): as 4 posições antes do dígito verificador
// podem ter letras. As notas com ela entram, geram PDF e vão para a cópia; cancelar e substituir ficam no Emissor Nacional.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { chaveNfseValida, chaveSoDoLeiaute102 } = await import('../src/util/documentos.js');
const { lerXmlNfse, montarConteudo } = await import('../src/fiscal/danfse/index.js');
const { validarXsd, validarXsdQualquer } = await import('../src/fiscal/xsd.js');
const { montarPedidoCancelamento } = await import('../src/fiscal/dps.js');
const { lerNfseImportada } = await import('../src/fiscal/assistida.js');

const EMPRESA = '11222333000181'; const CLIENTE = '22333444000181';
const cert = gerarCertificadoTeste({ cnpj: EMPRESA, nome: 'EMPRESA TESTE' });
let sefin; let app;
before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, pausaEntreEmpresasMs: 0, intervaloSincronizacaoMs: 0,
    fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca, timeoutMs: 1500 }) });
});
after(async () => { await app.close(); await sefin.fechar(); });

async function conta(email) {
  sefin.estado.distribuicao.length = 0;
  let cookie = '';
  const api = async (method, url, payload, headers = {}) => {
    const r = await app.inject({ method, url, payload, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...headers } });
    if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  const { empresaId } = (await api('POST', '/api/empresas', { documento: EMPRESA, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' })).body;
  const h = { 'x-notavez-prestador': empresaId };
  assert.equal((await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true }, h)).status, 200);
  return { api, h, empresaId, p: await app.ctx.repo.prestador(empresaId) };
}
// Fim da chave como no leiaute novo: série (5), código com letras (4) e o dígito.
const comLetras = (d, codigo = 'A7K2') => { const nova = `${d.chave.slice(0, 40)}00900${codigo}5`; d.xml = d.xml.replaceAll(d.chave, nova); d.chave = nova; return d; };

test('a regra do app é a do esquema oficial 1.02: aceita letras só na inscrição e no código final', () => {
  const xsd = readFileSync(new URL('../src/fiscal/xsd-v102/tiposSimples_v1.02.xsd', import.meta.url), 'utf8');
  const oficial = new RegExp(`^${/simpleType name="TSChaveNFSe"[\s\S]*?pattern value="([^"]+)"/.exec(xsd)[1]}$`);
  const base = `172100022${CLIENTE}00000000000752612`;
  const casos = [`${base}0000100005`, `${base}00001A7K25`, `${base}00001ZZZZ0`, `${base}0000A00005`, `${base}00001A7K2X`, `${base}00001a7k25`, `${base}00001A7K2`, `${base}00001A7K255`, `17210002212ABC34501DE3500000000000752612${'0'.repeat(10)}`, 'X'.repeat(50), ''];
  for (const c of casos) assert.equal(chaveNfseValida(c), oficial.test(c), c);
  assert.deepEqual(casos.map(chaveSoDoLeiaute102), [false, true, true, ...Array(8).fill(false)]);
});

test('tomada recusada pela regra antiga: na próxima busca deixa de ser irregular, o PDF sai e volta para a cópia do OneDrive', async () => {
  const { api, h, empresaId, p } = await conta('tomada-letras@exemplo.com');
  const { db, repo, tomadas } = app.ctx;
  sefin.adicionarTomada({ tomador: EMPRESA, nome: 'FORNECEDOR A' });
  const d = comLetras(sefin.estado.distribuicao.at(-1));
  await tomadas.sincronizar(p);
  const { id } = await db.get('SELECT id FROM notas_tomadas WHERE prestador_id = ?', empresaId);
  // Como a versão anterior deixou: marcada como sem jeito, e o PDF esperando com falha.
  await db.run('UPDATE notas_tomadas SET chave_irregular = 2 WHERE id = ?', id);
  await db.run("INSERT INTO onedrive_envios (prestador_id, origem, ref_id, arquivo, enviado_em, tentativas, proxima_em) VALUES (?, 'nfse_tomada', ?, 'pdf', '2026-12-26', 5, '2099-01-01')", empresaId, id);
  await tomadas.sincronizar(p);
  assert.equal((await db.get('SELECT chave_irregular AS c FROM notas_tomadas WHERE id = ?', id)).c, 0);
  assert.equal((await db.get('SELECT proxima_em AS x FROM onedrive_envios WHERE ref_id = ?', id)).x, null);
  const [t] = (await api('GET', '/api/tomadas', undefined, h)).body.tomadas;
  assert.equal(t.chaveAcesso, d.chave);
  assert.equal((await api('GET', `/api/tomadas/${id}/danfse`, undefined, h)).status, 200);
  // A que continua fora do padrão não é aceita de carona.
  await repo.salvarTomada(empresaId, p.ambiente, { nsu: 99, chaveAcesso: '57', chaveIrregular: 2, resumo: { emitente: { nome: 'B' } }, nNfse: '57', competencia: '2026-12-01', xml: '<x/>' });
  assert.equal(await repo.aceitarChaves(empresaId, chaveNfseValida), 0);
});

test('nota emitida fora do app com a chave nova: a fila já lida é relida e ela entra; cancelar e substituir vão para o Emissor Nacional', async () => {
  const { api, h, empresaId, p } = await conta('emitida-letras@exemplo.com');
  const { db, repo, tomadas } = app.ctx;
  sefin.adicionarTomada({ prestador: EMPRESA, tomador: CLIENTE, valor: '750.00' });
  const d = comLetras(sefin.estado.distribuicao.at(-1), 'ZZ09');
  // A versão anterior leu a fila até o fim e pulou esta nota.
  await repo.gravarDistribuicao(p.id, p.ambiente, p.documento, d.nsu, await repo.registrarTentativaAdn(p.id, p.ambiente, p.documento));
  await db.run('UPDATE distribuicao_dfe SET leitura = 4 WHERE prestador_id = ?', p.id);
  const r = await tomadas.sincronizar(p);
  assert.deepEqual([r.emitidas, r.ilegiveis], [1, 0]);
  const nota = (await api('GET', '/api/notas', undefined, h)).body.notas[0];
  assert.match(nota.soNoEmissor, /^https:\/\/www\.producaorestrita\.nfse\.gov\.br\/EmissorNacional$/);
  assert.equal((await api('GET', `/api/notas/${nota.id}/danfse`, undefined, h)).status, 200);

  const c = await api('POST', `/api/notas/${nota.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '1', xMotivo: 'Serviço não foi prestado ao cliente' }, h);
  assert.deepEqual([c.status, c.body.codigo], [409, 'CANCELAR_NO_EMISSOR']);
  const s = await api('POST', `/api/notas/${nota.id}/substituir`, { cMotivo: '99', xMotivo: 'Valor corrigido conforme medição' }, h);
  assert.deepEqual([s.status, s.body.codigo], [409, 'SUBSTITUIR_NO_EMISSOR']);
  assert.equal((await repo.notaPorChave(empresaId, d.chave)).situacao, 'emitida', 'nada mudou');

  // Cancelada no portal: o app reconhece.
  sefin.cancelarTomada(d.chave);
  await tomadas.sincronizar(p);
  assert.equal((await repo.notaPorChave(empresaId, d.chave)).situacao, 'cancelada');
});

test('esquema 1.02 confere XML com a chave nova; o 1.01, que o app envia, não aceita', async () => {
  const chave = `172100022${CLIENTE}0000000000075261200001A7K25`;
  const { xml } = montarPedidoCancelamento({ tpAmb: 1, prestador: { documento: CLIENTE, tipoDocumento: 'CNPJ' }, chave, cMotivo: '1', xMotivo: 'Motivo com mais de quinze letras', dhEvento: '2026-12-17T10:00:00-03:00', verAplic: 'x' });
  const daChave = (r) => r.erros.filter((e) => /pattern/.test(e) && !/'versao'/.test(e)).length;
  assert.ok(daChave(await validarXsd(xml, 'pedRegEvento_v1.01.xsd')) > 0);
  assert.equal(daChave(await validarXsd(xml, 'pedRegEvento_v1.02.xsd', { leiaute: 'v102' })), 0);
  // XML trazido de fora: vale em qualquer leiaute em uso, e só com a versão que ele próprio declara.
  assert.equal((await validarXsdQualquer(xml.replace('versao="1.01"', 'versao="1.02"'), 'pedRegEvento_v1.01.xsd')).leiaute, 'v102');
  assert.equal((await validarXsdQualquer(xml, 'pedRegEvento_v1.01.xsd')).valido, false);
});

test('PDF lê o que mudou de lugar no leiaute 1.02: deduções da base do ISS e destinatário', async () => {
  sefin.estado.distribuicao.length = 0;
  sefin.adicionarTomada({ tomador: EMPRESA, nome: 'FORNECEDOR A' });
  const { xml } = comLetras(sefin.estado.distribuicao.at(-1));
  const novo = xml.replace('<serv>', `<indDest>1</indDest><dest><CNPJ>${CLIENTE}</CNPJ><xNome>DESTINO LTDA</xNome></dest><serv>`)
    .replace('<trib><tribMun>', '<vAjusteBC><vAjusteBCISSQN>40.00</vAjusteBCISSQN></vAjusteBC><trib><tribMun>');
  const ler = (y) => montarConteudo(lerXmlNfse(y));
  const x = ler(novo);
  assert.equal(x.destinatario.nome, 'DESTINO LTDA');
  assert.equal(x.issqn.mostrarLinha3, true);
  assert.match(x.issqn.linha3[2], /40,00/);
  assert.equal(ler(xml).issqn.mostrarLinha3, false);
  const { naoReproduz } = await lerNfseImportada(novo, { exigirAssinatura: false, fonteOficial: true });
  assert.ok(naoReproduz.length >= 2, naoReproduz.join('; '));
});
