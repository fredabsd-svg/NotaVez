import { h, anexar, campo, aviso, dataHora, folha } from '../ui.js';
import { api } from '../api.js';
import { sair } from '../app.js';
import { cartaoCodigoRecuperacao } from './entrar.js';
import { duasEtapas } from './duas-etapas.js';

// Código de recuperação: troca a senha sem e-mail. Gerar um novo invalida o anterior.
function codigoRecuperacao(conta) {
  const caixa = h('section', { class: 'folha-parte folha-corpo', 'aria-labelledby': 'titulo-recuperacao' });
  const senha = campo({ rotulo: 'Senha atual', tipo: 'password', atributos: { autocomplete: 'current-password' } });
  const botao = h('button', { class: 'btn', type: 'submit' }, conta.temCodigoRecuperacao ? 'Gerar um código novo' : 'Gerar código de recuperação');
  const form = h('form', { class: 'formulario', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    botao.disabled = true;
    try {
      const { codigoRecuperacao } = await api('POST', '/api/conta/codigo-recuperacao', { senha: senha.entrada.value });
      caixa.replaceChildren(cartaoCodigoRecuperacao(codigoRecuperacao, { aoConcluir: () => location.reload(), textoBotao: 'Guardei o código' }));
    } catch (err) { senha.erro(err.message); } finally { botao.disabled = false; }
  } }, senha, botao);
  caixa.append(
    h('h3', { id: 'titulo-recuperacao' }, 'Código de recuperação de senha'),
    h('p', { class: 'suave' }, conta.temCodigoRecuperacao
      ? 'Você já tem um código. Gere outro se perdeu o anterior (o antigo deixa de valer).'
      : 'Você ainda não tem um código. Com ele, você cria uma senha nova em "Esqueci a minha senha" sem precisar de e-mail.'),
    form);
  return caixa;
}

// Vincular e desvincular pedem a senha: um aparelho destravado não basta para mexer em quem entra na conta.
function acessoGovbr(conta) {
  if (conta.govbr) {
    if (conta.semSenha || !conta.email) {
      return h('section', { class: 'folha-parte folha-corpo' }, h('h3', {}, 'Conta gov.br vinculada'),
        h('p', {}, 'Você entra com o botão "Entrar com gov.br".'),
        conta.semSenha && conta.email ? h('p', { class: 'suave' }, 'Esta conta ainda não tem senha. Para criar uma, saia e use "Esqueci a minha senha". Isso desvincula o gov.br: depois, vincule de novo aqui.') : null);
    }
    const senha = campo({ rotulo: 'Senha atual, para desvincular', tipo: 'password', atributos: { autocomplete: 'current-password' } });
    return h('section', { class: 'folha-parte folha-corpo' }, h('h3', {}, 'Conta gov.br vinculada'),
      h('p', {}, 'Você pode entrar com o botão "Entrar com gov.br".'),
      h('form', { class: 'formulario', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        if (!confirm('Desvincular o gov.br? Você continuará entrando com usuário e senha.')) return;
        try { await api('DELETE', '/api/conta/govbr', { senha: senha.entrada.value }); aviso('gov.br desvinculado.'); location.reload(); } catch (err) { senha.erro(err.message); }
      } }, senha, h('button', { class: 'btn btn-texto btn-perigo', type: 'submit' }, 'Desvincular gov.br')));
  }
  if (!conta.govbrDisponivel) return null;
  const senha = campo({ rotulo: 'Senha atual, para vincular', tipo: 'password', atributos: { autocomplete: 'current-password' } });
  return h('section', { class: 'folha-parte folha-corpo' }, h('h3', {}, 'Entrar também com gov.br'),
    h('p', {}, 'Vincule sua conta gov.br para entrar sem senha. Se você ainda não tem usuário CPF/CNPJ, o CPF confirmado pelo gov.br passa a ser o seu usuário.'),
    h('form', { class: 'formulario', novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      try { location.href = (await api('POST', '/api/conta/govbr/vincular', { senha: senha.entrada.value })).url; } catch (err) { senha.erro(err.message); }
    } }, senha, h('button', { class: 'btn btn-govbr', type: 'submit' }, 'Vincular minha conta ', h('strong', {}, 'gov.br'))));
}

