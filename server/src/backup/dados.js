// Dados de UMA conta no backup: o que entra, como sai do banco e como volta.
//
// - Entra tudo o que reconstrói o estado da conta: empresas e parâmetros fiscais, certificados (inclusive o do
//   escritório), clientes, serviços, notas (rascunhos, XML da DPS e da NFS-e, situação), notas tomadas com o XML,
//   posição da leitura na Receita (NSU), assistente de IA (configuração e conversas), e-mail das notas (configuração
//   de envio e histórico do que foi enviado), numeração das DPS e auditoria.
// - Não entra o que é da identidade e da sessão (e-mail, senha, gov.br, sessões, aparelhos), nem caches e limites.
// - Campos cifrados com a chave mestra do servidor saem DECIFRADOS dentro do arquivo (que é inteiro cifrado com a
//   senha do backup) e voltam cifrados com a chave do servidor que restaura: o backup serve até para um servidor
//   reinstalado com outra chave. Índices cegos (busca por CPF/CNPJ/chave) são recalculados na restauração.
import { createHash } from 'node:crypto';
import { cifrar, decifrarBuffer, indiceCego } from '../security/cripto.js';
import { formatarDocumento } from '../util/documentos.js';
import { ErroApp } from '../util/erros.js';
import { CAMPOS_CONTATO, CAMPOS_FISCAIS } from '../db/repositorio.js';
import { canonico } from './formato.js';
import { agendarDesligamentoAcbr } from '../nfe/desligamento.js';

// 2: e-mail das notas (configuração de envio da conta e histórico de envios de cada nota).
// 3: NF-e recebidas (configuração da busca pela ACBr, documentos lidos com o XML e manifestações do destinatário).
// 4: NFC-e, CT-e e NFCom (dados da empresa, configuração, documentos e produtos).
// 5: NF-e (cartas de correção).
export const ESQUEMA = 5;
const T = 'texto'; const I = 'inteiro'; const C = 'cifrado'; const CJ = 'cifrado-json'; const CB = 'cifrado-binario';
const col = (nome, tipo = T, obrigatoria = false, padrao = null) => ({ nome, tipo, obrigatoria, padrao });
const texto = (v) => (v === null || v === undefined || v === '' ? null : typeof v === 'string' ? v : Buffer.from(v.$b64, 'base64').toString('utf8'));
const json = (v) => { const t = texto(v); return t ? JSON.parse(t) : null; };

