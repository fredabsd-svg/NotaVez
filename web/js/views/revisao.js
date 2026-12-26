import { h, anexar, moeda, data, aviso, cep, codigoServico, avisoErro, limparAvisoErro, icone, ICONES, folhaDaNota, lugarDoCarimbo, seloSituacao, emDemonstracao } from '../ui.js';
import { api, ErroApi } from '../api.js';
import { rascunhoLocal, removerLocal, contextoConta, conferirContexto } from '../store.js';
import { salvarAgora } from '../rascunho.js';
import { ir, estado } from '../app.js';
import { pendenciasCartao } from './inicio.js';
import { destinoDoErro } from '../corrigir.js';

const CAMPO_TELA = {
  competencia: 'Competência', valor: 'Valor', descricao: 'Descrição', tributacao: 'Tributação', servico: 'Serviço',
  tomador: 'Cliente', 'tomador.documento': 'Cliente', 'tomador.nome': 'Cliente', 'tomador.endereco': 'Endereço do cliente',
  'tomador.email': 'E-mail do cliente', 'tomador.fone': 'Telefone do cliente', localPrestacao: 'Local da prestação', obra: 'Dados da obra', imovel: 'Dados do imóvel',
  'perfil.cnpj': 'Dados da empresa', 'perfil.municipio': 'Dados da empresa', 'perfil.regime': 'Dados da empresa', 'perfil.federais': 'Dados da empresa', regime: 'Regime',
  'perfil.fone': 'Dados da empresa', substituicao: 'Motivo da substituição', retencoes: 'Retenções federais', ibscbs: 'IBS/CBS', 'ibscbs.nbs': 'IBS/CBS (NBS)', 'ibscbs.cIndOp': 'IBS/CBS (forma de prestação)', 'ibscbs.cClassTrib': 'IBS/CBS (classificação)', cTribMun: 'Código municipal', cNBS: 'Código NBS',
};

// Dados da obra (construção civil) ou do imóvel (IBS/CBS) em uma linha: endereço, CIB ou CNO, e a inscrição imobiliária.
export function textoObra(o) {
  if (!o) return 'Falta informar';
  const e = o.endereco || {};
  const id = o.tipo === 'cib' ? `CIB ${o.cib || '—'}` : o.tipo === 'cno' ? `CNO/CEI ${o.cno || '—'}`
    : [e.logradouro, e.numero].filter(Boolean).join(', ') + (e.complemento ? ` ${e.complemento}` : '') + (e.bairro ? ` · ${e.bairro}` : '') + (e.cep ? ` · CEP ${cep(e.cep)}` : '');
  return `${id || 'Endereço incompleto'}${o.inscImobFisc ? ` · Inscrição imobiliária ${o.inscImobFisc}` : ''}`;
}

// Retenções federais (INSS, IRRF, PIS/COFINS/CSLL) e o líquido estimado.
export function linhasRetencoes(r, valor, bloco) {
  const rf = r.retencoesFederais || {};
  const retidas = ['pis', 'cofins', 'csll'].filter((k) => rf[k]).map((k) => k.toUpperCase());
  const totalRet = Number(rf.valorContribuicoes || 0) + Number(rf.irrf || 0) + Number(rf.cp || 0);
  if (!totalRet) return [];
  return [bloco(`Retenções federais: ${[rf.cp ? `INSS ${moeda(rf.cp)}` : null, rf.irrf ? `IRRF ${moeda(rf.irrf)}` : null, retidas.length ? `${retidas.join('/')} ${moeda(rf.valorContribuicoes)}` : null].filter(Boolean).join(' · ')}.`),
    bloco(h('span', { class: 'suave' }, `Líquido estimado a receber: ${moeda(Number(valor) - totalRet)} (antes do ISS retido, se houver).`))];
}

// Linha de apoio dentro da folha da nota.
const sob = (...x) => h('span', { class: 'nota-sub' }, ...x);
const pct = (v) => `${Number(v).toFixed(2).replace('.', ',')}%`;

