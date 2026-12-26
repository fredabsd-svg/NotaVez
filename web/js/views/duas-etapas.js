// Conta › Verificação em duas etapas: ligar (QR ou chave, e o primeiro código), códigos de reserva e desligar.
import { h, anexar, campo, aviso, alerta, folha, data, copiarTexto } from '../ui.js';
import { api } from '../api.js';

const SVG = 'http://www.w3.org/2000/svg';
// Preto no branco também no tema escuro: é assim que as câmeras leem.
function desenhoQr({ lado, desenho }) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `-4 -4 ${lado + 8} ${lado + 8}`);
  svg.setAttribute('class', 'qr-etapa');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR para o aplicativo autenticador');
  const caminho = document.createElementNS(SVG, 'path');
  caminho.setAttribute('d', desenho);
  svg.append(caminho);
  return svg;
}
const campoSenha = () => campo({ rotulo: 'Senha atual', tipo: 'password', atributos: { autocomplete: 'current-password' } });
const campoCodigo = (ajuda) => campo({ rotulo: 'Código do autenticador', ajuda, atributos: { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 16, class: 'entrada-codigo' } });

// Formulário com botão que espera a resposta; o erro vai para o campo que a pessoa precisa corrigir.
function formulario({ campos, botao: texto, classe = 'btn', enviar, extra = null }) {
  const botao = h('button', { class: classe, type: 'submit' }, texto);
  return h('form', { class: 'formulario', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    for (const c of campos) c.erro('');
    botao.disabled = true;
    try { await enviar(); } catch (err) {
      // 401 é a senha; o resto fala do código (o último campo).
      const alvo = err.status === 401 ? campos[0] : campos.at(-1);
      alvo.erro(err.message);
      alvo.entrada.focus();
    } finally { botao.disabled = false; }
  } }, ...campos, botao, extra);
}

function codigosDeReserva(codigos, titulo) {
  const guardei = h('input', { type: 'checkbox', id: 'guardei-reserva' });
  const texto = `Nota Sem Stress: códigos de reserva\n\n${codigos.join('\n')}\n\nCada código entra uma vez, no lugar do número do autenticador.\nGuarde longe do celular e não junto da senha.\n`;
  return [
    h('h3', { tabindex: '-1' }, titulo),
    h('p', {}, 'Guarde estes 10 códigos de reserva. Cada um entra uma vez, se você ficar sem o celular. ', h('strong', {}, 'Eles aparecem só agora.')),
    h('ul', { class: 'codigos-reserva', 'aria-label': 'Códigos de reserva' }, codigos.map((c) => h('li', {}, c))),
    h('div', { class: 'acoes-par' },
      h('button', { class: 'btn', type: 'button', onclick: (e) => copiarTexto(codigos.join('\n'), e.currentTarget) }, 'Copiar'),
      h('a', { class: 'btn', href: URL.createObjectURL(new Blob([texto], { type: 'text/plain' })), download: 'codigos-de-reserva-nota-sem-stress.txt' }, 'Baixar .txt')),
    h('label', { class: 'caixa', for: guardei.id }, guardei, h('span', {}, 'Guardei os códigos em lugar seguro.')),
    h('button', { class: 'btn btn-primario', type: 'button', onclick: () => {
      if (!guardei.checked) { aviso('Marque que guardou os códigos para continuar.'); return; }
      location.reload();
    } }, 'Concluir'),
  ];
}

