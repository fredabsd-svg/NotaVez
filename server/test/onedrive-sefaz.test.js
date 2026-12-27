// NF-e, NFC-e, CT-e e NFCom no OneDrive (empresa › tipo › mês), cancelada enviada de novo, notas de teste fora, e o aviso do Início
// quando a cópia não está ligada ou parou. SEFAZ e Microsoft simuladas.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefazEmissaoSimulada } from './apoio/sefaz-emissao-simulada.js';

const { criarApp } = await import('../src/app.js');
const { cifrar } = await import('../src/security/cripto.js');

const CNPJ = '11222333000181';
const cert = gerarCertificadoTeste({ cnpj: CNPJ });
const arquivos = new Map();
let recusarRenovacao = false;
const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
const fetchGraph = async (url, op) => {
  const m = new URL(url).pathname.match(/\/root:\/(.+):\/content$/);
  assert.ok(m && op.method === 'PUT', url);
  if (recusarRenovacao) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
  arquivos.set(m[1].split('/').map(decodeURIComponent).join('/'), Buffer.from(op.body));
  return json(201, { id: 'x' });
};
const fetchEmailOAuth = async () => (recusarRenovacao ? json(400, { error: 'invalid_grant' }) : json(200, { access_token: 'acesso', expires_in: 3599, refresh_token: 'rt', scope: 'Files.ReadWrite' }));

// 23h30 do dia 31/12 em Palmas: no horário universal já é janeiro.
const base = Date.parse('2027-01-01T02:30:00Z'); const inicio = Date.now();
let app; let sefaz; let cookie = ''; let usuario; let prestador;
const api = async (method, url, payload) => {
  const r = await app.inject({ method, url, payload, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
  const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
  const corpo = r.headers['content-type']?.includes('json') ? r.json() : r.body;
  assert.equal(r.statusCode, 200, `${method} ${url}: ${JSON.stringify(corpo)}`);
  return corpo;
};
const pedidos = []; // mensagens publicadas na fila da cópia
before(async () => {
  sefaz = await iniciarSefazEmissaoSimulada(cert);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, publicarNaFila: async (m) => { pedidos.push(m); }, consultarCnpj: async () => ({ razaoSocial: 'EMPRESA', endereco: {} }), fetchGraph, fetchEmailOAuth,
    emailOAuth: { microsoft: { clientId: 'c', clientSecret: 's', tenant: 'common' } },
    sefazDfe: { ...sefaz.opcoes, relogio: () => new Date(base + Date.now() - inicio), respTec: { cnpj: '11444777000161', contato: 'Suporte', email: 'suporte@exemplo.com.br', fone: '6332150000' } } });
  await api('POST', '/api/conta/cadastrar', { email: 'od@exemplo.com', senha: 'senha-segura-1' });
  await api('PUT', '/api/perfil', { documento: CNPJ, nome: 'Loja Fictícia Ltda', municipioIbge: '1721000', opSimpNac: '3', regApTribSN: '1', pTotTribSN: '6,00' });
  await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
  usuario = (await app.ctx.db.get("SELECT id FROM usuarios WHERE email = 'od@exemplo.com'")).id;
  prestador = (await app.ctx.repo.prestadorDoUsuario(usuario)).id;
});
after(async () => { await app.close(); await sefaz.fechar(); });

