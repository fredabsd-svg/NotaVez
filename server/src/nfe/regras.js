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
// `manifestacoesRegistradas` vem da mais recente para a mais antiga (ver `ordenarManifestacoes`): a manifestação
// conclusiva pode ser retificada (por exemplo, no portal da NF-e), e vale a última.
const SITUACAO_CONCLUSIVA = { 210200: 'confirmada', 210220: 'desconhecida', 210240: 'nao_realizada' };
export function situacaoNota(eventosEmitente, manifestacoesRegistradas) {
  if (eventosEmitente.some((e) => e === '110111' || e === '110112')) return 'cancelada';
  const conclusiva = manifestacoesRegistradas.find((c) => Object.hasOwn(SITUACAO_CONCLUSIVA, c));
  if (conclusiva) return SITUACAO_CONCLUSIVA[conclusiva];
  if (manifestacoesRegistradas.includes('210210')) return 'ciencia';
  return 'sem_manifestacao';
}

// Recebe itens "código|data ISO" e devolve os códigos sem repetir, da manifestação mais recente para a mais antiga.
// Sem data, nunca passa na frente de quem tem data; entre duas sem data, vale a ordem de CODIGOS_MANIFESTACAO
// (Confirmação primeiro), e a Ciência fica por último.
export function ordenarManifestacoes(itens) {
  const datas = new Map();
  for (const item of itens) {
    const [codigo, data = ''] = String(item).split('|');
    if (!datas.has(codigo) || data > datas.get(codigo)) datas.set(codigo, data);
  }
  const peso = (c) => (TIPOS_MANIFESTACAO[c]?.conclusiva ? CODIGOS_MANIFESTACAO.indexOf(c) : 99);
  return [...datas.keys()].sort((a, b) => datas.get(b).localeCompare(datas.get(a)) || peso(a) - peso(b));
}

const DIA_MS = 86_400_000;
function dataValida(autorizacao) {
  if (!autorizacao) return null;
  const d = autorizacao instanceof Date ? autorizacao : new Date(autorizacao);
  return Number.isNaN(d.getTime()) ? null : d;
}
// Dia do calendário em Brasília (número de dias desde 1970): é o calendário que a pessoa vê nas datas-limite.
const diaBrasilia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const numeroDoDia = (d) => Date.parse(diaBrasilia.format(d)) / DIA_MS;
const diasRestantes = (prazo) => (autorizacao, agora = new Date()) => {
  const limite = dataLimite(autorizacao, prazo);
  if (!limite) return null;
  const dias = numeroDoDia(limite) - numeroDoDia(agora);
  // Passado o instante-limite, já venceu, mesmo que o calendário ainda marque o último dia.
  return agora > limite ? Math.min(dias, -1) : dias;
};
// Dias de calendário que faltam até a data-limite (0 = vence hoje; negativo = vencido); null sem data.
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
