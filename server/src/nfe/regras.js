// Regras da distribuição de NF-e e da manifestação do destinatário (prazos, situação da nota, ações possíveis).
// A API devolve os resultados já calculados (dias restantes, faixa do prazo, ações possíveis) para as telas.

export const TIPOS_MANIFESTACAO = {
  210210: { codigo: '210210', nome: 'Ciência da Operação', curto: 'Ciência', conclusiva: false, justificativa: 'nao',
    efeito: 'Declara que a empresa sabe da existência da nota, sem ainda confirmá-la. Libera o XML completo e o DANFE. Não encerra a pendência.' },
  210200: { codigo: '210200', nome: 'Confirmação da Operação', curto: 'Confirmar', conclusiva: true, justificativa: 'nao',
    efeito: 'Confirma que a operação ocorreu exatamente como descrita na nota. Depois disso o emitente não pode mais cancelá-la.' },
  210220: { codigo: '210220', nome: 'Desconhecimento da Operação', curto: 'Desconhecer', conclusiva: true, justificativa: 'opcional',
    efeito: 'Declara que a empresa não pediu esta operação (por exemplo, uso indevido do CNPJ: nota fria).' },
  210240: { codigo: '210240', nome: 'Operação não Realizada', curto: 'Não realizada', conclusiva: true, justificativa: 'obrigatoria',
    efeito: 'Reconhece a participação na operação, mas declara que ela não ocorreu como descrita (ex.: mercadoria devolvida, pedido cancelado).' },
};
export const CODIGOS_MANIFESTACAO = Object.keys(TIPOS_MANIFESTACAO);
export const ehCodigoManifestacao = (v) => Object.hasOwn(TIPOS_MANIFESTACAO, String(v));

// Limites do campo xJust do leiaute da SEFAZ.
export const JUSTIFICATIVA_MIN = 15;
export const JUSTIFICATIVA_MAX = 255;

// Prazos da manifestação do destinatário, contados da autorização da NF-e (Ajuste SINIEF 14/2026, que alterou o
// Ajuste SINIEF 07/05; NT 2020.001 v1.60), em vigor desde 01/06/2026:
// - manifestação conclusiva (210200, 210220, 210240): até 90 dias (antes eram 180);
// - Ciência da Operação (210210): até 10 dias. A Ciência não encerra a pendência.
// Sem manifestação conclusiva em 90 dias, a operação é considerada confirmada (mesmos efeitos da Confirmação).
export const PRAZO_MANIFESTACAO_DIAS = 90;
export const PRAZO_CIENCIA_DIAS = 10;
export const NORMA_PRAZO_MANIFESTACAO = 'Ajuste SINIEF 14/2026';
// Faixas de cor do prazo na lista: amarelo a partir de 15 dias, vermelho a partir de 5, e vencido.
export const FAIXA_ATENCAO_DIAS = 15;
export const FAIXA_URGENTE_DIAS = 5;

export const INTERVALOS_HORAS = [1, 2, 3, 4, 6, 8, 12, 24];

// Eventos do emitente que interessam ao destinatário.
export const EVENTOS_CONHECIDOS = {
  110110: 'Carta de Correção', 110111: 'Cancelamento pelo emitente', 110112: 'Cancelamento por substituição', 110140: 'EPEC',
  210200: 'Confirmação da Operação', 210210: 'Ciência da Operação', 210220: 'Desconhecimento da Operação', 210240: 'Operação não Realizada',
  610110: 'Prestação de serviço em desacordo', 610130: 'Comprovante de entrega', 610131: 'Cancelamento do comprovante de entrega',
};
export const nomeEvento = (codigo) => (codigo ? EVENTOS_CONHECIDOS[codigo] ?? `Evento ${codigo}` : 'Evento');

// Situação da manifestação (o que falta fazer) e situação da nota (autorizada ou cancelada) são mostradas separadas.
export const ROTULO_SITUACAO = {
  cancelada: 'Cancelada pelo emitente', confirmada: 'Confirmada', desconhecida: 'Desconhecida', nao_realizada: 'Operação não realizada',
  ciencia: 'Ciência (falta a conclusiva)', sem_manifestacao: 'Sem manifestação', terceiro: 'De terceiros (a empresa não é a destinatária)',
};
export const SITUACOES_PENDENTES = ['sem_manifestacao', 'ciencia'];

// Situação a partir dos eventos do emitente e das manifestações registradas (no app ou fora dele).
export function situacaoNota(eventosEmitente, manifestacoesRegistradas) {
  if (eventosEmitente.some((e) => e === '110111' || e === '110112')) return 'cancelada';
  if (manifestacoesRegistradas.includes('210200')) return 'confirmada';
  if (manifestacoesRegistradas.includes('210220')) return 'desconhecida';
  if (manifestacoesRegistradas.includes('210240')) return 'nao_realizada';
  if (manifestacoesRegistradas.includes('210210')) return 'ciencia';
  return 'sem_manifestacao';
}

const DIA_MS = 86_400_000;
function dataValida(autorizacao) {
  if (!autorizacao) return null;
  const d = autorizacao instanceof Date ? autorizacao : new Date(autorizacao);
  return Number.isNaN(d.getTime()) ? null : d;
}
const diasRestantes = (prazo) => (autorizacao, agora = new Date()) => {
  const d = dataValida(autorizacao);
  return d ? prazo - Math.floor((agora.getTime() - d.getTime()) / DIA_MS) : null;
};
// Dias que faltam (negativo = vencido); null sem data.
export const diasRestantesPrazo = diasRestantes(PRAZO_MANIFESTACAO_DIAS);
export const diasRestantesCiencia = diasRestantes(PRAZO_CIENCIA_DIAS);
export function dataLimite(autorizacao, prazoDias) {
  const d = dataValida(autorizacao);
  return d ? new Date(d.getTime() + prazoDias * DIA_MS) : null;
}
// Faixa de cor do prazo: 'vencido' | 'urgente' (até 5 dias) | 'atencao' (até 15) | 'normal'.
export function faixaPrazo(dias) {
  if (dias === null || dias === undefined) return null;
  if (dias < 0) return 'vencido';
  if (dias <= FAIXA_URGENTE_DIAS) return 'urgente';
  if (dias <= FAIXA_ATENCAO_DIAS) return 'atencao';
  return 'normal';
}

// Manifestações ainda possíveis para a nota.
export function manifestacoesPossiveis(situacao, emAndamento) {
  if (!SITUACOES_PENDENTES.includes(situacao)) return [];
  const conclusivas = ['210200', '210220', '210240'];
  if (emAndamento.some((c) => conclusivas.includes(c))) return [];
  const ciencia = situacao === 'sem_manifestacao' && !emAndamento.includes('210210') ? ['210210'] : [];
  return [...ciencia, ...conclusivas];
}

// Chave de acesso de 44 posições com dígito verificador (módulo 11). Aceita o CNPJ alfanumérico (letras valem o
// código ASCII menos 48, como no cálculo oficial).
export function chaveValida(chave) {
  const c = String(chave || '').replace(/\s/g, '').toUpperCase();
  if (!/^[0-9A-Z]{43}\d$/.test(c)) return false;
  let soma = 0;
  let peso = 2;
  for (let i = 42; i >= 0; i--) { soma += (c.charCodeAt(i) - 48) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const resto = soma % 11;
  const dv = resto < 2 ? 0 : 11 - resto;
  return dv === Number(c[43]);
}
