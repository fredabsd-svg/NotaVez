// Banco de dados: PostgreSQL. Na Vercel, o Neon (DATABASE_URL); nos testes, na demonstração e em
// desenvolvimento, o PGlite (Postgres em WebAssembly, em memória ou numa pasta).
//
// O código escreve SQL com "?" (convertido aqui para $1, $2…) e chama sempre com await:
//   await db.get(sql, ...p)  → primeira linha ou undefined
//   await db.all(sql, ...p)  → linhas
//   await db.run(sql, ...p)  → { changes }
//   await db.transacao(async () => { … })
// Dentro de db.transacao, toda chamada a db.* (inclusive de outras funções) vai pela mesma
// conexão, graças ao AsyncLocalStorage. A transação é SERIALIZABLE e repetida em conflito de
// serialização: o mesmo isolamento que o SQLite dava com BEGIN IMMEDIATE. Exceção:
//   await db.transacao(fn, { isolamento: 'READ COMMITTED' })
// para quem espera uma trava (pg_advisory_xact_lock) e precisa ver o que o dono anterior da trava gravou:
// em SERIALIZABLE, a fotografia dos dados é tirada antes da espera. Só vale na transação de fora.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export const agora = () => new Date().toISOString();
export const novoId = () => randomUUID();

const ESQUEMA = () => readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

// "?" → "$n", sem tocar no que está entre aspas simples.
export function placeholders(sql) {
  let n = 0; let dentro = false; let out = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") dentro = !dentro;
    out += !dentro && c === '?' ? `$${++n}` : c;
  }
  return out;
}
// Booleanos viram 0/1 (as colunas são INTEGER, como no SQLite) e undefined vira NULL.
const valor = (v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v);
const params = (p) => p.map(valor);

// int8 (contagens, BIGSERIAL, epoch em ms) e numeric (somas) chegam como texto: viram número.
const PARSERS = { 20: (v) => Number(v), 1700: (v) => Number(v) };

// O Postgres embutido não impede dois processos de abrirem a mesma pasta, e isso estraga o banco (ele pode não abrir mais
// depois de uma queda). A trava fica ao lado da pasta, com quem a pegou: a de um processo que já morreu, ou de antes de a
// máquina reiniciar, não vale.
const lido = (caminho) => { try { return readFileSync(caminho, 'utf8').trim(); } catch { return null; } };
const inicioDaMaquina = () => lido('/proc/sys/kernel/random/boot_id');
function vivo(pid) {
  try { process.kill(pid, 0); } catch (e) { return e.code === 'EPERM'; }
  const comando = lido(`/proc/${pid}/cmdline`);
  return comando === null || /node/.test(comando); // número reaproveitado por outro programa
}
function travarPasta(pasta) {
  const trava = `${resolve(pasta)}.trava`;
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(trava, JSON.stringify({ pid: process.pid, maquina: inicioDaMaquina() }), { flag: 'wx', mode: 0o600 });
      const soltar = () => { try { rmSync(trava, { force: true }); } catch { /* a próxima abertura reconhece a trava antiga */ } };
      process.once('exit', soltar);
      return () => { process.off('exit', soltar); soltar(); };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let dono = {};
      try { dono = JSON.parse(lido(trava)); } catch { /* escrita interrompida: trava sem dono */ }
      if (dono.pid && dono.maquina === inicioDaMaquina() && vivo(dono.pid)) {
        throw Object.assign(new Error(`O banco em ${pasta} já está aberto por outro processo (${dono.pid}). Abrir duas vezes estraga o banco: pare o servidor antes.`), { code: 'BANCO_EM_USO' });
      }
      rmSync(trava, { force: true });
    }
  }
  throw new Error(`Não foi possível travar o banco em ${pasta}.`);
}

async function abrirPglite(arquivo) {
  const { PGlite } = await import('@electric-sql/pglite');
  const pasta = !arquivo || arquivo === ':memory:' ? undefined : arquivo;
  const destravar = pasta ? travarPasta(pasta) : () => {};
  let pg;
  try { pg = await PGlite.create(pasta, { parsers: PARSERS }); } catch (e) { destravar(); throw e; }
  const exec = (cliente) => async (sql, p) => {
    const r = await cliente.query(placeholders(sql), params(p));
    return { rows: r.rows, changes: r.affectedRows ?? 0 };
  };
  let fila = Promise.resolve();
  return {
    tipo: 'pglite',
    consulta: exec(pg),
    // O PGlite tem uma conexão só: as transações entram em fila.
    async transacao(fn) {
      const anterior = fila;
      let liberar;
      fila = new Promise((ok) => { liberar = ok; });
      await anterior;
      try { return await pg.transaction(async (tx) => fn(exec(tx))); } finally { liberar(); }
    },
    executarScript: (sql) => pg.exec(sql),
    fechar: async () => { try { await pg.close(); } finally { destravar(); } },
  };
}

