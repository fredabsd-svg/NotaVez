// NF-e fictícia (nfeProc) para os testes do DANFE: dados inventados, CNPJ e chave com dígitos válidos.

// Completa os dois dígitos verificadores (vale também para o CNPJ alfanumérico: letra = ASCII - 48).
export function cnpj(base12) {
  let c = base12;
  for (const n of [12, 13]) {
    let soma = 0;
    for (let i = 0; i < n; i += 1) soma += (c.charCodeAt(i) - 48) * (((n - 1 - i) % 8) + 2);
    c += String(soma % 11 < 2 ? 0 : 11 - (soma % 11));
  }
  return c;
}

export function chaveNfe({ emitente, numero = 1234, serie = 1, tpEmis = '1' }) {
  const base = `352612${emitente}55${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}${tpEmis}12345678`;
  let soma = 0;
  for (let i = 42, peso = 2; i >= 0; i -= 1, peso = peso === 9 ? 2 : peso + 1) soma += (base.charCodeAt(i) - 48) * peso;
  return base + (soma % 11 < 2 ? 0 : 11 - (soma % 11));
}

export const EMITENTE = cnpj('112223330001');
export const EMITENTE_ALFA = cnpj('12ABC34501DE');
export const DESTINATARIO = cnpj('445556660001');
export const TRANSPORTADOR = cnpj('778889990001');

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const el = (nome, v) => (v === undefined || v === null ? '' : `<${nome}>${esc(v)}</${nome}>`);

function det(i, { descricao, infAdProd }) {
  return `<det nItem="${i}"><prod><cProd>PRD${String(i).padStart(4, '0')}</cProd><cEAN>SEM GTIN</cEAN><xProd>${esc(descricao)}</xProd>`
    + '<NCM>73181500</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>10.0000</qCom><vUnCom>123.4560000000</vUnCom><vProd>1234.56</vProd></prod>'
    + '<imposto><ICMS><ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>1234.56</vBC><pICMS>18.00</pICMS><vICMS>222.22</vICMS></ICMS00></ICMS>'
    + '<IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>1234.56</vBC><pIPI>5.0000</pIPI><vIPI>61.73</vIPI></IPITrib></IPI></imposto>'
    + `${el('infAdProd', infAdProd)}</det>`;
}

