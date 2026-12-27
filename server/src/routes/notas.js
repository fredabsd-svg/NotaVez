import { rascunho as lerRascunho } from '../util/entrada.js';
import { hojeBrasilia } from '../fiscal/dps.js';
import { servicoNacional, municipio } from '../fiscal/tabelas.js';
import { ambientesSefin, config } from '../config.js';
import { gerarDanfse } from '../fiscal/danfse/index.js';
import { conferirChaveSubstituida } from '../fiscal/emissao.js';
import { formatarDocumento, chaveSoDoLeiaute102 } from '../util/documentos.js';
import { caractereRecusado } from '../util/texto.js';
import { ErroApp, naoEncontrado, invalido } from '../util/erros.js';
import { auditar } from '../security/auditoria.js';
import { exigirPrestador, perfilPublico } from './perfil.js';
import { roteiroEmissor, lerNfseImportada, manterVinculos } from '../fiscal/assistida.js';
import { MOTIVOS_CANCELAMENTO } from '../fiscal/dps.js';
import { MOTIVOS_SUBSTITUICAO } from '../util/entrada.js';
import { respostaDoCertificado } from '../db/repositorio.js';

const ROTULOS = {
  rascunho: { rotulo: 'Rascunho', aviso: 'Ainda não é nota fiscal.' },
  enviando: { rotulo: 'Enviando', aviso: 'Aguardando confirmação da Receita. Use “Verificar situação” se a resposta demorar; não emita outra nota para o mesmo serviço.' },
  pendente: { rotulo: 'Pendente de confirmação', aviso: 'A Receita não confirmou a emissão. Não emita de novo: toque em "Verificar situação".' },
  rejeitada: { rotulo: 'Rejeitada', aviso: 'A Receita recusou. Nenhuma nota foi emitida. Corrija e envie de novo.' },
  emitida: { rotulo: 'Emitida', aviso: 'NFS-e confirmada pela Receita.' },
  // Cancelamento feito no portal e visto na sincronização com a Receita: não soma em nenhum total.
  cancelada: { rotulo: 'Cancelada', aviso: 'Esta NFS-e foi cancelada na Receita. Ela não vale como nota fiscal e não entra nos totais.' },
};

// O que as telas mostram sobre a busca na Receita: quando deu certo e, se a última foi recusada, o motivo.
export async function sincronizacaoPublica(repo, p) {
  const d = await repo.distribuicao(p.id, p.ambiente, p.documento);
  const atual = (await repo.certificadoEmissao(p))?.documento;
  // A data da última busca vale sempre; a recusa e o "por procuração", só para o certificado que assina hoje.
  const { recusadaEm } = respostaDoCertificado({ falha_em: d.recusadaEm, certificado: d.certificado }, atual);
  return { ultimoNsu: d.ultimoNsu, sincronizadoEm: d.sincronizadoEm, recusadaEm, recusaMotivo: recusadaEm ? d.recusaMotivo : null,
    certificadoAtual: !!atual && d.certificado === atual };
}

// Há certificado para falar com a Receita? Vencido, a busca automática para (a tela precisa dizer isso).
export async function situacaoDoCertificado(repo, p) {
  const c = await repo.certificadoEmissao(p);
  return { temCertificado: !!c, certificadoVencidoEm: c && new Date(c.validoAte) <= new Date() ? c.validoAte : null };
}

// Uma busca no ADN serve às duas telas (Notas e Notas tomadas): mesma fila, mesma resposta.
export async function sincronizarEmpresa(app, req) {
  const p = exigirPrestador(req);
  const r = await app.ctx.tomadas.sincronizar(p);
  await auditar(app.ctx.db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'tomadas.sincronizadas',
    detalhes: { novas: r.novas, canceladas: r.canceladas, emitidas: r.emitidas, emitidasCanceladas: r.emitidasCanceladas }, ip: req.ip });
  return r;
}

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Nota de fora do app (importada ou sincronizada) pode ter o que o app não emite. O clone sai sem isso: diz o quê.
export async function naoCopiadoNoClone(repo, origem) {
  if (!origem?.canal) return null;
  const xml = await repo.xmlNfse(origem.id);
  if (!xml) return null;
  let o;
  try { o = await lerNfseImportada(xml, { exigirAssinatura: false, fonteOficial: true }); } catch {
    return 'Não foi possível ler a nota original por inteiro. Compare a nova nota com ela antes de emitir.';
  }
  const partes = [];
  if (o.naoReproduz.length) partes.push(`Ficou de fora desta nota o que o app não emite: ${new Intl.ListFormat('pt-BR').format(o.naoReproduz)}. Se a nova nota precisar disso, emita pelo Emissor Nacional.`);
  if (o.temInfoComplementar) partes.push('As informações complementares da original não foram copiadas: se forem necessárias, inclua na descrição.');
  return partes.join(' ') || null;
}

