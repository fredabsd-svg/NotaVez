// Emitir pelo Emissor Nacional (site oficial, com usuário e senha ou gov.br), para
// quem não tem certificado A1: o app mostra os dados na ordem das telas do site,
// com botão de copiar, e depois recebe o XML da NFS-e emitida.
import { h, aviso, icone, ICONES, copiarTexto, avisoErro, limparAvisoErro } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { rascunhoLocal, removerLocal } from '../store.js';
import { salvarAgora } from '../rascunho.js';
import { ir } from '../app.js';

// Lê o XML escolhido e envia; com notaId, o rascunho passa a ser a nota emitida.
export function botaoImportarXml({ notaId = null, texto = 'Enviar o XML da nota emitida', classe = 'btn btn-primario' } = {}) {
  const arquivo = h('input', { type: 'file', accept: '.xml,application/xml,text/xml', hidden: true });
  const botao = h('button', { class: classe, type: 'button', onclick: () => arquivo.click() }, icone(ICONES.baixar), texto);
  arquivo.addEventListener('change', async () => {
    const f = arquivo.files?.[0];
    arquivo.value = '';
    if (!f) return;
    botao.disabled = true;
    limparAvisoErro();
    try {
      const corpo = { xml: await f.text(), ...(notaId ? { notaId } : {}) };
      const resposta = await api('POST', '/api/notas/importar', corpo).catch((e) => {
        // O XML é de outro cliente: só segue se a pessoa disser que é esse mesmo.
        if (e.dados?.codigo !== 'TOMADOR_DIFERENTE') throw e;
        return confirm(`${e.message}\n\nGuardar este XML neste rascunho mesmo assim?`) ? api('POST', '/api/notas/importar', { ...corpo, confirmar: true }) : null;
      });
      if (!resposta) return;
      const { nota, aviso: alerta } = resposta;
      if (notaId) await removerLocal(notaId).catch(() => {});
      aviso(alerta || `NFS-e nº ${nota.nNfse || ''} guardada no histórico.`, alerta ? 15000 : undefined);
      ir(`/notas/${nota.id}`, { substituir: !!notaId });
    } catch (e) {
      if (e instanceof ErroApi && e.dados?.notaId) { aviso(e.message); ir(`/notas/${e.dados.notaId}`); return; }
      avisoErro(e instanceof ErroApi && e.status === 0 ? 'Sem internet: envie o XML quando tiver conexão.' : e.message);
    } finally { botao.disabled = false; }
  });
  return h('span', {}, botao, arquivo);
}

