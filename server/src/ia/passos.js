// O que o assistente está fazendo, em português de gente: a tela mostra cada consulta enquanto ela acontece, com o que
// foi procurado e o que foi encontrado. Só usa os argumentos e o resultado da ferramenta: não consulta nada.
import { formatarDocumento, normalizarCnpj } from '../util/documentos.js';

function reais(v) { // "1500.00", 1500 ou, quando o modelo escreve à brasileira, "1.500,00"
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).includes(',') ? String(v).replace(/\./g, '').replace(',', '.') : v);
  return `R$\u00a0${Number.isFinite(n) ? n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v).slice(0, 20)}`;
}
const dia = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10).split('-').reverse().join('/') : null);
const mes = (m) => (/^\d{4}-\d{2}/.test(String(m || '')) ? `${String(m).slice(5, 7)}/${String(m).slice(0, 4)}` : null);
const n = (q, um, varios) => `${q} ${q === 1 ? um : varios}`;
const aspas = (t) => (String(t || '').trim() ? ` “${String(t).trim().slice(0, 60)}”` : '');
const curto = (t, max = 90) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
const codigo = (c) => String(c || '').replace(/^(\d{2})(\d{2})(\d{2})$/, '$1.$2.$3');
const juntar = (...partes) => partes.filter(Boolean).join(' · ');
const documento = (d) => { const s = normalizarCnpj(d); return s.length === 11 ? formatarDocumento('CPF', s) : s.length === 14 ? formatarDocumento('CNPJ', s) : String(d || ''); };
const SITUACOES = { rascunho: 'rascunhos', enviando: 'em envio', pendente: 'pendentes', rejeitada: 'rejeitadas', emitida: 'emitidas', cancelada: 'canceladas' };
const periodo = (a) => juntar(a.situacao && SITUACOES[a.situacao], a.competencia ? mes(a.competencia) : a.de || a.ate ? `${mes(a.de) || 'início'} a ${mes(a.ate) || 'hoje'}` : null, a.busca && `busca${aspas(a.busca)}`);
const nota = (x) => juntar(x?.cliente?.nome || (typeof x?.cliente === 'string' ? x.cliente : null) || 'Sem tomador', reais(x?.valor), x?.competencia && dia(x.competencia));
// Resultado da conferência com as regras oficiais.
const conferida = (v) => (!v ? {} : v.ok ? { detalhe: 'Passou em todas as regras' } : { detalhe: n(v.erros?.length || 0, 'ponto a corrigir', 'pontos a corrigir'), itens: (v.erros || []).map((e) => curto(juntar(e.mensagem, e.regra), 160)) });

