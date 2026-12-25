// NF-e recebidas (mercadorias) no app unificado: ativação pela ACBr, leitura por NSU, prazos de 90 e 10 dias,
// manifestação (com proteção contra duplicidade e resultado incerto), arquivos, isolamento e backup.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { criarAcbrSimulada, chaveNfe } from './apoio/acbr-simulada.js';

const { criarApp } = await import('../src/app.js');
const { exportarConta, validarConteudo } = await import('../src/backup/dados.js');

const CNPJ = '11222333000181';
const cert = gerarCertificadoTeste({ cnpj: CNPJ });
const acbr = criarAcbrSimulada();
const DIA = 86_400_000;
let app;
// Base pública do CNPJ (endereço e e-mail para o cadastro na ACBr).
const consultarCnpj = async () => ({
  razaoSocial: 'EMPRESA TESTE LTDA', nomeFantasia: 'TESTE', email: 'contato@empresa-teste.example',
  endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA DAS FLORES', numero: '10', complemento: null, bairro: 'CENTRO' },
});

before(async () => {
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchAcbr: acbr.fetch, consultarCnpj });
});
after(async () => { await app.close(); });

let n = 0;
function sessao() {
  const remoteAddress = `198.51.100.${++n}`;
  let cookie = '';
  return async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie'];
    if (sc) cookie = (Array.isArray(sc) ? sc : [sc]).map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers, raw: r.rawPayload };
  };
}

