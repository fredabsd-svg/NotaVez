// Assistente ao vivo: transmissão dos dois dialetos, passos em português, "Parar", conversas separadas por empresa,
// respostas prontas, sugestões do momento e as ferramentas de análise e cálculo.
process.env.NODE_ENV = 'test';
process.env.NOTAVEZ_ESPERA_REENVIO_MS = '0';
process.env.NOTAVEZ_TIMEOUT_SEFIN_MS = '1500';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCertificadoTeste } from './apoio/certificado-teste.js';
import { iniciarSefinSimulada } from './apoio/sefin-simulada.js';

const { criarApp } = await import('../src/app.js');
const { criarClienteSefin } = await import('../src/fiscal/sefin/cliente.js');
const { ambientesSefin } = await import('../src/config.js');
const { chamarModelo, separadorDeRaciocinio, ErroParada, ErroIA } = await import('../src/ia/adaptadores.js');
const { DEFINICOES } = await import('../src/ia/ferramentas.js');
const { FERRAMENTAS_COM_PASSO, passoAgora, passoFeito } = await import('../src/ia/passos.js');
const { separarOpcoes, tituloDe } = await import('../src/ia/servico.js');
const { aliquotaSimples } = await import('../src/fiscal/regras/simples-servicos.js');

const cert = gerarCertificadoTeste({ cnpj: '11222333000181' });
let sefin; let app; let modelo = null; const pedidos = [];
before(async () => {
  sefin = await iniciarSefinSimulada({ caPem: cert.caPem, caChavePem: cert.caChavePem, certClientePem: cert.certPem });
  Object.assign(ambientesSefin.producao_restrita, { sefin: sefin.baseUrl, parametros: sefin.baseParametros });
  app = await criarApp({ banco: ':memory:', logger: false, servirWeb: false, vigiaIaMs: 20, fabricaCliente: (o) => criarClienteSefin({ ...o, ca: sefin.ca }),
    chamarIa: async (op) => { pedidos.push(op); return modelo(op); }, listarModelosIa: async () => [] });
});
after(async () => { await app.close(); await sefin.fechar(); });

let contador = 0;
async function conta(email, perfil = {}) {
  const remoteAddress = `198.51.100.${++contador}`; let cookie = '';
  const api = async (method, url, payload, cabecalhos = {}) => {
    const r = await app.inject({ method, url, payload, remoteAddress, headers: { cookie, ...(method !== 'GET' ? { 'x-notavez': '1' } : {}), ...cabecalhos } });
    const sc = r.headers['set-cookie']; if (sc) cookie = (Array.isArray(sc) ? sc : [sc]).map((c) => c.split(';')[0]).join('; ');
    return { status: r.statusCode, tipo: r.headers['content-type'] || '', headers: r.headers, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  await api('POST', '/api/conta/cadastrar', { email, senha: 'senha-segura-1' });
  await api('PUT', '/api/perfil', { documento: '11.222.333/0001-81', nome: 'Empresa Um', municipioIbge: '3550308', opSimpNac: '2', ...perfil });
  await api('POST', '/api/certificado', { pfxBase64: cert.pfx.toString('base64'), senha: cert.senha, consentimento: true });
  assert.equal((await api('PUT', '/api/ia/config', { provedor: 'anthropic', modelo: 'claude-opus-5-6', chave: 'sk-ant-teste-0000' })).status, 200);
  api.eventos = async (url, corpo, cab = {}) => {
    const r = await api('POST', url, corpo, { accept: 'text/event-stream', ...cab });
    return { ...r, eventos: r.tipo.includes('event-stream') ? r.body.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))) : [] };
  };
  api.nova = async (cab = {}) => (await api('POST', '/api/ia/conversas', {}, cab)).body.conversa.id;
  return api;
}
const pede = (...chamadas) => ({ texto: '', chamadas: chamadas.map(([nome, args], i) => ({ id: `t${Date.now()}_${i}_${Math.random()}`, nome, args })), fim: 'ferramentas', nativo: null, modeloUsado: 'roteiro' });
const diz = (texto) => ({ texto, chamadas: [], fim: 'fim', nativo: null, modeloUsado: 'roteiro' });
const resultados = (op) => { const m = op.historico.findLast((x) => x.papel === 'ferramentas'); return m.resultados.map((x) => JSON.parse(x.conteudo)); };

