// Cópia das notas no OneDrive da conta (Microsoft Graph). De hora em hora (e no "Enviar agora"), para todas as empresas
// da conta, os XML e PDF que ainda não foram copiados vão para:
//
//   <Nota Sem Stress>/<Empresa - CNPJ>/<NF-e Entrada | NF-e Saída | NFS-e Prestadas | NFS-e Tomadas>/<AAAA-MM>/<arquivos>
//
// - Só notas do ambiente de PRODUÇÃO (notas de teste não têm validade e não vão para a pasta do escritório).
// - Mês: competência (NFS-e) ou data de emissão (NF-e).
// - Cada arquivo é gravado com "substituir": reenviar nunca duplica. Uma nota cancelada depois do envio é enviada de
//   novo (o PDF passa a ter a marca CANCELADA).
// - O app só GRAVA nas pastas dele; não lê nem apaga nada do OneDrive.
import { agora } from '../db/banco.js';
import { cifrar, decifrar, decifrarJson } from '../security/cripto.js';
import { auditar } from '../security/auditoria.js';
import { gerarDanfse } from '../fiscal/danfse/index.js';
import { ErroApp } from '../util/erros.js';
import { config } from '../config.js';

export const PASTAS_TIPO = { nfe_entrada: 'NF-e Entrada', nfe_saida: 'NF-e Saída', nfse_prestada: 'NFS-e Prestadas', nfse_tomada: 'NFS-e Tomadas' };
const GRAPH = 'https://graph.microsoft.com/v1.0';
const LOTE_POR_EMPRESA = 200; // itens lidos por vez de cada tipo (o resto fica para a rodada seguinte)

