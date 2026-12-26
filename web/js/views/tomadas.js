// Notas tomadas: NFS-e que fornecedores emitiram para a empresa ativa,
// baixadas do Ambiente de Dados Nacional com o certificado da empresa.
import { h, campo, moeda, data, dataHora, chaveFormatada, aviso, icone, ICONES, plural, codigoServico, vazio, baixarCsv, valorCsv, recarregarTela, semAcento, avisoErro, limparAvisoErro, dataDeInstante, folha, tabela, alerta } from '../ui.js';
import { api, ErroApi, cabecalhosIdentidade } from '../api.js';
import { comCache } from '../store.js';
import { ir, estado } from '../app.js';
import { resumoDaBusca, pastaDaNota, maisAcoes, buscaRecolhivel, filtrosDaLista, ordemMantida } from './historico.js';
import { periodoDaRota, paramsDaRota, paramsDaApi, temPeriodo, rotuloPeriodo, periodoNoArquivo, filtroPeriodo } from '../periodo.js';
import { baixarEmLote } from '../lote.js';
import { trocaRecebidas } from './nfe-recebidas.js';

const mesAtual = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
const selo = (t) => (t.situacao === 'cancelada' ? h('span', { class: 'situacao s-cancelada' }, 'Cancelada') : h('span', { class: 'quieto' }, 'Válida'));

async function baixar(t, tipo, { abrir = false } = {}) {
  const r = await fetch(`/api/tomadas/${t.id}/${tipo}`, { credentials: 'same-origin', headers: cabecalhosIdentidade() });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.erro || 'Não foi possível obter o arquivo agora.');
  const nome = tipo === 'xml' ? `NFSe-${t.chaveAcesso}.xml` : `DANFSe-${t.chaveAcesso}.pdf`;
  const arquivo = new File([await r.blob()], nome, { type: tipo === 'xml' ? 'application/xml' : 'application/pdf' });
  if (abrir) return arquivo;
  const url = URL.createObjectURL(arquivo);
  const a = h('a', { href: url, download: nome });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return arquivo;
}

const CSV_TOMADAS = ['Competência', 'Número da NFS-e', 'Fornecedor', 'CNPJ/CPF', 'Situação', 'ISS retido', 'Valor (R$)', 'Valor líquido (R$)', 'Chave de acesso'];
const linhasCsv = (lista) => lista.map((t) => [data(t.competencia), t.nNfse || '', t.emitente?.nome || '', t.emitente?.documentoFormatado || '', t.situacao === 'cancelada' ? 'Cancelada' : 'Válida',
  t.issRetido ? 'Sim' : 'Não', valorCsv(t.valor), valorCsv(t.valorLiquido), t.chaveAcesso || '']);

const COLUNAS = [
  { id: 'cliente', rotulo: 'Fornecedor', ordenar: true }, { id: 'doc', rotulo: 'CNPJ/CPF', ordenar: true }, { id: 'num', rotulo: 'Número', ordenar: true },
  { id: 'data', rotulo: 'Competência', ordenar: true }, { id: 'sit', rotulo: 'Situação', ordenar: true }, { id: 'valor', rotulo: 'Valor', ordenar: true },
];

function linhaDaTabela(t) {
  // O líquido só aparece quando difere do valor do serviço (há retenção).
  const liquido = t.valorLiquido !== null && t.valorLiquido !== undefined && Number(t.valorLiquido) !== Number(t.valor) ? h('span', { class: 'sob' }, `líquido ${moeda(t.valorLiquido)}`) : null;
  return {
    href: `#/tomadas/${t.id}`,
    classe: t.situacao === 'cancelada' ? 'linha-cancelada' : '',
    celulas: {
      cliente: t.emitente?.nome || 'Fornecedor',
      doc: t.emitente?.documentoFormatado || null,
      num: { conteudo: t.nNfse ? `NFS-e nº ${t.nNfse}` : null, ordem: t.nNfse || '' },
      data: { conteudo: data(t.competencia), ordem: String(t.competencia || '') },
      sit: h('span', { class: 'marcas' }, selo(t), t.issRetido ? h('span', { class: 'marcador marcador-retido' }, 'ISS retido') : null, t.homologacao ? h('span', { class: 'marcador' }, 'Testes') : null),
      valor: { conteudo: [h('span', { class: 'num-valor' }, moeda(t.valor)), liquido], ordem: Number(t.valor || 0) },
    },
  };
}

