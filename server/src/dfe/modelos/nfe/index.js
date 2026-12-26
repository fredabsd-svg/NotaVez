// NF-e (modelo 55): venda e outras saídas de mercadoria, devolução de compra e devolução de venda (entrada própria).
import { readFileSync } from 'node:fs';
import { esc } from '../../transporte.js';
import { brl, ibsCbs, linhas, pct } from '../../previa.js';
import { dataHoraNaUf } from '../../chave.js';
import { lerDocumento } from '../../../util/documentos.js';
import { gerarDanfeNfe } from '../../../nfe/danfe/index.js';
import nfce, { EXPLICACOES, lerProtocolado, pedido, semDeclaracao } from '../nfce/index.js';
import { antesDaVirada, reais, simples } from '../nfce/calculo.js';
import { NS } from '../nfce/xml.js';
import { avisos, normalizar, normalizarConfig, normalizarProduto, validar, validarConfig, validarProduto } from './dados.js';
import { calcular } from './calculo.js';
import { montar, naturezaDe } from './xml.js';

const enderecos = JSON.parse(readFileSync(new URL('./enderecos.json', import.meta.url), 'utf8'));
const enderecoDe = (uf, ambiente, servico) => enderecos.autorizadoras[enderecos.ufs[uf]]?.[ambiente === 'producao' ? 'producao' : 'homologacao']?.[servico] ?? null;

// Texto exigido pela SEFAZ, letra por letra (MOC 7.0, tabela 5-39).
const CONDICAO_CCE = 'A Carta de Correcao e disciplinada pelo paragrafo 1o-A do art. 7o do Convenio S/N, de 15 de dezembro de 1970 e pode ser utilizada para regularizacao de erro ocorrido na emissao de documento fiscal, desde que o erro nao esteja relacionado com: '
  + 'I - as variaveis que determinam o valor do imposto tais como: base de calculo, aliquota, diferenca de preco, quantidade, valor da operacao ou da prestacao; II - a correcao de dados cadastrais que implique mudanca do remetente ou do destinatario; III - a data de emissao ou de saida.';

const AJUDA = {
  ...EXPLICACOES,
  203: 'A empresa ainda não está credenciada para emitir NF-e nesta SEFAZ. Peça o credenciamento.',
  228: 'A data de emissão ficou antiga. Emita de novo.',
  232: 'O cliente tem inscrição estadual: marque "É contribuinte" e informe o número.',
  233: 'A inscrição estadual do cliente não está no cadastro da SEFAZ. Confira com ele.',
  234: 'A inscrição estadual informada não é deste CNPJ. Confira com o cliente.',
  327: 'Na devolução, o CFOP precisa ser de devolução (5202, 6202, 5411...).',
  328: 'Este CFOP é de devolução. Escolha a operação "Devolução".',
  501: 'O prazo de 24 horas para cancelar terminou. Para desfazer a venda, faça a nota de devolução ou fale com o contador.',
  528: 'O valor do ICMS não bate com base e alíquota. Chame o suporte.',
  594: 'A nota já tem o máximo de 20 cartas de correção.',
  600: 'Para cliente sem inscrição estadual, use CSOSN 102, 103, 300, 400 ou 500.',
  693: 'A alíquota do ICMS passa da permitida entre estes estados. Confira a origem do produto.',
  694: 'Faltou o diferencial de alíquota (DIFAL). Confira se o cliente é contribuinte e a alíquota do destino.',
  696: 'Cliente que não é contribuinte é sempre consumidor final.',
  704: undefined, 725: undefined, 750: undefined, 781: undefined, 383: undefined, 384: undefined, 395: undefined, 407: undefined, 373: undefined,
  805: 'O estado do cliente não aceita "isento de inscrição". Escolha "Não é contribuinte" ou informe a inscrição.',
  806: 'Falta o CEST do produto com substituição tributária.',
  906: 'O estado exige os valores do ICMS retido na compra, que o app ainda não informa. Fale com o contador.',
  938: 'O estado exige os valores do ICMS retido na compra, que o app ainda não informa. Fale com o contador.',
};

function evento({ chave, tipo, sequencia, detalhe }, ctx, assinar) {
  const xml = `<evento xmlns="${NS}" versao="1.00"><infEvento Id="ID${tipo}${chave}${String(sequencia).padStart(2, '0')}"><cOrgao>${chave.slice(0, 2)}</cOrgao><tpAmb>${ctx.ambiente === 'producao' ? 1 : 2}</tpAmb>`
    + `<CNPJ>${chave.slice(6, 20)}</CNPJ><chNFe>${chave}</chNFe><dhEvento>${ctx.emissao}</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>${sequencia}</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00">${detalhe}</detEvento></infEvento></evento>`;
  const xmlEvento = semDeclaracao(assinar(xml, 'infEvento'));
  return { ...pedido('evento', `<envEvento xmlns="${NS}" versao="1.00"><idLote>1</idLote>${xmlEvento}</envEvento>`), xmlEvento };
}

