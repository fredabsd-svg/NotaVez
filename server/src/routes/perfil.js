import { avaliarElegibilidade } from '../fiscal/elegibilidade.js';
import { lerCertificado, verificarParaEmitente, verificarParaProcurador, ErroCertificado } from '../fiscal/certificado.js';
import { municipio } from '../fiscal/tabelas.js';
import { lerDocumento, formatarDocumento, somenteDigitos } from '../util/documentos.js';
import { ErroApp, invalido } from '../util/erros.js';
import { auditar } from '../security/auditoria.js';
import { config } from '../config.js';
import { resumoNota } from './notas.js';
import { hojeBrasilia } from '../fiscal/dps.js';
import { limiteReceitaMei } from '../fiscal/regras/mei-2026.js';
import { avisoFimDasRegras } from '../fiscal/regras/vigencia.js';
import { agendarDesligamentoAcbr } from '../nfe/desligamento.js';
import { respostaDoCertificado } from '../db/repositorio.js';

export function exigirPrestador(req) {
  if (!req.prestador) throw new ErroApp(409, 'Escolha ou cadastre uma empresa primeiro.', { acao: 'empresas' });
  return req.prestador;
}

const REGIMES = { 1: 'Lucro Presumido/Real', 2: 'MEI', 3: 'ME/EPP — Simples Nacional' };
export const regimeDescricao = (p) => (p.opSimpNac === '1' ? (p.apuracao === 'real' ? 'Lucro Real' : 'Lucro Presumido') : REGIMES[p.opSimpNac] || '—');

export const perfilPublico = (p) => p && {
  tipoDocumento: p.tipoDocumento, documento: p.documento, documentoFormatado: formatarDocumento(p.tipoDocumento, p.documento),
  nome: p.nome, municipioIbge: p.municipioIbge, municipio: municipio(p.municipioIbge), opSimpNac: p.opSimpNac,
  inscricaoMunicipal: p.inscricaoMunicipal, email: p.email, fone: p.fone, serieDps: p.serieDps, ambiente: p.ambiente, usaProcuracao: !!p.usaProcuracao,
  regApTribSN: p.regApTribSN || null, pTotTribSN: p.pTotTribSN || null, aliqIssSN: p.aliqIssSN || null,
  apuracao: p.apuracao || null, cstPisCofins: p.cstPisCofins || null, aliqPis: p.aliqPis || null, aliqCofins: p.aliqCofins || null,
  pTotTribFed: p.pTotTribFed || null, pTotTribEst: p.pTotTribEst || null, pTotTribMun: p.pTotTribMun || null, aliqIss: p.aliqIss || null,
};

// Elegibilidade completa (para não-MEI inclui o convênio do município, consultado com cache).
export async function elegibilidadeDe(emissao, prestador, cert) {
  let convenioEmissor = null;
  try { convenioEmissor = await emissao.convenioEmissor(prestador); } catch { /* segue como "não confirmado" */ }
  return avaliarElegibilidade(prestador, cert, { convenioEmissor });
}

// Painel do Início: o que foi emitido por competência nos últimos 6 meses e no ano, só no ambiente
// atual da empresa. Para o MEI, vai junto o limite anual de receita do pacote de regras vigente.
export async function painelDe(repo, p, hoje = hojeBrasilia()) {
  const ano = hoje.slice(0, 4);
  const mesNumero = Number(hoje.slice(5, 7));
  const meses = [];
  for (let i = 5; i >= 0; i--) meses.push(new Date(Date.UTC(Number(ano), mesNumero - 1 - i, 1)).toISOString().slice(0, 7));
  const de = `${meses[0] < `${ano}-01` ? meses[0] : `${ano}-01`}-01`;
  const ate = new Date(Date.UTC(Number(ano), mesNumero, 1)).toISOString().slice(0, 10);
  const porMes = new Map((await repo.emitidasPorMes(p.id, p.ambiente, de, ate)).map((r) => [r.mes, r]));
  const reais = (centavos) => (centavos / 100).toFixed(2);
  let centavosAno = 0;
  let qtdAno = 0;
  for (const [m, r] of porMes) if (m.startsWith(ano)) { centavosAno += r.centavos; qtdAno += r.qtd; }
  return {
    mes: hoje.slice(0, 7), ambiente: p.ambiente,
    meses: meses.map((m) => ({ mes: m, total: reais(porMes.get(m)?.centavos || 0), qtd: porMes.get(m)?.qtd || 0 })),
    ano: { ano, total: reais(centavosAno), qtd: qtdAno },
    limiteAnual: p.opSimpNac === '2' ? limiteReceitaMei(ano) : null,
  };
}

