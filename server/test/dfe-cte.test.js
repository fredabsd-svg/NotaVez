// CT-e (modelo 57) emitido direto na SEFAZ, contra a SEFAZ simulada. Nada vai à SEFAZ de verdade.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { extractText, getDocumentProxy } from 'unpdf';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefazEmissaoSimulada } from './apoio/sefaz-emissao-simulada.js';
import { conferirAssinatura } from '../src/fiscal/assinatura.js';
import { validarXsdDfe } from '../src/dfe/xsd.js';
import { digitoDaChave } from '../src/dfe/chave.js';

const { MODELOS } = await import('../src/dfe/modelos/index.js');
const { default: cte } = await import('../src/dfe/modelos/cte/index.js');
const { calcular, normalizar, peso, lerChaves, aplicar } = await import('../src/dfe/modelos/cte/dados.js');
const { FIM_REGRAS_2026 } = await import('../src/fiscal/regras/vigencia.js');
const { vigencias } = JSON.parse((await import('node:fs')).readFileSync(new URL('../src/dfe/modelos/cte/ibscbs.json', import.meta.url), 'utf8'));
MODELOS['57'] ??= cte;
const { criarApp } = await import('../src/app.js');

// Relógio do app fixado em dezembro de 2026: alíquotas e regras mudam com a data de emissão.
let base = Date.parse('2026-12-10T15:00:00Z'); const inicio = Date.now();
const relogio = () => new Date(base + (Date.now() - inicio));
const PDFS = process.env.CTE_PDFS || '';

const ca = gerarCertificadoTeste({});
let app; let sefaz;
const consultarCnpj = async () => ({ razaoSocial: 'TRANSPORTADORA FICTICIA LTDA', endereco: { cep: '77000000', municipioIbge: '1721000', logradouro: 'QUADRA 104 SUL', numero: '10', bairro: 'CENTRO' } });
before(async () => {
  sefaz = await iniciarSefazEmissaoSimulada(ca);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, consultarCnpj, sefazDfe: { ...sefaz.opcoes, relogio } });
});
after(async () => { await app.close(); await sefaz.fechar(); });

let k = 0;
const comDv = (b) => { const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); }; const um = b + dv(b); return um + dv(um); };
const chaveNfe = (n, cnpj = '99999999000191') => { const b = `172612${cnpj}55001${String(n).padStart(9, '0')}1${String(10000000 + n)}`; return b + digitoDaChave(b); };
const EMITENTE = { nome: 'TRANSPORTADORA FICTICIA & FILHOS LTDA', fantasia: 'Rota Norte', ie: '290000000', crt: '1', fone: '6332150000', email: 'fiscal@exemplo.invalid',
  endereco: { logradouro: 'QUADRA 104 SUL', numero: '10', bairro: 'CENTRO', cep: '77020000', municipioIbge: '1721000' } };
const CONFIG = { rntrc: '12345678' };
const CONFIG3 = { rntrc: '12345678', icms: { cst: '00', aliqInterna: '20', aliqInterestadual: '12' } };

