// Cópia das notas no OneDrive da conta (Microsoft Graph). Sozinha, até o fim (ver fila.js): para todas as empresas da conta,
// os XML e PDF que ainda não foram copiados vão para:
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
import { criarPendencias, EMITIDAS_NA_SEFAZ, PASTAS_TIPO } from './pendencias.js';
import { config } from '../config.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const LOTE = 200;     // notas lidas por vez de cada tipo; acabou o lote, vem o próximo, na mesma rodada
const PARALELO = 4;   // notas copiadas ao mesmo tempo
const ESPERA_CURTA_S = 20; // Retry-After até isto é esperado na própria rodada; mais que isso, a cópia continua depois
const FOLGA_MS = 45_000;   // depois do prazo, tempo para o que já está sendo enviado terminar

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
const mensagemDaFalha = (e) => (/^[0-9A-Z]{5}$/.test(e?.code || '') ? 'A cópia parou por um problema no servidor. Ela continua sozinha.' : e?.message || 'Falha ao copiar para o OneDrive.');

export function criarOneDrive({ db, repo, oauth, nfeRecebidas, dfe, fetch: buscar = (...a) => globalThis.fetch(...a) }) {
  const pendencias = criarPendencias(db);
  const disponivel = () => oauth.disponivel('onedrive');
  const linha = (usuarioId) => db.get('SELECT * FROM onedrive_config WHERE usuario_id = ?', usuarioId);

  async function estado(usuarioId) {
    const l = await linha(usuarioId);
    const d = l ? decifrarJson(l.dados_cifrados) : null;
    const enviados = l ? await db.all(`SELECT e.origem, COUNT(*)::int AS n FROM onedrive_envios e JOIN prestadores p ON p.id = e.prestador_id
      WHERE p.usuario_id = ? AND e.situacao IS NOT NULL GROUP BY e.origem`, usuarioId) : [];
    const progresso = l ? await progressoDe(usuarioId) : null;
    const falhas = progresso?.falhas ? await pendencias.falhas(usuarioId) : [];
    const nomes = new Map(progresso?.empresas.map((x) => [x.id, x.nome]));
    const hora = agora();
    const copiando = !!l?.ativo && !!progresso?.faltam && (l.exportando_ate > hora || l.na_fila_ate > hora);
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
      // copiando | em_dia | com_falha (só faltam os que falharam e esperam) | parada (erro da conta inteira) | aguardando (há o
      // que copiar, e a próxima rodada ainda não começou) | pausada
      copia: !l ? null : !l.ativo ? 'pausada' : !progresso.faltam ? 'em_dia' : copiando ? 'copiando' : l.esperar_ate > hora ? 'parada'
        : progresso.vencidos ? 'aguardando' : 'com_falha',
      continuaEm: l?.esperar_ate > hora ? l.esperar_ate : null,
      progresso,
      falhas: falhas.map(({ empresaId, ...f }) => ({ ...f, empresa: nomes.get(empresaId) || 'Empresa' })),
      enviados: Object.fromEntries(Object.keys(PASTAS_TIPO).map((k) => [k, Number(enviados.find((x) => x.origem === k)?.n || 0)])),
      aguardando: progresso?.falhas || 0,
      pastas: PASTAS_TIPO,
    };
  }

  // "X de Y arquivos copiados, faltam Z", por empresa (as que faltam primeiro) e no total.
  async function progressoDe(usuarioId) {
    const linhas = await pendencias.porEmpresa(usuarioId);
    const nomes = new Map(linhas.length ? (await db.all('SELECT id, nome FROM prestadores WHERE usuario_id = ?', usuarioId)).map((x) => [x.id, x.nome]) : []);
    const empresas = linhas.map((x) => ({ id: x.prestador_id, nome: nomes.get(x.prestador_id) || 'Empresa sem nome', total: x.total, copiados: x.copiados, faltam: x.total - x.copiados, falhas: x.falhas, vencidos: x.vencidos }))
      .sort((a, b) => (b.faltam > 0) - (a.faltam > 0) || a.nome.localeCompare(b.nome, 'pt-BR'));
    const soma = (k) => empresas.reduce((t, x) => t + x[k], 0);
    return { total: soma('total'), copiados: soma('copiados'), faltam: soma('faltam'), falhas: soma('falhas'), vencidos: soma('vencidos'), empresas: empresas.map(({ vencidos, ...x }) => x) };
  }

  // Para o aviso do Início: a cópia não está ligada, ou parou. Pausada pela pessoa não é problema.
  const PARADA_MS = 24 * 3600_000;
  async function situacao(usuarioId) {
    if (!disponivel()) return null;
    const l = await linha(usuarioId);
    if (!l) return { estado: 'desconectado' };
    if (!l.ativo) return null;
    if (l.ultimo_erro_cifrado && /[Cc]onecte de novo/.test(decifrar(l.ultimo_erro_cifrado))) return { estado: 'reconectar' };
    const ultima = l.ultima_exportacao_em || l.conectado_em;
    if (l.na_fila_ate > agora() || l.exportando_ate > agora()) return null; // já vai
    // Sem nota nova, a cópia não roda: só está parada se há o que copiar.
    return Date.now() - Date.parse(ultima) > PARADA_MS && await pendencias.haVencidos(usuarioId) ? { estado: 'parada', desde: ultima } : null;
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
        ON CONFLICT (usuario_id) DO UPDATE SET dados_cifrados = EXCLUDED.dados_cifrados, ativo = 1, conectado_em = EXCLUDED.conectado_em, exportando_ate = NULL, na_fila_ate = NULL, esperar_ate = NULL,
        ultimo_erro_cifrado = NULL, ultimo_erro_em = NULL, atualizado_em = EXCLUDED.atualizado_em`,
      usuarioId, cifrar({ conta, nome, refreshToken }), agora(), agora());
    }, { isolamento: 'READ COMMITTED' });
    await auditar(db, { usuarioId, acao: 'onedrive.conectado', ip });
  }

  async function configurar(usuarioId, { pastaRaiz, ativo } = {}, ip = null) {
    const l = await linha(usuarioId);
    if (!l) throw new ErroApp(409, 'Conecte o OneDrive primeiro.');
    const pasta = pastaRaiz === undefined ? l.pasta_raiz : nomeSeguro(pastaRaiz, 'Nota Sem Stress');
    await db.run('UPDATE onedrive_config SET pasta_raiz = ?, ativo = ?, atualizado_em = ?, esperar_ate = CASE WHEN ? = 1 THEN NULL ELSE esperar_ate END WHERE usuario_id = ?',
      pasta, ativo === undefined ? l.ativo : (ativo ? 1 : 0), agora(), ativo ? 1 : 0, usuarioId);
    await auditar(db, { usuarioId, acao: 'onedrive.configurado', ip, detalhes: { ativo: ativo === undefined ? !!l.ativo : !!ativo } });
    return estado(usuarioId);
  }

  async function desconectar(usuarioId, ip = null) {
    await db.run('DELETE FROM onedrive_config WHERE usuario_id = ?', usuarioId);
    await auditar(db, { usuarioId, acao: 'onedrive.desconectado', ip });
  }

  // "Tentar novamente": o que falhou deixa de esperar a próxima tentativa automática.
  async function liberarFalhas(usuarioId, ip = null) {
    if (!(await linha(usuarioId))?.ativo) throw new ErroApp(409, 'Conecte o OneDrive e ligue a cópia primeiro.');
    await db.run('UPDATE onedrive_config SET esperar_ate = NULL WHERE usuario_id = ?', usuarioId);
    const { changes } = await db.run(`UPDATE onedrive_envios SET proxima_em = NULL WHERE proxima_em IS NOT NULL AND prestador_id IN (SELECT id FROM prestadores WHERE usuario_id = ?)`, usuarioId);
    await auditar(db, { usuarioId, acao: 'onedrive.tentar_novamente', ip, detalhes: { arquivos: changes } });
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
  // Uma rodada: o acesso (o token vencido no meio dela é renovado uma vez, para todas as notas em andamento), a pausa pedida
  // pelo OneDrive, quantas notas vão ao mesmo tempo e as pastas que já existem. `limite`: hora de largar tudo.
  const abrirSessao = async (l, limite, paralelo) => ({ token: await tokenDe(l), renovacao: null, renovar: () => tokenDe(l, { renovar: true }), limite, paralelo, pausaAte: 0,
    pastas: new Set(), criando: null, gravou: false, recusas: 0, interrompida: null });

  class ErroOneDrive extends Error {
    // `doArquivo`: pode ser só daquele arquivo. Ele espera a vez dele, para não ser de novo o primeiro e travar os outros.
    constructor(mensagem, { parar = false, reconectar = false, esperarS = 0, doArquivo = false } = {}) { super(mensagem); Object.assign(this, { parar, reconectar, esperarS, doArquivo }); }
  }
  // Problema da conta inteira: as outras notas em andamento também param.
  const interromper = (sessao, e) => { e.parar = true; sessao.interrompida ??= e; return e; };
  const outraParou = (sessao) => new ErroOneDrive(sessao.interrompida.message, { parar: true });

  async function graph(sessao, metodo, caminho, { corpo, tipo, json } = {}) {
    for (let tentativa = 1; ; tentativa++) {
      if (sessao.pausaAte > Date.now()) await esperar(sessao.pausaAte - Date.now());
      if (sessao.interrompida) throw outraParou(sessao);
      const token = sessao.token;
      const resta = sessao.limite - Date.now();
      let r;
      try {
        if (resta < 1000) throw new Error('prazo');
        r = await buscar(`${GRAPH}${caminho}`, {
          method: metodo, redirect: 'error', signal: AbortSignal.timeout(Math.min(60_000, resta)),
          headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : tipo ? { 'Content-Type': tipo } : {}) },
          body: json ? JSON.stringify(json) : corpo,
        });
      } catch {
        if (tentativa < 3 && sessao.limite - Date.now() > 5000) { await esperar(800 * tentativa); continue; }
        throw interromper(sessao, new ErroOneDrive('O OneDrive não respondeu. A cópia continua sozinha em alguns minutos.', { esperarS: 60, doArquivo: true }));
      }
      if (r.ok) return r.status === 204 ? null : await r.json().catch(() => null);
      const j = await r.json().catch(() => null);
      const codigo = j?.error?.code || '';
      if (r.status === 429 || r.status === 503) {
        // Pediu calma: todas as notas esperam juntas, e daqui em diante vai metade por vez.
        const s = Math.max(1, Math.ceil(Number(r.headers.get('retry-after')) || 0));
        if (sessao.pausaAte <= Date.now()) sessao.paralelo = Math.max(1, Math.floor(sessao.paralelo / 2));
        if (tentativa < 5 && s <= ESPERA_CURTA_S && Date.now() + s * 1000 < sessao.limite) { sessao.pausaAte = Math.max(sessao.pausaAte, Date.now() + s * 1000); continue; }
        throw interromper(sessao, new ErroOneDrive('O OneDrive pediu para esperar. A cópia continua sozinha.', { esperarS: Math.max(s, 60), doArquivo: r.status === 503 }));
      }
      if (r.status >= 500 && r.status !== 507 && tentativa < 3) { await esperar(1000 * tentativa); continue; }
      // Pasta ou arquivo ocupado por um instante (outra gravação ao lado).
      if (metodo === 'PUT' && [409, 412, 423].includes(r.status) && tentativa < 3) { await esperar(500 * tentativa); continue; }
      if (r.status === 401) {
        if (token !== sessao.token) continue; // outra nota acabou de renovar
        const primeira = !sessao.renovacao;
        sessao.renovacao ??= sessao.renovar().then((t) => { sessao.token = t; });
        try { await sessao.renovacao; } catch (e) { throw interromper(sessao, e); }
        if (primeira || token !== sessao.token) continue;
        throw interromper(sessao, new ErroOneDrive('A conexão com o OneDrive expirou. Conecte de novo em Conta › Salvar no OneDrive.', { reconectar: true }));
      }
      if (r.status === 507 || codigo === 'quotaLimitReached') throw interromper(sessao, new ErroOneDrive('O OneDrive está sem espaço. Libere espaço: a cópia continua sozinha.', { esperarS: 3600 }));
      // Dois arquivos recusados (403) sem nenhum gravado: é a permissão da conta inteira. Um só, ou depois de uma gravação, é do arquivo.
      if (r.status === 403 && !sessao.gravou && ++sessao.recusas >= 2) {
        throw interromper(sessao, new ErroOneDrive(`O OneDrive recusou a gravação (${codigo || 'acesso negado'}). Conecte de novo e aceite a permissão de gravar arquivos.`, { esperarS: 3600, doArquivo: true }));
      }
      const e = new ErroOneDrive(r.status === 403 ? `O OneDrive recusou este arquivo (${codigo || 'acesso negado'}). Confira se ele ou a pasta não está só para leitura.`
        : `OneDrive: ${j?.error?.message || `HTTP ${r.status}`}`);
      e.status = r.status;
      e.codigo = codigo;
      throw e;
    }
  }

  // Grava o arquivo no caminho (as pastas que faltam são criadas). "replace": reenviar substitui, não duplica.
  async function enviarArquivo(sessao, partes, conteudo, tipo) {
    const url = `/me/drive/root:/${caminhoUrl(partes)}:/content?@microsoft.graph.conflictBehavior=replace`;
    try {
      return await graph(sessao, 'PUT', url, { corpo: conteudo, tipo });
    } catch (e) {
      if (e.status !== 404 && e.codigo !== 'itemNotFound') throw e;
      // Algumas contas não criam as pastas intermediárias sozinhas: cria uma a uma e tenta de novo.
      for (let i = 1; i < partes.length; i++) {
        const chave = partes.slice(0, i).join('/');
        if (sessao.pastas.has(chave)) continue;
        const pai = i === 1 ? '/me/drive/root/children' : `/me/drive/root:/${caminhoUrl(partes.slice(0, i - 1))}:/children`;
        try { await graph(sessao, 'POST', pai, { json: { name: partes[i - 1], folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } }); } catch (x) { if (x.status !== 409) throw x; }
        sessao.pastas.add(chave);
      }
      return await graph(sessao, 'PUT', url, { corpo: conteudo, tipo });
    }
  }
  // Pasta ainda não vista nesta rodada: um arquivo por vez, para duas notas não criarem a mesma pasta ao mesmo tempo.
  async function gravar(sessao, partes, conteudo, tipo) {
    const pasta = `pronta:${partes.slice(0, -1).join('/')}`;
    while (!sessao.pastas.has(pasta) && sessao.criando) await sessao.criando;
    if (sessao.interrompida) throw outraParou(sessao);
    const envio = enviarArquivo(sessao, partes, conteudo, tipo);
    if (!sessao.pastas.has(pasta)) sessao.criando = envio.then(() => { sessao.pastas.add(pasta); }, () => {}).finally(() => { sessao.criando = null; });
    await envio;
    sessao.gravou = true;
  }

  // ------------------------------------------------------------------ o que falta copiar
  // Cada item: { origem, refId, versao, faltaXml, faltaPdf, jaFalhou, mes: (xml) => 'AAAA-MM', base (nome do arquivo sem extensão), xml: () => texto,
  // pdf: (xml) => Buffer, avisos }. As consultas estão em pendencias.js.
  const itemDe = (origem, l) => ({ origem, refId: l.ref_id, versao: l.versao, faltaXml: l.falta_xml, faltaPdf: l.falta_pdf, jaFalhou: l.ja_falhou });

  async function pendentesDaEmpresa(p) {
    const itens = [];
    // NFS-e prestadas (emitidas pelo app ou trazidas da Receita).
    for (const n of await pendencias.lote(p.id, 'nfse_prestada', LOTE)) {
      itens.push({ ...itemDe('nfse_prestada', n), mes: () => mesDe(n.competencia),
        base: nomeSeguro(`NFS-e ${n.n_nfse || 's-n'} - ${decifrar(n.chave_cifrada) || n.id}`),
        xml: async () => await repo.xmlNfse(n.id),
        pdf: async (xml) => await gerarDanfse(xml, { marcaDagua: marcaDaguaDanfse({ situacao: n.situacao, canal: n.canal, importadaConferida: !!n.importada_conferida,
          cancelamento: n.cancelamento_cifrado ? decifrarJson(n.cancelamento_cifrado) : null }) }) });
    }
    // NFS-e tomadas.
    for (const t of await pendencias.lote(p.id, 'nfse_tomada', LOTE)) {
      const chave = decifrar(t.chave_cifrada);
      itens.push({ ...itemDe('nfse_tomada', t), mes: () => mesDe(t.competencia),
        base: nomeSeguro(`NFS-e ${t.n_nfse || 's-n'} - ${chave}`),
        xml: async () => await repo.xmlTomada(p.id, t.id),
        pdf: async (xml) => {
          try { return await gerarDanfse(xml, { chave, marcaDagua: config.demo ? 'SIMULAÇÃO' : t.situacao === 'cancelada' ? 'CANCELADA' : null }); } catch (e) {
            // Sem a chave oficial guardada: a próxima busca na Receita procura a chave desta nota (ver fiscal/tomadas.js).
            if (e.codigo === 'CHAVE_FORA_DO_PADRAO') await repo.marcarChaveIrregular(p.id, t.id);
            throw e;
          }
        } });
    }
    // NF-e de entrada (recebidas).
    for (const d of await pendencias.lote(p.id, 'nfe_entrada', LOTE)) {
      const chave = decifrar(d.chave_cifrada);
      const numero = chave?.length === 44 ? String(Number(chave.slice(25, 34))) : 's-n';
      itens.push({ ...itemDe('nfe_entrada', d),
        mes: (xml) => mesDaEmissao(xml) || mesBrasilia(d.data_emissao || d.data_autorizacao) || 'sem-data',
        base: nomeSeguro(`NF-e ${numero} - ${chave}${/^procNFe/i.test(d.esquema) ? '' : ' - resumo'}`),
        // Nota completa que ainda não tinha o destinatário conferido: se for de terceiros, não é copiada (e sai da lista).
        xml: async () => { const r = await nfeRecebidas.xml(p, d.id); return r.terceiro ? null : r.xml; },
        pdf: async () => (await nfeRecebidas.pdf(p, d.id, { tentativas: 1, timeoutMs: 20_000 })).pdf,
        // Cancelada pelo emitente: o aviso vai no NOME de um arquivo ao lado (o XML e o DANFE continuam dizendo "autorizada").
        avisos: d.versao.endsWith('-cancelada') ? [() => avisoCancelamento(p.id, d.chave_indice)] : [] });
    }
    // NF-e, NFC-e, CT-e e NFCom emitidas pelo app.
    for (const [, origem, nome] of EMITIDAS_NA_SEFAZ) {
      for (const d of await pendencias.lote(p.id, origem, LOTE)) {
        const evento = async (nomeArquivo, qual) => ({ nome: nomeArquivo, corpo: (await dfe.xml(p, d.id, qual)).xml, tipo: 'application/xml' });
        itens.push({ ...itemDe(origem, d),
          mes: (xml) => mesDaEmissao(xml) || mesBrasilia(d.emitido_em) || 'sem-data',
          base: nomeSeguro(`${nome} ${d.serie}-${d.numero} - ${decifrar(d.chave_cifrada)}`),
          xml: async () => (await dfe.xml(p, d.id)).xml,
          pdf: async () => (await dfe.pdf(p, d.id)).pdf,
          // A última carta de correção substitui as anteriores: vai só ela.
          avisos: [...(d.situacao === 'cancelada' ? [() => evento('CANCELADA (evento).xml', { evento: true })] : []), ...(d.correcoes > 0 ? [() => evento('CARTA DE CORRECAO.xml', { correcao: d.correcoes })] : [])] });
      }
    }
    return itens;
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
      ON CONFLICT (prestador_id, origem, ref_id, arquivo) DO UPDATE SET situacao = EXCLUDED.situacao, bytes = EXCLUDED.bytes, enviado_em = EXCLUDED.enviado_em, tentativas = 0, proxima_em = NULL, erro_cifrado = NULL`,
    p.id, item.origem, item.refId, arquivo, item.versao, bytes, agora(), l.usuario_id, l.conectado_em);
    if (!r.changes) throw new ErroOneDrive('A conexão com o OneDrive mudou durante a cópia.', { parar: true });
  }
  // O arquivo que falhou espera cada vez mais (até um dia): nem trava os outros nem é pedido a cada rodada para sempre.
  // O motivo fica guardado (cifrado) para a tela dizer qual nota falhou e por quê.
  async function adiar(p, item, arquivo, motivo) {
    const r = await db.get(`INSERT INTO onedrive_envios (prestador_id, origem, ref_id, arquivo, enviado_em, tentativas, erro_cifrado) VALUES (?,?,?,?,?,1,?)
      ON CONFLICT (prestador_id, origem, ref_id, arquivo) DO UPDATE SET tentativas = onedrive_envios.tentativas + 1, erro_cifrado = EXCLUDED.erro_cifrado RETURNING tentativas`,
    p.id, item.origem, item.refId, arquivo, agora(), cifrar(String(motivo).slice(0, 500)));
    await db.run('UPDATE onedrive_envios SET proxima_em = ? WHERE prestador_id = ? AND origem = ? AND ref_id = ? AND arquivo = ?',
      proximaTentativa(r.tentativas), p.id, item.origem, item.refId, arquivo);
  }

  // Copia o que falta de uma conta, até o prazo: lote atrás de lote, empresa por empresa. Devolve contagens (sem nomes nem CNPJ).
  // `registrados`: arquivos que deixaram de faltar (é o que conta como progresso). `restantes`: ainda há o que copiar agora.
  async function exportarConta(usuarioId, { ateMs = Date.now() + 60_000, paralelo = PARALELO, parar = () => false } = {}) {
    const l = await linha(usuarioId);
    if (!l) throw new ErroApp(409, 'Conecte o OneDrive primeiro.');
    const r = { empresas: 0, arquivos: 0, registrados: 0, falhas: 0, restantes: false };
    if (!l.ativo) return { ...r, desligado: true };
    // Trava: uma cópia por conta de cada vez (mensagem repetida da fila, ou duas instâncias, não duplicam trabalho).
    const trava = await db.run('UPDATE onedrive_config SET exportando_ate = ? WHERE usuario_id = ? AND (exportando_ate IS NULL OR exportando_ate < ?)',
      new Date(Math.max(ateMs, Date.now()) + 60_000).toISOString(), usuarioId, agora());
    if (!trava.changes) return { ...r, emAndamento: true };
    let erroFinal = null;
    let esperarS = 0;
    let semDanfe = false; // a ACBr falhou nesta rodada: os DANFE ficam para depois, sem gastar o tempo das outras notas
    let danfesFalhos = 0; // seguidos, de notas diferentes
    let vezDoDanfe = Promise.resolve(); // os DANFE da ACBr são pedidos um por vez
    try {
      const sessao = await abrirSessao(l, Math.max(ateMs, Date.now()) + FOLGA_MS, paralelo);
      const raiz = l.pasta_raiz || 'Nota Sem Stress';
      const removidas = new Set(); // empresas apagadas durante a rodada
      const acabouTempo = () => Date.now() > ateMs || parar();
      const danfe = (item, xml) => {
        const minha = vezDoDanfe.then(async () => (semDanfe || acabouTempo() ? null : await item.pdf(xml)));
        vezDoDanfe = minha.then(() => { danfesFalhos = 0; }, (e) => { if (falhaGeralAcbr(e) || (e.motivo === 'comunicacao' && ++danfesFalhos >= DANFES_SEM_RESPOSTA)) semDanfe = true; });
        return minha;
      };
      // Copia o que falta de uma nota.
      const copiar = async (p, item) => {
        if (removidas.has(p.id)) return;
        const danfeAcbr = item.faltaPdf && item.origem === 'nfe_entrada';
        if (danfeAcbr && semDanfe && !item.faltaXml) return;
        let arquivo = item.faltaXml ? 'xml' : 'pdf';
        try {
          const xml = await item.xml();
          if (!xml) {
            if (item.origem === 'nfe_entrada') return; // de terceiros: já saiu da lista
            throw new Error('O XML desta nota não está guardado no app.');
          }
          const partes = [raiz, pastaDaEmpresa(p.nome, p.documento), PASTAS_TIPO[item.origem], item.mes(xml)];
          // O XML (o documento fiscal) primeiro: sem o PDF agora (ex.: ACBr fora do ar), só o PDF fica para depois.
          if (item.faltaXml) {
            // Antes de registrar o XML: se o aviso falhar, os dois são tentados de novo.
            for (const aviso of item.avisos ?? []) {
              const a = await aviso();
              await gravar(sessao, [...partes, `${item.base} - ${a.nome}`], Buffer.from(a.corpo, 'utf8'), a.tipo);
              r.arquivos++;
            }
            const corpo = Buffer.from(xml, 'utf8');
            await gravar(sessao, [...partes, `${item.base}.xml`], corpo, 'application/xml');
            await registrar(l, p, item, 'xml', corpo.length);
            r.arquivos++; r.registrados++;
          }
          if (item.faltaPdf) {
            arquivo = 'pdf';
            const pdf = danfeAcbr ? await danfe(item, xml) : await item.pdf(xml);
            if (!pdf) return; // os DANFE pararam nesta rodada
            await gravar(sessao, [...partes, `${item.base}.pdf`], pdf, 'application/pdf');
            await registrar(l, p, item, 'pdf', pdf.length);
            r.arquivos++; r.registrados++;
          }
        } catch (e) {
          if (e.parar) {
            if (e.doArquivo) { r.falhas++; await adiar(p, item, arquivo, mensagemDaFalha(e)); }
            throw interromper(sessao, e);
          }
          // Empresa removida enquanto a cópia rodava: nada a registrar; as outras seguem.
          if (!await db.get('SELECT 1 AS x FROM prestadores WHERE id = ?', p.id)) { removidas.add(p.id); return; }
          r.falhas++;
          const motivo = mensagemDaFalha(e);
          erroFinal ??= motivo;
          await adiar(p, item, arquivo, motivo);
        }
      };
      // Até `sessao.paralelo` notas ao mesmo tempo. Um problema da conta inteira para todas.
      const copiarTodas = async (pares) => {
        let i = 0; let erro = null;
        await Promise.all(Array.from({ length: Math.min(paralelo, pares.length) }, async (_, n) => {
          while (!erro && i < pares.length && n < sessao.paralelo && !acabouTempo()) {
            const [p, item] = pares[i++];
            try { await copiar(p, item); } catch (e) { erro ??= e; }
          }
        }));
        if (sessao.interrompida ?? erro) throw sessao.interrompida ?? erro;
      };
      // Rodízio: começa pela empresa depois da última atendida, para nenhuma ficar sempre no fim da fila. Só as que têm o que copiar.
      const comFalta = new Set((await pendencias.porEmpresa(usuarioId)).filter((x) => x.vencidos).map((x) => x.prestador_id));
      const ids = (await db.all('SELECT id FROM prestadores WHERE usuario_id = ? ORDER BY criado_em, id', usuarioId)).map((x) => x.id);
      const inicio = ids.indexOf(l.ultima_empresa_id) + 1;
      const jaFalharam = []; // vão por último, depois das notas novas de todas as empresas
      for (const id of [...ids.slice(inicio), ...ids.slice(0, inicio)].filter((x) => comFalta.has(x))) {
        if (acabouTempo()) break;
        const p = await repo.prestador(id);
        if (!p?.documento) continue;
        r.empresas++;
        // Sem os DANFE, a empresa não foi atendida por inteiro: a próxima rodada começa por ela.
        if (!semDanfe) await db.run('UPDATE onedrive_config SET ultima_empresa_id = ? WHERE usuario_id = ?', id, usuarioId);
        // Lote atrás de lote, até não vir nota que ainda não tenha sido vista (as que ficam para trás não travam o laço).
        const vistas = new Set();
        while (!acabouTempo() && !removidas.has(id)) {
          const novas = (await pendentesDaEmpresa(p)).filter((x) => { const k = `${x.origem}:${x.refId}:${x.versao}`; return !vistas.has(k) && vistas.add(k); });
          if (!novas.length) break;
          jaFalharam.push(...novas.filter((x) => x.jaFalhou).map((x) => [p, x]));
          await copiarTodas(novas.filter((x) => !x.jaFalhou).map((x) => [p, x]));
        }
      }
      await copiarTodas(jaFalharam);
    } catch (e) {
      erroFinal = mensagemDaFalha(e);
      esperarS = e.esperarS || 900; // sem prazo conhecido (ex.: o login da Microsoft não respondeu): a tela mostra o motivo e quando volta
      if (e.reconectar || e.extra?.codigo === 'ONEDRIVE_RECONECTAR') {
        erroFinal = 'A conexão com o OneDrive expirou ou foi desfeita. Conecte de novo em Conta › Salvar no OneDrive.';
        esperarS = 6 * 3600; // só a pessoa resolve: a rede de segurança confere de vez em quando, sem insistir
      }
      r.parou = true;
      r.esperarS = esperarS;
    } finally {
      await db.run(`UPDATE onedrive_config SET exportando_ate = NULL, ultima_exportacao_em = ?, ultimo_erro_cifrado = ?, ultimo_erro_em = ?, esperar_ate = ?, atualizado_em = ?
        WHERE usuario_id = ? AND conectado_em = ?`,
      agora(), erroFinal ? cifrar(String(erroFinal).slice(0, 500)) : null, erroFinal ? agora() : null, esperarS ? new Date(Date.now() + esperarS * 1000).toISOString() : null, agora(), usuarioId, l.conectado_em);
    }
    r.restantes = await pendencias.haVencidos(usuarioId);
    return r;
  }

  return { disponivel, estado, situacao, conectar, configurar, desconectar, liberarFalhas, exportarConta, contasComPendencia: pendencias.contasComPendencia,
    // Alguma conta ligada em espera por erro, com mensagem na fila ou copiando agora?
    haEmAberto: async () => !!await db.get('SELECT 1 AS x FROM onedrive_config WHERE ativo = 1 AND (esperar_ate > ? OR na_fila_ate > ? OR exportando_ate > ?) LIMIT 1', agora(), agora(), agora()) };
}