// ---------------------------------------------------------------- transmissão dos provedores
const sse = (linhas, { quebrar = 0 } = {}) => async (url, op) => {
  sse.ultimo = { url: String(url), corpo: JSON.parse(op.body) };
  const bytes = new TextEncoder().encode(linhas.join(''));
  const partes = quebrar ? Array.from({ length: Math.ceil(bytes.length / quebrar) }, (_, i) => bytes.slice(i * quebrar, (i + 1) * quebrar)) : [bytes];
  return new Response(new ReadableStream({ start(c) { for (const p of partes) c.enqueue(p); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const anthropic = (tipo, dados) => `event: ${tipo}\ndata: ${JSON.stringify({ type: tipo, ...dados })}\n\n`;
const base = { chave: 'k', sistemaFixo: 'F', sistemaVariavel: 'V', historico: [{ papel: 'usuario', texto: 'oi' }], ferramentas: [{ nome: 'buscar_clientes', descricao: 'd', parametros: { type: 'object', properties: {} } }] };

test('Anthropic ao vivo: raciocínio, texto e ferramenta chegam aos pedaços; a resposta final sai inteira', async () => {
  const eventos = [];
  const r = await chamarModelo({ ...base, provedor: 'anthropic', modelo: 'claude-opus-5-6', esforco: 'high', aoEvento: (e) => eventos.push(e), fetch: sse([
    anthropic('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }),
    anthropic('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
    anthropic('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Preciso achar ' } }), anthropic('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'a Maria.' } }),
    anthropic('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig' } }), anthropic('content_block_stop', { index: 0 }),
    anthropic('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }), anthropic('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Vou procurar.' } }), anthropic('content_block_stop', { index: 1 }),
    anthropic('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'buscar_clientes', input: {} } }),
    anthropic('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"busca":' } }), anthropic('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '"maria"}' } }), anthropic('content_block_stop', { index: 2 }),
    anthropic('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 9 } }), anthropic('message_stop', {}),
  ], { quebrar: 37 }) });
  assert.equal(eventos.filter((e) => e.tipo === 'pensamento').map((e) => e.texto).join(''), 'Preciso achar a Maria.');
  assert.equal(eventos.filter((e) => e.tipo === 'texto').map((e) => e.texto).join(''), 'Vou procurar.');
  assert.ok(eventos.some((e) => e.tipo === 'preparando' && e.nome === 'buscar_clientes'));
  assert.deepEqual(r.chamadas, [{ id: 'toolu_1', nome: 'buscar_clientes', args: { busca: 'maria' } }]);
  assert.equal(r.fim, 'ferramentas');
  assert.equal(r.nativo.conteudo[0].signature, 'sig', 'o bloco de raciocínio volta inteiro na próxima chamada');
  assert.equal(sse.ultimo.corpo.stream, true);
  assert.equal(sse.ultimo.corpo.thinking.display, 'summarized', 'sem isto o raciocínio chega vazio');
  assert.equal(sse.ultimo.corpo.fallbacks, 'default');
});

test('formato OpenAI ao vivo: raciocínio, ferramenta em pedaços, <think> no texto, resposta cortada e provedor que não transmite', async () => {
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ model: 'm1', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  const rodar = async (provedor, linhas, extra = {}, op = {}) => { const eventos = []; const r = await chamarModelo({ ...base, provedor, modelo: 'm1', aoEvento: (e) => eventos.push(e), fetch: Array.isArray(linhas) ? sse(linhas, op) : linhas, ...extra }); const junto = (t) => eventos.filter((e) => e.tipo === t).map((e) => e.texto).join(''); return { r, eventos, pensado: junto('pensamento'), escrito: junto('texto') }; };
  const a = await rodar('deepseek', [chunk({ role: 'assistant', reasoning_content: 'Busco ' }), chunk({ reasoning_content: 'a cliente.' }), chunk({ content: 'Um momento.' }),
    chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'buscar_clientes', arguments: '' } }] }), chunk({ tool_calls: [{ index: 0, function: { arguments: '{"busca":"jo' } }] }), chunk({ tool_calls: [{ index: 0, function: { arguments: 'ão"}' } }] }),
    chunk({}, 'tool_calls'), 'data: [DONE]\n\n'], {}, { quebrar: 11 });
  assert.deepEqual([a.pensado, a.escrito, a.r.fim, a.r.nativo.raciocinio], ['Busco a cliente.', 'Um momento.', 'ferramentas', 'Busco a cliente.']);
  assert.deepEqual(a.r.chamadas, [{ id: 'c1', nome: 'buscar_clientes', args: { busca: 'joão' } }]);
  // MiniMax e outros: o raciocínio vem dentro do texto, e a marca pode chegar cortada.
  const b = await rodar('minimax', ['<th', 'ink>penso', ' aqui</thi', 'nk>\n\nPron', 'to: <think> é uma marca.'].map((t) => chunk({ content: t })).concat(chunk({}, 'stop')));
  assert.deepEqual([b.pensado, b.escrito, b.r.texto, b.r.nativo.raciocinio], ['penso aqui', 'Pronto: <think> é uma marca.', 'Pronto: <think> é uma marca.', 'penso aqui']);
  // Caiu no meio: a ferramenta pela metade não pode ser executada.
  await assert.rejects(rodar('openai', [chunk({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'emitir_nota', arguments: '{"nota' } }] })]), /caiu no meio/);
  await assert.rejects(rodar('openrouter', ['data: {"error":{"code":402,"message":"sem saldo"}}\n\n']), /falta de créditos/);
  // Sem transmissão: a resposta comum continua valendo.
  const c = await rodar('qwen', async () => new Response(JSON.stringify({ model: 'q', choices: [{ message: { content: 'Olá' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } }));
  assert.deepEqual([c.escrito, c.r.texto], ['Olá', 'Olá']);
  // OpenRouter: o nível só vai quando a pessoa escolheu, e os detalhes do raciocínio voltam montados.
  const d = await rodar('openrouter', [chunk({ reasoning: 'x', reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'pen' }] }), chunk({ reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'so', signature: 's' }] }), chunk({ content: 'ok' }, 'stop')], { esforco: 'high' });
  assert.deepEqual(sse.ultimo.corpo.reasoning, { effort: 'high' });
  assert.deepEqual(d.r.nativo.detalhes, [{ type: 'reasoning.text', index: 0, text: 'penso', signature: 's' }]);
  await rodar('openrouter', [chunk({ content: 'ok' }, 'stop')], { historico: [{ papel: 'usuario', texto: 'a' }, { papel: 'assistente', texto: 'b', chamadas: [], nativo: d.r.nativo }, { papel: 'usuario', texto: 'c' }] });
  assert.equal(sse.ultimo.corpo.reasoning, undefined);
  assert.equal(sse.ultimo.corpo.messages[2].reasoning_details[0].text, 'penso');
  // Nível de raciocínio só nos modelos da OpenAI que o aceitam.
  await rodar('openai', [chunk({ content: 'ok' }, 'stop')], { modelo: 'gpt-4.1', esforco: 'high' }); assert.equal(sse.ultimo.corpo.reasoning_effort, undefined);
  await rodar('openai', [chunk({ content: 'ok' }, 'stop')], { modelo: 'gpt-5', esforco: 'high' }); assert.equal(sse.ultimo.corpo.reasoning_effort, 'high');
  const partes = []; const s = separadorDeRaciocinio((t) => partes.push(['p', t]), (t) => partes.push(['t', t])); s.mandar('  <'); s.fim(); assert.deepEqual(partes, [['t', '  <']]);
});