async function empresa({ crt = '1', dados = crt === '2' || crt === '3' ? CONFIG3 : CONFIG, ligar = true } = {}) {
  const n = ++k; const cnpj = comDv(`${52000000 + n}0001`); let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.102.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, raw: r.rawPayload };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  await ok('POST', '/api/conta/cadastrar', { email: `cte-${n}@exemplo.com`, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: `Transportadora ${n}`, municipioIbge: '1721000', opSimpNac: '2' });
  const cert = gerarCertificadoTeste({ cnpj });
  await ok('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
  const configurar = (extra = {}) => api('PUT', '/api/dfe/configuracao/57', { ativa: true, ambiente: 'homologacao', serie: 1, dados, emitente: { ...EMITENTE, crt }, ...extra });
  if (ligar) { const r = await configurar(); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  const criar = async (r) => (await ok('POST', '/api/dfe/documentos', { modelo: '57', rascunho: r })).documento;
  const emitir = (id) => api('POST', `/api/dfe/documentos/${id}/emitir`, { confirmado: true });
  const doc = async (id) => (await ok('GET', `/api/dfe/documentos/${id}`)).documento;
  const revisao = (id) => ok('GET', `/api/dfe/documentos/${id}/revisao`);
  return { api, ok, cnpj, cert, configurar, criar, emitir, doc, revisao };
}

const palmas = { logradouro: 'Rua “das Flores” & Cia', numero: '100', bairro: 'Centro <1>', cep: '77001-000', municipioIbge: '1721000' };
const araguaina = { logradouro: 'Avenida Ção', numero: 'S/N', bairro: 'Centro', cep: '77800-000', municipioIbge: '1702109' };
const goiania = { logradouro: 'Rua Goiás', numero: '5', bairro: 'Setor Central', cep: '74000-000', municipioIbge: '5208707' };
const rascunho = (extra = {}) => ({
  pagador: 'remetente', atividade: 'comercio',
  remetente: { documento: '99.999.999/0001-91', nome: 'Atacado Ção & Irmãos', ie: '29.111.111-1', endereco: palmas },
  destinatario: { documento: '529.982.247-25', nome: 'Maria <da Silva>', endereco: araguaina },
  documentos: { tipo: 'nfe', chaves: chaveNfe(1) },
  frete: { valor: '1.000,00', componentes: [{ nome: 'PEDÁGIO', valor: '50,55' }] },
  carga: { valor: '25.000,00', produto: 'Alimentos “secos”', peso: '1.500', volumes: '30' },
  ...extra,
});

const textoPdf = async (raw) => (await extractText(await getDocumentProxy(new Uint8Array(raw)), { mergePages: true })).text;
const paginasPdf = async (raw) => (await getDocumentProxy(new Uint8Array(raw))).numPages;
const tag = (xml, nome) => xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`))?.[1];
const xmlDe = async (e, id, evento = '') => (await e.api('GET', `/api/dfe/documentos/${id}/xml${evento}`)).body;
const guardar = (nome, raw) => { if (PDFS) { mkdirSync(PDFS, { recursive: true }); writeFileSync(`${PDFS}/${nome}.pdf`, raw); } };
const esquema = async (xml) => { const r = await validarXsdDfe(xml, cte.xsd); assert.ok(r.valido, r.erros.join('\n')); };

test('ligar: RNTRC obrigatório; regime normal precisa do ICMS da configuração; empresa sem inscrição não liga', async () => {
  const e = await empresa({ crt: '3', dados: {}, ligar: false });
  let r = await e.configurar();
  assert.equal(r.status, 422);
  assert.deepEqual(r.body.erros.map((x) => x.campo).sort(), ['icms.cst', 'rntrc']);
  r = await e.configurar({ dados: { rntrc: '12345678', icms: { cst: '20' } } });
  assert.deepEqual(r.body.erros.map((x) => x.campo).sort(), ['icms.aliqInterestadual', 'icms.aliqInterna', 'icms.reducao']);
  r = await e.configurar({ dados: CONFIG, emitente: { ...EMITENTE, ie: 'ISENTO' } });
  assert.ok(r.body.erros.some((x) => x.campo === 'emitente.ie'));
  r = await e.configurar({ dados: CONFIG3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.modelos.find((m) => m.modelo === '57').dados.icms.aliqInterna, '20.00');
});

test('rascunho incompleto: nada quebra e cada falta vem no seu campo', async () => {
  const e = await empresa();
  const d = await e.criar({ pagador: 'outro', documentos: { chaves: '123' }, carga: { peso: 'muito' }, frete: { componentes: [{ nome: 'GRIS' }] } });
  assert.equal(d.valor, '0.00');
  const campos = (await e.revisao(d.id)).erros.map((x) => x.campo);
  for (const c of ['remetente.documento', 'destinatario.documento', 'outro.documento', 'documentos.chaves', 'frete.valor', 'frete.componentes.0.valor', 'carga.valor', 'carga.produto', 'carga.peso']) assert.ok(campos.includes(c), c);
  assert.equal((await e.emitir(d.id)).status, 422);
  // Parte pela metade: os erros apontam o endereço.
  const m = await e.criar(rascunho({ destinatario: { documento: '111', nome: 'A' }, documentos: { chaves: [chaveNfe(1), chaveNfe(1), chaveNfe(2, '11444777000161')] } }));
  const er = (await e.revisao(m.id)).erros;
  for (const c of ['destinatario.documento', 'destinatario.nome', 'destinatario.endereco.logradouro', 'destinatario.endereco.municipioIbge']) assert.ok(er.some((x) => x.campo === c), c);
  assert.match(er.filter((x) => x.campo === 'documentos.chaves').map((x) => x.mensagem).join(' '), /repetida.*emitentes diferentes/s);
});

test('contas em centavos, peso, chaves coladas, CFOP e tomador', () => {
  assert.equal(aplicar(105055, '12.00'), 12607);
  assert.equal(aplicar(50, '1.00'), 1); // meio centavo sobe
  assert.equal(aplicar(105055 - 12607, '0.9000'), 832);
  assert.deepEqual(['1.500', '1500,5', '1.5000', '12,25 kg', '1.234.567,1234', 'abc'].map(peso), ['1500.0000', '1500.5000', '1.5000', '12.2500', '1234567.1234', 'abc']);
  assert.equal(peso(peso('1,125')), '1.1250');
  assert.deepEqual(lerChaves(`${chaveNfe(1).replace(/(.{4})/g, '$1 ')}\n${chaveNfe(2)}${chaveNfe(3)}`), [chaveNfe(1), chaveNfe(2), chaveNfe(3)]);
  const ctx = (r, crt = '3', uf = 'TO', em = '2026-12-10T15:00:00Z') => calcular({ rascunho: normalizar(r), emitente: { crt }, config: { icms: { cst: '00', aliqInterna: '20.00', aliqInterestadual: '12.00' } }, uf, em: new Date(em) });
  assert.equal(ctx(rascunho()).cfop, '5353');
  assert.equal(ctx(rascunho({ atividade: 'industria', destinatario: { documento: '52998224725', nome: 'Ana', endereco: goiania } })).cfop, '6352');
  assert.equal(ctx(rascunho({ pagador: 'destinatario' })).cfop, '5357');
  assert.equal(ctx(rascunho({ documentos: { tipo: 'declaracao', declaracao: { descricao: 'x' } } })).cfop, '5359');
  assert.equal(ctx(rascunho({ icms: { cst: '60' } })).cfop, '5360');
  const fora = ctx(rascunho(), '3', 'GO');
  assert.equal(fora.cfop, '5932');
  assert.equal(fora.imp.grupo, 'ICMSOutraUF');
  assert.equal(fora.imp.pICMS, '', 'a alíquota do estado de origem tem de ser informada na nota');
  assert.equal(ctx(rascunho(), '4').imp.grupo, 'ICMSSN');
  assert.equal(ctx(rascunho(), '4').ibs, null);
  const red = ctx(rascunho({ icms: { cst: '20', reducao: '20', beneficio: 'TO810001' } }));
  assert.deepEqual([red.imp.vBC, red.imp.vICMS, red.imp.vICMSDeson], [84044, 16809, 4202]);
  // Desde 01/01/2027 destacam-se as alíquotas de 2027, sem cobrança: o total só soma IBS e CBS a partir de 01/03/2027.
  for (const [dia, uf, mun, cbs] of [['2026-12-31', '0.1000', '0.0000', '0.9000'], ['2027-01-01', '0.0500', '0.0500', '10.4000'], ['2027-02-28', '0.0500', '0.0500', '10.4000']]) {
    const x = ctx(rascunho(), '3', 'TO', `${dia}T15:00:00Z`);
    assert.deepEqual([x.data, x.ibs.pIBSUF, x.ibs.pIBSMun, x.ibs.pCBS, x.vTotDFe], [dia, uf, mun, cbs, 105055], dia);
  }
  const mar = ctx(rascunho(), '3', 'TO', '2027-03-01T15:00:00Z');
  assert.deepEqual([mar.data, mar.ibs.pIBSUF, mar.ibs.pIBSMun, mar.ibs.pCBS], ['2027-03-01', '0.0500', '0.0500', '10.4000']);
  assert.equal(mar.vTotDFe, 105055 + mar.ibs.vIBS + mar.ibs.vCBS);
  assert.equal(vigencias.filter((v) => !v.somaNoTotal).at(-1).ate, FIM_REGRAS_2026, 'a tabela acompanha a data da virada registrada no projeto');
});

test('revisão sem pendências avisa do MDF-e; a lista mostra quem paga o frete', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  const rv = await e.revisao(d.id);
  assert.deepEqual(rv.erros, []);
  assert.match(rv.avisos.join(' '), /emita o MDF-e/);
  assert.equal(d.valor, '1050.55');
  assert.equal(d.destinatario.nome, 'Atacado Ção & Irmãos', 'a lista mostra quem paga o frete');
});

test('emissão: XML no esquema, assinatura, QR Code, protocolo e DACTE; emoji apontado, & < > ç e aspas escapados', async () => {
  const e = await empresa();
  const ruim = await e.criar(rascunho({ observacao: 'entregar 🚚 cedo' }));
  assert.equal((await e.revisao(ruim.id)).erros[0].campo, 'observacao');
  const d = await e.criar(rascunho({ remetente: { documento: '99999999000191', nome: 'Atacado Ção & Irmãos', ie: '291111111', endereco: palmas }, observacao: 'Carga “frágil” & <cuidado>' }));
  const r = await e.emitir(d.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.documento.situacao, 'emitida', JSON.stringify(r.body.documento.erros));
  const doc = r.body.documento;
  const xml = await xmlDe(e, d.id);
  const assinado = xml.match(/<CTe[\s\S]*<\/CTe>/)[0];
  await esquema(assinado);
  assert.ok((await validarXsdDfe(xml.replace(/^<\?xml[^>]*\?>/, ''), { pasta: 'cte', raiz: 'procCTe_v4.00.xsd' })).valido);
  assert.ok(conferirAssinatura(assinado, e.cert.certPem));
  assert.match(assinado, /<\/infCTeSupl><Signature/);
  assert.equal(tag(xml, 'qrCodCTe'), `https://dfe-portal.svrs.rs.gov.br/cte/qrCode?chCTe=${doc.chaveAcesso}&amp;tpAmb=2`);
  assert.match(xml, /<protCTe[\s\S]*<nProt>\d{15}<\/nProt>/);
  assert.equal(tag(xml, 'CFOP'), '5353');
  assert.match(xml, /<ICMSSN><CST>90<\/CST><indSN>1<\/indSN><\/ICMSSN>/);
  assert.ok(!xml.includes('<IBSCBS>'));
  assert.equal(tag(xml, 'vTPrest'), '1050.55');
  assert.equal(tag(xml, 'vTotDFe'), '1050.55');
  assert.equal(xml.match(/<xNome>CTE EMITIDO EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL<\/xNome>/g).length, 2);
  assert.match(xml, /Rua "das Flores" &amp; Cia/);
  assert.match(xml, /<qCarga>1500\.0000<\/qCarga>/);
  assert.match(xml, /<rodo><RNTRC>12345678<\/RNTRC><\/rodo>/);
  // O pedido vai compactado, como o serviço da 4.00 exige.
  const p = cte.pedidoAutorizacao(assinado);
  assert.equal(gunzipSync(Buffer.from(p.corpo.match(/>([^<]+)</)[1], 'base64')).toString(), assinado);
  assert.match(p.acao, /CTeRecepcaoSincV4\/cteRecepcao$/);
  const pdf = await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`);
  guardar('simples', pdf.raw);
  const t = await textoPdf(pdf.raw);
  for (const s of ['DACTE', 'RODOVIÁRIO', doc.chaveAcesso.match(/.{4}/g).join(' '), doc.protocolo, 'SEM VALOR FISCAL', 'Simples Nacional', '1.050,55', 'PEDÁGIO', '50,55', '25.000,00', 'TRANSPORTADORA FICTICIA & FILHOS', 'Carga "frágil" & <cuidado>', 'RNTRC', chaveNfe(1), '5353']) assert.ok(t.includes(s), `${s} não está no DACTE`);
  assert.ok(!t.includes('CANCELAD'));
  assert.equal(await paginasPdf(pdf.raw), 1);
});

test('regime normal: ICMS, DIFAL para não contribuinte de outro estado e IBS/CBS; toma4, expedidor e recebedor', async () => {
  const e = await empresa({ crt: '3' });
  const parte = (documento, nome, endereco, ie) => ({ documento, nome, endereco, ie });
  const r = rascunho({ pagador: 'outro', atividade: '', outro: parte('11444777000161', 'Compradora Sem Inscrição S/A', goiania, ''),
    destinatario: parte('52998224725', 'João', goiania), expedidor: parte('99999999000191', 'Depósito', palmas, '291111111'), recebedor: parte('52998224725', 'João', goiania) });
  const d = await e.criar(r);
  let rv = await e.revisao(d.id);
  assert.deepEqual(rv.erros.map((x) => x.campo).sort(), ['difal.aliqInterna', 'difal.fcp']);
  await e.ok('PUT', `/api/dfe/documentos/${d.id}`, { rascunho: { ...r, difal: { aliqInterna: '19', fcp: '2' } }, versao: d.versao });
  const x = await e.emitir(d.id);
  assert.equal(x.body.documento?.situacao, 'emitida', JSON.stringify(x.body));
  const xml = await xmlDe(e, d.id);
  await esquema(xml.match(/<CTe[\s\S]*<\/CTe>/)[0]);
  assert.equal(tag(xml, 'CFOP'), '6357');
  assert.equal(tag(xml, 'indIEToma'), '9');
  assert.match(xml, /<toma4><toma>4<\/toma><CNPJ>11444777000161<\/CNPJ>/);
  assert.match(xml, /<ICMS00><CST>00<\/CST><vBC>1050\.55<\/vBC><pICMS>12\.00<\/pICMS><vICMS>126\.07<\/vICMS><\/ICMS00>/);
  assert.match(xml, /<pICMSUFFim>19\.00<\/pICMSUFFim><pICMSInter>12\.00<\/pICMSInter><vFCPUFFim>21\.01<\/vFCPUFFim><vICMSUFFim>73\.53<\/vICMSUFFim>/);
  // Base do IBS/CBS sem o ICMS, o diferencial e o FCP: 1.050,55 - 126,07 - 73,53 - 21,01 = 829,94.
  assert.match(xml, /<gIBSCBS><vBC>829\.94<\/vBC><gIBSUF><pIBSUF>0\.1000<\/pIBSUF><vIBSUF>0\.83<\/vIBSUF>/);
  assert.equal(tag(xml, 'vCBS'), '7.47');
  const pdf = (await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`)).raw;
  guardar('normal', pdf);
  const t = await textoPdf(pdf);
  for (const s of ['EXPEDIDOR', 'RECEBEDOR', 'Compradora Sem Inscrição', '126,07', '829,94', 'DIFAL', '73,53', '6357']) assert.ok(t.includes(s), s);
});

