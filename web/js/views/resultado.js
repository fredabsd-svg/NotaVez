import { h, anexar, moeda, dataHora, chaveFormatada, aviso, icone, ICONES, codigoServico, campo, avisoErro, limparAvisoErro, folha, folhaDaNota, seloSituacao, desenhoSituacao, emDemonstracao, abrirAba, abrirArquivoEmAba } from '../ui.js';
import { api, ErroApi, cabecalhosIdentidade, comEmpresa } from '../api.js';
import { ir, estado } from '../app.js';
import { comCache } from '../store.js';
import { destinoDoErro } from '../corrigir.js';
import { textoObra, linhasRetencoes, enderecoEmLinha } from './revisao.js';

const CELULAR = window.matchMedia('(max-width: 56.1875em)');

// Abre o PDF numa nova aba; se o servidor recusar (ex.: XML ainda não obtido),
// fecha a aba e mostra a mensagem aqui, em vez de uma página de erro.
async function abrirDanfse(e, n) {
  // Sem window.open (há extensão que o tira), o próprio link abre o PDF: por isso o retorno vem antes do preventDefault.
  if (typeof window.open !== 'function') return;
  e.preventDefault();
  try {
    await abrirArquivoEmAba(async () => {
      const r = await fetch(`/api/notas/${n.id}/danfse`, { credentials: 'same-origin', headers: cabecalhosIdentidade() });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.erro || 'Não foi possível gerar o DANFSe agora. Tente de novo em instantes.');
      return new File([await r.blob()], `DANFSe-${n.chaveAcesso || n.id}.pdf`, { type: 'application/pdf' });
    });
  } catch (err) { aviso(err.message); }
}

