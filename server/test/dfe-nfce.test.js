// NFC-e direto na SEFAZ, contra a SEFAZ simulada (nada sai para serviço real): pela API, do ligar ao cancelar.
process.env.NODE_ENV = 'test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { extractText, getDocumentProxy } from 'unpdf';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefazEmissaoSimulada } from './apoio/sefaz-emissao-simulada.js';

const { MODELOS } = await import('../src/dfe/modelos/index.js');
const { default: nfce } = await import('../src/dfe/modelos/nfce/index.js');
MODELOS['65'] ??= nfce;
const { criarApp } = await import('../src/app.js');
const { conferirAssinatura } = await import('../src/fiscal/assinatura.js');
const { validarXsdDfe } = await import('../src/dfe/xsd.js');
const { config } = await import('../src/config.js');
const { calcular, pagamentos, totais } = await import('../src/dfe/modelos/nfce/calculo.js');
const { gtinValido } = await import('../src/dfe/modelos/nfce/dados.js');

const PASTA_PDF = process.env.NFCE_PDF_DIR || null; // para conferir o DANFE com os olhos
const autoridade = gerarCertificadoTeste({});
let sefaz; let app;
let agoraFalso = null; // data de emissão escolhida pelo teste
const consultarCnpj = async () => ({ endereco: { cep: '77020000', municipioIbge: '1721000', logradouro: 'QUADRA 104 SUL', numero: '1', bairro: 'PLANO DIRETOR SUL' } });
const respTecAntes = config.respTec;
before(async () => {
  config.respTec = { cnpj: '11222333000181', contato: 'Suporte', email: 'suporte@exemplo.com', fone: '6330000000' };
  sefaz = await iniciarSefazEmissaoSimulada({ caPem: autoridade.caPem, caChavePem: autoridade.caChavePem });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, consultarCnpj, sefazDfe: { ...sefaz.opcoes, relogio: () => agoraFalso ?? new Date() } });
});
after(async () => { config.respTec = respTecAntes; await app.close(); await sefaz.fechar(); });

let k = 0;
const comDv = (base) => { const dv = (s) => { let soma = 0; let p = 2; for (let i = s.length - 1; i >= 0; i--) { soma += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } return soma % 11 < 2 ? 0 : 11 - (soma % 11); }; const um = base + dv(base); return um + dv(um); };
const emitenteBase = { nome: 'Mercadinho Teste Ltda', fantasia: 'Mercadinho', ie: '290000000', crt: '1', fone: '6332150000',
  endereco: { logradouro: 'Quadra 104 Sul', numero: '10', bairro: 'Plano Diretor Sul', cep: '77020000', municipioIbge: '1721000' } };

