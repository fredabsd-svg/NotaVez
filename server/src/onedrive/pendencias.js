// O que precisa estar no OneDrive, numa fonte só: a cópia, a contagem da tela ("X de Y") e a rede de segurança usam as
// mesmas regras. Cada nota tem uma `versao` (ex.: 'emitida', 'cancelada', 'resumo'): mudou, o arquivo volta a faltar.
import { agora } from '../db/banco.js';
import { decifrar, decifrarJson } from '../security/cripto.js';

export const PASTAS_TIPO = { nfe_entrada: 'NF-e Entrada', nfe_saida: 'NF-e Saída', nfse_prestada: 'NFS-e Prestadas', nfse_tomada: 'NFS-e Tomadas',
  nfce: 'NFC-e Emitidas', cte: 'CT-e Emitidos', nfcom: 'NFCom Emitidas' };
// Notas emitidas pelo app direto na SEFAZ: modelo, chave em PASTAS_TIPO e nome no arquivo.
export const EMITIDAS_NA_SEFAZ = [['55', 'nfe_saida', 'NF-e'], ['65', 'nfce', 'NFC-e'], ['57', 'cte', 'CT-e'], ['62', 'nfcom', 'NFCom']];

// A importada que depois foi conferida com a Receita é outra versão.
const VERSAO_NOTA = "(x.situacao || CASE WHEN x.canal = 'emissor_nacional' AND x.importada_conferida = 1 THEN '-conferida' ELSE '' END)";
// Cancelada ou corrigida depois da cópia: volta, com os eventos ao lado.
const VERSAO_DFE = "(x.situacao || CASE WHEN x.correcoes > 0 THEN '-cce' || x.correcoes ELSE '' END)";
const CANCELADA_PELO_EMITENTE = `EXISTS (SELECT 1 FROM nfe_documentos ev WHERE ev.prestador_id = d.prestador_id AND ev.ambiente = d.ambiente AND ev.chave_indice = d.chave_indice
  AND ev.tipo_documento = 'evento' AND ev.tipo_evento IN ('110111', '110112'))`;

// Por tipo de nota: de onde vem, como se identifica, se tem PDF e em que ordem é copiada. `empresas`: condição sobre o prestador.
// Só o ambiente de PRODUÇÃO: nota de teste não vai para a pasta do escritório.
const fontes = (empresas) => ({
  nfse_prestada: { ref: 'x.id', versao: VERSAO_NOTA, temPdf: 'TRUE', ordem: 'competencia',
    colunas: 'x.id, x.situacao, x.competencia, x.n_nfse, x.chave_cifrada, x.canal, x.importada_conferida, x.cancelamento_cifrado',
    de: `notas x WHERE x.prestador_id ${empresas} AND x.ambiente = 'producao' AND x.situacao IN ('emitida', 'cancelada') AND x.nfse_xml_cifrado IS NOT NULL` },
  nfse_tomada: { ref: 'x.id', versao: 'x.situacao', temPdf: 'TRUE', ordem: 'competencia',
    colunas: 'x.id, x.situacao, x.competencia, x.n_nfse, x.chave_cifrada',
    de: `notas_tomadas x WHERE x.prestador_id ${empresas} AND x.ambiente = 'producao'` },
  // NF-e de entrada: uma por chave, a completa quando existir; o DANFE só da completa. A de terceiros (transportadora, autXML)
  // não é entrada da empresa. A chave identifica a nota pelo índice cego (a chave em si não fica em claro no banco).
  nfe_entrada: { ref: 'x.chave_indice', versao: 'x.versao_nfe', temPdf: "x.esquema ILIKE 'procNFe%'", ordem: 'data_emissao',
    colunas: 'x.id, x.esquema, x.data_emissao, x.data_autorizacao, x.chave_cifrada, x.chave_indice',
    de: `(SELECT DISTINCT ON (d.prestador_id, d.chave_indice) d.id, d.prestador_id, d.esquema, d.data_emissao, d.data_autorizacao, d.chave_cifrada, d.chave_indice, d.terceiro,
        CASE WHEN d.resumo = 1 THEN 'resumo' ELSE 'completa' END || CASE WHEN ${CANCELADA_PELO_EMITENTE} THEN '-cancelada' ELSE '' END AS versao_nfe
      FROM nfe_documentos d WHERE d.prestador_id ${empresas} AND d.ambiente = 'producao' AND d.tipo_documento = 'nota' AND d.chave_indice IS NOT NULL AND d.xml_cifrado IS NOT NULL
      ORDER BY d.prestador_id, d.chave_indice, d.resumo ASC) x WHERE COALESCE(x.terceiro, 0) = 0` },
  ...Object.fromEntries(EMITIDAS_NA_SEFAZ.map(([modelo, origem]) => [origem, { ref: 'x.id', versao: VERSAO_DFE, temPdf: 'TRUE', ordem: 'emitido_em',
    colunas: 'x.id, x.situacao, x.serie, x.numero, x.chave_cifrada, x.emitido_em, x.correcoes',
    de: `dfe_documentos x WHERE x.prestador_id ${empresas} AND x.modelo = '${modelo}' AND x.ambiente = 'producao' AND x.situacao IN ('emitida', 'cancelada') AND x.xml_autorizado_cifrado IS NOT NULL` }])),
});

