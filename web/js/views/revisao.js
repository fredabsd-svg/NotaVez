import { h, moeda, data, carregando, aviso, cep, codigoServico, avisoErro, limparAvisoErro } from '../ui.js';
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
function textoObra(o) {
  if (!o) return 'Falta informar';
  const e = o.endereco || {};
  const id = o.tipo === 'cib' ? `CIB ${o.cib || '—'}` : o.tipo === 'cno' ? `CNO/CEI ${o.cno || '—'}`
    : [e.logradouro, e.numero].filter(Boolean).join(', ') + (e.complemento ? ` ${e.complemento}` : '') + (e.bairro ? ` · ${e.bairro}` : '') + (e.cep ? ` · CEP ${cep(e.cep)}` : '');
  return `${id || 'Endereço incompleto'}${o.inscImobFisc ? ` · Inscrição imobiliária ${o.inscImobFisc}` : ''}`;
}

// Retenções federais (INSS, IRRF, PIS/COFINS/CSLL) e o líquido estimado.
function linhasRetencoes(r, valor, bloco) {
  const rf = r.retencoesFederais || {};
  const retidas = ['pis', 'cofins', 'csll'].filter((k) => rf[k]).map((k) => k.toUpperCase());
  const totalRet = Number(rf.valorContribuicoes || 0) + Number(rf.irrf || 0) + Number(rf.cp || 0);
  if (!totalRet) return [];
  return [bloco(`Retenções federais: ${[rf.cp ? `INSS ${moeda(rf.cp)}` : null, rf.irrf ? `IRRF ${moeda(rf.irrf)}` : null, retidas.length ? `${retidas.join('/')} ${moeda(rf.valorContribuicoes)}` : null].filter(Boolean).join(' · ')}.`),
    bloco(h('span', { class: 'suave' }, `Líquido estimado a receber: ${moeda(Number(valor) - totalRet)} (antes do ISS retido, se houver).`))];
}

function textoNaoOptante(p, r, ex, valor) {
  const pct = (v) => `${Number(v).toFixed(2).replace('.', ',')}%`;
  const bloco = (...x) => h('span', { style: 'display:block;margin-top:4px' }, ...x);
  const a = ex?.aliquota;
  const aliq = r.pAliq ?? p.aliqIss;
  const partes = [bloco(`Lucro ${p.apuracao === 'real' ? 'Real' : 'Presumido'}. ISS ${r.issRetido ? 'retido pelo cliente' : 'não retido'}. `,
    a?.modo === 'obrigatoria' ? (aliq ? `Alíquota na nota: ${pct(aliq)}.` : 'Alíquota: falta informar.') : a?.modo === 'proibida' ? `Alíquota não vai na nota: ${a.motivo}`
      : a?.modo === 'opcional' ? (r.pAliq ? `Alíquota na nota: ${pct(r.pAliq)}.` : `Alíquota não vai na nota. ${a.motivo}`) : '')];
  const pc = ex?.pisCofins;
  if (pc) {
    partes.push(bloco(h('span', { class: 'suave' }, `PIS/COFINS: CST ${pc.cst} (${pc.descricao})`,
      pc.vPis !== null && pc.vPis !== undefined ? ` — PIS ${moeda(pc.vPis)}, COFINS ${moeda(pc.vCofins)}` : '')));
  }
  partes.push(...linhasRetencoes(r, valor, bloco));
  const ibs = ex?.ibscbs?.grupo;
  // Serviço prestado antes de 2026: a nota não leva IBS/CBS.
  if (r.competencia < '2026-01-01') return partes;
  partes.push(bloco(h('span', { class: 'suave' }, ibs
    ? `IBS/CBS: NBS ${ibs.cNBS}, classificação ${ibs.cClassTrib} (CST ${ibs.CST}), operação ${ibs.cIndOp}, uso pessoal: ${ibs.indFinal === '1' ? 'sim' : 'não'}. Valores calculados pela Receita.`
    : 'IBS/CBS: falta completar a classificação.')));
  return partes;
}