export async function resumoNota(repo, prestador, n, completo = false) {
  const r = n.rascunho || {};
  const amb = ambientesSefin[n.ambiente || prestador.ambiente];
  const nac = servicoNacional(r.cTribNac);
  const base = {
    id: n.id,
    situacao: n.situacao,
    ...ROTULOS[n.situacao],
    // Emitida pela própria pessoa no Emissor Nacional: o app só guardou o XML que ela trouxe.
    ...(n.situacao === 'emitida' && n.canal === 'emissor_nacional'
      ? { rotulo: 'Emitida (Emissor Nacional)', aviso: n.importadaConferida
        ? 'Emitida por você no Emissor Nacional; o app buscou a versão oficial na Receita.'
        : 'Emitida por você no Emissor Nacional; o XML enviado não foi conferido com a Receita porque a empresa não tinha certificado no app. Confira na Consulta Pública: o PDF sai com a marca "NÃO CONFERIDA". Depois de enviar o certificado, importe o mesmo XML de novo para conferir.' } : {}),
    // Emitida fora do app e trazida da própria Receita na sincronização.
    ...(n.situacao === 'emitida' && n.canal === 'sincronizada'
      ? { rotulo: 'Emitida (fora do app)', aviso: 'Emitida fora deste app (no Emissor Nacional ou em outro sistema). O app trouxe a versão oficial da Receita na sincronização.' } : {}),
    // Cancelada pelo app (evento) ou substituída por outra NFS-e emitida pelo app.
    ...(n.situacao === 'cancelada' && n.cancelamento?.tipo === 'substituicao'
      ? { rotulo: 'Substituída', aviso: `Esta NFS-e foi substituída pela NFS-e nº ${n.cancelamento.substituta?.nNfse || ''} e não vale mais como nota fiscal. Ela não entra nos totais.`.replace('nº  e', 'e') } : {}),
    ...(n.situacao === 'cancelada' && n.cancelamento?.tipo === 'substituicao' && n.cancelamento.naoConferida
      ? { aviso: `Marcada como substituída pela NFS-e nº ${n.cancelamento.substituta?.nNfse || ''} com base no XML que você enviou, que o app não conferiu com a Receita. Ela não entra nos totais. Confira as duas na Consulta Pública.`.replace('nº  com', 'com') } : {}),
    ...(n.situacao === 'cancelada' && n.cancelamento?.tipo === 'cancelamento'
      ? { aviso: `Esta NFS-e foi cancelada pelo app (${MOTIVOS_CANCELAMENTO[n.cancelamento.cMotivo] || 'motivo informado'}). Ela não vale como nota fiscal e não entra nos totais.` } : {}),
    importadaConferida: n.canal === 'emissor_nacional' ? n.importadaConferida : undefined,
    canal: n.canal,
    // Chave no formato novo (letras no fim): cancelar e substituir, por enquanto, só no Emissor Nacional (endereço dele).
    soNoEmissor: chaveSoDoLeiaute102(n.chaveAcesso) ? amb.emissorNacional : undefined,
    clienteNome: r.tomador?.nome || null,
    valor: n.valor,
    competencia: n.competencia,
    descricao: r.descricao ? (completo ? r.descricao : r.descricao.slice(0, 80)) : '',
    servico: nac ? { codigo: nac.codigo, descricao: nac.descricao } : null,
    ambiente: n.ambiente,
    homologacao: n.ambiente === 'producao_restrita',
    chaveAcesso: n.chaveAcesso,
    nNfse: n.nNfse,
    emitidaEm: n.emitidaEm,
    atualizadoEm: n.atualizadoEm,
    origemId: n.origemId,
    erros: n.erros,
    alertas: n.alertas,
    versao: n.versao,
  };
  if (!completo) return base;
  return {
    ...base,
    rascunho: r,
    tomadorExibicao: r.tomador?.tipo && r.tomador.tipo !== 'NENHUM'
      ? { ...r.tomador, documentoExibicao: formatarDocumento(r.tomador.tipo, r.tomador.documento) } : null,
    localPrestacao: municipio(r.localPrestacaoIbge || n.contextoEmitente?.municipioIbge || prestador.municipioIbge),
    servicoNacional: nac,
    dps: n.idDps ? { id: n.idDps, serie: n.serie, numero: n.nDps, tentativas: n.tentativas, ultimoEnvioEm: n.ultimoEnvioEm } : null,
    documentos: ['emitida', 'cancelada'].includes(n.situacao) ? {
      xml: n.temXml,
      // DANFSe gerado aqui, a partir do XML oficial (a API do ADN foi desativada em 03/08/2026; NT 008).
      danfse: true,
      consultaPublica: n.chaveAcesso && amb?.consultaPublica ? `${amb.consultaPublica}${n.chaveAcesso}` : null,
      // O que o app enviou à Receita e a prova do cancelamento pedido por ele (quando existem).
      // Só nota que o app emitiu: um XML importado sobre uma recusada herdaria a DPS que a Receita não aceitou.
      dps: !n.canal && !!n.idDps,
      eventoCancelamento: !!n.cancelamento?.eventoXml,
    } : null,
    naoCopiado: ['rascunho', 'rejeitada'].includes(n.situacao) && n.origemId && !r.substituicao
      ? await naoCopiadoNoClone(repo, await repo.nota(prestador.id, n.origemId)) : null,
    historicoEnvio: await repo.chamadas(n.id),
    cancelamento: n.cancelamento ? { tipo: n.cancelamento.tipo, em: n.cancelamento.em, motivo: n.cancelamento.tipo === 'substituicao' ? MOTIVOS_SUBSTITUICAO[n.cancelamento.cMotivo] : MOTIVOS_CANCELAMENTO[n.cancelamento.cMotivo],
      descricao: n.cancelamento.xMotivo || null, substituta: n.cancelamento.substituta ? { id: n.cancelamento.substituta.id, nNfse: n.cancelamento.substituta.nNfse } : null } : null,
    // Esta nota substitui outra (grupo subst da DPS).
    substitui: r.substituicao ? { notaId: r.substituicao.notaId, nNfse: r.substituicao.nNfse, motivo: MOTIVOS_SUBSTITUICAO[r.substituicao.cMotivo] } : null,
    // E-mails já enviados com esta nota (só a data e os destinatários, para a tela).
    emails: n.situacao === 'emitida' ? (await repo.enviosEmail(prestador.id, n.id)).filter((e) => e.situacao !== 'incerto').map((e) => ({ enviadoEm: e.enviadoEm, para: e.para })) : [],
  };
}

