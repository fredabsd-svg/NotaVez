// SEFAZ autorizadora SIMULADA (NF-e, NFC-e, CT-e, NFCom) para os testes: SOAP com TLS mútuo. Confere a assinatura e aplica as regras
// que mudam o caminho do app: mesma chave (204), mesmo número com outra chave (539), nota que não consta (217), cancelamento
// repetido (573). NÃO substitui o ambiente de homologação da SEFAZ.
import https from 'node:https';
import { gunzipSync } from 'node:zlib';
import { conferirAssinatura } from '../../src/fiscal/assinatura.js';
import { certServidor } from './certificado-teste.js';

// O que muda no nome dos elementos de cada documento.
const DOCS = {
  65: { ns: 'http://www.portalfiscal.inf.br/nfe', doc: 'NFe', inf: 'infNFe', ch: 'chNFe', ret: 'retEnviNFe', prot: 'protNFe', sit: 'retConsSitNFe', evento: 'evento', retEvento: 'retEvento', loteEvento: 'retEnvEvento', versao: '4.00' },
  57: { ns: 'http://www.portalfiscal.inf.br/cte', doc: 'CTe', inf: 'infCte', ch: 'chCTe', ret: 'retCTe', prot: 'protCTe', sit: 'retConsSitCTe', evento: 'eventoCTe', retEvento: 'retEventoCTe', versao: '4.00' },
  62: { ns: 'http://www.portalfiscal.inf.br/nfcom', doc: 'NFCom', inf: 'infNFCom', ch: 'chNFCom', ret: 'retNFCom', prot: 'protNFCom', sit: 'retConsSitNFCom', evento: 'eventoNFCom', retEvento: 'retEventoNFCom', versao: '1.00' },
};
DOCS[55] = DOCS[65];
const LOTE = new Set(['55', '65']); // NF-e e NFC-e: envio em lote de um
const tag = (xml, nome) => xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([^<]*)</${nome}>`))?.[1];

export async function iniciarSefazEmissaoSimulada({ caPem, caChavePem }) {
  const estado = {
    autorizadas: new Map(), // chave → { xml, protocolo, em, cancelada }
    pedidos: [], // { modelo, servico, chave }
    falhas: [], // próximo pedido: 'timeout_sem_processar' | 'timeout_apos_processar' | 'erro500' | '403' | { cStat, motivo }
  };
  let seq = 0;
  const agora = () => `${new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 19)}-03:00`;
  const soap = (conteudo) => `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Body><resultMsg xmlns="urn:simulada">${conteudo}</resultMsg></env:Body></env:Envelope>`;
  const protocolo = (m, chave, cStat, motivo, nProt, digVal = 'abc=') => `<${m.prot} versao="${m.versao}" xmlns="${m.ns}"><infProt><tpAmb>2</tpAmb><verAplic>SIM</verAplic><${m.ch}>${chave}</${m.ch}><dhRecbto>${agora()}</dhRecbto>${nProt ? `<nProt>${nProt}</nProt>` : ''}<digVal>${digVal}</digVal><cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo></infProt></${m.prot}>`;
  const cabeca = (m, raiz, cStat, motivo, resto = '') => `<${raiz} versao="${m.versao}" xmlns="${m.ns}"><tpAmb>2</tpAmb><verAplic>SIM</verAplic><cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo><cUF>17</cUF><dhRecbto>${agora()}</dhRecbto>${resto}</${raiz}>`;
  // Os serviços da 4.00 do CT-e e da NFCom recebem o XML em GZip e Base64; a NFC-e, em claro.
  const abrir = (corpo) => { const z = corpo.match(/DadosMsg[^>]*>\s*([A-Za-z0-9+/=\s]{40,})\s*</)?.[1]; return z ? gunzipSync(Buffer.from(z.replace(/\s/g, ''), 'base64')).toString('utf8') : corpo; };

  function autorizar(m, xml, certPem) {
    const documento = xml.match(new RegExp(`<${m.doc}[\\s>][\\s\\S]*</${m.doc}>`))?.[0] ?? '';
    const chave = documento.match(new RegExp(`<${m.inf}[^>]*\\sId="${m.doc}([0-9A-Z]{44})"`))?.[1];
    const digVal = tag(documento, 'DigestValue');
    estado.pedidos.push({ modelo: m.codigo, servico: 'autorizacao', chave, xml: documento });
    const devolver = (cStat, motivo, nProt) => (LOTE.has(m.codigo) ? cabeca(m, m.ret, 104, 'Lote processado', protocolo(m, chave, cStat, motivo, nProt, digVal)) : cabeca(m, m.ret, cStat, motivo, protocolo(m, chave, cStat, motivo, nProt, digVal)));
    if (!chave) return cabeca(m, m.ret, 215, 'Rejeicao: Falha no schema XML');
    if (!/rsa-sha1"/.test(documento) || !conferirAssinatura(documento, certPem)) return devolver(297, 'Rejeicao: Assinatura difere do calculado');
    if (estado.autorizadas.has(chave)) return devolver(204, 'Rejeicao: Duplicidade');
    const numero = (c) => c.slice(0, 2) + c.slice(6, 34); // UF + CNPJ + modelo + série + número (sem o mês)
    const outra = [...estado.autorizadas.keys()].find((c) => numero(c) === numero(chave));
    if (outra) return devolver(539, `Rejeicao: Duplicidade com diferenca na Chave de Acesso [${m.ch}: ${outra}]`);
    const nProt = `3172600000${String(++seq).padStart(m.codigo === '62' ? 6 : 5, '0')}`;
    estado.autorizadas.set(chave, { xml: documento, protocolo: nProt, em: agora(), cancelada: false });
    return devolver(100, 'Autorizado o uso', nProt);
  }
  function consultar(m, xml) {
    const chave = tag(xml, m.ch);
    estado.pedidos.push({ modelo: m.codigo, servico: 'consulta', chave });
    const n = estado.autorizadas.get(chave);
    if (!n) return cabeca(m, m.sit, 217, 'Rejeicao: Documento nao consta na base de dados da SEFAZ');
    return cabeca(m, m.sit, n.cancelada ? 101 : 100, n.cancelada ? 'Cancelamento homologado' : 'Autorizado o uso', protocolo(m, chave, 100, 'Autorizado o uso', n.protocolo, tag(n.xml, 'DigestValue')));
  }
  function evento(m, xml, certPem) {
    const ev = xml.match(new RegExp(`<${m.evento}[\\s>][\\s\\S]*</${m.evento}>`))?.[0] ?? '';
    const chave = tag(ev, m.ch); const tipo = tag(ev, 'tpEvento');
    estado.pedidos.push({ modelo: m.codigo, servico: 'evento', chave, tipo, justificativa: tag(ev, 'xJust'), correcao: tag(ev, 'xCorrecao'), sequencia: tag(ev, 'nSeqEvento'), xml: ev });
    const devolver = (cStat, motivo, nProt) => {
      const r = `<${m.retEvento} versao="${LOTE.has(m.codigo) ? '1.00' : m.versao}"${m.loteEvento ? '' : ` xmlns="${m.ns}"`}><infEvento><tpAmb>2</tpAmb><verAplic>SIM</verAplic><cOrgao>17</cOrgao><cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo><${m.ch}>${chave}</${m.ch}><tpEvento>${tipo}</tpEvento><xEvento>Cancelamento</xEvento><nSeqEvento>1</nSeqEvento>`
        + `<dhRegEvento>${agora()}</dhRegEvento>${nProt ? `<nProt>${nProt}</nProt>` : ''}</infEvento></${m.retEvento}>`;
      return m.loteEvento ? `<${m.loteEvento} versao="1.00" xmlns="${m.ns}"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>SIM</verAplic><cOrgao>17</cOrgao><cStat>128</cStat><xMotivo>Lote de Evento Processado</xMotivo>${r}</${m.loteEvento}>` : r;
    };
    if (!conferirAssinatura(ev, certPem)) return devolver(297, 'Rejeicao: Assinatura difere do calculado');
    const n = estado.autorizadas.get(chave);
    if (!n) return devolver(217, 'Rejeicao: Documento nao consta na base de dados da SEFAZ');
    if (tipo === '110110') {
      if (m.codigo !== '55') return devolver(784, 'Rejeicao: NFC-e nao permite o evento de Carta de Correcao');
      if (n.cancelada) return devolver(580, 'Rejeicao: O evento exige uma NF-e autorizada');
      n.correcoes ??= new Set();
      if (n.correcoes.has(tag(ev, 'nSeqEvento'))) return devolver(573, 'Rejeicao: Duplicidade de Evento');
      n.correcoes.add(tag(ev, 'nSeqEvento'));
      return devolver(135, 'Evento registrado e vinculado', `3172600088${String(++seq).padStart(5, '0')}`);
    }
    if (n.cancelada) return devolver(573, 'Rejeicao: Duplicidade de Evento');
    if (tag(ev, 'nProt') !== n.protocolo) return devolver(222, 'Rejeicao: Protocolo de Autorizacao de Uso difere do cadastrado');
    n.cancelada = true;
    return devolver(135, 'Evento registrado e vinculado', `3172600099${String(++seq).padStart(m.codigo === '62' ? 6 : 5, '0')}`);
  }

  const { key, cert } = certServidor(caPem, caChavePem);
  const servidor = https.createServer({ key, cert, ca: [caPem], requestCert: true, rejectUnauthorized: false }, (req, res) => {
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => {
      const [, codigo, servico] = req.url.split('/');
      const m = { ...DOCS[codigo], codigo };
      const falha = estado.falhas.shift();
      if (falha === 'timeout_sem_processar') return;
      if (falha === 'erro500') { res.writeHead(500); res.end('<html>erro</html>'); return; }
      const bruto = req.socket.getPeerCertificate()?.raw;
      if (!bruto || falha === '403') { res.writeHead(403); res.end('403 - Forbidden'); return; }
      const certPem = `-----BEGIN CERTIFICATE-----\n${bruto.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
      let resposta;
      try {
        const xml = abrir(Buffer.concat(partes).toString('utf8'));
        if (falha?.cStat) {
          const chave = xml.match(/Id="[A-Za-z]+([0-9A-Z]{44})"/)?.[1] ?? tag(xml, m.ch);
          estado.pedidos.push({ modelo: codigo, servico, chave, recusado: falha.cStat });
          resposta = servico === 'autorizacao' && LOTE.has(codigo) ? cabeca(m, m.ret, 104, 'Lote processado', protocolo(m, chave, falha.cStat, falha.motivo)) : servico === 'autorizacao' ? cabeca(m, m.ret, falha.cStat, falha.motivo)
            : cabeca(m, servico === 'consulta' ? m.sit : (m.loteEvento || m.retEvento), falha.cStat, falha.motivo);
        } else resposta = servico === 'autorizacao' ? autorizar(m, xml, certPem) : servico === 'consulta' ? consultar(m, xml) : evento(m, xml, certPem);
      } catch (e) { res.writeHead(500); res.end(`erro do simulador: ${e.message}`); return; }
      if (falha === 'timeout_apos_processar') return;
      res.writeHead(200, { 'Content-Type': 'application/soap+xml; charset=utf-8' }); res.end(soap(resposta));
    });
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  const url = `https://localhost:${servidor.address().port}`;
  const enderecos = Object.fromEntries(Object.keys(DOCS).map((c) => [c, { autorizacao: `${url}/${c}/autorizacao`, consulta: `${url}/${c}/consulta`, evento: `${url}/${c}/evento` }]));
  return { estado, opcoes: { enderecos, ca: [caPem], timeoutMs: 1500, producaoLiberada: true }, fechar: () => { servidor.closeAllConnections(); return new Promise((ok) => servidor.close(ok)); } };
}