// ----- WhatsApp -----
// Celular no formato do WhatsApp (55 + DDD + 9 + 8 dígitos). Telefone fixo ou incompleto: abre sem contato,
// e a pessoa escolhe a conversa.
export function celularWhatsapp(fone) {
  let d = String(fone || '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 11) d = `55${d}`;
  return /^55[1-9]{2}9\d{8}$/.test(d) ? d : null;
}

// Mensagem curta, no tom do e-mail: número, valor, a que se refere e onde conferir.
export function mensagemWhatsapp(n) {
  const desc = String(n.descricao || n.rascunho?.descricao || '').split('\n')[0].trim();
  const curta = desc.length > 120 ? `${desc.slice(0, 117).trimEnd()}…` : desc;
  const partes = [`Olá! Segue a nota fiscal de serviço${n.nNfse ? ` nº ${n.nNfse}` : ''}, no valor de ${moeda(n.valor)}${curta ? `, referente a: ${curta}` : ''}.`];
  if (n.documentos?.consultaPublica) partes.push(`Para conferir na Receita: ${n.documentos.consultaPublica}`);
  return partes.join('\n\n');
}

// O PDF só vai junto onde o aparelho compartilha arquivos (celular, em geral). Ele é preparado ao abrir a tela:
// o compartilhamento precisa acontecer logo depois do toque, sem esperar o servidor.
const pdfVazio = () => new File([''], 'nota.pdf', { type: 'application/pdf' });
const compartilhaArquivo = () => { try { return !!navigator.canShare?.({ files: [pdfVazio()] }); } catch { return false; } };

function botaoWhatsapp(n) {
  const texto = mensagemWhatsapp(n);
  const celular = celularWhatsapp(n.tomadorExibicao?.fone);
  const comPdf = compartilhaArquivo();
  let pdf = null;
  if (comPdf) {
    // preparo=1: a auditoria não registra como download o que foi só preparado.
    pdf = fetch(`/api/notas/${n.id}/danfse?preparo=1`, { credentials: 'same-origin', headers: cabecalhosIdentidade() })
      .then((r) => (r.ok ? r.blob() : null)).catch(() => null);
  }
  const porLink = () => abrirAba(`https://wa.me/${celular || ''}?text=${encodeURIComponent(texto)}`, 'Abrir o WhatsApp');
  return h('button', {
    class: 'btn btn-primario', type: 'button',
    onclick: async () => {
      if (!comPdf) { porLink(); return; }
      const blob = await pdf;
      if (!blob) { porLink(); return; }
      const arquivo = new File([blob], `NFS-e ${n.nNfse || n.chaveAcesso || n.id}.pdf`, { type: 'application/pdf' });
      try {
        await navigator.share({ files: [arquivo], text: texto });
      } catch (e) {
        if (e?.name === 'AbortError') return; // a pessoa fechou a janela de compartilhar
        if (e?.name === 'NotAllowedError') { aviso('O PDF ficou pronto. Toque de novo em "WhatsApp".'); return; }
        porLink();
      }
    },
  }, icone(ICONES.conversa), 'WhatsApp');
}

const MOTIVOS_SUBST = [['99', 'Outros (correção de valor, descrição, cliente…)'], ['01', 'Desenquadramento do Simples Nacional'], ['02', 'Enquadramento no Simples Nacional'],
  ['03', 'Inclusão retroativa de imunidade/isenção'], ['04', 'Exclusão retroativa de imunidade/isenção'], ['05', 'Rejeição da NFS-e pelo tomador ou intermediário']];
const MOTIVOS_CANC = [['1', 'Erro na emissão'], ['2', 'Serviço não prestado'], ['9', 'Outros']];
const recarregar = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

// Corrigir uma NFS-e emitida: substituir (nota nova corrigida; a Receita cancela esta) ou cancelar (definitivo).
function blocoCorrigir(n) {
  // Chave no formato novo da Receita (letras no fim): o pedido que o app envia ainda não a aceita.
  if (n.soNoEmissor) {
    return h('div', { class: 'folha-parte corrigir-nota' }, h('h3', {}, 'Corrigir esta nota'),
      h('p', {}, 'Para cancelar ou substituir esta NFS-e, use o Emissor Nacional. A chave dela está no formato novo da Receita, que o app ainda não envia nesses pedidos.'),
      h('p', { class: 'suave' }, 'Depois, o app reconhece sozinho na próxima busca.'),
      h('a', { class: 'btn', href: n.soNoEmissor, target: '_blank', rel: 'noopener noreferrer' }, 'Abrir o Emissor Nacional'));
  }
  // Substituir
  const sMotivo = campo({ rotulo: 'Motivo da substituição', valor: '99', opcoes: MOTIVOS_SUBST });
  const sDesc = campo({ rotulo: 'O que está sendo corrigido', area: true, valor: '', ajuda: 'De 15 a 255 caracteres (obrigatório em "Outros"). Ex.: valor corrigido conforme medição aprovada.', atributos: { maxlength: 255, rows: 3 } });
  const btnSubst = h('button', { class: 'btn btn-primario', type: 'submit' }, icone(ICONES.clonar), 'Criar a nota substituta');
  const formSubst = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    btnSubst.disabled = true;
    limparAvisoErro();
    try {
      const { nota, naoCopiado } = await api('POST', `/api/notas/${n.id}/substituir`, { cMotivo: sMotivo.entrada.value, xMotivo: sDesc.entrada.value.trim() });
      aviso(`Nota substituta criada com os mesmos dados. Corrija o que precisar e emita.${naoCopiado ? ` ${naoCopiado}` : ''}`, naoCopiado ? 12000 : 7000);
      ir(`/nota/${nota.id}`);
    } catch (err) {
      if (err instanceof ErroApi && err.dados?.campos) { sMotivo.erro(err.dados.campos.cMotivo); sDesc.erro(err.dados.campos.xMotivo); } else avisoErro(err.message);
    } finally { btnSubst.disabled = false; }
  } }, sMotivo, sDesc, btnSubst);

  // Cancelar
  const cMotivo = campo({ rotulo: 'Motivo do cancelamento', valor: '1', opcoes: MOTIVOS_CANC });
  const cDesc = campo({ rotulo: 'Explique o motivo', area: true, valor: '', ajuda: 'De 15 a 255 caracteres. Vai para a Receita junto com o pedido.', atributos: { maxlength: 255, rows: 3 } });
  const certeza = h('input', { type: 'checkbox', id: `cancelar-${n.id}` });
  const erroCanc = h('div', { class: 'cartao cartao-erro', role: 'alert', hidden: true });
  const btnCanc = h('button', { class: 'btn btn-perigo', type: 'submit' }, 'Cancelar esta NFS-e');
  const formCanc = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    erroCanc.hidden = true;
    if (!certeza.checked) { aviso('Marque a confirmação para cancelar.'); return; }
    btnCanc.disabled = true; btnCanc.textContent = 'Pedindo o cancelamento à Receita…';
    try {
      await api('POST', `/api/notas/${n.id}/cancelar`, { confirmacao: 'CANCELAR', cMotivo: cMotivo.entrada.value, xMotivo: cDesc.entrada.value.trim() });
      aviso('NFS-e cancelada na Receita.', 6000);
      recarregar();
    } catch (err) {
      if (err instanceof ErroApi && err.dados?.campos) { cMotivo.erro(err.dados.campos.cMotivo); cDesc.erro(err.dados.campos.xMotivo); }
      erroCanc.replaceChildren(h('strong', {}, err.message), err.dados?.erros?.length ? h('ul', {}, err.dados.erros.map((x) => h('li', {}, x.mensagem, x.codigo ? ` (${x.codigo})` : '', x.proximoPasso ? h('span', { class: 'nota-sub' }, `O que fazer: ${x.proximoPasso}`) : null))) : null);
      erroCanc.hidden = false;
    } finally { btnCanc.disabled = false; btnCanc.textContent = 'Cancelar esta NFS-e'; }
  } }, cMotivo, cDesc, h('label', { class: 'caixa', for: `cancelar-${n.id}` }, certeza, h('span', {}, 'Entendo que o cancelamento é definitivo: a NFS-e deixa de valer na Receita.')), erroCanc, btnCanc);

  return h('div', { class: 'folha-parte corrigir-nota' },
    h('h3', {}, 'Corrigir esta nota'),
    h('details', {}, h('summary', {}, 'Substituir nota'),
      h('p', { class: 'suave' }, 'Para corrigir valor, descrição, cliente ou tributos: o app cria uma nota nova com os mesmos dados para você ajustar. Ao emitir a nova, a Receita cancela esta automaticamente (cancelamento por substituição).'),
      formSubst),
    h('details', {}, h('summary', {}, 'Cancelar nota'),
      h('p', { class: 'suave' }, 'Só quando a nota não deveria existir (serviço não prestado, emitida em duplicidade). Se algo só precisa de correção, prefira substituir. O município pode limitar o prazo para cancelar.'),
      formCanc));
}

