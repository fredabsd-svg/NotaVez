// Até quando valem as regras de 2026 (as dos pacotes desta pasta).
//
// A CBS, as novas alíquotas do IBS e o Imposto Seletivo passaram de 01/01/2027 para 01/03/2027: acordo homologado pelo
// STF em 21/12/2026 (ADIs 8.053 e 8.071, min. Dias Toffoli), com efeito imediato e ainda a ser julgado pelo plenário.
// PIS e COFINS seguem como em 31/12/2026 até 28/02/2027. Se a decisão cair, esta data volta para 2026-12-31.
export const FIM_REGRAS_2026 = '2027-02-28';

// O acordo não mudou as datas dos campos de IBS/CBS na nota (Ato Conjunto RFB/CGIBS nº 4/2026, alterado pelo nº 7/2026):
// para o Simples e o MEI, 01/01/2027 na maior parte dos serviços. O app ainda não os envia para eles: a parte do Simples
// da NT 009 (release 4) está "em desenvolvimento" no cronograma oficial (gov.br/nfse, 18/12/2026). A nota sai sem o grupo,
// e a revisão avisa. Se a Receita recusar, nenhuma nota é gerada.
export const AVISO_SIMPLES_SEM_IBSCBS = 'Esta nota vai sem os campos de IBS e CBS. O calendário oficial os prevê para o Simples e o MEI nesta competência, '
  + 'mas o app ainda não os envia para esses regimes. Se a Receita recusar por isso, nada é emitido e o motivo aparece aqui.';
