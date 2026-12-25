// A chave mestra errada (variável colada errada num redeploy, pré-visualização com outra chave no mesmo banco)
// não aparece na subida: o login continua, as telas dão erro 500 e o que se grava nasce incompatível. Aqui o
// servidor tenta abrir um punhado de documentos já gravados; se NENHUM abrir, não sobe. Confere pelos próprios
// dados (e não por um marcador novo) para que uma instância com a chave errada nunca "batize" o banco.
import { decifrar } from './cripto.js';

export async function conferirChaveMestra(db) {
  // Sem a variável a chave é efêmera (desenvolvimento). Num Postgres de teste, compartilhado entre arquivos, cada um tem a sua.
  if (!process.env.NOTAVEZ_MASTER_KEY || (process.env.NODE_ENV === 'test' && process.env.NOTAVEZ_TESTE_DATABASE_URL)) return;
  const amostra = [];
  for (const tabela of ['prestadores', 'certificados_procurador']) {
    for (const ordem of ['ASC', 'DESC']) {
      amostra.push(...await db.all(`SELECT documento_cifrado AS d FROM ${tabela} WHERE documento_cifrado IS NOT NULL ORDER BY criado_em ${ordem} LIMIT 3`));
    }
  }
  // Um dado isolado corrompido não derruba o servidor: basta um abrir.
  const abre = ({ d }) => { try { decifrar(d); return true; } catch { return false; } };
  if (amostra.length && !amostra.some(abre)) {
    throw new Error('A NOTAVEZ_MASTER_KEY não é a que cifrou os dados deste banco. O servidor não vai subir, para não gravar dados incompatíveis. Volte a chave correta (a cópia guardada no cofre).');
  }
}