// Conta com uma empresa, o certificado dela e a NFC-e ligada.
async function empresa({ crt = '1', dados = {}, ligar = true, ambiente = 'homologacao' } = {}) {
  const n = ++k; const cnpj = comDv(`${40000000 + n}0001`); let cookie = '';
  const api = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload, remoteAddress: `198.51.100.${n}`, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}) } });
    const sc = r.headers['set-cookie']; if (sc) cookie = [sc].flat().map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, raw: r.rawPayload };
  };
  const ok = async (...a) => { const r = await api(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  await ok('POST', '/api/conta/cadastrar', { email: `nfce-${n}@exemplo.com`, senha: 'senha-segura-1' });
  await ok('PUT', '/api/perfil', { documento: cnpj, nome: `Mercadinho ${n}`, municipioIbge: '1721000', opSimpNac: '2' });
  const c = gerarCertificadoTeste({ cnpj });
  await ok('POST', '/api/certificado', { pfxBase64: c.pfx.toString('base64'), senha: c.senha, consentimento: true });
  const corpo = { ativa: true, ambiente, serie: 1, dados, emitente: { ...emitenteBase, crt } };
  if (ligar) await ok('PUT', '/api/dfe/configuracao/65', corpo);
  const criar = async (rascunho) => (await ok('POST', '/api/dfe/documentos', { modelo: '65', rascunho })).documento;
  const emitir = (id) => api('POST', `/api/dfe/documentos/${id}/emitir`, { confirmado: true });
  const emitida = async (rascunho) => { const d = await criar(rascunho); const r = await emitir(d.id); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.documento.situacao, 'emitida', JSON.stringify(r.body.documento.erros)); return r.body.documento; };
  const xml = async (id) => (await ok('GET', `/api/dfe/documentos/${id}/xml`)).toString();
  const pdf = async (id, nome) => {
    const r = await api('GET', `/api/dfe/documentos/${id}/pdf`);
    assert.equal(r.status, 200);
    if (PASTA_PDF && nome) writeFileSync(`${PASTA_PDF}/${nome}.pdf`, r.raw);
    const doc = await getDocumentProxy(new Uint8Array(r.raw));
    const { text } = await extractText(doc, { mergePages: true });
    return { paginas: doc.numPages, texto: text.replace(/\s+/g, ' ') };
  };
  const verificar = (id) => api('POST', `/api/dfe/documentos/${id}/verificar`, {});
  return { api, ok, cnpj, cert: c, criar, emitir, emitida, xml, pdf, verificar, corpo };
}

const item = (extra = {}) => ({ codigo: '001', descricao: 'Pão francês', ncm: '19059090', unidade: 'KG', quantidade: '0,350', preco: '18.90', origem: '0', csosn: '102', ...extra });
const venda = (extra = {}) => ({ itens: [item(), item({ codigo: '002', descricao: 'Caderno 96 folhas', ncm: '48202000', unidade: 'UN', quantidade: '2', preco: '12.90', desconto: '0.80', gtin: '7891234567895' })],
  pagamentos: [{ forma: '17', valor: '10.00' }, { forma: '01', recebido: '30.00' }], ...extra });
