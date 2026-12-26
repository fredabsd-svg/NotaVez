// Conta › Backup e Restauração.
// Criar: o servidor gera e CONFERE o backup; o aparelho baixa em partes, confere o SHA-256 e só então diz "pronto".
// Restaurar: o arquivo sobe em partes, o servidor confere tudo (senha, integridade, versão) e mostra o que muda;
// só com a confirmação explícita ele guarda um backup de segurança do estado atual e troca os dados numa
// operação única, que se desfaz sozinha se algo falhar.
import { h, campo, aviso, icone, ICONES, plural, dataHora, baixarArquivo, avisoErro, limparAvisoErro } from '../ui.js';
import { api, ErroApi, cabecalhosIdentidade } from '../api.js';
import { carregarConta } from '../app.js';

const SENHA_MINIMA = 10;
const tamanho = (b) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
const TIPOS = { manual: 'Backup', seguranca: 'Backup de segurança (antes de restaurar)', enviado: 'Arquivo enviado para restaurar' };
const ROTULOS = { prestadores: 'Empresas', notas: 'Notas emitidas e rascunhos', notas_tomadas: 'Notas tomadas', clientes: 'Clientes', servicos: 'Serviços', certificados: 'Certificados das empresas', certificados_procurador: 'Certificado do escritório', ia_conversas: 'Conversas do assistente' };

async function sha256Hex(texto) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const mensagemDe = (e) => (e instanceof ErroApi && e.status === 0 ? 'Sem internet: esta operação precisa de conexão.' : e.message);

// Barra de progresso com texto e cronômetro (operações longas no servidor mostram que seguem vivas).
function andamento() {
  const barra = h('progress', {});
  const texto = h('p', { class: 'bk-andamento-texto' });
  const tempo = h('span', { class: 'suave' });
  const node = h('div', { class: 'bk-andamento', role: 'status', 'aria-live': 'polite', hidden: true }, barra, h('p', {}, texto, ' ', tempo));
  let relogio = null; let inicio = 0;
  const parar = () => { clearInterval(relogio); relogio = null; tempo.textContent = ''; };
  return {
    node,
    etapa(msg, { feito, total } = {}) {
      node.hidden = false;
      texto.textContent = msg;
      if (total) { barra.max = total; barra.value = feito; parar(); } else {
        barra.removeAttribute('value');
        if (!relogio) { inicio = Date.now(); relogio = setInterval(() => { const s = Math.round((Date.now() - inicio) / 1000); tempo.textContent = `(${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')})`; }, 1000); }
      }
    },
    fim() { parar(); node.hidden = true; },
  };
}

// Baixa o backup em partes, confere o SHA-256 do arquivo montado e só então entrega ao navegador.
async function baixarBackup(b, prog) {
  let texto = '';
  for (let i = 0; i < b.partes; i++) {
    prog?.etapa(`Baixando o arquivo: parte ${i + 1} de ${b.partes}…`, { feito: i, total: b.partes });
    const r = await fetch(`/api/backup/${encodeURIComponent(b.id)}/partes/${i}`, { credentials: 'same-origin', headers: cabecalhosIdentidade() });
    if (!r.ok) {
      const d = await r.json().catch(() => null);
      throw Object.assign(new Error(d?.erro || 'Não foi possível baixar o backup agora.'), { codigo: d?.codigo });
    }
    texto += await r.text();
  }
  prog?.etapa('Conferindo o arquivo baixado (SHA-256)…');
  const codigo = await sha256Hex(texto);
  if (codigo !== b.sha256 || texto.length !== b.bytes) throw new Error('O arquivo baixado veio diferente do backup guardado. Nada foi salvo; tente baixar de novo.');
  await api('POST', `/api/backup/${encodeURIComponent(b.id)}/baixado`, { sha256: codigo });
  baixarArquivo(b.nomeArquivo, texto, 'application/octet-stream');
  return codigo;
}