// Resumo da tributação que vai na nota, conforme o regime e o que a regra oficial exige.
function textoTributacao(p, r, ex, valor) {
  if (p.opSimpNac === '2') return ['ISS tributável, sem retenção. MEI: impostos pagos no DAS (sem alíquota na nota).'];
  if (p.opSimpNac === '1') return textoNaoOptante(p, r, ex, valor);
  if (p.opSimpNac !== '3') return ['Regime não informado no perfil.'];
  const reg = { 1: 'tudo pelo Simples', 2: 'federais pelo Simples, ISS fora', 3: 'tudo fora do Simples' }[p.regApTribSN] || '—';
  const pct = (v) => `${Number(v).toFixed(2).replace('.', ',')}%`;
  const aliq = r.pAliq ?? (r.issRetido && p.regApTribSN === '1' ? p.aliqIssSN : null);
  const partes = [`ME/EPP (${reg}). `, r.issRetido ? 'ISS retido pelo cliente. ' : 'ISS não retido. '];
  const a = ex?.aliquota;
  if (a?.modo === 'obrigatoria') partes.push(aliq ? `Alíquota do ISS na nota: ${pct(aliq)}` : 'Alíquota do ISS: falta informar', aliq && r.issRetido ? ` (≈ ${moeda(Number(valor) * Number(aliq) / 100)} retidos). ` : '. ');
  else if (a?.modo === 'proibida') partes.push('Alíquota não vai na nota: ', a.motivo, ' ');
  else if (a?.modo === 'opcional') partes.push(r.pAliq ? `Alíquota do ISS na nota: ${pct(r.pAliq)}. ` : `Alíquota não vai na nota. ${a.motivo} `);
  const tot = r.pTotTribSN ?? p.pTotTribSN;
  partes.push(h('span', { class: 'suave', style: 'display:block' }, `Tributos aproximados (Simples): ${tot ? pct(tot) : 'falta informar'}`));
  partes.push(...linhasRetencoes(r, valor, (...x) => h('span', { style: 'display:block;margin-top:4px' }, ...x)));
  return partes;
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

  const linha = (rotulo, ...valor) => h('div', {}, h('dt', {}, rotulo), h('dd', {}, ...valor));
  const end = t?.endereco;
  const erros = validacao.erros.length
    ? h('div', { class: 'cartao cartao-erro', role: 'alert' },
      h('h2', { style: 'font-size:19px;margin-top:0' }, 'Corrija antes de emitir'),
      h('ul', {}, validacao.erros.map((e) => {
        // Cada erro leva ao lugar que o corrige (cadastro do cliente, Dados da empresa ou o campo da nota).
        const d = destinoDoErro(e, { notaId: id, clienteId: nota.rascunho?.clienteId, porProcuracao: !!estado.conta?.empresaPorProcuracao });
        return h('li', { class: 'erro-item' }, h('strong', {}, `${CAMPO_TELA[e.campo] || 'Nota'}: `), e.mensagem,
          e.regra && /^E\d{4}$/.test(e.regra) ? h('span', { class: 'suave' }, ` (regra ${e.regra})`) : null,
          d ? h('a', { class: 'erro-corrigir', href: d.href }, `${d.rotulo} ›`) : null);
      })),
      validacao.erros.some((e) => !destinoDoErro(e, { notaId: id })) ? h('a', { class: 'btn btn-pequeno', href: `#/nota/${id}` }, 'Corrigir') : null)
    : null;

  const botao = h('button', { class: 'btn btn-primario btn-grande', type: 'button', disabled: !pode }, 'Emitir nota');
  // Sem certificado no app, o caminho principal é o Emissor Nacional (usuário e senha ou gov.br).
  const semCertificado = !eleg.podeEmitir && eleg.pendencias.every((p) => String(p.id).startsWith('cert'));
  const assistida = h('a', { class: `btn ${semCertificado ? 'btn-primario btn-grande' : 'btn-texto'}`, href: `#/nota/${id}/assistida` },
    semCertificado ? 'Emitir pelo Emissor Nacional' : 'Prefiro emitir pelo Emissor Nacional (usuário e senha ou gov.br)');
  const corpo = h('div', { class: 'tela-tarefa' },
    h('div', { class: 'cabecalho-acoes' }, h('span', { class: 'suave' }, 'Confira os dados antes de enviar à Receita.'),
      h('a', { class: 'btn btn-pequeno', href: `#/nota/${id}` }, 'Editar')),
    (perfil.perfil?.ambiente || (nota.homologacao ? 'producao_restrita' : '')) === 'producao_restrita' ? h('p', { class: 'cartao cartao-alerta' }, h('strong', {}, 'Ambiente de testes: '), 'a nota será emitida sem validade jurídica.') : null,
    erros,
    // Não impede a emissão, mas a pessoa precisa saber antes de tocar em "Emitir nota".
    validacao.avisos?.length ? h('div', { class: 'cartao cartao-alerta', role: 'note' }, validacao.avisos.map((a) => h('p', { style: 'margin:0' }, h('strong', {}, 'Atenção: '), a))) : null,
    pendenciasCartao(eleg),
    h('div', { class: 'cartao' },
      h('p', { class: 'suave', style: 'margin:0' }, 'Valor do serviço'),
      h('p', { class: 'valor-grande', style: 'margin:4px 0 0' }, moeda(nota.valor))),
    h('div', { class: 'cartao' }, h('dl', { class: 'dados' },
      linha('Emitente (você)', `${perfil.perfil.nome || ''} ${perfil.perfil.documentoFormatado}`, h('br'), h('span', { class: 'suave' }, `${perfil.perfil.municipio?.nome || ''} - ${perfil.perfil.municipio?.uf || ''} · ${{ 2: 'MEI', 3: 'ME/EPP (Simples Nacional)', 1: perfil.perfil.apuracao === 'real' ? 'Lucro Real' : 'Lucro Presumido' }[perfil.perfil.opSimpNac] || ''}`)),
      // Por procuração, quem assina e envia é o certificado do escritório, em nome da empresa.
      perfil.certificado?.procurador ? linha('Assinatura', 'Por procuração eletrônica', h('br'), h('span', { class: 'suave' }, `Certificado do escritório: ${perfil.certificado.titular || ''}`)) : null,
      linha('Cliente (tomador)', t ? `${t.nome}` : '—', t ? h('br') : null, t ? h('span', { class: 'suave' }, `${t.tipo} ${t.documentoExibicao}`) : null,
        end?.cep ? h('span', { class: 'suave', style: 'display:block' }, `${end.logradouro}, ${end.numero}${end.complemento ? ` ${end.complemento}` : ''} · ${end.bairro} · CEP ${cep(end.cep)}`) : null),
      r.substituicao?.chave ? linha('Substitui', `NFS-e nº ${r.substituicao.nNfse || '—'}: ao emitir esta, a Receita cancela a original.`) : null,
      linha('Serviço (lista nacional)', nota.servicoNacional ? `${codigoServico(nota.servicoNacional.codigo)} — ${nota.servicoNacional.descricao}` : '—'),
      linha('Descrição na nota', h('span', { style: 'white-space:pre-wrap;font-weight:400' }, r.descricao || '—')),
      linha('Competência', data(r.competencia)),
      linha('Local da prestação', nota.localPrestacao ? `${nota.localPrestacao.nome} - ${nota.localPrestacao.uf}` : '—'),
      nota.servicoNacional?.grupoExigido === 'obra' ? linha('Obra', textoObra(r.obra)) : null,
      // Serviço sobre imóvel no Presumido/Real: o imóvel vai no grupo IBS/CBS (E0932).
      validacao.exigencias?.ibscbs?.grupo?.imovel || validacao.erros?.some((e) => e.campo === 'imovel') ? linha('Imóvel (IBS/CBS)', textoObra(r.obra)) : null,
      linha('Tributação', ...textoTributacao(perfil.perfil, r, validacao.exigencias, nota.valor)),
      r.cTribMun ? linha('Código municipal', r.cTribMun) : null,
      r.cNBS ? linha('Código NBS', r.cNBS) : null)),
    // Fora do rodapé: o caminho alternativo, no fim do conteúdo.
    semCertificado ? null : assistida,
    !pode ? h('p', { class: 'suave centro' }, 'O rascunho continua salvo. Nada foi enviado à Receita.') : null,
    // No rodapé fixo, só a ação principal desta tela.
    h('div', { class: 'rodape-fixo' }, semCertificado ? assistida : botao));

  botao.addEventListener('click', async () => {
    conferirContexto(ctx);
    botao.disabled = true;
    limparAvisoErro(); // a recusa da tentativa anterior não fica por cima desta
    const espera = h('div', { role: 'alert', 'aria-busy': 'true', tabindex: '-1' }, carregando('Enviando para a Receita… Não feche o aplicativo.'));
    corpo.replaceChildren(espera);
    espera.focus({ preventScroll: true }); // o botão saiu da tela: o foco não cai no topo da página
    estado.emitindo = true; // até a resposta da Receita, o app não troca de empresa
    try {
      const res = await api('POST', `/api/notas/${id}/emitir`, { versao: nota.versao, revisao: validacao.revisao });
      conferirContexto(ctx);
      estado.ultimoResultado = res.nota;
      if (res.nota.situacao !== 'rascunho' && res.nota.situacao !== 'rejeitada') await removerLocal(id);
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

  return { titulo: 'Revisão', tarefa: true, voltar: true, aba: 'emitir', node: corpo };
}