// escopo: 'conta' = linha com usuario_id; 'empresa' = linha de uma empresa da conta (prestador_id).
// ignorar: colunas que existem no banco mas não vão para o backup (dono, ordem interna, índices recalculados).
export const TABELAS = [
  { nome: 'prestadores', escopo: 'conta', ordem: 'id', ignorar: ['usuario_id', 'documento_indice'],
    colunas: [col('id', T, true), col('documento_cifrado', C), col('tipo_documento'), col('nome'), col('municipio_ibge'), col('op_simp_nac'),
      col('reg_esp_trib', T, false, '0'), col('inscricao_municipal'), col('contato_cifrado', CJ), col('serie_dps', T, true, '1'), col('versao', I, true, 1),
      col('config_fiscal'), col('ambiente', T, true, 'producao_restrita'), col('criado_em', T, true), col('atualizado_em', T, true), col('usa_procuracao', I, true, 0)],
    indices: { documento_indice: (l) => (texto(l.documento_cifrado) ? indiceCego(texto(l.documento_cifrado)) : null) } },
  { nome: 'certificados', escopo: 'empresa', ordem: 'id', ignorar: [],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('pfx_cifrado', CB, true), col('senha_cifrada', C, true), col('titular'),
      col('documento_cifrado', C), col('emissor'), col('valido_de'), col('valido_ate'), col('criado_em', T, true), col('removido_em')] },
  { nome: 'clientes', escopo: 'empresa', ordem: 'id', ignorar: ['documento_indice'],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('dados_cifrados', CJ, true), col('criado_em', T, true), col('atualizado_em', T, true), col('usado_em')],
    indices: { documento_indice: (l) => { const d = json(l.dados_cifrados); return d?.documento ? indiceCego(d.documento) : null; } } },
  { nome: 'servicos', escopo: 'empresa', ordem: 'id', ignorar: [],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('apelido', T, true), col('c_trib_nac', T, true), col('c_trib_mun'), col('c_nbs'),
      col('descricao', T, true), col('valor_padrao'), col('criado_em', T, true), col('atualizado_em', T, true), col('usado_em')] },
  { nome: 'notas', escopo: 'empresa', ordem: 'ordem', ignorar: ['ordem', 'id_dps_indice', 'chave_indice'],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('situacao', T, true), col('origem_id'), col('rascunho_cifrado', CJ, true), col('valor'),
      col('competencia'), col('ambiente'), col('contexto_emitente_cifrado', CJ), col('processamento_token'), col('processamento_ate'),
      col('proxima_verificacao_em'), col('verificacoes', I, true, 0), col('serie'), col('n_dps'), col('id_dps_cifrado', C), col('dps_xml_cifrado', C),
      col('chave_cifrada', C), col('n_nfse'), col('nfse_xml_cifrado', C), col('erros_json'), col('alertas_json'), col('tentativas', I, true, 0),
      col('ultimo_envio_em'), col('emitida_em'), col('criado_em', T, true), col('atualizado_em', T, true), col('versao', I, true, 1),
      col('canal'), col('importada_conferida', I, true, 0), col('cancelamento_cifrado', CJ)],
    indices: { id_dps_indice: (l) => (texto(l.id_dps_cifrado) ? indiceCego(texto(l.id_dps_cifrado)) : null),
      chave_indice: (l) => (texto(l.chave_cifrada) ? indiceCego(texto(l.chave_cifrada)) : null) } },
  // E-mails enviados com cada nota (depois de notas: aponta para elas).
  { nome: 'notas_emails', escopo: 'empresa', ordem: 'id', ignorar: [],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('nota_id', T, true), col('dados_cifrados', CJ, true), col('enviado_em', T, true)] },
  { nome: 'notas_tomadas', escopo: 'empresa', ordem: 'id', ignorar: ['chave_indice', 'chave_irregular'],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('ambiente', T, true), col('nsu', I, true), col('chave_cifrada', C, true),
      col('resumo_cifrado', CJ, true), col('n_nfse'), col('competencia'), col('emitida_em'), col('valor'), col('valor_liquido'),
      col('iss_retido', I, true, 0), col('situacao', T, true, 'normal'), col('xml_cifrado', C, true), col('baixada_em', T, true)],
    indices: { chave_indice: (l) => indiceCego(texto(l.chave_cifrada)) } },
  // Posição da leitura no ADN. O índice é HMAC de "nsu:<CNPJ consultado>": sai o CNPJ (para recalcular em outro servidor).
  { nome: 'distribuicao_dfe', escopo: 'empresa', ordem: 'prestador_id', ignorar: ['documento_indice', 'tentativa_em'],
    colunas: [col('prestador_id', T, true), col('ambiente', T, true), col('documento_consulta'), col('indice_original'), col('ultimo_nsu', I, true, 0),
      col('sincronizado_em'), col('leitura', I, true, 2), col('falha_em'), col('falha_cifrada', C), col('certificado_cifrado', C)] },
  // NF-e recebidas (mercadorias). A trava de leitura em andamento não vai para o backup, nem a confirmação da ACBr: depois de
  // restaurar, a leitura seguinte envia a configuração de novo.
  { nome: 'nfe_distribuicao', escopo: 'empresa', ordem: 'prestador_id', ignorar: ['sincronizando_ate', 'ultima_tentativa_em', 'acbr_confirmada_em'],
    colunas: [col('prestador_id', T, true), col('ativa', I, true, 0), col('ambiente', T, true, 'producao'), col('ciencia_automatica', I, true, 0),
      col('intervalo_horas', I, true, 24), col('cadastro_cifrado', CJ), col('empresa_cadastrada_em'), col('certificado_enviado_id'), col('certificado_enviado_em'),
      col('configurada_em'), col('ultima_sincronizacao_em'), col('ultimo_nsu', I, true, 0), col('cursor'), col('ultimo_erro_cifrado', C), col('ultimo_erro_em'),
      col('criado_em', T, true), col('atualizado_em', T, true), col('aceite_acbr_em'), col('aceite_acbr_versao'),
      col('fonte', T, true, 'acbr'), col('nsu_lacunas')] },
  // Espera entre downloads e conferência do destinatário são técnicas: a leitura seguinte refaz a partir do XML.
  { nome: 'nfe_documentos', escopo: 'empresa', ordem: 'id', ignorar: ['chave_indice', 'xml_tentativas', 'xml_proxima_em', 'terceiro'],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('ambiente', T, true), col('acbr_id', T, true), col('nsu', I), col('esquema', T, true),
      col('tipo_documento', T, true), col('resumo', I, true, 0), col('chave_cifrada', C), col('tipo_evento'), col('numero_sequencial', I), col('data_evento'),
      col('data_autorizacao'), col('data_emissao'), col('tipo_nfe', I), col('valor'), col('dados_cifrados', CJ), col('xml_cifrado', C), col('xml_sha256'),
      col('xml_baixado_em'), col('recebido_em'), col('criado_em', T, true)],
    indices: { chave_indice: (l) => (texto(l.chave_cifrada) ? indiceCego(texto(l.chave_cifrada)) : null) } },
  // Quem registrou (usuário) é identidade: não vai no backup.
  { nome: 'nfe_manifestacoes', escopo: 'empresa', ordem: 'id', ignorar: ['chave_indice', 'criado_por'],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('ambiente', T, true), col('chave_cifrada', C, true), col('tipo_evento', T, true),
      col('justificativa_cifrada', C), col('situacao', T, true), col('acbr_id'), col('codigo_status', I), col('motivo_status'), col('numero_protocolo'),
      col('data_registro'), col('automatica', I, true, 0), col('criado_em', T, true), col('atualizado_em', T, true)],
    indices: { chave_indice: (l) => indiceCego(texto(l.chave_cifrada)) } },
  // NFC-e, CT-e e NFCom. A numeração por CNPJ é do servidor (ver aplicarPlano): sobe até o maior número dos documentos.
  { nome: 'dfe_emitentes', escopo: 'empresa', ordem: 'prestador_id', ignorar: [],
    colunas: [col('prestador_id', T, true), col('dados_cifrados', CJ, true), col('atualizado_em', T, true)] },
  { nome: 'dfe_config', escopo: 'empresa', ordem: 'prestador_id, modelo', ignorar: [],
    colunas: [col('prestador_id', T, true), col('modelo', T, true), col('ativa', I, true, 0), col('ambiente', T, true, 'homologacao'), col('serie', I, true, 1), col('dados_cifrados', CJ),
      col('criado_em', T, true), col('atualizado_em', T, true)] },
  { nome: 'dfe_documentos', escopo: 'empresa', ordem: 'id', ignorar: ['chave_indice'],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('modelo', T, true), col('ambiente', T, true), col('situacao', T, true), col('serie', I), col('numero', I), col('codigo'),
      col('chave_cifrada', C), col('rascunho_cifrado', CJ, true), col('destinatario_cifrado', CJ), col('valor'), col('emitido_em'), col('xml_cifrado', C), col('xml_anterior_cifrado', CJ), col('xml_autorizado_cifrado', C), col('protocolo'),
      col('autorizado_em'), col('erros_json'), col('tentativas', I, true, 0), col('enviado_em'), col('processamento_ate'), col('proxima_verificacao_em'), col('cancelamento_cifrado', CJ), col('origem_id'),
      col('correcoes_cifrado', CJ), col('correcoes', I, true, 0), col('versao', I, true, 1), col('criado_em', T, true), col('atualizado_em', T, true)],
    indices: { chave_indice: (l) => (texto(l.chave_cifrada) ? indiceCego(texto(l.chave_cifrada)) : null) } },
  { nome: 'dfe_produtos', escopo: 'empresa', ordem: 'id', ignorar: [],
    colunas: [col('id', T, true), col('prestador_id', T, true), col('modelo', T, true), col('codigo', T, true), col('dados_cifrados', CJ, true), col('usado_em'), col('criado_em', T, true), col('atualizado_em', T, true)] },
  { nome: 'certificados_procurador', escopo: 'conta', ordem: 'id', ignorar: ['usuario_id'],
    colunas: [col('id', T, true), col('pfx_cifrado', CB, true), col('senha_cifrada', C, true), col('titular'), col('tipo_documento'),
      col('documento_cifrado', C), col('emissor'), col('valido_de'), col('valido_ate'), col('criado_em', T, true), col('removido_em')] },
  { nome: 'ia_config', escopo: 'conta', ordem: 'provedor', ignorar: ['usuario_id'],
    colunas: [col('provedor', T, true), col('modelo', T, true), col('chave_cifrada', C), col('base_url'), col('esforco'),
      col('emissao_autonoma', I, true, 0), col('atualizado_em', T, true)] },
  { nome: 'ia_conversas', escopo: 'conta', ordem: 'id', ignorar: ['usuario_id', 'ocupada_ate'],
    colunas: [col('id', T, true), col('prestador_id'), col('titulo_cifrado', C), col('mensagens_cifradas', CJ, true), col('pendentes_cifrados', CJ),
      col('versao', I, true, 1), col('criado_em', T, true), col('atualizado_em', T, true)] },
  { nome: 'email_config', escopo: 'conta', ordem: 'atualizado_em', ignorar: ['usuario_id'],
    colunas: [col('dados_cifrados', CJ, true), col('atualizado_em', T, true)] },
  // Numeração das DPS por emitente: na restauração ela só sobe (número já usado na Receita nunca volta).
  { nome: 'contadores_dps', escopo: 'derivada', ordem: 'documento', ignorar: [],
    colunas: [col('documento', T, true), col('ambiente', T, true), col('serie', T, true), col('ultimo', I, true)] },
  // Auditoria: na restauração é somada à atual (nada do histórico atual é apagado).
  { nome: 'auditoria', escopo: 'derivada', ordem: 'id', ignorar: [],
    colunas: [col('id', I), col('prestador_id'), col('acao', T, true), col('entidade'), col('entidade_id'), col('detalhes'), col('ip'), col('criado_em', T, true)] },
];
export const POR_NOME = Object.fromEntries(TABELAS.map((t) => [t.nome, t]));
// Tabelas que a restauração substitui (as demais são somadas: numeração e auditoria).
export const SUBSTITUIDAS = TABELAS.filter((t) => t.escopo !== 'derivada').map((t) => t.nome);
const SENTINELA = 'nota-sem-stress:backup:sentinela-indice';
// Campos da própria linha da empresa: dentro do contato ou dos parâmetros fiscais, só num arquivo adulterado.
const IDENTIDADE_EMPRESA = new Set(['id', 'usuarioId', 'versao', 'tipoDocumento', 'documento', 'nome', 'municipioIbge', 'opSimpNac', 'regEspTrib', 'inscricaoMunicipal',
  'serieDps', 'ambiente', 'usaProcuracao']);
