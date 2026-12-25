// Testes ponta a ponta: API do Nota Sem Stress + Sefin SIMULADA (TLS mútuo).
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
process.env.NOTAVEZ_TIMEOUT_SEFIN_MS = '1500';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { montarConteudo, lerXmlNfse } = await import('../src/fiscal/danfse/index.js');

// Conta as páginas do PDF (os dicionários de página não ficam comprimidos).
const paginasPdf = (buf) => (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
// NOTAVEZ_SALVAR_DANFSE=<pasta> grava os PDFs gerados nos testes, para conferência visual.
const salvarPdf = (nome, buf) => { if (process.env.NOTAVEZ_SALVAR_DANFSE) writeFileSync(`${process.env.NOTAVEZ_SALVAR_DANFSE}/danfse-${nome}.pdf`, buf); };

const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
let sefin; let app;

before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  ambientesSefin.producao_restrita.sefin = sefin.baseUrl;
  ambientesSefin.producao_restrita.parametros = sefin.baseParametros;
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca }) });
});
after(async () => { await app.close(); await sefin.fechar(); });

let contadorSessoes = 0;
function sessao() {
  const remoteAddress = `192.0.2.${++contadorSessoes}`;
  let cookie = '';
  const chamar = async (method, url, payload) => {
    if (method === 'POST' && url.endsWith('/emitir') && payload === undefined) {
      const v = await chamar('POST', url.replace(/emitir$/, 'validar'));
      payload = { versao: v.body.versao, revisao: v.body.revisao };
    }
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie'];
    if (sc) cookie = (Array.isArray(sc) ? sc : [sc]).map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers, rawPayload: r.rawPayload };
  };
  return chamar;
}

async function usuarioPronto(email, { comCertificado = true, opSimpNac = '2', municipioIbge = '3550308', simples = {} } = {}) {
  const api = sessao();
  assert.equal((await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' })).status, 200);
  const p = await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', nome: 'Empresa Teste', municipioIbge, opSimpNac, ...simples });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  if (comCertificado) {
    const c = await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  const cli = await api('POST', '/api/clientes', { documento: '529.982.247-25', nome: 'Maria da Silva', email: 'maria@exemplo.com' });
  assert.equal(cli.status, 200, JSON.stringify(cli.body));
  const serv = await api('POST', '/api/servicos', { apelido: 'Site', cTribNac: '010101', descricao: 'Criação e manutenção de site', valorPadrao: '350,00' });
  assert.equal(serv.status, 200, JSON.stringify(serv.body));
  return { api, clienteId: cli.body.cliente.id, servicoId: serv.body.servico.id };
}

async function novoRascunho(u, extra = {}) {
  const r = await u.api('POST', '/api/notas', { rascunho: { clienteId: u.clienteId, servicoId: u.servicoId, ...extra } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.nota;
}

test('sem certificado: só rascunho, com a lista do que falta', async () => {
  const u = await usuarioPronto('semcert@exemplo.com', { comCertificado: false });
  const perfil = await u.api('GET', '/api/perfil');
  assert.equal(perfil.body.elegibilidade.podeEmitir, false);
  assert.ok(perfil.body.elegibilidade.pendencias.some((p) => p.id === 'certificado'));
  assert.equal(perfil.body.elegibilidade.pendencias[0].id, 'certificado', 'o certificado é o primeiro passo da lista');
  assert.equal(perfil.body.elegibilidade.itens[0].id, 'certificado', 'e também do checklist completo');
  const nota = await novoRascunho(u);
  assert.equal(nota.situacao, 'rascunho');
  const e = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.status, 403);
  assert.ok(e.body.pendencias.length > 0);
  assert.equal(sefin.estado.recebidas.length, 0, 'nada foi enviado à Sefin');
});

test('Lucro Presumido/Real: perfil exige PIS/COFINS e percentuais aproximados', async () => {
  const api = sessao();
  await api('POST', '/api/conta/cadastrar', { email: 'presumido-perfil@exemplo.com', senha: 'senha-segura-1' });
  const r = await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', municipioIbge: '3550308', opSimpNac: '1' });
  assert.equal(r.status, 422);
  assert.ok(r.body.campos.cstPisCofins && r.body.campos.pTotTribFed && r.body.campos.pTotTribMun);
  const r2 = await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', municipioIbge: '3550308', opSimpNac: '1', cstPisCofins: '01', pTotTribFed: '13,45', pTotTribMun: '2' });
  assert.ok(r2.body.campos.aliqPis && r2.body.campos.aliqCofins, 'CST 01 exige alíquotas');
});

test('fluxo completo: emitir, baixar XML e clonar como novo rascunho', async () => {
  const u = await usuarioPronto('mei@exemplo.com');
  const nota = await novoRascunho(u);
  assert.equal(nota.valor, '350.00', 'valor padrão do serviço salvo');
  assert.equal(nota.rascunho.tomador.nome, 'Maria da Silva');

  const v = await u.api('POST', `/api/notas/${nota.id}/validar`);
  assert.equal(v.body.ok, true);
  assert.deepEqual(v.body.erros, []);
  assert.equal(v.body.exigencias.aliquota.modo, 'proibida', 'MEI nunca informa alíquota');

  const e = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.nota.situacao, 'emitida');
  assert.equal(e.body.nota.rotulo, 'Emitida');
  assert.match(e.body.nota.chaveAcesso, /^\d{50}$/);
  assert.ok(e.body.nota.documentos.xml);
  const idOriginal = e.body.nota.dps.id;

  const xml = await u.api('GET', `/api/notas/${nota.id}/xml`);
  assert.equal(xml.status, 200);
  assert.match(xml.body, /<NFSe/);

  // DANFSe (NT 008): PDF de uma página gerado a partir do XML oficial.
  assert.equal(e.body.nota.documentos.danfse, true);
  const pdf = await u.api('GET', `/api/notas/${nota.id}/danfse`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(pdf.headers['content-disposition'], /^inline; filename="DANFSe-\d{50}\.pdf"$/);
  assert.equal(paginasPdf(pdf.rawPayload), 1);
  salvarPdf('mei', pdf.rawPayload);
  const dan = montarConteudo(lerXmlNfse(xml.body));
  assert.equal(dan.cabecalho.homologacao, true, 'produção restrita: NFS-e SEM VALIDADE JURÍDICA');
  assert.equal(dan.dados.cStat, 'NFS-e MEI');
  assert.equal(dan.dados.tpEmit, 'Prestador');
  assert.equal(dan.prestador.simples, 'Optante - Microempreendedor Indivi...', 'NT 008: reticências acima de 37 caracteres');
  assert.equal(dan.prestador.nome, 'EMPRESA SIMULADA MEI', 'dados do emitente vêm de infNFSe/emit');
  assert.equal(dan.destinatarioAviso, 'DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e', 'MEI sem grupo IBS/CBS');
  assert.equal(dan.intermediario, null);
  assert.equal(dan.ibscbs.bc, '-', 'campos sem informação no XML: traço');

  // Nota emitida não pode ser alterada nem reenviada.
  assert.equal((await u.api('PUT', `/api/notas/${nota.id}`, { rascunho: { valor: '1' } })).status, 409);
  assert.equal((await u.api('POST', `/api/notas/${nota.id}/emitir`)).status, 409);

  const inicio = await u.api('GET', '/api/inicio');
  assert.equal(inicio.body.ultima.situacao, 'emitida');
  assert.equal(inicio.body.podeClonar, true);
  // Painel do Início: contagens e totais por consulta agregada, só do ambiente da empresa.
  assert.equal(inicio.body.emitidas, 1);
  assert.equal(inicio.body.rascunhos, 0);
  assert.equal(inicio.body.pendentes, 0);
  assert.equal(inicio.body.recentes[0].id, nota.id, 'a nota recém-emitida aparece nas recentes');
  const painel = inicio.body.painel;
  assert.equal(painel.meses.length, 6);
  assert.deepEqual(painel.meses.at(-1), { mes: painel.mes, total: '350.00', qtd: 1 }, 'a competência de hoje entra no mês atual');
  assert.deepEqual(painel.ano, { ano: painel.mes.slice(0, 4), total: '350.00', qtd: 1 });
  assert.equal(painel.ambiente, 'producao_restrita');
  assert.equal(painel.limiteAnual.valor, '81000.00', 'MEI: limite anual de receita do pacote de regras de 2026');
  assert.equal(inicio.body.certificadoDoEscritorio, false, 'certificado próprio da empresa');
  assert.ok(new Date(inicio.body.certificadoValidoAte) > new Date(), 'validade do certificado usado na emissão');

  // Clonar: novos identificadores, nada da situação original, revisão obrigatória.
  const c = await u.api('POST', '/api/notas/clonar-ultima');
  const clone = c.body.nota;
  assert.notEqual(clone.id, nota.id);
  assert.equal(clone.situacao, 'rascunho');
  assert.equal(clone.chaveAcesso, null);
  assert.equal(clone.nNfse, null);
  assert.equal(clone.dps, null);
  assert.equal(clone.origemId, nota.id);
  assert.deepEqual(clone.rascunho.revisar, ['competencia', 'valor', 'descricao', 'tributacao']);
  assert.equal(clone.rascunho.clienteId, u.clienteId);

  const semRevisar = await u.api('POST', `/api/notas/${clone.id}/emitir`);
  assert.equal(semRevisar.status, 422, 'exige revisar competência, valor, descrição e tributação');

  const revisado = await u.api('PUT', `/api/notas/${clone.id}`, { rascunho: { ...clone.rascunho, valor: '400,00', revisar: [] }, versao: clone.versao });
  assert.equal(revisado.status, 200, JSON.stringify(revisado.body));
  const e2 = await u.api('POST', `/api/notas/${clone.id}/emitir`);
  assert.equal(e2.body.nota.situacao, 'emitida');
  assert.notEqual(e2.body.nota.dps.id, idOriginal, 'novo número de DPS');
  assert.notEqual(e2.body.nota.chaveAcesso, e.body.nota.chaveAcesso);
});

test('rejeição oficial: explica o motivo e permite corrigir sem reutilizar número', async () => {
  const u = await usuarioPronto('rejeita@exemplo.com');
  const nota = await novoRascunho(u);
  sefin.estado.cenario.push('rejeitar');
  const e = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.body.nota.situacao, 'rejeitada');
  assert.equal(e.body.nota.chaveAcesso, null);
  assert.equal(e.body.nota.erros[0].codigo, 'E0082');
  assert.match(e.body.nota.erros[0].mensagem, /CNPJ/);
  assert.ok(e.body.nota.erros[0].proximoPasso);
  const ultimoId = sefin.estado.recebidas.at(-1).match(/Id="(DPS\d+)"/)[1];

  const e2 = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e2.body.nota.situacao, 'emitida');
  assert.notEqual(e2.body.nota.dps.id, ultimoId);
});

test('resposta perdida após processar: pendente → consulta → emitida (sem reenviar)', async () => {
  const u = await usuarioPronto('timeout1@exemplo.com');
  const nota = await novoRascunho(u);
  sefin.estado.cenario.push('timeout_apos_processar');
  const antes = sefin.estado.recebidas.length;
  const e = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.body.nota.situacao, 'pendente');
  assert.equal(e.body.nota.rotulo, 'Pendente de confirmação');
  assert.equal(e.body.nota.chaveAcesso, null);
  assert.equal((await u.api('POST', `/api/notas/${nota.id}/emitir`)).status, 409, 'não permite emitir de novo');

  const v = await u.api('POST', `/api/notas/${nota.id}/verificar`);
  assert.equal(v.body.nota.situacao, 'emitida');
  assert.match(v.body.nota.chaveAcesso, /^\d{50}$/);
  assert.equal(sefin.estado.recebidas.length, antes + 1, 'um único envio');
  assert.deepEqual(v.body.nota.historicoEnvio.map((h) => h.operacao), ['envio', 'consulta_dps', 'consulta_nfse']);
});

