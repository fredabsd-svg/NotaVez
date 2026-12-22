// Seleção do pacote de regras por regime e competência. Novos regimes
// (não optante) e novas vigências (IBS/CBS 2027) entram como novos pacotes,
// sem alterar telas nem o fluxo de emissão.
import { pacote as mei2026 } from './mei-2026.js';
import { pacote as meEpp2026 } from './me-epp-2026.js';
import { pacote as naoOptante2026 } from './nao-optante-2026.js';
import { FIM_REGRAS_2026 } from './vigencia.js';

export const pacotes = [mei2026, meEpp2026, naoOptante2026];

export function escolherPacote({ opSimpNac, competencia }) {
  const p = pacotes.find((x) => x.aplica({ opSimpNac, competencia }));
  if (p) return { pacote: p };
  if (competencia && competencia > FIM_REGRAS_2026) {
    return {
      motivo: opSimpNac === '1'
        ? 'A partir de 01/03/2027 começa a CBS e acabam o PIS e a COFINS. Esta versão do Nota Sem Stress ainda não foi atualizada para essas regras.'
        : 'A partir de 01/03/2027 mudam as regras das notas do Simples Nacional (IBS e CBS). Esta versão do Nota Sem Stress ainda não foi atualizada para elas.',
    };
  }
  if (opSimpNac === '2' && competencia && competencia < '2023-09-01') {
    return { motivo: 'Competências anteriores a 01/09/2023 não são suportadas para MEI.' };
  }
  return { motivo: 'Informe uma competência válida.' };
}