export function nfeXml({
  itens = 1, descricao = 'Parafuso sextavado de aço inox 1/4 x 2"', infAdProd, emitente = EMITENTE, nomeEmitente = 'Ferragens Exemplo Indústria & Comércio Ltda',
  tpAmb = '1', tpEmis = '1', cStat = '100', semProtocolo = false, infCpl, infAdFisco, duplicatas = 0, transporte = false, issqn = false, ibscbs = false,
  destinatario = DESTINATARIO, numero = 1234, autorizadaEm = '2026-12-10T23:31:05-03:00', protocolo = '135260000000999',
} = {}) {
  const chave = chaveNfe({ emitente, tpEmis, numero });
  const dets = Array.from({ length: itens }, (_, i) => det(i + 1, { descricao, infAdProd })).join('');
  const dups = Array.from({ length: duplicatas }, (_, i) => `<dup><nDup>${String(i + 1).padStart(3, '0')}</nDup><dVenc>2027-01-${String((i % 28) + 1).padStart(2, '0')}</dVenc><vDup>500.00</vDup></dup>`).join('');
  const transp = transporte
    ? `<transp><modFrete>1</modFrete><transporta><CNPJ>${TRANSPORTADOR}</CNPJ><xNome>Transportes Fictícios Ltda</xNome><IE>111222333444</IE><xEnder>Rodovia dos Testes, km 12</xEnder>`
      + '<xMun>Campinas</xMun><UF>SP</UF></transporta><veicTransp><placa>ABC1D23</placa><UF>SP</UF><RNTC>12345678</RNTC></veicTransp>'
      + '<vol><qVol>12</qVol><esp>CAIXA</esp><marca>EXEMPLO</marca><nVol>1 a 12</nVol><pesoL>150.500</pesoL><pesoB>162.750</pesoB></vol></transp>'
    : '<transp><modFrete>9</modFrete></transp>';
  const nfe = `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${chave}" versao="4.00">`
    + `<ide><cUF>35</cUF><natOp>Venda de mercadoria adquirida de terceiros</natOp><mod>55</mod><serie>1</serie><nNF>${numero}</nNF><dhEmi>2026-12-10T23:30:00-03:00</dhEmi>`
    + `<dhSaiEnt>2026-12-11T08:15:00-03:00</dhSaiEnt><tpNF>1</tpNF><tpEmis>${tpEmis}</tpEmis><tpAmb>${tpAmb}</tpAmb>`
    + `${tpEmis === '1' ? '' : '<dhCont>2026-12-10T22:00:00-03:00</dhCont><xJust>Falha de comunicação com a Sefaz</xJust>'}</ide>`
    + `<emit><CNPJ>${emitente}</CNPJ><xNome>${esc(nomeEmitente)}</xNome><enderEmit><xLgr>Avenida das Indústrias</xLgr><nro>1500</nro><xCpl>Galpão 3</xCpl><xBairro>Distrito Industrial</xBairro>`
    + '<xMun>São Paulo</xMun><UF>SP</UF><CEP>01001000</CEP><fone>1133334444</fone></enderEmit><IE>123456789012</IE><IM>998877</IM><CRT>3</CRT></emit>'
    + `<dest><CNPJ>${destinatario}</CNPJ><xNome>Comércio Destinatário de Teste Ltda</xNome><enderDest><xLgr>Rua das Flores</xLgr><nro>45</nro><xBairro>Centro</xBairro><xMun>Campinas</xMun>`
    + '<UF>SP</UF><CEP>13010000</CEP><fone>19999998888</fone></enderDest><IE>987654321098</IE></dest>'
    + dets
    + `<total><ICMSTot><vBC>1234.56</vBC><vICMS>222.22</vICMS><vBCST>0.00</vBCST><vST>0.00</vST><vProd>${(itens * 1234.56).toFixed(2)}</vProd><vFrete>50.00</vFrete><vSeg>0.00</vSeg>`
    + `<vDesc>10.00</vDesc><vIPI>61.73</vIPI><vOutro>0.00</vOutro><vNF>${(itens * 1234.56 + 101.73).toFixed(2)}</vNF></ICMSTot>`
    + `${issqn ? '<ISSQNtot><vServ>800.00</vServ><vBC>800.00</vBC><vISS>40.00</vISS></ISSQNtot>' : ''}`
    + `${ibscbs ? '<IBSCBSTot><vBCIBSCBS>1000.00</vBCIBSCBS><gIBS><gIBSUF><vIBSUF>1.00</vIBSUF></gIBSUF><vIBS>1.00</vIBS></gIBS><gCBS><vCBS>9.00</vCBS></gCBS></IBSCBSTot>' : ''}`
    + `</total>${transp}`
    + `${duplicatas ? `<cobr><fat><nFat>1234</nFat><vOrig>${(duplicatas * 500).toFixed(2)}</vOrig><vDesc>0.00</vDesc><vLiq>${(duplicatas * 500).toFixed(2)}</vLiq></fat>${dups}</cobr>` : ''}`
    + `${infCpl || infAdFisco ? `<infAdic>${el('infAdFisco', infAdFisco)}${el('infCpl', infCpl)}</infAdic>` : ''}`
    + '</infNFe></NFe>';
  const prot = semProtocolo ? '' : `<protNFe versao="4.00"><infProt><tpAmb>${tpAmb}</tpAmb><chNFe>${chave}</chNFe><dhRecbto>${autorizadaEm}</dhRecbto>`
    + `<nProt>${protocolo}</nProt><cStat>${cStat}</cStat></infProt></protNFe>`;
  return { chave, xml: `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">${nfe}${prot}</nfeProc>` };
}
