import { h, moeda, data, dataHora, chaveFormatada, aviso, icone, ICONES, situacaoSelo, codigoServico, campo, avisoErro, limparAvisoErro } from '../ui.js';
import { api, ErroApi, cabecalhosIdentidade, comEmpresa } from '../api.js';
import { ir, estado } from '../app.js';
import { destinoDoErro } from '../corrigir.js';

// Abre o PDF numa nova aba; se o servidor recusar (ex.: XML ainda não obtido),
// fecha a aba e mostra a mensagem aqui, em vez de uma página de erro.
async function abrirDanfse(e, n) {
  e.preventDefault();
  const aba = window.open('', '_blank');
  try {
    const r = await fetch(`/api/notas/${n.id}/danfse`, { credentials: 'same-origin', headers: cabecalhosIdentidade() });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.erro || 'Não foi possível gerar o DANFSe agora. Tente de novo em instantes.');
    const url = URL.createObjectURL(await r.blob());
    if (aba) aba.location.href = url; else location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    aba?.close();
    aviso(err.message);
  }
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
  const porLink = () => window.open(`https://wa.me/${celular || ''}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
  return h('button', {
    class: 'btn btn-primario btn-grande', type: 'button',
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
      erroCanc.replaceChildren(h('strong', {}, err.message), err.dados?.erros?.length ? h('ul', {}, err.dados.erros.map((x) => h('li', {}, x.mensagem, x.codigo ? ` (${x.codigo})` : '', x.proximoPasso ? h('span', { class: 'suave', style: 'display:block' }, `O que fazer: ${x.proximoPasso}`) : null))) : null);
      erroCanc.hidden = false;
    } finally { btnCanc.disabled = false; btnCanc.textContent = 'Cancelar esta NFS-e'; }
  } }, cMotivo, cDesc, h('label', { class: 'caixa', for: `cancelar-${n.id}` }, certeza, h('span', {}, 'Entendo que o cancelamento é definitivo: a NFS-e deixa de valer na Receita.')), erroCanc, btnCanc);

  return h('section', { class: 'corrigir-nota' },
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
  const links = [n.documentos?.dps ? link('dps.xml', 'Baixar DPS enviada') : null, n.documentos?.eventoCancelamento ? link('cancelamento.xml', 'Baixar XML do cancelamento') : null].filter(Boolean);
  return links.length ? h('div', { class: 'acoes-par' }, links) : null;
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

// Depois de emitir, a próxima ação vem primeiro: enviar ao cliente; PDF e XML ao lado; dados depois.
function blocoEmitida(n, detalhe) {
  return [
    // Enviar ao cliente em um toque: WhatsApp (mensagem curta e o PDF) ou e-mail (PDF e XML, texto editável).
    h('div', { class: 'acoes-par acoes-envio' }, botaoWhatsapp(n),
      h('a', { class: 'btn btn-grande', href: `#/notas/${n.id}/email` }, icone(ICONES.email), 'E-mail')),
    n.emails?.length ? h('p', { class: 'suave em-ja-enviado' }, icone(ICONES.email),
      `Enviada por e-mail em ${dataHora(n.emails[0].enviadoEm)} para ${n.emails[0].para.join(', ')}${n.emails.length > 1 ? ` (e mais ${n.emails.length - 1} envio${n.emails.length > 2 ? 's' : ''})` : ''}.`) : null,
    h('div', { class: 'acoes-par' },
      n.documentos?.danfse ? h('a', { class: 'btn', href: comEmpresa(`/api/notas/${n.id}/danfse`), target: '_blank', rel: 'noopener', onclick: (e) => abrirDanfse(e, n) }, icone(ICONES.documento), 'Ver DANFSe') : null,
      n.documentos?.xml !== undefined ? h('a', { class: 'btn', href: comEmpresa(`/api/notas/${n.id}/xml`), download: `NFSe-${n.chaveAcesso}.xml` }, icone(ICONES.baixar), 'Baixar XML') : null),
    // Repetir a nota do mês é rotina: fica à vista, sem rolar até o fim do detalhe.
    detalhe ? botaoClonar(n) : null,
    h('p', { class: 'suave' }, compartilhaArquivo()
      ? '"WhatsApp" envia o DANFSe (PDF) com uma mensagem curta: escolha a conversa do cliente. "E-mail" manda o PDF e o XML.'
      : 'Neste aparelho, o WhatsApp leva uma mensagem curta com o link para conferir a nota; o PDF não vai junto (use "Ver DANFSe" para anexar). "E-mail" manda o PDF e o XML.'),
    n.homologacao ? h('p', { class: 'cartao cartao-alerta' }, 'Ambiente de testes: esta nota não tem validade jurídica, e o DANFSe traz esse aviso.') : null,
    h('dl', { class: 'dados cartao' },
      h('div', {}, h('dt', {}, 'Número da NFS-e'), h('dd', {}, n.nNfse || '—')),
      h('div', {}, h('dt', {}, 'Emitida em'), h('dd', {}, dataHora(n.emitidaEm))),
      detalhe ? null : h('div', {}, h('dt', {}, 'Cliente'), h('dd', {}, n.clienteNome || '—')),
      detalhe ? null : h('div', {}, h('dt', {}, 'Valor'), h('dd', {}, moeda(n.valor))),
      h('div', {}, h('dt', {}, 'Chave de acesso'), h('dd', { class: 'chave' }, chaveFormatada(n.chaveAcesso)),
        h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', onclick: async () => { await navigator.clipboard?.writeText(n.chaveAcesso); aviso('Chave copiada.'); } }, icone(ICONES.copiar), 'Copiar chave'))),
    arquivosDoApp(n),
    n.documentos?.consultaPublica ? h('a', { class: 'btn btn-texto', href: n.documentos.consultaPublica, target: '_blank', rel: 'noopener' }, icone(ICONES.abrir), 'Conferir na Consulta Pública') : null,
    n.substitui ? h('p', { class: 'cartao' }, 'Esta nota substitui a ', n.substitui.notaId ? h('a', { href: `#/notas/${n.substitui.notaId}` }, `NFS-e nº ${n.substitui.nNfse || ''}`) : `NFS-e nº ${n.substitui.nNfse || ''}`, ` (${n.substitui.motivo || 'substituição'}).`) : null,
    detalhe ? blocoCorrigir(n) : null,
  ];
}

function montar(n, { detalhe = false } = {}) {
  const icones = { emitida: '✓', rejeitada: '✕', pendente: '…', enviando: '…', rascunho: '!', cancelada: '✕' };
  const titulos = {
    emitida: n.canal === 'emissor_nacional' ? 'Emitida no Emissor Nacional' : n.canal === 'sincronizada' ? 'Emitida fora do app' : estado.demo ? 'Emitida (simulação)' : 'Emitida',
    cancelada: n.cancelamento?.tipo === 'substituicao' ? 'Substituída' : 'Cancelada',
    rejeitada: 'Rejeitada',
    pendente: 'Pendente de confirmação',
    enviando: 'Pendente de confirmação',
    rascunho: n.erros?.some((e) => e.codigo === 'NAO_ENVIADA') ? 'Não enviada' : 'Rascunho',
  };
  const orientacao = {
    // XML trazido pela pessoa: o app não falou com a Receita sobre esta nota.
    // XML trazido pela pessoa ou vindo da Receita na sincronização: o app não emitiu esta nota.
    emitida: n.canal === 'emissor_nacional' || n.canal === 'sincronizada' ? n.aviso : 'A Receita confirmou a sua NFS-e. Envie ao cliente por WhatsApp ou e-mail.',
    cancelada: `${n.cancelamento ? n.aviso : 'Esta NFS-e foi cancelada na Receita. Ela não vale como nota fiscal e não entra nos totais.'} O XML e o DANFSe ficam guardados, com a marca "${n.cancelamento?.tipo === 'substituicao' ? 'SUBSTITUÍDA' : 'CANCELADA'}".`,
    rejeitada: 'A Receita recusou. Nenhuma nota fiscal foi emitida. Veja o motivo, corrija e envie de novo.',
    pendente: 'A Receita não confirmou a tempo. A nota pode ter sido emitida ou não. NÃO emita de novo: vamos consultar a Receita antes de qualquer reenvio.',
    enviando: 'Aguardando a resposta da Receita. Não emita de novo.',
    rascunho: n.erros?.some((e) => e.codigo === 'NAO_ENVIADA') ? 'Nada foi enviado à Receita. Esta nota ainda não foi emitida.' : 'Esta nota ainda não foi emitida.',
  };
  const acoes = [];
  if (n.situacao === 'emitida') acoes.push(...blocoEmitida(n, detalhe));
  // Cancelada: os documentos continuam à mão para conferência, sem o atalho de enviar ao cliente.
  if (n.situacao === 'cancelada') {
    const c = n.cancelamento;
    if (c?.tipo === 'substituicao' && c.substituta) {
      acoes.push(h('p', { class: 'cartao' }, 'Substituída pela ', h('a', { href: `#/notas/${c.substituta.id}` }, `NFS-e nº ${c.substituta.nNfse || ''}`), ` em ${dataHora(c.em)}${c.motivo ? ` (${c.motivo})` : ''}.`));
    } else if (c?.tipo === 'cancelamento') {
      acoes.push(h('p', { class: 'cartao' }, `Cancelada pelo app em ${dataHora(c.em)}. Motivo: ${c.motivo}${c.descricao ? ` — ${c.descricao}` : ''}.`));
    }
    acoes.push(h('div', { class: 'acoes-par' },
      h('a', { class: 'btn', href: comEmpresa(`/api/notas/${n.id}/danfse`), target: '_blank', rel: 'noopener', onclick: (e) => abrirDanfse(e, n) }, icone(ICONES.documento), 'Ver DANFSe'),
      h('a', { class: 'btn', href: comEmpresa(`/api/notas/${n.id}/xml`), download: `NFSe-${n.chaveAcesso}.xml` }, icone(ICONES.baixar), 'Baixar XML')),
    arquivosDoApp(n),
    h('dl', { class: 'dados cartao' },
      h('div', {}, h('dt', {}, 'Número da NFS-e'), h('dd', {}, n.nNfse || '—')),
      h('div', {}, h('dt', {}, 'Chave de acesso'), h('dd', { class: 'chave' }, chaveFormatada(n.chaveAcesso)))));
  }
  if (n.situacao === 'rejeitada' || n.situacao === 'rascunho') {
    if (n.erros?.length) {
      const ctxErro = { notaId: n.id, clienteId: n.rascunho?.clienteId, porProcuracao: !!estado.conta?.empresaPorProcuracao };
      acoes.push(h('div', { class: 'cartao cartao-erro' }, h('ul', { class: 'lista-simples' }, n.erros.map((e) => {
        const d = destinoDoErro(e, ctxErro);
        return h('li', { style: 'margin:8px 0' },
          h('strong', {}, e.mensagem), e.proximoPasso ? h('p', { style: 'margin:4px 0' }, 'O que fazer: ', e.proximoPasso) : null,
          // Direto ao campo que corrige: o endereço do cliente, o certificado, a alíquota…
          d ? h('a', { class: 'erro-corrigir', href: d.href }, `${d.rotulo} ›`) : null,
          e.codigo && e.codigo !== 'NAO_ENVIADA' ? h('p', { class: 'suave', style: 'margin:0' }, `Código oficial ${e.codigo}${e.oficial && e.oficial !== e.mensagem ? `: ${e.oficial}` : ''}`) : null);
      }))));
    }
    acoes.push(h('a', { class: 'btn btn-primario', href: `#/nota/${n.id}` }, n.situacao === 'rejeitada' ? 'Corrigir e enviar de novo' : 'Abrir rascunho'));
  }
  if (n.situacao === 'pendente' || n.situacao === 'enviando') {
    const b = h('button', {
      class: 'btn btn-primario', type: 'button',
      onclick: async () => {
        b.disabled = true;
        limparAvisoErro();
        b.textContent = 'Consultando a Receita…';
        try {
          const r = await api('POST', `/api/notas/${n.id}/verificar`, {});
          if (r.nota.situacao === 'pendente') aviso('Ainda sem confirmação. Tentaremos de novo automaticamente.');
          // Troca o bloco inteiro: o novo botão precisa apontar para o bloco que está na tela.
          raiz.replaceWith(montar(r.nota, { detalhe }));
        } catch (e) {
          avisoErro(e instanceof ErroApi ? e.message : 'Não foi possível consultar agora.');
          b.disabled = false; b.textContent = 'Verificar situação agora';
        }
      },
    }, icone(ICONES.atualizar), 'Verificar situação agora');
    acoes.push(b, h('p', { class: 'suave' }, 'O Nota Sem Stress também verifica sozinho a cada poucos minutos.'));
  }
  if (n.alertas?.length) acoes.push(h('div', { class: 'cartao cartao-alerta' }, h('strong', {}, 'Avisos da Receita:'), h('ul', {}, n.alertas.map((a) => h('li', {}, `${a.mensagem} (${a.codigo})`)))));

  const extras = [];
  if (detalhe) {
    extras.push(h('h3', {}, 'Detalhes'), h('dl', { class: 'dados cartao' },
      h('div', {}, h('dt', {}, 'Situação'), h('dd', {}, situacaoSelo(n))),
      h('div', {}, h('dt', {}, 'Cliente'), h('dd', {}, n.tomadorExibicao ? `${n.tomadorExibicao.nome} (${n.tomadorExibicao.tipo} ${n.tomadorExibicao.documentoExibicao})` : '—')),
      h('div', {}, h('dt', {}, 'Serviço'), h('dd', {}, n.servicoNacional ? `${codigoServico(n.servicoNacional.codigo)} — ${n.servicoNacional.descricao}` : '—')),
      h('div', {}, h('dt', {}, 'Descrição'), h('dd', { style: 'white-space:pre-wrap;font-weight:400' }, n.descricao || '—')),
      h('div', {}, h('dt', {}, 'Competência'), h('dd', {}, data(n.competencia))),
      h('div', {}, h('dt', {}, 'Valor'), h('dd', {}, moeda(n.valor))),
      n.dps ? h('div', {}, h('dt', {}, 'DPS (identificação do envio)'), h('dd', { class: 'chave' }, `Série ${n.dps.serie} · nº ${n.dps.numero}`)) : null));
    if (n.historicoEnvio?.length) {
      const nomes = { envio: 'Envio', reenvio: 'Reenvio da mesma DPS', consulta_dps: 'Consulta da DPS', consulta_nfse: 'Consulta da NFS-e' };
      extras.push(h('details', {}, h('summary', {}, 'Registro de comunicação com a Receita'),
        h('ul', { class: 'lista-simples' }, n.historicoEnvio.map((c) => h('li', { class: 'suave', style: 'margin:6px 0' },
          `${dataHora(c.criado_em)} · ${nomes[c.operacao] || c.operacao}: ${c.resultado}${c.codigos ? ` (${c.codigos})` : ''}`)))));
    }
    // Na emitida o botão já está no alto, junto do PDF e do XML.
    if (!['emitida', 'pendente', 'enviando'].includes(n.situacao)) extras.push(botaoClonar(n));
  }

  const raiz = h('div', { class: `form-estreito r-${n.situacao === 'enviando' ? 'pendente' : n.situacao}` },
    h('div', { class: 'resultado', role: detalhe ? undefined : 'alert' },
      h('div', { class: 'resultado-icone', 'aria-hidden': 'true' }, icones[n.situacao]),
      h('h2', {}, titulos[n.situacao]),
      h('p', {}, orientacao[n.situacao])),
    ...acoes, ...extras,
    detalhe ? null : h('a', { class: 'btn btn-texto', href: '#/' }, 'Voltar ao início'));
  return raiz;
}

export async function tela({ id }) {
  let n = estado.ultimoResultado?.id === id ? estado.ultimoResultado : null;
  if (!n) {
    try { n = (await api('GET', `/api/notas/${id}`)).nota; } catch (e) {
      if (e instanceof ErroApi && e.status === 0) {
        return { titulo: 'Resultado', node: h('div', { class: 'cartao cartao-alerta', role: 'alert' }, h('h2', {}, 'Sem confirmação'), h('p', {}, 'A conexão caiu durante o envio. Não emita de novo. Quando a internet voltar, abra "Notas" para ver a situação.')) };
      }
      throw e;
    }
  }
  estado.ultimoResultado = null;
  return { titulo: 'Resultado', aba: 'notas', node: montar(n) };
}

export async function detalhe({ id }) {
  const { nota } = await api('GET', `/api/notas/${id}`);
  if (['rascunho'].includes(nota.situacao) && !nota.erros?.length) { ir(`/nota/${id}`, { substituir: true }); return null; }
  return { titulo: nota.nNfse ? `NFS-e nº ${nota.nNfse}` : nota.situacao === 'rejeitada' ? 'Nota rejeitada' : nota.situacao === 'pendente' ? 'Nota pendente' : 'Nota', aba: 'notas', voltar: true, node: montar(nota, { detalhe: true }) };
}