function textoNaoOptante(p, r, ex, valor) {
  const a = ex?.aliquota;
  const aliq = r.pAliq ?? p.aliqIss;
  const partes = [h('b', {}, `Lucro ${p.apuracao === 'real' ? 'Real' : 'Presumido'}. ISS ${r.issRetido ? 'retido pelo cliente' : 'não retido'}.`),
    sob(a?.modo === 'obrigatoria' ? (aliq ? `Alíquota na nota: ${pct(aliq)}.` : 'Alíquota: falta informar.') : a?.modo === 'proibida' ? `Alíquota não vai na nota: ${a.motivo}`
      : a?.modo === 'opcional' ? (r.pAliq ? `Alíquota na nota: ${pct(r.pAliq)}.` : `Alíquota não vai na nota. ${a.motivo}`) : '')];
  const pc = ex?.pisCofins;
  if (pc) {
    partes.push(sob(`PIS/COFINS: CST ${pc.cst} (${pc.descricao})`,
      pc.vPis !== null && pc.vPis !== undefined ? ` — PIS ${moeda(pc.vPis)}, COFINS ${moeda(pc.vCofins)}` : ''));
  }
  partes.push(...linhasRetencoes(r, valor, sob));
  const ibs = ex?.ibscbs?.grupo;
  // Serviço prestado antes de 2026: a nota não leva IBS/CBS.
  if (r.competencia < '2026-01-01') return partes;
  partes.push(sob(ibs
    ? `IBS/CBS: NBS ${ibs.cNBS}, classificação ${ibs.cClassTrib} (CST ${ibs.CST}), operação ${ibs.cIndOp}, uso pessoal: ${ibs.indFinal === '1' ? 'sim' : 'não'}. Valores calculados pela Receita.`
    : 'IBS/CBS: falta completar a classificação.'));
  return partes;
}

// Resumo da tributação que vai na nota, conforme o regime e o que a regra oficial exige.
function textoTributacao(p, r, ex, valor) {
  if (p.opSimpNac === '2') return [h('b', {}, 'ISS tributável, sem retenção. MEI: impostos pagos no DAS (sem alíquota na nota).')];
  if (p.opSimpNac === '1') return textoNaoOptante(p, r, ex, valor);
  if (p.opSimpNac !== '3') return ['Regime não informado no perfil.'];
  const reg = { 1: 'tudo pelo Simples', 2: 'federais pelo Simples, ISS fora', 3: 'tudo fora do Simples' }[p.regApTribSN] || '—';
  const aliq = r.pAliq ?? (r.issRetido && p.regApTribSN === '1' ? p.aliqIssSN : null);
  const partes = [h('b', {}, `ME/EPP (${reg}). `, r.issRetido ? 'ISS retido pelo cliente.' : 'ISS não retido.')];
  const a = ex?.aliquota;
  if (a?.modo === 'obrigatoria') partes.push(sob(aliq ? `Alíquota do ISS na nota: ${pct(aliq)}` : 'Alíquota do ISS: falta informar', aliq && r.issRetido ? ` (≈ ${moeda(Number(valor) * Number(aliq) / 100)} retidos).` : '.'));
  else if (a?.modo === 'proibida') partes.push(sob('Alíquota não vai na nota: ', a.motivo));
  else if (a?.modo === 'opcional') partes.push(sob(r.pAliq ? `Alíquota do ISS na nota: ${pct(r.pAliq)}.` : `Alíquota não vai na nota. ${a.motivo}`));
  const tot = r.pTotTribSN ?? p.pTotTribSN;
  partes.push(sob(`Tributos aproximados (Simples): ${tot ? pct(tot) : 'falta informar'}`));
  partes.push(...linhasRetencoes(r, valor, sob));
  return partes;
}

export const regimeDaEmpresa = (p) => ({ 2: 'MEI', 3: 'ME/EPP (Simples Nacional)', 1: p.apuracao === 'real' ? 'Lucro Real' : 'Lucro Presumido' })[p.opSimpNac] || '';
export const enderecoEmLinha = (e) => (e?.cep ? `${e.logradouro}, ${e.numero}${e.complemento ? ` ${e.complemento}` : ''} · ${e.bairro} · CEP ${cep(e.cep)}` : '');

// ----- no celular, "Emitir nota" só liga depois que a folha inteira passou pela tela -----
const CELULAR = window.matchMedia('(max-width: 56.1875em)');
const NOME_DO_CAMPO = { emitente: 'emitente', assinatura: 'assinatura', cliente: 'cliente', substitui: 'substituição', servico: 'serviço', descricao: 'descrição',
  competencia: 'competência', local: 'local', obra: 'obra', imovel: 'imóvel', tributacao: 'tributação', cTribMun: 'código municipal', cNbs: 'código NBS', valor: 'valor' };
