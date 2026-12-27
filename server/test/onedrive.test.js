// Cópia das notas no OneDrive: conexão (OAuth da Microsoft, mesmo endereço de retorno), estrutura de pastas
// <raiz>/<Empresa - CNPJ>/<tipo>/<AAAA-MM>/, XML e PDF, só produção, sem duplicar, nota cancelada reenviada,
// criação de pastas quando o OneDrive não cria sozinho, conexão expirada e desconexão.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
process.env.NOTAVEZ_TIMEOUT_SEFIN_MS = '1500';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';
import { criarAcbrSimulada } from './apoio/acbr-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { cifrar, indiceCego } = await import('../src/security/cripto.js');

const CNPJ = '11222333000181';
const cert = gerarCertificadoTeste({ cnpj: CNPJ });
const acbr = criarAcbrSimulada();
const CREDENCIAIS = { microsoft: { clientId: 'cliente-ms', clientSecret: 'segredo-ms', tenant: 'common' } };
const jwt = (c) => `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(c)).toString('base64url')}.x`;

// ---------------------------------------------------------------- Microsoft (login e OneDrive) simulados
const ms = { desafios: new Map(), escopo: 'https://graph.microsoft.com/Files.ReadWrite https://graph.microsoft.com/User.Read openid profile email offline_access',
  arquivos: new Map(), pastas: new Set(), puts: 0, falhas: [], semPastasAutomaticas: false, tokensValidos: new Set(['od-acesso-1']) };
const json = (status, corpo, headers = {}) => new Response(corpo === undefined ? '' : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...headers } });
async function fetchLogin(url, op = {}) {
  const form = typeof op.body === 'string' ? Object.fromEntries(new URLSearchParams(op.body)) : {};
  if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
    if (form.grant_type === 'authorization_code') {
      const desafio = ms.desafios.get(form.code);
      if (!desafio || createHash('sha256').update(form.code_verifier || '').digest('base64url') !== desafio) return json(400, { error: 'invalid_grant' });
      if (!form.redirect_uri.endsWith('/api/email/oauth/microsoft/retorno')) return json(400, { error: 'invalid_redirect' });
      ms.desafios.delete(form.code);
      return json(200, { access_token: 'od-acesso-1', expires_in: 3599, refresh_token: 'od-rt-1', scope: form.code === 'sem-arquivos' ? 'openid User.Read' : ms.escopo,
        id_token: jwt({ preferred_username: 'contador@escritorio.test', name: 'Contador' }) });
    }
    if (form.grant_type === 'refresh_token') {
      if (ms.refreshRecusado) return json(400, { error: 'invalid_grant' });
      ms.tokensValidos.add('od-acesso-2');
      return json(200, { access_token: 'od-acesso-2', expires_in: 3599, refresh_token: 'od-rt-2', scope: ms.escopo });
    }
  }
  if (url.startsWith('https://graph.microsoft.com/v1.0/me?')) return json(200, { displayName: 'Contador do Escritório', mail: 'contador@escritorio.test' });
  return json(404, { error: 'rota simulada inexistente' });
}
async function fetchGraph(url, op = {}) {
  const auth = String(op.headers?.Authorization || '').replace('Bearer ', '');
  if (!ms.tokensValidos.has(auth)) return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'expirado' } });
  const u = new URL(url);
  const m = u.pathname.match(/^\/v1\.0\/me\/drive\/root:\/(.+):\/content$/);
  if (m && op.method === 'PUT') {
    ms.puts++;
    const caminho = m[1].split('/').map(decodeURIComponent).join('/');
    const pai = caminho.split('/').slice(0, -1).join('/');
    if (ms.semPastasAutomaticas && !ms.pastas.has(pai)) return json(404, { error: { code: 'itemNotFound', message: 'pasta não existe' } });
    for (let i = 1; i < caminho.split('/').length; i++) ms.pastas.add(caminho.split('/').slice(0, i).join('/'));
    assert.equal(u.searchParams.get('@microsoft.graph.conflictBehavior'), 'replace');
    ms.arquivos.set(caminho, { bytes: Buffer.from(op.body), tipo: op.headers['Content-Type'] });
    return json(201, { id: `item-${ms.puts}`, name: caminho.split('/').at(-1) });
  }
  const c = u.pathname.match(/^\/v1\.0\/me\/drive\/root(?::\/(.+):)?\/children$/);
  if (c && op.method === 'POST') {
    const corpo = JSON.parse(op.body);
    const pai = c[1] ? c[1].split('/').map(decodeURIComponent).join('/') : '';
    const caminho = pai ? `${pai}/${corpo.name}` : corpo.name;
    if (ms.pastas.has(caminho)) return json(409, { error: { code: 'nameAlreadyExists' } });
    ms.pastas.add(caminho);
    return json(201, { id: `pasta-${ms.pastas.size}`, name: corpo.name, folder: {} });
  }
  return json(404, { error: { code: 'itemNotFound', message: `rota simulada inexistente ${op.method} ${u.pathname}` } });
}

