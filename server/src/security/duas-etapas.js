// Verificação em duas etapas: depois da senha (ou do gov.br), o código de 6 números de um aplicativo autenticador
// (TOTP, RFC 6238: Google, Microsoft, Apple e outros) ou um código de reserva de 10 números, que vale uma vez.
// A sessão só nasce depois do código. O segredo fica cifrado; códigos de reserva e entradas pela metade, só como hash.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { agora } from '../db/banco.js';
import { cifrar, decifrarBuffer, hashToken, tokenAleatorio } from './cripto.js';
import { ErroApp } from '../util/erros.js';

const PASSO_MS = 30_000;
const DIA_MS = 86400_000;
const LIGAR_MS = 30 * 60_000;  // do QR na tela até o primeiro código
export const ETAPA_MS = 10 * 60_000; // da senha certa até o código
const CODIGOS_RESERVA = 10;
const EMISSOR = 'Nota Sem Stress';
const ERRADO = 'Código incorreto ou já usado. Espere o próximo número do aplicativo e tente de novo. Se continuar, confira se a data e a hora do celular estão no automático.';
const EXPIRADA = () => new ErroApp(409, 'O tempo para digitar o código acabou. Entre de novo.', { codigo: 'ETAPA_EXPIRADA' });

const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(bytes) {
  let bits = ''; let saida = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) saida += ALFABETO[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return saida;
}
export function codigoDoPasso(segredo, passo) {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(passo));
  const mac = createHmac('sha1', segredo).update(contador).digest();
  const n = mac.readUInt32BE(mac[19] & 0x0f) & 0x7fffffff;
  return String(n % 1_000_000).padStart(6, '0');
}
// O relógio do celular pode estar um passo (30 s) adiantado ou atrasado. `depoisDe`: último passo já usado.
export function passoDoCodigo(segredo, codigo, { em = Date.now(), depoisDe = 0 } = {}) {
  const atual = Math.floor(em / PASSO_MS);
  let achado = null;
  for (const passo of [atual - 1, atual, atual + 1]) {
    if (timingSafeEqual(Buffer.from(codigoDoPasso(segredo, passo)), Buffer.from(codigo)) && passo > depoisDe) achado ??= passo;
  }
  return achado;
}
// Desenho do QR (um retângulo por sequência de quadrados pretos): a tela monta o SVG, sem HTML pronto.
function qr(texto) {
  const { size, data } = QRCode.create(texto, { errorCorrectionLevel: 'M' }).modules;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!data[y * size + x]) continue;
      let n = 1;
      while (x + n < size && data[y * size + x + n]) n++;
      d += `M${x} ${y}h${n}v1h-${n}z`;
      x += n - 1;
    }
  }
  return { lado: size, desenho: d };
}
const hashReserva = (usuarioId, codigo) => hashToken(`reserva:${usuarioId}:${codigo}`);
const hashEtapa = (token) => hashToken(`etapa:${token}`);
const soDigitos = (codigo) => (typeof codigo === 'string' && codigo.length <= 40 ? codigo.replace(/\D/g, '') : '');