const pct = (v) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

// Validação comum ao perfil da empresa ativa e ao cadastro de uma nova empresa.
// `ambienteAtual`: ambiente da empresa que está sendo editada. Sem o campo no pedido, a empresa fica
// onde está; a empresa nova nasce no ambiente padrão do servidor (produção, quando liberada).
export function lerPerfil(b = {}, { ambienteAtual } = {}) {
  const doc = lerDocumento(b.documento);
  const erros = {};
  if (!doc || doc.tipo !== 'CNPJ') erros.documento = 'Informe um CNPJ válido.';
  if (!municipio(b.municipioIbge)) erros.municipioIbge = 'Escolha o município do endereço do seu CNPJ.';
  if (!['1', '2', '3'].includes(String(b.opSimpNac))) erros.opSimpNac = 'Escolha sua situação no Simples Nacional.';
  const serie = somenteDigitos(b.serieDps || '1').replace(/^0+/, '') || '1';
  if (Number(serie) < 1 || Number(serie) > 49999) erros.serieDps = 'Série entre 1 e 49999 (faixa de aplicativo próprio).';
  const ambiente = ['producao', 'producao_restrita'].includes(b.ambiente) ? b.ambiente : (ambienteAtual || config.ambientePadrao);
  // Empresa que já está em produção continua podendo ser editada; o que se barra é a ENTRADA em produção.
  if (ambiente === 'producao' && !config.producaoLiberada && ambienteAtual !== 'producao') erros.ambiente = 'A produção não está liberada neste servidor.';
  if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) erros.email = 'E-mail inválido.';
  // ME/EPP: regime de apuração (E0166), % aproximado de tributos (totTrib/pTotTribSN) e alíquota do ISS para retenção (E0621/E0595).
  const meEpp = String(b.opSimpNac) === '3';
  const pTot = pct(b.pTotTribSN);
  const aliq = pct(b.aliqIssSN);
  if (meEpp) {
    if (!['1', '2', '3'].includes(String(b.regApTribSN))) erros.regApTribSN = 'Escolha como sua empresa apura os tributos no Simples.';
    if (pTot === null || Number.isNaN(pTot) || pTot <= 0 || pTot >= 100) erros.pTotTribSN = 'Informe o percentual (entre 0 e 100). Ex.: 6,00';
    if (aliq !== null && (Number.isNaN(aliq) || aliq < 1.8 || aliq > 5)) erros.aliqIssSN = 'A alíquota do ISS para retenção deve ficar entre 1,8% e 5% (regras E0621 e E0595).';
  }
  // Lucro Presumido/Real: PIS/COFINS da apuração própria, % aproximados (Lei 12.741/2012) e alíquota do ISS (só para município não conveniado).
  const naoOptante = String(b.opSimpNac) === '1';
  const fiscalNO = {};
  if (naoOptante) {
    fiscalNO.apuracao = b.apuracao === 'real' ? 'real' : 'presumido';
    fiscalNO.cstPisCofins = ['01', '06', '08', '09'].includes(String(b.cstPisCofins)) ? String(b.cstPisCofins) : null;
    if (!fiscalNO.cstPisCofins) erros.cstPisCofins = 'Escolha a situação do PIS/COFINS.';
    for (const [k, nome] of [['aliqPis', 'PIS'], ['aliqCofins', 'COFINS']]) {
      const v = pct(b[k]);
      if (fiscalNO.cstPisCofins === '01' && (v === null || Number.isNaN(v) || v <= 0 || v > 100)) erros[k] = `Informe a alíquota do ${nome} (%).`;
      fiscalNO[k] = v !== null && !Number.isNaN(v) ? v.toFixed(2) : null;
    }
    for (const [k, obrig] of [['pTotTribFed', true], ['pTotTribMun', true], ['pTotTribEst', false]]) {
      const v = pct(b[k]);
      if ((obrig && v === null) || Number.isNaN(v) || (v !== null && (v < 0 || v > 100))) erros[k] = 'Informe o percentual (0 a 100).';
      fiscalNO[k] = v !== null && !Number.isNaN(v) ? v.toFixed(2) : obrig ? null : '0.00';
    }
    const iss = pct(b.aliqIss);
    if (iss !== null && (Number.isNaN(iss) || iss <= 0 || iss > 5)) erros.aliqIss = 'A alíquota do ISS deve ficar entre 0 e 5% (regra E0595).';
    fiscalNO.aliqIss = iss !== null && !Number.isNaN(iss) ? iss.toFixed(2) : null;
  }
  // O leiaute da DPS exige de 6 a 20 dígitos: telefone incompleto faria toda emissão falhar.
  const fone = somenteDigitos(b.fone).slice(0, 20);
  if (fone && fone.length < 6) erros.fone = 'Telefone incompleto. Informe DDD e número, ou deixe em branco.';
  if (Object.keys(erros).length) throw invalido('Confira os dados do perfil.', erros);
  return {
    tipoDocumento: doc.tipo, documento: doc.numero, nome: String(b.nome || '').trim().slice(0, 300), municipioIbge: String(b.municipioIbge),
    opSimpNac: String(b.opSimpNac), regEspTrib: '0', inscricaoMunicipal: String(b.inscricaoMunicipal || '').trim().slice(0, 15) || null,
    email: String(b.email || '').trim().slice(0, 80) || null, fone: fone || null, serieDps: serie, ambiente,
    fiscal: meEpp
      ? { regApTribSN: String(b.regApTribSN), pTotTribSN: pTot.toFixed(2), aliqIssSN: aliq !== null ? aliq.toFixed(2) : null }
      : naoOptante ? fiscalNO : {},
  };
}