const cliente = { documento: '529.982.247-25', nome: 'Maria da Silva', endereco: { cep: '77001000', municipioIbge: '1721000', logradouro: 'Rua das Flores', numero: '12', bairro: 'Centro' } };
const tag = (xml, nome) => xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`))?.[1];
const pedidosDe = (cnpj, servico = 'autorizacao') => sefaz.estado.pedidos.filter((p) => p.servico === servico && p.chave?.slice(6, 20) === cnpj);
const campos = (r) => r.erros.map((e) => e.campo);

test('contas: centavos inteiros, rateio da entrega, troco e GTIN', () => {
  const r = { entrega: true, frete: '1.00', itens: [item({ quantidade: '0.333', preco: '3.00' }), item({ quantidade: '1', preco: '1.00' }), item({ quantidade: '1', preco: '1.00' })], pagamentos: [{ forma: '01', valor: '', recebido: '10.00' }] };
  assert.deepEqual(totais(r), { vProd: 300, vDesc: 0, vFrete: 100, vNF: 400 });
  const c = calcular({ rascunho: r, emitente: { crt: '1' }, config: {}, data: '2026-12-26' });
  assert.equal(c.itens.reduce((s, i) => s + i.vFrete, 0), 100);
  assert.equal(c.pag.troco, 600);
  // 0,1 + 0,2 sem erro de ponto flutuante; metade arredonda para cima.
  assert.equal(totais({ itens: [item({ quantidade: '1', preco: '0.10' }), item({ quantidade: '1', preco: '0.20' })] }).vNF, 30);
  assert.equal(totais({ itens: [item({ quantidade: '0.005', preco: '1.00' })] }).vProd, 1);
  assert.equal(pagamentos({ pagamentos: [{ forma: '17', valor: '' }, { forma: '04', valor: '' }] }, 100).emAberto, 2);
  assert.ok(gtinValido('7891234567895') && gtinValido('96385074') && !gtinValido('7891234567890') && !gtinValido('123'));
  // CRT 3: bases, reduções e PIS/Cofins somem em 01/03/2027.
  const i3 = item({ quantidade: '1', preco: '100.00', csosn: '', cst: '20', aliquota: '20', reducao: '50', pisCst: '01', pisAliquota: '0.65', cofinsCst: '01', cofinsAliquota: '3', ibsCst: '200', cClassTrib: '200003', ibsReducao: '100' });
  const n = calcular({ rascunho: { itens: [i3], pagamentos: [] }, emitente: { crt: '3' }, config: { baseSemIcms: 'sim' }, data: '2026-12-26' });
  assert.deepEqual(n.itens[0].icms, { vBC: 5000, vICMS: 1000 });
  assert.equal(n.itens[0].pis.vBC, 9000);
  assert.equal(n.total.vCBS, 0, 'redução de 100%');
  assert.equal(calcular({ rascunho: { itens: [i3], pagamentos: [] }, emitente: { crt: '3' }, config: {}, data: '2027-03-01' }).itens[0].pis, null);
});

test('ligar, cadastrar produto e apontar tudo o que falta no rascunho', async () => {
  const e = await empresa();
  const conf = await e.ok('GET', '/api/dfe/configuracao');
  assert.equal(conf.modelos.find((m) => m.modelo === '65').ativa, true);

  const ruim = await e.api('POST', '/api/dfe/produtos/65', { codigo: '', descricao: '', ncm: '12', gtin: '7891234567890', preco: '0' });
  assert.equal(ruim.status, 422);
  for (const c of ['codigo', 'descricao', 'ncm', 'gtin', 'preco', 'csosn']) assert.ok(ruim.body.erros.some((x) => x.campo === c), c);
  const p = (await e.ok('POST', '/api/dfe/produtos/65', item())).produto;
  assert.equal(p.csosn, '102');
  assert.equal((await e.api('POST', '/api/dfe/produtos/65', item())).status, 409);

  const d = await e.criar({ itens: [{ descricao: '', quantidade: '0', preco: '', desconto: '' }], pagamentos: [] });
  const r = await e.ok('GET', `/api/dfe/documentos/${d.id}/revisao`);
  for (const c of ['itens.0.descricao', 'itens.0.ncm', 'itens.0.unidade', 'itens.0.preco', 'itens.0.quantidade', 'itens.0.csosn', 'itens.0.origem', 'pagamentos']) assert.ok(campos(r).includes(c), c);
  assert.equal((await e.emitir(d.id)).status, 422);
  assert.equal(pedidosDe(e.cnpj).length, 0, 'nada vai à SEFAZ com dado faltando');

  const revisar = async (rascunho) => e.ok('GET', `/api/dfe/documentos/${(await e.criar(rascunho)).id}/revisao`);
  // Tocantins: R$ 2.000,00 pede o documento; R$ 200 mil não sai em NFC-e; entrega pede cliente, endereço e mesmo estado.
  const caro = (preco) => ({ itens: [item({ quantidade: '1', preco })], pagamentos: [{ forma: '17' }] });
  assert.ok(!campos(await revisar(caro('1999.99'))).includes('destinatario.documento'));
  assert.ok(campos(await revisar(caro('2000.00'))).includes('destinatario.documento'));
  assert.ok((await revisar(caro('200000.00'))).erros.some((x) => x.mensagem.includes('NF-e')));
  const entrega = campos(await revisar({ ...venda(), entrega: true, entregador: { proprio: false } }));
  for (const c of ['destinatario.documento', 'destinatario.nome', 'destinatario.endereco.cep', 'entregador.documento', 'entregador.nome']) assert.ok(entrega.includes(c), c);
  const fora = await revisar(venda({ destinatario: { ...cliente, endereco: { ...cliente.endereco, municipioIbge: '5208707' } } }));
  assert.ok(fora.erros.some((x) => x.mensagem.includes('outro estado')));
  assert.ok(campos(await revisar(venda({ destinatario: { documento: e.cnpj } }))).includes('destinatario.documento'));
  assert.ok(campos(await revisar(venda({ pagamentos: [{ forma: '01', valor: '1.00' }] }))).includes('pagamentos'));
  assert.ok(campos(await revisar(venda({ pagamentos: [{ forma: '99' }] }))).includes('pagamentos.0.descricao'));
  assert.ok(campos(await revisar(venda({ itens: [item({ csosn: '500', cfop: '5102' })] }))).includes('itens.0.cfop'));
});

test('emissão autorizada: XML no esquema, assinatura, QR Code, protocolo e DANFE', async () => {
  const e = await empresa();
  const d = await e.emitida(venda());
  assert.equal(d.valor, '31.62');
  const enviado = pedidosDe(e.cnpj)[0].xml;
  const esquema = await validarXsdDfe(enviado, nfce.xsd);
  assert.deepEqual(esquema.erros, []);
  assert.ok(conferirAssinatura(enviado, e.cert.certPem));
  const xml = await e.xml(d.id);
  assert.match(xml, /^<\?xml[^>]*\?><nfeProc [^>]*><NFe [\s\S]*<\/Signature><\/NFe><protNFe[\s\S]*<\/protNFe><\/nfeProc>$/);
  assert.equal(tag(xml, 'qrCode'), `http://homologacao.sefaz.to.gov.br/nfce/qrcode?p=${d.chaveAcesso}|3|2`);
  assert.equal(tag(xml, 'xProd'), 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL');
  assert.equal(tag(xml, 'vNF'), '31.62');
  assert.equal(tag(xml, 'vTroco'), '8.38');
  assert.equal(tag(xml, 'CFOP'), '5102');
  assert.match(xml, /<card><tpIntegra>2<\/tpIntegra><\/card>/);
  assert.match(xml, /<cEAN>SEM GTIN<\/cEAN>[\s\S]*<cEAN>7891234567895<\/cEAN>/);
  assert.match(xml, /<infRespTec><CNPJ>11222333000181</);
  assert.ok(!xml.includes('IBSCBS'), 'Simples não envia IBS/CBS em 2026');
  const { texto, paginas } = await e.pdf(d.id, 'simples');
  assert.equal(paginas, 1);
  for (const parte of ['Mercadinho Teste Ltda', 'Documento Auxiliar da Nota Fiscal de Consumidor', 'SEM VALOR FISCAL', 'Caderno 96 folhas', '31,62', 'Troco R$', '8,38', 'Pix', 'CONSUMIDOR NÃO IDENTIFICADO',
    'Consulte pela Chave de Acesso', d.chaveAcesso.slice(0, 4), d.protocolo, 'NFC-e nº 1 Série 1']) assert.ok(texto.includes(parte), parte);
});

