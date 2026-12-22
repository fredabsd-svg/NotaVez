// ACBr API SIMULADA para os testes: um `fetch` que responde como a ACBr (token OAuth2, cadastro da empresa, certificado,
// configuração da distribuição, documentos por NSU, XML, DANFE e manifestações). Nada sai para a internet.
// Permite simular falhas: queda de rede num POST (resultado incerto), 429, 402 e 5xx.

const AUTH = 'https://auth.acbr.simulada/token';
const API = 'https://api.acbr.simulada';

// Chave de acesso de NF-e válida (DV módulo 11) a partir de UF, ano/mês, CNPJ do emitente e número.
export function chaveNfe({ uf = '35', aamm = '2612', cnpj = '11444777000161', numero = 1, codigo = 12345678 }) {
  const base = `${uf}${aamm}${cnpj}55001${String(numero).padStart(9, '0')}1${String(codigo).padStart(8, '0')}`;
  let soma = 0; let peso = 2;
  for (let i = base.length - 1; i >= 0; i--) { soma += (base.charCodeAt(i) - 48) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const resto = soma % 11;
  return base + (resto < 2 ? 0 : 11 - resto);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function criarAcbrSimulada() {
  const estado = {
    tokens: 0, chamadas: [], empresas: new Map(), certificados: new Map(), configuracoes: new Map(),
    documentos: [], manifestacoes: [], distribuicoes: [], nsu: 0, seq: 0, falhas: [],
  };
  const id = (p) => `${p}_${(++estado.seq).toString(36).padStart(6, '0')}`;

  // Uma NF-e recebida (resumo resNFe) pela empresa destinatária.
  function novaNota(destinatario, { emitente = '11444777000161', nome = 'FORNECEDOR FICTICIO LTDA', valor = 1500, numero = estado.seq + 1, autorizadaEm = new Date(), emitidaEm } = {}) {
    const chave = chaveNfe({ cnpj: emitente, numero });
    const dhRecbto = new Date(autorizadaEm).toISOString();
    const dhEmi = new Date(emitidaEm || new Date(new Date(autorizadaEm).getTime() - 3600_000)).toISOString();
    const xml = `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${chave}</chNFe><CNPJ>${emitente}</CNPJ><xNome>${esc(nome)}</xNome>`
      + `<IE>123456789</IE><dhEmi>${dhEmi}</dhEmi><tpNF>1</tpNF><vNF>${Number(valor).toFixed(2)}</vNF><digVal>abc=</digVal><dhRecbto>${dhRecbto}</dhRecbto>`
      + `<nProt>135260000000${String(numero).padStart(3, '0')}</nProt><cSitNFe>1</cSitNFe></resNFe>`;
    const doc = {
      id: id('doc'), nsu: ++estado.nsu, schema: 'resNFe_v1.01', tipo_documento: 'nota', chave_acesso: chave, resumo: true, data_recebimento: dhRecbto,
      numero_protocolo: `135260000000${String(numero).padStart(3, '0')}`, tipo_nfe: 1, valor_nfe: Number(valor), digest_value: 'abc=',
      emitente_cpf_cnpj: emitente, emitente_nome_razao_social: nome, emitente_inscricao_estadual: '123456789', created_at: new Date().toISOString(),
      _destinatario: destinatario, _xml: xml, _ambiente: 'producao', _numero: numero, _emitidaEm: dhEmi,
    };
    estado.documentos.push(doc);
    return doc;
  }

  // NF-e completa (procNFe), disponível depois da Ciência ou da Confirmação.
  function notaCompleta(resumo) {
    const xml = `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${resumo.chave_acesso}" versao="4.00"><ide><nNF>${resumo._numero}</nNF>`
      + `<serie>1</serie><dhEmi>${resumo._emitidaEm}</dhEmi><tpNF>1</tpNF></ide><emit><CNPJ>${resumo.emitente_cpf_cnpj}</CNPJ><xNome>${esc(resumo.emitente_nome_razao_social)}</xNome>`
      + `<IE>123456789</IE></emit><dest><CNPJ>${resumo._destinatario}</CNPJ></dest><total><ICMSTot><vNF>${resumo.valor_nfe.toFixed(2)}</vNF></ICMSTot></total></infNFe></NFe>`
      + `<protNFe versao="4.00"><infProt><chNFe>${resumo.chave_acesso}</chNFe><dhRecbto>${resumo.data_recebimento}</dhRecbto><nProt>${resumo.numero_protocolo}</nProt>`
      + `<digVal>abc=</digVal></infProt></protNFe></nfeProc>`;
    const doc = { ...resumo, id: id('doc'), nsu: ++estado.nsu, schema: 'procNFe_v4.00', resumo: false, _xml: xml, created_at: new Date().toISOString() };
    estado.documentos.push(doc);
    return doc;
  }

  // Evento do emitente (ex.: 110111 cancelamento) ou da manifestação registrada.
  function evento(nota, tipo, { seq = 1 } = {}) {
    const agora = new Date().toISOString();
    const xml = `<procEventoNFe versao="1.00"><evento><infEvento><chNFe>${nota.chave_acesso}</chNFe><CNPJ>${nota.emitente_cpf_cnpj}</CNPJ><dhEvento>${agora}</dhEvento>`
      + `<tpEvento>${tipo}</tpEvento><nSeqEvento>${seq}</nSeqEvento></infEvento></evento><retEvento><infEvento><nProt>13526000000${estado.seq}</nProt>`
      + `<dhRegEvento>${agora}</dhRegEvento></infEvento></retEvento></procEventoNFe>`;
    const doc = { id: id('doc'), nsu: ++estado.nsu, schema: 'procEventoNFe_v1.00', tipo_documento: 'evento', chave_acesso: nota.chave_acesso, resumo: false,
      tipo_evento: tipo, numero_sequencial: seq, data_evento: agora, data_recebimento: agora, created_at: agora, _destinatario: nota._destinatario, _xml: xml, _ambiente: 'producao' };
    estado.documentos.push(doc);
    return doc;
  }

  const json = (corpo, status = 200, headers = {}) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const publico = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith('_')));

  async function fetch(url, opcoes = {}) {
    const u = new URL(String(url));
    const metodo = (opcoes.method || 'GET').toUpperCase();
    const corpo = typeof opcoes.body === 'string' ? (() => { try { return JSON.parse(opcoes.body); } catch { return opcoes.body; } })() : opcoes.body;
    estado.chamadas.push({ metodo, caminho: u.pathname, query: Object.fromEntries(u.searchParams), corpo });
    // Falhas programadas: { quando: (metodo, caminho) => bool, tipo: 'rede' | número do status }.
    const i = estado.falhas.findIndex((f) => f.quando(metodo, u.pathname));
    if (i >= 0) {
      const f = estado.falhas[i];
      if (!f.sempre) estado.falhas.splice(i, 1);
      if (f.antes) f.antes();
      if (f.tipo === 'rede') throw new TypeError('fetch failed');
      return json({ error: { message: `Falha simulada ${f.tipo}` } }, f.tipo, f.tipo === 429 ? { 'Retry-After': f.sempre ? '60' : '0' } : {});
    }
    if (u.href === AUTH) { estado.tokens++; return json({ access_token: `tok-${estado.tokens}`, expires_in: 2_592_000 }); }
    const auth = opcoes.headers?.Authorization || opcoes.headers?.authorization;
    if (!/^Bearer tok-\d+$/.test(auth || '')) return json({ error: 'unauthorized' }, 401);
    const p = u.pathname;
    const q = u.searchParams;
    let m;
    if ((m = p.match(/^\/empresas\/(\w+)$/)) && metodo === 'GET') return estado.empresas.has(m[1]) ? json(estado.empresas.get(m[1])) : json({ error: { message: 'Empresa não encontrada' } }, 404);
    if (p === '/empresas' && metodo === 'POST') { estado.empresas.set(corpo.cpf_cnpj, corpo); return json(corpo, 201); }
    if ((m = p.match(/^\/empresas\/(\w+)$/)) && metodo === 'PUT') { estado.empresas.set(m[1], corpo); return json(corpo); }
    if ((m = p.match(/^\/empresas\/(\w+)\/certificado$/)) && metodo === 'PUT') { estado.certificados.set(m[1], corpo); return json({ serial_number: '1', cpf_cnpj: m[1] }); }
    if ((m = p.match(/^\/empresas\/(\w+)\/distnfe$/)) && metodo === 'PUT') { estado.configuracoes.set(m[1], corpo); return json(corpo); }
    if (p === '/distribuicao/nfe/documentos' && metodo === 'GET') {
      const cnpj = q.get('cpf_cnpj');
      const desde = Number(q.get('dist_nsu') || 0);
      const top = Number(q.get('$top') || 50);
      const pular = Number(q.get('$skip') || 0);
      const lista = estado.documentos.filter((d) => d._destinatario === cnpj && (!desde || d.nsu > desde)).sort((a, b) => (q.get('dist_nsu') ? a.nsu - b.nsu : b.nsu - a.nsu));
      return json({ '@count': lista.length, data: lista.slice(pular, pular + top).map(publico) });
    }
    if ((m = p.match(/^\/distribuicao\/nfe\/documentos\/([\w-]+)\/(xml|pdf)$/))) {
      const d = estado.documentos.find((x) => x.id === m[1]);
      if (!d) return json({ error: { message: 'Documento não encontrado' } }, 404);
      if (m[2] === 'xml') return new Response(d._xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
      if (!/^procNFe/.test(d.schema)) return json({ error: { message: 'DANFE só para NF-e completa' } }, 400);
      return new Response(Buffer.from(`%PDF-1.4\n% DANFE ${d.chave_acesso}\n%%EOF`), { status: 200, headers: { 'Content-Type': 'application/pdf' } });
    }
    if (p === '/distribuicao/nfe/manifestacoes' && metodo === 'GET') {
      const lista = estado.manifestacoes.filter((x) => x.cpf_cnpj_autor === q.get('cpf_cnpj'));
      const top = Number(q.get('$top') || 50); const pular = Number(q.get('$skip') || 0);
      return json({ data: lista.slice(pular, pular + top) });
    }
    if (p === '/distribuicao/nfe/manifestacoes' && metodo === 'POST') {
      const nota = estado.documentos.find((d) => d.chave_acesso === corpo.chave_acesso && d.tipo_documento === 'nota');
      const registro = { id: id('man'), created_at: new Date().toISOString(), ambiente: corpo.ambiente, status: estado.manifestacaoPendente ? 'pendente' : 'registrado',
        cpf_cnpj_autor: corpo.cpf_cnpj, chave_acesso: corpo.chave_acesso, tipo_evento: corpo.tipo_evento, justificativa: corpo.justificativa,
        codigo_status: 135, motivo_status: 'Evento registrado e vinculado a NF-e', numero_protocolo: `9352600000${estado.seq}`, data_registro: new Date().toISOString() };
      estado.manifestacoes.push(registro);
      if (nota && registro.status === 'registrado') {
        evento(nota, corpo.tipo_evento);
        // Ciência ou confirmação liberam a NF-e completa.
        if (['210210', '210200'].includes(corpo.tipo_evento) && !estado.documentos.some((d) => d.chave_acesso === nota.chave_acesso && d.schema.startsWith('procNFe'))) notaCompleta(nota);
      }
      return json(registro);
    }
    if ((m = p.match(/^\/distribuicao\/nfe\/manifestacoes\/([\w-]+)$/))) {
      const r = estado.manifestacoes.find((x) => x.id === m[1]);
      return r ? json(r) : json({ error: { message: 'Não encontrada' } }, 404);
    }
    if (p === '/distribuicao/nfe' && metodo === 'GET') return json({ data: estado.distribuicoes.filter((d) => d._cnpj === q.get('cpf_cnpj')).map(publico) });
    if (p === '/distribuicao/nfe' && metodo === 'POST') {
      const novos = estado.documentos.filter((d) => d._destinatario === corpo.cpf_cnpj && (!corpo.dist_nsu || d.nsu > corpo.dist_nsu));
      const dist = { id: id('dist'), status: 'concluido', ambiente: corpo.ambiente, tipo_consulta: corpo.tipo_consulta, codigo_status: novos.length ? 138 : 137,
        motivo_status: novos.length ? 'Documento localizado' : 'Nenhum documento localizado', ultimo_nsu: estado.nsu, max_nsu: estado.nsu,
        documentos: novos.map(publico), _cnpj: corpo.cpf_cnpj };
      estado.distribuicoes.push(dist);
      return json(publico(dist));
    }
    if ((m = p.match(/^\/distribuicao\/nfe\/([\w-]+)$/))) {
      const d = estado.distribuicoes.find((x) => x.id === m[1]);
      return d ? json(publico(d)) : json({ error: { message: 'Não encontrada' } }, 404);
    }
    return json({ error: { message: `Rota simulada inexistente: ${metodo} ${p}` } }, 404);
  }

  return {
    fetch, estado, novaNota, notaCompleta, evento,
    falhar: (quando, tipo, antes) => estado.falhas.push({ quando, tipo, antes }),
    // Falha que se repete até ser desfeita (chame a função devolvida).
    falharSempre: (quando, tipo) => { const f = { quando, tipo, sempre: true }; estado.falhas.push(f); return () => estado.falhas.splice(estado.falhas.indexOf(f), 1); },
    env: { ACBR_CLIENT_ID: 'cliente-teste', ACBR_CLIENT_SECRET: 'segredo-teste', ACBR_AUTH_URL: AUTH, ACBR_API_URL: API },
  };
}