export async function tela() {
  const dados = await api('GET', '/api/backup');
  const PARTE = dados.limites?.parte || 1_900_000;
  const node = h('div', { class: 'bk colunas colunas-leitura' });
  // Conta com senha: ela é pedida para criar, baixar e restaurar (o arquivo leva os certificados digitais).
  const pedeSenha = !!dados.pedeSenhaConta;
  const campoConta = () => campo({ rotulo: 'Senha da sua conta', tipo: 'password', ajuda: 'A mesma que você usa para entrar no app.', atributos: { autocomplete: 'current-password' } });
  // Falta a senha da conta? Marca o campo e devolve true.
  const faltaSenha = (c) => { if (!pedeSenha) return false; c.erro(''); if (c.entrada.value) return false; c.erro('Informe a senha da sua conta.'); c.entrada.focus(); return true; };
  const senhaConta = (c) => (pedeSenha ? c.entrada.value : undefined);

  // ---------------------------------------------------------- situação
  const situacao = h('section', { class: 'cartao bk-situacao' });
  function mostrarSituacao(ultimo) {
    const dias = ultimo ? Math.floor((Date.now() - Date.parse(ultimo.verificadoEm || ultimo.criadoEm)) / 86400_000) : null;
    situacao.className = `cartao bk-situacao${!ultimo || dias > 30 ? ' cartao-alerta' : ''}`;
    situacao.replaceChildren(...(ultimo ? [
      h('strong', {}, 'Último backup conferido: ', dataHora(ultimo.geradoEm || ultimo.criadoEm)),
      h('p', { class: 'suave' }, [tamanho(ultimo.bytes), `versão ${ultimo.versaoApp || '?'}`, ultimo.baixadoEm ? `baixado e conferido em ${dataHora(ultimo.baixadoEm)}` : 'ainda não baixado'].join(' · ')),
      dias > 30 ? h('p', {}, `Faz ${dias} dias: crie um backup novo.`) : null,
    ].filter(Boolean) : [h('strong', {}, 'Nenhum backup ainda.'), h('p', {}, 'Crie o primeiro e guarde o arquivo fora deste aparelho (e-mail, nuvem ou pen drive).')]));
  }
  mostrarSituacao(dados.ultimo);
  const emAndamento = dados.emAndamento ? h('p', { class: 'cartao cartao-alerta' }, dados.emAndamento === 'restaurar' ? 'Há uma restauração em andamento nesta conta.' : 'Há um backup em andamento nesta conta.') : null;

  // ---------------------------------------------------------- criar
  const cSenha = campo({ rotulo: 'Senha do backup', tipo: 'password', ajuda: `Pelo menos ${SENHA_MINIMA} caracteres. Sem ela ninguém abre o arquivo, nem o suporte: guarde num lugar seguro.`, atributos: { autocomplete: 'new-password', minlength: SENHA_MINIMA } });
  const cConfirma = campo({ rotulo: 'Repita a senha', tipo: 'password', atributos: { autocomplete: 'new-password' } });
  const cContaC = campoConta();
  const botaoCriar = h('button', { class: 'btn btn-primario', type: 'submit' }, icone(ICONES.baixar), 'Criar backup agora');
  const progCriar = andamento();
  const resultadoCriar = h('div', { 'aria-live': 'polite' });
  const formCriar = h('form', { class: 'folha folha-corpo formulario bk-bloco', novalidate: true },
    h('h2', {}, 'Criar backup agora'),
    h('ol', { class: 'passos-numerados' }, h('li', {}, 'Escolha uma senha para o arquivo.'), h('li', {}, 'Toque em "Criar backup agora".'), h('li', {}, 'Guarde o arquivo fora deste aparelho.')),
    h('p', {}, 'Leva tudo desta conta: empresas e parâmetros fiscais, certificados digitais (das empresas e do escritório), clientes, serviços, notas emitidas e rascunhos, notas tomadas, os XML oficiais, a posição da busca na Receita, a configuração e as conversas do assistente e o histórico de auditoria.'),
    h('p', { class: 'suave' }, 'O arquivo sai cifrado (AES-256) com a senha que você escolher. O servidor confere o backup antes de entregá-lo, e o aparelho confere de novo o arquivo baixado.'),
    cSenha, cConfirma, pedeSenha ? cContaC : null, botaoCriar, progCriar.node, resultadoCriar);
  formCriar.addEventListener('submit', async (e) => {
    e.preventDefault();
    cSenha.erro(''); cConfirma.erro('');
    const senha = cSenha.entrada.value;
    if ([...senha].length < SENHA_MINIMA) { cSenha.erro(`Use pelo menos ${SENHA_MINIMA} caracteres.`); cSenha.entrada.focus(); return; }
    if (senha !== cConfirma.entrada.value) { cConfirma.erro('As senhas não são iguais.'); cConfirma.entrada.focus(); return; }
    if (faltaSenha(cContaC)) return;
    botaoCriar.disabled = true;
    resultadoCriar.replaceChildren();
    let criado = null; // o backup já está guardado no servidor, mesmo que o download falhe
    try {
      progCriar.etapa('Gerando e conferindo o backup no servidor…');
      const { backup } = await api('POST', '/api/backup', { senha, senhaConta: senhaConta(cContaC) });
      criado = backup;
      const codigo = await baixarBackup(backup, progCriar);
      progCriar.fim();
      cSenha.entrada.value = ''; cConfirma.entrada.value = ''; cContaC.entrada.value = '';
      resultadoCriar.replaceChildren(h('div', { class: 'cartao cartao-ok' },
        h('strong', {}, 'Backup criado, conferido e entregue ao navegador para salvar.'),
        h('p', {}, `${backup.nomeArquivo} · ${tamanho(backup.bytes)}`),
        h('p', { class: 'suave bk-codigo' }, `Código de conferência (SHA-256): ${codigo}`),
        h('p', { class: 'suave' }, 'Guarde o arquivo e a senha em lugares diferentes, fora deste aparelho.')));
      await recarregarHistorico();
    } catch (err) {
      progCriar.fim();
      resultadoCriar.replaceChildren(h('p', { class: 'cartao cartao-erro', role: 'alert' }, ...(criado
        ? [h('strong', {}, 'O backup foi criado, mas não foi baixado. '), 'Toque em "Baixar" no histórico abaixo.']
        : [h('strong', {}, 'O backup não foi concluído. '), mensagemDe(err)])));
      if (criado) await recarregarHistorico();
    } finally { botaoCriar.disabled = false; }
  });

  // ---------------------------------------------------------- restaurar
  let arquivo = null;
  const entrada = h('input', { type: 'file', accept: '.nsbackup,application/json,application/octet-stream', id: 'bk-arquivo' });
  entrada.addEventListener('change', () => { arquivo = entrada.files[0] || null; previa.replaceChildren(); });
  const cSenhaR = campo({ rotulo: 'Senha do backup', tipo: 'password', atributos: { autocomplete: 'current-password' } });
  const botaoConferir = h('button', { class: 'btn btn-primario', type: 'submit' }, 'Conferir arquivo');
  const progR = andamento();
  const previa = h('div', { 'aria-live': 'polite' });
  const formR = h('form', { class: 'folha folha-corpo formulario bk-bloco', novalidate: true },
    h('h2', {}, 'Restaurar backup'),
    h('p', { class: 'cartao cartao-alerta' }, h('strong', {}, 'A restauração substitui todos os dados desta conta pelos do backup. '),
      'Antes de trocar, o app confere o arquivo inteiro e guarda um backup de segurança do estado atual. Se algo falhar no meio, nada muda.'),
    h('ol', { class: 'passos-numerados' }, h('li', {}, 'Escolha o arquivo e digite a senha dele.'), h('li', {}, 'Veja o que vai mudar.'), h('li', {}, 'Confirme digitando RESTAURAR.')),
    h('label', { for: 'bk-arquivo' }, 'Arquivo de backup (.nsbackup)'), entrada,
    cSenhaR, botaoConferir, progR.node, previa);
  formR.addEventListener('submit', async (e) => {
    e.preventDefault();
    cSenhaR.erro('');
    if (!arquivo) { aviso('Escolha o arquivo de backup.'); return; }
    if (!cSenhaR.entrada.value) { cSenhaR.erro('Informe a senha do backup.'); cSenhaR.entrada.focus(); return; }
    if (arquivo.size > (dados.limites?.maxArquivo || Infinity)) { aviso('O arquivo passa do tamanho máximo de um backup.'); return; }
    botaoConferir.disabled = true;
    previa.replaceChildren();
    try {
      progR.etapa('Lendo o arquivo…');
      const texto = await arquivo.text();
      if (!texto.startsWith('{"tipo":"nota-sem-stress/backup"')) throw new Error('Este arquivo não é um backup do Nota Sem Stress.');
      progR.etapa('Calculando o código de conferência (SHA-256)…');
      const codigo = await sha256Hex(texto);
      const partes = Math.max(1, Math.ceil(texto.length / PARTE));
      const { backup } = await api('POST', '/api/backup/envios', { nome: arquivo.name, bytes: texto.length, sha256: codigo, partes });
      for (let i = 0; i < partes; i++) {
        progR.etapa(`Enviando o arquivo: parte ${i + 1} de ${partes}…`, { feito: i, total: partes });
        await api('PUT', `/api/backup/${encodeURIComponent(backup.id)}/partes/${i}`, { dados: texto.slice(i * PARTE, (i + 1) * PARTE) });
      }
      await conferirEMostrar(backup.id, cSenhaR.entrada.value);
    } catch (err) {
      progR.fim();
      previa.replaceChildren(h('p', { class: 'cartao cartao-erro', role: 'alert' }, h('strong', {}, 'O arquivo não pode ser restaurado. '), mensagemDe(err), ' Nada foi mudado nos seus dados.'));
    } finally { botaoConferir.disabled = false; }
  });

  // Conferência no servidor (senha, integridade, versão, conflitos) e o que vai mudar. Nada é alterado aqui.
  async function conferirEMostrar(id, senha) {
    progR.etapa('Conferindo o arquivo no servidor (senha, integridade e versão)…');
    const c = await api('POST', `/api/backup/${encodeURIComponent(id)}/conferir`, { senha });
    progR.fim();
    const linhas = ['prestadores', 'notas', 'notas_tomadas', 'clientes', 'servicos', 'certificados', 'certificados_procurador', 'ia_conversas']
      .map((k) => h('tr', {}, h('th', { scope: 'row' }, ROTULOS[k]), h('td', {}, String(c.conteudo.contagens[k] ?? 0)), h('td', {}, String(c.atual.contagens[k] ?? 0))));
    const perde = c.atual.foraDoBackup;
    const alertas = [
      perde?.mantidas ? h('li', {}, `${plural(perde.mantidas, 'nota que já foi à Receita depois do backup continua como está', 'notas que já foram à Receita depois do backup continuam como estão')}: nenhuma volta a ser rascunho, para não ser emitida de novo.`) : null,
      perde?.notas ? h('li', {}, `${plural(perde.notas, 'nota que está no app agora não está', 'notas que estão no app agora não estão')} no backup${perde.emitidas ? ` (${perde.emitidas} emitida(s), de empresas que saem da conta: elas continuam valendo na Receita)` : ''}: saem do app e ficam só no backup de segurança.`) : null,
      perde?.emAberto ? h('li', {}, `${plural(perde.emAberto, 'nota está', 'notas estão')} com envio em aberto agora: confira a situação delas antes, se possível.`) : null,
      perde?.empresas?.length ? h('li', {}, `Empresas que saem da conta (não estão no backup): ${perde.empresas.join(', ')}.`) : null,
      !c.mesmaConta && c.contaOrigem ? h('li', {}, `Este backup veio de outra conta${c.contaOrigem.email ? ` (${c.contaOrigem.email})` : ''}.`) : null,
      ...(c.avisos || []).slice(0, 5).map((a) => h('li', {}, a)),
    ].filter(Boolean);
    const confirma = h('input', { type: 'checkbox', id: 'bk-confirma' });
    const cPalavra = campo({ rotulo: 'Digite RESTAURAR para confirmar', atributos: { autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' } });
    const botao = h('button', { class: 'btn btn-perigo', type: 'button', disabled: true }, 'Restaurar agora');
    const cContaR = campoConta();
    const habilitar = () => { botao.disabled = !(confirma.checked && cPalavra.entrada.value.trim().toUpperCase() === 'RESTAURAR' && c.podeRestaurar); };
    confirma.addEventListener('change', habilitar);
    cPalavra.entrada.addEventListener('input', habilitar);
    const resultado = h('div', { 'aria-live': 'polite' });
    botao.addEventListener('click', async () => {
      if (faltaSenha(cContaR)) return;
      // Sem conexão agora, nada sai do aparelho: aí dá para afirmar que não foi feita.
      if (!navigator.onLine) { resultado.replaceChildren(h('p', { class: 'cartao cartao-erro', role: 'alert' }, h('strong', {}, 'Sem internet. '), 'Nada foi enviado e nada mudou. Tente de novo quando a conexão voltar.')); return; }
      botao.disabled = true; confirma.disabled = true;
      try {
        progR.etapa('Criando o backup de segurança e restaurando… Não feche esta tela.');
        const r = await api('POST', `/api/backup/${encodeURIComponent(id)}/restaurar`, { senha, senhaConta: senhaConta(cContaR), confirmacao: 'RESTAURAR' });
        progR.fim();
        cContaR.entrada.value = '';
        cSenhaR.entrada.value = '';
        resultado.replaceChildren(h('div', { class: 'cartao cartao-ok' },
          h('strong', {}, 'Restauração concluída e conferida.'),
          h('p', {}, `${plural(r.contagens.prestadores, 'empresa', 'empresas')}, ${plural(r.contagens.notas, 'nota', 'notas')}, ${plural(r.contagens.notas_tomadas, 'nota tomada', 'notas tomadas')} e ${plural(r.contagens.clientes, 'cliente', 'clientes')}, idênticos ao backup.`),
          r.avisos?.length ? h('ul', {}, r.avisos.slice(0, 8).map((a) => h('li', {}, a))) : null,
          h('p', { class: 'suave' }, `O estado anterior ficou guardado no backup de segurança de ${dataHora(r.seguranca.geradoEm)} (mesma senha).`),
          h('div', { class: 'bk-acoes' },
            h('button', { class: 'btn', type: 'button', onclick: (ev) => baixarSeguranca(r.seguranca, ev.currentTarget) }, icone(ICONES.baixar), 'Baixar o backup de segurança'),
            h('a', { class: 'btn btn-primario', href: '#/empresas' }, 'Ir para as empresas'))));
        await carregarConta({ permitirOffline: false }).catch(() => {});
        await recarregarHistorico();
      } catch (err) {
        progR.fim();
        // Conexão caiu ou o servidor não respondeu direito depois do envio: ele pode ter trocado os dados assim mesmo.
        // RESULTADO_NAO_CONFIRMADO é o erro 500 genérico do servidor: ele não sabe dizer em que ponto parou.
        const incerto = !(err instanceof ErroApi) || err.status === 0 || err.dados?.codigo === 'RESULTADO_NAO_CONFIRMADO'
          || (err.status >= 500 && !err.dados?.codigo) || (err.status === 401 && !err.dados?.codigo);
        if (incerto) {
          // Sem isto, mexer na palavra de confirmação religaria o botão de restaurar.
          cPalavra.entrada.disabled = true;
          await conferirDesfecho(id, c.backup.restauradoEm, resultado);
          return;
        }
        const seg = err instanceof ErroApi ? err.dados?.seguranca : null;
        resultado.replaceChildren(h('div', { class: 'cartao cartao-erro', role: 'alert' },
          h('strong', {}, 'A restauração não foi feita. '), mensagemDe(err),
          seg ? h('p', {}, 'O backup de segurança do estado atual foi criado e está no histórico abaixo.') : null));
        confirma.disabled = false; habilitar();
        await recarregarHistorico();
      }
    });
    previa.replaceChildren(h('section', { class: 'cartao bk-previa' },
      h('h3', {}, 'Arquivo conferido'),
      h('p', {}, `Backup de ${dataHora(c.conteudo.geradoEm)} · versão ${c.versaoApp || '?'} · formato ${c.formato} · integridade e senha conferidas.`),
      h('ul', { class: 'bk-empresas' }, c.conteudo.empresas.map((e) => h('li', {}, h('strong', {}, e.nome || 'Empresa'), ` ${e.documento} · ${plural(e.notas, 'nota', 'notas')} · ${plural(e.tomadas, 'tomada', 'tomadas')}${e.certificado ? ' · com certificado' : ''}`))),
      h('div', { class: 'ia-tabela' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { scope: 'col' }, 'No backup'), h('th', { scope: 'col' }, 'Agora na conta'))), h('tbody', {}, linhas))),
      c.conflitos.total ? h('p', { class: 'cartao cartao-erro' }, h('strong', {}, 'Não dá para restaurar nesta conta: '), 'parte destes dados já existe em outra conta deste servidor (por exemplo, a conta de onde o backup saiu). Restaure na conta de origem.') : null,
      alertas.length ? h('div', { class: 'cartao cartao-alerta' }, h('strong', {}, 'Atenção'), h('ul', {}, alertas)) : null,
      h('label', { class: 'caixa', for: 'bk-confirma' }, confirma, h('span', {}, 'Entendo que os dados atuais desta conta serão substituídos pelos deste backup.')),
      cPalavra, pedeSenha ? cContaR : null, botao, resultado));
    previa.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Resposta perdida: pergunta ao servidor o que aconteceu. O botão de restaurar continua desligado.
  // `restauradoAntes`: a marca que o arquivo já tinha. Só uma marca nova prova que foi este pedido (o relógio do aparelho não serve).
  async function conferirDesfecho(id, restauradoAntes, destino) {
    const mostrar = (classe, titulo, texto) => destino.replaceChildren(h('div', { class: `cartao ${classe}`, role: 'alert' }, h('strong', {}, titulo), ' ', texto));
    const naoSei = () => mostrar('cartao-alerta', 'Não sabemos se a restauração terminou.', 'Não repita nem emita notas agora. Quando a conexão voltar, abra esta tela de novo e veja o histórico: se terminou, o arquivo aparece como "Restaurado".');
    naoSei();
    try {
      const d = await api('GET', '/api/backup');
      mostrarHistorico(d.backups); mostrarSituacao(d.ultimo);
      const b = d.backups.find((x) => x.id === id);
      if (d.emAndamento === 'restaurar') {
        mostrar('cartao-alerta', 'A restauração ainda está em andamento.', 'Aguarde alguns minutos e abra esta tela de novo. Não repita nem emita notas agora.');
      } else if (b?.restauradoEm && b.restauradoEm !== restauradoAntes) {
        mostrar('cartao-ok', 'A restauração terminou.', 'A resposta se perdeu no caminho, mas os dados foram trocados. Confira as empresas.');
        await carregarConta({ permitirOffline: false }).catch(() => {});
      }
    } catch { /* sem conexão: fica o aviso de incerteza */ }
  }

  async function baixarSeguranca(b, botao) {
    if (botao) botao.disabled = true;
    limparAvisoErro();
    try {
      await baixarBackup(b);
      aviso('Backup de segurança conferido e entregue ao navegador.');
    } catch (err) {
      // A confirmação da senha vale por pouco tempo: depois disso, baixa pelo histórico, que pede de novo.
      avisoErro(err.codigo === 'BACKUP_SENHA_CONTA' ? 'Use "Baixar" no histórico abaixo e informe a senha da conta.' : mensagemDe(err));
    } finally {
      if (botao) botao.disabled = false;
      await recarregarHistorico();
    }
  }

  // Senha num campo mascarado, ali mesmo no item (nunca numa janela que mostra o que é digitado).
  function formNoItem(botao, classe, rotuloBotao, c, aoEnviar) {
    const li = botao.closest('li');
    const aberto = li.querySelector(`.${classe}`);
    li.querySelectorAll('.bk-senha-item').forEach((f) => f.remove());
    li.querySelectorAll('[aria-expanded]').forEach((x) => x.setAttribute('aria-expanded', 'false'));
    if (aberto) return;
    botao.setAttribute('aria-expanded', 'true');
    const ir = h('button', { class: 'btn btn-primario btn-pequeno', type: 'submit' }, rotuloBotao);
    const f = h('form', { class: `bk-senha-item ${classe}`, novalidate: true }, c, ir);
    f.addEventListener('submit', async (e) => { e.preventDefault(); await aoEnviar(ir, f); });
    li.append(f);
    c.entrada.focus();
  }
  function baixarDoHistorico(b, botao) {
    if (!pedeSenha) return baixarSeguranca(b, botao);
    const c = campoConta();
    return formNoItem(botao, 'bk-baixar', 'Baixar', c, async (ir, f) => {
      if (faltaSenha(c)) return;
      ir.disabled = true;
      try {
        await api('POST', `/api/backup/${encodeURIComponent(b.id)}/liberar`, { senhaConta: c.entrada.value });
        await baixarBackup(b);
        f.remove();
        aviso('Backup conferido e entregue ao navegador.');
        await recarregarHistorico();
      } catch (err) { c.erro(mensagemDe(err)); } finally { ir.disabled = false; }
    });
  }

  // ---------------------------------------------------------- histórico
  const historico = h('ul', { class: 'lista-simples bk-historico' });
  function item(b) {
    const marcas = [
      b.verificadoEm ? h('span', { class: 'marcador marcador-ok' }, 'Conferido') : null,
      b.baixadoEm ? h('span', { class: 'marcador' }, `Baixado ${dataHora(b.baixadoEm)}`) : null,
      b.restauradoEm ? h('span', { class: 'marcador' }, `Restaurado ${dataHora(b.restauradoEm)}`) : null,
      b.situacao === 'removido' ? h('span', { class: 'marcador' }, 'Arquivo não guardado mais no servidor') : null,
    ].filter(Boolean);
    const acoes = b.disponivel ? h('div', { class: 'bk-acoes' },
      h('button', { class: 'btn btn-pequeno', type: 'button', onclick: (ev) => baixarDoHistorico(b, ev.currentTarget) }, icone(ICONES.baixar), 'Baixar'),
      h('button', { class: 'btn btn-pequeno', type: 'button', 'aria-expanded': 'false', onclick: (ev) => {
        const cS = campo({ rotulo: 'Senha deste backup', tipo: 'password', atributos: { autocomplete: 'current-password' } });
        formNoItem(ev.currentTarget, 'bk-restaurar', 'Conferir para restaurar', cS, async (ir, f) => {
          if (!cS.entrada.value) { cS.erro('Informe a senha do backup.'); return; }
          ir.disabled = true;
          formR.scrollIntoView({ behavior: 'smooth', block: 'start' });
          try { await conferirEMostrar(b.id, cS.entrada.value); f.remove(); } catch (err) {
            progR.fim();
            previa.replaceChildren(h('p', { class: 'cartao cartao-erro', role: 'alert' }, mensagemDe(err), ' Nada foi mudado nos seus dados.'));
          } finally { ir.disabled = false; }
        });
      } }, 'Restaurar'),
      h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: async () => {
        const pergunta = b.tipo === 'enviado' ? 'Excluir este arquivo do servidor? O arquivo que você enviou continua com você.'
          : b.baixadoEm ? 'Excluir este backup do servidor? A cópia que você baixou continua com você.'
            : 'Este backup nunca foi baixado. Excluir apaga a cópia guardada no servidor e não há como recuperar. Excluir mesmo assim?';
        if (!window.confirm(pergunta)) return;
        limparAvisoErro();
        try { await api('DELETE', `/api/backup/${encodeURIComponent(b.id)}`); await recarregarHistorico(); } catch (err) { avisoErro(mensagemDe(err)); }
      } }, 'Excluir')) : null;
    return h('li', { class: 'bk-item' },
      h('div', {}, h('strong', {}, TIPOS[b.tipo] || 'Backup'), ' · ', dataHora(b.geradoEm || b.criadoEm)),
      h('div', { class: 'suave' }, [tamanho(b.bytes), b.versaoApp ? `versão ${b.versaoApp}` : null,
        b.resumo ? `${plural(b.resumo.empresas, 'empresa', 'empresas')}, ${plural(b.resumo.notas, 'nota', 'notas')}` : null, `SHA-256 ${b.sha256.slice(0, 12)}…`].filter(Boolean).join(' · ')),
      marcas.length ? h('div', { class: 'marcadores' }, marcas) : null, acoes);
  }
  function mostrarHistorico(lista) {
    historico.replaceChildren(...(lista.length ? lista.map(item) : [h('li', { class: 'suave' }, 'Nenhum backup ainda.')]));
  }
  async function recarregarHistorico() {
    try { const d = await api('GET', '/api/backup'); mostrarHistorico(d.backups); mostrarSituacao(d.ultimo); } catch { /* sem conexão: mantém a lista */ }
  }
  mostrarHistorico(dados.backups);

  // O estado atual primeiro; o histórico ao lado, no computador.
  node.append(h('div', { class: 'coluna' }, situacao, ...(emAndamento ? [emAndamento] : []), formCriar, formR),
    h('div', { class: 'coluna' }, h('section', { class: 'folha' },
      h('header', { class: 'folha-cab' }, h('h2', {}, 'Histórico')),
      h('p', { class: 'folha-corpo suave' }, `O servidor guarda o arquivo dos ${dados.limites?.manterManuais || 5} backups mais recentes e dos ${dados.limites?.manterSeguranca || 3} últimos backups de segurança; os anteriores ficam só no histórico. Mantenha sempre uma cópia baixada.`),
      historico)));
  return { titulo: 'Backup e Restauração', aba: 'conta', voltar: true, node };
}
