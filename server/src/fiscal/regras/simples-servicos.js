// Alíquota efetiva do Simples Nacional para serviços (LC 123/2006, Anexos III, IV e V, com a redação da LC 155/2016).
// [receita até, alíquota nominal %, parcela a deduzir R$, parte do ISS na alíquota efetiva %]. Na 6ª faixa o ISS sai do DAS.
const TABELAS = {
  III: [[180000, 6, 0, 33.5], [360000, 11.2, 9360, 32], [720000, 13.5, 17640, 32.5], [1800000, 16, 35640, 32.5], [3600000, 21, 125640, 33.5], [4800000, 33, 648000, 0]],
  IV: [[180000, 4.5, 0, 44.5], [360000, 9, 8100, 40], [720000, 10.2, 12420, 40], [1800000, 14, 39780, 40], [3600000, 22, 183780, 40], [4800000, 33, 828000, 0]],
  V: [[180000, 15.5, 0, 14], [360000, 18, 4500, 17], [720000, 19.5, 9900, 19], [1800000, 20.5, 17100, 21], [3600000, 23, 62100, 23.5], [4800000, 30.5, 540000, 0]],
};
export const FATOR_R_MINIMO = 28;
const doisDecimais = (v) => (Math.round((v + Number.EPSILON) * 100) / 100).toFixed(2);

// rbt12: receita bruta dos 12 meses anteriores. folha12 (opcional): folha com encargos e pró-labore, para o Fator R.
export function aliquotaSimples({ anexo, rbt12, folha12 = null }) {
  let usado = String(anexo || '').toUpperCase();
  if (!TABELAS[usado]) return { erro: 'Informe o anexo do serviço: III, IV ou V.' };
  const receita = Number(rbt12);
  if (!Number.isFinite(receita) || receita < 0) return { erro: 'Informe a receita bruta dos 12 meses anteriores (RBT12).' };
  if (receita > 4800000) return { erro: 'A receita passa de R$ 4,8 milhões em 12 meses: está acima do limite do Simples Nacional.' };
  const conta = [];
  let fatorR = null;
  if (folha12 !== null && folha12 !== undefined && folha12 !== '' && usado !== 'IV') {
    const folha = Number(folha12);
    if (!Number.isFinite(folha) || folha < 0) return { erro: 'A folha dos 12 meses não é um valor válido.' };
    // Início de atividade, sem receita nos 12 meses: com folha, o Fator R é de 28% ou mais; sem folha, 0,01 (Res. CGSN 140/2018, art. 26).
    const percentual = receita > 0 ? (folha / receita) * 100 : folha > 0 ? FATOR_R_MINIMO : 1;
    fatorR = doisDecimais(percentual);
    usado = percentual >= FATOR_R_MINIMO ? 'III' : 'V';
    conta.push(`Fator R = ${fatorR.replace('.', ',')}% → Anexo ${usado}`);
  }
  const i = TABELAS[usado].findIndex(([ate]) => receita <= ate);
  const [, nominal, deduzir, parteIss] = TABELAS[usado][i];
  const efetiva = receita > 0 ? ((receita * nominal) / 100 - deduzir) / receita * 100 : nominal;
  // O ISS dentro do DAS não passa de 5%: o excesso é redistribuído aos tributos federais.
  const iss = Math.min(5, (efetiva * parteIss) / 100);
  const br = (v) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  conta.push(`${i + 1}ª faixa do Anexo ${usado}: nominal ${br(nominal)}%, deduzir R$ ${br(deduzir)}`);
  conta.push(receita > 0 ? `(${br(receita)} × ${br(nominal)}% − ${br(deduzir)}) ÷ ${br(receita)} = ${br(efetiva)}%` : 'Sem receita nos 12 meses: vale a nominal da 1ª faixa');
  return { anexo: usado, faixa: i + 1, rbt12: doisDecimais(receita), aliquotaNominal: doisDecimais(nominal), parcelaDeduzir: doisDecimais(deduzir),
    aliquotaEfetiva: doisDecimais(efetiva), issNaAliquota: parteIss ? doisDecimais(iss) : null, fatorR, conta,
    avisos: [
      ...(parteIss ? [] : ['Na 6ª faixa (acima de R$ 3,6 milhões) o ISS é recolhido fora do DAS, pela regra do município.']),
      ...(usado === 'IV' ? ['No Anexo IV a contribuição previdenciária patronal fica fora do DAS.'] : []),
      ...(usado === 'V' && fatorR === null ? ['Se o Fator R for de 28% ou mais, a atividade vai para o Anexo III: informe a folha dos 12 meses para conferir.'] : []),
    ] };
}
