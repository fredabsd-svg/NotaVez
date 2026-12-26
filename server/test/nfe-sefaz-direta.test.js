// NF-e recebidas direto na SEFAZ (NFeDistribuicaoDFe e NFeRecepcaoEvento4), contra uma SEFAZ simulada que cobra as regras de
// uso: 1 hora de espera, sequência do NSU, 20 consultas pontuais por hora. Nada vai à SEFAZ de verdade.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { extractText, getDocumentProxy } from 'unpdf';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { criarAcbrSimulada } from './apoio/acbr-simulada.js';
import { iniciarSefazSimulada } from './apoio/sefaz-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarSefaz, lerDistribuicao, montarDistribuicao, dataHoraBrasilia } = await import('../src/nfe/sefaz.js');
const { exportarConta } = await import('../src/backup/dados.js');
const { lacunasDe } = await import('../src/nfe/busca-sefaz.js');

const DIA = 86_400_000; const HORA = 3600_000;
const CNPJ = '11222333000181';
const cert = gerarCertificadoTeste({ cnpj: CNPJ });
const acbr = criarAcbrSimulada();
let app; let sefaz;
const consultarCnpj = async () => ({ email: 'contato@empresa-teste.example', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'RUA A', numero: '1', bairro: 'CENTRO' } });
before(async () => {
  sefaz = await iniciarSefazSimulada(cert);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, fetchAcbr: acbr.fetch, consultarCnpj, sefazNfe: sefaz.opcoes });
});
after(async () => { await app.close(); await sefaz.fechar(); });
const db = () => app.ctx.db;

