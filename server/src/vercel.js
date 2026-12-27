// O servidor das funções da Vercel: sobe uma vez por instância e é reaproveitado.
import { criarApp } from './app.js';

let pronto = null;
export function servidorVercel() {
  pronto ??= criarApp({ servirWeb: false }).then(async (app) => { await app.ready(); return app; })
    .catch((e) => { pronto = null; throw e; }); // falhou ao subir (ex.: banco fora): a próxima chamada tenta de novo
  return pronto;
}
