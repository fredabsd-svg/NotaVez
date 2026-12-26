// Até quando valem as regras de 2026 (as dos pacotes desta pasta).
//
// A CBS, as novas alíquotas do IBS e o Imposto Seletivo passaram de 01/01/2027 para 01/03/2027: acordo homologado pelo
// STF em 21/12/2026 (ADIs 8.053 e 8.071, min. Dias Toffoli), com efeito imediato e ainda a ser julgado pelo plenário.
// PIS e COFINS seguem como em 31/12/2026 até 28/02/2027 (comunicado conjunto RFB/CGIBS de 24/12/2026; desde 01/01/2027 o
// destaque de IBS e CBS usa as alíquotas reais, 0,1% e 10,4%, como teste e sem cobrança). Se a decisão cair, esta data volta para 2026-12-31.
export const FIM_REGRAS_2026 = '2027-02-28';

// Campos de IBS/CBS na nota (Ato Conjunto RFB/CGIBS nº 4/2026, com os nº 7 e nº 27/2026): para o Simples e o MEI não
// optantes pelo regime regular, só a partir de 01/03/2027 (ver inicioObrigatoriedade em ../ibscbs.js). Por isso as
// notas deles saem sem o grupo, sem aviso, até FIM_REGRAS_2026. Os pacotes de 2027 precisam incluí-lo.

// A partir de quantos dias antes do fim das regras o Início avisa que o app vai precisar de atualização.
const ANTECEDENCIA_DIAS = 60;

/** Aviso de que competências depois de FIM_REGRAS_2026 dependem de atualização do app; null enquanto está longe. */
export function avisoFimDasRegras(hoje) {
  const dia = 86_400_000;
  const desde = Date.parse(`${FIM_REGRAS_2026}T00:00:00Z`) + dia; // primeira competência que o app recusa
  const agora = Date.parse(`${hoje}T00:00:00Z`);
  if (!(agora >= desde - ANTECEDENCIA_DIAS * dia)) return null;
  return { ate: FIM_REGRAS_2026, desde: new Date(desde).toISOString().slice(0, 10), jaBloqueia: agora >= desde };
}
