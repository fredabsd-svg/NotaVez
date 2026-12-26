// NFCom (modelo 62) emitida direto na SEFAZ, contra a SEFAZ simulada. Nada vai à SEFAZ de verdade.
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
const { default: nfcom } = await import('../src/dfe/modelos/nfcom/index.js');
const { calcular } = await import('../src/dfe/modelos/nfcom/calculo.js');
const { linhaDigitavelValida } = await import('../src/dfe/modelos/nfcom/dados.js');
const { barrasDoBoleto } = await import('../src/dfe/modelos/nfcom/danfe.js');
MODELOS['62'] ??= nfcom;
const { criarApp } = await import('../src/app.js');

// Relógio do app fixado em dezembro de 2026 (as alíquotas e as regras mudam com a data de emissão).
let base = Date.parse('2026-12-10T15:00:00Z'); const inicio = Date.now();
const relogio = () => new Date(base + (Date.now() - inicio));
const PDFS = process.env.NFCOM_PDFS || '';

const ca = gerarCertificadoTeste({});
let app; let sefaz;
const consultarCnpj = async () => ({ razaoSocial: 'PROVEDOR FICTICIO LTDA', endereco: { cep: '77000000', municipioIbge: '1721000', logradouro: 'QUADRA 104 SUL', numero: '10', bairro: 'CENTRO' } });
before(async () => {
  sefaz = await iniciarSefazEmissaoSimulada(ca);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, consultarCnpj, sefazDfe: { ...sefaz.opcoes, relogio } });
});
after(async () => { await app.close(); await sefaz.fechar(); });

let k = 0;
const comDv = (b) => { const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); }; const um = b + dv(b); return um + dv(um); };
const CONFIG3 = { pisCst: '01', pisAliquota: '0,65', cofinsCst: '01', cofinsAliquota: '3', baseSemIcms: 'sim', fust: '1', funttel: '0,5' };
const EMITENTE = { nome: 'PROVEDOR FICTICIO LTDA', fantasia: 'Fibra & Cia', ie: '290000000', crt: '1', fone: '6332150000', email: 'fiscal@exemplo.invalid',
  endereco: { logradouro: 'QUADRA 104 SUL', numero: '10', bairro: 'CENTRO', cep: '77020000', municipioIbge: '1721000' } };