export async function lista(_, query) {
  // Competência: um mês, um atalho (últimos 3 meses, este ano...) ou datas de/até.
  const periodo = periodoDaRota(query);
  const comPeriodo = temPeriodo(periodo);
  const qs = new URLSearchParams(paramsDaApi(periodo)).toString();
  const dados = await comCache(`tomadas:${qs}`, () => api('GET', `/api/tomadas${qs ? `?${qs}` : ''}`));
  const corpo = h('div', {});
  const contador = h('span', { role: 'status' });
  const comOrdem = ordemMantida();
  let termo = '';
  let recorte = '';

  let visiveisAgora = [];
  // Lista cortada: o nome do arquivo também diz que não é o período inteiro.
  const sufixoCorte = dados.limitado ? '_mais-recentes' : '';
  // A lista mostrada, em planilha, para o contador conferir retenções e serviços tomados.
  const exportar = h('button', { class: 'btn', type: 'button', title: 'Baixa a lista mostrada em planilha (CSV)', onclick: () => {
    baixarCsv(`notas-tomadas-${periodoNoArquivo(periodo)}${sufixoCorte}.csv`, CSV_TOMADAS, linhasCsv(visiveisAgora));
    aviso(`${plural(visiveisAgora.length, 'nota exportada', 'notas exportadas')}.${dados.limitado ? ' A planilha traz só as mais recentes: escolha um período menor para exportar tudo.' : ''}`, dados.limitado ? 8000 : 4000);
  } }, icone(ICONES.baixar), 'Exportar CSV');
  // XML e PDF (DANFSe) de todas as notas mostradas, num ZIP.
  const lote = baixarEmLote({
    notas: () => visiveisAgora.filter((t) => t.chaveAcesso),
    url: (t, tipo) => `/api/tomadas/${encodeURIComponent(t.id)}/${tipo === 'xml' ? 'xml' : 'danfse?baixar=1'}`,
    nomePadrao: (t, tipo) => (tipo === 'xml' ? `NFSe-${t.chaveAcesso}.xml` : `DANFSe-${t.chaveAcesso}.pdf`),
    rotulo: (t) => `NFS-e nº ${t.nNfse || '?'} — ${t.emitente?.nome || 'fornecedor'} — chave ${t.chaveAcesso}`,
    nomeZip: () => `notas-tomadas_${String(estado.conta?.empresaDocumentoFormatado || '').replace(/\D/g, '') || 'empresa'}_${periodoNoArquivo(periodo)}${sufixoCorte}.zip`,
    planilha: () => ({ cabecalho: CSV_TOMADAS, linhas: linhasCsv(visiveisAgora.filter((t) => t.chaveAcesso)) }),
    pasta: pastaDaNota,
    observacao: `Canceladas e notas de teste vão em pastas separadas.${dados.limitado ? ' A lista traz só as 2.000 mais recentes: escolha um período menor para baixar tudo.' : ''}`,
  });

  const temNotas = dados.tomadas.length > 0;
  const botaoBuscar = (classe) => {
    const b = h('button', { class: classe, type: 'button' }, icone(ICONES.atualizar), 'Buscar notas na Receita');
    b.addEventListener('click', async () => {
      b.disabled = true;
      limparAvisoErro();
      b.replaceChildren('Consultando a Receita…');
      try {
        const r = await api('POST', '/api/tomadas/sincronizar', {});
        // A mesma busca traz as notas tomadas e as que a empresa emitiu fora do app.
        aviso(resumoDaBusca(r), 6000);
        recarregarTela(corpo);
      } catch (e) {
        avisoErro(e instanceof ErroApi && e.status === 0 ? 'Sem internet: a busca de notas tomadas precisa de conexão.' : e.message);
      } finally { b.disabled = false; b.replaceChildren(icone(ICONES.atualizar), 'Buscar notas na Receita'); }
    });
    return b;
  };

  function mostrar() {
    const s = semAcento(termo).trim();
    const dig = s.replace(/[^0-9a-z]/g, '');
    const visiveis = dados.tomadas.filter((t) => (!recorte || t.issRetido) && (!s || semAcento(t.emitente?.nome).includes(s)
      // O número da nota vale com qualquer tamanho (igual, não "contém"); documento e chave pedem 3 dígitos.
      || (/^\d+$/.test(s) && String(t.nNfse || '') === s)
      || (dig.length >= 3 && [t.emitente?.documentoFormatado, t.nNfse, t.chaveAcesso].some((x) => semAcento(x).replace(/[^0-9a-z]/g, '').includes(dig)))));
    visiveisAgora = visiveis;
    exportar.hidden = !visiveis.length;
    lote.atualizar();
    // Sem busca nem recorte, a contagem já está nos totais.
    contador.textContent = s || recorte ? plural(visiveis.length, 'nota encontrada', 'notas encontradas') : '';
    if (visiveis.length) {
      corpo.replaceChildren(comOrdem(tabela({ legenda: 'Notas tomadas', colunas: COLUNAS, linhas: visiveis.map(linhaDaTabela), classe: 'densa tabela-tomadas' })));
      return;
    }
    corpo.replaceChildren(temNotas
      ? vazio({ icone: ICONES.busca, titulo: 'Nenhuma nota encontrada', texto: 'Confira o fornecedor, o CNPJ, o número ou a chave digitados.' })
      : vazio({ peca: 'escaninho', titulo: comPeriodo ? 'Nenhuma nota recebida neste período' : 'As notas recebidas aparecem aqui',
        texto: dados.temCertificado ? 'Toque em "Buscar notas na Receita" para trazer as notas que fornecedores emitiram para esta empresa.'
          : 'Envie o certificado (acima) para buscar na Receita as notas que fornecedores emitiram para esta empresa.',
        acoes: dados.temCertificado ? [botaoBuscar('btn btn-primario')] : [] }));
  }
  mostrar();

  // Meses em português (o <input type=month> aparece vazio ou em inglês em vários navegadores) + atalhos e datas de/até.
  const ultimos = [];
  for (let i = 0, [a, m] = mesAtual().split('-').map(Number); i < 24; i++) {
    ultimos.push(`${a}-${String(m).padStart(2, '0')}`);
    m -= 1; if (m === 0) { m = 12; a -= 1; }
  }
  const { seletor: filtroMes, datas: datasPeriodo } = filtroPeriodo({ meses: ultimos, periodo,
    aoMudar: (p) => { const q = new URLSearchParams(paramsDaRota(p)).toString(); ir(`/tomadas${q ? `?${q}` : ''}`, { substituir: true }); } });
  const busca = dados.tomadas.length > 5 ? campo({ rotulo: 'Pesquisar notas tomadas', rotuloOculto: true,
    atributos: { type: 'search', autocomplete: 'off', placeholder: 'Buscar fornecedor, CNPJ, número ou chave' }, oninput: (e) => { termo = e.target.value; mostrar(); } }) : null;
  busca?.classList.add('busca-icone');
  const retidas = dados.tomadas.filter((t) => t.issRetido).length;
  let filtros = null;
  if (retidas) {
    const n = (v) => (dados.limitado ? undefined : v);
    filtros = filtrosDaLista({ rotulo: 'Filtrar por retenção', atual: '', itens: [['', 'Todas', n(dados.tomadas.length)], ['retido', 'ISS retido', n(retidas)]],
      aoEscolher: (v) => {
        recorte = v;
        for (const b of filtros.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.valor === v));
        mostrar();
      } });
  }

  const s = dados.sincronizacao || {};
  const avisos = [];
  let ultimaBusca = null;
  if (dados.temCertificado) {
    if (s.recusadaEm) avisos.push(alerta('erro', `A Receita recusou a busca de ${dataHora(s.recusadaEm)}${s.recusaMotivo ? `: ${s.recusaMotivo}` : '.'}${dados.porProcuracao ? ' Confira a procuração desta empresa.' : ''}`));
    if (dados.certificadoVencidoEm) {
      avisos.push(alerta('atencao', [`A busca automática parou porque o certificado ${dados.porProcuracao ? 'do escritório ' : ''}venceu em ${dataDeInstante(dados.certificadoVencidoEm)}. Envie o novo. `,
        h('a', { href: dados.porProcuracao ? '#/procurador' : '#/perfil' }, 'Enviar certificado'), s.sincronizadoEm ? ` Última busca: ${dataHora(s.sincronizadoEm)}.` : null]));
    } else {
      ultimaBusca = s.sincronizadoEm ? `Última busca: ${dataHora(s.sincronizadoEm)}${dados.porProcuracao && s.certificadoAtual ? ', por procuração' : ''}. O app busca sozinho de hora em hora.`
        : `Ainda não buscamos as notas desta empresa${dados.porProcuracao ? ' (a busca usa o certificado do escritório, por procuração)' : ''}. A busca automática acontece de hora em hora, ou toque em "Buscar notas na Receita".`;
    }
  } else if (dados.porProcuracao) {
    // Empresa por procuração: quem falta é o certificado do escritório, não o da empresa.
    avisos.push(alerta('atencao', [h('strong', {}, 'Envie o certificado do escritório'), h('p', {}, 'Esta empresa usa a procuração eletrônica: as notas tomadas são buscadas com o certificado do escritório (procurador).')],
      { acoes: h('a', { class: 'btn btn-pequeno', href: '#/procurador' }, 'Certificado do escritório') }));
  } else {
    avisos.push(alerta('atencao', [h('strong', {}, 'Envie o certificado A1 desta empresa'), h('p', {}, 'A Receita só entrega as notas recebidas para quem apresenta o certificado digital do CNPJ (ou do escritório, por procuração).')],
      { acoes: h('a', { class: 'btn btn-pequeno', href: '#/perfil' }, 'Enviar certificado') }));
  }

  // Sem certificado e sem notas: só o aviso de como começar (sem filtro nem totais zerados).
  const comLista = temNotas || dados.temCertificado || comPeriodo;
  return {
    titulo: 'Notas tomadas', aba: 'tomadas',
    abertura: { tipo: 'lista', peca: 'escaninho',
      // Sem notas não há o que exportar e o botão de buscar está no meio da lista vazia: nada de menu vazio.
      acoes: comLista && temNotas ? [maisAcoes(exportar, lote.botao, dados.temCertificado ? botaoBuscar('btn') : null)] : [] },
    node: h('div', {},
      avisos,
      folha({ classe: 'folha-lista', atributos: { 'aria-label': 'Notas tomadas' } },
        // NFS-e (serviços) e NF-e (mercadorias) recebidas ficam na mesma aba.
        h('div', { class: 'ferramentas' }, trocaRecebidas('nfse'), filtros, ...(comLista ? [busca ? buscaRecolhivel(busca) : null, filtroMes] : [])),
        !temNotas ? h('p', { class: 'suave folha-explica' }, 'Notas de serviço que fornecedores emitiram para esta empresa, baixadas do Ambiente de Dados Nacional da NFS-e.') : null,
        ...(comLista ? [
          datasPeriodo,
          lote.painel,
          dados.limitado ? alerta('atencao', 'Mostrando as 2.000 notas mais recentes. Escolha um período menor para ver as demais e os totais.') : null,
          corpo,
          h('footer', { class: 'folha-rodape rodape-lista' },
            contador,
            // Lista cortada: a soma seria só de parte do período e poderia ir errada para o fechamento.
            dados.limitado || !temNotas ? null : h('div', { class: 'resumo-lista', role: 'group', 'aria-label': 'Totais' },
              // Os totais são sempre do período inteiro, mesmo com busca ou recorte na lista.
              h('span', { class: 'titulo-mes' }, `${rotuloPeriodo(periodo)}:`),
              h('span', {}, plural(dados.totais.quantidade, 'nota válida', 'notas válidas')),
              h('span', {}, 'Valor dos serviços ', h('strong', {}, moeda(dados.totais.valor))),
              h('span', {}, 'Valor líquido ', h('strong', {}, moeda(dados.totais.valorLiquido)))),
            ultimaBusca ? h('span', {}, ultimaBusca) : null),
        ] : []))),
  };
}

