// Acesso a dados com cifragem transparente dos campos sensíveis.
import { agora, novoId } from './banco.js';
import { ErroApp } from '../util/erros.js';
import { XMLParser } from 'fast-xml-parser';
import { cifrar, decifrar, decifrarJson, indiceCego } from '../security/cripto.js';
import { hojeBrasilia } from '../fiscal/dps.js';

// O CN do ICP-Brasil é "NOME:CPF" ou "RAZÃO:CNPJ": guarda só o nome (o documento já vai cifrado).
export const nomeTitular = (cn) => String(cn || '').replace(/:[0-9A-Z]{11,14}$/i, '').trim() || null;

// Bancos anteriores não tinham snapshot. A identidade só pode vir da DPS
// persistida, nunca do perfil atual (que pode ter mudado desde o envio).
function contextoLegado(row) {
  if (!row.dps_xml_cifrado || !row.ambiente) return null;
  try {
    const inf = new XMLParser({ removeNSPrefix: true, parseTagValue: false }).parse(decifrar(row.dps_xml_cifrado))?.DPS?.infDPS;
    const documento = inf?.prest?.CNPJ || inf?.prest?.CPF;
    if (!documento || String(inf.tpAmb) !== (row.ambiente === 'producao' ? '1' : '2')) return null;
    return { id: row.prestador_id, documento: String(documento), tipoDocumento: inf.prest.CNPJ ? 'CNPJ' : 'CPF', ambiente: row.ambiente, municipioIbge: String(inf.cLocEmi) };
  } catch { return null; }
}

// Listas e buscas não usam os XMLs (quase 90% dos bytes de uma nota) nem o retrato do emitente: ficam no banco.
const COLUNAS_LISTA = `id, prestador_id, situacao, origem_id, rascunho_cifrado, valor, competencia, ambiente, verificacoes, serie, n_dps, chave_cifrada, n_nfse,
  nfse_xml_cifrado IS NOT NULL AS tem_xml, erros_json, alertas_json, tentativas, ultimo_envio_em, emitida_em, criado_em, atualizado_em, versao, canal, importada_conferida, cancelamento_cifrado`;

// Contato e parâmetros fiscais ficam em JSON, e um backup restaurado pode trazer qualquer chave neles. Só estas
// saem para o app: um "id" ou "usuarioId" ali faria a empresa passar por outra (até de outra conta).
export const CAMPOS_CONTATO = ['email', 'fone'];
export const CAMPOS_FISCAIS = ['regApTribSN', 'pTotTribSN', 'aliqIssSN', 'apuracao', 'cstPisCofins', 'aliqPis', 'aliqCofins', 'pTotTribFed', 'pTotTribEst', 'pTotTribMun', 'aliqIss'];
const somente = (campos, o) => Object.fromEntries(campos.filter((c) => o?.[c] !== undefined).map((c) => [c, o[c]]));

// O que de uma consulta guardada vale para o certificado que assina hoje (`atual`, o CPF/CNPJ dele; `d.certificado`, o de
// quem consultou). Aceite só com o mesmo.
// Recusa anterior à coluna (sem certificado anotado) continua à vista até a consulta seguinte: é o lado seguro.
// Com recusa em aberto, o certificado anotado é o dela: o sucesso mais antigo pode ter sido de outro e não conta.
export function respostaDoCertificado(d, atual) {
  const mesmo = !!atual && d.certificado === atual;
  const recusaVale = mesmo || !d.certificado;
  return { sincronizadoEm: mesmo && !d.falha_em ? d.sincronizado_em : null, recusadaEm: recusaVale ? d.falha_em : null, falhaCifrada: d.falha_cifrada };
}