// Nome válido no OneDrive: sem \ / : * ? " < > | # %, sem espaço ou ponto no fim, até 120 caracteres.
export function nomeSeguro(s, padrao = 'Sem nome') {
  const t = String(s || '').normalize('NFC').replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120).trim();
  return t || padrao;
}
const mesDe = (iso) => (/^\d{4}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 7) : 'sem-data');
const caminhoUrl = (partes) => partes.map((p) => encodeURIComponent(p)).join('/');
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export function criarOneDrive({ db, repo, oauth, nfeRecebidas, fetch: buscar = (...a) => globalThis.fetch(...a) }) {
  const disponivel = () => oauth.disponivel('onedrive');
  const linha = (usuarioId) => db.get('SELECT * FROM onedrive_config WHERE usuario_id = ?', usuarioId);

  async function estado(usuarioId) {
    const l = await linha(usuarioId);
    const d = l ? decifrarJson(l.dados_cifrados) : null;
    const enviados = l ? await db.all(`SELECT e.origem, COUNT(*)::int AS n FROM onedrive_envios e JOIN prestadores p ON p.id = e.prestador_id
      WHERE p.usuario_id = ? GROUP BY e.origem`, usuarioId) : [];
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
      pastas: PASTAS_TIPO,
    };
  }

  async function conectar(usuarioId, { conta, nome, refreshToken }, ip = null) {
    await db.run(`INSERT INTO onedrive_config (usuario_id, dados_cifrados, conectado_em, atualizado_em) VALUES (?,?,?,?)
      ON CONFLICT (usuario_id) DO UPDATE SET dados_cifrados = EXCLUDED.dados_cifrados, ativo = 1, conectado_em = EXCLUDED.conectado_em,
      ultimo_erro_cifrado = NULL, ultimo_erro_em = NULL, atualizado_em = EXCLUDED.atualizado_em`,
    usuarioId, cifrar({ conta, nome, refreshToken }), agora(), agora());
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
  async function tokenDe(usuarioId, l) {
    const d = decifrarJson(l.dados_cifrados);
    const { accessToken, refreshToken } = await oauth.acesso({ tipo: 'onedrive', refreshToken: d.refreshToken });
    // A Microsoft troca o refresh token a cada renovação: guarda o novo antes de usar.
    if (refreshToken) await db.run('UPDATE onedrive_config SET dados_cifrados = ?, atualizado_em = ? WHERE usuario_id = ?', cifrar({ ...d, refreshToken }), agora(), usuarioId);
    return accessToken;
  }

  class ErroOneDrive extends Error {
    constructor(mensagem, { parar = false, reconectar = false } = {}) { super(mensagem); this.parar = parar; this.reconectar = reconectar; }
  }

  async function graph(token, metodo, caminho, { corpo, tipo, json } = {}) {
    for (let tentativa = 1; ; tentativa++) {
      let r;
      try {
        r = await buscar(`${GRAPH}${caminho}`, {
          method: metodo, redirect: 'error', signal: AbortSignal.timeout(60_000),
          headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : tipo ? { 'Content-Type': tipo } : {}) },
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
      if (r.status === 401) throw new ErroOneDrive('A conexão com o OneDrive expirou. Conecte de novo em Conta › Salvar no OneDrive.', { parar: true, reconectar: true });
      if (r.status === 507 || codigo === 'quotaLimitReached') throw new ErroOneDrive('O OneDrive está sem espaço. Libere espaço para a cópia continuar.', { parar: true });
      if (r.status === 429 || r.status === 503) throw new ErroOneDrive('O OneDrive pediu para esperar. A cópia continua na próxima rodada.', { parar: true });
      if (r.status === 403) throw new ErroOneDrive(`O OneDrive recusou a gravação (${codigo || 'acesso negado'}). Conecte de novo e aceite a permissão de gravar arquivos.`, { parar: true });
      const e = new ErroOneDrive(`OneDrive: ${j?.error?.message || `HTTP ${r.status}`}`);
      e.status = r.status;
      e.codigo = codigo;
      throw e;
    }
  }

  // Grava o arquivo no caminho (as pastas que faltam são criadas). "replace": reenviar substitui, não duplica.
  async function gravar(token, partes, conteudo, tipo, pastasCriadas) {
    const url = `/me/drive/root:/${caminhoUrl(partes)}:/content?@microsoft.graph.conflictBehavior=replace`;
    try {
      return await graph(token, 'PUT', url, { corpo: conteudo, tipo });
    } catch (e) {
      if (e.status !== 404 && e.codigo !== 'itemNotFound') throw e;
      // Algumas contas não criam as pastas intermediárias sozinhas: cria uma a uma e tenta de novo.
      for (let i = 1; i < partes.length; i++) {
        const chave = partes.slice(0, i).join('/');
        if (pastasCriadas.has(chave)) continue;
        const pai = i === 1 ? '/me/drive/root/children' : `/me/drive/root:/${caminhoUrl(partes.slice(0, i - 1))}:/children`;
        try { await graph(token, 'POST', pai, { json: { name: partes[i - 1], folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } }); } catch (x) { if (x.status !== 409) throw x; }
        pastasCriadas.add(chave);
      }
      return await graph(token, 'PUT', url, { corpo: conteudo, tipo });
    }
  }

  // ------------------------------------------------------------------ o que falta copiar
  // Cada item: { origem, refId, situacao, mes, base (nome do arquivo sem extensão), xml: () => texto, pdf: () => Buffer|null }
  async function pendentesDaEmpresa(p) {
    const itens = [];
    const falta = (origem) => `NOT EXISTS (SELECT 1 FROM onedrive_envios e WHERE e.prestador_id = x.prestador_id AND e.origem = '${origem}'
      AND e.ref_id = x.id AND e.arquivo = 'xml' AND COALESCE(e.situacao, '') = COALESCE(x.situacao, ''))`;
    // NFS-e prestadas (emitidas pelo app ou trazidas da Receita).
    for (const n of await db.all(`SELECT x.id, x.situacao, x.competencia, x.n_nfse, x.chave_cifrada, x.canal, x.importada_conferida FROM notas x
      WHERE x.prestador_id = ? AND x.ambiente = 'producao' AND x.situacao IN ('emitida', 'cancelada') AND x.nfse_xml_cifrado IS NOT NULL AND ${falta('nfse_prestada')}
      ORDER BY x.competencia LIMIT ${LOTE_POR_EMPRESA}`, p.id)) {
      const chave = decifrar(n.chave_cifrada);
      itens.push({ origem: 'nfse_prestada', refId: n.id, situacao: n.situacao, mes: mesDe(n.competencia), base: nomeSeguro(`NFS-e ${n.n_nfse || 's-n'} - ${chave || n.id}`),
        xml: async () => await repo.xmlNfse(n.id),
        pdf: async (xml) => await gerarDanfse(xml, { marcaDagua: config.demo ? 'SIMULAÇÃO' : n.situacao === 'cancelada' ? 'CANCELADA'
          : n.canal === 'emissor_nacional' && !n.importada_conferida ? 'NÃO CONFERIDA' : null }) });
    }
    // NFS-e tomadas.
    for (const t of await db.all(`SELECT x.id, x.situacao, x.competencia, x.n_nfse, x.chave_cifrada FROM notas_tomadas x
      WHERE x.prestador_id = ? AND x.ambiente = 'producao' AND ${falta('nfse_tomada')} ORDER BY x.competencia LIMIT ${LOTE_POR_EMPRESA}`, p.id)) {
      itens.push({ origem: 'nfse_tomada', refId: t.id, situacao: t.situacao, mes: mesDe(t.competencia), base: nomeSeguro(`NFS-e ${t.n_nfse || 's-n'} - ${decifrar(t.chave_cifrada)}`),
        xml: async () => await repo.xmlTomada(p.id, t.id),
        pdf: async (xml) => await gerarDanfse(xml, { marcaDagua: config.demo ? 'SIMULAÇÃO' : t.situacao === 'cancelada' ? 'CANCELADA' : null }) });
    }
    // NF-e de entrada (recebidas): uma por chave, a completa quando existir; o DANFE só da completa (gerado pela ACBr).
    for (const d of await db.all(`SELECT DISTINCT ON (x.chave_indice) x.id, x.esquema, x.resumo, x.data_emissao, x.data_autorizacao, x.chave_cifrada, x.chave_indice,
        CASE WHEN x.resumo = 1 THEN 'resumo' ELSE 'completa' END AS situacao, x.prestador_id
      FROM nfe_documentos x WHERE x.prestador_id = ? AND x.ambiente = 'producao' AND x.tipo_documento = 'nota' AND x.chave_indice IS NOT NULL AND x.xml_cifrado IS NOT NULL
      ORDER BY x.chave_indice, x.resumo ASC`, p.id)) {
      // Só conta como enviada se a versão enviada for a mesma (resumo → completa é enviada de novo, substituindo).
      // A chave identifica a nota pelo índice cego (a chave em si não fica em claro no banco).
      const ja = await db.get("SELECT 1 AS x FROM onedrive_envios WHERE prestador_id = ? AND origem = 'nfe_entrada' AND ref_id = ? AND arquivo = 'xml' AND situacao = ?",
        p.id, d.chave_indice, d.situacao);
      if (ja) continue;
      const chave = decifrar(d.chave_cifrada);
      const numero = chave?.length === 44 ? String(Number(chave.slice(25, 34))) : 's-n';
      const completa = /^procNFe/i.test(d.esquema);
      itens.push({ origem: 'nfe_entrada', refId: d.chave_indice, situacao: d.situacao, mes: mesDe(d.data_emissao || d.data_autorizacao),
        base: nomeSeguro(`NF-e ${numero} - ${chave}${completa ? '' : ' - resumo'}`),
        xml: async () => (await nfeRecebidas.xml(p, d.id)).xml,
        pdf: completa ? async () => (await nfeRecebidas.pdf(p, d.id)).pdf : null });
      if (itens.length > LOTE_POR_EMPRESA * 3) break;
    }
    return itens;
  }

  async function registrar(p, item, arquivo, bytes) {
    await db.run(`INSERT INTO onedrive_envios (prestador_id, origem, ref_id, arquivo, situacao, bytes, enviado_em) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (prestador_id, origem, ref_id, arquivo) DO UPDATE SET situacao = EXCLUDED.situacao, bytes = EXCLUDED.bytes, enviado_em = EXCLUDED.enviado_em`,
    p.id, item.origem, item.refId, arquivo, item.situacao, bytes, agora());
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
    try {
      const token = await tokenDe(usuarioId, l);
      const raiz = l.pasta_raiz || 'Nota Sem Stress';
      const pastasCriadas = new Set();
      empresas: for (const { id } of await db.all('SELECT id FROM prestadores WHERE usuario_id = ? ORDER BY criado_em, id', usuarioId)) {
        const p = await repo.prestador(id);
        if (!p?.documento) continue;
        const itens = await pendentesDaEmpresa(p);
        if (!itens.length) continue;
        r.empresas++;
        const pastaEmpresa = nomeSeguro(`${p.nome || 'Empresa'} - ${String(p.documento).replace(/\W/g, '')}`);
        for (const item of itens) {
          if (Date.now() > ateMs) { r.restantes = true; break empresas; }
          const partes = [raiz, pastaEmpresa, PASTAS_TIPO[item.origem], item.mes];
          try {
            const xml = await item.xml();
            if (!xml) continue;
            if (item.pdf) {
              // Sem o PDF agora (ex.: ACBr fora do ar): a nota fica para a próxima rodada, com o XML e o PDF juntos.
              const pdf = await item.pdf(xml);
              await gravar(token, [...partes, `${item.base}.pdf`], pdf, 'application/pdf', pastasCriadas);
              await registrar(p, item, 'pdf', pdf.length);
              r.arquivos++;
            }
            const corpo = Buffer.from(xml, 'utf8');
            await gravar(token, [...partes, `${item.base}.xml`], corpo, 'application/xml', pastasCriadas);
            await registrar(p, item, 'xml', corpo.length);
            r.arquivos++;
          } catch (e) {
            if (e instanceof ErroOneDrive && e.parar) throw e;
            r.falhas++;
            erroFinal = e.message;
          }
        }
      }
    } catch (e) {
      erroFinal = e.message || 'Falha ao copiar para o OneDrive.';
      if (e.reconectar || e.extra?.codigo === 'ONEDRIVE_RECONECTAR') erroFinal = 'A conexão com o OneDrive expirou ou foi desfeita. Conecte de novo em Conta › Salvar no OneDrive.';
      r.parou = true;
    } finally {
      await db.run(`UPDATE onedrive_config SET exportando_ate = NULL, ultima_exportacao_em = ?, ultimo_erro_cifrado = ?, ultimo_erro_em = ?, atualizado_em = ? WHERE usuario_id = ?`,
        agora(), erroFinal ? cifrar(String(erroFinal).slice(0, 500)) : null, erroFinal ? agora() : null, agora(), usuarioId);
    }
    return r;
  }

  // Rodada de hora em hora: todas as contas conectadas, a que esperou mais primeiro.
  async function exportarTodas({ ateMs = Date.now() + 200_000 } = {}) {
    if (!disponivel()) return { contas: 0, configurado: false };
    const contas = await db.all('SELECT usuario_id FROM onedrive_config WHERE ativo = 1 ORDER BY ultima_exportacao_em ASC NULLS FIRST');
    const res = { contas: contas.length, arquivos: 0, falhas: 0, restantes: 0 };
    for (const { usuario_id: u } of contas) {
      if (ateMs - Date.now() < 10_000) { res.restantes++; continue; }
      try {
        const r = await exportarConta(u, { ateMs });
        res.arquivos += r.arquivos || 0;
        res.falhas += r.falhas || 0;
        if (r.restantes) res.restantes++;
      } catch { res.falhas++; }
    }
    return res;
  }

  return { disponivel, estado, conectar, configurar, desconectar, exportarConta, exportarTodas };
}
