import { randomBytes } from 'node:crypto';
import { agora, novoId } from '../db/banco.js';
import { conferirSenha, hashSenha, hashToken, tokenAleatorio, cifrar, decifrar, indiceCego } from './cripto.js';
import { ErroApp } from '../util/erros.js';
import { lerDocumento, formatarDocumento } from '../util/documentos.js';
import { criarDuasEtapas } from './duas-etapas.js';

export const COOKIE = 'nv_sessao';
// Em https o cookie leva o prefixo __Host-: o navegador só o aceita do próprio endereço, e um subdomínio irmão não
// consegue plantar a sessão dele por cima.
export const nomeCookie = (seguro) => (seguro ? `__Host-${COOKIE}` : COOKIE);
// O nome antigo só vale para as sessões criadas antes da troca (ninguém precisa entrar de novo).
export function lerSessao(cookies, seguro) {
  const token = cookies?.[nomeCookie(seguro)];
  return token ? { token, antigo: false } : { token: cookies?.[COOKIE], antigo: seguro && !!cookies?.[COOKIE] };
}
// Última atividade da sessão (lista em Conta): gravada no máximo a cada 10 minutos.
const REGISTRAR_USO_MS = 10 * 60_000;
// "Manter conectado": 90 dias desde o último uso (renovada no máximo 1 vez por dia).
// Sem marcar: 12 horas e cookie que some ao fechar o navegador.
const DURACAO_MS = 90 * 86400_000;
const DURACAO_CURTA_MS = 12 * 3600_000;
const RENOVAR_APOS_MS = 86400_000;

export function opcoesCookie(lembrar, seguro) {
  return { httpOnly: true, secure: seguro, sameSite: 'strict', path: '/', ...(lembrar ? { maxAge: DURACAO_MS / 1000 } : {}) };
}
const JANELA_MS = 15 * 60_000;
const LIBERACAO_BACKUP_MS = 30 * 60_000; // tempo para baixar o arquivo depois de confirmar a senha
const normalizarEmail = (email) => String(email || '').trim().toLowerCase();
// Usuário do login: e-mail ou CPF/CNPJ (como no Portal da NFS-e). Índices cegos separados por uso.
const indiceDocumento = (numero) => indiceCego(`usuario:${numero}`);
const indiceGovbr = (cpf) => indiceCego(`govbr:${cpf}`);
// Conta criada pelo gov.br sem e-mail informado: endereço interno, nunca usado para envio.
const SEM_EMAIL = '@sem-email.nota-sem-stress.invalid';
const semEmail = (email) => String(email).endsWith(SEM_EMAIL);
// Chave dos limites de tentativa: a mesma para qualquer grafia do e-mail ou do CPF/CNPJ.
export const chaveIdentificador = (x) => (String(x || '').includes('@') ? normalizarEmail(x)
  : lerDocumento(String(x || ''))?.numero ?? String(x || '').toUpperCase().replace(/[^0-9A-Z]/g, ''));
// Só texto: uma lista ou um objeto escaparia da contagem de tentativas e ainda acharia a conta.
const exigirTexto = (x) => {
  if (x != null && typeof x !== 'string') throw new ErroApp(422, 'Informe o CPF, CNPJ ou e-mail.');
};
// Identificadores das sessões mostrados na tela: não revelam o token nem o hash guardado.
const idSessao = (tokenHash) => hashToken(`sessao-id:${tokenHash}`).slice(0, 22);
const validarSenha = (senha) => {
  if (typeof senha !== 'string' || senha.length < 8 || senha.length > 256) throw new ErroApp(422, 'A senha precisa ter entre 8 e 256 caracteres.', { campos: { senha: 'Use de 8 a 256 caracteres.' } });
};