test('resposta cortada nunca executa ferramenta, nos dois dialetos e com ou sem transmissão', async () => {
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ model: 'm1', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  const ferramenta = { tool_calls: [{ index: 0, id: 'c1', function: { name: 'clonar_nota', arguments: '' } }] };
  for (const motivo of ['length', 'content_filter', 'insufficient_system_resource', 'network_error', null]) {
    const r = await chamarModelo({ ...base, provedor: 'deepseek', modelo: 'm1', aoEvento: () => {}, fetch: sse([chunk(ferramenta), ...(motivo ? [chunk({}, motivo)] : []), 'data: [DONE]\n\n']) });
    assert.deepEqual([r.chamadas, r.fim === 'ferramentas'], [[], false], `${motivo}`);
    const direto = await chamarModelo({ ...base, provedor: 'deepseek', modelo: 'm1', fetch: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'x', ...ferramenta }, finish_reason: motivo }] }), { headers: { 'content-type': 'application/json' } }) });
    assert.deepEqual(direto.chamadas, [], `${motivo} sem transmissão`);
  }
  const texto = await chamarModelo({ ...base, provedor: 'zhipu', modelo: 'm1', aoEvento: () => {}, fetch: sse([chunk({ content: 'pela met' }, 'network_error')]) });
  assert.equal(texto.fim, 'limite', 'texto cortado não passa por completo');
  for (const parada of ['max_tokens', 'model_context_window_exceeded']) {
    const r = await chamarModelo({ ...base, provedor: 'anthropic', modelo: 'claude-opus-5-6', fetch: async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason: parada, content: [{ type: 'tool_use', id: 't', name: 'emitir_nota', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } }) });
    assert.deepEqual([r.fim, r.chamadas, r.nativo], ['limite', [], null], parada);
  }
  // Duas chamadas inteiras com o mesmo índice são duas chamadas.
  const duas = await chamarModelo({ ...base, provedor: 'personalizado', baseUrl: 'https://exemplo.invalid/v1', modelo: 'm1', aoEvento: () => {}, fetch: sse([chunk({ tool_calls: [{ index: 0, id: 'a', function: { name: 'ver_nota', arguments: '{"notaId":"1"}' } }] }), chunk({ tool_calls: [{ index: 0, id: 'b', function: { name: 'ver_nota', arguments: '{"notaId":"2"}' } }] }), chunk({}, 'tool_calls')]) });
  assert.deepEqual(duas.chamadas.map((x) => x.args.notaId), ['1', '2']);
  // Modelo que recusa o nível de raciocínio junto com ferramentas: responde sem ele.
  const corpos = [];
  const r = await chamarModelo({ ...base, provedor: 'openai', modelo: 'gpt-5', esforco: 'high', aoEvento: () => {}, fetch: async (u, o) => { corpos.push(JSON.parse(o.body)); return corpos.length === 1 ? new Response(JSON.stringify({ error: { message: 'Function tools with reasoning_effort are not supported.' } }), { status: 400 }) : sse([chunk({ content: 'ok' }, 'stop')])(u, o); } });
  assert.deepEqual([r.texto, corpos[0].reasoning_effort, corpos[1].reasoning_effort], ['ok', 'high', undefined]);
});

