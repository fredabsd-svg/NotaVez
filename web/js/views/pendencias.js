// Pendências: o que está parado em todas as empresas da conta, numa tela só. O Início mostra apenas a empresa aberta.
import { h, plural, dataDeInstante, aviso, folha, vazio, seloSituacao } from '../ui.js';
import { api } from '../api.js';
import { comCache, rascunhosLocais } from '../store.js';
import { estado, ir, entrarNaEmpresa } from '../app.js';
import { rascunhoEmBranco } from '../rascunho.js';
import { motivosDaEmpresa, lembrarLista, confirmarTroca, precisaAtencao } from '../trocar-empresa.js';
import { filtrosDaLista } from './historico.js';

const nome = (e) => e.nome || e.documentoFormatado || 'Empresa sem nome';
const CERTIFICADO = '/perfil?secao=certificado';

async function entrar(e, destino) {
  try { if (await entrarNaEmpresa(e.id, destino)) confirmarTroca(e); } catch (err) { aviso(err.message); }
}

// Um grupo por tipo de problema, do mais urgente ao menos urgente. Cada linha: { empresa, motivo, acao, destino }.
function montarGrupos(empresas, locais) {
  const aberta = estado.conta?.prestadorId;
  const porNome = [...empresas].sort((a, b) => nome(a).localeCompare(nome(b), 'pt-BR'));
  const motivos = porNome.flatMap((e) => motivosDaEmpresa(e).map(([, texto, tipo]) => ({ e, texto, tipo })));
  const linhas = (tipo, motivo, acao, destino, vale = () => true) => motivos.filter((m) => m.tipo === tipo && vale(m.e))
    .map((m) => ({ empresa: m.e, motivo: motivo(m.e, m.texto), acao, destino }));
  const proprio = (e) => !e.porProcuracao;
  // Certificado do escritório vencido ou por vencer atinge todas as procurações: uma linha só, não uma por empresa.
  const doEscritorio = motivos.filter((m) => (m.tipo === 'vencido' || m.tipo === 'vence') && m.e.porProcuracao);
  const escritorio = (tipo) => (doEscritorio.length && doEscritorio[0].tipo === tipo
    ? [{ titulo: 'Certificado do escritório', motivo: `${doEscritorio[0].texto}: ${plural(doEscritorio.length, 'empresa por procuração', 'empresas por procuração')}`, acao: 'Trocar', href: '#/procurador' }] : []);
  const rascunhos = porNome.map((e) => ({ empresa: e, qtd: (e.rascunhos || 0) + (e.id === aberta ? locais : 0) })).filter((r) => r.qtd);
  return [
    { tipo: 'notas', situacao: 'pendente', rotulo: 'Pendente', quieto: 'Não emita de novo: verifique antes.',
      linhas: linhas('pendente', (e) => `${plural(e.pendentes, 'nota aguarda', 'notas aguardam')} a Receita.`, 'Verificar', '/notas?situacao=pendente') },
    { tipo: 'notas', situacao: 'rejeitada', rotulo: 'Rejeitada', quieto: 'Nenhuma nota foi emitida: corrija e envie de novo.',
      linhas: linhas('rejeitada', (e, texto) => texto, 'Abrir', '/notas?situacao=rejeitada') },
    { tipo: 'acesso', situacao: 'recusada', rotulo: 'Procuração recusada', quieto: 'Confira se a procuração NFS-e está vigente.',
      linhas: linhas('recusa', (e) => e.consultaRecusadaMotivo || 'A Receita recusou a última consulta.', 'Abrir', CERTIFICADO, (e) => e.porProcuracao) },
    { tipo: 'acesso', situacao: 'recusada', rotulo: 'Consulta recusada', quieto: 'Confira o certificado da empresa.',
      linhas: linhas('recusa', (e) => e.consultaRecusadaMotivo || 'A Receita recusou a última consulta.', 'Abrir', CERTIFICADO, proprio) },
    { tipo: 'acesso', situacao: 'recusada', rotulo: 'Certificado vencido', quieto: 'Sem ele, o app não emite.',
      linhas: [...escritorio('vencido'), ...linhas('vencido', (e) => (e.certificadoValidoAte ? `Venceu em ${dataDeInstante(e.certificadoValidoAte)}.` : 'Envie o novo.'), 'Trocar', CERTIFICADO, proprio)] },
    { tipo: 'acesso', situacao: 'certificado', rotulo: 'Sem certificado', quieto: 'Da empresa ou do escritório, por procuração.',
      linhas: linhas('semcert', (e) => e.documentoFormatado || '', 'Abrir', CERTIFICADO) },
    { tipo: 'acesso', situacao: 'certificado', rotulo: 'Certificado vencendo', quieto: 'Envie o novo antes do vencimento.',
      linhas: [...escritorio('vence'), ...linhas('vence', (e) => `Vence em ${dataDeInstante(e.certificadoValidoAte)}.`, 'Trocar', CERTIFICADO, proprio)] },
    { tipo: 'acesso', situacao: 'certificado', rotulo: 'Certificado da NF-e', quieto: 'Usado para receber as NF-e.',
      linhas: linhas('nfe', (e) => `${e.certificadoNfeVencido ? 'Venceu' : 'Vence'} em ${dataDeInstante(e.certificadoNfeValidoAte)}.`, 'Trocar', CERTIFICADO) },
    { tipo: 'rascunhos', situacao: 'rascunho', rotulo: 'Rascunho', quieto: 'Ainda não é nota fiscal.',
      linhas: rascunhos.map((r) => ({ empresa: r.empresa, motivo: plural(r.qtd, 'rascunho', 'rascunhos'), acao: 'Abrir', destino: '/notas?situacao=rascunho' })) },
  ].filter((g) => g.linhas.length);
}

