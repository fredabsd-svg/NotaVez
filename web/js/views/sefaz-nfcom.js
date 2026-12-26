// NFCom (modelo 62): internet e telefonia. Formulário, produtos e configuração; o resto é comum (sefaz.js).
import { h, campo, folha, moeda, data, buscaComSugestoes, semAcento, aviso, mascaraDocumento } from '../ui.js';
import { api } from '../api.js';
import { municipioPorCodigo } from '../store.js';
import { camposEndereco, comPrefixo, decimalDigitado, paraDigitar } from './sefaz.js';

// Classificações (cClass) da tabela do portal da NFCom que o app emite.
const CLASSES = [
  ['0100101', 'Assinatura de serviços de telefonia'], ['0100201', 'Assinatura de serviços de comunicação de dados'],
  ['0100301', 'Assinatura de serviços de TV por Assinatura'], ['0100401', 'Assinatura de serviços de comunicação multimídia'],
  ['0200101', 'Habilitação de serviços de telefonia'], ['0200201', 'Habilitação de serviços de comunicação de dados'],
  ['0200301', 'Habilitação de TV por Assinatura'], ['0300101', 'Serviço Medido - Chamadas locais'],
  ['0300102', 'Serviço Medido - Chamadas longa distância nacional'], ['0300103', 'Serviço Medido - Chamadas longa distância internacionais'],
  ['0300104', 'Serviço Medido - Chamadas originadas em Roaming'], ['0300105', 'Serviço Medido - Chamadas recebidas em Roaming'],
  ['0300106', 'Serviço Medido - Adicional de chamada'], ['0300107', 'Serviço Medido - Números Especiais (0300/0500/0600/0800/etc.)'],
  ['0300108', 'Serviço Medido - Mensagem SMS'], ['0300109', 'Serviço Medido - Mensagem MMS'],
  ['0300201', 'Serviço Medido - Comunicação de dados'], ['0300301', 'Serviço Medido - Pay-per-view (programação TV)'],
  ['0300401', 'Serviço Medido - Comunicação multimidia'], ['0400101', 'Serviço Não Medido - Telefonia'],
  ['0400201', 'Serviço Não Medido - Comunicação de dados'], ['0400301', 'Serviço Não Medido - TV por Assinatura'],
  ['0400401', 'Serviço Não Medido - Provimento à internet'], ['0400501', 'Serviço Não Medido - Comunicação multimídia'],
  ['0450101', 'Serviços Combinados (dados, voz, mensagens e outros)'], ['0600101', 'Facilidades Adicionais (identificador, caixa postal, não-perturbe, etc)'],
  ['0600201', 'Streaming de vídeo e audio'], ['0600301', 'Serviço de Rastreamento'],
  ['0600401', 'Veiculação de publicidade e propaganda em qualquer meio'], ['0600402', 'Veiculação de publicidade por rádio e TV de recepção livre e gratuita'],
  ['0600501', 'Outros Serviços (substituição de número, troca de aparelho, instalação, software, visita técnica, etc.)'], ['0600601', 'Outros serviços de valor adicionado'],
  ['0700101', 'Interconexão'], ['0700201', 'Roaming'],
  ['0700301', 'Exploração Industrial de Linha Dedicada - EILD'], ['0700401', 'Lançamento de ICMS proporcional às saídas isentas, não tributadas ou com redução de base de cálculo (§ 1º, Cláusula terceira, Convênio ICMS 17/2013)'],
  ['0700501', 'Lançamento de ICMS proporcional às cessões de meio destinadas a consumo próprio (§ 1º Cláusula terceira, Convênio ICMS 17/2013)'], ['0700601', 'Lançamento de ICMS complementar, na condição de responsável tributário'],
  ['0800101', 'Aparelho telefônico'], ['0800201', 'Aparelho Identificador de chamadas'],
  ['0800301', 'Modem'], ['0800401', 'Rack'],
  ['0800501', 'Sala/Recinto'], ['0800601', 'Roteador'],
  ['0800701', 'Servidor'], ['0800801', 'Multiplexador'],
  ['0800901', 'Decodificador/Conversor'], ['0801001', 'Outros equipamentos'],
  ['0801101', 'Fibra apagada'], ['0801201', 'Capacidade Satelital'],
  ['0801301', 'Antenas'], ['0801401', 'Dutos e Postes'],
  ['1000101', 'Cobrança de seguros'], ['1000201', 'Cobrança de parcelamento'],
  ['1000301', 'Cobrança de juros de mora'], ['1000401', 'Cobrança de multa de mora'],
  ['1000402', 'Cobrança de multa por descumprimento de contrato (fidelização)'], ['1000501', 'Cobrança de conta de meses anteriores'],
  ['1000601', 'Correção monetária'], ['1000701', 'Taxas'],
  ['1000801', 'Adiantamento relativo a serviços de comunicação por radiodifusão de recepção livre e gratuita'], ['1000901', 'Cobrança por venda de mercadorias'],
  ['5900101', 'Dedução relativa a impugnação de serviços'], ['5900201', 'Dedução referente ajuste de conta'],
  ['5900301', 'Dedução relativa à multa pela interrupção de fornecimento'], ['5900401', 'Dedução por pagamento em duplicidade'],
  ['5900501', 'Outras deduções'],
];
const nomeClasse = (c) => { const x = CLASSES.find(([k]) => k === c); return x ? `${x[0]} - ${x[1]}` : ''; };

