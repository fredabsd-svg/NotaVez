// Auditoria, frente "empresas-servidor": cadastro em lote e consulta de CNPJ.
process.env.NODE_ENV = 'test';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';

const { criarApp } = await import('../src/app.js');
const { lerLista, prepararEmpresa, lerCadastro, regimeDoTexto } = await import('../src/cadastro/lote-empresas.js');
const { criarConsultaCnpj } = await import('../src/cadastro/consulta-cnpj.js');

function cnpj(base) {
  const v = (ch) => ch.charCodeAt(0) - 48;
  const dv = (s, pesos) => { const r = [...s].reduce((t, ch, i) => t + v(ch) * pesos[i], 0) % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dv(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${base}${d1}${dv(`${base}${d1}`, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])}`;
}
const fmt = (c) => c.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\w{2})$/, '$1.$2.$3/$4-$5');
const UM = cnpj('112223330001');
const DOIS = cnpj('445556660001');
const csv = (t, nome = 'lista.csv') => ({ arquivo: { nome, base64: Buffer.from(t).toString('base64') } });

const publico = (extra = {}) => ({ razaoSocial: 'ACME COMERCIO LTDA', ativa: true, situacaoCadastral: 'ATIVA', cnae: { codigo: '6201501', descricao: 'Software' },
  endereco: { municipioIbge: '3550308' }, simples: { optante: false }, mei: { optante: false }, regimes: [], enquadramento: { opSimpNac: '1', apuracao: null, descricao: 'Não optante' }, ...extra });
const preparar = (d, entrada = {}) => prepararEmpresa({ consultarCnpj: async () => d }, { cnpj: UM, ...entrada });

test('A019: a razão social da Receita não é trocada por código, e-mail ou responsável', async () => {
  for (const titulo of ['Código da Empresa', 'E-mail da empresa', 'Nome do responsável', 'Empresa']) {
    const r = await lerLista({ texto: `${titulo};Razão Social;CNPJ\nX0042;ACME LTDA;${fmt(UM)}` });
    assert.equal(r.linhas[0].nome, 'ACME LTDA', titulo);
  }
  assert.equal((await lerLista({ texto: `Código da Empresa;CNPJ\n0042;${fmt(UM)}` })).linhas[0].nome, null);
  assert.equal((await preparar(publico(), { nome: '0042' })).perfil.nome, 'ACME COMERCIO LTDA');
});

test('A020: planilha grande é lida inteira ou recusada, nunca cortada em silêncio', async () => {
  const todos = Array.from({ length: 300 }, (_, i) => cnpj(`${String(10000000 + i)}0001`));
  const r = await lerLista(csv(`CNPJ;Observação\n${todos.map((c) => `${c};${'x'.repeat(300)}`).join('\n')}`));
  assert.equal(r.linhas.length, 300);
  await assert.rejects(lerLista(csv(`CNPJ;Obs\n${UM};${'x'.repeat(2_100_000)}`)), /não coube inteira/);
  const linhas = `<row><c t="inlineStr"><is><t>${UM}</t></is></c></row>`.repeat(20_001);
  const xlsx = zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${linhas}</sheetData></worksheet>`),
  });
  await assert.rejects(lerLista(csv(xlsx, 'g.xlsx')), /não coube inteira/);
});

test('A022: negação e nome da empresa não viram regime', async () => {
  assert.equal(regimeDoTexto('Não optante do Simples Nacional'), null);
  assert.equal(regimeDoTexto('Não é MEI'), null);
  for (const t of [`Padaria Vila Real ${fmt(UM)}`, `${fmt(UM)} Supermercado Real`, `${fmt(UM)} Não optante do Simples`]) {
    assert.equal((await lerLista({ texto: t })).linhas[0].regimeDeclarado, null, t);
  }
  for (const [t, esperado] of [['ME/EPP', 'simples'], ['- Lucro Real', 'real'], [';MEI', 'mei'], ['(Simples Nacional)', 'simples']]) {
    assert.equal((await lerLista({ texto: `${fmt(UM)} ${t}` })).linhas[0].regimeDeclarado, esperado, t);
  }
});

test('A022: planilha colada sem títulos mantém o regime da célula; "não cumulativo" não é negação', async () => {
  for (const [t, esperado] of [[`${fmt(UM)}\tPadaria Vila Real\tSimples Nacional`, 'simples'], [`${fmt(UM)};ACME LTDA;Lucro Real`, 'real'],
    [`${fmt(UM)};Supermercado Real;Rio Simples`, null], [`${fmt(UM)};MEI;Simples`, null]]) {
    assert.equal((await lerLista({ texto: t })).linhas[0].regimeDeclarado, esperado, t);
  }
  assert.equal(regimeDoTexto('Lucro Real (não cumulativo)'), 'real');
});

test('A102: só a ECF, sem informação do Simples, sugere o regime e pede confirmação', async () => {
  const chamadas = [];
  const base = { razao_social: 'ACME', codigo_municipio_ibge: 3550308, opcao_pelo_simples: null, opcao_pelo_mei: null };
  const buscar = async (url) => {
    chamadas.push(url);
    return Response.json(chamadas.length === 1 ? { ...base, regime_tributario: [{ ano: 2025, forma_de_tributacao: 'LUCRO REAL' }] } : base);
  };
  const d = await criarConsultaCnpj({ buscar })(UM);
  assert.equal(chamadas.length, 4, 'pergunta aos outros serviços');
  assert.deepEqual([d.enquadramento.opSimpNac, d.enquadramento.apuracao, d.regimes.length], ['1', 'real', 1]);
  const p = await preparar(d);
  assert.deepEqual([p.regime, p.situacao], ['real', 'revisar']);
  assert.match(p.avisos.join(' '), /não informa se a empresa é do Simples/);
});

