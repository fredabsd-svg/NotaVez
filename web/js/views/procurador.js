// Certificado do escritório (procurador): um A1 para emitir e baixar notas
// tomadas de todas as empresas que concederam procuração eletrônica NFS-e.
import { h, anexar, aviso, dataDeInstante, dataHora, copiarTexto, plural, recarregarTela, folha, semAcento } from '../ui.js';
import { api } from '../api.js';
import { formularioCertificado, situacaoValidade, blocoValidade, validoAte } from './perfil.js';
import { guardarBusca } from './empresas.js';
import { ir, carregarConta } from '../app.js';

// Quais empresas da conta usam o certificado do escritório: marcar e salvar, todas de uma vez.
function empresasPorProcuracaoEmLote(lista) {
  const caixas = new Map();
  const itens = lista.map((e) => {
    const cx = h('input', { type: 'checkbox', checked: !!e.porProcuracao });
    caixas.set(e.id, cx);
    // `busca`: nome e documento, com e sem a pontuação.
    return h('li', { dataset: { busca: semAcento(`${e.nome || ''} ${e.documentoFormatado || ''} ${String(e.documentoFormatado || '').replace(/\D/g, '')}`) } }, h('label', {}, cx, h('span', { class: 'item-corpo' },
      h('span', { class: 'item-titulo' }, e.nome || 'Empresa sem nome'),
      h('span', { class: 'item-sub' }, [e.documentoFormatado, e.regime, e.certificadoProprio ? 'tem certificado próprio' : 'sem certificado próprio'].filter(Boolean).join(' · ')),
      // O que a Receita respondeu à última consulta por procuração desta empresa.
      !e.porProcuracao ? null
        : e.consultaRecusadaEm ? h('span', { class: 'item-sub recusada' }, `Recusada pela Receita em ${dataHora(e.consultaRecusadaEm)}${e.consultaRecusadaMotivo ? `: ${e.consultaRecusadaMotivo}` : ''}`)
          : e.sincronizadoEm ? h('span', { class: 'item-sub aceita' }, `Aceita pela Receita na consulta de ${dataHora(e.sincronizadoEm)}`)
            : h('span', { class: 'item-sub' }, 'Ainda não conferida na Receita'))));
  });
  const status = h('p', { class: 'suave', role: 'status' });
  const contar = () => { status.textContent = `${[...caixas.values()].filter((c) => c.checked).length} de ${plural(lista.length, 'empresa marcada', 'empresas marcadas')}.`; };
  for (const cx of caixas.values()) cx.addEventListener('change', contar);
  contar();
  const salvar = h('button', { class: 'btn btn-primario', type: 'button', onclick: async () => {
    const ligar = lista.filter((e) => !e.porProcuracao && caixas.get(e.id).checked).map((e) => e.id);
    const desligar = lista.filter((e) => e.porProcuracao && !caixas.get(e.id).checked).map((e) => e.id);
    if (!ligar.length && !desligar.length) { aviso('Nada mudou: as empresas já estão como marcado.'); return; }
    if (desligar.length && !confirm(`Desligar a procuração de ${plural(desligar.length, 'empresa', 'empresas')}? Elas voltam a precisar do próprio certificado para emitir.`)) return;
    salvar.disabled = true;
    try {
      if (ligar.length) await api('PUT', '/api/procurador/empresas', { empresas: ligar, ativa: true });
      if (desligar.length) await api('PUT', '/api/procurador/empresas', { empresas: desligar, ativa: false });
      aviso(`Procuração atualizada em ${plural(ligar.length + desligar.length, 'empresa', 'empresas')}.`);
      recarregarTela(salvar);
    } catch (e) { aviso(e.message, 7000); salvar.disabled = false; }
  } }, 'Salvar empresas por procuração');
  const ul = h('ul', { class: 'lista-marcar lista-densa' }, itens);
  const nada = h('p', { class: 'folha-corpo suave', role: 'status', hidden: true }, 'Nenhuma empresa com esse texto.');
  const busca = h('input', { type: 'search', 'aria-label': 'Buscar empresa por nome ou CNPJ', placeholder: 'Buscar por nome ou CNPJ', oninput: () => {
    const t = semAcento(busca.value).trim();
    for (const li of itens) li.hidden = !!t && !li.dataset.busca.includes(t);
    nada.hidden = itens.some((li) => !li.hidden);
  } });
  return h('section', { class: 'folha folha-lote', 'aria-labelledby': 'h-lote' },
    h('header', { class: 'folha-cab' }, h('h2', { id: 'h-lote' }, 'Empresas atendidas por procuração')),
    h('div', { class: 'folha-corpo' },
      h('p', { class: 'suave texto-leitura' }, 'Marque as empresas que concederam a procuração eletrônica NFS-e ao escritório: elas passam a emitir e a ter as notas buscadas com o certificado acima. A Receita confere a procuração a cada envio.'),
      h('div', { class: 'lote-ferramentas' }, h('div', { class: 'busca-icone' }, busca),
        h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { for (const e of lista) if (!e.certificadoProprio) caixas.get(e.id).checked = true; contar(); } }, 'Marcar todas sem certificado próprio'))),
    ul, nada,
    h('footer', { class: 'folha-rodape' }, status, salvar));
}