const TIPOS_ASSINANTE = [['3', 'Residencial ou pessoa física'], ['1', 'Comercial'], ['2', 'Industrial'], ['4', 'Produtor rural'], ['5', 'Órgão público estadual'], ['6', 'Prestador de telecomunicação'], ['7', 'Missão diplomática'], ['8', 'Igreja ou templo'], ['99', 'Outros']];
const TIPOS_SERVICO = [['4', 'Acesso à internet'], ['5', 'Multimídia (SCM)'], ['1', 'Telefonia'], ['2', 'Comunicação de dados'], ['3', 'TV por assinatura'], ['6', 'Outros'], ['7', 'Vários']];
const CONTRIBUINTE = [['9', 'Não (o comum)'], ['1', 'Sim, tem inscrição estadual'], ['2', 'Sim, mas é isento de inscrição']];
const ATIVIDADES = [['', 'Decidir pelo tipo de assinante'], ['comercio', 'Comércio'], ['industria', 'Indústria'], ['comunicacao', 'Telecomunicação'], ['transporte', 'Transporte'], ['energia', 'Energia elétrica'], ['rural', 'Produtor rural']];
const UNIDADES = [['4', 'Unidade'], ['1', 'Minutos'], ['2', 'MB'], ['3', 'GB']];
const CST_ICMS = [['', 'Escolha'], ['00', '00 - Tributado integralmente'], ['20', '20 - Base reduzida'], ['40', '40 - Isento'], ['41', '41 - Não tributado'], ['51', '51 - Diferido'], ['90', '90 - Outros']];
const CST_FEDERAL = [['', 'Escolha'], ['01', '01 - Alíquota básica'], ['02', '02 - Alíquota diferenciada'], ['06', '06 - Alíquota zero'], ['07', '07 - Isenta'], ['08', '08 - Sem incidência'], ['09', '09 - Suspensa'], ['49', '49 - Outras']];

const normal = (emitente) => emitente?.crt === '2' || emitente?.crt === '3';
const centavos = (v) => Math.round(Number(v || 0) * 100);
const subtotal = (i) => (Math.round(centavos(i.preco) * Number(i.quantidade || 0)) - centavos(i.desconto)) / 100;
const total = (itens) => itens.reduce((s, i) => s + (String(i.cClass).startsWith('59') ? -1 : 1) * Math.round((subtotal(i) || 0) * 100), 0) / 100;
const texto = (c) => c.entrada.value.trim();
const marcar = (rotulo, marcado) => {
  const caixa = h('input', { type: 'checkbox', checked: marcado });
  return { caixa, no: h('label', { class: 'caixa' }, caixa, h('span', {}, rotulo)) };
};
const mais = (titulo, aberto, ...nos) => h('details', { open: aberto }, h('summary', {}, titulo), ...nos);