// Trocar a senha estando logado: as outras sessões caem e o código de recuperação antigo é trocado.
function trocarSenha(conta) {
  const caixa = h('section', { class: 'folha-parte folha-corpo', 'aria-labelledby': 'titulo-senha' });
  const atual = campo({ rotulo: 'Senha atual', tipo: 'password', atributos: { autocomplete: 'current-password' } });
  const nova = campo({ rotulo: 'Nova senha', ajuda: 'Mínimo de 8 caracteres.', tipo: 'password', atributos: { autocomplete: 'new-password' } });
  const repetir = campo({ rotulo: 'Repita a nova senha', tipo: 'password', atributos: { autocomplete: 'new-password' } });
  const botao = h('button', { class: 'btn', type: 'submit' }, 'Trocar a senha');
  caixa.append(h('h3', { id: 'titulo-senha' }, 'Trocar a senha'),
    h('p', { class: 'suave' }, 'Os outros aparelhos saem da conta. Você recebe um código de recuperação novo, e o antigo deixa de valer.'),
    h('form', { class: 'formulario', novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      atual.erro(''); nova.erro(''); repetir.erro('');
      if (nova.entrada.value !== repetir.entrada.value) { repetir.erro('As senhas precisam ser iguais.'); return; }
      botao.disabled = true;
      try {
        const { codigoRecuperacao } = await api('POST', '/api/conta/senha', { senhaAtual: atual.entrada.value, senhaNova: nova.entrada.value });
        aviso('Senha alterada.');
        caixa.replaceChildren(cartaoCodigoRecuperacao(codigoRecuperacao, { aoConcluir: () => location.reload(), textoBotao: 'Guardei o código' }));
      } catch (err) { (err.dados?.campos?.senha ? nova : atual).erro(err.message); } finally { botao.disabled = false; }
    } }, atual, nova, repetir, botao));
  return caixa;
}

// Aparelhos com a conta aberta: quando entraram, último uso e como encerrar.
function sessoesAbertas(sessoes) {
  if (!sessoes) return null;
  const encerrar = async (url, feito) => {
    try { await api('DELETE', url); aviso(feito); location.reload(); } catch (e) { aviso(e.message, 7000); }
  };
  const outras = sessoes.filter((s) => !s.atual);
  return folha({ titulo: 'Sessões abertas' },
    h('div', { class: 'folha-corpo' },
      h('p', { class: 'suave' }, 'Cada linha é um aparelho ou navegador em que a conta está aberta. Não reconheceu? Encerre e troque a senha. Confira também o gov.br, o e-mail de envio, o OneDrive e o assistente: trocar a senha não mexe neles.'),
      h('ul', { class: 'sessoes' }, sessoes.map((s) => h('li', {},
        h('p', {}, h('strong', {}, s.atual ? 'Este aparelho' : 'Outro aparelho ou navegador'), h('br'),
          `Entrou em ${dataHora(s.criadaEm)}. ${s.ultimoUsoEm ? `Último uso em ${dataHora(s.ultimoUsoEm)}.` : 'Sem registro do último uso.'}`),
        s.atual ? null : h('button', { class: 'btn btn-pequeno', type: 'button', 'aria-label': `Encerrar a sessão aberta em ${dataHora(s.criadaEm)}`,
          onclick: () => encerrar(`/api/conta/sessoes/${encodeURIComponent(s.id)}`, 'Sessão encerrada.') }, 'Encerrar')))),
      outras.length ? h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: () => {
        if (confirm('Encerrar todas as outras sessões? Elas precisarão entrar de novo.')) encerrar('/api/conta/sessoes', 'Outras sessões encerradas.');
      } }, 'Encerrar todas as outras') : null));
}

