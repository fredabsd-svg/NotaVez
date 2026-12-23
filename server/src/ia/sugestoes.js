// O que faz sentido pedir AGORA, para a empresa aberta: a conversa vazia começa pelo que está pendente, e não por
// exemplos genéricos. `enviar`: o pedido está completo e vai direto; senão, preenche a caixa para a pessoa terminar.
import { hojeBrasilia } from '../fiscal/dps.js';

const MAX = 4;
const reais = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const cliente = (n) => n?.rascunho?.tomador?.nome || null;

export async function sugestoesDaEmpresa(repo, usuarioId, empresa) {
  const contas = (await repo.cadastrosDoUsuario(usuarioId)).length;
  const panorama = { icone: 'empresa', titulo: 'Ver as pendências de todas as empresas', detalhe: `${contas} empresas na conta`, mensagem: 'Quais empresas da conta têm notas pendentes ou rejeitadas, certificado vencido ou perto de vencer, ou consulta recusada pela Receita?', enviar: true };
  if (!empresa) return contas > 1 ? [panorama] : [];
  const [por, ultima] = await Promise.all([repo.contarNotasPorSituacao(empresa.id), repo.ultimaEmitida(empresa.id)]);
  const lista = [];
  const pendentes = Number(por.pendente || 0) + Number(por.enviando || 0);
  const rejeitadas = Number(por.rejeitada || 0);
  if (pendentes) lista.push({ icone: 'atualizar', titulo: pendentes === 1 ? 'Conferir a nota que aguarda a Receita' : `Conferir as ${pendentes} notas que aguardam a Receita`, detalhe: 'Sem reenviar nada', mensagem: 'Verifique na Receita a situação das notas pendentes desta empresa e me diga o resultado de cada uma.', enviar: true });
  if (rejeitadas) {
    const [n] = await repo.listarNotas(empresa.id, { situacao: 'rejeitada', limite: 1 });
    lista.push({ icone: 'corrigir', titulo: rejeitadas === 1 ? 'Corrigir a nota rejeitada' : `Corrigir as ${rejeitadas} notas rejeitadas`, detalhe: rejeitadas === 1 && cliente(n) ? `${cliente(n)} · ${reais(n.valor)}` : 'Entender o motivo e ajustar', mensagem: rejeitadas === 1 ? 'Por que a minha nota foi rejeitada? Explique o motivo, corrija o que der e me mostre como ficou.' : 'Por que as minhas notas foram rejeitadas? Explique o motivo de cada uma e o que corrigir.', enviar: true });
  }
  lista.push({ icone: 'mais', titulo: 'Emitir uma nota', detalhe: 'Diga o valor, o cliente e o serviço', mensagem: 'Emita uma nota de R$ ', enviar: false });
  if (ultima) lista.push({ icone: 'clonar', titulo: 'Repetir a última nota', detalhe: [cliente(ultima), reais(ultima.valor)].filter(Boolean).join(' · '), mensagem: 'Clone a última nota emitida com a competência de hoje e me mostre o resumo para conferir antes de emitir.', enviar: true });
  if (empresa.opSimpNac === '2') lista.push({ icone: 'grafico', titulo: 'Ver quanto falta para o limite do MEI', detalhe: `Faturamento de ${hojeBrasilia().slice(0, 4)}`, mensagem: 'Quanto já faturei este ano e quanto falta para o limite do MEI? No ritmo dos últimos meses, vou passar?', enviar: true });
  const mes = MESES[Number(hojeBrasilia().slice(5, 7)) - 1];
  if (ultima) lista.push({ icone: 'grafico', titulo: `Resumir ${mes}`, detalhe: 'Faturamento, clientes e o que falta', mensagem: `Resuma ${mes}: quanto a empresa faturou, quais foram os maiores clientes, como ficou perto do mês anterior e o que ainda está pendente.`, enviar: true });
  if (contas > 1 && lista.length < MAX) lista.push(panorama);
  if (lista.length < MAX) lista.push({ icone: 'busca', titulo: 'Descobrir o código do meu serviço', detalhe: 'Pela lista nacional', mensagem: 'Qual código de serviço uso para ', enviar: false });
  return lista.slice(0, MAX);
}
