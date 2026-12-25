// Backup e restauração da conta (Conta › Backup e Restauração). Tudo exige sessão e só enxerga a própria conta.
// Arquivos grandes andam em partes de ~1,9 MB (o limite da Vercel é 4,5 MB por requisição).
import { criarServicoBackup } from '../backup/servico.js';
import { COOKIE } from '../security/autenticacao.js';
import { ErroApp } from '../util/erros.js';

export async function rotasBackup(app, { sondasBackup } = {}) {
  const { db, limites, emissao, auth } = app.ctx;
  const backup = criarServicoBackup({ db, emissao }, { sondas: sondasBackup || {} });
  const u = (req) => req.usuario.id;
  // O arquivo leva os certificados digitais e as senhas guardadas: criar, baixar e restaurar pedem a senha da CONTA
  // (só a sessão, roubada ou num aparelho esquecido aberto, não basta). Conta só com gov.br não tem senha para pedir.
  const exigirSenha = async (req) => { if (await auth.temSenha(u(req))) await auth.confirmarSenha(u(req), req.body?.senhaConta, req.ip); };
  // A liberação é comodidade (baixar em seguida sem repetir a senha): se ela falhar, o que foi feito continua feito. Um
  // erro aqui faria a tela dizer que um backup ou uma restauração concluídos não aconteceram.
  const liberar = (req, id) => auth.liberarBackup(req.cookies[COOKIE], id).catch((e) => req.log.error(e));

  app.get('/', async (req) => ({ ...(await backup.listar(u(req))), pedeSenhaConta: await auth.temSenha(u(req)) }));

  // Senha só no corpo (nunca na URL); o logger do servidor não registra corpos.
  app.post('/', async (req) => {
    await limites.consumir(`backup-criar:${u(req)}`, 10, 3600_000);
    await exigirSenha(req);
    const r = await backup.criar(u(req), req.body?.senha, req.ip);
    await liberar(req, r.backup.id);
    return r;
  });

  // Confirma a senha da conta para baixar um backup do histórico.
  app.post('/:id/liberar', async (req) => {
    // Contagem atômica: pedidos simultâneos não passam juntos pelo limite de senhas erradas.
    await limites.consumir(`backup-liberar:${u(req)}`, 30, 3600_000);
    await exigirSenha(req);
    await liberar(req, req.params.id);
    return { ok: true };
  });

  app.get('/:id/partes/:n', async (req, reply) => {
    await limites.consumir(`backup-partes:${u(req)}`, 3000, 3600_000);
    // Backup de outra conta continua "não encontrado", e o que não tem mais arquivo, "removido" (nada a proteger).
    if (await auth.temSenha(u(req)) && !await auth.backupLiberado(req.cookies[COOKIE], req.params.id) && await backup.situacao(u(req), req.params.id) === 'guardado') {
      throw new ErroApp(403, 'Para baixar este backup, informe a senha da sua conta.', { codigo: 'BACKUP_SENHA_CONTA' });
    }
    const texto = await backup.parte(u(req), req.params.id, req.params.n);
    return reply.header('Content-Type', 'application/octet-stream').header('Cache-Control', 'no-store').send(texto);
  });

  app.post('/:id/baixado', async (req) => ({ backup: await backup.marcarBaixado(u(req), req.params.id, req.body?.sha256, req.ip) }));

  app.post('/envios', async (req) => {
    await limites.consumir(`backup-envio:${u(req)}`, 30, 3600_000);
    return { backup: await backup.iniciarEnvio(u(req), req.body || {}) };
  });

  app.put('/:id/partes/:n', { bodyLimit: 2_600_000 }, async (req) => {
    await limites.consumir(`backup-partes:${u(req)}`, 3000, 3600_000);
    return await backup.receberParte(u(req), req.params.id, req.params.n, req.body?.dados);
  });

  // Conferir e restaurar derivam a chave da senha (scrypt): teto por conta contra tentativa de adivinhar a senha.
  app.post('/:id/conferir', async (req) => {
    await limites.consumir(`backup-senha:${u(req)}`, 30, 3600_000);
    return await backup.conferir(u(req), req.params.id, req.body?.senha);
  });

  app.post('/:id/restaurar', async (req) => {
    await limites.consumir(`backup-senha:${u(req)}`, 30, 3600_000);
    await exigirSenha(req);
    try {
      const r = await backup.restaurar(u(req), req.params.id, req.body?.senha, req.body?.confirmacao, req.ip);
      await liberar(req, r.seguranca.id); // o backup de segurança pode ser baixado em seguida
      return r;
    } catch (e) {
      if (e.extra?.seguranca) await liberar(req, e.extra.seguranca.id);
      throw e;
    }
  });

  app.delete('/:id', async (req) => await backup.excluir(u(req), req.params.id, req.ip));
}