export async function tela(_, query = {}) {
  const [conta, envio, onedrive, abertas] = await Promise.all([api('GET', '/api/conta'), api('GET', '/api/email/config').catch(() => ({ config: null })),
    api('GET', '/api/onedrive').catch(() => null), api('GET', '/api/conta/sessoes').catch(() => null)]);
  if (query.govbr === 'vinculado') aviso('Conta gov.br vinculada.');
  if (query.govbr === 'pendente') aviso('Há nota com resultado ainda não confirmado. Verifique a situação antes de excluir a conta.', 8000);
  if (query.govbr === 'outro') aviso('A conta gov.br usada agora não é a vinculada a este acesso. Nada foi excluído.', 8000);
  if (query.govbr === 'reautenticar') aviso('Nada foi excluído. Saia da sua conta no site gov.br (ou feche todas as janelas do navegador) e confirme a exclusão de novo.', 10000);
  const senha = campo({ rotulo: 'Confirme sua senha para excluir', tipo: 'password', atributos: { autocomplete: 'current-password', required: true } });
  const concordo = h('input', { type: 'checkbox', id: 'exclusao-confirmada', required: true });
  const erro = h('p', { role: 'alert', class: 'erro-campo', hidden: true });
  const botao = h('button', { type: 'submit', class: 'btn btn-perigo' }, 'Excluir minha conta e dados');
  const formulario = h('form', { class: 'formulario', onsubmit: async (e) => {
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
  const comSenha = !(conta.semSenha || (conta.govbr && !conta.email));
  const acesso = [comSenha ? trocarSenha(conta) : null, comSenha ? codigoRecuperacao(conta) : null, acessoGovbr(conta)].filter(Boolean);
  const parte = (titulo, ...filhos) => anexar(h('section', { class: 'folha-parte folha-corpo' }), h('h3', {}, titulo), ...filhos);
  const integracoes = folha({ titulo: 'Cópias e integrações', rodape: h('a', { class: 'link', href: '#/instalar' }, 'Instalar na tela inicial') },
    parte('E-mail para enviar notas',
      envio.config?.configurado
        ? h('p', {}, 'As notas saem por ', h('strong', {}, envio.config.remetenteEmail),
          envio.config.provedorNome ? ` (conta ${envio.config.provedorNome} conectada)` : envio.config.remetenteNome ? ` (como "${envio.config.remetenteNome}")` : ' (com o nome da empresa da nota)', '.')
        : h('p', {}, 'Entre com a sua conta Google ou Microsoft (ou use usuário e senha) para o botão "Enviar ao cliente" mandar a nota com o PDF e o XML.'),
      h('a', { class: `btn ${envio.config?.configurado ? '' : 'btn-primario'}`, href: '#/email' }, envio.config?.configurado ? 'Alterar e-mail de envio' : 'Configurar e-mail de envio')),
    parte('Salvar no OneDrive',
      // Depois de recuperar a conta, é aqui que se vê para onde as cópias estão indo.
      onedrive?.estado?.conectado ? h('p', {}, 'Conectado à conta ', h('strong', {}, onedrive.estado.conta || 'Microsoft'),
        onedrive.estado.ativo ? '. O envio está ligado.' : '. O envio está desligado.', ' Não reconhece? Desconecte.') : null,
      h('p', {}, 'De hora em hora, o XML e o PDF das notas de todas as empresas vão para o seu OneDrive, numa pasta por empresa, tipo de nota e mês.'),
      h('a', { class: 'btn', href: '#/onedrive' }, 'Abrir Salvar no OneDrive')),
    parte('Backup e Restauração',
      h('p', {}, 'Baixe uma cópia completa e cifrada de tudo desta conta (empresas, certificados, notas e XML, clientes, serviços e configurações) e restaure quando precisar.'),
      h('a', { class: 'btn', href: '#/backup' }, 'Abrir Backup e Restauração')));
  const marcarExclusao = () => h('label', { class: 'caixa', for: 'exclusao-confirmada' }, concordo, h('span', {}, 'Entendo que a exclusão remove minha conta e os dados guardados neste serviço.'));
  const excluir = folha({ titulo: 'Excluir conta', classe: 'folha-perigo' },
    h('div', { class: 'folha-corpo excluir-conta' },
      h('div', { class: 'texto-leitura' },
        h('p', {}, 'Antes de excluir, baixe os documentos de que precisa. A conta, sessões, perfil, clientes, serviços, rascunhos, notas, registros associados e certificado A1 serão apagados do banco ativo do serviço.'),
        h('p', {}, 'Se a busca de NF-e pela ACBr foi ativada em alguma empresa, o certificado A1 dela, a senha e o cadastro enviados à ACBr continuam lá: aqui só a busca é desligada. Para pedir a remoção, fale com o responsável indicado na página de privacidade.'),
        h('p', {}, 'Notas em envio ou com resultado incerto precisam ser verificadas primeiro. Excluir aqui não cancela documentos já emitidos nem apaga registros mantidos pelos sistemas fiscais oficiais.'),
        h('p', {}, 'Os dados locais desta conta serão removidos deste navegador quando possível. Outros aparelhos precisam se conectar para reconhecer a sessão revogada; limpe o armazenamento deles para apagar cópias locais.'),
        h('a', { class: 'link', href: '/privacidade.html' }, 'Consultar privacidade e retenção')),
      // Conta criada pelo gov.br não tem senha: confirma a exclusão entrando de novo no gov.br.
      conta.govbr && (conta.semSenha || !conta.email)
        ? h('div', {}, marcarExclusao(),
          h('button', { type: 'button', class: 'btn btn-perigo', onclick: async (e) => {
            const botao = e.currentTarget; // depois do await, currentTarget já é null
            if (!concordo.checked) { aviso('Marque a confirmação para continuar.'); return; }
            botao.disabled = true;
            try { location.href = (await api('POST', '/api/conta/govbr/excluir', {})).url; } catch (err) { aviso(err.message, 7000); botao.disabled = false; }
          } }, 'Confirmar com gov.br e excluir'))
        : h('div', {}, formulario, h('a', { class: 'link', href: '/recuperar-conta.html' }, 'Esqueci minha senha'))));
  // Uma folha por assunto, em duas colunas; a exclusão fica à parte, no fim.
  const node = h('div', { class: 'assuntos' },
    h('div', { class: 'colunas colunas-iguais' },
      anexar(h('div', { class: 'coluna' }),
        folha({ titulo: 'Seus dados' },
          h('div', { class: 'folha-corpo' }, h('dl', { class: 'dados' },
            linha('Nome', conta.nome),
            linha('Usuário (CPF/CNPJ)', conta.documentoFormatado ? `${conta.documentoFormatado}${conta.documentoVerificado ? ' · confirmado pelo gov.br' : ''}` : null),
            linha('E-mail', conta.email || 'Não informado')))),
        duasEtapas(conta),
        acesso.length ? folha({ titulo: comSenha ? 'Senha e recuperação' : 'Acesso' }, acesso) : null),
      anexar(h('div', { class: 'coluna' }),
        sessoesAbertas(abertas?.sessoes),
        integracoes,
        folha({ titulo: 'Sair' }, h('div', { class: 'folha-corpo' },
          h('p', { class: 'suave' }, 'Ao sair, o app volta para a tela de usuário (CPF, CNPJ ou e-mail) e senha.'),
          h('button', { class: 'btn', type: 'button', onclick: sair }, 'Sair da conta'))))),
    excluir);
  return { titulo: 'Conta', aba: 'conta', node };
}