// Todos os arquivos esperados das empresas de `alvo` (CTE com id e usuario_id), ao lado do que já foi copiado.
const ARQUIVOS = (() => {
  const partes = Object.entries(fontes('IN (SELECT id FROM alvo)')).map(([origem, f]) =>
    `SELECT x.prestador_id, '${origem}' AS origem, ${f.ref} AS ref_id, ${f.versao} AS versao, (${f.temPdf}) AS tem_pdf FROM ${f.de}`);
  return `notas_esperadas AS (${partes.join('\nUNION ALL ')}),
    arquivos AS (SELECT n.prestador_id, n.origem, n.ref_id, n.versao, a.arquivo, e.tentativas, e.proxima_em, e.erro_cifrado, e.enviado_em, (e.situacao IS NOT DISTINCT FROM n.versao) AS copiado
      FROM notas_esperadas n JOIN (VALUES ('xml'), ('pdf')) AS a(arquivo) ON a.arquivo = 'xml' OR n.tem_pdf
      LEFT JOIN onedrive_envios e ON e.prestador_id = n.prestador_id AND e.origem = n.origem AND e.ref_id = n.ref_id AND e.arquivo = a.arquivo)`;
})();
const DA_CONTA = 'alvo AS (SELECT id, usuario_id FROM prestadores WHERE usuario_id = ? AND documento_cifrado IS NOT NULL)';
// Falta, e não está esperando a próxima tentativa (parâmetro: agora).
const VENCIDO = 'NOT copiado AND (proxima_em IS NULL OR proxima_em <= ?)';