let k = 0;
// Conta nova com uma empresa e o certificado dela. O CNPJ muda a cada conta (a fila da SEFAZ é por CNPJ).
const comDv = (base) => { const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); }; const um = base + dv(base); return um + dv(um); };
async function empresa({ fonte = 'sefaz', cienciaAutomatica = false, ativar = true } = {}) {
  const n = ++k; const cnpj = comDv(`${30000000 + n}0001`); let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.100.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, raw: r.rawPayload, headers: r.headers };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const email = `direta-${n}@exemplo.com`;
  await ok('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: `Empresa ${n}`, municipioIbge: '1721000', opSimpNac: '2' });
  // Assinado pela mesma autoridade da SEFAZ simulada? Não precisa: ela confere só o CNPJ e a assinatura.
  const c = gerarCertificadoTeste({ cnpj });
  await ok('POST', '/api/certificado', { pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true });
  const configurar = (extra = {}) => api('PUT', '/api/nfe/recebidas/configuracao', { ativa: true, fonte, ambiente: 'producao', intervaloHoras: 1, cienciaAutomatica, ...(fonte === 'acbr' ? { aceiteAcbr: true } : {}), ...extra });
  if (ativar) { const r = await configurar(); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  const prestador = (await db().get('SELECT p.id FROM prestadores p JOIN usuarios u ON u.id = p.usuario_id WHERE u.email = ?', email)).id;
  const pedidos = () => sefaz.estado.pedidos.filter((p) => p.cnpj === cnpj);
  return { api, ok, cnpj, email, prestador, configurar, pedidos,
    buscar: async () => (await ok('POST', '/api/nfe/recebidas/atualizar', {})).resultado,
    estado: async () => (await ok('GET', '/api/nfe/recebidas/configuracao')).estado,
    lista: async (q = '?situacao=todas&porPagina=500') => ok('GET', `/api/nfe/recebidas${q}`),
    manifestar: (id, tipoEvento, justificativa) => api('POST', `/api/nfe/recebidas/${id}/manifestar`, { tipoEvento, ...(justificativa ? { justificativa } : {}) }) };
}
// Passa o tempo dos dois lados: o relógio da SEFAZ simulada anda e a espera guardada no app vence.
async function passarHoras(h = 1.2) {
  sefaz.estado.adiantar(h * HORA);
  const volta = (c) => `${c} = to_char((${c}::timestamptz - interval '${h} hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  await db().run(`UPDATE nfe_sefaz_controle SET ${volta('proxima_em')}, ${volta('bloqueado_ate')}, pontuais = NULL`);
  await db().run(`UPDATE nfe_distribuicao SET ${volta('ultima_sincronizacao_em')}, ${volta('ultima_tentativa_em')} WHERE fonte = 'sefaz'`);
}

test('ativação direta: sem ACBr, sem e-mail e sem mandar o certificado para fora; nada configurado no servidor', async () => {
  const e = await empresa({ ativar: false });
  const antes = await e.estado();
  assert.equal(antes.fonte, 'sefaz', 'empresa nova começa pela busca sem custo');
  assert.deepEqual(antes.fontes, { sefaz: true, acbr: false });
  assert.deepEqual(antes.pendencias, []);
  const r = await e.configurar();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.estado.ativa, true);
  assert.equal(r.body.estado.fonte, 'sefaz');
  assert.equal((await e.configurar({ intervaloHoras: undefined })).body.estado.intervaloHoras, 1, 'sem escolher, de hora em hora');
  assert.equal(acbr.estado.chamadas.length, 0, 'nada foi pedido à ACBr');
});

test('leitura em páginas de 50, na sequência, e espera de 1 hora depois de chegar ao fim', async () => {
  const e = await empresa();
  for (let i = 1; i <= 120; i++) sefaz.novaNota(e.cnpj, { numero: i, nome: `FORNECEDOR ${i}`, autorizadaEm: Date.now() - DIA });
  const r = await e.buscar();
  assert.equal(r.situacao, 'concluida', JSON.stringify(r));
  assert.equal(r.documentosNovos, 120);
  assert.deepEqual(e.pedidos().map((p) => [p.tipo, p.valor]), [['distNSU', 0], ['distNSU', 50], ['distNSU', 100]]);
  assert.equal(e.pedidos()[0].uf, '17', 'UF da empresa (Tocantins)');
  const l = await e.lista();
  assert.equal(l.total, 120);
  assert.ok(l.notas.every((n) => n.situacao === 'sem_manifestacao' && !n.completa && n.emitente.nome.startsWith('FORNECEDOR')));
  // Dentro da hora: o app nem pergunta (a SEFAZ bloquearia) e diz quando pode.
  const denovo = await e.buscar();
  assert.equal(denovo.situacao, 'aguardando');
  assert.equal(e.pedidos().length, 3, 'nenhum pedido a mais');
  assert.ok(Date.parse(denovo.proximaEm) > Date.now() + 55 * 60_000);
  assert.ok((await e.estado()).proximaBuscaEm);
  // Passada a hora, continua de onde parou, sem repetir.
  await passarHoras();
  sefaz.novaNota(e.cnpj, { numero: 500 });
  const r3 = await e.buscar();
  assert.equal(r3.documentosNovos, 1);
  assert.equal(e.pedidos().at(-1).valor, 120);
  assert.equal(e.pedidos().filter((p) => p.tipo === 'distNSU').length, 4);
});

test('primeira consulta sem nada: avisa que a SEFAZ começa a separar as notas agora', async () => {
  const e = await empresa();
  const r = await e.buscar();
  assert.equal(r.primeira, true);
  assert.equal((await e.estado()).semFilaNaSefaz, true);
});

test('Ciência: assinada, registrada na SEFAZ e com a NF-e completa na busca seguinte; DANFE gerado pelo app', async () => {
  const e = await empresa();
  const nota = sefaz.novaNota(e.cnpj, { numero: 77, nome: 'ATACADO & CIA LTDA', autorizadaEm: Date.now() - DIA });
  await e.buscar();
  const [n] = (await e.lista()).notas;
  assert.equal(n.emitente.nome, 'ATACADO & CIA LTDA');
  const m = await e.manifestar(n.id, '210210');
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.equal(m.body.manifestacao.situacao, 'registrado');
  assert.equal(m.body.manifestacao.codigoStatus, 135);
  assert.match(m.body.manifestacao.numeroProtocolo, /^\d{15}$/);
  assert.equal((await e.lista()).notas[0].situacao, 'ciencia');
  await passarHoras();
  await e.buscar();
  const completa = (await e.lista()).notas[0];
  assert.equal(completa.completa, true);
  assert.equal(completa.chaveAcesso, nota.chave);
  const d = (await e.ok('GET', `/api/nfe/recebidas/${completa.id}`)).detalhe;
  const doc = d.documentos.find((x) => x.temPdf);
  const xml = await e.api('GET', `/api/nfe/documentos/${doc.id}/xml`);
  assert.equal(xml.body, nota.xml, 'o XML é o original, byte a byte');
  const pdf = await e.api('GET', `/api/nfe/documentos/${doc.id}/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.raw.subarray(0, 4).toString(), '%PDF');
  const texto = (await extractText(await getDocumentProxy(new Uint8Array(pdf.raw)), { mergePages: true })).text;
  assert.match(texto, /ATACADO & CIA LTDA/);
  assert.ok(!texto.includes('CANCELADA'));
  // Cancelada pelo emitente depois: some da lista de pendências e o DANFE sai marcado.
  await passarHoras();
  sefaz.cancelar(nota.chave);
  await e.buscar();
  assert.equal((await e.lista()).notas[0].situacao, 'cancelada');
  const pdf2 = await e.api('GET', `/api/nfe/documentos/${doc.id}/pdf`);
  assert.match((await extractText(await getDocumentProxy(new Uint8Array(pdf2.raw)), { mergePages: true })).text, /CANCELADA/);
  assert.equal(acbr.estado.chamadas.length, 0);
});