// ----------------------------------------------------------------- classificação e tributação (item e produto)
function campoClasse(valor) {
  let codigo = valor || '';
  const c = buscaComSugestoes({ rotulo: 'Classificação (cClass)', ajuda: 'Digite o nome ou o código. Internet por mensalidade costuma ser 0100401; locação de roteador, 0800601. Confirme com o contador.', valorInicial: nomeClasse(codigo),
    buscar: async (q) => { const t = semAcento(q).trim(); return t.length < 2 ? [] : CLASSES.filter(([k, n]) => k.startsWith(t) || semAcento(n).includes(t)).slice(0, 20); },
    formatar: ([k, n]) => `${k} - ${n}`, aoEscolher: ([k], alvo) => { codigo = k; alvo.entrada.value = nomeClasse(k); } });
  c.entrada.addEventListener('input', () => { const d = c.entrada.value.trim(); codigo = /^\d{7}$/.test(d) ? d : ''; });
  return { no: c, ler: () => codigo };
}
function camposIcms(icms = {}) {
  const cst = campo({ rotulo: 'Situação do ICMS (CST)', valor: icms.cst || '', opcoes: CST_ICMS, ajuda: 'Depende do estado e da empresa: pergunte ao contador.' });
  const aliquota = campo({ rotulo: 'Alíquota do ICMS (%)', valor: paraDigitar(icms.aliquota, 0), atributos: { inputmode: 'decimal', maxlength: 7 } });
  const reducao = campo({ rotulo: 'Redução da base (%)', ajuda: 'Só para CST 20.', valor: paraDigitar(icms.reducao, 0), atributos: { inputmode: 'decimal', maxlength: 7 } });
  const cBenef = campo({ rotulo: 'Código de benefício', ajuda: 'Só se o estado exigir (8 ou 10 caracteres).', valor: icms.cBenef || '', atributos: { maxlength: 10 } });
  const fcp = campo({ rotulo: 'Fundo de pobreza, FCP (%)', ajuda: 'Só em estados que cobram.', valor: paraDigitar(icms.fcp, 0), atributos: { inputmode: 'decimal', maxlength: 7 } });
  return { nos: [cst, h('div', { class: 'linha' }, aliquota, reducao), h('div', { class: 'linha' }, cBenef, fcp)], campos: { 'icms.cst': cst, 'icms.aliquota': aliquota, 'icms.reducao': reducao, 'icms.cBenef': cBenef, 'icms.fcp': fcp },
    ler: () => ({ cst: cst.entrada.value, aliquota: decimalDigitado(aliquota.entrada.value), reducao: decimalDigitado(reducao.entrada.value), cBenef: texto(cBenef), fcp: decimalDigitado(fcp.entrada.value) }) };
}

// Um plano ou serviço: os mesmos campos no cadastro e na nota.
function camposItem(i, emitente, { naNota }) {
  const codigo = campo({ rotulo: 'Código', ajuda: 'Um código seu, para achar depois.', valor: i.codigo || '', atributos: { maxlength: 60 } });
  const descricao = campo({ rotulo: 'Descrição', ajuda: 'É o que aparece na fatura.', valor: i.descricao || '', atributos: { maxlength: 120 } });
  const preco = campo({ rotulo: 'Preço (R$)', valor: paraDigitar(i.preco), atributos: { inputmode: 'decimal', maxlength: 14 } });
  const classe = campoClasse(i.cClass);
  const telecom = marcar('É telecomunicação (paga ICMS)', i.telecom !== false);
  const ajudaTelecom = h('p', { class: 'suave' }, 'Desmarque para locação de equipamento, streaming, antivírus e outros serviços que não são de comunicação: eles entram na fatura sem ICMS.');
  const unidade = campo({ rotulo: 'Unidade', valor: i.unidade || '4', opcoes: UNIDADES });
  const quantidade = naNota ? campo({ rotulo: 'Quantidade', valor: paraDigitar(i.quantidade || '1', 0), atributos: { inputmode: 'decimal', maxlength: 10 } }) : null;
  const desconto = naNota ? campo({ rotulo: 'Desconto (R$)', valor: paraDigitar(i.desconto), atributos: { inputmode: 'decimal', maxlength: 14 } }) : null;
  const icms = normal(emitente) ? camposIcms(i.icms) : null;
  const blocoIcms = icms ? h('div', {}, icms.nos) : null;
  if (blocoIcms) { blocoIcms.hidden = !telecom.caixa.checked; telecom.caixa.addEventListener('change', () => { blocoIcms.hidden = !telecom.caixa.checked; }); }
  const campos = { codigo, descricao, preco, cClass: classe.no, ...(quantidade ? { quantidade, desconto } : {}), ...icms?.campos };
  const ler = () => ({ codigo: texto(codigo), descricao: texto(descricao), preco: decimalDigitado(preco.entrada.value), cClass: classe.ler(), telecom: telecom.caixa.checked, unidade: unidade.entrada.value,
    ...(quantidade ? { quantidade: decimalDigitado(quantidade.entrada.value), desconto: decimalDigitado(desconto.entrada.value) } : {}),
    icms: icms ? icms.ler() : i.icms || {} });
  return { codigo, descricao, preco, quantidade, desconto, unidade, classe: classe.no, telecom: telecom.no, ajudaTelecom, blocoIcms, campos, ler };
}

