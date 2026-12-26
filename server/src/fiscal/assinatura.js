// Assinatura XMLDSig da DPS (enveloped, RSA-SHA256, digest SHA-256), com a
// referência apontando para o Id de infDPS e a <Signature> como irmã de infDPS.
import { SignedXml } from 'xml-crypto';

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ALG = {
  assinatura: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  digest: 'http://www.w3.org/2001/04/xmlenc#sha256',
  c14n: process.env.NOTAVEZ_C14N || C14N,
};

const certBase64 = (pem) => pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');

export function assinarDps(xml, { chavePem, certPem }) {
  return assinarElemento(xml, 'infDPS', { chavePem, certPem });
}

// Pedido de registro de evento (cancelamento): mesma assinatura, na referência ao Id de infPedReg.
export function assinarPedidoEvento(xml, { chavePem, certPem }) {
  return assinarElemento(xml, 'infPedReg', { chavePem, certPem });
}

// Documentos e eventos da SEFAZ (NF-e, NFC-e, CT-e, NFCom): o leiaute deles ainda fixa RSA-SHA1 e SHA-1
// (xmldsig-core-schema_v1.01); com SHA-256 a SEFAZ recusa por falha de esquema.
const ALG_SEFAZ = { assinatura: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1', digest: 'http://www.w3.org/2000/09/xmldsig#sha1', c14n: C14N };
export function assinarElementoSefaz(xml, elemento, { chavePem, certPem }) {
  return assinarElemento(xml, elemento, { chavePem, certPem }, ALG_SEFAZ);
}
export const assinarEventoNfe = (xml, material) => assinarElementoSefaz(xml, 'infEvento', material);

function assinarElemento(xml, elemento, { chavePem, certPem }, alg = ALG) {
  const sig = new SignedXml({
    privateKey: chavePem,
    publicCert: certPem,
    signatureAlgorithm: alg.assinatura,
    canonicalizationAlgorithm: alg.c14n,
    getKeyInfoContent: () => `<X509Data><X509Certificate>${certBase64(certPem)}</X509Certificate></X509Data>`,
  });
  sig.addReference({
    xpath: `//*[local-name(.)='${elemento}']`,
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', alg.c14n],
    digestAlgorithm: alg.digest,
  });
  // Na DPS a <Signature> é irmã logo depois do elemento assinado; nos documentos da SEFAZ ela é a última do documento
  // (depois do suplemento com o QR Code).
  sig.computeSignature(xml, { location: alg === ALG_SEFAZ ? { reference: `//*[local-name(.)='${elemento}']/..`, action: 'append' } : { reference: `//*[local-name(.)='${elemento}']`, action: 'after' } });
  return sig.getSignedXml();
}

export function conferirAssinatura(xmlAssinado, certPem) {
  const doc = xmlAssinado;
  const m = doc.match(/<Signature[\s\S]*<\/Signature>/);
  if (!m) return false;
  const v = new SignedXml({ publicCert: certPem });
  v.loadSignature(m[0]);
  return v.checkSignature(doc);
}
