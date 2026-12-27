// Monta o servidor HTTP (Fastify). Separado de index.js para permitir testes.
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { abrirBanco, agora } from './db/banco.js';
import { criarRepositorio } from './db/repositorio.js';
import { criarAutenticacao, COOKIE, nomeCookie, lerSessao, opcoesCookie } from './security/autenticacao.js';
import { criarServicoEmissao } from './fiscal/emissao.js';
import { criarClienteSefin } from './fiscal/sefin/cliente.js';
import { ErroApp } from './util/erros.js';
import { rotasConta } from './routes/conta.js';
import { rotasPerfil } from './routes/perfil.js';
import { rotasClientes } from './routes/clientes.js';
import { rotasServicos } from './routes/servicos.js';
import { rotasNotas } from './routes/notas.js';
import { rotasTabelas } from './routes/tabelas.js';
import { rotasEmpresas } from './routes/empresas.js';
import { rotasTomadas } from './routes/tomadas.js';
import { rotasIa } from './routes/ia.js';
import { rotasBackup } from './routes/backup.js';
import { rotasEmail } from './routes/email.js';
import { rotasNfe } from './routes/nfe.js';
import { rotasDfe } from './routes/dfe.js';
import { criarServicoDfe } from './dfe/servico.js';
import { criarAcbr } from './nfe/acbr.js';
import { criarSefaz } from './nfe/sefaz.js';
import { criarNfeRecebidas } from './nfe/recebidas.js';
import { criarOneDrive } from './onedrive/servico.js';
import { rotasOneDrive } from './routes/onedrive.js';
import { criarFilaOneDrive, publicarNaVercel } from './onedrive/fila.js';
import { emSegundoPlano } from './util/segundo-plano.js';
import { criarServicoIa } from './ia/servico.js';
import { criarServicoEmail } from './email/servico.js';
import { criarOAuthEmail } from './email/oauth.js';
import { criarConsultaCnpj } from './cadastro/consulta-cnpj.js';
import { criarConsultaCep } from './cadastro/consulta-cep.js';
import { criarServicoTomadas } from './fiscal/tomadas.js';
import { conferirCadeiaIcp } from './fiscal/icp-brasil.js';
import { auditar } from './security/auditoria.js';
import { criarGovBr } from './security/govbr.js';
import { criarLimites } from './security/limites.js';
import { criarEntregaRecuperacao } from './security/recuperacao-entrega.js';
import { conferirChaveMestra } from './security/chave-mestra.js';

