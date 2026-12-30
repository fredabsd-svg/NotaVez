// Fluxo de integração em Chromium, CSP real, Receita exclusivamente simulada.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_DEMO = '1';
// Contas fictícias nunca vão para um banco de fora: só o banco em memória.
delete process.env.DATABASE_URL;
delete process.env.NOTAVEZ_TESTE_DATABASE_URL;
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import { gerarCertificadoTeste } from '../test/apoio/certificado-teste.js';
import { iniciarSefinSimulada } from '../test/apoio/sefin-simulada.js';
import { iniciarSefazSimulada } from '../test/apoio/sefaz-simulada.js';
import { iniciarSefazEmissaoSimulada } from '../test/apoio/sefaz-emissao-simulada.js';
const { criarApp } = await import('../src/app.js');
const { ErroParada } = await import('../src/ia/adaptadores.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { criarConsultaCnpj } = await import('../src/cadastro/consulta-cnpj.js');
// Base pública do CNPJ simulada (nada sai para a internet).
const basePublica = async (url) => {
  const cnpj = url.split('/').pop();
  const comuns = { descricao_situacao_cadastral: 'ATIVA', descricao_tipo_de_logradouro: 'RUA', logradouro: 'DAS FLORES', numero: '10', bairro: 'CENTRO' };
  if (cnpj === '11222333000181') return Response.json({ ...comuns, razao_social: 'EMPRESA FICTICIA SMOKE MEI', codigo_municipio_ibge: 3550308, uf: 'SP', cep: '01001000', opcao_pelo_simples: true, opcao_pelo_mei: true });
  if (cnpj === '11444777000161') return Response.json({ ...comuns, razao_social: 'CONSULTORIA FICTICIA LTDA', codigo_municipio_ibge: 3304557, uf: 'RJ', cep: '20010000', opcao_pelo_simples: false, opcao_pelo_mei: false, regime_tributario: [{ ano: 2024, forma_de_tributacao: 'LUCRO PRESUMIDO' }] });
  if (cnpj === '52998224725') return new Response('{}', { status: 404 });
  return new Response('{}', { status: 404 });
};
const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
const INICIO = Date.now();
const sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
ambientesSefin.producao_restrita.sefin = sefin.baseUrl;
ambientesSefin.producao_restrita.parametros = sefin.baseParametros;
ambientesSefin.producao_restrita.consultaPublica = null;
ambientesSefin.producao_restrita.adn = sefin.baseAdn;
sefin.adicionarTomada({ tomador: '11222333000181', nome: 'FORNECEDOR FICTICIO LTDA', valor: '450.00', competencia: '2026-09-10' });
const sefaz = await iniciarSefazSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem });
const sefazEmissao = await iniciarSefazEmissaoSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem });
// Sem espera entre buscas na Receita simulada: o roteiro consulta a mesma empresa várias vezes.
// "Modelo" de mentira: raciocina, consulta o app de verdade e pergunta com respostas prontas.
const iaSimulada = async ({ historico, aoEvento, sinal }) => {
  const texto = historico.findLast((m) => m.papel === 'usuario').texto;
  const pausa = (ms) => new Promise((ok, falha) => { setTimeout(ok, ms); sinal.addEventListener('abort', () => falha(new ErroParada())); });
  if (/demorado/.test(texto)) { aoEvento({ tipo: 'texto', texto: 'Um instante' }); await pausa(20_000); }
  if (historico.at(-1).papel === 'usuario' && !/Ver todos/.test(texto)) { aoEvento({ tipo: 'pensamento', texto: 'Preciso ver os clientes.' }); await pausa(700); return { texto: 'Vou consultar os clientes.', chamadas: [{ id: `c${Date.now()}`, nome: 'buscar_clientes', args: {} }], fim: 'ferramentas', nativo: { dialeto: 'openai', raciocinio: 'Preciso ver os clientes.' }, modeloUsado: 'simulado' }; }
  return { texto: 'Pronto, **consultei**.\n\n| Cliente | Valor |\n|---|---|\n| Teste | R$ 10,00 |\n\n[[opções: Ver todos | Agora não]]', chamadas: [], fim: 'fim', nativo: null, modeloUsado: 'simulado' };
};
const app = await criarApp({ banco: ':memory:', logger: false, chamarIa: iaSimulada, listarModelosIa: async () => [{ id: 'claude-opus-5-6', nome: 'Claude Opus 5.6' }], vigiaIaMs: 100, servirWeb: true, sefazNfe: sefaz.opcoes, sefazDfe: { ...sefazEmissao.opcoes, relogio: () => new Date(Date.parse('2026-12-10T15:00:00Z') + Date.now() - INICIO), respTec: null }, pausaEntreEmpresasMs: 0, intervaloSincronizacaoMs: 0,
  contaPublica: { responsavel: 'Responsável fictício de teste', contatoPrivacidade: 'teste@example.invalid', retencao: 'Ambiente efêmero de teste.' },
  fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca }), consultarCnpj: criarConsultaCnpj({ buscar: basePublica }) });
