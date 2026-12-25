import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

// Um processo por arquivo mantém NODE_ENV/config/banco isolados e imprime
// os casos reais, inclusive em runtimes cujo --test encapsula a saída WASM.
// Os arquivos rodam em paralelo (NOTAVEZ_TESTES_PARALELOS muda quantos; 1 = um por vez); a saída de cada um
// sai inteira, quando ele termina, e as falhas são repetidas no fim.
const raiz = fileURLToPath(new URL('../', import.meta.url));
const filtro = process.argv.slice(2);
const arquivos = readdirSync(new URL('../test/', import.meta.url)).filter((f) => f.endsWith('.test.js') && (!filtro.length || filtro.some((x) => f.includes(x)))).sort();
const simultaneos = Math.max(1, Number(process.env.NOTAVEZ_TESTES_PARALELOS) || Math.min(4, availableParallelism()));
const PRAZO_MS = 180_000;
// Os testes apagam e gravam no banco: o de DATABASE_URL (que pode ser o de produção) nunca chega a eles.
// Postgres de verdade, só pela variável própria (banco descartável): NOTAVEZ_TESTE_DATABASE_URL.
const ambiente = { ...process.env, NODE_ENV: 'test' };
delete ambiente.DATABASE_URL;
delete ambiente.NOTAVEZ_DB; // a pasta do banco embutido do app também não

function rodar(arquivo) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', `test/${arquivo}`], { cwd: raiz, env: ambiente });
    const partes = [];
    let motivo = null;
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => partes.push(d));
    const relogio = setTimeout(() => { motivo = `passou de ${PRAZO_MS / 1000} s`; p.kill('SIGKILL'); }, PRAZO_MS);
    p.on('error', (e) => { motivo = e.message; });
    p.on('close', (codigo) => {
      clearTimeout(relogio);
      process.stdout.write(`\nTestes: ${arquivo}\n${Buffer.concat(partes).toString('utf8')}`);
      ok(codigo === 0 && !motivo ? null : `${arquivo}${motivo ? `: ${motivo}` : ''}`);
    });
  });
}

// Filtro digitado errado não pode passar por "tudo certo" (ex.: num script de publicação).
if (!arquivos.length) {
  console.error(`Nenhum arquivo de teste corresponde a: ${filtro.join(' ')}`);
  process.exit(1);
}
const fila = [...arquivos];
const falhas = [];
await Promise.all(Array.from({ length: Math.min(simultaneos, fila.length) }, async () => {
  while (fila.length) { const falha = await rodar(fila.shift()); if (falha) falhas.push(falha); }
}));
if (falhas.length) {
  console.error(`\nFalha em ${falhas.sort().join(', ')}`);
  process.exit(1);
}
console.log(`\n${arquivos.length} arquivos de teste concluídos.`);