export function criarPendencias(db) {
  // Por empresa: arquivos que precisam estar lá, já copiados, com falha e os que podem ser copiados agora.
  const porEmpresa = (usuarioId) => db.all(`WITH ${DA_CONTA}, ${ARQUIVOS} SELECT prestador_id, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE copiado)::int AS copiados,
    COUNT(*) FILTER (WHERE NOT copiado AND tentativas > 0)::int AS falhas, COUNT(*) FILTER (WHERE ${VENCIDO})::int AS vencidos FROM arquivos GROUP BY prestador_id`, usuarioId, agora());

  const haVencidos = async (usuarioId) => !!await db.get(`WITH ${DA_CONTA}, ${ARQUIVOS} SELECT 1 AS x FROM arquivos WHERE ${VENCIDO} LIMIT 1`, usuarioId, agora());

  // Contas ligadas, sem mensagem na fila nem espera pedida, que têm arquivo para copiar agora (uma consulta só).
  const contasComPendencia = async () => (await db.all(`WITH alvo AS (SELECT p.id, p.usuario_id FROM prestadores p JOIN onedrive_config c ON c.usuario_id = p.usuario_id
      WHERE p.documento_cifrado IS NOT NULL AND c.ativo = 1 AND (c.esperar_ate IS NULL OR c.esperar_ate <= ?) AND (c.na_fila_ate IS NULL OR c.na_fila_ate <= ?)
        AND (c.exportando_ate IS NULL OR c.exportando_ate <= ?)), ${ARQUIVOS}
    SELECT DISTINCT alvo.usuario_id FROM arquivos JOIN alvo ON alvo.id = arquivos.prestador_id WHERE ${VENCIDO}`, agora(), agora(), agora(), agora())).map((x) => x.usuario_id);

  // Lote de notas de uma empresa a que falta algum arquivo. As que já falharam vêm por último.
  async function lote(prestadorId, origem, limite) {
    const f = fontes('= ?')[origem];
    const junta = (a) => `LEFT JOIN onedrive_envios e${a} ON e${a}.prestador_id = y.prestador_id AND e${a}.origem = '${origem}' AND e${a}.ref_id = y.ref_id AND e${a}.arquivo = '${a}'`;
    const falta = (a) => `(e${a}.situacao IS DISTINCT FROM y.versao AND (e${a}.proxima_em IS NULL OR e${a}.proxima_em <= ?))`;
    const hora = agora();
    return db.all(`SELECT * FROM (SELECT y.*, ${falta('xml')} AS falta_xml, (y.tem_pdf AND ${falta('pdf')}) AS falta_pdf, (COALESCE(exml.tentativas, 0) + COALESCE(epdf.tentativas, 0) > 0) AS ja_falhou
        FROM (SELECT x.prestador_id, ${f.colunas}, ${f.ref} AS ref_id, ${f.versao} AS versao, (${f.temPdf}) AS tem_pdf FROM ${f.de}) y ${junta('xml')} ${junta('pdf')}) z
      WHERE falta_xml OR falta_pdf ORDER BY ja_falhou, falta_xml DESC, ${f.ordem}, ref_id LIMIT ${Number(limite)}`, hora, hora, prestadorId);
  }

  // As notas com falha, para a pessoa saber qual é, de que empresa e o motivo.
  async function falhas(usuarioId, limite = 50) {
    const linhas = await db.all(`WITH ${DA_CONTA}, ${ARQUIVOS} SELECT prestador_id, origem, ref_id, arquivo, tentativas, proxima_em, erro_cifrado FROM arquivos
      WHERE NOT copiado AND tentativas > 0 ORDER BY enviado_em DESC, prestador_id, ref_id, arquivo LIMIT ${Number(limite)}`, usuarioId);
    const notas = new Map();
    const buscar = async (origens, sql, ler) => {
      const alvo = linhas.filter((x) => origens.includes(x.origem));
      if (!alvo.length) return;
      for (const n of await db.all(`${sql} IN (${alvo.map(() => '?').join(',')})`, ...alvo.map((x) => x.ref_id))) notas.set(`${n.prestador_id}:${n.ref}`, ler(n));
    };
    await buscar(['nfse_prestada'], 'SELECT id AS ref, prestador_id, n_nfse, competencia FROM notas WHERE id', (n) => ({ numero: n.n_nfse, data: n.competencia }));
    await buscar(['nfse_tomada'], 'SELECT id AS ref, prestador_id, n_nfse, competencia, resumo_cifrado FROM notas_tomadas WHERE id',
      (n) => ({ numero: n.n_nfse, data: n.competencia, emitente: decifrarJson(n.resumo_cifrado)?.emitente?.nome || null }));
    await buscar(['nfe_entrada'], "SELECT chave_indice AS ref, prestador_id, chave_cifrada, data_emissao FROM nfe_documentos WHERE tipo_documento = 'nota' AND chave_indice",
      (n) => { const c = decifrar(n.chave_cifrada); return { numero: c?.length === 44 ? String(Number(c.slice(25, 34))) : null, data: n.data_emissao }; });
    await buscar(EMITIDAS_NA_SEFAZ.map((x) => x[1]), 'SELECT id AS ref, prestador_id, serie, numero, emitido_em FROM dfe_documentos WHERE id', (n) => ({ numero: `${n.serie}-${n.numero}`, data: n.emitido_em }));
    return linhas.map((x) => ({ empresaId: x.prestador_id, tipo: PASTAS_TIPO[x.origem], arquivo: x.arquivo, tentativas: x.tentativas, proximaEm: x.proxima_em,
      motivo: x.erro_cifrado ? decifrar(x.erro_cifrado) : null, ...notas.get(`${x.prestador_id}:${x.ref_id}`) }));
  }

  return { porEmpresa, haVencidos, contasComPendencia, lote, falhas };
}
