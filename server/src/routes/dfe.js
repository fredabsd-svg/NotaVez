// NF-e, NFC-e, CT-e e NFCom da empresa ativa: configuração, rascunho, revisão, emissão, cancelamento e arquivos.
import { exigirPrestador } from './perfil.js';

export async function rotasDfe(app) {
  const { dfe, limites } = app.ctx;
  const id = (req) => String(req.params.id);
  app.get('/configuracao', async (req) => dfe.configuracoes(exigirPrestador(req)));
  app.get('/emitente-sugerido', async (req) => { const p = exigirPrestador(req); await limites.consumir(`dfe-cnpj:${req.usuario.id}`, 60, 3600_000); return { emitente: await dfe.sugerirEmitente(p) }; });
  app.put('/configuracao/:modelo', async (req) => { const p = exigirPrestador(req); await limites.consumir(`dfe-config:${req.usuario.id}`, 60, 3600_000); return dfe.configurar(req.usuario.id, p, req.params.modelo, req.body || {}); });

  app.get('/produtos/:modelo', async (req) => ({ produtos: await dfe.listarProdutos(exigirPrestador(req), req.params.modelo) }));
  app.post('/produtos/:modelo', async (req) => ({ produto: await dfe.salvarProduto(exigirPrestador(req), req.params.modelo, null, req.body || {}) }));
  app.put('/produtos/:modelo/:id', async (req) => ({ produto: await dfe.salvarProduto(exigirPrestador(req), req.params.modelo, id(req), req.body || {}) }));
  app.delete('/produtos/:modelo/:id', async (req) => { await dfe.removerProduto(exigirPrestador(req), id(req)); return { ok: true }; });

  // A busca vai no corpo: nome e CPF do cliente não podem ir na URL nem nos registros do servidor.
  app.post('/pesquisar', async (req) => {
    const b = req.body || {};
    return dfe.listar(exigirPrestador(req), { modelo: b.modelo || null, situacao: b.situacao || null, mes: b.mes || null, busca: String(b.q || ''), pagina: b.pagina, porPagina: b.porPagina });
  });
  app.post('/documentos', async (req) => { const p = exigirPrestador(req); await limites.consumir(`dfe-criar:${req.usuario.id}`, 600, 3600_000); return { documento: await dfe.criar(req.usuario.id, p, req.body?.modelo, req.body?.rascunho || {}) }; });
  app.get('/documentos/:id', async (req) => ({ documento: await dfe.detalhe(exigirPrestador(req), id(req)) }));
  app.put('/documentos/:id', async (req) => ({ documento: await dfe.salvar(exigirPrestador(req), id(req), req.body?.rascunho || {}, req.body?.versao) }));
  app.delete('/documentos/:id', async (req) => { await dfe.excluir(req.usuario.id, exigirPrestador(req), id(req)); return { ok: true }; });
  app.post('/documentos/:id/clonar', async (req) => ({ documento: await dfe.clonar(req.usuario.id, exigirPrestador(req), id(req)) }));
  app.get('/documentos/:id/revisao', async (req) => dfe.revisar(exigirPrestador(req), id(req)));
  app.post('/documentos/:id/emitir', async (req) => { const p = exigirPrestador(req); await limites.consumir(`dfe-emitir:${req.usuario.id}`, 600, 3600_000); await limites.consumir(`dfe-emitir-nota:${id(req)}`, 20, 3600_000); return { documento: await dfe.emitir(req.usuario.id, p, id(req), { confirmado: req.body?.confirmado === true }) }; });
  app.post('/documentos/:id/verificar', async (req) => {
    const p = exigirPrestador(req);
    await limites.consumir(`dfe-verificar:${req.usuario.id}`, 120, 3600_000);
    await limites.consumir(`dfe-verificar-nota:${id(req)}`, 8, 3600_000); // a SEFAZ bloqueia quem consulta a mesma chave mais de 10 vezes por hora
    return { documento: await dfe.verificar(p, id(req)) };
  });
  app.post('/documentos/:id/cancelar', async (req) => { const p = exigirPrestador(req); await limites.consumir(`dfe-cancelar:${req.usuario.id}`, 60, 3600_000); return { documento: await dfe.cancelar(req.usuario.id, p, id(req), { justificativa: req.body?.justificativa, confirmado: req.body?.confirmado === true }) }; });
  app.post('/documentos/:id/corrigir', async (req) => { const p = exigirPrestador(req); await limites.consumir(`dfe-corrigir:${req.usuario.id}`, 60, 3600_000); return { documento: await dfe.corrigir(req.usuario.id, p, id(req), { texto: req.body?.texto, confirmado: req.body?.confirmado === true }) }; });
  app.get('/documentos/:id/xml', async (req, reply) => {
    const { nome, xml } = await dfe.xml(exigirPrestador(req), id(req), { evento: req.query?.evento === '1', correcao: /^\d{1,2}$/.test(req.query?.correcao || '') ? Number(req.query.correcao) : null });
    return reply.header('Content-Type', 'application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="${nome}"`).send(xml);
  });
  app.get('/documentos/:id/pdf', async (req, reply) => {
    const { nome, pdf } = await dfe.pdf(exigirPrestador(req), id(req));
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `${req.query?.baixar ? 'attachment' : 'inline'}; filename="${nome}"`).send(pdf);
  });
}