// Numeração das DPS: maior número aceito num backup (a coluna vai até 2.147.483.647: sobra faixa para continuar
// emitindo) e o quanto a restauração pode avançar a numeração que já existe neste servidor.
export const MAX_NUMERO_DPS = 2_000_000_000;
export const SALTO_NUMERO_DPS = 100_000;

const erro = (mensagem, extra = {}) => new ErroApp(422, mensagem, { codigo: 'BACKUP_INVALIDO', ...extra });
const vazio = (v) => v === null || v === undefined;

// ---------------------------------------------------------------- exportação
const utf8 = new TextDecoder('utf-8', { fatal: true });
function decifrarCampo(valor, tipo) {
  if (vazio(valor)) return null;
  if (valor === '') return ''; // material apagado (ex.: certificado removido)
  const bruto = decifrarBuffer(valor);
  if (tipo === CB) return { $b64: bruto.toString('base64') };
  try { return utf8.decode(bruto); } catch { return { $b64: bruto.toString('base64') }; }
}

// SHA-256 de uma tabela: uma linha canônica por registro, calculado em fluxo (sem montar tudo na memória).
export const hashLinhas = (linhas) => {
  const h = createHash('sha256');
  for (const l of linhas) h.update(`${canonico(l)}\n`);
  return h.digest('hex');
};

async function colunasDoBanco(db, tabela) {
  return (await db.all("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ?", tabela)).map((r) => r.c);
}

// Tabelas da conta que ficam de fora de propósito: identidade, sessão e o próprio histórico de backups.
// OneDrive: a conexão se refaz em um toque, e o registro do que já foi copiado é técnico (sem ele, os arquivos só são
// enviados de novo, substituindo os mesmos).
// Cancelamento de nota ainda desconhecida: registro técnico da leitura da fila da Receita.
// ACBr: a fila de desligamentos é do servidor (CNPJ que já saíram do app), não da conta.
export const FORA_DO_BACKUP = ['sessoes', 'recuperacoes_senha', 'aparelhos_confiaveis', 'govbr_fluxos', 'email_oauth_fluxos', 'backups', 'backup_operacoes',
  'segundo_fator', 'codigos_reserva', 'entradas_pendentes',
  'onedrive_config', 'onedrive_envios', 'cancelamentos_sem_nota', 'acbr_desligamentos',
  // De quem é o CNPJ na ACBr: só o servidor decide (com o certificado). Vindo de um arquivo, daria as NF-e de outra empresa.
  'nfe_titulares'];

// Confere que o backup cobre todas as colunas do banco (coluna nova sem regra = backup incompleto: recusa) e
// toda tabela com dados de conta ou de empresa (tabela nova esquecida aqui também recusa).
export async function conferirCobertura(db) {
  const faltando = [];
  const comDono = await db.all("SELECT DISTINCT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('usuario_id', 'prestador_id')");
  for (const { t } of comDono) if (!POR_NOME[t] && !FORA_DO_BACKUP.includes(t)) faltando.push(`${t} (tabela inteira)`);
  for (const t of TABELAS.filter((x) => x.escopo !== 'derivada')) {
    const conhecidas = new Set([...t.colunas.map((c) => c.nome), ...t.ignorar]);
    for (const c of await colunasDoBanco(db, t.nome)) if (!conhecidas.has(c)) faltando.push(`${t.nome}.${c}`);
  }
  return faltando;
}

// Lê a conta inteira numa única transação (retrato consistente) e devolve o conteúdo do backup.
export async function exportarConta(db, usuarioId, { app = '0', agora = new Date().toISOString() } = {}) {
  return await db.transacao(async () => {
    const faltando = await conferirCobertura(db);
    if (faltando.length) throw new ErroApp(500, `O backup não sabe tratar as colunas ${faltando.join(', ')}. Nada foi gerado.`, { codigo: 'BACKUP_COBERTURA' });
    const conta = await db.get('SELECT id, email, nome FROM usuarios WHERE id = ?', usuarioId);
    if (!conta) throw new ErroApp(404, 'Conta não encontrada.');
    const tabelas = {};
    const avisos = [];
    const empresaDe = 'prestador_id IN (SELECT id FROM prestadores WHERE usuario_id = ?)';
    const prestadoresBrutos = await db.all('SELECT * FROM prestadores WHERE usuario_id = ? ORDER BY id', usuarioId);
    const docs = new Map(prestadoresBrutos.map((p) => [p.id, p.documento_cifrado ? texto(decifrarCampo(p.documento_cifrado, C)) : null]));

    for (const t of TABELAS.filter((x) => x.escopo !== 'derivada')) {
      let linhas;
      if (t.nome === 'prestadores') linhas = prestadoresBrutos;
      else if (t.escopo === 'conta') linhas = await db.all(`SELECT * FROM ${t.nome} WHERE usuario_id = ? ORDER BY ${t.ordem}`, usuarioId);
      else linhas = await db.all(`SELECT * FROM ${t.nome} WHERE ${empresaDe} ORDER BY ${t.ordem}${t.nome === 'distribuicao_dfe' ? ', ambiente, documento_indice' : t.ordem === 'id' || ['nfe_distribuicao', 'dfe_emitentes', 'dfe_config'].includes(t.nome) ? '' : ', id'}`, usuarioId);
      tabelas[t.nome] = linhas.map((bruta) => {
        const l = {};
        for (const c of t.colunas) {
          if (c.nome === 'documento_consulta' || c.nome === 'indice_original') continue;
          const v = bruta[c.nome];
          l[c.nome] = [C, CJ, CB].includes(c.tipo) ? decifrarCampo(v, c.tipo) : (vazio(v) ? null : c.tipo === I ? Number(v) : v);
        }
        if (t.nome === 'distribuicao_dfe') {
          // Qual CNPJ gerou o índice? Em geral o da própria empresa.
          const candidatos = [docs.get(bruta.prestador_id), ...docs.values()].filter(Boolean);
          const doc = candidatos.find((d) => indiceCego(`nsu:${d}`) === bruta.documento_indice);
          l.documento_consulta = doc || null;
          l.indice_original = doc ? null : bruta.documento_indice;
          if (!doc) avisos.push(`distribuicao_dfe: posição de leitura sem CNPJ identificado (empresa ${bruta.prestador_id}).`);
        }
        // Índice gravado diferente do recalculado = dado inconsistente no banco (a restauração corrige).
        for (const [coluna, f] of Object.entries(t.indices || {})) {
          const calculado = f(l);
          if ((bruta[coluna] ?? null) !== calculado) avisos.push(`${t.nome}.${coluna}: índice divergente na linha ${bruta.id || bruta.prestador_id}.`);
        }
        return l;
      });
    }
    // Numeração das DPS dos emitentes da conta.
    const porIndice = new Map([...new Set(docs.values())].filter(Boolean).map((d) => [indiceCego(`emitente:${d}`), d]));
    const contadores = porIndice.size
      ? await db.all(`SELECT * FROM contadores_dps WHERE emitente_indice IN (${[...porIndice.keys()].map(() => '?').join(',')}) ORDER BY emitente_indice, ambiente, serie`, ...porIndice.keys())
      : [];
    tabelas.contadores_dps = contadores.map((r) => ({ documento: porIndice.get(r.emitente_indice), ambiente: r.ambiente, serie: r.serie, ultimo: Number(r.ultimo) }))
      .sort((a, b) => canonico(a).localeCompare(canonico(b)));
    tabelas.auditoria = (await db.all('SELECT * FROM auditoria WHERE usuario_id = ? ORDER BY id', usuarioId)).map((r) => ({
      id: Number(r.id), prestador_id: r.prestador_id ?? null, acao: r.acao, entidade: r.entidade ?? null, entidade_id: r.entidade_id ?? null,
      detalhes: r.detalhes ?? null, ip: r.ip ?? null, criado_em: r.criado_em }));

    const manifesto = Object.fromEntries(Object.entries(tabelas).map(([nome, linhas]) => [nome, { linhas: linhas.length, sha256: hashLinhas(linhas) }]));
    return {
      esquema: ESQUEMA, geradoEm: agora, app,
      conta: { id: conta.id, nome: conta.nome || null, email: conta.email || null },
      sentinelaIndice: indiceCego(SENTINELA),
      tabelas, manifesto, avisos,
    };
  });
}