export default {
  ...nfce, // mesmos serviços, assinatura, respostas e esquema
  codigo: '55', nome: 'NF-e', nomeLongo: 'Nota Fiscal Eletrônica', elemento: 'infNFe',
  catalogo: '65', // o cadastro de produtos é um só, com a NFC-e
  configPadrao: () => normalizarConfig({}),
  normalizarConfig, validarConfig, normalizarProduto, validarProduto, normalizar, validar, avisos,

  resumo(r) {
    const doc = lerDocumento(r.destinatario.documento);
    // Sem o regime não dá para saber IPI e alíquotas; o total do rascunho não depende deles, exceto o IPI, que entra aqui.
    const { vNF } = calcular({ rascunho: r, emitente: { crt: '1' }, config: {}, data: '2026-12-31', uf: '' }).total;
    return { valor: reais(Math.max(0, vNF)), destinatario: r.destinatario.nome || doc ? { nome: r.destinatario.nome, documento: doc?.numero ?? '' } : null };
  },

  previa(ctx) {
    const data = dataHoraNaUf(ctx.uf, ctx.em).slice(0, 10); const { rascunho: r } = ctx; const { crt } = ctx.emitente;
    const c = calcular({ ...ctx, data }); const t = c.total;
    const distintos = (campo) => [...new Set(c.itens.map((i) => i[campo]).filter(Boolean))].join(', ');
    const aliquotas = [...new Set(c.itens.filter((i) => i.icms).map((i) => pct(i.icms.aliquota)))].join(', ');
    return linhas(['Natureza da operação', naturezaDe(r, c.operacao)], ['CFOP', distintos('cfop')], ['Destino', c.fora ? 'Outro estado' : 'Dentro do estado'],
      ['ICMS', simples(crt) ? `${crt === '4' ? 'MEI' : 'Simples Nacional'} (CSOSN ${distintos('csosn')})${t.vICMS ? `: destaque de ${brl(t.vICMS)}` : ': recolhido no DAS'}` : `Situação ${distintos('cst')}: ${brl(t.vICMS)} sobre ${brl(t.vBC)}${aliquotas ? ` (${aliquotas})` : ''}`],
      t.vCred ? ['Crédito de ICMS para o cliente', `${brl(t.vCred)} (${pct(ctx.config.creditoSimples)})`] : null,
      t.difal ? ['Diferencial de alíquota (DIFAL)', `${brl(t.vICMSUFDest)}${t.vFCPUFDest ? ` e FCP ${brl(t.vFCPUFDest)}` : ''}, a recolher para o estado do cliente`] : null,
      t.vIPI ? ['IPI', `${brl(t.vIPI)}, somado ao total`] : null, t.vIPIDevol ? ['IPI devolvido', `${brl(t.vIPIDevol)}, somado ao total`] : null,
      !simples(crt) && (t.vPIS || t.vCOFINS) ? ['PIS e Cofins', `${brl(t.vPIS)} e ${brl(t.vCOFINS)}`] : null,
      ...(t.rtc ? ibsCbs({ vIBSUF: t.vIBSUF, vIBSMun: t.vIBSMun, vCBS: t.vCBS, vBC: t.bcRtc }, !antesDaVirada(data)) : []),
      c.parcelas.lista.length ? ['Parcelas', c.parcelas.lista.map((p) => `${p.vencimento.split('-').reverse().join('/')}: ${brl(p.vValor)}`).join(' · ')] : null,
      ['Total da nota', brl(t.vNF)]);
  },

  montar,
  endereco: enderecoDe,
  prazoReenvioMs: 7 * 24 * 3600_000, // até 7 dias a SEFAZ autoriza sem ressalva
  explicar: (cStat) => AJUDA[cStat] ?? null,
  limiteCancelamento(autorizadoEm) { const t = Date.parse(autorizadoEm); return Number.isNaN(t) ? null : new Date(t + 24 * 3600_000); },
  pdf: gerarDanfeNfe,

  lerAutorizacao: (texto) => lerProtocolado(texto, 'retEnviNFe'),
  // Carta de correção: a mais nova substitui as anteriores; até 20 por nota.
  maximoCorrecoes: 20,
  pedidoCorrecao: ({ chave, sequencia, texto }, ctx, assinar) => evento({ chave, tipo: '110110', sequencia, detalhe: `<descEvento>Carta de Correcao</descEvento><xCorrecao>${esc(texto)}</xCorrecao><xCondUso>${CONDICAO_CCE}</xCondUso>` }, ctx, assinar),
};