test('sem resposta e não processada: consulta, não encontra e reenvia a MESMA DPS', async () => {
  const u = await usuarioPronto('timeout2@exemplo.com');
  const nota = await novoRascunho(u);
  sefin.estado.cenario.push('timeout_sem_processar');
  const antes = sefin.estado.recebidas.length;
  const e = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.body.nota.situacao, 'pendente');
  const v = await u.api('POST', `/api/notas/${nota.id}/verificar`);
  assert.equal(v.body.nota.situacao, 'emitida');
  const [primeiro, segundo] = sefin.estado.recebidas.slice(antes);
  assert.equal(primeiro, segundo, 'reenvio idêntico (mesmo Id, mesma assinatura)');
  assert.deepEqual(v.body.nota.historicoEnvio.map((h) => h.operacao), ['envio', 'consulta_dps', 'reenvio']);
});

test('erro 500 da Sefin vira pendente; duplicidade (E0014) é resolvida por consulta', async () => {
  const u = await usuarioPronto('erro500@exemplo.com');
  const nota = await novoRascunho(u);
  sefin.estado.cenario.push('erro500');
  const e = await u.api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.body.nota.situacao, 'pendente');
  const v = await u.api('POST', `/api/notas/${nota.id}/verificar`);
  assert.equal(v.body.nota.situacao, 'emitida');
});

test('rascunho criado offline sincroniza com o mesmo id', async () => {
  const u = await usuarioPronto('offline@exemplo.com', { comCertificado: false });
  const id = '6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f';
  const r1 = await u.api('POST', '/api/notas', { id, rascunho: { clienteId: u.clienteId, valor: '10,00' } });
  const r2 = await u.api('POST', '/api/notas', { id, rascunho: { clienteId: u.clienteId, valor: '10,00' } });
  assert.equal(r1.body.nota.id, id);
  assert.equal(r2.body.nota.id, id, 'idempotente');
  assert.equal((await u.api('GET', '/api/notas')).body.notas.length, 1);
});

test('segurança: login, CSRF, isolamento entre contas e dados cifrados em repouso', async () => {
  const anon = sessao();
  assert.equal((await anon('GET', '/api/notas')).status, 401);
  const u = await usuarioPronto('seguro@exemplo.com', { comCertificado: false });
  const r = await app.inject({ method: 'POST', url: '/api/clientes', payload: { documento: '11444777000161', nome: 'X' } });
  assert.equal(r.statusCode, 403, 'sem cabeçalho anti-CSRF');

  const outro = await usuarioPronto('outro@exemplo.com', { comCertificado: false });
  const nota = await novoRascunho(u);
  assert.equal((await outro.api('GET', `/api/notas/${nota.id}`)).status, 404);
  assert.equal((await outro.api('GET', `/api/clientes/${u.clienteId}`)).status, 404);

  const { db } = app.ctx;
  const linhas = JSON.stringify([...await db.all('SELECT * FROM clientes'), ...await db.all('SELECT * FROM prestadores'), ...await db.all('SELECT * FROM notas'), ...await db.all('SELECT * FROM auditoria')]);
  assert.ok(!linhas.includes('52998224725'), 'CPF do cliente não aparece em claro');
  assert.ok(!linhas.includes('Maria da Silva'), 'nome do cliente não aparece em claro');
  assert.ok(!linhas.includes('11222333000181'), 'CNPJ não aparece em claro');
  const certRow = JSON.stringify(await db.all('SELECT * FROM certificados'));
  assert.ok(!certRow.includes(cert.senha + '"'), 'senha do certificado não aparece em claro');

  const tentativas = [];
  for (let i = 0; i < 16; i++) tentativas.push((await anon('POST', '/api/conta/entrar', { email: 'seguro@exemplo.com', senha: 'errada' })).status);
  assert.equal(tentativas.at(-1), 429, 'limite de tentativas de login');
});

test('certificado de outro CNPJ é recusado', async () => {
  const api = sessao();
  await api('POST', '/api/conta/cadastrar', { email: 'outrocnpj@exemplo.com', senha: 'senha-segura-1' });
  await api('PUT', '/api/perfil', { documento: '11.444.777/0001-61', municipioIbge: '3550308', opSimpNac: '2' });
  const c = await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
  assert.equal(c.status, 422);
  assert.match(c.body.problemas.join(), /diferente/);
});

