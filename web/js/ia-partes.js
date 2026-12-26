// Partes da conversa com o assistente: o trabalho (raciocínio e consultas, ao vivo e depois), as mensagens, as notas e
// o cartão de confirmação.
import { h, aviso, moeda, data, icone, ICONES, plural, copiarTexto, situacaoSelo } from './ui.js';
import { formatado } from './markdown.js';
import { estado, entrarNaEmpresa } from './app.js';

export const ICONE_IA = 'M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8zM19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9zM5 15l.7 1.5L7 17l-1.3.6L5 19l-.7-1.4L3 17l1.3-.5z';
export const ICONE_CLIPE = 'M21 11l-8.5 8.5a5 5 0 01-7-7L14 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L15 7';
const FEITO = 'M5 12.5l4.5 4.5L19 7.5';
const FALHOU = 'M6 6l12 12M18 6L6 18';
const PENSAMENTO = 'M9 18h6M10 21h4M12 3a6 6 0 00-3.8 10.6c.8.7 1.3 1.4 1.3 2.4h5c0-1 .5-1.7 1.3-2.4A6 6 0 0012 3z';
const SETA = 'M6 9l6 6 6-6';
export const avatarIa = () => h('div', { class: 'ia-avatar', 'aria-hidden': 'true' }, icone(ICONE_IA));

// ---------------------------------------------------------------- o trabalho do assistente
const CHAVE_ABERTO = 'nss-ia-passos-abertos'; // quem gosta de ver os passos os encontra abertos na próxima resposta
const preferirAberto = () => { try { return localStorage.getItem(CHAVE_ABERTO) === '1'; } catch { return false; } };
const guardarAberto = (v) => { try { localStorage.setItem(CHAVE_ABERTO, v ? '1' : '0'); } catch { /* sem armazenamento */ } };

function resumoDoTrabalho(passos, segundos) {
  const f = passos.filter((p) => p.tipo === 'ferramenta');
  const conta = (g) => f.filter((p) => (p.grupo || 'consulta') === g && !p.erro).length;
  const partes = [conta('consulta') && plural(conta('consulta'), 'consulta', 'consultas'), conta('acao') && plural(conta('acao'), 'alteração', 'alterações'), conta('receita') && plural(conta('receita'), 'passo de emissão', 'passos de emissão')].filter(Boolean);
  const falhas = f.filter((p) => p.erro).length;
  const tempo = segundos >= 60 ? `${Math.floor(segundos / 60)} min ${segundos % 60} s` : `${segundos || 1} s`;
  const lista = partes.length > 1 ? `${partes.slice(0, -1).join(', ')} e ${partes.at(-1)}` : partes[0];
  return { texto: lista ? `Fez ${lista} em ${tempo}` : f.length ? `Trabalhou por ${tempo}` : `Pensou por ${tempo}`, falhas };
}

function linhaPasso(p) {
  if (p.tipo === 'pensamento') {
    const corpo = h('div', { class: 'ia-passo-texto' }, formatado(p.texto));
    const li = h('li', { class: 'ia-passo pensamento' }, icone(PENSAMENTO), h('div', {}, corpo));
    if (p.texto.length > 320) {
      corpo.classList.add('cortado');
      li.lastElementChild.append(h('button', { class: 'ia-mais', type: 'button', onclick: (e) => { const cortado = corpo.classList.toggle('cortado'); e.currentTarget.textContent = cortado ? 'Ver o raciocínio inteiro' : 'Ver menos'; } }, 'Ver o raciocínio inteiro'));
    }
    return li;
  }
  if (p.tipo === 'comentario') return h('li', { class: 'ia-passo comentario' }, icone(ICONES.conversa), h('div', {}, formatado(p.texto)));
  const andando = p.andando;
  return h('li', { class: `ia-passo ${andando ? 'andando' : p.erro ? 'falhou' : 'feito'}` },
    andando ? h('span', { class: 'icone girando', 'aria-hidden': 'true' }) : icone(p.erro ? FALHOU : FEITO),
    h('div', {},
      h('div', { class: 'ia-passo-titulo' }, p.texto, p.empresa ? h('span', { class: 'ia-passo-empresa' }, ` em ${p.empresa}`) : null),
      p.detalhe ? h('div', { class: 'ia-passo-detalhe' }, p.detalhe) : null,
      p.itens?.length ? h('ul', { class: 'ia-passo-itens' }, p.itens.map((t) => h('li', {}, t)), p.mais ? h('li', { class: 'suave' }, `e mais ${p.mais}`) : null) : null));
}