// XML oficial da NFS-e emitida (busca na Receita se ainda não veio).
export async function xmlOficial({ repo, emissao }, p, n) {
  if (!n.temXml) n = await emissao.buscarXml(p, n.id);
  const xml = await repo.xmlNfse(n.id);
  if (!xml) throw new ErroApp(503, 'O XML ainda não foi obtido da Receita. Tente novamente em instantes.');
  return { nota: n, xml };
}

// Marca d'água do DANFSe: simulação (demonstração), cancelada ou XML não conferido com a Receita.
export const marcaDaguaDanfse = (n) => (config.demo ? 'SIMULAÇÃO' : n.situacao === 'cancelada' ? (n.cancelamento?.tipo === 'substituicao' ? 'SUBSTITUÍDA' : 'CANCELADA')
  : n.canal === 'emissor_nacional' && !n.importadaConferida ? 'NÃO CONFERIDA' : null);

// Mantém os dados do tomador iguais ao cadastro atual do cliente.
export async function comTomadorAtual(repo, prestadorId, r) {
  if (!r.clienteId) return r;
  const c = await repo.cliente(prestadorId, r.clienteId);
  if (!c) return { ...r, clienteId: null };
  return { ...r, tomador: { tipo: c.tipo, documento: c.documento, nome: c.nome, email: c.email, fone: c.fone, endereco: c.endereco, inscricaoMunicipal: c.inscricaoMunicipal } };
}

// Cadastro do cliente corrigido: os rascunhos (e as recusadas) dele passam a mostrar e enviar os dados novos, e não a
// cópia de quando o cliente foi escolhido. A versão sobe só quando algo muda, e isso invalida uma revisão feita com os
// dados antigos.
export async function atualizarRascunhosDoCliente(repo, prestadorId, clienteId) {
  const campos = (t) => JSON.stringify(['tipo', 'documento', 'nome', 'email', 'fone', 'endereco', 'inscricaoMunicipal'].map((k) => t?.[k] || null));
  for (const situacao of ['rascunho', 'rejeitada']) {
    for (const n of await repo.listarNotas(prestadorId, { situacao, limite: 5000 })) {
      if (n.rascunho?.clienteId !== clienteId) continue;
      const r = await comTomadorAtual(repo, prestadorId, n.rascunho);
      // Perdeu a corrida com uma edição em outro aparelho: aquela gravação já lê o cadastro novo.
      if (campos(r.tomador) !== campos(n.rascunho.tomador)) await repo.atualizarRascunho(prestadorId, n.id, r, n.versao);
    }
  }
}

// Serviço salvo → preenche código e (se vazia) a descrição.
// `daTela`: a tela já aplicou o serviço, e a pessoa pode ter mudado o código municipal ou a NBS em seguida: valem os dela.
export async function comServico(repo, prestadorId, r, { daTela = false } = {}) {
  if (!r.servicoId) return r;
  const s = await repo.servico(prestadorId, r.servicoId);
  if (!s) return { ...r, servicoId: null };
  const jaAplicado = daTela && r.cTribNac === s.cTribNac;
  return { ...r, cTribNac: s.cTribNac, cTribMun: jaAplicado ? r.cTribMun : s.cTribMun, cNBS: jaAplicado ? r.cNBS : s.cNBS, descricao: r.descricao || s.descricao, valor: r.valor || s.valorPadrao || '' };
}

// Clonar: novo rascunho com cliente, serviço e local; NUNCA copia número,
// chave, DPS ou situação. Competência, valor, descrição e tributação exigem revisão.
// Devolve o id do novo rascunho (usado pela tela e pelo assistente de IA).
export async function clonarNota({ repo, db }, { usuarioId, prestador: p, origem, ip = null, via = null }) {
  if (!origem) throw new ErroApp(404, 'Ainda não há nota emitida para clonar.');
  const o = origem.rascunho;
  const r = await comTomadorAtual(repo, p.id, {
    clienteId: o.clienteId, tomador: o.tomador, servicoId: o.servicoId,
    cTribNac: o.cTribNac, cTribMun: o.cTribMun, cNBS: o.cNBS, descricao: o.descricao,
    competencia: hojeBrasilia(), valor: o.valor, localPrestacaoIbge: o.localPrestacaoIbge,
    // Medições da mesma obra se repetem: os dados da obra seguem para a nova nota.
    obra: o.obra ?? null,
    // Retenção costuma se repetir com o mesmo cliente; percentuais mudam todo mês → voltam ao valor do perfil.
    issRetido: !!o.issRetido, pAliq: null, pTotTribSN: null,
    // IBS/CBS acompanha o serviço; retenções federais: mantém quais são retidas, valores recalculados pelo usuário.
    cIndOp: o.cIndOp ?? null, cClassTrib: o.cClassTrib ?? null, indFinal: o.indFinal ?? null,
    retencoesFederais: o.retencoesFederais ? { ...o.retencoesFederais, valorContribuicoes: null, irrf: null, cp: null } : null,
    revisar: ['competencia', 'valor', 'descricao', 'tributacao'],
  });
  const id = await repo.criarNota(p.id, r, { origemId: origem.id });
  await auditar(db, { usuarioId, prestadorId: p.id, acao: 'nota.clonada', entidade: 'nota', entidadeId: id, detalhes: { origem: origem.id, ...(via ? { via } : {}) }, ip });
  return id;
}

