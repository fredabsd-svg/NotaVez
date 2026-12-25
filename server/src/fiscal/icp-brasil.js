// Cadeia da ICP-Brasil de verdade: confere, assinatura por assinatura, se o certificado sobe até uma raiz oficial.
// O texto "ICP-Brasil" dentro do certificado não prova nada: qualquer um escreve isso num certificado feito em casa.
// As raízes e as autoridades vêm do pacote público do ITI (src/data/icp-brasil.json; scripts/atualizar-icp.mjs renova).
import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';

let _oficiais;
function oficiais() {
  if (_oficiais) return _oficiais;
  const porNome = new Map(); const raizes = new Set();
  for (const b64 of JSON.parse(readFileSync(new URL('../data/icp-brasil.json', import.meta.url), 'utf8')).certificados) {
    const c = new X509Certificate(Buffer.from(b64, 'base64'));
    porNome.set(c.subject, [...(porNome.get(c.subject) || []), c]);
    if (c.subject === c.issuer) raizes.add(c.fingerprint256);
  }
  return (_oficiais = { porNome, raizes });
}

const assinou = (emissor, c) => { try { return emissor.ca && c.verify(emissor.publicKey); } catch { return false; } };

// 'comprovada'  — a cadeia fecha numa raiz oficial da ICP-Brasil;
// 'falsa'       — autoassinado, ou a cadeia trazida no arquivo termina numa raiz que não é da ICP-Brasil;
// 'desconhecida' — a autoridade emissora não está no pacote, ou foi renovada com outra chave: não dá para afirmar nada.
export function conferirCadeiaIcp({ certPem, cadeiaPem = [] }, { porNome, raizes } = oficiais()) {
  let atual;
  try { atual = new X509Certificate(certPem); } catch { return 'desconhecida'; }
  if (atual.subject === atual.issuer) return 'falsa';
  const trazidos = [];
  for (const p of cadeiaPem) { try { trazidos.push(new X509Certificate(p)); } catch { /* certificado ilegível no arquivo: ignorado */ } }
  for (let nivel = 0; nivel < 8; nivel++) {
    const conhecidos = porNome.get(atual.issuer) || [];
    const oficial = conhecidos.find((c) => assinou(c, atual));
    if (oficial && raizes.has(oficial.fingerprint256)) return 'comprovada';
    const proximo = oficial || trazidos.find((c) => c.subject === atual.issuer && assinou(c, atual));
    if (!proximo) return 'desconhecida';
    if (proximo.subject === proximo.issuer) return 'falsa'; // chegou a uma raiz que não é da ICP-Brasil
    atual = proximo;
  }
  return 'desconhecida';
}
