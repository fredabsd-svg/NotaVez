// NF-e recebidas direto na SEFAZ (NFeDistribuicaoDFe), sem intermediário: a leitura em sequência, a espera obrigatória, as
// consultas pontuais e a manifestação. As regras vêm da NT 2014.002 v1.40, item 3.11.4 (uso indevido):
//
// - A fila de cada CNPJ tem um número (NSU). Cada consulta parte do último NSU devolvido; fora da ordem, a SEFAZ bloqueia.
// - Sem mais notas (137, ou último NSU = maior NSU), só outra consulta depois de 1 hora. Antes disso, bloqueio de 1 hora (656),
//   e insistir recomeça a contagem. Por isso o horário é reservado ANTES de consultar: se a função for encerrada no meio, vale a espera.
// - A fila é uma só para todos os programas que consultam o CNPJ. Se outro passou na frente, a SEFAZ informa o NSU atual no 656:
//   o app segue de lá e busca o que pulou, um a um (consNSU), do mais novo para o mais antigo.
// - Consultas por chave ou por NSU: 20 por hora. O app para antes.
import { agora, novoId } from '../db/banco.js';
import { cifrar, decifrar, decifrarBuffer, indiceCego } from '../security/cripto.js';
import { createHash } from 'node:crypto';
import { lerCertificado } from '../fiscal/certificado.js';
import { invalido } from '../util/erros.js';
import { extrairCamposXml } from './xml.js';
import { ehRejeicaoDeCertificado, ErroSefaz } from './sefaz.js';

export const ESPERA_MS = 65 * 60_000; // 1 hora, com folga para a diferença entre os relógios
const ESPERA_SEM_RESPOSTA_MS = 10 * 60_000;
const ESPERA_PARALISADA_MS = 15 * 60_000;
const HORA_MS = 3600_000;
const PONTUAIS_MAX = 18; // o limite da SEFAZ é 20 por hora
const PONTUAIS_LACUNA = 12; // sobra para a pessoa buscar uma nota pela chave
const VAZIAS_MAX = 30; // NSU seguidos sem documento: o resto da faixa já saiu dos 90 dias que a SEFAZ guarda
const CIENCIAS_POR_VEZ = 30;
const PREFIXO = 'sefaz:';
export const ehDaSefaz = (doc) => String(doc.acbr_id || '').startsWith(PREFIXO);

// Faixas de NSU a buscar. A coluna também volta de um backup: o que não for uma faixa de números é ignorado.
export function lacunasDe(l) {
  let v;
  try { v = JSON.parse(l?.nsu_lacunas || '[]'); } catch { v = []; }
  return (Array.isArray(v) ? v : []).filter((x) => Number.isSafeInteger(x?.de) && Number.isSafeInteger(x?.ate) && x.de >= 0 && x.ate > x.de).map((x) => ({ de: x.de, ate: x.ate, vazias: Number(x.vazias) || 0 }));
}

const daqui = (ms) => new Date(Date.now() + ms).toISOString();
const hhmm = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const corta = (v, n) => (v === null || v === undefined ? null : String(v).slice(0, n));
const documentoLimpo = (v) => String(v ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 14);
const recusa = (r) => (ehRejeicaoDeCertificado(r.cStat)
  ? new ErroSefaz('certificado', `A SEFAZ não aceitou o certificado da empresa: ${r.motivo} (código ${r.cStat}).`, { cStat: r.cStat })
  : new ErroSefaz('recusado', `A SEFAZ recusou a consulta: ${r.motivo} (código ${r.cStat}).`, { cStat: r.cStat }));