const endereco = { logradouro: 'Quadra 104 Sul', numero: '10', bairro: 'Centro', cep: '77020000', municipioIbge: '1721000' };
const EMITENTE = { nome: 'Loja Fictícia Ltda', ie: '290000000', crt: '1', fone: '6332150000', endereco };
const RASCUNHOS = {
  55: { operacao: 'venda', destinatario: { documento: '52998224725', nome: 'Cliente', indIEDest: '9', endereco }, itens: [{ codigo: '1', descricao: 'Café', ncm: '09012100', unidade: 'UN', preco: '18,90', origem: '0', csosn: '102', quantidade: '1' }], pagamentos: [{ forma: '17' }] },
  65: { itens: [{ codigo: '1', descricao: 'Café', ncm: '09012100', unidade: 'UN', preco: '18,90', origem: '0', csosn: '102', quantidade: '1' }], pagamentos: [{ forma: '17' }] },
  57: { pagador: 'remetente', remetente: { documento: '52998224725', nome: 'Remetente', endereco }, destinatario: { documento: '11144477735', nome: 'Destinatário', endereco },
    documentos: { tipo: 'declaracao', declaracao: { descricao: 'Declaração de conteúdo' } }, frete: { valor: '100,00' }, carga: { valor: '500,00', produto: 'Móveis', peso: '10' } },
  62: { destinatario: { documento: '52998224725', nome: 'Assinante', indIEDest: '9', endereco }, assinante: { codigo: '1', tipo: '3', tipoServico: '4', contrato: '15', contratoInicio: '2026-01-10' },
    itens: [{ codigo: 'NET', descricao: 'Internet', cClass: '0400401', telecom: true, unidade: '4', quantidade: '1', preco: '99,90' }],
    fatura: { competencia: '2026-12', vencimento: '2027-01-10', periodoInicio: '2026-12-01', periodoFim: '2026-12-31', semBoleto: true, formaQuitacao: 'Pix' } },
};
async function emitir(modelo, ambiente = 'producao', serie = 1) {
  await api('PUT', `/api/dfe/configuracao/${modelo}`, { ativa: true, emitente: EMITENTE, ambiente, serie, dados: modelo === '57' ? { rntrc: '12345678' } : {} });
  const d = (await api('POST', '/api/dfe/documentos', { modelo, rascunho: RASCUNHOS[modelo] })).documento;
  const n = (await api('POST', `/api/dfe/documentos/${d.id}/emitir`, { confirmado: true })).documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  return n;
}
const enviar = async () => app.ctx.onedrive.exportarConta((await app.ctx.db.get('SELECT usuario_id AS u FROM onedrive_config LIMIT 1')).u, { ateMs: Date.now() + 50_000 });
const aviso = async () => (await api('GET', '/api/inicio')).oneDrive;
const notas = {};

test('antes de conectar, o Início avisa que as notas não estão sendo guardadas', async () => {
  assert.deepEqual(await aviso(), { estado: 'desconectado' });
  await app.ctx.onedrive.conectar(usuario, { conta: 'a@b.test', nome: 'Escritório', refreshToken: 'rt-0' });
  assert.equal(await aviso(), null);
});

test('NF-e, NFC-e, CT-e e NFCom vão com XML e PDF para a pasta da empresa, do tipo e do mês da emissão; as de teste ficam fora', async () => {
  for (const m of ['55', '65', '57', '62']) notas[m] = await emitir(m);
  await emitir('65', 'homologacao', 2);
  const r = await enviar();
  assert.equal(r.falhas, 0, JSON.stringify(r)); assert.equal(r.arquivos, 8); assert.equal(r.restantes, false);
  const raiz = `Nota Sem Stress/Loja Fictícia Ltda - ${CNPJ}`;
  const esperados = [['55', 'NF-e Saída', 'NF-e'], ['65', 'NFC-e Emitidas', 'NFC-e'], ['57', 'CT-e Emitidos', 'CT-e'], ['62', 'NFCom Emitidas', 'NFCom']]
    .flatMap(([m, pasta, nome]) => ['pdf', 'xml'].map((x) => `${raiz}/${pasta}/2026-12/${nome} 1-1 - ${notas[m].chaveAcesso}.${x}`));
  assert.deepEqual([...arquivos.keys()].sort(), esperados.sort());
  for (const [k, v] of arquivos) assert.match(v.subarray(0, 60).toString(), k.endsWith('.pdf') ? /^%PDF-/ : /^<\?xml/);
  for (const m of ['55', '65', '57', '62']) assert.ok([...arquivos].some(([k, v]) => k.endsWith(`${notas[m].chaveAcesso}.xml`) && v.includes(notas[m].protocolo)), 'o XML guardado tem o protocolo');
  assert.deepEqual((({ nfe_saida, nfce, cte, nfcom }) => ({ nfe_saida, nfce, cte, nfcom }))((await api('GET', '/api/onedrive')).estado.enviados), { nfe_saida: 2, nfce: 2, cte: 2, nfcom: 2 });
  assert.equal((await enviar()).arquivos, 0, 'rodar de novo não reenvia');
});

