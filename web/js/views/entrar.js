// Entrada no estilo do Portal da NFS-e: usuário (CPF/CNPJ ou e-mail) e senha,
// primeiro acesso e "Entrar com gov.br" (quando o servidor tem credenciais do Login Único).
import { h, anexar, campo, aviso, alerta, mascaraDocumento, mostrarErros, copiarTexto } from '../ui.js';
import { definirConta, sincronizarTodos, excluirDadosDaConta } from '../store.js';
import { api, ErroApi } from '../api.js';
import { carregarConta, ir } from '../app.js';

const MENSAGENS_GOVBR = {
  cancelado: 'O acesso com gov.br foi cancelado.',
  expirou: 'O acesso com gov.br expirou ou foi aberto em outro navegador. Tente de novo.',
  vincular: 'Já existe uma conta com este CPF ou e-mail. Entre com sua senha e depois vincule o gov.br em Conta.',
  'em-uso': 'Esta conta gov.br já está vinculada a outro acesso do Nota Sem Stress.',
  'ja-vinculada': 'Sua conta já tem outro gov.br vinculado. Desvincule em Conta antes de vincular este.',
  indisponivel: 'O acesso com gov.br ainda não está disponível neste servidor. Use usuário e senha.',
  erro: 'Não foi possível confirmar o acesso com o gov.br. Tente de novo em instantes.',
  excluida: 'Conta excluída. Os dados dela foram apagados do serviço e deste navegador.',
};

// Usuário: a máscara só entra ao sair do campo e só num CPF ou CNPJ completo (números). Mascarar a cada tecla
// estragava e-mails que começam com números.
const mascararUsuario = (v) => (/^[\d./-]*$/.test(v) && [11, 14].includes(v.replace(/\D/g, '').length) ? mascaraDocumento(v) : v);

function botaoGovbr(texto) {
  return h('a', { class: 'btn btn-govbr', href: '/api/conta/govbr/entrar' }, texto, h('strong', {}, 'gov.br'));
}