export async function criarApp({ banco = config.bancoArquivo, fabricaCliente = criarClienteSefin, logger = !config.dev, servirWeb = config.servirWeb,
  entregarRecuperacao = criarEntregaRecuperacao(), contaPublica = config.contaPublica, proxiesConfiaveis = config.proxiesConfiaveis,
  assetlinksArquivo = config.assetlinksArquivo, consultarCnpj = criarConsultaCnpj(), consultarCep = criarConsultaCep(), govbr = config.govbr, pausaEntreEmpresasMs, intervaloSincronizacaoMs, chamarIa, listarModelosIa, vigiaIaMs, sondasBackup,
  enviarEmail, emailRedeLocal, emailOAuth = config.emailOAuth, fetchEmailOAuth, fetchAcbr, fetchGraph,
  // Fila da cópia para o OneDrive: na Vercel, o Vercel Queues; sem ela (null), o mesmo laço neste processo.
  publicarNaFila = config.serverless ? publicarNaVercel : null,
  // SEFAZ das NF-e recebidas (busca direta). Nos testes, em desenvolvimento e na demonstração, só com uma simulada: nada vai à SEFAZ de verdade.
  sefazNfe = { ligada: !config.dev && !config.demo },
  // SEFAZ da emissão de NFC-e, CT-e e NFCom: a mesma regra.
  sefazDfe = { ligada: !config.dev && !config.demo },
  // Os certificados fictícios dos testes e da demonstração não são da ICP-Brasil: lá a cadeia não é conferida.
  conferirCadeia = config.dev || config.demo ? () => 'comprovada' : conferirCadeiaIcp } = {}) {
  const db = await abrirBanco(banco);
  await conferirChaveMestra(db).catch(async (e) => { await db.fechar(); throw e; });
  const repo = criarRepositorio(db);
  // A resposta a quem pede o link é sempre a mesma (não revela contas): sem este registro, o envio quebrado
  // passaria despercebido. Só o fato, sem e-mail, token ou a mensagem do SMTP.
  const auth = criarAutenticacao(db, { entregarRecuperacao, relatarFalhaEntrega: () => console.error('[recuperacao] falha ao entregar o link por e-mail ou webhook: confira a configuração de envio') });
  // Nota emitida, cancelada ou trazida da Receita: a cópia para o OneDrive começa sozinha, sem segurar quem emitiu.
  const aoMudarNota = (prestadorId) => { emSegundoPlano(app.ctx.filaOneDrive.pedirDaEmpresa(prestadorId), 'onedrive'); };
  const emissao = criarServicoEmissao({ repo, fabricaCliente, aoMudarNota });
  const limites = criarLimites(db);

  // O log nunca leva a URL: a busca de clientes, /api/cnpj/:cnpj e o retorno do OAuth põem CPF, CNPJ, nomes e
  // códigos nela. Vai só o desenho da rota (/api/cnpj/:cnpj); caminho sem rota não é registrado.
  const req = (r) => ({ method: r.method, url: r.routeOptions?.url || '(sem rota)', remoteAddress: r.ip });
  const app = Fastify({ logger: logger && { level: 'info', redact: ['req.headers.cookie', 'req.headers.authorization', 'req.body'], serializers: { req },
    ...(typeof logger === 'object' ? logger : {}) }, bodyLimit: 1024 * 1024, trustProxy: proxiesConfiaveis });
  await app.register(cookie);

  const tomadas = criarServicoTomadas({ repo, emissao, aoMudarNota, registrar: (evento) => auditar(db, evento), ...(pausaEntreEmpresasMs !== undefined ? { pausaEntreEmpresasMs } : {}),
    ...(intervaloSincronizacaoMs !== undefined ? { intervaloMinimoMs: intervaloSincronizacaoMs } : {}) });
  app.decorate('ctx', { db, repo, auth, emissao, tomadas, limites, consultarCnpj, contaPublica, conferirCadeia, govbr: criarGovBr(db, govbr) });
  // Assistente de IA da conta: usado no chat, na revisão do cadastro em lote e no texto do e-mail das notas.
  app.ctx.ia = criarServicoIa(app.ctx, { ...(chamarIa ? { chamar: chamarIa } : {}), ...(listarModelosIa ? { listar: listarModelosIa } : {}), ...(vigiaIaMs ? { vigiaMs: vigiaIaMs } : {}), log: app.log });
  // E-mail das notas: conta Google/Microsoft conectada (OAuth) ou SMTP com usuário e senha.
  app.ctx.emailOAuth = criarOAuthEmail({ db, credenciais: emailOAuth, ...(fetchEmailOAuth ? { fetch: fetchEmailOAuth } : {}) });
  // NF-e recebidas (mercadorias), direto na SEFAZ ou pela ACBr API: busca, XML, DANFE e manifestação do destinatário.
  app.ctx.acbr = criarAcbr({ db, ...(fetchAcbr ? { fetch: fetchAcbr } : {}) });
  app.ctx.nfeRecebidas = criarNfeRecebidas({ db, repo, acbr: app.ctx.acbr, sefaz: criarSefaz(sefazNfe), consultarCnpj, conferirCadeia, aoMudarNota });
  // Emissão direta na SEFAZ: NFC-e, CT-e e NFCom.
  app.ctx.dfe = criarServicoDfe({ db, repo, consultarCnpj, aoMudarNota, ...sefazDfe });
  // Cópia das notas (XML e PDF) no OneDrive da conta: sozinha, pela fila.
  app.ctx.onedrive = criarOneDrive({ db, repo, oauth: app.ctx.emailOAuth, nfeRecebidas: app.ctx.nfeRecebidas, dfe: app.ctx.dfe, ...(fetchGraph ? { fetch: fetchGraph } : {}) });
  app.ctx.filaOneDrive = criarFilaOneDrive({ db, onedrive: app.ctx.onedrive, publicar: publicarNaFila, concluida: () => app.ctx.tarefaConcluida('onedrive'),
    tempoMs: Number(process.env.NOTAVEZ_CRON_SEGUNDOS || 240) * 1000 });
  app.ctx.aoMudarNota = aoMudarNota;
  app.ctx.email = criarServicoEmail(app.ctx, { ...(enviarEmail ? { enviar: enviarEmail } : {}), permitirRedeLocal: emailRedeLocal ?? (config.dev || config.demo), oauth: app.ctx.emailOAuth });

  // Decide pela rota que o roteador escolheu, não pelo texto da URL: o roteador
  // decodifica o caminho (ex.: "/%61pi/notas" cai em "/api/notas"), então checar
  // req.url deixaria passar caminhos codificados sem login nem anti-CSRF.
  const rotaApi = (req) => (req.routeOptions?.url || '').startsWith('/api/');

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if ((rotaApi(req) || req.url.startsWith('/api/')) && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    if (!config.dev) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    return payload;
  });

  // "Excluir" sem corpo, mas anunciado como JSON (versões do app ainda guardadas nos aparelhos): sem isto, 400.
  app.addHook('onRequest', async (req) => {
    if (req.method === 'DELETE' && !Number(req.headers['content-length'] || 0) && !req.headers['transfer-encoding']) delete req.headers['content-type'];
  });

  // Proteção CSRF: toda alteração exige cabeçalho próprio (bloqueado entre origens pelo CORS).
  app.addHook('onRequest', async (req) => {
    if (rotaApi(req) && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-notavez'] !== '1') {
      throw new ErroApp(403, 'Requisição recusada.');
    }
  });

  // Autenticação: rotas /api/* exceto conta/entrar|cadastrar e tabelas públicas.
  app.decorateRequest('usuario', null);
  app.decorateRequest('prestador', null);
  app.decorateRequest('empresaPedida', undefined);
  app.addHook('preHandler', async (req, reply) => {
    // A saúde não olha a sessão: com o banco fora, o cookie de quem está logado viraria um 500 em vez do 503.
    if (!rotaApi(req) || req.routeOptions.url === '/api/saude') return;
    const rota = req.routeOptions.url;
    // "sair" é livre: encerra a sessão mesmo se a conta ou a empresa mudaram em outra aba.
    // gov.br: só as rotas GET (descoberta, início e retorno) dispensam sessão.
    const livre = /^\/api\/(conta\/(entrar|entrar\/confirmar|cadastrar|recuperar|recuperacao|redefinir|redefinir-codigo|transparencia|sair)$|saude$|tabelas\/)/.test(rota)
      || (req.method === 'GET' && /^\/api\/conta\/govbr(\/(entrar|retorno))?$/.test(rota))
      // Retorno do Google/Microsoft ao conectar o e-mail das notas: vale pelo cookie e o state do fluxo.
      || (req.method === 'GET' && rota === '/api/email/oauth/:provedor/retorno')
      || (config.demo && rota.startsWith('/api/demo/'))
      // Tarefas agendadas: sem sessão, mas só com o segredo do Cron (conferido na própria rota).
      || (req.method === 'GET' && rota.startsWith('/api/cron/'));
    const sessao = lerSessao(req.cookies, config.cookieSeguro);
    req.tokenSessao = sessao.token; // as rotas usam este: o nome do cookie muda em https
    req.usuario = await auth.usuarioDaSessao(sessao.token, { antigo: sessao.antigo });
    // Renovação, ou sessão ainda com o nome antigo do cookie: (re)envia no nome atual.
    if (req.usuario && (req.usuario.renovada || sessao.antigo)) {
      reply.setCookie(nomeCookie(config.cookieSeguro), sessao.token, opcoesCookie(req.usuario.lembrar, config.cookieSeguro));
      if (sessao.antigo) reply.clearCookie(COOKIE, { path: '/' });
    }
    if (!req.usuario && !livre) throw new ErroApp(401, 'Entre na sua conta para continuar.');
    // A sessão pode ter sido trocada em outra aba depois que a tela foi aberta.
    // A identidade esperada é uma precondição, nunca uma fonte de autorização.
    if (req.usuario && !livre && !(req.method === 'GET' && rota === '/api/conta')) {
      const usuario = req.headers['x-notavez-usuario'];
      if (usuario !== undefined && usuario !== req.usuario.id) {
        throw new ErroApp(409, 'A conta mudou. Entre novamente antes de continuar.', { codigo: 'CONTA_ALTERADA' });
      }
    }
    // Empresa ativa: escolhida pelo app (cabeçalho, ou ?empresa= em links de
    // download) e sempre conferida contra o dono. Sem indicação, a primeira
    // empresa da conta (compatível com quem tem uma só).
    if (req.usuario) {
      const pedida = req.headers['x-notavez-prestador'] ?? (req.method === 'GET' ? req.query?.empresa : undefined);
      const descoberta = req.method === 'GET' && rota === '/api/conta';
      req.empresaPedida = pedida;
      if (pedida === undefined) req.prestador = await repo.prestadorDoUsuario(req.usuario.id);
      else if (pedida) {
        req.prestador = await repo.prestadorDoUsuarioPorId(req.usuario.id, pedida);
        if (!req.prestador && !descoberta && !livre) throw new ErroApp(409, 'Esta empresa não está mais disponível na sua conta.', { codigo: 'EMPRESA_INDISPONIVEL' });
      }
    }
    await limites.requisicao(req);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ErroApp) return reply.code(err.status).send({ erro: err.message, ...err.extra });
    if (err.validation || err.statusCode === 400) return reply.code(400).send({ erro: 'Dados enviados em formato inválido.' });
    if (err.statusCode === 413) return reply.code(413).send({ erro: 'Arquivo grande demais.' });
    // Índice único do banco: o mesmo cadastro chegou duas vezes ao mesmo tempo e o outro pedido gravou primeiro.
    if (err.code === '23505') return reply.code(409).send({ erro: 'Este cadastro acabou de ser gravado por outro pedido (toque duplo ou outra aba). Atualize a tela e confira.' });
    // Recusas dos plugins (ex.: caminho malicioso barrado pelo @fastify/static): mantém o 4xx.
    if (err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ erro: { 403: 'Acesso negado.', 404: 'Não encontrado.' }[err.statusCode] || 'Requisição inválida.' });
    }
    req.log?.error(err);
    return reply.code(500).send({ erro: 'Não foi possível concluir a operação. Se você solicitou uma emissão, consulte a situação da nota antes de tentar novamente.', codigo: 'RESULTADO_NAO_CONFIRMADO' });
  });

  // Sem configuração, responde 404 real: nunca devolve index.html como DAL.
  let assetlinks = null;
  if (assetlinksArquivo) {
    // Arquivo ausente ou quebrado só desliga esta rota: derrubar a subida pararia a emissão de notas
    // por causa de um detalhe do app Android.
    try {
      const lido = JSON.parse(readFileSync(assetlinksArquivo, 'utf8'));
      if (!Array.isArray(lido) || !lido.length) throw new Error('Digital Asset Links inválido.');
      assetlinks = lido;
    } catch (e) {
      console.error(`[assetlinks] NOTAVEZ_ASSETLINKS_FILE ignorado: ${e.message}`);
    }
  }
  app.get('/.well-known/assetlinks.json', async (_req, reply) => assetlinks
    ? reply.header('Cache-Control', 'public, max-age=300').send(assetlinks)
    : reply.code(404).send({ erro: 'Associação Android ainda não configurada.' }));

  // Saúde para o monitor externo: 503 se o banco não responder no prazo, e quando cada tarefa agendada
  // terminou bem pela última vez (só datas, nada de conta ou empresa).
  const comPrazo = (promessa) => {
    let relogio;
    return Promise.race([promessa, new Promise((_ok, falha) => { relogio = setTimeout(() => falha(new Error('prazo')), 5_000); })])
      .finally(() => clearTimeout(relogio));
  };
  app.get('/api/saude', async (_req, reply) => {
    try { await comPrazo(db.get('SELECT 1 AS um')); } catch {
      return reply.code(503).send({ ok: false, demo: config.demo, erro: 'Banco de dados sem resposta.' });
    }
    // A tabela pode ainda não existir (pré-visualização que não migra o banco): o banco responde, então está de pé.
    const linhas = await comPrazo(db.all('SELECT nome, concluida_em FROM tarefas_agendadas')).catch(() => []);
    return { ok: true, demo: config.demo, tarefas: Object.fromEntries(linhas.map((l) => [l.nome, l.concluida_em])) };
  });
  // Anota o fim de uma rodada que deu certo. Falha ao anotar não estraga a rodada.
  app.ctx.tarefaConcluida = (nome) => db.run('INSERT INTO tarefas_agendadas (nome, concluida_em) VALUES (?,?) ON CONFLICT (nome) DO UPDATE SET concluida_em = excluded.concluida_em', nome, agora())
    .catch((e) => console.error(`[tarefas] não anotei ${nome}: ${e.message}`));

  // Tarefas agendadas ("schedules" do vercel.json): conferir notas pendentes e buscar na Receita as notas de todas as
  // empresas. Num servidor contínuo (npm start) elas rodam sozinhas em segundo plano (index.js).
  const cronAutorizado = (req) => {
    const esperado = Buffer.from(`Bearer ${config.cronSegredo}`);
    const recebido = Buffer.from(String(req.headers.authorization || ''));
    return !!config.cronSegredo && esperado.length === recebido.length && timingSafeEqual(esperado, recebido);
  };
  // Rodada em que tudo falhou (ou integração não configurada) não conta como concluída.
  const anotarRodadas = async (rodadas) => {
    for (const [nome, r] of Object.entries(rodadas)) {
      // Na NF-e, `empresas` é o total da fila: só conta a que foi concluída.
      const feitas = nome === 'nfe' ? r.concluidas : (r.empresas ?? 0) + (r.emDia ?? 0) + (r.arquivos ?? 0);
      // Falhou, ou ficou gente para trás (tempo esgotado), sem nada feito.
      const deuErrado = r.erro || r.configurada === false || r.configurado === false || r.emAndamento
        || ((r.falhas > 0 || r.faltaram > 0 || r.restantes > 0) && !feitas);
      if (!deuErrado) await app.ctx.tarefaConcluida(nome);
    }
  };
  app.ctx.anotarRodadas = anotarRodadas;
  app.get('/api/cron/pendentes', async (req) => {
    if (!cronAutorizado(req)) throw new ErroApp(401, 'Não autorizado.');
    await emissao.verificarPendentes();
    await app.ctx.dfe.verificarPendentes();
    await app.ctx.tarefaConcluida('pendentes');
    return { ok: true };
  });
  // De hora em hora.
  app.get('/api/cron/sincronizar', async (req) => {
    if (!cronAutorizado(req)) throw new ErroApp(401, 'Não autorizado.');
    // Para antes do tempo máximo da função; as empresas que faltarem ficam para a próxima rodada (rodízio).
    // Empresa consultada há menos de 30 min fica para a próxima: a Vercel dispara em qualquer minuto da hora marcada.
    const fim = Date.now() + Number(process.env.NOTAVEZ_CRON_SEGUNDOS || 240) * 1000;
    // Notas sem resposta da Receita são conferidas de hora em hora, e não só uma vez por dia (/api/cron/pendentes).
    await emissao.verificarPendentes({ ateMs: Date.now() + 30_000 }).then(() => app.ctx.tarefaConcluida('pendentes'), (e) => console.error(`[pendentes] ${e.message}`));
    await app.ctx.dfe.verificarPendentes({ ateMs: Date.now() + 30_000 }).catch((e) => console.error(`[pendentes sefaz] ${e.message}`));
    // NFS-e (Receita) primeiro, com até 60% do tempo; depois as NF-e recebidas (na SEFAZ ou na ACBr, sem consumir créditos),
    // com o resto: esta é a única leitura automática delas. As notas novas pedem a cópia para o OneDrive na hora.
    const r = await tomadas.sincronizarTodas({ ateMs: Date.now() + (fim - Date.now()) * 0.6, recenteMs: 30 * 60_000 });
    const nfe = await app.ctx.nfeRecebidas.sincronizarTodas({ ateMs: fim }).catch((e) => ({ erro: e.message }));
    await anotarRodadas({ notas: r, nfe });
    // Só contagens no log (nada de CNPJ ou nome).
    console.log(`[sincronização automática] ${JSON.stringify({ ...r, nfe })}`);
    return { ok: true, ...r, nfe };
  });
  // Rede de segurança da cópia para o OneDrive (a cada 30 minutos, para não manter o banco acordado): só confere se há o que copiar e publica na fila.
  app.get('/api/cron/onedrive', async (req) => {
    if (!cronAutorizado(req)) throw new ErroApp(401, 'Não autorizado.');
    const r = await app.ctx.filaOneDrive.verificar();
    if (r.contas) console.log(`[onedrive] rede de segurança ${JSON.stringify(r)}`);
    return { ok: true, ...r };
  });
  // Endereço pelo CEP (ex.: endereço da obra). Só com login, com teto por conta: não vira um repassador aberto.
  app.get('/api/cep/:cep', async (req) => {
    await limites.consumir(`cep:${req.usuario.id}`, 120, 3600_000);
    return { endereco: await consultarCep(req.params.cep) };
  });
  await app.register(rotasConta, { prefix: '/api/conta' });
  await app.register(rotasPerfil, { prefix: '/api' });
  await app.register(rotasClientes, { prefix: '/api/clientes' });
  await app.register(rotasServicos, { prefix: '/api/servicos' });
  await app.register(rotasNotas, { prefix: '/api' });
  await app.register(rotasTabelas, { prefix: '/api/tabelas' });
  await app.register(rotasEmpresas, { prefix: '/api' });
  await app.register(rotasTomadas, { prefix: '/api/tomadas' });
  await app.register(rotasIa, { prefix: '/api/ia' });
  await app.register(rotasEmail, { prefix: '/api' });
  await app.register(rotasBackup, { prefix: '/api/backup', sondasBackup });
  await app.register(rotasNfe, { prefix: '/api/nfe' });
  await app.register(rotasDfe, { prefix: '/api/dfe' });
  await app.register(rotasOneDrive, { prefix: '/api/onedrive' });

  if (servirWeb) {
    // Carregado só aqui: na Vercel o PWA é estático e a função não precisa (nem consegue) carregar este plugin.
    const { default: fastifyStatic } = await import('@fastify/static');
    await app.register(fastifyStatic, {
      root: fileURLToPath(new URL('../../web/', import.meta.url)),
      // @fastify/static 10: setHeaders recebe o reply do Fastify (não mais o res do Node).
      setHeaders: (reply, caminho) => {
        if (/sw\.js$|index\.html$|manifest/.test(caminho)) reply.header('Cache-Control', 'no-cache');
        // Ícones, logotipos, letras e imagens quase nunca mudam: um dia de cache poupa pedidos a cada abertura.
        else if (/[\\/](icons|img|fontes)[\\/]/.test(caminho)) reply.header('Cache-Control', 'public, max-age=86400');
      },
    });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/')
      ? reply.code(404).send({ erro: 'Rota não encontrada.' })
      : reply.sendFile('index.html')));
  } else {
    // O 404 padrão do Fastify escreve a URL inteira no log ("Route GET:/... not found").
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ erro: 'Rota não encontrada.' }));
  }

  // A cópia que roda neste processo para no próximo arquivo, antes de o banco fechar.
  app.addHook('onClose', async () => { emissao.fecharClientes(); await app.ctx.filaOneDrive.parar(); await db.fechar(); });
  return app;
}