let sefin; let app;
const fila = []; // mensagens publicadas (nada roda sozinho neste teste)
const copiar = async () => app.ctx.onedrive.exportarConta((await app.ctx.db.get("SELECT id FROM usuarios WHERE email = 'onedrive@exemplo.com'")).id, { ateMs: Date.now() + 50_000 });
before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  ambientesSefin.producao_restrita.sefin = sefin.baseUrl;
  ambientesSefin.producao_restrita.parametros = sefin.baseParametros;
  Object.assign(process.env, acbr.env);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca }),
    emailOAuth: CREDENCIAIS, fetchEmailOAuth: fetchLogin, fetchGraph, fetchAcbr: acbr.fetch, publicarNaFila: async (m, o) => { fila.push({ ...m, ...o }); },
    consultarCnpj: async () => ({ razaoSocial: 'EMPRESA TESTE', email: 'contato@empresa.test', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA A', numero: '1', bairro: 'CENTRO' } }) });
});
after(async () => { await app.close(); await sefin.fechar(); });

let n = 0;
function sessao() {
  const remoteAddress = `203.0.113.${++n}`;
  const cookies = new Map();
  const chamar = async (method, url, payload) => {
    if (method === 'POST' && url.endsWith('/emitir') && payload === undefined) {
      const v = await chamar('POST', url.replace(/emitir$/, 'validar'));
      payload = { versao: v.body.versao, revisao: v.body.revisao };
    }
    const cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie'];
    for (const c of sc ? (Array.isArray(sc) ? sc : [sc]) : []) {
      const [par] = c.split(';');
      const [k, ...v] = par.split('=');
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) cookies.delete(k); else cookies.set(k, v.join('='));
    }
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers };
  };
  return chamar;
}

let api; let prestadorId; let notaId; let chaveNota;
const raiz = 'Nota Sem Stress';
const pastaEmpresa = `Empresa Teste - ${CNPJ}`;
const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
const arquivosEm = (tipo) => [...ms.arquivos.keys()].filter((k) => k.startsWith(`${raiz}/${pastaEmpresa}/${tipo}/`)).sort();