// ---------------------------------------------------------------- validação (antes de qualquer alteração)
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
function conferirValor(t, c, v, onde) {
  if (vazio(v)) { if (c.obrigatoria) throw erro(`Backup inválido: ${onde}.${c.nome} é obrigatório.`); return; }
  const tipoErrado = () => erro(`Backup inválido: ${onde}.${c.nome} tem formato inesperado.`);
  switch (c.tipo) {
    case T: if (typeof v !== 'string') throw tipoErrado(); break;
    case I: if (!Number.isSafeInteger(v)) throw tipoErrado(); break;
    case CB: if (v !== '' && !(v && typeof v === 'object' && typeof v.$b64 === 'string' && B64.test(v.$b64) && Object.keys(v).length === 1)) throw tipoErrado(); break;
    case C: if (typeof v !== 'string' && !(v && typeof v === 'object' && typeof v.$b64 === 'string' && B64.test(v.$b64) && Object.keys(v).length === 1)) throw tipoErrado(); break;
    case CJ:
      if (typeof v !== 'string') throw tipoErrado();
      if (v !== '') { try { JSON.parse(v); } catch { throw erro(`Backup inválido: ${onde}.${c.nome} não é um JSON válido.`); } }
      break;
    default: throw tipoErrado();
  }
}

// Confere o conteúdo inteiro (estrutura, manifesto, tipos, referências e unicidade) e devolve o plano de restauração.
// Backups de versões anteriores (tabelas ou colunas que ainda não existiam) recebem os valores padrão.
export function validarConteudo(conteudo, { sentinelaAtual = indiceCego(SENTINELA) } = {}) {
  if (!conteudo || typeof conteudo !== 'object' || Array.isArray(conteudo)) throw erro('Backup inválido: conteúdo ilegível.');
  if (!Number.isInteger(conteudo.esquema) || conteudo.esquema < 1) throw erro('Backup inválido: versão dos dados desconhecida.');
  if (conteudo.esquema > ESQUEMA) {
    throw new ErroApp(422, `Este backup tem dados de uma versão mais nova do aplicativo (esquema ${conteudo.esquema}). Atualize o aplicativo para restaurá-lo.`, { codigo: 'BACKUP_VERSAO_NOVA' });
  }
  const { tabelas, manifesto } = conteudo;
  if (!tabelas || typeof tabelas !== 'object' || !manifesto || typeof manifesto !== 'object') throw erro('Backup inválido: faltam as tabelas ou o manifesto.');
  for (const nome of Object.keys(tabelas)) if (!POR_NOME[nome]) throw erro(`Backup inválido: tabela desconhecida "${nome}".`);
  for (const nome of Object.keys(manifesto)) if (!POR_NOME[nome]) throw erro(`Backup inválido: manifesto cita a tabela desconhecida "${nome}".`);

  const normalizadas = {};
  for (const t of TABELAS) {
    const m = manifesto[t.nome];
    const linhas = tabelas[t.nome];
    if (linhas === undefined && m === undefined) { normalizadas[t.nome] = []; continue; } // versão anterior: tabela não existia
    if (!Array.isArray(linhas) || !m || !Number.isInteger(m.linhas)) throw erro(`Backup incompleto: tabela ${t.nome} faltando ou sem manifesto.`);
    if (linhas.length !== m.linhas) throw erro(`Backup incompleto: ${t.nome} deveria ter ${m.linhas} linha(s) e tem ${linhas.length}.`);
    if (hashLinhas(linhas) !== m.sha256) throw erro(`Backup corrompido: o conteúdo de ${t.nome} não confere com o manifesto (SHA-256).`);
    const conhecidas = new Set(t.colunas.map((c) => c.nome));
    normalizadas[t.nome] = linhas.map((l, i) => {
      if (!l || typeof l !== 'object' || Array.isArray(l)) throw erro(`Backup inválido: linha ${i + 1} de ${t.nome}.`);
      for (const k of Object.keys(l)) if (!conhecidas.has(k)) throw erro(`Backup inválido: coluna desconhecida ${t.nome}.${k}.`);
      const n = {};
      for (const c of t.colunas) {
        const v = Object.hasOwn(l, c.nome) ? l[c.nome] : c.padrao;
        conferirValor(t, c, v, `${t.nome}[${i + 1}]`);
        n[c.nome] = vazio(v) ? null : v;
      }
      return n;
    });
  }
  const tb = normalizadas;

  // Unicidade e referências entre as tabelas do próprio backup.
  const unicos = (nome, chave, linhas = tb[nome]) => {
    const vistos = new Set();
    for (const l of linhas) {
      const k = chave(l);
      if (k === null) continue;
      if (vistos.has(k)) throw erro(`Backup inválido: registro repetido em ${nome}.`);
      vistos.add(k);
    }
  };
  for (const t of ['prestadores', 'certificados', 'clientes', 'servicos', 'notas', 'notas_emails', 'notas_tomadas', 'nfe_documentos', 'nfe_manifestacoes', 'dfe_documentos', 'dfe_produtos', 'certificados_procurador', 'ia_conversas']) unicos(t, (l) => l.id);
  if (tb.ia_config.length > 1) throw erro('Backup inválido: mais de uma configuração do assistente.');
  if (tb.email_config.length > 1) throw erro('Backup inválido: mais de uma configuração de e-mail.');
  const empresas = new Set(tb.prestadores.map((p) => p.id));
  for (const t of ['certificados', 'clientes', 'servicos', 'notas', 'notas_emails', 'notas_tomadas', 'distribuicao_dfe', 'nfe_distribuicao', 'nfe_documentos', 'nfe_manifestacoes', 'dfe_emitentes', 'dfe_config', 'dfe_documentos', 'dfe_produtos']) {
    for (const l of tb[t]) if (!empresas.has(l.prestador_id)) throw erro(`Backup inválido: ${t} aponta para uma empresa que não está no backup.`);
  }
  const notasDe = new Map(tb.notas.map((n) => [n.id, n.prestador_id]));
  for (const l of tb.notas_emails) if (notasDe.get(l.nota_id) !== l.prestador_id) throw erro('Backup inválido: e-mail enviado aponta para uma nota que não está no backup.');
  unicos('clientes', (l) => { const d = json(l.dados_cifrados); return d?.documento ? `${l.prestador_id}:${d.documento}` : null; });
  unicos('notas', (l) => (texto(l.chave_cifrada) ? `${l.prestador_id}:${texto(l.chave_cifrada)}` : null));
  unicos('notas', (l) => (texto(l.id_dps_cifrado) ? `${l.ambiente}:${texto(l.id_dps_cifrado)}` : null));
  unicos('notas_tomadas', (l) => `${l.prestador_id}:${l.ambiente}:${texto(l.chave_cifrada)}`);
  unicos('dfe_emitentes', (l) => l.prestador_id);
  unicos('dfe_config', (l) => `${l.prestador_id}:${l.modelo}`);
  unicos('dfe_documentos', (l) => (l.numero === null ? null : `${l.prestador_id}:${l.modelo}:${l.ambiente}:${l.serie}:${l.numero}`));
  unicos('dfe_documentos', (l) => (texto(l.chave_cifrada) ? `${l.prestador_id}:${texto(l.chave_cifrada)}` : null));
  unicos('dfe_produtos', (l) => `${l.prestador_id}:${l.modelo}:${l.codigo}`);
  for (const l of tb.dfe_documentos) if (l.numero !== null && !(l.numero >= 1 && l.numero <= 999_999_999 && l.serie >= 0 && l.serie <= 999)) throw erro('Backup inválido: numeração de nota fora da faixa aceita.');
  // A fonte das NF-e decide quem é consultado: qualquer outra coisa no arquivo vale como a ACBr.
  for (const l of tb.nfe_distribuicao) if (l.fonte !== 'sefaz') l.fonte = 'acbr';
  // Backup de antes da trava: duas manifestações conclusivas em andamento na mesma nota não cabem no banco. Fica a mais nova;
  // a outra volta como resultado incerto (o app confere com a ACBr).
  const conclusivas = new Set();
  for (const l of [...tb.nfe_manifestacoes].sort((a, b) => (a.criado_em < b.criado_em ? 1 : -1))) {
    if (!['enviando', 'pendente'].includes(l.situacao) || !['210200', '210220', '210240'].includes(l.tipo_evento)) continue;
    const nota = `${l.prestador_id}:${texto(l.chave_cifrada)}`;
    if (conclusivas.has(nota)) l.situacao = 'erro';
    conclusivas.add(nota);
  }
  unicos('contadores_dps', (l) => `${l.documento}:${l.ambiente}:${l.serie}`);
  // A numeração é compartilhada com as outras contas do servidor que emitem pelo mesmo CNPJ: só vale a dos emitentes
  // do próprio backup, e dentro da faixa.
  const emitentes = new Set(tb.prestadores.map((p) => texto(p.documento_cifrado)));
  for (const c of tb.contadores_dps) {
    if (!emitentes.has(c.documento)) throw erro('Backup inválido: numeração de DPS de um CNPJ que não está no backup.');
    if (c.ultimo < 0 || c.ultimo > MAX_NUMERO_DPS) throw erro('Backup inválido: numeração de DPS fora da faixa aceita.');
  }
  const mesmaChave = conteudo.sentinelaIndice === sentinelaAtual;
  // Posição de leitura sem CNPJ identificado só volta no mesmo servidor (mesma chave de índice).
  const descartadas = tb.distribuicao_dfe.filter((l) => !l.documento_consulta && !(mesmaChave && l.indice_original));
  tb.distribuicao_dfe = tb.distribuicao_dfe.filter((l) => !descartadas.includes(l));
  for (const l of tb.distribuicao_dfe) if (!l.documento_consulta && !l.indice_original) throw erro('Backup inválido: posição de leitura sem identificação.');
  unicos('distribuicao_dfe', (l) => `${l.prestador_id}:${l.ambiente}:${l.documento_consulta ? indiceCego(`nsu:${l.documento_consulta}`) : l.indice_original}`);

  const avisos = [...(Array.isArray(conteudo.avisos) ? conteudo.avisos.filter((a) => typeof a === 'string').slice(0, 50) : [])];
  for (const p of tb.prestadores) {
    for (const [coluna, campos] of [['contato_cifrado', CAMPOS_CONTATO], ['config_fiscal', CAMPOS_FISCAIS]]) {
      let o;
      try { o = json(p[coluna]); } catch { o = undefined; }
      if (o === undefined || (o !== null && (typeof o !== 'object' || Array.isArray(o)))) throw erro(`Backup inválido: prestadores.${coluna} tem formato inesperado.`);
      const extras = Object.keys(o || {}).filter((k) => !campos.includes(k));
      if (extras.some((k) => IDENTIDADE_EMPRESA.has(k))) throw erro('Backup inválido: os dados de uma empresa foram alterados para ela se passar por outra.');
      if (!extras.length) continue;
      p[coluna] = JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => campos.includes(k))));
      avisos.push(`prestadores.${coluna}: campo que esta versão não conhece ficou de fora (${extras.slice(0, 5).map((k) => k.slice(0, 40)).join(', ')}).`);
    }
  }
  if (descartadas.length) avisos.push(`${descartadas.length} posição(ões) de leitura na Receita não puderam ser recuperadas neste servidor: a próxima busca relê a fila desde o início (sem duplicar notas).`);
  return {
    esquema: conteudo.esquema, geradoEm: typeof conteudo.geradoEm === 'string' ? conteudo.geradoEm : null, app: typeof conteudo.app === 'string' ? conteudo.app : null,
    conta: conteudo.conta && typeof conteudo.conta === 'object' ? { id: String(conteudo.conta.id || ''), nome: conteudo.conta.nome || null, email: conteudo.conta.email || null } : null,
    mesmaChave, tabelas: tb, avisos,
    // O que a reexportação depois da restauração tem de reproduzir, tabela por tabela.
    esperado: Object.fromEntries(SUBSTITUIDAS.map((n) => [n, { linhas: tb[n].length, sha256: hashLinhas(tb[n]) }])),
  };
}