export function criarDuasEtapas(db, { reservarTentativas, devolverTentativas }) {
  const ler = (usuarioId) => db.get('SELECT segredo_cifrado, criado_em, ativado_em, ultimo_passo, ultima_falha_em FROM segundo_fator WHERE usuario_id = ?', usuarioId);

  async function gravarCodigos(usuarioId) {
    await db.run('DELETE FROM codigos_reserva WHERE usuario_id = ?', usuarioId);
    const codigos = new Set();
    while (codigos.size < CODIGOS_RESERVA) codigos.add(String(randomInt(10 ** 10)).padStart(10, '0'));
    for (const c of codigos) await db.run('INSERT INTO codigos_reserva (codigo_hash, usuario_id) VALUES (?,?)', hashReserva(usuarioId, c), usuarioId);
    return [...codigos].map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
  }

  return {
    ativa: async (usuarioId) => !!(await ler(usuarioId))?.ativado_em,
    async estado(usuarioId) {
      const l = await ler(usuarioId);
      if (!l?.ativado_em) return { ativa: false };
      const { n } = await db.get('SELECT count(*) AS n FROM codigos_reserva WHERE usuario_id = ?', usuarioId);
      // Só chega ao código quem acertou a senha: um erro que não foi da pessoa diz que a senha vazou.
      return { ativa: true, desde: l.ativado_em, codigosRestantes: n, ultimaFalhaEm: l.ultima_falha_em };
    },

    // ---------- ligar ----------
    async iniciar(usuarioId, rotulo) {
      const segredo = randomBytes(20);
      const { changes } = await db.run(`INSERT INTO segundo_fator (usuario_id, segredo_cifrado, criado_em) VALUES (?,?,?)
        ON CONFLICT (usuario_id) DO UPDATE SET segredo_cifrado = excluded.segredo_cifrado, criado_em = excluded.criado_em, ultimo_passo = 0
        WHERE segundo_fator.ativado_em IS NULL`, usuarioId, cifrar(segredo), agora());
      if (!changes) throw new ErroApp(409, 'A verificação em duas etapas já está ligada nesta conta. Atualize a tela.');
      const chave = base32(segredo);
      const endereco = `otpauth://totp/${encodeURIComponent(EMISSOR)}:${encodeURIComponent(rotulo || 'conta')}?secret=${chave}&issuer=${encodeURIComponent(EMISSOR)}&algorithm=SHA1&digits=6&period=30`;
      return { chave, endereco, qr: qr(endereco) };
    },
    // Só liga com um código certo: prova que o aplicativo da pessoa leu a chave. As outras sessões caem, porque
    // entraram só com a senha.
    async ativar(usuarioId, codigo, tokenAtual) {
      const l = await ler(usuarioId);
      if (l?.ativado_em) throw new ErroApp(409, 'A verificação em duas etapas já está ligada nesta conta. Atualize a tela.');
      if (!l || Date.now() - Date.parse(l.criado_em) > LIGAR_MS) throw new ErroApp(409, 'O tempo para ler o QR acabou. Comece de novo.', { codigo: 'ETAPA_EXPIRADA' });
      const digitos = soDigitos(codigo);
      if (digitos.length !== 6) throw new ErroApp(422, 'Digite os 6 números que aparecem no aplicativo.');
      const reservas = await reservarTentativas([['etapa2-ligar', `conta:${usuarioId}`, false, 15]]);
      const passo = passoDoCodigo(decifrarBuffer(l.segredo_cifrado), digitos);
      if (passo === null) throw new ErroApp(422, ERRADO);
      await devolverTentativas(reservas);
      return await db.transacao(async () => {
        const { changes } = await db.run('UPDATE segundo_fator SET ativado_em = ?, ultimo_passo = ?, ultima_falha_em = NULL WHERE usuario_id = ? AND ativado_em IS NULL AND segredo_cifrado = ?', agora(), passo, usuarioId, l.segredo_cifrado);
        if (changes !== 1) throw new ErroApp(409, 'A verificação mudou em outra aba. Atualize a tela.');
        await db.run('DELETE FROM sessoes WHERE usuario_id = ? AND token_hash <> ?', usuarioId, hashToken(tokenAtual));
        await db.run('DELETE FROM aparelhos_confiaveis WHERE usuario_id = ?', usuarioId);
        return await gravarCodigos(usuarioId);
      });
    },
    async desligar(usuarioId) {
      await db.transacao(async () => {
        for (const t of ['segundo_fator', 'codigos_reserva', 'entradas_pendentes']) await db.run(`DELETE FROM ${t} WHERE usuario_id = ?`, usuarioId);
      });
    },
    novosCodigos: (usuarioId) => db.transacao(() => gravarCodigos(usuarioId)),

    // ---------- conferir ----------
    // Cada código vale uma vez (o passo usado e o código de reserva são gastos num comando só, atômico). Com três
    // passos aceitos, 20 erros por dia deixam a chance de acertar no chute abaixo de 1 em 10 mil por dia.
    // `identidade`: um aparelho conhecido tem contador próprio, e erros de terceiros não trancam o titular nele.
    async conferir(usuarioId, codigo, { identidade = `conta:${usuarioId}` } = {}) {
      const digitos = soDigitos(codigo);
      const reserva = digitos.length === 10;
      if (!reserva && digitos.length !== 6) throw new ErroApp(422, 'Digite os 6 números do aplicativo autenticador ou um código de reserva, de 10 números.');
      const l = await ler(usuarioId);
      if (!l?.ativado_em) throw EXPIRADA();
      const tentativas = await reservarTentativas(reserva ? [['etapa2-reserva', identidade, false, 15]]
        : [['etapa2', identidade, false, 10], ['etapa2-dia', identidade, false, 20, { janelaMs: DIA_MS, mensagem: 'Muitos códigos errados. Use um código de reserva, ou tente de novo amanhã.' }]]);
      let ok;
      if (reserva) ok = (await db.run('DELETE FROM codigos_reserva WHERE usuario_id = ? AND codigo_hash = ?', usuarioId, hashReserva(usuarioId, digitos))).changes === 1;
      else {
        const passo = passoDoCodigo(decifrarBuffer(l.segredo_cifrado), digitos, { depoisDe: l.ultimo_passo });
        ok = passo !== null && (await db.run('UPDATE segundo_fator SET ultimo_passo = ? WHERE usuario_id = ? AND ultimo_passo < ?', passo, usuarioId, passo)).changes === 1;
      }
      if (!ok) {
        await db.run('UPDATE segundo_fator SET ultima_falha_em = ? WHERE usuario_id = ?', agora(), usuarioId);
        throw new ErroApp(422, reserva ? 'Código de reserva incorreto ou já usado.' : ERRADO, { codigo: 'CODIGO_ERRADO' });
      }
      await devolverTentativas(tentativas);
      return reserva ? 'reserva' : 'autenticador';
    },

    // ---------- entrada pela metade (senha certa, falta o código) ----------
    async abrirEtapa(usuarioId, lembrar) {
      const token = tokenAleatorio();
      await db.run('DELETE FROM entradas_pendentes WHERE expira_em <= ?', agora());
      await db.run('INSERT INTO entradas_pendentes (token_hash, usuario_id, lembrar, expira_em) VALUES (?,?,?,?)', hashEtapa(token), usuarioId, lembrar ? 1 : 0, new Date(Date.now() + ETAPA_MS).toISOString());
      return token;
    },
    async lerEtapa(token) {
      const e = typeof token === 'string' && token.length === 43 ? await db.get('SELECT usuario_id, lembrar FROM entradas_pendentes WHERE token_hash = ? AND expira_em > ?', hashEtapa(token), agora()) : null;
      if (!e) throw EXPIRADA();
      return { usuarioId: e.usuario_id, lembrar: !!e.lembrar };
    },
    // Uso único, e só se ela ainda existir: trocar a senha apaga as entradas pela metade.
    async fecharEtapa(token) {
      if ((await db.run('DELETE FROM entradas_pendentes WHERE token_hash = ?', hashEtapa(token))).changes !== 1) throw EXPIRADA();
    },
    // Nova senha: entradas pela metade e um QR ainda não confirmado (talvez de um invasor) deixam de valer.
    // A verificação ligada continua: recuperar a senha não pode ser o atalho para escapar dela.
    async aoTrocarSenha(usuarioId) {
      await db.run('DELETE FROM entradas_pendentes WHERE usuario_id = ?', usuarioId);
      await db.run('DELETE FROM segundo_fator WHERE usuario_id = ? AND ativado_em IS NULL', usuarioId);
    },
  };
}
