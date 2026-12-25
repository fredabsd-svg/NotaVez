// Renova src/data/icp-brasil.json com o pacote público de autoridades da ICP-Brasil (ITI).
// Uso: node scripts/atualizar-icp.mjs   (rode quando o ITI credenciar uma autoridade nova)
import { writeFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { unzipSync } from 'fflate';

const FONTE = 'https://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/ACcompactado.zip';
const r = await fetch(FONTE);
if (!r.ok) throw new Error(`O ITI respondeu ${r.status}.`);
const vistos = new Map();
for (const dados of Object.values(unzipSync(new Uint8Array(await r.arrayBuffer())))) {
  const b = Buffer.from(dados); const t = b.toString('latin1');
  for (const p of t.includes('-----BEGIN') ? t.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [] : [b]) {
    // Curvas que o OpenSSL do Node não lê ficam de fora (não teriam como ser conferidas).
    try { const c = new X509Certificate(p); void c.publicKey; if (Date.parse(c.validTo) > Date.now()) vistos.set(c.fingerprint256, c); } catch { /* ilegível */ }
  }
}
const lista = [...vistos.values()];
const orfaos = lista.filter((c) => !lista.some((p) => p.subject === c.issuer && c.verify(p.publicKey)));
if (lista.length < 100 || orfaos.length) throw new Error(`Pacote inesperado: ${lista.length} certificados, ${orfaos.length} sem emissor. Nada foi gravado.`);
lista.sort((a, b) => a.subject.localeCompare(b.subject) || a.fingerprint256.localeCompare(b.fingerprint256));
writeFileSync(new URL('../src/data/icp-brasil.json', import.meta.url), JSON.stringify({ _fonte: `${FONTE} (ITI)`, _baixado_em: new Date().toISOString().slice(0, 10),
  _nota: 'Raízes e autoridades certificadoras da ICP-Brasil (certificados públicos, DER em base64). Para renovar: node scripts/atualizar-icp.mjs',
  certificados: lista.map((c) => c.raw.toString('base64')) }).replaceAll('","', '",\n"'));
console.log(`${lista.length} certificados gravados.`);
