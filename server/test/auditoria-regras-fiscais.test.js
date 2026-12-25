// Auditoria de 25/12/2026, frente "regras fiscais": cada teste falhava antes da correção.
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const { inicioObrigatoriedade } = await import('../src/fiscal/ibscbs.js');
const { validarRascunho } = await import('../src/fiscal/emissao.js');
const { avisoFimDasRegras } = await import('../src/fiscal/regras/vigencia.js');
const { lerXmlNfse } = await import('../src/fiscal/danfse/index.js');
const { lerPerfil } = await import('../src/routes/perfil.js');
const { buscarMunicipios, buscarServicos, municipios } = await import('../src/fiscal/tabelas.js');
const { explicar, explicarPorProcuracao } = await import('../src/fiscal/mensagens.js');
const { montarDps } = await import('../src/fiscal/dps.js');
const { validarXsd } = await import('../src/fiscal/xsd.js');

const hoje = '2026-12-25';
const empresa = { tipoDocumento: 'CNPJ', documento: '11222333000181', municipioIbge: '3550308' };
const mei = { ...empresa, opSimpNac: '2' };
const simples = { ...empresa, opSimpNac: '3', regApTribSN: '1', pTotTribSN: '6.00' };
const presumido = { ...empresa, opSimpNac: '1', cstPisCofins: '01', aliqPis: '0.65', aliqCofins: '3.00', pTotTribFed: '13.45', pTotTribEst: '0.00', pTotTribMun: '5.00' };
const nota = { competencia: '2026-12-10', valor: '10000.00', cTribNac: '010101', descricao: 'Serviço', tomador: { tipo: 'CPF', documento: '52998224725', nome: 'Cliente' }, revisar: [] };
const clientePj = { tipo: 'CNPJ', documento: '11444777000161', nome: 'Cliente Ltda', endereco: { cep: '01001000', municipioIbge: '3550308', logradouro: 'Praça da Sé', numero: '1', bairro: 'Sé' } };
const campos = (v) => v.erros.map((e) => e.campo);

test('Ato Conjunto 27/2026: Simples, locações, bens imateriais e condomínios só em 01/03/2027', () => {
  assert.equal(inicioObrigatoriedade('010101', { simples: true }), '2027-03-01');
  for (const c of ['990201', '990301', '990401']) assert.equal(inicioObrigatoriedade(c), '2027-03-01', c);
  assert.equal(inicioObrigatoriedade('990101'), '2027-01-01', 'demais fornecimentos (alínea h)');
  for (const p of [mei, simples]) {
    assert.deepEqual(validarRascunho(p, { ...nota, competencia: '2027-02-10' }, '2027-02-20').avisos, []);
  }
});

test('o aviso do fim das regras começa 60 dias antes de 01/03/2027', () => {
  assert.equal(avisoFimDasRegras('2026-12-30'), null);
  assert.deepEqual(avisoFimDasRegras('2026-12-31'), { ate: '2027-02-28', desde: '2027-03-01', jaBloqueia: false });
  assert.equal(avisoFimDasRegras('2027-03-01').jaBloqueia, true);
});

test('referências numéricas do XML são decodificadas no DANFSe', () => {
  const inf = lerXmlNfse('<NFSe><infNFSe><xLocEmi>S&#xE3;o JO&#195;O&#xA;fim &amp; cia</xLocEmi></infNFSe></NFSe>');
  assert.equal(inf.xLocEmi, 'São JOÃO\nfim & cia');
});

test('telefone incompleto da empresa: recusado no cadastro e apontado na revisão', () => {
  const corpo = { documento: '11222333000181', nome: 'Empresa', municipioIbge: '3550308', opSimpNac: '2' };
  assert.throws(() => lerPerfil({ ...corpo, fone: '3333' }), (e) => JSON.stringify(e).includes('Telefone incompleto'));
  assert.equal(lerPerfil({ ...corpo, fone: '' }).fone, null);
  assert.equal(lerPerfil({ ...corpo, fone: '(63) 3333-4444' }).fone, '6333334444');
  assert.ok(campos(validarRascunho({ ...mei, fone: '3333' }, nota, hoje)).includes('perfil.fone'));
});

