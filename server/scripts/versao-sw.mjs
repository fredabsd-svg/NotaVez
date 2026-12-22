// Versão do service worker (web/sw.js) = número + resumo do conteúdo da casca do app.
// Mudou qualquer arquivo da casca, muda a versão, e os aparelhos recebem o app novo inteiro.
//   npm run versao-web     atualiza web/sw.js
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const web = new URL('../../web/', import.meta.url);
const sw = new URL('sw.js', web);
const LINHA = /const VERSAO = '(notavez-v\d+)-([0-9a-z-]+)';/;

export function versaoAtual() {
  const m = readFileSync(sw, 'utf8').match(LINHA);
  return `${m[1]}-${m[2]}`;
}
export function versaoEsperada() {
  const texto = readFileSync(sw, 'utf8');
  const casca = [...texto.slice(texto.indexOf('const CASCA'), texto.indexOf('];')).matchAll(/'(\/[^']*)'/g)].map((m) => m[1]);
  const resumo = createHash('sha256');
  for (const caminho of casca) resumo.update(caminho).update(readFileSync(new URL(caminho === '/' ? 'index.html' : `.${caminho}`, web)));
  // O próprio service worker (sem a linha da versão) também conta.
  resumo.update(texto.replace(LINHA, ''));
  return `${texto.match(LINHA)[1]}-${resumo.digest('hex').slice(0, 8)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const nova = versaoEsperada();
  writeFileSync(sw, readFileSync(sw, 'utf8').replace(LINHA, `const VERSAO = '${nova}';`));
  console.log(`web/sw.js: ${nova}`);
}