// O que o app enviou à Receita e a prova do cancelamento, para quem precisar comprovar (só existe nas notas do app).
function arquivosDoApp(n) {
  const link = (arquivo, texto) => h('a', { class: 'btn btn-texto', href: comEmpresa(`/api/notas/${n.id}/${arquivo}`), download: '' }, icone(ICONES.baixar), texto);
  return [n.documentos?.dps ? link('dps.xml', 'Baixar DPS enviada') : null, n.documentos?.eventoCancelamento ? link('cancelamento.xml', 'Baixar XML do cancelamento') : null];
}

function botaoClonar(n) {
  return h('button', {
    class: 'btn', type: 'button',
    onclick: async (ev) => {
      const botao = ev.currentTarget;
      botao.disabled = true; // dois toques criariam dois rascunhos
      try {
        const { nota } = await api('POST', `/api/notas/${n.id}/clonar`, {});
        aviso('Nova nota criada. Confira os campos destacados.');
        ir(`/nota/${nota.id}`);
      } catch (e) { aviso(e.message); botao.disabled = false; }
    },
  }, icone(ICONES.clonar), 'Clonar esta nota');
}

const linkDanfse = (n) => h('a', { class: 'btn', href: comEmpresa(`/api/notas/${n.id}/danfse`), target: '_blank', rel: 'noopener', onclick: (e) => abrirDanfse(e, n) }, icone(ICONES.documento), 'Ver DANFSe');
const linkXml = (n) => h('a', { class: 'btn', href: comEmpresa(`/api/notas/${n.id}/xml`), download: `NFSe-${n.chaveAcesso}.xml` }, icone(ICONES.baixar), 'Baixar XML');