test('Parar aceito = nada mais é feito, mesmo com o banco lento; sem conseguir conferir, também não', async () => {
  const api = await conta('parar-lento@exemplo.com');
  const id = await api.nova(); const { db, repo } = app.ctx; const lerOriginal = db.get; const salvar = repo.salvarServico;
  let feitas = 0; repo.salvarServico = async (...a) => { feitas++; return salvar.apply(repo, a); };
  const servico = ['cadastrar_servico', { apelido: 'X', cTribNac: '010101', descricao: 'a' }];
  try {
    // A conferência periódica está no ar (leitura antiga) quando a pessoa para: a leitura nova, antes da ferramenta, decide.
    db.get = async (sql, ...p) => { const r = await lerOriginal.call(db, sql, ...p); if (/SELECT ocupada_ate FROM ia_conversas/.test(sql)) await new Promise((ok) => { setTimeout(ok, 60); }); return r; };
    modelo = async () => { await new Promise((ok) => { setTimeout(ok, 40); }); assert.equal((await api('POST', `/api/ia/conversas/${id}/parar`, {})).body.ok, true); return pede(servico); };
    await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'cadastre' });
    assert.equal(feitas, 0, 'parou antes de a ferramenta começar');
    db.get = async (sql, ...p) => { if (/SELECT ocupada_ate FROM ia_conversas/.test(sql)) throw new Error('banco fora'); return lerOriginal.call(db, sql, ...p); };
    modelo = () => pede(servico);
    const r = await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'cadastre' });
    assert.equal(feitas, 0); assert.ok(r.eventos.at(-1).erro);
  } finally { db.get = lerOriginal; repo.salvarServico = salvar; }
});

test('falha do provedor no meio: o texto já lido continua na conversa', async () => {
  const api = await conta('meio@exemplo.com'); const id = await api.nova();
  modelo = (op) => { op.aoEvento({ tipo: 'texto', texto: 'O faturamento foi de R$ 10,00. [[opç' }); throw new ErroIA('O provedor caiu.'); };
  const fim = (await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'quanto faturei?' })).eventos.at(-1);
  assert.equal(fim.erro, 'O provedor caiu.');
  assert.match(fim.conversa.itens.at(-1).texto, /^O faturamento foi de R\$ 10,00\.\n\n\(A resposta parou aqui/);
});

test('"Parar" durante a chamada interrompe os dois dialetos sem virar erro do provedor', async () => {
  for (const provedor of ['anthropic', 'openai']) {
    const c = new AbortController(); setTimeout(() => c.abort(), 30);
    const fetch = (url, op) => new Promise((_, falha) => { op.signal.addEventListener('abort', () => falha(op.signal.reason)); });
    await assert.rejects(chamarModelo({ ...base, provedor, modelo: 'claude-opus-5-6', aoEvento: () => {}, sinal: c.signal, fetch }), (e) => e instanceof ErroParada, provedor);
  }
});