function linha({ empresa, titulo, motivo, acao, destino, href }, situacao) {
  const quem = titulo || nome(empresa);
  const aberta = !!empresa && empresa.id === estado.conta?.prestadorId;
  const texto = [acao, h('span', { class: 'visualmente-oculto' }, ` ${quem}`)];
  // Empresa aberta: link (a tela é dela); outra: entra nela antes.
  const link = href || (aberta ? `#${destino}` : null);
  return h('li', { class: `fila-item fila-${situacao}` },
    h('div', { class: 'fila-quem' }, quem, aberta ? h('span', { class: 'selo selo-neutro' }, 'Aberta agora') : null),
    h('div', { class: 'fila-motivo' }, motivo),
    link ? h('a', { class: 'btn', href: link }, texto) : h('button', { class: 'btn', type: 'button', onclick: () => entrar(empresa, destino) }, texto));
}

export async function tela(_, query) {
  const { empresas } = await comCache('empresas', () => api('GET', '/api/empresas'));
  lembrarLista(empresas);
  const locais = estado.conta?.prestadorId ? (await rascunhosLocais()).filter((r) => !r.noServidor && !rascunhoEmBranco(r)).length : 0;
  const grupos = montarGrupos(empresas, locais);
  const conta = (tipo) => grupos.filter((g) => !tipo || g.tipo === tipo).reduce((n, g) => n + g.linhas.length, 0);
  const TIPOS = [['', 'Todas'], ['notas', 'Notas'], ['acesso', 'Procuração e certificado'], ['rascunhos', 'Rascunhos']];
  const tipo = TIPOS.some(([v]) => v === query.tipo) ? query.tipo : '';
  const visiveis = grupos.filter((g) => !tipo || g.tipo === tipo);
  const comAtencao = empresas.filter(precisaAtencao).length;
  const filtros = filtrosDaLista({ rotulo: 'Filtrar pendências', atual: tipo, itens: TIPOS.map(([v, t]) => [v, t, conta(v)]),
    aoEscolher: (v) => ir(`/pendencias${v ? `?tipo=${v}` : ''}`, { substituir: true }) });
  return {
    titulo: 'Pendências', aba: 'pendencias',
    abertura: { tipo: 'lista', peca: 'ampulheta', frase: comAtencao ? `${comAtencao} de ${plural(empresas.length, 'empresa pede', 'empresas pedem')} atenção` : 'De todas as suas empresas' },
    node: h('div', { class: 'pendencias' },
      grupos.length ? h('div', { class: 'folha pend-filtros' }, h('div', { class: 'ferramentas' }, filtros)) : null,
      visiveis.map((g) => folha({ titulo: seloSituacao(g.situacao, g.rotulo), quieto: `${g.linhas.length} · ${g.quieto}`, classe: 'pend-grupo' },
        h('ul', { class: 'fila' }, g.linhas.map((l) => linha(l, g.situacao))))),
      grupos.length ? (visiveis.length ? null : vazio({ peca: 'concluido', titulo: 'Nada pendente aqui', texto: 'Há pendências em outros filtros.',
        acoes: [h('a', { class: 'btn', href: '#/pendencias' }, 'Ver todas')] }))
        : vazio({ peca: 'concluido', titulo: 'Nada pendente nas suas empresas', texto: 'Nota parada, procuração recusada ou certificado vencendo, de qualquer empresa, aparece aqui.',
          acoes: [h('a', { class: 'btn', href: '#/empresas' }, 'Ver as empresas')] })),
  };
}