test('manifestação sem resposta: fica incerta; repetir a mesma confere com a SEFAZ e não registra duas', async () => {
  const e = await empresa();
  sefaz.novaNota(e.cnpj, { numero: 5 });
  await e.buscar();
  const [n] = (await e.lista()).notas;
  sefaz.estado.falhas.push('timeout_apos_processar'); // a SEFAZ registrou, mas a resposta não chegou
  const r = await e.manifestar(n.id, '210200');
  assert.equal(r.status, 503); assert.equal(r.body.codigo, 'SEFAZ_INCERTO');
  assert.equal((await e.lista()).notas[0].situacao, 'sem_manifestacao', 'o app não afirma o que não sabe');
  // Outra manifestação, diferente, logo em seguida: não envia (as duas poderiam chegar trocadas).
  const antes = sefaz.estado.eventosRecebidos.length;
  const outra = await e.manifestar(n.id, '210220');
  assert.equal(outra.status, 503); assert.match(outra.body.erro, /diferente/);
  assert.equal(sefaz.estado.eventosRecebidos.length, antes);
  // A mesma: a SEFAZ responde duplicidade (573) e o app a dá por registrada.
  const repetida = await e.manifestar(n.id, '210200');
  assert.equal(repetida.body.manifestacao.situacao, 'registrado', JSON.stringify(repetida.body));
  assert.equal(repetida.body.manifestacao.codigoStatus, 573);
  assert.equal([...sefaz.eventos.keys()].filter((id) => id.includes(n.chaveAcesso)).length, 1, 'um só evento na SEFAZ');
  assert.equal((await e.lista()).notas[0].situacao, 'confirmada');
  assert.equal((await e.manifestar(n.id, '210220')).status, 409, 'já há conclusiva registrada');
});

test('recusa da SEFAZ é rejeição, não dúvida; justificativa com sinais especiais vai certa', async () => {
  const e = await empresa();
  sefaz.novaNota(e.cnpj, { numero: 6 }); sefaz.novaNota(e.cnpj, { numero: 7 });
  await e.buscar();
  const [a, b] = (await e.lista()).notas;
  const r = await e.manifestar(a.id, '210240', 'Mercadoria devolvida <avaria> & troca');
  assert.equal(r.body.manifestacao.situacao, 'registrado');
  assert.equal(sefaz.estado.eventosRecebidos.at(-1).justificativa, 'Mercadoria devolvida &lt;avaria&gt; &amp; troca');
  sefaz.eventos.set(`ID210200${b.chaveAcesso}01`, {}); // confirmada no portal, fora do app
  const c = await e.manifestar(b.id, '210210');
  assert.equal(c.body.manifestacao.situacao, 'rejeitado');
  assert.match(c.body.manifestacao.motivoStatus, /apos a manifestacao final/);
  const conf = await e.manifestar(b.id, '210200');
  assert.equal(conf.body.manifestacao.situacao, 'registrado', 'já existia: vale como registrada');
});

