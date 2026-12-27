// Fila da cópia para o OneDrive: a cópia anda sozinha, do começo ao fim, sem ninguém tocar em botão.
//
//   pedir(conta) → mensagem {conta} → receber(): copia por até 4 minutos → sobrou nota e houve progresso? pedir de novo.
//
// - Quem pede: conectar ou reativar o OneDrive, nota emitida, cancelada ou trazida da Receita, e a rede de segurança (a cada
//   30 minutos, `verificar`), que só publica se houver o que copiar.
// - Sem progresso, para: nada de laço infinito. A rede de segurança tenta de novo depois.
// - No máximo uma mensagem esperando por conta (`na_fila_ate`), e uma cópia por vez (`exportando_ate`). A mesma mensagem
//   entregue duas vezes não duplica nada: o que já foi copiado está registrado, e cada arquivo substitui o mesmo arquivo.
// - A mensagem leva só o id da conta: nunca CNPJ, token ou XML.
// - Na Vercel, a fila é o Vercel Queues (api/onedrive-fila.mjs recebe). Num servidor contínuo, o mesmo laço roda no processo.
import { setTimeout as dormir } from 'node:timers/promises';
import { agora } from '../db/banco.js';

export const TOPICO = 'onedrive-copia';
const NA_FILA_MS = 20 * 60_000; // mensagem publicada e ainda não recebida: depois disto, outra pode ser publicada
const ATRASO_MAXIMO_S = 900;    // espera maior que esta fica com a rede de segurança
const ENTREGAS = 8;             // igual ao maxDeliveries do vercel.json
const PUBLICAR_MS = 10_000;     // a fila que não responde não segura quem pediu

export class CopiaEmAndamento extends Error { constructor() { super('Já há uma cópia desta conta em andamento.'); } }
// Quanto esperar até entregar de novo a mensagem que falhou.
export const esperaDaEntrega = (erro, entregas) => (erro instanceof CopiaEmAndamento ? 60 : Math.min(300, 30 * 2 ** (Math.max(1, entregas) - 1)));

// Vercel Queues: autentica sozinho pelo OIDC do deployment.
export async function publicarNaVercel(mensagem, { atrasoS = 0 } = {}) {
  const { send } = await import('@vercel/queue');
  await send(TOPICO, mensagem, { retentionSeconds: 6 * 3600, ...(atrasoS ? { delaySeconds: atrasoS } : {}) });
}

async function comPrazo(promessa, ms) {
  let relogio;
  try { return await Promise.race([promessa, new Promise((_, nao) => { relogio = setTimeout(() => nao(new Error('a fila não respondeu')), ms); })]); } finally { clearTimeout(relogio); }
}