export default {
  codigo: '62', nome: 'NFCom', nomeLongo: 'Nota Fiscal Fatura de Serviços de Comunicação Eletrônica', nomeLista: 'NFCom emitidas',
  paraQue: 'internet e telefonia',
  explicacao: 'Para provedores de internet e empresas de telefonia: a nota e a fatura de cada assinante, num documento só.',
  precisa: 'A empresa precisa ter inscrição estadual, certificado A1, credenciamento de NFCom na SEFAZ do estado e, para internet (SCM), autorização da Anatel. MEI não emite.',
  rotuloDestinatario: 'Assinante', semDestinatario: 'Sem assinante', rotuloValor: 'Total da fatura', verPdf: 'Ver DANFE-COM',
  sobreCancelar: 'A NFCom pode ser cancelada até 120 horas (5 dias) depois do fim do mês em que foi autorizada.',

  novo: () => {
    const mes = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 7);
    const ultimo = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).getUTCDate();
    return { destinatario: { indIEDest: '9', endereco: {} }, assinante: { tipoServico: '4' }, itens: [], fatura: { competencia: mes, periodoInicio: `${mes}-01`, periodoFim: `${mes}-${ultimo}` }, informacoes: '' };
  },

  async configuracao(dados = {}, { emitente } = {}) {
    const percentual = (rotulo, chave, ajuda) => campo({ rotulo, ajuda, valor: paraDigitar(dados[chave], 0), atributos: { inputmode: 'decimal', maxlength: 7 } });
    const pisCst = campo({ rotulo: 'Situação do PIS (CST)', valor: dados.pisCst || '', opcoes: CST_FEDERAL, ajuda: 'O comum em telecomunicação é 01.' });
    const pisAliquota = percentual('Alíquota do PIS (%)', 'pisAliquota', 'Costuma ser 0,65. Confirme com o contador.');
    const cofinsCst = campo({ rotulo: 'Situação da Cofins (CST)', valor: dados.cofinsCst || '', opcoes: CST_FEDERAL, ajuda: 'O comum em telecomunicação é 01.' });
    const cofinsAliquota = percentual('Alíquota da Cofins (%)', 'cofinsAliquota', 'Costuma ser 3. Confirme com o contador.');
    const baseSemIcms = campo({ rotulo: 'O ICMS sai da base do PIS e da Cofins?', valor: dados.baseSemIcms || '', opcoes: [['', 'Escolha'], ['sim', 'Sim'], ['nao', 'Não']], ajuda: 'Em regra sim (decisão do STF). Depende do contador.' });
    const fust = percentual('FUST (%)', 'fust', 'Costuma ser 1. Se não paga, escreva 0.');
    const funttel = percentual('FUNTTEL (%)', 'funttel', 'Costuma ser 0,5. Se não paga, escreva 0.');
    const campos = { pisCst, pisAliquota, cofinsCst, cofinsAliquota, baseSemIcms, fust, funttel };
    return {
      nos: [h('p', { class: 'suave' }, 'No Simples Nacional não há nada a preencher aqui: os tributos vão no DAS.'),
        mais('Tributos federais (só para o regime normal)', emitente?.crt === '3', h('div', { class: 'linha' }, pisCst, pisAliquota), h('div', { class: 'linha' }, cofinsCst, cofinsAliquota), baseSemIcms, h('div', { class: 'linha' }, fust, funttel))],
      campos,
      ler: () => ({ pisCst: pisCst.entrada.value, pisAliquota: decimalDigitado(pisAliquota.entrada.value), cofinsCst: cofinsCst.entrada.value, cofinsAliquota: decimalDigitado(cofinsAliquota.entrada.value),
        baseSemIcms: baseSemIcms.entrada.value, fust: decimalDigitado(fust.entrada.value), funttel: decimalDigitado(funttel.entrada.value) }),
    };
  },

  async formulario(rascunho, { emitente, produtos = [], aoMudar }) {
    const d = rascunho.destinatario || {}; const a = rascunho.assinante || {}; const f = rascunho.fatura || {};
    let ultimo = '';
    const conferir = () => { const s = JSON.stringify(ler()); if (s !== ultimo) { ultimo = s; aoMudar(); } };

    // Assinante
    let clienteId = d.clienteId || '';
    const documento = campo({ rotulo: 'CPF ou CNPJ', valor: d.documento || '', atributos: { maxlength: 18, autocomplete: 'off' } });
    const nome = campo({ rotulo: 'Nome ou razão social', valor: d.nome || '', atributos: { maxlength: 60 } });
    const email = campo({ rotulo: 'E-mail', tipo: 'email', valor: d.email || '', atributos: { maxlength: 60 } });
    const fone = campo({ rotulo: 'Telefone', tipo: 'tel', valor: d.fone || '', atributos: { maxlength: 15 } });
    const indIEDest = campo({ rotulo: 'É contribuinte de ICMS?', ajuda: 'Só empresas. Pessoa física é sempre "não".', valor: d.indIEDest || '9', opcoes: CONTRIBUINTE });
    const ie = campo({ rotulo: 'Inscrição estadual do cliente', valor: d.ie || '', atributos: { maxlength: 14 } });
    const atividade = campo({ rotulo: 'Atividade do cliente', ajuda: 'Define o CFOP de quem é contribuinte.', valor: d.atividade || '', opcoes: ATIVIDADES });
    const blocoIe = h('div', {}, ie);
    const ajustarIe = () => { blocoIe.hidden = indIEDest.entrada.value !== '1'; atividade.hidden = indIEDest.entrada.value === '9'; };
    indIEDest.entrada.addEventListener('change', ajustarIe);
    ajustarIe();
    let end = await camposEndereco(d.endereco || {});
    const blocoEndereco = h('div', {}, end.nos);
    const cliente = buscaComSugestoes({ rotulo: 'Buscar nos seus clientes', ajuda: 'Opcional: preenche os dados abaixo.', buscar: async (q) => (q.trim().length < 2 ? [] : (await api('GET', `/api/clientes?q=${encodeURIComponent(q.trim())}`)).clientes),
      formatar: (c) => `${c.nome} (${c.documentoExibicao})`,
      aoEscolher: async (c, alvo) => {
        try {
          const { cliente: x } = await api('GET', `/api/clientes/${encodeURIComponent(c.id)}`);
          clienteId = x.id; alvo.entrada.value = x.nome;
          documento.entrada.value = x.documento; nome.entrada.value = x.nome.slice(0, 60); email.entrada.value = x.email || ''; fone.entrada.value = x.fone || '';
          if (x.endereco) { end = await camposEndereco(x.endereco); blocoEndereco.replaceChildren(...end.nos); }
          conferir();
        } catch (e) { aviso(e.message); }
      } });

    // Contrato
    const codigoAssinante = campo({ rotulo: 'Código do assinante', ajuda: 'O número do cliente no seu controle.', valor: a.codigo || '', atributos: { maxlength: 30 } });
    const contrato = campo({ rotulo: 'Número do contrato', valor: a.contrato || '', atributos: { maxlength: 20 } });
    const contratoInicio = campo({ rotulo: 'Início do contrato', tipo: 'date', valor: a.contratoInicio || '' });
    const contratoFim = campo({ rotulo: 'Fim do contrato', ajuda: 'Se houver.', tipo: 'date', valor: a.contratoFim || '' });
    const tipo = campo({ rotulo: 'Tipo de assinante', valor: a.tipo || '', opcoes: [['', 'Decidir pelo documento'], ...TIPOS_ASSINANTE] });
    const tipoServico = campo({ rotulo: 'Tipo de serviço', valor: a.tipoServico || '4', opcoes: TIPOS_SERVICO });
    const terminal = campo({ rotulo: 'Telefone do contrato', ajuda: 'Se houver linha ligada ao contrato, com DDD.', tipo: 'tel', valor: a.terminal || '', atributos: { maxlength: 15 } });

    // Planos e serviços
    const lista = h('div', {});
    let itens = [];
    const redesenhar = () => {
      lista.replaceChildren(...itens.map((x, n) => h('section', { 'aria-label': `Item ${n + 1}` },
        h('div', { class: 'linha' }, h('h3', {}, `Item ${n + 1}`), h('button', { class: 'btn btn-pequeno btn-texto', type: 'button', 'aria-label': `Remover o item ${n + 1}`,
          onclick: () => { itens.splice(n, 1); redesenhar(); conferir(); } }, 'Remover')),
        x.descricao, h('div', { class: 'linha' }, x.quantidade, x.preco),
        mais('Classificação, desconto e impostos', !x.ler().cClass, x.classe, x.telecom, x.ajudaTelecom, x.blocoIcms, h('div', { class: 'linha' }, x.codigo, x.unidade), x.desconto))));
    };
    const incluir = (i) => { itens.push(camposItem(i, emitente, { naNota: true })); redesenhar(); };
    for (const i of rascunho.itens || []) incluir(i);
    const escolher = produtos.length ? campo({ rotulo: 'Incluir um plano cadastrado', valor: '', opcoes: [['', 'Escolha'], ...produtos.map((p) => [p.id, `${p.descricao}${p.preco ? ` - ${moeda(p.preco)}` : ''}`])] }) : null;
    escolher?.entrada.addEventListener('change', () => {
      const p = produtos.find((x) => x.id === escolher.entrada.value);
      if (p) { incluir({ ...p, quantidade: '1' }); escolher.entrada.value = ''; conferir(); }
    });
    const emBranco = h('button', { class: 'btn btn-pequeno', type: 'button', onclick: () => { incluir({ cClass: '0100401', telecom: true, quantidade: '1' }); conferir(); } }, produtos.length ? 'Incluir item sem cadastro' : 'Incluir plano ou serviço');

    // Fatura
    const competencia = campo({ rotulo: 'Mês de referência', tipo: 'month', valor: f.competencia || '' });
    const vencimento = campo({ rotulo: 'Vencimento', tipo: 'date', valor: f.vencimento || '' });
    const semBoleto = marcar('Sem boleto ou já paga', f.semBoleto === true);
    const linhaDigitavel = campo({ rotulo: 'Linha digitável do boleto', ajuda: 'Os 47 ou 48 números do boleto. Pode colar com pontos e espaços.', valor: f.linhaDigitavel || '', atributos: { inputmode: 'numeric', maxlength: 70, autocomplete: 'off' } });
    const formaQuitacao = campo({ rotulo: 'Como é paga', ajuda: 'Ex.: débito automático, cartão, Pix já recebido.', valor: f.formaQuitacao || '', atributos: { maxlength: 100 } });
    const ajustarBoleto = () => { linhaDigitavel.hidden = semBoleto.caixa.checked; formaQuitacao.hidden = !semBoleto.caixa.checked; };
    semBoleto.caixa.addEventListener('change', ajustarBoleto);
    ajustarBoleto();
    const periodoInicio = campo({ rotulo: 'Uso de', tipo: 'date', valor: f.periodoInicio || '' });
    const periodoFim = campo({ rotulo: 'Uso até', tipo: 'date', valor: f.periodoFim || '' });
    const pix = campo({ rotulo: 'Pix copia e cola', ajuda: 'Opcional. Cole o código da cobrança: sai com QR Code na fatura.', area: true, valor: f.pix || '', atributos: { maxlength: 2000, rows: 3 } });
    const informacoes = campo({ rotulo: 'Mensagem na fatura', ajuda: 'Opcional.', area: true, valor: rascunho.informacoes || '', atributos: { maxlength: 2000, rows: 3 } });

    function ler() {
      return {
        destinatario: { clienteId, documento: texto(documento), nome: texto(nome), email: texto(email), fone: texto(fone), indIEDest: indIEDest.entrada.value, ie: texto(ie), atividade: atividade.entrada.value, endereco: end.ler() },
        assinante: { codigo: texto(codigoAssinante), tipo: tipo.entrada.value, tipoServico: tipoServico.entrada.value, contrato: texto(contrato), contratoInicio: contratoInicio.entrada.value, contratoFim: contratoFim.entrada.value, terminal: texto(terminal) },
        itens: itens.map((x) => x.ler()),
        fatura: { competencia: competencia.entrada.value, vencimento: vencimento.entrada.value, periodoInicio: periodoInicio.entrada.value, periodoFim: periodoFim.entrada.value, semBoleto: semBoleto.caixa.checked,
          linhaDigitavel: texto(linhaDigitavel), formaQuitacao: texto(formaQuitacao), pix: texto(pix) },
        informacoes: texto(informacoes),
      };
    }

    const node = h('div', {},
      folha({ titulo: 'Assinante' }, h('div', { class: 'folha-corpo' }, cliente, documento, nome, blocoEndereco, mais('Contato e inscrição estadual', (d.indIEDest || '9') !== '9', h('div', { class: 'linha' }, email, fone), indIEDest, blocoIe, atividade))),
      folha({ titulo: 'Contrato' }, h('div', { class: 'folha-corpo' }, h('div', { class: 'linha' }, codigoAssinante, contrato), contratoInicio, mais('Mais sobre o contrato', false, tipo, tipoServico, terminal, contratoFim))),
      folha({ titulo: 'Planos e serviços' }, h('div', { class: 'folha-corpo' }, lista, escolher, emBranco)),
      folha({ titulo: 'Fatura' }, h('div', { class: 'folha-corpo' }, h('div', { class: 'linha' }, competencia, vencimento), semBoleto.no, linhaDigitavel, formaQuitacao,
        mais('Período de uso, Pix e mensagem', false, h('div', { class: 'linha' }, periodoInicio, periodoFim), pix, informacoes))));
    ultimo = JSON.stringify(ler());
    // 'focusout' e 'click' pegam o que é preenchido pelo app (CEP, lista de cidades, cliente).
    for (const ev of ['input', 'change', 'focusout', 'click']) node.addEventListener(ev, conferir);

    const campos = () => ({
      'destinatario.documento': documento, 'destinatario.nome': nome, 'destinatario.email': email, 'destinatario.fone': fone, 'destinatario.indIEDest': indIEDest, 'destinatario.ie': ie,
      ...comPrefixo('destinatario.endereco', end.campos),
      'assinante.codigo': codigoAssinante, 'assinante.contrato': contrato, 'assinante.contratoInicio': contratoInicio, 'assinante.contratoFim': contratoFim, 'assinante.terminal': terminal,
      ...Object.assign({}, ...itens.map((x, n) => comPrefixo(`itens.${n}`, x.campos))),
      'fatura.competencia': competencia, 'fatura.vencimento': vencimento, 'fatura.periodoInicio': periodoInicio, 'fatura.periodoFim': periodoFim, 'fatura.linhaDigitavel': linhaDigitavel,
      'fatura.formaQuitacao': formaQuitacao, 'fatura.pix': pix, informacoes,
    });
    return { node, campos, ler };
  },

  resumo(r) {
    const d = r.destinatario || {}; const a = r.assinante || {}; const f = r.fatura || {}; const e = d.endereco || {};
    const par = (rotulo, valor) => (valor ? h('div', {}, h('dt', {}, rotulo), h('dd', {}, valor)) : null);
    const imposto = (i) => {
      if (!i.telecom) return 'fora do ICMS (documento próprio)';
      const t = i.icms || {};
      return t.cst ? `ICMS CST ${t.cst}${t.aliquota ? `, ${paraDigitar(t.aliquota, 0)}%` : ''}${t.reducao ? `, base reduzida em ${paraDigitar(t.reducao, 0)}%` : ''}${t.cBenef ? `, benefício ${t.cBenef}` : ''}${t.fcp ? `, FCP ${paraDigitar(t.fcp, 0)}%` : ''}` : 'telecomunicação';
    };
    const cidade = h('span', {});
    if (e.municipioIbge) municipioPorCodigo(e.municipioIbge).then((m) => { if (m) cidade.textContent = `, ${m.nome}/${m.uf}`; }, () => {});
    return [
      h('dl', { class: 'registro' },
        par('Assinante', `${d.nome || '—'}${d.documento ? ` · ${mascaraDocumento(d.documento)}` : ''}`),
        par('Endereço', [[e.logradouro, e.numero, e.complemento, e.bairro].filter(Boolean).join(', '), cidade, e.cep ? `, CEP ${e.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : '']),
        par('Inscrição estadual', d.indIEDest === '1' ? d.ie : d.indIEDest === '2' ? 'Isento' : ''),
        par('Código do assinante', a.codigo),
        par('Contrato', a.contrato ? `${a.contrato}${a.contratoInicio ? `, desde ${data(a.contratoInicio)}` : ''}${a.contratoFim ? ` até ${data(a.contratoFim)}` : ''}` : ''),
        par('Tipo', [TIPOS_ASSINANTE.find(([k]) => k === a.tipo)?.[1], TIPOS_SERVICO.find(([k]) => k === a.tipoServico)?.[1]].filter(Boolean).join(' · ')),
        par('Telefone do contrato', a.terminal),
        par('Mês de referência', f.competencia ? f.competencia.split('-').reverse().join('/') : ''),
        par('Vencimento', f.vencimento ? data(f.vencimento) : ''),
        par('Período de uso', f.periodoInicio ? `${data(f.periodoInicio)} a ${data(f.periodoFim)}` : ''),
        par('Boleto', f.semBoleto ? `Sem boleto: ${f.formaQuitacao || ''}` : f.linhaDigitavel),
        par('Pix', f.pix ? 'Com Pix copia e cola' : ''),
        par('Mensagem', r.informacoes)),
      h('ul', { class: 'lista-simples' }, (r.itens || []).map((i) => h('li', {}, h('strong', {}, i.descricao || 'Item sem descrição'),
        ` — ${paraDigitar(i.quantidade, 0)} × ${moeda(i.preco)}${i.desconto ? `, desconto ${moeda(i.desconto)}` : ''} = ${moeda(subtotal(i))}`,
        h('span', { class: 'nota-sub' }, `cClass ${i.cClass || '—'} · ${imposto(i)}`)))),
      h('p', { class: 'suave' }, `Soma dos itens: ${moeda(total(r.itens || []))}. O CFOP e os demais tributos são calculados pelo app com a configuração da empresa.`),
    ];
  },

  produtos: 'Planos e serviços', novoProduto: 'Novo plano ou serviço',
  textoProdutos: 'Cadastre os planos uma vez (internet, telefonia, locação) e escolha na hora de emitir.',
  colunaProduto: { rotulo: 'cClass', valor: (p) => p.cClass },
  produtoNovo: () => ({ codigo: '', descricao: '', cClass: '0100401', telecom: true, unidade: '4', preco: '', icms: {} }),
  async formularioProduto(p, { emitente } = {}) {
    const x = camposItem(p, emitente, { naNota: false });
    return { nos: [x.codigo, x.descricao, x.classe, x.telecom, x.ajudaTelecom, x.blocoIcms, h('div', { class: 'linha' }, x.preco, x.unidade)].filter(Boolean), campos: x.campos, ler: x.ler };
  },
};
