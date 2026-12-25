// Assistente de IA: configuração do provedor, conversas e confirmação de emissão.
import { PassThrough } from 'node:stream';
import { PROVEDORES, provedorPublico } from '../ia/provedores.js';
import { ErroApp } from '../util/erros.js';

export async function rotasIa(app) {
  const { limites, ia } = app.ctx;

  app.get('/provedores', async () => ({ provedores: Object.entries(PROVEDORES).map(([id, p]) => provedorPublico(id, p)) }));

  app.get('/config', async (req) => ({ config: await ia.configPublica(req.usuario.id) }));
  app.put('/config', async (req) => ({ config: await ia.salvarConfig(req.usuario.id, req.body || {}, req.ip) }));
  app.delete('/config', async (req) => { await ia.removerConfig(req.usuario.id, req.ip); return { config: await ia.configPublica(req.usuario.id) }; });
  // Lista os modelos do provedor com a chave informada (ou a guardada). POST: a chave vai no corpo, nunca na URL.
  app.post('/modelos', async (req) => {
    await limites.consumir(`ia-modelos:${req.usuario.id}`, 30, 10 * 60_000);
    return await ia.modelosDisponiveis(req.usuario.id, req.body || {});
  });
  app.put('/config/modelo', async (req) => ({ config: await ia.trocarModelo(req.usuario.id, { modelo: req.body?.modelo, esforco: req.body?.esforco }, req.ip) }));
  app.post('/config/testar', async (req) => {
    await limites.consumir(`ia-teste:${req.usuario.id}`, 10, 10 * 60_000);
    return await ia.testarConfig(req.usuario.id);
  });

  // Revisão, pela IA da conta, das empresas preparadas no cadastro em lote (antes de salvar).
  app.post('/revisar-empresas', { bodyLimit: 2_000_000 }, async (req) => {
    await limites.consumir(`ia-lote:${req.usuario.id}`, 60, 3600_000);
    return await ia.revisarEmpresas(req.usuario.id, req.body?.empresas);
  });

  // Abertura da tela: configuração, conversas da empresa aberta e sugestões do momento.
  app.get('/abertura', async (req) => await ia.abertura(req.usuario, req.prestador));
  // Conversas da empresa aberta; ?todas=1, as da conta inteira.
  app.get('/conversas', async (req) => ({ conversas: await ia.listarConversas(req.usuario.id, req.query?.todas === '1' ? {} : { empresaId: req.prestador?.id || null }) }));
  app.post('/conversas', async (req) => ({ conversa: await ia.conversa(req.usuario.id, await ia.criarConversa(req.usuario.id, req.prestador?.id)) }));
  app.get('/conversas/:id', async (req) => ({ conversa: await ia.conversa(req.usuario.id, req.params.id) }));
  app.delete('/conversas/:id', async (req) => ({ ok: await ia.removerConversa(req.usuario.id, req.params.id) }));

  // Corpo maior que o padrão (1 MB): a mensagem pode trazer até 3 MB de arquivos em base64.
  app.post('/conversas/:id/mensagens', { bodyLimit: 4_400_000 }, async (req, reply) => {
    // Cada mensagem pode virar várias chamadas pagas ao provedor: teto por hora, por conta.
    await limites.consumir(`ia:${req.usuario.id}`, 200, 3600_000);
    const pedido = { usuario: req.usuario, empresa: req.prestador, conversaId: req.params.id, texto: req.body?.texto, titulo: req.body?.titulo, anexos: req.body?.anexos, ip: req.ip };
    if (!/text\/event-stream/.test(req.headers.accept || '')) return await ia.enviarMensagem(pedido);
    return await aoVivo(req, reply, (aoEvento) => ia.enviarMensagem({ ...pedido, aoEvento }));
  });

  app.post('/conversas/:id/parar', async (req) => ({ ok: await ia.parar(req.usuario.id, req.params.id) }));

  app.post('/conversas/:id/emissao', async (req) => await ia.decidirEmissao({
    usuario: req.usuario, conversaId: req.params.id, notaId: req.body?.notaId, revisao: req.body?.revisao, emitir: req.body?.emitir === true, ip: req.ip, limites,
  }));
}

// ---------------------------------------------------------------- resposta ao vivo (Server-Sent Events)
// Eventos: inicio, etapa, pensamento, texto, preparando, passo, recomeco e, no fim, `fim` (a conversa pronta) ou `erro`.
// Um pedido recusado antes de começar (sem configuração, conversa de outra empresa…) continua sendo um erro comum, com status.
const JUNTAR_MS = 60;           // pedaços pequenos de texto saem juntos
const SINAL_DE_VIDA_MS = 10_000; // linha vazia: nenhum intermediário fecha a conexão enquanto o modelo pensa
async function aoVivo(req, reply, trabalho) {
  const saida = new PassThrough();
  saida.on('error', () => {}); // quem lia saiu
  let acumulado = null; let relogio = null;
  const escrever = (texto) => { if (!saida.destroyed && !saida.writableEnded) saida.write(texto); };
  const soltar = () => { clearTimeout(relogio); relogio = null; if (acumulado) { const e = acumulado; acumulado = null; escrever(`data: ${JSON.stringify(e)}\n\n`); } };
  const mandar = (e) => {
    if (e.tipo === 'texto' || e.tipo === 'pensamento') {
      if (acumulado?.tipo === e.tipo) acumulado.texto += e.texto; else { soltar(); acumulado = { tipo: e.tipo, texto: e.texto }; }
      relogio ??= setTimeout(soltar, JUNTAR_MS);
      return;
    }
    soltar(); escrever(`data: ${JSON.stringify(e)}\n\n`);
  };
  let comecar;
  const comecou = new Promise((ok) => { comecar = ok; });
  const feito = trabalho((e) => { comecar(); mandar(e); });
  await Promise.race([comecou, feito]); // falhou antes do primeiro evento: sai daqui como erro comum
  const vida = setInterval(() => escrever(': vivo\n\n'), SINAL_DE_VIDA_MS);
  const encerrado = feito.then((r) => mandar({ tipo: 'fim', ...r }), (e) => {
    if (!(e instanceof ErroApp)) req.log.error(e);
    mandar({ tipo: 'erro', erro: e instanceof ErroApp ? e.message : 'Não foi possível concluir a resposta. O que já foi feito está gravado na conversa.', status: e.status || 500, ...(e.extra || {}) });
  }).finally(() => { clearInterval(vida); soltar(); saida.end(); });
  // Se a pessoa fechar o app, a resposta termina e fica gravada: na Vercel é preciso pedir para a função continuar.
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(encerrado);
  reply.header('Content-Type', 'text/event-stream; charset=utf-8').header('Cache-Control', 'no-store, no-transform').header('X-Accel-Buffering', 'no');
  return saida;
}
