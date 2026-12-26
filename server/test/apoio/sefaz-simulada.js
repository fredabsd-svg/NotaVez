// SEFAZ (Ambiente Nacional) SIMULADA para os testes: NFeDistribuicaoDFe e NFeRecepcaoEvento4 em SOAP, com TLS mútuo. Aplica as
// regras de uso da NT 2014.002 (espera de 1 hora, sequência do NSU, 20 consultas pontuais por hora) e confere a assinatura
// do evento. Nada sai para a internet. O relógio dela anda com `estado.adiantar(ms)`.
import https from 'node:https';
import { gzipSync } from 'node:zlib';
import { conferirAssinatura } from '../../src/fiscal/assinatura.js';
import { certServidor } from './certificado-teste.js';
import { esc, nfeXml } from './nfe-xml.js';

const HORA = 3600_000;
const NS = 'http://www.portalfiscal.inf.br/nfe';
const tag = (xml, nome) => xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([^<]*)</${nome}>`))?.[1];
const nsu15 = (n) => String(n).padStart(15, '0');

export async function iniciarSefazSimulada({ caPem, caChavePem }) {
  let relogio = 0;
  const filas = new Map(); // CNPJ → { docs: [{ nsu, esquema, xml, chave }], ultimo, esperaAte, bloqueadoAte, pontuais: [] }
  const notas = new Map(); // chave → { destinatario, xml completo, resumo }
  const eventos = new Map(); // Id do evento → { protocolo, em }
  const estado = {
    pedidos: [], eventosRecebidos: [],
    falhas: [], // próximo pedido: 'timeout_sem_processar' | 'timeout_apos_processar' | 'erro500' | 'paralisado' | { cStat, motivo }
    adiantar: (ms) => { relogio += ms; }, agora: () => Date.now() + relogio,
    fila: (cnpj) => { if (!filas.has(cnpj)) filas.set(cnpj, { docs: [], ultimo: 0, esperaAte: 0, bloqueadoAte: 0, pontuais: [] }); return filas.get(cnpj); },
  };
  const entrar = (cnpj, esquema, xml, chave) => { const f = estado.fila(cnpj); const nsu = (f.docs.at(-1)?.nsu ?? 0) + 1; f.docs.push({ nsu, esquema, xml, chave }); return nsu; };

  // Uma NF-e autorizada contra o destinatário: na fila dele entra só o resumo.
  function novaNota(destinatario, { numero = notas.size + 1, nome = 'FORNECEDOR FICTICIO LTDA', autorizadaEm = new Date(estado.agora()), completa = false, ...resto } = {}) {
    const em = new Date(autorizadaEm).toISOString();
    const protocolo = `1352600000${String(numero).padStart(5, '0')}`;
    const { chave, xml } = nfeXml({ destinatario, numero, nomeEmitente: nome, autorizadaEm: em, protocolo, ...resto });
    const resumo = `<resNFe xmlns="${NS}" versao="1.01"><chNFe>${chave}</chNFe><CNPJ>${tag(xml, 'CNPJ')}</CNPJ><xNome>${esc(nome)}</xNome><IE>123456789012</IE><dhEmi>${em}</dhEmi>`
      + `<tpNF>1</tpNF><vNF>${tag(xml, 'vNF')}</vNF><digVal>abc=</digVal><dhRecbto>${em}</dhRecbto><nProt>${protocolo}</nProt><cSitNFe>1</cSitNFe></resNFe>`;
    notas.set(chave, { destinatario, xml });
    entrar(destinatario, completa ? 'procNFe_v4.00.xsd' : 'resNFe_v1.01.xsd', completa ? xml : resumo, chave);
    return { chave, xml, resumo };
  }
  function cancelar(chave) {
    const n = notas.get(chave); const em = new Date(estado.agora()).toISOString();
    entrar(n.destinatario, 'procEventoNFe_v1.00.xsd', `<procEventoNFe xmlns="${NS}" versao="1.00"><evento versao="1.00"><infEvento Id="ID110111${chave}01"><CNPJ>11222333000181</CNPJ><chNFe>${chave}</chNFe><dhEvento>${em}</dhEvento>`
      + `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento></infEvento></evento><retEvento versao="1.00"><infEvento><dhRegEvento>${em}</dhRegEvento><nProt>135260000099999</nProt></infEvento></retEvento></procEventoNFe>`, chave);
  }

  const retDist = (cStat, motivo, { ult = 0, max = 0, docs = null } = {}) => `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse xmlns="${NS}/wsdl/NFeDistribuicaoDFe"><nfeDistDFeInteresseResult>`
    + `<retDistDFeInt xmlns="${NS}" versao="1.01"><tpAmb>1</tpAmb><verAplic>SIM</verAplic><cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo><dhResp>${new Date(estado.agora()).toISOString()}</dhResp><ultNSU>${nsu15(ult)}</ultNSU><maxNSU>${nsu15(max)}</maxNSU>`
    + `${docs ? `<loteDistDFeInt>${docs.map((d) => `<docZip${d.nsu ? ` NSU="${nsu15(d.nsu)}"` : ''} schema="${d.esquema}">${d.estragado ? 'AAAA' : gzipSync(d.xml).toString('base64')}</docZip>`).join('')}</loteDistDFeInt>` : ''}`
    + '</retDistDFeInt></nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>';

  function distribuir(corpo, cnpjCert) {
    const cnpj = tag(corpo, 'CNPJ');
    const tipo = corpo.match(/<(distNSU|consNSU|consChNFe)>/)?.[1];
    const valor = tag(corpo, 'ultNSU') ?? tag(corpo, 'NSU') ?? tag(corpo, 'chNFe');
    estado.pedidos.push({ tipo, cnpj, valor: tipo === 'consChNFe' ? valor : Number(valor), uf: tag(corpo, 'cUFAutor'), tpAmb: tag(corpo, 'tpAmb') });
    const f = estado.fila(cnpj);
    const agora = estado.agora();
    const max = f.docs.at(-1)?.nsu ?? 0;
    if (cnpjCert.slice(0, 8) !== cnpj.slice(0, 8)) return retDist(593, 'Rejeicao: CNPJ-Base consultado difere do CNPJ-Base do Certificado Digital');
    const indevido = (motivo) => { f.bloqueadoAte = agora + HORA; return retDist(656, `Rejeicao: Consumo Indevido (${motivo})`, { ult: tipo === 'distNSU' ? f.ultimo : 0, max: tipo === 'distNSU' ? max : 0 }); };
    if (f.bloqueadoAte > agora) return indevido('CNPJ bloqueado por 1 hora');
    if (tipo === 'distNSU') {
      const n = Number(valor);
      if (f.esperaAte > agora) return indevido('Deve ser aguardado 1 hora');
      if (n > max) return retDist(589, 'Rejeicao: Numero do NSU informado superior ao maior NSU', { ult: max, max });
      if (n !== f.ultimo) return indevido('Deve ser utilizado o ultNSU nas solicitacoes subsequentes');
      const docs = f.docs.filter((d) => d.nsu > n).slice(0, 50);
      const ult = docs.at(-1)?.nsu ?? n;
      f.ultimo = ult;
      if (ult === max) f.esperaAte = agora + HORA;
      return docs.length ? retDist(138, 'Documento(s) localizado(s)', { ult, max, docs }) : retDist(137, 'Nenhum documento localizado', { ult, max });
    }
    f.pontuais = f.pontuais.filter((t) => t > agora - HORA);
    if (f.pontuais.length >= 20) return indevido('ultrapassou o limite de 20 consultas por hora');
    f.pontuais.push(agora);
    if (tipo === 'consNSU') {
      const d = f.docs.find((x) => x.nsu === Number(valor));
      return d ? retDist(138, 'Documento localizado', { docs: [d] }) : retDist(137, 'Nenhum documento localizado');
    }
    const n = notas.get(valor);
    if (!n) return retDist(217, 'Rejeicao: NF-e inexistente para a chave de acesso informada');
    const liberada = [...eventos.keys()].some((id) => /^ID2102(00|10|40)/.test(id) && id.includes(valor));
    const doc = liberada ? { esquema: 'procNFe_v4.00.xsd', xml: n.xml } : f.docs.find((d) => d.chave === valor && d.esquema.startsWith('resNFe'));
    return retDist(138, 'Documento localizado', { docs: [{ ...doc, nsu: null }] });
  }

  function receberEvento(corpo, certPem) {
    const evento = corpo.match(/<evento [\s\S]*<\/evento>/)?.[0] ?? '';
    const id = evento.match(/Id="(ID[^"]+)"/)?.[1]; const chave = tag(evento, 'chNFe'); const tipo = tag(evento, 'tpEvento');
    estado.eventosRecebidos.push({ id, tipo, chave, justificativa: tag(evento, 'xJust') ?? null, xml: evento });
    const ret = (cStat, motivo, extra = '') => `<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Body><nfeRecepcaoEventoNFResult xmlns="${NS}/wsdl/NFeRecepcaoEvento4"><retEnvEvento xmlns="${NS}" versao="1.00"><idLote>1</idLote><tpAmb>1</tpAmb>`
      + `<verAplic>SIM</verAplic><cOrgao>91</cOrgao><cStat>128</cStat><xMotivo>Lote de evento processado</xMotivo><retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>SIM</verAplic><cOrgao>91</cOrgao><cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo>`
      + `<chNFe>${chave}</chNFe><tpEvento>${tipo}</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${new Date(estado.agora()).toISOString().slice(0, 19)}-00:00</dhRegEvento>${extra}</infEvento></retEvento></retEnvEvento></nfeRecepcaoEventoNFResult></env:Body></env:Envelope>`;
    if (!/rsa-sha1"/.test(evento) || !conferirAssinatura(evento, certPem)) return ret(297, 'Rejeicao: Assinatura difere do calculado');
    if (id !== `ID${tipo}${chave}01` || tag(evento, 'cOrgao') !== '91') return ret(215, 'Rejeicao: Falha no schema XML');
    if (eventos.has(id)) return ret(573, 'Rejeicao: Duplicidade de evento');
    if (!notas.has(chave)) return ret(494, 'Rejeicao: Chave de Acesso inexistente');
    if (tipo === '210210' && [...eventos.keys()].some((x) => /^ID2102(00|20|40)/.test(x) && x.includes(chave))) return ret(655, 'Rejeicao: Evento de Ciencia da Operacao informado apos a manifestacao final do destinatario');
    const protocolo = `8912600000${String(eventos.size + 1).padStart(5, '0')}`;
    eventos.set(id, { protocolo });
    const n = notas.get(chave);
    // Manifestação que não seja desconhecimento libera a NF-e completa na fila do destinatário.
    if (tipo !== '210220' && !estado.fila(n.destinatario).docs.some((d) => d.chave === chave && d.esquema.startsWith('procNFe'))) entrar(n.destinatario, 'procNFe_v4.00.xsd', n.xml, chave);
    return ret(135, 'Evento registrado e vinculado a NF-e', `<nProt>${protocolo}</nProt>`);
  }

  const { key, cert } = certServidor(caPem, caChavePem);
  const servidor = https.createServer({ key, cert, ca: [caPem], requestCert: true, rejectUnauthorized: false }, (req, res) => {
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => {
      const bruto = req.socket.getPeerCertificate()?.raw;
      if (!bruto) { res.writeHead(403); res.end('<h2>403 - Forbidden: Access is denied.</h2>'); return; }
      const certPem = `-----BEGIN CERTIFICATE-----\n${bruto.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
      const cnpjCert = /:(\w{14})$/.exec(req.socket.getPeerCertificate().subject.CN)?.[1] ?? '';
      const corpo = Buffer.concat(partes).toString('utf8');
      const falha = estado.falhas.shift();
      if (falha === 'timeout_sem_processar') return; // nunca responde
      if (falha === 'erro500') { res.writeHead(500); res.end('<html>erro</html>'); return; }
      const eEvento = req.url.includes('NFeRecepcaoEvento4');
      if (falha === 'paralisado') { res.end(retDist(108, 'Servico Paralisado Momentaneamente')); return; }
      if (falha?.cStat) { res.end(retDist(falha.cStat, falha.motivo)); return; }
      const resposta = eEvento ? receberEvento(corpo, certPem) : distribuir(corpo, cnpjCert);
      if (falha === 'timeout_apos_processar') return; // processou, mas a resposta não chega
      res.writeHead(200, { 'Content-Type': 'application/soap+xml; charset=utf-8' }); res.end(resposta);
    });
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  const url = `https://localhost:${servidor.address().port}`;
  const enderecos = { distribuicao: `${url}/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx`, evento: `${url}/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx` };
  return {
    estado, novaNota, cancelar, entrar, eventos,
    // Para `criarApp({ sefazNfe })`.
    opcoes: { enderecos: { producao: enderecos, homologacao: enderecos }, ca: [caPem], timeoutMs: 1500 },
    fechar: () => { servidor.closeAllConnections(); return new Promise((ok) => servidor.close(ok)); },
  };
}