export async function detalhe({ id }) {
  const { tomada: t } = await api('GET', `/api/tomadas/${id}`);
  const linha = (rotulo, valor, classe) => (valor ? h('div', { class: classe }, h('dt', {}, rotulo), h('dd', {}, valor)) : null);
  const acao = (rotulo, ic, fn) => h('button', { class: 'btn', type: 'button', onclick: async () => { try { await fn(); } catch (e) { aviso(e.message); } } }, icone(ic), rotulo);
  // O compartilhar precisa sair logo depois do toque: o PDF é preparado ao abrir a tela, onde o aparelho aceita arquivos.
  // Só o PDF vai junto: o Chrome recusa XML na folha de compartilhamento (e derrubaria o envio inteiro).
  const comArquivo = (() => { try { return !!navigator.canShare?.({ files: [new File([''], 'nota.pdf', { type: 'application/pdf' })] }); } catch { return false; } })();
  let pdfPronto = null;
  const prepararPdf = () => {
    pdfPronto ||= baixar(t, 'danfse', { abrir: true }).catch((e) => { pdfPronto = null; throw e; });
    return pdfPronto;
  };
  if (comArquivo) prepararPdf().catch(() => {});
  const compartilhar = async () => {
    const texto = `NFS-e nº ${t.nNfse || ''} de ${t.emitente?.nome || ''} — ${moeda(t.valor)}\nChave de acesso: ${t.chaveAcesso}`;
    try {
      const files = comArquivo ? [await prepararPdf()] : null;
      await navigator.share({ title: 'NFS-e tomada', text: texto, ...(files ? { files } : {}) });
    } catch (e) {
      if (e?.name === 'AbortError') return; // a pessoa fechou a janela de compartilhar
      // "Toque de novo" só faz sentido quando havia um arquivo a preparar.
      aviso(comArquivo && e?.name === 'NotAllowedError' ? 'O arquivo ficou pronto. Toque de novo em "Compartilhar".'
        : 'Não foi possível compartilhar agora. Use "Ver DANFSe" ou "Baixar XML".', 7000);
    }
  };
  // Folha com os dados e as ações ao lado. Sem carimbo: esta nota foi emitida pelo fornecedor, não por aqui.
  return {
    titulo: t.nNfse ? `Nota recebida nº ${t.nNfse}` : 'Nota recebida', aba: 'tomadas', voltar: true,
    node: h('div', {},
      t.situacao === 'cancelada' ? alerta('erro', h('p', {}, h('strong', {}, 'Nota cancelada pelo fornecedor. '), 'Não use para pagamento ou crédito.')) : null,
      h('div', { class: 'colunas' },
        h('div', { class: 'coluna' }, folha({ classe: 'folha-registro', atributos: { 'aria-label': 'Dados da nota recebida' } },
          h('div', { class: 'registro-topo' },
            h('dl', { class: 'registro-quem' }, linha('Fornecedor (prestador)', t.emitente?.nome), linha(t.emitente?.tipo || 'Documento', t.emitente?.documentoFormatado)),
            h('p', { class: `valor-grande${t.situacao === 'cancelada' ? ' riscado' : ''}` }, moeda(t.valor))),
          h('dl', { class: 'registro' },
            linha('Situação', selo(t)),
            linha('Competência', data(t.competencia)),
            linha('Emitida em', dataHora(t.emitidaEm)),
            linha('Valor líquido', moeda(t.valorLiquido)),
            linha('ISS', t.issRetido ? `Retido pelo tomador${t.vIss ? ` (${moeda(t.vIss)})` : ''}` : t.vIss ? moeda(t.vIss) : null),
            linha('Local da prestação', t.localPrestacao ? [t.localPrestacao.nome, t.localPrestacao.uf].filter(Boolean).join(' - ') : null),
            linha('Serviço', [codigoServico(t.cTribNac), t.servico].filter(Boolean).join(' — '), 'largo'),
            linha('Descrição', t.descricao, 'largo'),
            linha('Chave de acesso', chaveFormatada(t.chaveAcesso), 'largo chave'),
            linha('Baixada em', dataHora(t.baixadaEm))))),
        h('div', { class: 'coluna coluna-apoio' }, folha({ titulo: 'Arquivos' }, h('div', { class: 'folha-corpo acoes-registro' },
          acao('Ver DANFSe', ICONES.documento, async () => {
            const aba = window.open('', '_blank');
            try {
              const url = URL.createObjectURL(await baixar(t, 'danfse', { abrir: true }));
              if (aba) aba.location.href = url; else location.href = url;
              setTimeout(() => URL.revokeObjectURL(url), 60_000);
            } catch (e) { aba?.close(); throw e; }
          }),
          acao('Baixar XML', ICONES.baixar, () => baixar(t, 'xml')),
          navigator.share ? acao('Compartilhar', ICONES.compartilhar, compartilhar) : null,
          comArquivo ? h('p', { class: 'suave' }, '"Compartilhar" envia o PDF. Para mandar o XML, use "Baixar XML" e anexe o arquivo.') : null))))),
  };
}