test('outro programa lê a mesma fila: o app aceita a espera, segue do ponto certo e busca o que ele leu, um a um', async () => {
  const e = await empresa();
  for (let i = 1; i <= 3; i++) sefaz.novaNota(e.cnpj, { numero: i });
  assert.equal((await e.buscar()).documentosNovos, 3);
  await passarHoras();
  for (let i = 4; i <= 9; i++) sefaz.novaNota(e.cnpj, { numero: i });
  // O sistema da empresa consultou antes: a fila da SEFAZ já está no 9.
  sefaz.estado.fila(e.cnpj).ultimo = 9;
  const r = await e.buscar();
  assert.equal(r.situacao, 'bloqueada', JSON.stringify(r));
  const s = await e.estado();
  assert.match(s.ultimoErro, /outro programa/);
  assert.equal(s.notasPorBuscar, 6);
  assert.equal((await e.buscar()).situacao, 'aguardando', 'não insiste (insistir recomeça a hora)');
  await passarHoras();
  sefaz.novaNota(e.cnpj, { numero: 10 });
  const r2 = await e.buscar();
  assert.equal(r2.documentosNovos, 7, 'a nova e as seis que o outro programa leu');
  assert.deepEqual(e.pedidos().filter((p) => p.tipo === 'consNSU').map((p) => p.valor), [9, 8, 7, 6, 5, 4]);
  assert.equal((await e.lista()).total, 10);
  const fim = await e.estado();
  assert.equal(fim.notasPorBuscar, 0); assert.equal(fim.ultimoErro, null);
});

test('lacuna grande: no máximo 12 consultas por hora, e a pessoa ainda consegue buscar uma nota pela chave', async () => {
  const e = await empresa();
  for (let i = 1; i <= 40; i++) sefaz.novaNota(e.cnpj, { numero: i });
  sefaz.estado.fila(e.cnpj).ultimo = 40;
  await e.buscar(); // 656: a fila está no 40
  await passarHoras();
  const r = await e.buscar();
  assert.equal(r.documentosNovos, 12);
  assert.equal(r.lacunas, 28);
  const id = (await e.lista()).notas[0].id;
  const x = await e.ok('POST', '/api/nfe/recebidas/buscar-sefaz', { documentoId: id });
  assert.equal(x.resultado.status, 'concluido');
  for (let i = 0; i < 5; i++) await e.ok('POST', '/api/nfe/recebidas/buscar-sefaz', { documentoId: id });
  const limite = await e.api('POST', '/api/nfe/recebidas/buscar-sefaz', { documentoId: id });
  assert.equal(limite.status, 429, 'para antes do limite de 20 da SEFAZ'); assert.equal(limite.body.codigo, 'SEFAZ_ESPERA');
  assert.ok(e.pedidos().filter((p) => p.tipo !== 'distNSU').length <= 20);
  for (let h = 0; h < 3; h++) { await passarHoras(); await e.buscar(); }
  assert.equal((await e.lista()).total, 40, 'todas chegaram, aos poucos');
  assert.equal((await e.estado()).notasPorBuscar, 0);
});

test('Ciência automática: só com a opção ligada, só nas notas sem manifestação e uma vez por nota', async () => {
  const e = await empresa({ cienciaAutomatica: true });
  sefaz.novaNota(e.cnpj, { numero: 1, autorizadaEm: Date.now() - DIA });
  sefaz.novaNota(e.cnpj, { numero: 2, autorizadaEm: Date.now() - 30 * DIA }); // fora dos 10 dias da Ciência
  const r = await e.buscar();
  assert.equal(r.manifestacoesAtualizadas, 1);
  assert.deepEqual((await e.lista()).notas.map((n) => n.situacao).sort(), ['ciencia', 'sem_manifestacao']);
  await passarHoras(); await e.buscar();
  const minhas = sefaz.estado.eventosRecebidos.filter((x) => sefaz.estado.fila(e.cnpj).docs.some((d) => d.chave === x.chave));
  assert.equal(minhas.length, 1); assert.equal(minhas[0].tipo, '210210');
  const sem = await empresa();
  sefaz.novaNota(sem.cnpj, { numero: 1 });
  assert.equal((await sem.buscar()).manifestacoesAtualizadas, 0, 'desligada: nada é registrado sozinho');
});