export function criarRepositorio(db) {
  const prestadorDe = (row) => row && {
    id: row.id,
    usuarioId: row.usuario_id,
    versao: row.versao,
    tipoDocumento: row.tipo_documento,
    documento: decifrar(row.documento_cifrado),
    nome: row.nome,
    municipioIbge: row.municipio_ibge,
    opSimpNac: row.op_simp_nac,
    regEspTrib: row.reg_esp_trib,
    inscricaoMunicipal: row.inscricao_municipal,
    ...somente(CAMPOS_CONTATO, decifrarJson(row.contato_cifrado)),
    serieDps: row.serie_dps,
    ambiente: row.ambiente,
    usaProcuracao: !!row.usa_procuracao,
    ...somente(CAMPOS_FISCAIS, row.config_fiscal ? JSON.parse(row.config_fiscal) : null),
  };

  const clienteDe = (row) => row && { ...decifrarJson(row.dados_cifrados), id: row.id, atualizadoEm: row.atualizado_em, usadoEm: row.usado_em };

  const servicoDe = (row) => row && {
    id: row.id, apelido: row.apelido, cTribNac: row.c_trib_nac, cTribMun: row.c_trib_mun, cNBS: row.c_nbs,
    descricao: row.descricao, valorPadrao: row.valor_padrao, usadoEm: row.usado_em,
  };

  const notaDe = (row) => row && {
    id: row.id,
    prestadorId: row.prestador_id,
    situacao: row.situacao,
    origemId: row.origem_id,
    rascunho: decifrarJson(row.rascunho_cifrado),
    valor: row.valor,
    competencia: row.competencia,
    ambiente: row.ambiente,
    contextoEmitente: row.contexto_emitente_cifrado ? decifrarJson(row.contexto_emitente_cifrado) : contextoLegado(row),
    processamentoToken: row.processamento_token,
    processamentoAte: row.processamento_ate,
    proximaVerificacaoEm: row.proxima_verificacao_em,
    verificacoes: row.verificacoes,
    serie: row.serie,
    nDps: row.n_dps,
    idDps: decifrar(row.id_dps_cifrado),
    chaveAcesso: decifrar(row.chave_cifrada),
    nNfse: row.n_nfse,
    temXml: !!(row.tem_xml ?? row.nfse_xml_cifrado),
    // Cancelada pelo app (evento de cancelamento) ou substituída por outra NFS-e.
    cancelamento: row.cancelamento_cifrado ? decifrarJson(row.cancelamento_cifrado) : null,
    erros: row.erros_json ? JSON.parse(row.erros_json) : null,
    alertas: row.alertas_json ? JSON.parse(row.alertas_json) : null,
    tentativas: row.tentativas,
    ultimoEnvioEm: row.ultimo_envio_em,
    emitidaEm: row.emitida_em,
    criadoEm: row.criado_em,
    atualizadoEm: row.atualizado_em,
    versao: row.versao,
    canal: row.canal ?? null,
    importadaConferida: !!row.importada_conferida,
  };

  const tomadaDe = (row) => row && {
    ...decifrarJson(row.resumo_cifrado), id: row.id, ambiente: row.ambiente, nsu: row.nsu, chaveAcesso: decifrar(row.chave_cifrada),
    nNfse: row.n_nfse, competencia: row.competencia, emitidaEm: row.emitida_em, valor: row.valor, valorLiquido: row.valor_liquido,
    issRetido: !!row.iss_retido, situacao: row.situacao, baixadaEm: row.baixada_em,
  };

  return {
    // ---------- prestador ----------
    prestadorDoUsuario: async (usuarioId) => prestadorDe(await db.get('SELECT * FROM prestadores WHERE usuario_id = ? ORDER BY criado_em LIMIT 1', usuarioId)),
    prestador: async (id) => prestadorDe(await db.get('SELECT * FROM prestadores WHERE id = ?', id)),
    // Toda seleção de empresa passa pelo dono: o id vindo do app nunca basta.
    prestadorDoUsuarioPorId: async (usuarioId, id) => prestadorDe(await db.get('SELECT * FROM prestadores WHERE usuario_id = ? AND id = ?', usuarioId, String(id ?? ''))),
    // Só o cadastro das empresas da conta (uma consulta): para quem não precisa dos números de cada uma.
    cadastrosDoUsuario: async (usuarioId) => (await db.all('SELECT * FROM prestadores WHERE usuario_id = ? ORDER BY lower(nome), criado_em', usuarioId)).map(prestadorDe),
    idsPorProcuracao: async (usuarioId) => (await db.all('SELECT id FROM prestadores WHERE usuario_id = ? AND usa_procuracao = 1', usuarioId)).map((r) => r.id),
    contarPrestadores: async (usuarioId) => (await db.get('SELECT count(*) n FROM prestadores WHERE usuario_id = ?', usuarioId)).n,
    // Lista de empresas da conta com os números de cada uma (uma consulta por tabela, não por empresa).
    async listarPrestadores(usuarioId) {
      const certs = new Map((await db.all(`SELECT c.prestador_id, c.valido_ate, c.documento_cifrado FROM certificados c JOIN prestadores p ON p.id = c.prestador_id
        WHERE p.usuario_id = ? AND c.removido_em IS NULL`, usuarioId)).map((r) => [r.prestador_id, r]));
      const notas = new Map((await db.all(`SELECT n.prestador_id,
          count(*) FILTER (WHERE n.situacao = 'rascunho') rascunhos, count(*) FILTER (WHERE n.situacao IN ('pendente','enviando')) pendentes,
          count(*) FILTER (WHERE n.situacao = 'rejeitada') rejeitadas,
          -- Só o ambiente atual da empresa: nota de teste não conta como emissão de quem já está em produção.
          count(*) FILTER (WHERE n.situacao = 'emitida' AND substr(n.competencia, 1, 7) = ? AND (n.ambiente IS NULL OR n.ambiente = p.ambiente)) emitidas_mes,
          max(n.emitida_em) FILTER (WHERE n.ambiente IS NULL OR n.ambiente = p.ambiente) ultima_emissao
        FROM notas n JOIN prestadores p ON p.id = n.prestador_id WHERE p.usuario_id = ? GROUP BY n.prestador_id`, hojeBrasilia().slice(0, 7), usuarioId)).map((r) => [r.prestador_id, r]));
      // Mesmo critério da tela de tomadas: só as do ambiente atual da empresa.
      const tomadas = new Map((await db.all(`SELECT t.prestador_id, count(*) n FROM notas_tomadas t JOIN prestadores p ON p.id = t.prestador_id
        WHERE p.usuario_id = ? AND t.ambiente = p.ambiente GROUP BY t.prestador_id`, usuarioId)).map((r) => [r.prestador_id, r.n]));
      const procurador = await db.get('SELECT valido_ate, documento_cifrado FROM certificados_procurador WHERE usuario_id = ? AND removido_em IS NULL ORDER BY criado_em DESC LIMIT 1', usuarioId);
      // Última consulta ao ADN (notas tomadas e emitidas fora do app), no ambiente atual de cada empresa.
      // A chave inclui o documento consultado: depois de corrigir o CNPJ, as linhas do antigo não valem mais.
      const chaveAdn = (id, documentoIndice) => `${id}:${documentoIndice}`;
      const consultas = new Map((await db.all(`SELECT d.prestador_id, d.documento_indice, d.sincronizado_em, d.falha_em, d.falha_cifrada, d.certificado_cifrado FROM distribuicao_dfe d JOIN prestadores p ON p.id = d.prestador_id
        WHERE p.usuario_id = ? AND d.ambiente = p.ambiente`, usuarioId)).map((d) => [chaveAdn(d.prestador_id, d.documento_indice), d]));
      // Por procuração, o certificado próprio da empresa ainda serve à NF-e: se ela está ligada, o vencimento dele importa.
      const certsNfe = new Map((await db.all(`SELECT c.prestador_id, c.valido_ate FROM certificados c JOIN prestadores p ON p.id = c.prestador_id
        JOIN nfe_distribuicao n ON n.prestador_id = p.id AND n.ativa = 1
        WHERE p.usuario_id = ? AND p.usa_procuracao = 1 AND c.removido_em IS NULL`, usuarioId)).map((r) => [r.prestador_id, r.valido_ate]));
      const documentoProcurador = procurador ? decifrar(procurador.documento_cifrado) : null;
      return (await db.all('SELECT * FROM prestadores WHERE usuario_id = ? ORDER BY lower(nome), criado_em', usuarioId)).map((row) => {
        const n = notas.get(row.id) || {};
        const empresa = prestadorDe(row);
        const proprio = certs.get(row.id);
        // "Aceita" ou "recusada" só vale se a Receita respondeu ao certificado que assina hoje.
        const atual = row.usa_procuracao ? documentoProcurador : proprio ? decifrar(proprio.documento_cifrado) : null;
        const d = consultas.get(chaveAdn(row.id, indiceCego(`nsu:${empresa.documento}`)));
        const resposta = d ? respostaDoCertificado({ ...d, certificado: d.certificado_cifrado ? decifrar(d.certificado_cifrado) : null }, atual) : {};
        return {
          ...empresa, certificadoNfeValidoAte: certsNfe.get(row.id) || null, certificadoValidoAte: (row.usa_procuracao ? procurador?.valido_ate : proprio?.valido_ate) || null,
          rascunhos: n.rascunhos || 0, pendentes: n.pendentes || 0, rejeitadas: n.rejeitadas || 0, emitidasNoMes: n.emitidas_mes || 0, ultimaEmissao: n.ultima_emissao || null,
          tomadas: tomadas.get(row.id) || 0, certificadoProprio: certs.has(row.id), sincronizadoEm: resposta.sincronizadoEm || null,
          // Recusa da Receita ainda em aberto (some quando uma consulta volta a dar certo).
          consultaRecusadaEm: resposta.recusadaEm || null, consultaRecusadaMotivo: resposta.recusadaEm ? decifrar(resposta.falhaCifrada) : null,
        };
      });
    },
    // prestadorId nulo cria uma empresa nova na conta.
    async salvarPrestador(usuarioId, prestadorId, p) {
      // Transação: dois cadastros do mesmo CNPJ ao mesmo tempo não podem passar juntos pela conferência abaixo.
      return await db.transacao(async () => {
        const atual = prestadorId ? await db.get('SELECT * FROM prestadores WHERE usuario_id = ? AND id = ?', usuarioId, prestadorId) : null;
        if (prestadorId && !atual) throw new ErroApp(404, 'Empresa não encontrada.');
        const outra = await db.get('SELECT id FROM prestadores WHERE usuario_id = ? AND documento_indice = ?', usuarioId, indiceCego(p.documento));
        if (outra && outra.id !== atual?.id) throw new ErroApp(409, 'Este CNPJ já está cadastrado na sua conta.', { campos: { documento: 'Este CNPJ já está cadastrado na sua conta.' }, empresaId: outra.id });
        if (atual && prestadorDe(atual).documento !== p.documento && (await db.all("SELECT * FROM notas WHERE prestador_id = ? AND situacao IN ('pendente','enviando')", atual.id)).some((n) => notaDe(n).contextoEmitente?.documento !== p.documento)) {
          throw new ErroApp(409, 'Verifique as notas pendentes antes de mudar o CNPJ do perfil.');
        }
        // Com histórico fiscal (notas enviadas, tomadas ou NF-e recebidas), busca de NF-e na ACBr ou certificado do CNPJ, o CNPJ não muda:
        // o histórico e o certificado pertencem ao CNPJ antigo. Outro CNPJ = outra empresa.
        if (atual && prestadorDe(atual).documento !== p.documento && (
          // Rejeitada não conta: a própria rejeição (ex.: E0082) pode mandar corrigir o CNPJ.
          await db.get("SELECT 1 FROM notas WHERE prestador_id = ? AND situacao NOT IN ('rascunho','rejeitada') LIMIT 1", atual.id)
          || await db.get('SELECT 1 FROM notas_tomadas WHERE prestador_id = ? LIMIT 1', atual.id)
          || await db.get('SELECT 1 FROM nfe_documentos WHERE prestador_id = ? LIMIT 1', atual.id)
          || await db.get('SELECT 1 FROM nfe_distribuicao WHERE prestador_id = ? AND empresa_cadastrada_em IS NOT NULL', atual.id)
          || await db.get('SELECT 1 FROM dfe_documentos WHERE prestador_id = ? AND numero IS NOT NULL LIMIT 1', atual.id)
          || await db.get('SELECT 1 FROM certificados WHERE prestador_id = ? AND removido_em IS NULL LIMIT 1', atual.id))) {
          throw new ErroApp(409, 'Esta empresa já tem notas ou certificado deste CNPJ e o CNPJ não pode ser trocado. Cadastre o novo CNPJ como outra empresa em Empresas › Adicionar empresa.',
            { campos: { documento: 'O CNPJ não pode mudar depois de notas emitidas, notas recebidas ou certificado. Cadastre como outra empresa.' } });
        }
        const campos = [
          p.tipoDocumento, cifrar(p.documento), indiceCego(p.documento), p.nome, p.municipioIbge, p.opSimpNac, p.regEspTrib ?? '0',
          p.inscricaoMunicipal || null, cifrar({ email: p.email || null, fone: p.fone || null }), p.serieDps || '1', p.ambiente || 'producao_restrita',
          JSON.stringify(p.fiscal || {}), agora(),
        ];
        if (atual) {
          await db.run(`UPDATE prestadores SET tipo_documento=?, documento_cifrado=?, documento_indice=?, nome=?, municipio_ibge=?, op_simp_nac=?, reg_esp_trib=?,
            inscricao_municipal=?, contato_cifrado=?, serie_dps=?, ambiente=?, config_fiscal=?, atualizado_em=?, versao=versao+1 WHERE id=?`, ...campos, atual.id);
          return atual.id;
        }
        const id = novoId();
        await db.run(`INSERT INTO prestadores (tipo_documento, documento_cifrado, documento_indice, nome, municipio_ibge, op_simp_nac, reg_esp_trib,
          inscricao_municipal, contato_cifrado, serie_dps, ambiente, config_fiscal, atualizado_em, id, usuario_id, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ...campos, id, usuarioId, agora());
        return id;
      });
    },
    // Só sai da conta a empresa que nunca enviou nota à Receita (o histórico fiscal fica).
    async removerPrestador(usuarioId, id) {
      return await db.transacao(async () => {
        const p = await db.get('SELECT id FROM prestadores WHERE usuario_id = ? AND id = ?', usuarioId, id);
        if (!p) throw new ErroApp(404, 'Empresa não encontrada.');
        // Cópias trazidas da Receita na sincronização não prendem a empresa: continuam lá e podem ser buscadas de novo.
        // A não ser que o app tenha cancelado a nota ou mandado por e-mail: esses registros só existem aqui.
        if (await db.get("SELECT 1 FROM notas WHERE prestador_id = ? AND situacao <> 'rascunho' AND (COALESCE(canal, '') <> 'sincronizada' OR cancelamento_cifrado IS NOT NULL) LIMIT 1", id)
          || await db.get('SELECT 1 FROM notas_emails WHERE prestador_id = ? LIMIT 1', id)
          || await db.get('SELECT 1 FROM dfe_documentos WHERE prestador_id = ? AND numero IS NOT NULL LIMIT 1', id)) {
          throw new ErroApp(409, 'Esta empresa já enviou, cancelou ou mandou por e-mail notas pelo app e não pode ser removida. O histórico fiscal precisa ficar guardado.');
        }
        await db.run("UPDATE certificados SET removido_em = ?, pfx_cifrado = '', senha_cifrada = '', titular = NULL WHERE prestador_id = ?", agora(), id);
        await db.run('DELETE FROM prestadores WHERE id = ?', id);
      });
    },

    // ---------- certificado ----------
    async certificadoAtivo(prestadorId) {
      const r = await db.get('SELECT * FROM certificados WHERE prestador_id = ? AND removido_em IS NULL ORDER BY criado_em DESC LIMIT 1', prestadorId);
      return r && { id: r.id, titular: r.titular, emissor: r.emissor, documento: decifrar(r.documento_cifrado), validoDe: r.valido_de, validoAte: r.valido_ate, criadoEm: r.criado_em, _pfx: r.pfx_cifrado, _senha: r.senha_cifrada };
    },
    async salvarCertificado(prestadorId, { pfx, senha, info }) {
      return await db.transacao(async () => {
        await db.run('UPDATE certificados SET removido_em = ?, pfx_cifrado = ?, senha_cifrada = ?, titular = NULL WHERE prestador_id = ? AND removido_em IS NULL', agora(), '', '', prestadorId);
        const id = novoId();
        await db.run(`INSERT INTO certificados (id, prestador_id, pfx_cifrado, senha_cifrada, titular, documento_cifrado, emissor, valido_de, valido_ate, criado_em)
          VALUES (?,?,?,?,?,?,?,?,?,?)`, id, prestadorId, cifrar(pfx), cifrar(senha), nomeTitular(info.titular), cifrar(info.cnpj || info.cpf || ''), info.emissor, info.validoDe, info.validoAte, agora());
        return id;
      });
    },
    // ---------- certificado do procurador (conta) ----------
    async certificadoProcurador(usuarioId) {
      const r = await db.get('SELECT * FROM certificados_procurador WHERE usuario_id = ? AND removido_em IS NULL ORDER BY criado_em DESC LIMIT 1', usuarioId);
      return r && { id: r.id, procurador: true, titular: r.titular, emissor: r.emissor, tipoDocumento: r.tipo_documento, documento: decifrar(r.documento_cifrado),
        validoDe: r.valido_de, validoAte: r.valido_ate, criadoEm: r.criado_em, _pfx: r.pfx_cifrado, _senha: r.senha_cifrada };
    },
    async salvarCertificadoProcurador(usuarioId, { pfx, senha, info }) {
      return await db.transacao(async () => {
        await db.run("UPDATE certificados_procurador SET removido_em = ?, pfx_cifrado = '', senha_cifrada = '', titular = NULL WHERE usuario_id = ? AND removido_em IS NULL", agora(), usuarioId);
        const id = novoId();
        await db.run(`INSERT INTO certificados_procurador (id, usuario_id, pfx_cifrado, senha_cifrada, titular, tipo_documento, documento_cifrado, emissor, valido_de, valido_ate, criado_em)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, usuarioId, cifrar(pfx), cifrar(senha), nomeTitular(info.titular), info.cnpj ? 'CNPJ' : 'CPF', cifrar(info.cnpj || info.cpf), info.emissor, info.validoDe, info.validoAte, agora());
        return id;
      });
    },
    removerCertificadoProcurador: async (usuarioId) => await db.run("UPDATE certificados_procurador SET removido_em = ?, pfx_cifrado = '', senha_cifrada = '', titular = NULL WHERE usuario_id = ? AND removido_em IS NULL", agora(), usuarioId),
    // Validade do certificado próprio de quem emite por procuração mas lê NF-e com o dele (senão null).
    certificadoNfeValidoAte: async (prestadorId) => (await db.get(`SELECT c.valido_ate FROM certificados c JOIN prestadores p ON p.id = c.prestador_id
      JOIN nfe_distribuicao n ON n.prestador_id = p.id AND n.ativa = 1
      WHERE p.id = ? AND p.usa_procuracao = 1 AND c.removido_em IS NULL ORDER BY c.criado_em DESC LIMIT 1`, prestadorId))?.valido_ate || null,
    // Certificado que assina e conecta pela empresa: o dela ou, com procuração, o do procurador da conta.
    async certificadoEmissao(prestador) {
      if (!prestador) return null;
      // Sempre pelo cadastro atual (a nota pode carregar um retrato antigo da empresa).
      const atual = prestadorDe(await db.get('SELECT * FROM prestadores WHERE id = ?', prestador.id)) || prestador;
      if (!atual) return null;
      if (atual.usaProcuracao) return await this.certificadoProcurador(atual.usuarioId);
      return await this.certificadoAtivo(atual.id);
    },
    // Ambiente da Receita em que a empresa emite: 'producao' (notas reais) ou 'producao_restrita' (testes).
    async definirAmbiente(usuarioId, prestadorId, ambiente) {
      const r = await db.run('UPDATE prestadores SET ambiente = ?, versao = versao + 1, atualizado_em = ? WHERE usuario_id = ? AND id = ?', ambiente, agora(), usuarioId, prestadorId);
      if (r.changes !== 1) throw new ErroApp(404, 'Empresa não encontrada.');
    },
    async definirProcuracao(usuarioId, prestadorId, ativa) {
      const r = await db.run('UPDATE prestadores SET usa_procuracao = ?, versao = versao + 1, atualizado_em = ? WHERE usuario_id = ? AND id = ?', ativa ? 1 : 0, agora(), usuarioId, prestadorId);
      if (r.changes !== 1) throw new ErroApp(404, 'Empresa não encontrada.');
    },
    // Remoção apaga o material criptográfico (não só marca).
    removerCertificado: async (prestadorId) => await db.run("UPDATE certificados SET removido_em = ?, pfx_cifrado = '', senha_cifrada = '', titular = NULL WHERE prestador_id = ? AND removido_em IS NULL", agora(), prestadorId),

    // ---------- clientes ----------
    listarClientes: async (prestadorId) => (await db.all('SELECT * FROM clientes WHERE prestador_id = ? ORDER BY COALESCE(usado_em, atualizado_em) DESC', prestadorId)).map(clienteDe),
    contarClientes: async (prestadorId) => (await db.get('SELECT count(*) n FROM clientes WHERE prestador_id = ?', prestadorId)).n,
    cliente: async (prestadorId, id) => clienteDe(await db.get('SELECT * FROM clientes WHERE prestador_id = ? AND id = ?', prestadorId, id)),
    clientePorDocumento: async (prestadorId, doc) => clienteDe(await db.get('SELECT * FROM clientes WHERE prestador_id = ? AND documento_indice = ?', prestadorId, indiceCego(doc))),
    async salvarCliente(prestadorId, id, dados) {
      const indice = dados.documento ? indiceCego(dados.documento) : null;
      if (id) {
        await db.run('UPDATE clientes SET dados_cifrados = ?, documento_indice = ?, atualizado_em = ? WHERE prestador_id = ? AND id = ?', cifrar(dados), indice, agora(), prestadorId, id);
        return id;
      }
      const novo = novoId();
      await db.run('INSERT INTO clientes (id, prestador_id, dados_cifrados, documento_indice, criado_em, atualizado_em) VALUES (?,?,?,?,?,?)', novo, prestadorId, cifrar(dados), indice, agora(), agora());
      return novo;
    },
    removerCliente: async (prestadorId, id) => await db.run('DELETE FROM clientes WHERE prestador_id = ? AND id = ?', prestadorId, id),
    marcarClienteUsado: async (prestadorId, id) => await db.run('UPDATE clientes SET usado_em = ? WHERE prestador_id = ? AND id = ?', agora(), prestadorId, id),

    // ---------- serviços salvos ----------
    listarServicos: async (prestadorId) => (await db.all('SELECT * FROM servicos WHERE prestador_id = ? ORDER BY COALESCE(usado_em, atualizado_em) DESC', prestadorId)).map(servicoDe),
    servico: async (prestadorId, id) => servicoDe(await db.get('SELECT * FROM servicos WHERE prestador_id = ? AND id = ?', prestadorId, id)),
    async salvarServico(prestadorId, id, s) {
      const v = [s.apelido, s.cTribNac, s.cTribMun || null, s.cNBS || null, s.descricao, s.valorPadrao || null, agora()];
      if (id) {
        await db.run('UPDATE servicos SET apelido=?, c_trib_nac=?, c_trib_mun=?, c_nbs=?, descricao=?, valor_padrao=?, atualizado_em=? WHERE prestador_id=? AND id=?', ...v, prestadorId, id);
        return id;
      }
      const novo = novoId();
      await db.run('INSERT INTO servicos (apelido, c_trib_nac, c_trib_mun, c_nbs, descricao, valor_padrao, atualizado_em, id, prestador_id, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?)', ...v, novo, prestadorId, agora());
      return novo;
    },
    removerServico: async (prestadorId, id) => await db.run('DELETE FROM servicos WHERE prestador_id = ? AND id = ?', prestadorId, id),
    marcarServicoUsado: async (prestadorId, id) => await db.run('UPDATE servicos SET usado_em = ? WHERE prestador_id = ? AND id = ?', agora(), prestadorId, id),

    // ---------- notas ----------
    nota: async (prestadorId, id) => notaDe(await db.get('SELECT * FROM notas WHERE prestador_id = ? AND id = ?', prestadorId, id)),
    notaPorId: async (id) => notaDe(await db.get('SELECT * FROM notas WHERE id = ?', id)),
    // Notas citadas numa conversa do assistente, de qualquer empresa da conta (e só dela), com a empresa de cada uma.
    async notasDaConta(usuarioId, ids) {
      const unicos = [...new Set(ids)];
      if (!unicos.length) return [];
      return (await db.all(`SELECT l.*, p.nome AS empresa_nome, p.ambiente AS empresa_ambiente FROM (SELECT ${COLUNAS_LISTA} FROM notas WHERE id IN (${unicos.map(() => '?').join(',')})) l
        JOIN prestadores p ON p.id = l.prestador_id WHERE p.usuario_id = ?`, ...unicos, usuarioId)).map((r) => ({ ...notaDe(r), empresa: { id: r.prestador_id, nome: r.empresa_nome, ambiente: r.empresa_ambiente } }));
    },
    // competencia = AAAA-MM (um mês); de/ate = AAAA-MM-DD (período de competências, inclusive).
    async listarNotas(prestadorId, { situacao, limite = 50, competencia, de, ate } = {}) {
      const where = ['prestador_id = ?'];
      const p = [prestadorId];
      // "Pendentes" inclui as que ficaram em "enviando": o Início conta as duas e leva a este filtro.
      if (situacao === 'pendente') where.push("situacao IN ('pendente','enviando')");
      else if (situacao) { where.push('situacao = ?'); p.push(situacao); }
      if (competencia) { where.push('substr(competencia, 1, 7) = ?'); p.push(competencia); }
      if (de) { where.push('substr(competencia, 1, 10) >= ?'); p.push(de); }
      if (ate) { where.push('substr(competencia, 1, 10) <= ?'); p.push(ate); }
      return (await db.all(`SELECT ${COLUNAS_LISTA} FROM notas WHERE ${where.join(' AND ')} ORDER BY atualizado_em DESC, competencia DESC, ordem DESC LIMIT ?`, ...p, limite)).map(notaDe);
    },
    // Rascunho que já substitui esta nota (um por nota; o clone também aponta para a origem, mas sem o vínculo).
    rascunhoSubstituto: async (prestadorId, original) => (await db.all(`SELECT ${COLUNAS_LISTA} FROM notas WHERE prestador_id = ? AND origem_id = ? AND situacao IN ('rascunho','rejeitada') ORDER BY atualizado_em DESC`,
      prestadorId, original.id)).map(notaDe).find((n) => n.rascunho?.substituicao?.chave === original.chaveAcesso) || null,
    // Competências (AAAA-MM) com notas, da mais recente para a mais antiga: o filtro de mês da lista.
    mesesDasNotas: async (prestadorId, situacao) => (await db.all(`SELECT DISTINCT substr(competencia, 1, 7) AS mes FROM notas WHERE prestador_id = ? AND competencia IS NOT NULL${situacao === 'pendente' ? " AND situacao IN ('pendente','enviando')" : situacao ? ' AND situacao = ?' : ''} ORDER BY mes DESC`,
      ...[prestadorId, ...(situacao && situacao !== 'pendente' ? [situacao] : [])])).map((r) => r.mes),
    // "Última nota" para clonar: a emissão confirmada mais recente.
    ultimaEmitida: async (prestadorId) => notaDe(await db.get("SELECT * FROM notas WHERE prestador_id = ? AND situacao = 'emitida' ORDER BY emitida_em DESC LIMIT 1", prestadorId)),
    ultimaEnviada: async (prestadorId) => notaDe(await db.get("SELECT * FROM notas WHERE prestador_id = ? AND situacao IN ('emitida','rejeitada','pendente','enviando') ORDER BY COALESCE(ultimo_envio_em, atualizado_em) DESC LIMIT 1", prestadorId)),
    // Contagem por situação sem decifrar nenhuma nota: é o que o Início precisa.
    contarNotasPorSituacao: async (prestadorId) => Object.fromEntries(
      (await db.all('SELECT situacao, COUNT(*) AS n FROM notas WHERE prestador_id = ? GROUP BY situacao', prestadorId)).map((r) => [r.situacao, r.n])),
    // Emitidas por competência (AAAA-MM) no intervalo [de, ate), de um só ambiente (testes não somam com produção).
    // A soma sai em centavos inteiros: valor e competência não são cifrados, então nada é decifrado aqui.
    emitidasPorMes: async (prestadorId, ambiente, de, ate) => await db.all(`SELECT substr(competencia, 1, 7) AS mes, COUNT(*) AS qtd,
      COALESCE(SUM(ROUND(CAST(valor AS NUMERIC) * 100)), 0) AS centavos
      FROM notas WHERE prestador_id = ? AND situacao = 'emitida' AND ambiente = ? AND competencia >= ? AND competencia < ?
      GROUP BY mes`, prestadorId, ambiente, de, ate),
    pendentes: async () => (await db.all(`SELECT * FROM notas WHERE situacao IN ('pendente','enviando')
      AND (processamento_ate IS NULL OR processamento_ate <= ?)
      AND (proxima_verificacao_em IS NULL OR proxima_verificacao_em <= ?)
      ORDER BY COALESCE(proxima_verificacao_em, ultimo_envio_em, criado_em), id LIMIT 100`, agora(), agora())).map(notaDe),
    async criarNota(prestadorId, rascunho, { origemId = null, id = null } = {}) {
      const novo = id || novoId();
      await db.run(`INSERT INTO notas (id, prestador_id, situacao, origem_id, rascunho_cifrado, valor, competencia, criado_em, atualizado_em)
        VALUES (?,?,'rascunho',?,?,?,?,?,?)`, novo, prestadorId, origemId, cifrar(rascunho), rascunho.valor ?? null, rascunho.competencia ?? null, agora(), agora());
      return novo;
    },
    // Só rascunhos (ou rejeitadas, que voltam a rascunho) podem ser editados.
    async atualizarRascunho(prestadorId, id, rascunho, versao) {
      if (!Number.isSafeInteger(versao) || versao < 1) return false;
      const r = await db.run(`UPDATE notas SET rascunho_cifrado = ?, valor = ?, competencia = ?, atualizado_em = ?, versao = versao + 1
        WHERE prestador_id = ? AND id = ? AND situacao IN ('rascunho','rejeitada') AND versao = ?`,
      cifrar(rascunho), rascunho.valor ?? null, rascunho.competencia ?? null, agora(), prestadorId, id, versao);
      return r.changes === 1;
    },
    // Nota emitida pela própria pessoa no Emissor Nacional (XML importado). Com
    // notaId, o rascunho que gerou o roteiro passa a ser a nota emitida.
    // O Id da DPS não diz o ambiente, e testes e produção contam a partir do 1: sem o ambiente, a nota de teste se passa pela real.
    notaPorIdDps: async (prestadorId, ambiente, idDps) => notaDe(await db.get('SELECT * FROM notas WHERE prestador_id = ? AND ambiente = ? AND id_dps_indice = ?', prestadorId, ambiente, indiceCego(idDps))),
    // A nota que o app enviou substitui a cópia da mesma NFS-e trazida de fora (XML importado ou sincronização com a Receita).
    removerImportadaDuplicada: async (prestadorId, chave, exceto) => await db.run("DELETE FROM notas WHERE prestador_id = ? AND chave_indice = ? AND canal IN ('emissor_nacional','sincronizada') AND id <> ?", prestadorId, indiceCego(chave), exceto),
    // Nota importada "não conferida" que agora foi conferida: guarda a versão oficial.
    // Tudo o que aparece na tela (valor, tomador, descrição, competência) passa a vir do XML oficial.
    reconferirImportada: async (prestadorId, id, { xml, nNfse, emitidaEm, rascunho, ambiente }) => (await db.run(`UPDATE notas SET nfse_xml_cifrado = ?, n_nfse = ?, emitida_em = ?,
      rascunho_cifrado = ?, valor = ?, competencia = ?, ambiente = ?, importada_conferida = 1,
      atualizado_em = ?, versao = versao + 1 WHERE prestador_id = ? AND id = ? AND canal = 'emissor_nacional' AND importada_conferida = 0`,
    cifrar(xml), nNfse, emitidaEm, cifrar(rascunho), rascunho.valor || null, rascunho.competencia || null, ambiente, agora(), prestadorId, id)).changes === 1,
    // canal: 'emissor_nacional' = XML trazido pela pessoa; 'sincronizada' = veio da Receita na sincronização com o ADN.
    // atualizadaEm: a nota sincronizada entra na lista na data em que foi emitida (e não no topo, como se fosse de agora).
    async registrarImportada(prestadorId, notaId, { rascunho, chaveAcesso, nNfse, emitidaEm, ambiente, xml, contexto, conferida = false, canal = 'emissor_nacional', atualizadaEm = agora() }) {
      // Só dentro da empresa: a mesma NFS-e pode estar também na conta do contador ou do dono.
      const minha = await db.get('SELECT id FROM notas WHERE prestador_id = ? AND chave_indice = ?', prestadorId, indiceCego(chaveAcesso));
      if (minha) throw new ErroApp(409, 'Esta NFS-e já está no histórico.', { notaId: minha.id });
      const campos = [cifrar(rascunho), rascunho.valor || null, rascunho.competencia || null, ambiente, cifrar(contexto),
        cifrar(chaveAcesso), indiceCego(chaveAcesso), nNfse, cifrar(xml), emitidaEm, atualizadaEm, conferida ? 1 : 0];
      if (notaId) {
        const r = await db.run(`UPDATE notas SET situacao = 'emitida', canal = 'emissor_nacional', rascunho_cifrado = ?, valor = ?, competencia = ?, ambiente = ?,
          contexto_emitente_cifrado = ?, chave_cifrada = ?, chave_indice = ?, n_nfse = ?, nfse_xml_cifrado = ?, emitida_em = ?, atualizado_em = ?,
          importada_conferida = ?, erros_json = NULL, versao = versao + 1 WHERE prestador_id = ? AND id = ? AND situacao IN ('rascunho','rejeitada')`, ...campos, prestadorId, notaId);
        if (r.changes !== 1) throw new ErroApp(409, 'Esta nota não é mais um rascunho. Atualize a tela.');
        return notaId;
      }
      const id = novoId();
      await db.run(`INSERT INTO notas (rascunho_cifrado, valor, competencia, ambiente, contexto_emitente_cifrado, chave_cifrada, chave_indice, n_nfse,
        nfse_xml_cifrado, emitida_em, atualizado_em, importada_conferida, id, prestador_id, situacao, canal, criado_em) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'emitida',?,?)`,
      ...campos, id, prestadorId, canal === 'sincronizada' ? 'sincronizada' : 'emissor_nacional', agora());
      return id;
    },
    // O XML trazido é de uma nota que a sincronização já tinha guardado: ela herda o cliente e o serviço salvos
    // do rascunho que a originou, e o rascunho sai (emiti-lo criaria uma segunda nota).
    concluirComExistente: async (prestadorId, existente, rascunhoId, rascunho) => await db.transacao(async () => {
      const r = await db.run("DELETE FROM notas WHERE prestador_id = ? AND id = ? AND situacao IN ('rascunho','rejeitada')", prestadorId, rascunhoId);
      if (r.changes !== 1) return false;
      await db.run('UPDATE notas SET rascunho_cifrado = ?, versao = versao + 1 WHERE prestador_id = ? AND id = ?', cifrar(rascunho), prestadorId, existente.id);
      return true;
    }),
    removerRascunho: async (prestadorId, id) => (await db.run("DELETE FROM notas WHERE prestador_id = ? AND id = ? AND situacao IN ('rascunho','rejeitada')", prestadorId, id)).changes === 1,
    xmlDps: async (id) => decifrar((await db.get('SELECT dps_xml_cifrado x FROM notas WHERE id = ?', id))?.x),
    xmlNfse: async (id) => decifrar((await db.get('SELECT nfse_xml_cifrado x FROM notas WHERE id = ?', id))?.x),

    // Transição atômica de estado (compare-and-set). Retorna true se aplicou.
    async transicionar(id, de, para, campos = {}, esperado = {}) {
      const mapa = {
        contextoEmitente: 'contexto_emitente_cifrado', processamentoToken: 'processamento_token', processamentoAte: 'processamento_ate',
        proximaVerificacaoEm: 'proxima_verificacao_em', verificacoes: 'verificacoes',
        ambiente: 'ambiente', serie: 'serie', nDps: 'n_dps', nNfse: 'n_nfse',
        erros: 'erros_json', alertas: 'alertas_json', ultimoEnvioEm: 'ultimo_envio_em', emitidaEm: 'emitida_em',
        dpsXml: 'dps_xml_cifrado', nfseXml: 'nfse_xml_cifrado', tentativas: 'tentativas', cancelamento: 'cancelamento_cifrado',
      };
      const sets = ['situacao = ?', 'atualizado_em = ?', 'versao = versao + 1'];
      const vals = [para, agora()];
      for (const [k, v] of Object.entries(campos)) {
        if (k === 'idDps' || k === 'chaveAcesso') {
          const [colC, colI] = k === 'idDps' ? ['id_dps_cifrado', 'id_dps_indice'] : ['chave_cifrada', 'chave_indice'];
          sets.push(`${colC} = ?`, `${colI} = ?`);
          vals.push(v ? cifrar(v) : null, v ? indiceCego(v) : null);
          continue;
        }
        if (!mapa[k]) throw new Error(`campo desconhecido ${k}`);
        sets.push(`${mapa[k]} = ?`);
        vals.push(['dpsXml', 'nfseXml', 'contextoEmitente', 'cancelamento'].includes(k) ? (v === null ? null : cifrar(v)) : (k === 'erros' || k === 'alertas') && v !== null ? JSON.stringify(v) : v);
      }
      const origem = Array.isArray(de) ? de : [de];
      const condicoes = []; const parametros = [];
      if (esperado.versao !== undefined) { condicoes.push('versao = ?'); parametros.push(esperado.versao); }
      if (esperado.token !== undefined) { condicoes.push('processamento_token = ?'); parametros.push(esperado.token); }
      if (esperado.prestadorVersao !== undefined) { condicoes.push('EXISTS (SELECT 1 FROM prestadores p WHERE p.id = notas.prestador_id AND p.versao = ?)'); parametros.push(esperado.prestadorVersao); }
      if (esperado.certificadoId !== undefined) {
        // O certificado precisa continuar sendo o de emissão desta empresa: o dela ou, com procuração, o do procurador.
        condicoes.push(`(EXISTS (SELECT 1 FROM certificados c JOIN prestadores p ON p.id = c.prestador_id WHERE c.id = ? AND c.prestador_id = notas.prestador_id AND c.removido_em IS NULL AND p.usa_procuracao = 0)
          OR EXISTS (SELECT 1 FROM certificados_procurador cp JOIN prestadores p ON p.usuario_id = cp.usuario_id WHERE cp.id = ? AND p.id = notas.prestador_id AND p.usa_procuracao = 1 AND cp.removido_em IS NULL))`);
        parametros.push(esperado.certificadoId, esperado.certificadoId);
      }
      return (await db.run(`UPDATE notas SET ${sets.join(', ')} WHERE id = ? AND situacao IN (${origem.map(() => '?').join(',')}) ${condicoes.length ? `AND ${condicoes.join(' AND ')}` : ''}`, ...vals, id, ...origem, ...parametros)).changes === 1;
    },

    liberarProcessamento: async (id, token) => await db.run('UPDATE notas SET processamento_token = NULL, processamento_ate = NULL WHERE id = ? AND processamento_token = ?', id, token),

    async proximoNumeroDps(documentoEmitente, ambiente, serie) {
      const e = indiceCego(`emitente:${documentoEmitente}`);
      return await db.transacao(async () => {
        await db.run('INSERT INTO contadores_dps (emitente_indice, ambiente, serie, ultimo) VALUES (?,?,?,0) ON CONFLICT DO NOTHING', e, ambiente, serie);
        await db.run('UPDATE contadores_dps SET ultimo = ultimo + 1 WHERE emitente_indice = ? AND ambiente = ? AND serie = ?', e, ambiente, serie);
        return (await db.get('SELECT ultimo FROM contadores_dps WHERE emitente_indice = ? AND ambiente = ? AND serie = ?', e, ambiente, serie)).ultimo;
      });
    },
    notaPorChave: async (prestadorId, chave) => notaDe(await db.get('SELECT * FROM notas WHERE prestador_id = ? AND chave_indice = ?', prestadorId, indiceCego(chave))),

    // Última consulta ao ADN de cada empresa (deu certo, foi recusada ou ficou sem resposta), no ambiente atual dela: a fila da
    // sincronização automática começa por quem está há mais tempo sem consulta.
    async ultimasConsultasAdn() {
      const linhas = await db.all(`SELECT d.prestador_id, max(d.sincronizado_em) sinc, max(d.falha_em) falha, max(d.tentativa_em) tentativa FROM distribuicao_dfe d
        JOIN prestadores p ON p.id = d.prestador_id AND d.ambiente = p.ambiente GROUP BY d.prestador_id`);
      return new Map(linhas.map((r) => [r.prestador_id, [r.sinc, r.falha, r.tentativa].filter(Boolean).sort().at(-1) || null]));
    },

    // ---------- notas tomadas (recebidas pela empresa) ----------
    async distribuicao(prestadorId, ambiente, documento) {
      const r = await db.get('SELECT ultimo_nsu, sincronizado_em, leitura, falha_em, falha_cifrada, certificado_cifrado FROM distribuicao_dfe WHERE prestador_id = ? AND ambiente = ? AND documento_indice = ?', prestadorId, ambiente, indiceCego(`nsu:${documento}`));
      return { ultimoNsu: r?.ultimo_nsu ?? 0, sincronizadoEm: r?.sincronizado_em ?? null, leitura: r?.leitura ?? 2,
        // A Receita recusou a última consulta (por procuração: sinal de procuração não vigente).
        recusadaEm: r?.falha_em ?? null, recusaMotivo: r?.falha_em ? decifrar(r.falha_cifrada) : null,
        certificado: r?.certificado_cifrado ? decifrar(r.certificado_cifrado) : null };
    },
    // Avança a posição só se a consulta ainda for a de `tentativa` (abaixo). Uma restauração de backup no meio dela apaga
    // as notas já lidas e volta a posição: avançar por cima deixaria essas notas de fora para sempre.
    gravarDistribuicao: async (prestadorId, ambiente, documento, ultimoNsu, tentativa, certificado) => (await db.run(`UPDATE distribuicao_dfe SET ultimo_nsu = GREATEST(ultimo_nsu, ?), sincronizado_em = ?,
        falha_em = NULL, falha_cifrada = NULL, certificado_cifrado = ? WHERE prestador_id = ? AND ambiente = ? AND documento_indice = ? AND tentativa_em = ?`,
    ultimoNsu, agora(), certificado ? cifrar(certificado) : null, prestadorId, ambiente, indiceCego(`nsu:${documento}`), tentativa)).changes === 1,
    // A Receita respondeu recusando a consulta: guarda o motivo (cifrado) até a próxima consulta que der certo.
    registrarRecusaDistribuicao: async (prestadorId, ambiente, documento, motivo, certificado) => await db.run(`INSERT INTO distribuicao_dfe (prestador_id, ambiente, documento_indice, ultimo_nsu, leitura, falha_em, falha_cifrada, certificado_cifrado) VALUES (?,?,?,0,2,?,?,?)
      ON CONFLICT (prestador_id, ambiente, documento_indice) DO UPDATE SET falha_em = excluded.falha_em, falha_cifrada = excluded.falha_cifrada, certificado_cifrado = excluded.certificado_cifrado`,
    prestadorId, ambiente, indiceCego(`nsu:${documento}`), agora(), cifrar(String(motivo || '').slice(0, 500)), certificado ? cifrar(certificado) : null),
    // Começo de cada consulta: anota e devolve a hora, que identifica a consulta. Se ela ficar sem resposta (rede, tempo
    // esgotado, 5xx), a empresa vai para o fim da fila da próxima rodada, em vez de segurar as outras; as telas não mostram como recusa.
    async registrarTentativaAdn(prestadorId, ambiente, documento) {
      const tentativa = agora();
      await db.run(`INSERT INTO distribuicao_dfe (prestador_id, ambiente, documento_indice, ultimo_nsu, leitura, tentativa_em) VALUES (?,?,?,0,2,?)
        ON CONFLICT (prestador_id, ambiente, documento_indice) DO UPDATE SET tentativa_em = excluded.tentativa_em`, prestadorId, ambiente, indiceCego(`nsu:${documento}`), tentativa);
      return tentativa;
    },
    // Fila lida por uma versão que deixava notas para trás: volta ao início uma única vez.
    // Chaves que o app recusava e passou a aceitar (a regra mudou): deixam de ser irregulares, e o PDF volta para a cópia do OneDrive.
    async aceitarChaves(prestadorId, valida) {
      let n = 0;
      for (const x of await db.all('SELECT id, chave_cifrada FROM notas_tomadas WHERE prestador_id = ? AND chave_irregular > 0', prestadorId)) {
        if (!valida(decifrar(x.chave_cifrada))) continue;
        await db.run('UPDATE notas_tomadas SET chave_irregular = 0 WHERE prestador_id = ? AND id = ?', prestadorId, x.id);
        await db.run("UPDATE onedrive_envios SET proxima_em = NULL WHERE prestador_id = ? AND origem = 'nfse_tomada' AND ref_id = ?", prestadorId, x.id);
        n += 1;
      }
      return n;
    },
    reiniciarLeitura: async (prestadorId, ambiente, documento, versao = 2) => (await db.run('UPDATE distribuicao_dfe SET ultimo_nsu = 0, leitura = ? WHERE prestador_id = ? AND ambiente = ? AND documento_indice = ? AND leitura < ?',
      versao, prestadorId, ambiente, indiceCego(`nsu:${documento}`), versao)).changes === 1,
    // Nota emitida pela empresa e cancelada no portal: sai dos totais, mas continua no histórico com o XML.
    // A nota cancelada fica onde estava na lista (a data de alteração não muda): só a situação troca.
    cancelarEmitida: async (prestadorId, chave) => (await db.run("UPDATE notas SET situacao = 'cancelada', versao = versao + 1 WHERE prestador_id = ? AND chave_indice = ? AND situacao = 'emitida'",
      prestadorId, indiceCego(chave))).changes === 1,
    // Cancelamento de uma nota que ainda não está no app (ex.: pendente de confirmação): a fila da Receita não
    // repete o evento, então ele fica anotado para quando a nota aparecer.
    anotarCancelamento: async (prestadorId, chave) => await db.run('INSERT INTO cancelamentos_sem_nota (prestador_id, chave_indice, visto_em) VALUES (?,?,?) ON CONFLICT DO NOTHING', prestadorId, indiceCego(chave), agora()),
    cancelamentoVisto: async (prestadorId, chave) => !!await db.get('SELECT 1 FROM cancelamentos_sem_nota WHERE prestador_id = ? AND chave_indice = ?', prestadorId, indiceCego(chave)),
    // Empresas com certificado válido para falar com a Receita (o próprio ou o do escritório, por procuração).
    async prestadoresComCertificado(usuarioId = null) {
      const agoraIso = agora();
      return (await db.all(`SELECT p.* FROM prestadores p WHERE ${usuarioId ? 'p.usuario_id = ? AND' : ''} (
          (p.usa_procuracao = 0 AND EXISTS (SELECT 1 FROM certificados c WHERE c.prestador_id = p.id AND c.removido_em IS NULL AND c.valido_ate > ?))
          OR (p.usa_procuracao = 1 AND EXISTS (SELECT 1 FROM certificados_procurador c WHERE c.usuario_id = p.usuario_id AND c.removido_em IS NULL AND c.valido_ate > ?)))
        ORDER BY lower(p.nome), p.criado_em`, ...(usuarioId ? [usuarioId] : []), agoraIso, agoraIso)).map(prestadorDe);
    },
    // Idempotente: a mesma chave baixada de novo não duplica.
    async salvarTomada(prestadorId, ambiente, t) {
      return (await db.run(`INSERT INTO notas_tomadas (id, prestador_id, ambiente, nsu, chave_cifrada, chave_indice, resumo_cifrado, n_nfse, competencia, emitida_em,
        valor, valor_liquido, iss_retido, situacao, xml_cifrado, baixada_em, chave_irregular) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      novoId(), prestadorId, ambiente, t.nsu, cifrar(t.chaveAcesso), indiceCego(t.chaveAcesso), cifrar(t.resumo), t.nNfse, t.competencia, t.emitidaEm,
      t.valor, t.valorLiquido, t.issRetido ? 1 : 0, t.situacao || 'normal', cifrar(t.xml), agora(), t.chaveIrregular || 0)).changes === 1;
    },
    // Tomada cujo XML veio com a chave fora do padrão: 1 = procurar a oficial na próxima busca; 2 = nem a Receita informa.
    marcarChaveIrregular: async (prestadorId, id, situacao = 1) => await db.run('UPDATE notas_tomadas SET chave_irregular = ? WHERE prestador_id = ? AND id = ? AND chave_irregular < ?', situacao, prestadorId, id, situacao),
    tomadasComChaveIrregular: async (prestadorId, ambiente, limite) => (await db.all('SELECT id, nsu, chave_cifrada FROM notas_tomadas WHERE prestador_id = ? AND ambiente = ? AND chave_irregular = 1 ORDER BY nsu LIMIT ?', prestadorId, ambiente, limite))
      .map((x) => ({ id: x.id, nsu: Number(x.nsu), chave: decifrar(x.chave_cifrada) })),
    tomadaPorChave: async (prestadorId, ambiente, chave, nsu) => (await db.get('SELECT id FROM notas_tomadas WHERE prestador_id = ? AND ambiente = ? AND chave_indice = ? AND nsu = ?', prestadorId, ambiente, indiceCego(chave), nsu))?.id ?? null,
    // A chave oficial entra no lugar da irregular, e os arquivos que falharam por causa dela voltam para a cópia do OneDrive.
    // false: a nota já estava guardada também com a chave certa.
    async corrigirChaveTomada(prestadorId, ambiente, id, chave) {
      return await db.transacao(async () => {
        if (await db.get('SELECT 1 FROM notas_tomadas WHERE prestador_id = ? AND ambiente = ? AND chave_indice = ? AND id <> ?', prestadorId, ambiente, indiceCego(chave), id)) return false;
        await db.run('UPDATE notas_tomadas SET chave_cifrada = ?, chave_indice = ?, chave_irregular = 0 WHERE prestador_id = ? AND id = ?', cifrar(chave), indiceCego(chave), prestadorId, id);
        await db.run("UPDATE onedrive_envios SET proxima_em = NULL WHERE prestador_id = ? AND origem = 'nfse_tomada' AND ref_id = ?", prestadorId, id);
        return true;
      });
    },
    cancelarTomada: async (prestadorId, ambiente, chave) => (await db.run("UPDATE notas_tomadas SET situacao = 'cancelada' WHERE prestador_id = ? AND ambiente = ? AND chave_indice = ? AND situacao <> 'cancelada'",
      prestadorId, ambiente, indiceCego(chave))).changes === 1,
    async listarTomadas(prestadorId, ambiente, { competencia, de, ate, limite = 1000 } = {}) {
      const where = ['prestador_id = ?', 'ambiente = ?'];
      const p = [prestadorId, ambiente];
      if (competencia) { where.push('substr(competencia, 1, 7) = ?'); p.push(competencia); }
      if (de) { where.push('substr(competencia, 1, 10) >= ?'); p.push(de); }
      if (ate) { where.push('substr(competencia, 1, 10) <= ?'); p.push(ate); }
      // Sem o XML: é quase todo o peso da nota, e a lista não o usa.
      return (await db.all(`SELECT id, ambiente, nsu, chave_cifrada, resumo_cifrado, n_nfse, competencia, emitida_em, valor, valor_liquido, iss_retido, situacao, baixada_em
        FROM notas_tomadas WHERE ${where.join(' AND ')} ORDER BY COALESCE(emitida_em, baixada_em) DESC LIMIT ?`, ...p, limite)).map(tomadaDe);
    },
    tomada: async (prestadorId, id) => tomadaDe(await db.get('SELECT * FROM notas_tomadas WHERE prestador_id = ? AND id = ?', prestadorId, id)),
    xmlTomada: async (prestadorId, id) => decifrar((await db.get('SELECT xml_cifrado x FROM notas_tomadas WHERE prestador_id = ? AND id = ?', prestadorId, id))?.x),

    // Cache de parâmetros municipais (dados públicos; sem cifragem).
    async parametroEmCache(chave, validadeMs) {
      const r = await db.get('SELECT dados, obtido_em FROM parametros_municipais_cache WHERE chave = ?', chave);
      if (!r || Date.now() - new Date(r.obtido_em).getTime() > validadeMs) return null;
      return JSON.parse(r.dados);
    },
    guardarParametro: async (chave, dados) => await db.run(
      'INSERT INTO parametros_municipais_cache (chave, dados, obtido_em) VALUES (?,?,?) ON CONFLICT(chave) DO UPDATE SET dados = excluded.dados, obtido_em = excluded.obtido_em',
      chave, JSON.stringify(dados), agora(),
    ),

    registrarChamada: async (notaId, operacao, r) => await db.run(
      'INSERT INTO chamadas_api (nota_id, operacao, http_status, resultado, codigos, duracao_ms, criado_em) VALUES (?,?,?,?,?,?,?)',
      notaId, operacao, r.http ?? null, r.tipo, r.erros ? r.erros.map((e) => e.codigo).join(',') : (r.motivo || r.detalhe || null), r.ms ?? null, agora(),
    ),
    chamadas: async (notaId) => await db.all('SELECT operacao, http_status, resultado, codigos, criado_em FROM chamadas_api WHERE nota_id = ? ORDER BY id', notaId),

    // E-mails enviados com a nota (mais recentes primeiro).
    registrarEnvioEmail: async (prestadorId, notaId, dados) => {
      const id = novoId();
      const enviadoEm = agora();
      await db.run('INSERT INTO notas_emails (id, prestador_id, nota_id, dados_cifrados, enviado_em) VALUES (?,?,?,?,?)', id, prestadorId, notaId, cifrar(dados), enviadoEm);
      return { id, enviadoEm };
    },
    enviosEmail: async (prestadorId, notaId) => (await db.all('SELECT id, dados_cifrados, enviado_em FROM notas_emails WHERE prestador_id = ? AND nota_id = ? ORDER BY enviado_em DESC, id', prestadorId, notaId))
      .map((r) => { const d = decifrarJson(r.dados_cifrados) || {}; return { id: r.id, enviadoEm: r.enviado_em, para: d.para || [], cco: d.cco || [], assunto: d.assunto || '', anexos: d.anexos || [], ...(d.situacao ? { situacao: d.situacao } : {}) }; }),
  };
}