test('recusa corrigida e reenviada com o MESMO número e a MESMA chave; 539 pula o número', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  sefaz.estado.falhas.push({ cStat: 232, motivo: 'Rejeicao: IE do destinatario nao informada' });
  let r = (await e.emitir(d.id)).body.documento;
  assert.equal(r.situacao, 'rejeitada');
  assert.match(r.erros[0].ajuda, /destinatário/);
  const { numero, chaveAcesso } = r;
  r = (await e.emitir(d.id)).body.documento;
  assert.equal(r.situacao, 'emitida');
  assert.deepEqual([r.numero, r.chaveAcesso], [numero, chaveAcesso]);
  // Número usado por outro sistema.
  const b = await e.criar(rascunho());
  const fora = `17${chaveAcesso.slice(2, 25)}${String(numero + 1).padStart(9, '0')}1999999990`;
  sefaz.estado.autorizadas.set(fora, { protocolo: '317000000000001', cancelada: false });
  r = (await e.emitir(b.id)).body.documento;
  assert.equal(r.situacao, 'rejeitada');
  assert.equal(r.numero, null);
  assert.equal(r.erros[0].codigo, '539');
  r = (await e.emitir(b.id)).body.documento;
  assert.equal(r.situacao, 'emitida');
  assert.equal(r.numero, numero + 2);
});

