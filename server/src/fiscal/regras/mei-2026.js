// Pacote de regras: prestador MEI (opSimpNac = 2), competências até 28/02/2027 (ver vigencia.js).
// Tributação fixa: sem alíquota (E0600), sem retenção (E0583), sem tributos
// federais (E0676), sem pTotTribSN (E0710) → indTotTrib = 0; regEspTrib = 0 (E0174).
import { validarComum } from './comum.js';
import { inicioObrigatoriedade } from '../ibscbs.js';
import { FIM_REGRAS_2026, AVISO_SIMPLES_SEM_IBSCBS } from './vigencia.js';

// Limite de receita bruta do MEI por ano-calendário; no ano de abertura, o valor por mês de atividade (fração conta como mês).
// 2026: LC 123/2006, art. 18-A, §§ 1º e 2º (gov.br/memp, conferido em 11/11/2026). 2027: LC 238/2026, art. 2º (Planalto, conferido em
// 22/12/2026; Resolução CGSN nº 198/2026). 2028: nova redação do art. 18-A (LC 238/2026, arts. 1º e 10, I).
const LIMITES = {
  2026: { ano: '2026', valor: '81000.00', porMesNoAnoDeAbertura: '6750.00', base: 'LC 123/2006, art. 18-A, § 1º' },
  2027: { ano: '2027', valor: '110000.00', porMesNoAnoDeAbertura: '9166.67', base: 'LC 238/2026, art. 2º' },
  2028: { ano: '2028', valor: '140000.00', porMesNoAnoDeAbertura: '11666.67', base: 'LC 123/2006, art. 18-A, § 1º (LC 238/2026)' },
};
export const limiteReceitaMei = (ano) => LIMITES[ano] || null;

export { enderecoCompleto } from './comum.js';

export const pacote = {
  id: 'MEI-2026',
  descricao: 'MEI — regras do leiaute DPS v1.01 (sem grupos IBS/CBS)',
  aplica: ({ opSimpNac, competencia }) => opSimpNac === '2' && competencia >= '2023-09-01' && competencia <= FIM_REGRAS_2026,
  // O MEI dispensa convênio e parametrização municipal (E0016, E0037–E0039 "exceto MEI").
  precisaParametros: () => ({ convenioEmissor: false, convenioIncidencia: false }),

  regTrib: () => ({ opSimpNac: '2', regEspTrib: '0' }),
  tributacao: () => ({ tribISSQN: '1', tpRetISSQN: '1', totTrib: { indTotTrib: '0' } }),
  exigencias: () => ({ retencaoPermitida: false, aliquota: { modo: 'proibida', regra: 'E0600', motivo: 'MEI não informa alíquota: o ISS é pago no DAS.' } }),

  avisos: ({ nota }) => (nota.competencia >= inicioObrigatoriedade(nota.cTribNac, { simples: true }) ? [AVISO_SIMPLES_SEM_IBSCBS] : []),

  validar(ctx) {
    const e = validarComum(ctx);
    if (ctx.nota.issRetido) e.push({ campo: 'tributacao', mensagem: 'MEI não pode ter ISS retido pelo cliente.', regra: 'E0583' });
    return e;
  },
};
