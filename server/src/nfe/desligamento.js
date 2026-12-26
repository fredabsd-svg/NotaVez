// Empresa, conta ou certificado removidos do app: a ACBr precisa parar de consultar a SEFAZ e de registrar a Ciência
// sozinha por aquele CNPJ (cada Ciência consome 1 crédito, e no app ninguém mais conseguiria desligar).
//
// - Só a automação é desligada. O cadastro da empresa e o certificado ficam na ACBr: outro app da mesma conta ACBr pode usá-los.
// - A remoção no app nunca espera pela ACBr: o CNPJ entra numa fila na mesma transação da remoção, o app tenta desligar
//   na hora e, se a ACBr não responder, a rodada automática tenta de novo, com espera cada vez maior (até uma vez por dia).
// - CNPJ ainda ativo na ACBr em outra empresa ou conta do app sai da fila sem nada ser desligado.
// - Empresa que passou para a busca direta na SEFAZ também entra aqui: as duas leituras ao mesmo tempo bloqueariam o CNPJ.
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
      FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id
      JOIN nfe_titulares t ON t.documento_indice = p.documento_indice AND t.usuario_id = p.usuario_id -- só quem é dono do CNPJ na ACBr mexe nele
      WHERE d.ativa = 1 AND d.fonte = 'acbr' AND ${onde}
    ON CONFLICT (documento_indice) DO UPDATE SET ambiente = EXCLUDED.ambiente, intervalo_horas = EXCLUDED.intervalo_horas, tentativas = 0, proxima_em = EXCLUDED.proxima_em`,
  agora(), agora(), id);
  if (desativar) await db.run('UPDATE nfe_distribuicao SET ativa = 0, atualizado_em = ? WHERE prestador_id = ? AND ativa = 1', agora(), prestadorId);
}

// `publicar(prestadorId, documento)`: deixa a ACBr igual à configuração da empresa no app.
export function criarDesligamentos({ db, acbr, configuracaoAcbr, publicar }) {
  const empresaAtiva = (indice) => db.get(`SELECT d.prestador_id AS id FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id
    JOIN nfe_titulares t ON t.documento_indice = p.documento_indice AND t.usuario_id = p.usuario_id WHERE d.ativa = 1 AND d.fonte = 'acbr' AND p.documento_indice = ? LIMIT 1`, indice);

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
      try {
        if (!await empresaAtiva(f.documento_indice)) {
          const documento = decifrar(f.documento_cifrado);
          await acbr.chamar('PUT', `/empresas/${documento}/distnfe`, { idempotente: false, timeoutMs: 8_000,
            corpo: configuracaoAcbr({ ativa: false, cienciaAutomatica: false, intervaloHoras: f.intervalo_horas, ambiente: f.ambiente }) });
          r.desligadas++;
          // O CNPJ foi ativado (ou voltou por um backup) enquanto a ACBr respondia: liga de novo, agora ou na próxima leitura.
          const voltou = await empresaAtiva(f.documento_indice);
          if (voltou) {
            await db.run('UPDATE nfe_distribuicao SET acbr_confirmada_em = NULL WHERE prestador_id = ?', voltou.id);
            await publicar(voltou.id, documento).catch(() => {});
          }
        }
      } catch (e) {
        // Empresa que não existe (mais) na ACBr: não há o que desligar.
        if (!(e instanceof ErroAcbr && e.motivo === 'nao_encontrado')) { r.falhas++; continue; }
      }
      // Só a própria tentativa: a linha renovada por uma ativação em andamento fica (ver `segurar`).
      await db.run('DELETE FROM acbr_desligamentos WHERE documento_indice = ? AND tentativas = ?', f.documento_indice, f.tentativas + 1);
    }
    return r;
  }

  const doPrestador = 'documento_indice = (SELECT documento_indice FROM prestadores WHERE id = ?)';
  // Antes de ligar a automação na ACBr, o CNPJ entra na fila com espera: se a resposta se perder (a ACBr pode ter ligado e o
  // app não soube), a rodada automática desliga depois. Ativação concluída: `cancelar`.
  // Devolve se ele já estava na fila: um desligamento pode estar a caminho da ACBr neste momento.
  async function segurar(prestadorId, { ambiente, intervaloHoras }) {
    const havia = !!await db.get(`SELECT 1 AS x FROM acbr_desligamentos WHERE ${doPrestador}`, prestadorId);
    await db.run(`INSERT INTO acbr_desligamentos (documento_indice, documento_cifrado, ambiente, intervalo_horas, proxima_em, criado_em)
      SELECT documento_indice, documento_cifrado, ?, ?::int, ?, ? FROM prestadores WHERE id = ?
      ON CONFLICT (documento_indice) DO UPDATE SET tentativas = 0, proxima_em = EXCLUDED.proxima_em`, ambiente, intervaloHoras, proximaTentativa(1), agora(), prestadorId);
    return havia;
  }
  const cancelar = (prestadorId) => db.run(`DELETE FROM acbr_desligamentos WHERE ${doPrestador}`, prestadorId);

  return { processar, segurar, cancelar };
}
