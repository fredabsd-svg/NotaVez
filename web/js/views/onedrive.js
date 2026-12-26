// Salvar no OneDrive: de hora em hora, os XML e PDF das notas de todas as empresas da conta vão para o OneDrive,
// separados por empresa, tipo de nota e mês.
import { h, anexar, campo, aviso, dataHora, plural, recarregarTela, folha } from '../ui.js';
import { api } from '../api.js';
import { semAvisoDoOneDrive, dispensarAvisoDoOneDrive } from '../store.js';

const ERROS_CONEXAO = {
  permissao: 'A Microsoft não concedeu a permissão de gravar arquivos. Conecte de novo e aceite a permissão (no Microsoft 365, o administrador pode precisar aprovar o app).',
  provedor: 'A Microsoft não concluiu a conexão.', fluxo: 'O pedido de conexão expirou ou foi aberto em outro navegador. Comece de novo.',
  token: 'A Microsoft não confirmou a conexão. Tente de novo.', conta: 'Não foi possível identificar a conta Microsoft.',
};

export async function tela(_, query) {
  const { estado: e } = await api('GET', '/api/onedrive');
  const daTela = h('span', { hidden: true }); // marca esta tela: ação que termina depois de a pessoa sair não recarrega outra
  const reabrir = () => recarregarTela(daTela);
  if (query.conexao === 'ok') { aviso('OneDrive conectado. A primeira cópia começa na próxima rodada (ou toque em "Enviar agora").', 7000); history.replaceState(null, '', '#/onedrive'); }
  const erroConexao = query.conexao === 'erro' || query.conexao === 'cancelada'
    ? h('p', { class: 'cartao cartao-erro', role: 'alert' }, query.conexao === 'cancelada' ? 'Conexão cancelada: nada foi alterado.' : ERROS_CONEXAO[query.motivo] || 'Não foi possível conectar o OneDrive agora.')
    : null;

  const raiz = e.pastaRaiz || 'Nota Sem Stress';
  const estrutura = h('pre', { class: 'arvore-pastas', 'aria-label': 'Estrutura das pastas no OneDrive' },
    `${raiz}/\n  EMPRESA LTDA - 11222333000181/\n    ${e.pastas.nfe_entrada}/2026-12/\n    ${e.pastas.nfe_saida}/2026-12/\n    ${e.pastas.nfse_prestada}/2026-12/\n    ${e.pastas.nfse_tomada}/2026-12/\n    ${e.pastas.nfce}/2026-12/\n    ${e.pastas.cte}/2026-12/\n    ${e.pastas.nfcom}/2026-12/`);
  const explicacao = h('div', { class: 'folha-corpo' },
    h('p', {}, 'De hora em hora, o app copia para o seu OneDrive o XML e o PDF de cada nota nova de todas as empresas desta conta: uma pasta por empresa, uma por tipo de nota e uma por mês.'),
    estrutura,
    h('p', { class: 'suave' }, 'Em cada pasta do mês ficam o XML e o PDF de cada nota (DANFSe na NFS-e; DANFE na NF-e completa e na NFC-e; DACTE no CT-e; DANFE-COM na NFCom).'),
    h('ul', { class: 'suave' },
      h('li', {}, 'Só notas de produção (as de teste não têm validade e ficam fora).'),
      h('li', {}, 'Mês: competência da NFS-e; data de emissão nas outras. Nota cancelada depois é copiada de novo, com a marca CANCELADA no PDF. NF-e de entrada cancelada pelo fornecedor ganha um arquivo com CANCELADA no nome.'),
      h('li', {}, 'Copiar de novo substitui o mesmo arquivo: nada fica duplicado. O app só grava nesta pasta; não lê nem apaga nada do seu OneDrive.'),
      h('li', {}, `"${e.pastas.nfe_saida}" começa a ser preenchida quando a emissão de NF-e estiver no app.`)));
  const comoFunciona = () => folha({ titulo: 'O que é copiado' }, explicacao);
  // O estado atual primeiro, numa folha; o que é copiado, ao lado.
  const tela2 = (...filhos) => anexar(h('div', { class: 'colunas colunas-leitura' }), anexar(h('div', { class: 'coluna' }), daTela, erroConexao, ...filhos));

  const passos = () => h('ol', { class: 'passos-numerados' },
    h('li', {}, 'Entre com a conta Microsoft do escritório.'), h('li', {}, 'Aceite a permissão de gravar arquivos.'), h('li', {}, 'A cópia acontece sozinha, de hora em hora.'));
  const comExplicacao = (node) => { node.append(h('div', { class: 'coluna' }, comoFunciona())); return node; };
  if (!e.disponivel) {
    return { titulo: 'OneDrive', voltar: true, node: comExplicacao(tela2(folha({ titulo: 'Salvar no OneDrive' }, h('div', { class: 'folha-corpo' },
      h('p', { class: 'cartao cartao-alerta' }, 'O botão ainda não foi ativado neste servidor. É o mesmo cadastro do app na Microsoft usado no "Entrar com a Microsoft" do e-mail das notas (passo a passo no guia "Entrar com Google e Microsoft").'))))) };
  }

  const conectar = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
    conectar.disabled = true;
    try { location.href = (await api('POST', '/api/onedrive/conectar', {})).url; } catch (err) { aviso(err.message, 7000); conectar.disabled = false; }
  } }, e.conectado ? 'Conectar de novo' : 'Conectar o OneDrive');

  if (!e.conectado) {
    return { titulo: 'OneDrive', voltar: true, node: comExplicacao(tela2(folha({ titulo: 'Salvar no OneDrive' }, h('div', { class: 'folha-corpo' },
      passos(), h('p', {}, 'Entre com a conta Microsoft do escritório (pessoal ou Microsoft 365) e aceite a permissão de gravar arquivos.'), conectar,
      h('label', { class: 'caixa', for: 'od-sem-aviso' }, h('input', { type: 'checkbox', id: 'od-sem-aviso', checked: semAvisoDoOneDrive(), onchange: (ev) => dispensarAvisoDoOneDrive(ev.target.checked) }), h('span', {}, 'Não uso o OneDrive: não avisar no Início')))))) };
  }

  const ativo = h('input', { type: 'checkbox', id: 'od-ativo', checked: e.ativo, onchange: async (ev) => {
    try { await api('PUT', '/api/onedrive', { ativo: ev.target.checked }); aviso(ev.target.checked ? 'Cópia de hora em hora ligada.' : 'Cópia pausada.'); } catch (err) { aviso(err.message); ev.target.checked = !ev.target.checked; }
  } });
  const pasta = campo({ rotulo: 'Pasta principal no OneDrive', valor: raiz, ajuda: 'Criada na raiz do OneDrive. Trocar o nome faz as próximas cópias irem para a pasta nova.', atributos: { maxlength: 120, autocomplete: 'off' } });
  const salvarPasta = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: async () => {
    try { await api('PUT', '/api/onedrive', { pastaRaiz: pasta.entrada.value }); aviso('Pasta salva.'); reabrir(); } catch (err) { aviso(err.message); }
  } }, 'Salvar pasta');
  const enviar = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
    enviar.disabled = true; enviar.textContent = 'Copiando… pode levar até um minuto';
    try {
      const { resultado: r } = await api('POST', '/api/onedrive/enviar', {});
      aviso(r.emAndamento ? 'Uma cópia já está em andamento.' : r.desligado ? 'A cópia está pausada.'
        : `${plural(r.arquivos || 0, 'arquivo copiado', 'arquivos copiados')}${r.restantes ? '; o restante vai na próxima rodada' : ''}${r.falhas ? `; ${plural(r.falhas, 'falha', 'falhas')}` : ''}.`, 8000);
      reabrir();
    } catch (err) { aviso(err.message, 8000); enviar.disabled = false; enviar.textContent = 'Enviar agora'; }
  } }, 'Enviar agora');
  const desconectar = h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
    if (!confirm('Desconectar o OneDrive? As cópias param; os arquivos que já estão no OneDrive continuam lá. Se conectar de novo depois, todas as notas são copiadas outra vez (substituindo os mesmos arquivos).')) return;
    try { await api('DELETE', '/api/onedrive'); aviso('OneDrive desconectado.'); reabrir(); } catch (err) { aviso(err.message); }
  } }, 'Desconectar o OneDrive');
  const t = e.enviados || {};
  const total = Object.values(t).reduce((s, x) => s + Number(x || 0), 0);

  return {
    titulo: 'OneDrive', voltar: true,
    node: comExplicacao(tela2(
      folha({ titulo: 'Salvar no OneDrive' },
        h('div', { class: 'folha-corpo' },
          h('p', {}, h('strong', {}, 'Conectado: '), e.nome ? `${e.nome} (${e.conta})` : e.conta),
          h('p', { class: 'suave' }, e.ultimaExportacaoEm ? `Última cópia: ${dataHora(e.ultimaExportacaoEm)} · ${plural(total, 'arquivo copiado', 'arquivos copiados')} até agora.` : 'A primeira cópia acontece na próxima rodada de hora em hora.'),
          h('ul', { class: 'suave' }, Object.entries(e.pastas).map(([k, nome]) => h('li', {}, `${nome}: ${plural(Number(t[k] || 0), 'arquivo', 'arquivos')}`))),
          e.ultimoErro ? h('div', { class: 'cartao cartao-erro', role: 'alert' }, h('strong', {}, 'Última cópia com problema: '), e.ultimoErro,
            /[Cc]onecte de novo/.test(e.ultimoErro) ? h('div', {}, conectar) : null) : null,
          e.aguardando ? h('p', { class: 'cartao cartao-alerta', role: 'status' }, `${plural(e.aguardando, 'arquivo ainda não foi copiado', 'arquivos ainda não foram copiados')} por causa de falhas (por exemplo, um DANFE que não pôde ser gerado). O app tenta de novo sozinho, no máximo uma vez por dia para cada um.`) : null,
          h('label', { class: 'caixa', for: 'od-ativo' }, ativo, h('span', {}, h('strong', {}, 'Copiar de hora em hora'), h('span', { class: 'ajuda' }, 'Desmarque para pausar sem desconectar.'))),
          enviar),
        h('div', { class: 'folha-parte folha-corpo' },
          h('details', {}, h('summary', {}, 'Estrutura e pasta principal'), h('div', {}, pasta, salvarPasta)),
          desconectar)))),
  };
}