// Depois de emitir, a próxima ação vem primeiro: enviar ao cliente; PDF e XML ao lado; dados depois.
function acoesDaEmitida(n, detalhe) {
  return h('div', { class: 'nota-acoes' },
    // Enviar ao cliente em um toque: WhatsApp (mensagem curta e o PDF) ou e-mail (PDF e XML, texto editável).
    botaoWhatsapp(n),
    h('a', { class: 'btn', href: `#/notas/${n.id}/email` }, icone(ICONES.email), 'E-mail'),
    n.documentos?.danfse ? linkDanfse(n) : null,
    n.documentos?.xml !== undefined ? linkXml(n) : null,
    // Repetir a nota do mês é rotina: fica à vista, sem rolar até o fim do detalhe.
    detalhe ? botaoClonar(n) : null);
}

// O que foi junto no rascunho enviado. O regime e a alíquota do perfil podem ter mudado depois: aqui só o que está na nota.
function tributacaoEnviada(n) {
  const r = n.rascunho;
  if (!r || n.canal) return null; // trazida de fora: o app não montou essa tributação
  const sob = (...x) => h('span', { class: 'nota-sub' }, ...x);
  const pct = (v) => `${Number(v).toFixed(2).replace('.', ',')}%`;
  return [h('b', {}, r.issRetido ? 'ISS retido pelo cliente.' : 'ISS não retido.'),
    r.issRetido && r.pAliq ? sob(`Alíquota do ISS informada: ${pct(r.pAliq)}`) : null,
    r.pTotTribSN ? sob(`Tributos aproximados (Simples): ${pct(r.pTotTribSN)}`) : null,
    ...linhasRetencoes(r, n.valor, sob)];
}

// A folha da nota depois do envio: cliente, valor, competência e o lugar do carimbo no alto.
function folhaDoResultado(n, perfil, naoConferida) {
  const r = n.rascunho || {};
  const t = n.tomadorExibicao;
  const sub = n.substitui;
  const situacao = n.situacao === 'enviando' ? 'pendente' : n.situacao;
  const nac = n.servicoNacional || n.servico;
  const local = !n.canal || r.localPrestacaoIbge ? n.localPrestacao : null;
  const el = folhaDaNota({
    emitente: perfil ? { nome: perfil.nome || perfil.documentoFormatado, documento: perfil.documentoFormatado, local: perfil.municipio ? `${perfil.municipio.nome} - ${perfil.municipio.uf}` : '' } : null,
    cliente: t ? { nome: t.nome, documento: `${t.tipo} ${t.documentoExibicao}`, endereco: enderecoEmLinha(t.endereco) } : n.clienteNome ? { nome: n.clienteNome } : null,
    substitui: sub ? h('span', {}, 'Esta nota substitui a ', sub.notaId ? h('a', { class: 'nota-link', href: `#/notas/${sub.notaId}` }, `NFS-e nº ${sub.nNfse || ''}`) : `NFS-e nº ${sub.nNfse || ''}`, ` (${sub.motivo || 'substituição'}).`) : null,
    servico: nac ? `${codigoServico(nac.codigo)} — ${nac.descricao}` : null,
    descricao: n.descricao,
    competencia: n.competencia,
    local: local ? `${local.nome} - ${local.uf}` : null,
    obra: r.obra && nac ? textoObra(r.obra) : null,
    tributacao: tributacaoEnviada(n),
    cTribMun: r.cTribMun,
    cNbs: r.cNBS,
    valor: n.valor,
    teste: n.homologacao,
  }, situacao, { rotulo: n.situacao === 'emitida' && n.canal ? n.rotulo : n.situacao === 'cancelada' ? n.rotulo : n.situacao === 'enviando' ? 'Enviando' : undefined });
  // Nota trazida de fora: o que o app não sabe não aparece como campo vazio.
  if (!tributacaoEnviada(n)) el.querySelector('[data-campo="tributacao"]')?.remove();
  if (n.canal && !local) el.querySelector('[data-campo="local"]')?.remove();
  if (!perfil) el.querySelector('[data-campo="emitente"]')?.remove();
  // XML trazido pela pessoa e não conferido com a Receita: nada de marca de nota confirmada.
  if (naoConferida) {
    el.querySelector('.carimbo-lugar')?.replaceChildren(h('img', { src: '/img/marca-vazia.svg', alt: 'Lugar do carimbo, vazio', width: '132', height: '132' }), h('b', { class: 'carimbo-palavra' }, 'Não conferida'));
    el.querySelector('.nota-cab > .selo')?.replaceWith(seloSituacao('simulacao', `${n.rotulo} · não conferida`));
  }
  return el;
}

