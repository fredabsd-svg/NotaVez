import { formatarDocumento } from '../util/documentos.js';
import { COOKIE, nomeCookie, opcoesCookie } from '../security/autenticacao.js';
import { ETAPA_MS } from '../security/duas-etapas.js';
import { auditar } from '../security/auditoria.js';
import { excluirConta } from '../conta/exclusao.js';
import { config } from '../config.js';
import { ErroApp } from '../util/erros.js';

export async function rotasConta(app) {
  const { auth, db } = app.ctx;
  const gravarCookie = (reply, token, lembrar = true) => reply.setCookie(nomeCookie(config.cookieSeguro), token, opcoesCookie(lembrar, config.cookieSeguro));
  // O prefixo __Host- exige secure também para apagar; o nome antigo é apagado junto.
  const apagarSessao = (reply) => {
    reply.clearCookie(nomeCookie(config.cookieSeguro), { path: '/', secure: config.cookieSeguro });
    if (config.cookieSeguro) reply.clearCookie(COOKIE, { path: '/' });
  };
  // Exclui a conta e, depois de gravado, desfaz a autorização do Google (melhor esforço).
  async function excluir(usuarioId) {
    const revogar = await app.ctx.email.prepararRevogacao(usuarioId).catch(() => null);
    const prestadores = await db.all('SELECT id FROM prestadores WHERE usuario_id = ?', usuarioId);
    const r = await excluirConta(db, usuarioId);
    for (const p of prestadores) app.ctx.emissao.fecharClientesDoPrestador(p.id);
    await app.ctx.nfeRecebidas.desligarRemovidas().catch(() => {}); // o que falhar fica na fila da rodada automática
    await revogar?.().catch(() => {});
    return r;
  }
  const gravarAparelho = (reply, nome, t) => reply.setCookie(nome, t, { path: '/api/conta/entrar', httpOnly: true, sameSite: 'strict', secure: config.cookieSeguro, maxAge: 400 * 86400 });
  // Senha certa, falta o código do autenticador. O cookie só volta às rotas de entrada.
  const COOKIE_ETAPA = 'nv_etapa';
  const CAMINHO_ETAPA = '/api/conta/entrar';
  const gravarEtapa = (reply, t) => reply.setCookie(COOKIE_ETAPA, t, { path: CAMINHO_ETAPA, httpOnly: true, sameSite: 'strict', secure: config.cookieSeguro, maxAge: ETAPA_MS / 1000 });
  // "Manter conectado neste aparelho" vem marcado; só false explícito pede sessão curta.
  const lembrar = (req) => req.body?.lembrar !== false;
  app.post('/cadastrar', async (req, reply) => {
    const { usuarioId, token, codigoRecuperacao } = await auth.cadastrar(req.body?.email, req.body?.senha, req.ip, { documento: req.body?.documento, nome: req.body?.nome, lembrar: lembrar(req) });
    await auditar(db, { usuarioId, acao: 'conta.cadastro', ip: req.ip });
    gravarCookie(reply, token, lembrar(req));
    gravarAparelho(reply, auth.nomeCookieAparelho(usuarioId), await auth.marcarAparelho(usuarioId));
    // Mostrado uma única vez: troca a senha sem depender de e-mail.
    return { ok: true, usuarioId, codigoRecuperacao };
  });
  app.post('/entrar', async (req, reply) => {
    // `usuario`: CPF, CNPJ ou e-mail (o campo `email` continua aceito).
    const { usuarioId, token, aparelho, nomeAparelho, segundaEtapa } = await auth.entrar(req.body?.usuario ?? req.body?.email, req.body?.senha, req.ip, { lembrar: lembrar(req), cookieAparelho: (nome) => req.cookies?.[nome] });
    if (segundaEtapa) { gravarEtapa(reply, segundaEtapa); return { ok: true, segundaEtapa: true }; }
    // Marca o aparelho onde o dono já entrou: ele fica fora do teto global de tentativas da conta.
    if (aparelho) gravarAparelho(reply, nomeAparelho, aparelho);
    await auditar(db, { usuarioId, acao: 'conta.entrada', ip: req.ip });
    gravarCookie(reply, token, lembrar(req));
    return { ok: true, usuarioId };
  });
  app.post('/entrar/confirmar', async (req, reply) => {
    const r = await auth.confirmarEntrada(req.cookies?.[COOKIE_ETAPA], req.body?.codigo, { cookieAparelho: (nome) => req.cookies?.[nome],
      aoErrar: (usuarioId) => auditar(db, { usuarioId, acao: 'conta.codigo_errado', ip: req.ip }) });
    reply.clearCookie(COOKIE_ETAPA, { path: CAMINHO_ETAPA });
    if (r.aparelho) gravarAparelho(reply, r.nomeAparelho, r.aparelho);
    await auditar(db, { usuarioId: r.usuarioId, acao: 'conta.entrada', detalhes: { segundaEtapa: r.meio }, ip: req.ip });
    gravarCookie(reply, r.token, r.lembrar);
    return { ok: true, usuarioId: r.usuarioId, ...(r.meio === 'reserva' ? { codigosRestantes: (await auth.duasEtapas.estado(r.usuarioId)).codigosRestantes } : {}) };
  });

  // ---------- verificação em duas etapas (aplicativo autenticador) ----------
  // Ligar pede a senha; desligar e trocar os códigos de reserva pedem a senha e um código.
  const senhaDaEtapa = (req) => auth.reautenticar(req.usuario.id, req.body?.senha, req.ip, 'Senha incorreta. Nada foi alterado.', 'duas-etapas');
  app.post('/duas-etapas/iniciar', async (req) => {
    const t = await auth.titular(req.usuario.id);
    if (t.semSenha) throw new ErroApp(409, 'Esta conta entra só pelo gov.br. Ligue a verificação em duas etapas no aplicativo gov.br ou crie antes uma senha aqui.');
    await senhaDaEtapa(req);
    return await auth.duasEtapas.iniciar(req.usuario.id, t.email || t.documentoFormatado);
  });
  app.post('/duas-etapas/ativar', async (req, reply) => {
    const codigosReserva = await auth.duasEtapas.ativar(req.usuario.id, req.body?.codigo, req.tokenSessao);
    gravarAparelho(reply, auth.nomeCookieAparelho(req.usuario.id), await auth.marcarAparelho(req.usuario.id));
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.duas_etapas_ligada', ip: req.ip });
    return { ok: true, codigosReserva };
  });
  const senhaECodigo = async (req) => {
    if (!await auth.duasEtapas.ativa(req.usuario.id)) throw new ErroApp(409, 'A verificação em duas etapas já está desligada. Atualize a tela.');
    await senhaDaEtapa(req);
    await auth.duasEtapas.conferir(req.usuario.id, req.body?.codigo);
  };
  app.post('/duas-etapas/desligar', async (req) => {
    await senhaECodigo(req);
    await auth.duasEtapas.desligar(req.usuario.id);
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.duas_etapas_desligada', ip: req.ip });
    return { ok: true };
  });
  app.post('/duas-etapas/codigos', async (req) => {
    await senhaECodigo(req);
    const codigosReserva = await auth.duasEtapas.novosCodigos(req.usuario.id);
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.codigos_reserva_gerados', ip: req.ip });
    return { ok: true, codigosReserva };
  });
  app.post('/sair', async (req, reply) => {
    await auth.sair(req.tokenSessao);
    apagarSessao(reply);
    return { ok: true };
  });
  // Com várias empresas e nenhuma pedida (?empresa=), o app mostra a lista para escolher.
  app.get('/', async (req) => {
    const empresas = await app.ctx.repo.contarPrestadores(req.usuario.id);
    const prestador = req.empresaPedida || empresas === 1 ? req.prestador : null;
    const t = await auth.titular(req.usuario.id);
    return { usuarioId: req.usuario.id, prestadorId: prestador?.id ?? null, email: t.email, temPerfil: !!prestador, empresas, empresaNome: prestador?.nome ?? null,
      empresaDocumentoFormatado: prestador?.documento ? formatarDocumento(prestador.tipoDocumento, prestador.documento) : null, empresaAmbiente: prestador?.ambiente ?? null, empresaMunicipioIbge: prestador?.municipioIbge ?? null,
      // Empresa atendida por procuração (assina e consulta com o certificado do escritório): a barra da empresa diz isso.
      empresaPorProcuracao: !!prestador?.usaProcuracao,
      nome: t.nome, documentoFormatado: t.documentoFormatado, documentoVerificado: t.documentoVerificado, govbr: t.govbr, semSenha: t.semSenha, temCodigoRecuperacao: t.temCodigoRecuperacao, duasEtapas: await auth.duasEtapas.estado(req.usuario.id), govbrDisponivel: app.ctx.govbr.configurado };
  });
  app.delete('/', async (req, reply) => {
    await auth.reautenticar(req.usuario.id, req.body?.senha, req.ip);
    const r = await excluir(req.usuario.id);
    apagarSessao(reply);
    return r;
  });
  // Trocar a senha estando logado: pede a atual, encerra as outras sessões e devolve um código de recuperação novo.
  app.post('/senha', async (req, reply) => {
    await auth.reautenticar(req.usuario.id, req.body?.senhaAtual, req.ip, 'Senha atual incorreta. Nada foi alterado.', 'senha');
    const codigoRecuperacao = await auth.alterarSenha(req.usuario.id, req.body?.senhaNova, req.tokenSessao);
    gravarAparelho(reply, auth.nomeCookieAparelho(req.usuario.id), await auth.marcarAparelho(req.usuario.id));
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.senha_alterada', ip: req.ip });
    return { ok: true, codigoRecuperacao };
  });
  app.get('/sessoes', async (req) => ({ sessoes: await auth.sessoes(req.usuario.id, req.tokenSessao) }));
  app.delete('/sessoes', async (req) => {
    const encerradas = await auth.encerrarSessoes(req.usuario.id, req.tokenSessao);
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.sessoes_encerradas', detalhes: { quantidade: encerradas }, ip: req.ip });
    return { encerradas };
  });
  app.delete('/sessoes/:id', async (req) => {
    if (!await auth.encerrarSessoes(req.usuario.id, req.tokenSessao, String(req.params.id))) throw new ErroApp(404, 'Esta sessão já não está aberta. Atualize a tela.');
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.sessoes_encerradas', detalhes: { quantidade: 1 }, ip: req.ip });
    return { encerradas: 1 };
  });
  app.get('/recuperacao', async () => ({ modo: auth.modoRecuperacao }));
  app.post('/recuperar', async (req) => {
    await auth.recuperar(req.body?.usuario ?? req.body?.email, req.ip);
    return { ok: true, mensagem: auth.modoRecuperacao === 'terminal'
      ? 'Se a conta existir, o link para criar a nova senha apareceu na janela (terminal) onde o Nota Sem Stress está rodando. Copie e abra no navegador.'
      : 'Se a conta existir e tiver e-mail, enviamos o link para criar a nova senha. Confira também a caixa de spam.' };
  });
  // Código de recuperação: troca a senha sem e-mail. Devolve um código novo (o usado deixa de valer).
  app.post('/redefinir-codigo', async (req, reply) => {
    const { usuarioId, codigo } = await auth.redefinirComCodigo(req.body?.usuario, req.body?.codigo, req.body?.senha, req.ip);
    await auditar(db, { usuarioId, acao: 'conta.senha_redefinida_codigo', ip: req.ip });
    apagarSessao(reply);
    return { ok: true, codigoRecuperacao: codigo };
  });
  // Gerar um código novo (o anterior deixa de valer): pede a senha atual.
  app.post('/codigo-recuperacao', async (req) => {
    await auth.reautenticar(req.usuario.id, req.body?.senha, req.ip, 'Senha incorreta.');
    const codigo = await auth.gerarCodigoRecuperacao(req.usuario.id);
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.codigo_recuperacao_gerado', ip: req.ip });
    return { codigoRecuperacao: codigo };
  });
  app.post('/redefinir', async (req, reply) => {
    const usuarioId = await auth.redefinir(req.body?.token, req.body?.senha, req.ip);
    await auditar(db, { usuarioId, acao: 'conta.senha_redefinida', ip: req.ip });
    apagarSessao(reply);
    return { ok: true };
  });
  // ---------- gov.br ----------
  // O retorno vem de outro site: o cookie do fluxo precisa ser Lax (o da sessão é Strict).
  const COOKIE_GOVBR = 'nv_govbr';
  const gravarFluxo = (reply, token) => reply.setCookie(COOKIE_GOVBR, token, {
    httpOnly: true, secure: config.cookieSeguro, sameSite: 'lax', path: '/api/conta/govbr', maxAge: 600,
  });
  const voltar = (reply, destino) => reply.redirect(destino, 303);
  app.get('/govbr', async () => ({ disponivel: app.ctx.govbr.configurado }));
  app.get('/govbr/entrar', async (req, reply) => {
    if (!app.ctx.govbr.configurado) return voltar(reply, '/#/entrar?govbr=indisponivel');
    await app.ctx.limites.consumir(`govbr:ip:${req.ip}`, 30, 15 * 60_000);
    const { token, url } = await app.ctx.govbr.iniciar({ modo: 'entrar' });
    gravarFluxo(reply, token);
    return voltar(reply, url);
  });
  // Vincular exige a sessão (e o cabeçalho anti-CSRF): devolve o endereço para o app abrir.
  // Pede a senha: quem pegou o aparelho destravado não pode pôr o gov.br dele como outra porta de entrada.
  app.post('/govbr/vincular', async (req, reply) => {
    if ((await auth.titular(req.usuario.id))?.govbr) throw new ErroApp(409, 'Esta conta já tem um gov.br vinculado. Desvincule antes.');
    await auth.reautenticar(req.usuario.id, req.body?.senha, req.ip, 'Senha incorreta. O gov.br não foi vinculado.', 'govbr');
    const { token, url } = await app.ctx.govbr.iniciar({ modo: 'vincular', usuarioId: req.usuario.id });
    gravarFluxo(reply, token);
    return { url };
  });
  // Conta criada pelo gov.br não tem senha: a exclusão é confirmada entrando de novo no gov.br.
  app.post('/govbr/excluir', async (req, reply) => {
    if (!(await auth.titular(req.usuario.id))?.govbr) throw new ErroApp(409, 'Esta conta não está vinculada ao gov.br. Exclua informando a senha.');
    const { token, url } = await app.ctx.govbr.iniciar({ modo: 'excluir', usuarioId: req.usuario.id });
    gravarFluxo(reply, token);
    return { url };
  });
  app.delete('/govbr', async (req) => {
    // Conta criada pelo gov.br sem e-mail ou sem senha não teria outra forma de entrar.
    const t = await auth.titular(req.usuario.id);
    if (!t?.email || t.semSenha) throw new ErroApp(409, 'Esta conta foi criada pelo gov.br e só entra por ele: o vínculo não pode ser removido.');
    await auth.reautenticar(req.usuario.id, req.body?.senha, req.ip, 'Senha incorreta. O gov.br continua vinculado.', 'govbr');
    await auth.desvincularGovbr(req.usuario.id);
    await auditar(db, { usuarioId: req.usuario.id, acao: 'conta.govbr_desvinculado', ip: req.ip });
    return { ok: true };
  });
  app.get('/govbr/retorno', async (req, reply) => {
    const q = req.query || {};
    reply.clearCookie(COOKIE_GOVBR, { path: '/api/conta/govbr' });
    if (q.error) return voltar(reply, '/#/entrar?govbr=cancelado');
    try {
      const r = await app.ctx.govbr.concluir({ token: req.cookies[COOKIE_GOVBR], state: q.state, code: q.code });
      if (r.modo === 'excluir') {
        if (!r.usuarioId || !await auth.govbrConfere(r.usuarioId, r.cpf)) return voltar(reply, '/#/conta?govbr=outro');
        // O gov.br informou que a autenticação é antiga (reaproveitou a sessão do navegador): não vale como confirmação.
        if (r.autenticadoEm && Date.now() / 1000 - r.autenticadoEm > 12 * 60) return voltar(reply, '/#/conta?govbr=reautenticar');
        try { await excluir(r.usuarioId); } catch (e) {
          if (e.extra?.codigo === 'CONTA_COM_EMISSAO_PENDENTE') return voltar(reply, '/#/conta?govbr=pendente');
          throw e;
        }
        apagarSessao(reply);
        return voltar(reply, `/#/entrar?govbr=excluida&u=${encodeURIComponent(r.usuarioId)}`);
      }
      if (r.modo === 'vincular') {
        await auth.vincularGovbr(r.usuarioId, r);
        await auditar(db, { usuarioId: r.usuarioId, acao: 'conta.govbr_vinculado', ip: req.ip });
        return voltar(reply, '/#/conta?govbr=vinculado');
      }
      const { usuarioId, token, novo, segundaEtapa } = await auth.entrarGovbr(r);
      if (segundaEtapa) { gravarEtapa(reply, segundaEtapa); return voltar(reply, '/#/entrar?etapa=codigo'); }
      await auditar(db, { usuarioId, acao: novo ? 'conta.cadastro_govbr' : 'conta.entrada_govbr', ip: req.ip });
      gravarCookie(reply, token);
      return voltar(reply, '/#/?govbr=entrou');
    } catch (e) {
      const codigo = { GOVBR_VINCULAR: 'vincular', GOVBR_EM_USO: 'em-uso', GOVBR_JA_VINCULADA: 'ja-vinculada', GOVBR_FLUXO: 'expirou' }[e.extra?.codigo] || 'erro';
      if (!e.extra?.codigo) req.log?.warn({ err: e.message }, 'falha no retorno do gov.br');
      return voltar(reply, `/#/entrar?govbr=${codigo}`);
    }
  });

  app.get('/transparencia', async () => {
    const { responsavel = '', contatoPrivacidade = '', retencao = '' } = app.ctx.contaPublica || {};
    return { responsavel, contatoPrivacidade, retencao, configurada: !!(responsavel && contatoPrivacidade && retencao) };
  });
}