// Por ferramenta: `agora` (enquanto acontece) e `feito` (o que aconteceu, com o que foi encontrado).
// grupo: consulta (só lê o app), acao (grava no app), receita (fala com a Receita).
const PASSOS = {
  listar_empresas: { agora: () => 'Consultando as empresas da conta', feito: (a, r) => ({ texto: 'Consultou as empresas da conta', detalhe: n(r.total, 'empresa', 'empresas'), itens: r.empresas.map((e) => juntar(e.nome, e.regime)) }) },
  contexto_empresa: { agora: () => 'Lendo os parâmetros fiscais da empresa', feito: (a, r) => ({ texto: 'Leu os parâmetros fiscais da empresa', detalhe: juntar(r.perfil?.nome, r.regime, r.podeEmitir ? 'pode emitir' : 'com pendências para emitir'), itens: r.pendencias?.map((p) => `Falta: ${p.titulo}`) }) },
  buscar_clientes: { agora: (a) => `Procurando clientes${aspas(a.busca)}`, feito: (a, r) => ({ texto: `Procurou clientes${aspas(a.busca)}`, detalhe: r.total ? n(r.total, 'encontrado', 'encontrados') : 'nenhum encontrado', itens: r.clientes.map((c) => juntar(c.nome, c.documento)) }) },
  ver_cliente: { agora: () => 'Abrindo o cadastro do cliente', feito: (a, r) => ({ texto: 'Abriu o cadastro do cliente', detalhe: juntar(r.nome, r.documento) }) },
  consultar_cnpj: { agora: (a) => `Consultando o CNPJ ${documento(a.cnpj)} na base pública`, feito: (a, r) => ({ texto: `Consultou o CNPJ ${documento(a.cnpj)} na base pública`, detalhe: juntar(r.razaoSocial, r.situacaoCadastral, r.municipio?.nome && `${r.municipio.nome}/${r.municipio.uf}`) }) },
  cadastrar_cliente: { grupo: 'acao', agora: (a) => `Cadastrando o cliente${aspas(a.nome)}`, feito: (a, r) => ({ texto: r.jaExistia ? 'O cliente já estava cadastrado' : 'Cadastrou o cliente', detalhe: juntar(r.nome, r.documento) }) },
  editar_cliente: { grupo: 'acao', agora: () => 'Alterando o cliente', feito: (a, r) => ({ texto: 'Alterou o cliente', detalhe: juntar(r.nome, r.documento) }) },
  excluir_cliente: { grupo: 'acao', agora: () => 'Excluindo o cliente', feito: (a, r) => ({ texto: 'Excluiu o cliente', detalhe: r.excluido }) },
  listar_servicos: { agora: () => 'Consultando os serviços salvos', feito: (a, r) => ({ texto: 'Consultou os serviços salvos', detalhe: n(r.servicos.length, 'serviço', 'serviços'), itens: r.servicos.map((s) => juntar(s.apelido, codigo(s.cTribNac), reais(s.valorPadrao))) }) },
  cadastrar_servico: { grupo: 'acao', agora: (a) => `Salvando o serviço${aspas(a.apelido)}`, feito: (a, r) => ({ texto: 'Salvou o serviço', detalhe: juntar(r.servico?.apelido, codigo(r.servico?.cTribNac)) }) },
  editar_servico: { grupo: 'acao', agora: () => 'Alterando o serviço', feito: (a, r) => ({ texto: 'Alterou o serviço', detalhe: r.servico?.apelido }) },
  excluir_servico: { grupo: 'acao', agora: () => 'Excluindo o serviço', feito: (a, r) => ({ texto: 'Excluiu o serviço', detalhe: r.excluido }) },
  atualizar_parametros_fiscais: { grupo: 'acao', agora: () => 'Atualizando os parâmetros fiscais', feito: (a, r) => ({ texto: 'Atualizou os parâmetros fiscais', detalhe: r.regime, itens: Object.entries(r.alterados || {}).map(([k, v]) => `${k}: ${v.antes ?? 'vazio'} → ${v.depois ?? 'vazio'}`) }) },
  buscar_codigo_servico: { agora: (a) => `Procurando na lista nacional de serviços${aspas(a.busca)}`, feito: (a, r) => ({ texto: `Procurou na lista nacional de serviços${aspas(a.busca)}`, detalhe: n(r.resultados.length, 'código', 'códigos'), itens: r.resultados.map((s) => `${codigo(s.codigo)} — ${curto(s.descricao, 100)}`) }) },
  detalhar_codigo_servico: { agora: (a) => `Conferindo o código ${codigo(a.codigo)} e o IBS/CBS`, feito: (a, r) => ({ texto: `Conferiu o código ${codigo(r.codigo || a.codigo)} e o IBS/CBS`, detalhe: curto(r.descricao) }) },
  buscar_municipio: { agora: (a) => `Procurando o município${aspas(a.nome)}`, feito: (a, r) => ({ texto: `Procurou o município${aspas(a.nome)}`, detalhe: r.municipios.slice(0, 3).map((m) => `${m.nome}/${m.uf}`).join(', ') || 'nenhum encontrado' }) },
  listar_notas: { agora: (a) => `Consultando as notas${periodo(a) ? ` (${periodo(a)})` : ''}`, feito: (a, r) => ({ texto: `Consultou as notas${periodo(a) ? ` (${periodo(a)})` : ''}`, detalhe: n(r.total, 'nota', 'notas'), itens: r.notas.map((x) => juntar(x.numeroNfse && `nº ${x.numeroNfse}`, nota(x), x.rotulo)) }) },
  ver_nota: { agora: () => 'Abrindo a nota', feito: (a, r) => ({ texto: 'Abriu a nota', detalhe: juntar(r.numeroNfse && `nº ${r.numeroNfse}`, nota(r), r.rotulo) }) },
  criar_rascunho: { grupo: 'acao', agora: (a) => `Montando o rascunho da nota${a.valor ? ` de ${reais(a.valor)}` : ''}`, feito: (a, r) => { const c = conferida(r.validacao); return { texto: 'Montou o rascunho e conferiu com as regras oficiais', detalhe: juntar(nota(r.nota), c.detalhe), itens: c.itens }; } },
  alterar_rascunho: { grupo: 'acao', agora: () => 'Ajustando o rascunho', feito: (a, r) => { const c = conferida(r.validacao); return { texto: 'Ajustou o rascunho e conferiu de novo', detalhe: juntar(nota(r.nota), c.detalhe), itens: c.itens }; } },
  validar_nota: { agora: () => 'Conferindo a nota com as regras oficiais', feito: (a, r) => ({ texto: 'Conferiu a nota com as regras oficiais', ...(r.erros ? conferida(r) : { detalhe: r.mensagem }) }) },
  emitir_nota: { grupo: 'receita', agora: () => 'Preparando a emissão da NFS-e', feito: (a, r) => ({ texto: { aguardando_confirmacao: 'Deixou a nota pronta para você confirmar', emitida: r.jaEstava ? 'Esta nota já estava emitida: nada foi enviado de novo' : 'Emitiu a NFS-e', rejeitada: 'A Receita rejeitou a nota',
    pendente: r.jaEstava ? 'A nota já está com a Receita, que ainda não confirmou: nada foi enviado de novo' : 'Enviou a nota; a Receita ainda não confirmou', enviando: 'A nota já está sendo enviada à Receita: nada foi enviado de novo', nao_enviada: 'A nota não foi enviada' }[r.situacao] || 'Verificou a emissão da nota',
    detalhe: juntar(r.nota?.numeroNfse && `nº ${r.nota.numeroNfse}`, r.nota && nota(r.nota)), itens: r.erros?.map((e) => curto(e.mensagem, 160)), falhou: ['rejeitada', 'nao_enviada'].includes(r.situacao) }) },
  verificar_nota: { grupo: 'receita', agora: () => 'Consultando a situação da nota na Receita', feito: (a, r) => ({ texto: 'Consultou a situação da nota na Receita', detalhe: juntar(r.rotulo, r.numeroNfse && `nº ${r.numeroNfse}`) }) },
  clonar_nota: { grupo: 'acao', agora: () => 'Clonando a nota', feito: (a, r) => ({ texto: 'Clonou a nota em um rascunho novo', detalhe: nota(r.nota) }) },
  descartar_rascunho: { grupo: 'acao', agora: () => 'Descartando o rascunho', feito: () => ({ texto: 'Descartou o rascunho' }) },
  resumo_faturamento: { agora: () => 'Somando o faturamento', feito: (a, r) => ({ texto: 'Somou o faturamento', detalhe: juntar(`${reais(r.faturamento?.ano?.total)} em ${r.faturamento?.ano?.ano}`, n(r.faturamento?.ano?.qtd || 0, 'nota', 'notas')), itens: r.faturamento?.meses?.filter((m) => m.qtd).map((m) => `${mes(m.mes)}: ${reais(m.total)} (${n(m.qtd, 'nota', 'notas')})`) }) },
  analisar_notas: { agora: (a) => `Analisando as notas emitidas${periodo(a) ? ` (${periodo(a)})` : ''}`, feito: (a, r) => ({ texto: `Analisou as notas emitidas (${mes(r.periodo?.de)} a ${mes(r.periodo?.ate)})`, detalhe: juntar(n(r.totais?.quantidade || 0, 'nota', 'notas'), reais(r.totais?.valor)), itens: r.grupos?.map((g) => juntar(g.nome, reais(g.valor), `${String(g.participacao).replace('.', ',')}%`)) }) },
  calcular_simples: { agora: () => 'Calculando a alíquota do Simples', feito: (a, r) => ({ texto: 'Calculou a alíquota do Simples', detalhe: juntar(`Anexo ${r.anexo}`, `efetiva ${String(r.aliquotaEfetiva).replace('.', ',')}%`, `RBT12 ${reais(r.rbt12)}`), itens: r.conta }) },
  listar_notas_tomadas: { agora: (a) => `Consultando as notas tomadas${periodo(a) ? ` (${periodo(a)})` : ''}`, feito: (a, r) => ({ texto: `Consultou as notas tomadas${periodo(a) ? ` (${periodo(a)})` : ''}`, detalhe: juntar(n(r.totais?.quantidade || 0, 'nota', 'notas'), reais(r.totais?.valor)), itens: r.notas?.map((t) => juntar(t.fornecedor, reais(t.valor))) }) },
  listar_nfe_recebidas: { agora: () => 'Consultando as NF-e recebidas', feito: (a, r) => ({ texto: 'Consultou as NF-e recebidas', detalhe: juntar(n(r.total || 0, 'nota', 'notas'), r.totais?.pendentes ? `${r.totais.pendentes} sem manifestação conclusiva` : null), itens: r.notas?.map((t) => juntar(t.emitente, reais(t.valor), t.diasRestantes === null ? null : t.diasRestantes < 0 ? 'prazo vencido' : `vence em ${n(t.diasRestantes, 'dia', 'dias')}`)) }) },
  sincronizar_receita: { grupo: 'receita', agora: () => 'Buscando notas na Receita', feito: (a, r) => ({ texto: 'Buscou notas na Receita', detalhe: juntar(n(r.emitidas || 0, 'emitida nova', 'emitidas novas'), n(r.novas || 0, 'tomada nova', 'tomadas novas'), r.canceladas ? n(r.canceladas, 'cancelamento', 'cancelamentos') : null) }) },
};
const MAX_ITENS = 8;

