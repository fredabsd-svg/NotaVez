import { excluirDadosDaConta } from './store.js';

async function requisitar(metodo, url, corpo, identidade) {
  const r = await fetch(url, { method: metodo, credentials: 'same-origin', headers: {
    Accept: 'application/json', ...(identidade ? { 'X-NotaVez-Usuario': identidade.usuarioId, 'X-NotaVez-Prestador': identidade.prestadorId || '' } : {}), ...(metodo !== 'GET' ? { 'Content-Type': 'application/json', 'X-NotaVez': '1' } : {}),
  }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  // Falha da hospedagem (502, 504) não vem em JSON: sem isto, a tela mostrava um erro técnico em inglês.
  const dados = await r.json().catch(() => null);
  if (!r.ok || !dados) {
    throw Object.assign(new Error(dados?.erro || 'O servidor não respondeu como esperado. Não foi possível confirmar o que aconteceu. Aguarde alguns minutos e confira antes de repetir.'), { status: r.status });
  }
  return dados;
}
const DEPOIS_DE_REDEFINIR = 'Por segurança, a emissão automática pelo assistente fica desligada e um provedor de IA com endereço próprio, se houvesse, é apagado. Em Conta, confira o e-mail de envio e o OneDrive conectados. Se a verificação em duas etapas estava ligada, ela continua: tenha o código do autenticador à mão.';
function configurarForm(id, acao) {
  const form = document.getElementById(id);
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const resultado = document.getElementById('resultado');
    const botao = form.querySelector('button');
    botao.disabled = true;
    resultado.textContent = 'Aguarde…';
    try { await acao(form, resultado); }
    catch (err) { resultado.textContent = err instanceof TypeError ? 'Sem conexão. Tente novamente quando estiver online.' : err.message; }
    finally {
      botao.disabled = false;
      // Desabilitar o botão focado joga o foco para o topo da página: devolve.
      if (document.activeElement === document.body) botao.focus();
    }
  });
}
configurarForm('excluir-conta', async (form, resultado) => {
  // Não usa sessão anterior: a identidade é sempre a do e-mail informado.
  // Sessão curta, só para excluir: se a exclusão não sair, ela é encerrada e não fica aberta neste navegador.
  let entrada = await requisitar('POST', '/api/conta/entrar', { email: form.elements.email.value, senha: form.elements.senha.value, lembrar: false });
  // Conta com verificação em duas etapas: o campo do código aparece, e o próximo envio já vai com ele.
  if (entrada.segundaEtapa) {
    const codigo = form.elements.codigo;
    const campo = document.getElementById('campo-codigo');
    if (campo.hidden || !codigo.value.trim()) {
      campo.hidden = false;
      codigo.required = true;
      codigo.focus();
      resultado.textContent = 'Esta conta tem verificação em duas etapas. Digite o código e confirme de novo.';
      return;
    }
    entrada = await requisitar('POST', '/api/conta/entrar/confirmar', { codigo: codigo.value });
  }
  let conta;
  let excluida = false;
  try {
    conta = await requisitar('GET', '/api/conta');
    if (conta.usuarioId !== entrada.usuarioId) throw new Error('A conta mudou em outra aba. Confirme novamente o e-mail da conta que deseja excluir.');
    await requisitar('DELETE', '/api/conta', { senha: form.elements.senha.value }, conta);
    excluida = true;
  } finally {
    if (!excluida) await requisitar('POST', '/api/conta/sair', {}).catch(() => {});
  }
  form.elements.senha.value = '';
  form.hidden = true;
  try {
    await excluirDadosDaConta(conta.usuarioId);
    resultado.textContent = 'Conta e dados associados excluídos do banco ativo. Os dados locais desta conta foram removidos deste navegador. Limpe o armazenamento do site nos outros aparelhos para apagar cópias offline.';
  } catch {
    resultado.textContent = 'Conta excluída do banco ativo. Não foi possível limpar os dados locais: apague o armazenamento deste site nas configurações do navegador e nos outros aparelhos.';
  }
});
configurarForm('redefinir-codigo', async (form, resultado) => {
  if (form.elements.senha.value !== form.elements.confirmacao.value) throw new Error('As senhas precisam ser iguais.');
  const r = await requisitar('POST', '/api/conta/redefinir-codigo', { usuario: form.elements.usuario.value, codigo: form.elements.codigo.value, senha: form.elements.senha.value });
  form.reset();
  document.getElementById('secao-codigo').hidden = true;
  document.getElementById('secao-email').hidden = true;
  resultado.textContent = `Senha alterada. Entre no aplicativo com a nova senha. ${DEPOIS_DE_REDEFINIR}`;
  if (r.codigoRecuperacao) {
    document.getElementById('novo-codigo').textContent = r.codigoRecuperacao;
    document.getElementById('codigo-novo').hidden = false;
  }
});
document.getElementById('copiar-codigo')?.addEventListener('click', async (e) => {
  const botao = e.currentTarget; // depois do await, currentTarget já é null
  try { await navigator.clipboard.writeText(document.getElementById('novo-codigo').textContent); botao.textContent = 'Copiado ✓'; }
  catch { document.getElementById('resultado').textContent = 'Não foi possível copiar. Selecione o código e copie, ou anote.'; }
});
// Como este servidor entrega o link: e-mail, terminal (computador local) ou não entrega.
if (document.getElementById('secao-email')) {
  requisitar('GET', '/api/conta/recuperacao').then(({ modo }) => {
    const dica = document.getElementById('dica-link');
    if (modo === 'terminal') dica.textContent = 'Uso no próprio computador: o link aparece na janela (terminal) onde o Nota Sem Stress está rodando. Vale 30 minutos e uma única vez.';
    else if (!modo) {
      document.getElementById('recuperar-conta').hidden = true;
      document.getElementById('secao-email').append(Object.assign(document.createElement('p'), { className: 'suave',
        textContent: 'O envio do link por e-mail ainda não foi configurado neste servidor. Use o código de recuperação acima.' }));
    }
  }).catch(() => {});
}
configurarForm('recuperar-conta', async (form, resultado) => {
  const r = await requisitar('POST', '/api/conta/recuperar', { usuario: form.elements.email.value });
  resultado.textContent = r.mensagem;
});
// Fragmento evita token nos logs HTTP/referrer. Apagar imediatamente da barra.
let token = new URLSearchParams(location.hash.slice(1)).get('token');
if (document.getElementById('redefinir-senha') && token) {
  history.replaceState(null, '', location.pathname + location.search);
  for (const id of ['secao-email', 'secao-codigo']) document.getElementById(id).hidden = true;
  document.getElementById('redefinir-senha').hidden = false;
}
configurarForm('redefinir-senha', async (form, resultado) => {
  if (form.elements.senha.value !== form.elements.confirmacao.value) throw new Error('As senhas precisam ser iguais.');
  await requisitar('POST', '/api/conta/redefinir', { token, senha: form.elements.senha.value });
  token = null;
  form.reset();
  form.hidden = true;
  resultado.textContent = `Senha alterada. Entre novamente no aplicativo com a nova senha. O código de recuperação antigo deixou de valer: gere outro em Conta. ${DEPOIS_DE_REDEFINIR}`;
});
if (document.getElementById('configuracao')) {
  requisitar('GET', '/api/conta/transparencia').then((dados) => {
    document.getElementById('responsavel').textContent = dados.responsavel || 'Não configurado';
    document.getElementById('contato').textContent = dados.contatoPrivacidade || 'Não configurado';
    if (dados.retencao) document.getElementById('retencao').textContent = dados.retencao;
    document.getElementById('configuracao').textContent = dados.configurada
      ? 'Informações operacionais fornecidas pelo responsável. Consulte os detalhes de dados e exclusão abaixo.'
      : 'Política incompleta: responsável, contato e retenção precisam ser definidos e revisados antes de publicação comercial.';
  }).catch(() => { document.getElementById('configuracao').textContent = 'Não foi possível carregar a identificação do responsável. Esta política ainda precisa de configuração e revisão.'; });
}