test('CRT 3 em produção: ICMS 00 e 60, PIS/Cofins, IBS/CBS; entrega com cliente e caracteres especiais', async () => {
  const e = await empresa({ crt: '3', dados: { baseSemIcms: 'sim' }, ambiente: 'producao' });
  const trib = { csosn: '', pisCst: '01', pisAliquota: '0,65', cofinsCst: '01', cofinsAliquota: '3', ibsCst: '000', cClassTrib: '000001' };
  const nome = 'Açaí & Cia <"especial"> “curvas” — ç';
  const d = await e.emitida({ entrega: true, frete: '5.00', entregador: { proprio: true }, destinatario: cliente, informacoes: 'Obrigado & volte <sempre>',
    itens: [item({ ...trib, descricao: nome, quantidade: '1', preco: '100.00', cst: '00', aliquota: '20' }), item({ ...trib, codigo: '9', ncm: '22021000', cst: '60', cest: '0300100', quantidade: '3', preco: '7.00' })],
    pagamentos: [{ forma: '03', bandeira: '02', autorizacao: 'A1B2' }] });
  assert.equal(d.valor, '126.00');
  const enviado = pedidosDe(e.cnpj)[0].xml;
  assert.deepEqual((await validarXsdDfe(enviado, nfce.xsd)).erros, []);
  assert.ok(conferirAssinatura(enviado, e.cert.certPem));
  const xml = await e.xml(d.id);
  assert.match(xml, /<indPres>4<\/indPres><indIntermed>0<\/indIntermed>/);
  assert.match(xml, /<modFrete>3<\/modFrete><transporta><CNPJ>/);
  assert.match(xml, /<ICMS60><orig>0<\/orig><CST>60<\/CST><\/ICMS60>/);
  assert.match(xml, /<CFOP>5405<\/CFOP>/);
  assert.match(xml, /<pCBS>0\.9000<\/pCBS>/);
  assert.ok(xml.includes('Açaí &amp; Cia &lt;"especial"&gt; "curvas" - ç'));
  assert.ok(xml.includes('<tBand>02</tBand><cAut>A1B2</cAut>'));
  const { texto, paginas } = await e.pdf(d.id, 'regime-normal');
  assert.equal(paginas, 1);
  for (const parte of ['Açaí & Cia', 'CONSUMIDOR CPF: 529.982.247-25', 'Entrega:', 'TRIBUTOS MERAMENTE INFORMATIVOS', 'CBS R$', 'Acréscimo (entrega)', '126,00']) assert.ok(texto.includes(parte), parte);
  assert.ok(!texto.includes('SEM VALOR FISCAL'));

  // Emoji não entra no XML: o campo é apontado.
  const r = await e.ok('GET', `/api/dfe/documentos/${(await e.criar(venda({ itens: [item({ ...trib, cst: '00', aliquota: '20', descricao: 'Bolo 🎂' })] }))).id}/revisao`);
  assert.ok(campos(r).includes('itens.0.descricao'));
});

