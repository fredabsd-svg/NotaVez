// Cópia das notas no OneDrive da conta: situação, ligar/desligar, pasta principal, desconectar e "Enviar agora".
// A conexão (OAuth da Microsoft) começa em POST /api/onedrive/conectar (routes/email.js).
export async function rotasOneDrive(app) {
  const { onedrive, limites } = app.ctx;
  app.get('/', async (req) => ({ estado: await onedrive.estado(req.usuario.id) }));
  app.put('/', async (req) => ({ estado: await onedrive.configurar(req.usuario.id, { pastaRaiz: req.body?.pastaRaiz, ativo: req.body?.ativo }, req.ip) }));
  app.delete('/', async (req) => { await onedrive.desconectar(req.usuario.id, req.ip); return { estado: await onedrive.estado(req.usuario.id) }; });
  app.post('/enviar', async (req) => {
    await limites.consumir(`onedrive-enviar:${req.usuario.id}`, 30, 3600_000);
    const resultado = await onedrive.exportarConta(req.usuario.id, { ateMs: Date.now() + 50_000 });
    return { resultado, estado: await onedrive.estado(req.usuario.id) };
  });
}