export const passoAgora = (nome, args = {}) => { try { return PASSOS[nome]?.agora(args || {}) || 'Trabalhando no pedido'; } catch { return 'Trabalhando no pedido'; } };

// `conteudo`: o texto JSON devolvido pela ferramenta (pode ter sido cortado, nas conversas antigas).
export function passoFeito(nome, args, conteudo, erro = false) {
  const p = PASSOS[nome];
  const base = { ferramenta: nome, grupo: p?.grupo || 'consulta', erro: !!erro };
  let r = null;
  try { r = JSON.parse(conteudo); } catch { /* cortado: fica só o título */ }
  if (erro) return { ...base, texto: passoAgora(nome, args), detalhe: curto(r?.erro || 'Não foi possível concluir.', 200) };
  try {
    const { texto, detalhe, itens, falhou } = p.feito(args || {}, r);
    if (/\b(undefined|null|NaN)\b/.test(JSON.stringify([texto, detalhe ?? '', itens ?? []]))) throw new Error('resultado incompleto');
    const lista = (itens || []).filter(Boolean).map((t) => curto(t, 160));
    return { ...base, erro: !!falhou, texto, ...(detalhe ? { detalhe: curto(detalhe, 200) } : {}), ...(lista.length ? { itens: lista.slice(0, MAX_ITENS), mais: Math.max(0, lista.length - MAX_ITENS) } : {}) };
  } catch { return { ...base, texto: passoAgora(nome, args) }; }
}

export const FERRAMENTAS_COM_PASSO = Object.keys(PASSOS);