test('Simples com retenção de PIS/COFINS/CSLL ou IRRF: avisa sem bloquear; INSS sozinho não avisa', () => {
  const base = { ...nota, tomador: clientePj };
  const comCsrf = validarRascunho(simples, { ...base, retencoesFederais: { pis: true, cofins: true, csll: true, valorContribuicoes: '465.00' } }, hoje);
  assert.equal(comCsrf.ok, true, JSON.stringify(comCsrf.erros));
  assert.match(comCsrf.avisos.join(' '), /não sofre retenção/);
  assert.equal(validarRascunho(simples, { ...base, retencoesFederais: { irrf: '150.00' } }, hoje).avisos.length, 1);
  assert.deepEqual(validarRascunho(simples, { ...base, retencoesFederais: { cp: '1100.00' } }, hoje).avisos, []);
});

test('município com hífen é achado pelo nome inteiro, com e sem UF', () => {
  const comHifen = municipios.filter((m) => m.nome.includes('-'));
  assert.ok(comHifen.length > 20);
  for (const m of comHifen) {
    for (const q of [m.nome, `${m.nome} - ${m.uf}`, `${m.nome}/${m.uf}`]) assert.ok(buscarMunicipios(q).some((x) => x.ibge === m.ibge), q);
  }
  assert.ok(buscarMunicipios('Palmas - TO').every((m) => m.uf === 'TO'));
  // Enquanto a UF não foi digitada, a lista continua.
  for (const q of ['Palmas -', 'Palmas - ', 'Palmas/', 'Palmas,']) assert.deepEqual(buscarMunicipios(q), buscarMunicipios('Palmas'), q);
});

test('buscar serviço por "constructor" ou "__proto__" não derruba a busca', () => {
  for (const q of ['constructor', '__proto__', 'x constructor']) assert.deepEqual(buscarServicos(q), []);
});

test('competência que não existe no calendário é recusada na revisão', () => {
  assert.ok(campos(validarRascunho(mei, { ...nota, competencia: '2026-11-31' }, hoje)).includes('competencia'));
  assert.equal(validarRascunho(mei, { ...nota, competencia: '2026-11-30' }, hoje).ok, true);
});

test('emoji no motivo da substituição é apontado antes de gastar número', () => {
  const v = validarRascunho(mei, { ...nota, substituicao: { chave: '1'.repeat(50), cMotivo: '99', xMotivo: 'valor digitado errado 😀' } }, hoje);
  assert.deepEqual(campos(v), ['substituicao']);
});

test('não optante com serviço de 2025: a nota sai sem IBS/CBS e sem exigir NBS', async () => {
  const antiga = { ...nota, competencia: '2025-12-15' };
  const v = validarRascunho(presumido, antiga, hoje);
  assert.equal(v.ok, true, JSON.stringify(v.erros));
  assert.equal(v.exigencias.ibscbs, undefined);
  const { xml } = montarDps({ tpAmb: '2', prestador: presumido, nota: antiga, pacote: v.pacote, serie: '1', nDPS: 1, dhEmi: '2026-12-25T10:00:00-03:00', verAplic: 't', contexto: v.contexto });
  assert.doesNotMatch(xml, /<IBSCBS>/);
  const xsd = await validarXsd(xml);
  assert.equal(xsd.valido, true, JSON.stringify(xsd.erros));
  assert.ok(campos(validarRascunho(presumido, { ...nota, competencia: '2026-01-01' }, hoje)).includes('ibscbs.nbs'));
});

test('recusa de alíquota e de certificado dizem o que fazer', () => {
  for (const codigo of ['E0617', 'E0635']) assert.match(explicar({ codigo }).proximoPasso, /Apague a alíquota/);
  for (const codigo of ['E0714', 'E0715', 'E0716', 'E1203', 'E1207', 'E1209']) {
    assert.match(explicarPorProcuracao({ codigo }).proximoPasso, /certificado do escritório/, codigo);
  }
});
