import { h, campo, aviso } from '../ui.js';
import { api } from '../api.js';
import { sair } from '../app.js';
import { cartaoCodigoRecuperacao } from './entrar.js';

// Código de recuperação: troca a senha sem e-mail. Gerar um novo invalida o anterior.
function codigoRecuperacao(conta) {
  const caixa = h('section', { class: 'cartao', 'aria-labelledby': 'titulo-recuperacao' });
  const senha = campo({ rotulo: 'Senha atual', tipo: 'password', atributos: { autocomplete: 'current-password' } });
  const botao = h('button', { class: 'btn', type: 'submit' }, conta.temCodigoRecuperacao ? 'Gerar um código novo' : 'Gerar código de recuperação');
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    botao.disabled = true;
    try {
      const { codigoRecuperacao } = await api('POST', '/api/conta/codigo-recuperacao', { senha: senha.entrada.value });
      caixa.replaceChildren(cartaoCodigoRecuperacao(codigoRecuperacao, { aoConcluir: () => location.reload(), textoBotao: 'Guardei o código' }));
    } catch (err) { senha.erro(err.message); } finally { botao.disabled = false; }
  } }, senha, botao);
  caixa.append(
    h('h2', { id: 'titulo-recuperacao', style: 'margin-top:0' }, 'Código de recuperação de senha'),
    h('p', { class: 'suave' }, conta.temCodigoRecuperacao
      ? 'Você já tem um código. Gere outro se perdeu o anterior (o antigo deixa de valer).'
      : 'Você ainda não tem um código. Com ele, você cria uma senha nova em "Esqueci a minha senha" sem precisar de e-mail.'),
    form);
  return caixa;
}

function acessoGovbr(conta) {
  if (conta.govbr) {
    return h('section', { class: 'cartao cartao-ok' }, h('strong', {}, 'Conta gov.br vinculada'),
      h('p', {}, 'Você pode entrar com o botão "Entrar com gov.br".'),
      h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
        if (!confirm('Desvincular o gov.br? Você continuará entrando com usuário e senha.')) return;
        try { await api('DELETE', '/api/conta/govbr'); aviso('gov.br desvinculado.'); location.reload(); } catch (e) { aviso(e.message, 7000); }
      } }, 'Desvincular gov.br'));
  }
  if (!conta.govbrDisponivel) return null;
  return h('section', { class: 'cartao' }, h('strong', {}, 'Entrar também com gov.br'),
    h('p', {}, 'Vincule sua conta gov.br para entrar sem senha. Se você ainda não tem usuário CPF/CNPJ, o CPF confirmado pelo gov.br passa a ser o seu usuário.'),
    h('button', { class: 'btn btn-govbr', type: 'button', onclick: async () => {
      try { location.href = (await api('POST', '/api/conta/govbr/vincular', {})).url; } catch (e) { aviso(e.message, 7000); }
    } }, 'Vincular minha conta ', h('strong', {}, 'gov.br')));
}