export function criarFilaOneDrive({ db, onedrive, publicar = null, concluida = async () => {}, tempoMs = 240_000 }) {
  // ---------- sem a Vercel: o mesmo laço, neste processo (uma mensagem por vez em cada conta) ----------
  const rodando = new Map();
  const fim = new AbortController();
  const esperar = (s) => (s ? dormir(s * 1000, undefined, { signal: fim.signal, ref: false }).catch(() => {}) : null);
  async function entregarAqui(mensagem, atrasoS) {
    await esperar(atrasoS);
    for (let n = 1; n <= ENTREGAS && !fim.signal.aborted; n++) {
      try { await receber(mensagem); return; } catch (e) {
        if (!(e instanceof CopiaEmAndamento)) console.error(`[onedrive] a cópia parou: ${e.message}`);
        await esperar(esperaDaEntrega(e, n));
      }
    }
  }
  async function publicarAqui(mensagem, { atrasoS = 0 } = {}) {
    if (fim.signal.aborted) return;
    const minha = (rodando.get(mensagem.conta) ?? Promise.resolve()).then(() => entregarAqui(mensagem, atrasoS)).finally(() => { if (rodando.get(mensagem.conta) === minha) rodando.delete(mensagem.conta); });
    rodando.set(mensagem.conta, minha);
  }
  const enviar = publicar ?? publicarAqui;

  // Publica, se a conta está ligada, sem mensagem já esperando e sem pausa pedida (429, sem espaço, reconectar).
  async function pedir(usuarioId, { atrasoS = 0 } = {}) {
    if (!onedrive.disponivel()) return false;
    const inicio = Date.now() + atrasoS * 1000;
    const ate = new Date(inicio + NA_FILA_MS).toISOString();
    const vez = await db.run(`UPDATE onedrive_config SET na_fila_ate = ? WHERE usuario_id = ? AND ativo = 1 AND (na_fila_ate IS NULL OR na_fila_ate <= ?)
      AND (esperar_ate IS NULL OR esperar_ate <= ?)`, ate, usuarioId, agora(), new Date(inicio).toISOString());
    if (!vez.changes) return false;
    try { await comPrazo(enviar({ conta: usuarioId }, { atrasoS }), PUBLICAR_MS); return true; } catch (e) {
      await db.run('UPDATE onedrive_config SET na_fila_ate = NULL WHERE usuario_id = ? AND na_fila_ate = ?', usuarioId, ate);
      console.error(`[onedrive] não publiquei na fila: ${e?.name || 'erro'} ${e?.message || ''}`);
      return false;
    }
  }
  // Nota nova, cancelada ou corrigida de uma empresa.
  async function pedirDaEmpresa(prestadorId) {
    if (!onedrive.disponivel()) return false;
    const dono = await db.get('SELECT p.usuario_id FROM prestadores p JOIN onedrive_config c ON c.usuario_id = p.usuario_id AND c.ativo = 1 WHERE p.id = ?', prestadorId);
    return dono ? pedir(dono.usuario_id) : false;
  }

  // Uma mensagem: copia até o prazo e decide se continua. Lançar erro = a fila entrega de novo depois.
  async function receber(mensagem) {
    const conta = typeof mensagem?.conta === 'string' ? mensagem.conta : null;
    if (!conta) return { situacao: 'ignorada' };
    // Daqui em diante, um pedido novo entra na fila: esta rodada pode já ter passado pela empresa da nota nova.
    const { changes } = await db.run('UPDATE onedrive_config SET na_fila_ate = NULL WHERE usuario_id = ?', conta);
    if (!changes) return { situacao: 'desconectada' };
    const inicio = Date.now();
    const cpu = process.cpuUsage();
    const r = await onedrive.exportarConta(conta, { ateMs: inicio + tempoMs, parar: () => fim.signal.aborted });
    if (r.emAndamento) throw new CopiaEmAndamento();
    if (r.desligado) return { situacao: 'desligada' };
    // Continua na hora se sobrou e andou. Parou no meio (o OneDrive pediu calma), mas andou: continua depois da espera pedida.
    let continua = false;
    if (r.restantes && r.registrados > 0 && !fim.signal.aborted) {
      if (!r.parou) continua = await pedir(conta);
      else if (r.esperarS && r.esperarS <= ATRASO_MAXIMO_S) continua = await pedir(conta, { atrasoS: r.esperarS });
    }
    if (!r.parou) await concluida();
    const gasto = process.cpuUsage(cpu);
    // Só contagens no log (nada de conta, CNPJ ou nome). A CPU serve para acompanhar a cota do plano.
    console.log(`[onedrive] ${JSON.stringify({ ...r, continua, segundos: Math.round((Date.now() - inicio) / 1000), cpuSegundos: Number(((gasto.user + gasto.system) / 1e6).toFixed(1)) })}`);
    return { situacao: continua ? 'continua' : r.restantes || r.parou ? 'parou' : 'em_dia', ...r };
  }

  // Rede de segurança: publica para as contas que têm o que copiar e não têm mensagem nem cópia em andamento.
  async function verificar() {
    if (!onedrive.disponivel()) return { configurado: false, contas: 0, publicadas: 0 };
    const contas = await onedrive.contasComPendencia();
    let publicadas = 0;
    for (const c of contas) if (await pedir(c)) publicadas++;
    // "Terminou bem" (em /api/saude) só com tudo em dia: publicar não é copiar, e conta parada por erro não é sucesso.
    if (!contas.length && !await onedrive.haEmAberto()) await concluida();
    return { contas: contas.length, publicadas };
  }

  return { pedir, pedirDaEmpresa, receber, verificar,
    // Só no laço deste processo: espera terminar o que está rodando (testes e encerramento).
    ociosa: async () => { while (rodando.size) await Promise.allSettled(rodando.values()); },
    parar: async () => { fim.abort(); await comPrazo(Promise.allSettled(rodando.values()), 20_000).catch(() => {}); } };
}