// Resumo legível do backup (para conferir antes de restaurar).
export function resumoDoPlano(plano) {
  const tb = plano.tabelas;
  const contar = (t, id) => tb[t].filter((l) => l.prestador_id === id).length;
  return {
    geradoEm: plano.geradoEm, app: plano.app, esquema: plano.esquema,
    empresas: tb.prestadores.map((p) => ({ id: p.id, nome: p.nome, documento: formatarDocumento(p.tipo_documento || 'CNPJ', texto(p.documento_cifrado) || ''),
      notas: contar('notas', p.id), tomadas: contar('notas_tomadas', p.id), clientes: contar('clientes', p.id), servicos: contar('servicos', p.id),
      certificado: tb.certificados.some((c) => c.prestador_id === p.id && !c.removido_em) })),
    contagens: Object.fromEntries(TABELAS.map((t) => [t.nome, tb[t.nome].length])),
  };
}

// ---------------------------------------------------------------- restauração
const recifrar = (v) => (vazio(v) ? null : v === '' ? '' : cifrar(typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.$b64, 'base64')));

async function inserirLote(db, tabela, colunas, linhas, sondas, sufixo = '') {
  const POR_LOTE = Math.max(1, Math.floor(6000 / colunas.length));
  for (let i = 0; i < linhas.length; i += POR_LOTE) {
    const lote = linhas.slice(i, i + POR_LOTE);
    const marcadores = lote.map(() => `(${colunas.map(() => '?').join(',')})`).join(',');
    await db.run(`INSERT INTO ${tabela} (${colunas.join(',')}) VALUES ${marcadores}${sufixo}`, ...lote.flatMap((l) => colunas.map((c) => (l[c] === undefined ? null : l[c]))));
    await sondas?.aposLote?.(tabela, i + lote.length);
  }
}