test('sem resposta: depois de autorizar fica pendente e uma consulta conclui; antes de chegar, reenvia o mesmo XML; duplo clique envia uma vez', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  sefaz.estado.falhas.push('timeout_apos_processar');
  let r = (await e.emitir(d.id)).body.documento;
  assert.equal(r.situacao, 'pendente');
  assert.equal((await e.emitir(d.id)).status, 409);
  r = (await e.ok('POST', `/api/dfe/documentos/${d.id}/verificar`, {})).documento;
  assert.equal(r.situacao, 'emitida');
  const envios = () => sefaz.estado.pedidos.filter((p) => p.modelo === '57' && p.servico === 'autorizacao' && p.chave === r.chaveAcesso).length;
  assert.equal(envios(), 1);

  const b = await e.criar(rascunho());
  sefaz.estado.falhas.push('timeout_sem_processar');
  r = (await e.emitir(b.id)).body.documento;
  assert.equal(r.situacao, 'pendente');
  const chave = r.chaveAcesso;
  await app.ctx.db.run('UPDATE dfe_documentos SET enviado_em = ? WHERE id = ?', new Date(Date.now() - 10 * 60_000).toISOString(), b.id);
  r = (await e.ok('POST', `/api/dfe/documentos/${b.id}/verificar`, {})).documento;
  assert.equal(r.situacao, 'emitida', JSON.stringify(r.erros));
  assert.equal(r.chaveAcesso, chave);

  const c = await e.criar(rascunho());
  const [u, v] = await Promise.all([e.emitir(c.id), e.emitir(c.id)]);
  assert.deepEqual([u.status, v.status].sort(), [200, 409]);
  assert.equal(sefaz.estado.pedidos.filter((p) => p.servico === 'autorizacao' && p.chave === (u.body.documento ?? v.body.documento).chaveAcesso).length, 1);
});