test('SEFAZ fora do ar, parada ou recusando o certificado: mensagem clara, sem perder a sequência nem bloquear o CNPJ', async () => {
  const e = await empresa();
  sefaz.novaNota(e.cnpj, { numero: 1 });
  sefaz.estado.falhas.push('paralisado');
  const p = await e.api('POST', '/api/nfe/recebidas/atualizar', {});
  assert.equal(p.status, 503); assert.match(p.body.erro, /parado/);
  await passarHoras(0.5);
  sefaz.estado.falhas.push({ cStat: 284, motivo: 'Rejeicao: Certificado Transmissor revogado' });
  const c = await e.api('POST', '/api/nfe/recebidas/atualizar', {});
  assert.equal(c.status, 422); assert.match(c.body.erro, /certificado.*revogado/i);
  assert.match((await e.estado()).ultimoErro, /revogado/);
  // Certificado trocado: pode tentar na hora. Uma resposta que se perde no caminho não some com as notas.
  sefaz.estado.falhas.push('timeout_apos_processar');
  assert.equal((await e.api('POST', '/api/nfe/recebidas/atualizar', {})).status, 503);
  assert.equal((await e.buscar()).situacao, 'aguardando');
  await passarHoras(); await e.buscar(); // 656 com o NSU em que a SEFAZ ficou
  await passarHoras(); await e.buscar();
  assert.equal((await e.lista()).total, 1);
});

test('documento que chega ilegível não trava os outros e é pedido de novo', async () => {
  const e = await empresa();
  for (let i = 1; i <= 3; i++) sefaz.novaNota(e.cnpj, { numero: i });
  const doc = sefaz.estado.fila(e.cnpj).docs[1];
  doc.estragado = true;
  const r = await e.buscar();
  assert.equal(r.documentosNovos, 2);
  doc.estragado = false;
  await passarHoras(); await e.buscar();
  assert.equal((await e.lista()).total, 3);
});

test('duas buscas ao mesmo tempo fazem uma leitura só', async () => {
  const e = await empresa();
  for (let i = 1; i <= 4; i++) sefaz.novaNota(e.cnpj, { numero: i });
  const rs = await Promise.all([e.buscar(), e.buscar(), e.buscar()]);
  assert.equal(rs.reduce((s, r) => s + r.documentosNovos, 0), 4);
  assert.equal(e.pedidos().length, 1);
});

test('rodada automática: várias empresas, respeitando o intervalo de cada uma', async () => {
  const a = await empresa(); const b = await empresa();
  await b.configurar({ intervaloHoras: 24 });
  sefaz.novaNota(a.cnpj, { numero: 1 }); sefaz.novaNota(b.cnpj, { numero: 1 });
  const r = await app.ctx.nfeRecebidas.sincronizarTodas({ ateMs: Date.now() + 60_000 });
  assert.equal(r.falhas, 0, JSON.stringify(r));
  assert.equal((await a.lista()).total, 1); assert.equal((await b.lista()).total, 1);
  await passarHoras(2);
  await app.ctx.nfeRecebidas.sincronizarTodas({ ateMs: Date.now() + 60_000 });
  assert.equal(a.pedidos().length, 2); assert.equal(b.pedidos().length, 1, 'a de 24 horas ainda não');
});

