import { criarApp } from './app.js';
import { config } from './config.js';

const app = await criarApp();
await app.listen({ port: config.porta, host: config.host });
console.log(`Nota Sem Stress em http://localhost:${config.porta} — ambiente padrão: ${config.ambientePadrao}${config.dev ? ' (desenvolvimento: dados em memória)' : ''}`);

// Verificação periódica de notas pendentes (consulta antes de reenviar).
const intervalo = setInterval(() => app.ctx.emissao.verificarPendentes().then(() => app.ctx.dfe.verificarPendentes()).then(() => app.ctx.tarefaConcluida('pendentes'), (e) => app.log.error(e)), 2 * 60_000);
for (const sinal of ['SIGINT', 'SIGTERM']) {
  process.on(sinal, async () => { clearInterval(intervalo); await app.close(); process.exit(0); });
}

// Sincronização periódica com a Receita (ADN): notas tomadas e notas emitidas fora do app, de todas as
// empresas com certificado válido, uma por vez, de hora em hora (NOTAVEZ_SINCRONIZACAO_HORAS muda; 0 desliga). Só leitura.
// Em seguida, as NF-e recebidas. As notas novas pedem a cópia para o OneDrive na hora (onedrive/fila.js).
if (config.sincronizacaoHoras > 0) {
  const LIMITE_MS = 20 * 60_000;
  const sincronizar = async () => {
    const rodar = (nome, tarefa) => tarefa.then((r) => app.ctx.anotarRodadas({ [nome]: r }), (e) => app.log.error(e));
    await rodar('notas', app.ctx.tomadas.sincronizarTodas({ recenteMs: 30 * 60_000 }));
    await rodar('nfe', app.ctx.nfeRecebidas.sincronizarTodas({ ateMs: Date.now() + LIMITE_MS }));
  };
  setTimeout(sincronizar, 5 * 60_000).unref(); // primeira rodada pouco depois de subir
  setInterval(sincronizar, config.sincronizacaoHoras * 3600_000).unref();
}

// Rede de segurança da cópia para o OneDrive: a cada 30 minutos, retoma a conta que tem o que copiar.
const conferirOneDrive = () => app.ctx.filaOneDrive.verificar().catch((e) => app.log.error(e));
setTimeout(conferirOneDrive, 60_000).unref();
setInterval(conferirOneDrive, 30 * 60_000).unref();