export const certPublico = (c) => c && {
  titular: c.titular, emissor: c.emissor, validoDe: c.validoDe, validoAte: c.validoAte, enviadoEm: c.criadoEm,
  procurador: !!c.procurador, ...(c.procurador ? { tipoDocumento: c.tipoDocumento, documentoFormatado: formatarDocumento(c.tipoDocumento, c.documento) } : {}),
};

// Lê o .pfx enviado pelo app (empresa ou procurador) e devolve os dados do certificado.
// `conferirCadeia`: certificado autoassinado, ou de uma cadeia que não é da ICP-Brasil, não entra (a Receita o recusaria
// e ele serviria para se passar por outra empresa).
export function lerPfxEnviado(b = {}, conferirCadeia = null) {
  if (b.consentimento !== true) throw invalido('Para emitir por você, precisamos da sua autorização para guardar o certificado com segurança.');
  const pfx = Buffer.from(String(b.pfxBase64 || ''), 'base64');
  if (pfx.length < 100 || pfx.length > 200_000) throw invalido('Envie o arquivo do certificado A1 (.pfx ou .p12).');
  let info;
  try { info = lerCertificado(pfx, String(b.senha || '')); } catch (e) {
    if (e instanceof ErroCertificado) throw invalido(e.message);
    throw e;
  }
  if (conferirCadeia?.(info) === 'falsa') throw invalido('Este certificado não foi emitido pela ICP-Brasil (a assinatura da autoridade certificadora não confere). A Receita só aceita certificados ICP-Brasil.');
  return { pfx, senha: String(b.senha || ''), info };
}

