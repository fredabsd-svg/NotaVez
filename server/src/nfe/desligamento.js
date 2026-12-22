// Empresa, conta ou certificado removidos do app: a ACBr precisa parar de consultar a SEFAZ e de registrar a Ciência
// sozinha por aquele CNPJ (cada Ciência consome 1 crédito, e no app ninguém mais conseguiria desligar).
//
// - Só a automação é desligada. O cadastro da empresa e o certificado ficam na ACBr: outro app da mesma conta ACBr pode usá-los.
// - A remoção no app nunca espera pela ACBr: o CNPJ entra numa fila na mesma transação da remoção, o app tenta desligar
//   na hora e, se a ACBr não responder, a rodada automática tenta de novo, com espera cada vez maior (até uma vez por dia).
// - CNPJ ainda ativo em outra empresa ou conta do app sai da fila sem nada ser desligado.
import { agora } from '../db/banco.js';
import { decifrar } from '../security/cripto.js';
import { proximaTentativa } from '../util/espera.js';
import { acbrConfigurada, ErroAcbr } from './acbr.js';

// Chamar ANTES de remover, na mesma transação. `prestadorId`: uma empresa; `usuarioId`: todas da conta.
// `desativar`: a empresa continua no app (só o certificado saiu), então a busca dela fica desligada também aqui.
export async function agendarDesligamentoAcbr(db, { prestadorId = null, usuarioId = null, desativar = false }) {
  const [onde, id] = prestadorId ? ['p.id = ?', prestadorId] : ['p.usuario_id = ?', usuarioId];
  await db.run(`INSERT INTO acbr_desligamentos (documento_indice, documento_cifrado, ambiente, intervalo_horas, proxima_em, criado_em)
    SELECT DISTINCT ON (p.documento_indice) p.documento_indice, p.documento_cifrado, d.ambiente, d.intervalo_horas, ?, ?
      FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id WHERE d.ativa = 1 AND ${onde}
    ON CONFLICT (documento_indice) DO UPDATE SET ambiente = EXCLUDED.ambiente, intervalo_horas = EXCLUDED.intervalo_horas, tentativas = 0, proxima_em = EXCLUDED.proxima_em`,
  agora(), agora(), id);
  if (desativar) await db.run('UPDATE nfe_distribuicao SET ativa = 0, atualizado_em = ? WHERE prestador_id = ? AND ativa = 1', agora(), prestadorId);
}

export function criarDesligamentos({ db, acbr, configuracaoAcbr }) {
  // Desliga na ACBr o que está na fila, até o prazo. Devolve contagens.
  async function processar({ ateMs = Date.now() + 8_000 } = {}) {
    const r = { desligadas: 0, falhas: 0 };
    if (!acbrConfigurada()) return r;
    for (const f of await db.all('SELECT * FROM acbr_desligamentos WHERE proxima_em <= ? ORDER BY proxima_em LIMIT 100', agora())) {
      if (Date.now() > ateMs) break;
      // Conta a tentativa antes de chamar: vale também se a função for encerrada no meio, e duas rodadas não pegam a mesma.
      const minha = await db.run('UPDATE acbr_desligamentos SET tentativas = tentativas + 1, proxima_em = ? WHERE documento_indice = ? AND proxima_em = ?',
        proximaTentativa(f.tentativas + 1), f.documento_indice, f.proxima_em);
      if (!minha.changes) continue;
      const emUso = await db.get('SELECT 1 AS x FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id WHERE d.ativa = 1 AND p.documento_indice = ? LIMIT 1', f.documento_indice);
      try {
        if (!emUso) {
          await acbr.chamar('PUT', `/empresas/${decifrar(f.documento_cifrado)}/distnfe`, { idempotente: false, timeoutMs: 8_000,
            corpo: configuracaoAcbr({ ativa: false, cienciaAutomatica: false, intervaloHoras: f.intervalo_horas, ambiente: f.ambiente }) });
          r.desligadas++;
        }
      } catch (e) {
        // Empresa que não existe (mais) na ACBr: não há o que desligar.
        if (!(e instanceof ErroAcbr && e.motivo === 'nao_encontrado')) { r.falhas++; continue; }
      }
      await db.run('DELETE FROM acbr_desligamentos WHERE documento_indice = ?', f.documento_indice);
    }
    return r;
  }

  // O CNPJ está sendo ativado no app: segura a fila durante a ativação e, com ela concluída, tira o CNPJ de lá.
  const doPrestador = 'documento_indice = (SELECT documento_indice FROM prestadores WHERE id = ?)';
  const segurar = (prestadorId) => db.run(`UPDATE acbr_desligamentos SET proxima_em = ? WHERE ${doPrestador}`, proximaTentativa(1), prestadorId);
  const cancelar = (prestadorId) => db.run(`DELETE FROM acbr_desligamentos WHERE ${doPrestador}`, prestadorId);

  return { processar, segurar, cancelar };
}
