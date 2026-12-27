// Vercel Queues → cópia do OneDrive. Fica em server/ (e não em api/) para achar o @vercel/queue em server/node_modules.
import { QueueClient } from '@vercel/queue';
import { servidorVercel } from '../vercel.js';
import { esperaDaEntrega } from './fila.js';

export function criarConsumidor({ cliente = new QueueClient(), servidor = servidorVercel } = {}) {
  return cliente.handleNodeCallback(async (mensagem) => { await (await servidor()).ctx.filaOneDrive.receber(mensagem); },
    // A reserva da mensagem é renovada sozinha enquanto a cópia roda. O erro devolve a mensagem, com espera cada vez maior;
    // depois de maxDeliveries (vercel.json) ela é descartada, e a rede de segurança publica outra.
    { visibilityTimeoutSeconds: 300, retry: (erro, m) => ({ afterSeconds: esperaDaEntrega(erro, m.deliveryCount) }) });
}
