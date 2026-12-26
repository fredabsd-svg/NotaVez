// Cópia das notas no OneDrive da conta (Microsoft Graph). De hora em hora (e no "Enviar agora"), para todas as empresas
// da conta, os XML e PDF que ainda não foram copiados vão para:
//
//   <Nota Sem Stress>/<Empresa - CNPJ>/<NF-e Entrada | NF-e Saída | NFS-e Prestadas | NFS-e Tomadas | NFC-e Emitidas |
//   CT-e Emitidos | NFCom Emitidas>/<AAAA-MM>/<arquivos>
//
// - Só notas do ambiente de PRODUÇÃO (notas de teste não têm validade e não vão para a pasta do escritório).
// - Mês: competência (NFS-e) ou data de emissão escrita no XML (as demais).
// - NF-e em que a empresa não é a destinatária (transportadora, autXML) não é entrada dela: fica fora.
// - Cada arquivo é gravado com "substituir": reenviar nunca duplica. Uma nota cancelada depois do envio é enviada de
//   novo (o PDF passa a ter a marca CANCELADA). Na NF-e cancelada pelo emitente, vai junto um arquivo com CANCELADA no
//   nome (o evento). O arquivo que falha é tentado de novo com espera cada vez maior.
// - O app só GRAVA nas pastas dele; não lê nem apaga nada do OneDrive.
import { agora } from '../db/banco.js';
import { cifrar, decifrar, decifrarJson } from '../security/cripto.js';
import { auditar } from '../security/auditoria.js';
import { gerarDanfse } from '../fiscal/danfse/index.js';
import { marcaDaguaDanfse } from '../routes/notas.js';
import { falhaGeralAcbr } from '../nfe/recebidas.js';
import { mesBrasilia, mesDaEmissao } from '../nfe/xml.js';
import { ErroApp } from '../util/erros.js';
import { proximaTentativa } from '../util/espera.js';
import { config } from '../config.js';

export const PASTAS_TIPO = { nfe_entrada: 'NF-e Entrada', nfe_saida: 'NF-e Saída', nfse_prestada: 'NFS-e Prestadas', nfse_tomada: 'NFS-e Tomadas',
  nfce: 'NFC-e Emitidas', cte: 'CT-e Emitidos', nfcom: 'NFCom Emitidas' };
// Notas emitidas pelo app direto na SEFAZ: modelo, chave em PASTAS_TIPO e nome no arquivo.
const EMITIDAS_NA_SEFAZ = [['55', 'nfe_saida', 'NF-e'], ['65', 'nfce', 'NFC-e'], ['57', 'cte', 'CT-e'], ['62', 'nfcom', 'NFCom']];
const GRAPH = 'https://graph.microsoft.com/v1.0';
const LOTE_POR_EMPRESA = 200; // itens lidos por vez de cada tipo (o resto fica para a rodada seguinte)

// Nome válido no OneDrive: sem \ / : * ? " < > | # %, sem espaço ou ponto no fim, até 120 caracteres.
export function nomeSeguro(s, padrao = 'Sem nome') {
  const t = String(s || '').normalize('NFC').replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120).trim();
  return t || padrao;
}
const mesDe = (iso) => (/^\d{4}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 7) : 'sem-data');
// Pasta da empresa: nome e CNPJ. Nome comprido é cortado antes, para o CNPJ sair inteiro (matriz e filial têm o mesmo nome).
export const pastaDaEmpresa = (nome, documento) => {
  const doc = String(documento).replace(/\W/g, '');
  return nomeSeguro(`${String(nome || 'Empresa').slice(0, 117 - doc.length)} - ${doc}`);
};
const caminhoUrl = (partes) => partes.map((p) => encodeURIComponent(p)).join('/');
// DANFE seguidos sem resposta da ACBr até deixar os demais para a próxima rodada (um só pode ser problema daquela nota).
const DANFES_SEM_RESPOSTA = 3;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
// Erro do banco (código SQLSTATE) não vai cru para a tela.
const mensagemDaFalha = (e) => (/^[0-9A-Z]{5}$/.test(e?.code || '') ? 'A cópia parou por um problema no servidor. Ela continua na próxima rodada.' : e?.message || 'Falha ao copiar para o OneDrive.');

