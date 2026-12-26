// NF-e (modelo 55) emitida direto na SEFAZ, contra a SEFAZ simulada. Nada vai à SEFAZ de verdade.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { extractText, getDocumentProxy } from 'unpdf';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefazEmissaoSimulada } from './apoio/sefaz-emissao-simulada.js';

const { criarApp } = await import('../src/app.js');
const { exportarConta, validarConteudo, aplicarPlano } = await import('../src/backup/dados.js');
const { default: nfe } = await import('../src/dfe/modelos/nfe/index.js');
const { aliquotaInterestadual, calcular } = await import('../src/dfe/modelos/nfe/calculo.js');
const { digitoDaChave } = await import('../src/dfe/chave.js');

const PASTA = process.env.NFE_PDFS; // para olhar os DANFE: NFE_PDFS=/pasta node --test test/dfe-nfe.test.js
const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
let app; let sefaz; const base = Date.parse('2026-12-10T15:00:00Z'); const inicio = Date.now();
before(async () => {
  sefaz = await iniciarSefazEmissaoSimulada(cert);
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, consultarCnpj: async () => ({ razaoSocial: 'EMPRESA', endereco: {} }),
    sefazDfe: { ...sefaz.opcoes, relogio: () => new Date(base + Date.now() - inicio), respTec: { cnpj: '11444777000161', contato: 'Suporte', email: 'suporte@exemplo.com.br', fone: '6332150000' } } });
});
after(async () => { await app.close(); await sefaz.fechar(); });
const db = () => app.ctx.db;

let k = 0;
const comDv = (b) => { const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); }; const um = b + dv(b); return um + dv(um); };
const lugar = (municipioIbge, cep) => ({ logradouro: 'Rua das Flores & Cia', numero: '10', bairro: 'Centro', cep, municipioIbge });
const PALMAS = lugar('1721000', '77020000'); const GOIANIA = lugar('5208707', '74000000'); const SP = lugar('3550308', '01001000');
const EMPRESA = { documento: '11444777000161', nome: 'Comércio Ção & Irmãos Ltda', indIEDest: '1', ie: '29.111.111-1', endereco: PALMAS };
const PESSOA = { documento: '529.982.247-25', nome: 'Maria da Silva', indIEDest: '9', endereco: PALMAS };
const CAFE = { codigo: 'CAFE', descricao: 'Café torrado “especial” 500 g', gtin: '', ncm: '09012100', cest: '', unidade: 'UN', preco: '100,00', origem: '0', csosn: '102', quantidade: '10' };
const NORMAL = { ...CAFE, csosn: '', cst: '00', aliquota: '20', pisCst: '01', pisAliquota: '0,65', cofinsCst: '01', cofinsAliquota: '3', ibsCst: '000', cClassTrib: '000001' };
const venda = (extra = {}) => ({ operacao: 'venda', presenca: '9', destinatario: EMPRESA, itens: [CAFE], pagamentos: [{ forma: '17' }], transporte: { modalidade: '9' }, ...extra });
const chaveNfe = (n, cnpj = '99999999000191') => { const c = `172611${cnpj}55001${String(n).padStart(9, '0')}112345678`; return c + digitoDaChave(c); };