// Linhas já no formato do banco (cifradas com a chave deste servidor e com os índices recalculados).
function paraBanco(t, l, usuarioId) {
  const r = {};
  for (const c of t.colunas) {
    if (c.nome === 'documento_consulta' || c.nome === 'indice_original') continue;
    r[c.nome] = [C, CJ, CB].includes(c.tipo) ? recifrar(l[c.nome]) : l[c.nome];
  }
  for (const [coluna, f] of Object.entries(t.indices || {})) r[coluna] = f(l);
  if (t.nome === 'distribuicao_dfe') r.documento_indice = l.documento_consulta ? indiceCego(`nsu:${l.documento_consulta}`) : l.indice_original;
  if (t.escopo === 'conta') r.usuario_id = usuarioId;
  return r;
}

// Dados atuais da conta que podem colidir com os de OUTRA conta deste servidor (o banco recusaria no meio).
export async function conflitosComOutrasContas(db, usuarioId, plano) {
  const tb = plano.tabelas;
  const achados = [];
  const emPartes = async (valores, consulta) => {
    for (let i = 0; i < valores.length; i += 500) {
      const parte = valores.slice(i, i + 500);
      if (parte.length) achados.push(...await db.all(consulta(parte.map(() => '?').join(',')), ...parte, usuarioId));
    }
  };
  await emPartes(tb.prestadores.map((l) => l.id), (q) => `SELECT 'prestadores' AS t, id FROM prestadores WHERE id IN (${q}) AND usuario_id <> ?`);
  for (const t of ['certificados', 'clientes', 'servicos', 'notas', 'notas_emails', 'notas_tomadas']) {
    await emPartes(tb[t].map((l) => l.id), (q) => `SELECT '${t}' AS t, x.id FROM ${t} x JOIN prestadores p ON p.id = x.prestador_id WHERE x.id IN (${q}) AND p.usuario_id <> ?`);
  }
  for (const t of ['certificados_procurador', 'ia_conversas']) {
    await emPartes(tb[t].map((l) => l.id), (q) => `SELECT '${t}' AS t, id FROM ${t} WHERE id IN (${q}) AND usuario_id <> ?`);
  }
  const porTabela = {};
  for (const a of achados) porTabela[a.t] = (porTabela[a.t] || 0) + 1;
  return { total: achados.length, porTabela };
}

// Nota que já foi à Receita não volta atrás. Restaurar um backup de antes da emissão traria a nota de volta como rascunho,
// e o app a emitiria de novo: duas NFS-e do mesmo serviço. Então, nas empresas que o backup traz, valem as notas daqui
// que já saíram do rascunho, e também as que no backup aparecem "em envio" e aqui já se resolveram.
const NA_RECEITA = ['enviando', 'pendente', 'emitida', 'cancelada'];
export async function notasQueFicam(db, usuarioId, plano) {
  const noBackup = new Map(plano.tabelas.notas.map((n) => [n.id, n]));
  const empresas = new Set(plano.tabelas.prestadores.map((p) => p.id));
  const atuais = await db.all('SELECT n.id, n.prestador_id, n.situacao, n.nfse_xml_cifrado IS NOT NULL AS com_xml FROM notas n JOIN prestadores p ON p.id = n.prestador_id WHERE p.usuario_id = ?', usuarioId);
  return atuais.filter((n) => {
    if (!empresas.has(n.prestador_id)) return false;
    const b = noBackup.get(n.id);
    if (!NA_RECEITA.includes(n.situacao)) return !!b && ['enviando', 'pendente'].includes(b.situacao);
    // Igual nos dois (emitida ou cancelada, com o XML): vale a do backup, que pode estar devolvendo um dado perdido.
    return !(b && b.situacao === n.situacao && ['emitida', 'cancelada'].includes(b.situacao) && (b.nfse_xml_cifrado || !n.com_xml));
  });
}

// O mesmo para NFC-e, CT-e e NFCom: fica a daqui sempre que já tiver número (o número pertence a ela).
export async function dfesQueFicam(db, usuarioId, plano) {
  const noBackup = new Map(plano.tabelas.dfe_documentos.map((n) => [n.id, n]));
  const empresas = new Set(plano.tabelas.prestadores.map((p) => p.id));
  const atuais = await db.all('SELECT d.id, d.prestador_id, d.situacao, d.xml_autorizado_cifrado IS NOT NULL AS com_xml, d.correcoes FROM dfe_documentos d JOIN prestadores p ON p.id = d.prestador_id WHERE p.usuario_id = ? AND d.numero IS NOT NULL', usuarioId);
  return atuais.filter((n) => {
    const b = noBackup.get(n.id);
    return empresas.has(n.prestador_id) && !(b && b.situacao === n.situacao && ['emitida', 'cancelada'].includes(b.situacao) && (b.xml_autorizado_cifrado || !n.com_xml) && (b.correcoes ?? 0) >= n.correcoes);
  });
}

// Contagens atuais da conta e o que se perderia (notas que estão no app e não no backup).
export async function estadoAtual(db, usuarioId, plano = null) {
  const contar = async (sql) => Number((await db.get(sql, usuarioId))?.n || 0);
  const emp = 'prestador_id IN (SELECT id FROM prestadores WHERE usuario_id = ?)';
  const contagens = {
    prestadores: await contar('SELECT count(*) AS n FROM prestadores WHERE usuario_id = ?'),
    certificados: await contar(`SELECT count(*) AS n FROM certificados WHERE ${emp}`),
    clientes: await contar(`SELECT count(*) AS n FROM clientes WHERE ${emp}`),
    servicos: await contar(`SELECT count(*) AS n FROM servicos WHERE ${emp}`),
    notas: await contar(`SELECT count(*) AS n FROM notas WHERE ${emp}`),
    notas_tomadas: await contar(`SELECT count(*) AS n FROM notas_tomadas WHERE ${emp}`),
    certificados_procurador: await contar('SELECT count(*) AS n FROM certificados_procurador WHERE usuario_id = ?'),
    ia_conversas: await contar('SELECT count(*) AS n FROM ia_conversas WHERE usuario_id = ?'),
  };
  let foraDoBackup = null;
  if (plano) {
    const noBackup = new Set(plano.tabelas.notas.map((n) => n.id));
    const atuais = await db.all(`SELECT id, situacao FROM notas WHERE ${emp}`, usuarioId);
    const ficam = new Set((await notasQueFicam(db, usuarioId, plano)).map((n) => n.id));
    const fora = atuais.filter((n) => !noBackup.has(n.id) && !ficam.has(n.id));
    const empresasBackup = new Set(plano.tabelas.prestadores.map((p) => p.id));
    foraDoBackup = {
      // Já foram à Receita depois do backup: continuam como estão, em vez de voltar a rascunho.
      mantidas: ficam.size + (await dfesQueFicam(db, usuarioId, plano)).length,
      notas: fora.length, emitidas: fora.filter((n) => ['emitida', 'cancelada'].includes(n.situacao)).length,
      emAberto: fora.filter((n) => ['pendente', 'enviando'].includes(n.situacao)).length,
      empresas: (await db.all('SELECT id, nome FROM prestadores WHERE usuario_id = ?', usuarioId)).filter((p) => !empresasBackup.has(p.id)).map((p) => p.nome || 'Empresa sem nome'),
    };
  }
  return { contagens, foraDoBackup };
}