// Número, chave e DPS uma vez só, com os arquivos, a correção e o registro: o que não está na folha.
function folhaDeApoio(n, detalhe) {
  const par = (rotulo, valor, classe) => h('div', {}, h('dt', {}, rotulo), h('dd', { class: classe }, valor));
  const temNumero = ['emitida', 'cancelada'].includes(n.situacao);
  const dados = h('dl', { class: 'dados' },
    temNumero ? [par('Número da NFS-e', n.nNfse || '—', `apoio-numero${String(n.nNfse || '').length > 9 ? ' comprido' : ''}`), n.situacao === 'emitida' ? par('Emitida em', dataHora(n.emitidaEm)) : null] : null);
  const chave = temNumero ? h('div', { class: 'apoio-chave' }, h('dl', { class: 'dados' }, par('Chave de acesso', chaveFormatada(n.chaveAcesso), 'chave')),
    n.situacao === 'emitida' ? h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: async () => { await navigator.clipboard?.writeText(n.chaveAcesso); aviso('Chave copiada.'); } }, icone(ICONES.copiar), 'Copiar chave') : null) : null;
  const dps = n.dps ? h('dl', { class: 'dados' }, par('DPS (identificação do envio)', `Série ${n.dps.serie} · nº ${n.dps.numero}`)) : null;
  const links = [...arquivosDoApp(n), n.situacao === 'emitida' && n.documentos?.consultaPublica ? h('a', { class: 'btn btn-texto', href: n.documentos.consultaPublica, target: '_blank', rel: 'noopener' }, icone(ICONES.abrir), 'Conferir na Consulta Pública') : null].filter(Boolean);
  const nomes = { envio: 'Envio', reenvio: 'Reenvio da mesma DPS', consulta_dps: 'Consulta da DPS', consulta_nfse: 'Consulta da NFS-e' };
  const registro = n.historicoEnvio?.length ? h('details', { class: 'folha-parte apoio-registro' }, h('summary', {}, 'Registro de comunicação com a Receita'),
    h('ul', { class: 'lista-simples' }, n.historicoEnvio.map((c) => h('li', { class: 'suave' },
      `${dataHora(c.criado_em)} · ${nomes[c.operacao] || c.operacao}: ${c.resultado}${c.codigos ? ` (${c.codigos})` : ''}`)))) : null;
  const corpo = temNumero || dps || links.length ? h('div', { class: 'folha-corpo' }, temNumero ? dados : null, chave, dps, links.length ? h('div', { class: 'apoio-arquivos' }, links) : null) : null;
  const corrigir = detalhe && n.situacao === 'emitida' ? blocoCorrigir(n) : null;
  if (!corpo && !corrigir && !registro) return null;
  return h('section', { class: 'folha apoio-da-nota', 'aria-label': 'Número, arquivos e registro da nota' }, corpo, corrigir, registro);
}

