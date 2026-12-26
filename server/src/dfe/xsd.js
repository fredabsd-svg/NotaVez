// Conferência local contra os esquemas OFICIAIS da SEFAZ, antes do envio: evita a rejeição 215/225 (falha de esquema).
import { readFileSync, readdirSync } from 'node:fs';
import { validateXML } from 'xmllint-wasm';

const pastas = new Map();
function arquivosDe(pasta) {
  if (!pastas.has(pasta)) {
    const dir = new URL(`./xsd/${pasta}/`, import.meta.url);
    pastas.set(pasta, readdirSync(dir).filter((f) => f.endsWith('.xsd')).map((f) => ({ fileName: f, contents: readFileSync(new URL(f, dir), 'utf8').replace(/^\uFEFF/, '') })));
  }
  return pastas.get(pasta);
}
// `esquema`: { pasta, raiz } ou uma lista. `trecho`: confere só aquele elemento do documento (o modal do CT-e tem esquema próprio).
export async function validarXsdDfe(xml, esquema) {
  if (Array.isArray(esquema)) {
    for (const e of esquema) { const r = await validarXsdDfe(xml, e); if (!r.valido) return r; }
    return { valido: true, erros: [] };
  }
  const { pasta, raiz, trecho } = esquema;
  if (trecho) {
    const parte = xml.match(new RegExp(`<${trecho}[\\s>][\\s\\S]*?</${trecho}>`))?.[0];
    if (!parte) return { valido: false, erros: [`Falta o grupo ${trecho}.`] };
    const ns = / xmlns="([^"]+)"/.exec(xml)?.[1];
    xml = / xmlns=/.test(parte.slice(0, parte.indexOf('>'))) ? parte : parte.replace(`<${trecho}`, `<${trecho} xmlns="${ns}"`);
  }
  const arquivos = arquivosDe(pasta);
  const schema = arquivos.find((a) => a.fileName === raiz);
  if (!schema) throw new Error(`Esquema ${raiz} não encontrado.`);
  const r = await validateXML({ xml: [{ fileName: 'documento.xml', contents: xml }], schema: [schema], preload: arquivos.filter((a) => a.fileName !== raiz) });
  return { valido: r.valid, erros: r.errors.map((e) => String(e.message || e.rawMessage || e).replace(/\{http[^}]*\}/g, '')) };
}