// ---------------- ME/EPP ----------------
const SIMPLES = { regApTribSN: '1', pTotTribSN: '6,00', aliqIssSN: '2,00' };

async function clienteEmpresa(u) {
  const r = await u.api('POST', '/api/clientes', {
    documento: '11.444.777/0001-61', nome: 'Cliente Empresa Ltda',
    endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '100', bairro: 'Sé' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.cliente.id;
}

test('ME/EPP: perfil exige regime de apuração e percentual do Simples', async () => {
  const api = sessao();
  await api('POST', '/api/conta/cadastrar', { email: 'me-perfil@exemplo.com', senha: 'senha-segura-1' });
  const r = await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', municipioIbge: '3550308', opSimpNac: '3' });
  assert.equal(r.status, 422);
  assert.ok(r.body.campos.regApTribSN && r.body.campos.pTotTribSN);
  const r2 = await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', municipioIbge: '3550308', opSimpNac: '3', ...SIMPLES, aliqIssSN: '7' });
  assert.ok(r2.body.campos.aliqIssSN, 'alíquota de retenção fora de 1,8%–5%');
});

test('ME/EPP pelo Simples: emite sem retenção e com ISS retido pelo cliente', async () => {
  const u = await usuarioPronto('me-sn@exemplo.com', { opSimpNac: '3', simples: SIMPLES });
  const perfil = await u.api('GET', '/api/perfil');
  assert.equal(perfil.body.elegibilidade.podeEmitir, true, JSON.stringify(perfil.body.elegibilidade.pendencias));
  assert.ok(perfil.body.elegibilidade.itens.find((i) => i.id === 'convenio').ok);

  const n1 = await novoRascunho(u);
  const v = await u.api('POST', `/api/notas/${n1.id}/validar`);
  assert.equal(v.body.exigencias.aliquota.modo, 'proibida');
  const e1 = await u.api('POST', `/api/notas/${n1.id}/emitir`);
  assert.equal(e1.body.nota.situacao, 'emitida', JSON.stringify(e1.body));
  const xml1 = sefin.estado.recebidas.at(-1);
  assert.match(xml1, /<regApTribSN>1<\/regApTribSN>/);
  assert.match(xml1, /<pTotTribSN>6.00<\/pTotTribSN>/);
  assert.ok(!/<pAliq>/.test(xml1));

  const clienteId = await clienteEmpresa(u);
  const n2 = (await u.api('POST', '/api/notas', { rascunho: { clienteId, servicoId: u.servicoId, issRetido: true } })).body.nota;
  const v2 = await u.api('POST', `/api/notas/${n2.id}/validar`);
  assert.equal(v2.body.exigencias.aliquota.modo, 'obrigatoria');
  const e2 = await u.api('POST', `/api/notas/${n2.id}/emitir`);
  assert.equal(e2.body.nota?.situacao, 'emitida', JSON.stringify(e2.body));
  assert.match(sefin.estado.recebidas.at(-1), /<tpRetISSQN>2<\/tpRetISSQN><pAliq>2.00<\/pAliq>/);

  // Retenção com cliente pessoa física: barrada antes do envio.
  const n3 = (await u.api('POST', '/api/notas', { rascunho: { clienteId: u.clienteId, servicoId: u.servicoId, issRetido: true } })).body.nota;
  const e3 = await u.api('POST', `/api/notas/${n3.id}/emitir`);
  assert.equal(e3.status, 422);
  assert.ok(e3.body.erros.some((x) => x.regra === 'E0667'));
});

test('ME/EPP em município sem convênio: a consulta prévia não bloqueia; a Receita decide e o motivo (E0037) é explicado', async () => {
  const antes = sefin.estado.recebidas.length;
  const u = await usuarioPronto('me-sem-convenio@exemplo.com', { opSimpNac: '3', simples: SIMPLES, municipioIbge: '3304557' });
  const perfil = await u.api('GET', '/api/perfil');
  const conv = perfil.body.elegibilidade.itens.find((i) => i.id === 'convenio');
  assert.equal(conv.ok, true, 'Simples emite pelo padrão nacional em todos os municípios (Res. CGSN 191/2026)');
  assert.equal(conv.aviso, null);
  assert.equal(perfil.body.elegibilidade.podeEmitir, true);
  const consultas = sefin.estado.consultasParametros;
  await u.api('GET', '/api/perfil');
  assert.equal(sefin.estado.consultasParametros, consultas, 'convênio em cache');
  const n = await novoRascunho(u);
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.nota.situacao, 'rejeitada', 'a Receita (simulada) recusa: nenhuma nota é gerada');
  assert.ok(e.body.nota.erros.some((x) => x.codigo === 'E0037'));
  assert.equal(sefin.estado.recebidas.length, antes + 1);
});

test('convênio: rota oficial /parametros_municipais na Sefin; resposta sem mensagem nunca vira "sem convênio"', async () => {
  const { criarClienteSefin: cliente } = await import('../src/fiscal/sefin/cliente.js');
  const mat = { ...cert, chavePem: cert.chavePem, certPem: cert.certPem };
  const c = cliente({ baseUrl: sefin.baseUrl, baseParametros: `${sefin.baseAdn}/nao-existe`, ...mat, ca: sefin.ca, timeoutMs: 1500 });
  const ativo = await c.consultarConvenio('3550308');
  assert.equal(ativo.situacao, 'ativo');
  const semConvenio = await c.consultarConvenio('3304557');
  assert.equal(semConvenio.situacao, 'inexistente', 'resposta explícita da Receita');
  // Todas as rotas respondem 404 sem mensagem (rota errada): fica "desconhecido", e não bloqueia nada.
  const errado = cliente({ baseUrl: `${sefin.baseAdn}/outra-coisa`, baseParametros: `${sefin.baseAdn}/nao-existe`, ...mat, ca: sefin.ca, timeoutMs: 1500 });
  const r = await errado.consultarConvenio('3550308');
  assert.equal(r.situacao, 'desconhecido');
  assert.match(r.motivo, /http_404/);
  c.fechar(); errado.fechar();
});

test('ME/EPP com ISS fora do Simples: alíquota só quando o município de incidência não é conveniado', async () => {
  const u = await usuarioPronto('me-fora@exemplo.com', { opSimpNac: '3', simples: { ...SIMPLES, regApTribSN: '2' } });
  // Serviço com incidência no local da prestação (070901), prestado no Rio (não conveniado no simulador).
  const base = { clienteId: u.clienteId, cTribNac: '070901', descricao: 'Coleta de resíduos', valor: '500,00', localPrestacaoIbge: '3304557' };
  const n = (await u.api('POST', '/api/notas', { rascunho: base })).body.nota;
  const v = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.equal(v.body.exigencias.aliquota.modo, 'obrigatoria');
  assert.equal((await u.api('POST', `/api/notas/${n.id}/emitir`)).status, 422, 'sem alíquota → E0640 antes do envio');
  await u.api('PUT', `/api/notas/${n.id}`, { versao: n.versao, rascunho: { ...n.rascunho, pAliq: '3,00' } });
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
  assert.match(sefin.estado.recebidas.at(-1), /<pAliq>3.00<\/pAliq>/);

  // Mesmo serviço prestado em São Paulo (conveniado): alíquota não vai na nota (E0635).
  const n2 = (await u.api('POST', '/api/notas', { rascunho: { ...base, localPrestacaoIbge: '3550308', pAliq: '3,00' } })).body.nota;
  const e2 = await u.api('POST', `/api/notas/${n2.id}/emitir`);
  assert.equal(e2.body.nota?.situacao, 'emitida', JSON.stringify(e2.body));
  assert.ok(!/<pAliq>/.test(sefin.estado.recebidas.at(-1)));
});

// ---------------- Lucro Presumido / Real (não optante) ----------------
const PRESUMIDO = { apuracao: 'presumido', cstPisCofins: '01', aliqPis: '0,65', aliqCofins: '3,00', pTotTribFed: '13,45', pTotTribMun: '2,00', aliqIss: '5,00' };

test('Lucro Presumido: emite com PIS/COFINS, retenções federais e grupo IBS/CBS', async () => {
  const u = await usuarioPronto('presumido@exemplo.com', { opSimpNac: '1', simples: PRESUMIDO });
  const perfil = await u.api('GET', '/api/perfil');
  assert.equal(perfil.body.elegibilidade.podeEmitir, true, JSON.stringify(perfil.body.elegibilidade.pendencias));
  const clienteId = await clienteEmpresa(u);
  // Serviço 17.01 (consultoria): 23 NBS possíveis → o usuário precisa escolher (E0322).
  const base = { clienteId, cTribNac: '170101', descricao: 'Consultoria em gestão', valor: '10.000,00', issRetido: true,
    retencoesFederais: { pis: true, cofins: true, csll: true, valorContribuicoes: '465,00', irrf: '150,00' } };
  const n = (await u.api('POST', '/api/notas', { rascunho: base })).body.nota;
  const v = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.ok(v.body.erros.some((x) => x.regra === 'E0322'), 'NBS obrigatória');
  assert.equal(v.body.exigencias.ibscbs.opcoes.length, 23);
  assert.equal((await u.api('POST', `/api/notas/${n.id}/emitir`)).status, 422);

  await u.api('PUT', `/api/notas/${n.id}`, { versao: n.versao, rascunho: { ...n.rascunho, cNBS: '110014000' } });
  const v2 = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.deepEqual(v2.body.erros, []);
  assert.equal(v2.body.exigencias.aliquota.modo, 'proibida', 'São Paulo conveniado: E0617');
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
  const xml = sefin.estado.recebidas.at(-1);
  assert.match(xml, /<opSimpNac>1<\/opSimpNac><regEspTrib>0<\/regEspTrib>/);
  assert.match(xml, /<tpRetISSQN>2<\/tpRetISSQN><\/tribMun>/, 'ISS retido, sem alíquota (convênio ativo)');
  assert.match(xml, /<piscofins><CST>01<\/CST><vBCPisCofins>10000.00<\/vBCPisCofins><pAliqPis>0.65<\/pAliqPis><pAliqCofins>3.00<\/pAliqCofins><vPis>65.00<\/vPis><vCofins>300.00<\/vCofins><tpRetPisCofins>3<\/tpRetPisCofins><\/piscofins>/);
  assert.match(xml, /<vRetIRRF>150.00<\/vRetIRRF><vRetCSLL>465.00<\/vRetCSLL>/, 'NT 007: PIS+COFINS+CSLL retidos somados em vRetCSLL');
  assert.match(xml, /<pTotTrib><pTotTribFed>13.45<\/pTotTribFed><pTotTribEst>0.00<\/pTotTribEst><pTotTribMun>2.00<\/pTotTribMun><\/pTotTrib>/);
  assert.match(xml, /<cNBS>110014000<\/cNBS>/);

  // DANFSe do Lucro Presumido: tributação federal, IBS/CBS e totais.
  const nfse = await u.api('GET', `/api/notas/${n.id}/xml`);
  const c = montarConteudo(lerXmlNfse(nfse.body));
  assert.equal(c.dados.cStat, 'NFS-e Gerada');
  assert.equal(c.dados.finNFSe, 'NFS-e regular');
  assert.equal(c.prestador.simples, 'Não Optante');
  assert.match(c.tomador.doc, /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/);
  assert.equal(c.destinatarioAviso, 'O DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO', 'indDest = 0');
  assert.equal(c.servico.codigo, '17.01.01');
  assert.equal(c.servico.nbs, '1.1001.40.00');
  assert.equal(c.issqn.retencao, 'Retido pelo Tomador');
  assert.equal(c.federal.irrf, 'R$ 150,00');
  assert.equal(c.federal.contribuicoes, 'R$ 465,00', 'tpRetPisCofins 3: vRetCSLL');
  assert.equal(c.federal.pis, 'R$ 65,00');
  assert.equal(c.federal.descricao, 'PIS/COFINS/CSLL Retidos');
  assert.equal(c.ibscbs.cst, '000 / 000001');
  assert.match(c.ibscbs.operacao, /^100301 \/ 3550308 \/ São Paulo \/ SP$/);
  assert.equal(c.totais.vServ, 'R$ 10.000,00');
  assert.match(c.informacoes.totais, /Lei nº 12\.741\/2012: Federais: 13,45% ; Estaduais: 0,00% ; Municipais: 2,00%$/);
  const pdf = await u.api('GET', `/api/notas/${n.id}/danfse?baixar=1`);
  assert.match(pdf.headers['content-disposition'], /^attachment;/);
  assert.equal(paginasPdf(pdf.rawPayload), 1);
  salvarPdf('presumido', pdf.rawPayload);
  assert.match(xml, /<IBSCBS><finNFSe>0<\/finNFSe><indFinal>0<\/indFinal><cIndOp>100301<\/cIndOp><indDest>0<\/indDest><valores><trib><gIBSCBS><CST>000<\/CST><cClassTrib>000001<\/cClassTrib><\/gIBSCBS><\/trib><\/valores><\/IBSCBS>/);
});

test('Lucro Real em município de incidência não conveniado: alíquota obrigatória (E0619) vinda do perfil', async () => {
  const u = await usuarioPronto('real@exemplo.com', { opSimpNac: '1', simples: { ...PRESUMIDO, apuracao: 'real', aliqPis: '1,65', aliqCofins: '7,60', aliqIss: '3,00' } });
  // 07.09.01 (coleta de resíduos) tem incidência no local da prestação: Rio (não conveniado no simulador).
  const n = (await u.api('POST', '/api/notas', { rascunho: { clienteId: u.clienteId, cTribNac: '070901', cNBS: '124033200', cIndOp: '050101', descricao: 'Coleta', valor: '1.000,00', localPrestacaoIbge: '3304557' } })).body.nota;
  const v = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.equal(v.body.exigencias.aliquota.modo, 'obrigatoria');
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
  const xml = sefin.estado.recebidas.at(-1);
  assert.match(xml, /<pAliq>3.00<\/pAliq>/);
  assert.match(xml, /<vPis>16.50<\/vPis><vCofins>76.00<\/vCofins><tpRetPisCofins>0<\/tpRetPisCofins>/);
  assert.ok(!/<vRetCSLL>/.test(xml), 'sem retenção → sem vRetCSLL (E0720)');
  assert.match(xml, /<indFinal>1<\/indFinal>/, 'cliente pessoa física: uso ou consumo pessoal');
});

test('Lucro Presumido: retenções federais só com cliente CNPJ e valores coerentes (E0724, E0720)', async () => {
  const u = await usuarioPronto('presumido-ret@exemplo.com', { opSimpNac: '1', simples: PRESUMIDO });
  const base = { clienteId: u.clienteId, cTribNac: '010101', cNBS: '115021000', descricao: 'Sistema', valor: '1.000,00' };
  const casos = [
    [{ retencoesFederais: { irrf: '15,00' } }, 'Regra'],
    [{ retencoesFederais: { pis: true } }, 'E0724'],
  ];
  for (const [extra, regra] of casos) {
    const n = (await u.api('POST', '/api/notas', { rascunho: { ...base, ...extra } })).body.nota;
    const v = await u.api('POST', `/api/notas/${n.id}/validar`);
    assert.ok(v.body.erros.some((x) => x.regra === regra), `${regra}: ${JSON.stringify(v.body.erros)}`);
  }
});

test('API exige versão no PUT e revisão aprovada no emitir; cliente corrigido depois da revisão pede revisão nova', async () => {
  const u = await usuarioPronto('revisao-cas@exemplo.com');
  const n = await novoRascunho(u);
  assert.equal((await u.api('PUT', `/api/notas/${n.id}`, { rascunho: { ...n.rascunho, valor: '999,00' } })).status, 409);
  assert.equal((await u.api('POST', `/api/notas/${n.id}/emitir`, {})).status, 409);
  const revisao = await u.api('POST', `/api/notas/${n.id}/validar`, { versao: n.versao });
  await u.api('PUT', `/api/clientes/${u.clienteId}`, { documento: '529.982.247-25', nome: 'Nome atualizado depois da revisão' });
  // Nem o dado antigo (o cadastro foi corrigido) nem um dado não revisado: nada vai à Receita antes de revisar de novo.
  const enviadas = sefin.estado.recebidas.length;
  const velha = await u.api('POST', `/api/notas/${n.id}/emitir`, { versao: revisao.body.versao, revisao: revisao.body.revisao });
  assert.equal(velha.status, 409, JSON.stringify(velha.body));
  assert.equal(sefin.estado.recebidas.length, enviadas);
  const atual = (await u.api('GET', `/api/notas/${n.id}`)).body.nota;
  const nova = await u.api('POST', `/api/notas/${n.id}/validar`, { versao: atual.versao });
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`, { versao: nova.body.versao, revisao: nova.body.revisao });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.nota.rascunho.tomador.nome, 'Nome atualizado depois da revisão');
  assert.match(sefin.estado.recebidas.at(-1), /<xNome>Nome atualizado depois da revisão<\/xNome>/);
});

// ---------------- Construção civil: dados da obra (Anexo I, E0370/E0380) ----------------
const { lerNfseImportada } = await import('../src/fiscal/assistida.js');
const { criarConsultaCep } = await import('../src/cadastro/consulta-cep.js');

test('obra: serviço de construção exige os dados da obra; endereço, CIB ou CNO vão no grupo serv/obra da DPS e voltam na importação e no clone', async () => {
  const u = await usuarioPronto('construtora@exemplo.com', { opSimpNac: '3', simples: SIMPLES });
  const clienteId = await clienteEmpresa(u);
  const base = { clienteId, cTribNac: '070202', descricao: 'Medição nº 3 da obra do galpão', valor: '66.525,71', localPrestacaoIbge: '3550308',
    competencia: new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10) };

  // Sem os dados da obra: barrado antes do envio, com a regra oficial.
  const n = (await u.api('POST', '/api/notas', { rascunho: base })).body.nota;
  const v1 = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.ok(v1.body.erros.some((e) => e.campo === 'obra' && e.regra === 'E0370'), JSON.stringify(v1.body.erros));
  assert.ok(!v1.body.erros.some((e) => /ainda não disponíveis/.test(e.mensagem)), 'o serviço de obra não é mais bloqueado');

  // Endereço incompleto: diz o que falta.
  let atual = (await u.api('PUT', `/api/notas/${n.id}`, { versao: n.versao, rascunho: { ...base, obra: { tipo: 'endereco', endereco: { cep: '01001-000', logradouro: 'Praça da Sé' } } } })).body.nota;
  const v2 = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.ok(v2.body.erros.some((e) => e.campo === 'obra' && /informe número e bairro/.test(e.mensagem)), JSON.stringify(v2.body.erros));

  // CEP de outro município que não o local da prestação: E0380, explicado.
  atual = (await u.api('PUT', `/api/notas/${n.id}`, { versao: atual.versao, rascunho: { ...base, obra: { tipo: 'endereco', endereco: { cep: '77001000', municipioIbge: '1721000', logradouro: 'Quadra 104 Norte', numero: '10', bairro: 'Plano Diretor Norte' } } } })).body.nota;
  const v3 = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.ok(v3.body.erros.some((e) => e.regra === 'E0380' && /Palmas - TO/.test(e.mensagem)), JSON.stringify(v3.body.erros));

  // Endereço completo, no município do local da prestação: emite, com o grupo da obra no lugar certo da DPS.
  const obra = { tipo: 'endereco', inscImobFisc: '012.345.678-9', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '100', complemento: 'Bloco B', bairro: 'Sé' } };
  atual = (await u.api('PUT', `/api/notas/${n.id}`, { versao: atual.versao, rascunho: { ...base, obra } })).body.nota;
  assert.deepEqual(atual.rascunho.obra, { ...obra, cib: null, cno: null });
  const v4 = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.deepEqual(v4.body.erros, [], JSON.stringify(v4.body.erros));
  // Roteiro do Emissor Nacional: os mesmos dados, para preencher "Informações do imóvel".
  const roteiro = JSON.stringify((await u.api('GET', `/api/notas/${n.id}/assistida`)).body.roteiro);
  for (const t of ['Endereço no Brasil', 'CEP da obra', '01001-000', 'Logradouro da obra', 'Praça da Sé', 'Bloco B', 'Inscrição imobiliária fiscal', '012.345.678-9']) assert.ok(roteiro.includes(t), t);
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
  const xml = sefin.estado.recebidas.at(-1);
  assert.match(xml, /<\/cServ><obra><inscImobFisc>012\.345\.678-9<\/inscImobFisc><end><CEP>01001000<\/CEP><xLgr>Praça da Sé<\/xLgr><nro>100<\/nro><xCpl>Bloco B<\/xCpl><xBairro>Sé<\/xBairro><\/end><\/obra><\/serv>/);

  // A NFS-e oficial traz a obra de volta (importação de nota emitida fora do app) e o clone a mantém (medição seguinte).
  const oficial = await lerNfseImportada(await app.ctx.repo.xmlNfse(n.id), { exigirAssinatura: false });
  assert.deepEqual(oficial.rascunho.obra, { tipo: 'endereco', inscImobFisc: '012.345.678-9', cib: null, cno: null,
    endereco: { cep: '01001000', municipioIbge: '', logradouro: 'Praça da Sé', numero: '100', complemento: 'Bloco B', bairro: 'Sé' } });
  const clone = (await u.api('POST', `/api/notas/${n.id}/clonar`)).body.nota;
  assert.deepEqual(clone.rascunho.obra, atual.rascunho.obra);

  // CIB e CNO: conferidos e no elemento certo; códigos com tamanho errado são barrados.
  for (const [o, esperado, ruim] of [
    [{ tipo: 'cib', cib: 'ab12-cd34' }, /<obra><cCIB>AB12CD34<\/cCIB><\/obra>/, { tipo: 'cib', cib: '123' }],
    [{ tipo: 'cno', cno: '51.234.56789/01' }, /<obra><cObra>512345678901<\/cObra><\/obra>/, { tipo: 'cno', cno: '1234' }],
  ]) {
    const ra = (await u.api('POST', '/api/notas', { rascunho: { ...base, obra: ruim } })).body.nota;
    assert.ok((await u.api('POST', `/api/notas/${ra.id}/validar`)).body.erros.some((x) => x.campo === 'obra'), JSON.stringify(ruim));
    const rb = (await u.api('POST', '/api/notas', { rascunho: { ...base, obra: o } })).body.nota;
    const eb = await u.api('POST', `/api/notas/${rb.id}/emitir`);
    assert.equal(eb.body.nota?.situacao, 'emitida', JSON.stringify(eb.body));
    assert.match(sefin.estado.recebidas.at(-1), esperado);
  }

  // Serviço que não é de obra: dados de obra que sobraram no rascunho não vão para a DPS (E0372).
  const outro = (await u.api('POST', '/api/notas', { rascunho: { clienteId, servicoId: u.servicoId, obra } })).body.nota;
  assert.equal((await u.api('POST', `/api/notas/${outro.id}/emitir`)).body.nota?.situacao, 'emitida');
  assert.ok(!/<obra>/.test(sefin.estado.recebidas.at(-1)));
});

test('IBS/CBS de serviço sobre imóvel (Presumido): grupo "imovel" com endereço ou CIB; na obra (07.02.02) o imóvel fica só em serv/obra', async () => {
  const u = await usuarioPronto('imoveis@exemplo.com', { opSimpNac: '1', simples: PRESUMIDO });
  const clienteId = await clienteEmpresa(u);
  const competencia = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  // Limpeza de imóveis (07.10.02, NBS 1.1803.10.00): cIndOp 020201 (serviço sobre imóvel) → o IBS/CBS exige o imóvel (E0932).
  const base = { clienteId, cTribNac: '071002', cNBS: '118031000', descricao: 'Limpeza pós-obra do escritório', valor: '3.200,00', localPrestacaoIbge: '3550308', competencia };
  const n = (await u.api('POST', '/api/notas', { rascunho: base })).body.nota;
  const v1 = await u.api('POST', `/api/notas/${n.id}/validar`);
  assert.ok(v1.body.erros.some((e) => e.campo === 'imovel' && e.regra === 'E0932'), JSON.stringify(v1.body.erros));
  assert.ok(!v1.body.erros.some((e) => /Emissor Nacional/.test(e.mensagem)), 'não manda mais para o Emissor Nacional');
  assert.equal(v1.body.exigencias.ibscbs.opcoes[0].cIndOp[0].exigeImovel, true);

  // CNO não identifica imóvel no IBS/CBS.
  let atual = (await u.api('PUT', `/api/notas/${n.id}`, { versao: n.versao, rascunho: { ...base, obra: { tipo: 'cno', cno: '512345678901' } } })).body.nota;
  assert.ok((await u.api('POST', `/api/notas/${n.id}/validar`)).body.erros.some((e) => e.campo === 'imovel' && /CNO/.test(e.mensagem)));

  // Endereço completo: emite; o grupo vai depois de indDest, no lugar do leiaute (o XSD é conferido antes do envio).
  const imovel = { tipo: 'endereco', inscImobFisc: '001.002.0003-4', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '200', complemento: 'Sala 4', bairro: 'Sé' } };
  atual = (await u.api('PUT', `/api/notas/${n.id}`, { versao: atual.versao, rascunho: { ...base, obra: imovel } })).body.nota;
  assert.deepEqual((await u.api('POST', `/api/notas/${n.id}/validar`)).body.erros, []);
  const roteiro = JSON.stringify((await u.api('GET', `/api/notas/${n.id}/assistida`)).body.roteiro);
  for (const t of ['IBS/CBS — imóvel — CEP do imóvel', '01001-000', 'IBS/CBS — imóvel — Logradouro do imóvel', 'Sala 4', 'IBS/CBS — imóvel — Inscrição imobiliária fiscal']) assert.ok(roteiro.includes(t), t);
  const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
  let xml = sefin.estado.recebidas.at(-1);
  assert.match(xml, /<cIndOp>020201<\/cIndOp><indDest>0<\/indDest><imovel><inscImobFisc>001\.002\.0003-4<\/inscImobFisc><end><CEP>01001000<\/CEP><xLgr>Praça da Sé<\/xLgr><nro>200<\/nro><xCpl>Sala 4<\/xCpl><xBairro>Sé<\/xBairro><\/end><\/imovel><valores>/);
  assert.ok(!/<obra>/.test(xml), 'não é obra: nada em serv/obra (E0372)');
  // A NFS-e oficial devolve o imóvel ao rascunho (importação e clone).
  const oficial = await lerNfseImportada(await app.ctx.repo.xmlNfse(n.id), { exigirAssinatura: false });
  assert.equal(oficial.rascunho.obra.endereco.logradouro, 'Praça da Sé');
  assert.deepEqual((await u.api('POST', `/api/notas/${n.id}/clonar`)).body.nota.rascunho.obra, atual.rascunho.obra);

  // CIB: vai em imovel/cCIB.
  const rc = (await u.api('POST', '/api/notas', { rascunho: { ...base, obra: { tipo: 'cib', cib: 'ab12cd34' } } })).body.nota;
  assert.equal((await u.api('POST', `/api/notas/${rc.id}/emitir`)).body.nota?.situacao, 'emitida');
  assert.match(sefin.estado.recebidas.at(-1), /<indDest>0<\/indDest><imovel><cCIB>AB12CD34<\/cCIB><\/imovel><valores>/);

  // Construção civil no Presumido (07.02.02): classificação 200046 "Operações com bens imóveis"; o imóvel vai só nos
  // dados da obra — o grupo "imovel" do IBS/CBS é proibido nesses subitens (E0931).
  const obraBase = { clienteId, cTribNac: '070202', cNBS: '101011100', descricao: 'Medição nº 1 da obra', valor: '50.000,00', localPrestacaoIbge: '3550308', competencia, obra: imovel };
  const ro = (await u.api('POST', '/api/notas', { rascunho: obraBase })).body.nota;
  assert.ok((await u.api('POST', `/api/notas/${ro.id}/validar`)).body.erros.some((x) => x.campo === 'ibscbs.cClassTrib'), 'duas classificações: precisa escolher');
  const ro2 = (await u.api('PUT', `/api/notas/${ro.id}`, { versao: ro.versao, rascunho: { ...obraBase, cClassTrib: '200046' } })).body.nota;
  const eo = await u.api('POST', `/api/notas/${ro2.id}/emitir`);
  assert.equal(eo.body.nota?.situacao, 'emitida', JSON.stringify(eo.body));
  xml = sefin.estado.recebidas.at(-1);
  assert.match(xml, /<\/cServ><obra><inscImobFisc>001\.002\.0003-4<\/inscImobFisc><end><CEP>01001000<\/CEP>/);
  assert.match(xml, /<cIndOp>020201<\/cIndOp><indDest>0<\/indDest><valores><trib><gIBSCBS><CST>200<\/CST><cClassTrib>200046<\/cClassTrib><\/gIBSCBS>/);
  assert.ok(!/<imovel>/.test(xml));
});

test('CEP: endereço e município (código IBGE) pelo ViaCEP; BrasilAPI se falhar; não encontrado e fora do ar explicados', async () => {
  const chamadas = [];
  const resposta = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
  const via = { logradouro: 'Avenida Bernardo Sayão', bairro: 'Centro', localidade: 'Miranorte', uf: 'TO', ibge: '1713304' };
  const consultar = criarConsultaCep({ buscar: async (url) => {
    chamadas.push(url);
    if (url.includes('viacep') && url.includes('77660000')) return resposta(200, via);
    if (url.includes('viacep') && url.includes('01001000')) throw new Error('fora do ar');
    if (url.includes('brasilapi') && url.includes('01001000')) return resposta(200, { cep: '01001000', state: 'SP', city: 'São Paulo', neighborhood: 'Sé', street: 'Praça da Sé' });
    if (url.includes('viacep')) return resposta(200, { erro: true });
    return resposta(404, { message: 'CEP não encontrado' });
  } });
  assert.deepEqual(await consultar('77660-000'), { cep: '77660000', logradouro: 'Avenida Bernardo Sayão', bairro: 'Centro', municipio: 'Miranorte', uf: 'TO', municipioIbge: '1713304' });
  assert.deepEqual(await consultar('01001000'), { cep: '01001000', logradouro: 'Praça da Sé', bairro: 'Sé', municipio: 'São Paulo', uf: 'SP', municipioIbge: '3550308' }, 'IBGE pelo nome do município');
  const antes = chamadas.length;
  await consultar('77660000');
  assert.equal(chamadas.length, antes, 'resultado guardado em memória');
  await assert.rejects(consultar('99999999'), (e) => e.status === 404 && /CEP não encontrado/.test(e.message));
  await assert.rejects(consultar('123'), (e) => e.status === 422);
  const foraDoAr = criarConsultaCep({ buscar: async () => { throw new Error('sem rede'); } });
  await assert.rejects(foraDoAr('77660000'), (e) => e.status === 503 && /preencha o endereço à mão/i.test(e.message));
});

test('ME/EPP do Simples: retenções federais (INSS da construção, IRRF, PIS/COFINS/CSLL) vão no tribFed; só com cliente CNPJ', async () => {
  const u = await usuarioPronto('construtora-ret@exemplo.com', { opSimpNac: '3', simples: SIMPLES });
  const clienteId = await clienteEmpresa(u);
  const hojeBr = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const obra = { tipo: 'endereco', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '100', bairro: 'Sé' } };
  const base = { clienteId, cTribNac: '070202', descricao: 'Medição nº 4', valor: '66525.71', competencia: hojeBr, localPrestacaoIbge: '3550308', obra };

  // Só INSS (11% sobre a mão de obra): tribFed sem o grupo de PIS/COFINS.
  const n1 = (await u.api('POST', '/api/notas', { rascunho: { ...base, retencoesFederais: { cp: '7317,83' } } })).body.nota;
  const v1 = await u.api('POST', `/api/notas/${n1.id}/validar`);
  assert.deepEqual(v1.body.erros, [], JSON.stringify(v1.body.erros));
  assert.equal(v1.body.exigencias.retencoesFederais, 7317.83);
  const e1 = await u.api('POST', `/api/notas/${n1.id}/emitir`);
  assert.equal(e1.body.nota?.situacao, 'emitida', JSON.stringify(e1.body));
  assert.match(sefin.estado.recebidas.at(-1), /<\/tribMun><tribFed><vRetCP>7317\.83<\/vRetCP><\/tribFed><totTrib><pTotTribSN>6\.00<\/pTotTribSN><\/totTrib>/);
  // Roteiro do Emissor Nacional mostra a retenção também para o Simples.
  const n1b = (await u.api('POST', '/api/notas', { rascunho: { ...base, retencoesFederais: { cp: '7317,83' } } })).body.nota;
  assert.ok(JSON.stringify((await u.api('GET', `/api/notas/${n1b.id}/assistida`)).body.roteiro).includes('Contribuição previdenciária retida'));

  // Todas: INSS, IRRF e PIS+COFINS+CSLL (somados, tipo 3) com CST 00 (o Simples não apura PIS/COFINS na nota).
  const todas = { cp: '7317.83', irrf: '997.89', pis: true, cofins: true, csll: true, valorContribuicoes: '3093.45' };
  const n2 = (await u.api('POST', '/api/notas', { rascunho: { ...base, retencoesFederais: todas } })).body.nota;
  const e2 = await u.api('POST', `/api/notas/${n2.id}/emitir`);
  assert.equal(e2.body.nota?.situacao, 'emitida', JSON.stringify(e2.body));
  assert.match(sefin.estado.recebidas.at(-1), /<tribFed><piscofins><CST>00<\/CST><tpRetPisCofins>3<\/tpRetPisCofins><\/piscofins><vRetCP>7317\.83<\/vRetCP><vRetIRRF>997\.89<\/vRetIRRF><vRetCSLL>3093\.45<\/vRetCSLL><\/tribFed>/);

  // Regras: cliente pessoa física não retém; contribuições marcadas sem valor; valor maior que o serviço.
  for (const [ret, cliente, regra] of [
    [{ cp: '100' }, { clienteId: u.clienteId }, 'Regra'],
    [{ pis: true }, {}, 'E0724'],
    [{ valorContribuicoes: '10' }, {}, 'E0720'],
    [{ irrf: '70000' }, {}, 'E0700'],
  ]) {
    const n = (await u.api('POST', '/api/notas', { rascunho: { ...base, ...cliente, retencoesFederais: ret } })).body.nota;
    const v = await u.api('POST', `/api/notas/${n.id}/validar`);
    assert.ok(v.body.erros.some((e) => e.campo === 'retencoes' && e.regra === regra), `${JSON.stringify(ret)} → ${JSON.stringify(v.body.erros)}`);
  }
});

test('cancelar: pedido de evento assinado e no leiaute; recusa explicada; resposta perdida é conferida antes; nada cancelado duas vezes', async () => {
  const u = await usuarioPronto('cancela@exemplo.com');
  const emitir = async () => {
    const n = await novoRascunho(u);
    const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
    assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
    return e.body.nota;
  };
  const n = await emitir();
  // Confirmação e motivo obrigatórios.
  assert.equal((await u.api('POST', `/api/notas/${n.id}/cancelar`, { cMotivo: '1', xMotivo: 'Valor do serviço informado errado' })).status, 422);
  const semMotivo = await u.api('POST', `/api/notas/${n.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '7', xMotivo: 'curto' });
  assert.equal(semMotivo.status, 422);
  assert.deepEqual(Object.keys(semMotivo.body.campos).sort(), ['cMotivo', 'xMotivo']);

  const c = await u.api('POST', `/api/notas/${n.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '1', xMotivo: 'Valor do serviço informado errado' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.nota.situacao, 'cancelada');
  assert.equal(c.body.nota.cancelamento.motivo, 'Erro na emissão');
  assert.match(c.body.nota.aviso, /cancelada pelo app \(Erro na emissão\)/);
  const pedido = sefin.estado.eventosRecebidos.at(-1);
  assert.match(pedido, new RegExp(`^<\\?xml version="1.0" encoding="UTF-8"\\?><pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infPedReg Id="PRE${n.chaveAcesso}101101"><tpAmb>2</tpAmb>`));
  assert.match(pedido, new RegExp(`<CNPJAutor>11222333000181</CNPJAutor><chNFSe>${n.chaveAcesso}</chNFSe><e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo><xMotivo>Valor do serviço informado errado</xMotivo></e101101></infPedReg><Signature`));
  // A nota cancelada continua no histórico, com o DANFSe marcado, e não pode ser cancelada de novo.
  assert.equal((await u.api('GET', `/api/notas/${n.id}/danfse`)).status, 200);
  assert.equal((await u.api('POST', `/api/notas/${n.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '1', xMotivo: 'Valor do serviço informado errado' })).status, 409);

  // Recusa da Receita: a nota continua emitida e o motivo aparece.
  const n2 = await emitir();
  sefin.estado.cenarioEvento.push('recusar');
  const recusa = await u.api('POST', `/api/notas/${n2.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '2', xMotivo: 'Serviço não foi prestado ao cliente' });
  assert.equal(recusa.status, 422);
  assert.ok(recusa.body.erros.some((e) => e.codigo === 'E0827'), JSON.stringify(recusa.body));
  assert.equal((await u.api('GET', `/api/notas/${n2.id}`)).body.nota.situacao, 'emitida');

  // Resposta perdida depois de registrar: o app consulta o evento e conclui sem pedir de novo.
  sefin.estado.cenarioEvento.push('timeout_apos_registrar');
  const antes = sefin.estado.eventosRecebidos.length;
  const perdida = await u.api('POST', `/api/notas/${n2.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '2', xMotivo: 'Serviço não foi prestado ao cliente' });
  assert.equal(perdida.status, 200, JSON.stringify(perdida.body));
  assert.equal(perdida.body.nota.situacao, 'cancelada');
  assert.equal(sefin.estado.eventosRecebidos.length, antes + 1, 'um pedido só');
});