export function criarOneDrive({ db, repo, oauth, nfeRecebidas, dfe, fetch: buscar = (...a) => globalThis.fetch(...a) }) {
  const disponivel = () => oauth.disponivel('onedrive');
  const linha = (usuarioId) => db.get('SELECT * FROM onedrive_config WHERE usuario_id = ?', usuarioId);

  async function estado(usuarioId) {
    const l = await linha(usuarioId);
    const d = l ? decifrarJson(l.dados_cifrados) : null;
    const enviados = l ? await db.all(`SELECT e.origem, COUNT(*)::int AS n FROM onedrive_envios e JOIN prestadores p ON p.id = e.prestador_id
      WHERE p.usuario_id = ? AND e.situacao IS NOT NULL GROUP BY e.origem`, usuarioId) : [];
    // Falharam e esperam nova tentativa (no máximo um dia; os parados há mais de dois são de notas que saíram da conta).
    const aguardando = l ? (await db.get(`SELECT COUNT(*)::int AS n FROM onedrive_envios e JOIN prestadores p ON p.id = e.prestador_id
      WHERE p.usuario_id = ? AND e.proxima_em > ?`, usuarioId, new Date(Date.now() - 2 * 86_400_000).toISOString())).n : 0;
    return {
      disponivel: disponivel(),
      conectado: !!l,
      ativo: !!l?.ativo,
      conta: d?.conta || null, nome: d?.nome || null,
      pastaRaiz: l?.pasta_raiz || 'Nota Sem Stress',
      conectadoEm: l?.conectado_em || null,
      ultimaExportacaoEm: l?.ultima_exportacao_em || null,
      ultimoErro: l?.ultimo_erro_cifrado ? decifrar(l.ultimo_erro_cifrado) : null,
      ultimoErroEm: l?.ultimo_erro_em || null,
      enviados: Object.fromEntries(Object.keys(PASTAS_TIPO).map((k) => [k, Number(enviados.find((x) => x.origem === k)?.n || 0)])),
      aguardando: Number(aguardando),
      pastas: PASTAS_TIPO,
    };
  }

  // Para o aviso do Início: a cópia não está ligada, ou parou. Pausada pela pessoa não é problema.
  const PARADA_MS = 24 * 3600_000;
  async function situacao(usuarioId) {
    if (!disponivel()) return null;
    const l = await linha(usuarioId);
    if (!l) return { estado: 'desconectado' };
    if (!l.ativo) return null;
    if (l.ultimo_erro_cifrado && /[Cc]onecte de novo/.test(decifrar(l.ultimo_erro_cifrado))) return { estado: 'reconectar' };
    const ultima = Date.parse(l.ultima_exportacao_em || l.conectado_em);
    return Date.now() - ultima > PARADA_MS ? { estado: 'parada', desde: l.ultima_exportacao_em || l.conectado_em } : null;
  }

  async function conectar(usuarioId, { conta, nome, refreshToken }, ip = null) {
    // A linha da conexão fica travada até o fim, e cada comando vê o que já foi confirmado (READ COMMITTED): o arquivo que a
    // cópia em andamento registrar ou entra antes, e é apagado aqui, ou espera, e não entra (ver `registrar`).
    await db.transacao(async () => {
      const atual = await db.get('SELECT * FROM onedrive_config WHERE usuario_id = ? FOR UPDATE', usuarioId);
      // Outra conta Microsoft (ou uma conexão nova): nada do que já foi copiado está neste OneDrive, então tudo é enviado.
      if (!atual || decifrarJson(atual.dados_cifrados)?.conta !== conta) {
        await db.run('DELETE FROM onedrive_envios WHERE prestador_id IN (SELECT id FROM prestadores WHERE usuario_id = ?)', usuarioId);
      }
      // A cópia que estiver em andamento com a conexão anterior para no próximo arquivo (ver `registrar`).
      await db.run(`INSERT INTO onedrive_config (usuario_id, dados_cifrados, conectado_em, atualizado_em) VALUES (?,?,?,?)
        ON CONFLICT (usuario_id) DO UPDATE SET dados_cifrados = EXCLUDED.dados_cifrados, ativo = 1, conectado_em = EXCLUDED.conectado_em, exportando_ate = NULL,
        ultimo_erro_cifrado = NULL, ultimo_erro_em = NULL, atualizado_em = EXCLUDED.atualizado_em`,
      usuarioId, cifrar({ conta, nome, refreshToken }), agora(), agora());
    }, { isolamento: 'READ COMMITTED' });
    await auditar(db, { usuarioId, acao: 'onedrive.conectado', ip });
  }

  async function configurar(usuarioId, { pastaRaiz, ativo } = {}, ip = null) {
    const l = await linha(usuarioId);
    if (!l) throw new ErroApp(409, 'Conecte o OneDrive primeiro.');
    const pasta = pastaRaiz === undefined ? l.pasta_raiz : nomeSeguro(pastaRaiz, 'Nota Sem Stress');
    await db.run('UPDATE onedrive_config SET pasta_raiz = ?, ativo = ?, atualizado_em = ? WHERE usuario_id = ?', pasta, ativo === undefined ? l.ativo : (ativo ? 1 : 0), agora(), usuarioId);
    await auditar(db, { usuarioId, acao: 'onedrive.configurado', ip, detalhes: { ativo: ativo === undefined ? !!l.ativo : !!ativo } });
    return estado(usuarioId);
  }

  async function desconectar(usuarioId, ip = null) {
    await db.run('DELETE FROM onedrive_config WHERE usuario_id = ?', usuarioId);
    await auditar(db, { usuarioId, acao: 'onedrive.desconectado', ip });
  }

  // ------------------------------------------------------------------ Graph
  async function tokenDe(l, { renovar = false } = {}) {
    const d = decifrarJson(l.dados_cifrados);
    const { accessToken, refreshToken } = await oauth.acesso({ tipo: 'onedrive', refreshToken: d.refreshToken }, { renovar });
    // A Microsoft troca o refresh token a cada renovação: guarda o novo antes de usar (se a conexão ainda for a mesma).
    if (refreshToken) {
      l.dados_cifrados = cifrar({ ...d, refreshToken });
      await db.run('UPDATE onedrive_config SET dados_cifrados = ?, atualizado_em = ? WHERE usuario_id = ? AND conectado_em = ?', l.dados_cifrados, agora(), l.usuario_id, l.conectado_em);
    }
    return accessToken;
  }
  // Acesso de uma rodada: o token vencido no meio dela é renovado uma vez.
  const abrirSessao = async (l) => ({ token: await tokenDe(l), renovado: false, renovar: () => tokenDe(l, { renovar: true }) });

  class ErroOneDrive extends Error {
    constructor(mensagem, { parar = false, reconectar = false } = {}) { super(mensagem); this.parar = parar; this.reconectar = reconectar; }
  }

  async function graph(sessao, metodo, caminho, { corpo, tipo, json } = {}) {
    for (let tentativa = 1; ; tentativa++) {
      let r;
      try {
        r = await buscar(`${GRAPH}${caminho}`, {
          method: metodo, redirect: 'error', signal: AbortSignal.timeout(60_000),
          headers: { Authorization: `Bearer ${sessao.token}`, ...(json ? { 'Content-Type': 'application/json' } : tipo ? { 'Content-Type': tipo } : {}) },
          body: json ? JSON.stringify(json) : corpo,
        });
      } catch {
        if (tentativa < 3) { await esperar(800 * tentativa); continue; }
        throw new ErroOneDrive('O OneDrive não respondeu. A cópia continua na próxima rodada.', { parar: true });
      }
      if (r.ok) return r.status === 204 ? null : await r.json().catch(() => null);
      const j = await r.json().catch(() => null);
      const codigo = j?.error?.code || '';
      if ((r.status === 429 || r.status === 503 || r.status >= 500) && tentativa < 3) {
        const s = Number(r.headers.get('retry-after') || 0);
        if (s <= 10) { await esperar(Math.max(1, s) * 1000); continue; }
      }
      if (r.status === 401 && !sessao.renovado) {
        sessao.renovado = true;
        try { sessao.token = await sessao.renovar(); } catch (e) { e.parar = true; throw e; }
        continue;
      }
      if (r.status === 401) throw new ErroOneDrive('A conexão com o OneDrive expirou. Conecte de novo em Conta › Salvar no OneDrive.', { parar: true, reconectar: true });
      if (r.status === 507 || codigo === 'quotaLimitReached') throw new ErroOneDrive('O OneDrive está sem espaço. Libere espaço para a cópia continuar.', { parar: true });
      if (r.status === 429 || r.status === 503) throw new ErroOneDrive('O OneDrive pediu para esperar. A cópia continua na próxima rodada.', { parar: true });
      const e = new ErroOneDrive(r.status === 403 ? `O OneDrive recusou a gravação (${codigo || 'acesso negado'}). Conecte de novo e aceite a permissão de gravar arquivos.`
        : `OneDrive: ${j?.error?.message || `HTTP ${r.status}`}`);
      e.status = r.status;
      e.codigo = codigo;
      throw e;
    }
  }

  // Grava o arquivo no caminho (as pastas que faltam são criadas). "replace": reenviar substitui, não duplica.
  async function gravar(sessao, partes, conteudo, tipo, pastasCriadas) {
    const url = `/me/drive/root:/${caminhoUrl(partes)}:/content?@microsoft.graph.conflictBehavior=replace`;
    try {
      return await graph(sessao, 'PUT', url, { corpo: conteudo, tipo });
    } catch (e) {
      if (e.status !== 404 && e.codigo !== 'itemNotFound') throw e;
      // Algumas contas não criam as pastas intermediárias sozinhas: cria uma a uma e tenta de novo.
      for (let i = 1; i < partes.length; i++) {
        const chave = partes.slice(0, i).join('/');
        if (pastasCriadas.has(chave)) continue;
        const pai = i === 1 ? '/me/drive/root/children' : `/me/drive/root:/${caminhoUrl(partes.slice(0, i - 1))}:/children`;
        try { await graph(sessao, 'POST', pai, { json: { name: partes[i - 1], folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } }); } catch (x) { if (x.status !== 409) throw x; }
        pastasCriadas.add(chave);
      }
      return await graph(sessao, 'PUT', url, { corpo: conteudo, tipo });
    }
  }

  // ------------------------------------------------------------------ o que falta copiar
  // Cada item: { origem, refId, versao, faltaXml, faltaPdf, jaFalhou, mes: (xml) => 'AAAA-MM', base (nome do arquivo sem extensão), xml: () => texto,
  // pdf: (xml) => Buffer }. `versao` é o que foi copiado (ex.: 'emitida', 'cancelada', 'resumo'): mudou, o arquivo volta a faltar.
  const juntarEnvios = (origem, ref) => ['xml', 'pdf'].map((arquivo) => `LEFT JOIN onedrive_envios e${arquivo} ON e${arquivo}.prestador_id = x.prestador_id
    AND e${arquivo}.origem = '${origem}' AND e${arquivo}.ref_id = ${ref} AND e${arquivo}.arquivo = '${arquivo}'`).join(' ');
  // Já falhou antes (vai depois dos que nunca falharam).
  const JA_FALHOU = "(COALESCE(exml.tentativas, 0) + COALESCE(epdf.tentativas, 0) > 0) AS ja_falhou";
  // Falta o arquivo desta versão, e ele não falhou há pouco (parâmetro: agora).
  const falta = (arquivo, versao) => `(e${arquivo}.situacao IS DISTINCT FROM ${versao} AND (e${arquivo}.proxima_em IS NULL OR e${arquivo}.proxima_em <= ?))`;

  async function pendentesDaEmpresa(p) {
    const itens = [];
    const hora = agora();
    let sobrou = false; // há mais do que cabe no lote: a tela precisa dizer que a cópia não terminou
    // Pede um a mais que o lote, só para saber se sobrou.
    const lote = async (sql, limite, ...args) => {
      const linhas = await db.all(`${sql} LIMIT ${limite + 1}`, ...args);
      if (linhas.length > limite) sobrou = true;
      return linhas.slice(0, limite);
    };
    // NFS-e prestadas (emitidas pelo app ou trazidas da Receita). A importada que depois foi conferida com a Receita é outra versão.
    const versaoNota = "(x.situacao || CASE WHEN x.canal = 'emissor_nacional' AND x.importada_conferida = 1 THEN '-conferida' ELSE '' END)";
    for (const n of await lote(`SELECT * FROM (SELECT x.id, x.situacao, x.competencia, x.n_nfse, x.chave_cifrada, x.canal, x.importada_conferida, x.cancelamento_cifrado, ${versaoNota} AS versao,
          ${falta('xml', versaoNota)} AS falta_xml, ${falta('pdf', versaoNota)} AS falta_pdf, ${JA_FALHOU}
        FROM notas x ${juntarEnvios('nfse_prestada', 'x.id')}
        WHERE x.prestador_id = ? AND x.ambiente = 'producao' AND x.situacao IN ('emitida', 'cancelada') AND x.nfse_xml_cifrado IS NOT NULL) y
      WHERE falta_xml OR falta_pdf ORDER BY ja_falhou, competencia`, LOTE_POR_EMPRESA, hora, hora, p.id)) {
      const chave = decifrar(n.chave_cifrada);
      itens.push({ origem: 'nfse_prestada', refId: n.id, versao: n.versao, faltaXml: n.falta_xml, faltaPdf: n.falta_pdf, jaFalhou: n.ja_falhou, mes: () => mesDe(n.competencia),
        base: nomeSeguro(`NFS-e ${n.n_nfse || 's-n'} - ${chave || n.id}`),
        xml: async () => await repo.xmlNfse(n.id),
        pdf: async (xml) => await gerarDanfse(xml, { marcaDagua: marcaDaguaDanfse({ situacao: n.situacao, canal: n.canal, importadaConferida: !!n.importada_conferida,
          cancelamento: n.cancelamento_cifrado ? decifrarJson(n.cancelamento_cifrado) : null }) }) });
    }
    // NFS-e tomadas.
    for (const t of await lote(`SELECT * FROM (SELECT x.id, x.situacao, x.competencia, x.n_nfse, x.chave_cifrada,
          ${falta('xml', 'x.situacao')} AS falta_xml, ${falta('pdf', 'x.situacao')} AS falta_pdf, ${JA_FALHOU}
        FROM notas_tomadas x ${juntarEnvios('nfse_tomada', 'x.id')} WHERE x.prestador_id = ? AND x.ambiente = 'producao') y
      WHERE falta_xml OR falta_pdf ORDER BY ja_falhou, competencia`, LOTE_POR_EMPRESA, hora, hora, p.id)) {
      itens.push({ origem: 'nfse_tomada', refId: t.id, versao: t.situacao, faltaXml: t.falta_xml, faltaPdf: t.falta_pdf, jaFalhou: t.ja_falhou, mes: () => mesDe(t.competencia),
        base: nomeSeguro(`NFS-e ${t.n_nfse || 's-n'} - ${decifrar(t.chave_cifrada)}`),
        xml: async () => await repo.xmlTomada(p.id, t.id),
        pdf: async (xml) => await gerarDanfse(xml, { marcaDagua: config.demo ? 'SIMULAÇÃO' : t.situacao === 'cancelada' ? 'CANCELADA' : null }) });
    }
    // NF-e de entrada (recebidas): uma por chave, a completa quando existir; o DANFE só da completa (gerado pela ACBr).
    // A chave identifica a nota pelo índice cego (a chave em si não fica em claro no banco).
    for (const d of await lote(`SELECT * FROM (SELECT x.*, ${falta('xml', 'x.versao')} AS falta_xml, (x.esquema ILIKE 'procNFe%' AND ${falta('pdf', 'x.versao')}) AS falta_pdf, ${JA_FALHOU}
        FROM (SELECT DISTINCT ON (d.chave_indice) d.id, d.prestador_id, d.esquema, d.data_emissao, d.data_autorizacao, d.chave_cifrada, d.chave_indice, d.terceiro,
            CASE WHEN d.resumo = 1 THEN 'resumo' ELSE 'completa' END
              || CASE WHEN EXISTS (SELECT 1 FROM nfe_documentos ev WHERE ev.prestador_id = d.prestador_id AND ev.ambiente = d.ambiente AND ev.chave_indice = d.chave_indice
                AND ev.tipo_documento = 'evento' AND ev.tipo_evento IN ('110111', '110112')) THEN '-cancelada' ELSE '' END AS versao
          FROM nfe_documentos d WHERE d.prestador_id = ? AND d.ambiente = 'producao' AND d.tipo_documento = 'nota' AND d.chave_indice IS NOT NULL AND d.xml_cifrado IS NOT NULL
          ORDER BY d.chave_indice, d.resumo ASC) x ${juntarEnvios('nfe_entrada', 'x.chave_indice')}
        WHERE COALESCE(x.terceiro, 0) = 0) y
      WHERE falta_xml OR falta_pdf ORDER BY falta_xml DESC, ja_falhou, data_emissao`, LOTE_POR_EMPRESA * 3, hora, hora, p.id)) {
      const chave = decifrar(d.chave_cifrada);
      const numero = chave?.length === 44 ? String(Number(chave.slice(25, 34))) : 's-n';
      itens.push({ origem: 'nfe_entrada', refId: d.chave_indice, versao: d.versao, faltaXml: d.falta_xml, faltaPdf: d.falta_pdf, jaFalhou: d.ja_falhou,
        mes: (xml) => mesDaEmissao(xml) || mesBrasilia(d.data_emissao || d.data_autorizacao) || 'sem-data',
        base: nomeSeguro(`NF-e ${numero} - ${chave}${/^procNFe/i.test(d.esquema) ? '' : ' - resumo'}`),
        // Nota completa que ainda não tinha o destinatário conferido: se for de terceiros, não é copiada.
        xml: async () => { const r = await nfeRecebidas.xml(p, d.id); return r.terceiro ? null : r.xml; },
        pdf: async () => (await nfeRecebidas.pdf(p, d.id, { tentativas: 1, timeoutMs: 20_000 })).pdf,
        // Cancelada pelo emitente: o aviso vai no NOME de um arquivo ao lado (o XML e o DANFE continuam dizendo "autorizada").
        avisos: d.versao.endsWith('-cancelada') ? [() => avisoCancelamento(p.id, d.chave_indice)] : [] });
    }
    // NF-e, NFC-e, CT-e e NFCom emitidas pelo app. Cancelada ou corrigida depois da cópia: volta, com os eventos ao lado.
    const versaoDfe = "(x.situacao || CASE WHEN x.correcoes > 0 THEN '-cce' || x.correcoes ELSE '' END)";
    for (const [modelo, origem, nome] of EMITIDAS_NA_SEFAZ) {
      for (const d of await lote(`SELECT * FROM (SELECT x.id, x.situacao, x.serie, x.numero, x.chave_cifrada, x.emitido_em, x.correcoes, ${versaoDfe} AS versao, ${falta('xml', versaoDfe)} AS falta_xml, ${falta('pdf', versaoDfe)} AS falta_pdf, ${JA_FALHOU}
          FROM dfe_documentos x ${juntarEnvios(origem, 'x.id')}
          WHERE x.prestador_id = ? AND x.modelo = '${modelo}' AND x.ambiente = 'producao' AND x.situacao IN ('emitida', 'cancelada') AND x.xml_autorizado_cifrado IS NOT NULL) y
        WHERE falta_xml OR falta_pdf ORDER BY ja_falhou, emitido_em`, LOTE_POR_EMPRESA, hora, hora, p.id)) {
        const evento = async (nomeArquivo, qual) => ({ nome: nomeArquivo, corpo: (await dfe.xml(p, d.id, qual)).xml, tipo: 'application/xml' });
        itens.push({ origem, refId: d.id, versao: d.versao, faltaXml: d.falta_xml, faltaPdf: d.falta_pdf, jaFalhou: d.ja_falhou,
          mes: (xml) => mesDaEmissao(xml) || mesBrasilia(d.emitido_em) || 'sem-data',
          base: nomeSeguro(`${nome} ${d.serie}-${d.numero} - ${decifrar(d.chave_cifrada)}`),
          xml: async () => (await dfe.xml(p, d.id)).xml,
          pdf: async () => (await dfe.pdf(p, d.id)).pdf,
          // A última carta de correção substitui as anteriores: vai só ela.
          avisos: [...(d.situacao === 'cancelada' ? [() => evento('CANCELADA (evento).xml', { evento: true })] : []), ...(d.correcoes > 0 ? [() => evento('CARTA DE CORRECAO.xml', { correcao: d.correcoes })] : [])] });
      }
    }
    return { itens, sobrou };
  }

  async function avisoCancelamento(prestadorId, chaveIndice) {
    const ev = await db.get(`SELECT xml_cifrado FROM nfe_documentos WHERE prestador_id = ? AND chave_indice = ? AND ambiente = 'producao' AND tipo_documento = 'evento'
      AND tipo_evento IN ('110111', '110112') ORDER BY xml_cifrado IS NULL, criado_em LIMIT 1`, prestadorId, chaveIndice);
    return ev?.xml_cifrado ? { nome: 'CANCELADA (evento).xml', corpo: decifrar(ev.xml_cifrado), tipo: 'application/xml' }
      : { nome: 'CANCELADA.txt', corpo: 'Esta NF-e foi cancelada pelo emitente. Não lance esta entrada nem o crédito dela.\n', tipo: 'text/plain' };
  }

  // Só registra se a conexão ainda for a da rodada: o que foi para o OneDrive anterior não vale para o novo.
  async function registrar(l, p, item, arquivo, bytes) {
    const r = await db.run(`INSERT INTO onedrive_envios (prestador_id, origem, ref_id, arquivo, situacao, bytes, enviado_em)
      SELECT ?, ?, ?, ?, ?, ?::int, ? FROM onedrive_config WHERE usuario_id = ? AND conectado_em = ? FOR SHARE
      ON CONFLICT (prestador_id, origem, ref_id, arquivo) DO UPDATE SET situacao = EXCLUDED.situacao, bytes = EXCLUDED.bytes, enviado_em = EXCLUDED.enviado_em, tentativas = 0, proxima_em = NULL`,
    p.id, item.origem, item.refId, arquivo, item.versao, bytes, agora(), l.usuario_id, l.conectado_em);
    if (!r.changes) throw new ErroOneDrive('A conexão com o OneDrive mudou durante a cópia.', { parar: true });
  }
  // O arquivo que falhou espera cada vez mais (até um dia): nem trava os outros nem é pedido a cada rodada para sempre.
  async function adiar(p, item, arquivo) {
    const r = await db.get(`INSERT INTO onedrive_envios (prestador_id, origem, ref_id, arquivo, enviado_em, tentativas) VALUES (?,?,?,?,?,1)
      ON CONFLICT (prestador_id, origem, ref_id, arquivo) DO UPDATE SET tentativas = onedrive_envios.tentativas + 1 RETURNING tentativas`, p.id, item.origem, item.refId, arquivo, agora());
    await db.run('UPDATE onedrive_envios SET proxima_em = ? WHERE prestador_id = ? AND origem = ? AND ref_id = ? AND arquivo = ?',
      proximaTentativa(r.tentativas), p.id, item.origem, item.refId, arquivo);
  }

  // Copia o que falta de uma conta, até o prazo. Devolve contagens (sem nomes nem CNPJ).
  async function exportarConta(usuarioId, { ateMs = Date.now() + 60_000 } = {}) {
    const l = await linha(usuarioId);
    if (!l) throw new ErroApp(409, 'Conecte o OneDrive primeiro.');
    const r = { empresas: 0, arquivos: 0, falhas: 0, restantes: false };
    if (!l.ativo) return { ...r, desligado: true };
    // Trava: uma cópia por conta de cada vez (cron e "Enviar agora" ao mesmo tempo não duplicam trabalho).
    const trava = await db.run('UPDATE onedrive_config SET exportando_ate = ? WHERE usuario_id = ? AND (exportando_ate IS NULL OR exportando_ate < ?)',
      new Date(Math.max(ateMs, Date.now()) + 60_000).toISOString(), usuarioId, agora());
    if (!trava.changes) return { ...r, emAndamento: true };
    let erroFinal = null;
    let semDanfe = false; // a ACBr falhou nesta rodada: os DANFE ficam para a próxima, sem gastar o tempo das outras notas
    let danfesFalhos = 0; // seguidos, de notas diferentes
    try {
      const sessao = await abrirSessao(l);
      const raiz = l.pasta_raiz || 'Nota Sem Stress';
      const pastasCriadas = new Set();
      // Copia o que falta de uma nota.
      const removidas = new Set(); // empresas apagadas durante a rodada
      const copiar = async (p, item) => {
        if (removidas.has(p.id)) return;
        const danfeAcbr = item.faltaPdf && item.origem === 'nfe_entrada';
        if (danfeAcbr && semDanfe) r.restantes = true;
        if (danfeAcbr && semDanfe && !item.faltaXml) return;
        let arquivo = item.faltaXml ? 'xml' : 'pdf';
        try {
          const xml = await item.xml();
          if (!xml) return;
          const partes = [raiz, pastaDaEmpresa(p.nome, p.documento), PASTAS_TIPO[item.origem], item.mes(xml)];
          // O XML (o documento fiscal) primeiro: sem o PDF agora (ex.: ACBr fora do ar), só o PDF fica para depois.
          if (item.faltaXml) {
            // Antes de registrar o XML: se o aviso falhar, os dois são tentados de novo.
            for (const aviso of item.avisos ?? []) {
              const a = await aviso();
              await gravar(sessao, [...partes, `${item.base} - ${a.nome}`], Buffer.from(a.corpo, 'utf8'), a.tipo, pastasCriadas);
              r.arquivos++;
            }
            const corpo = Buffer.from(xml, 'utf8');
            await gravar(sessao, [...partes, `${item.base}.xml`], corpo, 'application/xml', pastasCriadas);
            await registrar(l, p, item, 'xml', corpo.length);
            r.arquivos++;
          }
          if (item.faltaPdf && !(danfeAcbr && semDanfe)) {
            arquivo = 'pdf';
            const pdf = await item.pdf(xml);
            if (danfeAcbr) danfesFalhos = 0;
            await gravar(sessao, [...partes, `${item.base}.pdf`], pdf, 'application/pdf', pastasCriadas);
            await registrar(l, p, item, 'pdf', pdf.length);
            r.arquivos++;
          }
        } catch (e) {
          if (e.parar) throw e;
          // Empresa removida enquanto a cópia rodava: nada a registrar; as outras seguem.
          if (!await db.get('SELECT 1 AS x FROM prestadores WHERE id = ?', p.id)) { removidas.add(p.id); return; }
          r.falhas++;
          erroFinal = mensagemDaFalha(e);
          await adiar(p, item, arquivo);
          // 403 antes de qualquer gravação: pode ser a permissão da conta inteira. Depois de uma, é só deste arquivo.
          if (e.status === 403 && !r.arquivos) throw e;
          if (falhaGeralAcbr(e) || (e.motivo === 'comunicacao' && ++danfesFalhos >= DANFES_SEM_RESPOSTA)) semDanfe = true;
        }
      };
      // Rodízio: começa pela empresa depois da última atendida, para nenhuma ficar sempre no fim da fila.
      const ids = (await db.all('SELECT id FROM prestadores WHERE usuario_id = ? ORDER BY criado_em, id', usuarioId)).map((x) => x.id);
      const inicio = ids.indexOf(l.ultima_empresa_id) + 1;
      const jaFalharam = []; // vão por último, depois das notas novas de todas as empresas
      empresas: for (const id of [...ids.slice(inicio), ...ids.slice(0, inicio)]) {
        if (Date.now() > ateMs) { r.restantes = true; break; }
        const p = await repo.prestador(id);
        if (!p?.documento) continue;
        const { itens, sobrou } = await pendentesDaEmpresa(p);
        if (sobrou) r.restantes = true;
        if (!itens.length) continue;
        r.empresas++;
        // Sem os DANFE, a empresa não foi atendida por inteiro: a próxima rodada começa por ela.
        if (!semDanfe) await db.run('UPDATE onedrive_config SET ultima_empresa_id = ? WHERE usuario_id = ?', id, usuarioId);
        for (const item of itens) {
          if (Date.now() > ateMs) { r.restantes = true; break empresas; }
          if (item.jaFalhou) jaFalharam.push([p, item]); else await copiar(p, item);
        }
      }
      for (const [p, item] of jaFalharam) {
        if (Date.now() > ateMs) { r.restantes = true; break; }
        await copiar(p, item);
      }
    } catch (e) {
      erroFinal = mensagemDaFalha(e);
      if (e.reconectar || e.extra?.codigo === 'ONEDRIVE_RECONECTAR') erroFinal = 'A conexão com o OneDrive expirou ou foi desfeita. Conecte de novo em Conta › Salvar no OneDrive.';
      r.parou = true;
    } finally {
      await db.run(`UPDATE onedrive_config SET exportando_ate = NULL, ultima_exportacao_em = ?, ultimo_erro_cifrado = ?, ultimo_erro_em = ?, atualizado_em = ?
        WHERE usuario_id = ? AND conectado_em = ?`,
      agora(), erroFinal ? cifrar(String(erroFinal).slice(0, 500)) : null, erroFinal ? agora() : null, agora(), usuarioId, l.conectado_em);
    }
    return r;
  }

  // Rodada de hora em hora: todas as contas conectadas, a que esperou mais primeiro (`exportando_ate` que sobrou é de uma
  // cópia encerrada no meio: conta como atendida).
  async function exportarTodas({ ateMs = Date.now() + 200_000 } = {}) {
    if (!disponivel()) return { contas: 0, configurado: false };
    const contas = await db.all('SELECT usuario_id FROM onedrive_config WHERE ativo = 1 ORDER BY GREATEST(ultima_exportacao_em, exportando_ate) ASC NULLS FIRST');
    const res = { contas: contas.length, emDia: 0, arquivos: 0, falhas: 0, restantes: 0 };
    for (const { usuario_id: u } of contas) {
      if (ateMs - Date.now() < 10_000) { res.restantes++; continue; }
      try {
        const r = await exportarConta(u, { ateMs });
        res.arquivos += r.arquivos || 0;
        res.falhas += r.falhas || 0;
        // Conexão expirada ou recusada não lança: volta com `parou`, e a rodada dessa conta não deu certo.
        if (r.parou) res.falhas++; else if (!r.falhas && !r.restantes) res.emDia++;
        if (r.restantes) res.restantes++;
      } catch { res.falhas++; }
    }
    return res;
  }

  return { disponivel, estado, situacao, conectar, configurar, desconectar, exportarConta, exportarTodas };
}