async function empresa({ crt = '1', dados = crt === '3' ? CONFIG3 : {}, ligar = true } = {}) {
  const n = ++k; const cnpj = comDv(`${41000000 + n}0001`); let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.101.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, raw: r.rawPayload };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  await ok('POST', '/api/conta/cadastrar', { email: `nfcom-${n}@exemplo.com`, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: `Provedor ${n}`, municipioIbge: '1721000', opSimpNac: '2' });
  const cert = gerarCertificadoTeste({ cnpj });
  await ok('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
  const configurar = (extra = {}) => api('PUT', '/api/dfe/configuracao/62', { ativa: true, ambiente: 'homologacao', serie: 1, dados, emitente: { ...EMITENTE, crt }, ...extra });
  if (ligar) { const r = await configurar(); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  const criar = async (r) => (await ok('POST', '/api/dfe/documentos', { modelo: '62', rascunho: r })).documento;
  const emitir = (id) => api('POST', `/api/dfe/documentos/${id}/emitir`, { confirmado: true });
  const doc = async (id) => (await ok('GET', `/api/dfe/documentos/${id}`)).documento;
  return { api, ok, cnpj, cert, configurar, criar, emitir, doc };
}

// Linha digitável com os três dígitos verificadores certos.
const linhaValida = (() => {
  const dv = (s) => { let soma = 0; for (let i = s.length - 1, p = 2; i >= 0; i--, p = 3 - p) { const x = Number(s[i]) * p; soma += x > 9 ? x - 9 : x; } return (10 - (soma % 10)) % 10; };
  const a = '001900000'; const b = '0123456789'; const c = '1012345678';
  return `${a}${dv(a)}${b}${dv(b)}${c}${dv(c)}4100000000009990`.slice(0, 47);
})();

const rascunho = (extra = {}) => ({
  destinatario: { documento: '529.982.247-25', nome: 'Maria da Conceição & Filhos <teste>', endereco: { cep: '77001-000', municipioIbge: '1721000', logradouro: 'Rua “das Flores”', numero: '100', bairro: 'Centro' } },
  assinante: { codigo: 'CLI000123', contrato: 'CT-2025-123', contratoInicio: '2025-03-10', terminal: '6332150000' },
  itens: [
    { codigo: 'SCM300', descricao: 'Internet fibra 300 Mega – plano residencial', cClass: '0100401', telecom: true, preco: '79,90', quantidade: '1', icms: { cst: '00', aliquota: '20' } },
    { codigo: 'LOCROT', descricao: 'Locação de roteador Wi-Fi', cClass: '0800601', telecom: false, preco: '20,00', quantidade: '1' },
  ],
  fatura: { competencia: '2026-12', vencimento: '2027-01-10', periodoInicio: '2026-12-01', periodoFim: '2026-12-31', linhaDigitavel: linhaValida, pix: '00020126580014br.gov.bcb.pix0136teste5204000053039865802BR5913PROVEDOR6006PALMAS62070503***6304ABCD' },
  informacoes: 'Obrigado & até o mês que vem.',
  ...extra,
});

const textoPdf = async (raw) => (await extractText(await getDocumentProxy(new Uint8Array(raw)), { mergePages: true })).text;
const tag = (xml, nome) => xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`))?.[1];
const xmlAutorizado = async (e, id) => (await e.api('GET', `/api/dfe/documentos/${id}/xml`)).body;
const guardar = (nome, raw) => { if (PDFS) { mkdirSync(PDFS, { recursive: true }); writeFileSync(`${PDFS}/${nome}.pdf`, raw); } };

test('ligar: o regime normal precisa dos tributos da configuração; o MEI não pode', async () => {
  const e = await empresa({ crt: '3', dados: {}, ligar: false });
  let r = await e.configurar();
  assert.equal(r.status, 422);
  const campos = r.body.erros.map((x) => x.campo);
  for (const c of ['pisCst', 'pisAliquota', 'cofinsAliquota', 'baseSemIcms', 'fust', 'funttel']) assert.ok(campos.includes(c), c);
  r = await e.configurar({ dados: CONFIG3 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.modelos.find((m) => m.modelo === '62').dados.pisAliquota, '0.65');
  const mei = await empresa({ ligar: false });
  r = await mei.configurar({ emitente: { ...EMITENTE, crt: '4' } });
  assert.equal(r.status, 422);
  assert.match(JSON.stringify(r.body), /MEI não emite NFCom/);
});

test('produtos: cClass da tabela, grupos que o app não emite e ICMS exigido no regime normal', async () => {
  const e = await empresa({ crt: '3' });
  let r = await e.api('POST', '/api/dfe/produtos/62', { codigo: 'A', descricao: 'Plano', cClass: '9999999', telecom: true, preco: '10' });
  assert.equal(r.status, 422);
  assert.deepEqual(r.body.erros.map((x) => x.campo).sort(), ['cClass', 'icms.cst']);
  r = await e.api('POST', '/api/dfe/produtos/62', { codigo: 'A', descricao: 'Cofaturado', cClass: '1300101', telecom: false });
  assert.match(r.body.erros[0].mensagem, /cofaturamento/);
  r = await e.api('POST', '/api/dfe/produtos/62', { codigo: 'A', descricao: 'Plano', cClass: '0100401', telecom: true, preco: '10,5', icms: { cst: '00', aliquota: '20' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.produto.preco, '10.50');
});

test('rascunho incompleto: nada é recusado ao salvar, e a revisão aponta campo a campo', async () => {
  const e = await empresa();
  const d = await e.criar({});
  const r = await e.ok('GET', `/api/dfe/documentos/${d.id}/revisao`);
  const campos = r.erros.map((x) => x.campo);
  for (const c of ['destinatario.documento', 'destinatario.nome', 'destinatario.endereco.cep', 'assinante.codigo', 'assinante.contrato', 'assinante.contratoInicio', 'itens', 'fatura.competencia', 'fatura.vencimento', 'fatura.linhaDigitavel']) assert.ok(campos.includes(c), c);
  assert.equal((await e.emitir(d.id)).status, 422);
  const ruim = await e.criar(rascunho({ destinatario: { ...rascunho().destinatario, nome: 'Ana 😀', indIEDest: '9' } }));
  const erros = (await e.ok('GET', `/api/dfe/documentos/${ruim.id}/revisao`)).erros;
  assert.deepEqual(erros.map((x) => x.campo), ['destinatario.nome']);
  assert.match(erros[0].mensagem, /😀/);
  assert.equal(sefaz.estado.pedidos.length, 0);
});

test('Simples Nacional: emissão autorizada, XML no esquema, assinatura, QR Code, protocolo e DANFE-COM', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  assert.equal(d.valor, '99.90');
  const rev = await e.ok('GET', `/api/dfe/documentos/${d.id}/revisao`);
  assert.deepEqual(rev.erros, []);
  assert.ok(rev.avisos.some((a) => /documento fiscal próprio/i.test(a)));
  const r = await e.emitir(d.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const n = r.body.documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  assert.equal(n.chaveAcesso.length, 44);
  assert.equal(n.chaveAcesso.slice(0, 6), '172612');
  assert.equal(n.chaveAcesso.slice(20, 22), '62');
  assert.equal(n.chaveAcesso.slice(35, 36), '0'); // site autorizador
  assert.equal(Number(n.chaveAcesso[43]), digitoDaChave(n.chaveAcesso.slice(0, 43)));
  const xml = await xmlAutorizado(e, d.id);
  const doc = xml.match(/<NFCom[\s\S]*<\/NFCom>/)[0];
  assert.deepEqual((await validarXsdDfe(xml.replace(/<\?xml[^>]*\?>/, '').replace(/<protNFCom[\s\S]*<\/protNFCom>/, '').replace(/<\/?nfcomProc[^>]*>/g, ''), nfcom.xsd)).erros, []);
  assert.ok(conferirAssinatura(doc, e.cert.certPem));
  assert.match(xml, /<protNFCom[\s\S]*<nProt>\d{15,16}<\/nProt>/);
  assert.match(doc, /<\/infNFCom><infNFComSupl><qrCodNFCom>https:\/\/dfe-portal\.svrs\.rs\.gov\.br\/nfcom\/qrCode\?chNFCom=[0-9]{44}&amp;tpAmb=2<\/qrCodNFCom><\/infNFComSupl><Signature/);
  assert.ok(doc.includes(`chNFCom=${n.chaveAcesso}&amp;tpAmb=2`));
  assert.ok(!/>\s+</.test(doc));
  assert.match(doc, /<ICMSSN><CST>90<\/CST><indSN>1<\/indSN><\/ICMSSN>/);
  assert.match(doc, /<indSemCST>1<\/indSemCST>/);
  assert.equal(doc.match(/<CFOP>/g).length, 1);
  assert.equal(tag(doc, 'CFOP'), '5307');
  assert.ok(!/<IBSCBS|<PIS>|<FUST>|<vTotDFe>/.test(doc));
  assert.equal(tag(doc, 'vNF'), '99.90');
  assert.equal(tag(doc, 'codBarras'), linhaValida);
  assert.match(doc, /Maria da Conceição &amp; Filhos &lt;teste&gt;/);
  assert.match(doc, /Rua "das Flores"/);
  // O que foi para a SEFAZ: compactado, e só na recepção.
  const envio = sefaz.estado.pedidos.filter((p) => p.chave === n.chaveAcesso);
  assert.equal(envio.length, 1);
  const pdf = await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`);
  assert.equal(pdf.status, 200);
  guardar('simples', pdf.raw);
  const texto = (await textoPdf(pdf.raw)).replace(/\s+/g, ' ');
  for (const t of ['Documento Auxiliar da Nota Fiscal de Fatura de Serviços de Comunicação Eletrônica', 'EMITIDO EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL', 'PROVEDOR FICTICIO LTDA', 'Maria da Conceição & Filhos <teste>',
    '529.982.247-25', 'CLI000123', '10/01/2027', '99,90', '12/2026', 'Protocolo de autorização', 'Consulte pela Chave de Acesso em', 'Locação de roteador Wi-Fi', 'Pix copia e cola', 'Linha digitável']) assert.ok(texto.includes(t), t);
  assert.ok(texto.includes(n.chaveAcesso.match(/.{4}/g).slice(0, 4).join(' ')));
  assert.ok(texto.includes(n.protocolo));
  assert.ok(!texto.includes('CANCELADA'));
  // Clonar não leva número nem chave; a nova nota pega o número seguinte.
  const c = (await e.ok('POST', `/api/dfe/documentos/${d.id}/clonar`, {})).documento;
  assert.equal(c.numero, null); assert.equal(c.chaveAcesso, null); assert.equal(c.rascunho.assinante.contrato, 'CT-2025-123');
  const n2 = (await e.emitir(c.id)).body.documento;
  assert.equal(n2.numero, n.numero + 1);
});

