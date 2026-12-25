// Baixa o backup da própria conta, altera o conteúdo como faria alguém mal-intencionado (o arquivo é da pessoa e a senha
// também), recalcula o manifesto, reenvia e restaura.

export const SENHA_BACKUP = 'senha-do-backup-1';
export async function restaurarAlterado(api, mexer, { senhaConta = 'senha-segura-1' } = {}) {
  // Importados aqui, e não no topo: a configuração do servidor é lida na importação, depois do NODE_ENV do teste.
  const { abrirArquivo, criarArquivo } = await import('../../src/backup/formato.js');
  const { hashLinhas } = await import('../../src/backup/dados.js');
  const c = await api('POST', '/api/backup', { senha: SENHA_BACKUP, senhaConta });
  if (c.status !== 200) throw new Error(JSON.stringify(c.body));
  let texto = '';
  for (let i = 0; i < c.body.backup.partes; i++) texto += (await api('GET', `/api/backup/${c.body.backup.id}/partes/${i}`)).body;
  const conteudo = JSON.parse((await abrirArquivo(texto, SENHA_BACKUP)).conteudo);
  mexer(conteudo);
  for (const [n, l] of Object.entries(conteudo.tabelas)) conteudo.manifesto[n] = { linhas: l.length, sha256: hashLinhas(l) };
  const a = await criarArquivo(JSON.stringify(conteudo), SENHA_BACKUP, { criadoEm: conteudo.geradoEm, app: conteudo.app, esquema: conteudo.esquema });
  const e = await api('POST', '/api/backup/envios', { nome: 'x.nsbackup', bytes: a.bytes, sha256: a.sha256, partes: 1 });
  await api('PUT', `/api/backup/${e.body.backup.id}/partes/0`, { dados: a.texto });
  return api('POST', `/api/backup/${e.body.backup.id}/restaurar`, { senha: SENHA_BACKUP, senhaConta, confirmacao: 'RESTAURAR' });
}
