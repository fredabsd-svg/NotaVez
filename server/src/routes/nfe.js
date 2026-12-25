// NF-e recebidas (mercadorias) da empresa ativa: configuração da busca pela ACBr, lista, detalhe, manifestação e
// arquivos. A nota é identificada pelo id interno do documento (a chave de acesso não vai na URL).
import { exigirPrestador } from './perfil.js';

export async function rotasNfe(app) {
  const { nfeRecebidas: nfe, limites } = app.ctx;

  app.get('/recebidas/configuracao', async (req) => ({ estado: await nfe.estado(exigirPrestador(req)) }));
  app.put('/recebidas/configuracao', async (req) => {
    const p = exigirPrestador(req);
    await limites.consumir(`nfe-config:${req.usuario.id}`, 30, 3600_000);
    return { estado: await nfe.configurar(req.usuario.id, p, req.body || {}) };
  });

  // ?situacao=pendentes|sem_manifestacao|ciencia|concluidas|canceladas|vencidas|todas ?vence=N (dias) ?q= ?pagina=
  app.get('/recebidas', async (req) => {
    const p = exigirPrestador(req);
    const q = req.query || {};
    const [lista, estado] = await Promise.all([
      nfe.listar(p, { situacao: q.situacao || 'todas', vence: q.vence ?? null, busca: q.q || '', pagina: q.pagina, porPagina: q.porPagina }),
      nfe.estado(p),
    ]);
    return { ...lista, estado };
  });

  // A mesma lista para a busca digitada e o "carregar mais" da tela: vai no corpo, porque a chave de acesso e o CNPJ
  // pesquisados não podem ir na URL nem nos registros do servidor.
  app.post('/recebidas/pesquisar', async (req) => {
    const b = req.body || {};
    return nfe.listar(exigirPrestador(req), { situacao: b.situacao || 'todas', vence: b.vence || null, busca: String(b.q || ''), pagina: b.pagina, porPagina: b.porPagina });
  });

  // Lê o que a ACBr já trouxe da SEFAZ (não consome créditos).
  app.post('/recebidas/atualizar', async (req) => {
    const p = exigirPrestador(req);
    await limites.consumir(`nfe-atualizar:${req.usuario.id}`, 60, 3600_000);
    return { resultado: await nfe.sincronizar(p, { forcar: true }) };
  });
  // Pede à SEFAZ agora (consome créditos da ACBr; respeita o intervalo mínimo de 1 hora da SEFAZ).
  app.post('/recebidas/buscar-sefaz', async (req) => {
    const p = exigirPrestador(req);
    await limites.consumir(`nfe-sefaz:${req.usuario.id}`, 20, 3600_000);
    return { resultado: await nfe.buscarNaSefaz(req.usuario.id, p, { chave: req.body?.chave || null, documentoId: req.body?.documentoId || null }) };
  });

  app.get('/recebidas/:id', async (req) => ({ detalhe: await nfe.detalhe(exigirPrestador(req), req.params.id) }));
  app.post('/recebidas/:id/manifestar', async (req) => {
    const p = exigirPrestador(req);
    await limites.consumir(`nfe-manifestar:${req.usuario.id}`, 600, 3600_000);
    return { manifestacao: await nfe.manifestar(req.usuario.id, p, req.params.id, req.body?.tipoEvento, req.body?.justificativa) };
  });

  app.get('/documentos/:id/xml', async (req, reply) => {
    const { nome, xml } = await nfe.xml(exigirPrestador(req), req.params.id);
    return reply.header('Content-Type', 'application/xml; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${nome}"`).send(xml);
  });
  app.get('/documentos/:id/pdf', async (req, reply) => {
    const { nome, pdf } = await nfe.pdf(exigirPrestador(req), req.params.id);
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `${req.query?.baixar ? 'attachment' : 'inline'}; filename="${nome}"`).send(pdf);
  });
}
