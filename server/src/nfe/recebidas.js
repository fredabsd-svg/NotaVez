// NF-e recebidas (mercadorias) no app unificado: a empresa é a DESTINATÁRIA.
//
// Cada empresa escolhe a fonte:
// - 'sefaz': o app consulta o Ambiente Nacional diretamente, com o certificado da empresa e sem custo (busca-sefaz.js);
// - 'acbr': a ACBr consulta a SEFAZ (distribuição automática, no intervalo configurado, respeitando o mínimo de 1 hora: sem
//   risco de "consumo indevido"). O app só LÊ o que a ACBr já baixou (consultas que não consomem créditos) e guarda aqui,
//   inclusive o XML (o primeiro download de cada XML é gratuito). A busca imediata na SEFAZ e as manifestações consomem
//   créditos da ACBr.
//
// Chave de acesso, emitente e XML ficam cifrados; a chave tem índice cego para juntar nota, eventos e manifestações.
// Nas telas e na API, a nota é identificada pelo id interno do documento (a chave não vai na URL nem nos registros).
import { createHash } from 'node:crypto';
import { agora, novoId } from '../db/banco.js';
import { cifrar, decifrar, decifrarBuffer, decifrarJson, indiceCego } from '../security/cripto.js';
import { auditar } from '../security/auditoria.js';
import { municipio } from '../fiscal/tabelas.js';
import { ErroApp, invalido, naoEncontrado } from '../util/erros.js';
import { proximaTentativa } from '../util/espera.js';
import { acbrConfigurada, ambienteAcbr, ErroAcbr } from './acbr.js';
import { agendarDesligamentoAcbr, criarDesligamentos } from './desligamento.js';
import { criarBuscaSefaz, ehDaSefaz, ESPERA_MS, lacunasDe } from './busca-sefaz.js';
import { gerarDanfeNfe } from './danfe/index.js';
import { lerCertificado } from '../fiscal/certificado.js';
import { extrairCamposXml } from './xml.js';
import {
  CODIGOS_MANIFESTACAO, INTERVALOS_HORAS, JUSTIFICATIVA_MAX, JUSTIFICATIVA_MIN, PRAZO_CIENCIA_DIAS, PRAZO_MANIFESTACAO_DIAS, SITUACOES_PENDENTES, TIPOS_MANIFESTACAO,
  FAIXA_URGENTE_DIAS, ordenarManifestacoes,
  chaveValida, dataLimite, diasRestantesCiencia, diasRestantesPrazo, ehCodigoManifestacao, faixaPrazo, manifestacoesPossiveis, situacaoNota,
} from './regras.js';

// Versão do texto que a pessoa aceita ao mandar o certificado A1 à ACBr (a frase está em web/js/views/nfe-recebidas.js).
// Mudou o sentido da frase, muda a versão.
export const ACEITE_ACBR_VERSAO = '2026-12-25';
const POR_PAGINA_ACBR = 100;
const INTERVALO_MINIMO_LEITURA_MS = 5 * 60_000;
const XMLS_POR_VEZ = 4;
const DIRETAS_POR_VEZ = 3;
// Envio de manifestação sem resposta há mais que isto: a função foi encerrada no meio (ela dura no máximo 5 minutos).
const ENVIO_INTERROMPIDO_MS = 10 * 60_000;
const CONCLUSIVAS = CODIGOS_MANIFESTACAO.filter((c) => TIPOS_MANIFESTACAO[c].conclusiva);
// Falhas da ACBr que valem para tudo (não são de um documento só): não adianta seguir para o próximo.
const FALHAS_GERAIS = ['nao_configurada', 'autenticacao', 'creditos', 'limite'];
export const falhaGeralAcbr = (e) => e instanceof ErroAcbr && FALHAS_GERAIS.includes(e.motivo);
// A ACBr respondeu e não aceitou este pedido em especial: vira aviso, sem impedir a leitura do que já chegou.
const recusaDaAcbr = (e) => e instanceof ErroAcbr && !falhaGeralAcbr(e) && e.motivo !== 'comunicacao';
const NOME_AMBIENTE = { producao: 'produção', homologacao: 'homologação (testes)' };
const exigirMesmoAmbiente = (daNota, daEmpresa) => {
  if (daNota === daEmpresa) return;
  throw new ErroApp(409, `Esta nota foi lida em ${NOME_AMBIENTE[daNota] || daNota}, e a busca desta empresa está em ${NOME_AMBIENTE[daEmpresa] || daEmpresa}. Nada foi enviado. Troque o ambiente em "Configuração da busca" e tente de novo.`);
};
// Teclado de celular troca aspas e traços pelos tipográficos, que o campo xJust da SEFAZ não aceita (só de U+0020 a U+00FF).
const textoDaSefaz = (v) => String(v ?? '').normalize('NFC')
  .replace(/[\u2018-\u201B\u2032]/g, "'").replace(/[\u201C-\u201F\u2033]/g, '"').replace(/[\u2010-\u2015\u2212]/g, '-')
  .replace(/\u2026/g, '...').replace(/\s+/g, ' ').trim();
const somenteDigitos = (v) => String(v ?? '').replace(/\D/g, '');
// CNPJ (que pode ter letras) ou CPF, sem pontuação.
const documentoLimpo = (v) => String(v ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 14);
const chaveLimpa = (v) => String(v ?? '').replace(/\s/g, '').toUpperCase();
const chaveAceita = (v) => /^[0-9A-Z]{44}$/.test(v);
const numeroOuNulo = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isoOuNulo = (v) => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const corta = (v, n) => (v === null || v === undefined ? null : String(v).slice(0, n));
const emMs = (iso) => (iso ? Date.parse(iso) : null);
const violacaoUnica = (e) => e?.code === '23505' || /duplicate key|unique constraint/i.test(String(e?.message || ''));