// ---------------------------------------------------------------- a conversa ao vivo
test('ao vivo: cada passo aparece com o que foi procurado e encontrado, e a conversa gravada conta a mesma história', async () => {
  const api = await conta('vivo@exemplo.com');
  await api('POST', '/api/clientes', { documento: '529.982.247-25', nome: 'Maria da Silva' });
  const id = await api.nova();
  modelo = (op) => {
    assert.equal(op.esforco, 'high', 'na Anthropic, sem escolha, raciocina a fundo');
    if (op.historico.at(-1).papel === 'usuario') { op.aoEvento({ tipo: 'pensamento', texto: 'Procurar ' }); op.aoEvento({ tipo: 'pensamento', texto: 'a Maria.' }); op.aoEvento({ tipo: 'texto', texto: 'Vou procurar.' }); op.aoEvento({ tipo: 'preparando', nome: 'buscar_clientes' });
      return { ...pede(['buscar_clientes', { busca: 'maria' }], ['ver_nota', { notaId: 'nao-existe' }]), texto: 'Vou procurar.', nativo: { dialeto: 'openai', raciocinio: 'Procurar a Maria.' } }; }
    op.aoEvento({ tipo: 'texto', texto: 'Achei a **Maria**.' });
    return diz('Achei a **Maria**.\n\n[[opções: Emitir para ela | Ver as notas dela]]');
  };
  const r = await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'quem é a maria?' });
  assert.equal(r.status, 200);
  assert.match(r.headers['cache-control'], /no-transform/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff', 'os cabeçalhos de segurança valem também aqui');
  assert.equal(r.eventos[0].tipo, 'inicio');
  assert.equal(r.eventos.find((e) => e.tipo === 'pensamento').texto, 'Procurar a Maria.', 'pedaços pequenos saem juntos');
  const passos = r.eventos.filter((e) => e.tipo === 'passo');
  assert.deepEqual(passos.map((p) => p.estado), ['fazendo', 'feito', 'fazendo', 'erro']);
  assert.equal(passos[0].texto, 'Procurando clientes “maria”');
  assert.equal(passos[1].detalhe, '1 encontrado');
  assert.match(passos[1].itens[0], /Maria da Silva · 529\.982\.247-25/);
  const fim = r.eventos.at(-1);
  assert.equal(fim.tipo, 'fim'); assert.equal(fim.erro, null);
  const item = fim.conversa.itens.at(-1);
  assert.deepEqual(item.passos.map((p) => p.tipo), ['pensamento', 'comentario', 'ferramenta', 'ferramenta']);
  assert.equal(item.texto, 'Achei a **Maria**.');
  assert.deepEqual(item.opcoes, ['Emitir para ela', 'Ver as notas dela']);
  assert.equal(item.acoes.length, 2, 'versões antigas do app continuam com a lista delas');
  assert.ok(!JSON.stringify(item).includes('"args"'));
  assert.deepEqual((await api('GET', `/api/ia/conversas/${id}`)).body.conversa.itens, fim.conversa.itens, 'reabrir mostra o mesmo');
  // Opções respondidas somem; erro do provedor no meio chega pelo próprio fluxo.
  modelo = () => { const e = new Error('interno'); throw e; };
  const r2 = await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'Emitir para ela' });
  assert.match(r2.eventos.at(-1).erro, /Falha inesperada/);
  assert.equal(r2.eventos.at(-1).conversa.itens[1].opcoes, undefined);
});

test('pedido recusado antes de começar é um erro comum, com status (e não uma transmissão)', async () => {
  const api = await conta('recusa@exemplo.com');
  const id = await api.nova();
  const vazia = await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: '  ' });
  assert.equal(vazia.status, 422); assert.match(vazia.tipo, /json/);
  assert.equal((await api.eventos('/api/ia/conversas/nao-existe/mensagens', { texto: 'oi' })).status, 404);
});

test('Parar: guarda o que já foi escrito, não começa as ferramentas seguintes e libera a conversa', async () => {
  const api = await conta('parar@exemplo.com');
  const id = await api.nova();
  modelo = (op) => { op.aoEvento({ tipo: 'texto', texto: 'Começando a ' }); return new Promise((_, falha) => { op.sinal.addEventListener('abort', () => falha(new ErroParada())); }); };
  const resposta = api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'conte tudo' });
  let ok = false; for (let i = 0; i < 100 && !ok; i++) { await new Promise((r) => { setTimeout(r, 10); }); ok = (await api('POST', `/api/ia/conversas/${id}/parar`, {})).body.ok; }
  assert.ok(ok, 'o pedido de parar foi aceito');
  const itens = (await resposta).eventos.at(-1).conversa.itens;
  assert.deepEqual(itens.map((i) => [i.tipo, i.texto]), [['usuario', 'conte tudo'], ['assistente', 'Começando a'], ['aviso', 'Você interrompeu a resposta.']]);
  assert.equal((await api('POST', `/api/ia/conversas/${id}/parar`, {})).body.ok, false, 'nada em andamento');
  // Numa rodada com duas gravações: a segunda não acontece, e o modelo fica sabendo.
  modelo = (op) => (op.historico.at(-1).papel === 'usuario' ? pede(['cadastrar_servico', { apelido: 'Um', cTribNac: '010101', descricao: 'a' }], ['cadastrar_servico', { apelido: 'Dois', cTribNac: '010101', descricao: 'b' }]) : diz('não devia chegar aqui'));
  const { repo } = app.ctx; const salvar = repo.salvarServico;
  repo.salvarServico = async (...a) => { const r = await salvar.apply(repo, a); await api('POST', `/api/ia/conversas/${id}/parar`, {}); return r; };
  try { await api.eventos(`/api/ia/conversas/${id}/mensagens`, { texto: 'cadastre dois' }); } finally { repo.salvarServico = salvar; }
  assert.deepEqual((await api('GET', '/api/servicos')).body.servicos.map((s) => s.apelido), ['Um']);
  modelo = (op) => { assert.match(op.historico.findLast((m) => m.papel === 'ferramentas').resultados[1].conteudo, /Não foi feita/); return diz('certo'); };
  assert.equal((await api('POST', `/api/ia/conversas/${id}/mensagens`, { texto: 'e agora?' })).body.erro, null);
});

