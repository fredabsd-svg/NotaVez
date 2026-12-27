// Salvar no OneDrive: os XML e PDF das notas de todas as empresas da conta vão sozinhos para o OneDrive, separados por
// empresa, tipo de nota e mês. A tela mostra quanto falta e se atualiza sozinha.
import { h, anexar, campo, aviso, data, dataHora, plural, recarregarTela, folha, alerta } from '../ui.js';
import { api } from '../api.js';
import { semAvisoDoOneDrive, dispensarAvisoDoOneDrive } from '../store.js';

const ERROS_CONEXAO = {
  permissao: 'A Microsoft não concedeu a permissão de gravar arquivos. Conecte de novo e aceite a permissão (no Microsoft 365, o administrador pode precisar aprovar o app).',
  provedor: 'A Microsoft não concluiu a conexão.', fluxo: 'O pedido de conexão expirou ou foi aberto em outro navegador. Comece de novo.',
  token: 'A Microsoft não confirmou a conexão. Tente de novo.', conta: 'Não foi possível identificar a conta Microsoft.',
};

const numero = (n) => Number(n || 0).toLocaleString('pt-BR');
const pct = (p) => (p.total ? Math.floor((p.copiados / p.total) * 100) : 100);
const ESTADOS = { copiando: 'Copiando…', em_dia: 'Em dia', com_falha: 'Com falha', parada: 'Parada', aguardando: 'Na fila', pausada: 'Pausada' };
const NOTA = { 'NFS-e Tomadas': 'NFS-e tomada', 'NFS-e Prestadas': 'NFS-e prestada', 'NF-e Entrada': 'NF-e de entrada', 'NF-e Saída': 'NF-e', 'NFC-e Emitidas': 'NFC-e', 'CT-e Emitidos': 'CT-e', 'NFCom Emitidas': 'NFCom' };
const frase = (p) => (!p.total ? 'Nenhuma nota para copiar ainda.' : p.faltam
  ? `${numero(p.copiados)} de ${numero(p.total)} arquivos copiados, ${p.faltam === 1 ? 'falta 1' : `faltam ${numero(p.faltam)}`}.`
  : `${numero(p.copiados)} de ${numero(p.total)} arquivos copiados.`);
const barra = (p, nome) => h('progress', { class: 'barra-copia', max: Math.max(1, p.total), value: p.total ? p.copiados : 1, 'aria-label': `${nome}: ${pct(p)}% copiado` });

// O que muda enquanto a cópia anda: estado, total, falhas e empresas.
function andamento(e, { conectar, tentar }) {
  const p = e.progresso;
  const explicacao = {
    copiando: 'Pode fechar o app: a cópia continua sozinha até o fim.',
    em_dia: e.ultimaExportacaoEm ? `Última cópia em ${dataHora(e.ultimaExportacaoEm)}. Nota nova vai sozinha.` : 'Nota nova vai sozinha.',
    com_falha: 'Todo o resto foi copiado. O app tenta de novo sozinho.',
    parada: e.continuaEm && !/[Cc]onecte de novo/.test(e.ultimoErro || '') ? `O app tenta de novo sozinho depois de ${dataHora(e.continuaEm)}.` : null,
    aguardando: 'A cópia começa sozinha em alguns minutos.',
    pausada: 'Marque a opção abaixo para continuar de onde parou.',
  }[e.copia];
  const reconectar = /[Cc]onecte de novo/.test(e.ultimoErro || '');
  const falhou = e.falhas?.length || e.copia === 'parada';
  return [
    h('div', { class: 'copia-total' }, h('p', { class: 'copia-estado' }, ESTADOS[e.copia] || e.copia), h('p', {}, frase(p)), barra(p, 'Total'), explicacao ? h('p', { class: 'suave' }, explicacao) : null),
    e.copia === 'parada' && e.ultimoErro ? alerta('erro', e.ultimoErro) : null,
    e.falhas?.length ? h('section', { class: 'copia-falhas', 'aria-labelledby': 'od-falhas' },
      h('h3', { id: 'od-falhas' }, plural(p.falhas, 'arquivo com falha', 'arquivos com falha')),
      h('ul', {}, e.falhas.map((f) => h('li', {},
        h('strong', {}, `${NOTA[f.tipo] || f.tipo}${f.numero ? ` nº ${f.numero}` : ''} (${f.arquivo.toUpperCase()})`), h('br'),
        `${f.empresa}${f.emitente ? ` · de ${f.emitente}` : ''}${f.data ? ` · ${data(String(f.data).slice(0, 10))}` : ''}`, h('br'),
        h('span', { class: 'suave' }, `${f.motivo || 'Motivo não registrado.'}${f.proximaEm ? ` Nova tentativa: ${dataHora(f.proximaEm)}.` : ''}`)))),
      p.falhas > e.falhas.length ? h('p', { class: 'suave' }, `Mostrando as ${e.falhas.length} mais recentes.`) : null) : null,
    falhou && e.ativo ? (reconectar ? conectar : tentar) : null,
    p.empresas.length > 1 ? h('details', { class: 'copia-empresas' }, h('summary', {}, `Por empresa (${p.empresas.length})`),
      h('ul', {}, p.empresas.map((x) => h('li', {}, h('p', {}, h('strong', {}, x.nome), h('br'), frase(x), x.falhas ? ` ${plural(x.falhas, 'com falha', 'com falha')}.` : ''), barra(x, x.nome))))) : null,
  ].filter(Boolean);
}

