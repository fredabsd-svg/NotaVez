// Campos dos XMLs distribuídos (resNFe, procNFe, resEvento, procEventoNFe). Completa o que a listagem da ACBr não
// traz (ex.: data de emissão) e serve de conferência.
const tag = (xml, nome) => xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${nome}>`))?.[1]?.trim() || undefined;
const bloco = (xml, nome) => xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`))?.[1];
const decodificar = (v) => v?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const data = (v) => {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};
const numero = (v) => (v && /^-?\d+(\.\d+)?$/.test(v) ? v : undefined);
const inteiro = (v) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

export function extrairCamposXml(xml) {
  if (!xml || !xml.includes('<')) return {};
  // NF-e completa (procNFe): emitente em <emit>, protocolo em <protNFe>.
  const emit = bloco(xml, 'emit');
  if (emit) {
    const prot = bloco(xml, 'protNFe') ?? '';
    const ide = bloco(xml, 'ide') ?? '';
    const chaveId = xml.match(/<(?:\w+:)?infNFe[^>]*\sId="NFe(\d{44})"/)?.[1];
    return {
      chaveAcesso: tag(prot, 'chNFe') ?? chaveId,
      emitenteDocumento: tag(emit, 'CNPJ') ?? tag(emit, 'CPF'),
      emitenteNome: decodificar(tag(emit, 'xNome')),
      emitenteIe: tag(emit, 'IE'),
      numero: tag(ide, 'nNF'),
      serie: tag(ide, 'serie'),
      dataEmissao: data(tag(ide, 'dhEmi') ?? tag(ide, 'dEmi')),
      dataAutorizacao: data(tag(prot, 'dhRecbto')),
      numeroProtocolo: tag(prot, 'nProt'),
      tipoNfe: inteiro(tag(ide, 'tpNF')),
      valor: numero(tag(bloco(xml, 'ICMSTot') ?? '', 'vNF')),
      digestValue: tag(prot, 'digVal'),
    };
  }
  // Resumo de NF-e (resNFe).
  if (/<(?:\w+:)?resNFe[\s>]/.test(xml)) {
    return {
      chaveAcesso: tag(xml, 'chNFe'),
      emitenteDocumento: tag(xml, 'CNPJ') ?? tag(xml, 'CPF'),
      emitenteNome: decodificar(tag(xml, 'xNome')),
      emitenteIe: tag(xml, 'IE'),
      dataEmissao: data(tag(xml, 'dhEmi')),
      dataAutorizacao: data(tag(xml, 'dhRecbto')),
      numeroProtocolo: tag(xml, 'nProt'),
      tipoNfe: inteiro(tag(xml, 'tpNF')),
      valor: numero(tag(xml, 'vNF')),
      digestValue: tag(xml, 'digVal'),
    };
  }
  // Eventos (resEvento ou procEventoNFe).
  if (/<(?:\w+:)?(resEvento|procEventoNFe|evento)[\s>]/.test(xml)) {
    const ret = bloco(xml, 'retEvento') ?? '';
    return {
      chaveAcesso: tag(xml, 'chNFe'),
      emitenteDocumento: tag(xml, 'CNPJ') ?? tag(xml, 'CPF'),
      tipoEvento: tag(xml, 'tpEvento'),
      numeroSequencial: inteiro(tag(xml, 'nSeqEvento')),
      dataEvento: data(tag(xml, 'dhEvento')),
      dataAutorizacao: data(tag(ret, 'dhRegEvento') ?? tag(xml, 'dhRecbto')),
      numeroProtocolo: tag(ret, 'nProt') ?? tag(xml, 'nProt'),
    };
  }
  return {};
}