test('troca da ACBr para a busca direta: desliga a ACBr, continua do mesmo ponto da fila e não repete notas', async () => {
  Object.assign(process.env, acbr.env);
  try {
    const e = await empresa({ fonte: 'acbr' });
    assert.equal((await e.estado()).fonte, 'acbr');
    for (let i = 1; i <= 3; i++) acbr.novaNota(e.cnpj, { numero: 900 + i });
    await e.buscar();
    assert.equal(acbr.estado.configuracoes.get(e.cnpj).distribuicao_automatica, true);
    // A mesma fila na SEFAZ: a ACBr já leu até o NSU dela.
    const ultimo = acbr.estado.nsu;
    acbr.estado.distribuicoes.push({ id: 'd1', status: 'concluido', ultimo_nsu: ultimo, _cnpj: e.cnpj, created_at: new Date(Date.now() - 30 * 60_000).toISOString() });
    const f = sefaz.estado.fila(e.cnpj);
    for (let i = 1; i <= ultimo; i++) f.docs.push({ nsu: i, esquema: 'resNFe_v1.01.xsd', xml: '<resNFe/>', chave: null });
    f.ultimo = ultimo; f.esperaAte = sefaz.estado.agora() + 30 * 60_000;

    const r = await e.configurar({ fonte: 'sefaz' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.estado.fonte, 'sefaz');
    assert.equal(acbr.estado.configuracoes.get(e.cnpj).distribuicao_automatica, false, 'a ACBr parou de consultar este CNPJ');
    assert.equal(acbr.estado.configuracoes.get(e.cnpj).ciencia_automatica, false);
    assert.equal((await e.lista()).total, 3, 'as notas já lidas continuam');
    assert.equal((await e.buscar()).situacao, 'aguardando', 'respeita a hora da última consulta da ACBr');
    assert.equal(e.pedidos().length, 0);
    await passarHoras();
    sefaz.novaNota(e.cnpj, { numero: 950 });
    const b = await e.buscar();
    assert.equal(b.documentosNovos, 1);
    assert.deepEqual(e.pedidos().map((p) => p.valor), [ultimo], 'continuou da fila, sem voltar ao zero');
    // De volta para a ACBr: precisa da autorização de novo e o que veio direto não se repete.
    assert.equal((await e.configurar({ fonte: 'acbr', aceiteAcbr: false })).status, 422);
    assert.equal((await e.configurar({ fonte: 'acbr' })).body.estado.fonte, 'acbr');
    assert.equal(acbr.estado.configuracoes.get(e.cnpj).distribuicao_automatica, true);
    assert.equal((await e.lista()).total, 4);
  } finally { for (const c of Object.keys(acbr.env)) delete process.env[c]; }
});

test('um CNPJ, uma busca: outra conta com o mesmo CNPJ não liga a dela', async () => {
  const e = await empresa();
  const outra = await empresa({ ativar: false });
  await db().run('UPDATE prestadores SET documento_indice = (SELECT documento_indice FROM prestadores WHERE id = ?) WHERE id = ?', e.prestador, outra.prestador);
  const r = await outra.configurar();
  assert.equal(r.status, 409, JSON.stringify(r.body));
});

test('desligada: não busca; backup leva a fonte e a posição da fila', async () => {
  const e = await empresa();
  sefaz.novaNota(e.cnpj, { numero: 1 });
  await e.buscar();
  assert.equal((await e.api('PUT', '/api/nfe/recebidas/configuracao', { ativa: false })).body.estado.ativa, false);
  assert.equal((await e.estado()).fonte, 'sefaz');
  assert.equal((await e.api('POST', '/api/nfe/recebidas/atualizar', {})).status, 422);
  const u = await db().get('SELECT id FROM usuarios WHERE email = ?', e.email);
  const conteudo = await exportarConta(db(), u.id);
  const linha = (conteudo.tabelas ?? conteudo.conteudo?.tabelas).nfe_distribuicao[0];
  assert.equal(linha.fonte, 'sefaz'); assert.equal(linha.ultimo_nsu, 1);
});

test('nada vai à SEFAZ de verdade nos testes e na demonstração', () => {
  const s = criarSefaz({ ligada: false });
  assert.throws(() => s.abrir({}), /desligada/);
});

test('leitura das respostas: DOCTYPE, resposta estranha e faixa adulterada são ignorados', () => {
  assert.equal(lerDistribuicao('<!DOCTYPE x [<!ENTITY a "b">]><retDistDFeInt><cStat>138</cStat></retDistDFeInt>'), null);
  assert.equal(lerDistribuicao('<html>Manutenção</html>'), null);
  assert.equal(lerDistribuicao(''), null);
  assert.deepEqual(lacunasDe({ nsu_lacunas: '[{"de":5,"ate":2},{"de":"a","ate":9},{"de":1,"ate":3}]' }), [{ de: 1, ate: 3, vazias: 0 }]);
  assert.deepEqual(lacunasDe({ nsu_lacunas: '{quebrado' }), []);
  assert.match(montarDistribuicao({ ambiente: 'homologacao', cnpj: CNPJ, uf: '17', tipo: 'distNSU', valor: 7 }), /<tpAmb>2<\/tpAmb><cUFAutor>17<\/cUFAutor><CNPJ>11222333000181<\/CNPJ><distNSU><ultNSU>000000000000007<\/ultNSU>/);
  assert.equal(dataHoraBrasilia(new Date('2026-12-27T01:30:00Z')), '2026-12-26T22:30:00-03:00');
});