const juntar = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l.at(-1)}` : l[0]);

// Junta o pedaço do campo que está na janela ao que já passou por ela. Só conta como visto quando os pedaços cobrem o
// campo de cima a baixo: num campo mais alto que a janela, um salto do começo ao fim deixa o meio sem ver.
function registrarTrecho(lidos, campo, alto, baixo) {
  const r = campo.getBoundingClientRect();
  const forma = `${Math.round(r.width)}x${Math.round(r.height)}`;
  let lido = lidos.get(campo);
  if (lido?.forma !== forma) lidos.set(campo, lido = { forma, trechos: [] }); // a folha mudou de forma: o que se viu já não vale
  const de = Math.max(0, alto - r.top);
  const ate = Math.min(r.height, baixo - r.top);
  if (ate > de) {
    const juntos = [];
    for (const t of [...lido.trechos, [de, ate]].sort((a, b) => a[0] - b[0])) {
      const u = juntos.at(-1);
      if (u && t[0] <= u[1] + 2) u[1] = Math.max(u[1], t[1]); else juntos.push([...t]);
    }
    lido.trechos = juntos;
  }
  const [primeiro] = lido.trechos;
  return !!primeiro && primeiro[0] <= 2 && primeiro[1] >= r.height - 2;
}

// `botao` fica com aria-disabled (nunca disabled: dá para chegar nele pelo teclado e pelo leitor de tela), dizendo o que
// falta; tocar nele leva ao primeiro trecho não visto. O que já cabe na tela conta na hora.
function exigirLeitura({ folha, botao, rotulo, acao }) {
  const visto = new Set();
  const lidos = new Map(); // campo → pedaços já vistos (registrarTrecho)
  const campos = () => [...folha.querySelectorAll('.nota-campo')].filter((c) => NOME_DO_CAMPO[c.dataset.campo]);
  const faltam = () => campos().filter((c) => !visto.has(c));
  const anuncio = () => document.getElementById('anuncio');
  let ativo = true;
  let ultimo = null;
  let olhou = false; // a primeira conferência (o que já cabe) liga na hora
  let ligadoEm = -Infinity;
  // O pedaço da janela em que se lê: abaixo do topo fixo e acima do botão e da barra.
  const janela = () => {
    const topo = document.querySelector('.menu-topo');
    const alto = topo && getComputedStyle(topo).position === 'sticky' ? Math.max(0, topo.getBoundingClientRect().bottom) : 0;
    let baixo = innerHeight;
    for (const el of [document.getElementById('abas'), acao]) {
      if (!el || !['fixed', 'sticky'].includes(getComputedStyle(el).position)) continue;
      const r = el.getBoundingClientRect();
      if (r.height && r.top > innerHeight / 3) baixo = Math.min(baixo, r.top);
    }
    return [alto, baixo];
  };
  const pintar = () => {
    const f = CELULAR.matches ? faltam() : [];
    const nomes = f.map((c) => NOME_DO_CAMPO[c.dataset.campo]);
    const texto = !f.length ? '' : `Falta ver: ${nomes.length > 3 ? `${nomes.slice(0, 3).join(', ')} e mais ${nomes.length - 3}` : juntar(nomes)}`;
    if (texto === ultimo) return;
    const estava = ultimo;
    ultimo = texto;
    botao.replaceChildren(...(texto ? [texto] : rotulo));
    if (texto) botao.setAttribute('aria-disabled', 'true'); else botao.removeAttribute('aria-disabled');
    if (!texto && estava && olhou) ligadoEm = performance.now();
    if (!texto && estava && anuncio()) anuncio().textContent = 'Você já viu a nota inteira. O botão Emitir nota está ligado.';
  };
  const olhar = () => {
    if (!ativo || !folha.isConnected) return;
    const [alto, baixo] = janela();
    for (const c of campos()) if (registrarTrecho(lidos, c, alto, baixo)) visto.add(c);
    pintar();
    olhou = true;
  };
  const observador = new ResizeObserver(() => olhar());
  const parar = () => {
    ativo = false;
    observador.disconnect();
    removeEventListener('scroll', aoRolar);
    removeEventListener('resize', aoRolar);
  };
  const aoRolar = () => { if (folha.isConnected) olhar(); else if (comecouNaTela) parar(); };
  let comecouNaTela = false;
  addEventListener('scroll', aoRolar, { passive: true });
  addEventListener('resize', aoRolar);
  pintar();
  // Só conta depois que a tela está no lugar e as letras chegaram (com a letra provisória a folha é mais curta).
  document.fonts.ready.then(() => requestAnimationFrame(() => { if (!ativo) return; comecouNaTela = true; observador.observe(folha); olhar(); }));
  return {
    parar,
    acabouDeLigar: () => performance.now() - ligadoEm < 900,
    levar() {
      const c = faltam()[0];
      if (!c) return;
      const [alto, baixo] = janela();
      const r = c.getBoundingClientRect();
      // Trecho maior que a janela (letra em 200%, descrição longa): cada toque mostra o pedaço seguinte ao que já se viu.
      const [primeiro] = lidos.get(c)?.trechos || [];
      const jaVisto = primeiro && primeiro[0] <= 2 ? primeiro[1] : 0;
      const passo = r.height < baixo - alto - 16 ? (r.top + r.bottom) / 2 - (alto + baixo) / 2 : r.top + jaVisto - alto - 4;
      // Salto, sem rolagem animada: a animação passaria pela folha inteira e contaria o que ninguém chegou a ver.
      scrollBy({ top: passo, behavior: 'instant' });
      if (anuncio()) anuncio().textContent = `Mostrando: ${NOME_DO_CAMPO[c.dataset.campo]}.`;
      requestAnimationFrame(olhar);
    },
  };
}

// O carimbo só desce com a confirmação da Receita: vai até o lugar vazio, deixa a marca e volta. Sem movimento, só troca.
async function baterCarimbo(folha, peca, confirmar) {
  const lugar = folha.querySelector('.carimbo-lugar');
  if (!lugar) return;
  const marcar = () => {
    const novo = lugarDoCarimbo('emitida');
    lugar.replaceWith(novo);
    folha.querySelector('.nota-cab > .selo')?.replaceWith(seloSituacao('emitida'));
    const quieto = folha.querySelector('.nota-cab > p');
    if (quieto) quieto.textContent = 'NFS-e confirmada pela Receita.';
    confirmar();
    return novo;
  };
  const espera = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { marcar(); await espera(250); return; }
  if (!peca?.getClientRects().length) {
    marcar().animate([{ transform: 'scale(1.6)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 500, easing: 'ease-in' });
    await espera(900);
    return;
  }
  // O centro da borracha (45% da largura, 91% da altura da peça) vai ao centro do lugar do carimbo.
  const a = peca.getBoundingClientRect();
  const b = lugar.getBoundingClientRect();
  const k = 0.6;
  const dx = b.left + b.width / 2 - (a.left + a.width / 2 - a.width * 0.05 * k);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2 + a.height * 0.41 * k);
  const de = getComputedStyle(peca).transform;
  const em = `translate(${dx}px, ${dy}px) scale(${k})`;
  peca.animate([{ transform: de }, { transform: em }], { duration: 500, easing: 'cubic-bezier(.5,0,.8,.4)', fill: 'forwards' });
  await espera(500);
  marcar();
  peca.animate([{ transform: em }, { transform: 'none' }], { duration: 350, delay: 120, easing: 'ease-out', fill: 'forwards' });
  await espera(850);
}

export async function tela({ id }) {
  const ctx = contextoConta();
  try { await salvarAgora(id); } catch (e) {
    if (e instanceof ErroApi && e.status === 409) {
      aviso('Sua edição foi preservada. Resolva o conflito no rascunho antes de emitir.');
      ir(`/nota/${id}`, { substituir: true }); return null;
    }
    if (!(e instanceof ErroApi && e.status === 0)) throw e;
  }
  const local = await rascunhoLocal(id);
  if (!navigator.onLine || (local && !local.sincronizado)) {
    return {
      titulo: 'Revisão', tarefa: true, voltar: true, aba: 'emitir',
      node: h('div', { class: 'cartao cartao-alerta', role: 'alert' },
        h('h2', {}, navigator.onLine ? 'Rascunho ainda não sincronizado' : 'Sem internet'),
        h('p', {}, 'Esta nota ', h('strong', {}, 'ainda não foi emitida'), '. Ela está salva como rascunho neste aparelho.'),
        h('p', {}, 'Abra o rascunho com conexão e aguarde salvar na conta antes de revisar e emitir.'),
        h('a', { class: 'btn', href: `#/nota/${id}` }, 'Voltar ao rascunho')),
    };
  }

  const [{ nota }, perfilObtido] = await Promise.all([
    api('GET', `/api/notas/${id}`), api('GET', '/api/perfil'),
  ]);
  const validacao = await api('POST', `/api/notas/${id}/validar`, { versao: nota.versao });
  conferirContexto(ctx);
  const perfil = { ...perfilObtido, perfil: validacao.perfilRevisado };
  if (validacao.versao !== nota.versao) throw new ErroApi(409, { erro: 'O rascunho mudou. Abra a revisão novamente.' });
  if (!['rascunho', 'rejeitada'].includes(nota.situacao)) { ir(`/notas/${id}`, { substituir: true }); return null; }
  const r = nota.rascunho;
  const t = nota.tomadorExibicao;
  const eleg = perfil.elegibilidade;
  const pode = validacao.ok && eleg.podeEmitir;

  // Nota clonada ainda não conferida não é erro da nota: uma caixa âmbar curta, com um só caminho.
  const soConferir = validacao.erros.length > 0 && validacao.erros.every((e) => e.regra === 'Clonagem');
  const faltaConferir = () => h('p', { class: 'cartao cartao-alerta', role: 'alert' },
    h('strong', {}, 'Confira antes de emitir: '),
    `${juntar(validacao.erros.map((e) => (CAMPO_TELA[e.campo] || e.campo).toLowerCase()))} (nota clonada). `,
    h('a', { class: 'erro-corrigir', href: `#/nota/${id}?campo=${encodeURIComponent(validacao.erros[0].campo)}` }, 'Conferir na nota ›'));
  const erros = soConferir ? faltaConferir() : validacao.erros.length
    ? h('div', { class: 'cartao cartao-erro', role: 'alert' },
      h('h2', {}, 'Corrija antes de emitir'),
      h('ul', {}, validacao.erros.map((e) => {
        // Cada erro leva ao lugar que o corrige (cadastro do cliente, Dados da empresa ou o campo da nota).
        const d = destinoDoErro(e, { notaId: id, clienteId: nota.rascunho?.clienteId, porProcuracao: !!estado.conta?.empresaPorProcuracao });
        return h('li', { class: 'erro-item' }, h('strong', {}, `${CAMPO_TELA[e.campo] || 'Nota'}: `), e.mensagem,
          e.regra && /^E\d{4}$/.test(e.regra) ? h('span', { class: 'suave' }, ` (regra ${e.regra})`) : null,
          d ? h('a', { class: 'erro-corrigir', href: d.href }, `${d.rotulo} ›`) : null);
      })),
      validacao.erros.some((e) => !destinoDoErro(e, { notaId: id })) ? h('a', { class: 'btn btn-pequeno', href: `#/nota/${id}` }, 'Corrigir') : null)
    : null;

  const teste = (perfil.perfil?.ambiente || (nota.homologacao ? 'producao_restrita' : '')) === 'producao_restrita';
  const emp = perfil.perfil;
  const local2 = emp.municipio ? `${emp.municipio.nome} - ${emp.municipio.uf}` : '';
  const folha = folhaDaNota({
    emitente: { nome: emp.nome || emp.documentoFormatado, documento: emp.documentoFormatado, local: [local2, regimeDaEmpresa(emp)].filter(Boolean).join(' · ') },
    // Por procuração, quem assina e envia é o certificado do escritório, em nome da empresa.
    assinatura: perfil.certificado?.procurador ? { titulo: 'Por procuração eletrônica', detalhe: `Certificado do escritório: ${perfil.certificado.titular || ''}` } : null,
    cliente: t ? { nome: t.nome, documento: `${t.tipo} ${t.documentoExibicao}`, endereco: enderecoEmLinha(t.endereco) } : null,
    substitui: r.substituicao?.chave ? `NFS-e nº ${r.substituicao.nNfse || '—'}: ao emitir esta, a Receita cancela a original.` : null,
    servico: nota.servicoNacional ? `${codigoServico(nota.servicoNacional.codigo)} — ${nota.servicoNacional.descricao}` : null,
    descricao: r.descricao,
    competencia: r.competencia,
    local: nota.localPrestacao ? `${nota.localPrestacao.nome} - ${nota.localPrestacao.uf}` : null,
    obra: nota.servicoNacional?.grupoExigido === 'obra' ? textoObra(r.obra) : null,
    // Serviço sobre imóvel no Presumido/Real: o imóvel vai no grupo IBS/CBS (E0932).
    imovel: validacao.exigencias?.ibscbs?.grupo?.imovel || validacao.erros?.some((e) => e.campo === 'imovel') ? textoObra(r.obra) : null,
    tributacao: textoTributacao(emp, r, validacao.exigencias, nota.valor),
    cTribMun: r.cTribMun,
    cNbs: r.cNBS,
    valor: nota.valor,
    confira: nota.origemId && !r.substituicao ? ['competencia', 'valor', 'descricao', 'tributacao'] : [],
    simulacao: estado.demo === true,
    teste,
  }, 'rascunho', { quieto: 'Ainda não é nota fiscal.' });

  // Sem certificado no app, o caminho principal é o Emissor Nacional (usuário e senha ou gov.br).
  const semCertificado = !eleg.podeEmitir && eleg.pendencias.every((p) => String(p.id).startsWith('cert'));
  const assistida = h('a', { class: `btn ${semCertificado ? 'btn-primario btn-grande' : 'btn-texto'}`, href: `#/nota/${id}/assistida` },
    semCertificado ? 'Emitir pelo Emissor Nacional' : 'Prefiro emitir pelo Emissor Nacional (usuário e senha ou gov.br)');
  const rotulo = ['Emitir nota', h('span', { class: 'no-celular', 'aria-hidden': 'true' }, ` · ${moeda(nota.valor)}`)];
  const botao = h('button', { class: 'btn btn-primario btn-grande revisao-emitir', type: 'button', disabled: !pode, 'aria-describedby': 'revisao-como' }, rotulo);
  const peca = h('img', { class: 'revisao-peca', src: '/img/pecas/carimbo.webp', alt: '', width: '584', height: '900' });
  // Botão desligado diz o porquê junto dele.
  const quantos = validacao.erros.length;
  const motivo = soConferir ? `Falta conferir ${quantos} ${quantos === 1 ? 'campo' : 'campos'}.`
    : !eleg.podeEmitir ? 'Para emitir, resolva o que está indicado no alto desta tela.'
      : `Para emitir, corrija ${quantos === 1 ? 'o item indicado' : `os ${quantos} itens indicados`} no alto desta tela.`;
  const acao = h('div', { class: 'revisao-acao' }, semCertificado ? assistida : botao,
    !pode && !semCertificado ? h('p', { class: 'revisao-motivo', id: 'revisao-como' }, motivo) : null,
    semCertificado || !pode ? null : h('p', { class: 'visualmente-oculto', id: 'revisao-como' }, 'No celular, o botão liga depois que a nota inteira passar pela tela. Tocar nele antes disso leva ao trecho que falta ver.'));
  const resumo = h('div', { class: 'revisao-resumo' }, peca,
    // Mesmo com o botão desligado, a pessoa vê de quanto e de qual empresa é a nota que está conferindo.
    Number(nota.valor) > 0 ? [h('p', { class: 'revisao-vai' }, 'Você vai emitir'),
      h('p', { class: 'revisao-valor num' }, moeda(nota.valor)),
      h('p', { class: 'revisao-como' }, 'como ', h('strong', {}, emp.nome || emp.documentoFormatado)),
      h('p', { class: 'revisao-comp' }, `Competência ${data(r.competencia)}`)] : null,
    h('p', { class: 'suave' }, 'Confira os dados antes de enviar à Receita.'));
  const outro = h('div', { class: 'revisao-outro' },
    semCertificado ? null : assistida,
    !pode ? h('p', { class: 'suave' }, 'O rascunho continua salvo. Nada foi enviado à Receita.') : null);
  const editar = h('a', { class: 'btn', href: `#/nota/${id}` }, icone(ICONES.rascunho), 'Editar');
  const avisos = h('div', { class: 'revisao-avisos' });
  anexar(avisos,
    teste ? h('p', { class: 'cartao cartao-alerta' }, h('strong', {}, 'Ambiente de testes: '), 'a nota será emitida sem validade jurídica.') : null,
    erros,
    // Não impede a emissão, mas a pessoa precisa saber antes de tocar em "Emitir nota".
    validacao.avisos?.length ? h('div', { class: 'cartao cartao-alerta', role: 'note' }, validacao.avisos.map((a) => h('p', {}, h('strong', {}, 'Atenção: '), a))) : null,
    pendenciasCartao(eleg));
  const corpo = h('div', { class: 'revisao' }, avisos,
    h('div', { class: 'revisao-mesa' }, folha, resumo, acao, outro));
  const leitura = pode && !semCertificado ? exigirLeitura({ folha, botao, rotulo, acao }) : null;
  let enviando = false;

  botao.addEventListener('click', async () => {
    if (enviando) return; // nunca dois envios do mesmo rascunho
    if (botao.getAttribute('aria-disabled') === 'true') { leitura.levar(); return; }
    // O botão muda de "Falta ver" para "Emitir nota" durante a rolagem: um toque (ou Enter) dado nesse instante não emite.
    if (leitura?.acabouDeLigar()) return;
    conferirContexto(ctx);
    enviando = true;
    leitura?.parar();
    botao.disabled = true;
    botao.setAttribute('aria-busy', 'true');
    botao.textContent = 'Enviando à Receita…';
    limparAvisoErro(); // a recusa da tentativa anterior não fica por cima desta
    // Enquanto a resposta não chega, nenhum outro caminho de emissão nem de edição na tela.
    editar.remove();
    outro.remove();
    folha.querySelector('.nota-cab > .selo')?.replaceWith(seloSituacao('enviando'));
    folha.querySelector('.carimbo-lugar')?.replaceWith(lugarDoCarimbo('enviando'));
    const espera = h('p', { class: 'revisao-espera', role: 'alert', 'aria-busy': 'true', tabindex: '-1' }, 'Enviando para a Receita… Não feche o aplicativo.');
    acao.append(espera);
    corpo.classList.add('enviando');
    espera.focus({ preventScroll: true }); // o botão desligou: o foco não cai no topo da página
    estado.emitindo = true; // até a resposta da Receita, o app não troca de empresa
    try {
      const res = await api('POST', `/api/notas/${id}/emitir`, { versao: nota.versao, revisao: validacao.revisao });
      conferirContexto(ctx);
      estado.ultimoResultado = res.nota;
      if (res.nota.situacao !== 'rascunho' && res.nota.situacao !== 'rejeitada') await removerLocal(id);
      // Confirmada de verdade (nem demonstração nem ambiente de testes): o carimbo desce antes de abrir o resultado.
      if (res.nota.situacao === 'emitida' && !res.nota.homologacao && !emDemonstracao() && estado.demo === false && corpo.isConnected) {
        await baterCarimbo(folha, peca, () => { botao.textContent = 'Emitida'; espera.textContent = 'A Receita confirmou a sua NFS-e.'; }).catch(() => {});
        conferirContexto(ctx);
      }
    } catch (e) {
      if (e instanceof ErroApi && [403, 409, 422].includes(e.status)) {
        avisoErro(e.message);
        ir(`/nota/${id}/revisao`, { substituir: true });
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        return;
      }
      // Falha de rede DURANTE o envio: não sabemos se chegou. A tela de resultado consulta a situação.
      estado.ultimoResultado = null;
    } finally { estado.emitindo = false; }
    // A empresa mudou no meio (outra aba, sessão): a nota segue na empresa dela, e o resultado não abre na empresa errada.
    if (contextoConta().chave !== ctx.chave) {
      avisoErro(`A nota enviada é de ${perfil.perfil.nome || 'outra empresa'}. Confira o resultado em Notas daquela empresa antes de emitir de novo.`);
      return;
    }
    ir(`/nota/${id}/resultado`, { substituir: true });
  });

  return { titulo: 'Revisão', tarefa: true, voltar: true, aba: 'emitir', node: corpo, abertura: { tipo: 'trabalho', titulo: 'Confira a nota', acoes: [editar], classe: 'abertura-nota' } };
}