// Troca os dados da conta pelos do backup. Precisa rodar DENTRO de uma transação (quem chama garante).
export async function aplicarPlano(db, usuarioId, plano, { sondas } = {}) {
  const tb = plano.tabelas;
  // 1) Apaga só o que é desta conta (as empresas levam em cascata certificados, clientes, serviços, notas, tomadas e NSU).
  await db.run('DELETE FROM ia_conversas WHERE usuario_id = ?', usuarioId);
  await db.run('DELETE FROM ia_config WHERE usuario_id = ?', usuarioId);
  await db.run('DELETE FROM email_config WHERE usuario_id = ?', usuarioId);
  await db.run('DELETE FROM certificados_procurador WHERE usuario_id = ?', usuarioId);
  // Empresa ativa agora que não esteja (ou não esteja ativa) no backup: a busca automática dela sai da ACBr. As que
  // continuam ativas depois da restauração são tiradas da fila sem nada ser desligado.
  await agendarDesligamentoAcbr(db, { usuarioId });
  // Cancelamentos já lidos na fila da Receita, de notas que o app ainda não conhecia: a fila não os repete, então
  // atravessam a restauração (nas empresas que continuam existindo).
  // As notas que já foram à Receita (e o histórico de e-mails delas) saem de lado antes de apagar, e voltam por cima do backup.
  const ficam = (await notasQueFicam(db, usuarioId, plano)).map((n) => n.id);
  const dfes = (await dfesQueFicam(db, usuarioId, plano)).map((n) => n.id);
  plano.mantidas = { notas: new Set(ficam), notas_emails: new Set(), substituidas: new Set(), dfes: new Set(dfes), dfesSubstituidos: new Set() };
  await db.run('DROP TABLE IF EXISTS dfes_que_ficam');
  await db.run('CREATE TEMP TABLE dfes_que_ficam ON COMMIT DROP AS SELECT d.* FROM dfe_documentos d WHERE d.id = ANY(?::text[])', dfes);
  await db.run('DROP TABLE IF EXISTS notas_que_ficam'); await db.run('DROP TABLE IF EXISTS emails_que_ficam');
  await db.run('CREATE TEMP TABLE notas_que_ficam ON COMMIT DROP AS SELECT n.* FROM notas n WHERE n.id = ANY(?::text[])', ficam);
  await db.run('CREATE TEMP TABLE emails_que_ficam ON COMMIT DROP AS SELECT e.* FROM notas_emails e WHERE e.nota_id = ANY(?::text[])', ficam);
  const cancelamentos = await db.all('SELECT c.prestador_id, c.chave_indice, c.visto_em FROM cancelamentos_sem_nota c JOIN prestadores p ON p.id = c.prestador_id WHERE p.usuario_id = ?', usuarioId);
  await db.run('DELETE FROM prestadores WHERE usuario_id = ?', usuarioId);
  await sondas?.aposApagar?.();
  // 2) Insere o backup, das empresas para as dependentes (as notas na ordem original de criação).
  for (const nome of SUBSTITUIDAS) {
    const t = POR_NOME[nome];
    const linhas = tb[nome].map((l) => paraBanco(t, l, usuarioId));
    if (!linhas.length) continue;
    await inserirLote(db, nome, Object.keys(linhas[0]), linhas, sondas);
  }
  if (ficam.length) {
    // Sai do backup a versão antiga da mesma nota: o mesmo id, a mesma chave de acesso ou a mesma DPS.
    const saem = await db.all(`SELECT DISTINCT n.id FROM notas n JOIN notas_que_ficam f ON n.id = f.id
      OR (n.prestador_id = f.prestador_id AND n.chave_indice = f.chave_indice) OR (n.ambiente = f.ambiente AND n.id_dps_indice = f.id_dps_indice)
      JOIN prestadores p ON p.id = n.prestador_id WHERE p.usuario_id = ?`, usuarioId);
    const ids = saem.map((n) => n.id);
    for (const e of await db.all('SELECT id FROM notas_emails WHERE nota_id = ANY(?::text[])', ids)) plano.mantidas.notas_emails.add(e.id);
    for (const id of ids) plano.mantidas.substituidas.add(id);
    await db.run('DELETE FROM notas WHERE id = ANY(?::text[])', ids);
    await db.run('INSERT INTO notas SELECT * FROM notas_que_ficam');
    await db.run('INSERT INTO notas_emails SELECT * FROM emails_que_ficam');
    for (const e of await db.all('SELECT id FROM emails_que_ficam')) plano.mantidas.notas_emails.add(e.id);
  }
  if (dfes.length) {
    // A versão do backup do mesmo documento (mesmo id, número ou chave) dá lugar à daqui.
    const saem = (await db.all(`SELECT DISTINCT d.id FROM dfe_documentos d JOIN dfes_que_ficam f ON d.id = f.id OR (d.prestador_id = f.prestador_id AND (d.chave_indice = f.chave_indice
      OR (d.modelo = f.modelo AND d.ambiente = f.ambiente AND d.serie = f.serie AND d.numero = f.numero))) JOIN prestadores p ON p.id = d.prestador_id WHERE p.usuario_id = ?`, usuarioId)).map((d) => d.id);
    for (const id of saem) plano.mantidas.dfesSubstituidos.add(id);
    await db.run('DELETE FROM dfe_documentos WHERE id = ANY(?::text[])', saem);
    await db.run('INSERT INTO dfe_documentos SELECT * FROM dfes_que_ficam');
  }
  // Numeração: só sobe, até o maior número já usado nos documentos.
  await db.run(`INSERT INTO dfe_numeracao (documento_indice, modelo, ambiente, serie, ultimo)
    SELECT p.documento_indice, d.modelo, d.ambiente, d.serie, max(d.numero) FROM dfe_documentos d JOIN prestadores p ON p.id = d.prestador_id
      WHERE p.usuario_id = ? AND d.numero IS NOT NULL AND p.documento_indice IS NOT NULL GROUP BY 1, 2, 3, 4
    ON CONFLICT (documento_indice, modelo, ambiente, serie) DO UPDATE SET ultimo = GREATEST(dfe_numeracao.ultimo, LEAST(EXCLUDED.ultimo, dfe_numeracao.ultimo::bigint + ${SALTO_NUMERO_DPS}))`, usuarioId);
  const restauradas = new Set(tb.prestadores.map((p) => p.id));
  for (const c of cancelamentos.filter((x) => restauradas.has(x.prestador_id))) {
    await db.run('INSERT INTO cancelamentos_sem_nota (prestador_id, chave_indice, visto_em) VALUES (?,?,?) ON CONFLICT DO NOTHING', c.prestador_id, c.chave_indice, c.visto_em);
  }
  // 3) Numeração das DPS: só sobe (GREATEST), nunca reaproveita número já usado. A que já existe neste servidor (talvez
  // usada por outra conta com o mesmo CNPJ) avança no máximo SALTO_NUMERO_DPS; num servidor novo, vale a do arquivo.
  for (const c of tb.contadores_dps) {
    // Sem numeração aqui (servidor novo): as notas emitidas depois do backup já usaram números que ele não conhece.
    c.novo = !await db.get('SELECT 1 AS x FROM contadores_dps WHERE emitente_indice = ? AND ambiente = ? AND serie = ?', indiceCego(`emitente:${c.documento}`), c.ambiente, c.serie);
    c.aplicado = Number((await db.get(`INSERT INTO contadores_dps (emitente_indice, ambiente, serie, ultimo) VALUES (?,?,?,?)
      ON CONFLICT (emitente_indice, ambiente, serie) DO UPDATE SET ultimo = GREATEST(contadores_dps.ultimo, LEAST(excluded.ultimo, contadores_dps.ultimo::bigint + ${SALTO_NUMERO_DPS}))
      RETURNING ultimo`, indiceCego(`emitente:${c.documento}`), c.ambiente, c.serie, c.ultimo)).ultimo);
  }
  // 4) Auditoria: soma ao histórico atual o que só existe no backup (nada é apagado).
  const chave = (a) => canonico([a.criado_em, a.acao, a.entidade ?? null, a.entidade_id ?? null, a.prestador_id ?? null, a.detalhes ?? null]);
  const existentes = new Set((await db.all('SELECT criado_em, acao, entidade, entidade_id, prestador_id, detalhes FROM auditoria WHERE usuario_id = ?', usuarioId)).map(chave));
  const novas = tb.auditoria.filter((a) => !existentes.has(chave(a))).map((a) => ({ usuario_id: usuarioId, prestador_id: a.prestador_id, acao: a.acao,
    entidade: a.entidade, entidade_id: a.entidade_id, detalhes: a.detalhes, ip: a.ip, criado_em: a.criado_em }));
  if (novas.length) await inserirLote(db, 'auditoria', Object.keys(novas[0]), novas, sondas);
}