test('MEI: só CSOSN 102/300 e CFOP 5102', async () => {
  const e = await empresa({ crt: '4' });
  const r = await e.ok('GET', `/api/dfe/documentos/${(await e.criar(venda({ itens: [item({ csosn: '500' })] }))).id}/revisao`);
  assert.ok(campos(r).includes('itens.0.csosn') && campos(r).includes('itens.0.cfop'));
  const d = await e.emitida(venda({ itens: [item({ origem: '', csosn: '300' })], pagamentos: [{ forma: '05' }] }));
  const xml = await e.xml(d.id);
  assert.match(xml, /<ICMSSN102><orig>0<\/orig><CSOSN>300<\/CSOSN>/);
  assert.ok(!xml.includes('IBSCBS'));
});

test('datas da reforma: alíquotas de 2027 em 01/01, PIS e Cofins até 28/02 e emissão barrada em 01/03/2027', async () => {
  const e = await empresa({ crt: '3', dados: { baseSemIcms: 'sim' } });
  const trib = { csosn: '', cst: '00', aliquota: '20', pisCst: '01', pisAliquota: '0.65', cofinsCst: '01', cofinsAliquota: '3', ibsCst: '000', cClassTrib: '000001' };
  const rascunho = { itens: [item({ ...trib, quantidade: '1', preco: '100.00' })], pagamentos: [{ forma: '17' }] };
  const casos = [
    ['2026-12-31T23:59:00-03:00', ['0.1000', '0.0000', '0.9000']], ['2027-01-01T00:00:00-03:00', ['0.0500', '0.0500', '10.4000']],
    ['2027-02-28T23:59:00-03:00', ['0.0500', '0.0500', '10.4000']],
  ];
  try {
    for (const [quando, aliquotas] of casos) {
      agoraFalso = new Date(quando);
      const d = await e.emitida(rascunho);
      const xml = pedidosDe(e.cnpj).at(-1).xml;
      assert.deepEqual((await validarXsdDfe(xml, nfce.xsd)).erros, [], quando);
      assert.equal(tag(xml, 'dhEmi'), quando, quando);
      assert.deepEqual([tag(xml, 'pIBSUF'), tag(xml, 'pIBSMun'), tag(xml, 'pCBS')], aliquotas, quando);
      assert.deepEqual([tag(xml, 'vPIS'), tag(xml, 'vCOFINS')], ['0.52', '2.40'], quando);
      // Destaque de teste: não soma no total nem no que se paga.
      assert.equal(tag(xml, 'vNF'), '100.00');
      assert.equal(tag(xml, 'vPag'), '100.00');
      assert.equal(d.valor, '100.00');
    }
    agoraFalso = new Date('2027-03-01T00:00:00-03:00');
    const d = await e.criar(rascunho);
    assert.match((await e.ok('GET', `/api/dfe/documentos/${d.id}/revisao`)).erros[0].mensagem, /28\/02\/2027/);
    assert.equal((await e.emitir(d.id)).status, 422);
  } finally { agoraFalso = null; }
  assert.equal(calcular({ rascunho: nfce.normalizar(rascunho), emitente: { crt: '3' }, config: {}, data: '2027-03-01' }).itens[0].pis, null);
});