export async function tela(_, query) {
  const { estado: e } = await api('GET', '/api/onedrive');
  const daTela = h('span', { hidden: true }); // marca esta tela: ação que termina depois de a pessoa sair não recarrega outra
  const reabrir = () => recarregarTela(daTela);
  if (query.conexao === 'ok') { aviso('OneDrive conectado. A cópia de todo o histórico já começou, sozinha.', 7000); history.replaceState(null, '', '#/onedrive'); }
  const erroConexao = query.conexao === 'erro' || query.conexao === 'cancelada'
    ? h('p', { class: 'cartao cartao-erro', role: 'alert' }, query.conexao === 'cancelada' ? 'Conexão cancelada: nada foi alterado.' : ERROS_CONEXAO[query.motivo] || 'Não foi possível conectar o OneDrive agora.')
    : null;

  const raiz = e.pastaRaiz || 'Nota Sem Stress';
  const estrutura = h('pre', { class: 'arvore-pastas', 'aria-label': 'Estrutura das pastas no OneDrive' },
    `${raiz}/\n  EMPRESA LTDA - 11222333000181/\n    ${e.pastas.nfe_entrada}/2026-12/\n    ${e.pastas.nfe_saida}/2026-12/\n    ${e.pastas.nfse_prestada}/2026-12/\n    ${e.pastas.nfse_tomada}/2026-12/\n    ${e.pastas.nfce}/2026-12/\n    ${e.pastas.cte}/2026-12/\n    ${e.pastas.nfcom}/2026-12/`);
  const explicacao = h('div', { class: 'folha-corpo' },
    h('p', {}, 'O app copia sozinho para o seu OneDrive o XML e o PDF de todas as notas de todas as empresas desta conta, desde a primeira: uma pasta por empresa, uma por tipo de nota e uma por mês.'),
    estrutura,
    h('p', { class: 'suave' }, 'Em cada pasta do mês ficam o XML e o PDF de cada nota (DANFSe na NFS-e; DANFE na NF-e e na NFC-e; DACTE no CT-e; DANFE-COM na NFCom).'),
    h('ul', { class: 'suave' },
      h('li', {}, 'Só notas de produção (as de teste não têm validade e ficam fora).'),
      h('li', {}, 'Mês: competência da NFS-e; data de emissão nas outras. Nota cancelada depois é copiada de novo, com a marca CANCELADA no PDF. NF-e de entrada cancelada pelo fornecedor ganha um arquivo com CANCELADA no nome.'),
      h('li', {}, 'Copiar de novo substitui o mesmo arquivo: nada fica duplicado. O app só grava nesta pasta; não lê nem apaga nada do seu OneDrive.'),
      h('li', {}, `"${e.pastas.nfe_saida}" tem as NF-e emitidas pelo app. A carta de correção vai ao lado da nota.`)));
  const comoFunciona = () => folha({ titulo: 'O que é copiado' }, explicacao);
  // O estado atual primeiro, numa folha; o que é copiado, ao lado.
  const tela2 = (...filhos) => anexar(h('div', { class: 'colunas colunas-leitura' }), anexar(h('div', { class: 'coluna' }), daTela, erroConexao, ...filhos));

  const passos = () => h('ol', { class: 'passos-numerados' },
    h('li', {}, 'Entre com a conta Microsoft do escritório.'), h('li', {}, 'Aceite a permissão de gravar arquivos.'), h('li', {}, 'Pronto: a cópia começa na hora e continua sozinha até o fim.'));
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
    try { await api('PUT', '/api/onedrive', { ativo: ev.target.checked }); aviso(ev.target.checked ? 'Cópia ligada: continua de onde parou.' : 'Cópia pausada.'); atualizar(); } catch (err) { aviso(err.message); ev.target.checked = !ev.target.checked; }
  } });
  const pasta = campo({ rotulo: 'Pasta principal no OneDrive', valor: raiz, ajuda: 'Criada na raiz do OneDrive. Trocar o nome faz as próximas cópias irem para a pasta nova.', atributos: { maxlength: 120, autocomplete: 'off' } });
  const salvarPasta = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: async () => {
    try { await api('PUT', '/api/onedrive', { pastaRaiz: pasta.entrada.value }); aviso('Pasta salva.'); reabrir(); } catch (err) { aviso(err.message); }
  } }, 'Salvar pasta');
  const tentar = h('button', { class: 'btn', type: 'button', onclick: async () => {
    tentar.disabled = true;
    try { mostrar((await api('POST', '/api/onedrive/tentar', {})).estado); aviso('Certo: o app está tentando de novo.'); clearTimeout(relogio); relogio = setTimeout(atualizar, 3000); } catch (err) { aviso(err.message, 8000); } finally { tentar.disabled = false; }
  } }, 'Tentar novamente');
  const desconectar = h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
    if (!confirm('Desconectar o OneDrive? As cópias param; os arquivos que já estão no OneDrive continuam lá. Se conectar de novo depois, todas as notas são copiadas outra vez (substituindo os mesmos arquivos).')) return;
    try { await api('DELETE', '/api/onedrive'); aviso('OneDrive desconectado.'); reabrir(); } catch (err) { aviso(err.message); }
  } }, 'Desconectar o OneDrive');

  // Atualiza sozinha: a cada 10 segundos enquanto copia, a cada minuto fora disso; parada com o app em segundo plano.
  const painel = h('div', { class: 'copia', 'aria-live': 'off' });
  const anuncio = h('p', { class: 'visualmente-oculto', role: 'status' });
  let atual = null; let relogio = null;
  function mostrar(novo) {
    const aberta = painel.querySelector('details')?.open;
    if (atual && atual.copia !== novo.copia) anuncio.textContent = `${ESTADOS[novo.copia]}. ${frase(novo.progresso)}`;
    atual = novo;
    const focado = document.activeElement?.closest?.('summary') && painel.contains(document.activeElement);
    painel.replaceChildren(...andamento(novo, { conectar, tentar }));
    const empresas = painel.querySelector('details');
    if (empresas && aberta) empresas.open = true;
    if (focado) empresas?.querySelector('summary').focus();
    clearTimeout(relogio);
    relogio = setTimeout(atualizar, ['copiando', 'aguardando'].includes(novo.copia) ? 10_000 : 60_000);
  }
  async function atualizar() {
    clearTimeout(relogio);
    if (!painel.isConnected) return; // saiu da tela
    if (document.hidden) { document.addEventListener('visibilitychange', atualizar, { once: true }); return; }
    try { const { estado } = await api('GET', '/api/onedrive'); if (estado.conectado) mostrar(estado); else reabrir(); } catch { relogio = setTimeout(atualizar, 60_000); }
  }
  mostrar(e);

  return {
    titulo: 'OneDrive', voltar: true,
    node: comExplicacao(tela2(
      folha({ titulo: 'Salvar no OneDrive' },
        h('div', { class: 'folha-corpo' },
          h('p', {}, h('strong', {}, 'Conectado: '), e.nome ? `${e.nome} (${e.conta})` : e.conta),
          painel, anuncio,
          h('label', { class: 'caixa', for: 'od-ativo' }, ativo, h('span', {}, h('strong', {}, 'Copiar sozinho'), h('span', { class: 'ajuda' }, 'Desmarque para pausar sem desconectar.')))),
        h('div', { class: 'folha-parte folha-corpo' },
          h('details', {}, h('summary', {}, 'Estrutura e pasta principal'), h('div', {}, pasta, salvarPasta)),
          desconectar)))),
  };
}