export async function tela(_, query = {}) {
  const [conta, envio] = await Promise.all([api('GET', '/api/conta'), api('GET', '/api/email/config').catch(() => ({ config: null }))]);
  if (query.govbr === 'vinculado') aviso('Conta gov.br vinculada.');
  if (query.govbr === 'pendente') aviso('Há nota com resultado ainda não confirmado. Verifique a situação antes de excluir a conta.', 8000);
  if (query.govbr === 'outro') aviso('A conta gov.br usada agora não é a vinculada a este acesso. Nada foi excluído.', 8000);
  const senha = campo({ rotulo: 'Confirme sua senha para excluir', tipo: 'password', atributos: { autocomplete: 'current-password', required: true } });
  const concordo = h('input', { type: 'checkbox', id: 'exclusao-confirmada', required: true });
  const erro = h('p', { role: 'alert', class: 'erro-campo', hidden: true });
  const botao = h('button', { type: 'submit', class: 'btn btn-perigo' }, 'Excluir minha conta e dados');
  const formulario = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (!concordo.checked || !senha.entrada.value) return;
    botao.disabled = true;
    erro.hidden = true;
    try {
      await api('DELETE', '/api/conta', { senha: senha.entrada.value });
      senha.entrada.value = '';
      window.dispatchEvent(new CustomEvent('notavez:conta-excluida', { detail: conta }));
    } catch (err) { erro.textContent = err.message; erro.hidden = false; }
    finally { botao.disabled = false; }
  } }, senha, h('label', { class: 'caixa', for: 'exclusao-confirmada' }, concordo, h('span', {}, 'Entendo que a exclusão remove minha conta e os dados guardados neste serviço.')), erro, botao);
  const linha = (rotulo, valor) => (valor ? h('div', {}, h('dt', {}, rotulo), h('dd', {}, valor)) : null);
  const node = h('div', {},
    h('dl', { class: 'dados cartao' },
      linha('Nome', conta.nome),
      linha('Usuário (CPF/CNPJ)', conta.documentoFormatado ? `${conta.documentoFormatado}${conta.documentoVerificado ? ' · confirmado pelo gov.br' : ''}` : null),
      linha('E-mail', conta.email || 'Não informado')),
    acessoGovbr(conta),
    conta.govbr && !conta.email ? null : codigoRecuperacao(conta),
    h('section', { class: 'cartao' }, h('h2', { style: 'margin-top:0' }, 'E-mail para enviar notas'),
      envio.config?.configurado
        ? h('p', {}, 'As notas saem por ', h('strong', {}, envio.config.remetenteEmail),
          envio.config.provedorNome ? ` (conta ${envio.config.provedorNome} conectada)` : envio.config.remetenteNome ? ` (como "${envio.config.remetenteNome}")` : ' (com o nome da empresa da nota)', '.')
        : h('p', {}, 'Entre com a sua conta Google ou Microsoft (ou use usuário e senha) para o botão "Enviar ao cliente" mandar a nota com o PDF e o XML.'),
      h('a', { class: `btn ${envio.config?.configurado ? '' : 'btn-primario'}`, href: '#/email' }, envio.config?.configurado ? 'Alterar e-mail de envio' : 'Configurar e-mail de envio')),
    h('section', { class: 'cartao' }, h('h2', { style: 'margin-top:0' }, 'Salvar no OneDrive'),
      h('p', {}, 'De hora em hora, o XML e o PDF das notas de todas as empresas vão para o seu OneDrive, numa pasta por empresa, tipo de nota e mês.'),
      h('a', { class: 'btn', href: '#/onedrive' }, 'Abrir Salvar no OneDrive')),
    h('section', { class: 'cartao' }, h('h2', { style: 'margin-top:0' }, 'Backup e Restauração'),
      h('p', {}, 'Baixe uma cópia completa e cifrada de tudo desta conta (empresas, certificados, notas e XML, clientes, serviços e configurações) e restaure quando precisar.'),
      h('a', { class: 'btn btn-primario', href: '#/backup' }, 'Abrir Backup e Restauração')),
    h('button', { class: 'btn', type: 'button', onclick: sair }, 'Sair da conta'),
    h('p', { class: 'suave' }, 'Ao sair, o app volta para a tela de usuário (CPF, CNPJ ou e-mail) e senha.'),
    h('a', { class: 'btn btn-texto', href: '#/instalar' }, 'Instalar na tela inicial'),
    h('h2', {}, 'Excluir conta'),
    h('p', {}, 'Antes de excluir, baixe os documentos de que precisa. A conta, sessões, perfil, clientes, serviços, rascunhos, notas, registros associados e certificado A1 serão apagados do banco ativo do serviço.'),
    h('p', {}, 'Notas em envio ou com resultado incerto precisam ser verificadas primeiro. Excluir aqui não cancela documentos já emitidos nem apaga registros mantidos pelos sistemas fiscais oficiais.'),
    h('p', {}, 'Os dados locais desta conta serão removidos deste navegador quando possível. Outros aparelhos precisam se conectar para reconhecer a sessão revogada; limpe o armazenamento deles para apagar cópias locais.'),
    h('a', { class: 'btn btn-texto', href: '/privacidade.html' }, 'Consultar privacidade e retenção'),
    // Conta criada pelo gov.br não tem senha: confirma a exclusão entrando de novo no gov.br.
    !conta.email && conta.govbr
      ? h('div', {}, h('label', { class: 'caixa', for: 'exclusao-confirmada' }, concordo, h('span', {}, 'Entendo que a exclusão remove minha conta e os dados guardados neste serviço.')),
        h('button', { type: 'button', class: 'btn btn-perigo', onclick: async (e) => {
          const botao = e.currentTarget; // depois do await, currentTarget já é null
          if (!concordo.checked) { aviso('Marque a confirmação para continuar.'); return; }
          botao.disabled = true;
          try { location.href = (await api('POST', '/api/conta/govbr/excluir', {})).url; } catch (err) { aviso(err.message, 7000); botao.disabled = false; }
        } }, 'Confirmar com gov.br e excluir'))
      : h('div', {}, formulario, h('a', { class: 'btn btn-texto', href: '/recuperar-conta.html' }, 'Esqueci minha senha')));
  return { titulo: 'Conta', aba: 'conta', node };
}
