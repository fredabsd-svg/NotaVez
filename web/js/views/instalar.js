import { h, anexar, aviso, alerta, folha } from '../ui.js';
import { pedirInstalacao, consumirPedidoInstalacao, estado } from '../app.js';

export async function tela() {
  const pedido = pedirInstalacao();
  const instalado = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const passos = (titulo, ...itens) => folha({ titulo }, h('div', { class: 'folha-corpo' }, h('ol', { class: 'passos-numerados' }, itens.map((i) => h('li', {}, i)))));
  const forte = (t) => h('strong', {}, t);
  return {
    titulo: 'Instalar', voltar: true, semAbas: !estado.conta,
    abertura: { tipo: 'trabalho', frase: 'Instalado, o Nota Sem Stress abre em tela cheia e permite preparar notas mesmo sem internet. A emissão sempre precisa de conexão.' },
    // O estado atual e a ação primeiro; depois o passo a passo de cada aparelho.
    node: anexar(h('div', { class: 'instalar' }),
      instalado ? alerta('info', 'O Nota Sem Stress já está instalado neste aparelho.') : null,
      pedido ? h('button', {
        class: 'btn btn-primario btn-grande', type: 'button',
        // O pedido do navegador só vale uma vez: o botão sai junto (as instruções continuam na tela).
        onclick: async (e) => {
          e.currentTarget.remove();
          consumirPedidoInstalacao(pedido);
          pedido.prompt();
          const r = await pedido.userChoice;
          if (r.outcome === 'accepted') aviso('Pronto! Procure o ícone Nota Sem Stress.');
        },
      }, 'Instalar agora') : null,
      h('div', { class: 'colunas colunas-iguais' },
        passos('Android (Chrome)',
          ['Abra o Nota Sem Stress no ', forte('Chrome'), '.'],
          ['Toque no menu ', forte('⋮'), ' (três pontinhos, no alto à direita).'],
          ['Toque em ', forte('Instalar app'), ' ou ', forte('Adicionar à tela inicial'), '.'],
          ['Confirme em ', forte('Instalar'), '. O ícone aparece junto dos seus apps.']),
        passos('iPhone (Safari)',
          ['Abra o Nota Sem Stress no ', forte('Safari'), '.'],
          ['Toque no botão ', forte('Compartilhar'), ' (quadrado com seta para cima, na barra de baixo).'],
          ['Role e toque em ', forte('Adicionar à Tela de Início'), '.'],
          ['Toque em ', forte('Adicionar'), ', no alto à direita.'])),
      estado.conta ? null : h('a', { class: 'btn', href: '#/entrar' }, 'Voltar')),
  };
}