// Quadro do trabalho já terminado: uma linha que abre os passos.
function trabalhoFeito(item) {
  const { passos, segundos } = item;
  if (!passos?.length) return null;
  const { texto, falhas } = resumoDoTrabalho(passos, segundos);
  const lista = h('ol', { class: 'ia-passos' }, passos.map(linhaPasso));
  const d = h('details', { class: 'ia-trabalho', open: preferirAberto() },
    h('summary', { onclick: () => guardarAberto(!d.open) }, icone(FEITO), h('span', { class: 'ia-trabalho-resumo' }, texto), falhas ? h('span', { class: 'ia-trabalho-falhas' }, plural(falhas, 'não deu certo', 'não deram certo')) : null, icone(SETA)),
    lista);
  return d;
}

// Quadro do trabalho em andamento: recebe os eventos e mostra raciocínio, consultas e resposta enquanto acontecem.
// `iniciais`: passos já gravados, quando a conversa é aberta no meio de uma resposta.
export function trabalhoAoVivo({ aoMudar = () => {}, iniciais = [] } = {}) {
  const inicio = Date.now();
  const agora = h('span', { class: 'ia-trabalho-resumo' }, 'Pensando…');
  const tempo = h('span', { class: 'ia-trabalho-tempo' }, '');
  const lista = h('ol', { class: 'ia-passos' }, iniciais.map((p) => linhaPasso(p.semResultado ? { ...p, andando: true } : p)));
  const resposta = h('div', { class: 'ia-resposta' });
  const el = h('div', { class: 'ia-msg ia-assistente ia-ao-vivo' }, avatarIa(),
    h('div', { class: 'ia-corpo' },
      h('div', { class: 'ia-trabalho' }, h('div', { class: 'ia-trabalho-topo' }, h('span', { class: 'icone girando', 'aria-hidden': 'true' }), agora, tempo), lista),
      resposta));
  const anuncio = document.getElementById('anuncio');
  const relogio = setInterval(() => { if (!el.isConnected && Date.now() - inicio > 3000) { clearInterval(relogio); return; } tempo.textContent = `${Math.round((Date.now() - inicio) / 1000)} s`; }, 1000);
  let pensando = null; let escrito = ''; let quadro = 0;
  const dizer = (t) => { agora.textContent = t; if (anuncio) anuncio.textContent = t; };
  const redesenhar = () => { // um desenho por quadro, por mais pedaços que cheguem
    quadro ||= requestAnimationFrame(() => {
      quadro = 0;
      if (pensando) pensando.corpo.firstElementChild.replaceChildren(...formatado(pensando.texto));
      // A linha das respostas prontas ("[[opções: …") vira botões no fim: não aparece crua.
      resposta.replaceChildren(...formatado(escrito.replace(/\s*\[\[?(\s*o[^\]]*)?(\]\]?)?\s*$/i, '')));
      aoMudar();
    });
  };
  const fecharPensamento = () => { if (!pensando) return; const { li, texto } = pensando; pensando = null; if (texto.trim()) li.replaceWith(linhaPasso({ tipo: 'pensamento', texto })); else li.remove(); };
  const passos = new Map();
  return {
    el,
    evento(ev) {
      if (ev.tipo === 'etapa') { dizer('Pensando…'); }
      else if (ev.tipo === 'pensamento') {
        if (!pensando) { const corpo = h('div', { class: 'ia-pensando-agora' }, h('div', { class: 'ia-passo-texto' })); pensando = { texto: '', corpo, li: h('li', { class: 'ia-passo pensamento' }, icone(PENSAMENTO), corpo) }; dizer('Pensando…'); }
        pensando.texto += ev.texto;
        if (pensando.texto && !pensando.li.isConnected) lista.append(pensando.li);
        redesenhar();
      } else if (ev.tipo === 'fim_bloco') { fecharPensamento(); aoMudar(); }
      else if (ev.tipo === 'texto') { fecharPensamento(); if (!escrito) dizer('Escrevendo a resposta…'); escrito += ev.texto; redesenhar(); }
      else if (ev.tipo === 'recomeco') { pensando?.li.remove(); pensando = null; escrito = ''; redesenhar(); }
      else if (ev.tipo === 'preparando') { fecharPensamento(); dizer(`${ev.texto}…`); }
      else if (ev.tipo === 'passo') {
        fecharPensamento();
        // O que foi dito antes de consultar é andamento: sai da resposta e entra na lista.
        if (escrito.trim() && ev.estado === 'fazendo') { lista.append(linhaPasso({ tipo: 'comentario', texto: escrito.trim() })); escrito = ''; resposta.replaceChildren(); }
        const novo = linhaPasso({ ...ev, tipo: 'ferramenta', andando: ev.estado === 'fazendo', erro: ev.estado === 'erro' });
        if (passos.has(ev.id)) passos.get(ev.id).replaceWith(novo); else lista.append(novo);
        passos.set(ev.id, novo);
        dizer(ev.estado === 'fazendo' ? `${ev.texto}…` : 'Pensando…');
        aoMudar();
      }
    },
    parando() { dizer('Parando…'); },
    // `respondeu`: só o sucesso é anunciado. Em erro, parada ou devolução, o leitor de tela não pode ouvir que houve resposta.
    encerrar(respondeu = false) { clearInterval(relogio); if (quadro) cancelAnimationFrame(quadro); if (anuncio && el.isConnected) anuncio.textContent = respondeu ? 'O assistente respondeu.' : ''; },
    dizer,
  };
}