export async function tela({ id }) {
  try { await salvarAgora(id); } catch (e) {
    if (e instanceof ErroApi && e.status === 409) { aviso('Resolva o conflito no rascunho antes de continuar.'); ir(`/nota/${id}`, { substituir: true }); return null; }
    if (!(e instanceof ErroApi && e.status === 0)) throw e;
  }
  const local = await rascunhoLocal(id);
  if (!navigator.onLine || (local && !local.sincronizado)) {
    return {
      titulo: 'Emissor Nacional', voltar: true, aba: 'emitir', tarefa: true,
      node: h('div', { class: 'cartao cartao-alerta', role: 'alert' }, h('p', {}, 'Conecte-se à internet e aguarde o rascunho salvar na conta para montar o roteiro.'),
        h('a', { class: 'btn', href: `#/nota/${id}` }, 'Voltar ao rascunho')),
    };
  }
  let d;
  try { d = await api('GET', `/api/notas/${id}/assistida`); } catch (e) {
    if (e instanceof ErroApi && e.dados?.notaId) { ir(`/notas/${id}`, { substituir: true }); return null; }
    throw e;
  }

  // Cada dado numa linha: rótulo, valor e o botão de copiar.
  const linha = (rotulo, valor, copiar, nomeBotao, ajuda) => h('div', { class: 'copiar-linha' },
    h('dt', {}, rotulo),
    h('dd', { class: 'copiar-valor' }, valor),
    copiar ? h('dd', { class: 'copiar-botao' }, h('button', { class: 'btn btn-pequeno', type: 'button', 'aria-label': `Copiar ${nomeBotao || rotulo}`, onclick: (e) => copiarTexto(copiar, e.currentTarget) }, 'Copiar')) : null,
    ajuda ? h('dd', { class: 'copiar-ajuda suave' }, ajuda) : null);
  const passo = (titulo, ...x) => h('section', { class: 'folha-parte' }, h('h2', {}, titulo), ...x);
  const secao = (s, i) => passo(`${i + 2}. ${s.titulo}`,
    h('p', { class: 'suave' }, s.descricao),
    h('dl', { class: 'copiar-lista' }, s.campos.map((c) => linha(c.rotulo, c.valor, c.copiar, null, c.ajuda))));

  const comCampos = d.roteiro.filter((s) => s.campos.length);
  return {
    titulo: 'Emissor Nacional', voltar: true, aba: 'emitir', tarefa: true,
    node: h('div', { class: 'assistida' },
      d.homologacao ? h('p', { class: 'cartao cartao-alerta' }, h('strong', {}, 'Empresa no ambiente de testes: '), 'o link abre o Emissor Nacional de produção restrita, onde as notas não têm validade jurídica.') : null,
      d.avisos.length ? h('section', { class: 'cartao cartao-alerta', role: 'alert' },
        h('strong', {}, 'Confira antes de emitir'),
        h('ul', {}, d.avisos.map((a) => h('li', {}, a.mensagem, a.regra && /^E\d{4}$/.test(a.regra) ? h('span', { class: 'suave' }, ` (regra ${a.regra})`) : null))),
        h('p', { class: 'suave' }, 'O Emissor Nacional aplica as mesmas regras e deve recusar a nota com esses pontos.'),
        h('a', { class: 'btn btn-pequeno', href: `#/nota/${id}` }, 'Corrigir o rascunho')) : null,
      h('div', { class: 'folha roteiro' },
        h('div', { class: 'folha-parte' },
          h('p', {}, 'Sem certificado digital no app, quem emite é você, no site oficial da NFS-e, entrando com ', h('strong', {}, 'usuário e senha, certificado ou gov.br'),
            '. Aqui estão os dados desta nota na ordem das telas do Emissor Nacional, com botão de copiar. O Nota Sem Stress não pede nem guarda essa senha.'),
          h('p', { class: 'roteiro-uma-vez' }, h('strong', {}, 'Emita uma vez só. '), 'Se a Receita pode já ter emitido esta nota (um envio sem resposta, ou feita no site), não emita de novo: confira antes em Notas e no Emissor Nacional.')),
        passo('1. Entre no Emissor Nacional',
          h('p', {}, 'Abra o site oficial em outra aba e entre com ', h('strong', {}, 'usuário e senha, certificado digital ou gov.br'), ' (conta nível prata ou ouro).'),
          h('p', {}, h('strong', {}, 'Contador ou procurador: '), 'depois de entrar, clique na seta ao lado do seu nome (canto superior direito) › ',
            h('strong', {}, '"Procuração/Representação"'), ', informe o CNPJ abaixo e toque em ', h('strong', {}, '"Representar"'),
            '. Vale para quem é responsável legal da empresa ou tem procuração eletrônica NFS-e dela.'),
          h('dl', { class: 'copiar-lista' }, linha(`Empresa a representar — ${d.emitente.nome || ''}`, d.emitente.documentoFormatado, d.emitente.documento, 'CNPJ da empresa a representar')),
          h('p', {}, 'Na empresa certa, escolha ', h('strong', {}, '"Emissão completa"'), '.'),
          d.emissorNacional ? h('a', { class: 'btn btn-primario', href: d.emissorNacional, target: '_blank', rel: 'noopener' }, icone(ICONES.abrir), 'Abrir o Emissor Nacional') : null),
        comCampos.map(secao),
        passo(`${comCampos.length + 2}. Emita e traga o XML`,
          h('p', {}, 'Confira o resumo no site e emita. Na nota emitida, use ', h('strong', {}, 'Baixar XML'), ' e envie o arquivo aqui: a nota entra no histórico com o DANFSe em PDF e pode ser clonada no mês que vem.'),
          botaoImportarXml({ notaId: id }),
          h('p', { class: 'suave' }, 'Enquanto o XML não chegar, esta nota continua como rascunho no app.'))),
      h('a', { class: 'btn btn-texto', href: `#/nota/${id}/revisao` }, 'Voltar à revisão')),
  };
}