let browser; let page;
try {
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  browser = await chromium.launch({ ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}) });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'pt-BR', hasTouch: true, isMobile: true, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const erros = [];
  page.on('pageerror', (e) => erros.push(e.message));
  await page.addInitScript(() => {
    window.violacoesCsp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.violacoesCsp.push(e.violatedDirective));
  });
  await page.goto(base);
  // Primeiro acesso como no Portal da NFS-e: CPF como usuário, e-mail e senha.
  await page.getByRole('button', { name: 'Fazer primeiro acesso' }).click();
  await page.getByLabel(/^CPF ou CNPJ/).fill('52998224725');
  assert.equal(await page.getByLabel(/^CPF ou CNPJ/).inputValue(), '529.982.247-25');
  await page.getByLabel(/^E-mail/).fill('smoke-a@example.invalid');
  await page.getByLabel(/^Senha/).fill('senha-segura-1');
  await page.getByLabel(/^Repita a senha/).fill('senha-segura-1');
  await page.getByRole('button', { name: 'Criar acesso', exact: true }).click();
  // Código de recuperação mostrado uma vez, antes de seguir.
  await page.getByRole('heading', { name: 'Guarde seu código de recuperação' }).waitFor();
  const codigoA = (await page.locator('.codigo-recuperacao').innerText()).trim();
  assert.match(codigoA, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  await page.getByRole('button', { name: /Guardei o código — continuar/ }).click();
  assert.ok(await page.getByText('Marque que guardou o código').first().isVisible(), 'pede a confirmação antes de seguir');
  await page.getByLabel('Guardei o código em lugar seguro.').check();
  await page.getByRole('button', { name: /Guardei o código — continuar/ }).click();
  // Cadastro pelo CNPJ: razão social, município e enquadramento vêm da consulta.
  await page.getByLabel('CNPJ da empresa').fill('11222333000181');
  await page.getByText('Dados encontrados na Receita').waitFor();
  assert.equal(await page.getByLabel('Nome ou razão social').inputValue(), 'EMPRESA FICTICIA SMOKE MEI');
  assert.equal(await page.getByRole('combobox', { name: /Município do CNPJ/ }).inputValue(), 'São Paulo - SP');
  assert.equal(await page.getByLabel('Regime tributário').inputValue(), '2');
  await page.getByRole('button', { name: 'Cadastrar empresa', exact: true }).click();
  await page.getByLabel('Arquivo do certificado A1').setInputFiles({ name: 'teste.pfx', mimeType: 'application/x-pkcs12', buffer: cert.pfx });
  await page.getByLabel('Senha do certificado').fill(cert.senha);
  await page.getByLabel(/Autorizo o Nota Sem Stress a guardar/).check();
  await page.getByRole('button', { name: 'Enviar certificado' }).click();
  await page.getByText('Tudo pronto para emitir', { exact: true }).waitFor();
  const post = async (url, data) => {
    const r = await ctx.request.post(base + url, { data, headers: { 'X-NotaVez': '1' } });
    assert.equal(r.status(), 200, await r.text()); return r.json();
  };
  const cliente = (await post('/api/clientes', { documento: '52998224725', nome: 'Cliente fictício' })).cliente;
  const servico = (await post('/api/servicos', { apelido: 'Teste', cTribNac: '010101', descricao: 'Serviço de teste', valorPadrao: '150,00' })).servico;
  const nota = (await post('/api/notas', { rascunho: { clienteId: cliente.id, servicoId: servico.id } })).nota;
  await page.goto(`${base}/#/nota/${nota.id}/revisao`);
  // No celular, "Emitir nota" só liga depois que a nota inteira passou pela tela: desligado, ele diz o que falta ver e
  // leva até lá (também pelo teclado). Ligado, um toque repetido logo em seguida não emite.
  const emitir = page.locator('.revisao-emitir');
  await page.getByRole('button', { name: /^Falta ver: / }).waitFor();
  assert.equal(await emitir.getAttribute('aria-disabled'), 'true');
  for (let i = 0; i < 20 && await emitir.getAttribute('aria-disabled') === 'true'; i++) { await emitir.press('Enter'); await page.waitForTimeout(400); }
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: 'Emitir nota', exact: true }).click();
  await page.getByRole('heading', { name: 'Emitida (simulação)', exact: true }).waitFor();
  // Enviar ao cliente em um toque: WhatsApp (mensagem curta e PDF) ou e-mail.
  await page.getByRole('button', { name: 'WhatsApp', exact: true }).waitFor();
  assert.match(await page.getByRole('link', { name: 'E-mail', exact: true }).getAttribute('href'), new RegExp(`#/notas/${nota.id}/email$`));
  const pdf = await ctx.request.get(`${base}/api/notas/${nota.id}/danfse`);
  assert.equal(pdf.status(), 200);
  assert.equal((await pdf.body()).subarray(0, 5).toString(), '%PDF-');
  const xml = await ctx.request.get(`${base}/api/notas/${nota.id}/xml`);
  assert.equal(xml.status(), 200);
  assert.match(await xml.text(), /<NFSe/);
  // Perfil lento: a nota confirmada aparece sem esperar por ele, e o emitente entra quando ele chega.
  await page.route(/\/api\/perfil\?leve=1/, async (r) => { await new Promise((ok) => { setTimeout(ok, 4000); }); await r.continue(); });
  await page.goto(`${base}/#/notas/${nota.id}`);
  await page.locator('.nota [data-campo="valor"]').waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.nota [data-campo="emitente"]').count(), 0);
  await page.locator('.nota [data-campo="emitente"]').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();
  await page.unroute(/\/api\/perfil\?leve=1/);
  // Confirmação do e-mail aberta e a pessoa volta: o diálogo fecha e nada é enviado.
  const rotaEmail = `**/api/notas/${nota.id}/email`;
  let emailsEnviados = 0;
  await page.route(rotaEmail, async (r) => {
    if (r.request().method() === 'POST') { emailsEnviados++; return r.abort(); }
    const resposta = await r.fetch();
    return r.fulfill({ response: resposta, json: { ...(await resposta.json()), config: { configurado: true, remetenteEmail: 'teste@example.invalid', copiaParaMim: false }, remetente: { nome: 'Teste', email: 'teste@example.invalid', responderPara: 'teste@example.invalid' } } });
  });
  await page.goto(`${base}/#/notas/${nota.id}/email`);
  await page.locator('#conteudo input[type=email]').first().fill('cliente@example.invalid');
  await page.getByRole('button', { name: 'Enviar e-mail', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar agora' }).waitFor();
  await page.goBack();
  await page.getByRole('button', { name: 'Enviar agora' }).waitFor({ state: 'detached' });
  assert.equal(emailsEnviados, 0);
  await page.unroute(rotaEmail);
  // Nota clonada: o botão desligado diz o que falta, sem esconder valor e empresa; a folha leva a faixa de simulação.
  const clone = (await post(`/api/notas/${nota.id}/clonar`, {})).nota;
  await page.goto(`${base}/#/nota/${clone.id}/revisao`);
  await page.getByText('competência, valor, descrição e tributação (nota clonada).').waitFor();
  await page.getByText('Falta conferir 4 campos.').waitFor();
  await page.getByText('Você vai emitir').waitFor();
  assert.equal(await page.locator('.revisao-emitir').isDisabled(), true);
  assert.match(await page.locator('.nota-faixa').textContent(), /SIMULAÇÃO/);
  // Descrição mais alta que a tela: saltar do começo ao fim não conta como ter visto o meio.
  const longa = (await post('/api/notas', { rascunho: { clienteId: cliente.id, servicoId: servico.id, descricao: 'Serviço prestado no período. '.repeat(34) } })).nota;
  await page.goto(`${base}/#/nota/${longa.id}/revisao`);
  // Só salta depois que a tela contou o que já cabia nela (o emitente, no alto): numa máquina lenta, o salto chegava antes.
  await page.getByRole('button', { name: /^Falta ver: (?!emitente)/ }).waitFor();
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(500);
  assert.match(await page.locator('.revisao-emitir').textContent(), /^Falta ver: .*descrição/);
  for (let i = 0; i < 30 && await page.locator('.revisao-emitir').getAttribute('aria-disabled') === 'true'; i++) { await page.locator('.revisao-emitir').press('Enter'); await page.waitForTimeout(300); }
  await page.getByRole('button', { name: 'Emitir nota', exact: true }).waitFor();
  for (const rascunho of [clone, longa]) assert.equal((await ctx.request.delete(`${base}/api/notas/${rascunho.id}`, { headers: { 'X-NotaVez': '1' } })).status(), 200);
  // Início: o que está parado, clonar e as notas recentes; o que foi emitido (por competência) e o limite do MEI ficam à vista.
  await page.goto(`${base}/#/`);
  await page.getByRole('heading', { name: 'Notas recentes' }).waitFor();
  await page.getByText('Nenhuma nota pendente ou rejeitada.').or(page.locator('.parados')).first().waitFor({ state: 'attached' });
  await page.getByText('Limite anual do MEI').first().waitFor();
  await page.getByText('Notas de teste, sem validade').waitFor();
  await page.getByRole('link', { name: /150,00 em 1 nota emitida/ }).click();
  // A barra do mês abre as emitidas daquela competência; a lista vem agrupada por mês, com o total.
  await page.getByText('Emitidas no mês:').waitFor();
  await page.getByText(/150,00 em 1 emitida/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Emitidas', exact: true }).getAttribute('aria-pressed'), 'true');
  // Exportar CSV: a lista mostrada, em formato de planilha em português.
  // No celular, exportar, baixar em lote e buscar na Receita ficam em "Mais ações".
  const maisAcoes = async (nome) => { await page.getByRole('button', { name: 'Mais ações' }).click(); await page.getByRole('button', { name: nome }).click(); };
  const [baixado] = await Promise.all([page.waitForEvent('download'), maisAcoes('Exportar CSV')]);
  const csv = await readFile(await baixado.path(), 'utf8');
  assert.match(csv, /^\uFEFF"Competência";"Número da NFS-e";"Cliente";"Situação";"Valor \(R\$\)";"Chave de acesso";"Ambiente"\r\n/);
  assert.match(csv, /"Cliente fictício";"Emitida";"150,00";"\d{50}";"Testes"\r\n$/);
  // Filtro sem resultado: a tela diz isso e oferece limpar (não fica em branco).
  await page.getByRole('button', { name: 'Rejeitadas', exact: true }).click();
  await page.getByText('Nenhuma nota com estes filtros').waitFor();
  await page.getByRole('link', { name: 'Limpar filtros' }).click();
  await page.getByRole('link', { name: /Cliente fictício/ }).first().waitFor();
  // Resumo indisponível (servidor falhou só no Início): a ação principal continua e há "Tentar de novo".
  await page.route('**/api/inicio', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"erro":"Falha simulada."}' }));
  await page.goto(`${base}/#/`);
  await page.getByText('Não foi possível carregar o resumo agora').waitFor();
  await page.getByRole('link', { name: 'Nova nota', exact: true }).first().waitFor();
  await page.unroute('**/api/inicio');
  await page.getByRole('button', { name: 'Tentar de novo' }).click();
  await page.getByRole('heading', { name: 'Notas recentes' }).waitFor();
  // Certificado perto de vencer: o Início avisa e aponta para o certificado que de fato assina (aqui, o do escritório).
  await page.route('**/api/inicio', async (r) => {
    const resposta = await r.fetch();
    await r.fulfill({ response: resposta, json: { ...(await resposta.json()), certificadoValidoAte: new Date(Date.now() + 10.5 * 86400_000).toISOString(), certificadoDoEscritorio: true } });
  });
  await page.goto(`${base}/#/notas`);
  await page.goto(`${base}/#/`);
  await page.getByText(/O certificado do escritório vence em 10 dias/).waitFor();
  assert.equal(await page.locator('a.alerta-linha').getAttribute('href'), '#/procurador');
  await page.unroute('**/api/inicio');
  // O navegador usa o módulo real para guardar um rascunho ainda não enviado.
  const idLocal = await page.evaluate(async () => {
    const s = await import('/js/store.js');
    const id = crypto.randomUUID();
    await s.salvarLocal(id, { descricao: 'Somente conta A', valor: '123.00' });
    return id;
  });
  // Notas tomadas: busca no ADN simulado com o certificado da empresa.
  await page.goto(`${base}/#/tomadas`);
  await page.getByRole('button', { name: 'Buscar notas na Receita' }).click();
  await page.getByText('FORNECEDOR FICTICIO LTDA').waitFor();
  await page.getByText('FORNECEDOR FICTICIO LTDA').click();
  await page.getByRole('button', { name: 'Baixar XML' }).waitFor();

  // Nova nota pela tela: escolher cliente e serviço salvos (rascunho chega ao servidor).
  await page.goto(`${base}/#/nova`);
  await page.getByRole('link', { name: 'Escolher cliente' }).click();
  await page.getByRole('button', { name: /Cliente fictício/ }).click();
  await page.getByRole('button', { name: 'Teste', exact: true }).click();
  const idNova = page.url().split('/nota/')[1];
  let rascunhoTela;
  for (let i = 0; i < 50 && !rascunhoTela?.rascunho?.servicoId; i++) { await page.waitForTimeout(100); rascunhoTela = await app.ctx.repo.notaPorId(idNova); }
  assert.equal(rascunhoTela?.rascunho?.clienteId, cliente.id, 'cliente escolhido na tela chega ao servidor');
  assert.equal(rascunhoTela?.rascunho?.servicoId, servico.id, 'serviço escolhido na tela chega ao servidor');

  // Rascunho aberto e abandonado não vai para a conta; mexer só na competência já conta como rascunho.
  await page.goto(`${base}/#/nova`); await page.getByLabel(/^Competência/).waitFor();
  const idVazio = page.url().split('/nota/')[1];
  await page.goto(`${base}/#/nova`); await page.getByLabel(/^Competência/).waitFor();
  const idCompet = page.url().split('/nota/')[1];
  await page.getByLabel(/^Competência/).fill('15/08/2026');
  let soCompetencia;
  for (let i = 0; i < 50 && !soCompetencia; i++) { await page.waitForTimeout(100); soCompetencia = await app.ctx.repo.notaPorId(idCompet); }
  assert.equal(soCompetencia?.rascunho?.competencia, '2026-08-15', 'rascunho só com a competência chega à conta');
  assert.ok(!await app.ctx.repo.notaPorId(idVazio), 'rascunho em branco abandonado não vai para a conta');

  // Serviço escolhido com a rede lenta, enquanto a pessoa digita o valor: vale o que ela digitou, e o serviço fica.
  await page.route('**/api/**', async (r) => { await new Promise((ok) => { setTimeout(ok, 150); }); await r.continue(); });
  await page.goto(`${base}/#/nova`); await page.getByLabel(/^Competência/).waitFor();
  await page.getByRole('button', { name: 'Teste', exact: true }).click();
  const campoValor = page.getByLabel(/^Valor do serviço/);
  assert.equal(await campoValor.inputValue(), '150,00', 'sem valor digitado, entra o de costume do serviço');
  await campoValor.fill('');
  await campoValor.pressSequentially('1.300', { delay: 60 });
  await page.locator('.formulario').getByText('R$ 1.300,00').waitFor();
  await page.getByRole('button', { name: 'Teste', exact: true }).click(); // tocar de novo no serviço não troca o valor digitado
  assert.equal(await campoValor.inputValue(), '1.300');
  const idValor = page.url().split('/nota/')[1];
  await page.getByText('Salvo na sua conta').waitFor();
  const comValor = await app.ctx.repo.notaPorId(idValor);
  assert.deepEqual([comValor.rascunho.valor, comValor.rascunho.servicoId], ['1300.00', servico.id]);
  // Cidade digitada e não escolhida na lista: a revisão não segue com a cidade errada.
  await page.getByText('Local da prestação e outras opções').click();
  await page.getByRole('combobox', { name: /Cidade onde o serviço foi prestado/ }).fill('Rio de Janeiro');
  await page.getByRole('button', { name: 'Revisar nota' }).click();
  await page.getByText('Escolha a cidade na lista, ou apague para usar a do seu perfil.').waitFor();
  await page.getByRole('option', { name: 'Rio de Janeiro - RJ', exact: true }).waitFor();
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => /^Rio de Janeiro - RJ$/.test(document.activeElement.value));
  await page.unroute('**/api/**');
  // "Descartar rascunho" apaga na conta, e não só na tela.
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Descartar rascunho' }).click();
  await page.getByText('Rascunho descartado.').waitFor();
  assert.ok(!await app.ctx.repo.notaPorId(idValor), 'o rascunho descartado sai da conta');

  // Emissão assistida: roteiro para o Emissor Nacional, copiar campo e trazer o XML emitido lá.
  const assistida = (await post('/api/notas', { rascunho: { clienteId: cliente.id, servicoId: servico.id, valor: '275,00' } })).nota;
  await page.goto(`${base}/#/nota/${assistida.id}/revisao`);
  await page.getByRole('link', { name: /emitir pelo Emissor Nacional/i }).click();
  await page.getByRole('link', { name: 'Abrir o Emissor Nacional' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Abrir o Emissor Nacional' }).getAttribute('target'), '_blank');
  await page.getByRole('button', { name: 'Copiar Valor do serviço prestado' }).click();
  await page.getByRole('button', { name: 'Copiar Valor do serviço prestado' }).getByText('Copiado ✓').waitFor();
  const xmlEmissor = sefin.adicionarTomada({ prestador: '11222333000181', tomador: '11444777000161', valor: '275.00' }).xml;
  // O XML é de outro cliente que não o do rascunho: a tela pergunta antes de guardar.
  page.once('dialog', (d) => d.accept());
  await page.locator('input[type=file][accept*=xml]').setInputFiles({ name: 'nfse.xml', mimeType: 'application/xml', buffer: Buffer.from(xmlEmissor) });
  await page.getByRole('heading', { name: 'Emitida no Emissor Nacional' }).waitFor();
  await page.getByText('Emitida por você no Emissor Nacional', { exact: false }).first().waitFor();
  assert.equal((await app.ctx.db.get('SELECT situacao, canal FROM notas WHERE id = ?', assistida.id)).canal, 'emissor_nacional');

  // Segunda empresa (Lucro Presumido): dados do outro CNPJ, ambiente próprio.
  await page.goto(`${base}/#/empresas`);
  // No celular as ações menos usadas da lista ficam em "Mais ações".
  await page.getByText('Mais ações').click();
  await page.getByRole('link', { name: 'Adicionar empresa' }).click();
  await page.getByLabel('CNPJ da empresa').fill('11444777000161');
  await page.getByText('Dados encontrados na Receita').waitFor();
  assert.equal(await page.getByLabel('Regime tributário').inputValue(), '1');
  assert.equal(await page.getByLabel('Forma de tributação do IRPJ').inputValue(), 'presumido');
  assert.equal(await page.getByLabel('Alíquota do PIS (%)').inputValue(), '0,65');
  await page.getByLabel('Tributos federais aproximados (%)').fill('13,45');
  await page.getByLabel('Tributos municipais aproximados (%)').fill('5');
  await page.getByRole('button', { name: 'Cadastrar empresa', exact: true }).click();
  await page.locator('#empresa-ativa').getByText('CONSULTORIA FICTICIA LTDA').waitFor();
  // Procuração eletrônica: certificado do escritório na conta e a empresa assinando por ele.
  await page.goto(`${base}/#/procurador`);
  await page.getByLabel('Arquivo do certificado A1').setInputFiles({ name: 'escritorio.pfx', mimeType: 'application/x-pkcs12', buffer: cert.pfx });
  await page.getByLabel('Senha do certificado').fill(cert.senha);
  await page.getByLabel(/Autorizo o Nota Sem Stress a guardar este certificado/).check();
  await page.getByRole('button', { name: 'Enviar certificado do escritório' }).click();
  await page.getByText('Certificado do escritório ativo').waitFor();
  await page.goto(`${base}/#/perfil`);
  await page.getByRole('button', { name: /Certificado do escritório \(procuração eletrônica\)/ }).click();
  await page.getByText('Assina pelo escritório:').waitFor();
  // A barra da empresa diz que ela é atendida por procuração, e a procuração ainda não foi conferida na Receita.
  await page.locator('#empresa-ativa .ctx-proc:visible').waitFor();
  await page.getByText('A procuração desta empresa ainda não foi conferida na Receita.').waitFor();
  assert.equal((await app.ctx.db.get("SELECT usa_procuracao u FROM prestadores WHERE nome = 'CONSULTORIA FICTICIA LTDA'")).u, 1);
  const draftsSegunda = await page.evaluate(async () => (await import('/js/store.js')).rascunhosLocais());
  assert.equal(draftsSegunda.length, 0, 'rascunhos ficam no ambiente da empresa');
  await page.goto(`${base}/#/empresas`);
  await page.getByText('2 de 2 empresas').waitFor();
  // A linha inteira abre a empresa, não só o nome: toque na coluna do CNPJ.
  const colunaCnpj = await page.locator('#conteudo tr', { hasText: 'EMPRESA FICTICIA SMOKE MEI' }).locator('.col-doc').boundingBox();
  await page.mouse.click(colunaCnpj.x + colunaCnpj.width / 2, colunaCnpj.y + colunaCnpj.height / 2);
  await page.locator('#empresa-ativa').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();
  await page.getByRole('link', { name: 'Nova nota', exact: true }).first().waitFor();
  const draftsPrimeira = await page.evaluate(async () => (await import('/js/store.js')).rascunhosLocais());
  assert.ok(draftsPrimeira.some((r) => r.id === idLocal), 'de volta à primeira empresa, o rascunho dela reaparece');
  // Recarregar a página mantém a empresa aberta.
  await page.reload();
  await page.locator('#empresa-ativa').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();

  // Nota emitida FORA do app (no portal): a busca na Receita traz a nota para "Notas" e, depois, o cancelamento dela.
  const fora = sefin.adicionarTomada({ prestador: '11222333000181', tomador: '11444777000161', valor: '820.00', descricao: 'Emitida no portal' });
  await page.goto(`${base}/#/notas`);
  await maisAcoes('Buscar na Receita agora');
  await page.getByText(/1 nota emitida fora do app entrou em Notas/).waitFor();
  await page.locator('.linha-nota', { hasText: '820,00' }).getByText('Emitida (fora do app)').waitFor();
  sefin.cancelarTomada(fora.chave);
  await maisAcoes('Buscar na Receita agora');
  await page.locator('.linha-nota', { hasText: '820,00' }).getByText('Cancelada').waitFor();
  await page.locator('.linha-nota', { hasText: '820,00' }).click();
  await page.getByRole('heading', { name: 'Cancelada', exact: true }).waitFor();
  // Navegador que não deixa abrir aba pelo window.open (extensão que o tira, pop-up bloqueado, erro): o PDF abre por outro
  // caminho ou é baixado, e nunca fica em silêncio.
  const semJanela = async (alvo) => {
    await alvo.waitFor();
    for (const modo of ['ausente', 'so-setter', 'bloqueado', 'erro']) {
      await page.evaluate((m) => {
        window.abrirDeVerdade ||= window.open;
        document.getElementById('aviso').replaceChildren();
        delete window.open;
        if (m === 'ausente') window.open = undefined;
        else if (m === 'so-setter') Object.defineProperty(window, 'open', { set() {}, configurable: true });
        else window.open = m === 'erro' ? () => { throw new Error('bloqueado'); } : () => null;
      }, modo);
      const chegou = modo === 'bloqueado' ? page.waitForEvent('download') : ctx.waitForEvent('page');
      await alvo.click(); await chegou;
      if (modo === 'bloqueado') await page.getByText('O navegador não deixou abrir outra aba. O arquivo foi baixado.').waitFor();
      for (const aba of ctx.pages()) if (aba !== page) await aba.close();
    }
    await page.evaluate(() => { delete window.open; window.open = window.abrirDeVerdade; document.getElementById('aviso').replaceChildren(); });
    await page.bringToFront();
  };
  await semJanela(page.getByRole('link', { name: 'Ver DANFSe' }));
  // Troca rápida pela barra da empresa: painel sobre a tela, busca, e a pessoa continua na mesma área e no mesmo mês.
  const notaDaMei = page.url();
  assert.match(notaDaMei, /#\/notas\/[\w-]+$/);
  const mesAtual = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
  await page.goto(`${base}/#/notas?situacao=emitida&mes=${mesAtual}`);
  await page.getByRole('button', { name: 'Mais ações' }).waitFor();
  await page.locator('#empresa-ativa').click();
  const troca = page.getByRole('dialog', { name: 'Trocar de empresa' });
  await troca.waitFor();
  await troca.getByRole('option').nth(1).waitFor(); // a lista chega do servidor
  assert.equal(await troca.getByRole('option').count(), 2);
  await troca.getByRole('combobox').fill('consult');
  await troca.getByText('1 empresa encontrada').waitFor();
  await troca.getByRole('option', { name: /CONSULTORIA FICTICIA LTDA/ }).click();
  await page.locator('#empresa-ativa').getByText('CONSULTORIA FICTICIA LTDA').waitFor();
  await troca.waitFor({ state: 'detached' });
  assert.match(page.url(), new RegExp(`#/notas\\?situacao=emitida&mes=${mesAtual}$`), 'continua em Notas, no mesmo mês, depois de trocar de empresa');
  // Voltar para um registro da outra empresa: mostra a área da empresa de agora, não "não encontrado".
  await page.evaluate(() => history.back());
  await page.getByText('Aquela tela era de outra empresa.', { exact: false }).waitFor();
  await page.waitForFunction(() => location.hash === '#/notas');
  await page.getByRole('button', { name: 'Mais ações' }).waitFor();
  // Só pelo teclado: Ctrl+K, seta e Enter. Duas trocas quase juntas: vale a última.
  await page.keyboard.press('Control+k');
  await troca.waitFor();
  await page.keyboard.press('Escape');
  await troca.waitFor({ state: 'detached' });
  const ids = Object.fromEntries((await app.ctx.db.all('SELECT id, nome FROM prestadores')).map((p) => [p.nome, p.id]));
  const primeiraTroca = await page.evaluate(async ([mei, consultoria]) => {
    const a = await import('/js/app.js');
    const r = await Promise.all([a.entrarNaEmpresa(mei), a.entrarNaEmpresa(consultoria, '/notas')]);
    return { r, aberta: a.estado.conta.prestadorId };
  }, [ids['EMPRESA FICTICIA SMOKE MEI'], ids['CONSULTORIA FICTICIA LTDA']]);
  assert.deepEqual(primeiraTroca, { r: [false, true], aberta: ids['CONSULTORIA FICTICIA LTDA'] }, 'a troca mais nova prevalece');
  // Duas abas, cada uma na sua empresa: recarregar uma não a leva para a empresa da outra.
  const aba2 = await ctx.newPage();
  await aba2.goto(`${base}/#/`);
  await aba2.locator('#empresa-ativa').getByText('CONSULTORIA FICTICIA LTDA').waitFor();
  await aba2.evaluate(async (id) => { await (await import('/js/app.js')).entrarNaEmpresa(id); }, ids['EMPRESA FICTICIA SMOKE MEI']);
  await page.reload();
  await page.locator('#empresa-ativa').getByText('CONSULTORIA FICTICIA LTDA').waitFor();
  await aba2.reload();
  await aba2.locator('#empresa-ativa').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();
  await aba2.close();
  // O que está parado em outra empresa aparece só em Pendências: nem no Início da empresa aberta, nem na troca.
  await page.route('**/api/empresas', async (r) => {
    const resposta = await r.fetch().catch(() => null); if (!resposta) return;
    const corpo = await resposta.json();
    for (const e of corpo.empresas) if (e.nome === 'EMPRESA FICTICIA SMOKE MEI') Object.assign(e, { pendentes: 1, rejeitadas: 2 });
    await r.fulfill({ response: resposta, json: corpo }).catch(() => {}); // pedido ainda no ar quando a rota é desfeita
  });
  await page.goto(`${base}/#/`);
  await page.getByRole('heading', { name: 'CONSULTORIA FICTICIA LTDA' }).waitFor({ state: 'attached' });
  await page.locator('#aba-pendencias .aba-conta:not([hidden])').waitFor({ state: 'attached' }); // a lista das empresas já chegou
  assert.doesNotMatch(await page.locator('#conteudo').textContent(), /SMOKE MEI/, 'o Início não mostra pendência de outra empresa');
  await page.locator('#empresa-ativa').click();
  await troca.getByRole('option', { name: /SMOKE MEI/ }).waitFor();
  assert.doesNotMatch(await troca.textContent(), /pendente|rejeitada|atenção/i, 'a troca só ajuda a achar a empresa');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Mais', exact: true }).click();
  await page.getByRole('dialog', { name: 'Mais' }).getByRole('link', { name: /^Pendências/ }).click();
  await page.waitForFunction(() => location.hash === '#/pendencias');
  await page.getByRole('heading', { name: 'Pendências' }).waitFor();
  await page.locator('.pend-grupo').first().waitFor();
  assert.equal(await page.locator('.fila-pendente').filter({ hasText: 'SMOKE MEI' }).count(), 1);
  assert.equal(await page.locator('.fila-rejeitada').filter({ hasText: 'SMOKE MEI' }).count(), 1);
  // Abrir uma pendência entra na empresa certa, já na lista filtrada; "Voltar" devolve à tela Pendências.
  await page.locator('.fila-pendente').getByRole('button', { name: /^Verificar EMPRESA FICTICIA SMOKE MEI/ }).click();
  await page.locator('#empresa-ativa').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();
  assert.match(page.url(), /#\/notas\?situacao=pendente$/);
  await page.evaluate(() => history.back());
  await page.getByRole('heading', { name: 'Pendências' }).waitFor();
  await page.unroute('**/api/empresas');
  await page.evaluate(async (id) => { await (await import('/js/app.js')).entrarNaEmpresa(id); }, ids['CONSULTORIA FICTICIA LTDA']);
  // Troca de empresa com o resumo demorando: nada da empresa anterior fica na parede enquanto a resposta não chega.
  await page.goto(`${base}/#/`);
  await page.waitForFunction(() => document.getElementById('titulo').textContent === 'CONSULTORIA FICTICIA LTDA');
  await page.route('**/api/inicio', async (r) => { await new Promise((ok) => { setTimeout(ok, 2000); }); await r.continue(); });
  await page.evaluate(async (id) => { await (await import('/js/app.js')).entrarNaEmpresa(id); }, ids['EMPRESA FICTICIA SMOKE MEI']);
  await page.locator('#empresa-ativa').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();
  assert.doesNotMatch(await page.locator('#abertura').textContent(), /CONSULTORIA/, 'a abertura não guarda dados da outra empresa');
  assert.doesNotMatch(await page.title(), /CONSULTORIA/);
  await page.getByRole('heading', { name: 'Notas recentes' }).waitFor();
  await page.unroute('**/api/inicio');
  await page.goto(`${base}/#/notas`); // as notas da MEI: há emitida e cancelada
  // Cartões da lista no celular: número de 13 dígitos e situação comprida não passam por cima da data, em nenhuma largura ou letra.
  await page.locator('.cartoes tr[data-linha]').first().waitFor();
  for (const [largura, letra] of [[360, 100], [390, 100], [390, 130], [412, 115], [412, 160], [600, 100]]) {
    await page.setViewportSize({ width: largura, height: 844 });
    const ruins = await page.evaluate((f) => {
      document.documentElement.style.fontSize = `${f}%`;
      const achados = [];
      for (const tr of document.querySelectorAll('.cartoes tr[data-linha]')) {
        const num = tr.querySelector('.col-num'); num.textContent = 'NFS-e nº 2026000000022';
        const sit = tr.querySelector('.col-sit .situacao'); if (sit) sit.lastChild.textContent = 'Emitida (Emissor Nacional)'; // o rótulo mais comprido
        // Só o texto que se vê: a área de toque do link é maior que o nome, de propósito.
        const retangulos = [...tr.cells].filter((c) => c.getClientRects().length).flatMap((c) => {
          const textos = document.createTreeWalker(c, NodeFilter.SHOW_TEXT); const saida = [];
          while (textos.nextNode()) { const r = document.createRange(); r.selectNodeContents(textos.currentNode); for (const x of r.getClientRects()) if (x.width > 1 && x.height > 1) saida.push([c.className, x]); }
          return saida;
        });
        const linha = tr.getBoundingClientRect();
        retangulos.forEach(([a, x], i) => {
          if (x.right > linha.right + 1) achados.push(`${a} sai da linha`);
          for (const [b, y] of retangulos.slice(i + 1)) if (a !== b && Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 3) achados.push(`${a} sobre ${b}`);
        });
      }
      return achados;
    }, letra);
    assert.deepEqual(ruins, [], `lista de notas em ${largura} px com letra ${letra}%`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.locator('.linha-nota', { hasText: '820,00' }).waitFor();
  // Impresso: o menu sai, mas a folha diz de qual empresa é.
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('#empresa-ativa .ctx-nome').isVisible(), true, 'o nome da empresa sai no papel');
  assert.equal(await page.locator('#abas').isVisible(), false);
  await page.emulateMedia({ media: 'screen' });
  // No celular a barra de baixo vem depois do conteúdo (Tab e leitor de tela).
  assert.equal(await page.evaluate(() => document.getElementById('abas').previousElementSibling?.id), 'conteudo');
  // Demonstração que só se descobre depois da tela desenhada: nada fica com a tinta azul de nota emitida.
  await page.route('**/api/saude', async (r) => { await new Promise((ok) => { setTimeout(ok, 2500); }); await r.fulfill({ json: { ok: true, demo: true } }); });
  await page.evaluate(() => localStorage.removeItem('nss-demo'));
  await page.reload();
  await page.locator('.linha-nota', { hasText: '820,00' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.demo), '', 'ainda não se sabe se é demonstração');
  await page.locator('#faixa-demo:visible').waitFor();
  assert.equal(await page.locator('.selo-emitida, .situacao.s-emitida').count(), 0, 'o selo azul não sobra depois da faixa');
  await page.unroute('**/api/saude');
  await page.evaluate(() => localStorage.removeItem('nss-demo'));
  await page.reload();
  await page.locator('.linha-nota', { hasText: '820,00' }).waitFor();
  // NF-e recebidas direto na SEFAZ: ativar, buscar, dar a Ciência e abrir o DANFE gerado pelo app.
  for (let i = 1; i <= 2; i++) sefaz.novaNota('11222333000181', { numero: 700 + i, nome: `ATACADO FICTICIO ${i} LTDA`, autorizadaEm: Date.now() - i * 86400_000 });
  await page.goto(`${base}/#/nfe-recebidas`);
  await page.getByRole('button', { name: 'Ativar a busca de NF-e' }).click();
  await page.getByRole('button', { name: 'Buscar na SEFAZ' }).click();
  await page.getByText('2 documentos novos da SEFAZ.').waitFor();
  await page.getByRole('button', { name: 'Buscar na SEFAZ' }).click();
  await page.getByText(/A SEFAZ só aceita uma consulta por hora/).waitFor();
  assert.equal(sefaz.estado.pedidos.length, 1, 'dentro da hora, nada é perguntado à SEFAZ');
  await page.getByRole('link', { name: 'ATACADO FICTICIO 1 LTDA' }).click();
  page.once('dialog', (d) => { assert.doesNotMatch(d.message(), /ACBr|crédito/, 'direto na SEFAZ não há custo'); d.accept(); });
  await page.getByRole('button', { name: 'Ciência da Operação', exact: true }).click();
  await page.getByText('Ciência da Operação registrada na SEFAZ.').waitFor();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Buscar a NF-e completa na SEFAZ' }).click();
  const [danfe] = await Promise.all([page.waitForResponse((r) => /\/documentos\/[^/]+\/pdf/.test(r.url())), page.getByRole('button', { name: 'Ver DANFE' }).click()]);
  assert.equal(danfe.status(), 200);
  assert.equal((await ctx.pages()).length >= 2, true, 'o DANFE abre em outra aba');
  await (await ctx.pages()).at(-1).close();
  await page.bringToFront();
  await semJanela(page.getByRole('button', { name: 'Ver DANFE' }));
  // NF-e, NFC-e, CT-e e NFCom direto na SEFAZ: ligar, preencher, revisar, emitir, abrir o PDF e cancelar.
  const daTela = (rotulo) => page.getByLabel(rotulo).first();
  const cidadeEm = async (onde, nome) => { await onde.getByLabel('Cidade', { exact: true }).first().fill(nome); await onde.locator('li[role=option]').first().click(); };
  const ligarSefaz = async (modelo, botao, extra) => {
    await page.goto(`${base}/#/sefaz/configurar/${modelo}`); await page.getByRole('button', { name: botao }).waitFor();
    await daTela(/^Inscrição estadual/).fill('110042490114'); await daTela(/^Regime tributário/).selectOption('1'); await daTela(/^Telefone/).fill('1130000000'); await extra?.();
    await page.getByRole('button', { name: botao }).click(); await page.getByText(/Nenhum[a]? (NF-e|NFC-e|CT-e|NFCom) ainda/).waitFor();
  };
  const emitirNaSefaz = async (total, verPdf, antesDeCancelar) => {
    await page.getByRole('button', { name: 'Revisar nota' }).click(); await page.getByRole('heading', { name: 'Calculado pelo app' }).waitFor();
    assert.match(await page.locator('.nota-valor-sefaz').innerText(), new RegExp(total));
    const enviar = page.getByRole('button', { name: 'Enviar nota de teste' });
    const antes = sefazEmissao.estado.pedidos.length;
    await enviar.click(); await page.getByText('Marque que você conferiu os dados.').first().waitFor();
    assert.equal(sefazEmissao.estado.pedidos.length, antes, 'sem marcar a conferência, nada vai à SEFAZ');
    await page.locator('#dfe-conferi').check(); await enviar.click();
    const [pdf] = await Promise.all([page.waitForResponse((r) => /\/api\/dfe\/documentos\/[^/]+\/pdf/.test(r.url())), page.getByRole('button', { name: verPdf }).click()]);
    assert.equal(pdf.status(), 200); assert.equal(pdf.headers()['content-type'], 'application/pdf');
    await page.waitForTimeout(200); await (await ctx.pages()).at(-1).close(); await page.bringToFront();
    assert.equal(await page.locator('.selo-emitida').count(), 0, 'nota de teste não leva o selo azul de emitida');
    await antesDeCancelar?.();
    await page.getByText('Cancelar esta nota').click(); await daTela(/^Motivo do cancelamento/).fill('Nota de teste desfeita'); await page.locator('#dfe-cancelar').check();
    await page.getByRole('button', { name: /^Cancelar est/ }).click(); await page.getByText('Cancelada em').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sem rolagem para o lado');
  };
  await page.goto(`${base}/#/sefaz`); await page.getByRole('link', { name: 'Ligar o CT-e' }).waitFor();
  await ligarSefaz('65', 'Ligar a NFC-e');
  await page.goto(`${base}/#/sefaz/produtos/65/novo`); await daTela(/^Código/).fill('CAFE'); await daTela(/^Descrição/).fill('Café torrado 500 g'); await daTela(/^Preço/).fill('18,90'); await daTela(/^NCM/).fill('09012100');
  await daTela(/^Situação do ICMS/).selectOption('102'); await page.getByRole('button', { name: /^Salvar/ }).click(); await page.getByRole('link', { name: 'Café torrado 500 g' }).waitFor();
  await page.goto(`${base}/#/sefaz/nova/65`); await daTela(/^Buscar produto/).fill('cafe'); await page.getByRole('option').first().click(); await daTela(/^Quantidade/).fill('2'); await daTela(/^Valor recebido/).fill('50,00');
  await page.getByText('Troco: R$ 12,20').waitFor(); await emitirNaSefaz('37,80', 'Ver DANFE');
  // NF-e: o mesmo produto, para outro estado, em duas parcelas; e uma carta de correção antes de cancelar.
  await ligarSefaz('55', 'Ligar a NF-e');
  await page.goto(`${base}/#/sefaz/nova/55`); await daTela(/^Buscar produto/).fill('cafe'); await page.locator('li[role=option]').first().click(); await daTela(/^Quantidade/).fill('10');
  for (const [rotulo, valor] of [[/^CPF ou CNPJ/, '52998224725'], [/^Nome ou razão/, 'Pessoa Compradora'], ['CEP', '20010000'], ['Número', '10'], ['Rua', 'Rua do Ouvidor'], ['Bairro', 'Centro']]) await daTela(rotulo).fill(valor);
  await cidadeEm(page, 'Rio de Janeiro'); await daTela(/^É contribuinte/).selectOption('9'); await daTela('Parcelas').selectOption('2');
  assert.equal(await page.getByLabel(/^Valor \(R\$\)/).nth(1).inputValue(), '94,50', 'parcelas iguais, preenchidas sozinhas');
  await emitirNaSefaz('189,00', 'Ver DANFE', async () => {
    await page.getByText('Carta de correção', { exact: true }).click(); await daTela(/^O que precisa ser corrigido/).fill('Transportadora correta: Rápido Fictício');
    await page.locator('#dfe-corrigir').check(); await page.getByRole('button', { name: 'Enviar carta de correção' }).click(); await page.getByText('Carta 1').waitFor();
  });
  assert.match(sefazEmissao.estado.pedidos.find((x) => x.modelo === '55' && x.servico === 'autorizacao').xml, /<idDest>2<.*<CFOP>6108</);
  await ligarSefaz('57', 'Ligar o CT-e', () => daTela(/^RNTRC/).fill('12345678'));
  await page.goto(`${base}/#/sefaz/nova/57`); await page.getByRole('button', { name: 'Revisar nota' }).waitFor();
  for (const [papel, doc, nome] of [['Remetente', '52998224725', 'Pessoa Remetente'], ['Destinatário', '11144477735', 'Pessoa Destinatária']]) {
    const f = page.locator('.folha').filter({ has: page.getByRole('heading', { name: papel, exact: true }) });
    await f.getByLabel(/^CPF ou CNPJ/).fill(doc); await f.getByLabel(/^Nome ou razão/).fill(nome); await f.getByLabel(/^Rua/).fill('Rua das Flores'); await f.getByLabel(/^Número/).fill('10'); await f.getByLabel(/^Bairro/).fill('Centro'); await cidadeEm(f, 'São Paulo');
  }
  await daTela(/^Quem paga o frete/).selectOption('remetente'); await daTela(/^O que acompanha a carga/).selectOption('declaracao'); await daTela(/^Descrição do documento/).fill('Declaração de conteúdo');
  await daTela(/^Produto principal/).fill('Móveis'); await daTela(/^Valor da mercadoria/).fill('2.500,00'); await daTela(/^Peso bruto/).fill('1.500'); await daTela(/^Valor do frete/).fill('1.000,00');
  await emitirNaSefaz('1.000,00', 'Ver DACTE');
  await ligarSefaz('62', 'Ligar a NFCom');
  await page.evaluate(async () => { await (await import('/js/api.js')).api('POST', '/api/dfe/produtos/62', { codigo: 'NET', descricao: 'Internet 300 mega', cClass: '0400401', telecom: true, unidade: '4', preco: '99,90', icms: {} }); });
  await page.goto(`${base}/#/sefaz/nova/62`); await daTela(/^Incluir um plano/).selectOption({ index: 1 });
  for (const [rotulo, valor] of [[/^CPF ou CNPJ/, '52998224725'], [/^Nome ou razão/, 'Pessoa Assinante'], ['CEP', '01001000'], ['Número', '10'], ['Rua', 'Praça da Sé'], ['Bairro', 'Sé'], [/^Código do assinante/, '1001'], [/^Número do contrato/, '15'], [/^Início do contrato/, '2026-01-10'], [/^Mês de referência/, '2026-12'], [/^Vencimento/, '2027-01-10']]) await daTela(rotulo).fill(valor);
  await cidadeEm(page, 'São Paulo'); await daTela('Sem boleto ou já paga').check(); await daTela(/^Como é paga/).fill('Pix');
  await emitirNaSefaz('99,90', 'Ver DANFE-COM');
  assert.deepEqual([...sefazEmissao.estado.autorizadas.values()].map((n) => n.cancelada), [true, true, true, true]);
  // Volta para onde o roteiro estava.
  await page.evaluate(async (id) => { await (await import('/js/app.js')).entrarNaEmpresa(id, '/'); }, ids['CONSULTORIA FICTICIA LTDA']);
  await page.locator('#empresa-ativa').getByText('CONSULTORIA FICTICIA LTDA').waitFor();
  // Retenção digitada na tela chega ao rascunho (e à nota): INSS calculado, IRRF digitado com ponto de milhar.
  await page.goto(`${base}/#/nova`); await page.getByLabel(/^Valor do serviço/).fill('10.000,00');
  await page.getByText('Retenções federais').first().click();
  await page.getByLabel(/^IRRF retido/).fill('1.150,00');
  await page.getByRole('button', { name: /11%/ }).click();
  await page.getByText('Salvo na sua conta').waitFor();
  assert.deepEqual((({ irrf, cp }) => ({ irrf, cp }))((await app.ctx.repo.notaPorId(page.url().split('/nota/')[1])).rascunho.retencoesFederais), { irrf: '1150.00', cp: '1100.00' });
  // O que o app não consegue ler não vira outro valor em silêncio: a revisão não segue, e o campo diz o que corrigir.
  const revisarNota = () => page.getByRole('button', { name: 'Revisar nota' }).click();
  await page.getByLabel(/^Competência/).fill('30/11/202');
  await revisarNota(); await page.getByText('Confira a data (dd/mm/aaaa, não futura)').waitFor();
  await page.getByLabel(/^Competência/).fill('01/12/2026');
  await page.getByLabel(/^Alíquota do ISS/).fill('375');
  await revisarNota(); await page.getByText('Não entendi este percentual.').waitFor();
  await page.getByLabel(/^Alíquota do ISS/).fill('');
  await page.getByLabel(/^IRRF retido/).fill('1.1500,00');
  await revisarNota(); await page.getByText('Não entendi este valor.').waitFor();
  assert.match(page.url(), /#\/nota\/[\w-]+$/, 'continua no rascunho');
  await page.getByLabel(/^IRRF retido/).fill('1.150,00');
  await page.getByText('Não entendi este valor.').waitFor({ state: 'hidden' });
  // Fechar o painel no meio da troca cancela a troca; uma busca que termina por trás não o fecha.
  await page.goto(`${base}/#/notas`); await page.getByRole('button', { name: 'Mais ações' }).waitFor();
  await page.route('**/api/conta?empresa=*', async (r) => { await new Promise((ok) => { setTimeout(ok, 900); }); await r.continue(); });
  await page.keyboard.press('Control+k'); await troca.waitFor();
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
  assert.ok(await troca.isVisible(), 'redesenhar a tela por trás não fecha o painel');
  await troca.getByRole('option', { name: /EMPRESA FICTICIA SMOKE MEI/ }).click();
  await troca.getByText(/^Abrindo/).waitFor();
  await troca.getByRole('button', { name: 'Fechar' }).click();
  // Pelo teclado, com texto na busca: Esc também cancela (e não só limpa a busca).
  await page.keyboard.press('Control+k'); await troca.waitFor();
  await troca.getByRole('combobox').fill('smoke'); await page.keyboard.press('Enter');
  await troca.getByText(/^Abrindo/).waitFor(); await page.keyboard.press('Escape'); await troca.waitFor({ state: 'detached' });
  await page.waitForTimeout(1300);
  assert.equal(await page.evaluate(async () => (await import('/js/app.js')).estado.conta.prestadorId), ids['CONSULTORIA FICTICIA LTDA'], 'troca cancelada não acontece depois');
  await page.unroute('**/api/conta?empresa=*');
  // Assistente: raciocínio e consultas à vista, resposta pronta com um toque, Parar, e conversas separadas por empresa.
  const antesDaIa = page.url();
  await page.evaluate(async (id) => {
    const [a, b] = await Promise.all([import('/js/app.js'), import('/js/api.js')]);
    await b.api('PUT', '/api/ia/config', { provedor: 'anthropic', modelo: 'claude-opus-5-6', chave: 'sk-ant-simulada-0000' });
    await a.entrarNaEmpresa(id, '/assistente');
  }, ids['CONSULTORIA FICTICIA LTDA']);
  const caixaIa = page.getByLabel('Mensagem para o assistente'); const conversasIa = page.locator('.ia-lateral .ia-conversa');
  await page.locator('.ia-sugestao', { hasText: 'Emitir uma nota' }).click();
  assert.equal(await caixaIa.inputValue(), 'Emita uma nota de R$ ', 'a sugestão começa o pedido, sem reticências para apagar');
  assert.equal(await conversasIa.count(), 0, 'abrir a tela não cria conversa');
  await caixaIa.fill('Quem são meus clientes?'); await page.keyboard.press('Enter');
  await page.locator('.ia-ao-vivo .ia-passo.pensamento').getByText('Preciso ver os clientes.').waitFor();
  await page.locator('.ia-resposta table').waitFor();
  await page.locator('.ia-trabalho > summary').click();
  await page.locator('.ia-passo.feito').getByText('Procurou clientes').waitFor();
  assert.ok(!(await page.locator('.ia-chat').textContent()).includes('[['), 'a marca das respostas prontas não aparece');
  await page.getByRole('button', { name: 'Ver todos' }).click();
  await page.locator('.ia-usuario').nth(1).getByText('Ver todos').waitFor();
  await page.locator('.ia-resposta table').nth(1).waitFor();
  await caixaIa.fill('algo demorado'); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Parar a resposta' }).click();
  await page.getByText('Você interrompeu a resposta.').waitFor();
  assert.equal(await conversasIa.count(), 1);
  const conversaDaConsultoria = page.url();
  await page.evaluate(async (id) => (await import('/js/app.js')).entrarNaEmpresa(id, '/assistente'), ids['EMPRESA FICTICIA SMOKE MEI']);
  await page.locator('.ia-vazio').waitFor(); assert.equal(await conversasIa.count(), 0, 'o histórico é da empresa aberta');
  await page.goto(conversaDaConsultoria);
  await page.getByText('Esta conversa é da empresa CONSULTORIA FICTICIA LTDA.').waitFor();
  assert.ok(!(await caixaIa.isVisible()), 'não dá para pedir nada pela empresa errada');
  await page.getByRole('button', { name: 'Abrir CONSULTORIA FICTICIA LTDA e continuar' }).click(); await caixaIa.waitFor();
  await page.goto(antesDaIa);

  // Com uma nota a caminho da Receita, o app não troca de empresa.
  const recusa = await page.evaluate(async (id) => { const a = await import('/js/app.js'); a.estado.emitindo = true; try { await a.entrarNaEmpresa(id); return null; } catch (e) { return e.message; } finally { a.estado.emitindo = false; } }, ids['EMPRESA FICTICIA SMOKE MEI']);
  assert.match(recusa, /Aguarde a resposta da Receita/);
  // Escritório: busca de todas as empresas de uma vez (a segunda usa o certificado do escritório, por procuração).
  await page.goto(`${base}/#/empresas`);
  // A lista de empresas começa pelo certificado do escritório, com quantas empresas o usam.
  await page.getByRole('link', { name: /Certificado do escritório \(procuração\).*1 de 2 empresas por procuração/ }).waitFor();
  await page.getByText('Mais ações').click();
  await page.getByRole('button', { name: 'Buscar notas de todas na Receita' }).click();
  await page.getByText(/Última busca em todas as empresas/).waitFor();
  // Procuração em várias empresas de uma vez, na tela do certificado do escritório.
  await page.goto(`${base}/#/procurador`);
  await page.getByRole('heading', { name: 'Empresas atendidas por procuração' }).waitFor();
  // A consulta deu certo: a tela mostra que a Receita aceitou a procuração da empresa.
  await page.getByText(/Aceita pela Receita na consulta de/).waitFor();
  assert.equal(await page.getByRole('checkbox', { name: /CONSULTORIA FICTICIA LTDA/ }).isChecked(), true);
  assert.equal(await page.getByRole('checkbox', { name: /EMPRESA FICTICIA SMOKE MEI/ }).isChecked(), false);
  // "Conferir todas na Receita" leva à lista de empresas, que acompanha a consulta.
  await page.getByRole('button', { name: 'Conferir todas na Receita' }).click();
  // Primeiro a troca de tela: enquanto espera, o próprio botão também diz "Consultando a Receita…".
  await page.waitForURL(/#\/empresas$/);
  await page.getByText(/Última busca em todas as empresas|Consultando a Receita/).first().waitFor();
  await page.goto(`${base}/#/empresas`);
  await page.getByRole('button', { name: /EMPRESA FICTICIA SMOKE MEI/ }).click();
  await page.locator('#empresa-ativa').getByText('EMPRESA FICTICIA SMOKE MEI').waitFor();

  // Conectado no aparelho: a saída fica à vista no Início e volta à tela de usuário e senha.
  await page.goto(`${base}/#/`);
  // A moldura também diz quem está conectado (escondido no celular, fica no "Mais"): vale o que está à vista.
  await page.getByText('Conectado como 529.982.247-25').filter({ visible: true }).first().waitFor();
  await page.getByRole('button', { name: 'Sair da conta', exact: true }).click();
  await page.getByLabel('CPF, CNPJ ou e-mail').waitFor();
  // Esqueci a senha: troca com o código de recuperação (sem e-mail) e recebe um código novo.
  await page.getByRole('link', { name: 'Esqueci a minha senha' }).click();
  await page.getByRole('heading', { name: 'Tenho o código de recuperação' }).waitFor();
  await page.getByLabel('CPF, CNPJ ou e-mail da conta').first().fill('529.982.247-25');
  await page.getByLabel('Código de recuperação', { exact: true }).fill(codigoA.toLowerCase());
  await page.getByLabel(/^Nova senha/).last().fill('senha-nova-smoke');
  await page.getByLabel(/^Repita a nova senha/).last().fill('senha-nova-smoke');
  await page.getByRole('button', { name: 'Trocar a senha com o código' }).click();
  await page.getByText('Senha alterada.').waitFor();
  const codigoNovo = (await page.locator('#novo-codigo').innerText()).trim();
  assert.ok(codigoNovo && codigoNovo !== codigoA, 'o código usado deixa de valer e um novo é mostrado');
  await page.goto(base);
  // Volta entrando com o CPF como usuário e a senha nova: com duas empresas, cai na lista.
  await page.getByLabel('CPF, CNPJ ou e-mail').fill('52998224725');
  await page.getByLabel(/^Senha/).fill('senha-nova-smoke');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByText('2 de 2 empresas').waitFor();
  await page.getByRole('button', { name: 'Sair da conta', exact: true }).click();
  await page.getByRole('button', { name: 'Fazer primeiro acesso' }).click();
  await page.getByLabel(/^E-mail/).fill('smoke-b@example.invalid');
  await page.getByLabel(/^Senha/).fill('senha-segura-1');
  await page.getByLabel(/^Repita a senha/).fill('senha-segura-1');
  await page.getByRole('button', { name: 'Criar acesso', exact: true }).click();
  await page.getByLabel('Guardei o código em lugar seguro.').check();
  await page.getByRole('button', { name: /Guardei o código — continuar/ }).click();
  await page.getByLabel('CNPJ da empresa').waitFor();
  const draftsB = await page.evaluate(async () => (await import('/js/store.js')).rascunhosLocais());
  assert.equal(draftsB.length, 0, 'B não pode ver o draft de A');
  // Ao voltar à empresa A o rascunho local foi sincronizado — sempre no ambiente de A.
  const dono = await app.ctx.db.get('SELECT u.email FROM notas n JOIN prestadores p ON p.id = n.prestador_id JOIN usuarios u ON u.id = p.usuario_id WHERE n.id = ?', idLocal);
  assert.ok(!dono || dono.email === 'smoke-a@example.invalid', 'rascunho de A nunca vai para B');
  // Verificação em duas etapas: liga com o autenticador e entra de novo com um código de reserva.
  await page.goto(`${base}/#/conta`);
  const etapas = page.locator('.duas-etapas');
  await etapas.getByLabel('Senha atual').fill('senha-segura-1');
  await etapas.getByRole('button', { name: 'Ligar' }).click();
  await etapas.locator('.qr-etapa').waitFor();
  const { codigoDoPasso } = await import('../src/security/duas-etapas.js');
  const bits = [...(await etapas.locator('.chave-etapa').innerText()).replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  await etapas.getByLabel(/^Código do autenticador/).fill(codigoDoPasso(Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))), Math.floor(Date.now() / 30_000)));
  await etapas.getByRole('button', { name: 'Ligar a verificação' }).click();
  const reserva = await etapas.locator('.codigos-reserva li').first().innerText();
  await etapas.getByLabel('Guardei os códigos').check();
  await etapas.getByRole('button', { name: 'Concluir' }).click();
  await etapas.getByText('Ligada desde').waitFor();
  await page.getByRole('button', { name: 'Sair da conta' }).click();
  await page.getByLabel('CPF, CNPJ ou e-mail').fill('smoke-b@example.invalid');
  await page.getByLabel('Senha', { exact: true }).fill('senha-segura-1');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByLabel(/^Código do autenticador/).fill(reserva);
  assert.equal(await page.evaluate(async () => (await fetch('/api/conta')).status), 401, 'a senha sozinha não abre a conta');
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await page.getByLabel(/^Código do autenticador/).waitFor({ state: 'detached' });
  await page.goto(`${base}/#/conta`);
  await page.getByLabel('Confirme sua senha para excluir').fill('senha-segura-1');
  await page.locator('#exclusao-confirmada').check();
  await page.getByRole('button', { name: 'Excluir minha conta e dados' }).click();
  await page.getByRole('button', { name: 'Fazer primeiro acesso' }).waitFor();
  await page.goto(`${base}/privacidade.html`);
  await page.getByText('Responsável fictício de teste', { exact: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.violacoesCsp), []);
  assert.deepEqual(erros, []);
  console.log('Smoke web aprovado: primeiro acesso e login por CPF, emissão assistida pelo Emissor Nacional, procuração eletrônica, cadastro pelo CNPJ, A1, várias empresas, notas tomadas, revisão/emissão simulada, XML/PDF, painel do Início, lista por mês e exportação CSV, notas emitidas fora do app e canceladas no portal, assistente ao vivo (raciocínio, consultas, Parar, conversas por empresa), troca rápida de empresa (mesma área e mês, teclado, Voltar), pendências das outras empresas só na tela delas, busca de todas as empresas, isolamento A/B, NF-e, NFC-e, CT-e e NFCom na SEFAZ simulada, exclusão e privacidade; CSP ativa.');
} catch (e) {
  if (page) {
    await mkdir('test-results', { recursive: true });
    await page.screenshot({ path: 'test-results/smoke-falha.png', fullPage: true }).catch(() => {});
  }
  throw e;
} finally {
  await browser?.close();
  await app.close();
  await sefin.fechar();
  await sefaz.fechar(); await sefazEmissao.fechar();
}