test('conversas separadas por empresa: histórico, trava contra a empresa errada e limite próprio', async () => {
  const api = await conta('separa@exemplo.com');
  const um = (await api('GET', '/api/conta')).body.prestadorId;
  const dois = (await api('POST', '/api/empresas', { tipoDocumento: 'CNPJ', documento: '11444777000161', nome: 'Empresa Dois', municipioIbge: '3550308', opSimpNac: '1', cstPisCofins: '01', aliqPis: '0,65', aliqCofins: '3,00', pTotTribFed: '13,45', pTotTribMun: '5,00' })).body.empresaId;
  assert.ok(um && dois);
  const em = (e) => ({ 'x-notavez-prestador': e });
  modelo = () => diz('ok');
  const a = await api.nova(em(um)); const b = await api.nova(em(dois)); await api.nova(em(dois));
  await api('POST', `/api/ia/conversas/${a}/mensagens`, { texto: 'assunto da um' }, em(um));
  await api('POST', `/api/ia/conversas/${b}/mensagens`, { texto: 'assunto da dois' }, em(dois));
  const titulos = async (e, url = '/api/ia/conversas') => (await api('GET', url, undefined, em(e))).body.conversas.map((c) => `${c.empresaNome}: ${c.titulo}`);
  assert.deepEqual(await titulos(um), ['Empresa Um: assunto da um']);
  assert.deepEqual(await titulos(dois), ['Empresa Dois: assunto da dois'], 'a aberta e não usada não aparece');
  assert.equal((await titulos(um, '/api/ia/conversas?todas=1')).length, 2);
  const abertura = (await api('GET', '/api/ia/abertura', undefined, em(um))).body;
  assert.deepEqual([abertura.conversas.length, abertura.emOutrasEmpresas, abertura.config.configurado], [1, 1, true]);
  // Com a Dois aberta, a conversa da Um não anda (e não muda de dona, como acontecia).
  const antes = pedidos.length;
  const recusa = await api('POST', `/api/ia/conversas/${a}/mensagens`, { texto: 'emita uma nota' }, em(dois));
  assert.deepEqual([recusa.status, recusa.body.codigo, recusa.body.empresaId], [409, 'CONVERSA_DE_OUTRA_EMPRESA', um]);
  assert.equal(pedidos.length, antes, 'nada foi ao provedor');
  assert.equal((await api('GET', `/api/ia/conversas/${a}`, undefined, em(dois))).body.conversa.empresaNome, 'Empresa Um');
  // O limite é por empresa: usar muito a Dois não apaga as da Um.
  const { db } = app.ctx; const linha = await db.get('SELECT * FROM ia_conversas WHERE id = ?', b);
  for (let i = 0; i < 60; i++) await db.run('INSERT INTO ia_conversas (id, usuario_id, prestador_id, titulo_cifrado, mensagens_cifradas, pendentes_cifrados, versao, criado_em, atualizado_em) VALUES (?,?,?,?,?,?,2,?,?)', `x${i}`, linha.usuario_id, dois, linha.titulo_cifrado, linha.mensagens_cifradas, linha.pendentes_cifrados, linha.criado_em, `2099-01-01T00:00:${String(i).padStart(2, '0')}.000Z`);
  await api.nova(em(dois));
  assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM ia_conversas WHERE prestador_id = ? AND versao > 1', dois)).n), 50);
  assert.deepEqual(await titulos(um), ['Empresa Um: assunto da um']);
  // Outra conta não vê, não para e não abre.
  const outra = await conta('separa-outra@exemplo.com');
  assert.equal((await outra('GET', `/api/ia/conversas/${a}`)).status, 404);
  assert.equal((await outra('POST', `/api/ia/conversas/${a}/parar`, {})).body.ok, false);
});

test('sugestões do momento: começam pelo que está pendente na empresa aberta', async () => {
  const api = await conta('sugere@exemplo.com');
  const ver = async () => (await api('GET', '/api/ia/abertura')).body.sugestoes;
  const novas = await ver();
  assert.equal(novas[0].titulo, 'Emitir uma nota'); assert.equal(novas[0].enviar, false);
  assert.ok(novas.some((s) => /limite do MEI/.test(s.titulo)), 'empresa MEI');
  assert.ok(!novas.some((s) => /Repetir/.test(s.titulo)), 'sem nota emitida não há o que repetir');
  const { nota } = (await api('POST', '/api/notas', { rascunho: { tomador: { tipo: 'CPF', documento: '52998224725', nome: 'João' }, cTribNac: '010101', descricao: 'x', valor: '100.00' } })).body;
  await app.ctx.db.run("UPDATE notas SET situacao = 'rejeitada' WHERE id = ?", nota.id);
  assert.match((await ver())[0].titulo, /Corrigir a nota rejeitada/);
  assert.match((await ver())[0].detalhe, /João · R\$ 100,00/);
  const presumido = await conta('sugere2@exemplo.com', { opSimpNac: '1', cstPisCofins: '01', aliqPis: '0,65', aliqCofins: '3,00', pTotTribFed: '13,45', pTotTribMun: '5,00' });
  assert.ok(!(await presumido('GET', '/api/ia/abertura')).body.sugestoes.some((s) => /MEI/.test(s.titulo)));
});