// ---------------------------------------------------------------- mensagens
function cartaoNota(n) {
  const outra = n.empresaId !== estado.conta?.prestadorId;
  // Como nas listas: cliente e valor em cima, número, data e situação embaixo.
  const conteudo = [h('span', { class: 'ia-nota-corpo' },
    h('span', { class: 'ia-nota-topo' }, h('span', { class: 'ia-nota-quem' }, n.cliente), h('strong', {}, moeda(n.valor))),
    h('span', { class: 'ia-nota-pe' }, h('span', { class: 'item-sub' }, [n.nNfse && `NFS-e nº ${n.nNfse}`, data(n.competencia), outra && n.empresaNome].filter(Boolean).join(' · ')), situacaoSelo(n))),
  h('span', { class: 'ia-nota-abrir' }, 'Abrir', icone('M9 6l6 6-6 6'))];
  const destino = `/notas/${encodeURIComponent(n.id)}`;
  return outra ? h('button', { class: 'ia-nota', type: 'button', onclick: () => entrarNaEmpresa(n.empresaId, destino).catch((e) => aviso(e.message)) }, conteudo)
    : h('a', { class: 'ia-nota', href: `#${destino}` }, conteudo);
}

export function mensagem(item, { pendentes = [], aoResponder } = {}) {
  if (item.tipo === 'usuario') {
    return h('div', { class: 'ia-msg ia-usuario' }, h('div', { class: 'ia-usuario-corpo' },
      item.anexos?.length ? h('ul', { class: 'ia-anexos', 'aria-label': 'Arquivos enviados' }, item.anexos.map((a) => h('li', {}, icone(ICONE_CLIPE), h('span', {}, a.nome), a.detalhe ? h('span', { class: 'ia-anexo-detalhe' }, a.detalhe) : null))) : null,
      h('div', { class: 'ia-bolha' }, formatado(item.texto))));
  }
  if (item.tipo === 'aviso') return h('div', { class: 'ia-msg ia-aviso', role: 'note' }, formatado(item.texto));
  // A nota que espera confirmação já aparece no cartão grande, logo abaixo.
  const notas = (item.notas || []).filter((n) => !pendentes.some((p) => p.id === n.id));
  return h('div', { class: 'ia-msg ia-assistente' }, avatarIa(),
    h('div', { class: 'ia-corpo' },
      trabalhoFeito(item),
      item.texto ? h('div', { class: 'ia-resposta' }, formatado(item.texto)) : null,
      notas.length ? h('div', { class: 'ia-notas' }, notas.map(cartaoNota)) : null,
      item.opcoes?.length && aoResponder ? h('div', { class: 'ia-opcoes', role: 'group', 'aria-label': 'Respostas prontas' }, item.opcoes.map((o) => h('button', { class: 'ia-opcao-pronta', type: 'button', onclick: () => aoResponder(o) }, o))) : null,
      item.texto ? h('div', { class: 'ia-msg-pe' }, h('button', { class: 'ia-copiar', type: 'button', onclick: (e) => copiarTexto(item.texto, e.currentTarget.lastElementChild) }, icone(ICONES.copiar), h('span', {}, 'Copiar'))) : null));
}