// Motivo, o que fazer e o caminho de correção, antes da folha.
function folhaDoMotivo(n) {
  const ctxErro = { notaId: n.id, clienteId: n.rascunho?.clienteId, porProcuracao: !!estado.conta?.empresaPorProcuracao };
  return h('div', { class: `folha motivo motivo-${n.situacao}` },
    n.erros?.length ? h('ul', { class: 'lista-simples' }, n.erros.map((e) => {
      const d = destinoDoErro(e, ctxErro);
      return h('li', {}, desenhoSituacao(n.situacao === 'rejeitada' ? 'rejeitada' : 'rascunho'),
        h('div', {}, h('strong', {}, e.mensagem), e.proximoPasso ? h('p', {}, h('b', {}, 'O que fazer: '), e.proximoPasso) : null,
          // Direto ao campo que corrige: o endereço do cliente, o certificado, a alíquota…
          d ? h('a', { class: 'erro-corrigir', href: d.href }, `${d.rotulo} ›`) : null,
          e.codigo && e.codigo !== 'NAO_ENVIADA' ? h('p', { class: 'suave' }, `Código oficial ${e.codigo}${e.oficial && e.oficial !== e.mensagem ? `: ${e.oficial}` : ''}`) : null));
    })) : null,
    h('a', { class: 'btn btn-primario', href: `#/nota/${n.id}` }, n.situacao === 'rejeitada' ? 'Corrigir e enviar de novo' : 'Abrir rascunho'));
}

function botaoVerificar(n) {
  let consultando = false;
  const texto = h('span', {}, 'Verificar situação agora');
  return h('button', {
    class: 'btn btn-primario btn-grande', type: 'button', dataset: { foco: 'verificar' },
    onclick: async (ev) => {
      if (consultando) return;
      consultando = true;
      const b = ev.currentTarget;
      limparAvisoErro();
      b.setAttribute('aria-busy', 'true');
      texto.textContent = 'Consultando a Receita…';
      try {
        const r = await api('POST', `/api/notas/${n.id}/verificar`, {});
        if (r.nota.situacao === 'pendente') aviso('Ainda sem confirmação. Tentaremos de novo automaticamente.');
        // A tela inteira muda com a situação (título, carimbo, ações).
        estado.ultimoResultado = r.nota;
        if (b.isConnected) recarregar();
      } catch (e) {
        avisoErro(e instanceof ErroApi ? e.message : 'Não foi possível consultar agora.');
        consultando = false;
        b.removeAttribute('aria-busy');
        texto.textContent = 'Verificar situação agora';
      }
    },
  }, icone(ICONES.atualizar), texto);
}

// No celular a frase e as ações da Emitida descem para baixo da cena (no computador ficam na parede, acima da folha).
function frasesEAcoes(frase, acoes) {
  const topo = h('div', { class: 'nota-topo' }, CELULAR.matches ? [frase, acoes] : null); // no alto da coluna da folha
  const mudar = () => {
    if (!topo.isConnected) { CELULAR.removeEventListener('change', mudar); return; }
    for (const [id, no] of [['abertura-frase', frase], ['abertura-acoes', acoes]]) {
      const alvo = document.getElementById(id);
      if (CELULAR.matches) topo.append(no); else alvo.append(no);
      alvo.hidden = !alvo.childNodes.length;
    }
  };
  CELULAR.addEventListener('change', mudar);
  return { topo, abertura: CELULAR.matches ? {} : { frase, acoes: [acoes] } };
}

