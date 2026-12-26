// Backup lógico do banco (Postgres/Neon ou PGlite): cada tabela vira um arquivo (uma linha JSON por registro) numa pasta
// nova. Lê e grava aos poucos: uma tabela grande não cabe num texto só.
// Os campos sensíveis continuam cifrados (AES-256-GCM): o backup NUNCA inclui a chave mestra,
// que deve ser guardada separadamente. No Neon, o banco também tem restauração no tempo pelo painel.
//   node scripts/backup.mjs /backups/2026-11-14                (usa DATABASE_URL ou NOTAVEZ_DB)
//   node scripts/backup.mjs --restaurar /backups/2026-11-14    (só num banco vazio)
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ignorar = new Set(['limites_requisicoes', 'limites_conta', 'backup_operacoes', 'tarefas_agendadas', 'entradas_pendentes']); // dados temporários
const NOME = /^[a-z_][a-z0-9_]*$/; // tabela ou coluna do esquema (com número: sha256, xml_sha256)
const PAGINA = { backup_partes: 10 }; // cada linha tem alguns MB
const PAGINA_PADRAO = 500;

async function tabelas(db) {
  return (await db.all("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"))
    .map((r) => r.t).filter((t) => !ignorar.has(t) && NOME.test(t));
}

export async function criarBackup(db, destino) {
  const pasta = resolve(destino);
  // Uma pasta nova por execução evita sobrescrever o único backup anterior.
  await mkdir(pasta, { mode: 0o700 });
  const arquivos = {};
  // Uma transação só: todas as tabelas do mesmo instante, mesmo com o app em uso (a pasta é nova: regravar é seguro).
  await db.transacao(async () => {
    for (const t of await tabelas(db)) {
      const hash = createHash('sha256');
      const arquivo = await open(join(pasta, `${t}.jsonl`), 'w', 0o600);
      let total = 0;
      try {
        const pagina = PAGINA[t] || PAGINA_PADRAO;
        for (let depois = '(0,0)'; ;) {
          const linhas = await db.all(`SELECT ctid::text AS posicao_, * FROM ${t} WHERE ctid > ?::tid ORDER BY ctid LIMIT ${pagina}`, depois);
          if (!linhas.length) break;
          depois = linhas.at(-1).posicao_;
          const bloco = linhas.map(({ posicao_, ...linha }) => `${JSON.stringify(linha)}\n`).join('');
          await arquivo.writeFile(bloco); // grava o bloco inteiro (write pode parar no meio)
          hash.update(bloco);
          total += linhas.length;
        }
      } finally { await arquivo.close(); }
      arquivos[t] = { linhas: total, sha256: hash.digest('hex') };
    }
  });
  const manifesto = { formato: 3, criadoEm: new Date().toISOString(), banco: db.tipo, arquivos, chaveIncluida: false };
  await writeFile(join(pasta, 'manifesto.json'), `${JSON.stringify(manifesto, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  return manifesto;
}

// Restaura num banco VAZIO (tabelas criadas pelo esquema), conferindo os hashes do manifesto.
// A ordem vem das chaves estrangeiras do próprio banco (cada tabela depois das que ela aponta): tabela nova entra sozinha.
async function ordemDasTabelas(db, nomes) {
  const refs = await db.all("SELECT conrelid::regclass::text AS filha, confrelid::regclass::text AS mae FROM pg_constraint WHERE contype = 'f'");
  const ordem = new Set();
  const incluir = (t, caminho = []) => {
    if (ordem.has(t) || caminho.includes(t)) return;
    for (const r of refs) if (r.filha === t) incluir(r.mae, [...caminho, t]);
    ordem.add(t);
  };
  nomes.forEach((t) => incluir(t));
  return [...ordem].filter((t) => nomes.includes(t));
}
// Linhas de um arquivo .jsonl, sem carregá-lo inteiro. Só "\n" separa registros (o readline também quebraria no U+2028,
// que o JSON deixa solto dentro de um texto). O hash é do arquivo todo, conferido por quem chama.
async function* linhasDe(caminho, hash) {
  let resto = '';
  for await (const pedaco of createReadStream(caminho, { encoding: 'utf8' })) {
    hash.update(pedaco);
    const partes = (resto + pedaco).split('\n');
    resto = partes.pop();
    yield* partes;
  }
  if (resto) yield resto;
}

export async function restaurarBackup(db, origem) {
  const pasta = resolve(origem);
  const manifesto = JSON.parse(await readFile(join(pasta, 'manifesto.json'), 'utf8'));
  if (![2, 3].includes(manifesto.formato)) throw new Error('Formato de backup desconhecido.'); // 2: um JSON por tabela
  const nomes = await ordemDasTabelas(db, Object.keys(manifesto.arquivos));
  await db.transacao(async () => {
    for (const t of nomes) {
      if (!NOME.test(t)) throw new Error('Nome de tabela inválido no backup.');
      const inserir = async (linha) => {
        const colunas = Object.keys(linha);
        if (!colunas.every((c) => NOME.test(c))) throw new Error(`Nome de coluna inválido em ${t}.`);
        await db.run(`INSERT INTO ${t} (${colunas.join(', ')}) VALUES (${colunas.map(() => '?').join(', ')})`, ...colunas.map((c) => linha[c]));
      };
      const hash = createHash('sha256');
      const nome = `${t}.${manifesto.formato === 2 ? 'json' : 'jsonl'}`;
      const alterado = () => new Error(`Arquivo ${nome} alterado ou corrompido.`);
      if (manifesto.formato === 2) {
        const conteudo = await readFile(join(pasta, nome), 'utf8');
        hash.update(conteudo);
        for (const linha of JSON.parse(conteudo)) await inserir(linha);
      } else {
        for await (const texto of linhasDe(join(pasta, nome), hash)) {
          let linha;
          try { linha = JSON.parse(texto); } catch { throw alterado(); }
          await inserir(linha);
        }
      }
      // Arquivo diferente do manifesto: a transação inteira é desfeita.
      if (hash.digest('hex') !== manifesto.arquivos[t].sha256) throw alterado();
    }
  });
  // As sequências (BIGSERIAL) continuam depois do maior valor restaurado.
  for (const { t, c } of [{ t: 'chamadas_api', c: 'id' }, { t: 'auditoria', c: 'id' }, { t: 'notas', c: 'ordem' }, { t: 'aparelhos_confiaveis', c: 'ordem' }]) {
    if (manifesto.arquivos[t]?.linhas) await db.get(`SELECT setval(pg_get_serial_sequence('${t}', '${c}'), (SELECT max(${c}) FROM ${t}))`);
  }
  return manifesto;
}

// Restauração pela linha de comando: só num banco sem nenhum dado, para nunca misturar nem sobrescrever o ativo.
export async function restaurarEmBancoVazio(db, origem) {
  for (const t of await tabelas(db)) {
    if (await db.get(`SELECT 1 AS x FROM ${t} LIMIT 1`)) throw Object.assign(new Error(`O banco de destino não está vazio (tabela ${t}). Restaure num banco novo.`), { codigo: 'BANCO_COM_DADOS' });
  }
  return await restaurarBackup(db, origem);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const restaurar = process.argv[2] === '--restaurar';
  const [destino] = process.argv.slice(restaurar ? 3 : 2);
  if (!destino) {
    console.error('Uso: node scripts/backup.mjs [--restaurar] /backups/pasta   (banco: DATABASE_URL ou NOTAVEZ_DB)');
    process.exitCode = 1;
  } else {
    const { existsSync } = await import('node:fs');
    const pasta = process.env.NOTAVEZ_DB;
    let db = null;
    try {
      // Sem dizer qual banco, ou com a pasta errada, o Postgres embutido criaria um banco novo e o "backup" sairia vazio.
      // Na restauração o banco pode ainda não existir (servidor novo), mas precisa ser dito qual é.
      if (!process.env.DATABASE_URL && (!pasta || pasta === ':memory:' || (!restaurar && !existsSync(pasta)))) {
        throw new Error(pasta ? `A pasta do banco não existe: ${pasta}` : `Diga qual é o banco${restaurar ? ' novo' : ''}: DATABASE_URL (Postgres) ou NOTAVEZ_DB (pasta do banco embutido).`);
      }
      const { abrirBanco } = await import('../src/db/banco.js');
      // 'se-faltar': cria as tabelas num banco novo, sem mexer no esquema de um banco em uso, que será recusado.
      db = await abrirBanco(pasta, { esquema: restaurar ? 'se-faltar' : 'nunca' });
      if (restaurar) {
        const m = await restaurarEmBancoVazio(db, destino);
        console.log(`Restauração concluída: ${Object.keys(m.arquivos).length} tabelas. Ligue o servidor com a mesma chave mestra de quando o backup foi feito.`);
      } else {
        const r = await criarBackup(db, destino);
        const tabelas = Object.keys(r.arquivos).length;
        if (!r.arquivos.usuarios) throw new Error(`Este banco não é do Nota Sem Stress (${tabelas} tabelas, nenhuma de contas). A cópia em ${destino} não serve.`);
        console.log(`Backup concluído: ${tabelas} tabelas, ${Object.values(r.arquivos).reduce((s, a) => s + (a.linhas || 0), 0)} linhas. Guarde a chave mestra separadamente.`);
      }
    } catch (e) {
      console.error(`${restaurar ? 'Restauração' : 'Backup'} NÃO concluíd${restaurar ? 'a' : 'o'}. ${e.code === 'BANCO_EM_USO' ? 'O servidor está usando o banco embutido: pare o serviço (systemctl stop notavez), faça o backup e ligue de novo.' : e.message}`);
      process.exitCode = 1;
    } finally { await db?.fechar(); }
  }
}