// ---------------------------------------------------------------- nota pronta: nada sai sem este toque
export function cartaoConfirmacao(n, { aoDecidir, aoCorrigir }) {
  const emitir = h('button', { class: 'btn btn-primario', type: 'button' }, 'Emitir agora');
  const corrigir = h('button', { class: 'btn', type: 'button', onclick: () => aoCorrigir(n) }, 'Corrigir algo');
  const naoEmitir = h('button', { class: 'btn btn-texto', type: 'button' }, 'Agora não');
  const botoes = [emitir, corrigir, naoEmitir];
  const decidir = async (sim) => {
    for (const b of botoes) b.disabled = true;
    if (sim) emitir.textContent = 'Emitindo…';
    try { await aoDecidir(n, sim); } finally { for (const b of botoes) b.disabled = false; emitir.textContent = 'Emitir agora'; }
  };
  emitir.addEventListener('click', () => decidir(true));
  naoEmitir.addEventListener('click', () => decidir(false));
  // A nota mudou depois deste resumo: o botão de emitir sai, para ninguém confirmar o que não viu.
  if (n.mudou) emitir.hidden = true;
  const outra = n.empresaId !== estado.conta?.prestadorId;
  return h('section', { class: 'cartao ia-confirmar', 'aria-label': 'Nota pronta para emitir' },
    h('h2', { class: 'ia-confirmar-topo' }, 'Nota pronta para emitir'),
    // Antes de tudo, o que se confirma: quanto, para quem e como qual empresa.
    h('p', { class: 'ia-confirmar-frase' }, h('strong', { class: 'ia-confirmar-valor' }, moeda(n.valor)),
      h('span', {}, 'para ', h('strong', {}, n.cliente)), h('span', {}, 'como ', h('strong', {}, n.empresaNome || '—'))),
    outra ? h('p', { class: 'ia-real' }, `Atenção: esta nota sai por outra empresa, ${n.empresaNome}.`) : null,
    n.substitui ? h('p', { class: 'ia-real ia-substitui', role: 'alert' }, h('strong', {}, 'Substituição. '), n.substitui) : null,
    n.mudou ? h('p', { class: 'ia-real', role: 'alert' }, 'Esta nota mudou depois do pedido de emissão. Peça ao assistente para conferir de novo, ou abra a nota para revisar e emitir.') : null,
    h('dl', { class: 'ia-resumo' },
      h('dt', {}, 'Serviço'), h('dd', {}, n.servico || '—'),
      h('dt', {}, 'Descrição'), h('dd', {}, n.descricao || '—'),
      h('dt', {}, 'Competência'), h('dd', {}, data(n.competencia)),
      h('dt', {}, 'ISS'), h('dd', {}, n.issRetido ? 'Retido pelo cliente' : 'Não retido'),
      // Retenções, alíquota, local, obra, IBS/CBS…: tudo o que vai na nota além do básico.
      (n.linhas || []).flatMap((l) => [h('dt', {}, l.rotulo), h('dd', {}, l.valor)])),
    (n.avisos || []).map((a) => h('p', { class: 'ia-real' }, h('strong', {}, 'Atenção: '), a)),
    outra ? null : h('a', { class: 'link', href: `#/nota/${n.id}/revisao` }, 'Abrir a revisão completa da nota'),
    h('p', { class: n.homologacao || estado.demo ? 'suave' : 'ia-real' }, estado.demo ? 'Demonstração: a Receita é simulada e nenhuma nota é real.' : n.homologacao
      ? 'Ambiente de testes: a nota não terá validade jurídica.'
      : 'Ao tocar em "Emitir agora", a NFS-e é enviada à Receita e vale como nota fiscal.'),
    h('div', { class: 'ia-confirmar-acoes' }, botoes));
}
