// Sincronização com o ADN (Ambiente de Dados Nacional da NFS-e). O ADN distribui por NSU tudo
// em que o CNPJ é parte. Daqui saem:
//  - as notas TOMADAS: NFS-e que fornecedores emitiram para a empresa;
//  - as notas EMITIDAS pela empresa fora do app (Emissor Nacional, outro sistema), que passam a
//    constar em "Notas" com o XML oficial;
//  - os cancelamentos das duas.
// Nada é enviado à Receita: é só leitura, com o certificado da empresa ou o do escritório (procuração).
import { XMLParser } from 'fast-xml-parser';
import { municipio } from './tabelas.js';
import { ErroApp } from '../util/erros.js';
import { config } from '../config.js';
import { lerNfseImportada, manterVinculos } from './assistida.js';
import { mesmaDps } from './conferencia.js';
import { chaveNfseValida } from '../util/documentos.js';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, htmlEntities: true });
const txt = (v) => (v === undefined || v === null ? null : String(typeof v === 'object' ? v['#text'] ?? '' : v).trim() || null);
const LOTES_POR_SINCRONIZACAO = 20;
const INTERVALO_MINIMO_MS = 60_000;
const CHAVES_POR_BUSCA = 5; // notas com a chave fora do padrão conferidas de novo a cada busca (uma consulta cada)
// Função com tempo máximo (300 s na Vercel): a busca de uma empresa pedida na tela também para antes.
const PRAZO_BUSCA_FUNCAO_MS = 240_000;
// Cancelamento, cancelamento por substituição, deferido por análise fiscal e de ofício (pelo município).
// O bloqueio de ofício (e305102) não cancela a nota.
const EVENTOS_CANCELAMENTO = ['e101101', 'e105102', 'e105104', 'e305101'];

// Antes de ir para o log: a resposta da Receita pode citar CNPJ (também com letras) ou CPF, com ou sem pontuação.
const mascararDocumentos = (s) => String(s)
  .replace(/[0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}\/?[0-9A-Z]{4}-?\d{2}/g, '***')
  .replace(/\d{3}\.\d{3}\.\d{3}-\d{2}/g, '***')
  .replace(/\d{11,14}/g, '***');

const documentoDe = (o) => (o?.CNPJ ? { tipo: 'CNPJ', documento: txt(o.CNPJ) } : o?.CPF ? { tipo: 'CPF', documento: txt(o.CPF) } : o?.NIF ? { tipo: 'NIF', documento: txt(o.NIF) } : null);

// Resumo de uma NFS-e (qualquer emitente) a partir do XML oficial.
export function resumoNfse(xml) {
  const inf = parser.parse(xml)?.NFSe?.infNFSe;
  if (!inf) return null;
  const dps = inf.DPS?.infDPS || {};
  const emit = inf.emit || {};
  const toma = dps.toma || {};
  const vServ = txt(dps.valores?.vServPrest?.vServ);
  const tpRet = txt(dps.valores?.trib?.tribMun?.tpRetISSQN);
  const cTribNac = txt(dps.serv?.cServ?.cTribNac);
  const local = txt(dps.serv?.locPrest?.cLocPrestacao) || txt(dps.cLocEmi);
  return {
    chaveAcesso: String(inf['@Id'] || '').replace(/^NFS/, ''),
    nNfse: txt(inf.nNFSe),
    emitidaEm: txt(inf.dhProc) || txt(dps.dhEmi),
    competencia: txt(dps.dCompet),
    valor: vServ ? Number(vServ).toFixed(2) : null,
    valorLiquido: txt(inf.valores?.vLiq) ? Number(txt(inf.valores.vLiq)).toFixed(2) : null,
    issRetido: !!tpRet && tpRet !== '1',
    tomador: documentoDe(toma),
    resumo: {
      emitente: { ...(documentoDe(emit) || documentoDe(dps.prest) || {}), nome: txt(emit.xNome) || txt(dps.prest?.xNome) },
      descricao: (txt(dps.serv?.cServ?.xDescServ) || '').slice(0, 2000),
      cTribNac, servico: txt(inf.xTribNac),
      localPrestacao: municipio(local) || (txt(inf.xLocPrestacao) ? { nome: txt(inf.xLocPrestacao) } : null),
      vIss: txt(inf.valores?.vISSQN),
    },
  };
}