// Como a Receita respondeu à última consulta das notas desta empresa (só leitura).
export async function situacaoReceita(repo, p) {
  const d = await repo.distribuicao(p.id, p.ambiente, p.documento);
  const atual = (await repo.certificadoEmissao(p))?.documento;
  // Outro certificado passou a assinar (procuração ligada, escritório trocado): a resposta antiga não diz nada sobre ele.
  const r = respostaDoCertificado({ sincronizado_em: d.sincronizadoEm, falha_em: d.recusadaEm, certificado: d.certificado }, atual);
  return { consultadaEm: r.sincronizadoEm, recusadaEm: r.recusadaEm, recusaMotivo: r.recusadaEm ? d.recusaMotivo : null };
}

export async function rotasPerfil(app) {
  const { repo, db, emissao } = app.ctx;

  app.get('/perfil', async (req) => {
    // ?leve=1: só os dados da empresa, sem consultar a Receita (telas que só precisam do regime).
    if (req.query?.leve === '1') return { perfil: perfilPublico(req.prestador) };
    const cert = req.prestador ? await repo.certificadoEmissao(req.prestador) : null;
    return {
      perfil: perfilPublico(req.prestador),
      certificado: certPublico(cert),
      // O certificado próprio da empresa e o do procurador da conta, para a escolha na tela.
      certificadoEmpresa: certPublico(req.prestador ? await repo.certificadoAtivo(req.prestador.id) : null),
      procurador: certPublico(await repo.certificadoProcurador(req.usuario.id)),
      elegibilidade: await elegibilidadeDe(emissao, req.prestador, cert),
      producaoLiberada: config.producaoLiberada,
      ambientePadrao: config.ambientePadrao,
      // Última consulta à Receita (ADN) desta empresa: aceita ou recusada (por procuração, mostra se ela está valendo).
      receita: req.prestador ? await situacaoReceita(repo, req.prestador) : null,
    };
  });

  // Salva a empresa ativa; sem empresa ativa (primeiro acesso), cadastra uma.
  app.put('/perfil', async (req) => {
    const antes = req.prestador?.ambiente || null;
    const id = await repo.salvarPrestador(req.usuario.id, req.prestador?.id || null, lerPerfil(req.body || {}, { ambienteAtual: antes || undefined }));
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: id, acao: 'perfil.salvo', ip: req.ip });
    const depois = (await repo.prestador(id)).ambiente;
    // Passar de testes para produção (ou voltar) muda o valor jurídico das próximas notas: fica registrado.
    if (antes && antes !== depois) {
      emissao.fecharClientesDoPrestador(id);
      await auditar(db, { usuarioId: req.usuario.id, prestadorId: id, acao: 'empresa.ambiente_alterado', detalhes: { de: antes, para: depois }, ip: req.ip });
    }
    const p = await repo.prestador(id);
    return { perfil: perfilPublico(p), empresaId: id, elegibilidade: await elegibilidadeDe(emissao, p, await repo.certificadoEmissao(p)) };
  });

  // Envio do certificado A1: chega por HTTPS, é verificado e guardado cifrado.
  app.post('/certificado', async (req) => {
    const p = exigirPrestador(req);
    const { pfx, senha, info } = lerPfxEnviado(req.body, app.ctx.conferirCadeia);
    const problemas = verificarParaEmitente(info, p.documento);
    if (problemas.length) throw new ErroApp(422, 'Este certificado não pode ser usado para emitir.', { problemas });
    await repo.salvarCertificado(p.id, { pfx, senha, info });
    emissao.fecharClientesDoPrestador(p.id);
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'certificado.enviado', detalhes: { validoAte: info.validoAte, emissor: info.emissor }, ip: req.ip });
    return { certificado: certPublico(await repo.certificadoAtivo(p.id)), elegibilidade: await elegibilidadeDe(emissao, p, await repo.certificadoEmissao(p)) };
  });

  // Procuração eletrônica NFS-e: a empresa passa a assinar com o certificado do procurador da conta.
  app.put('/perfil/procuracao', async (req) => {
    const p = exigirPrestador(req);
    const ativa = req.body?.ativa === true;
    if (ativa && !await repo.certificadoProcurador(req.usuario.id)) throw new ErroApp(409, 'Envie primeiro o certificado do escritório (procurador) em Empresas › Certificado do escritório.', { acao: 'procurador' });
    await repo.definirProcuracao(req.usuario.id, p.id, ativa);
    emissao.fecharClientesDoPrestador(p.id);
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: ativa ? 'procuracao.ativada' : 'procuracao.desativada', ip: req.ip });
    const atual = await repo.prestador(p.id);
    return { perfil: perfilPublico(atual), elegibilidade: await elegibilidadeDe(emissao, atual, await repo.certificadoEmissao(atual)) };
  });

  app.delete('/certificado', async (req) => {
    const p = exigirPrestador(req);
    // Sem o certificado no app, a busca automática de NF-e (feita com ele) também para na ACBr.
    await db.transacao(async () => {
      await agendarDesligamentoAcbr(db, { prestadorId: p.id, desativar: true });
      await repo.removerCertificado(p.id);
    });
    await app.ctx.nfeRecebidas.desligarRemovidas().catch(() => {});
    emissao.fecharClientesDoPrestador(p.id);
    await auditar(db, { usuarioId: req.usuario.id, prestadorId: p.id, acao: 'certificado.removido', ip: req.ip });
    return { elegibilidade: avaliarElegibilidade(p, await repo.certificadoEmissao(p)) };
  });

  // Tela Início: estado da última emissão, contadores e pendências.
  app.get('/inicio', async (req) => {
    const p = req.prestador;
    if (!p) return { perfil: null, elegibilidade: avaliarElegibilidade(null, null) };
    const cert = await repo.certificadoEmissao(p);
    // Consultas independentes saem juntas: o Início espera a mais lenta, não a soma delas.
    // Contagens e totais por consulta agregada: nada de carregar (e decifrar) centenas de notas para contar.
    const [ultima, ultimaEmitida, porSituacao, elegibilidade, receita, painel, recentes, oneDrive] = await Promise.all([
      repo.ultimaEnviada(p.id), repo.ultimaEmitida(p.id), repo.contarNotasPorSituacao(p.id), elegibilidadeDe(emissao, p, cert),
      situacaoReceita(repo, p), painelDe(repo, p), repo.listarNotas(p.id, { limite: 5 }), app.ctx.onedrive.situacao(req.usuario.id),
    ]);
    return {
      perfil: perfilPublico(p),
      elegibilidade,
      ultima: ultima && await resumoNota(repo, p, ultima),
      podeClonar: !!ultimaEmitida,
      // É esta que "Clonar a última nota" copia (pode não ser a última enviada, se esta foi rejeitada).
      ultimaEmitida: ultimaEmitida && ultimaEmitida.id !== ultima?.id ? await resumoNota(repo, p, ultimaEmitida) : null,
      // Para avisar com antecedência que o certificado usado na emissão está perto de vencer.
      certificadoValidoAte: cert?.validoAte || null,
      // Por procuração, quem assina é o certificado do escritório: é ele que precisa ser trocado.
      certificadoDoEscritorio: !!cert?.procurador,
      // Certificado da própria empresa, usado na NF-e de quem emite por procuração.
      certificadoNfeValidoAte: await repo.certificadoNfeValidoAte(p.id),
      // A Receita recusou a última consulta (por procuração: sinal de que ela não está vigente).
      receita,
      rascunhos: porSituacao.rascunho || 0,
      pendentes: (porSituacao.pendente || 0) + (porSituacao.enviando || 0),
      rejeitadas: porSituacao.rejeitada || 0,
      emitidas: porSituacao.emitida || 0,
      painel,
      // Cópia das notas no OneDrive desligada ou parada (null: em dia, pausada pela pessoa ou servidor sem a integração).
      oneDrive,
      // Competências além das regras atuais dependem de atualização do app: avisa antes.
      avisoRegras: avisoFimDasRegras(hojeBrasilia()),
      // As mais recentes de qualquer situação, para a lista curta do Início.
      recentes: await Promise.all(recentes.map((n) => resumoNota(repo, p, n))),
    };
  });
}