test('troca rápida: modelo e profundidade do raciocínio, sem mexer na chave', async () => {
  const api = await conta('rapida@exemplo.com');
  assert.equal((await api('PUT', '/api/ia/config/modelo', { esforco: 'low' })).body.config.esforco, 'low');
  const c = (await api('PUT', '/api/ia/config/modelo', { modelo: 'claude-sonnet-5-6' })).body.config;
  assert.deepEqual([c.modelo, c.esforco, c.chaveFinal, c.raciocinio.nivel], ['claude-sonnet-5-6', 'low', '••••0000', 'low']);
  const deepseek = (await api('PUT', '/api/ia/config', { provedor: 'deepseek', modelo: 'deepseek-chat', chave: 'sk-teste-0000' })).body.config;
  assert.deepEqual(deepseek.raciocinio, { ajustavel: false, nivel: '' }, 'a tela não promete um nível que o provedor não recebe');
  assert.equal((await api('PUT', '/api/ia/config/modelo', { esforco: 'enorme' })).status, 422);
  assert.equal((await api('PUT', '/api/ia/config/modelo', {})).status, 422);
});

// ---------------------------------------------------------------- análise e cálculo
test('analisar_notas soma tudo por cliente, com retenções, e calcular_simples usa a receita do app', async () => {
  const api = await conta('analise@exemplo.com', { opSimpNac: '3', regApTribSN: '1', pTotTribSN: '6,00', aliqIssSN: '2,00' });
  const { db } = app.ctx;
  const nota = async (nome, documento, valor, competencia, extra = {}, situacao = 'emitida') => {
    const { nota: n } = (await api('POST', '/api/notas', { rascunho: { tomador: { tipo: 'CPF', documento, nome }, cTribNac: '010101', descricao: 'x', valor, competencia, ...extra } })).body;
    await db.run("UPDATE notas SET situacao = ?, ambiente = 'producao_restrita', valor = ? WHERE id = ?", situacao, valor, n.id);
  };
  await nota('Maria', '52998224725', '1000.10', '2026-03-10', { retencoesFederais: { irrf: '15.00', cp: '110.01' } });
  await nota('Maria', '52998224725', '0.20', '2026-04-10'); await nota('José', '11144477735', '500.00', '2026-04-11', { issRetido: true });
  await nota('José', '11144477735', '9999.00', '2026-04-12', {}, 'cancelada'); await nota('José', '11144477735', '70.00', '2025-12-31');
  const id = await api.nova(); let r;
  modelo = (op) => (op.historico.at(-1).papel === 'usuario' ? pede(['analisar_notas', { de: '2026-01', ate: '2026-06' }], ['analisar_notas', { de: '2025-12', ate: '2026-06', agruparPor: 'mes', busca: 'josé' }], ['calcular_simples', { anexo: 'III', competencia: '2026-05' }], ['listar_nfe_recebidas', {}], ['calcular_simples', { anexo: 'III', rbt12: '5000000' }]) : (r = resultados(op), diz('ok')));
  const v = (await api('POST', `/api/ia/conversas/${id}/mensagens`, { texto: 'analise' })).body.conversa;
  assert.deepEqual(r[0].totais, { quantidade: 3, valor: '1500.30', comIssRetido: '500.00', irrf: '15.00', inss: '110.01', pisCofinsCsll: '0.00' });
  assert.deepEqual(r[0].grupos.map((g) => [g.nome, g.quantidade, g.valor, g.participacao]), [['Maria', 2, '1000.30', '66.7'], ['José', 1, '500.00', '33.3']]);
  assert.deepEqual(r[1].grupos.map((g) => [g.nome, g.valor]), [['2025-12', '70.00'], ['2026-04', '500.00']]);
  assert.equal(r[2].rbt12, '1570.30'); assert.match(r[2].origemDaReceita, /3 dos 12 meses/); assert.equal(r[2].aliquotaEfetiva, '6.00');
  assert.deepEqual(r[2].issParaRetencao, { mes: '2026-04', aliquota: '2.01' }, 'retenção: ISS do mês anterior ao da prestação (LC 123, art. 21, § 4º, I)');
  assert.equal(r[3].total, 0);
  assert.match(r[4].erro, /acima do limite/);
  assert.match(v.itens.at(-1).passos[0].detalhe, /3 notas · R\$\s1\.500,30/);
});