export function duasEtapas(conta) {
  const corpo = h('div', { class: 'folha-corpo duas-etapas' });
  const cartao = folha({ titulo: 'Verificação em duas etapas' }, corpo);
  const trocar = (...filhos) => { corpo.replaceChildren(); anexar(corpo, ...filhos); corpo.querySelector('h3')?.focus(); cartao.scrollIntoView({ block: 'start' }); };

  function desligada() {
    const senha = campoSenha();
    return [
      h('p', {}, 'Além da senha, o app pede um código de 6 números que muda a cada 30 segundos no seu celular. Quem descobrir a senha não entra.'),
      h('p', { class: 'suave' }, 'Funciona com Google Authenticator, Microsoft Authenticator, Senhas da Apple e outros. Instale um deles antes de começar. Ao ligar, os outros aparelhos saem da conta e entram de novo com o código.'),
      formulario({ campos: [senha], botao: 'Ligar', classe: 'btn btn-primario', enviar: async () => ligando(await api('POST', '/api/conta/duas-etapas/iniciar', { senha: senha.entrada.value })) }),
    ];
  }

  function ligando({ chave, endereco, qr }) {
    const noCelular = matchMedia('(pointer: coarse)').matches;
    const codigo = campoCodigo('Os 6 números que o aplicativo passou a mostrar.');
    const abrir = h('div', {},
      h('p', {}, 'O autenticador está neste celular?'),
      h('a', { class: 'btn', href: endereco }, 'Abrir no autenticador'));
    const ler = h('div', {},
      h('p', {}, noCelular ? 'Está em outro celular? No aplicativo, toque em "+" e leia o QR:' : 'No aplicativo do celular, toque em "+" e leia o QR:'),
      desenhoQr(qr));
    trocar(
      h('h3', { tabindex: '-1' }, '1. Ponha a conta no autenticador'),
      ...(noCelular ? [abrir, ler] : [ler]),
      h('p', {}, 'Não abriu nem leu? No aplicativo, escolha digitar a chave e cole:'),
      h('p', { class: 'chave-etapa' }, chave.match(/.{4}/g).join(' ')),
      h('button', { class: 'btn btn-pequeno', type: 'button', onclick: (e) => copiarTexto(chave, e.currentTarget) }, 'Copiar a chave'),
      alerta('info', 'Mais pessoas usam esta conta? Leia o mesmo QR no celular de cada uma agora. Ele não aparece de novo.'),
      h('h3', {}, '2. Digite o código'),
      formulario({ campos: [codigo], botao: 'Ligar a verificação', classe: 'btn btn-primario',
        extra: h('button', { class: 'btn btn-texto', type: 'button', onclick: () => trocar(...desligada()) }, 'Cancelar'),
        enviar: async () => {
          const r = await api('POST', '/api/conta/duas-etapas/ativar', { codigo: codigo.entrada.value });
          trocar(...codigosDeReserva(r.codigosReserva, 'Verificação ligada'));
        } }));
  }

  function ligada({ desde, codigosRestantes: n, ultimaFalhaEm }) {
    const ajuda = 'Os 6 números do aplicativo ou um código de reserva.';
    const bloco = (titulo, texto, botao, classe, enviar) => {
      const senha = campoSenha();
      const codigo = campoCodigo(ajuda);
      return h('details', {}, h('summary', {}, titulo), h('p', {}, texto),
        formulario({ campos: [senha, codigo], botao, classe, enviar: () => enviar({ senha: senha.entrada.value, codigo: codigo.entrada.value }) }));
    };
    return [
      h('p', {}, h('strong', {}, `Ligada desde ${data(desde.slice(0, 10))}. `), 'O app pede o código sempre que alguém entra nesta conta.'),
      n <= 3 ? alerta('atencao', n ? `${n === 1 ? 'Resta só 1 código' : `Restam só ${n} códigos`} de reserva. Gere outros abaixo.` : 'Os códigos de reserva acabaram. Gere outros abaixo.')
        : h('p', { class: 'suave' }, `Restam ${n} códigos de reserva.`),
      ultimaFalhaEm ? h('p', {}, `Último código errado em ${new Date(ultimaFalhaEm).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}. Não foi você? Alguém sabe a sua senha: troque-a.`) : null,
      bloco('Gerar novos códigos de reserva', 'Os 10 códigos antigos deixam de valer.', 'Gerar novos códigos', 'btn',
        async (corpoPedido) => trocar(...codigosDeReserva((await api('POST', '/api/conta/duas-etapas/codigos', corpoPedido)).codigosReserva, 'Novos códigos de reserva'))),
      bloco('Desligar ou trocar de celular', 'Desligada, a conta volta a entrar só com a senha. Para trocar de celular, desligue e ligue de novo no aparelho novo.', 'Desligar a verificação', 'btn btn-perigo',
        async (corpoPedido) => { await api('POST', '/api/conta/duas-etapas/desligar', corpoPedido); aviso('Verificação em duas etapas desligada.'); location.reload(); }),
    ];
  }

  // Conta que só entra pelo gov.br não tem senha aqui: a segunda etapa dela é a do gov.br.
  if (conta.semSenha || (conta.govbr && !conta.email)) corpo.append(h('p', {}, 'Esta conta entra pelo gov.br. Ligue a verificação em duas etapas no aplicativo gov.br.'));
  else anexar(corpo, ...(conta.duasEtapas?.ativa ? ligada(conta.duasEtapas) : desligada()));
  return cartao;
}