function montar(n, { detalhe = false, perfil = null, chegando = null } = {}) {
  const demo = emDemonstracao();
  const naoConferida = n.situacao === 'emitida' && n.canal === 'emissor_nacional' && n.importadaConferida === false;
  const titulos = {
    emitida: n.canal === 'emissor_nacional' ? 'Emitida no Emissor Nacional' : n.canal === 'sincronizada' ? 'Emitida fora do app' : demo ? 'Emitida (simulação)' : 'Emitida',
    cancelada: n.cancelamento?.tipo === 'substituicao' ? 'Substituída' : 'Cancelada',
    rejeitada: 'Rejeitada',
    pendente: 'Não emita de novo.',
    enviando: 'Não emita de novo.',
    rascunho: n.erros?.some((e) => e.codigo === 'NAO_ENVIADA') ? 'Não enviada' : 'Rascunho',
  };
  const orientacao = {
    // XML trazido pela pessoa ou vindo da Receita na sincronização: o app não emitiu esta nota.
    emitida: n.canal === 'emissor_nacional' || n.canal === 'sincronizada' ? n.aviso
      : demo ? 'Demonstração: a Receita é simulada. Nada foi enviado de verdade, e esta nota não vale como nota fiscal.'
        : 'A Receita confirmou a sua NFS-e. Envie ao cliente por WhatsApp ou e-mail.',
    cancelada: `${n.cancelamento ? n.aviso : 'Esta NFS-e foi cancelada na Receita. Ela não vale como nota fiscal e não entra nos totais.'} O XML e o DANFSe ficam guardados, com a marca "${n.cancelamento?.tipo === 'substituicao' ? 'SUBSTITUÍDA' : 'CANCELADA'}".`,
    rejeitada: 'A Receita recusou. Nenhuma nota fiscal foi emitida. Veja o motivo, corrija e envie de novo.',
    pendente: 'A Receita não confirmou a tempo. A nota pode ter sido emitida ou não. Vamos consultar a Receita antes de qualquer reenvio.',
    enviando: 'Aguardando a resposta da Receita. Não emita de novo.',
    rascunho: n.erros?.some((e) => e.codigo === 'NAO_ENVIADA') ? 'Nada foi enviado à Receita. Esta nota ainda não foi emitida.' : 'Esta nota ainda não foi emitida.',
  };
  const pendente = n.situacao === 'pendente' || n.situacao === 'enviando';
  const parada = n.situacao === 'rejeitada' || n.situacao === 'rascunho';
  const frase = h('div', { class: 'nota-frase', role: detalhe ? null : 'alert' },
    // Antes das ações: quem vai mandar ao cliente precisa saber antes.
    n.situacao === 'emitida' && n.homologacao ? h('p', { class: 'nota-aviso-teste' }, 'Ambiente de testes: esta nota não tem validade jurídica, e o DANFSe traz esse aviso.') : null,
    h('p', {}, orientacao[n.situacao]));
  const el = folhaDoResultado(n, perfil, naoConferida);
  // O perfil demorou: a nota já aparece, e o emitente entra quando ele chegar.
  if (!perfil) chegando?.then((p) => {
    const campo = p && folhaDoResultado(n, p, naoConferida).querySelector('[data-campo="emitente"]');
    if (campo) el.querySelector('.nota-campos').prepend(campo);
  });

  const antes = []; // o que vem antes da folha
  const depois = []; // e depois dela
  if (n.alertas?.length) antes.push(h('div', { class: 'cartao cartao-alerta' }, h('strong', {}, 'Avisos da Receita:'), h('ul', {}, n.alertas.map((a) => h('li', {}, `${a.mensagem} (${a.codigo})`)))));
  if (n.situacao === 'emitida') {
    depois.push(
      n.emails?.length ? h('p', { class: 'suave em-ja-enviado' }, icone(ICONES.email),
        `Enviada por e-mail em ${dataHora(n.emails[0].enviadoEm)} para ${n.emails[0].para.join(', ')}${n.emails.length > 1 ? ` (e mais ${n.emails.length - 1} envio${n.emails.length > 2 ? 's' : ''})` : ''}.`) : null,
      h('p', { class: 'suave' }, compartilhaArquivo()
        ? '"WhatsApp" envia o DANFSe (PDF) com uma mensagem curta: escolha a conversa do cliente. "E-mail" manda o PDF e o XML.'
        : 'Neste aparelho, o WhatsApp leva uma mensagem curta com o link para conferir a nota; o PDF não vai junto (use "Ver DANFSe" para anexar). "E-mail" manda o PDF e o XML.'));
  }
  if (n.situacao === 'cancelada') {
    const c = n.cancelamento;
    if (c?.tipo === 'substituicao' && c.substituta) {
      antes.push(h('p', { class: 'cartao' }, 'Substituída pela ', h('a', { href: `#/notas/${c.substituta.id}` }, `NFS-e nº ${c.substituta.nNfse || ''}`), ` em ${dataHora(c.em)}${c.motivo ? ` (${c.motivo})` : ''}.`));
    } else if (c?.tipo === 'cancelamento') {
      antes.push(h('p', { class: 'cartao' }, `Cancelada pelo app em ${dataHora(c.em)}. Motivo: ${c.motivo}${c.descricao ? ` — ${c.descricao}` : ''}.`));
    }
  }
  // Na rejeitada o motivo e a correção vêm antes da folha.
  if (parada) antes.push(folhaDoMotivo(n));

  const apoio = [
    folhaDeApoio(n, detalhe),
    // Na emitida e na cancelada o botão já está no alto, junto do PDF e do XML.
    detalhe && parada ? botaoClonar(n) : null,
    detalhe ? null : h('a', { class: 'btn btn-texto', href: '#/' }, 'Voltar ao início'),
  ].filter(Boolean);

  let abertura;
  let topo = null;
  if (n.situacao === 'emitida') {
    const partes = frasesEAcoes(frase, acoesDaEmitida(n, detalhe));
    topo = partes.topo;
    // A cena com a marca só com a confirmação da Receita, fora de demonstração e de testes.
    abertura = { tipo: 'momento', cena: !demo && !n.homologacao && !naoConferida ? 'marca' : 'limpa', ...partes.abertura, classe: 'abertura-nota abertura-emitida' };
  } else if (pendente) {
    abertura = { tipo: 'momento', peca: 'ampulheta', frase, classe: 'abertura-nota abertura-pendente',
      acoes: [botaoVerificar(n), h('p', { class: 'nota-verifica' }, 'O Nota Sem Stress também verifica sozinho a cada poucos minutos.')] };
  } else if (n.situacao === 'rejeitada') {
    abertura = { tipo: 'momento', frase, classe: 'abertura-nota abertura-rejeitada' };
  } else {
    abertura = { tipo: 'trabalho', frase, classe: 'abertura-nota',
      acoes: n.situacao === 'cancelada' ? [linkDanfse(n), linkXml(n), detalhe ? botaoClonar(n) : null].filter(Boolean) : [] };
  }
  abertura.titulo = titulos[n.situacao];

  const node = h('div', { class: `resultado r-${pendente ? 'pendente' : n.situacao}` },
    h('div', { class: 'colunas colunas-resultado' },
      anexar(h('div', { class: 'coluna' }), [topo], antes, el, depois),
      h('div', { class: 'coluna coluna-apoio' }, apoio)));
  return { node, abertura };
}