test('cancelamento: recusado, registrado, repetido; evento no esquema; DACTE marcado; clonar não copia número nem chave', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  const emitida = (await e.emitir(d.id)).body.documento;
  const cancelar = () => e.api('POST', `/api/dfe/documentos/${d.id}/cancelar`, { justificativa: 'Frete lançado com valor errado & refeito', confirmado: true });
  assert.ok(Date.parse(emitida.limiteCancelamento) - Date.parse(emitida.autorizadoEm) === 168 * 3600_000);
  sefaz.estado.falhas.push({ cStat: 528, motivo: 'Rejeicao: Vedado cancelamento se existir MDF-e autorizado' });
  let r = await cancelar();
  assert.equal(r.status, 422);
  assert.match(r.body.erro, /MDF-e/);
  r = await cancelar();
  assert.equal(r.body.documento.situacao, 'cancelada', JSON.stringify(r.body));
  assert.equal((await cancelar()).status, 409);
  const evento = await xmlDe(e, d.id, '?evento=1');
  const env = evento.match(/<eventoCTe[\s\S]*<\/eventoCTe>/)[0];
  const xsd = await validarXsdDfe(env, { pasta: 'cte', raiz: 'eventoCTe_v4.00.xsd' });
  assert.ok(xsd.valido, xsd.erros.join('\n'));
  assert.ok((await validarXsdDfe(env, { pasta: 'cte', raiz: 'evCancCTe_v4.00.xsd', trecho: 'evCancCTe' })).valido);
  assert.ok(conferirAssinatura(env, e.cert.certPem));
  const pdf = (await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`)).raw;
  guardar('cancelado', pdf);
  assert.match(await textoPdf(pdf), /CANCELADA/);
  // Pedido repetido que já estava registrado na SEFAZ (573/631) conta como feito.
  const f = await e.criar(rascunho());
  const x = (await e.emitir(f.id)).body.documento;
  sefaz.estado.autorizadas.get(x.chaveAcesso).cancelada = true;
  r = await e.api('POST', `/api/dfe/documentos/${f.id}/cancelar`, { justificativa: 'Pedido repetido sem resposta', confirmado: true });
  assert.equal(r.body.documento.situacao, 'cancelada', JSON.stringify(r.body));
  const copia = (await e.ok('POST', `/api/dfe/documentos/${d.id}/clonar`, {})).documento;
  assert.deepEqual([copia.numero, copia.chaveAcesso, copia.situacao, copia.valor], [null, null, 'rascunho', '1050.55']);
});

test('muitas NF-e e observação longa: folhas adicionais sem perder nada; declaração no lugar da nota', async () => {
  const e = await empresa({ crt: '4' });
  const chaves = Array.from({ length: 150 }, (_, i) => chaveNfe(100 + i));
  const d = await e.criar(rascunho({ documentos: { tipo: 'nfe', chaves }, observacao: `${'instrução de entrega '.repeat(70)}FIMDAOBS`,
    frete: { valor: '9.000,00', componentes: Array.from({ length: 14 }, (_, i) => ({ nome: `TAXA ${i + 1}`, valor: '1,01' })) } }));
  assert.equal((await e.emitir(d.id)).body.documento.situacao, 'emitida');
  const pdf = (await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`)).raw;
  guardar('muitas-notas', pdf);
  assert.ok(await paginasPdf(pdf) >= 3);
  const t = await textoPdf(pdf);
  for (const c of chaves) assert.ok(t.includes(c), c);
  assert.ok(t.includes('FIMDAOBS') && t.includes('TAXA 14') && t.includes('9.014,14'));

  const dec = await e.criar(rascunho({ documentos: { tipo: 'declaracao', declaracao: { descricao: 'Declaração de conteúdo', numero: '45', data: '2026-12-09', valor: '300,00' } } }));
  const r = (await e.emitir(dec.id)).body.documento;
  assert.equal(r.situacao, 'emitida', JSON.stringify(r.erros));
  const xml = await xmlDe(e, dec.id);
  assert.match(xml, /<infOutros><tpDoc>00<\/tpDoc><descOutros>Declaração de conteúdo<\/descOutros><nDoc>45<\/nDoc><dEmi>2026-12-09<\/dEmi><vDocFisc>300\.00<\/vDocFisc><\/infOutros>/);
  await esquema(xml.match(/<CTe[\s\S]*<\/CTe>/)[0]);
});