export function criarNfeRecebidas({ db, repo, acbr, sefaz, consultarCnpj, conferirCadeia, aoMudarNota = () => {} }) {
  // ------------------------------------------------------------------ configuração por empresa
  const linha = (prestadorId) => db.get('SELECT * FROM nfe_distribuicao WHERE prestador_id = ?', prestadorId);

  // A busca desta empresa já foi ativada alguma vez, na fonte dela?
  const pronta = (l) => !!(l?.fonte === 'sefaz' ? l.configurada_em : l?.empresa_cadastrada_em);

  async function pendencias(prestador, fonte) {
    const p = [];
    if (fonte === 'sefaz' && !sefaz.ligada) p.push({ id: 'servidor', texto: 'A busca direta na SEFAZ está desligada neste servidor (demonstração ou testes).' });
    if (fonte !== 'sefaz' && !acbrConfigurada()) p.push({ id: 'servidor', texto: 'A integração com a ACBr API ainda não foi configurada neste servidor (ACBR_CLIENT_ID e ACBR_CLIENT_SECRET nas variáveis de ambiente do servidor).' });
    if (prestador.tipoDocumento !== 'CNPJ') p.push({ id: 'cnpj', texto: 'A busca de NF-e recebidas é por CNPJ.' });
    const cert = await repo.certificadoAtivo(prestador.id);
    if (!cert) {
      p.push({ id: 'certificado', texto: prestador.usaProcuracao
        ? 'Envie o certificado A1 da própria empresa em Dados da empresa › Certificado. A procuração do escritório vale só para a NFS-e: na NF-e, a SEFAZ só entrega as notas ao certificado do CNPJ destinatário.'
        : 'Envie o certificado A1 (e-CNPJ) da empresa em Dados da empresa › Certificado.' });
    } else {
      if (Date.parse(cert.validoAte) <= Date.now()) p.push({ id: 'certificado_validade', texto: 'O certificado digital da empresa está vencido: envie o novo.' });
      const raizCert = documentoLimpo(cert.documento).slice(0, 8);
      if (raizCert && raizCert !== documentoLimpo(prestador.documento).slice(0, 8)) {
        p.push({ id: 'certificado_cnpj', texto: 'O certificado enviado não é deste CNPJ. Na NF-e, a SEFAZ só entrega as notas ao certificado da própria empresa.' });
      }
    }
    return { lista: p, cert };
  }

  // ------------------------------------------------------------------ de quem é o CNPJ na ACBr
  // A conta ACBr é uma só no servidor: sem esta conferência, bastaria cadastrar o CNPJ de outra empresa (ou restaurar um
  // backup montado à mão) para ler e manifestar as NF-e dela. Toda conversa com a ACBr sobre um CNPJ passa por aqui.
  const titularDe = (prestador) => db.get('SELECT t.usuario_id FROM nfe_titulares t JOIN prestadores p ON p.documento_indice = t.documento_indice WHERE p.id = ?', prestador.id);
  const ehTitular = async (prestador) => (await titularDe(prestador))?.usuario_id === prestador.usuarioId;
  async function exigirTitular(prestador) {
    if (await ehTitular(prestador)) return;
    const cert = await repo.certificadoAtivo(prestador.id);
    if (!cert) throw new ErroApp(403, 'Para usar as NF-e recebidas, envie o certificado A1 da própria empresa e ative a busca: é ele que comprova que o CNPJ é dela.', { codigo: 'NFE_SEM_TITULARIDADE' });
    const info = lerCertificado(decifrarBuffer(cert._pfx), decifrar(cert._senha));
    // Lido do próprio certificado, não do que está gravado ao lado dele (que um backup alterado poderia trazer).
    if (documentoLimpo(info.cnpj).slice(0, 8) !== documentoLimpo(prestador.documento).slice(0, 8) || Date.parse(info.validoAte) <= Date.now() || conferirCadeia(info) !== 'comprovada') {
      throw new ErroApp(403, 'Não foi possível comprovar que este CNPJ é da empresa: envie o certificado A1 dela, válido e emitido pela ICP-Brasil, e ative a busca de novo.', { codigo: 'NFE_SEM_TITULARIDADE' });
    }
    // Troca de dono (ex.: a empresa mudou de contador): só com a prova acima e sem busca ativa na conta anterior.
    const r = await db.run(`INSERT INTO nfe_titulares (documento_indice, usuario_id, desde) SELECT documento_indice, usuario_id, ? FROM prestadores WHERE id = ?
      ON CONFLICT (documento_indice) DO UPDATE SET usuario_id = EXCLUDED.usuario_id, desde = EXCLUDED.desde
      WHERE NOT EXISTS (SELECT 1 FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id
        WHERE d.ativa = 1 AND p.documento_indice = nfe_titulares.documento_indice AND p.usuario_id = nfe_titulares.usuario_id)`, agora(), prestador.id);
    if (!r.changes) throw new ErroApp(409, 'Este CNPJ já está com a busca de NF-e ativa em outra conta deste app.', { codigo: 'NFE_OUTRA_CONTA' });
    await auditar(db, { usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.cnpj_comprovado', entidade: 'prestador', entidadeId: prestador.id });
  }

  async function contarNotas(prestador, ambiente) {
    const notas = await notasClassificadas(prestador.id, ambiente);
    const pend = notas.filter((n) => SITUACOES_PENDENTES.includes(n.situacao));
    return {
      notas: notas.length,
      pendentes: pend.length,
      vencendo: pend.filter((n) => n.diasRestantes !== null && n.diasRestantes >= 0 && n.diasRestantes <= 15).length,
      vencidas: pend.filter((n) => n.diasRestantes !== null && n.diasRestantes < 0).length,
    };
  }

  async function estado(prestador) {
    const l = await linha(prestador.id);
    // Empresa nova: direto na SEFAZ, sem custo. Quem já usava a ACBr continua nela até trocar.
    const fonte = l?.configurada_em || l?.empresa_cadastrada_em ? l.fonte : sefaz.ligada ? 'sefaz' : 'acbr';
    const { lista, cert } = await pendencias(prestador, fonte);
    const ambiente = l?.ambiente || 'producao';
    const direta = fonte === 'sefaz';
    return {
      integracaoConfigurada: acbrConfigurada(),
      fonte,
      fontes: { sefaz: sefaz.ligada, acbr: acbrConfigurada() },
      configurada: !!l?.configurada_em,
      ativa: !!l?.ativa,
      // Notas de fornecedores existem na produção, mesmo que a empresa emita NFS-e em testes.
      ambiente,
      cienciaAutomatica: !!l?.ciencia_automatica,
      intervaloHoras: l?.intervalo_horas || 24,
      email: (l?.cadastro_cifrado && decifrarJson(l.cadastro_cifrado)?.email) || prestador.email || null,
      // Quando a pessoa autorizou o envio do certificado e da senha à ACBr (null = ainda não, ou texto antigo).
      aceiteAcbrEm: l?.aceite_acbr_versao === ACEITE_ACBR_VERSAO ? l.aceite_acbr_em : null,
      empresaCadastradaEm: l?.empresa_cadastrada_em || null,
      certificadoEnviadoEm: l?.certificado_enviado_em || null,
      certificadoDesatualizado: !!(!direta && l?.ativa && cert && l.certificado_enviado_id !== cert.id),
      // Só na busca direta: quando a SEFAZ aceita a próxima consulta deste CNPJ, notas que outro programa leu antes e ainda
      // faltam aqui, e se a SEFAZ só começou a separar as notas agora (primeira consulta deste CNPJ).
      proximaBuscaEm: direta && l ? await direto.esperaAte(prestador.id, ambiente) : null,
      notasPorBuscar: direta ? lacunasDe(l).reduce((s, x) => s + x.ate - x.de, 0) : 0,
      semFilaNaSefaz: direta && !!l?.ultima_sincronizacao_em && Number(l.ultimo_nsu) === 0,
      ultimaSincronizacaoEm: l?.ultima_sincronizacao_em || null,
      ultimoErro: l?.ultimo_erro_cifrado ? decifrar(l.ultimo_erro_cifrado) : null,
      ultimoErroEm: l?.ultimo_erro_em || null,
      pendencias: lista,
      totais: pronta(l) ? await contarNotas(prestador, ambiente) : { notas: 0, pendentes: 0, vencendo: 0, vencidas: 0 },
      prazos: { conclusivaDias: PRAZO_MANIFESTACAO_DIAS, cienciaDias: PRAZO_CIENCIA_DIAS },
    };
  }

  // Dados que a ACBr exige no cadastro da empresa (endereço completo e e-mail): vêm da base pública do CNPJ.
  async function dadosCadastro(prestador, l, emailInformado) {
    const salvo = l?.cadastro_cifrado ? decifrarJson(l.cadastro_cifrado) : null;
    let base = null;
    if (!salvo?.endereco?.logradouro) {
      try { base = await consultarCnpj(prestador.documento); } catch { base = null; }
      if (!base?.endereco?.logradouro) {
        throw new ErroApp(503, 'Não foi possível obter agora o endereço do CNPJ na base pública da Receita (a ACBr exige o endereço no cadastro). Tente de novo em alguns minutos.');
      }
    }
    const endereco = salvo?.endereco?.logradouro ? salvo.endereco : base.endereco;
    const email = String(emailInformado || salvo?.email || prestador.email || base?.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw invalido('Informe o e-mail da empresa: a ACBr API exige um e-mail no cadastro.', { email: 'Informe um e-mail válido.' });
    return { email, fone: salvo?.fone || prestador.fone || base?.fone || null, nomeFantasia: salvo?.nomeFantasia ?? base?.nomeFantasia ?? null, endereco };
  }

  function corpoEmpresaAcbr(prestador, cad) {
    const m = municipio(cad.endereco.municipioIbge);
    return {
      cpf_cnpj: prestador.documento,
      nome_razao_social: prestador.nome,
      ...(cad.nomeFantasia ? { nome_fantasia: cad.nomeFantasia } : {}),
      ...(prestador.inscricaoMunicipal ? { inscricao_municipal: prestador.inscricaoMunicipal } : {}),
      ...(cad.fone ? { fone: cad.fone } : {}),
      email: cad.email,
      endereco: {
        logradouro: cad.endereco.logradouro, numero: cad.endereco.numero || 'S/N', ...(cad.endereco.complemento ? { complemento: cad.endereco.complemento } : {}),
        bairro: cad.endereco.bairro || 'Centro', codigo_municipio: cad.endereco.municipioIbge, cidade: m?.nome, uf: m?.uf,
        codigo_pais: '1058', pais: 'Brasil', cep: somenteDigitos(cad.endereco.cep),
      },
    };
  }

  async function garantirEmpresaNaAcbr(prestador, cad) {
    const corpo = corpoEmpresaAcbr(prestador, cad);
    try {
      await acbr.chamar('GET', `/empresas/${prestador.documento}`);
    } catch (e) {
      if (e instanceof ErroAcbr && e.motivo === 'nao_encontrado') { await acbr.chamar('POST', '/empresas', { corpo, idempotente: true }); return; }
      throw e;
    }
    await acbr.chamar('PUT', `/empresas/${prestador.documento}`, { corpo });
  }

  // Envia o certificado ativo da empresa à ACBr se ainda não foi (ou se mudou): a ACBr consulta a SEFAZ com ele.
  async function garantirCertificadoNaAcbr(prestador, l) {
    const cert = await repo.certificadoAtivo(prestador.id);
    if (!cert) throw invalido('A empresa não tem certificado digital A1 ativo.');
    if (Date.parse(cert.validoAte) <= Date.now()) throw invalido('O certificado digital da empresa está vencido.');
    if (l.certificado_enviado_id === cert.id) return false;
    await acbr.chamar('PUT', `/empresas/${prestador.documento}/certificado`, {
      corpo: { certificado: decifrarBuffer(cert._pfx).toString('base64'), password: decifrar(cert._senha) },
    });
    await db.run('UPDATE nfe_distribuicao SET certificado_enviado_id = ?, certificado_enviado_em = ?, atualizado_em = ? WHERE prestador_id = ?', cert.id, agora(), agora(), prestador.id);
    return true;
  }

  const configuracaoAcbr = (c) => ({
    distribuicao_automatica: c.ativa, distribuicao_intervalo_horas: c.intervaloHoras,
    ciencia_automatica: c.ativa && c.cienciaAutomatica, ambiente: ambienteAcbr(c.ambiente),
  });
  // Deixa a ACBr igual à configuração guardada aqui. Só fica confirmada se ela não mudou enquanto a ACBr respondia (outra
  // aba, outra instância, um backup restaurado); se mudou, envia a nova.
  async function publicarConfiguracao(prestadorId, documento) {
    for (let i = 0; i < 3; i++) {
      const l = await linha(prestadorId);
      if (!l) return;
      await acbr.chamar('PUT', `/empresas/${documento}/distnfe`, { corpo: configuracaoAcbr({ ativa: !!l.ativa, cienciaAutomatica: !!l.ciencia_automatica, intervaloHoras: l.intervalo_horas, ambiente: l.ambiente }) });
      const r = await db.run('UPDATE nfe_distribuicao SET acbr_confirmada_em = ? WHERE prestador_id = ? AND ativa = ? AND ciencia_automatica = ? AND intervalo_horas = ? AND ambiente = ?',
        agora(), prestadorId, l.ativa, l.ciencia_automatica, l.intervalo_horas, l.ambiente);
      if (r.changes) return;
    }
  }
  const desligamentos = criarDesligamentos({ db, acbr, configuracaoAcbr, publicar: publicarConfiguracao });

  // Um CNPJ, uma busca. A conta ACBr é uma só no servidor (duas contas do app sobrescreveriam a configuração uma da outra), e
  // na SEFAZ a fila de cada CNPJ também é uma só (duas leituras se atropelam e bloqueiam o CNPJ).
  async function exigirExclusivo(prestador) {
    const outro = await db.get(`SELECT 1 AS x FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id
      JOIN nfe_titulares t ON t.documento_indice = p.documento_indice AND t.usuario_id = p.usuario_id
      WHERE d.ativa = 1 AND d.prestador_id <> ? AND p.documento_indice = (SELECT documento_indice FROM prestadores WHERE id = ?) LIMIT 1`, prestador.id, prestador.id);
    if (outro) throw new ErroApp(409, 'Este CNPJ já está com a busca de NF-e ativa em outra empresa ou conta deste app.');
  }

  // Antes de sair da ACBr: lê o que ela já trouxe e vê em que ponto da fila da SEFAZ ela parou e quando consultou pela última
  // vez. Assim a busca direta continua do mesmo ponto e respeita a espera de 1 hora. Sem resposta da ACBr, parte do que já foi lido.
  async function despedirDaAcbr(prestador, l) {
    const saida = { nsu: null, consultaEm: null };
    if (!l?.empresa_cadastrada_em || l.fonte !== 'acbr' || !acbrConfigurada()) return saida;
    try {
      const lida = await sincronizar(prestador, { forcar: true, prazoMs: 25_000 });
      const anteriores = (await acbr.chamar('GET', '/distribuicao/nfe', { query: { cpf_cnpj: prestador.documento, ambiente: ambienteAcbr(l.ambiente), $top: 10 } }))?.data ?? [];
      const feitas = anteriores.filter((d) => d.status === 'concluido');
      // Só pula para o ponto da ACBr se tudo o que ela trouxe já está aqui.
      if (lida.situacao === 'concluida') saida.nsu = Math.max(0, ...feitas.map((d) => Number(d.ultimo_nsu) || 0)) || null;
      saida.consultaEm = feitas.map((d) => isoOuNulo(d.data_hora_resposta || d.created_at)).filter(Boolean).sort().at(-1) ?? null;
    } catch { /* a ACBr não respondeu: a SEFAZ informa o ponto da fila na primeira consulta */ }
    return saida;
  }

  // Busca direta na SEFAZ: nada é cadastrado fora do app. Vindo da ACBr, a automação dela é desligada (duas leituras da mesma
  // fila bloqueariam o CNPJ); se ela não responder agora, a rodada automática repete até conseguir.
  async function configurarDireto(usuarioId, prestador, l, c) {
    let daAcbr = { nsu: null, consultaEm: null };
    if (c.ativa) {
      const { lista } = await pendencias(prestador, 'sefaz');
      if (lista.length) throw new ErroApp(422, lista.map((x) => x.texto).join(' '), { pendencias: lista });
      await exigirExclusivo(prestador);
      await exigirTitular(prestador);
      if (l && l.fonte !== 'sefaz') { daAcbr = await despedirDaAcbr(prestador, l); l = await linha(prestador.id); }
    }
    const trocou = !!l && l.fonte !== 'sefaz';
    const outroAmbiente = !!l && l.ambiente !== c.ambiente;
    await db.transacao(async () => {
      if (trocou) {
        await agendarDesligamentoAcbr(db, { prestadorId: prestador.id });
        // Em andamento na ACBr, que ninguém mais vai conferir: a próxima tentativa confere com a SEFAZ.
        await db.run(`UPDATE nfe_manifestacoes SET situacao = 'erro', acbr_id = NULL, motivo_status = 'Em andamento na troca para a busca direta: será conferida com a SEFAZ no próximo envio.', atualizado_em = ?
          WHERE prestador_id = ? AND situacao IN ('enviando', 'pendente')`, agora(), prestador.id);
      }
      await db.run(`INSERT INTO nfe_distribuicao (prestador_id, ambiente, fonte, criado_em, atualizado_em) VALUES (?,?,'sefaz',?,?) ON CONFLICT (prestador_id) DO NOTHING`, prestador.id, c.ambiente, agora(), agora());
      // O NSU é de cada ambiente: trocou, continua do maior já guardado nele.
      await db.run(`UPDATE nfe_distribuicao SET fonte = 'sefaz', ativa = ?, ambiente = ?, ciencia_automatica = ?, intervalo_horas = ?, configurada_em = ?,
        ultimo_nsu = CASE WHEN ambiente = ? THEN GREATEST(ultimo_nsu, ?::bigint) ELSE COALESCE((SELECT max(nsu) FROM nfe_documentos x WHERE x.prestador_id = nfe_distribuicao.prestador_id AND x.ambiente = ?), 0) END
        ${trocou || outroAmbiente ? ', cursor = NULL, sincronizando_ate = NULL, ultima_sincronizacao_em = NULL, nsu_lacunas = NULL' : ''},
        ultimo_erro_cifrado = NULL, ultimo_erro_em = NULL, atualizado_em = ? WHERE prestador_id = ?`,
      c.ativa ? 1 : 0, c.ambiente, c.cienciaAutomatica ? 1 : 0, c.intervaloHoras, agora(), c.ambiente, daAcbr.nsu ?? 0, c.ambiente, agora(), prestador.id);
      if (daAcbr.consultaEm && !outroAmbiente) await direto.adiarAte(prestador.id, c.ambiente, new Date(Date.parse(daAcbr.consultaEm) + ESPERA_MS).toISOString());
    });
    if (trocou) await desligamentos.processar({ ateMs: Date.now() + 8_000 }).catch(() => {});
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.configurada', entidade: 'prestador', entidadeId: prestador.id, detalhes: { fonte: 'sefaz', ...c } });
    return estado(prestador);
  }

  async function configurar(usuarioId, prestador, entrada = {}) {
    const c = {
      ativa: entrada.ativa === true,
      ambiente: entrada.ambiente === 'homologacao' ? 'homologacao' : 'producao',
      cienciaAutomatica: entrada.cienciaAutomatica === true,
    };
    let l = await linha(prestador.id);
    // Desligar não troca a fonte. Sem a fonte no pedido (aplicativo antigo ainda aberto), vale a que a empresa já usa.
    const fonte = c.ativa && ['sefaz', 'acbr'].includes(entrada.fonte) ? entrada.fonte : l?.fonte ?? 'acbr';
    // Direto na SEFAZ não há custo: de hora em hora. Na ACBr cada consulta consome crédito: uma vez por dia, se nada for dito.
    c.intervaloHoras = Number(entrada.intervaloHoras ?? (fonte === 'sefaz' ? 1 : 24));
    if (!INTERVALOS_HORAS.includes(c.intervaloHoras)) throw invalido('Intervalo de busca inválido.', { intervaloHoras: 'Escolha um dos intervalos da lista.' });
    if (fonte === 'sefaz') return configurarDireto(usuarioId, prestador, l, c);
    let cad = null;
    if (c.ativa) {
      const { lista } = await pendencias(prestador, 'acbr');
      if (lista.length) throw new ErroApp(422, lista.map((x) => x.texto).join(' '), { pendencias: lista });
      // A chave privada vai para um terceiro: sem autorização expressa, nada sai daqui.
      if (entrada.aceiteAcbr !== true) {
        throw invalido('Para buscar as NF-e, marque a autorização: o certificado A1 e a senha são enviados à ACBr API.',
          { aceiteAcbr: 'Marque a autorização para continuar.' });
      }
      await exigirExclusivo(prestador);
      await exigirTitular(prestador);
      cad = await dadosCadastro(prestador, l, entrada.email);
    }
    const voltou = l?.fonte === 'sefaz'; // da busca direta para a ACBr
    if (!l) {
      await db.run(`INSERT INTO nfe_distribuicao (prestador_id, ambiente, criado_em, atualizado_em) VALUES (?,?,?,?) ON CONFLICT (prestador_id) DO NOTHING`,
        prestador.id, c.ambiente, agora(), agora());
      l = await linha(prestador.id);
    }
    // A autorização fica registrada antes do envio: mesmo que a ACBr falhe depois, sabe-se que foi dada e a qual texto.
    if (c.ativa && l.aceite_acbr_versao !== ACEITE_ACBR_VERSAO) {
      await db.run('UPDATE nfe_distribuicao SET aceite_acbr_em = ?, aceite_acbr_versao = ? WHERE prestador_id = ?', agora(), ACEITE_ACBR_VERSAO, prestador.id);
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.aceite_certificado_acbr', entidade: 'prestador', entidadeId: prestador.id, detalhes: { versao: ACEITE_ACBR_VERSAO } });
    }
    let desligando = false;
    // Até a ACBr responder, não se sabe o que está valendo lá.
    const enviar = async () => {
      await db.run('UPDATE nfe_distribuicao SET acbr_confirmada_em = NULL WHERE prestador_id = ?', prestador.id);
      await acbr.chamar('PUT', `/empresas/${prestador.documento}/distnfe`, { corpo: configuracaoAcbr(c) });
    };
    try {
      if (c.ativa) {
        await garantirEmpresaNaAcbr(prestador, cad);
        await db.run('UPDATE nfe_distribuicao SET cadastro_cifrado = ?, empresa_cadastrada_em = COALESCE(empresa_cadastrada_em, ?), atualizado_em = ? WHERE prestador_id = ?',
          cifrar(cad), agora(), agora(), prestador.id);
        await garantirCertificadoNaAcbr(prestador, l);
        desligando = await desligamentos.segurar(prestador.id, c);
        try { await enviar(); } catch (e) {
          // Recusa clara: a ACBr não ligou nada, então não há o que desligar depois.
          if (!desligando && e instanceof ErroAcbr && e.motivo !== 'comunicacao') await desligamentos.cancelar(prestador.id);
          throw e;
        }
      } else if (l.empresa_cadastrada_em && acbrConfigurada() && await ehTitular(prestador)) {
        // Desliga a busca automática na ACBr (os documentos já lidos continuam no app).
        await enviar();
      }
    } catch (e) {
      await db.run('UPDATE nfe_distribuicao SET ultimo_erro_cifrado = ?, ultimo_erro_em = ?, atualizado_em = ? WHERE prestador_id = ?',
        cifrar(String(e.message || 'erro').slice(0, 1000)), agora(), agora(), prestador.id);
      throw e;
    }
    // O NSU é de cada ambiente: trocou de ambiente, a leitura recomeça (o que já foi lido não se repete) e a que estiver em
    // andamento perde a vez. Com um desligamento a caminho da ACBr, a configuração fica por confirmar (a leitura seguinte reenvia).
    await db.run(`UPDATE nfe_distribuicao SET ultimo_nsu = CASE WHEN ambiente = ? THEN ultimo_nsu ELSE 0 END, cursor = CASE WHEN ambiente = ? THEN cursor END,
      sincronizando_ate = CASE WHEN ambiente = ? THEN sincronizando_ate END, fonte = 'acbr', nsu_lacunas = NULL, acbr_confirmada_em = ?, ativa = ?, ambiente = ?, ciencia_automatica = ?, intervalo_horas = ?, configurada_em = ?,
      ultimo_erro_cifrado = NULL, ultimo_erro_em = NULL, atualizado_em = ? WHERE prestador_id = ?`,
    c.ambiente, c.ambiente, c.ambiente, desligando ? null : agora(), c.ativa ? 1 : 0, c.ambiente, c.cienciaAutomatica ? 1 : 0, c.intervaloHoras, agora(), agora(), prestador.id);
    if (voltou) await db.run('UPDATE nfe_distribuicao SET cursor = NULL, sincronizando_ate = NULL WHERE prestador_id = ?', prestador.id);
    if (c.ativa) await desligamentos.cancelar(prestador.id);
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.configurada', entidade: 'prestador', entidadeId: prestador.id, detalhes: { fonte: 'acbr', ...c } });
    return estado(prestador);
  }

  // Configuração que a ACBr não confirmou (backup restaurado, resposta perdida): cadastro, certificado e automação de novo.
  // Devolve se o certificado foi enviado e a recusa dele, se houver (a automação é publicada mesmo assim).
  async function confirmarNaAcbr(prestador, l) {
    const cad = l.cadastro_cifrado ? decifrarJson(l.cadastro_cifrado) : null;
    if (cad) await garantirEmpresaNaAcbr(prestador, cad);
    let enviado = false;
    let recusaCertificado = null;
    try { enviado = await enviarCertificado(prestador, { ...l, certificado_enviado_id: null }); } catch (e) {
      if (!recusaDaAcbr(e)) throw e;
      recusaCertificado = e;
      // A ACBr não tem este certificado: a próxima leitura tenta enviar de novo.
      await db.run('UPDATE nfe_distribuicao SET certificado_enviado_id = NULL WHERE prestador_id = ?', prestador.id);
    }
    await publicarConfiguracao(prestador.id, prestador.documento);
    return { enviado, recusaCertificado };
  }
  // Certificado renovado na empresa: envia o novo à ACBr. Só o certificado ausente ou vencido (conferido aqui, antes de
  // chamar) é ignorado, porque aparece nas pendências; a recusa da ACBr, que também tem status 422, não se perde.
  const enviarCertificado = (prestador, l) => garantirCertificadoNaAcbr(prestador, l).catch((e) => { if (!(e instanceof ErroAcbr) && e.status === 422) return false; throw e; });
  const avisoCertificado = (e) => `A ACBr não aceitou o certificado da empresa: ${e.message.replace(/[\s.]*$/, '.')} Sem ele, as notas novas podem parar de chegar. Envie o certificado de novo em Dados da empresa › Certificado. Se o erro continuar, fale com o suporte.`;

  // ------------------------------------------------------------------ leitura (sincronização) com a ACBr
  const idAcbr = (x) => String(x?.id ?? '').slice(0, 100);
  async function gravarDocumentos(prestadorId, ambiente, docs) {
    let novos = 0;
    // Os que já estão aqui saem numa consulta só (a cada rodada, quase todos já estão).
    const ids = (docs || []).map(idAcbr).filter(Boolean);
    const conhecidos = new Set((ids.length ? await db.all('SELECT acbr_id FROM nfe_documentos WHERE prestador_id = ? AND acbr_id = ANY(?::text[])', prestadorId, ids) : []).map((x) => x.acbr_id));
    // O que veio direto da SEFAZ (a empresa já esteve na outra fonte) tem o mesmo NSU: não entra de novo.
    const nsus = (docs || []).map((d) => numeroOuNulo(d?.nsu)).filter((x) => x !== null);
    const diretos = new Set((nsus.length ? await db.all("SELECT nsu FROM nfe_documentos WHERE prestador_id = ? AND ambiente = ? AND nsu = ANY(?::bigint[]) AND acbr_id LIKE 'sefaz:%'", prestadorId, ambiente, nsus) : []).map((x) => Number(x.nsu)));
    for (const d of docs || []) {
      if (!d?.id || !d.schema || conhecidos.has(idAcbr(d)) || diretos.has(d.nsu)) continue;
      const chave = d.chave_acesso && chaveAceita(chaveLimpa(d.chave_acesso)) ? chaveLimpa(d.chave_acesso) : null;
      const tipo = d.tipo_documento === 'evento' || d.tipo_documento === 'nota' ? d.tipo_documento : (/evento/i.test(d.schema) ? 'evento' : 'nota');
      const dados = {
        emitenteDocumento: documentoLimpo(d.emitente_cpf_cnpj) || null, emitenteNome: corta(d.emitente_nome_razao_social, 200),
        emitenteIe: corta(d.emitente_inscricao_estadual, 20), numeroProtocolo: corta(d.numero_protocolo, 20), digestValue: corta(d.digest_value, 60),
      };
      const r = await db.run(`INSERT INTO nfe_documentos (id, prestador_id, ambiente, acbr_id, nsu, esquema, tipo_documento, resumo, chave_cifrada, chave_indice,
          tipo_evento, numero_sequencial, data_evento, data_autorizacao, tipo_nfe, valor, dados_cifrados, recebido_em, criado_em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (prestador_id, acbr_id) DO NOTHING`,
      novoId(), prestadorId, ambiente, idAcbr(d), numeroOuNulo(d.nsu), String(d.schema).slice(0, 60), tipo,
      (d.resumo ?? /^res/i.test(d.schema)) ? 1 : 0, chave ? cifrar(chave) : null, chave ? indiceCego(chave) : null,
      corta(d.tipo_evento, 10), numeroOuNulo(d.numero_sequencial), isoOuNulo(d.data_evento), isoOuNulo(d.data_recebimento),
      numeroOuNulo(d.tipo_nfe), typeof d.valor_nfe === 'number' && Number.isFinite(d.valor_nfe) ? d.valor_nfe.toFixed(2) : null,
      cifrar(dados), isoOuNulo(d.created_at), agora());
      novos += r.changes || 0;
    }
    return novos;
  }

  // NF-e completa em que a empresa não é a destinatária: a SEFAZ também entrega a nota à transportadora e aos CNPJ do
  // autXML (comum em escritórios de contabilidade). 1 = de terceiros; 0 = da empresa; null = resumo ou evento.
  const deTerceiro = (prestador, doc, campos) => (doc.tipo_documento !== 'nota' || doc.resumo ? null
    : campos.destinatarioDocumento === undefined || documentoLimpo(campos.destinatarioDocumento) === documentoLimpo(prestador.documento) ? 0 : 1);

  // Baixa o XML de um documento (gratuito na primeira vez) e guarda cifrado, completando os campos que faltavam.
  async function baixarEGuardarXml(prestador, doc) {
    await exigirTitular(prestador);
    const xml = await acbr.chamar('GET', `/distribuicao/nfe/documentos/${encodeURIComponent(doc.acbr_id)}/xml`, { resposta: 'texto' });
    if (!xml || !xml.includes('<')) throw new ErroApp(502, 'A ACBr API devolveu um XML vazio para este documento.');
    return guardarXml(prestador, doc, xml);
  }
  // Guarda (cifrado) o XML de um documento já listado e completa os campos que faltavam.
  async function guardarXml(prestador, doc, xml) {
    const c = extrairCamposXml(xml);
    const atuais = decifrarJson(doc.dados_cifrados) || {};
    const dados = {
      emitenteDocumento: atuais.emitenteDocumento || (c.emitenteDocumento ? documentoLimpo(c.emitenteDocumento) : null),
      emitenteNome: atuais.emitenteNome || corta(c.emitenteNome, 200), emitenteIe: atuais.emitenteIe || corta(c.emitenteIe, 20),
      numeroProtocolo: atuais.numeroProtocolo || corta(c.numeroProtocolo, 20), digestValue: atuais.digestValue || corta(c.digestValue, 60),
      numero: atuais.numero || c.numero || null, serie: atuais.serie || c.serie || null,
    };
    const chave = !doc.chave_indice && c.chaveAcesso && chaveAceita(chaveLimpa(c.chaveAcesso)) ? chaveLimpa(c.chaveAcesso) : null;
    await db.run(`UPDATE nfe_documentos SET xml_cifrado = ?, xml_sha256 = ?, xml_baixado_em = ?, dados_cifrados = ?,
        chave_cifrada = COALESCE(chave_cifrada, ?), chave_indice = COALESCE(chave_indice, ?),
        data_emissao = COALESCE(data_emissao, ?), data_autorizacao = COALESCE(data_autorizacao, ?), tipo_nfe = COALESCE(tipo_nfe, ?), valor = COALESCE(valor, ?),
        tipo_evento = COALESCE(tipo_evento, ?), numero_sequencial = COALESCE(numero_sequencial, ?), data_evento = COALESCE(data_evento, ?),
        terceiro = ?, xml_tentativas = 0, xml_proxima_em = NULL
      WHERE id = ?`,
    cifrar(xml), createHash('sha256').update(xml).digest('hex'), agora(), cifrar(dados), chave ? cifrar(chave) : null, chave ? indiceCego(chave) : null,
    c.dataEmissao ?? null, c.dataAutorizacao ?? null, c.tipoNfe ?? null, c.valor ?? null, corta(c.tipoEvento, 10), c.numeroSequencial ?? null, c.dataEvento ?? null, deTerceiro(prestador, doc, c), doc.id);
    return xml;
  }

  // XMLs que faltam (os completos primeiro), alguns de cada vez. O documento que falha espera cada vez mais para ser
  // tentado de novo e não trava os outros; falha geral da ACBr encerra a leitura.
  async function baixarXmls(prestador, limite, prazo, r) {
    const semXml = await db.all(`SELECT * FROM nfe_documentos WHERE prestador_id = ? AND xml_cifrado IS NULL AND acbr_id NOT LIKE 'sefaz:%' AND (xml_proxima_em IS NULL OR xml_proxima_em <= ?)
      ORDER BY resumo ASC, COALESCE(recebido_em, criado_em) DESC LIMIT ?`, prestador.id, agora(), limite);
    for (let i = 0; i < semXml.length; i += XMLS_POR_VEZ) {
      if (Date.now() > prazo) { r.situacao = 'parcial'; return; }
      const grupo = semXml.slice(i, i + XMLS_POR_VEZ);
      const erros = (await Promise.all(grupo.map((d) => baixarEGuardarXml(prestador, d).then(() => null, (e) => ({ d, e }))))).filter(Boolean);
      r.xmlsBaixados += grupo.length - erros.length;
      const geral = erros.find(({ e }) => falhaGeralAcbr(e));
      if (geral) throw geral.e;
      for (const { d } of erros) await db.run('UPDATE nfe_documentos SET xml_tentativas = xml_tentativas + 1, xml_proxima_em = ? WHERE id = ?', proximaTentativa(d.xml_tentativas + 1), d.id);
      r.xmlsComFalha += erros.length;
      if (erros.length === grupo.length && erros.every(({ e }) => e.motivo === 'comunicacao')) throw erros[0].e;
    }
  }

  // Notas completas guardadas antes de o app conferir o destinatário: confere pelo XML guardado, uma única vez.
  async function conferirDestinatarios(prestador) {
    const docs = await db.all(`SELECT id, tipo_documento, resumo, xml_cifrado FROM nfe_documentos WHERE prestador_id = ? AND tipo_documento = 'nota' AND resumo = 0
      AND terceiro IS NULL AND xml_cifrado IS NOT NULL LIMIT 200`, prestador.id);
    const porValor = { 0: [], 1: [] };
    for (const d of docs) porValor[deTerceiro(prestador, d, extrairCamposXml(decifrar(d.xml_cifrado)))].push(d.id);
    for (const [v, ids] of Object.entries(porValor)) if (ids.length) await db.run('UPDATE nfe_documentos SET terceiro = ? WHERE id = ANY(?::text[])', Number(v), ids);
  }

  const SITUACOES_FINAIS = ['registrado', 'rejeitado'];
  // A ACBr tem duas manifestações que aqui não podem valer ao mesmo tempo (a mesma repetida, ou outra conclusiva ainda em
  // andamento): fica a que já estava, e esta guarda o identificador para ser atualizada quando puder. Não derruba a leitura.
  async function repetida(e, id, m) {
    if (!violacaoUnica(e)) throw e;
    await db.run("UPDATE nfe_manifestacoes SET acbr_id = ?, situacao = 'erro', motivo_status = 'Repetida: já há outra desta nota registrada ou em andamento.', atualizado_em = ? WHERE id = ?", String(m.id), agora(), id);
    return 'sem_mudanca';
  }
  // Grava uma manifestação vinda da ACBr, associando-a à local quando existir.
  async function gravarManifestacaoAcbr(prestadorId, ambiente, m) {
    if (!m?.id || !m.chave_acesso || !m.tipo_evento) return 'ignorada';
    const chave = chaveLimpa(m.chave_acesso);
    if (!chaveAceita(chave)) return 'ignorada';
    const indice = indiceCego(chave);
    const situacao = ['pendente', 'registrado', 'rejeitado', 'erro'].includes(m.status) ? m.status : 'pendente';
    const valores = [numeroOuNulo(m.codigo_status), corta(m.motivo_status, 1000), corta(m.numero_protocolo, 20), isoOuNulo(m.data_registro)];
    const existente = await db.get('SELECT id, situacao FROM nfe_manifestacoes WHERE acbr_id = ? AND prestador_id = ?', String(m.id), prestadorId);
    if (existente) {
      if (existente.situacao === situacao && SITUACOES_FINAIS.includes(situacao)) return 'sem_mudanca';
      try {
        await db.run(`UPDATE nfe_manifestacoes SET situacao = ?, codigo_status = COALESCE(?, codigo_status), motivo_status = COALESCE(?, motivo_status),
          numero_protocolo = COALESCE(?, numero_protocolo), data_registro = COALESCE(?, data_registro), atualizado_em = ? WHERE id = ?`,
        situacao, ...valores, agora(), existente.id);
      } catch (e) { return await repetida(e, existente.id, m); }
      return existente.situacao === situacao ? 'sem_mudanca' : 'atualizada';
    }
    // Envio local cujo resultado ficou incerto (sem o identificador da ACBr): associa.
    const semId = await db.get(`SELECT id FROM nfe_manifestacoes WHERE prestador_id = ? AND chave_indice = ? AND tipo_evento = ? AND acbr_id IS NULL
      AND situacao IN ('enviando', 'pendente', 'erro') ORDER BY criado_em DESC LIMIT 1`, prestadorId, indice, String(m.tipo_evento));
    if (semId) {
      try {
        await db.run(`UPDATE nfe_manifestacoes SET acbr_id = ?, situacao = ?, codigo_status = ?, motivo_status = ?, numero_protocolo = ?, data_registro = ?,
          atualizado_em = ? WHERE id = ?`, String(m.id), situacao, ...valores, agora(), semId.id);
      } catch (e) { return await repetida(e, semId.id, m); }
      return 'atualizada';
    }
    // Feita fora do app ou automaticamente pela ACBr (ciência automática).
    try {
      await db.run(`INSERT INTO nfe_manifestacoes (id, prestador_id, ambiente, chave_cifrada, chave_indice, tipo_evento, justificativa_cifrada, situacao, acbr_id,
          codigo_status, motivo_status, numero_protocolo, data_registro, automatica, criado_em, atualizado_em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      novoId(), prestadorId, ambiente, cifrar(chave), indice, String(m.tipo_evento).slice(0, 6), m.justificativa ? cifrar(m.justificativa) : null, situacao,
      String(m.id), ...valores, isoOuNulo(m.created_at) || agora(), agora());
      return 'nova';
    } catch (e) {
      if (violacaoUnica(e)) return 'sem_mudanca'; // já existe uma igual registrada ou em andamento: mantém a local
      throw e;
    }
  }

  // Envio sem resposta e sem o identificador da ACBr (a função foi encerrada no meio): não fica "em andamento" para
  // sempre. Vira resultado incerto, que o app confere com a ACBr antes de qualquer novo envio.
  const corteInterrompidos = () => new Date(Date.now() - ENVIO_INTERROMPIDO_MS).toISOString();
  const soltarInterrompidos = (prestadorId) => db.run(`UPDATE nfe_manifestacoes SET situacao = 'erro', atualizado_em = ?,
      motivo_status = 'Envio interrompido (sem resposta): será conferido antes de um novo envio.'
    WHERE prestador_id = ? AND acbr_id IS NULL AND situacao IN ('enviando', 'pendente') AND atualizado_em < ?`, agora(), prestadorId, corteInterrompidos());

  // Traz da ACBr as manifestações (inclusive as automáticas) e atualiza as que estavam pendentes.
  // `desde`: conferência de um envio incerto feito nessa data. Lê até passar dela (ou até o fim da lista) e falha se não conseguir.
  async function reconciliarManifestacoes(prestador, l, prazo, { desde = null } = {}) {
    let atualizadas = 0;
    let completa = false;
    const ambiente = ambienteAcbr(l.ambiente);
    for (let pagina = 0; !completa && (desde || pagina < 5) && Date.now() < prazo; pagina++) {
      const lista = await acbr.chamar('GET', '/distribuicao/nfe/manifestacoes', {
        query: { cpf_cnpj: prestador.documento, ambiente, $top: POR_PAGINA_ACBR, $skip: pagina * POR_PAGINA_ACBR },
      });
      const dados = lista?.data ?? [];
      // As já concluídas aqui saem numa consulta só.
      const ids = dados.map(idAcbr).filter(Boolean);
      const concluidas = new Set((ids.length ? await db.all("SELECT acbr_id, situacao FROM nfe_manifestacoes WHERE prestador_id = ? AND acbr_id = ANY(?::text[]) AND situacao IN ('registrado', 'rejeitado')",
        prestador.id, ids) : []).map((x) => `${x.acbr_id}:${x.situacao}`));
      let conhecidas = 0;
      for (const m of dados) {
        if (concluidas.has(`${m?.id}:${m?.status}`)) { conhecidas++; continue; }
        const r = await gravarManifestacaoAcbr(prestador.id, l.ambiente, m);
        if (r === 'atualizada' || r === 'nova') atualizadas++;
        if (r === 'sem_mudanca') conhecidas++;
      }
      const [primeira, ultima] = [dados[0], dados.at(-1)].map((m) => Date.parse(m?.created_at));
      completa = dados.length < POR_PAGINA_ACBR || (desde ? primeira >= ultima && ultima < Date.parse(desde) : conhecidas === dados.length);
    }
    if (desde) {
      if (!completa) throw new ErroAcbr('comunicacao', 'Não deu tempo de conferir todas as manifestações na ACBr.');
      return atualizadas;
    }
    // Pendentes com identificador: uma a uma, as conferidas há mais tempo primeiro. A falha de uma não derruba a leitura.
    const pendentes = await db.all(`SELECT id, acbr_id, chave_cifrada, tipo_evento FROM nfe_manifestacoes WHERE prestador_id = ? AND situacao = 'pendente' AND acbr_id IS NOT NULL
      ORDER BY atualizado_em LIMIT 20`, prestador.id);
    for (const p of pendentes) {
      if (Date.now() > prazo) break;
      let m;
      try { m = await acbr.chamar('GET', `/distribuicao/nfe/manifestacoes/${encodeURIComponent(p.acbr_id)}`); } catch (e) {
        if (falhaGeralAcbr(e) || e.motivo === 'comunicacao') break;
        if (e.motivo === 'nao_encontrado') await db.run("UPDATE nfe_manifestacoes SET situacao = 'erro', motivo_status = 'A ACBr não tem mais este envio.', atualizado_em = ? WHERE id = ?", agora(), p.id);
        continue;
      }
      if ((await gravarManifestacaoAcbr(prestador.id, l.ambiente, { chave_acesso: decifrar(p.chave_cifrada), tipo_evento: p.tipo_evento, ...m, id: p.acbr_id })) === 'atualizada') atualizadas++;
    }
    return atualizadas;
  }

  // Lê da ACBr os documentos novos (por NSU, com retomada), baixa os XMLs que faltam e atualiza as manifestações.
  // Nunca pede nova consulta à SEFAZ: só lê o que a ACBr já distribuiu (não consome créditos).
  // Trouxe nota ou XML: a cópia para o OneDrive começa sozinha.
  async function sincronizar(prestador, opcoes) {
    const r = await lerNotas(prestador, opcoes);
    if (r.documentosNovos || r.xmlsBaixados) aoMudarNota(prestador.id);
    return r;
  }
  async function lerNotas(prestador, { forcar = false, prazoMs = 40_000, limiteXml = 30 } = {}) {
    const base = { situacao: 'concluida', documentosNovos: 0, xmlsBaixados: 0, xmlsComFalha: 0, manifestacoesAtualizadas: 0, certificadoAtualizado: false };
    const atual = await linha(prestador.id);
    if (!pronta(atual)) throw invalido('Ative a busca de NF-e recebidas desta empresa antes de atualizar.');
    if (atual.fonte === 'sefaz' && !atual.ativa) throw invalido('A busca de NF-e desta empresa está desligada. Ligue-a em "Configuração da busca".');
    await exigirTitular(prestador);
    if (!forcar && atual.ultima_sincronizacao_em && Date.now() - emMs(atual.ultima_sincronizacao_em) < INTERVALO_MINIMO_LEITURA_MS) return { ...base, situacao: 'ignorada' };
    if (!forcar && atual.fonte === 'sefaz' && !direto.vencida(atual)) return { ...base, situacao: 'ignorada' };
    // Trava: só uma leitura por empresa ao mesmo tempo (vale para todas as instâncias).
    const ate = new Date(Date.now() + 3 * 60_000).toISOString();
    const trava = await db.run('UPDATE nfe_distribuicao SET sincronizando_ate = ?, ultima_tentativa_em = ? WHERE prestador_id = ? AND (sincronizando_ate IS NULL OR sincronizando_ate < ?)',
      ate, agora(), prestador.id, agora());
    if (!trava.changes) return { ...base, situacao: 'em_andamento' };
    const l = await linha(prestador.id);
    const prazo = Date.now() + prazoMs;
    const ambiente = ambienteAcbr(l.ambiente);
    const r = { ...base };
    let aviso = null;
    // Só grava quem ainda tem a trava: um backup restaurado (ou a troca de ambiente) no meio da leitura recomeça do ponto
    // dele, e o NSU daqui pularia as notas que saíram junto.
    const gravar = async (campos, ...valores) => (await db.run(`UPDATE nfe_distribuicao SET ${campos} WHERE prestador_id = ? AND sincronizando_ate = ?`, ...valores, prestador.id, ate)).changes === 1;
    try {
      if (l.fonte === 'sefaz') {
        const lida = await direto.ler(prestador, l, { prazo, r, gravar, manual: forcar });
        if (lida.interrompida) return { ...r, situacao: 'interrompida' };
        // Documentos que a ACBr listou antes da troca e ainda estão sem o XML.
        if (acbrConfigurada() && Date.now() < prazo) await baixarXmls(prestador, limiteXml, prazo, r).catch(() => {});
        if (Date.now() < prazo) await conferirDestinatarios(prestador);
        await soltarInterrompidos(prestador.id);
        // Sem consulta nova (ainda na espera), o aviso anterior continua valendo.
        if (lida.consultou || lida.aviso) await gravar('ultimo_erro_cifrado = ?, ultimo_erro_em = ?', lida.aviso ? cifrar(lida.aviso) : null, lida.aviso ? agora() : null);
        await gravar('sincronizando_ate = NULL, atualizado_em = ?', agora());
        return r;
      }
      // Recusa do certificado ou da configuração não impede a leitura do que já chegou: aparece como aviso e é tentada
      // de novo na próxima.
      if (l.ativa && l.acbr_confirmada_em) {
        try { r.certificadoAtualizado = await enviarCertificado(prestador, l); } catch (e) {
          if (!recusaDaAcbr(e)) throw e;
          aviso = avisoCertificado(e);
        }
      } else if (l.ativa) {
        try {
          const c = await confirmarNaAcbr(prestador, l);
          r.certificadoAtualizado = c.enviado;
          if (c.recusaCertificado) aviso = avisoCertificado(c.recusaCertificado);
        } catch (e) {
          if (!recusaDaAcbr(e)) throw e;
          aviso = `A ACBr não aceitou a configuração da busca automática: ${e.message}`;
        }
      }
      // Certificado vencido, ausente ou de outro CNPJ: a ACBr não consulta a SEFAZ, e a leitura não pode parecer normal.
      if (l.ativa) aviso = (await pendencias(prestador, 'acbr')).lista.find((p) => p.id.startsWith('certificado'))?.texto ?? aviso;

      // 1) Documentos novos a partir do último NSU (com retomada se a leitura for longa).
      const cursor = l.cursor ? JSON.parse(l.cursor) : { nsu: Number(l.ultimo_nsu), pular: 0, maiorNsu: Number(l.ultimo_nsu) };
      let completo = false;
      while (Date.now() < prazo) {
        const lista = await acbr.chamar('GET', '/distribuicao/nfe/documentos', {
          query: { cpf_cnpj: prestador.documento, ambiente, dist_nsu: cursor.nsu > 0 ? cursor.nsu : undefined, $top: POR_PAGINA_ACBR, $skip: cursor.pular },
        });
        const dados = lista?.data ?? [];
        r.documentosNovos += await gravarDocumentos(prestador.id, l.ambiente, dados);
        cursor.pular += dados.length;
        for (const d of dados) if (typeof d.nsu === 'number' && d.nsu > cursor.maiorNsu) cursor.maiorNsu = d.nsu;
        if (dados.length < POR_PAGINA_ACBR) { completo = true; break; }
      }
      if (!completo) r.situacao = 'parcial';
      if (!(completo ? await gravar('ultimo_nsu = ?, cursor = NULL', cursor.maiorNsu) : await gravar('cursor = ?', JSON.stringify(cursor)))) return { ...r, situacao: 'interrompida' };

      // 2) Os mais recentes sem filtro de NSU (consultas por chave podem trazer NSU antigo ou nulo).
      if (Date.now() < prazo) {
        const recentes = await acbr.chamar('GET', '/distribuicao/nfe/documentos', { query: { cpf_cnpj: prestador.documento, ambiente, $top: 50 } });
        r.documentosNovos += await gravarDocumentos(prestador.id, l.ambiente, recentes?.data ?? []);
      }

      // 3) XMLs ainda não guardados e, nas notas completas, se a empresa é mesmo a destinatária.
      await baixarXmls(prestador, limiteXml, prazo, r);
      if (Date.now() < prazo) await conferirDestinatarios(prestador);

      // 4) Manifestações (inclusive as feitas automaticamente pela ACBr ou fora do app).
      if (Date.now() < prazo) r.manifestacoesAtualizadas = await reconciliarManifestacoes(prestador, l, prazo);
      await soltarInterrompidos(prestador.id);

      await gravar('ultima_sincronizacao_em = ?, ultimo_erro_cifrado = ?, ultimo_erro_em = ?, sincronizando_ate = NULL, atualizado_em = ?',
        agora(), aviso ? cifrar(aviso.slice(0, 1000)) : null, aviso ? agora() : null, agora());
      return r;
    } catch (e) {
      await gravar('ultimo_erro_cifrado = ?, ultimo_erro_em = ?, sincronizando_ate = NULL, atualizado_em = ?', cifrar(String(e.message || 'erro').slice(0, 1000)), agora(), agora());
      throw e;
    }
  }

  // Rodada automática: todas as empresas ativas de todas as contas, até o prazo; as que faltarem ficam para a próxima
  // rodada. Começa por quem espera há mais tempo desde a última tentativa: a que sempre falha não passa na frente.
  // As da ACBr vão uma a uma (a conta é uma só); as da busca direta, algumas por vez (cada CNPJ tem a própria fila na SEFAZ).
  async function sincronizarTodas({ ateMs = Date.now() + 120_000 } = {}) {
    const comAcbr = acbrConfigurada();
    const desligadas = comAcbr ? await desligamentos.processar({ ateMs: Date.now() + (ateMs - Date.now()) * 0.2 }) : { desligadas: 0, falhas: 0 };
    const todas = await db.all(`SELECT prestador_id, fonte FROM nfe_distribuicao WHERE (fonte = 'acbr' AND empresa_cadastrada_em IS NOT NULL AND (ativa = 1 OR cursor IS NOT NULL))
      OR (fonte = 'sefaz' AND configurada_em IS NOT NULL AND ativa = 1) ORDER BY COALESCE(ultima_tentativa_em, ultima_sincronizacao_em) ASC NULLS FIRST`);
    const ids = todas.filter((x) => (x.fonte === 'sefaz' ? sefaz.ligada : comAcbr));
    if (!ids.length && !comAcbr && !sefaz.ligada) return { empresas: 0, concluidas: 0, falhas: 0, restantes: 0, configurada: false };
    await direto.limparControle();
    const res = { empresas: ids.length, concluidas: 0, falhas: 0, restantes: 0, ...(desligadas.desligadas || desligadas.falhas ? { desligamentos: desligadas } : {}) };
    const atender = async (fila) => {
      for (let x = fila.shift(); x; x = fila.shift()) {
        const resta = ateMs - Date.now();
        if (resta < 8_000) { res.restantes++; continue; }
        try {
          const p = await repo.prestador(x.prestador_id);
          if (!p) continue;
          await sincronizar(p, { prazoMs: Math.min(resta - 5_000, 30_000), limiteXml: 100 });
          res.concluidas++;
        } catch { res.falhas++; }
      }
    };
    const diretas = ids.filter((x) => x.fonte === 'sefaz');
    await Promise.all([atender(ids.filter((x) => x.fonte !== 'sefaz')), ...Array.from({ length: DIRETAS_POR_VEZ }, () => atender(diretas))]);
    return res;
  }

  // ------------------------------------------------------------------ busca imediata na SEFAZ (consome créditos)
  async function aguardarDistribuicao(d, prazoMs) {
    let atual = d;
    const fim = Date.now() + prazoMs;
    while (atual?.status === 'processando' && Date.now() < fim) {
      await new Promise((r) => setTimeout(r, 1500));
      atual = await acbr.chamar('GET', `/distribuicao/nfe/${encodeURIComponent(d.id)}`);
    }
    return atual;
  }

  // Pede à ACBr uma consulta à SEFAZ agora (último NSU ou uma chave). Respeita o intervalo mínimo de 1 hora: nunca usa
  // "ignorar_tempo_espera" (risco de bloqueio por consumo indevido, rejeição 656).
  async function buscarNaSefaz(usuarioId, prestador, { chave = null, documentoId = null } = {}) {
    const l = await linha(prestador.id);
    if (!pronta(l)) throw invalido('Ative a busca de NF-e recebidas desta empresa antes de buscar notas.');
    await exigirTitular(prestador);
    const ambiente = ambienteAcbr(l.ambiente);
    const uf = municipio(prestador.municipioIbge)?.uf;
    let alvo = chave ? chaveLimpa(chave) : null;
    if (!alvo && documentoId) {
      const d = await db.get('SELECT chave_cifrada, ambiente FROM nfe_documentos WHERE id = ? AND prestador_id = ?', documentoId, prestador.id);
      if (!d?.chave_cifrada) throw naoEncontrado('Nota');
      exigirMesmoAmbiente(d.ambiente, l.ambiente);
      alvo = decifrar(d.chave_cifrada);
    }
    if (alvo && !chaveValida(alvo)) throw invalido('Chave de acesso inválida.');
    if (l.fonte === 'sefaz') {
      if (!alvo) {
        const lida = await sincronizar(prestador, { forcar: true });
        return { status: 'concluido', codigoStatus: null, motivo: null, documentos: lida.documentosNovos, sincronizacao: lida };
      }
      const x = await direto.porChave(prestador, l, alvo);
      if (x.recebidos) aoMudarNota(prestador.id);
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.busca_sefaz', entidade: 'prestador', entidadeId: prestador.id, detalhes: { tipo: 'cons-chave', codigoStatus: x.cStat } });
      return { status: x.cStat === 138 ? 'concluido' : 'erro', codigoStatus: x.cStat, motivo: x.motivo, documentos: x.recebidos, sincronizacao: null };
    }
    let corpo;
    if (alvo) {
      corpo = { cpf_cnpj: prestador.documento, ambiente, uf_autor: uf, tipo_consulta: 'cons-chave', cons_chave: alvo, ignorar_tempo_espera: false };
    } else {
      // Continua de onde a ACBr parou (último NSU das distribuições anteriores).
      const anteriores = await acbr.chamar('GET', '/distribuicao/nfe', { query: { cpf_cnpj: prestador.documento, ambiente, $top: 10 } });
      const ultimo = Math.max(0, ...(anteriores?.data ?? []).filter((d) => d.status === 'concluido').map((d) => d.ultimo_nsu ?? 0));
      corpo = { cpf_cnpj: prestador.documento, ambiente, uf_autor: uf, tipo_consulta: 'dist-nsu', dist_nsu: ultimo, ignorar_tempo_espera: false };
    }
    const pedido = await aguardarDistribuicao(await acbr.chamar('POST', '/distribuicao/nfe', { corpo }), 20_000);
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.busca_sefaz', entidade: 'prestador', entidadeId: prestador.id,
      detalhes: { tipo: corpo.tipo_consulta, status: pedido?.status, codigoStatus: pedido?.codigo_status ?? null } });
    const docs = pedido?.documentos ?? [];
    await gravarDocumentos(prestador.id, l.ambiente, docs);
    let sincronizacao = null;
    if (pedido?.status === 'concluido') sincronizacao = await sincronizar(prestador, { forcar: true, prazoMs: 20_000 }).catch(() => null);
    return { status: pedido?.status ?? 'erro', codigoStatus: pedido?.codigo_status ?? null, motivo: pedido?.motivo_status ?? null, documentos: docs.length, sincronizacao };
  }

  // ------------------------------------------------------------------ notas (uma por chave) com a situação calculada
  async function notasClassificadas(prestadorId, ambiente) {
    const linhas = await db.all(`
      WITH notas AS (
        SELECT DISTINCT ON (d.chave_indice) d.*
        FROM nfe_documentos d
        WHERE d.prestador_id = ? AND d.ambiente = ? AND d.tipo_documento = 'nota' AND d.chave_indice IS NOT NULL
        ORDER BY d.chave_indice, d.resumo ASC, d.nsu DESC NULLS LAST
      )
      SELECT n.id, n.chave_cifrada, n.chave_indice, n.data_emissao, n.data_autorizacao, n.recebido_em, n.criado_em, n.tipo_nfe, n.valor, n.dados_cifrados, n.terceiro,
        COALESCE((SELECT array_agg(ev.tipo_evento || '|' || COALESCE(ev.data_evento, ev.data_autorizacao, '')) FROM nfe_documentos ev WHERE ev.prestador_id = n.prestador_id
          AND ev.chave_indice = n.chave_indice AND ev.tipo_documento = 'evento' AND ev.tipo_evento IS NOT NULL), '{}') AS eventos,
        COALESCE((SELECT array_agg(m.tipo_evento || '|' || COALESCE(m.data_registro, '')) FROM nfe_manifestacoes m WHERE m.prestador_id = n.prestador_id AND m.chave_indice = n.chave_indice
          AND m.situacao = 'registrado'), '{}') AS registradas,
        COALESCE((SELECT array_agg(DISTINCT m.tipo_evento) FROM nfe_manifestacoes m WHERE m.prestador_id = n.prestador_id AND m.chave_indice = n.chave_indice
          AND m.situacao IN ('enviando', 'pendente') AND (m.acbr_id IS NOT NULL OR m.atualizado_em >= ?)), '{}') AS em_andamento,
        EXISTS (SELECT 1 FROM nfe_documentos c WHERE c.prestador_id = n.prestador_id AND c.chave_indice = n.chave_indice AND c.tipo_documento = 'nota' AND c.resumo = 0) AS completa
      FROM notas n`, prestadorId, ambiente, corteInterrompidos());
    const hoje = new Date();
    return linhas.map((l) => {
      const comData = Array.isArray(l.eventos) ? l.eventos : [];
      const eventos = [...new Set(comData.map((c) => String(c).split('|')[0]))];
      const registradas = ordenarManifestacoes([...(Array.isArray(l.registradas) ? l.registradas : []), ...comData.filter((c) => String(c).startsWith('2102'))]);
      const emAndamento = Array.isArray(l.em_andamento) ? l.em_andamento : [];
      const situacao = l.terceiro ? 'terceiro' : situacaoNota(eventos, registradas);
      const pendente = SITUACOES_PENDENTES.includes(situacao);
      const autorizacao = l.data_autorizacao || l.data_emissao;
      const dias = pendente ? diasRestantesPrazo(autorizacao, hoje) : null;
      return {
        id: l.id, chaveIndice: l.chave_indice, chaveCifrada: l.chave_cifrada, dadosCifrados: l.dados_cifrados,
        dataEmissao: l.data_emissao, dataAutorizacao: l.data_autorizacao, recebidoEm: l.recebido_em || l.criado_em,
        tipoNfe: l.tipo_nfe, valor: l.valor, completa: !!l.completa,
        situacao, terceiro: !!l.terceiro, cancelada: situacaoNota(eventos, registradas) === 'cancelada', eventos, registradas, emAndamento,
        diasRestantes: dias, faixaPrazo: faixaPrazo(dias),
        possiveis: manifestacoesPossiveis(situacao, emAndamento),
        cienciaNoPrazo: (diasRestantesCiencia(autorizacao, hoje) ?? 0) >= 0,
      };
    });
  }

  const publica = (n) => {
    const d = decifrarJson(n.dadosCifrados) || {};
    const limite = dataLimite(n.dataAutorizacao || n.dataEmissao, PRAZO_MANIFESTACAO_DIAS);
    const chave = n.chaveCifrada ? decifrar(n.chaveCifrada) : null;
    // Série e número também estão na própria chave (posições 23-25 e 26-34): aparecem antes do XML completo chegar.
    // O CNPJ do emitente também: vale o da chave quando tem letras (as primeiras versões do app guardavam só os números).
    const cnpjComLetras = /[A-Z]/.test(chave?.slice(6, 20) || '') ? chave.slice(6, 20) : null;
    const daChave = chave && chave.length === 44 ? { serie: String(Number(chave.slice(22, 25))), numero: String(Number(chave.slice(25, 34))) } : {};
    return {
      id: n.id, chaveAcesso: chave,
      emitente: { documento: cnpjComLetras || d.emitenteDocumento || null, nome: d.emitenteNome || null, ie: d.emitenteIe || null },
      numero: d.numero || daChave.numero || null, serie: d.serie || daChave.serie || null,
      dataEmissao: n.dataEmissao, dataAutorizacao: n.dataAutorizacao, valor: n.valor, tipoNfe: n.tipoNfe, completa: n.completa,
      situacao: n.situacao, terceiro: n.terceiro, cancelada: n.cancelada, emAndamento: n.emAndamento.length > 0,
      diasRestantes: n.diasRestantes, faixaPrazo: n.faixaPrazo, limiteConclusiva: SITUACOES_PENDENTES.includes(n.situacao) && limite ? limite.toISOString() : null,
      possiveis: n.possiveis, cienciaNoPrazo: n.cienciaNoPrazo,
    };
  };

  const FILTROS = {
    pendentes: (n) => SITUACOES_PENDENTES.includes(n.situacao),
    sem_manifestacao: (n) => n.situacao === 'sem_manifestacao',
    ciencia: (n) => n.situacao === 'ciencia',
    concluidas: (n) => ['confirmada', 'desconhecida', 'nao_realizada'].includes(n.situacao),
    canceladas: (n) => n.situacao === 'cancelada',
    vencidas: (n) => SITUACOES_PENDENTES.includes(n.situacao) && n.diasRestantes !== null && n.diasRestantes < 0,
    todas: () => true,
  };
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  async function listar(prestador, { situacao = 'todas', vence = null, busca = '', pagina = 1, porPagina = 50 } = {}) {
    const l = await linha(prestador.id);
    const ambiente = l?.ambiente || 'producao';
    const todas = await notasClassificadas(prestador.id, ambiente);
    const totais = Object.fromEntries(Object.keys(FILTROS).map((k) => [k, todas.filter(FILTROS[k]).length]));
    // Contado sobre todas as notas: o alerta da tela não pode depender do que coube na página.
    totais.urgentes = todas.filter((x) => FILTROS.pendentes(x) && x.diasRestantes !== null && x.diasRestantes >= 0 && x.diasRestantes <= FAIXA_URGENTE_DIAS).length;
    let lista = todas.filter(FILTROS[situacao] || FILTROS.todas);
    const n = Number(vence);
    if (vence !== null && vence !== '' && Number.isInteger(n) && n >= 0) lista = lista.filter((x) => x.diasRestantes !== null && x.diasRestantes >= 0 && x.diasRestantes <= n);
    let publicas = lista.map(publica);
    const termo = semAcento(busca).trim();
    if (termo) {
      const codigos = [termo.replace(/\D/g, ''), termo.replace(/[^0-9a-z]/g, '')].filter((c) => c.length >= 3);
      publicas = publicas.filter((x) => semAcento(x.emitente.nome).includes(termo)
        || [x.emitente.documento, x.chaveAcesso, x.numero].some((v) => codigos.some((c) => String(v || '').toLowerCase().includes(c))));
    }
    // Nas pendentes e no filtro de prazo, a mais urgente primeiro (as já vencidas depois das que ainda dá tempo); nas
    // demais, a mais recente primeiro. O id desempata, para a paginação não repetir nem pular notas.
    const urgencia = (x) => (x.diasRestantes === null ? 2e9 : x.diasRestantes < 0 ? 1e9 - x.diasRestantes : x.diasRestantes);
    const porPrazo = (vence !== null && vence !== '') || ['pendentes', 'sem_manifestacao', 'ciencia'].includes(situacao);
    const recente = (a, b) => String(b.dataAutorizacao || b.dataEmissao || '').localeCompare(String(a.dataAutorizacao || a.dataEmissao || ''));
    publicas.sort((a, b) => (situacao === 'vencidas' ? a.diasRestantes - b.diasRestantes : porPrazo ? urgencia(a) - urgencia(b) : 0)
      || recente(a, b) || a.id.localeCompare(b.id));
    const tam = Math.min(Math.max(Number(porPagina) || 50, 1), 500);
    const pag = Math.max(Number(pagina) || 1, 1);
    return { notas: publicas.slice((pag - 1) * tam, pag * tam), total: publicas.length, totais, pagina: pag, porPagina: tam, ambiente };
  }

  async function notaPorDocumento(prestador, documentoId) {
    const doc = await db.get('SELECT chave_indice, ambiente FROM nfe_documentos WHERE id = ? AND prestador_id = ?', documentoId, prestador.id);
    if (!doc?.chave_indice) throw naoEncontrado('Nota');
    const nota = (await notasClassificadas(prestador.id, doc.ambiente)).find((x) => x.chaveIndice === doc.chave_indice);
    if (!nota) throw naoEncontrado('Nota');
    return { nota, ambiente: doc.ambiente };
  }

  const manifestacaoPublica = (m) => ({
    id: m.id, tipoEvento: m.tipo_evento, nome: TIPOS_MANIFESTACAO[m.tipo_evento]?.nome || m.tipo_evento,
    justificativa: m.justificativa_cifrada ? decifrar(m.justificativa_cifrada) : null, situacao: m.situacao, codigoStatus: m.codigo_status,
    motivoStatus: m.motivo_status, numeroProtocolo: m.numero_protocolo, dataRegistro: m.data_registro, automatica: !!m.automatica, criadoEm: m.criado_em,
  });

  async function detalhe(prestador, documentoId) {
    const { nota, ambiente } = await notaPorDocumento(prestador, documentoId);
    const docs = await db.all(`SELECT id, nsu, esquema, tipo_documento, resumo, tipo_evento, numero_sequencial, data_evento, data_autorizacao, xml_cifrado IS NOT NULL AS tem_xml,
      dados_cifrados FROM nfe_documentos WHERE prestador_id = ? AND chave_indice = ? AND ambiente = ? ORDER BY tipo_documento DESC, COALESCE(data_evento, data_autorizacao, criado_em) ASC`,
    prestador.id, nota.chaveIndice, ambiente);
    const manif = await db.all('SELECT * FROM nfe_manifestacoes WHERE prestador_id = ? AND chave_indice = ? ORDER BY criado_em DESC', prestador.id, nota.chaveIndice);
    const principal = decifrarJson(nota.dadosCifrados) || {};
    const l = await linha(prestador.id);
    return {
      nota: publica(nota), ambiente,
      buscaAtiva: !!l?.ativa, fonte: l?.fonte ?? 'acbr',
      numeroProtocolo: principal.numeroProtocolo || null,
      limiteCiencia: dataLimite(nota.dataAutorizacao || nota.dataEmissao, PRAZO_CIENCIA_DIAS)?.toISOString() ?? null,
      documentos: docs.map((d) => ({ id: d.id, nsu: d.nsu === null ? null : Number(d.nsu), esquema: d.esquema, tipoDocumento: d.tipo_documento, resumo: !!d.resumo,
        tipoEvento: d.tipo_evento, numeroSequencial: d.numero_sequencial, dataEvento: d.data_evento, dataAutorizacao: d.data_autorizacao, temXml: !!d.tem_xml,
        temPdf: /^procNFe/i.test(d.esquema) })),
      manifestacoes: manif.map(manifestacaoPublica),
    };
  }

  // ------------------------------------------------------------------ manifestação do destinatário (pela ACBr, consome 1 crédito)
  async function manifestar(usuarioId, prestador, documentoId, codigoInformado, justificativaInformada) {
    const codigo = String(codigoInformado || '');
    if (!ehCodigoManifestacao(codigo)) throw invalido('Tipo de manifestação inválido.');
    const tipo = TIPOS_MANIFESTACAO[codigo];
    const justificativa = textoDaSefaz(justificativaInformada) || null;
    if (tipo.justificativa === 'nao' && justificativa) throw invalido(`${tipo.nome} não leva justificativa.`, { justificativa: 'Deixe em branco.' });
    if (tipo.justificativa === 'obrigatoria' && !justificativa) throw invalido(`Informe a justificativa (${JUSTIFICATIVA_MIN} a ${JUSTIFICATIVA_MAX} caracteres).`, { justificativa: 'Obrigatória.' });
    if (justificativa && /[^\x20-\xFF]/.test(justificativa)) {
      throw invalido('A justificativa tem um sinal que a SEFAZ não aceita (como emoji). Use só letras, números e pontuação comum.', { justificativa: 'Tire emojis e símbolos.' });
    }
    if (justificativa && (justificativa.length < JUSTIFICATIVA_MIN || justificativa.length > JUSTIFICATIVA_MAX)) {
      throw invalido(`A justificativa deve ter de ${JUSTIFICATIVA_MIN} a ${JUSTIFICATIVA_MAX} caracteres.`, { justificativa: `De ${JUSTIFICATIVA_MIN} a ${JUSTIFICATIVA_MAX} caracteres.` });
    }
    const l = await linha(prestador.id);
    if (!pronta(l)) throw invalido('Ative a busca de NF-e recebidas desta empresa antes de manifestar.');
    const direta = l.fonte === 'sefaz';
    await exigirTitular(prestador);
    let { nota, ambiente } = await notaPorDocumento(prestador, documentoId);
    // Uma aba antiga pode mostrar nota de produção depois de a empresa ir para testes (ou o contrário).
    exigirMesmoAmbiente(ambiente, l.ambiente);
    const chave = decifrar(nota.chaveCifrada);

    // Envio anterior com resultado incerto: confere com a ACBr antes de enviar de novo (sem conseguir conferir, não envia).
    // Direto na SEFAZ não há onde consultar, e nem precisa: repetir a mesma manifestação não registra outra (ela responde que
    // já existe). Só uma manifestação DIFERENTE espera, para as duas não chegarem trocadas.
    await soltarInterrompidos(prestador.id);
    if (direta) {
      const outra = await db.get("SELECT max(criado_em) AS em FROM nfe_manifestacoes WHERE prestador_id = ? AND chave_indice = ? AND acbr_id IS NULL AND codigo_status IS NULL AND situacao = 'erro' AND tipo_evento <> ?", prestador.id, nota.chaveIndice, codigo);
      const falta = outra?.em ? Date.parse(outra.em) + ENVIO_INTERROMPIDO_MS - Date.now() : 0;
      if (falta > 0) throw new ErroApp(503, `Uma manifestação diferente desta nota ficou sem resposta há pouco e ainda pode ser registrada. Nada foi enviado: tente de novo em ${Math.ceil(falta / 60_000)} min.`);
    }
    const incerta = direta ? null : await db.get("SELECT min(criado_em) AS desde FROM nfe_manifestacoes WHERE prestador_id = ? AND chave_indice = ? AND acbr_id IS NULL AND situacao = 'erro'", prestador.id, nota.chaveIndice);
    if (incerta?.desde) {
      // Uma hora de folga para a diferença entre os relógios.
      try { await reconciliarManifestacoes(prestador, l, Date.now() + 20_000, { desde: new Date(Date.parse(incerta.desde) - 3600_000).toISOString() }); } catch {
        throw new ErroApp(503, 'Um envio anterior desta nota ficou sem resposta e não foi possível conferi-lo agora com a ACBr. Nada foi enviado: tente de novo em alguns minutos.');
      }
      ({ nota } = await notaPorDocumento(prestador, documentoId));
      // A ACBr não tem o envio, mas ele é recente: ainda pode chegar lá. Até passar a espera, nada é enviado por cima.
      const recente = await db.get("SELECT max(criado_em) AS em FROM nfe_manifestacoes WHERE prestador_id = ? AND chave_indice = ? AND acbr_id IS NULL AND situacao = 'erro'", prestador.id, nota.chaveIndice);
      const falta = recente?.em ? Date.parse(recente.em) + ENVIO_INTERROMPIDO_MS - Date.now() : 0;
      if (falta > 0) {
        throw new ErroApp(503, `Um envio anterior desta nota ficou sem resposta há pouco e ainda pode ser registrado. Nada foi enviado: tente de novo em ${Math.ceil(falta / 60_000)} min.`);
      }
    }
    if (!nota.possiveis.includes(codigo)) {
      const motivo = nota.terceiro ? 'a empresa não é a destinatária desta nota (transportadora ou autorizada a baixar o XML).'
        : nota.situacao === 'cancelada' ? 'a nota foi cancelada pelo emitente.'
        : nota.emAndamento.length ? 'já há uma manifestação desta nota sendo processada. Aguarde o resultado.'
          : nota.situacao === 'ciencia' && codigo === '210210' ? 'a Ciência da Operação já foi registrada.' : 'a nota já tem manifestação conclusiva registrada.';
      throw new ErroApp(409, `${tipo.nome} não pode ser registrada: ${motivo}`);
    }

    const id = novoId();
    try {
      await db.run(`INSERT INTO nfe_manifestacoes (id, prestador_id, ambiente, chave_cifrada, chave_indice, tipo_evento, justificativa_cifrada, situacao, criado_por, criado_em, atualizado_em)
        VALUES (?,?,?,?,?,?,?,'enviando',?,?,?)`, id, prestador.id, l.ambiente, cifrar(chave), nota.chaveIndice, codigo, justificativa ? cifrar(justificativa) : null, usuarioId, agora(), agora());
    } catch (e) {
      if (violacaoUnica(e)) throw new ErroApp(409, 'Já há uma manifestação desta nota enviada ou em andamento.');
      throw e;
    }
    // Outra instância pode ter concluído a dela entre a conferência e a gravação acima.
    if (tipo.conclusiva && await db.get("SELECT 1 AS x FROM nfe_manifestacoes WHERE prestador_id = ? AND chave_indice = ? AND tipo_evento = ANY(?::text[]) AND situacao = 'registrado' LIMIT 1",
      prestador.id, nota.chaveIndice, CONCLUSIVAS)) {
      await db.run('DELETE FROM nfe_manifestacoes WHERE id = ?', id);
      throw new ErroApp(409, `${tipo.nome} não pode ser registrada: a nota já tem manifestação conclusiva registrada.`);
    }

    if (direta) {
      let sessao;
      try {
        sessao = await direto.abrirSessao(prestador, l.ambiente);
        await direto.enviarManifestacao(sessao, { id, chave, codigo, justificativa });
      } catch (e) {
        // Certificado que não abriu: nada saiu daqui, e a manifestação não pode ficar "em andamento".
        if (!sessao) await db.run('DELETE FROM nfe_manifestacoes WHERE id = ?', id);
        await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.manifestacao_falhou', entidade: 'nfe_documento', entidadeId: documentoId, detalhes: { tipoEvento: codigo, motivo: e.motivo || null } });
        throw e;
      } finally { sessao?.fechar(); }
      return concluirManifestacao(usuarioId, prestador, documentoId, id, codigo);
    }

    let resposta;
    try {
      resposta = await acbr.chamar('POST', '/distribuicao/nfe/manifestacoes', {
        corpo: { cpf_cnpj: prestador.documento, ambiente: ambienteAcbr(l.ambiente), chave_acesso: chave, tipo_evento: codigo, ...(justificativa ? { justificativa } : {}) },
      });
    } catch (e) {
      // Só a recusa clara da ACBr é "rejeitado"; o resto deixa o resultado em dúvida.
      const incerto = !(e instanceof ErroAcbr) || e.motivo === 'incerto';
      await db.run('UPDATE nfe_manifestacoes SET situacao = ?, motivo_status = ?, atualizado_em = ? WHERE id = ?',
        incerto ? 'erro' : 'rejeitado',
        `${incerto ? 'Resultado incerto (sem resposta da ACBr): será conferido antes de um novo envio. ' : ''}${String(e.message || 'erro')}`.slice(0, 800), agora(), id);
      await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.manifestacao_falhou', entidade: 'nfe_documento', entidadeId: documentoId,
        detalhes: { tipoEvento: codigo, motivo: e.motivo || null } });
      throw e;
    }
    if (resposta?.id) {
      // A ACBr aceitou o envio: guarda o identificador já. Daqui em diante, falha ao consultar o resultado nunca vira
      // recusa: fica "pendente" e a leitura seguinte confere.
      await db.run("UPDATE nfe_manifestacoes SET acbr_id = ?, situacao = 'pendente', atualizado_em = ? WHERE id = ?", String(resposta.id), agora(), id);
      // A ACBr responde 'pendente' e conclui em instantes: espera um pouco pelo resultado.
      const fim = Date.now() + 15_000;
      while ((resposta.status ?? 'pendente') === 'pendente' && Date.now() < fim) {
        await new Promise((r) => setTimeout(r, 1500));
        try { resposta = { ...(await acbr.chamar('GET', `/distribuicao/nfe/manifestacoes/${encodeURIComponent(resposta.id)}`)), id: resposta.id }; } catch { break; }
      }
      await gravarManifestacaoAcbr(prestador.id, l.ambiente, { ...resposta, chave_acesso: chave, tipo_evento: codigo });
    } else {
      await db.run('UPDATE nfe_manifestacoes SET situacao = ?, motivo_status = ?, atualizado_em = ? WHERE id = ?', resposta?.status || 'pendente', corta(resposta?.motivo_status, 1000), agora(), id);
    }
    return concluirManifestacao(usuarioId, prestador, documentoId, id, codigo);
  }
  async function concluirManifestacao(usuarioId, prestador, documentoId, id, codigo) {
    const final = await db.get('SELECT * FROM nfe_manifestacoes WHERE id = ?', id);
    await auditar(db, { usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.manifestacao', entidade: 'nfe_documento', entidadeId: documentoId,
      detalhes: { tipoEvento: codigo, situacao: final.situacao, codigoStatus: final.codigo_status } });
    return manifestacaoPublica(final);
  }

  // ------------------------------------------------------------------ arquivos
  async function documento(prestador, id) {
    const d = await db.get('SELECT * FROM nfe_documentos WHERE id = ? AND prestador_id = ?', id, prestador.id);
    if (!d) throw naoEncontrado('Documento');
    return d;
  }
  const nomeBase = (d) => (d.chave_cifrada ? decifrar(d.chave_cifrada) : d.id);

  // XML guardado; se ainda não foi baixado, baixa (gratuito na primeira vez) e guarda.
  async function xml(prestador, id) {
    const d = await documento(prestador, id);
    const conteudo = d.xml_cifrado ? decifrar(d.xml_cifrado) : await baixarEGuardarXml(prestador, d);
    const base = nomeBase(d);
    const nome = d.tipo_documento === 'evento' ? `NFe-${base}-evento-${d.tipo_evento || ''}.xml` : `NFe-${base}${/^res/i.test(d.esquema) ? '-resumo' : ''}.xml`;
    const terceiro = deTerceiro(prestador, d, extrairCamposXml(conteudo));
    if (terceiro !== null && d.terceiro === null) await db.run('UPDATE nfe_documentos SET terceiro = ? WHERE id = ?', terceiro, d.id);
    return { nome, xml: conteudo, terceiro: !!terceiro };
  }

  // DANFE da NF-e completa (depois da Ciência ou da Confirmação). Não é guardado. Na busca direta é gerado aqui, a partir do XML;
  // na ACBr, por ela.
  // `opcoes`: tempo e insistência da chamada (a cópia no OneDrive tem as próprias novas tentativas).
  async function pdf(prestador, id, opcoes = {}) {
    let d = await documento(prestador, id);
    if (d.tipo_documento === 'nota' && !/^procNFe/i.test(d.esquema) && d.chave_indice) {
      d = await db.get("SELECT * FROM nfe_documentos WHERE prestador_id = ? AND chave_indice = ? AND tipo_documento = 'nota' AND resumo = 0 ORDER BY criado_em DESC LIMIT 1",
        prestador.id, d.chave_indice) || d;
    }
    if (!/^procNFe/i.test(d.esquema)) throw invalido('O DANFE só fica disponível com a NF-e completa: registre a Ciência ou a Confirmação e atualize.');
    if (ehDaSefaz(d) || (await linha(prestador.id))?.fonte === 'sefaz') {
      const conteudo = d.xml_cifrado ? decifrar(d.xml_cifrado) : await baixarEGuardarXml(prestador, d);
      const cancelada = !!d.chave_indice && !!await db.get("SELECT 1 AS x FROM nfe_documentos WHERE prestador_id = ? AND ambiente = ? AND chave_indice = ? AND tipo_documento = 'evento' AND tipo_evento IN ('110111', '110112') LIMIT 1",
        prestador.id, d.ambiente, d.chave_indice);
      try { return { nome: `DANFE-${nomeBase(d)}.pdf`, pdf: await gerarDanfeNfe(conteudo, { cancelada }) }; } catch (e) { throw new ErroApp(422, `Não foi possível gerar o DANFE desta nota: ${e.message} O XML continua disponível.`); }
    }
    await exigirTitular(prestador);
    const conteudo = await acbr.chamar('GET', `/distribuicao/nfe/documentos/${encodeURIComponent(d.acbr_id)}/pdf`, { ...opcoes, resposta: 'binario' });
    return { nome: `DANFE-${nomeBase(d)}.pdf`, pdf: conteudo };
  }

  const direto = criarBuscaSefaz({ db, repo, sefaz, guardarXml, deTerceiro, notasClassificadas, auditar });

  return { estado, configurar, sincronizar, sincronizarTodas, buscarNaSefaz, listar, detalhe, manifestar, xml, pdf, contarNotas,
    desligarRemovidas: desligamentos.processar };
}