export async function tela(_, query) {
  // 'codigo': a senha (ou o gov.br) já foi conferida e falta o código do autenticador.
  let modo = query.etapa === 'codigo' ? 'codigo' : query.modo === 'cadastro' ? 'cadastro' : 'entrar';
  let recado = null;
  let govbr = false;
  try { govbr = navigator.onLine && (await api('GET', '/api/conta/govbr')).disponivel; } catch { /* sem gov.br */ }
  const node = h('div');
  // Exclusão confirmada pelo gov.br: apaga também as cópias locais desta conta.
  if (query.govbr === 'excluida' && query.u) { try { await excluirDadosDaConta(query.u); } catch { /* armazenamento indisponível */ } }

  // Marcado por padrão: o app abre já conectado nas próximas vezes (renova a cada uso).
  let seq = 0;
  function manterConectado() {
    const id = `manter-${++seq}`;
    const caixa = h('input', { type: 'checkbox', id, checked: true });
    const wrap = h('label', { class: 'caixa', for: id }, caixa,
      h('span', {}, 'Manter conectado neste aparelho', h('span', { class: 'ajuda' }, 'Você não precisará entrar de novo aqui. Desmarque em computador compartilhado.')));
    wrap.marcado = () => caixa.checked;
    return wrap;
  }

  async function concluirEntrada(entrada, destino) {
    await carregarConta({ permitirOffline: false, substituirTitular: true, usuarioEsperado: entrada.usuarioId });
    sincronizarTodos().catch(() => {});
    ir(destino, { substituir: true });
  }

  function formEntrar() {
    const usuario = campo({
      rotulo: 'CPF, CNPJ ou e-mail',
      atributos: { autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: 254 },
      onchange: (e) => { e.target.value = mascararUsuario(e.target.value); },
    });
    const senha = campo({ rotulo: 'Senha', tipo: 'password', atributos: { autocomplete: 'current-password', required: true } });
    const manter = manterConectado();
    const erro = h('p', { class: 'erro-campo', role: 'alert', hidden: true });
    const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Entrar');
    return h('section', { class: 'folha-parte folha-corpo acesso', 'aria-labelledby': 'acesso-senha' },
      h('h2', { id: 'acesso-senha' }, 'Acesso com usuário e senha'),
      h('form', {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          erro.hidden = true;
          botao.disabled = true;
          try {
            await definirConta(null);
            const entrada = await api('POST', '/api/conta/entrar', { usuario: usuario.entrada.value, senha: senha.entrada.value, lembrar: manter.marcado() });
            if (entrada.segundaEtapa) { modo = 'codigo'; montar(); node.querySelector('input')?.focus(); return; }
            await concluirEntrada(entrada, '/');
          } catch (err) {
            erro.textContent = err instanceof ErroApi ? err.message : 'Não foi possível entrar.';
            erro.hidden = false;
          } finally {
            botao.disabled = false;
            // Desabilitar o botão focado joga o foco para o topo da página: devolve.
            if (document.activeElement === document.body && botao.isConnected) botao.focus();
          }
        },
      }, usuario, senha, manter, erro, botao),
      h('div', { class: 'acesso-links' },
        h('button', { class: 'link', type: 'button', onclick: () => { modo = 'cadastro'; montar(); anunciarModo(); } }, 'Fazer primeiro acesso'),
        h('a', { href: '/recuperar-conta.html' }, 'Esqueci a minha senha')));
  }

  // Segunda etapa: o servidor guarda que a senha foi conferida (10 minutos); aqui só vai o código.
  function formCodigo() {
    const codigo = campo({
      rotulo: 'Código do autenticador', ajuda: 'Os 6 números que aparecem agora no aplicativo. Sem o celular? Digite um código de reserva, de 10 números.',
      atributos: { inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: 16, class: 'entrada-codigo' },
      oninput: () => codigo.erro(''),
    });
    const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Confirmar');
    const voltar = (texto) => { modo = 'entrar'; recado = texto; montar(); anunciarModo(); };
    return h('section', { class: 'folha-parte folha-corpo acesso', 'aria-labelledby': 'acesso-codigo' },
      h('h2', { id: 'acesso-codigo' }, 'Confirme que é você'),
      h('form', {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          codigo.erro('');
          botao.disabled = true;
          try {
            await definirConta(null);
            const entrada = await api('POST', '/api/conta/entrar/confirmar', { codigo: codigo.entrada.value });
            await concluirEntrada(entrada, '/');
            if (entrada.codigosRestantes !== undefined) aviso(`Código de reserva usado. ${entrada.codigosRestantes === 1 ? 'Resta 1' : `Restam ${entrada.codigosRestantes}`}. Gere outros em Conta.`, 8000);
          } catch (err) {
            if (err.dados?.codigo === 'ETAPA_EXPIRADA') { voltar(err.message); return; }
            codigo.erro(err instanceof ErroApi ? err.message : 'Não foi possível entrar.');
            codigo.entrada.focus();
            codigo.entrada.select();
          } finally {
            botao.disabled = false;
            if (document.activeElement === document.body && botao.isConnected) codigo.entrada.focus();
          }
        },
      }, codigo, botao),
      h('div', { class: 'acesso-links' }, h('button', { class: 'link', type: 'button', onclick: () => voltar(null) }, 'Voltar')),
      h('p', { class: 'suave' }, 'Criar uma senha nova não dispensa este código. Perdeu o celular e os códigos de reserva? Fale com o responsável indicado em ', h('a', { href: '/privacidade.html' }, 'Privacidade'), '.'));
  }

  function formCadastro() {
    const documento = campo({
      rotulo: 'CPF ou CNPJ', ajuda: 'Será o seu usuário para entrar, como no Portal da NFS-e.',
      atributos: { inputmode: 'text', autocapitalize: 'characters', autocomplete: 'username', required: true },
      oninput: (e) => { e.target.value = mascaraDocumento(e.target.value); },
    });
    const nome = campo({ rotulo: 'Nome', ajuda: 'Opcional. Seu nome ou o do escritório.', atributos: { autocomplete: 'name', maxlength: 200 } });
    const email = campo({ rotulo: 'E-mail', ajuda: 'Para recuperar a senha. Também serve como usuário.', tipo: 'email', atributos: { autocomplete: 'email', inputmode: 'email', required: true } });
    const senha = campo({ rotulo: 'Senha', ajuda: 'Mínimo de 8 caracteres. É a senha do Nota Sem Stress — não use sua senha gov.br.', tipo: 'password', atributos: { autocomplete: 'new-password', required: true, minlength: 8 } });
    const repetir = campo({ rotulo: 'Repita a senha', tipo: 'password', atributos: { autocomplete: 'new-password', required: true, minlength: 8 } });
    const manter = manterConectado();
    const erro = h('p', { class: 'erro-campo', role: 'alert', hidden: true });
    const botao = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Criar acesso');
    return h('section', { class: 'folha-parte folha-corpo acesso', 'aria-labelledby': 'primeiro-acesso' },
      h('h2', { id: 'primeiro-acesso' }, 'Primeiro acesso'),
      h('form', {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          erro.hidden = true;
          mostrarErros({ documento, email, senha }, {});
          if (senha.entrada.value !== repetir.entrada.value) { repetir.erro('As senhas precisam ser iguais.'); repetir.entrada.focus(); return; }
          repetir.erro('');
          botao.disabled = true;
          try {
            await definirConta(null);
            const entrada = await api('POST', '/api/conta/cadastrar', { documento: documento.entrada.value, nome: nome.entrada.value, email: email.entrada.value, senha: senha.entrada.value, lembrar: manter.marcado() });
            // Antes de seguir: o código de recuperação (troca a senha sem depender de e-mail).
            mostrarCodigo(entrada.codigoRecuperacao, async () => {
              aviso('Acesso criado. Agora cadastre a empresa pelo CNPJ.');
              await concluirEntrada(entrada, '/empresas/nova');
            });
          } catch (err) {
            erro.textContent = err instanceof ErroApi ? err.message : 'Não foi possível criar o acesso.';
            // Erro de um campo à vista já aparece nele: não repete acima do botão.
            erro.hidden = ['documento', 'email', 'senha'].some((k) => err.dados?.campos?.[k] === err.message);
            if (err.dados?.campos) mostrarErros({ documento, email, senha }, err.dados.campos);
          } finally {
            botao.disabled = false;
            // Desabilitar o botão focado joga o foco para o topo da página: devolve.
            if (document.activeElement === document.body && botao.isConnected) botao.focus();
          }
        },
      }, documento, nome, email, senha, repetir, manter, erro, botao),
      h('div', { class: 'acesso-links' },
        h('button', { class: 'link', type: 'button', onclick: () => { modo = 'entrar'; montar(); anunciarModo(); } }, 'Já tenho acesso')));
  }

  function mostrarCodigo(codigo, continuar) {
    if (!codigo) { continuar(); return; }
    node.replaceChildren(cartaoCodigoRecuperacao(codigo, { aoConcluir: continuar, textoBotao: 'Guardei o código — continuar' }));
    node.querySelector('button')?.focus();
  }

  // Trocar entre entrar e primeiro acesso é trocar de tela: título e foco acompanham.
  function anunciarModo() {
    const titulo = modo === 'cadastro' ? 'Primeiro acesso' : 'Entrar';
    document.getElementById('titulo').textContent = titulo;
    document.title = `${titulo} · Nota Sem Stress`;
    const h2 = node.querySelector('h2');
    if (h2) { h2.tabIndex = -1; h2.focus(); }
  }

  function montar() {
    const msg = MENSAGENS_GOVBR[query.govbr];
    node.replaceChildren();
    const texto = recado;
    recado = null;
    anexar(node,
      texto ? alerta('atencao', texto, { atributos: { role: 'alert' } }) : null,
      msg ? alerta(query.govbr === 'excluida' ? 'info' : query.govbr === 'cancelado' ? 'atencao' : 'erro', msg, { atributos: { role: 'alert' } }) : null,
      // Uma folha só: o acesso, o gov.br (quando há) e o rodapé com o que o serviço é.
      h('div', { class: 'folha folha-acesso' },
        modo === 'codigo' ? formCodigo() : modo === 'cadastro' ? formCadastro() : formEntrar(),
        govbr && modo !== 'codigo' ? h('section', { class: 'folha-parte folha-corpo acesso', 'aria-labelledby': 'acesso-govbr' },
          h('h2', { id: 'acesso-govbr' }, 'Acesso via gov.br'),
          h('p', {}, modo === 'cadastro'
            ? 'Prefere não criar senha? Use sua conta gov.br: o CPF vem confirmado e você entra sem senha nova.'
            : 'Entre com a mesma conta gov.br que você usa nos serviços públicos digitais.'),
          botaoGovbr(modo === 'cadastro' ? 'Criar acesso com' : 'Entrar com'),
          h('p', { class: 'suave' }, 'O gov.br só identifica você. Para emitir notas, a Receita continua exigindo o certificado digital A1 da empresa.'))
          : null,
        h('footer', { class: 'folha-rodape acesso-rodape' },
          h('p', {}, 'O Nota Sem Stress é um serviço independente, sem vínculo com o governo. Ele nunca pede nem guarda a sua senha gov.br. O certificado A1 de cada empresa é enviado depois, com segurança.'),
          h('a', { class: 'link', href: '/privacidade.html' }, 'Privacidade: o que o app faz com os seus dados'),
          h('a', { class: 'link', href: '#/instalar' }, 'Como instalar no celular'))),
    );
  }
  montar();
  return { titulo: modo === 'cadastro' ? 'Primeiro acesso' : 'Entrar', node, semAbas: true,
    abertura: { tipo: 'entrada', frase: 'NFS-e de serviço em poucos toques, para MEI, Simples, Presumido e Real — e para quem cuida de várias empresas.' } };
}