test('virada de 01/03/2027: até 28/02 emite sem somar IBS e CBS; de 01/03 em diante o app pede atualização', async () => {
  const simples = await empresa();
  const mei = await empresa({ crt: '4' });
  const normal = await empresa({ crt: '3' });
  const [a, b, c] = [await simples.criar(rascunho()), await mei.criar(rascunho()), await normal.criar(rascunho())];
  const antes = base;
  try {
    for (const [dia, cbs] of [['2026-12-31', '0.9000'], ['2027-01-01', '10.4000'], ['2027-02-28', '10.4000']]) {
      base = Date.parse(`${dia}T15:00:00Z`);
      assert.deepEqual((await simples.revisao(a.id)).erros, [], dia);
      const d = await normal.criar(rascunho());
      assert.equal((await normal.emitir(d.id)).body.documento.situacao, 'emitida', dia);
      const x = await xmlDe(normal, d.id);
      assert.deepEqual([tag(x, 'dhEmi').slice(0, 10), tag(x, 'pCBS'), tag(x, 'vTotDFe')], [dia, cbs, tag(x, 'vTPrest')], dia);
    }
    // Passada a virada, a base para todos os documentos até o app ganhar as regras de 2027.
    base = Date.parse('2027-03-01T15:00:00Z');
    for (const [e, d] of [[simples, a], [mei, b], [normal, c]]) {
      assert.match((await e.revisao(d.id)).erros.map((x) => x.mensagem).join(' '), /vão até 28\/02\/2027\. Atualize o app/);
      assert.equal((await e.emitir(d.id)).status, 422);
    }
  } finally { base = antes; }
});
