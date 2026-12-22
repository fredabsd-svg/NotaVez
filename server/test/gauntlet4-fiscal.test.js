// Regressões da 4ª rodada do Gauntlet Loop, parte fiscal (achados reproduzidos antes da correção):
// substituição, importação, sincronização, leitura de valores e virada do dia.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
process.env.NOTAVEZ_TIMEOUT_SEFIN_MS = '1500';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin, config } = await import('../src/config.js');
const { valorDecimal, substituicao } = await import('../src/util/entrada.js');
const { dataHoraBrasilia, hojeBrasilia } = await import('../src/fiscal/dps.js');
const { semTipografia, caractereRecusado } = await import('../src/util/texto.js');
const { lerNfseImportada } = await import('../src/fiscal/assistida.js');

const fechar = [];
after(async () => { for (const f of fechar) await f(); });
const PRESUMIDO = { opSimpNac: '1', apuracao: 'presumido', cstPisCofins: '01', aliqPis: '0,65', aliqCofins: '3', pTotTribFed: '13,45', pTotTribMun: '2', pTotTribEst: '0' };

async function montar(cnpj = '11222333000181') {
  const cert = gerarCertificadoTeste({ cnpj });
  const sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros, adn: sefin.baseAdn });
  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, intervaloSincronizacaoMs: 0, pausaEntreEmpresasMs: 0, fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca }) });
  fechar.push(async () => { await app.close(); await sefin.fechar(); });
  let n = 0;
  async function conta(email, perfil = {}) {
    const remoteAddress = `192.0.2.${++n}`; let cookie = '';
    const api = async (method, url, payload) => {
      const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
      if (r.headers['set-cookie']) cookie = [r.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
      return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
    };
    const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
    await ok('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
    await ok('PUT', '/api/perfil', { documento: cnpj, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2', ...perfil });
    await ok('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
    const cliente = (await ok('POST', '/api/clientes', { documento: '11.444.777/0001-61', nome: 'Cliente PJ', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Rua A', numero: '1', bairro: 'Centro' } })).cliente;
    const rascunho = async (extra = {}) => (await ok('POST', '/api/notas', { rascunho: { clienteId: cliente.id, cTribNac: '010101', descricao: 'Serviço', valor: '350.00', ...extra } })).nota;
    const emitir = async (id) => { const v = await ok('POST', `/api/notas/${id}/validar`, {}); assert.deepEqual(v.erros, []); return (await ok('POST', `/api/notas/${id}/emitir`, { versao: v.versao, revisao: v.revisao })).nota; };
    const nota = async (id) => (await ok('GET', `/api/notas/${id}`)).nota;
    return { api, ok, cliente, rascunho, emitir, nota };
  }
  return { cert, sefin, app, conta };
}
const tag = (xml, t) => xml.match(new RegExp(`<${t}>([^<]+)`))?.[1];

test('valor digitado: ponto de milhar não vira decimal e o ambíguo é recusado', () => {
  for (const [entrada, esperado] of [['1.500', '1500.00'], ['12.000', '12000.00'], ['R$ 1.234.567', '1234567.00'], ['1.500,5', '1500.50'], ['1500,00', '1500.00'], ['1500.00', '1500.00'],
    ['1500.5', '1500.50'], ['1,234.56', '1234.56'], ['300', '300.00'], [1.505, '1.50'], ['0,005', ''], ['10,999', ''], ['abc', ''], ['-5', ''], ['', '']]) {
    assert.equal(valorDecimal(entrada), esperado, JSON.stringify(entrada));
  }
});

test('a tela lê os valores como o servidor', async () => {
  const { lerValor } = await import('../../web/js/ui.js');
  for (const v of ['1.500', '12.000', 'R$ 1.234.567', '1.500,5', '1500,00', '1500.00', '1,234.56', '0,005', '10,999', '5.', '5,', '.5', 'x']) assert.equal(lerValor(v), valorDecimal(v), v);
});

test('data de emissão: na virada do dia não volta para a véspera da competência', () => {
  const meiaNoite = new Date('2026-12-10T03:00:20Z'); // 00:00:20 em Brasília
  assert.equal(hojeBrasilia(meiaNoite), '2026-12-10');
  assert.equal(dataHoraBrasilia(meiaNoite), '2026-12-10T00:00:00-03:00');
  assert.equal(dataHoraBrasilia(new Date('2026-12-10T15:30:00Z')), '2026-12-10T12:29:00-03:00', 'no resto do dia, o recuo de 60 s continua');
});

test('texto colado do Word vai com caracteres comuns; emoji é apontado no campo certo', async () => {
  assert.equal(semTipografia('“Consultoria” – fase 2… • item\u00A0A'), '"Consultoria" - fase 2... - item A');
  assert.equal(caractereRecusado('Manutenção “ok” – 100%'), null);
  assert.equal(caractereRecusado('Pintura 🎨'), '🎨');
  const m = await montar(); const u = await m.conta('texto@x.com');
  const n = await u.rascunho({ descricao: 'Pintura 🎨 da sala' });
  const v = await u.ok('POST', `/api/notas/${n.id}/validar`, {});
  assert.equal(v.ok, false);
  assert.match(v.erros.find((e) => e.campo === 'descricao').mensagem, /caractere "🎨"/);
  const n2 = await u.rascunho({ descricao: 'Consultoria – “fase 2”…' });
  assert.equal((await u.emitir(n2.id)).situacao, 'emitida');
  assert.equal(tag(m.sefin.estado.recebidas.at(-1), 'xDescServ'), 'Consultoria - "fase 2"...');
});

test('CNPJ alfanumérico: substituir mantém o vínculo, cancela a original e o DANFSe sai', async () => {
  const m = await montar('12ABC345000188'); const u = await m.conta('alfa@x.com');
  const o = await u.emitir((await u.rascunho()).id);
  assert.match(o.chaveAcesso, /[A-Z]/);
  const s = (await u.ok('POST', `/api/notas/${o.id}/substituir`, { cMotivo: '99', xMotivo: 'Correção do valor contratado' })).nota;
  // A tela devolve o rascunho inteiro; mesmo sem o vínculo, ele não se perde numa edição.
  const editada = (await u.ok('PUT', `/api/notas/${s.id}`, { versao: s.versao, rascunho: { ...s.rascunho, substituicao: null, valor: '400.00' } })).nota;
  assert.equal(editada.substitui?.notaId, o.id);
  await u.emitir(s.id);
  assert.equal(tag(m.sefin.estado.recebidas.at(-1), 'chSubstda'), o.chaveAcesso);
  assert.equal((await u.nota(o.id)).situacao, 'cancelada');
  assert.equal((await u.api('GET', `/api/notas/${o.id}/danfse`)).status, 200);
  assert.ok(substituicao({ chave: o.chaveAcesso, cMotivo: '99' }));
});

test('substituir nota vinda da Receita: retenções e IBS/CBS vêm do XML, e a pessoa confere antes de emitir', async () => {
  const m = await montar(); const u = await m.conta('a@x.com', PRESUMIDO); const outro = await m.conta('b@x.com', PRESUMIDO);
  const fora = await outro.rascunho({ cTribNac: '071002', cNBS: '118031000', valor: '10000.00', issRetido: true, localPrestacaoIbge: '3550308',
    retencoesFederais: { pis: true, cofins: true, csll: true, valorContribuicoes: '465.00', irrf: '150.00', cp: '1100.00' },
    obra: { tipo: 'endereco', inscImobFisc: '77', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praca da Se', numero: '300', bairro: 'Se' } } });
  await outro.emitir(fora.id);
  const dpsOriginal = m.sefin.estado.recebidas.at(-1);
  m.sefin.distribuirGerada((await m.app.ctx.repo.notaPorId(fora.id)).idDps);
  await u.ok('POST', '/api/notas/sincronizar', {});
  const o = (await u.ok('GET', '/api/notas')).notas[0];
  assert.equal(o.canal, 'sincronizada');
  const s = (await u.ok('POST', `/api/notas/${o.id}/substituir`, { cMotivo: '99', xMotivo: 'Correção da descrição do serviço' })).nota;
  assert.deepEqual(s.rascunho.retencoesFederais, { pis: true, cofins: true, csll: true, valorContribuicoes: '465.00', irrf: '150.00', cp: '1100.00' });
  assert.deepEqual(s.rascunho.revisar, ['valor', 'descricao', 'tributacao']);
  await u.ok('PUT', `/api/notas/${s.id}`, { versao: s.versao, rascunho: { ...s.rascunho, revisar: [] } });
  await u.emitir(s.id);
  const dps = m.sefin.estado.recebidas.at(-1);
  for (const t of ['vRetCP', 'vRetIRRF', 'vRetCSLL', 'tpRetPisCofins', 'cIndOp', 'cClassTrib', 'tpRetISSQN']) assert.equal(tag(dps, t), tag(dpsOriginal, t), t);

  // O que o app não emite não pode sumir em silêncio.
  const xml = await m.app.ctx.repo.xmlNfse(o.id);
  const lida = await lerNfseImportada(xml.replace('</vServPrest>', '</vServPrest><vDescCondIncond><vDescIncond>100.00</vDescIncond></vDescCondIncond>'), { exigirAssinatura: false, fonteOficial: true });
  assert.deepEqual(lida.naoReproduz, ['desconto']);
});

test('nota cancelada no portal enquanto o app aguardava a confirmação não volta como emitida', async () => {
  const m = await montar(); const u = await m.conta('p@x.com');
  const n = await u.rascunho();
  m.sefin.estado.cenario.push('timeout_apos_processar');
  assert.equal((await u.emitir(n.id)).situacao, 'pendente');
  const doc = m.sefin.distribuirGerada((await m.app.ctx.repo.notaPorId(n.id)).idDps);
  m.sefin.cancelarTomada(doc.chave);
  await u.ok('POST', '/api/notas/sincronizar', {}); // lê o cancelamento antes de saber da nota
  assert.equal((await u.ok('POST', `/api/notas/${n.id}/verificar`, {})).nota.situacao, 'cancelada');
});

test('nota pendente não fica presa: passadas várias falhas, a mesma DPS ainda é reenviada', async () => {
  const m = await montar(); const u = await m.conta('presa@x.com');
  const n = await u.rascunho();
  m.sefin.estado.cenario.push('erro500');
  const r = await u.api('POST', `/api/notas/${n.id}/validar`, {});
  await u.api('POST', `/api/notas/${n.id}/emitir`, { versao: r.body.versao, revisao: r.body.revisao });
  await m.app.ctx.db.run("UPDATE notas SET tentativas = 9, situacao = 'pendente', processamento_ate = NULL WHERE id = ?", n.id);
  assert.equal((await u.ok('POST', `/api/notas/${n.id}/verificar`, {})).nota.situacao, 'emitida');
});

test('emissão assistida: o XML de uma nota já sincronizada encerra o rascunho, em vez de deixá-lo pronto para emitir', async () => {
  const m = await montar(); const u = await m.conta('assist@x.com'); const outro = await m.conta('site@x.com');
  const n = await u.rascunho();
  // A pessoa emitiu no site oficial (aqui, pela outra conta do mesmo CNPJ) e a busca de hora em hora chegou antes dela.
  const fora = await outro.emitir((await outro.rascunho()).id);
  m.sefin.distribuirGerada((await m.app.ctx.repo.notaPorId(fora.id)).idDps);
  await u.ok('POST', '/api/notas/sincronizar', {});
  config.demo = true; // o XML do simulador não é assinado
  let r;
  try { r = await u.ok('POST', '/api/notas/importar', { xml: await m.app.ctx.repo.xmlNfse(fora.id), notaId: n.id }); } finally { config.demo = false; }
  assert.equal(r.nota.chaveAcesso, fora.chaveAcesso);
  assert.equal(r.nota.rascunho.clienteId, u.cliente.id);
  assert.equal((await u.api('GET', `/api/notas/${n.id}`)).status, 404);
  assert.equal((await u.ok('GET', '/api/notas')).notas.length, 1);
});

test('código municipal e NBS digitados depois de escolher o serviço salvo não voltam para os do serviço', async () => {
  const m = await montar(); const u = await m.conta('codigos@x.com', PRESUMIDO);
  const { servico } = await u.ok('POST', '/api/servicos', { apelido: 'Software', cTribNac: '010101', cTribMun: '111', cNBS: '115021000', descricao: 'Desenvolvimento' });
  // Rede lenta: a escolha do serviço e as edições seguintes chegam juntas, no mesmo pedido.
  const n = await u.rascunho({ servicoId: servico.id, cTribMun: '456', cNBS: '115022000' });
  assert.deepEqual([n.rascunho.cTribMun, n.rascunho.cNBS], ['456', '115022000']);
  // Só o serviço (assistente, importação): continuam vindo do cadastro dele.
  const s = await u.rascunho({ servicoId: servico.id, cTribNac: '' });
  assert.deepEqual([s.rascunho.cTribNac, s.rascunho.cTribMun, s.rascunho.cNBS], ['010101', '111', '115021000']);
});

test('XML de outra nota, escolhido por engano, não apaga um rascunho que ainda não foi emitido', async () => {
  const m = await montar(); const u = await m.conta('engano@x.com'); const outro = await m.conta('site2@x.com');
  const pendente = await u.rascunho({ valor: '9999.00' });
  const antiga = await outro.emitir((await outro.rascunho()).id);
  m.sefin.distribuirGerada((await m.app.ctx.repo.notaPorId(antiga.id)).idDps);
  await u.ok('POST', '/api/notas/sincronizar', {});
  config.demo = true;
  try { assert.equal((await u.api('POST', '/api/notas/importar', { xml: await m.app.ctx.repo.xmlNfse(antiga.id), notaId: pendente.id })).status, 409); } finally { config.demo = false; }
  assert.equal((await u.nota(pendente.id)).valor, '9999.00');
});

test('retenções e grupos lidos do XML: CSLL sem o tipo, códigos antigos, desconto zerado e serviço no exterior', async () => {
  const m = await montar(); const u = await m.conta('xml@x.com', PRESUMIDO);
  const n = await u.emitir((await u.rascunho({ cNBS: '115021000', valor: '10000.00' })).id);
  const xml = await m.app.ctx.repo.xmlNfse(n.id);
  const ler = (x) => lerNfseImportada(x, { exigirAssinatura: false, fonteOficial: true });
  const fed = (conteudo) => ler(xml.replace(/<tribFed>[\s\S]*<\/tribFed>/, `<tribFed>${conteudo}</tribFed>`)).then((r) => r.rascunho.retencoesFederais);
  assert.deepEqual(await fed('<vRetCSLL>100.00</vRetCSLL>'), { pis: false, cofins: false, csll: true, valorContribuicoes: '100.00', irrf: null, cp: null });
  assert.equal((await fed('<piscofins><CST>01</CST><vPis>65.00</vPis><vCofins>300.00</vCofins><tpRetPisCofins>3</tpRetPisCofins></piscofins><vRetCSLL>465.00</vRetCSLL>')).valorContribuicoes, '465.00');
  assert.deepEqual(await fed('<piscofins><CST>01</CST><vPis>65.00</vPis><vCofins>300.00</vCofins><tpRetPisCofins>1</tpRetPisCofins></piscofins>'), { pis: true, cofins: true, csll: false, valorContribuicoes: '365.00', irrf: null, cp: null });
  assert.equal(await fed('<piscofins><CST>01</CST><vPis>65.00</vPis><vCofins>300.00</vCofins><tpRetPisCofins>0</tpRetPisCofins></piscofins>'), null);
  assert.deepEqual((await ler(xml.replace('</vServPrest>', '</vServPrest><vDescCondIncond><vDescIncond>0.00</vDescIncond></vDescCondIncond>'))).naoReproduz, []);
  assert.deepEqual((await ler(xml.replace(/<cLocPrestacao>\d+<\/cLocPrestacao>/g, '<cPaisPrestacao>US</cPaisPrestacao>'))).naoReproduz, ['serviço prestado no exterior']);
});

test('sozinho, o app reenvia uma nota pendente poucas vezes; a pessoa pode sempre', async () => {
  const m = await montar(); const u = await m.conta('teto@x.com');
  const n = await u.rascunho();
  m.sefin.estado.cenario.push('erro500');
  const v = await u.ok('POST', `/api/notas/${n.id}/validar`, {});
  await u.api('POST', `/api/notas/${n.id}/emitir`, { versao: v.versao, revisao: v.revisao });
  const { db, emissao } = m.app.ctx;
  await db.run("UPDATE notas SET tentativas = 4, situacao = 'pendente', processamento_ate = NULL, proxima_verificacao_em = NULL WHERE id = ?", n.id);
  await emissao.verificarPendentes();
  assert.equal((await u.nota(n.id)).situacao, 'pendente');
  assert.equal((await u.ok('POST', `/api/notas/${n.id}/verificar`, {})).nota.situacao, 'emitida');
});

test('emissão assistida de uma substituta: o roteiro traz a nota original', async () => {
  const m = await montar(); const u = await m.conta('roteiro@x.com');
  const o = await u.emitir((await u.rascunho()).id);
  const s = (await u.ok('POST', `/api/notas/${o.id}/substituir`, { cMotivo: '99', xMotivo: 'Correção do valor contratado' })).nota;
  const { roteiro } = await u.ok('GET', `/api/notas/${s.id}/assistida`);
  assert.equal(roteiro[0].titulo, 'Substituição');
  assert.ok(roteiro[0].campos.some((c) => c.valor === o.chaveAcesso));
});

test('"Excluir" sem corpo, anunciado como JSON (app antigo guardado no aparelho), funciona', async () => {
  const m = await montar(); const u = await m.conta('excluir@x.com');
  const n = await u.rascunho();
  const cookie = (await m.app.inject({ method: 'POST', url: '/api/conta/entrar', payload: { usuario: 'excluir@x.com', senha: 'senha-segura-1' }, headers: { 'x-notavez': '1' }, remoteAddress: '192.0.2.99' })).headers['set-cookie'];
  const r = await m.app.inject({ method: 'DELETE', url: `/api/notas/${n.id}`, headers: { cookie: [cookie].flat().map((c) => c.split(';')[0]).join('; '), 'x-notavez': '1', 'content-type': 'application/json' } });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await u.api('GET', `/api/notas/${n.id}`)).status, 404);
});

test('empresa sem resposta da Receita vai para o fim da fila da próxima rodada', async () => {
  const m = await montar(); await m.conta('fila@x.com');
  const { repo, tomadas, emissao, db } = m.app.ctx;
  const p = (await repo.prestadoresComCertificado())[0];
  const original = emissao.distribuirDfe;
  emissao.distribuirDfe = async () => ({ tipo: 'falha', detalhe: 'ETIMEDOUT' });
  try { await assert.rejects(tomadas.sincronizar(p), /Não foi possível falar com a Receita/); } finally { emissao.distribuirDfe = original; }
  assert.ok((await repo.ultimasConsultasAdn()).get(p.id), 'a tentativa sem resposta também conta para o rodízio');
  assert.equal((await db.get('SELECT falha_em FROM distribuicao_dfe WHERE prestador_id = ?', p.id)).falha_em, null, 'e não aparece como recusa');
});
