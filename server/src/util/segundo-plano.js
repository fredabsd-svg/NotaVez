// Trabalho que não segura a resposta. Na Vercel a função congela ao responder: `waitUntil` pede para ela terminar isto antes.
export function emSegundoPlano(promessa, nome = 'segundo plano') {
  const p = Promise.resolve(promessa).catch((e) => { console.error(`[${nome}] ${e?.message || e}`); });
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(p);
  return p;
}