async function contaPronta(email, { comCertificado = true } = {}) {
  const api = sessao();
  assert.equal((await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' })).status, 200);
  const p = await api('PUT', '/api/perfil', { documento: CNPJ, nome: 'Empresa Teste', municipioIbge: '3550308', opSimpNac: '2' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  if (comCertificado) {
    const c = await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  return api;
}
const comAcbr = () => Object.assign(process.env, acbr.env);
const semAcbr = () => { for (const k of Object.keys(acbr.env)) delete process.env[k]; };

test('sem a ACBr configurada no servidor: a tela explica e a ativação é recusada', async () => {
  semAcbr();
  const api = await contaPronta('nfe-sem-acbr@exemplo.com');
  const e = (await api('GET', '/api/nfe/recebidas/configuracao')).body.estado;
  assert.equal(e.integracaoConfigurada, false);
  assert.ok(e.pendencias.some((p) => p.id === 'servidor'));
  assert.deepEqual(e.prazos, { conclusivaDias: 90, cienciaDias: 10 });
  const r = await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'producao', intervaloHoras: 24 });
  assert.equal(r.status, 422);
  assert.equal(acbr.estado.chamadas.length, 0, 'nada foi pedido à ACBr');
});

test('sem certificado próprio (ou de outro CNPJ): pendência clara; a procuração da NFS-e não vale para NF-e', async () => {
  comAcbr();
  const api = await contaPronta('nfe-sem-cert@exemplo.com', { comCertificado: false });
  await app.ctx.db.run("UPDATE prestadores SET usa_procuracao = 1 WHERE id IN (SELECT id FROM prestadores WHERE usuario_id = (SELECT id FROM usuarios WHERE email = 'nfe-sem-cert@exemplo.com'))");
  const e = (await api('GET', '/api/nfe/recebidas/configuracao')).body.estado;
  const p = e.pendencias.find((x) => x.id === 'certificado');
  assert.ok(p && /procura[çc][ãa]o do escrit[óo]rio vale s[óo] para a NFS-e/i.test(p.texto), JSON.stringify(e.pendencias));

  // Certificado de outro CNPJ já é recusado no envio (a NF-e exige o certificado da própria empresa).
  const outro = gerarCertificadoTeste({ cnpj: '11444777000161' });
  const c = await api('POST', '/api/certificado', { pfxBase64: outro.pfx.toString('base64'), senha: outro.senha, consentimento: true });
  assert.equal(c.status, 422);
});

let api; let ids = {};
test('ativação: cadastra a empresa na ACBr, envia o certificado uma vez e configura (ciência automática desligada)', async () => {
  comAcbr();
  api = await contaPronta('nfe@exemplo.com');
  const antes = acbr.estado.tokens;
  const r = await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'producao', cienciaAutomatica: false, intervaloHoras: 24 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.estado.ativa, true);
  assert.equal(r.body.estado.email, 'contato@empresa-teste.example', 'e-mail da base pública do CNPJ');
  const empresa = acbr.estado.empresas.get(CNPJ);
  assert.equal(empresa.endereco.cep, '01001000');
  assert.equal(empresa.endereco.uf, 'SP');
  assert.equal(empresa.endereco.cidade, 'São Paulo');
  assert.ok(acbr.estado.certificados.get(CNPJ)?.certificado, 'certificado enviado');
  assert.deepEqual(acbr.estado.configuracoes.get(CNPJ), { distribuicao_automatica: true, distribuicao_intervalo_horas: 24, ciencia_automatica: false, ambiente: 'producao' });
  // Salvar de novo não reenvia o certificado (o mesmo já está na ACBr) e não pede outro token.
  const envios = () => acbr.estado.chamadas.filter((c) => c.caminho.endsWith('/certificado')).length;
  const antesEnvios = envios();
  assert.equal((await api('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'producao', cienciaAutomatica: false, intervaloHoras: 12 })).status, 200);
  assert.equal(envios(), antesEnvios);
  assert.equal(acbr.estado.tokens - antes, 1, 'um só token para tudo (a ACBr limita a 4 por hora)');
});

test('leitura por NSU em páginas, sem duplicar; prazos de 90 dias com faixas de cor e filtro "vence em até N dias"', async () => {
  const agora = Date.now();
  // 104 notas recentes (mais de uma página de 100) e três com prazos diferentes.
  for (let i = 0; i < 104; i++) acbr.novaNota(CNPJ, { numero: 1000 + i, valor: 100 + i, nome: i === 7 ? 'ATACADO ESPECIAL S/A' : 'FORNECEDOR FICTICIO LTDA', autorizadaEm: agora - DIA });
  ids.atencao = acbr.novaNota(CNPJ, { numero: 2001, autorizadaEm: agora - 80 * DIA - 3600_000 }); // faltam 9-10 dias
  ids.urgente = acbr.novaNota(CNPJ, { numero: 2002, autorizadaEm: agora - 87 * DIA - 3600_000 }); // faltam 2-3 dias
  ids.vencida = acbr.novaNota(CNPJ, { numero: 2003, autorizadaEm: agora - 95 * DIA }); // venceu
  const s = await api('POST', '/api/nfe/recebidas/atualizar', {});
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.resultado.documentosNovos, 107);
  assert.equal(s.body.resultado.xmlsBaixados, 30, 'baixa até 30 XMLs por rodada; o resto fica para a próxima');
  // De novo: nada duplica.
  const s2 = await api('POST', '/api/nfe/recebidas/atualizar', {});
  assert.equal(s2.body.resultado.documentosNovos, 0);

  const l = await api('GET', '/api/nfe/recebidas?situacao=pendentes&porPagina=200');
  assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.equal(l.body.total, 107);
  assert.equal(l.body.totais.pendentes, 107);
  assert.equal(l.body.totais.vencidas, 1);
  const porChave = Object.fromEntries(l.body.notas.map((x) => [x.chaveAcesso, x]));
  const recente = porChave[acbr.estado.documentos[0].chave_acesso];
  assert.ok(recente.diasRestantes >= 88 && recente.diasRestantes <= 90, `nota recente: ${recente.diasRestantes} dias`);
  assert.equal(recente.faixaPrazo, 'normal');
  assert.equal(recente.situacao, 'sem_manifestacao');
  assert.deepEqual(recente.possiveis, ['210210', '210200', '210220', '210240']);
  assert.equal(porChave[ids.atencao.chave_acesso].faixaPrazo, 'atencao');
  assert.equal(porChave[ids.urgente.chave_acesso].faixaPrazo, 'urgente');
  assert.equal(porChave[ids.vencida.chave_acesso].faixaPrazo, 'vencido');
  assert.equal(porChave[ids.vencida.chave_acesso].cienciaNoPrazo, false, 'Ciência fora dos 10 dias');
  assert.ok(porChave[ids.vencida.chave_acesso].limiteConclusiva);

  // "Vence em até 15 dias": só as duas que ainda estão no prazo, a mais urgente primeiro.
  const v = await api('GET', '/api/nfe/recebidas?situacao=pendentes&vence=15');
  assert.deepEqual(v.body.notas.map((x) => x.chaveAcesso), [ids.urgente.chave_acesso, ids.atencao.chave_acesso]);
  const venc = await api('GET', '/api/nfe/recebidas?situacao=vencidas');
  assert.deepEqual(venc.body.notas.map((x) => x.chaveAcesso), [ids.vencida.chave_acesso]);
  // Busca por fornecedor e por CNPJ.
  const b = await api('GET', `/api/nfe/recebidas?q=${encodeURIComponent('atacado especial')}`);
  assert.equal(b.body.notas.length, 1);
  assert.equal(b.body.notas[0].emitente.nome, 'ATACADO ESPECIAL S/A');
  assert.equal((await api('GET', '/api/nfe/recebidas?q=11444777&porPagina=500')).body.total, 107);
  ids.doc = porChave[ids.atencao.chave_acesso].id;
  ids.docRecente = recente.id;

  // A chave e o emitente ficam cifrados no banco.
  const bruto = JSON.stringify(await app.ctx.db.all('SELECT * FROM nfe_documentos'));
  assert.ok(!bruto.includes(ids.atencao.chave_acesso) && !bruto.includes('ATACADO ESPECIAL'));
});

test('Ciência: registrada, libera a NF-e completa (XML e DANFE) e não encerra a pendência', async () => {
  const r = await api('POST', `/api/nfe/recebidas/${ids.doc}/manifestar`, { tipoEvento: '210210' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.manifestacao.situacao, 'registrado');
  assert.equal((await api('POST', '/api/nfe/recebidas/atualizar', {})).status, 200);
  const d = (await api('GET', `/api/nfe/recebidas/${ids.doc}`)).body.detalhe;
  assert.equal(d.nota.situacao, 'ciencia');
  assert.equal(d.nota.completa, true);
  assert.deepEqual(d.nota.possiveis, ['210200', '210220', '210240'], 'falta a conclusiva');
  assert.ok(d.nota.diasRestantes >= 9 && d.nota.diasRestantes <= 10);
  const completa = d.documentos.find((x) => x.temPdf);
  assert.ok(completa, 'NF-e completa (procNFe) disponível');
  const xml = await api('GET', `/api/nfe/documentos/${completa.id}/xml`);
  assert.equal(xml.status, 200);
  assert.match(xml.body, /<nfeProc/);
  assert.match(xml.headers['content-disposition'], new RegExp(`NFe-${ids.atencao.chave_acesso}\\.xml`));
  const pdf = await api('GET', `/api/nfe/documentos/${ids.doc}/pdf`);
  assert.equal(pdf.status, 200, 'o DANFE da nota pelo resumo usa a NF-e completa');
  assert.equal(pdf.raw.subarray(0, 5).toString(), '%PDF-');
  assert.equal(d.manifestacoes[0].nome, 'Ciência da Operação');
});

test('confirmação: concluída; repetir ou mandar outra conclusiva é recusado sem chamar a ACBr', async () => {
  const r = await api('POST', `/api/nfe/recebidas/${ids.doc}/manifestar`, { tipoEvento: '210200' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const envios = () => acbr.estado.chamadas.filter((c) => c.metodo === 'POST' && c.caminho === '/distribuicao/nfe/manifestacoes').length;
  const antes = envios();
  const de2 = await api('POST', `/api/nfe/recebidas/${ids.doc}/manifestar`, { tipoEvento: '210200' });
  assert.equal(de2.status, 409);
  assert.equal((await api('POST', `/api/nfe/recebidas/${ids.doc}/manifestar`, { tipoEvento: '210220' })).status, 409);
  assert.equal(envios(), antes);
  const d = (await api('GET', `/api/nfe/recebidas/${ids.doc}`)).body.detalhe;
  assert.equal(d.nota.situacao, 'confirmada');
  assert.equal(d.nota.diasRestantes, null, 'concluída: sem prazo');
});

test('operação não realizada exige justificativa de 15 a 255 caracteres; Ciência não leva justificativa', async () => {
  const sem = await api('POST', `/api/nfe/recebidas/${ids.docRecente}/manifestar`, { tipoEvento: '210240' });
  assert.equal(sem.status, 422);
  assert.ok(sem.body.campos?.justificativa);
  assert.equal((await api('POST', `/api/nfe/recebidas/${ids.docRecente}/manifestar`, { tipoEvento: '210240', justificativa: 'curta' })).status, 422);
  assert.equal((await api('POST', `/api/nfe/recebidas/${ids.docRecente}/manifestar`, { tipoEvento: '210210', justificativa: 'não cabe justificativa aqui' })).status, 422);
  const ok = await api('POST', `/api/nfe/recebidas/${ids.docRecente}/manifestar`, { tipoEvento: '210240', justificativa: 'Mercadoria devolvida ao fornecedor.' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await api('GET', `/api/nfe/recebidas/${ids.docRecente}`)).body.detalhe.nota.situacao, 'nao_realizada');
});

test('queda de conexão depois de a ACBr registrar: não reenvia; confere com a ACBr e mostra o resultado', async () => {
  const l = await api('GET', '/api/nfe/recebidas?situacao=sem_manifestacao&porPagina=1');
  const alvo = l.body.notas[0];
  // A ACBr registra, mas a resposta se perde no caminho.
  acbr.falhar((m, c) => m === 'POST' && c === '/distribuicao/nfe/manifestacoes', 'rede', () => {
    acbr.estado.manifestacoes.push({ id: 'man_perdida', status: 'registrado', cpf_cnpj_autor: CNPJ, chave_acesso: alvo.chaveAcesso, tipo_evento: '210220',
      codigo_status: 135, motivo_status: 'Evento registrado', numero_protocolo: '935260000000999', data_registro: new Date().toISOString(), created_at: new Date().toISOString() });
  });
  const r = await api('POST', `/api/nfe/recebidas/${alvo.id}/manifestar`, { tipoEvento: '210220' });
  assert.equal(r.status, 503);
  const envios = () => acbr.estado.chamadas.filter((c) => c.metodo === 'POST' && c.caminho === '/distribuicao/nfe/manifestacoes').length;
  const antes = envios();
  // Nova tentativa: o app confere antes e descobre que já foi registrada (não manda de novo).
  const de2 = await api('POST', `/api/nfe/recebidas/${alvo.id}/manifestar`, { tipoEvento: '210220' });
  assert.equal(de2.status, 409);
  assert.match(de2.body.erro, /conclusiva registrada/);
  assert.equal(envios(), antes);
  const d = (await api('GET', `/api/nfe/recebidas/${alvo.id}`)).body.detalhe;
  assert.equal(d.nota.situacao, 'desconhecida');
  assert.equal(d.manifestacoes.filter((m) => m.tipoEvento === '210220').length, 1);
  assert.equal(d.manifestacoes[0].numeroProtocolo, '935260000000999');
});

test('nota cancelada pelo emitente: situação própria e nenhuma manifestação possível', async () => {
  acbr.evento(ids.urgente, '110111');
  await api('POST', '/api/nfe/recebidas/atualizar', {});
  const v = await api('GET', '/api/nfe/recebidas?situacao=canceladas');
  assert.deepEqual(v.body.notas.map((x) => x.chaveAcesso), [ids.urgente.chave_acesso]);
  assert.equal(v.body.notas[0].cancelada, true);
  assert.deepEqual(v.body.notas[0].possiveis, []);
});

test('busca na SEFAZ agora: respeita a espera de 1 hora (nunca pede para ignorá-la) e traz o que chegou', async () => {
  acbr.novaNota(CNPJ, { numero: 3001, nome: 'NOVO FORNECEDOR SA' });
  const r = await api('POST', '/api/nfe/recebidas/buscar-sefaz', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pedido = acbr.estado.chamadas.filter((c) => c.metodo === 'POST' && c.caminho === '/distribuicao/nfe').at(-1);
  assert.equal(pedido.corpo.ignorar_tempo_espera, false);
  assert.equal(pedido.corpo.uf_autor, 'SP');
  assert.equal((await api('GET', `/api/nfe/recebidas?q=${encodeURIComponent('novo fornecedor')}`)).body.total, 1);
  // Consulta por chave inválida é recusada antes de gastar crédito.
  assert.equal((await api('POST', '/api/nfe/recebidas/buscar-sefaz', { chave: chaveNfe({ numero: 1 }).slice(0, 43) + '0' })).status, 422);
});

test('rodada automática (de hora em hora) lê todas as empresas ativas; outra conta não vê as notas', async () => {
  acbr.novaNota(CNPJ, { numero: 4001, nome: 'FORNECEDOR DA MADRUGADA' });
  await app.ctx.db.run("UPDATE nfe_distribuicao SET ultima_sincronizacao_em = '2026-01-01T00:00:00.000Z'");
  const r = await app.ctx.nfeRecebidas.sincronizarTodas({ ateMs: Date.now() + 60_000 });
  assert.ok(r.concluidas >= 1, JSON.stringify(r));
  assert.equal((await api('GET', `/api/nfe/recebidas?q=${encodeURIComponent('madrugada')}`)).body.total, 1);
  const outro = await contaPronta('nfe-outro@exemplo.com');
  assert.equal((await outro('GET', '/api/nfe/recebidas')).body.total, 0);
  assert.equal((await outro('GET', `/api/nfe/recebidas/${ids.doc}`)).status, 404);
  assert.equal((await outro('GET', `/api/nfe/documentos/${ids.doc}/xml`)).status, 404);
  // O mesmo CNPJ não pode ficar ativo em duas contas (a conta ACBr do servidor é uma só).
  const dup = await outro('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, aceiteAcbr: true, ambiente: 'producao', intervaloHoras: 24 });
  assert.equal(dup.status, 409);
});

test('backup da conta leva as NF-e recebidas (decifradas dentro do arquivo) e o conteúdo é válido para restaurar', async () => {
  const usuario = await app.ctx.db.get("SELECT id FROM usuarios WHERE email = 'nfe@exemplo.com'");
  const conteudo = await exportarConta(app.ctx.db, usuario.id);
  assert.ok(conteudo.tabelas.nfe_documentos.length >= 110);
  assert.ok(conteudo.tabelas.nfe_manifestacoes.length >= 4);
  assert.equal(conteudo.tabelas.nfe_distribuicao.length, 1);
  assert.ok(conteudo.tabelas.nfe_documentos.some((d) => d.chave_cifrada === ids.atencao.chave_acesso), 'chave decifrada dentro do backup');
  const plano = validarConteudo(conteudo);
  assert.ok(plano);
});