export function criarBuscaSefaz({ db, repo, sefaz, guardarXml, deTerceiro, notasClassificadas, auditar }) {
  // ------------------------------------------------------------------ espera e limites, por CNPJ
  const indiceDoCnpj = async (prestadorId) => (await db.get('SELECT documento_indice AS i FROM prestadores WHERE id = ?', prestadorId))?.i;
  const controle = (indice, ambiente) => db.get('SELECT * FROM nfe_sefaz_controle WHERE documento_indice = ? AND ambiente = ?', indice, ambiente);
  const garantirLinha = (indice, ambiente) => db.run('INSERT INTO nfe_sefaz_controle (documento_indice, ambiente, atualizado_em) VALUES (?,?,?) ON CONFLICT DO NOTHING', indice, ambiente, agora());
  // Reserva a vez deste CNPJ na SEFAZ: só uma instância consegue, e só depois da espera.
  async function reservar(indice, ambiente) {
    await garantirLinha(indice, ambiente);
    return (await db.run(`UPDATE nfe_sefaz_controle SET proxima_em = ?, atualizado_em = ? WHERE documento_indice = ? AND ambiente = ?
      AND COALESCE(proxima_em, '') <= ? AND COALESCE(bloqueado_ate, '') <= ?`, daqui(ESPERA_MS), agora(), indice, ambiente, agora(), agora())).changes === 1;
  }
  const proximaEm = (indice, ambiente, ms) => db.run('UPDATE nfe_sefaz_controle SET proxima_em = ?, atualizado_em = ? WHERE documento_indice = ? AND ambiente = ?', daqui(ms), agora(), indice, ambiente);
  const bloquear = (indice, ambiente) => db.run('UPDATE nfe_sefaz_controle SET proxima_em = ?, bloqueado_ate = ?, atualizado_em = ? WHERE documento_indice = ? AND ambiente = ?',
    daqui(ESPERA_MS), daqui(ESPERA_MS), agora(), indice, ambiente);
  // Conta uma consulta pontual (chave ou NSU) antes de fazê-la. false: o limite da última hora já foi usado.
  async function reservarPontual(indice, ambiente, maximo) {
    await garantirLinha(indice, ambiente);
    for (let i = 0; i < 4; i++) {
      const c = await controle(indice, ambiente);
      if (c.bloqueado_ate > agora()) return false;
      const recentes = JSON.parse(c.pontuais || '[]').filter((t) => t > daqui(-HORA_MS - 60_000));
      if (recentes.length >= maximo) return false;
      const r = await db.run('UPDATE nfe_sefaz_controle SET pontuais = ?, atualizado_em = ? WHERE documento_indice = ? AND ambiente = ? AND pontuais IS NOT DISTINCT FROM ?',
        JSON.stringify([...recentes, agora()]), agora(), indice, ambiente, c.pontuais);
      if (r.changes) return true;
    }
    return false;
  }
  // Quando a SEFAZ aceita a próxima consulta deste CNPJ (null = já).
  async function esperaAte(prestadorId, ambiente) {
    const c = await controle(await indiceDoCnpj(prestadorId), ambiente);
    const ate = [c?.proxima_em, c?.bloqueado_ate].filter(Boolean).sort().at(-1);
    return ate && ate > agora() ? ate : null;
  }
  // Outro programa (a ACBr, antes da troca) consultou a SEFAZ nesta hora: a espera dele também vale para o app.
  async function adiarAte(prestadorId, ambiente, iso) {
    const indice = await indiceDoCnpj(prestadorId);
    await garantirLinha(indice, ambiente);
    await db.run("UPDATE nfe_sefaz_controle SET proxima_em = GREATEST(COALESCE(proxima_em, ''), ?), atualizado_em = ? WHERE documento_indice = ? AND ambiente = ?", iso, agora(), indice, ambiente);
  }
  const limparControle = () => db.run('DELETE FROM nfe_sefaz_controle WHERE atualizado_em < ?', daqui(-3 * 24 * HORA_MS));

  // ------------------------------------------------------------------ sessão com o certificado da empresa
  async function abrirSessao(prestador, ambiente) {
    const cert = await repo.certificadoAtivo(prestador.id);
    if (!cert) throw invalido('A empresa não tem certificado digital A1 ativo.');
    const info = lerCertificado(decifrarBuffer(cert._pfx), decifrar(cert._senha));
    if (Date.parse(info.validoAte) <= Date.now()) throw invalido('O certificado digital da empresa está vencido.');
    return sefaz.abrir({ chavePem: info.chavePem, certPem: info.certPem, cadeiaPem: info.cadeiaPem, ambiente, cnpj: documentoLimpo(prestador.documento), uf: String(prestador.municipioIbge || '').slice(0, 2) });
  }

  // ------------------------------------------------------------------ documentos
  // Guarda os documentos já com o XML. O que outra fonte trouxe antes (mesmo NSU, mesma nota, mesmo evento) não se repete.
  async function gravarDocumentos(prestador, ambiente, documentos) {
    let novos = 0;
    const nsus = documentos.map((d) => d.nsu).filter((n) => n !== null);
    const conhecidos = new Set((nsus.length ? await db.all('SELECT nsu FROM nfe_documentos WHERE prestador_id = ? AND ambiente = ? AND nsu = ANY(?::bigint[]) AND xml_cifrado IS NOT NULL', prestador.id, ambiente, nsus) : []).map((x) => Number(x.nsu)));
    for (const d of documentos) {
      if (!d.xml || conhecidos.has(d.nsu)) continue;
      const c = extrairCamposXml(d.xml);
      const chave = /^[0-9A-Z]{44}$/.test(c.chaveAcesso || '') ? c.chaveAcesso : null;
      const esquema = d.esquema || (/<(?:\w+:)?resNFe[\s>]/.test(d.xml) ? 'resNFe' : /<(?:\w+:)?resEvento[\s>]/.test(d.xml) ? 'resEvento' : c.tipoEvento ? 'procEventoNFe' : 'procNFe');
      const tipo = /evento/i.test(esquema) || c.tipoEvento ? 'evento' : 'nota';
      const resumo = /^res/i.test(esquema) ? 1 : 0;
      const indice = chave ? indiceCego(chave) : null;
      if (indice) {
        const igual = await db.get(`SELECT * FROM nfe_documentos WHERE prestador_id = ? AND ambiente = ? AND chave_indice = ? AND tipo_documento = ? AND resumo = ?
          AND tipo_evento IS NOT DISTINCT FROM ? AND numero_sequencial IS NOT DISTINCT FROM ? ORDER BY xml_cifrado IS NULL LIMIT 1`,
        prestador.id, ambiente, indice, tipo, resumo, corta(c.tipoEvento, 10), c.numeroSequencial ?? null);
        if (igual) { if (!igual.xml_cifrado) await guardarXml(prestador, igual, d.xml); continue; }
      }
      const dados = { emitenteDocumento: documentoLimpo(c.emitenteDocumento) || null, emitenteNome: corta(c.emitenteNome, 200), emitenteIe: corta(c.emitenteIe, 20),
        numeroProtocolo: corta(c.numeroProtocolo, 20), digestValue: corta(c.digestValue, 60), numero: c.numero || null, serie: c.serie || null };
      const id = `${PREFIXO}${ambiente === 'producao' ? 'P' : 'H'}:${d.nsu ?? `${indice || createHash('sha256').update(d.xml).digest('hex')}:${esquema}`}`.slice(0, 160);
      const r = await db.run(`INSERT INTO nfe_documentos (id, prestador_id, ambiente, acbr_id, nsu, esquema, tipo_documento, resumo, chave_cifrada, chave_indice, tipo_evento, numero_sequencial,
          data_evento, data_autorizacao, data_emissao, tipo_nfe, valor, dados_cifrados, xml_cifrado, xml_sha256, xml_baixado_em, terceiro, recebido_em, criado_em)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (prestador_id, acbr_id) DO NOTHING`,
      novoId(), prestador.id, ambiente, id, d.nsu, esquema, tipo, resumo, chave ? cifrar(chave) : null, indice, corta(c.tipoEvento, 10), c.numeroSequencial ?? null,
      c.dataEvento ?? null, c.dataAutorizacao ?? null, c.dataEmissao ?? null, c.tipoNfe ?? null, c.valor ?? null, cifrar(dados), cifrar(d.xml), createHash('sha256').update(d.xml).digest('hex'), agora(),
      deTerceiro(prestador, { tipo_documento: tipo, resumo }, c), agora(), agora());
      novos += r.changes || 0;
    }
    return novos;
  }

  // ------------------------------------------------------------------ leitura
  // Já dá para buscar de novo? (rodada automática: o intervalo escolhido; o que ficou pela metade não espera)
  const vencida = (l) => !!l.cursor || lacunasDe(l).length > 0 || !l.ultima_sincronizacao_em
    || Date.now() - Date.parse(l.ultima_sincronizacao_em) >= l.intervalo_horas * HORA_MS - 10 * 60_000;

  // Lê a fila do CNPJ até o fim ou até o prazo. `gravar(campos, ...valores)` só grava enquanto a leitura ainda é a dona da vez.
  async function ler(prestador, l, { prazo, r, gravar, manual }) {
    const indice = await indiceDoCnpj(prestador.id);
    const ambiente = l.ambiente;
    let nsu = Number(l.ultimo_nsu);
    let lacunas = lacunasDe(l);
    let aviso = null;
    // Na rodada automática, uma lacuna a preencher não antecipa a consulta normal.
    const naHora = manual || l.cursor || !l.ultima_sincronizacao_em || Date.now() - Date.parse(l.ultima_sincronizacao_em) >= l.intervalo_horas * HORA_MS - 10 * 60_000;
    const sessao = await abrirSessao(prestador, ambiente);
    const salvar = () => gravar('ultimo_nsu = ?, nsu_lacunas = ?', nsu, lacunas.length ? JSON.stringify(lacunas) : null);
    try {
      let consultou = false; let parcial = false;
      if (naHora && await reservar(indice, ambiente)) {
        for (;;) {
          let x;
          try { x = await sessao.consultar('distNSU', nsu); } catch (e) {
            // Certamente não chegou lá, ou o certificado é que não serviu: a vez volta. Sem resposta, espera um pouco.
            await proximaEm(indice, ambiente, e.motivo === 'comunicacao' && e.enviado ? ESPERA_SEM_RESPOSTA_MS : 0);
            throw e;
          }
          if (x.cStat === 138) {
            r.documentosNovos += await gravarDocumentos(prestador, ambiente, x.documentos);
            for (const d of x.documentos) if (!d.xml && d.nsu) lacunas.push({ de: d.nsu - 1, ate: d.nsu, vazias: 0 }); // ilegível: pede de novo depois
            const ate = Math.max(x.ultNSU ?? 0, ...x.documentos.map((d) => d.nsu ?? 0));
            const andou = ate > nsu;
            nsu = Math.max(nsu, ate);
            if (!await salvar()) return { interrompida: true };
            consultou = true;
            if (!andou || nsu >= (x.maxNSU ?? 0)) { await proximaEm(indice, ambiente, ESPERA_MS); break; }
            if (Date.now() > prazo) { parcial = true; await proximaEm(indice, ambiente, 0); break; }
            await proximaEm(indice, ambiente, ESPERA_MS);
            continue;
          }
          if (x.cStat === 137) {
            r.primeira = nsu === 0;
            if ((x.ultNSU ?? 0) > nsu) nsu = x.ultNSU;
            await proximaEm(indice, ambiente, ESPERA_MS);
            if (!await salvar()) return { interrompida: true };
            consultou = true;
            break;
          }
          if (x.cStat === 656) {
            await bloquear(indice, ambiente);
            // O NSU em que a SEFAZ está para este CNPJ. À frente do nosso: outro programa leu a fila, e o que ele leu falta aqui.
            if (x.ultNSU > nsu) lacunas.push({ de: nsu, ate: x.ultNSU, vazias: 0 });
            if (x.ultNSU) nsu = x.ultNSU;
            if (!await salvar()) return { interrompida: true };
            r.situacao = 'bloqueada';
            aviso = 'A SEFAZ pediu para esperar 1 hora antes da próxima consulta deste CNPJ. Isso acontece quando outro programa (o sistema da empresa, por exemplo) também busca as NF-e dela. O app volta a buscar sozinho.';
            break;
          }
          if (x.cStat === 589) {
            // A fila da SEFAZ recomeçou: o nosso número é maior que o dela. Os documentos já guardados não se repetem.
            nsu = x.maxNSU ?? 0;
            await proximaEm(indice, ambiente, ESPERA_MS);
            if (!await salvar()) return { interrompida: true };
            aviso = 'A SEFAZ recomeçou a contagem das notas deste CNPJ. O app continua do ponto certo na próxima busca.';
            break;
          }
          if (x.cStat === 108 || x.cStat === 109) {
            await proximaEm(indice, ambiente, ESPERA_PARALISADA_MS);
            throw new ErroSefaz('comunicacao', 'A SEFAZ informou que o serviço está parado no momento. O app tenta de novo sozinho.');
          }
          // Outra recusa: não insiste nesta hora, a não ser que o problema seja o certificado (trocado, já pode tentar).
          if (ehRejeicaoDeCertificado(x.cStat)) await proximaEm(indice, ambiente, 0);
          throw recusa(x);
        }
      } else if (naHora) r.situacao = 'aguardando';

      if (lacunas.length && r.situacao !== 'bloqueada' && !parcial) {
        lacunas = await preencherLacunas(prestador, sessao, indice, ambiente, lacunas, prazo, r);
        if (!await salvar()) return { interrompida: true };
        if (r.ilegiveis) aviso = `A SEFAZ enviou ${r.ilegiveis === 1 ? 'um documento que não foi possível abrir' : `${r.ilegiveis} documentos que não foi possível abrir`}. Confira no portal da NF-e se falta alguma nota desta empresa.`;
      }
      if (parcial) r.situacao = 'parcial';
      if (consultou) await gravar('ultima_sincronizacao_em = ?, cursor = ?', agora(), parcial ? '{"mais":true}' : null);
      if (l.ciencia_automatica && Date.now() < prazo) r.manifestacoesAtualizadas += await cienciaAutomatica(prestador, l, sessao, prazo);
      r.lacunas = lacunas.reduce((s, x) => s + x.ate - x.de, 0);
      r.proximaEm = await esperaAte(prestador.id, ambiente);
      return { aviso, consultou };
    } finally { sessao.fechar(); }
  }

  // Faixas que outro programa leu antes: um NSU de cada vez, do mais novo para o mais antigo, dentro do limite por hora.
  async function preencherLacunas(prestador, sessao, indice, ambiente, lacunas, prazo, r) {
    const restam = [];
    let parou = false;
    for (const faixa of [...lacunas].sort((a, b) => b.ate - a.ate)) {
      let { de, ate, vazias = 0 } = faixa;
      const jaTem = new Set((await db.all('SELECT DISTINCT nsu FROM nfe_documentos WHERE prestador_id = ? AND ambiente = ? AND nsu > ? AND nsu <= ? AND xml_cifrado IS NOT NULL', prestador.id, ambiente, de, ate)).map((x) => Number(x.nsu)));
      while (!parou && ate > de && vazias < VAZIAS_MAX) {
        if (jaTem.has(ate)) { ate--; vazias = 0; continue; }
        if (Date.now() > prazo || !await reservarPontual(indice, ambiente, PONTUAIS_LACUNA)) { parou = true; break; }
        let x;
        try { x = await sessao.consultar('consNSU', ate); } catch { parou = true; break; } // fica para a próxima rodada
        if (x.cStat === 138) {
          r.documentosNovos += await gravarDocumentos(prestador, ambiente, x.documentos);
          // Veio, mas ilegível: tenta de novo nas próximas rodadas, cinco vezes.
          if (!x.documentos.some((d) => d.xml)) { vazias += VAZIAS_MAX / 5; if (vazias >= VAZIAS_MAX) { r.ilegiveis = (r.ilegiveis || 0) + 1; ate--; vazias = 0; } break; }
          vazias = 0;
        }
        else if (x.cStat === 632) { ate = de; break; } // daqui para trás já passou dos 90 dias
        else if (x.cStat === 656) { await bloquear(indice, ambiente); parou = true; break; }
        else if (x.cStat === 137 || x.cStat === 589) vazias++;
        else { parou = true; break; }
        ate--;
      }
      if (ate > de && vazias < VAZIAS_MAX) restam.push({ de, ate, vazias });
    }
    return restam;
  }

  // Uma nota pela chave (por exemplo, a completa logo depois da Ciência).
  async function porChave(prestador, l, chave) {
    const indice = await indiceDoCnpj(prestador.id);
    if (!await reservarPontual(indice, l.ambiente, PONTUAIS_MAX)) {
      const c = await controle(indice, l.ambiente);
      const livre = c.bloqueado_ate > agora() ? c.bloqueado_ate : new Date(Date.parse(JSON.parse(c.pontuais || '[]')[0] || agora()) + HORA_MS + 60_000).toISOString();
      throw new ErroSefaz('espera', `A SEFAZ limita as consultas por chave a 20 por hora para cada CNPJ. Tente de novo depois das ${hhmm(livre)}.`, { proximaEm: livre });
    }
    const sessao = await abrirSessao(prestador, l.ambiente);
    try {
      const x = await sessao.consultar('consChNFe', chave);
      if (x.cStat === 656) await bloquear(indice, l.ambiente);
      const documentos = x.cStat === 138 ? await gravarDocumentos(prestador, l.ambiente, x.documentos) : 0;
      return { cStat: x.cStat, motivo: x.motivo, documentos, recebidos: x.documentos.length };
    } finally { sessao.fechar(); }
  }

  // ------------------------------------------------------------------ manifestação
  // Envia uma manifestação já gravada como 'enviando' e grava o resultado. Sem resposta clara, fica 'erro' (resultado
  // incerto) e a exceção segue. Repetir a mesma é seguro: a SEFAZ responde que ela já existe (573) e o app a dá por registrada.
  async function enviarManifestacao(sessao, { id, chave, codigo, justificativa }) {
    let x;
    try { x = await sessao.manifestar({ chave, tipo: codigo, justificativa }); } catch (e) {
      const incerto = !(e instanceof ErroSefaz) || e.motivo === 'incerto';
      await db.run('UPDATE nfe_manifestacoes SET situacao = ?, motivo_status = ?, atualizado_em = ? WHERE id = ?', incerto ? 'erro' : 'rejeitado',
        `${incerto ? 'Resultado incerto. ' : ''}${String(e.message || 'erro')}`.slice(0, 800), agora(), id);
      throw e;
    }
    const registradoEm = x.registradoEm && !Number.isNaN(Date.parse(x.registradoEm)) ? new Date(x.registradoEm).toISOString() : agora();
    await db.run('UPDATE nfe_manifestacoes SET situacao = ?, codigo_status = ?, motivo_status = ?, numero_protocolo = ?, data_registro = ?, atualizado_em = ? WHERE id = ?',
      x.registrado ? 'registrado' : 'rejeitado', x.cStat, corta(x.jaEstava ? 'Já estava registrada na SEFAZ.' : x.motivo, 1000), corta(x.protocolo, 20), x.registrado && !x.jaEstava ? registradoEm : null, agora(), id);
    // Já registrada antes (envio que ficou sem resposta): as tentativas sem resultado da mesma manifestação se resolvem com esta.
    if (x.registrado) {
      await db.run(`UPDATE nfe_manifestacoes a SET codigo_status = ?, motivo_status = 'Ficou sem resposta. A SEFAZ confirmou o registro no envio seguinte.', atualizado_em = ? FROM nfe_manifestacoes b
        WHERE b.id = ? AND a.id <> b.id AND a.prestador_id = b.prestador_id AND a.chave_indice = b.chave_indice AND a.tipo_evento = b.tipo_evento AND a.situacao = 'erro' AND a.acbr_id IS NULL`, x.cStat, agora(), id);
    }
    return x;
  }

  // Ciência da Operação nas notas novas, quando a pessoa ligou a opção. Nunca a manifestação conclusiva.
  async function cienciaAutomatica(prestador, l, sessao, prazo) {
    const notas = (await notasClassificadas(prestador.id, l.ambiente)).filter((n) => n.situacao === 'sem_manifestacao' && !n.completa && n.cienciaNoPrazo && n.possiveis.includes('210210'));
    if (!notas.length) return 0;
    // Recusada pela SEFAZ, ou três vezes sem resposta: não insiste.
    const fora = new Set((await db.all(`SELECT chave_indice FROM nfe_manifestacoes WHERE prestador_id = ? AND tipo_evento = '210210' AND chave_indice = ANY(?::text[])
      GROUP BY chave_indice HAVING count(*) FILTER (WHERE situacao = 'rejeitado') > 0 OR count(*) FILTER (WHERE situacao = 'erro') >= 3`, prestador.id, notas.map((n) => n.chaveIndice))).map((x) => x.chave_indice));
    let feitas = 0;
    for (const n of notas.filter((x) => !fora.has(x.chaveIndice)).slice(0, CIENCIAS_POR_VEZ)) {
      if (Date.now() > prazo) break;
      const id = novoId();
      try {
        await db.run(`INSERT INTO nfe_manifestacoes (id, prestador_id, ambiente, chave_cifrada, chave_indice, tipo_evento, situacao, automatica, criado_em, atualizado_em)
          VALUES (?,?,?,?,?,'210210','enviando',1,?,?)`, id, prestador.id, l.ambiente, n.chaveCifrada, n.chaveIndice, agora(), agora());
      } catch { continue; } // outra instância já está enviando
      try {
        const x = await enviarManifestacao(sessao, { id, chave: decifrar(n.chaveCifrada), codigo: '210210', justificativa: null });
        if (x.registrado) feitas++;
        await auditar(db, { usuarioId: prestador.usuarioId, prestadorId: prestador.id, acao: 'nfe_recebidas.ciencia_automatica', entidade: 'nfe_documento', entidadeId: n.id, detalhes: { codigoStatus: x.cStat } });
      } catch { break; } // SEFAZ sem resposta: as outras ficam para a próxima
    }
    return feitas;
  }

  return { ler, vencida, porChave, enviarManifestacao, abrirSessao, esperaAte, adiarAte, limparControle };
}