test('substituir: rascunho igual ligado à original; a substituta leva o grupo subst na DPS e a original vira "Substituída"', async () => {
  const u = await usuarioPronto('substitui@exemplo.com');
  const n0 = await novoRascunho(u, { valor: '350.00', descricao: 'Criação de site — etapa 1' });
  const orig = (await u.api('POST', `/api/notas/${n0.id}/emitir`)).body.nota;
  assert.equal(orig.situacao, 'emitida');

  const sem = await u.api('POST', `/api/notas/${orig.id}/substituir`, { cMotivo: '99', xMotivo: '' });
  assert.equal(sem.status, 422, 'motivo "Outros" exige a descrição');
  const s1 = await u.api('POST', `/api/notas/${orig.id}/substituir`, { cMotivo: '99', xMotivo: 'Valor corrigido conforme medição aprovada' });
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  const rasc = s1.body.nota;
  assert.equal(rasc.situacao, 'rascunho');
  assert.deepEqual(rasc.substitui, { notaId: orig.id, nNfse: orig.nNfse, motivo: 'Outros' });
  assert.equal(rasc.rascunho.descricao, 'Criação de site — etapa 1');
  assert.equal(rasc.rascunho.competencia, orig.competencia);
  // Pedir de novo reaproveita o mesmo rascunho.
  const s2 = await u.api('POST', `/api/notas/${orig.id}/substituir`, { cMotivo: '99', xMotivo: 'Valor corrigido conforme medição aprovada' });
  assert.equal(s2.body.nota.id, rasc.id);
  assert.equal(s2.body.reaproveitado, true);

  // Corrige o valor e emite: a DPS leva a chave da original; a original fica "Substituída".
  const atual = (await u.api('PUT', `/api/notas/${rasc.id}`, { versao: s2.body.nota.versao, rascunho: { ...s2.body.nota.rascunho, valor: '380.00' } })).body.nota;
  const e = await u.api('POST', `/api/notas/${atual.id}/emitir`);
  assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
  assert.match(sefin.estado.recebidas.at(-1), new RegExp(`</cLocEmi><subst><chSubstda>${orig.chaveAcesso}</chSubstda><cMotivo>99</cMotivo><xMotivo>Valor corrigido conforme medição aprovada</xMotivo></subst><prest>`));
  const original = (await u.api('GET', `/api/notas/${orig.id}`)).body.nota;
  assert.equal(original.situacao, 'cancelada');
  assert.equal(original.rotulo, 'Substituída');
  assert.match(original.aviso, new RegExp(`substituída pela NFS-e nº ${e.body.nota.nNfse}`));
  assert.equal(original.cancelamento.substituta.id, atual.id);
  assert.equal(e.body.nota.substitui.nNfse, orig.nNfse);

  // Nota já substituída não pode ser substituída nem cancelada de novo.
  assert.equal((await u.api('POST', `/api/notas/${orig.id}/substituir`, { cMotivo: '99', xMotivo: 'Valor corrigido conforme medição aprovada' })).status, 409);
  assert.equal((await u.api('POST', `/api/notas/${orig.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: '1', xMotivo: 'Valor do serviço informado errado' })).status, 409);
  // Chave de outra empresa no grupo de substituição: barrada antes do envio.
  const forjada = await novoRascunho(u, { substituicao: { chave: '1'.repeat(50), cMotivo: '99', xMotivo: 'Tentativa de substituir nota alheia' } });
  const f = await u.api('POST', `/api/notas/${forjada.id}/emitir`);
  assert.equal(f.status, 422);
  assert.match(f.body.erro, /não foi encontrada nesta empresa/);
});

test('NT 009: se a Receita trocar o leiaute, a recusa de esquema (E1235) faz a MESMA DPS ir no formato novo; depois o app já envia nele', async () => {
  const { esquecerLeiautesAceitos } = await import('../src/fiscal/emissao.js');
  const u = await usuarioPronto('nt009@exemplo.com', { opSimpNac: '1', simples: PRESUMIDO });
  const clienteId = await clienteEmpresa(u);
  const competencia = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const imovel = { tipo: 'endereco', inscImobFisc: '77', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '300', bairro: 'Sé' } };
  const base = { clienteId, cTribNac: '071002', cNBS: '118031000', descricao: 'Limpeza do edifício', valor: '1.500,00', localPrestacaoIbge: '3550308', competencia, obra: imovel };
  sefin.estado.leiaute = 'nt009';
  try {
    const n = (await u.api('POST', '/api/notas', { rascunho: base })).body.nota;
    const antes = sefin.estado.recebidas.length;
    const e = await u.api('POST', `/api/notas/${n.id}/emitir`);
    assert.equal(e.body.nota?.situacao, 'emitida', JSON.stringify(e.body));
    const [primeira, segunda] = sefin.estado.recebidas.slice(antes);
    assert.equal(sefin.estado.recebidas.length - antes, 2, 'uma recusa de esquema e um envio no outro leiaute');
    assert.ok(!/<finNFSe>0<\/finNFSe><cLocEmi>/.test(primeira) && /<IBSCBS><finNFSe>/.test(primeira), 'primeira no leiaute da NT 004');
    assert.match(segunda, /<tpEmit>1<\/tpEmit><finNFSe>0<\/finNFSe><cLocEmi>/);
    assert.match(segunda, /<imovel><cMun>3550308<\/cMun><gUnidImob><inscImobFisc>77<\/inscImobFisc>/);
    assert.equal(primeira.match(/Id="(DPS\d+)"/)[1], segunda.match(/Id="(DPS\d+)"/)[1], 'mesma DPS (mesmo número)');
    assert.equal(primeira.match(/<dhEmi>([^<]+)</)[1], segunda.match(/<dhEmi>([^<]+)</)[1]);
    // O XML guardado é o que a Receita aceitou (vale para conferências e reenvios).
    assert.equal(await app.ctx.repo.xmlDps(n.id), segunda);

    // DANFSe e importação leem a NFS-e no leiaute novo.
    const c = montarConteudo(lerXmlNfse((await u.api('GET', `/api/notas/${n.id}/xml`)).body));
    assert.equal(c.ibscbs.cst, '000 / 000001');
    assert.equal(c.dados.finNFSe, 'NFS-e regular');
    assert.match(c.informacoes.texto, /Insc\. Imob\.: 77/);
    // Chamadas registradas: a recusa de esquema e o envio no leiaute novo.
    assert.deepEqual((await app.ctx.repo.chamadas(n.id)).filter((x) => /envio/.test(x.operacao)).map((x) => [x.operacao, x.resultado, x.codigos]),
      [['envio', 'rejeitada', 'E1235'], ['envio_outro_leiaute', 'emitida', null]]);
    const oficial = await lerNfseImportada(await app.ctx.repo.xmlNfse(n.id), { exigirAssinatura: false });
    assert.equal(oficial.rascunho.obra.endereco.logradouro, 'Praça da Sé');
    assert.equal(oficial.rascunho.obra.endereco.municipioIbge, '3550308');

    // A próxima nota já sai no leiaute aceito: um envio só.
    const n2 = (await u.api('POST', '/api/notas', { rascunho: { ...base, valor: '900,00' } })).body.nota;
    const antes2 = sefin.estado.recebidas.length;
    assert.equal((await u.api('POST', `/api/notas/${n2.id}/emitir`)).body.nota?.situacao, 'emitida');
    assert.equal(sefin.estado.recebidas.length - antes2, 1);
    assert.match(sefin.estado.recebidas.at(-1), /<finNFSe>0<\/finNFSe><cLocEmi>/);

    // E se a Receita voltar ao leiaute anterior, o app volta também (sem perder a nota).
    sefin.estado.leiaute = 'nt004';
    const n3 = (await u.api('POST', '/api/notas', { rascunho: { ...base, valor: '800,00' } })).body.nota;
    assert.equal((await u.api('POST', `/api/notas/${n3.id}/emitir`)).body.nota?.situacao, 'emitida');
    assert.match(sefin.estado.recebidas.at(-1), /<IBSCBS><finNFSe>0<\/finNFSe>/);
  } finally {
    sefin.estado.leiaute = 'nt004';
    esquecerLeiautesAceitos();
  }
});

test('nova nota: sugere o serviço da última nota emitida para o cliente', async () => {
  const u = await usuarioPronto('sugestao@exemplo.com');
  const vazio = await u.api('GET', `/api/clientes/${u.clienteId}/sugestao`);
  assert.equal(vazio.status, 200);
  assert.equal(vazio.body.sugestao, null, 'sem nota emitida, sem sugestão');
  const nota = await novoRascunho(u, { descricao: 'Manutenção do site em novembro' });
  assert.equal((await u.api('POST', `/api/notas/${nota.id}/emitir`)).status, 200);
  const s = (await u.api('GET', `/api/clientes/${u.clienteId}/sugestao`)).body.sugestao;
  assert.equal(s.cTribNac, '010101');
  assert.equal(s.servicoId, u.servicoId);
  assert.equal(s.apelido, 'Site');
  assert.equal(s.descricao, 'Criação e manutenção de site', 'a descrição vem do serviço salvo (modelo), não do mês da nota');
  assert.equal(s.valor, '350.00');
  assert.ok(s.nNfse);
  // Outro titular não vê a sugestão (nem o cliente).
  const outro = await usuarioPronto('sugestao-outro@exemplo.com');
  assert.equal((await outro.api('GET', `/api/clientes/${u.clienteId}/sugestao`)).status, 404);
});
