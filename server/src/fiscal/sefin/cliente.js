// Cliente HTTP da Sefin Nacional (API do Emissor Público Nacional), com TLS
// mútuo usando o certificado A1 do emitente. Cada resposta é classificada de
// forma conservadora: só dizemos "emitida" com chave de acesso oficial, e
// qualquer dúvida sobre o processamento vira "incerta" (consultar antes de reenviar).
import https from 'node:https';
import { gzipSync, gunzipSync } from 'node:zlib';

const gz64 = (txt) => gzipSync(Buffer.from(txt, 'utf8')).toString('base64');
const ungz64 = (b64) => gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');

// XML do ADN: GZip + Base64; tolera Base64 simples e XML em texto.
export function lerArquivoXml(valor) {
  if (typeof valor !== 'string' || !valor.trim()) return null;
  const t = valor.trim();
  if (t.startsWith('<')) return t;
  const bruto = Buffer.from(t, 'base64');
  try { return gunzipSync(bruto).toString('utf8'); } catch { /* não é gzip */ }
  const txt = bruto.toString('utf8').replace(/^\uFEFF/, '').trim();
  return txt.startsWith('<') ? txt : null;
}

// Evento só vale com o XML dele: desta chave, do tipo pedido e inteiro. Um 2xx qualquer (página de
// manutenção, corpo vazio) não prova que o evento existe. Aceita os nomes de campo e o formato do ADN.
function xmlEventoValido(corpo, chave, tipo) {
  const xml = lerArquivoXml(pegar(corpo, 'eventoXmlGZipB64', 'EventoXmlGZipB64', 'arquivoXml', 'ArquivoXml'));
  return xml && new RegExp(`<(\\w+:)?chNFSe>${chave}<`).test(xml) && new RegExp(`<(\\w+:)?e${tipo}[\\s>/]`).test(xml)
    && /<\/(\w+:)?(evento|pedRegEvento)\s*>\s*$/.test(xml) ? xml : null;
}

const PRAZO_CONVENIO_MS = 6_000;

// Erros de rede que garantem que a requisição não foi processada.
const ANTES_DO_ENVIO = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

function pegar(obj, ...chaves) {
  for (const k of chaves) if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
}

export function lerMensagens(corpo) {
  const lista = pegar(corpo, 'erros', 'Erros', 'erro', 'Erro') ?? [];
  return (Array.isArray(lista) ? lista : [lista]).map((m) => ({
    codigo: String(pegar(m, 'codigo', 'Codigo') ?? 'SEM_CODIGO'),
    descricao: String(pegar(m, 'descricao', 'Descricao') ?? ''),
    complemento: pegar(m, 'complemento', 'Complemento') ?? null,
  })).filter((m) => m.codigo !== 'SEM_CODIGO' || m.descricao);
}

// XML da NFS-e só é aceito inteiro e da chave pedida (fecha </NFSe> e traz Id="NFS<chave>").
function xmlNfseValido(xmlB64, chave) {
  let xml;
  try { xml = ungz64(xmlB64); } catch { return null; }
  if (typeof xml !== 'string' || !/<\/(?:\w+:)?NFSe>\s*$/.test(xml.trim()) || !xml.includes(`Id="NFS${chave}"`)) return null;
  return xml;
}