test('A103 e A249: falha passageira não fica em cache nem vira "CNPJ não encontrado"', async () => {
  let normal = false;
  const base = { razao_social: 'ACME', codigo_municipio_ibge: 3550308, opcao_pelo_simples: null, opcao_pelo_mei: null };
  const buscar = async (url) => {
    if (url.includes('brasilapi')) return Response.json(normal ? { ...base, opcao_pelo_simples: true } : base);
    return new Response('limite', { status: 429 });
  };
  const consultar = criarConsultaCnpj({ buscar, avisar: () => {} });
  const agora = Date.now;
  try {
    assert.equal((await consultar(UM)).enquadramento.opSimpNac, null);
    normal = true;
    Date.now = () => agora() + 3 * 60_000;
    assert.equal((await consultar(UM)).enquadramento.opSimpNac, '3');
  } finally { Date.now = agora; }

  const sumido = criarConsultaCnpj({ avisar: () => {}, buscar: async (url) => new Response('', { status: url.includes('brasilapi') ? 404 : 429 }) });
  await assert.rejects(sumido(UM), (e) => e.status === 503);
  const inexistente = criarConsultaCnpj({ buscar: async () => new Response('', { status: 404 }) });
  await assert.rejects(inexistente(UM), (e) => e.status === 404);
});

test('A104: CNPJ com travessão ou espaços é reconhecido', async () => {
  const p = fmt(UM);
  for (const t of [p.replace('-', '–'), p.replace('-', ' - ').replace('/', ' / '), p.replace('-', '\u00a0—\u00a0'), p.replace('/', '/ ')]) {
    assert.equal((await lerLista({ texto: `ACME – ${t} MEI` })).linhas[0].cnpj, UM, t);
  }
});

test('A104: nome com número depois de travessão não vira CNPJ inválido', async () => {
  const u = await lerLista({ texto: `Distribuidor - 24 horas ${fmt(UM)} MEI` });
  assert.deepEqual([u.invalidos, u.linhas[0].regimeDeclarado], [[], 'mei']);
});

test('A105: título solto que menciona CNPJ não apaga o regime escrito depois', async () => {
  for (const titulo of ['Lista de CNPJ dos clientes', 'Lista de CNPJ, regime e e-mail']) {
    assert.equal((await lerLista({ texto: `${titulo}\n${fmt(UM)} MEI` })).linhas[0].regimeDeclarado, 'mei', titulo);
  }
});

test('A106: CSV com o separador entre aspas não desalinha as colunas', async () => {
  const r = await lerLista(csv(`Razão Social,CNPJ,Regime,E-mail\n"ACME, COMERCIO ""SUL"" LTDA",${UM},Simples,a@b.test`));
  assert.deepEqual([r.linhas[0].nome, r.linhas[0].regimeDeclarado, r.linhas[0].email], ['ACME, COMERCIO "SUL" LTDA', 'simples', 'a@b.test']);
});

test('A107: e-mail quebrado da base pública não impede salvar', async () => {
  for (const email of ['contato@empresa', 'a@b.com; c@d.com']) {
    const p = await preparar(publico({ email }), { regimeDeclarado: 'presumido' });
    assert.equal(p.perfil.email, null);
    assert.match(p.avisos.join(' '), /e-mail da base pública/);
    lerCadastro(p.perfil, 'presumido');
  }
});

test('A108: Presumido sem confirmação pede conferência', async () => {
  const chute = await preparar(publico());
  assert.deepEqual([chute.regime, chute.situacao], ['presumido', 'revisar']);
  const imune = await preparar(publico({ regimes: [{ ano: 2025, forma: 'IMUNE DO IRPJ' }] }));
  assert.match(imune.avisos.join(' '), /IMUNE DO IRPJ/);
  assert.equal((await preparar(publico(), { regimeDeclarado: 'presumido' })).situacao, 'pronta');
});

test('A250 e A286: a mesma planilha alcança o restante; erro interno não vai para a tela', async () => {
  const todos = Array.from({ length: 450 }, (_, i) => cnpj(`${String(20000000 + i)}0001`));
  const r = await lerLista({ texto: todos.join('\n'), cadastradas: new Set(todos.slice(0, 300)) });
  assert.deepEqual([r.linhas.length, r.excedente, r.linhas[0].cnpj], [300, 0, todos[300]]);

  const app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false });
  try {
    const conta = await app.inject({ method: 'POST', url: '/api/conta/cadastrar', headers: { 'x-notavez': '1' }, payload: { email: 'e@x.test', senha: 'senha-segura-1' } });
    const cookie = [conta.headers['set-cookie']].flat().map((c) => c.split(';')[0]).join('; ');
    app.ctx.repo.salvarPrestador = async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432'); };
    const s = await app.inject({ method: 'POST', url: '/api/empresas/lote/salvar', headers: { cookie, 'x-notavez': '1' },
      payload: { empresas: [{ perfil: { documento: DOIS, nome: 'ACME', municipioIbge: '3550308' }, regime: 'mei' }] } });
    const [res] = s.json().resultados;
    assert.equal(res.ok, false);
    assert.doesNotMatch(res.erro, /ECONNREFUSED/);
  } finally { await app.close(); }
});
