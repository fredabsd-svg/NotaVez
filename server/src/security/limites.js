import { ErroApp } from '../util/erros.js';
import { hashToken } from './cripto.js';
import { chaveIdentificador } from './autenticacao.js';

// Persistência no mesmo banco: limites sobrevivem a restart e são compartilhados
// por processos que usam este banco. Não substitui proteção de volume no ingress.
export function criarLimites(db, { agora = Date.now } = {}) {
  // Tabela limites_requisicoes em db/schema.sql.
  let usos = 0;
  async function consumir(chave, maximo, janelaMs) {
    const instante = agora();
    // Vencidos saem de vez em quando (na primeira chamada deste processo e a cada 200): a contagem não depende disso.
    if (usos++ % 200 === 0) await db.run('DELETE FROM limites_requisicoes WHERE expira_em <= ?', instante).catch(() => {});
    // Nunca guarda e-mail ou IP literal nesta tabela temporária.
    // Hash com a chave do servidor: um dump do banco não permite testar CPFs e e-mails até achar a linha.
    const hash = hashToken(`limite:${chave}`);
    // Um comando só, atômico: pedidos simultâneos (até de contas diferentes) não disputam uma transação.
    const { quantidade } = await db.get(`INSERT INTO limites_requisicoes (chave, quantidade, expira_em) VALUES (?,1,?)
      ON CONFLICT (chave) DO UPDATE SET quantidade = CASE WHEN limites_requisicoes.expira_em <= ? THEN 1 ELSE limites_requisicoes.quantidade + 1 END,
        expira_em = CASE WHEN limites_requisicoes.expira_em <= ? THEN excluded.expira_em ELSE limites_requisicoes.expira_em END
      RETURNING quantidade`, hash, instante + janelaMs, instante, instante);
    if (quantidade > maximo) throw new ErroApp(429, 'Muitas solicitações. Aguarde alguns minutos e tente novamente.');
  }
  async function requisicao(req) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const rota = req.routeOptions?.url || '';
    if (!rota.startsWith('/api/')) return;
    const janela = 15 * 60_000;
    if (/^\/api\/conta\/(entrar|entrar\/confirmar|cadastrar|recuperar|redefinir|redefinir-codigo)$/.test(rota)) {
      // Escritórios com muita gente atrás do mesmo IP: o limite fino (só tentativas erradas) fica na autenticação.
      await consumir(`conta:ip:${req.ip}`, 300, janela);
      const identificador = req.body?.usuario ?? req.body?.email;
      if (typeof identificador === 'string') {
        // Qualquer grafia do mesmo CPF/CNPJ conta como a mesma identidade.
        const chave = chaveIdentificador(identificador);
        if (rota.endsWith('/entrar')) {
          // Por identidade E IP: tentativas de outro lugar não trancam o dono. O teto global da
          // conta fica na autenticação, que conta só erros e isenta o aparelho do dono.
          await consumir(`conta:${rota}:${chave}:ip:${req.ip}`, 15, janela);
        } else await consumir(`conta:${rota}:${chave}`, 5, janela);
      }
    } else if (req.usuario) {
      await consumir(`mutacao:${req.usuario.id}`, 300, 60_000);
      if (/\/emitir$|\/certificado$/.test(rota)) await consumir(`custo:${req.usuario.id}`, 30, 60_000);
    }
  }
  return { consumir, requisicao };
}