export function criarClienteSefin({ baseUrl, baseParametros, baseAdn, rotasParametros = {}, chavePem, certPem, cadeiaPem = [], ca, timeoutMs = 30_000 }) {
  const agente = new https.Agent({ key: chavePem, cert: [certPem, ...cadeiaPem].join('\n'), ca, keepAlive: true, maxSockets: 4 });
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);

  const baseDistribuicao = baseAdn ? new URL(baseAdn.endsWith('/') ? baseAdn : `${baseAdn}/`) : null;
  const baseParam = baseParametros ? new URL(baseParametros.endsWith('/') ? baseParametros : `${baseParametros}/`) : null;
  const rota = (modelo, valores) => modelo.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(valores[k] ?? ''));

  // `prazoMs`: tempo total da chamada (conexão + resposta). O `timeout` do Node conta só inatividade, em cada fase.
  function requisitar(metodo, caminho, corpo, raiz = base, prazoMs = null) {
    return new Promise((concluir) => {
      let relogio = null;
      const resolve = (r) => { clearTimeout(relogio); concluir(r); };
      const url = new URL(caminho.replace(/^\//, ''), raiz);
      const dados = corpo ? Buffer.from(JSON.stringify(corpo)) : null;
      let conectado = false;
      const inicio = Date.now();
      const req = https.request(url, {
        method: metodo,
        agent: agente,
        headers: { Accept: 'application/json', ...(dados ? { 'Content-Type': 'application/json', 'Content-Length': dados.length } : {}) },
        timeout: timeoutMs,
      }, (res) => {
        const partes = [];
        res.on('data', (c) => partes.push(c));
        res.on('end', () => {
          const texto = Buffer.concat(partes).toString('utf8');
          let json = null;
          try { json = texto ? JSON.parse(texto) : null; } catch { /* corpo não-JSON */ }
          resolve({ status: res.statusCode, json, texto, ms: Date.now() - inicio });
        });
        res.on('error', (e) => resolve({ erroRede: e, conectado: true, ms: Date.now() - inicio }));
      });
      req.on('socket', (s) => {
        if (!s.connecting && s.encrypted) conectado = true; // socket reaproveitado (keep-alive)
        // Só na conexão nova: no keep-alive o mesmo socket volta a cada chamada e acumularia ouvintes.
        else s.once('secureConnect', () => { conectado = true; });
      });
      if (prazoMs) relogio = setTimeout(() => req.destroy(Object.assign(new Error('Tempo de resposta esgotado'), { code: 'ETIMEDOUT' })), prazoMs);
      req.on('timeout', () => req.destroy(Object.assign(new Error('Tempo de resposta esgotado'), { code: 'ETIMEDOUT' })));
      req.on('error', (e) => resolve({ erroRede: e, conectado, ms: Date.now() - inicio }));
      if (dados) req.write(dados);
      req.end();
    });
  }

  return {
    /** POST /nfse — envia a DPS assinada (GZip + Base64). */
    async enviarDps(xmlAssinado) {
      const r = await requisitar('POST', '/nfse', { dpsXmlGZipB64: gz64(xmlAssinado) });
      const base = { http: r.status ?? null, ms: r.ms };
      if (r.erroRede) {
        const certo = !r.conectado && (ANTES_DO_ENVIO.has(r.erroRede.code) || /SSL|TLS|CERT|EPROTO/i.test(`${r.erroRede.code} ${r.erroRede.message}`));
        return certo
          ? { ...base, tipo: 'nao_enviada', motivo: 'conexao', detalhe: r.erroRede.code || r.erroRede.message }
          : { ...base, tipo: 'incerta', motivo: 'rede', detalhe: r.erroRede.code || r.erroRede.message };
      }
      const chave = pegar(r.json, 'chaveAcesso', 'ChaveAcesso');
      const xmlB64 = pegar(r.json, 'nfseXmlGZipB64', 'NfseXmlGZipB64');
      if (r.status >= 200 && r.status < 300) {
        if (chave && xmlB64) {
          // XML ilegível ou truncado não vira "oficial": a nota segue como incerta e é consultada de novo.
          const nfseXml = xmlNfseValido(xmlB64, String(chave));
          if (!nfseXml) return { ...base, tipo: 'incerta', motivo: 'resposta_incompleta', chaveAcesso: String(chave) };
          return { ...base, tipo: 'emitida', chaveAcesso: String(chave), nfseXml, alertas: lerMensagens({ erros: pegar(r.json, 'alertas', 'Alertas') ?? [] }) };
        }
        return { ...base, tipo: 'incerta', motivo: 'resposta_incompleta' };
      }
      if (r.status === 401 || r.status === 403) return { ...base, tipo: 'nao_enviada', motivo: 'autorizacao' };
      if (r.status === 429) return { ...base, tipo: 'nao_enviada', motivo: 'limite' };
      if (r.status >= 400 && r.status < 500) {
        const erros = lerMensagens(r.json);
        if (!erros.length) return { ...base, tipo: 'nao_enviada', motivo: 'requisicao', detalhe: r.texto?.slice(0, 300) };
        if (erros.some((e) => e.codigo === 'E0014')) return { ...base, tipo: 'duplicada', erros };
        return { ...base, tipo: 'rejeitada', erros };
      }
      return { ...base, tipo: 'incerta', motivo: `http_${r.status}` };
    },

    /**
     * POST /nfse/{chaveAcesso}/eventos — registra um evento da NFS-e (ex.: cancelamento e101101). O pedido vai
     * assinado, em GZip + Base64. Resposta com o XML do evento = registrado; erros oficiais = recusado;
     * rede ou resposta estranha = incerto (confirme com consultarEvento antes de pedir de novo).
     */
    async registrarEvento(chaveAcesso, xmlAssinado) {
      const r = await requisitar('POST', `/nfse/${encodeURIComponent(chaveAcesso)}/eventos`, { pedidoRegistroEventoXmlGZipB64: gz64(xmlAssinado) });
      const base = { http: r.status ?? null, ms: r.ms };
      if (r.erroRede) {
        const certo = !r.conectado && (ANTES_DO_ENVIO.has(r.erroRede.code) || /SSL|TLS|CERT|EPROTO/i.test(`${r.erroRede.code} ${r.erroRede.message}`));
        return { ...base, tipo: certo ? 'nao_enviado' : 'incerto', motivo: certo ? 'conexao' : 'rede', detalhe: r.erroRede.code || r.erroRede.message };
      }
      if (r.status >= 200 && r.status < 300) {
        const eventoXml = xmlEventoValido(r.json, chaveAcesso, '101101');
        return eventoXml ? { ...base, tipo: 'registrado', eventoXml } : { ...base, tipo: 'incerto', motivo: 'resposta_incompleta' };
      }
      if (r.status === 401 || r.status === 403) return { ...base, tipo: 'nao_enviado', motivo: 'autorizacao' };
      if (r.status === 429) return { ...base, tipo: 'nao_enviado', motivo: 'limite' };
      if (r.status >= 400 && r.status < 500) {
        const erros = lerMensagens(r.json);
        return erros.length ? { ...base, tipo: 'recusado', erros } : { ...base, tipo: 'nao_enviado', motivo: 'requisicao', detalhe: r.texto?.slice(0, 300) };
      }
      return { ...base, tipo: 'incerto', motivo: `http_${r.status}` };
    },

    /** GET /nfse/{chaveAcesso}/eventos/{tipoEvento}/{numSeqEvento} — o evento já foi registrado? */
    async consultarEvento(chaveAcesso, tipoEvento, numSeq = 1) {
      const r = await requisitar('GET', `/nfse/${encodeURIComponent(chaveAcesso)}/eventos/${encodeURIComponent(tipoEvento)}/${encodeURIComponent(numSeq)}`);
      const base = { http: r.status ?? null, ms: r.ms };
      if (r.erroRede) return { ...base, tipo: 'falha', detalhe: r.erroRede.code || r.erroRede.message };
      if (r.status === 200) {
        const eventoXml = xmlEventoValido(r.json, chaveAcesso, tipoEvento);
        return eventoXml ? { ...base, tipo: 'encontrado', eventoXml } : { ...base, tipo: 'falha', detalhe: 'resposta_incompleta' };
      }
      if (r.status === 404) return { ...base, tipo: 'nao_encontrado' };
      return { ...base, tipo: 'falha', detalhe: `http_${r.status}` };
    },

    /** GET /dps/{id} — descobre se a DPS já gerou NFS-e (retorna a chave). */
    async consultarDps(idDps) {
      const r = await requisitar('GET', `/dps/${encodeURIComponent(idDps)}`);
      const base = { http: r.status ?? null, ms: r.ms };
      if (r.erroRede) return { ...base, tipo: 'falha', detalhe: r.erroRede.code || r.erroRede.message };
      const chave = pegar(r.json, 'chaveAcesso', 'ChaveAcesso');
      if (r.status === 200 && chave) return { ...base, tipo: 'encontrada', chaveAcesso: String(chave) };
      if (r.status === 404) return { ...base, tipo: 'nao_encontrada' };
      return { ...base, tipo: 'falha', detalhe: `http_${r.status}` };
    },

    /** GET /nfse/{chaveAcesso} — XML oficial da NFS-e. */
    async consultarNfse(chaveAcesso) {
      const r = await requisitar('GET', `/nfse/${encodeURIComponent(chaveAcesso)}`);
      const base = { http: r.status ?? null, ms: r.ms };
      if (r.erroRede) return { ...base, tipo: 'falha', detalhe: r.erroRede.code || r.erroRede.message };
      const xmlB64 = pegar(r.json, 'nfseXmlGZipB64', 'NfseXmlGZipB64');
      if (r.status === 200 && xmlB64) {
        // Resposta corrompida (gzip/base64 inválido, XML truncado ou de outra nota) é falha da Receita, não erro 500 do app.
        const nfseXml = xmlNfseValido(xmlB64, chaveAcesso);
        return nfseXml ? { ...base, tipo: 'ok', nfseXml } : { ...base, tipo: 'falha', detalhe: 'xml_corrompido' };
      }
      if (r.status === 404) return { ...base, tipo: 'nao_encontrada' };
      return { ...base, tipo: 'falha', detalhe: `http_${r.status}` };
    },

    /**
     * Parâmetros municipais — convênio do município com o Sistema Nacional.
     * 'ativo' só quando há parâmetros de convênio; 404/mensagem = 'inexistente';
     * qualquer falha de rede ou formato inesperado = 'desconhecido' (nunca supomos).
     */
    async consultarConvenio(municipio) {
      // Rota oficial (Manual dos Contribuintes, API do Emissor Público Nacional): GET /parametros_municipais/{codigoMunicipio}/convenio,
      // na Sefin Nacional. As demais são alternativas para o caso de a Receita servir a API no host de parametrização do ADN.
      const candidatas = [
        [base, `/parametros_municipais/${encodeURIComponent(municipio)}/convenio`],
        ...(baseParam ? [[baseParam, `/parametros_municipais/${encodeURIComponent(municipio)}/convenio`],
          [baseParam, rota(rotasParametros.convenio || '/{municipio}/convenio', { municipio })]] : []),
      ];
      const tentativas = [];
      let ultima = { http: null, ms: 0 };
      // Consulta informativa, feita com a pessoa esperando a tela: as rotas dividem um prazo curto.
      const ate = Date.now() + Math.min(PRAZO_CONVENIO_MS, timeoutMs);
      for (const [raiz, caminho] of candidatas) {
        const resta = ate - Date.now();
        if (resta < 200) { tentativas.push('prazo'); break; }
        const r = await requisitar('GET', caminho, undefined, raiz, resta);
        ultima = { http: r.status ?? null, ms: r.ms };
        if (r.erroRede) { tentativas.push(r.erroRede.code || 'rede'); continue; }
        tentativas.push(`http_${r.status}`);
        const p = pegar(r.json, 'parametrosConvenio', 'ParametrosConvenio');
        if (r.status === 200 && p) {
          const adere = pegar(p, 'aderenteEmissorNacional', 'AderenteEmissorNacional');
          return { ...ultima, situacao: 'ativo', aderenteEmissorNacional: adere === undefined ? null : String(adere) === '1', tipoConvenio: String(pegar(p, 'tipoConvenio', 'tipoConvenioDeserializationSetter') ?? '') || null };
        }
        // Só a resposta EXPLÍCITA da Receita diz que não há convênio. Um 404 sem mensagem é rota inexistente: tenta a próxima.
        const mensagem = pegar(r.json, 'mensagem', 'Mensagem');
        if ([200, 400, 404].includes(r.status) && mensagem) return { ...ultima, situacao: 'inexistente', mensagem };
      }
      return { ...ultima, situacao: 'desconhecido', motivo: tentativas.join(',') || 'sem_endereco' };
    },

    /**
     * ADN — distribuição de DF-e por NSU (GET /contribuintes/DFe/{NSU}): devolve em
     * lotes de até 50 os documentos em que o CNPJ do certificado é parte (notas
     * recebidas como tomador, eventos de cancelamento etc.). ArquivoXml vem em
     * GZip + Base64. Formato a confirmar na produção restrita.
     */
    async distribuirDfe(nsu, cnpjConsulta) {
      if (!baseDistribuicao) return { tipo: 'falha', detalhe: 'sem_endereco' };
      const qs = new URLSearchParams({ lote: 'true', ...(cnpjConsulta ? { cnpjConsulta } : {}) });
      const r = await requisitar('GET', `/contribuintes/DFe/${Number(nsu) || 0}?${qs}`, undefined, baseDistribuicao);
      const base = { http: r.status ?? null, ms: r.ms };
      if (r.erroRede) return { ...base, tipo: 'falha', detalhe: r.erroRede.code || r.erroRede.message };
      const status = String(pegar(r.json, 'StatusProcessamento', 'statusProcessamento') ?? '');
      const lote = pegar(r.json, 'LoteDFe', 'loteDFe', 'loteDfe');
      // "Nada a entregar" precisa vir no formato do ADN: um 404 de rota errada (HTML, vazio) é falha, não fila vazia.
      const vazioDoAdn = r.status === 404 && !lerMensagens(r.json).length
        && pegar(r.json, 'StatusProcessamento', 'statusProcessamento', 'LoteDFe', 'loteDFe', 'loteDfe', 'TipoAmbiente', 'tipoAmbiente', 'DataHoraProcessamento', 'dataHoraProcessamento') !== undefined;
      if (/NENHUM_DOCUMENTO/i.test(status) || vazioDoAdn) return { ...base, tipo: 'ok', documentos: [] };
      if (r.status === 200 && Array.isArray(lote)) {
        return {
          ...base, tipo: 'ok',
          documentos: lote.map((d) => ({
            nsu: Number(pegar(d, 'NSU', 'nsu')),
            chaveAcesso: pegar(d, 'ChaveAcesso', 'chaveAcesso') ? String(pegar(d, 'ChaveAcesso', 'chaveAcesso')) : null,
            tipoDocumento: String(pegar(d, 'TipoDocumento', 'tipoDocumento') ?? '').toUpperCase(),
            tipoEvento: pegar(d, 'TipoEvento', 'tipoEvento') ?? null,
            xml: lerArquivoXml(pegar(d, 'ArquivoXml', 'arquivoXml')),
          })).filter((d) => Number.isSafeInteger(d.nsu) && d.nsu >= 0),
        };
      }
      return { ...base, tipo: 'falha', erros: lerMensagens(r.json), detalhe: `http_${r.status}`, corpo: String(r.texto || '').slice(0, 300) };
    },

    fechar: () => agente.destroy(),
  };
}