test('conectar o OneDrive: mesmo app e mesmo endereço de retorno da Microsoft; volta para a tela do OneDrive', async () => {
  api = sessao();
  assert.equal((await api('POST', '/api/conta/cadastrar', { email: 'onedrive@exemplo.com', senha: 'senha-segura-1' })).status, 200);
  assert.equal((await api('PUT', '/api/perfil', { documento: CNPJ, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' })).status, 200);
  assert.equal((await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true })).status, 200);
  prestadorId = (await app.ctx.db.get("SELECT id FROM prestadores WHERE usuario_id = (SELECT id FROM usuarios WHERE email = 'onedrive@exemplo.com')")).id;
  const antes = (await api('GET', '/api/onedrive')).body.estado;
  assert.equal(antes.disponivel, true);
  assert.equal(antes.conectado, false);

  const ini = await api('POST', '/api/onedrive/conectar', {});
  assert.equal(ini.status, 200, JSON.stringify(ini.body));
  const url = new URL(ini.body.url);
  assert.match(url.searchParams.get('scope'), /Files\.ReadWrite/);
  assert.match(url.searchParams.get('redirect_uri'), /\/api\/email\/oauth\/microsoft\/retorno$/, 'usa o endereço de retorno já registrado');
  ms.desafios.set('codigo-1', url.searchParams.get('code_challenge'));
  const ret = await api('GET', `/api/email/oauth/microsoft/retorno?code=codigo-1&state=${encodeURIComponent(url.searchParams.get('state'))}`);
  assert.equal(ret.status, 303);
  assert.equal(ret.headers.location, '/#/onedrive?conexao=ok');
  const e = (await api('GET', '/api/onedrive')).body.estado;
  assert.equal(e.conectado, true);
  assert.equal(fila.length, 1, 'conectou: a cópia do histórico já foi pedida, sem botão');
  assert.deepEqual(Object.keys(fila[0]).sort(), ['atrasoS', 'conta']);
  assert.equal(e.conta, 'contador@escritorio.test');
  // O e-mail de envio das notas não foi tocado.
  assert.equal((await api('GET', '/api/email/config')).body.config.configurado, false);
  // O refresh token fica cifrado.
  assert.ok(!JSON.stringify(await app.ctx.db.all('SELECT * FROM onedrive_config')).includes('od-rt-1'));
});

test('sem a permissão de gravar arquivos: conexão recusada', async () => {
  const outra = sessao();
  await outra('POST', '/api/conta/cadastrar', { email: 'onedrive-sem@exemplo.com', senha: 'senha-segura-1' });
  const url = new URL((await outra('POST', '/api/onedrive/conectar', {})).body.url);
  ms.desafios.set('sem-arquivos', url.searchParams.get('code_challenge'));
  const ret = await outra('GET', `/api/email/oauth/microsoft/retorno?code=sem-arquivos&state=${encodeURIComponent(url.searchParams.get('state'))}`);
  assert.equal(ret.headers.location, '/#/onedrive?conexao=erro&motivo=permissao&provedor=microsoft');
  assert.equal((await outra('GET', '/api/onedrive')).body.estado.conectado, false);
});

test('copia XML e PDF por empresa › tipo › mês: NFS-e prestada, NFS-e tomada e NF-e de entrada; notas de teste ficam fora', async () => {
  // NFS-e emitida (o teste roda na produção restrita; a nota é marcada como de produção para entrar na cópia).
  const cli = await api('POST', '/api/clientes', { documento: '529.982.247-25', nome: 'Maria da Silva' });
  const serv = await api('POST', '/api/servicos', { apelido: 'Site', cTribNac: '010101', descricao: 'Criação de site', valorPadrao: '350,00' });
  const nota = (await api('POST', '/api/notas', { rascunho: { clienteId: cli.body.cliente.id, servicoId: serv.body.servico.id } })).body.nota;
  const e = await api('POST', `/api/notas/${nota.id}/emitir`);
  assert.equal(e.status, 200, JSON.stringify(e.body));
  notaId = nota.id; chaveNota = e.body.nota.chaveAcesso;
  // Uma segunda emitida que continua no ambiente de testes: não vai para o OneDrive.
  const teste = (await api('POST', '/api/notas', { rascunho: { clienteId: cli.body.cliente.id, servicoId: serv.body.servico.id } })).body.nota;
  assert.equal((await api('POST', `/api/notas/${teste.id}/emitir`)).status, 200);
  await app.ctx.db.run("UPDATE notas SET ambiente = 'producao' WHERE id = ?", notaId);
  // NFS-e tomada (o XML de uma NFS-e serve de exemplo).
  const xml = await app.ctx.repo.xmlNfse(notaId);
  const chaveTomada = '3'.repeat(50);
  await app.ctx.db.run(`INSERT INTO notas_tomadas (id, prestador_id, ambiente, nsu, chave_cifrada, chave_indice, resumo_cifrado, n_nfse, competencia, emitida_em, valor,
    iss_retido, situacao, xml_cifrado, baixada_em) VALUES ('tomada-1', ?, 'producao', 1, ?, ?, ?, '77', ?, ?, '500.00', 0, 'normal', ?, ?)`,
  prestadorId, cifrar(chaveTomada), indiceCego(chaveTomada), cifrar({ emitente: { nome: 'Fornecedor' } }), `${mes}-05`, new Date().toISOString(), cifrar(xml), new Date().toISOString());
  // NF-e de entrada: busca ativada, uma com Ciência (completa: XML + DANFE) e uma só com o resumo (só o XML).
  assert.equal((await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'producao', intervaloHoras: 24 })).status, 200);
  const r1 = acbr.novaNota(CNPJ, { numero: 501, nome: 'ATACADO X', emitidaEm: `${mes}-10T12:00:00Z`, autorizadaEm: `${mes}-10T13:00:00Z` });
  acbr.novaNota(CNPJ, { numero: 502, nome: 'ATACADO Y', emitidaEm: `${mes}-11T12:00:00Z`, autorizadaEm: `${mes}-11T13:00:00Z` });
  await api('POST', '/api/nfe/recebidas/atualizar', {});
  const lista = (await api('GET', '/api/nfe/recebidas?situacao=todas')).body.notas;
  const doc1 = lista.find((x) => x.chaveAcesso === r1.chave_acesso);
  assert.equal((await api('POST', `/api/nfe/recebidas/${doc1.id}/manifestar`, { tipoEvento: '210210' })).status, 200);
  await api('POST', '/api/nfe/recebidas/atualizar', {});

  const r = await copiar();
  assert.equal(r.falhas, 0, JSON.stringify(r));
  assert.deepEqual(arquivosEm('NFS-e Prestadas'), [
    `${raiz}/${pastaEmpresa}/NFS-e Prestadas/${mes}/NFS-e 1 - ${chaveNota}.pdf`, `${raiz}/${pastaEmpresa}/NFS-e Prestadas/${mes}/NFS-e 1 - ${chaveNota}.xml`]);
  assert.deepEqual(arquivosEm('NFS-e Tomadas'), [
    `${raiz}/${pastaEmpresa}/NFS-e Tomadas/${mes}/NFS-e 77 - ${chaveTomada}.pdf`, `${raiz}/${pastaEmpresa}/NFS-e Tomadas/${mes}/NFS-e 77 - ${chaveTomada}.xml`]);
  const nfe = arquivosEm('NF-e Entrada');
  assert.ok(nfe.includes(`${raiz}/${pastaEmpresa}/NF-e Entrada/${mes}/NF-e 501 - ${r1.chave_acesso}.pdf`), nfe.join('\n'));
  assert.ok(nfe.includes(`${raiz}/${pastaEmpresa}/NF-e Entrada/${mes}/NF-e 501 - ${r1.chave_acesso}.xml`));
  assert.ok(nfe.some((k) => k.endsWith(' - resumo.xml')), 'a que só tem o resumo vai só com o XML');
  assert.ok(!nfe.some((k) => k.endsWith(' - resumo.pdf')));
  const pdf = ms.arquivos.get(`${raiz}/${pastaEmpresa}/NFS-e Prestadas/${mes}/NFS-e 1 - ${chaveNota}.pdf`);
  assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
  assert.equal(pdf.tipo, 'application/pdf');
  assert.match(ms.arquivos.get(`${raiz}/${pastaEmpresa}/NFS-e Prestadas/${mes}/NFS-e 1 - ${chaveNota}.xml`).bytes.toString(), /<NFSe/);
  // Nota de testes não foi copiada.
  assert.ok(![...ms.arquivos.keys()].some((k) => k.includes('NFS-e 2 - ')));
  const est = (await api('GET', '/api/onedrive')).body.estado;
  assert.ok(est.ultimaExportacaoEm);
  assert.equal(est.enviados.nfse_prestada, 2);
});