test('responsável técnico: obrigatório só em alguns estados', () => {
  const ctx = { prestador: { documento: '11222333000181' }, emitente: { ...emitenteBase, crt: '1' }, config: {}, rascunho: nfce.normalizar(venda()), em: new Date('2026-12-26T12:00:00Z'), uf: 'TO', respTec: null };
  const gerais = (uf) => nfce.validar({ ...ctx, uf }).filter((x) => x.campo === null).map((x) => x.mensagem).join();
  assert.match(gerais('TO'), /NOTAVEZ_RESPTEC_CNPJ/);
  assert.equal(gerais('SP'), '');
});

test('recusa corrigida e reenviada com o MESMO número e a MESMA chave', async () => {
  const e = await empresa();
  const d = await e.criar(venda());
  sefaz.estado.falhas.push({ cStat: 778, motivo: 'Rejeicao: Informado NCM inexistente' });
  const r = await e.emitir(d.id);
  assert.equal(r.body.documento.situacao, 'rejeitada');
  assert.equal(r.body.documento.erros[0].codigo, '778');
  assert.match(r.body.documento.erros[0].ajuda, /NCM/);
  await e.ok('PUT', `/api/dfe/documentos/${d.id}`, { rascunho: venda({ informacoes: 'corrigida' }), versao: r.body.documento.versao });
  const ok = (await e.emitir(d.id)).body.documento;
  assert.equal(ok.situacao, 'emitida');
  assert.equal(ok.numero, r.body.documento.numero);
  assert.equal(ok.chaveAcesso, r.body.documento.chaveAcesso);
});

test('sem resposta depois de autorizar: fica pendente, a verificação conclui e há uma nota só', async () => {
  const e = await empresa();
  const d = await e.criar(venda());
  sefaz.estado.falhas.push('timeout_apos_processar');
  const r = await e.emitir(d.id);
  assert.equal(r.body.documento.situacao, 'pendente');
  assert.equal((await e.emitir(d.id)).status, 409);
  const v = (await e.verificar(d.id)).body.documento;
  assert.equal(v.situacao, 'emitida');
  assert.equal(pedidosDe(e.cnpj).length, 1);
});

test('queda antes de chegar: verificar devolve para emitir de novo, com o mesmo número', async () => {
  const e = await empresa();
  const d = await e.criar(venda());
  sefaz.estado.falhas.push('timeout_sem_processar');
  const p = (await e.emitir(d.id)).body.documento;
  assert.equal(p.situacao, 'pendente');
  // Passado o tempo de espera, a SEFAZ diz que não consta.
  await app.ctx.db.run('UPDATE dfe_documentos SET enviado_em = ?, emitido_em = ? WHERE id = ?', new Date(Date.now() - 600_000).toISOString(), new Date(Date.now() - 600_000).toISOString(), d.id);
  const v = (await e.verificar(d.id)).body.documento;
  assert.equal(v.situacao, 'rejeitada');
  assert.equal(v.erros[0].codigo, 'NAO_CHEGOU');
  const ok = (await e.emitir(d.id)).body.documento;
  assert.equal(ok.situacao, 'emitida');
  assert.equal(ok.numero, p.numero);
});