// Código de recuperação mostrado uma única vez (no primeiro acesso e quando gerado em Conta).
export function cartaoCodigoRecuperacao(codigo, { aoConcluir, textoBotao = 'Guardei o código' } = {}) {
  const confirmado = h('input', { type: 'checkbox', id: `guardei-${codigo.slice(0, 5)}` });
  const continuar = h('button', { class: 'btn btn-primario', type: 'button', onclick: () => {
    if (!confirmado.checked) { aviso('Marque que guardou o código para continuar.'); return; }
    aoConcluir?.();
  } }, textoBotao);
  const arquivo = URL.createObjectURL(new Blob([`Nota Sem Stress — código de recuperação de senha\n\n${codigo}\n\nUse em "Esqueci a minha senha" > "Tenho o código de recuperação". Vale uma vez; depois de usar, o app mostra um código novo.\n`], { type: 'text/plain' }));
  return h('section', { class: 'cartao cartao-alerta acesso', 'aria-labelledby': 'titulo-codigo' },
    h('h2', { id: 'titulo-codigo' }, 'Guarde seu código de recuperação'),
    h('p', {}, 'Se esquecer a senha, este código cria uma nova sem precisar de e-mail. Ele aparece só agora: copie, baixe ou anote em lugar seguro.'),
    h('p', { class: 'codigo-recuperacao', 'aria-label': `Código: ${codigo.split('').join(' ')}` }, codigo),
    h('div', { class: 'acoes-par' },
      h('button', { class: 'btn', type: 'button', onclick: (e) => copiarTexto(codigo, e.currentTarget) }, 'Copiar'),
      h('a', { class: 'btn', href: arquivo, download: 'codigo-recuperacao-nota-sem-stress.txt' }, 'Baixar .txt')),
    h('label', { class: 'caixa', for: confirmado.id }, confirmado, h('span', {}, 'Guardei o código em lugar seguro.')),
    continuar);
}