export async function tela() {
  const { certificado: c, empresasPorProcuracao, empresas } = await api('GET', '/api/procurador');
  const lista = c && empresas ? (await api('GET', '/api/empresas')).empresas : [];
  const validade = c ? situacaoValidade(c.validoAte) : null;
  const daTela = h('div');
  // Redesenha sem recarregar a página, para a confirmação continuar à vista; a barra do topo acompanha.
  const concluir = async (texto) => {
    aviso(texto, 6000);
    await carregarConta({ permitirOffline: false }).catch(() => {});
    recarregarTela(daTela);
  };
  const form = formularioCertificado({
    url: '/api/procurador/certificado', ajuda: 'Formato .pfx ou .p12: e-CNPJ do escritório ou e-CPF do contador.',
    textoBotao: c ? 'Trocar certificado do escritório' : 'Enviar certificado do escritório',
    consentimentoTexto: 'Autorizo o Nota Sem Stress a guardar este certificado de forma criptografada e a usá-lo somente para assinar, transmitir e consultar as notas das empresas que eu marcar como "por procuração", inclusive para buscar na Receita, de tempos em tempos e de forma automática, as notas emitidas e recebidas por elas. Posso remover a qualquer momento.',
    aoEnviar: () => concluir('Certificado do escritório guardado com segurança.'),
  });
  const documento = c?.documentoFormatado?.replace(/\W/g, '');
  const corpo = (...filhos) => h('div', { class: 'folha-parte folha-corpo' }, filhos);
  const usam = `${empresasPorProcuracao} de ${plural(empresas, 'empresa usa', 'empresas usam')} este certificado.`;
  // Quem é o dono do certificado, até quando vale e quantas empresas dependem dele.
  const atual = c ? folha({ titulo: `Certificado do escritório ${validade.palavra}` },
    corpo(blocoValidade(validade,
      h('p', { class: 'certificado-titular' }, c.titular), validoAte(c.validoAte),
      h('p', { class: 'suave' }, `${c.documentoFormatado} · ${c.emissor}`),
      validade.vencido ? h('p', {}, 'As empresas por procuração não emitem até você enviar o certificado novo, logo abaixo em "Trocar o certificado".') : null),
    h('p', {}, h('strong', {}, usam))),
    // Vencido: a troca já vem aberta.
    corpo(h('details', { open: validade.vencido }, h('summary', {}, 'Trocar certificado do escritório'), form),
      h('button', { class: 'btn btn-texto btn-perigo', type: 'button', onclick: async () => {
        if (!confirm('Remover o certificado do escritório? As empresas por procuração param de emitir até você enviar outro.')) return;
        try { await api('DELETE', '/api/procurador/certificado'); await concluir('Certificado do escritório removido.'); } catch (e) { aviso(e.message, 7000); }
      } }, 'Remover certificado do escritório')))
    // Sem certificado ainda: enviar é a primeira coisa da tela.
    : folha({ titulo: 'Enviar o certificado do escritório' }, corpo(form));
  const como = folha({ titulo: 'Como cada empresa concede a procuração' },
    corpo(h('p', {}, 'Desde 1º/11/2026 a Receita aceita ', h('strong', {}, 'procuração eletrônica NFS-e'), ': com ela, o escritório ou o contador usa ',
      h('strong', {}, 'o próprio certificado'), ' para emitir notas e baixar as notas tomadas das empresas clientes, sem precisar do certificado de cada uma.'),
    h('ol', { class: 'passos-numerados' },
      h('li', {}, 'O responsável pela empresa entra no ', h('a', { href: 'https://servicos.receitafederal.gov.br/', target: '_blank', rel: 'noopener' }, 'Portal de Serviços da Receita Federal'), ' e escolhe ', h('strong', {}, '"Nova Autorização"'), '.'),
      h('li', {}, 'Informa como procurador o ', c ? h('strong', {}, `${c.tipoDocumento} ${c.documentoFormatado}`) : 'CPF ou CNPJ do certificado do escritório', ' e o período de vigência.'),
      h('li', {}, 'Escolhe o serviço ', h('strong', {}, 'NFS-e'), ', confirma e assina a autorização.'),
      h('li', {}, 'Aqui no app, marque a empresa em ', h('strong', {}, '"Empresas atendidas por procuração"'), ', logo abaixo (ou em Dados da empresa › Certificado digital).')),
    c ? h('button', { class: 'btn btn-pequeno', type: 'button', onclick: (e) => copiarTexto(documento, e.currentTarget) }, `Copiar ${c.tipoDocumento} do procurador`) : null));
  return {
    titulo: 'Certificado do escritório', voltar: true, aba: 'empresas',
    node: anexar(daTela,
      h('div', { class: 'colunas colunas-iguais' }, atual, como),
      lista.length ? empresasPorProcuracaoEmLote(lista) : null,
      // Com o certificado enviado e nenhuma empresa ainda: o próximo passo é cadastrar as empresas.
      c && !lista.length ? folha({ titulo: 'Agora cadastre as empresas' }, h('div', { class: 'folha-corpo' },
        h('p', { class: 'suave' }, 'Cada empresa nova já nasce por procuração: basta o CNPJ e os dados fiscais dela.'),
        h('a', { class: 'btn btn-primario', href: '#/empresas/nova' }, 'Adicionar empresa'))) : null,
      c && lista.some((e) => e.porProcuracao) ? h('div', { class: 'cartao conferir-receita' },
        h('p', { class: 'suave texto-leitura' }, 'Para saber se a procuração de cada empresa está valendo antes de emitir, consulte a Receita: é só leitura das notas, nada é emitido. A empresa com procuração não vigente aparece como recusada.'),
        h('button', { class: 'btn btn-pequeno', type: 'button', onclick: async (ev) => {
          const botao = ev.currentTarget;
          botao.disabled = true;
          botao.textContent = 'Consultando a Receita…';
          // A consulta roda no servidor; a tela de Empresas mostra o andamento e o que a Receita respondeu.
          try { guardarBusca(await api('POST', '/api/empresas/sincronizar', {})); ir('/empresas'); } catch (e) { aviso(e.status === 0 ? 'Sem internet: a consulta à Receita precisa de conexão.' : e.message, 7000); botao.disabled = false; botao.textContent = 'Conferir todas na Receita'; }
        } }, 'Conferir todas na Receita'))
        : h('p', { class: 'cartao suave' }, 'A Receita confere a procuração a cada envio. Se ela não estiver vigente, a nota é recusada e nada é emitido.')),
  };
}
