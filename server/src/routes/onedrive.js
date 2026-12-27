// Cópia das notas no OneDrive da conta: situação, ligar/desligar, pasta principal, desconectar e "Tentar novamente".
// A conexão (OAuth da Microsoft) começa em POST /api/onedrive/conectar (routes/email.js).
export async function rotasOneDrive(app) {
  const { onedrive, filaOneDrive, limites } = app.ctx;
  app.get('/', async (req) => ({ estado: await onedrive.estado(req.usuario.id) }));
  app.put('/', async (req) => {
    await onedrive.configurar(req.usuario.id, { pastaRaiz: req.body?.pastaRaiz, ativo: req.body?.ativo }, req.ip);
    if (req.body?.ativo) await filaOneDrive.pedir(req.usuario.id); // reativada: continua de onde parou, sozinha
    return { estado: await onedrive.estado(req.usuario.id) };
  });
  app.delete('/', async (req) => { await onedrive.desconectar(req.usuario.id, req.ip); return { estado: await onedrive.estado(req.usuario.id) }; });
  // Só faz diferença quando houve falha: o que falhou volta para a fila agora, sem esperar a próxima tentativa.
  const tentar = async (req) => {
    await limites.consumir(`onedrive-enviar:${req.usuario.id}`, 30, 3600_000);
    await onedrive.liberarFalhas(req.usuario.id, req.ip);
    await filaOneDrive.pedir(req.usuario.id);
    // `resultado`: a versão anterior do app (botão "Enviar agora") ainda aberta em algum aparelho lê este campo.
    return { resultado: { arquivos: 0, falhas: 0, emAndamento: true }, estado: await onedrive.estado(req.usuario.id) };
  };
  app.post('/tentar', tentar);
  app.post('/enviar', tentar);
}
