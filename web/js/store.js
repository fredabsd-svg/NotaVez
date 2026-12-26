// Cada titular tem sua própria partição. Sair/expirar preserva seus rascunhos;
// apagar a conta ou descartar um rascunho são ações explícitas.
import { api, ErroApi, definirIdentidadeApi, urlConta } from './api.js';

let bancoP;
function banco() {
  bancoP ??= new Promise((ok, erro) => {
    const req = indexedDB.open('notavez', 2);
    req.onupgradeneeded = () => {
      // As lojas antigas permanecem em quarentena: não é possível provar o dono.
      if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
      if (!req.result.objectStoreNames.contains('rascunhos')) req.result.createObjectStore('rascunhos', { keyPath: 'id' });
      req.result.createObjectStore('contas');
      req.result.createObjectStore('cachePorConta');
      req.result.createObjectStore('rascunhosPorConta', { keyPath: 'chave' });
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => erro(req.error);
  });
  // Abertura recusada (disco cheio, armazenamento bloqueado) não fica guardada: a próxima tentativa abre de novo.
  bancoP.catch(() => { bancoP = undefined; });
  return bancoP;
}
async function op(loja, modo, fn) {
  const db = await banco();
  return new Promise((ok, erro) => {
    const tx = db.transaction(loja, modo);
    const r = fn(tx.objectStore(loja));
    tx.oncomplete = () => ok(r?.result);
    tx.onerror = () => erro(tx.error);
    tx.onabort = () => erro(tx.error);
  });
}
const dono = (c) => c?.usuarioId ? JSON.stringify([c.usuarioId, c.prestadorId || null]) : null;
let contaAtiva = null;
let epoca = 0;
export function contextoConta() { return { conta: contaAtiva, chave: dono(contaAtiva), epoca }; }
export function conferirContexto(ctx) {
  if (!ctx.chave || ctx.epoca !== epoca || ctx.chave !== dono(contaAtiva)) throw new ErroApi(401, { erro: 'A conta mudou. Entre novamente para continuar.' });
}
export async function definirConta(conta) {
  if (dono(conta) !== dono(contaAtiva)) epoca++;
  contaAtiva = conta?.usuarioId ? { ...conta } : null;
  definirIdentidadeApi(contaAtiva);
  const salvarConta = contaAtiva;
  lembrarEmpresaDaAba(salvarConta);
  try {
    await op('contas', 'readwrite', (s) => {
      if (!salvarConta) { s.clear(); return s.put(true, 'encerrada'); }
      s.put(false, 'encerrada');
      // Uma cópia por empresa: sem internet, cada aba reabre a empresa dela.
      if (salvarConta.prestadorId) s.put(salvarConta, `empresa:${salvarConta.prestadorId}`);
      return s.put(salvarConta, 'ativa');
    });
    falhouAoGuardarConta = false;
  } catch {
    // Sem armazenamento o app segue com a conta só na memória: com internet tudo funciona.
    falhouAoGuardarConta = true;
  }
  return contaAtiva;
}
// Quem precisa saber se o aparelho de fato apagou a sessão ("Sair") confere aqui.
let falhouAoGuardarConta = false;
export const contaNaoFoiGuardada = () => falhouAoGuardarConta;
// A empresa aberta é de cada aba: recarregar a aba da empresa A não pode reabri-la na B, aberta noutra aba.
function lembrarEmpresaDaAba(conta) {
  try {
    if (conta?.prestadorId) sessionStorage.setItem('nss-empresa-da-aba', JSON.stringify([conta.usuarioId, conta.prestadorId])); else sessionStorage.removeItem('nss-empresa-da-aba');
  } catch { /* armazenamento indisponível: vale a última empresa aberta no aparelho */ }
}
function empresaDaAba(usuarioId) {
  try { const v = JSON.parse(globalThis.sessionStorage?.getItem('nss-empresa-da-aba') || 'null'); return v && (!usuarioId || v[0] === usuarioId) ? v[1] : null; } catch { return null; }
}
// Encerra só nesta aba (memória), sem mexer na conta guardada que outras abas usam.
export function esquecerContaNestaAba() {
  epoca++;
  contaAtiva = null;
  definirIdentidadeApi(null);
  lembrarEmpresaDaAba(null);
}
// A conta aberta neste aparelho, com a empresa desta aba (ou a última aberta, numa aba nova).
export async function contaGuardada() {
  const ativa = await op('contas', 'readonly', (s) => s.get('ativa'));
  const daAba = ativa && empresaDaAba(ativa.usuarioId);
  if (!daAba || daAba === ativa.prestadorId) return ativa;
  return (await op('contas', 'readonly', (s) => s.get(`empresa:${daAba}`))) || ativa;
}
export const sessaoEncerrada = () => op('contas', 'readonly', (s) => s.get('encerrada'));
export async function recuperarContaOffline() {
  let guardada;
  try { guardada = await contaGuardada(); } catch { return contaAtiva; }
  return definirConta(guardada || null);
}
export async function temLegadoEmQuarentena() {
  return (await op('rascunhos', 'readonly', (s) => s.getAll())).length > 0;
}
const chaveLocal = (ctx, id) => `${ctx.chave}:${id}`;
export async function kvLer(k) {
  const ctx = contextoConta(); conferirContexto(ctx);
  const v = await op('cachePorConta', 'readonly', (s) => s.get(chaveLocal(ctx, k))).catch(() => undefined);
  conferirContexto(ctx); return v;
}
export async function kvGravar(k, v, ctx = contextoConta()) {
  conferirContexto(ctx);
  // É só a cópia para uso sem internet: se o aparelho não a guarda, a tela abre assim mesmo.
  await op('cachePorConta', 'readwrite', (s) => s.put(v, chaveLocal(ctx, k))).catch(() => {});
  conferirContexto(ctx);
}
// Aparelho que não guarda (cheio ou bloqueado): com internet, o rascunho fica na memória desta aba só até subir
// para a conta. Sem internet, falha com aviso: nada aparece como salvo sem estar.
const naMemoria = new Map();
const semEspaco = () => new ErroApi(507, { erro: 'Não foi possível salvar neste aparelho: o armazenamento está cheio ou bloqueado. Conecte-se à internet ou libere espaço.' });
export async function rascunhoLocal(id, ctx = contextoConta()) {
  conferirContexto(ctx);
  const k = chaveLocal(ctx, id);
  const r = naMemoria.get(k) ?? await op('rascunhosPorConta', 'readonly', (s) => s.get(k)).catch(() => undefined);
  conferirContexto(ctx); return r;
}
export async function rascunhosLocais() {
  const ctx = contextoConta(); conferirContexto(ctx);
  const guardados = await op('rascunhosPorConta', 'readonly', (s) => s.getAll()).catch(() => []);
  conferirContexto(ctx);
  const todos = new Map([...guardados, ...naMemoria.values()].map((r) => [r.chave, r]));
  return [...todos.values()].filter((r) => r.dono === ctx.chave);
}
export async function removerLocal(id) {
  const ctx = contextoConta(); conferirContexto(ctx);
  const k = chaveLocal(ctx, id);
  const soNaMemoria = naMemoria.delete(k);
  return op('rascunhosPorConta', 'readwrite', (s) => s.delete(k)).catch((e) => { if (!soNaMemoria) throw e; });
}
// Percorre a loja e apaga o que é do titular. A chave começa com JSON.stringify([usuarioId, prestadorId]):
// as tabelas públicas (`publico:`) não casam e ficam.
async function apagarDoTitular(loja, usuarioId, apagar = () => true) {
  await op(loja, 'readwrite', (s) => {
    const req = s.openCursor();
    req.onsuccess = () => {
      const c = req.result; if (!c) return;
      if (String(c.key).startsWith(`[${JSON.stringify(usuarioId)},`) && apagar(c.value)) c.delete();
      c.continue();
    };
  });
}
// Ao sair: listas, cadastros e perfil deixam o aparelho (pode ser um computador de outra pessoa), e também as
// cópias de rascunhos que já estão na conta. O que ainda não subiu fica, para o mesmo titular.
export async function apagarCopiasDaConta(usuarioId) {
  if (!usuarioId) return;
  // Na memória (aparelho que não grava) vale a mesma regra: o que não subiu não se apaga.
  for (const [k, r] of naMemoria) if (r.usuarioId === usuarioId && r.sincronizado) naMemoria.delete(k);
  await apagarDoTitular('cachePorConta', usuarioId);
  await apagarDoTitular('rascunhosPorConta', usuarioId, (r) => r.sincronizado === true || (r.emBranco === true && !r.noServidor));
}
export async function excluirDadosDaConta(usuarioId) {
  if (!usuarioId) throw new Error('Titular não informado.');
  for (const k of naMemoria.keys()) if (k.startsWith(`[${JSON.stringify(usuarioId)},`)) naMemoria.delete(k);
  for (const loja of ['cachePorConta', 'rascunhosPorConta']) await apagarDoTitular(loja, usuarioId);
  const ativa = await op('contas', 'readonly', (s) => s.get('ativa'));
  if (ativa?.usuarioId === usuarioId || contaAtiva?.usuarioId === usuarioId) await definirConta(null);
}
export async function limparTudo() {
  const ctx = contextoConta(); conferirContexto(ctx);
  return excluirDadosDaConta(ctx.conta.usuarioId);
}
async function alterarRegistro(ctx, id, fn) {
  conferirContexto(ctx);
  const k = chaveLocal(ctx, id);
  let reg;
  try {
    if (naMemoria.has(k)) {
      // Havia uma versão só na memória: ela é a mais nova. Tenta levá-la para o aparelho.
      reg = fn(naMemoria.get(k));
      if (reg) { reg = { ...reg, soMemoria: false }; await op('rascunhosPorConta', 'readwrite', (s) => s.put(reg)); naMemoria.delete(k); }
    } else {
      reg = await op('rascunhosPorConta', 'readwrite', (s) => {
        const resultado = {};
        const req = s.get(k);
        req.onsuccess = () => {
          resultado.result = fn(req.result);
          if (resultado.result) s.put(resultado.result);
        };
        return resultado;
      });
    }
  } catch {
    if (!navigator.onLine) throw semEspaco();
    const atual = naMemoria.get(k) ?? await op('rascunhosPorConta', 'readonly', (s) => s.get(k)).catch(() => undefined);
    reg = fn(atual);
    if (reg) { reg = { ...reg, soMemoria: true }; naMemoria.set(k, reg); }
  }
  conferirContexto(ctx); return reg;
}
// As revisões do rascunho que esta aba carregou ou gravou. Duas abas dividem o mesmo registro:
// sem isto, a tela parada regravaria tudo por cima do que a outra mudou, já com a versão nova da conta.
const bases = new Map();
export function marcarBase(id, revisaoLocal, ctx = contextoConta()) { bases.set(chaveLocal(ctx, id), new Set([revisaoLocal])); }
export async function salvarLocal(id, rascunho, extra = {}, ctx = contextoConta(), { daTela = false } = {}) {
  const snapshot = structuredClone(rascunho);
  const extras = structuredClone(extra);
  const k = chaveLocal(ctx, id);
  let outraAba = false;
  const reg = await alterarRegistro(ctx, id, (atual) => {
    // Conferido dentro da transação: teclas seguidas entram na fila e cada uma vê a revisão da anterior.
    if (daTela && atual && bases.has(k) && !bases.get(k).has(atual.revisaoLocal)) { outraAba = true; return null; }
    const novo = { ...atual, ...extras, id, chave: k, dono: ctx.chave,
      usuarioId: ctx.conta.usuarioId, prestadorId: ctx.conta.prestadorId || null,
      rascunho: snapshot, sincronizado: extras.sincronizado === true,
      // `extra.revisaoLocal`: quem só recopia o que já estava (mesmo conteúdo) não muda a revisão.
      revisaoLocal: extras.revisaoLocal || crypto.randomUUID(), atualizadoEm: new Date().toISOString() };
    if (!bases.has(k)) bases.set(k, new Set());
    bases.get(k).add(novo.revisaoLocal);
    return novo;
  });
  if (outraAba) throw new ErroApi(409, { erro: 'Não salvo: este rascunho foi alterado em outra aba. Abra o rascunho de novo antes de continuar.', codigo: 'RASCUNHO_OUTRA_ABA' });
  return reg;
}
async function validarSessao(ctx) {
  conferirContexto(ctx);
  const c = await api('GET', urlConta(ctx.conta.prestadorId));
  conferirContexto(ctx);
  // Página de filtro ou proxy no lugar da resposta: vale como sem conexão, não como troca de conta.
  if (!c?.usuarioId) throw new ErroApi(0);
  if (c.usuarioId === ctx.conta.usuarioId && !c.prestadorId && ctx.conta.prestadorId) {
    // Mesma conta, empresa excluída em outra tela: a pessoa escolhe outra, sem sair.
    window.dispatchEvent(new CustomEvent('notavez:empresa-indisponivel'));
    throw new ErroApi(409, { erro: 'Esta empresa não está mais disponível na sua conta.', codigo: 'EMPRESA_INDISPONIVEL' });
  }
  if (dono(c) !== ctx.chave) {
    window.dispatchEvent(new CustomEvent('notavez:sessao-expirada'));
    throw new ErroApi(401, { erro: 'A conta mudou. Seus rascunhos continuam guardados para o titular.' });
  }
}
// Os campos digitados, sem o que o servidor completa ou reescreve, para reconhecer um envio nosso.
const NUMERICOS = new Set(['valor', 'pAliq', 'pTotTribSN', 'valorContribuicoes', 'irrf', 'cp']);
function normalizar(v, chave) {
  if (v === null || v === undefined || v === false || v === '') return undefined;
  if (Array.isArray(v)) return v.length ? [...v].sort() : undefined;
  if (typeof v === 'object') {
    const pares = Object.keys(v).sort().map((k) => [k, normalizar(v[k], k)]).filter(([, x]) => x !== undefined);
    return pares.length ? Object.fromEntries(pares) : undefined;
  }
  // Valor que não é número fica como texto: dois ilegíveis diferentes não podem virar "iguais".
  if (NUMERICOS.has(chave) && Number.isFinite(Number(String(v).replace(',', '.')))) return Number(String(v).replace(',', '.'));
  return typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim() || undefined : v;
}
function mesmoDigitado(enviado, naConta) {
  // O tomador de um cliente cadastrado e o vínculo de substituição vêm do servidor.
  const limpar = ({ tomador, substituicao, ...r }) => normalizar(r.clienteId ? r : { ...r, tomador });
  return JSON.stringify(limpar(enviado || {})) === JSON.stringify(limpar(naConta || {}));
}
// Uma aba por vez envia o mesmo rascunho; a segunda, ao chegar a vez dela, já o encontra enviado.
const comTrava = (nome, fn) => (globalThis.navigator?.locks?.request ? navigator.locks.request(nome, fn) : fn());
const sincronizacoes = new Map();
export function sincronizar(id) {
  const ctx = contextoConta(); conferirContexto(ctx);
  const chave = `${ctx.epoca}:${chaveLocal(ctx, id)}`;
  if (sincronizacoes.has(chave)) return sincronizacoes.get(chave);
  const p = ateFicarEmDia(id, ctx).finally(() => sincronizacoes.delete(chave));
  sincronizacoes.set(chave, p); return p;
}
// O que foi digitado enquanto a gravação anterior estava a caminho vai em seguida: "Salvo na conta" vale para tudo o que está na tela.
async function ateFicarEmDia(id, ctx) {
  const enviar = () => comTrava(`nss:${chaveLocal(ctx, id)}`, () => sincronizarRegistro(id, ctx));
  let nota = await enviar();
  for (let i = 0; nota && i < 5; i++) {
    const reg = await rascunhoLocal(id, ctx);
    if (!reg || reg.sincronizado || reg.conflito) break;
    nota = await enviar();
  }
  return nota;
}
async function sincronizarRegistro(id, ctx) {
  let reg = await rascunhoLocal(id, ctx);
  if (!reg || reg.sincronizado) return null;
  if (reg.conflito) throw new ErroApi(409, { erro: 'Há uma alteração em outro aparelho. Escolha qual rascunho manter.', codigo: 'CONFLITO_RASCUNHO' });
  try {
    await validarSessao(ctx);
    let nota;
    if (!reg.noServidor) {
      // Persistir o primeiro payload antes de enviá-lo permite repetir um POST
      // cuja resposta se perdeu, sem confundir edições posteriores com sucesso.
      if (!reg.criacao) {
        reg = await alterarRegistro(ctx, id, (atual) => ({ ...atual, criacao: { rascunho: atual.rascunho, revisaoLocal: atual.revisaoLocal } }));
      }
      const res = await api('POST', '/api/notas', { id, rascunho: reg.criacao.rascunho });
      nota = res.nota; conferirContexto(ctx);
      const atual = await rascunhoLocal(id, ctx);
      if (!atual) return nota;
      if (nota.versao !== 1 || !['rascunho', 'rejeitada'].includes(nota.situacao)) {
        await alterarRegistro(ctx, id, (ultimo) => ultimo && ({ ...ultimo, noServidor: true, versao: nota.versao, conflito: nota }));
        throw new ErroApi(409, { erro: 'Este rascunho mudou na conta. Sua cópia foi preservada.', codigo: 'CONFLITO_RASCUNHO' });
      }
      reg = await alterarRegistro(ctx, id, (ultimo) => {
        if (!ultimo) return null;
        const igual = ultimo.revisaoLocal === reg.criacao.revisaoLocal;
        return { ...ultimo, noServidor: true, versao: nota.versao, criacao: null, sincronizado: igual,
          ...(igual ? { rascunho: nota.rascunho } : {}) };
      });
      if (!reg || reg.sincronizado) return nota;
    }
    if (!Number.isInteger(reg.versao) || reg.versao < 1) {
      const res = await api('GET', `/api/notas/${id}`);
      await alterarRegistro(ctx, id, (ultimo) => ultimo && ({ ...ultimo, conflito: res.nota }));
      throw new ErroApi(409, { erro: 'Confirme qual versão do rascunho manter.', codigo: 'CONFLITO_RASCUNHO' });
    }
    // Guardado antes de enviar: se a resposta se perder, o 409 seguinte é reconhecido como nosso. A anotação sai do
    // registro de agora, que é o que vai no PUT: a pessoa pode ter digitado enquanto a sessão era conferida.
    reg = await alterarRegistro(ctx, id, (atual) => atual && ({ ...atual, envios: [...(atual.envios || []).filter((e) => e.versao === atual.versao),
      { versao: atual.versao, rascunho: atual.rascunho, revisaoLocal: atual.revisaoLocal }].slice(-5) })) || reg;
    const res = await api('PUT', `/api/notas/${id}`, { rascunho: reg.rascunho, versao: reg.versao });
    nota = res.nota; conferirContexto(ctx);
    await alterarRegistro(ctx, id, (atual) => {
      if (!atual) return null;
      const igual = atual.revisaoLocal === reg.revisaoLocal;
      return { ...atual, noServidor: true, versao: nota.versao, envios: [],
        sincronizado: igual, ...(igual ? { rascunho: nota.rascunho } : {}) };
    });
    return nota;
  } catch (e) {
    if (e instanceof ErroApi && e.status === 409 && !['CONTA_ALTERADA', 'EMPRESA_INDISPONIVEL'].includes(e.dados.codigo)) {
      const atual = await rascunhoLocal(id, ctx);
      // Outra aba já o enviou (navegador sem trava): não há o que escolher.
      if (atual?.sincronizado) return null;
      if (atual && !atual.conflito) {
        let remota = null;
        try { remota = (await api('GET', `/api/notas/${id}`)).nota; } catch { /* cópia local preservada */ }
        // A conta está um passo à frente e com o que este aparelho enviou: foi o nosso PUT cuja resposta se perdeu.
        const meu = ['rascunho', 'rejeitada'].includes(remota?.situacao)
          && (atual.envios || []).find((x) => remota.versao === x.versao + 1 && mesmoDigitado(x.rascunho, remota.rascunho));
        if (meu) {
          await alterarRegistro(ctx, id, (ultimo) => {
            if (!ultimo) return null;
            const igual = ultimo.revisaoLocal === meu.revisaoLocal;
            return { ...ultimo, versao: remota.versao, envios: [], sincronizado: igual, ...(igual ? { rascunho: remota.rascunho } : {}) };
          });
          return remota; // o que foi digitado depois segue agora (ateFicarEmDia)
        }
        // Sem ler a conta não dá para saber se foi o nosso envio: tenta de novo depois, sem marcar conflito.
        if (!remota && atual.envios?.length) return null;
        await alterarRegistro(ctx, id, (ultimo) => ultimo && ({ ...ultimo, conflito: remota || { indisponivel: true } }));
      }
    }
    if (e instanceof ErroApi && e.status === 0) {
      if (reg?.soMemoria) throw semEspaco(); // nada foi guardado em lugar nenhum
      return null;
    }
    throw e;
  }
}
export async function resolverConflito(id, manterLocal) {
  const ctx = contextoConta();
  await validarSessao(ctx);
  const local = await rascunhoLocal(id, ctx);
  const { nota } = await api('GET', `/api/notas/${id}`); conferirContexto(ctx);
  if (!['rascunho', 'rejeitada'].includes(nota.situacao)) {
    // Emitida (em outro aparelho): a cópia daqui não tem mais uso, e só a pessoa decide apagá-la.
    // Resultado ainda incerto (enviando/pendente): fica, porque a nota pode voltar como recusada.
    if (!manterLocal && !['enviando', 'pendente'].includes(nota.situacao)) { await removerLocal(id); return nota; }
    throw new ErroApi(409, { erro: 'A nota já foi enviada. A cópia local foi preservada; consulte o resultado antes de descartar.' });
  }
  await salvarLocal(id, manterLocal ? local.rascunho : nota.rascunho,
    { noServidor: true, versao: nota.versao, conflito: null, criacao: null, envios: [], sincronizado: !manterLocal,
      ...(!manterLocal ? { meta: { cliente: nota.tomadorExibicao, servicoNacional: nota.servicoNacional } } : {}) }, ctx);
  return manterLocal ? sincronizar(id) : nota;
}
export async function sincronizarTodos() {
  for (const r of await rascunhosLocais()) {
    if (!r.sincronizado && !r.conflito && !(!r.noServidor && r.emBranco === true)) { try { await sincronizar(r.id); } catch (e) { if (e.status === 401 || ['CONTA_ALTERADA', 'EMPRESA_INDISPONIVEL'].includes(e.dados?.codigo)) break; } }
  }
}

// Tabelas oficiais completas, guardadas para busca sem internet. São públicas e iguais para todas as empresas:
// uma cópia por aparelho (e não por empresa, que num escritório somava dezenas de MB).
const tabelas = {};
const baixando = {};
let sinonimos = {};
const chavePublica = (nome) => `publico:tabela:${nome}`;
const usarTabela = (nome, t) => { tabelas[nome] = t[nome]; if (nome === 'servicos') sinonimos = t.sinonimos || {}; return tabelas[nome]; };
async function baixarTabela(nome, versao = '') {
  const t = await api('GET', `/api/tabelas/completas/${nome}${versao ? `?v=${encodeURIComponent(versao)}` : ''}`);
  await op('cachePorConta', 'readwrite', (s) => s.put(t, chavePublica(nome))).catch(() => {});
  return usarTabela(nome, t);
}
export async function tabela(nome) {
  if (tabelas[nome]) return tabelas[nome];
  // Várias buscas ao mesmo tempo (a pessoa digitando) esperam o mesmo download.
  baixando[nome] ??= (async () => {
    const guardada = await op('cachePorConta', 'readonly', (s) => s.get(chavePublica(nome))).catch(() => undefined);
    if (guardada?.[nome]) { usarTabela(nome, guardada); conferirVersao(nome, guardada.versao); return tabelas[nome]; }
    if (!navigator.onLine) return [];
    const t = await baixarTabela(nome);
    limparTabelasAntigas().catch(() => {});
    return t;
  })().finally(() => { delete baixando[nome]; });
  return baixando[nome];
}
// Código novo publicado pela Receita: a cópia do aparelho é usada na hora e trocada por trás quando a versão muda.
async function conferirVersao(nome, versao) {
  if (!navigator.onLine) return;
  try {
    const { tabelas: v } = await api('GET', '/api/tabelas/versoes');
    const atual = { municipios: v.anexoA, servicos: v.anexoB }[nome];
    if (atual && atual !== versao) await baixarTabela(nome, atual);
  } catch { /* confere na próxima abertura */ }
}
// Cópias por empresa, de versões anteriores do app.
async function limparTabelasAntigas() {
  await op('cachePorConta', 'readwrite', (s) => {
    const req = s.openKeyCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return; if (/:tabela:(municipios|servicos)$/.test(c.key) && !String(c.key).startsWith('publico:')) s.delete(c.key); c.continue(); };
  });
}
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Hífen, apóstrofo (o do teclado do celular é outro: ’) e espaços contam como a mesma coisa: "Ji-Paraná".
const nomeDeCidade = (s) => semAcento(s).replace(/[-'’‘´`\s]+/g, ' ').trim();
export async function buscarMunicipio(q) {
  const t = semAcento(q).trim().replace(/[-/,\s]+$/, '');
  if (t.length < 2) return [];
  // O hífen pode ser do nome ou separar a UF: valem as duas leituras ("ji-pa" digitado pela metade também acha).
  const [, parte, uf] = t.match(/^(.*?)\s*[-/,]\s*([a-z]{2})$/) || [];
  const inteiro = nomeDeCidade(t);
  const nome = parte === undefined ? inteiro : nomeDeCidade(parte);
  const lista = (await tabela('municipios')).filter((m) => {
    const n = nomeDeCidade(m.nome);
    return n.includes(inteiro) || (!!uf && m.uf.toLowerCase() === uf && n.includes(nome));
  });
  // O nome exato vem primeiro ("Palmas" antes de "Palmas de Monte Alto"), depois os que começam com o que foi digitado.
  const peso = (m) => { const n = nomeDeCidade(m.nome); return Math.max(...[inteiro, nome].map((x) => (n === x ? 2 : Number(n.startsWith(x))))); };
  // Nomes iguais em estados diferentes (Palmas/TO e Palmas/PR): primeiro a do estado da empresa.
  const uf2 = String(contaAtiva?.empresaMunicipioIbge || '').slice(0, 2);
  const perto = (m) => Number(!!uf2 && m.ibge.startsWith(uf2));
  return lista.sort((a, b) => peso(b) - peso(a) || perto(b) - perto(a)).slice(0, 12);
}
export async function municipioPorCodigo(ibge) {
  return (await tabela('municipios')).find((m) => m.ibge === ibge) || null;
}
export async function buscarServicoNacional(q) {
  const t = semAcento(q).trim();
  if (t.length < 2) return [];
  const dig = t.replace(/\D/g, '');
  const palavras = t.split(/\s+/);
  const lista = await tabela('servicos');
  return lista.filter((s) => (dig.length >= 2 && s.codigo.replace(/^0/, '').startsWith(dig.replace(/^0/, '')))
    || palavras.every((p) => [p, ...(Object.hasOwn(sinonimos, p) ? sinonimos[p] : []).map(semAcento)].some((x) => semAcento(`${s.descricao} ${s.item}`).includes(x)))).slice(0, 15);
}
export async function servicoNacionalPorCodigo(c) {
  return (await tabela('servicos')).find((s) => s.codigo === c) || null;
}

// Cópias de apoio para uso sem internet.
export async function comCache(chave, buscar) {
  const ctx = contextoConta(); conferirContexto(ctx);
  try {
    const v = await buscar();
    conferirContexto(ctx);
    await kvGravar(chave, v, ctx);
    return v;
  } catch (e) {
    if (e instanceof ErroApi && e.status === 0) {
      conferirContexto(ctx);
      const v = await kvLer(chave);
      if (v) return v;
    }
    throw e;
  }
}

// Aviso do Início "conecte o OneDrive": quem não usa dispensa, neste aparelho e nesta conta.
const chaveSemOneDrive = () => `nss-sem-onedrive:${contaAtiva?.usuarioId || ''}`;
export const semAvisoDoOneDrive = () => { try { return localStorage.getItem(chaveSemOneDrive()) === '1'; } catch { return false; } };
export function dispensarAvisoDoOneDrive(dispensar) {
  try { if (dispensar) localStorage.setItem(chaveSemOneDrive(), '1'); else localStorage.removeItem(chaveSemOneDrive()); } catch { /* sem armazenamento, o aviso continua */ }
}