async function empresa({ crt = '1', dados = {}, ambiente = 'producao', uf = PALMAS } = {}) {
  const n = ++k; const cnpj = comDv(`${70000000 + n}0001`); let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.100.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, raw: r.rawPayload };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const email = `nfe-${n}@exemplo.com`;
  await ok('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: `Empresa ${n}`, municipioIbge: uf.municipioIbge, opSimpNac: '2' });
  const c = gerarCertificadoTeste({ cnpj });
  await ok('POST', '/api/certificado', { pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true });
  const emitente = { nome: 'Distribuidora Fictícia Ltda', fantasia: 'Fictícia', ie: '290000000', crt, fone: '6332150000', endereco: uf };
  const configurar = (d = dados) => api('PUT', '/api/dfe/configuracao/55', { ativa: true, emitente, ambiente, serie: 1, dados: { ...(crt === '3' || crt === '2' ? { baseSemIcms: 'sim' } : {}), ...d } });
  const r = await configurar(); assert.equal(r.status, 200, JSON.stringify(r.body));
  const usuario = (await db().get('SELECT id FROM usuarios WHERE email = ?', email)).id;
  const criar = async (x) => (await ok('POST', '/api/dfe/documentos', { modelo: '55', rascunho: x })).documento;
  const revisar = async (id) => ok('GET', `/api/dfe/documentos/${id}/revisao`);
  const emitir = async (x) => {
    const d = await criar(x); const rev = await revisar(d.id);
    assert.deepEqual(rev.erros, []);
    const q = (await ok('POST', `/api/dfe/documentos/${d.id}/emitir`, { confirmado: true })).documento;
    assert.equal(q.situacao, 'emitida', JSON.stringify(q.erros));
    const xml = (await api('GET', `/api/dfe/documentos/${d.id}/xml`)).body;
    return { ...q, xml, previa: Object.fromEntries(rev.calculado), avisos: rev.avisos };
  };
  const erros = async (x) => (await revisar((await criar(x)).id)).erros;
  return { api, ok, cnpj, usuario, configurar, criar, revisar, emitir, erros, pdf: (id) => api('GET', `/api/dfe/documentos/${id}/pdf`) };
}
const tag = (xml, nome) => xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([^<]*)</${nome}>`))?.[1];
const tags = (xml, ...nomes) => Object.fromEntries(nomes.map((n) => [n, tag(xml, n)]));
const textoPdf = async (raw) => (await extractText(await getDocumentProxy(new Uint8Array(raw)), { mergePages: true })).text;

test('venda no estado, Simples com crédito: no esquema oficial, com as frases da lei, cobrança e DANFE', async () => {
  const e = await empresa({ dados: { creditoSimples: '2,56', autorizados: '529.982.247-25', informacoes: 'Pedido sujeito a conferência' } });
  const n = await e.emitir(venda({ pedido: 'PC 123', frete: '50,00', pagamentos: [{ forma: '15' }], parcelas: [{ vencimento: '2027-01-10', valor: '500,00' }, { vencimento: '2027-02-10' }],
    transporte: { modalidade: '0', transportador: { documento: '99.999.999/0001-91', nome: 'Rápido Fictício', ie: '291111112', endereco: 'Av. JK, 100', municipioIbge: '1721000' }, placa: 'abc-1d23', placaUf: 'to', volumes: '3', especie: 'Caixas', pesoBruto: '1.500', pesoLiquido: '12,5' } }));
  assert.equal(n.numero, 1); assert.equal(n.chaveAcesso.slice(20, 22), '55'); assert.equal(n.valor, '1050.00');
  const { xml } = n;
  assert.deepEqual(tags(xml, 'mod', 'tpNF', 'idDest', 'finNFe', 'indFinal', 'indPres', 'indIntermed', 'CFOP', 'CSOSN', 'pCredSN', 'vCredICMSSN', 'vNF', 'vFrete', 'natOp'),
    { mod: '55', tpNF: '1', idDest: '1', finNFe: '1', indFinal: '0', indPres: '9', indIntermed: '0', CFOP: '5102', CSOSN: '101', pCredSN: '2.5600', vCredICMSSN: '26.88', vNF: '1050.00', vFrete: '50.00', natOp: 'VENDA DE MERCADORIA' });
  assert.match(xml, /<fat><nFat>1<\/nFat><vOrig>1050.00<\/vOrig><vDesc>0.00<\/vDesc><vLiq>1050.00<\/vLiq><\/fat><dup><nDup>001<\/nDup><dVenc>2027-01-10<\/dVenc><vDup>500.00<\/vDup><\/dup><dup><nDup>002<\/nDup><dVenc>2027-02-10<\/dVenc><vDup>550.00/);
  assert.match(xml, /<detPag><indPag>1<\/indPag><tPag>15<\/tPag><vPag>1050.00/);
  assert.match(xml, /<autXML><CPF>52998224725<\/CPF><\/autXML>/); assert.match(xml, /<xPed>PC 123/);
  assert.match(xml, /<veicTransp><placa>ABC1D23<\/placa><UF>TO<\/UF>/); assert.match(xml, /<qVol>3<\/qVol><esp>Caixas<\/esp><pesoL>12.500<\/pesoL><pesoB>1500.000/);
  assert.match(xml, /Pedido sujeito a conferência - DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.*CREDITO DE ICMS NO VALOR DE R\$ 26,88, CORRESPONDENTE A ALIQUOTA DE 2,56%/);
  assert.match(xml, /<PIS><PISOutr><CST>49/); assert.ok(!xml.includes('IBSCBS')); assert.match(xml, /<nfeProc.*<protNFe/s);
  assert.equal(n.previa['Crédito de ICMS para o cliente'], 'R$ 26,88 (2,56%)'); assert.equal(n.previa.Parcelas, '10/01/2027: R$ 500,00 · 10/02/2027: R$ 550,00');
  const p = await e.pdf(n.id); assert.equal(p.status, 200);
  const t = await textoPdf(p.raw);
  for (const x of ['DANFE', 'VENDA DE MERCADORIA', '1.050,00', n.protocolo, 'Rápido Fictício', '10/01/2027']) assert.ok(t.includes(x), x);
  if (PASTA) { mkdirSync(PASTA, { recursive: true }); writeFileSync(`${PASTA}/venda.pdf`, p.raw); }
});

test('para fora do estado: CFOP, alíquota da lei e DIFAL saem sozinhos', async () => {
  assert.deepEqual([['0', 'SP', 'TO'], ['0', 'TO', 'SP'], ['0', 'SP', 'ES'], ['0', 'MG', 'RJ'], ['1', 'SP', 'RJ'], ['5', 'ES', 'SP']].map((x) => aliquotaInterestadual(...x)), ['7', '12', '7', '12', '4', '12']);
  // Simples, consumidor de outro estado: 6108, sem DIFAL (rejeição 694 não se aplica ao Simples).
  const s = await empresa();
  let n = await s.emitir(venda({ destinatario: { ...PESSOA, endereco: GOIANIA } }));
  assert.deepEqual(tags(n.xml, 'idDest', 'indFinal', 'CFOP', 'CSOSN', 'indIEDest'), { idDest: '2', indFinal: '1', CFOP: '6108', CSOSN: '102', indIEDest: '9' });
  assert.ok(!n.xml.includes('ICMSUFDest'));
  // Regime normal: 12% para Goiás, DIFAL de 19% e FCP de 2%.
  const e = await empresa({ crt: '3' });
  assert.equal((await e.erros(venda({ destinatario: { ...PESSOA, endereco: GOIANIA }, itens: [NORMAL] })))[0].campo, 'difal.aliqInterna');
  n = await e.emitir(venda({ destinatario: { ...PESSOA, endereco: GOIANIA }, itens: [NORMAL], difal: { aliqInterna: '19', fcp: '2' } }));
  assert.deepEqual(tags(n.xml, 'pICMS', 'vICMS', 'vBCUFDest', 'pICMSInter', 'vICMSUFDest', 'vFCPUFDest', 'vICMSUFRemet'), { pICMS: '12.0000', vICMS: '120.00', vBCUFDest: '1000.00', pICMSInter: '12.00', vICMSUFDest: '70.00', vFCPUFDest: '20.00', vICMSUFRemet: '0.00' });
  // PIS e Cofins sem o ICMS na base: 880,00. IBS e CBS: 1000 - 120 - 90 - 5,72 - 26,40.
  assert.deepEqual(tags(n.xml, 'vPIS', 'vCOFINS', 'vBCIBSCBS', 'vCBS', 'vNF'), { vPIS: '5.72', vCOFINS: '26.40', vBCIBSCBS: '757.88', vCBS: '6.82', vNF: '1000.00' });
  assert.match(n.previa['Diferencial de alíquota (DIFAL)'], /R\$ 70,00 e FCP R\$ 20,00/);
  if (PASTA) writeFileSync(`${PASTA}/difal.pdf`, (await e.pdf(n.id)).raw);
  // Importado entre contribuintes: 4%, sem DIFAL, 6102.
  n = await e.emitir(venda({ destinatario: { ...EMPRESA, endereco: SP }, itens: [{ ...NORMAL, origem: '2' }] }));
  assert.deepEqual(tags(n.xml, 'pICMS', 'CFOP', 'indFinal'), { pICMS: '4.0000', CFOP: '6102', indFinal: '0' }); assert.ok(!n.xml.includes('ICMSUFDest'));
});

test('regime normal: IPI soma no total e entra na base do ICMS só para consumidor final', async () => {
  const e = await empresa({ crt: '3' }); const item = { ...NORMAL, cfop: '5101', ipiCst: '50', ipiAliquota: '10' };
  let n = await e.emitir(venda({ itens: [item] }));
  assert.deepEqual(tags(n.xml, 'CFOP', 'vIPI', 'vBC', 'vNF'), { CFOP: '5101', vIPI: '100.00', vBC: '1000.00', vNF: '1100.00' });
  n = await e.emitir(venda({ itens: [item], consumidorFinal: true }));
  assert.match(n.xml, /<ICMS00><orig>0<\/orig><CST>00<\/CST><modBC>3<\/modBC><vBC>1100.00<\/vBC><pICMS>20.0000<\/pICMS><vICMS>220.00/);
  n = await e.emitir(venda({ itens: [{ ...NORMAL, cst: '20', reducao: '50' }, { ...NORMAL, cst: '60', cest: '1709600' }, { ...NORMAL, cst: '41' }, { ...NORMAL, cst: '51' }, { ...NORMAL, cst: '90', aliquota: '10' }] }));
  assert.match(n.xml, /<ICMS20>.*<pRedBC>50.0000<\/pRedBC><vBC>500.00/); assert.match(n.xml, /<CFOP>5405/); assert.match(n.xml, /<ICMS40><orig>0<\/orig><CST>41/); assert.match(n.xml, /<ICMS51>/); assert.match(n.xml, /<ICMS90>/);
});

test('devolução de compra e de venda, conserto e brinde: finalidade, CFOP, nota de origem e sem pagamento', async () => {
  const e = await empresa();
  assert.deepEqual((await e.erros(venda({ operacao: 'devolucao_compra' }))).map((x) => x.campo), ['referencias']);
  let n = await e.emitir(venda({ operacao: 'devolucao_compra', destinatario: { ...EMPRESA, endereco: GOIANIA }, referencias: `NFe${chaveNfe(7)}`, itens: [{ ...CAFE, csosn: '900', aliquota: '12', ipiDevolvido: '15,00' }] }));
  assert.deepEqual(tags(n.xml, 'finNFe', 'tpNF', 'CFOP', 'refNFe', 'tPag', 'vPag', 'natOp', 'indPres', 'vICMS', 'vIPIDevol', 'vNF'),
    { finNFe: '4', tpNF: '1', CFOP: '6202', refNFe: chaveNfe(7), tPag: '90', vPag: '0.00', natOp: 'DEVOLUCAO DE COMPRA', indPres: '0', vICMS: '120.00', vIPIDevol: '15.00', vNF: '1015.00' });
  assert.match(n.xml, /<impostoDevol><pDevol>100.00<\/pDevol><IPI><vIPIDevol>15.00/);
  n = await e.emitir(venda({ operacao: 'devolucao_compra', referencias: [chaveNfe(8)], itens: [{ ...CAFE, csosn: '500', cest: '1709600' }] }));
  assert.equal(tag(n.xml, 'CFOP'), '5411'); assert.match(n.avisos[0], /substituição tributária/);
  n = await e.emitir(venda({ operacao: 'devolucao_venda', destinatario: PESSOA, referencias: [chaveNfe(9)] }));
  assert.deepEqual(tags(n.xml, 'tpNF', 'finNFe', 'CFOP'), { tpNF: '0', finNFe: '4', CFOP: '1202' }); assert.match(n.xml, /<PISOutr><CST>98/);
  assert.equal((await e.erros(venda({ operacao: 'outra' })))[0].campo, 'saida');
  n = await e.emitir(venda({ operacao: 'outra', saida: '915', destinatario: { ...EMPRESA, endereco: SP }, itens: [{ ...CAFE, csosn: '400' }] }));
  assert.deepEqual(tags(n.xml, 'CFOP', 'natOp', 'tPag', 'finNFe'), { CFOP: '6915', natOp: 'REMESSA PARA CONSERTO OU REPARO', tPag: '90', finNFe: '1' });
});

test('o que falta aparece no campo certo, e nada é enviado', async () => {
  const e = await empresa(); const antes = sefaz.estado.pedidos.length;
  const campos = async (x) => (await e.erros(x)).map((y) => y.campo);
  assert.deepEqual(await campos({}), ['destinatario.documento', 'destinatario.nome', 'destinatario.endereco.cep', 'destinatario.endereco.logradouro', 'destinatario.endereco.numero', 'destinatario.endereco.bairro', 'destinatario.endereco.municipioIbge', 'destinatario.indIEDest', 'itens', 'pagamentos']);
  assert.deepEqual(await campos(venda({ destinatario: { ...EMPRESA, ie: '' } })), ['destinatario.ie']);
  assert.deepEqual(await campos(venda({ destinatario: { ...EMPRESA, indIEDest: '2', ie: '', endereco: SP } })), ['destinatario.indIEDest']);
  assert.deepEqual(await campos(venda({ itens: [{ ...CAFE, cfopFixo: '6102' }] })), ['itens.0.cfopFixo']);
  assert.deepEqual(await campos(venda({ itens: [{ ...CAFE, cfopFixo: '5202' }] })), ['itens.0.cfopFixo']);
  assert.deepEqual(await campos(venda({ itens: [{ ...CAFE, csosn: '101' }] })), ['itens.0.csosn']);
  assert.deepEqual(await campos(venda({ itens: [{ ...CAFE, csosn: '500' }] })), ['itens.0.cest']);
  assert.deepEqual(await campos(venda({ pagamentos: [{ forma: '01', valor: '999,99' }] })), ['pagamentos']);
  assert.deepEqual(await campos(venda({ parcelas: [{ vencimento: '2026-12-09' }] })), ['parcelas.0.vencimento']);
  assert.deepEqual(await campos(venda({ parcelas: [{ vencimento: '2027-01-10', valor: '10,00' }, { vencimento: '2027-01-05', valor: '20,00' }] })), ['parcelas.1.vencimento', 'parcelas']);
  assert.deepEqual(await campos(venda({ referencias: [chaveNfe(1).slice(0, 43) + ((Number(chaveNfe(1)[43]) + 1) % 10)] })), ['referencias']);
  assert.equal((await e.configurar({ creditoSimples: '18' })).body.erros[0].campo, 'dados.creditoSimples');
  assert.equal(sefaz.estado.pedidos.length, antes);
});

test('carta de correção: confirma, numera, sobrevive à falta de resposta e vai no backup; a NFC-e não tem', async () => {
  const e = await empresa(); const n = await e.emitir(venda());
  const corrigir = (texto, confirmado = true) => e.api('POST', `/api/dfe/documentos/${n.id}/corrigir`, { texto, confirmado });
  assert.equal((await corrigir('Transportadora correta: Rápido Fictício', false)).status, 422);
  assert.equal((await corrigir('curto')).status, 422); assert.equal((await corrigir('Texto com emoji não vale 😀')).status, 422);
  let d = (await corrigir('Peso bruto correto: 1.500 kg & não 150 kg')).body.documento;
  assert.deepEqual(d.correcoes.map((c) => [c.sequencia, c.situacao]), [[1, 'registrada']]); assert.ok(!('xml' in d.correcoes[0]));
  const xml = (await e.api('GET', `/api/dfe/documentos/${n.id}/xml?correcao=1`)).body;
  assert.match(xml, /<procEventoNFe.*<xCorrecao>Peso bruto correto: 1.500 kg &amp; não 150 kg<\/xCorrecao><xCondUso>A Carta de Correcao e disciplinada.*data de emissao ou de saida\.<\/xCondUso>.*<retEvento/s);
  if (PASTA) writeFileSync(`${PASTA}/cce.xml`, sefaz.estado.pedidos.at(-1).xml);
  // Sem resposta, mas registrada lá: repetir usa o mesmo número e o mesmo texto, e não cria outra.
  sefaz.estado.falhas.push('timeout_apos_processar');
  assert.equal((await corrigir('Volume correto: 3 caixas')).body.codigo, 'SEFAZ_INCERTO');
  d = (await corrigir('Outro texto que não pode tomar o lugar')).body.documento;
  assert.deepEqual(d.correcoes.map((c) => [c.sequencia, c.situacao, c.texto]), [[1, 'registrada', 'Peso bruto correto: 1.500 kg & não 150 kg'], [2, 'registrada', 'Volume correto: 3 caixas']]);
  // Recusada pela SEFAZ não gasta número.
  sefaz.estado.falhas.push({ cStat: 240, motivo: 'Rejeicao: Irregularidade fiscal do emitente' });
  assert.equal((await corrigir('Uma correção que será recusada')).body.codigo, 'SEFAZ_RECUSOU');
  assert.equal((await corrigir('Agora a terceira carta vale')).body.documento.correcoes.at(-1).sequencia, 3);
  const conteudo = JSON.parse(JSON.stringify(await exportarConta(db(), e.usuario)));
  await corrigir('Quarta carta, depois do backup');
  const plano = validarConteudo(conteudo); await db().transacao(() => aplicarPlano(db(), e.usuario, plano));
  assert.equal((await e.ok('GET', `/api/dfe/documentos/${n.id}`)).documento.correcoes.length, 4, 'o backup mais velho não apaga carta registrada');
  // Cancelada: sem correção. Outra conta: nem vê.
  const outra = await empresa(); assert.equal((await outra.api('POST', `/api/dfe/documentos/${n.id}/corrigir`, { texto: 'Correção de outra conta', confirmado: true })).status, 404);
  await e.ok('POST', `/api/dfe/documentos/${n.id}/cancelar`, { confirmado: true, justificativa: 'Venda desfeita pelo cliente' });
  assert.equal((await corrigir('Correção depois de cancelada')).status, 409);
  assert.match(await textoPdf((await e.pdf(n.id)).raw), /CANCELADA/);
  await e.ok('PUT', '/api/dfe/configuracao/65', { ativa: true, ambiente: 'producao', serie: 1, dados: {} });
  const cupom = (await e.ok('POST', '/api/dfe/documentos', { modelo: '65', rascunho: { itens: [CAFE], pagamentos: [{ forma: '01' }] } })).documento;
  await e.ok('POST', `/api/dfe/documentos/${cupom.id}/emitir`, { confirmado: true });
  assert.equal((await e.api('POST', `/api/dfe/documentos/${cupom.id}/corrigir`, { texto: 'A NFC-e não tem carta', confirmado: true })).status, 422);
});

test('um cadastro de produtos só para NF-e e NFC-e; homologação leva o nome padrão; numeração à parte', async () => {
  const e = await empresa({ ambiente: 'homologacao' });
  const { quantidade, ...produto } = CAFE;
  const p = (await e.ok('POST', '/api/dfe/produtos/55', produto)).produto;
  assert.equal((await e.ok('GET', '/api/dfe/produtos/65')).produtos[0].id, p.id);
  assert.equal((await e.api('PUT', `/api/dfe/produtos/65/${p.id}`, { ...produto, preco: '120' })).status, 200);
  assert.equal((await e.ok('GET', '/api/dfe/produtos/55')).produtos[0].preco, '120.00');
  const n = await e.emitir(venda());
  assert.match(n.xml, /<dest><CNPJ>11444777000161<\/CNPJ><xNome>NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL/); assert.match(n.xml, /<xProd>Café torrado "especial" 500 g/);
});

test('datas da reforma: alíquotas de 2027 desde 01/01, PIS e Cofins até 28/02, e parada em 01/03', () => {
  const r = nfe.normalizar(venda({ itens: [NORMAL] }));
  const conta = (data) => calcular({ rascunho: r, emitente: { crt: '3' }, config: { baseSemIcms: 'sim' }, data, uf: 'TO' });
  for (const [data, cbs] of [['2026-12-31', '0.9000'], ['2027-01-01', '10.4000'], ['2027-02-28', '10.4000']]) {
    const c = conta(data); assert.equal(c.itens[0].ibscbs.cbs.p, cbs, data); assert.ok(c.total.vPIS > 0); assert.equal(c.total.vNF, 100000);
  }
  for (const uf of ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO']) {
    for (const a of ['producao', 'homologacao']) for (const s of ['autorizacao', 'consulta', 'evento']) assert.match(nfe.endereco(uf, a, s) ?? '', /^https:\/\//, `${uf} ${a} ${s}`);
  }
  assert.notEqual(nfe.endereco('TO', 'producao', 'autorizacao'), nfe.endereco('TO', 'homologacao', 'autorizacao'));
});
