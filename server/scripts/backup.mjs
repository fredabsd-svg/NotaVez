// Backup lógico do banco (Postgres/Neon ou PGlite): cada tabela vira um arquivo JSON numa pasta nova.
// Os campos sensíveis continuam cifrados (AES-256-GCM): o backup NUNCA inclui a chave mestra,
// que deve ser guardada separadamente. No Neon, o banco também tem restauração no tempo pelo painel.
//   node scripts/backup.mjs /backups/2026-11-14               (usa DATABASE_URL ou NOTAVEZ_DB)
//   node scripts/backup.mjs --restaurar /backups/2026-11-14   (só em banco VAZIO)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const ignorar = new Set(['limites_requisicoes', 'limites_conta', 'backup_operacoes', 'tarefas_agendadas']); // dados temporários
const NOME = /^[a-z_][a-z0-9_]*$/; // tabela ou coluna do esquema (com número: sha256, xml_sha256)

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
      const linhas = await db.all(`SELECT * FROM ${t}`);
      const conteudo = `${JSON.stringify(linhas)}\n`;
      await writeFile(join(pasta, `${t}.json`), conteudo, { mode: 0o600 });
      arquivos[t] = { linhas: linhas.length, sha256: createHash('sha256').update(conteudo).digest('hex') };
    }
  });
  const manifesto = { formato: 2, criadoEm: new Date().toISOString(), banco: db.tipo, arquivos, chaveIncluida: false };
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
export async function restaurarBackup(db, origem) {
  const pasta = resolve(origem);
  const manifesto = JSON.parse(await readFile(join(pasta, 'manifesto.json'), 'utf8'));
  if (manifesto.formato !== 2) throw new Error('Formato de backup desconhecido.');
  const nomes = await ordemDasTabelas(db, Object.keys(manifesto.arquivos));
  await db.transacao(async () => {
    for (const t of nomes) {
      if (!NOME.test(t)) throw new Error('Nome de tabela inválido no backup.');
      const conteudo = await readFile(join(pasta, `${t}.json`), 'utf8');
      if (createHash('sha256').update(conteudo).digest('hex') !== manifesto.arquivos[t].sha256) throw new Error(`Arquivo ${t}.json alterado ou corrompido.`);
      for (const linha of JSON.parse(conteudo)) {
        const colunas = Object.keys(linha);
        if (!colunas.every((c) => NOME.test(c))) throw new Error(`Nome de coluna inválido em ${t}.`);
        await db.run(`INSERT INTO ${t} (${colunas.join(', ')}) VALUES (${colunas.map(() => '?').join(', ')})`, ...colunas.map((c) => linha[c]));
      }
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
  const args = process.argv.slice(2);
  const restaurar = args[0] === '--restaurar';
  const destino = args[restaurar ? 1 : 0];
  if (restaurar && destino) {
    const pasta = process.env.NOTAVEZ_DB;
    let db = null;
    try {
      // Sem dizer qual banco, o Postgres embutido abriria um na memória: a restauração "daria certo" e sumiria.
      if (!process.env.DATABASE_URL && (!pasta || pasta === ':memory:')) throw Object.assign(new Error('Diga qual é o banco novo: DATABASE_URL (Postgres) ou NOTAVEZ_DB (pasta do banco embutido).'), { codigo: 'SEM_BANCO' });
      const { abrirBanco } = await import('../src/db/banco.js');
      // 'se-faltar': cria as tabelas num banco novo, sem mexer no esquema de um banco que já é usado e será recusado.
      db = await abrirBanco(pasta, { esquema: 'se-faltar' });
      const r = await restaurarEmBancoVazio(db, destino);
      console.log(`Restauração concluída: ${Object.keys(r.arquivos).length} tabelas. Use a mesma chave mestra de quando o backup foi feito.`);
    } catch (e) {
      console.error(`Restauração não feita. ${['SEM_BANCO', 'BANCO_COM_DADOS'].includes(e.codigo) || e.code === 'BANCO_EM_USO' ? e.message : 'Confira o banco e a pasta do backup. Nada foi gravado.'}`);
      process.exitCode = 1;
    } finally { await db?.fechar(); }
  } else if (!destino || destino.startsWith('--')) {
    console.error('Uso: node scripts/backup.mjs /backups/nova-pasta   ou   node scripts/backup.mjs --restaurar /backups/pasta   (banco: DATABASE_URL ou NOTAVEZ_DB)');
    process.exitCode = 1;
  } else {
    const { existsSync } = await import('node:fs');
    const pasta = process.env.NOTAVEZ_DB;
    let db = null;
    try {
      // Sem dizer qual banco, ou com a pasta errada, o Postgres embutido criaria um banco novo e o "backup" sairia vazio.
      if (!process.env.DATABASE_URL && (!pasta || pasta === ':memory:' || !existsSync(pasta))) {
        throw new Error(pasta ? `A pasta do banco não existe: ${pasta}` : 'Diga qual é o banco: DATABASE_URL (Postgres) ou NOTAVEZ_DB (pasta do banco embutido).');
      }
      const { abrirBanco } = await import('../src/db/banco.js');
      db = await abrirBanco(pasta, { esquema: 'nunca' });
      const r = await criarBackup(db, destino);
      const tabelas = Object.keys(r.arquivos).length;
      if (!r.arquivos.usuarios) throw new Error(`Este banco não é do Nota Sem Stress (${tabelas} tabelas, nenhuma de contas). A cópia em ${destino} não serve.`);
      console.log(`Backup concluído: ${tabelas} tabelas, ${Object.values(r.arquivos).reduce((s, a) => s + (a.linhas || 0), 0)} linhas. Guarde a chave mestra separadamente.`);
    } catch (e) {
      console.error(`Backup NÃO concluído. ${e.code === 'BANCO_EM_USO' ? 'O servidor está usando o banco embutido: pare o serviço (systemctl stop notavez), faça o backup e ligue de novo.' : e.message}`);
      process.exitCode = 1;
    } finally { await db?.fechar(); }
  }
}
