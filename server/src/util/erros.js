// Erro de aplicação com mensagem em linguagem comum para o usuário final.
export class ErroApp extends Error {
  constructor(status, mensagem, extra = {}) {
    super(mensagem);
    this.status = status;
    this.extra = extra;
  }
}
// Concorda o gênero: "Nota não encontrada", "Cliente não encontrado".
export const naoEncontrado = (o = 'Registro') => new ErroApp(404, `${o} não encontrad${/^(Nota|Conversa|Parte)/.test(o) ? 'a' : 'o'}.`);
export const invalido = (mensagem, campos) => new ErroApp(422, mensagem, campos ? { campos } : {});