test('Simples: alíquota efetiva, ISS e Fator R conferem com a lei', () => {
  const c = (o) => { const r = aliquotaSimples(o); return [r.anexo, r.faixa, r.aliquotaEfetiva, r.issNaAliquota]; };
  assert.deepEqual(c({ anexo: 'III', rbt12: 500000 }), ['III', 3, '9.97', '3.24']);
  assert.deepEqual(c({ anexo: 'III', rbt12: 180000 }), ['III', 1, '6.00', '2.01']);
  assert.deepEqual(c({ anexo: 'IV', rbt12: 3600000 }), ['IV', 5, '16.90', '5.00'], 'ISS limitado a 5%');
  assert.deepEqual(c({ anexo: 'V', rbt12: 400000 }), ['V', 3, '17.03', '3.23']);
  assert.deepEqual(c({ anexo: 'V', rbt12: 400000, folha12: 112000 }), ['III', 3, '9.09', '2.95'], 'Fator R de 28%');
  assert.deepEqual(c({ anexo: 'V', rbt12: 400000, folha12: 111999 })[0], 'V');
  // Atividade fixa no Anexo III (ex.: escritório contábil): a folha não a leva para o V.
  assert.deepEqual(c({ anexo: 'III', rbt12: 300000, folha12: 30000 }), ['III', 2, '8.08', '2.59']);
  assert.match(aliquotaSimples({ anexo: 'III', rbt12: 300000, folha12: 30000 }).avisos[0], /não muda a conta/);
  assert.equal(aliquotaSimples({ anexo: 'V', rbt12: 100000, folha12: 27996 }).fatorR, '27.99', 'nunca "28,00%" num fator que não chegou lá');
  assert.deepEqual(c({ anexo: 'III', rbt12: 4000000 }), ['III', 6, '16.80', null], '6ª faixa: ISS fora do DAS');
  assert.ok(aliquotaSimples({ anexo: 'VI', rbt12: 1 }).erro); assert.ok(aliquotaSimples({ anexo: 'III', rbt12: 'abc' }).erro);
});

test('toda ferramenta tem o seu passo em português, e um resultado inesperado não quebra a tela', () => {
  assert.deepEqual(DEFINICOES.map((d) => d.nome).filter((n) => !FERRAMENTAS_COM_PASSO.includes(n)), []);
  for (const { nome } of DEFINICOES) {
    assert.ok(passoAgora(nome, {}).length > 5, nome);
    for (const conteudo of ['{}', 'null', '{"cortado":', '[]']) { const p = passoFeito(nome, {}, conteudo); assert.ok(p.texto && !/undefined|null|NaN/.test(JSON.stringify(p)), `${nome} ${conteudo} ${JSON.stringify(p)}`); }
  }
  // Emissão: o passo nunca diz mais nem menos do que aconteceu.
  const emissao = (r) => passoFeito('emitir_nota', {}, JSON.stringify(r)).texto;
  assert.match(emissao({ situacao: 'enviando', jaEstava: true }), /nada foi enviado de novo/); assert.match(emissao({ situacao: 'pendente', jaEstava: true }), /nada foi enviado de novo/);
  assert.match(emissao({ situacao: 'emitida', jaEstava: true }), /já estava emitida/); assert.equal(emissao({ situacao: 'emitida' }), 'Emitiu a NFS-e'); assert.equal(emissao({ situacao: 'nao_enviada' }), 'A nota não foi enviada');
  assert.match(passoAgora('criar_rascunho', { valor: '1.500,00' }), /1\.500,00$/); assert.doesNotMatch(passoAgora('criar_rascunho', { valor: 'mil' }), /NaN/);
  assert.equal(passoFeito('ver_nota', {}, '{"erro":"Nota não encontrada."}', true).detalhe, 'Nota não encontrada.');
});

test('respostas prontas: só a última linha vale; título curto, sem palavra cortada', () => {
  assert.equal(tituloDe('Emita uma nota de R$ 1.500,00 para a Maria. Depois me mostre.'), 'Emita uma nota de R$ 1.500,00 para a Maria');
  assert.equal(tituloDe('Oi'), 'Oi');
  assert.equal(tituloDe('Por que as minhas notas foram rejeitadas e o que eu preciso corrigir em cada uma delas hoje'), 'Por que as minhas notas foram rejeitadas e o que eu preciso…');
  assert.deepEqual(separarOpcoes('Qual delas?\n\n[[opções: Maria Silva | Maria Souza | Maria Silva]]'), { texto: 'Qual delas?', opcoes: ['Maria Silva', 'Maria Souza'] });
  assert.deepEqual(separarOpcoes('A marca [[opções: a | b]] no meio fica.'), { texto: 'A marca [[opções: a | b]] no meio fica.', opcoes: [] });
  assert.equal(separarOpcoes('Qual?\n\n[[opções: Maria | Jo').texto, 'Qual?', 'cortada no meio, a marca não aparece crua');
});