test('539: número usado por outro sistema passa para o seguinte; duplo clique envia uma vez', async () => {
  const e = await empresa();
  const primeira = await e.emitida(venda());
  await e.ok('PUT', '/api/dfe/configuracao/65', { ...e.corpo });
  // Outro sistema já usou o número 2 desta série.
  const c = primeira.chaveAcesso;
  sefaz.estado.autorizadas.set(`${c.slice(0, 25)}000000002${c.slice(34, 35)}99999999${c.slice(43)}`, { xml: '', protocolo: '1', cancelada: false });
  const d = await e.criar(venda());
  const r = (await e.emitir(d.id)).body.documento;
  assert.equal(r.situacao, 'rejeitada');
  assert.equal(r.erros[0].codigo, '539');
  const ok = (await e.emitir(d.id)).body.documento;
  assert.equal(ok.situacao, 'emitida');
  assert.equal(ok.numero, 3);

  const outra = await e.criar(venda());
  const antes = pedidosDe(e.cnpj).length;
  const respostas = await Promise.all([e.emitir(outra.id), e.emitir(outra.id)]);
  assert.deepEqual(respostas.map((x) => x.status).sort(), [200, 409]);
  assert.equal(pedidosDe(e.cnpj).length, antes + 1);
});

test('cancelamento, repetição (573), recusa e clonar sem número nem chave', async () => {
  const e = await empresa();
  const d = await e.emitida(venda());
  assert.ok(Date.parse(d.limiteCancelamento) - Date.parse(d.autorizadoEm) === 30 * 60_000);
  const cancelar = (id) => e.api('POST', `/api/dfe/documentos/${id}/cancelar`, { justificativa: 'Venda desfeita <a pedido> & cliente', confirmado: true });
  sefaz.estado.falhas.push({ cStat: 501, motivo: 'Rejeicao: Prazo de cancelamento superior ao previsto' });
  const recusa = await cancelar(d.id);
  assert.equal(recusa.status, 422);
  assert.match(recusa.body.erro, /501/);
  // Sem resposta depois de registrar: repetir o pedido confirma (573), sem cancelar duas vezes.
  sefaz.estado.falhas.push('timeout_apos_processar');
  assert.equal((await cancelar(d.id)).status, 503);
  const r = await cancelar(d.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.documento.situacao, 'cancelada');
  const { texto } = await e.pdf(d.id, 'cancelada');
  assert.ok(texto.includes('CANCELADA'));

  const limpa = await e.emitida(venda());
  assert.equal((await cancelar(limpa.id)).status, 200);
  const evento = (await e.ok('GET', `/api/dfe/documentos/${limpa.id}/xml?evento=1`)).toString();
  assert.match(evento, /<procEventoNFe [\s\S]*<tpEvento>110111<\/tpEvento>[\s\S]*<retEvento[\s\S]*<cStat>135<\/cStat>/);
  assert.match(evento, /<xJust>Venda desfeita &lt;a pedido&gt; &amp; cliente<\/xJust>/);
  assert.ok(conferirAssinatura(evento.match(/<evento [\s\S]*<\/evento>/)[0], e.cert.certPem));

  const clone = (await e.ok('POST', `/api/dfe/documentos/${d.id}/clonar`, {})).documento;
  assert.equal(clone.situacao, 'rascunho');
  assert.equal(clone.numero, null);
  assert.equal(clone.chaveAcesso, null);
  assert.equal(clone.rascunho.itens.length, 2);
});