const perfilDaEmpresa = () => comCache('perfil', () => api('GET', '/api/perfil?leve=1')).then((x) => x.perfil).catch(() => estado.inicio?.perfil || null);
// O perfil só completa o emitente na folha: a confirmação da emissão (e o "Não emita de novo") não espera por ele.
const semEsperar = (chegando) => Promise.race([chegando, new Promise((ok) => { setTimeout(ok, 800, null); })]);

export async function tela({ id }) {
  let n = estado.ultimoResultado?.id === id ? estado.ultimoResultado : null;
  if (!n) {
    try { n = (await api('GET', `/api/notas/${id}`)).nota; } catch (e) {
      if (e instanceof ErroApi && e.status === 0) {
        return { titulo: 'Resultado', node: h('div', { class: 'cartao cartao-alerta r-pendente', role: 'alert' }, h('h2', {}, 'Sem confirmação'), h('p', {}, 'A conexão caiu durante o envio. Não emita de novo. Quando a internet voltar, abra "Notas" para ver a situação.')) };
      }
      throw e;
    }
  }
  estado.ultimoResultado = null;
  const chegando = perfilDaEmpresa();
  return { titulo: 'Resultado', aba: 'notas', ...montar(n, { perfil: await semEsperar(chegando), chegando }) };
}

export async function detalhe({ id }) {
  const chegando = perfilDaEmpresa();
  const { nota } = await api('GET', `/api/notas/${id}`);
  const perfil = await semEsperar(chegando);
  if (['rascunho'].includes(nota.situacao) && !nota.erros?.length) { ir(`/nota/${id}`, { substituir: true }); return null; }
  return { titulo: nota.nNfse ? `NFS-e nº ${nota.nNfse}` : nota.situacao === 'rejeitada' ? 'Nota rejeitada' : nota.situacao === 'pendente' ? 'Nota pendente' : 'Nota', aba: 'notas', voltar: true, ...montar(nota, { detalhe: true, perfil, chegando }) };
}
