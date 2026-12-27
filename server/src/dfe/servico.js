// Emissão direta na SEFAZ (NF-e, NFC-e, CT-e, NFCom). As mesmas regras de ouro da NFS-e:
//  1. Só é "emitida" com o protocolo de autorização devolvido pela SEFAZ.
//  2. O XML assinado e a chave são gravados ANTES do envio. Sem resposta clara, a nota fica "pendente" e a chave é consultada
//     antes de qualquer reenvio.
//  3. O número pertence ao rascunho: uma nota recusada é corrigida e reenviada com o mesmo número e o mesmo código, então a
//     chave não muda e nunca saem duas notas do mesmo rascunho.
//  4. Nada é enviado sem a confirmação da pessoa na tela de revisão.
import { agora, novoId } from '../db/banco.js';
import { cifrar, decifrar, decifrarBuffer, decifrarJson, indiceCego } from '../security/cripto.js';
import { auditar } from '../security/auditoria.js';
import { lerCertificado } from '../fiscal/certificado.js';
import { FIM_REGRAS_2026 } from '../fiscal/regras/vigencia.js';
import { assinarElementoSefaz } from '../fiscal/assinatura.js';
import { municipio } from '../fiscal/tabelas.js';
import { config } from '../config.js';
import { cnpjValido } from '../util/documentos.js';
import { ErroApp, invalido, naoEncontrado } from '../util/erros.js';
import { proximaTentativa } from '../util/espera.js';
import { abrirConexao } from './transporte.js';
import { codigoUf, dataHoraNaUf, montarChave, siglaUf, sortearCodigo } from './chave.js';
import { MODELOS, modeloDe } from './modelos/index.js';
import { validarXsdDfe } from './xsd.js';

const PROCESSAMENTO_MS = 3 * 60_000; // uma função encerrada no meio solta a nota depois disto
const ESPERA_CONSULTA_MS = 60_000; // a SEFAZ pode demorar um pouco a mostrar o que acabou de receber
const ESPERA_AUTOMATICA_MS = 5 * 60_000; // sozinho, o app só conclui "não chegou" depois disto
const AUTORIZADA = new Set([100, 120, 150]); // 120: autorizada com alerta (NT 2026.002); 150: fora de prazo
const DUPLICADA = 204;
const NUMERO_USADO = 539;
const NAO_CONSTA = new Set([217]);
const EM_PROCESSAMENTO = new Set([103, 105]);
const PARADA = new Set([108, 109, 999]);
const CANCELAMENTO_FEITO = new Set([101, 135, 136, 155, 573, 631]); // 573 e 631: já registrado antes
const FIM = FIM_REGRAS_2026.split('-').reverse().join('/');
const ORDEM = ['55', '65', '57', '62'];
const SO_TESTES = 'A produção não está liberada neste servidor: aqui só saem notas de teste.';
const REGIMES = { 1: 'Simples Nacional', 2: 'Simples Nacional, acima do sublimite', 3: 'Regime normal (Lucro Presumido ou Real)', 4: 'MEI' };
const JUSTIFICATIVA = [15, 255];
const CORRECAO = [15, 1000];
const limpo = (v, n = 60) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const digitos = (v) => String(v ?? '').replace(/\D/g, '');