test('cancelada depois da cópia: vai de novo, com o evento ao lado', async () => {
  arquivos.clear();
  await api('PUT', '/api/dfe/configuracao/65', { ativa: true, emitente: EMITENTE, ambiente: 'producao', serie: 1, dados: {} });
  await api('POST', `/api/dfe/documentos/${notas['65'].id}/cancelar`, { confirmado: true, justificativa: 'Venda desfeita pelo cliente' });
  const r = await enviar();
  assert.equal(r.falhas, 0); assert.equal(r.arquivos, 3);
  const evento = [...arquivos].find(([k]) => k.endsWith('CANCELADA (evento).xml'));
  assert.ok(evento[0].includes('/NFC-e Emitidas/2026-12/')); assert.match(evento[1].toString(), /110111/);
});

test('carta de correção depois da cópia: a nota volta, com a carta ao lado', async () => {
  arquivos.clear();
  await api('POST', `/api/dfe/documentos/${notas['55'].id}/corrigir`, { confirmado: true, texto: 'Peso bruto correto: 12 kg' });
  const r = await enviar();
  assert.equal(r.falhas, 0); assert.equal(r.arquivos, 3);
  const carta = [...arquivos].find(([k]) => k.endsWith('CARTA DE CORRECAO.xml'));
  assert.ok(carta[0].includes('/NF-e Saída/2026-12/')); assert.match(carta[1].toString(), /Peso bruto correto: 12 kg/);
  assert.equal((await enviar()).arquivos, 0);
});

test('emitir, cancelar e corrigir pedem a cópia sozinhos; nota de teste não', async () => {
  const passou = async (f) => { await app.ctx.db.run('UPDATE onedrive_config SET na_fila_ate = NULL'); pedidos.length = 0; await f(); await new Promise((r) => { setTimeout(r, 30); }); return pedidos.length; };
  let n;
  assert.equal(await passou(async () => { n = await emitir('65', 'producao', 7); }), 1);
  assert.equal(await passou(() => api('POST', `/api/dfe/documentos/${n.id}/cancelar`, { confirmado: true, justificativa: 'Pedido registrado em duplicidade' })), 1);
  assert.equal(await passou(() => api('POST', `/api/dfe/documentos/${notas['55'].id}/corrigir`, { confirmado: true, texto: 'Peso bruto correto: 13 kg' })), 1);
  assert.equal(await passou(() => emitir('65', 'homologacao', 8)), 0);
  await api('PUT', '/api/dfe/configuracao/65', { ativa: true, emitente: EMITENTE, ambiente: 'producao', serie: 7, dados: {} });
  await enviar();
});

test('conexão desfeita ou cópia parada há mais de um dia: o Início avisa; pausada pela pessoa, não', async () => {
  const ontem = new Date(Date.now() - 25 * 3600_000).toISOString();
  await app.ctx.db.run('UPDATE onedrive_config SET ultima_exportacao_em = ? WHERE usuario_id = ?', ontem, usuario);
  assert.equal(await aviso(), null, 'sem nada a copiar, um dia sem cópia é normal');
  const { run, all } = app.ctx.db;
  const guardados = await all('SELECT * FROM onedrive_envios');
  await run("DELETE FROM onedrive_envios WHERE origem = 'cte'");
  assert.deepEqual(await aviso(), { estado: 'parada', desde: ontem });
  for (const g of guardados.filter((x) => x.origem === 'cte')) await run('INSERT INTO onedrive_envios (prestador_id, origem, ref_id, arquivo, situacao, enviado_em) VALUES (?,?,?,?,?,?)', g.prestador_id, g.origem, g.ref_id, g.arquivo, g.situacao, g.enviado_em);
  await api('PUT', '/api/onedrive', { ativo: false });
  assert.equal(await aviso(), null);
  await api('PUT', '/api/onedrive', { ativo: true });
  recusarRenovacao = true;
  await app.ctx.db.run('DELETE FROM onedrive_envios'); // há o que copiar, e a Microsoft recusa
  await enviar();
  assert.deepEqual(await aviso(), { estado: 'reconectar' });
  await app.ctx.db.run('UPDATE onedrive_config SET ultimo_erro_cifrado = ? WHERE usuario_id = ?', cifrar('O OneDrive está sem espaço.'), usuario);
  assert.equal(await aviso(), null, 'falha passageira aparece na tela do OneDrive, não no Início');
});