export function criarAutenticacao(db, { entregarRecuperacao, recuperacaoTtlMs = 30 * 60_000, relatarFalhaEntrega = () => {} } = {}) {
  const modoRecuperacao = typeof entregarRecuperacao === 'function' ? (entregarRecuperacao.modo || 'email') : null;
  // Instalado também nos bancos existentes; não guarda tokens ou IPs em claro.
  // Tabelas em db/schema.sql (recuperacoes_senha, limites_conta, aparelhos_confiaveis).
  if (!Number.isFinite(recuperacaoTtlMs) || recuperacaoTtlMs <= 0 || recuperacaoTtlMs > 86400_000) throw new Error('TTL de recuperação inválido.');

  // ip === false: limite só da identidade (não cria um contador de IP compartilhado).
  const chavesLimite = (acao, identidade, ip) => [...(ip === false ? [] : [`${acao}:ip:${ip || 'desconhecido'}`]), ...(identidade ? [`${acao}:identidade:${identidade}`] : [])].map(hashToken);
  async function conferirLimite(acao, identidade, ip, max) {
    await db.run('DELETE FROM limites_conta WHERE ate_ms <= ?', Date.now());
    for (const chave of chavesLimite(acao, identidade, ip)) {
      const r = await db.get('SELECT quantidade FROM limites_conta WHERE chave_hash = ?', chave);
      if (r && r.quantidade >= max) throw new ErroApp(429, 'Muitas tentativas. Aguarde 15 minutos e tente de novo.');
    }
  }
  async function contarLimite(acao, identidade, ip) {
    const ate = Date.now() + JANELA_MS;
    for (const chave of chavesLimite(acao, identidade, ip)) await db.run('INSERT INTO limites_conta (chave_hash, quantidade, ate_ms) VALUES (?,1,?) ON CONFLICT(chave_hash) DO UPDATE SET quantidade = limites_conta.quantidade + 1', chave, ate);
  }
  async function limitar(acao, identidade, ip, max = 5) {
    await db.transacao(async () => { await conferirLimite(acao, identidade, ip, max); await contarLimite(acao, identidade, ip); });
  }
  // Reserva a tentativa ANTES de conferir a senha: cada contagem é um comando só, atômico, e uma rajada de pedidos
  // simultâneos não passa do teto. Quem acerta (ou é barrado) devolve a reserva: só erro fica contado.
  async function devolverTentativas(chaves) {
    for (const chave of chaves) await db.run('UPDATE limites_conta SET quantidade = quantidade - 1 WHERE chave_hash = ? AND quantidade > 0', chave);
  }
  async function reservarTentativas(limites) {
    await db.run('DELETE FROM limites_conta WHERE ate_ms <= ?', Date.now());
    const feitas = [];
    for (const [acao, identidade, ip, max, { janelaMs = JANELA_MS, mensagem = 'Muitas tentativas. Aguarde 15 minutos e tente de novo.' } = {}] of limites) {
      for (const chave of chavesLimite(acao, identidade, ip)) {
        const { quantidade } = await db.get(`INSERT INTO limites_conta (chave_hash, quantidade, ate_ms) VALUES (?,1,?)
          ON CONFLICT(chave_hash) DO UPDATE SET quantidade = limites_conta.quantidade + 1 RETURNING quantidade`, chave, Date.now() + janelaMs);
        feitas.push(chave);
        if (quantidade > max) {
          await devolverTentativas(feitas);
          throw new ErroApp(429, mensagem);
        }
      }
    }
    return feitas;
  }
  const duasEtapas = criarDuasEtapas(db, { reservarTentativas, devolverTentativas });
  // Nova senha (por link ou código): derruba sessões e aparelhos conhecidos e desfaz vínculos de terceiros.
  async function trocarSenha(usuarioId, senhaHash) {
    await db.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', senhaHash, usuarioId);
    await db.run('DELETE FROM recuperacoes_senha WHERE usuario_id = ?', usuarioId);
    await db.run('DELETE FROM sessoes WHERE usuario_id = ?', usuarioId);
    await db.run('DELETE FROM aparelhos_confiaveis WHERE usuario_id = ?', usuarioId);
    await duasEtapas.aoTrocarSenha(usuarioId);
    // Quem redefine a senha retoma a conta: um gov.br vinculado por outra pessoa não pode continuar entrando.
    // O CPF "confirmado" que veio desse gov.br também sai (era a identidade de quem vinculou).
    // Só o CPF que entrou pelo vínculo do gov.br; o que o titular digitou no cadastro continua.
    const u = await db.get('SELECT documento_cifrado, documento_origem, govbr_indice FROM usuarios WHERE id = ?', usuarioId);
    // Contas anteriores ao registro da origem (NULL): vale a regra antiga, mais segura.
    if (u?.govbr_indice && (u.documento_origem === 'vinculo_govbr' || u.documento_origem == null) && u.documento_cifrado && indiceGovbr(decifrar(u.documento_cifrado)) === u.govbr_indice) {
      await db.run('UPDATE usuarios SET tipo_documento = NULL, documento_cifrado = NULL, documento_indice = NULL, documento_verificado = 0, documento_origem = NULL WHERE id = ?', usuarioId);
    }
    await db.run('UPDATE usuarios SET govbr_indice = NULL WHERE id = ?', usuarioId);
    await db.run('DELETE FROM govbr_fluxos WHERE usuario_id = ?', usuarioId);
    // Conta nascida no gov.br passa a ter senha.
    await db.run("UPDATE usuarios SET documento_origem = 'govbr_senha' WHERE id = ? AND documento_origem = 'govbr_conta'", usuarioId);
    // O código antigo pode ter sido gerado por quem invadiu a conta: deixa de valer junto com a senha.
    await db.run('UPDATE usuarios SET codigo_recuperacao_hash = NULL WHERE id = ?', usuarioId);
    // O que um invasor com sessão poderia ter deixado para agir depois: assistente emitindo sozinho, ou falando com um
    // servidor dele; e uma conexão de e-mail ou OneDrive começada e ainda não concluída. E-mail e OneDrive já
    // conectados ficam (a tela Conta mostra quais são).
    await db.run("DELETE FROM ia_config WHERE usuario_id = ? AND (provedor = 'personalizado' OR COALESCE(base_url, '') <> '')", usuarioId);
    await db.run('UPDATE ia_config SET emissao_autonoma = 0 WHERE usuario_id = ?', usuarioId);
    await db.run('DELETE FROM email_oauth_fluxos WHERE usuario_id = ?', usuarioId);
  }
  // Havendo senha conferida, a conta nascida no gov.br deixa de ser tratada como "sem senha".
  const registrarQueTemSenha = async (usuarioId) => await db.run("UPDATE usuarios SET documento_origem = 'govbr_senha' WHERE id = ? AND documento_origem = 'govbr_conta'", usuarioId);
  const ALFABETO_CODIGO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const normalizarCodigo = (c) => { const x = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return x.length === 20 ? x : null; };
  async function gravarCodigo(usuarioId) {
    const bytes = randomBytes(20);
    const c = [...bytes].map((b) => ALFABETO_CODIGO[b % ALFABETO_CODIGO.length]).join('');
    await db.run('UPDATE usuarios SET codigo_recuperacao_hash = ? WHERE id = ?', hashToken(`codigo:${c}`), usuarioId);
    return c.match(/.{5}/g).join('-');
  }
  // Aparelho onde o dono já entrou (cookie próprio de cada conta, guardado só como hash):
  // num computador compartilhado, a entrada de outra conta não apaga a marca desta.
  const nomeCookieAparelho = (usuarioId) => `nv_ap_${hashToken(`nome-aparelho:${usuarioId}`).replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
  // Token do aparelho, se for um onde o dono já entrou por completo (com o código, quando a conta pede).
  async function aparelhoConhecido(usuarioId, cookieAparelho) {
    const t = cookieAparelho(nomeCookieAparelho(usuarioId));
    return typeof t === 'string' && t.length === 43
      && await db.get('SELECT 1 FROM aparelhos_confiaveis WHERE token_hash = ? AND usuario_id = ? AND criado_em >= ?', hashToken(`aparelho:${t}`), usuarioId, new Date(Date.now() - 400 * 86400_000).toISOString()) ? t : null;
  }
  async function marcarAparelho(usuarioId) {
    const t = tokenAleatorio();
    await db.transacao(async () => {
      // Vale 400 dias e no máximo 20 aparelhos por conta (os mais antigos saem).
      await db.run('DELETE FROM aparelhos_confiaveis WHERE criado_em < ?', new Date(Date.now() - 400 * 86400_000).toISOString());
      await db.run('INSERT INTO aparelhos_confiaveis (token_hash, usuario_id, criado_em) VALUES (?,?,?)', hashToken(`aparelho:${t}`), usuarioId, agora());
      await db.run(`DELETE FROM aparelhos_confiaveis WHERE usuario_id = ? AND token_hash NOT IN
        (SELECT token_hash FROM aparelhos_confiaveis WHERE usuario_id = ? ORDER BY criado_em DESC, ordem DESC LIMIT 20)`, usuarioId, usuarioId);
    });
    return t;
  }
  async function criarSessao(usuarioId, lembrar = true) {
    const token = tokenAleatorio();
    await db.run('INSERT INTO sessoes (token_hash, usuario_id, criado_em, expira_em, lembrar, ultimo_uso_em, cookie_novo) VALUES (?,?,?,?,?,?,1)', hashToken(token), usuarioId, agora(),
      new Date(Date.now() + (lembrar ? DURACAO_MS : DURACAO_CURTA_MS)).toISOString(), lembrar ? 1 : 0, agora());
    return token;
  }
  let hashFalso = null;
  async function usuarioPorIdentificador(identificador) {
    const texto = String(identificador || '').trim();
    if (texto.includes('@')) return await db.get('SELECT id, email, senha_hash, codigo_recuperacao_hash FROM usuarios WHERE email = ?', normalizarEmail(texto));
    const doc = lerDocumento(texto);
    return doc ? await db.get('SELECT id, email, senha_hash, codigo_recuperacao_hash FROM usuarios WHERE documento_indice = ?', indiceDocumento(doc.numero)) : null;
  }

  return {
    DURACAO_MS,
    // Dados do titular para a tela de conta (sem expor índices).
    async titular(usuarioId) {
      const u = await db.get('SELECT email, tipo_documento, documento_cifrado, documento_verificado, nome, govbr_indice, codigo_recuperacao_hash, documento_origem FROM usuarios WHERE id = ?', usuarioId);
      if (!u) return null;
      const documento = decifrar(u.documento_cifrado);
      return {
        email: semEmail(u.email) ? null : u.email, nome: u.nome, tipoDocumento: u.tipo_documento,
        documentoFormatado: documento ? formatarDocumento(u.tipo_documento, documento) : null,
        documentoVerificado: !!u.documento_verificado, govbr: !!u.govbr_indice, temCodigoRecuperacao: !!u.codigo_recuperacao_hash,
        // Criada pelo gov.br e sem senha pedida depois: as confirmações por senha não se aplicam a ela.
        semSenha: !!u.govbr_indice && u.documento_origem === 'govbr_conta',
      };
    },

    // ---------- gov.br (Login Único) ----------
    // O CPF vem do id_token já validado (security/govbr.js). Conta só é achada
    // pelo vínculo gov.br; CPF ou e-mail iguais em conta com senha exigem que o
    // titular entre com a senha e vincule, para nunca juntar contas sozinho.
    async entrarGovbr({ cpf, nome, email, emailVerificado }) {
      const vinculado = await db.get('SELECT id FROM usuarios WHERE govbr_indice = ?', indiceGovbr(cpf));
      // O gov.br substitui a senha, não o código: com duas etapas ligadas, a sessão só nasce depois dele.
      if (vinculado && await duasEtapas.ativa(vinculado.id)) return { usuarioId: vinculado.id, segundaEtapa: await duasEtapas.abrirEtapa(vinculado.id, true), novo: false };
      if (vinculado) return { usuarioId: vinculado.id, token: await criarSessao(vinculado.id), novo: false };
      const emailOk = emailVerificado && email ? normalizarEmail(email) : null;
      if (await db.get('SELECT 1 FROM usuarios WHERE documento_indice = ?', indiceDocumento(cpf)) || (emailOk && await db.get('SELECT 1 FROM usuarios WHERE email = ?', emailOk))) {
        throw new ErroApp(409, 'Já existe uma conta com este CPF ou e-mail. Entre com sua senha e vincule o gov.br em Conta.', { codigo: 'GOVBR_VINCULAR' });
      }
      const id = novoId();
      return await db.transacao(async () => {
        await db.run(`INSERT INTO usuarios (id, email, senha_hash, criado_em, tipo_documento, documento_cifrado, documento_indice, documento_verificado, nome, govbr_indice, documento_origem)
          VALUES (?,?,?,?,?,?,?,1,?,?,'govbr_conta')`, id, emailOk || `govbr-${indiceGovbr(cpf).slice(0, 16)}${SEM_EMAIL}`,
        // Senha aleatória descartada: quem entra pelo gov.br não tem senha até pedir uma.
        hashSenha(tokenAleatorio()), agora(), 'CPF', cifrar(cpf), indiceDocumento(cpf), String(nome || '').trim().slice(0, 200) || null, indiceGovbr(cpf));
        return { usuarioId: id, token: await criarSessao(id), novo: true };
      });
    },
    async vincularGovbr(usuarioId, { cpf }) {
      return await db.transacao(async () => {
        const outro = await db.get('SELECT id FROM usuarios WHERE govbr_indice = ?', indiceGovbr(cpf));
        if (outro && outro.id !== usuarioId) throw new ErroApp(409, 'Esta conta gov.br já está vinculada a outro acesso do Nota Sem Stress.', { codigo: 'GOVBR_EM_USO' });
        const u = await db.get('SELECT documento_indice, govbr_indice FROM usuarios WHERE id = ?', usuarioId);
        if (!u) throw new ErroApp(404, 'Conta não encontrada.');
        // Trocar o gov.br vinculado é desvincular (com a senha) e vincular de novo.
        if (u.govbr_indice && u.govbr_indice !== indiceGovbr(cpf)) throw new ErroApp(409, 'Esta conta já tem outro gov.br vinculado. Desvincule antes.', { codigo: 'GOVBR_JA_VINCULADA' });
        const donoDoCpf = await db.get('SELECT id FROM usuarios WHERE documento_indice = ? AND id <> ?', indiceDocumento(cpf), usuarioId);
        await db.run('UPDATE usuarios SET govbr_indice = ? WHERE id = ?', indiceGovbr(cpf), usuarioId);
        // Sem usuário CPF/CNPJ ainda: o CPF confirmado pelo gov.br passa a ser o usuário.
        if (!u.documento_indice && !donoDoCpf) {
          await db.run("UPDATE usuarios SET tipo_documento = 'CPF', documento_cifrado = ?, documento_indice = ?, documento_verificado = 1, documento_origem = 'vinculo_govbr' WHERE id = ?", cifrar(cpf), indiceDocumento(cpf), usuarioId);
        } else if (u.documento_indice === indiceDocumento(cpf)) {
          await db.run('UPDATE usuarios SET documento_verificado = 1 WHERE id = ?', usuarioId);
        }
      });
    },
    // Confere que o CPF autenticado agora no gov.br é o vinculado à conta (reautenticação).
    govbrConfere: async (usuarioId, cpf) => !!await db.get('SELECT 1 FROM usuarios WHERE id = ? AND govbr_indice = ?', usuarioId, indiceGovbr(cpf)),
    desvincularGovbr: async (usuarioId) => await db.run('UPDATE usuarios SET govbr_indice = NULL WHERE id = ?', usuarioId),

    // Primeiro acesso: CPF/CNPJ (usuário), e-mail (para recuperar a senha) e senha.
    async cadastrar(email, senha, ip, { documento, nome, lembrar = true } = {}) {
      await limitar('cadastro', null, ip, 10);
      email = normalizarEmail(email);
      if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ErroApp(422, 'Informe um e-mail válido.', { campos: { email: 'Informe um e-mail válido.' } });
      const doc = documento ? lerDocumento(documento) : null;
      if (documento && !doc) throw new ErroApp(422, 'CPF ou CNPJ inválido. Confira os números.', { campos: { documento: 'CPF ou CNPJ inválido. Confira os números.' } });
      validarSenha(senha);
      if (await db.get('SELECT 1 FROM usuarios WHERE email = ?', email)) throw new ErroApp(409, 'Já existe uma conta com este e-mail. Entre com sua senha.', { campos: { email: 'Este e-mail já tem conta.' } });
      if (doc && await db.get('SELECT 1 FROM usuarios WHERE documento_indice = ?', indiceDocumento(doc.numero))) {
        throw new ErroApp(409, `Já existe um acesso com este ${doc.tipo}. Entre com sua senha ou use "Esqueci a minha senha".`, { campos: { documento: `Este ${doc.tipo} já tem acesso.` } });
      }
      const id = novoId();
      return await db.transacao(async () => {
        await db.run('INSERT INTO usuarios (id, email, senha_hash, criado_em, tipo_documento, documento_cifrado, documento_indice, nome, documento_origem) VALUES (?,?,?,?,?,?,?,?,?)',
          id, email, hashSenha(senha), agora(), doc?.tipo ?? null, doc ? cifrar(doc.numero) : null, doc ? indiceDocumento(doc.numero) : null,
          String(nome || '').trim().slice(0, 200) || null, doc ? 'digitado' : null);
        return { usuarioId: id, token: await criarSessao(id, lembrar), lembrar, codigoRecuperacao: await gravarCodigo(id) };
      });
    },
    // Só tentativas ERRADAS contam: um escritório com muita gente atrás do mesmo IP não se tranca.
    // Limites: conta+IP (15), IP (50) e conta em qualquer IP (100). O aparelho onde o dono já
    // entrou (cookie próprio por conta) fica isento: tentativas de terceiros não o trancam.
    // Identificador inexistente tem os mesmos limites (sem revelar se a conta existe).
    async entrar(identificador, senha, ip, { lembrar = true, cookieAparelho = () => null } = {}) {
      exigirTexto(identificador);
      // Limite por CONTA quando ela existe: e-mail e CPF da mesma conta somam tentativas.
      const u = await usuarioPorIdentificador(identificador);
      const quem = u ? `conta:${u.id}` : `id:${chaveIdentificador(identificador)}`;
      const aparelho = u ? await aparelhoConhecido(u.id, cookieAparelho) : null;
      // Aparelho conhecido tem um contador só dele (quem não tem o cookie não consegue gastá-lo).
      const limites = aparelho ? [['entrada', `${quem}:aparelho:${hashToken(aparelho)}`, false, 15]]
        : [['entrada', `${quem}:ip:${ip}`, false, 15], ['entrada-ip', null, ip, 50], ['entrada-conta', quem, false, 100]];
      const reservas = await reservarTentativas(limites);
      // Conta inexistente também passa pelo scrypt (contra um hash qualquer): o tempo da resposta não a denuncia.
      const confere = typeof senha === 'string' && senha.length <= 256 && conferirSenha(senha, u ? u.senha_hash : (hashFalso ??= hashSenha(tokenAleatorio())));
      if (!u || !confere) throw new ErroApp(401, 'Usuário ou senha incorretos.');
      await devolverTentativas(reservas);
      await registrarQueTemSenha(u.id);
      await db.run('DELETE FROM sessoes WHERE expira_em <= ?', agora()); // vencidas, de qualquer conta: não servem para mais nada
      // Duas etapas: a senha certa ainda não abre a sessão nem marca o aparelho como conhecido.
      if (await duasEtapas.ativa(u.id)) return { usuarioId: u.id, segundaEtapa: await duasEtapas.abrirEtapa(u.id, lembrar) };
      return { usuarioId: u.id, token: await criarSessao(u.id, lembrar), lembrar, aparelho: aparelho ? null : await marcarAparelho(u.id), nomeAparelho: nomeCookieAparelho(u.id) };
    },
    duasEtapas,
    // Segunda etapa: o código do autenticador (ou de reserva) abre a sessão que a senha deixou pela metade.
    async confirmarEntrada(tokenEtapa, codigo, { cookieAparelho = () => null, aoErrar = async () => {} } = {}) {
      const { usuarioId, lembrar } = await duasEtapas.lerEtapa(tokenEtapa);
      const aparelho = await aparelhoConhecido(usuarioId, cookieAparelho);
      let meio;
      try { meio = await duasEtapas.conferir(usuarioId, codigo, aparelho ? { identidade: `conta:${usuarioId}:aparelho:${hashToken(aparelho)}` } : {}); } catch (e) {
        if (e.extra?.codigo === 'CODIGO_ERRADO') await aoErrar(usuarioId);
        throw e;
      }
      const token = await db.transacao(async () => { await duasEtapas.fecharEtapa(tokenEtapa); return await criarSessao(usuarioId, lembrar); });
      return { usuarioId, token, lembrar, meio, aparelho: aparelho ? null : await marcarAparelho(usuarioId), nomeAparelho: nomeCookieAparelho(usuarioId) };
    },
    nomeCookieAparelho: (usuarioId) => nomeCookieAparelho(usuarioId),
    marcarAparelho: async (usuarioId) => await marcarAparelho(usuarioId),
    async reautenticar(usuarioId, senha, ip, mensagem = 'Senha incorreta. A conta não foi excluída.', acao = 'exclusao') {
      await limitar(acao, usuarioId, ip);
      const u = await db.get('SELECT senha_hash FROM usuarios WHERE id = ?', usuarioId);
      if (!u || typeof senha !== 'string' || senha.length > 256 || !conferirSenha(senha, u.senha_hash)) throw new ErroApp(401, mensagem);
      await registrarQueTemSenha(usuarioId);
    },
    // Trocar a senha estando logado (a atual é conferida pela rota): as outras sessões caem, e o código de recuperação
    // antigo dá lugar a um novo, para quem o tenha copiado não voltar por ele.
    async alterarSenha(usuarioId, senhaNova, tokenAtual) {
      validarSenha(senhaNova);
      const senhaHash = hashSenha(senhaNova);
      return await db.transacao(async () => {
        await db.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', senhaHash, usuarioId);
        await db.run('DELETE FROM sessoes WHERE usuario_id = ? AND token_hash <> ?', usuarioId, hashToken(tokenAtual));
        for (const tabela of ['recuperacoes_senha', 'aparelhos_confiaveis', 'govbr_fluxos', 'email_oauth_fluxos']) await db.run(`DELETE FROM ${tabela} WHERE usuario_id = ?`, usuarioId);
        await duasEtapas.aoTrocarSenha(usuarioId);
        return await gravarCodigo(usuarioId);
      });
    },
    // Sessões abertas da conta (sem IP): quando começou, último uso e qual é a deste aparelho.
    async sessoes(usuarioId, tokenAtual) {
      const atual = hashToken(tokenAtual);
      return (await db.all('SELECT token_hash, criado_em, ultimo_uso_em, lembrar FROM sessoes WHERE usuario_id = ? AND expira_em > ? ORDER BY criado_em DESC', usuarioId, agora()))
        .map((s) => ({ id: idSessao(s.token_hash), criadaEm: s.criado_em, ultimoUsoEm: s.ultimo_uso_em, manterConectado: !!s.lembrar, atual: s.token_hash === atual }));
    },
    // `id` null: todas as outras. A sessão atual sai pelo botão "Sair".
    async encerrarSessoes(usuarioId, tokenAtual, id = null) {
      const atual = hashToken(tokenAtual);
      let encerradas = 0;
      for (const s of await db.all('SELECT token_hash FROM sessoes WHERE usuario_id = ? AND token_hash <> ?', usuarioId, atual)) {
        if (id !== null && idSessao(s.token_hash) !== id) continue;
        await db.run('DELETE FROM sessoes WHERE token_hash = ?', s.token_hash);
        encerradas++;
      }
      return encerradas;
    },
    // Conta criada pelo gov.br nasce com uma senha aleatória que ninguém sabe: só ela fica sem a confirmação.
    async temSenha(usuarioId) {
      const u = await db.get('SELECT documento_origem, govbr_indice FROM usuarios WHERE id = ?', usuarioId);
      return !(u?.documento_origem === 'govbr_conta' && u.govbr_indice);
    },
    // Confirmação da senha da conta antes de levar ou trocar os dados (backup). Só tentativas erradas contam.
    // 403 (e não 401): o app trata 401 como sessão encerrada.
    async confirmarSenha(usuarioId, senha, ip) {
      await conferirLimite('confirmar-senha', usuarioId, false, 10);
      const u = await db.get('SELECT senha_hash FROM usuarios WHERE id = ?', usuarioId);
      if (typeof senha !== 'string' || !senha) throw new ErroApp(403, 'Informe a senha da sua conta.', { codigo: 'BACKUP_SENHA_CONTA' });
      if (!u || senha.length > 256 || !conferirSenha(senha, u.senha_hash)) {
        await contarLimite('confirmar-senha', usuarioId, false);
        throw new ErroApp(403, 'A senha da sua conta está incorreta. Nada foi feito.', { codigo: 'BACKUP_SENHA_CONTA' });
      }
    },
    async liberarBackup(token, backupId) {
      await db.run('UPDATE sessoes SET backup_liberado = ?, backup_liberado_ate = ? WHERE token_hash = ?', backupId, new Date(Date.now() + LIBERACAO_BACKUP_MS).toISOString(), hashToken(token));
    },
    backupLiberado: async (token, backupId) => !!await db.get('SELECT 1 FROM sessoes WHERE token_hash = ? AND backup_liberado = ? AND backup_liberado_ate > ?', hashToken(token), backupId, agora()),
    async recuperar(identificador, ip) {
      exigirTexto(identificador);
      const alvo = await usuarioPorIdentificador(identificador);
      await limitar('recuperacao', alvo ? `conta:${alvo.id}` : chaveIdentificador(identificador), ip);
      if (typeof entregarRecuperacao !== 'function') throw new ErroApp(503, 'O envio do link por e-mail não está configurado neste servidor. Use o código de recuperação, mais abaixo.');
      await db.run('DELETE FROM recuperacoes_senha WHERE expira_em <= ?', agora());
      const u = await usuarioPorIdentificador(identificador);
      // Conta criada pelo gov.br sem e-mail: não há para onde mandar (no terminal local, há).
      if (!u || (semEmail(u.email) && modoRecuperacao !== 'terminal')) return;
      const token = tokenAleatorio();
      const tokenHash = hashToken(`recuperacao:${token}`);
      const expiraEm = new Date(Date.now() + recuperacaoTtlMs).toISOString();
      await db.transacao(async () => {
        await db.run('DELETE FROM recuperacoes_senha WHERE usuario_id = ?', u.id);
        await db.run('INSERT INTO recuperacoes_senha (token_hash, usuario_id, expira_em) VALUES (?,?,?)', tokenHash, u.id, expiraEm);
      });
      // A resposta não espera o envio: a demora do e-mail denunciaria que a conta existe.
      const entrega = (async () => {
        try { await entregarRecuperacao({ email: u.email, token, expiraEm }); }
        catch {
          await db.run('DELETE FROM recuperacoes_senha WHERE token_hash = ?', tokenHash).catch(() => {});
          // Mesmo resultado público, para não revelar a existência da conta.
          relatarFalhaEntrega();
        }
      })();
      // Na Vercel a função congela ao responder: pede para continuar (sem esse recurso, espera o envio).
      const contexto = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
      if (contexto?.waitUntil) contexto.waitUntil(entrega);
      else if (process.env.VERCEL) await entrega;
    },
    async redefinir(token, senha, ip) {
      await limitar('redefinicao', null, ip, 10);
      validarSenha(senha);
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ErroApp(422, 'Link inválido ou expirado. Solicite outra recuperação.');
      const tokenHash = hashToken(`recuperacao:${token}`);
      const senhaHash = hashSenha(senha);
      return await db.transacao(async () => {
        const r = await db.get('SELECT usuario_id FROM recuperacoes_senha WHERE token_hash = ? AND expira_em > ?', tokenHash, agora());
        if (!r) throw new ErroApp(422, 'Link inválido ou expirado. Solicite outra recuperação.');
        await trocarSenha(r.usuario_id, senhaHash);
        return r.usuario_id;
      });
    },
    // Recuperação sem e-mail: o código entregue no primeiro acesso (ou gerado em Conta).
    // Uso único: depois de trocar a senha, um código novo é devolvido para guardar.
    async redefinirComCodigo(identificador, codigo, senha, ip) {
      exigirTexto(identificador);
      const u = await usuarioPorIdentificador(identificador);
      await limitar('redefinicao-codigo', u ? `conta:${u.id}` : chaveIdentificador(identificador), ip, 5);
      validarSenha(senha);
      const c = normalizarCodigo(codigo);
      const ok = u && c && u.codigo_recuperacao_hash && hashToken(`codigo:${c}`) === u.codigo_recuperacao_hash;
      if (!ok) throw new ErroApp(422, 'Usuário ou código de recuperação incorretos.');
      const senhaHash = hashSenha(senha);
      return await db.transacao(async () => {
        await trocarSenha(u.id, senhaHash);
        return { usuarioId: u.id, codigo: await gravarCodigo(u.id) };
      });
    },
    gerarCodigoRecuperacao: async (usuarioId) => await gravarCodigo(usuarioId),
    temCodigoRecuperacao: async (usuarioId) => !!(await db.get('SELECT codigo_recuperacao_hash AS c FROM usuarios WHERE id = ?', usuarioId))?.c,
    modoRecuperacao,
    sair: async (token) => token && await db.run('DELETE FROM sessoes WHERE token_hash = ?', hashToken(token)),
    async usuarioDaSessao(token, { antigo = false } = {}) {
      if (!token) return null;
      const h = hashToken(token);
      const s = await db.get('SELECT s.usuario_id, s.expira_em, s.lembrar, s.ultimo_uso_em, s.cookie_novo, u.email FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = ?', h);
      if (!s || s.expira_em <= agora() || (antigo && s.cookie_novo)) return null;
      if (!s.ultimo_uso_em || Date.now() - Date.parse(s.ultimo_uso_em) > REGISTRAR_USO_MS) await db.run('UPDATE sessoes SET ultimo_uso_em = ? WHERE token_hash = ?', agora(), h);
      // Uso diário mantém a sessão viva: quem entrou com "manter conectado" não precisa entrar de novo.
      let renovada = false;
      if (s.lembrar && new Date(s.expira_em).getTime() - Date.now() < DURACAO_MS - RENOVAR_APOS_MS) {
        await db.run('UPDATE sessoes SET expira_em = ? WHERE token_hash = ?', new Date(Date.now() + DURACAO_MS).toISOString(), h);
        renovada = true;
      }
      return { id: s.usuario_id, email: s.email, renovada, lembrar: !!s.lembrar };
    },
  };
}