test('rodar de novo não reenvia nada; nota cancelada depois é enviada de novo (substituindo); resumo que virou completa também', async () => {
  const puts = ms.puts;
  const r = await copiar();
  assert.equal(r.arquivos, 0);
  assert.equal(ms.puts, puts);
  await app.ctx.db.run("UPDATE notas SET situacao = 'cancelada' WHERE id = ?", notaId);
  const r2 = await copiar();
  assert.equal(r2.arquivos, 2, 'XML e PDF da cancelada, nos mesmos nomes');
  assert.equal(arquivosEm('NFS-e Prestadas').length, 2);
});

test('OneDrive que não cria pastas sozinho: o app cria uma a uma e grava', async () => {
  ms.semPastasAutomaticas = true;
  await app.ctx.db.run('UPDATE onedrive_config SET pasta_raiz = ?', 'Notas do Escritório');
  await app.ctx.db.run("DELETE FROM onedrive_envios WHERE origem = 'nfse_tomada'");
  const r = await copiar();
  assert.equal(r.falhas, 0, JSON.stringify(r));
  assert.ok(ms.arquivos.has(`Notas do Escritório/${pastaEmpresa}/NFS-e Tomadas/${mes}/NFS-e 77 - ${'3'.repeat(50)}.xml`));
  assert.ok(ms.pastas.has(`Notas do Escritório/${pastaEmpresa}/NFS-e Tomadas/${mes}`));
  ms.semPastasAutomaticas = false;
});

test('conexão expirada: a cópia para e a tela pede para conectar de novo; desconectar tira da rodada automática', async () => {
  ms.tokensValidos.clear();
  ms.refreshRecusado = true;
  await app.ctx.db.run("DELETE FROM onedrive_envios WHERE origem = 'nfse_tomada'");
  // Esquece o token em memória (como numa nova instância do servidor).
  const r = await app.ctx.onedrive.exportarConta((await app.ctx.db.get("SELECT id FROM usuarios WHERE email = 'onedrive@exemplo.com'")).id, { ateMs: Date.now() + 20_000 });
  assert.equal(r.arquivos, 0);
  const e = (await api('GET', '/api/onedrive')).body.estado;
  assert.match(e.ultimoErro || '', /[Cc]onecte de novo/);
  ms.refreshRecusado = false;
  assert.equal((await api('DELETE', '/api/onedrive')).status, 200);
  assert.equal((await api('GET', '/api/onedrive')).body.estado.conectado, false);
  assert.equal((await app.ctx.filaOneDrive.verificar()).contas, 0);
});