export function criarServicoDfe({ db, repo, consultarCnpj, aoMudarNota = () => {}, ligada = true, ca = null, enderecos = null, timeoutMs = 40_000, relogio = () => new Date(), respTec = config.respTec, producaoLiberada = config.producaoLiberada }) {
  const modeloOuErro = (codigo) => { const m = modeloDe(String(codigo)); if (!m) throw naoEncontrado('Tipo de nota'); return m; };

  // ------------------------------------------------------------------ dados da empresa e configuração de cada modelo
  async function emitenteDe(prestador) {
    const l = await db.get('SELECT dados_cifrados FROM dfe_emitentes WHERE prestador_id = ?', prestador.id);
    return l ? decifrarJson(l.dados_cifrados) : null;
  }
  // Ponto de partida da tela: o que já se sabe da empresa e a base pública do CNPJ.
  async function sugerirEmitente(prestador) {
    let base = null;
    try { base = await consultarCnpj(prestador.documento); } catch { /* sem a base pública, a pessoa preenche */ }
    const e = base?.endereco || {};
    return { nome: base?.razaoSocial || prestador.nome || '', fantasia: base?.nomeFantasia || '', ie: '', iest: '', im: prestador.inscricaoMunicipal || '', cnae: digitos(base?.cnae || '').slice(0, 7),
      crt: prestador.opSimpNac === '2' ? '4' : prestador.opSimpNac === '3' ? '1' : '3', fone: digitos(prestador.fone || base?.fone || ''), email: prestador.email || base?.email || '',
      endereco: { logradouro: e.logradouro || '', numero: e.numero || '', complemento: e.complemento || '', bairro: e.bairro || '', cep: digitos(e.cep || ''), municipioIbge: e.municipioIbge || prestador.municipioIbge || '' } };
  }
  function normalizarEmitente(b = {}) {
    const e = b.endereco || {};
    return { nome: limpo(b.nome), fantasia: limpo(b.fantasia), ie: limpo(b.ie, 14).toUpperCase().replace(/[^0-9A-Z]/g, ''), iest: digitos(b.iest).slice(0, 14), im: limpo(b.im, 15), cnae: digitos(b.cnae).slice(0, 7),
      crt: String(b.crt ?? ''), fone: digitos(b.fone).slice(0, 14), email: limpo(b.email),
      endereco: { logradouro: limpo(e.logradouro), numero: limpo(e.numero) || 'S/N', complemento: limpo(e.complemento), bairro: limpo(e.bairro), cep: digitos(e.cep).slice(0, 8), municipioIbge: digitos(e.municipioIbge) } };
  }
  function validarEmitente(e) {
    const erros = [];
    const exigir = (ok, campo, mensagem) => { if (!ok) erros.push({ campo: `emitente.${campo}`, mensagem }); };
    exigir(e.nome.length >= 2, 'nome', 'Informe a razão social.');
    exigir(/^(\d{2,14}|ISENTO)$/.test(e.ie), 'ie', 'Informe a inscrição estadual só com números. Sem ela, a SEFAZ não autoriza.');
    exigir(Object.hasOwn(REGIMES, e.crt), 'crt', 'Escolha o regime tributário.');
    exigir(e.endereco.logradouro.length >= 2, 'endereco.logradouro', 'Informe a rua.');
    exigir(e.endereco.bairro.length >= 2, 'endereco.bairro', 'Informe o bairro.');
    exigir(/^\d{8}$/.test(e.endereco.cep), 'endereco.cep', 'O CEP tem 8 números.');
    exigir(!!municipio(e.endereco.municipioIbge), 'endereco.municipioIbge', 'Escolha a cidade.');
    exigir(!e.fone || /^\d{6,14}$/.test(e.fone), 'fone', 'Confira o telefone, com DDD.');
    return erros;
  }

  const linhaConfig = (prestadorId, modelo) => db.get('SELECT * FROM dfe_config WHERE prestador_id = ? AND modelo = ?', prestadorId, modelo);
  async function numeracao(prestador, modelo, ambiente, serie) {
    return (await db.get(`SELECT n.ultimo FROM dfe_numeracao n JOIN prestadores p ON p.documento_indice = n.documento_indice
      WHERE p.id = ? AND n.modelo = ? AND n.ambiente = ? AND n.serie = ?`, prestador.id, modelo, ambiente, serie))?.ultimo ?? 0;
  }
  async function pendencias(prestador) {
    const p = [];
    if (!ligada) p.push({ id: 'servidor', texto: 'A emissão direta na SEFAZ está desligada neste servidor (demonstração ou testes).' });
    if (prestador.tipoDocumento !== 'CNPJ') p.push({ id: 'cnpj', texto: 'Estas notas são só para empresas com CNPJ.' });
    const cert = await repo.certificadoAtivo(prestador.id);
    if (!cert) p.push({ id: 'certificado', texto: `Envie o certificado A1 da própria empresa em Dados da empresa › Certificado.${prestador.usaProcuracao ? ' A procuração do escritório vale só para a NFS-e: a SEFAZ exige o certificado do CNPJ que emite.' : ''}` });
    else if (Date.parse(cert.validoAte) <= Date.now()) p.push({ id: 'certificado_validade', texto: 'O certificado digital da empresa está vencido: envie o novo.' });
    else if (String(cert.documento || '').slice(0, 8) !== String(prestador.documento || '').slice(0, 8)) p.push({ id: 'certificado_cnpj', texto: 'O certificado enviado não é deste CNPJ.' });
    return p;
  }

  async function configuracoes(prestador) {
    const [linhas, emitente, lista] = await Promise.all([db.all('SELECT * FROM dfe_config WHERE prestador_id = ?', prestador.id), emitenteDe(prestador), pendencias(prestador)]);
    const modelos = [];
    for (const m of ORDEM.map(modeloDe).filter(Boolean)) {
      const l = linhas.find((x) => x.modelo === m.codigo);
      const [ambiente, serie] = [l?.ambiente ?? 'homologacao', l?.serie ?? 1];
      modelos.push({ modelo: m.codigo, nome: m.nome, nomeLongo: m.nomeLongo, ativa: !!l?.ativa, configurada: !!l, ambiente, serie, proximoNumero: (await numeracao(prestador, m.codigo, ambiente, serie)) + 1,
        dados: l?.dados_cifrados ? decifrarJson(l.dados_cifrados) : m.configPadrao(prestador) });
    }
    return { modelos, emitente, regimes: REGIMES, uf: siglaUf(prestador.municipioIbge), pendencias: lista };
  }

  async function configurar(usuarioId, prestador, modelo, entrada = {}) {
    const m = modeloOuErro(modelo);
    const atual = await linhaConfig(prestador.id, m.codigo);
    if (entrada.ativa !== true) {
      if (atual) await db.run('UPDATE dfe_config SET ativa = 0, atualizado_em = ? WHERE prestador_id = ? AND modelo = ?', agora(), prestador.id, m.codigo);
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.desligado', entidade: 'prestador', entidadeId: prestador.id, detalhes: { modelo: m.codigo } });
      return configuracoes(prestador);
    }
    const emitente = normalizarEmitente(entrada.emitente ?? (await emitenteDe(prestador)) ?? {});
    const ambiente = entrada.ambiente === 'producao' ? 'producao' : 'homologacao';
    const serie = Number(entrada.serie ?? atual?.serie ?? 1);
    const dados = m.normalizarConfig ? m.normalizarConfig(entrada.dados ?? {}) : {};
    const erros = [...validarEmitente(emitente), ...m.validarConfig(dados, { prestador, emitente, ambiente })];
    if (!Number.isInteger(serie) || serie < 0 || serie > 889) erros.push({ campo: 'serie', mensagem: 'A série vai de 0 a 889.' });
    const proximo = entrada.proximoNumero === undefined || entrada.proximoNumero === '' || entrada.proximoNumero === null ? null : Number(entrada.proximoNumero);
    if (proximo !== null && (!Number.isInteger(proximo) || proximo < 1 || proximo > 999_999_999)) erros.push({ campo: 'proximoNumero', mensagem: 'Informe o próximo número da nota (de 1 a 999.999.999).' });
    if (ambiente === 'producao' && !producaoLiberada) erros.push({ campo: 'ambiente', mensagem: SO_TESTES });
    const lista = await pendencias(prestador);
    if (lista.length) throw new ErroApp(422, lista.map((x) => x.texto).join(' '), { pendencias: lista });
    if (erros.length) throw new ErroApp(422, 'Confira os dados destacados.', { erros });
    if (!m.endereco(siglaUf(emitente.endereco.municipioIbge), ambiente, 'autorizacao')) throw new ErroApp(422, `Ainda não há endereço da SEFAZ para ${m.nome} neste estado.`);
    await db.transacao(async () => {
      const ultimo = await numeracao(prestador, m.codigo, ambiente, serie);
      if (proximo !== null && proximo !== ultimo + 1) {
        const usado = await db.get('SELECT max(numero) AS n FROM dfe_documentos WHERE prestador_id = ? AND modelo = ? AND ambiente = ? AND serie = ? AND numero IS NOT NULL', prestador.id, m.codigo, ambiente, serie);
        if (proximo <= (usado?.n ?? 0)) throw new ErroApp(422, `O número ${proximo} já foi usado neste app na série ${serie}. O próximo precisa ser maior que ${usado.n}.`, { erros: [{ campo: 'proximoNumero', mensagem: `Use um número maior que ${usado.n}.` }] });
        await db.run(`INSERT INTO dfe_numeracao (documento_indice, modelo, ambiente, serie, ultimo) SELECT documento_indice, ?, ?, ?::int, ?::int FROM prestadores WHERE id = ?
          ON CONFLICT (documento_indice, modelo, ambiente, serie) DO UPDATE SET ultimo = EXCLUDED.ultimo`, m.codigo, ambiente, serie, proximo - 1, prestador.id);
      }
      await db.run('INSERT INTO dfe_emitentes (prestador_id, dados_cifrados, atualizado_em) VALUES (?,?,?) ON CONFLICT (prestador_id) DO UPDATE SET dados_cifrados = EXCLUDED.dados_cifrados, atualizado_em = EXCLUDED.atualizado_em',
        prestador.id, cifrar(emitente), agora());
      await db.run(`INSERT INTO dfe_config (prestador_id, modelo, ativa, ambiente, serie, dados_cifrados, criado_em, atualizado_em) VALUES (?,?,1,?,?,?,?,?)
        ON CONFLICT (prestador_id, modelo) DO UPDATE SET ativa = 1, ambiente = EXCLUDED.ambiente, serie = EXCLUDED.serie, dados_cifrados = EXCLUDED.dados_cifrados, atualizado_em = EXCLUDED.atualizado_em`,
      prestador.id, m.codigo, ambiente, serie, cifrar(dados), agora(), agora());
      // O que ainda não foi emitido acompanha o ambiente escolhido. Ao passar para produção, a nota de teste recusada larga o
      // número de teste. O contrário não: número de produção já reservado continua sendo de produção.
      if (ambiente === 'producao') {
        await db.run(`UPDATE dfe_documentos SET ambiente = 'producao', situacao = 'rascunho', numero = NULL, serie = NULL, codigo = NULL, chave_cifrada = NULL, chave_indice = NULL, xml_cifrado = NULL, xml_anterior_cifrado = NULL,
          emitido_em = NULL, enviado_em = NULL, erros_json = NULL, versao = versao + 1, atualizado_em = ? WHERE prestador_id = ? AND modelo = ? AND ambiente = 'homologacao' AND situacao IN ('rascunho', 'rejeitada')`, agora(), prestador.id, m.codigo);
      } else await db.run("UPDATE dfe_documentos SET ambiente = 'homologacao' WHERE prestador_id = ? AND modelo = ? AND ambiente = 'producao' AND situacao = 'rascunho' AND numero IS NULL", prestador.id, m.codigo);
    });
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.configurado', entidade: 'prestador', entidadeId: prestador.id, detalhes: { modelo: m.codigo, ambiente, serie } });
    return configuracoes(prestador);
  }

  // ------------------------------------------------------------------ rascunhos
  const linhaDoc = (prestadorId, id) => db.get('SELECT * FROM dfe_documentos WHERE id = ? AND prestador_id = ?', id, prestadorId);
  async function docOuErro(prestador, id) { const d = await linhaDoc(prestador.id, id); if (!d) throw naoEncontrado('Nota'); return d; }
  async function configAtiva(prestador, m) {
    const l = await linhaConfig(prestador.id, m.codigo);
    if (!l?.ativa) throw new ErroApp(409, `Ligue a emissão de ${m.nome} desta empresa antes de continuar.`, { codigo: 'DFE_DESLIGADO' });
    return { ativa: true, ambiente: l.ambiente, serie: l.serie, dados: l.dados_cifrados ? decifrarJson(l.dados_cifrados) : {} };
  }
  const correcoesDe = (d) => (d.correcoes_cifrado ? decifrarJson(d.correcoes_cifrado) : []);
  const cancelamentoDe = (d) => (d.cancelamento_cifrado ? decifrarJson(d.cancelamento_cifrado) : null);
  function publico(d, { completo = false } = {}) {
    const m = modeloDe(d.modelo);
    const canc = cancelamentoDe(d);
    return {
      id: d.id, modelo: d.modelo, nome: m?.nome ?? d.modelo, ambiente: d.ambiente, situacao: d.situacao, serie: d.serie, numero: d.numero, valor: d.valor, emitidoEm: d.emitido_em, autorizadoEm: d.autorizado_em,
      destinatario: d.destinatario_cifrado ? decifrarJson(d.destinatario_cifrado) : null, criadoEm: d.criado_em, atualizadoEm: d.atualizado_em, versao: d.versao,
      erros: d.erros_json ? JSON.parse(d.erros_json) : [], cancelamento: canc ? { situacao: canc.situacao, em: canc.em ?? null, motivo: canc.motivo ?? null, protocolo: canc.protocolo ?? null, justificativa: canc.justificativa } : null,
      correcoes: correcoesDe(d).map(({ xml, ...c }) => c), podeCorrigir: d.situacao === 'emitida' && !!m?.pedidoCorrecao,
      ...(completo ? { rascunho: decifrarJson(d.rascunho_cifrado), chaveAcesso: d.chave_cifrada ? decifrar(d.chave_cifrada) : null, protocolo: d.protocolo, enviadoEm: d.enviado_em, tentativas: d.tentativas,
        limiteCancelamento: d.situacao === 'emitida' ? m?.limiteCancelamento?.(d.autorizado_em)?.toISOString?.() ?? null : null, temXml: !!(d.xml_autorizado_cifrado || d.xml_cifrado) } : {}),
    };
  }
  const EDITAVEIS = ['rascunho', 'rejeitada'];

  async function criar(usuarioId, prestador, modelo, rascunho = {}, { origemId = null } = {}) {
    const m = modeloOuErro(modelo);
    const cfg = await configAtiva(prestador, m);
    const r = m.normalizar(rascunho);
    const { valor, destinatario } = m.resumo(r);
    const id = novoId();
    await db.run(`INSERT INTO dfe_documentos (id, prestador_id, modelo, ambiente, situacao, rascunho_cifrado, destinatario_cifrado, valor, origem_id, criado_em, atualizado_em) VALUES (?,?,?,?,'rascunho',?,?,?,?,?,?)`,
      id, prestador.id, m.codigo, cfg.ambiente, cifrar(r), destinatario ? cifrar(destinatario) : null, valor, origemId, agora(), agora());
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.rascunho_criado', entidade: 'dfe', entidadeId: id, detalhes: { modelo: m.codigo } });
    return publico(await linhaDoc(prestador.id, id), { completo: true });
  }
  async function salvar(prestador, id, rascunho, versao) {
    const d = await docOuErro(prestador, id);
    if (!EDITAVEIS.includes(d.situacao)) throw new ErroApp(409, 'Esta nota não pode mais ser alterada.');
    const m = modeloOuErro(d.modelo);
    const r = m.normalizar(rascunho);
    const { valor, destinatario } = m.resumo(r);
    const s = await db.run(`UPDATE dfe_documentos SET rascunho_cifrado = ?, destinatario_cifrado = ?, valor = ?, versao = versao + 1, atualizado_em = ? WHERE id = ? AND situacao IN ('rascunho', 'rejeitada') AND versao = ?`,
      cifrar(r), destinatario ? cifrar(destinatario) : null, valor, agora(), id, Number(versao ?? d.versao));
    if (!s.changes) throw new ErroApp(409, 'Esta nota foi alterada em outra aba ou aparelho. Recarregue para ver a versão atual.', { codigo: 'VERSAO_ANTIGA' });
    return publico(await linhaDoc(prestador.id, id), { completo: true });
  }
  // Rascunho novo com os mesmos dados. Número, chave e situação nunca são copiados.
  async function clonar(usuarioId, prestador, id) {
    const d = await docOuErro(prestador, id);
    return criar(usuarioId, prestador, d.modelo, decifrarJson(d.rascunho_cifrado), { origemId: d.id });
  }
  // Só o que nunca recebeu número. Com número, a nota recusada fica: ele precisa ser usado (ou a falta explicada à SEFAZ).
  async function excluir(usuarioId, prestador, id) {
    const d = await docOuErro(prestador, id);
    if (d.situacao !== 'rascunho' || d.numero !== null) throw new ErroApp(409, d.numero !== null ? `Esta nota já tem o número ${d.numero}: corrija e envie, para não faltar número na sequência.` : 'Só rascunhos podem ser excluídos.');
    await db.run("DELETE FROM dfe_documentos WHERE id = ? AND situacao = 'rascunho' AND numero IS NULL", id);
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.rascunho_excluido', entidade: 'dfe', entidadeId: id });
  }

  async function contexto(prestador, d) {
    const m = modeloOuErro(d.modelo);
    const cfg = await configAtiva(prestador, m);
    const emitente = await emitenteDe(prestador);
    const ibge = emitente.endereco.municipioIbge;
    return { m, cfg, ctx: { prestador, emitente, config: cfg.dados, ambiente: d.numero === null ? cfg.ambiente : d.ambiente, rascunho: decifrarJson(d.rascunho_cifrado), em: relogio(), uf: siglaUf(ibge), cUF: codigoUf(ibge),
      respTec, versaoApp: config.versaoAplicativo.slice(0, 20) } };
  }
  // Depois da virada da reforma (CBS e IBS cobrados, PIS e Cofins extintos), as regras daqui não valem mais: é a mesma data que
  // para a NFS-e. Emitir com regra velha é pior que parar.
  const validarNota = (m, ctx) => (dataHoraNaUf(ctx.uf, ctx.em).slice(0, 10) > FIM_REGRAS_2026
    ? [{ campo: null, mensagem: `As regras fiscais que o app conhece para a ${m.nome} vão até ${FIM}. Atualize o app antes de emitir.` }] : m.validar(ctx));
  // O que falta para emitir, sem enviar nada.
  async function revisar(prestador, id) {
    const d = await docOuErro(prestador, id);
    const { m, cfg, ctx } = await contexto(prestador, d);
    const lista = await pendencias(prestador);
    const erros = validarNota(m, ctx);
    return { documento: publico(d, { completo: true }), erros, calculado: erros.length ? [] : m.previa?.(ctx) ?? [],
      avisos: [...(ctx.ambiente !== cfg.ambiente ? ['A empresa está em ambiente de testes, mas esta nota já tem número de produção: se for emitida, ela vale.'] : []), ...(m.avisos?.(ctx) ?? [])], pendencias: lista, ambiente: ctx.ambiente, serie: d.serie ?? cfg.serie,
      proximoNumero: d.numero ?? (await numeracao(prestador, m.codigo, ctx.ambiente, cfg.serie)) + 1 };
  }

  // ------------------------------------------------------------------ certificado e conexão
  async function comConexao(prestador, fn) {
    if (!ligada) throw new ErroApp(503, 'A emissão direta na SEFAZ está desligada neste servidor (demonstração ou testes).', { codigo: 'SEFAZ_DESLIGADA' });
    const cert = await repo.certificadoAtivo(prestador.id);
    if (!cert) throw invalido('Envie o certificado A1 desta empresa em Dados da empresa › Certificado.');
    const info = lerCertificado(decifrarBuffer(cert._pfx), decifrar(cert._senha));
    if (Date.parse(info.validoAte) <= Date.now()) throw invalido('O certificado digital da empresa está vencido.');
    if (!cnpjValido(info.cnpj) || info.cnpj.slice(0, 8) !== String(prestador.documento).slice(0, 8)) throw invalido('O certificado enviado não é deste CNPJ.');
    const conexao = abrirConexao({ ...info, ca, timeoutMs });
    try { return await fn({ conexao, info }); } finally { conexao.fechar(); }
  }
  const enviar = ({ conexao }, m, ctx, pedido) => {
    const url = (enderecos?.[m.codigo] ?? {})[pedido.servico] ?? m.endereco(ctx.uf, ctx.ambiente, pedido.servico);
    if (!url) throw new ErroApp(422, `Ainda não há endereço da SEFAZ para ${m.nome} neste estado.`);
    return conexao.enviar(url, pedido.acao, pedido.corpo, { cabecalho: pedido.cabecalho });
  };

  // ------------------------------------------------------------------ emissão
  async function reservarNumero(prestador, modelo, ambiente, serie) {
    const r = await db.get(`INSERT INTO dfe_numeracao (documento_indice, modelo, ambiente, serie, ultimo) SELECT documento_indice, ?, ?, ?::int, 1 FROM prestadores WHERE id = ?
      ON CONFLICT (documento_indice, modelo, ambiente, serie) DO UPDATE SET ultimo = dfe_numeracao.ultimo + 1 RETURNING ultimo`, modelo, ambiente, serie, prestador.id);
    return Number(r.ultimo);
  }
  const erroDe = (m, cStat, motivo) => ({ codigo: String(cStat), mensagem: limpo(motivo, 500), ajuda: m.explicar?.(cStat) ?? null });
  const soltar = (id, situacao, erros = null) => db.run(`UPDATE dfe_documentos SET situacao = ?, erros_json = ?, processamento_ate = NULL, proxima_verificacao_em = NULL, atualizado_em = ? WHERE id = ? AND situacao IN ('enviando', 'pendente')`,
    situacao, erros ? JSON.stringify(erros) : null, agora(), id);
  const ficarPendente = (id, tentativas, erros = null) => db.run(`UPDATE dfe_documentos SET situacao = 'pendente', erros_json = ?, processamento_ate = NULL, proxima_verificacao_em = ?, atualizado_em = ? WHERE id = ? AND situacao IN ('enviando', 'pendente')`,
    erros ? JSON.stringify(erros) : null, tentativas ? proximaTentativa(tentativas) : new Date(Date.now() + ESPERA_CONSULTA_MS).toISOString(), agora(), id);

  // Autorização confirmada: junta o protocolo ao XML que foi assinado aqui. O protocolo tem de ser desta chave.
  // E o resumo digital do protocolo tem de ser o do XML guardado: se a SEFAZ autorizou o envio anterior desta nota (que parecia
  // não ter chegado), é aquele XML que vale.
  const resumoDigital = (xml) => /<DigestValue>([^<]+)<\/DigestValue>/.exec(xml)?.[1];
  async function concluir(m, d, protocolo) {
    const digVal = /<digVal>([^<]+)<\/digVal>/.exec(protocolo.xml)?.[1];
    const anterior = d.xml_anterior_cifrado ? decifrarJson(d.xml_anterior_cifrado) : null;
    let xml = decifrar(d.xml_cifrado);
    if (digVal && resumoDigital(xml) !== digVal) {
      if (!anterior || resumoDigital(anterior.xml) !== digVal) {
        await ficarPendente(d.id, d.tentativas + 1, [{ codigo: 'XML_DIFERENTE', mensagem: 'A SEFAZ autorizou esta nota, mas com um conteúdo diferente do que está guardado aqui.', ajuda: 'Não emita outra. Baixe o XML autorizado no portal da SEFAZ pela chave de acesso e fale com o suporte.' }]);
        return;
      }
      xml = anterior.xml;
      await db.run('UPDATE dfe_documentos SET xml_cifrado = ?, chave_cifrada = ?, chave_indice = ? WHERE id = ?', cifrar(xml), cifrar(anterior.chave), indiceCego(anterior.chave), d.id);
    }
    await db.run(`UPDATE dfe_documentos SET situacao = 'emitida', protocolo = ?, autorizado_em = ?, xml_autorizado_cifrado = ?, erros_json = NULL, processamento_ate = NULL, proxima_verificacao_em = NULL, atualizado_em = ?
      WHERE id = ? AND situacao IN ('enviando', 'pendente')`, protocolo.numero, protocolo.em ? new Date(protocolo.em).toISOString() : agora(), cifrar(m.juntar(xml, protocolo.xml)), agora(), d.id);
    await auditar(db, { usuarioId: null, prestadorId: d.prestador_id, acao: 'dfe.autorizado', entidade: 'dfe', entidadeId: d.id, detalhes: { modelo: m.codigo, cStat: protocolo.cStat } });
    if (d.ambiente === 'producao') aoMudarNota(d.prestador_id);
  }
  const protocoloVale = (p, chave) => p && AUTORIZADA.has(p.cStat) && p.numero && p.xml && p.chave === chave;

  // Interpreta a resposta do envio. Devolve true quando a situação ficou definida.
  async function tratarEnvio(sessao, m, ctx, d, chave, r) {
    if (r.naoChegou) { await soltar(d.id, 'rejeitada', [{ codigo: 'SEM_CONEXAO', mensagem: 'Não foi possível conectar à SEFAZ. Nada foi enviado.', ajuda: 'Tente de novo em alguns minutos.' }]); return; }
    const x = r.erro ? null : m.lerAutorizacao(r.texto);
    if (!x) {
      if (!r.erro && r.status === 403) { await soltar(d.id, 'rejeitada', [{ codigo: 'CERTIFICADO', mensagem: 'A SEFAZ não aceitou o certificado digital da empresa.', ajuda: 'Confira se o A1 é deste CNPJ, está válido e não foi revogado.' }]); return; }
      await ficarPendente(d.id, 0); return;
    }
    if (protocoloVale(x.protocolo, chave)) { await concluir(m, d, x.protocolo); return; }
    const cStat = x.protocolo?.cStat ?? x.cStat; const motivo = x.protocolo?.motivo ?? x.motivo;
    if (cStat === DUPLICADA) { await consultarChave(sessao, m, ctx, d, chave); return; } // esta mesma nota já estava lá
    if (EM_PROCESSAMENTO.has(cStat) || PARADA.has(cStat) || AUTORIZADA.has(cStat)) { await ficarPendente(d.id, 0, [erroDe(m, cStat, motivo)]); return; }
    if (cStat === NUMERO_USADO) {
      // Usado por um envio anterior desta MESMA nota (a chave mudou porque o mês virou): é ele que vale.
      const anterior = d.xml_anterior_cifrado ? decifrarJson(d.xml_anterior_cifrado) : null;
      if (anterior && motivo.includes(anterior.chave) && await consultarChave(sessao, m, ctx, d, anterior.chave) !== 'nao_consta') return;
      // O número já foi usado em OUTRA nota (outro sistema, por exemplo): esta recebe o próximo na nova tentativa.
      await db.run(`UPDATE dfe_documentos SET situacao = 'rejeitada', erros_json = ?, numero = NULL, serie = NULL, codigo = NULL, chave_cifrada = NULL, chave_indice = NULL, processamento_ate = NULL, atualizado_em = ? WHERE id = ? AND situacao = 'enviando'`,
        JSON.stringify([{ codigo: '539', mensagem: `O número ${d.numero} da série ${d.serie} já foi usado em outra nota desta empresa.`, ajuda: 'Se a empresa emitia por outro sistema, informe o próximo número na configuração. Ao emitir de novo, o app usa o número seguinte.' }]), agora(), d.id);
      return;
    }
    await soltar(d.id, 'rejeitada', [erroDe(m, cStat, motivo)]);
  }

  // Pergunta à SEFAZ pela chave. É o que decide uma nota sem resposta.
  async function consultarChave(sessao, m, ctx, d, chave) {
    const r = await enviar(sessao, m, ctx, m.pedidoConsulta(chave, ctx));
    const x = r.erro ? null : m.lerConsulta(r.texto);
    if (!x) { await ficarPendente(d.id, d.tentativas + 1); return 'sem_resposta'; }
    if (protocoloVale(x.protocolo, chave)) { await concluir(m, d, x.protocolo); return 'autorizada'; }
    if (NAO_CONSTA.has(x.cStat)) return 'nao_consta';
    await ficarPendente(d.id, d.tentativas + 1, [erroDe(m, x.cStat, x.motivo)]);
    return 'indefinida';
  }

  async function emitir(usuarioId, prestador, id, { confirmado = false } = {}) {
    if (confirmado !== true) throw invalido('Confirme os dados na revisão antes de emitir.');
    let d = await docOuErro(prestador, id);
    if (!EDITAVEIS.includes(d.situacao)) throw new ErroApp(409, d.situacao === 'emitida' ? 'Esta nota já foi emitida.' : 'Esta nota já foi enviada. Verifique a situação antes de tentar de novo.');
    const { m, cfg, ctx } = await contexto(prestador, d);
    if (ctx.ambiente === 'producao' && !producaoLiberada) throw new ErroApp(409, SO_TESTES);
    const lista = await pendencias(prestador);
    if (lista.length) throw new ErroApp(422, lista.map((x) => x.texto).join(' '), { pendencias: lista });
    const erros = validarNota(m, ctx);
    if (erros.length) throw new ErroApp(422, 'Faltam dados para emitir.', { erros });

    return comConexao(prestador, async (sessao) => {
      // A partir daqui, só um envio desta nota (duplo clique, duas abas, duas instâncias).
      const minha = await db.run(`UPDATE dfe_documentos SET situacao = 'enviando', processamento_ate = ?, versao = versao + 1, atualizado_em = ? WHERE id = ? AND situacao IN ('rascunho', 'rejeitada') AND versao = ?`,
        new Date(Date.now() + PROCESSAMENTO_MS).toISOString(), agora(), id, d.versao);
      if (!minha.changes) throw new ErroApp(409, 'Esta nota já está sendo enviada ou foi alterada em outra aba.');
      const antes = d.situacao;
      let chave; let c;
      try {
        const [serie, ambiente] = d.numero === null ? [cfg.serie, cfg.ambiente] : [d.serie, d.ambiente];
        const numero = d.numero ?? await reservarNumero(prestador, m.codigo, ambiente, serie);
        const codigo = d.codigo ?? sortearCodigo(numero, m.tamanhoDoCodigo ?? 8);
        await db.run('UPDATE dfe_documentos SET numero = ?, serie = ?, codigo = ?, ambiente = ? WHERE id = ?', numero, serie, codigo, ambiente, id);
        const { uf, cUF } = ctx;
        const emissao = dataHoraNaUf(uf, ctx.em);
        chave = montarChave({ uf: cUF, emissao, cnpj: prestador.documento, modelo: m.codigo, serie, numero, tpEmis: '1', final: m.finalDaChave(codigo) });
        c = { ...ctx, ambiente, serie, numero, codigo, chave, emissao };
        const xml = assinarElementoSefaz(m.montar(c), m.elemento, sessao.info);
        const x = await validarXsdDfe(xml, typeof m.xsd === 'function' ? m.xsd(c) : m.xsd);
        if (!x.valido) throw new ErroApp(422, 'A nota não passou na conferência do esquema oficial. Nada foi enviado.', { erros: x.erros.slice(0, 8).map((e) => ({ campo: null, mensagem: e })) });
        // Gravado antes do envio: aconteça o que acontecer, a chave desta nota é conhecida.
        // O envio anterior só é esquecido se a SEFAZ o recusou com clareza (código numérico).
        const semRecusa = d.xml_cifrado && !(d.erros_json && JSON.parse(d.erros_json).some((e) => /^\d+$/.test(e.codigo)));
        await db.run('UPDATE dfe_documentos SET chave_cifrada = ?, chave_indice = ?, xml_cifrado = ?, xml_anterior_cifrado = ?, emitido_em = ?, enviado_em = ?, tentativas = tentativas + 1 WHERE id = ?', cifrar(chave), indiceCego(chave), cifrar(xml),
          semRecusa ? cifrar({ chave: decifrar(d.chave_cifrada), xml: decifrar(d.xml_cifrado) }) : null, new Date(emissao).toISOString(), agora(), id);
        d = await linhaDoc(prestador.id, id);
        await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.envio', entidade: 'dfe', entidadeId: id, detalhes: { modelo: m.codigo, ambiente, numero } });
      } catch (e) {
        await soltar(id, antes, e.extra?.erros ? e.extra.erros.map((x) => ({ codigo: 'ESQUEMA', mensagem: x.mensagem, ajuda: null })) : null); // nada saiu daqui
        throw e;
      }
      await tratarEnvio(sessao, m, c, d, chave, await enviar(sessao, m, c, m.pedidoAutorizacao(decifrar(d.xml_cifrado), c)));
      return publico(await linhaDoc(prestador.id, id), { completo: true });
    });
  }

  // Nota sem resposta: consulta a chave. Só reenvia (o MESMO XML) se a SEFAZ disser que ela não consta e a data de emissão
  // ainda servir; senão, volta para a pessoa emitir de novo, com o mesmo número.
  async function verificar(prestador, id, { automatico = false } = {}) {
    const d = await docOuErro(prestador, id);
    if (!['enviando', 'pendente'].includes(d.situacao)) return publico(d, { completo: true });
    if (d.situacao === 'enviando' && d.processamento_ate > agora()) throw new ErroApp(409, 'Esta nota ainda está sendo enviada. Aguarde um instante.');
    const m = modeloOuErro(d.modelo);
    if (!d.xml_cifrado || !d.chave_cifrada) { await soltar(id, 'rejeitada', [{ codigo: 'INTERROMPIDA', mensagem: 'O envio foi interrompido antes de sair do app. Nada foi enviado.', ajuda: 'Emita de novo.' }]); return publico(await linhaDoc(prestador.id, id), { completo: true }); }
    const minha = await db.run(`UPDATE dfe_documentos SET situacao = 'enviando', processamento_ate = ? WHERE id = ? AND (situacao = 'pendente' OR (situacao = 'enviando' AND processamento_ate <= ?))`,
      new Date(Date.now() + PROCESSAMENTO_MS).toISOString(), id, agora());
    if (!minha.changes) throw new ErroApp(409, 'A situação desta nota já está sendo verificada.');
    try {
      return await comConexao(prestador, async (sessao) => {
        const emitente = await emitenteDe(prestador);
        const chave = decifrar(d.chave_cifrada);
        const ctx = { prestador, emitente, ambiente: d.ambiente, uf: siglaUf(emitente.endereco.municipioIbge), cUF: chave.slice(0, 2), chave, em: relogio() };
        const r = await consultarChave(sessao, m, ctx, d, chave);
        if (r === 'nao_consta') {
          const idade = Date.now() - Date.parse(d.enviado_em);
          if (idade < (automatico ? ESPERA_AUTOMATICA_MS : ESPERA_CONSULTA_MS)) await ficarPendente(id, 0);
          else if (relogio().getTime() - Date.parse(d.emitido_em) < (m.prazoReenvioMs ?? 0) && !automatico) {
            await db.run('UPDATE dfe_documentos SET enviado_em = ?, tentativas = tentativas + 1 WHERE id = ?', agora(), id);
            await tratarEnvio(sessao, m, ctx, d, chave, await enviar(sessao, m, ctx, m.pedidoAutorizacao(decifrar(d.xml_cifrado), ctx)));
          } else await soltar(id, 'rejeitada', [{ codigo: 'NAO_CHEGOU', mensagem: 'A SEFAZ não recebeu esta nota.', ajuda: `Emita de novo: o número ${d.numero} continua reservado para ela.` }]);
        }
        return publico(await linhaDoc(prestador.id, id), { completo: true });
      });
    } catch (e) { await ficarPendente(id, d.tentativas + 1); throw e; }
  }
  async function verificarPendentes({ ateMs = Date.now() + 60_000 } = {}) {
    if (!ligada) return { conferidas: 0 };
    let conferidas = 0;
    for (const d of await db.all(`SELECT id, prestador_id FROM dfe_documentos WHERE (situacao = 'pendente' AND COALESCE(proxima_verificacao_em, '') <= ?) OR (situacao = 'enviando' AND processamento_ate <= ?) ORDER BY proxima_verificacao_em NULLS FIRST LIMIT 100`, agora(), agora())) {
      if (Date.now() > ateMs - 5_000) break;
      const p = await repo.prestador(d.prestador_id);
      if (p) await verificar(p, d.id, { automatico: true }).then(() => { conferidas++; }, () => {});
    }
    return { conferidas };
  }

  // ------------------------------------------------------------------ cancelamento
  // O pedido de cancelamento é identificado pela própria nota: repetir o mesmo não cancela duas vezes (a SEFAZ responde que já
  // existe). Por isso um pedido sem resposta pode ser repetido com segurança.
  async function cancelar(usuarioId, prestador, id, { justificativa, confirmado = false } = {}) {
    if (confirmado !== true) throw invalido('Confirme o cancelamento.');
    const d = await docOuErro(prestador, id);
    if (d.situacao !== 'emitida') throw new ErroApp(409, d.situacao === 'cancelada' ? 'Esta nota já está cancelada.' : 'Só notas emitidas podem ser canceladas.');
    const texto = limpo(justificativa, JUSTIFICATIVA[1]);
    if (texto.length < JUSTIFICATIVA[0]) throw invalido(`Escreva o motivo, com pelo menos ${JUSTIFICATIVA[0]} letras.`, { justificativa: `De ${JUSTIFICATIVA[0]} a ${JUSTIFICATIVA[1]} caracteres.` });
    if (/[^\x20-\xFF]/.test(texto)) throw invalido('O motivo tem um sinal que a SEFAZ não aceita (como emoji).', { justificativa: 'Use só letras, números e pontuação comum.' });
    const m = modeloOuErro(d.modelo);
    const anterior = cancelamentoDe(d);
    if (anterior?.situacao === 'enviando' && Date.now() - Date.parse(anterior.pedidoEm) < PROCESSAMENTO_MS) throw new ErroApp(409, 'O cancelamento desta nota já está sendo enviado.');
    const gravar = (c) => db.run('UPDATE dfe_documentos SET cancelamento_cifrado = ?, atualizado_em = ? WHERE id = ?', cifrar(c), agora(), id);
    return comConexao(prestador, async (sessao) => {
      const emitente = await emitenteDe(prestador);
      const chave = decifrar(d.chave_cifrada);
      const uf = siglaUf(emitente.endereco.municipioIbge);
      const ctx = { prestador, emitente, ambiente: d.ambiente, uf, cUF: chave.slice(0, 2), chave, em: relogio(), emissao: dataHoraNaUf(uf, relogio()) };
      const base = { justificativa: texto, pedidoEm: agora() };
      const minha = await db.run("UPDATE dfe_documentos SET cancelamento_cifrado = ?, versao = versao + 1, atualizado_em = ? WHERE id = ? AND situacao = 'emitida' AND versao = ?", cifrar({ ...base, situacao: 'enviando' }), agora(), id, d.versao);
      if (!minha.changes) throw new ErroApp(409, 'O cancelamento desta nota já está sendo enviado.');
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.cancelamento_pedido', entidade: 'dfe', entidadeId: id });
      let r; let pedido;
      try {
        pedido = m.pedidoCancelamento({ chave, protocolo: d.protocolo, justificativa: texto }, ctx, (xml, elemento) => assinarElementoSefaz(xml, elemento, sessao.info));
        r = await enviar(sessao, m, ctx, pedido);
      } catch (e) { await gravar({ ...base, situacao: 'recusado', motivo: 'Nada foi enviado.' }); throw e; }
      const x = r.erro ? null : m.lerEvento(r.texto);
      if (r.naoChegou) { await gravar({ ...base, situacao: 'recusado', motivo: 'Não foi possível conectar à SEFAZ. Nada foi enviado.' }); throw new ErroApp(503, 'Não foi possível conectar à SEFAZ. Nada foi enviado: tente de novo em alguns minutos.', { codigo: 'SEFAZ_SEM_CONEXAO' }); }
      if (!x) {
        await gravar({ ...base, situacao: 'incerto', motivo: 'A SEFAZ não respondeu. Repita o pedido para conferir: ela não cancela duas vezes.' });
        throw new ErroApp(503, 'A SEFAZ não respondeu a tempo. O cancelamento pode ter sido registrado: repita o pedido em alguns minutos para conferir (ela não cancela duas vezes).', { codigo: 'SEFAZ_INCERTO' });
      }
      if (!CANCELAMENTO_FEITO.has(x.cStat)) {
        await gravar({ ...base, situacao: 'recusado', motivo: limpo(x.motivo, 500), cStat: x.cStat });
        throw new ErroApp(422, `A SEFAZ recusou o cancelamento: ${limpo(x.motivo, 500)} (código ${x.cStat}).${m.explicar?.(x.cStat) ? ` ${m.explicar(x.cStat)}` : ''}`, { codigo: 'SEFAZ_RECUSOU' });
      }
      await db.run("UPDATE dfe_documentos SET situacao = 'cancelada', cancelamento_cifrado = ?, atualizado_em = ? WHERE id = ?",
        cifrar({ ...base, situacao: 'registrado', protocolo: x.protocolo, em: x.em ? new Date(x.em).toISOString() : agora(), cStat: x.cStat, xml: m.juntarEvento ? m.juntarEvento(pedido.xmlEvento, x.xml) : pedido.xmlEvento }), agora(), id);
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.cancelado', entidade: 'dfe', entidadeId: id, detalhes: { cStat: x.cStat } });
      if (d.ambiente === 'producao') aoMudarNota(prestador.id);
      return publico(await linhaDoc(prestador.id, id), { completo: true });
    });
  }

  // ------------------------------------------------------------------ carta de correção
  // Cada carta tem um número (1 a 20) e a mais nova substitui as anteriores. Sem resposta, o próximo pedido repete o mesmo número
  // e o mesmo texto: se já estava registrada, a SEFAZ responde que é repetida, e ela passa a valer aqui também.
  async function corrigir(usuarioId, prestador, id, { texto: entrada, confirmado = false } = {}) {
    if (confirmado !== true) throw invalido('Confirme a carta de correção.');
    const d = await docOuErro(prestador, id);
    const m = modeloOuErro(d.modelo);
    if (!m.pedidoCorrecao) throw invalido(`A ${m.nome} não tem carta de correção.`);
    if (d.situacao !== 'emitida') throw new ErroApp(409, 'Só notas emitidas podem ter carta de correção.');
    const lista = correcoesDe(d);
    const incerta = lista.find((c) => c.situacao === 'incerta');
    const ocupada = lista.find((c) => c.situacao === 'enviando' && Date.now() - Date.parse(c.pedidoEm) < PROCESSAMENTO_MS);
    if (ocupada) throw new ErroApp(409, 'Uma carta de correção desta nota já está sendo enviada.');
    const presa = incerta ?? lista.find((c) => c.situacao === 'enviando'); // interrompida no meio: também não se sabe
    const texto = presa ? presa.texto : limpo(entrada, CORRECAO[1] + 1);
    if (texto.length < CORRECAO[0] || texto.length > CORRECAO[1]) throw invalido(`Escreva a correção, de ${CORRECAO[0]} a ${CORRECAO[1]} letras.`, { texto: `De ${CORRECAO[0]} a ${CORRECAO[1]} caracteres.` });
    if (/[^\x20-\xFF]/.test(texto)) throw invalido('A correção tem um sinal que a SEFAZ não aceita (como emoji).', { texto: 'Use só letras, números e pontuação comum.' });
    const registradas = lista.filter((c) => c.situacao === 'registrada');
    const sequencia = presa?.sequencia ?? registradas.length + 1;
    if (sequencia > m.maximoCorrecoes) throw new ErroApp(409, `A nota já tem o máximo de ${m.maximoCorrecoes} cartas de correção.`);
    const gravar = (c) => { const nova = [...registradas, c]; return db.run('UPDATE dfe_documentos SET correcoes_cifrado = ?, correcoes = ?, atualizado_em = ? WHERE id = ?', cifrar(nova), nova.filter((x) => x.situacao === 'registrada').length, agora(), id); };
    return comConexao(prestador, async (sessao) => {
      const emitente = await emitenteDe(prestador);
      const chave = decifrar(d.chave_cifrada); const uf = siglaUf(emitente.endereco.municipioIbge);
      const ctx = { prestador, emitente, ambiente: d.ambiente, uf, cUF: chave.slice(0, 2), chave, em: relogio(), emissao: dataHoraNaUf(uf, relogio()) };
      const base = { sequencia, texto, pedidoEm: agora() };
      const minha = await db.run("UPDATE dfe_documentos SET correcoes_cifrado = ?, versao = versao + 1, atualizado_em = ? WHERE id = ? AND situacao = 'emitida' AND versao = ?", cifrar([...registradas, { ...base, situacao: 'enviando' }]), agora(), id, d.versao);
      if (!minha.changes) throw new ErroApp(409, 'Esta nota foi alterada em outra aba. Recarregue e tente de novo.');
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.correcao_pedida', entidade: 'dfe', entidadeId: id, detalhes: { sequencia } });
      let r; let pedido;
      try {
        pedido = m.pedidoCorrecao({ chave, sequencia, texto }, ctx, (xml, elemento) => assinarElementoSefaz(xml, elemento, sessao.info));
        r = await enviar(sessao, m, ctx, pedido);
      } catch (e) { await gravar(presa ? { ...base, situacao: 'incerta' } : { ...base, situacao: 'recusada', motivo: 'Nada foi enviado.' }); throw e; }
      if (r.naoChegou) {
        await gravar(presa ? { ...base, situacao: 'incerta' } : { ...base, situacao: 'recusada', motivo: 'Não foi possível conectar à SEFAZ. Nada foi enviado.' });
        throw new ErroApp(503, 'Não foi possível conectar à SEFAZ. Nada foi enviado: tente de novo em alguns minutos.', { codigo: 'SEFAZ_SEM_CONEXAO' });
      }
      const x = r.erro ? null : m.lerEvento(r.texto);
      if (!x) {
        await gravar({ ...base, situacao: 'incerta', motivo: 'A SEFAZ não respondeu.' });
        throw new ErroApp(503, 'A SEFAZ não respondeu a tempo. A carta pode ter sido registrada: repita o pedido em alguns minutos para conferir.', { codigo: 'SEFAZ_INCERTO' });
      }
      if (![135, 136].includes(x.cStat) && !(x.cStat === 573 && presa)) {
        await gravar({ ...base, situacao: 'recusada', motivo: limpo(x.motivo, 500), cStat: x.cStat });
        throw new ErroApp(422, `A SEFAZ recusou a carta de correção: ${limpo(x.motivo, 500)} (código ${x.cStat}).${m.explicar?.(x.cStat) ? ` ${m.explicar(x.cStat)}` : ''}`, { codigo: 'SEFAZ_RECUSOU' });
      }
      await gravar({ ...base, situacao: 'registrada', protocolo: x.protocolo, em: x.em ? new Date(x.em).toISOString() : agora(), xml: m.juntarEvento(pedido.xmlEvento, x.xml) });
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'dfe.corrigido', entidade: 'dfe', entidadeId: id, detalhes: { sequencia, cStat: x.cStat } });
      if (d.ambiente === 'producao') aoMudarNota(prestador.id);
      return publico(await linhaDoc(prestador.id, id), { completo: true });
    });
  }

  // ------------------------------------------------------------------ lista e arquivos
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  async function listar(prestador, { modelo = null, situacao = null, mes = null, busca = '', pagina = 1, porPagina = 50 } = {}) {
    const onde = ['prestador_id = ?']; const v = [prestador.id];
    if (modelo) { onde.push('modelo = ?'); v.push(String(modelo)); }
    if (situacao === 'pendente') onde.push("situacao IN ('pendente', 'enviando')");
    else if (situacao) { onde.push('situacao = ?'); v.push(String(situacao)); }
    if (/^\d{4}-\d{2}$/.test(mes || '')) {
      // O mês é o do estado da empresa, não o do horário universal: nota das 22h do dia 31 é do mês que acaba.
      const fuso = dataHoraNaUf(siglaUf(prestador.municipioIbge)).slice(19);
      const [a, b] = mes.split('-').map(Number); const seguinte = b === 12 ? `${a + 1}-01` : `${a}-${String(b + 1).padStart(2, '0')}`;
      onde.push('COALESCE(emitido_em, criado_em) >= ?', 'COALESCE(emitido_em, criado_em) < ?');
      for (const x of [mes, seguinte]) { const d = new Date(`${x}-01T00:00:00${fuso}`); if (Number.isNaN(d.getTime())) throw invalido('Mês inválido.'); v.push(d.toISOString()); }
    }
    const linhas = await db.all(`SELECT * FROM dfe_documentos WHERE ${onde.join(' AND ')} ORDER BY COALESCE(emitido_em, criado_em) DESC, id LIMIT 5000`, ...v);
    let docs = linhas.map((d) => publico(d));
    const termo = semAcento(busca).trim();
    if (termo) docs = docs.filter((d) => semAcento(d.destinatario?.nome).includes(termo) || String(d.destinatario?.documento || '').toLowerCase().includes(termo.replace(/[^0-9a-z]/g, '') || '\0') || String(d.numero || '') === termo);
    const tam = Math.min(Math.max(Number(porPagina) || 50, 1), 200); const pag = Math.max(Number(pagina) || 1, 1);
    const soma = docs.filter((d) => d.situacao === 'emitida').reduce((s, d) => s + Math.round(Number(d.valor || 0) * 100), 0);
    return { documentos: docs.slice((pag - 1) * tam, pag * tam), total: docs.length, totalEmitido: (soma / 100).toFixed(2), pagina: pag, porPagina: tam };
  }
  const detalhe = async (prestador, id) => publico(await docOuErro(prestador, id), { completo: true });
  // `evento`: o do cancelamento. `correcao`: o número da carta de correção.
  async function xml(prestador, id, { evento = false, correcao = null } = {}) {
    const d = await docOuErro(prestador, id);
    const chave = d.chave_cifrada ? decifrar(d.chave_cifrada) : d.id;
    const nome = modeloDe(d.modelo)?.nome.replace(/\W/g, '') ?? 'DFe';
    if (correcao !== null) { const c = correcoesDe(d).find((k) => k.sequencia === Number(correcao) && k.xml); if (!c) throw naoEncontrado('Carta de correção'); return { nome: `${nome}-${chave}-correcao-${c.sequencia}.xml`, xml: c.xml }; }
    if (evento) { const c = cancelamentoDe(d); if (!c?.xml) throw naoEncontrado('Documento'); return { nome: `${nome}-${chave}-cancelamento.xml`, xml: c.xml }; }
    if (!d.xml_autorizado_cifrado) throw new ErroApp(409, 'O XML fica disponível depois que a SEFAZ autoriza a nota.');
    return { nome: `${nome}-${chave}.xml`, xml: decifrar(d.xml_autorizado_cifrado) };
  }
  async function pdf(prestador, id) {
    const d = await docOuErro(prestador, id);
    if (!d.xml_autorizado_cifrado) throw new ErroApp(409, 'O PDF fica disponível depois que a SEFAZ autoriza a nota. Nada aqui vale como nota antes disso.');
    const m = modeloOuErro(d.modelo);
    return { nome: `${m.nome.replace(/\W/g, '')}-${d.serie}-${d.numero}.pdf`, pdf: await m.pdf(decifrar(d.xml_autorizado_cifrado), { cancelada: d.situacao === 'cancelada' }) };
  }
  // Há nota enviada (ou sem resposta) desta empresa? Usado antes de remover a empresa ou a conta.
  const emAberto = async (prestadorId) => !!await db.get("SELECT 1 AS x FROM dfe_documentos WHERE prestador_id = ? AND situacao IN ('enviando', 'pendente') LIMIT 1", prestadorId);

  // ------------------------------------------------------------------ produtos
  const produtoPublico = (l) => ({ id: l.id, modelo: l.modelo, codigo: l.codigo, ...decifrarJson(l.dados_cifrados) });
  // A NF-e e a NFC-e usam o mesmo cadastro.
  const donoDosProdutos = (modelo) => modeloDe(String(modelo))?.catalogo ?? String(modelo);
  const listarProdutos = async (prestador, modelo) => (await db.all('SELECT * FROM dfe_produtos WHERE prestador_id = ? AND modelo = ? ORDER BY usado_em DESC NULLS LAST, codigo', prestador.id, donoDosProdutos(modelo))).map(produtoPublico);
  async function salvarProduto(prestador, modelo, id, entrada) {
    const m = modeloOuErro(modelo);
    if (!m.normalizarProduto) throw naoEncontrado('Cadastro de produtos');
    const p = m.normalizarProduto(entrada);
    const erros = m.validarProduto(p, { prestador, emitente: await emitenteDe(prestador) });
    if (erros.length) throw new ErroApp(422, 'Confira os dados do produto.', { erros });
    const { codigo, ...dados } = p;
    try {
      if (id) {
        const r = await db.run('UPDATE dfe_produtos SET codigo = ?, dados_cifrados = ?, atualizado_em = ? WHERE id = ? AND prestador_id = ? AND modelo = ?', codigo, cifrar(dados), agora(), id, prestador.id, donoDosProdutos(modelo));
        if (!r.changes) throw naoEncontrado('Produto');
      } else {
        id = novoId();
        await db.run('INSERT INTO dfe_produtos (id, prestador_id, modelo, codigo, dados_cifrados, criado_em, atualizado_em) VALUES (?,?,?,?,?,?,?)', id, prestador.id, donoDosProdutos(modelo), codigo, cifrar(dados), agora(), agora());
      }
    } catch (e) { if (e.code === '23505') throw new ErroApp(409, `Já existe um produto com o código ${codigo}.`, { erros: [{ campo: 'codigo', mensagem: 'Código já usado.' }] }); throw e; }
    return produtoPublico(await db.get('SELECT * FROM dfe_produtos WHERE id = ?', id));
  }
  const removerProduto = (prestador, id) => db.run('DELETE FROM dfe_produtos WHERE id = ? AND prestador_id = ?', id, prestador.id);

  return { configuracoes, sugerirEmitente, configurar, criar, salvar, clonar, excluir, revisar, emitir, verificar, verificarPendentes, cancelar, corrigir, listar, detalhe, xml, pdf, emAberto, listarProdutos, salvarProduto, removerProduto };
}