// Nota "em envio" que veio só do backup: pode ter se resolvido (e sido refeita com outro número) depois dele. O app consulta a
// Receita, mas não reenvia sozinho; só a pessoa, em "Verificar situação". Chamar depois da conferência, na mesma transação.
export const segurarReenvios = (db, usuarioId, plano) => db.run(`UPDATE notas SET tentativas = GREATEST(tentativas, 100) WHERE situacao IN ('pendente','enviando')
  AND prestador_id IN (SELECT id FROM prestadores WHERE usuario_id = ?) AND NOT (id = ANY(?::text[]))`, usuarioId, [...(plano.mantidas?.notas || [])]);

// Depois de aplicar e ANTES do commit: relê a conta e confere tabela por tabela com o backup.
export async function verificarRestauracao(db, usuarioId, plano, { app } = {}) {
  const depois = await exportarConta(db, usuarioId, { app });
  const divergentes = [];
  // Notas mantidas (já foram à Receita) e as versões delas que o backup trazia: conferidas à parte, por contagem.
  const m = plano.mantidas || { notas: new Set(), notas_emails: new Set(), substituidas: new Set(), dfes: new Set(), dfesSubstituidos: new Set() };
  const fora = { notas: (l) => m.notas.has(l.id) || m.substituidas.has(l.id), notas_emails: (l) => m.notas_emails.has(l.id), dfe_documentos: (l) => m.dfes.has(l.id) || m.dfesSubstituidos.has(l.id) };
  const mantidasDe = { notas: m.notas.size, notas_emails: m.notas.size, dfe_documentos: m.dfes.size };
  if (depois.tabelas.dfe_documentos.filter((n) => m.dfes.has(n.id)).length !== m.dfes.size) divergentes.push('notas já enviadas à SEFAZ');
  if (depois.tabelas.notas.filter((n) => m.notas.has(n.id)).length !== m.notas.size) divergentes.push('notas já enviadas à Receita');
  for (const nome of SUBSTITUIDAS) {
    const parte = (linhas) => { const l = linhas.filter((x) => !fora[nome](x)); return { linhas: l.length, sha256: hashLinhas(l) }; };
    const comum = mantidasDe[nome] && fora[nome];
    const esperado = comum ? parte(plano.tabelas[nome]) : plano.esperado[nome];
    const obtido = comum ? parte(depois.tabelas[nome]) : depois.manifesto[nome];
    if (obtido.linhas !== esperado.linhas || obtido.sha256 !== esperado.sha256) divergentes.push(`${nome} (esperado ${esperado.linhas}, gravado ${obtido.linhas})`);
  }
  const contadores = new Map(depois.tabelas.contadores_dps.map((c) => [`${c.documento}:${c.ambiente}:${c.serie}`, c.ultimo]));
  for (const c of plano.tabelas.contadores_dps) {
    if (!((contadores.get(`${c.documento}:${c.ambiente}:${c.serie}`) ?? -1) >= c.aplicado)) divergentes.push('contadores_dps');
  }
  const chave = (a) => canonico([a.criado_em, a.acao, a.entidade, a.entidade_id, a.prestador_id, a.detalhes]);
  const auditoria = new Set(depois.tabelas.auditoria.map(chave));
  if (plano.tabelas.auditoria.some((a) => !auditoria.has(chave(a)))) divergentes.push('auditoria');
  if (divergentes.length) {
    throw new ErroApp(500, `A conferência depois da restauração encontrou diferenças (${divergentes.join(', ')}). Tudo foi desfeito; seus dados continuam como estavam.`, { codigo: 'BACKUP_VERIFICACAO' });
  }
  return {
    contagens: Object.fromEntries(Object.entries(depois.manifesto).map(([n, m]) => [n, m.linhas])),
    avisos: plano.tabelas.contadores_dps.filter((c) => c.aplicado < c.ultimo).map((c) => `Numeração das DPS (série ${c.serie}): o backup traz o número ${c.ultimo}, muito acima do usado neste servidor. `
      + `Ela avançou só até ${c.aplicado}: confira o número da última nota antes de emitir.`)
      .concat(plano.tabelas.contadores_dps.filter((c) => c.novo && c.ultimo > 0 && c.aplicado >= c.ultimo).map((c) => `Numeração das DPS (série ${c.serie}): este servidor continua do número ${c.ultimo}, o do backup. `
        + 'Se alguma nota foi emitida depois desse backup, troque a "Série da DPS" em Dados da empresa › Opções avançadas antes de emitir.')),
  };
}