// Evento de cancelamento: devolve a chave da NFS-e cancelada (ou null).
export function chaveCancelada(xml) {
  const doc = parser.parse(xml);
  const ped = doc?.evento?.infEvento?.pedRegEvento?.infPedReg || doc?.pedRegEvento?.infPedReg;
  if (!ped || !EVENTOS_CANCELAMENTO.some((e) => ped[e] !== undefined)) return null;
  return txt(ped.chNFSe);
}

const esperar = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });

// `registrar`: recebe os eventos de auditoria (nota trazida da Receita, nota cancelada no portal).
// `pausaEntreEmpresasMs`: intervalo entre empresas nas buscas em lote (o ADN limita o consumo).
// `intervaloMinimoMs`: tempo mínimo entre duas buscas da mesma empresa.
export function criarServicoTomadas({ repo, emissao, registrar = () => {}, aoMudarNota = () => {}, pausaEntreEmpresasMs = 1500, intervaloMinimoMs = INTERVALO_MINIMO_MS }) {
  const emAndamento = new Map();
  const ultimaTentativa = new Map();

  // NFS-e em que a empresa é a EMITENTE. Entra em "Notas" se ainda não estiver lá.
  async function registrarEmitida(prestador, xml) {
    let dados;
    try { dados = await lerNfseImportada(xml, { exigirAssinatura: false, fonteOficial: true }); } catch { return 'ilegivel'; }
    if (dados.emitente?.documento !== prestador.documento || dados.ambiente !== prestador.ambiente) return 'ignorada';
    const existente = await repo.notaPorChave(prestador.id, dados.chaveAcesso);
    if (existente) {
      // XML que a pessoa trouxe quando a empresa não tinha certificado: agora vale a versão da Receita.
      if (existente.situacao === 'emitida' && existente.canal === 'emissor_nacional' && !existente.importadaConferida) {
        await repo.reconferirImportada(prestador.id, existente.id, { xml, nNfse: dados.nNfse, emitidaEm: dados.emitidaEm, ambiente: dados.ambiente,
          rascunho: await manterVinculos(repo, prestador.id, existente.rascunho, dados.rascunho) });
        await registrar({ usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'nota.reconferida', entidade: 'nota', entidadeId: existente.id, detalhes: { origem: 'sincronizacao' } });
        return 'conferida';
      }
      return 'existente';
    }
    // DPS que o próprio app enviou (pendente de confirmação, por exemplo): quem conclui essa nota é a
    // verificação dela, que consulta a Receita antes de qualquer reenvio. Aqui não se cria uma segunda.
    // Só vale se for mesmo a DPS do app: outro sistema da empresa pode ter usado a mesma série e o mesmo
    // número, e essa nota (que não é a do app) entra normalmente como emitida fora do app.
    const doApp = dados.idDps ? await repo.notaPorIdDps(prestador.id, dados.ambiente, dados.idDps) : null;
    if (doApp && mesmaDps(await repo.xmlDps(doApp.id), xml) !== false) return 'do_app';
    const documento = dados.rascunho.tomador?.documento;
    const cliente = documento ? await repo.clientePorDocumento(prestador.id, documento) : null;
    // Na lista, a nota entra na data em que a Receita a autorizou, e não como se fosse de agora.
    const instante = new Date(dados.emitidaEm || '');
    const id = await repo.registrarImportada(prestador.id, null, { ...dados, rascunho: { ...dados.rascunho, clienteId: cliente?.id || null }, xml, contexto: prestador, conferida: true, canal: 'sincronizada',
      ...(Number.isNaN(instante.getTime()) || instante > new Date() ? {} : { atualizadaEm: instante.toISOString() }) });
    await registrar({ usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'nota.sincronizada', entidade: 'nota', entidadeId: id });
    return 'nova';
  }

  // `ateMs`: horário-limite de quem chamou (tarefa agendada ou função com tempo máximo).
  async function executar(prestador, { ateMs = config.serverless ? Date.now() + PRAZO_BUSCA_FUNCAO_MS : Infinity } = {}) {
    const ambiente = prestador.ambiente;
    const tentativa = await repo.registrarTentativaAdn(prestador.id, ambiente, prestador.documento); // antes de ler a posição
    let { ultimoNsu, leitura } = await repo.distribuicao(prestador.id, ambiente, prestador.documento);
    // Fila lida por uma versão que só guardava as tomadas: relê desde o início, uma única vez, para
    // trazer as notas que a empresa emitiu fora do app (as tomadas já guardadas não se repetem).
    // Versão 3: CNPJ com letras. As notas que ele emitiu fora do app eram puladas (a chave de acesso também tem letras).
    // Versão 4: o cancelamento de ofício (e305101) era ignorado; todas as filas são relidas uma vez.
    // Versão 5: chave no formato do leiaute 1.02 (letras no fim, desde 08/12/2026). As notas emitidas fora do app com ela eram puladas.
    const versaoLeitura = 5;
    if (leitura < versaoLeitura && await repo.reiniciarLeitura(prestador.id, ambiente, prestador.documento, versaoLeitura)) ultimoNsu = 0;
    const resultado = { novas: 0, canceladas: 0, emitidas: 0, emitidasCanceladas: 0, ilegiveis: 0, lidos: 0 };
    // `incompleta`: parou antes do fim da fila; as telas não podem dar a busca como completa.
    let incompleta = false;
    let chavesCorrigidas = await repo.aceitarChaves(prestador.id, chaveNfseValida);
    let duracao = 0;
    for (let lote = 0; lote < LOTES_POR_SINCRONIZACAO; lote++) {
      // Sem folga para mais um lote: a posição já está gravada e a próxima busca continua daqui.
      if (lote > 0 && Date.now() + duracao > ateMs) { incompleta = true; break; }
      const inicioLote = Date.now();
      const r = await emissao.distribuirDfe(prestador, ultimoNsu);
      await repo.registrarChamada(null, 'distribuicao_dfe', { http: r.http, tipo: r.tipo, ms: r.ms, erros: r.erros?.length ? r.erros : undefined, detalhe: r.detalhe });
      if (r.tipo !== 'ok') {
        // Diagnóstico nos logs do servidor: código HTTP e começo da resposta da Receita (o CNPJ é mascarado).
        console.warn(`[receita] distribuição DF-e (${ambiente}): ${r.detalhe || r.tipo} ${mascararDocumentos(r.corpo || r.erros?.map((e) => `${e.codigo} ${e.descricao}`).join('; ') || '').slice(0, 300)}`.trim());
        if (lote === 0) {
          // Com resposta da Receita, mostra o motivo dela (ex.: procuração não vigente); sem resposta, pede para tentar depois.
          const motivo = r.erros?.find((e) => e.descricao)?.descricao;
          const naoAutorizada = r.http === 401 || r.http === 403;
          const dica = prestador.usaProcuracao ? ' Confira se a procuração eletrônica NFS-e desta empresa para o escritório está vigente.' : '';
          // Instabilidade ou excesso de pedidos não é recusa: não marca a empresa nem culpa a procuração.
          if (r.http >= 500 || r.http === 408 || r.http === 429) {
            throw new ErroApp(502, `A Receita não conseguiu responder agora (código ${r.http}). Tente novamente em alguns minutos.`, { erros: r.erros || [], http: r.http, detalhe: r.detalhe || null });
          }
          // A recusa fica guardada: as telas avisam que a empresa precisa de atenção até uma consulta dar certo.
          if (motivo || naoAutorizada) await repo.registrarRecusaDistribuicao(prestador.id, ambiente, prestador.documento, motivo || 'A Receita não autorizou a consulta com este certificado.', r.certificadoDocumento);
          throw new ErroApp(502, motivo ? `A Receita recusou a consulta das notas: ${motivo}${dica}`
            : naoAutorizada ? `A Receita não autorizou a consulta das notas com este certificado.${dica}`
              : r.http ? `A Receita recusou a consulta das notas (código ${r.http}). Tente novamente em alguns minutos; se continuar, envie este código ao suporte.`
                : `Não foi possível falar com a Receita para consultar as notas (${r.detalhe || 'sem resposta'}). Tente novamente em alguns minutos.`, { erros: r.erros || [], http: r.http ?? null, detalhe: r.detalhe || null });
        }
        incompleta = true;
        break;
      }
      let maior = ultimoNsu;
      // Documentos que não deu para ler: a fila segue, mas a pessoa e o suporte ficam sabendo quais foram.
      const ilegiveis = [];
      for (const d of r.documentos) {
        maior = Math.max(maior, d.nsu);
        if (!d.xml) { ilegiveis.push(d.nsu); continue; }
        resultado.lidos += 1;
        if (d.tipoDocumento.includes('EVENTO') || /<(\w+:)?evento[\s>]/.test(d.xml)) {
          // Evento malformado não pode travar a fila: segue para o próximo NSU.
          let chave = null;
          try { chave = chaveCancelada(d.xml); } catch { chave = null; }
          // Todo evento da NFS-e cita a chave da nota: sem ela, o documento não foi entendido.
          if (!chave && !/<(\w+:)?chNFSe>[^<]+</.test(d.xml)) ilegiveis.push(d.nsu);
          if (!chave) continue;
          if (await repo.cancelarTomada(prestador.id, ambiente, chave)) resultado.canceladas += 1;
          // Nota da própria empresa cancelada no portal: sai dos totais e fica no histórico como cancelada.
          else if (await repo.cancelarEmitida(prestador.id, chave)) {
            resultado.emitidasCanceladas += 1;
            await registrar({ usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'nota.cancelada_no_portal', entidade: 'nota', entidadeId: (await repo.notaPorChave(prestador.id, chave))?.id });
          } else if (!await repo.notaPorChave(prestador.id, chave)) {
            // Nota que o app ainda não conhece (ex.: envio pendente de confirmação): fica anotado para quando ela aparecer.
            await repo.anotarCancelamento(prestador.id, chave);
          }
          continue;
        }
        let n;
        try { n = resumoNfse(d.xml); } catch { n = null; }
        // A chave é o identificador do XML. Se ele veio vazio ou fora do padrão, vale a que a Receita manda junto do documento.
        if (n && !chaveNfseValida(n.chaveAcesso)) {
          // Este mesmo documento (NSU) já guardado com a irregular, porque a fila foi relida: só troca a chave, sem criar outra.
          // Só o identificador igual não basta: ele pode se repetir em notas diferentes.
          const antiga = chaveNfseValida(d.chaveAcesso) && n.chaveAcesso ? await repo.tomadaPorChave(prestador.id, ambiente, n.chaveAcesso, d.nsu) : null;
          if (antiga && await usarChaveOficial(prestador, ambiente, antiga, d.chaveAcesso)) { chavesCorrigidas += 1; continue; }
          if (chaveNfseValida(d.chaveAcesso)) n.chaveAcesso = d.chaveAcesso; else n.chaveIrregular = 2;
        }
        if (!n?.chaveAcesso) { ilegiveis.push(d.nsu); continue; }
        // A empresa é a tomadora: nota recebida de um fornecedor.
        if (n.tomador?.documento === prestador.documento) {
          if (await repo.salvarTomada(prestador.id, ambiente, { ...n, nsu: d.nsu, xml: d.xml })) resultado.novas += 1;
          // Sem chave válida, e o identificador já é de outra nota: não dá para guardar as duas. Fica registrado, não some calado.
          else if (n.chaveIrregular && !await repo.tomadaPorChave(prestador.id, ambiente, n.chaveAcesso, d.nsu)) ilegiveis.push(d.nsu);
        } else if (n.resumo.emitente?.documento === prestador.documento) {
          // A empresa é a emitente: nota emitida por ela (pelo app ou fora dele).
          const situacao = await registrarEmitida(prestador, d.xml);
          if (situacao === 'nova') resultado.emitidas += 1;
          if (situacao === 'ilegivel') ilegiveis.push(d.nsu);
        }
      }
      if (ilegiveis.length) {
        resultado.ilegiveis += ilegiveis.length;
        console.warn(`[receita] distribuição DF-e (${ambiente}): documentos ilegíveis, NSU ${ilegiveis.join(', ')}`);
        await registrar({ usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'distribuicao.documento_ilegivel', entidade: 'distribuicao', detalhes: { ambiente, nsus: ilegiveis } });
      }
      // Backup restaurado (ou outra busca começada) no meio desta: a próxima continua da posição que está gravada.
      if (!await repo.gravarDistribuicao(prestador.id, ambiente, prestador.documento, maior, tentativa, r.certificadoDocumento)) { incompleta = true; break; }
      if (maior <= ultimoNsu || r.documentos.length < 50) break;
      ultimoNsu = maior;
      duracao = Date.now() - inicioLote;
      if (lote === LOTES_POR_SINCRONIZACAO - 1) incompleta = true;
    }
    chavesCorrigidas += await acharChaves(prestador, ambiente, ateMs);
    // Nota nova, cancelada ou com a chave corrigida: a cópia para o OneDrive começa sozinha.
    if (ambiente === 'producao' && (resultado.novas || resultado.canceladas || resultado.emitidas || resultado.emitidasCanceladas || chavesCorrigidas)) aoMudarNota(prestador.id);
    // O CPF/CNPJ de quem consultou é só para conferência interna: não sai na resposta da rota.
    const { certificado, ...posicao } = await repo.distribuicao(prestador.id, ambiente, prestador.documento);
    return { ...resultado, incompleta, ...posicao };
  }

  // Tomadas guardadas com a chave fora do padrão (o app usava só o identificador do XML): lê de novo o documento na Receita, pelo
  // NSU dele, e fica com a chave oficial que vem junto. Se nem ela servir, a nota não é procurada outra vez.
  async function acharChaves(prestador, ambiente, ateMs) {
    let corrigidas = 0;
    for (const t of await repo.tomadasComChaveIrregular(prestador.id, ambiente, CHAVES_POR_BUSCA)) {
      if (Date.now() + 15_000 > ateMs) break;
      const r = await emissao.distribuirDfe(prestador, t.nsu - 1).catch(() => null);
      if (r?.tipo !== 'ok') break; // a Receita não respondeu: fica para a próxima busca
      const d = r.documentos.find((x) => x.nsu === t.nsu);
      let doXml = null;
      try { doXml = resumoNfse(d?.xml)?.chaveAcesso; } catch { /* documento ilegível */ }
      // Tem de ser o mesmo documento: mesmo NSU e o mesmo identificador irregular.
      const certa = d && doXml === t.chave && chaveNfseValida(d.chaveAcesso) ? d.chaveAcesso : null;
      if (certa && await usarChaveOficial(prestador, ambiente, t.id, certa)) corrigidas++; else await repo.marcarChaveIrregular(prestador.id, t.id, 2);
    }
    return corrigidas;
  }
  async function usarChaveOficial(prestador, ambiente, id, chave) {
    if (!await repo.corrigirChaveTomada(prestador.id, ambiente, id, chave)) return false;
    // Cancelamento que chegou citando a chave certa, quando a nota ainda estava com a outra.
    if (await repo.cancelamentoVisto(prestador.id, chave)) await repo.cancelarTomada(prestador.id, ambiente, chave);
    await registrar({ usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'tomada.chave_corrigida', entidade: 'tomada', entidadeId: id });
    return true;
  }

  // Uma sincronização por empresa por vez, e no máximo uma por minuto (o ADN limita o consumo).
  // Quem chega com uma busca já em andamento recebe o mesmo resultado (e o prazo de quem a começou).
  async function sincronizar(prestador, opcoes) {
    const chave = `${prestador.id}:${prestador.ambiente}`;
    if (emAndamento.has(chave)) return emAndamento.get(chave);
    const anterior = ultimaTentativa.get(chave);
    if (anterior && Date.now() - anterior < intervaloMinimoMs) {
      throw new ErroApp(429, 'As notas desta empresa acabaram de ser consultadas na Receita. Aguarde um minuto para buscar de novo.');
    }
    ultimaTentativa.set(chave, Date.now());
    const p = executar(prestador, opcoes)
      // Sem certificado (409) ou com certificado vencido ou de outro CNPJ (403) nada chegou ao ADN: não conta como consulta.
      // A resposta da Receita nunca vem com esses status (vira 502).
      .catch((e) => { if (e instanceof ErroApp && (e.status === 409 || e.status === 403)) ultimaTentativa.delete(chave); throw e; })
      .finally(() => emAndamento.delete(chave));
    emAndamento.set(chave, p);
    return p;
  }

  // Quem está há mais tempo sem consulta (ou nunca foi consultada) vem primeiro; empate, a ordem recebida.
  const porTempoSemConsulta = (empresas, ultimas) => [...empresas].sort((a, b) => (ultimas.get(a.id) || '').localeCompare(ultimas.get(b.id) || ''));

  // ---------- todas as empresas de uma conta (escritório com procuração) ----------
  // Roda em segundo plano, uma empresa por vez; a tela acompanha pelo andamento.
  const lotes = new Map();
  const situacaoLote = (usuarioId) => ({ ...(lotes.get(usuarioId) || { emAndamento: false, total: 0, feitas: 0, faltaram: 0, tomadas: 0, emitidas: 0, canceladas: 0, ilegiveis: 0, incompletas: 0, falharam: 0, falhas: [], iniciadaEm: null, terminadaEm: null }) });
  // `aguardar`: espera a busca terminar antes de responder (servidor sem processo contínuo, como a Vercel:
  // o andamento em memória não sobrevive entre chamadas, então a resposta já traz o resultado final).
  // `ateMs`: horário-limite nesse caso (a função tem tempo máximo); o que sobrar fica para a busca automática.
  // Começa por quem está há mais tempo sem consulta: numa conta grande, ninguém fica sempre de fora.
  async function iniciarLote(usuarioId, { aguardar = false, ateMs = Infinity } = {}) {
    if (lotes.get(usuarioId)?.emAndamento) return situacaoLote(usuarioId);
    const empresas = porTempoSemConsulta(await repo.prestadoresComCertificado(usuarioId), await repo.ultimasConsultasAdn());
    const agora = new Date().toISOString();
    const lote = { emAndamento: empresas.length > 0, total: empresas.length, feitas: 0, faltaram: 0, tomadas: 0, emitidas: 0, canceladas: 0, ilegiveis: 0, incompletas: 0, falharam: 0, falhas: [], iniciadaEm: agora, terminadaEm: empresas.length ? null : agora };
    lotes.set(usuarioId, lote);
    const execucao = (async () => {
      try {
        for (const [i, p] of empresas.entries()) {
          if (Date.now() > ateMs) { lote.faltaram = empresas.length - i; break; }
          try {
            const r = await sincronizar(p, { ateMs });
            lote.tomadas += r.novas; lote.emitidas += r.emitidas; lote.canceladas += r.canceladas + r.emitidasCanceladas;
            lote.ilegiveis += r.ilegiveis; lote.incompletas += r.incompleta ? 1 : 0;
          } catch (e) {
            // Consultada há menos de um minuto: já está em dia, não é falha.
            if (!(e instanceof ErroApp && e.status === 429)) {
              // A lista mostra as 50 primeiras; `falharam` conta todas.
              lote.falharam += 1;
              if (lote.falhas.length < 50) lote.falhas.push({ empresa: p.nome || 'Empresa sem nome', motivo: e instanceof ErroApp ? e.message : 'Não foi possível consultar a Receita.' });
            }
          }
          lote.feitas += 1;
          if (i < empresas.length - 1 && pausaEntreEmpresasMs) await esperar(pausaEntreEmpresasMs);
        }
      } finally {
        // Aconteça o que acontecer, a busca não fica "em andamento" para sempre.
        lote.emAndamento = false;
        lote.terminadaEm = new Date().toISOString();
      }
    })().catch(() => {});
    if (aguardar) await execucao;
    return situacaoLote(usuarioId);
  }

  // Tarefa periódica do servidor (de hora em hora): todas as empresas com certificado válido, uma por vez.
  // Falhas não param a fila. Rodízio: começa por quem está há mais tempo sem consulta (ou nunca foi consultada),
  // então, com tempo-limite, nenhuma empresa fica sempre no fim da fila.
  // `ateMs`: horário-limite (tarefa agendada com tempo máximo de execução); o que sobrar fica para a próxima.
  // `recenteMs`: pula a empresa consultada há menos que isso (busca manual há pouco, ou duas rodadas seguidas).
  let rodandoTodas = false;
  async function sincronizarTodas({ ateMs = Infinity, recenteMs = 0 } = {}) {
    const r = { total: 0, empresas: 0, emDia: 0, falhas: 0, faltaram: 0, tomadas: 0, emitidas: 0, canceladas: 0, ilegiveis: 0, incompletas: 0 };
    if (rodandoTodas) return { ...r, emAndamento: true };
    rodandoTodas = true;
    try {
      const lista = porTempoSemConsulta(await repo.prestadoresComCertificado(), await repo.ultimasConsultasAdn());
      r.total = lista.length;
      for (const [i, p] of lista.entries()) {
        if (Date.now() > ateMs) { r.faltaram = lista.length - i; break; }
        if (recenteMs) {
          // Confere de novo na hora: outra rodada (ou o usuário) pode ter acabado de consultar.
          const d = await repo.distribuicao(p.id, p.ambiente, p.documento);
          const ultima = [d.sincronizadoEm, d.recusadaEm].filter(Boolean).sort().at(-1);
          if (ultima && Date.now() - Date.parse(ultima) < recenteMs) { r.emDia += 1; continue; }
        }
        try {
          const x = await sincronizar(p, { ateMs });
          r.empresas += 1;
          r.tomadas += x.novas || 0; r.emitidas += x.emitidas || 0; r.canceladas += (x.canceladas || 0) + (x.emitidasCanceladas || 0);
          r.ilegiveis += x.ilegiveis || 0; r.incompletas += x.incompleta ? 1 : 0;
        } catch (e) {
          // Consultada há menos de um minuto: já está em dia, não é falha.
          if (e instanceof ErroApp && e.status === 429) r.emDia += 1; else r.falhas += 1;
        }
        if (pausaEntreEmpresasMs && i < lista.length - 1) await esperar(pausaEntreEmpresasMs);
      }
    } finally { rodandoTodas = false; }
    return r;
  }

  return { sincronizar, iniciarLote, situacaoLote, sincronizarTodas };
}