async function abrirPostgres(url) {
  const { default: pg } = await import('pg');
  for (const [oid, f] of Object.entries(PARSERS)) pg.types.setTypeParser(Number(oid), f);
  // sslmode=require/prefer/verify-ca já valem como verify-full no pg 8 (e o driver avisa no log a cada conexão):
  // pede verify-full de uma vez, com o mesmo comportamento e sem o aviso.
  const pool = new pg.Pool({
    connectionString: url.replace(/([?&])sslmode=(?:prefer|require|verify-ca)(?=&|$)/, '$1sslmode=verify-full'),
    max: Number(process.env.NOTAVEZ_DB_CONEXOES || 5),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ssl: /sslmode=disable/.test(url) || /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? undefined : { rejectUnauthorized: true },
  });
  // O Neon encerra conexões ao suspender. Sem ouvinte, o evento 'error' de uma conexão parada derruba o processo;
  // com ele, o pool só descarta a conexão e a próxima consulta abre outra.
  const aoCairConexao = (e) => console.error(`[banco] conexão encerrada: ${e?.code || e?.message || e}`);
  pool.on('error', aoCairConexao);
  const exec = (cliente) => async (sql, p) => {
    const r = await cliente.query(placeholders(sql), params(p));
    return { rows: r.rows, changes: r.rowCount ?? 0 };
  };
  return {
    tipo: 'postgres',
    consulta: exec(pool),
    async transacao(fn, { isolamento = 'SERIALIZABLE' } = {}) {
      if (!['SERIALIZABLE', 'READ COMMITTED'].includes(isolamento)) throw new Error(`Isolamento desconhecido: ${isolamento}`);
      for (let tentativa = 0; ; tentativa++) {
        const cliente = await pool.connect();
        cliente.on('error', aoCairConexao); // emprestada, a conexão fica sem o ouvinte do pool
        try {
          await cliente.query(`BEGIN ISOLATION LEVEL ${isolamento}`);
          const r = await fn(exec(cliente));
          await cliente.query('COMMIT');
          return r;
        } catch (e) {
          await cliente.query('ROLLBACK').catch(() => {});
          // 40001 = conflito de serialização; 40P01 = deadlock: repete a transação inteira.
          if (['40001', '40P01'].includes(e?.code) && tentativa < 6) { await new Promise((ok) => setTimeout(ok, 15 * 2 ** tentativa)); continue; }
          throw e;
        } finally { cliente.off('error', aoCairConexao); cliente.release(); }
      }
    },
    executarScript: (sql) => pool.query(sql),
    fechar: () => pool.end(),
  };
}

// Cria as tabelas e colunas que faltam. O script é idempotente (CREATE … IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).
//  - 'sempre': aplica o esquema inteiro ao abrir (servidor contínuo, PGlite, testes);
//  - 'se-faltar': só num banco vazio (Vercel: quem atualiza o esquema é o build de produção, scripts/migrar.mjs,
//    para que um deploy de pré-visualização nunca altere o banco da produção).
export async function aplicarEsquema(motor, modo = 'sempre') {
  if (modo === 'nunca') return false;
  if (modo === 'se-faltar') {
    const r = await motor.consulta("SELECT to_regclass('public.usuarios') AS t", []);
    if (r.rows[0]?.t) return false;
  }
  await motor.executarScript(ESQUEMA());
  return true;
}

// Endereço do Postgres do app. Teste (NODE_ENV=test) NUNCA usa DATABASE_URL, que no terminal de quem opera um
// servidor é o banco de produção (os testes apagam e gravam sem cerimônia): para rodar contra um Postgres de
// verdade há uma variável própria, NOTAVEZ_TESTE_DATABASE_URL, que aponta para um banco descartável.
export const urlDoBanco = () => (process.env.NODE_ENV === 'test' ? process.env.NOTAVEZ_TESTE_DATABASE_URL : process.env.DATABASE_URL);

// Usado no build da Vercel: aplica o esquema no banco de DATABASE_URL e fecha a conexão.
export async function migrar(url = urlDoBanco()) {
  const motor = await abrirPostgres(url);
  try {
    for (let tentativa = 0; ; tentativa++) {
      // O app está no ar enquanto o esquema muda. Se uma tabela estiver ocupada, desiste em 5 s e tenta de novo, em vez
      // de ficar na fila segurando quem chega depois. (O script inteiro é uma transação: ou entra tudo, ou nada.)
      try { await motor.executarScript(`SET LOCAL lock_timeout = '5s';\n${ESQUEMA()}`); return true; } catch (e) {
        // 40P01: deadlock com uma consulta do app. O detector age antes do lock_timeout; como tudo foi desfeito, repete.
        if (!['55P03', '40P01'].includes(e?.code) || tentativa >= 5) throw e;
        await new Promise((ok) => { setTimeout(ok, 1000 * (tentativa + 1)); });
      }
    }
  } finally { await motor.fechar(); }
}

export async function abrirBanco(arquivo, { url = urlDoBanco(), esquema = process.env.VERCEL ? 'se-faltar' : 'sempre' } = {}) {
  const motor = url ? await abrirPostgres(url) : await abrirPglite(arquivo);
  await aplicarEsquema(motor, esquema === false ? 'nunca' : esquema === true ? 'sempre' : esquema);
  const contexto = new AsyncLocalStorage();
  const consulta = (sql, p) => (contexto.getStore() || motor.consulta)(sql, p);
  const db = {
    tipo: motor.tipo,
    get: async (sql, ...p) => (await consulta(sql, p)).rows[0],
    all: async (sql, ...p) => (await consulta(sql, p)).rows,
    run: async (sql, ...p) => ({ changes: (await consulta(sql, p)).changes }),
    // Transação aninhada reaproveita a de fora (como o SQLite fazia ao chamar dentro do mesmo BEGIN).
    transacao: (fn, opcoes) => (contexto.getStore() ? fn() : motor.transacao((cliente) => contexto.run(cliente, fn), opcoes)),
    executarScript: (sql) => motor.executarScript(sql),
    fechar: () => motor.fechar(),
  };
  return db;
}