// Período de competências pedido na lista (?de=AAAA-MM-DD&ate=AAAA-MM-DD). Datas inválidas são ignoradas;
// invertidas, trocam de lugar.
export function periodoDaConsulta(q = {}) {
  const valida = (s) => {
    const t = String(s || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return undefined;
    const d = new Date(`${t}T12:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : undefined;
  };
  let de = valida(q.de);
  let ate = valida(q.ate);
  if (de && ate && de > ate) [de, ate] = [ate, de];
  return { de, ate };
}

export async function rotasNotas(app) {
  const { repo, db, emissao } = app.ctx;

  app.get('/notas', async (req) => {
    const p = exigirPrestador(req);
    const q = semAcento(req.query?.q).trim();
    const situacao = req.query?.situacao || undefined;
    const { de, ate } = periodoDaConsulta(req.query);
    const competencia = !de && !ate && /^\d{4}-\d{2}$/.test(String(req.query?.competencia || '')) ? req.query.competencia : undefined;
    // Sem filtro, as 200 mais recentes; com mês ou período escolhido, até 1000 (para conferir e baixar em lote).
    const LIMITE = competencia || de || ate ? 1000 : 200;
    let notas = await repo.listarNotas(p.id, { situacao, competencia, de, ate, limite: LIMITE + 1 });
    // Sem esconder em silêncio: a tela avisa quando há mais notas do que as mostradas.
    const limitado = notas.length > LIMITE;
    notas = notas.slice(0, LIMITE);
    if (q) notas = notas.filter((n) => semAcento(n.rascunho?.tomador?.nome).includes(q) || (n.nNfse || '').includes(q) || semAcento(n.chaveAcesso).includes(q));
    return { notas: await Promise.all(notas.map((n) => resumoNota(repo, p, n))), limitado, meses: await repo.mesesDasNotas(p.id, situacao),
      // Para a tela dizer quando foi a última busca na Receita e se dá para buscar (precisa de certificado).
      sincronizacao: await sincronizacaoPublica(repo, p), ...await situacaoDoCertificado(repo, p), porProcuracao: !!p.usaProcuracao,
      // O filtro "Canceladas" só aparece para quem tem nota cancelada.
      canceladas: (await repo.contarNotasPorSituacao(p.id)).cancelada || 0 };
  });

  // Busca na Receita (ADN) as notas emitidas fora do app e as tomadas; os cancelamentos também.
  app.post('/notas/sincronizar', async (req) => await sincronizarEmpresa(app, req));

  app.get('/notas/:id', async (req) => {
    const p = exigirPrestador(req);
    const n = await repo.nota(p.id, req.params.id);
    if (!n) throw naoEncontrado('Nota');
    return { nota: await resumoNota(repo, p, n, true) };
  });

  // Cria rascunho. O app pode mandar o próprio id (rascunho criado offline).
  app.post('/notas', async (req) => {
    const p = exigirPrestador(req);
    const id = req.body?.id && /^[0-9a-f-]{36}$/i.test(req.body.id) ? req.body.id : null;
    if (id && await repo.notaPorId(id)) {
      const existente = await repo.nota(p.id, id);
      if (!existente) throw new ErroApp(409, 'Identificador de rascunho em uso.');
      return { nota: await resumoNota(repo, p, existente, true) };
    }
    const r = await comTomadorAtual(repo, p.id, await comServico(repo, p.id, lerRascunho(req.body?.rascunho), { daTela: true }));
    if (!r.competencia) r.competencia = hojeBrasilia();
    const novo = await repo.criarNota(p.id, r, { id });
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'rascunho.criado', entidade: 'nota', entidadeId: novo, ip: req.ip });
    return { nota: await resumoNota(repo, p, await repo.nota(p.id, novo), true) };
  });

  // Trilha da edição do rascunho, só com os nomes dos campos (nada pessoal). O rascunho salva sozinho a cada toque:
  // uma linha por sessão de edição (30 min), e outra só quando um campo novo muda.
  async function auditarEdicao(req, p, notaId, antes, depois) {
    const texto = (v) => JSON.stringify(v ?? null, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x === '' ? null : x));
    const mudou = [...new Set([...Object.keys(antes || {}), ...Object.keys(depois || {})])].filter((k) => texto(antes?.[k]) !== texto(depois?.[k]));
    if (!mudou.length) return;
    const ultima = await db.get("SELECT acao, detalhes, criado_em FROM auditoria WHERE entidade_id = ? AND entidade = 'nota' ORDER BY id DESC LIMIT 1", notaId);
    const mesmaSessao = ultima?.acao === 'rascunho.editado' && Date.now() - Date.parse(ultima.criado_em) < 30 * 60_000;
    const jaDitos = mesmaSessao ? JSON.parse(ultima.detalhes || '{}').campos || [] : [];
    if (mesmaSessao && mudou.every((k) => jaDitos.includes(k))) return;
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'rascunho.editado', entidade: 'nota', entidadeId: notaId, detalhes: { campos: [...new Set([...jaDitos, ...mudou])] }, ip: req.ip });
  }

  app.put('/notas/:id', async (req) => {
    const p = exigirPrestador(req);
    const atual = await repo.nota(p.id, req.params.id);
    if (!atual) throw naoEncontrado('Nota');
    if (!['rascunho', 'rejeitada'].includes(atual.situacao)) throw new ErroApp(409, 'Esta nota já foi enviada e não pode mais ser alterada. Use "Clonar" para criar outra.');
    if (!Number.isSafeInteger(req.body?.versao) || req.body.versao < 1) throw new ErroApp(409, 'Informe a versão do rascunho para salvar. Recarregue a nota.');
    const anterior = atual.rascunho;
    let r = lerRascunho(req.body?.rascunho);
    // O vínculo com a NFS-e substituída nasce em "Substituir" e não se desfaz numa edição: sem ele, a nota sairia
    // como uma segunda NFS-e válida e a original continuaria valendo.
    if (anterior.substituicao && !r.substituicao) r.substituicao = anterior.substituicao;
    if (r.servicoId && r.servicoId !== anterior.servicoId) r = await comServico(repo, p.id, r, { daTela: true });
    r = await comTomadorAtual(repo, p.id, r);
    if (!await repo.atualizarRascunho(p.id, atual.id, r, req.body?.versao)) {
      throw new ErroApp(409, 'Este rascunho foi alterado em outro aparelho. Recarregue para ver a versão mais recente.');
    }
    await auditarEdicao(req, p, atual.id, anterior, r);
    return { nota: await resumoNota(repo, p, await repo.nota(p.id, atual.id), true) };
  });

  app.delete('/notas/:id', async (req) => {
    const p = exigirPrestador(req);
    if (!await repo.removerRascunho(p.id, req.params.id)) throw new ErroApp(409, 'Só rascunhos e notas rejeitadas podem ser descartados.');
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'rascunho.descartado', entidade: 'nota', entidadeId: req.params.id, ip: req.ip });
    return { ok: true };
  });

  // Validação para a tela de Revisão (não envia nada).
  app.post('/notas/:id/validar', async (req) => {
    const p = exigirPrestador(req);
    const n = await repo.nota(p.id, req.params.id);
    if (!n) throw naoEncontrado('Nota');
    const v = await emissao.validarNota(p, n.id, req.body?.versao);
    return { perfilRevisado: perfilPublico(p), versao: v.versao, revisao: v.revisao, ok: v.ok, erros: v.erros, avisos: v.avisos || [], exigencias: v.exigencias, regime: p.opSimpNac, regApTribSN: p.regApTribSN || null };
  });

  app.post('/notas/:id/emitir', async (req) => {
    const p = exigirPrestador(req);
    const n = await repo.nota(p.id, req.params.id);
    if (!n) throw naoEncontrado('Nota');
    if (['rascunho', 'rejeitada'].includes(n.situacao) && (!Number.isSafeInteger(req.body?.versao) || req.body.versao < 1 || typeof req.body?.revisao !== 'string')) {
      throw new ErroApp(409, 'Revise a versão atual do rascunho antes de emitir.');
    }
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'emissao.solicitada', entidade: 'nota', entidadeId: n.id, ip: req.ip });
    const resultado = await emissao.emitir(p, n.id, { versao: req.body?.versao, revisao: req.body?.revisao });
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: `emissao.${resultado.situacao}`, entidade: 'nota', entidadeId: n.id, detalhes: { codigos: resultado.erros?.map((e) => e.codigo) }, ip: req.ip });
    if (n.rascunho.clienteId) await repo.marcarClienteUsado(p.id, n.rascunho.clienteId);
    if (n.rascunho.servicoId) await repo.marcarServicoUsado(p.id, n.rascunho.servicoId);
    return { nota: await resumoNota(repo, p, resultado, true) };
  });

  app.post('/notas/:id/verificar', async (req) => {
    const p = exigirPrestador(req);
    const r = await emissao.verificar(p, req.params.id);
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'emissao.verificada', entidade: 'nota', entidadeId: req.params.id, detalhes: { situacao: r.situacao }, ip: req.ip });
    return { nota: await resumoNota(repo, p, r, true) };
  });

  async function clonar(req, origem) {
    const p = exigirPrestador(req);
    return { nota: await resumoNota(repo, p, await repo.nota(p.id, await clonarNota({ repo, db }, { usuarioId: req.usuario.id, prestador: p, origem, ip: req.ip })), true) };
  }
  app.post('/notas/clonar-ultima', async (req) => clonar(req, await repo.ultimaEmitida(exigirPrestador(req).id)));
  app.post('/notas/:id/clonar', async (req) => clonar(req, await repo.nota(exigirPrestador(req).id, req.params.id)));

  // Emissão assistida: roteiro com os valores que iriam na DPS, para preencher o Emissor Nacional.
  app.get('/notas/:id/assistida', async (req) => {
    const p = exigirPrestador(req);
    const n = await repo.nota(p.id, req.params.id);
    if (!n) throw naoEncontrado('Nota');
    if (!['rascunho', 'rejeitada'].includes(n.situacao)) throw new ErroApp(409, 'Esta nota já saiu do rascunho.', { notaId: n.id });
    const v = await emissao.validar(p, n.rascunho);
    const amb = ambientesSefin[p.ambiente];
    return {
      nota: await resumoNota(repo, p, n, true),
      roteiro: roteiroEmissor({ prestador: p, nota: n, validacao: v }),
      // Pontos que a validação do app encontrou: o Emissor Nacional deve recusar os mesmos.
      avisos: v.erros.map((e) => ({ campo: e.campo, mensagem: e.mensagem, regra: e.regra })),
      emissorNacional: amb?.emissorNacional || null,
      emitente: { nome: p.nome, documento: p.documento, documentoFormatado: formatarDocumento(p.tipoDocumento, p.documento) },
      homologacao: p.ambiente === 'producao_restrita',
    };
  });

  // Mesmo cliente, valor e código de serviço: a nota do site é a do rascunho.
  const mesmaPrestacao = (a, b) => !!a && !!b && (a.tomador?.documento || '') === (b.tomador?.documento || '')
    && Number(a.valor) > 0 && Number(a.valor) === Number(b.valor) && a.cTribNac === b.cTribNac;
  // O rascunho era de uma substituta, mas a nota trazida saiu como nota comum: a original continua valendo.
  const avisoSubstituicao = (origem, dados) => (origem?.rascunho?.substituicao && !dados.rascunho.substituicao
    ? `Atenção: esta NFS-e foi emitida como nota nova, sem substituir a nº ${origem.rascunho.substituicao.nNfse || 'original'}. As duas estão valendo: cancele a original se ela não vale mais.` : null);

  // Sem certificado não há sincronização que avise: a substituta importada tira a original dos totais (senão as duas
  // somam), seja qual for a ordem em que os dois XML chegaram. Devolve o aviso para a pessoa.
  async function marcarSubstituidas(p, id, { naoConferida }) {
    if (!naoConferida) return null; // conferida: quem resolve é concluirConfirmada
    const nova = await repo.nota(p.id, id);
    // As duas direções, sempre: numa cadeia (A, B substitui A, C substitui B) a nota que chegou pode ser substituída por
    // uma já guardada e também substituir outra. Quem já foi substituída continua valendo como substituta.
    const guardadas = [];
    for (const situacao of ['emitida', 'cancelada']) guardadas.push(...await repo.listarNotas(p.id, { situacao, limite: 5000 }));
    const marcadas = [];
    for (const substituta of [guardadas.find((n) => n.rascunho?.substituicao?.chave === nova.chaveAcesso), nova]) {
      const original = substituta ? await emissao.concluirSubstituicao(substituta, { naoConferida }) : null;
      if (original) marcadas.push(`A NFS-e nº ${original.nNfse || ''} foi marcada como substituída pela nº ${substituta.nNfse || ''} e saiu dos totais.`);
    }
    if (!marcadas.length) return null;
    return `${marcadas.join(' ')} O app não conferiu isso com a Receita: confira na Consulta Pública.`;
  }

  // XML da NFS-e emitida no Emissor Nacional → histórico (com notaId, conclui aquele rascunho).
  app.post('/notas/importar', async (req) => {
    const p = exigirPrestador(req);
    let dados = await lerNfseImportada(req.body?.xml, { exigirAssinatura: !config.demo });
    if (dados.emitente?.documento !== p.documento) {
      throw new ErroApp(422, `Esta NFS-e foi emitida por ${dados.emitente ? `${dados.emitente.tipo} ${formatarDocumento(dados.emitente.tipo, dados.emitente.documento)}` : 'outro emitente'}, não pela empresa aberta (${formatarDocumento(p.tipoDocumento, p.documento)}).`);
    }
    const notaId = req.body?.notaId ? String(req.body.notaId) : null;
    // Um XML de testes não pode concluir um rascunho real (nem o contrário): a nota sumiria da fila sem ter sido emitida.
    if (notaId && dados.ambiente !== p.ambiente) {
      throw new ErroApp(422, dados.ambiente === 'producao'
        ? 'Este XML é de uma nota real (produção) e a empresa está no ambiente de testes. O rascunho continua como está. Para guardar essa nota, use "Importar XML" na tela Notas.'
        : 'Este XML é do ambiente de testes e não vale como nota fiscal. O rascunho continua como está: emita no Emissor Nacional oficial e envie o XML de lá.');
    }
    // A mesma DPS enviada pelo app e ainda sem confirmação: quem resolve é a verificação dela.
    const enviada = dados.idDps ? await repo.notaPorIdDps(p.id, dados.ambiente, dados.idDps) : null;
    if (enviada && enviada.id !== notaId && ['pendente', 'enviando'].includes(enviada.situacao)) {
      throw new ErroApp(409, 'Esta NFS-e é da nota que o app enviou e aguarda confirmação. Abra essa nota e toque em "Verificar situação".', { notaId: enviada.id });
    }
    // Com certificado disponível, a versão guardada é a oficial da Receita (não o arquivo enviado).
    let xml = req.body.xml;
    let conferida = false;
    const conf = await emissao.conferirNfse(p, dados.chaveAcesso);
    if (conf?.tipo === 'nao_encontrada') throw new ErroApp(422, 'A Receita não encontrou NFS-e com a chave deste arquivo. Confira se é o XML certo, baixado do Emissor Nacional.');
    // Com certificado, só entra o que a Receita confirmou: se ela não respondeu, nada é gravado.
    if (conf && conf.tipo !== 'ok') throw new ErroApp(503, 'A Receita não respondeu para conferir esta NFS-e. Nada foi gravado; tente de novo em alguns minutos.');
    if (conf?.tipo === 'ok') {
      const oficial = await lerNfseImportada(conf.nfseXml, { exigirAssinatura: false });
      if (oficial.chaveAcesso !== dados.chaveAcesso || oficial.emitente?.documento !== p.documento) throw new ErroApp(422, 'O XML enviado não corresponde à NFS-e registrada na Receita.');
      dados = oficial;
      xml = conf.nfseXml;
      conferida = true;
    }
    // Já importada sem conferência e agora conferida: atualiza para a versão oficial.
    const existente = await repo.notaPorChave(p.id, dados.chaveAcesso);
    // A sincronização trouxe a nota antes de a pessoa enviar o XML: ela herda os vínculos do rascunho, que sai da
    // lista (deixado ali, alguém o emitiria de novo). Só quando é mesmo a nota desse rascunho: um XML escolhido por
    // engano, de outra nota já guardada, não pode apagar um rascunho que ainda não foi emitido.
    const doRascunho = notaId && existente?.canal === 'sincronizada' && existente.situacao === 'emitida' ? await repo.nota(p.id, notaId) : null;
    if (doRascunho && ['rascunho', 'rejeitada'].includes(doRascunho.situacao) && mesmaPrestacao(doRascunho.rascunho, existente.rascunho)) {
      const vinculos = await manterVinculos(repo, p.id, doRascunho.rascunho, existente.rascunho);
      if (await repo.concluirComExistente(p.id, existente, doRascunho.id, { ...vinculos, clienteId: vinculos.clienteId || existente.rascunho?.clienteId || null })) {
        await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'nota.importada', entidade: 'nota', entidadeId: existente.id, detalhes: { rascunho: doRascunho.id, jaSincronizada: true }, ip: req.ip });
        return { nota: await resumoNota(repo, p, await repo.nota(p.id, existente.id), true), conferida: true, aviso: avisoSubstituicao(doRascunho, dados) };
      }
    }
    if (existente && conferida && existente.canal === 'emissor_nacional' && !existente.importadaConferida) {
      // Mantém só o vínculo com cliente e serviço salvos; o resto vem da versão oficial.
      const rascunhoOficial = await manterVinculos(repo, p.id, existente.rascunho, dados.rascunho);
      await repo.reconferirImportada(p.id, existente.id, { xml, nNfse: dados.nNfse, emitidaEm: dados.emitidaEm, rascunho: rascunhoOficial, ambiente: dados.ambiente });
      await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'nota.reconferida', entidade: 'nota', entidadeId: existente.id, ip: req.ip });
      return { nota: await resumoNota(repo, p, await repo.nota(p.id, existente.id), true), conferida: true, reconferida: true };
    }
    let rascunho = dados.rascunho;
    let atual = null;
    if (notaId) {
      atual = await repo.nota(p.id, notaId);
      if (!atual) throw naoEncontrado('Nota');
      // Rascunho para um cliente e XML de outro: quase sempre é o arquivo errado. Só segue se a pessoa confirmar.
      const salvo = atual.rascunho?.clienteId ? await repo.cliente(p.id, atual.rascunho.clienteId) : null;
      const esperado = String(atual.rascunho?.tomador?.documento || salvo?.documento || '');
      if (['rascunho', 'rejeitada'].includes(atual.situacao) && esperado && esperado !== String(dados.rascunho.tomador?.documento || '') && req.body?.confirmar !== true) {
        const doXml = dados.rascunho.tomador?.nome || (dados.rascunho.tomador?.documento ? 'outro cliente' : 'cliente sem CPF ou CNPJ');
        throw new ErroApp(409, `Este XML é de uma nota para ${doXml}, mas o rascunho é para ${atual.rascunho?.tomador?.nome || salvo?.nome || 'outro cliente'}. Confira se escolheu o arquivo certo.`, { codigo: 'TOMADOR_DIFERENTE' });
      }
      // O vínculo com o cliente e o serviço salvos só fica se forem os mesmos da nota emitida.
      rascunho = await manterVinculos(repo, p.id, atual.rascunho, dados.rascunho);
    }
    const id = await repo.registrarImportada(p.id, notaId, { ...dados, rascunho, xml, contexto: p, conferida });
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'nota.importada', entidade: 'nota', entidadeId: id, detalhes: { assinada: dados.assinatura?.presente ?? true, conferida }, ip: req.ip });
    if (rascunho.clienteId) await repo.marcarClienteUsado(p.id, rascunho.clienteId);
    // Conferida com a Receita: se ela substitui outra, a original sai dos totais; se já foi cancelada no portal, ela também.
    if (conferida) await emissao.concluirConfirmada(await repo.nota(p.id, id));
    const marcada = await marcarSubstituidas(p, id, { naoConferida: !conferida });
    if (dados.ambiente === 'producao') app.ctx.aoMudarNota(p.id); // vai para o OneDrive
    return { nota: await resumoNota(repo, p, await repo.nota(p.id, id), true), assinatura: dados.assinatura, conferida,
      aviso: [avisoSubstituicao(atual, dados), marcada].filter(Boolean).join(' ') || null };
  });

  // Cancelamento da NFS-e (evento e101101 na Receita). Definitivo: a tela confirma antes.
  app.post('/notas/:id/cancelar', async (req) => {
    const p = exigirPrestador(req);
    if (req.body?.confirmacao !== 'CANCELAR') throw new ErroApp(422, 'Confirme o cancelamento.');
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'cancelamento.solicitado', entidade: 'nota', entidadeId: req.params.id, ip: req.ip });
    const n = await emissao.cancelar(p, req.params.id, { cMotivo: String(req.body?.cMotivo ?? ''), xMotivo: req.body?.xMotivo });
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'nota.cancelada', entidade: 'nota', entidadeId: n.id, detalhes: { cMotivo: String(req.body?.cMotivo) }, ip: req.ip });
    return { nota: await resumoNota(repo, p, n, true) };
  });

  // Substituição: cria um rascunho igual ao da NFS-e emitida, ligado a ela. Ao emitir esse rascunho, a Receita
  // gera a nota nova e cancela a original (cancelamento por substituição).
  app.post('/notas/:id/substituir', async (req) => {
    const p = exigirPrestador(req);
    const o = await repo.nota(p.id, req.params.id);
    if (!o) throw naoEncontrado('Nota');
    if (o.situacao !== 'emitida' || !o.chaveAcesso) throw new ErroApp(409, 'Só dá para substituir uma NFS-e emitida.');
    conferirChaveSubstituida(o.chaveAcesso);
    const cMotivo = String(req.body?.cMotivo ?? '');
    const xMotivo = String(req.body?.xMotivo ?? '').replace(/\s+/g, ' ').trim();
    const erros = {};
    if (!MOTIVOS_SUBSTITUICAO[cMotivo]) erros.cMotivo = 'Escolha o motivo da substituição.';
    if (cMotivo === '99' && xMotivo.length < 15) erros.xMotivo = 'Explique o motivo com pelo menos 15 caracteres.';
    if (xMotivo && (xMotivo.length < 15 || xMotivo.length > 255)) erros.xMotivo = 'A descrição do motivo tem de 15 a 255 caracteres.';
    const recusado = caractereRecusado(xMotivo);
    if (recusado) erros.xMotivo = `O caractere "${recusado}" não é aceito pela Receita. Apague ou troque por texto comum.`;
    if (Object.keys(erros).length) throw invalido('Confira o pedido de substituição.', erros);
    const substituicao = { notaId: o.id, chave: o.chaveAcesso, nNfse: o.nNfse || null, cMotivo, xMotivo: xMotivo || null };
    // Já existe um rascunho substituindo esta nota: reaproveita (atualiza o motivo) em vez de criar outro.
    const aberto = await repo.rascunhoSubstituto(p.id, o);
    if (aberto) {
      await repo.atualizarRascunho(p.id, aberto.id, { ...aberto.rascunho, substituicao }, aberto.versao);
      return { nota: await resumoNota(repo, p, await repo.nota(p.id, aberto.id), true), reaproveitado: true };
    }
    // Nota emitida fora do app: parte do XML oficial (retenções, IBS/CBS…), e a pessoa confere os campos antes de emitir.
    let base = lerRascunho(o.rascunho);
    let naoCopiado = null;
    if (o.canal) {
      const { xml } = await xmlOficial(app.ctx, p, o);
      const oficial = await lerNfseImportada(xml, { exigirAssinatura: false, fonteOficial: true });
      if (oficial.naoReproduz.length) {
        throw new ErroApp(409, `Esta NFS-e tem ${new Intl.ListFormat('pt-BR').format(oficial.naoReproduz)}, que o Nota Sem Stress não emite. Substitua pelo Emissor Nacional para não perder esses dados.`, { codigo: 'SUBSTITUICAO_NAO_SUPORTADA' });
      }
      base = { ...lerRascunho(await manterVinculos(repo, p.id, o.rascunho, oficial.rascunho)), revisar: ['valor', 'descricao', 'tributacao'] };
      if (oficial.temInfoComplementar) naoCopiado = 'As informações complementares da nota original não são copiadas: se forem necessárias, inclua na descrição.';
    }
    const r = await comTomadorAtual(repo, p.id, { ...base, substituicao, ...(o.canal ? {} : { revisar: [] }) });
    const id = await repo.criarNota(p.id, r, { origemId: o.id });
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'substituicao.iniciada', entidade: 'nota', entidadeId: id, detalhes: { substitui: o.id, cMotivo }, ip: req.ip });
    return { nota: await resumoNota(repo, p, await repo.nota(p.id, id), true), naoCopiado };
  });

  // XML oficial da NFS-e (como devolvido pela Sefin Nacional).
  app.get('/notas/:id/xml', async (req, reply) => {
    const p = exigirPrestador(req);
    const atual = await repo.nota(p.id, req.params.id);
    if (!atual || !['emitida', 'cancelada'].includes(atual.situacao)) throw new ErroApp(404, 'XML disponível apenas para notas emitidas.');
    const { nota: n, xml } = await xmlOficial(app.ctx, p, atual);
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'nota.xml_baixado', entidade: 'nota', entidadeId: n.id, ip: req.ip });
    return reply.header('Content-Type', 'application/xml; charset=utf-8')
      // XML trazido pela pessoa e não conferido com a Receita: o nome do arquivo avisa.
      .header('Content-Disposition', `attachment; filename="${n.canal === 'emissor_nacional' && !n.importadaConferida ? 'NAO-CONFERIDA-' : ''}NFSe-${n.chaveAcesso}.xml"`).send(xml);
  });

  // A DPS que o app enviou e o evento de cancelamento que ele registrou: a prova do que foi pedido à Receita.
  async function baixarGuardado(req, reply, { ler, falta, nome, acao }) {
    const p = exigirPrestador(req);
    const n = await repo.nota(p.id, req.params.id);
    if (!n) throw naoEncontrado('Nota');
    const xml = await ler(n);
    if (!xml) throw new ErroApp(404, falta);
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao, entidade: 'nota', entidadeId: n.id, ip: req.ip });
    return reply.header('Content-Type', 'application/xml; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${nome}-${n.chaveAcesso || n.idDps}.xml"`).send(xml);
  }
  app.get('/notas/:id/dps.xml', async (req, reply) => baixarGuardado(req, reply, {
    ler: (n) => (n.canal ? null : repo.xmlDps(n.id)), falta: 'Esta nota não tem uma DPS enviada pelo app.', nome: 'DPS', acao: 'nota.dps_baixada' }));
  app.get('/notas/:id/cancelamento.xml', async (req, reply) => baixarGuardado(req, reply, {
    ler: (n) => n.cancelamento?.eventoXml, falta: 'O app não guardou o XML do cancelamento desta nota.', nome: 'Cancelamento', acao: 'nota.cancelamento_baixado' }));

  // DANFSe (NT 008) em PDF, gerado SÓ a partir do XML oficial da NFS-e.
  app.get('/notas/:id/danfse', async (req, reply) => {
    const p = exigirPrestador(req);
    const atual = await repo.nota(p.id, req.params.id);
    if (!atual || !['emitida', 'cancelada'].includes(atual.situacao)) throw new ErroApp(404, 'O DANFSe só existe para notas emitidas.');
    const { nota: n, xml } = await xmlOficial(app.ctx, p, atual);
    // No modo demonstração a Receita é simulada: o PDF leva a marca "SIMULAÇÃO".
    // XML que o app não conseguiu conferir com a Receita não vira DANFSe "limpo".
    const pdf = await gerarDanfse(xml, { marcaDagua: marcaDaguaDanfse(n) });
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: req.query?.preparo === '1' ? 'nota.danfse_preparado' : 'nota.danfse_baixado', entidade: 'nota', entidadeId: n.id, ip: req.ip });
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `${req.query?.baixar === '1' ? 'attachment' : 'inline'}; filename="DANFSe-${n.chaveAcesso}.pdf"`).send(pdf);
  });
}