test('regime normal: ICMS, PIS, Cofins, FUST, FUNTTEL e IBS/CBS calculados em centavos', async () => {
  const e = await empresa({ crt: '3' });
  const d = await e.criar(rascunho({ fatura: { competencia: '2026-12', vencimento: '2027-01-10', semBoleto: true, formaQuitacao: 'Débito automático' } }));
  const n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  const xml = await xmlAutorizado(e, d.id);
  // 79,90: ICMS 20% = 15,98; base PIS/Cofins 63,92: 0,42 e 1,92; líquida 61,58: FUST 0,62, FUNTTEL 0,31, IBS 0,06, CBS 0,55.
  assert.match(xml, /<ICMS00><CST>00<\/CST><vBC>79.90<\/vBC><pICMS>20.00<\/pICMS><vICMS>15.98<\/vICMS><\/ICMS00>/);
  assert.match(xml, /<PIS><CST>01<\/CST><vBC>63.92<\/vBC><pPIS>0.65<\/pPIS><vPIS>0.42<\/vPIS><\/PIS>/);
  assert.match(xml, /<vCOFINS>1.92<\/vCOFINS>/);
  assert.match(xml, /<FUST><vBC>61.58<\/vBC><pFUST>1.00<\/pFUST><vFUST>0.62<\/vFUST><\/FUST>/);
  assert.match(xml, /<vFUNTTEL>0.31<\/vFUNTTEL>/);
  assert.match(xml, /<cClassTrib>000001<\/cClassTrib>/);
  assert.match(xml, /<vIBSUF>0.06<\/vIBSUF>/);
  assert.match(xml, /<vCBS>0.55<\/vCBS>/);
  assert.equal(tag(xml, 'vTotDFe'), '99.90'); // em 2026 não soma IBS e CBS
  assert.equal(tag(xml, 'codBarras'), '0'.repeat(47));
  assert.match(xml, /<infCpl>Fatura sem boleto. Forma de pagamento: Débito automático.<\/infCpl>/);
  const pdf = await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`);
  guardar('normal', pdf.raw);
  const texto = await textoPdf(pdf.raw);
  for (const t of ['15,98', 'FUNTTEL', 'CBS', 'Débito automático']) assert.ok(texto.includes(t), t);
  assert.ok(!texto.includes('Linha digitável'));
});

test('contas e datas: desconto, quantidade, dedução, benefício fiscal, CFOP e viradas de 2027', async () => {
  const ctx = (extra = {}, emitente = { crt: '3' }, data = '2026-12-10') => ({ emitente, config: nfcom.normalizarConfig(CONFIG3), uf: 'TO', data, rascunho: nfcom.normalizar(rascunho(extra)) });
  const item = (x) => ({ codigo: 'X', descricao: 'X', cClass: '0100401', telecom: true, preco: '10,00', icms: { cst: '00', aliquota: '18' }, ...x });
  let c = calcular(ctx({ itens: [item({ preco: '0,05', quantidade: '0,5' }), item({ preco: '100', quantidade: '3', desconto: '0,01' }),
    { codigo: 'D', descricao: 'Desconto de interrupção', cClass: '5900301', telecom: true, preco: '7,00', icms: { cst: '00', aliquota: '18' } }] }));
  assert.deepEqual(c.itens.map((i) => i.vProd), [3, 29999, 700]);
  assert.equal(c.total.vNF, 3 + 29999 - 700);
  assert.equal(c.total.vICMS, 1 + 5400 - 126);
  c = calcular(ctx({ itens: [item({ preco: '100', icms: { cst: '20', aliquota: '20', reducao: '50', cBenef: 'TO123456' } }), item({ preco: '50', icms: { cst: '40', aliquota: '', cBenef: '' } })] }));
  assert.deepEqual([c.itens[0].icmsCalc.vBC, c.itens[0].icmsCalc.vICMS, c.itens[0].icmsCalc.vDeson, c.total.vBC, c.total.vICMS], [5000, 1000, 1000, 5000, 1000]);
  // Desde 01/01/2027 destacam-se as alíquotas de 2027, sem cobrança; PIS e Cofins vão até 28/02/2027.
  for (const [data, cbs] of [['2026-12-31', 0.9], ['2027-01-01', 10.4], ['2027-02-28', 10.4]]) {
    c = calcular(ctx({ itens: [item({ preco: '100', icms: { cst: '40' } })] }, { crt: '3' }, data));
    assert.ok(c.itens[0].pis, data);
    assert.equal(c.total.vCBS, Math.round((10000 - c.total.vPIS - c.total.vCOFINS) * cbs / 100), data);
    assert.equal(c.vTotDFe, c.total.vNF, data);
  }
  c = calcular(ctx({ itens: [item({ preco: '100', icms: { cst: '40' } })] }, { crt: '3' }, '2027-03-01'));
  assert.equal(c.itens[0].pis, null);
  assert.equal(c.total.vCBS, 1040);
  assert.equal(c.vTotDFe, c.total.vNF + c.total.vIBSUF + c.total.vIBSMun + c.total.vCBS);
  const fora = ctx({ destinatario: { ...rascunho().destinatario, documento: '11.222.333/0001-81', indIEDest: '1', ie: '123456789', endereco: { ...rascunho().destinatario.endereco, municipioIbge: '2111300' } } });
  assert.equal(calcular(fora).itens[0].cfop, '6303');
  assert.ok(linhaDigitavelValida(linhaValida));
  assert.ok(!linhaDigitavelValida(linhaValida.slice(0, 40)));
  assert.ok(!linhaDigitavelValida(linhaValida.replace('0019', '0018')));
  assert.equal(barrasDoBoleto(linhaValida).length, 44);
  assert.equal(nfcom.limiteCancelamento('2026-12-10T12:00:00-03:00').toISOString(), '2027-01-06T02:59:59.000Z');
});

test('a partir de 01/03/2027: recusado antes de enviar, pedindo atualização, no Simples e no regime normal', async () => {
  for (const crt of ['1', '3']) {
    const e = await empresa({ crt });
    const d = await e.criar(rascunho());
    const antes = base;
    base = Date.parse('2027-03-02T15:00:00Z');
    try {
      const r = await e.emitir(d.id);
      assert.equal(r.status, 422);
      assert.match(JSON.stringify(r.body), /Atualize o app/);
    } finally { base = antes; }
  }
});

test('regime normal emitido em fevereiro de 2027: alíquotas de 2027 sem cobrança, com PIS e Cofins, aceito pelo esquema', async () => {
  const e = await empresa({ crt: '3' });
  const d = await e.criar(rascunho());
  const antes = base;
  base = Date.parse('2027-02-20T15:00:00Z');
  try {
    const n = (await e.emitir(d.id)).body.documento;
    assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
    const xml = await xmlAutorizado(e, d.id);
    assert.ok(xml.includes('<PIS>'));
    assert.equal(tag(xml, 'pCBS'), '10.4000');
    assert.equal(tag(xml, 'pIBSUF'), '0.0500');
    assert.equal(tag(xml, 'vTotDFe'), tag(xml, 'vNF')); // valores de teste: não somam no total
  } finally { base = antes; }
});

test('recusa corrigida e reenviada com o mesmo número e a mesma chave; 539 pega o número seguinte', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  sefaz.estado.falhas.push({ cStat: 213, motivo: 'Rejeicao: CNPJ-Base do Emitente difere do CNPJ-Base do Certificado Digital' });
  let n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'rejeitada');
  assert.equal(n.erros[0].codigo, '213');
  assert.match(n.erros[0].ajuda, /certificado/);
  const { numero, chaveAcesso } = n;
  n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  assert.deepEqual([n.numero, n.chaveAcesso], [numero, chaveAcesso]);
  // 539: o número seguinte já foi usado por outro sistema (mesma chave sem o código).
  const d2 = await e.criar(rascunho());
  const outra = chaveAcesso.slice(0, 25) + String(numero + 1).padStart(9, '0') + chaveAcesso.slice(34, 36) + '9999999' + '0';
  sefaz.estado.autorizadas.set(outra, { protocolo: '3172600000000999', cancelada: false, xml: '' });
  n = (await e.emitir(d2.id)).body.documento;
  assert.equal(n.situacao, 'rejeitada');
  assert.equal(n.erros[0].codigo, '539');
  n = (await e.emitir(d2.id)).body.documento;
  assert.equal(n.situacao, 'emitida');
  assert.equal(n.numero, numero + 2);
});

test('sem resposta depois de autorizar: fica pendente e a consulta conclui, sem segunda nota', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  sefaz.estado.falhas.push('timeout_apos_processar');
  let n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'pendente');
  assert.equal((await e.emitir(d.id)).status, 409);
  n = (await e.ok('POST', `/api/dfe/documentos/${d.id}/verificar`, {})).documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  assert.equal(sefaz.estado.pedidos.filter((p) => p.chave === n.chaveAcesso && p.servico === 'autorizacao').length, 1);
});

test('sem resposta antes de chegar: a SEFAZ não tem a nota e ela volta para emitir com o mesmo número', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  sefaz.estado.falhas.push('timeout_sem_processar');
  let n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'pendente');
  const { numero, chaveAcesso } = n;
  // Passado o minuto de espera, o mesmo XML é reenviado.
  await app.ctx.db.run("UPDATE dfe_documentos SET enviado_em = '2000-01-01T00:00:00.000Z' WHERE id = ?", d.id);
  n = (await e.ok('POST', `/api/dfe/documentos/${d.id}/verificar`, {})).documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  assert.deepEqual([n.numero, n.chaveAcesso], [numero, chaveAcesso]);
});

test('duplo clique em emitir envia uma vez só', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  const antes = sefaz.estado.pedidos.length;
  const [a, b] = await Promise.all([e.emitir(d.id), e.emitir(d.id)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(sefaz.estado.pedidos.length - antes, 1);
});

test('cancelamento: recusa, sucesso com XML do evento, e repetição sem cancelar duas vezes', async () => {
  const e = await empresa();
  const d = await e.criar(rascunho());
  const n = (await e.emitir(d.id)).body.documento;
  const cancelar = (justificativa = 'Cadastro do assinante errado <teste> & outros') => e.api('POST', `/api/dfe/documentos/${d.id}/cancelar`, { justificativa, confirmado: true });
  assert.equal((await cancelar('curto')).status, 422);
  sefaz.estado.falhas.push({ cStat: 220, motivo: 'Rejeicao: Vedado cancelamento apos o prazo' });
  let r = await cancelar();
  assert.equal(r.status, 422);
  assert.match(r.body.erro, /120 horas/);
  // Registrada na SEFAZ sem a resposta chegar: repetir confere (573) e marca como cancelada.
  sefaz.estado.falhas.push('timeout_apos_processar');
  r = await cancelar();
  assert.equal(r.status, 503);
  r = await cancelar();
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.documento.situacao, 'cancelada');
  assert.ok(sefaz.estado.autorizadas.get(n.chaveAcesso).cancelada);
  const ev = (await e.api('GET', `/api/dfe/documentos/${d.id}/xml?evento=1`)).body;
  const pedido = ev.match(/<eventoNFCom[\s\S]*<\/eventoNFCom>/)[0];
  assert.deepEqual((await validarXsdDfe(pedido, { pasta: 'nfcom', raiz: 'eventoNFCom_v1.00.xsd' })).erros, []);
  assert.ok(pedido.includes(`Id="ID110111${n.chaveAcesso}001"`));
  const especifica = pedido.match(/<evCancNFCom>[\s\S]*<\/evCancNFCom>/)[0].replace('<evCancNFCom>', '<evCancNFCom xmlns="http://www.portalfiscal.inf.br/nfcom">');
  assert.deepEqual((await validarXsdDfe(especifica, { pasta: 'nfcom', raiz: 'evCancNFCom_v1.00.xsd' })).erros, []);
  assert.ok(conferirAssinatura(pedido, e.cert.certPem));
  const pdf = await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`);
  guardar('cancelada', pdf.raw);
  assert.match(await textoPdf(pdf.raw), /CANCELADA/);
});

