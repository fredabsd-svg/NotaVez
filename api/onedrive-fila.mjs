// Função PRIVADA da Vercel (sem endereço público): recebe as mensagens da fila da cópia para o OneDrive. O gatilho está em
// vercel.json (functions › experimentalTriggers). O que ela faz: server/src/onedrive/fila.js.
import { criarConsumidor } from '../server/src/onedrive/consumidor.js';

export default criarConsumidor();