test('DANFE-COM com muitos itens e textos no limite: várias folhas, nada perdido', async () => {
  const e = await empresa({ crt: '3' });
  const itens = Array.from({ length: 80 }, (_, i) => ({ codigo: `P${i}`, descricao: `Item número ${i} ${'descrição comprida do serviço '.repeat(3)}`.slice(0, 120), cClass: '0600101', telecom: true, preco: '1,00', icms: { cst: '00', aliquota: '20' } }));
  const d = await e.criar(rascunho({ itens, informacoes: 'Aviso ao assinante. '.repeat(90) }));
  const n = (await e.emitir(d.id)).body.documento;
  assert.equal(n.situacao, 'emitida', JSON.stringify(n.erros));
  const pdf = await e.api('GET', `/api/dfe/documentos/${d.id}/pdf`);
  guardar('longa', pdf.raw);
  const texto = await textoPdf(pdf.raw);
  assert.match(texto, /Folha 1\/[2-9]/);
  assert.match(texto, /Item número 79/);
});

test('o pedido de autorização vai em GZip e Base64 com o método da NFCom', () => {
  const p = nfcom.pedidoAutorizacao('<NFCom/>');
  assert.match(p.acao, /nfcom\/wsdl\/NFComRecepcao\/nfcomRecepcao$/);
  assert.equal(gunzipSync(Buffer.from(p.corpo.match(/>([^<]+)</)[1], 'base64')).toString(), '<NFCom/>');
  assert.equal(nfcom.endereco('TO', 'producao', 'autorizacao'), 'https://nfcom.svrs.rs.gov.br/WS/NFComRecepcao/NFComRecepcao.asmx');
  assert.equal(nfcom.endereco('MG', 'homologacao', 'evento'), 'https://hnfcom.fazenda.mg.gov.br/nfcom/services/NFComRecepcaoEvento');
});
