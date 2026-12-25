// Ferramentas que o assistente de IA usa para operar o emissor. Cada uma reaproveita as mesmas
// regras das telas (validação, máquina de estados da emissão, auditoria): a IA nunca fala direto
// com a Receita nem grava nada que a tela não gravaria. Toda empresa é conferida contra o dono.
import { rascunho as lerRascunho, cliente as lerCliente, valorDecimal } from '../util/entrada.js';
import { formatarDocumento, somenteDigitos, normalizarCnpj } from '../util/documentos.js';
import { ErroApp, naoEncontrado, invalido } from '../util/erros.js';
import { auditar } from '../security/auditoria.js';
import { hojeBrasilia } from '../fiscal/dps.js';
import { buscarMunicipios, buscarServicos, municipio, servicoNacional } from '../fiscal/tabelas.js';
import { opcoesIbsCbs, inicioObrigatoriedade } from '../fiscal/ibscbs.js';
import { escolherPacote } from '../fiscal/regras/index.js';
import { limiteReceitaMei } from '../fiscal/regras/mei-2026.js';
import { aliquotaSimples } from '../fiscal/regras/simples-servicos.js';
import { passoFeito } from './passos.js';
import { avisoDeSubstituicao } from './confirmacao.js';
import { resumoNota, comTomadorAtual, comServico, clonarNota, atualizarRascunhosDoCliente, naoCopiadoNoClone } from '../routes/notas.js';
import { perfilPublico, regimeDescricao, elegibilidadeDe, painelDe, certPublico, situacaoReceita, lerPerfil } from '../routes/perfil.js';
import { lerServico } from '../routes/servicos.js';

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const LIMITE_LISTA = 40;
const EMPRESAS_POR_PAGINA = 35;  // cabe no resultado que o modelo recebe (24.000 caracteres), mesmo com todas com aviso
const MAX_VARREDURA = 5000;      // notas lidas numa busca ou soma
const MAX_AGUARDANDO = 30;       // notas com o botão "Emitir agora" na mesma conversa (mesmo teto por minuto da emissão)

// ------------------------------------------------------------------ esquemas
const empresaId = { type: 'string', description: 'Id da empresa (veja listar_empresas). Omita para usar a empresa aberta no app.' };
const notaId = { type: 'string', description: 'Id interno da nota (o "id" devolvido por criar_rascunho, listar_notas etc.).' };
const endereco = {
  type: 'object', description: 'Endereço completo do cliente (obrigatório para CNPJ).',
  properties: {
    cep: { type: 'string', description: '8 dígitos' }, municipioIbge: { type: 'string', description: 'Código IBGE de 7 dígitos (use buscar_municipio)' },
    logradouro: { type: 'string' }, numero: { type: 'string' }, complemento: { type: 'string' }, bairro: { type: 'string' },
  },
};
const camposNota = {
  clienteId: { type: 'string', description: 'Id de um cliente salvo (preferível: os dados do cliente são puxados do cadastro).' },
  tomador: {
    type: 'object', description: 'Tomador avulso, só se não houver cliente salvo. tipo NENHUM = nota sem tomador identificado (só pessoa física consumidora, quando permitido).',
    properties: {
      tipo: { type: 'string', enum: ['CPF', 'CNPJ', 'NENHUM'] }, documento: { type: 'string' }, nome: { type: 'string' },
      email: { type: 'string' }, fone: { type: 'string' }, endereco, inscricaoMunicipal: { type: 'string' },
    },
  },
  servicoId: { type: 'string', description: 'Id de um serviço salvo (preenche código, descrição e valor de costume).' },
  cTribNac: { type: 'string', description: 'Código de Tributação Nacional, 6 dígitos (item+subitem+desdobro da LC 116). Use buscar_codigo_servico.' },
  cTribMun: { type: 'string', description: 'Código de tributação municipal (3 dígitos), só se a prefeitura exigir.' },
  cNBS: { type: 'string', description: 'Código NBS (9 dígitos). Obrigatório no Lucro Presumido/Real quando o serviço tem mais de uma NBS (veja detalhar_codigo_servico).' },
  descricao: { type: 'string', description: 'Descrição do serviço que vai impressa na nota (até 1.000 caracteres).' },
  valor: { type: 'string', description: 'Valor do serviço em reais, com ponto decimal. Ex.: "1500.00".' },
  competencia: { type: 'string', description: 'Data da competência (quando o serviço foi prestado), AAAA-MM-DD. Não pode ser futura. Padrão: hoje.' },
  localPrestacaoIbge: { type: 'string', description: 'Código IBGE do município onde o serviço foi prestado, se diferente do município da empresa (relevante quando a incidência é no local da prestação).' },
  obra: {
    type: 'object', description: 'Dados da obra: OBRIGATÓRIO nos serviços de construção civil (códigos com grupoExigido "obra", ex.: 07.02.01, 07.02.02, 07.04.01, 07.05.01/02, 07.06.01/02, 07.07.01, 07.08.01, 07.17.01, 07.19.01, 14.14.03, 14.14.04 — regra E0370). Informe UM: endereço da obra no Brasil (tipo "endereco", o mais comum), CIB (tipo "cib", 8 caracteres) ou CNO/CEI (tipo "cno", 12 dígitos). O CEP da obra deve ser do município do local da prestação (E0380): use o mesmo município em localPrestacaoIbge. O mesmo campo identifica o IMÓVEL no IBS/CBS (Lucro Presumido/Real) quando o indicador da operação é de imóvel fora da construção civil (opções de detalhar_codigo_servico com exigeImovel = true, ex.: limpeza de imóveis 07.10.02, varrição 07.09.01, jardinagem 07.11.02, administração 17.12 ou intermediação 10.05 de imóveis — regra E0932): aí só endereço ou CIB (o CNO não vale).',
    properties: {
      tipo: { type: 'string', enum: ['endereco', 'cib', 'cno'] },
      endereco: { ...endereco, description: 'Endereço da obra (tipo "endereco"): CEP, logradouro, número, bairro; complemento opcional; municipioIbge = município do CEP.' },
      cib: { type: 'string', description: 'Código do Cadastro Imobiliário Brasileiro (8 caracteres).' },
      cno: { type: 'string', description: 'CNO (Cadastro Nacional de Obras) ou CEI, 12 dígitos.' },
      inscImobFisc: { type: 'string', description: 'Inscrição imobiliária fiscal da prefeitura (opcional, até 30 caracteres).' },
    },
  },
  issRetido: { type: 'boolean', description: 'true se o cliente (pessoa jurídica) vai reter o ISS.' },
  pAliq: { type: 'string', description: 'Alíquota do ISS em %, ex.: "2.00". Só quando a validação disser que é obrigatória.' },
  pTotTribSN: { type: 'string', description: 'Simples Nacional: % aproximado de tributos desta nota (alíquota efetiva). Vazio = usa o do perfil.' },
  retencoesFederais: {
    type: 'object', description: 'Retenções federais na fonte feitas pelo cliente CNPJ (Lucro Presumido/Real e ME/EPP do Simples; MEI não tem). Ex.: INSS de 11% sobre a mão de obra em construção civil e cessão de mão de obra (cp).',
    properties: {
      pis: { type: 'boolean' }, cofins: { type: 'boolean' }, csll: { type: 'boolean' },
      valorContribuicoes: { type: 'string', description: 'Soma em R$ do PIS+COFINS+CSLL retidos (NT 007).' },
      irrf: { type: 'string', description: 'IRRF retido em R$.' }, cp: { type: 'string', description: 'INSS (contribuição previdenciária) retido em R$.' },
    },
  },
  cIndOp: { type: 'string', description: 'IBS/CBS: indicador da operação (6 dígitos), entre as opções de detalhar_codigo_servico.' },
  cClassTrib: { type: 'string', description: 'IBS/CBS: classificação tributária (6 dígitos), entre as opções de detalhar_codigo_servico.' },
  indFinal: { type: 'string', enum: ['0', '1'], description: 'IBS/CBS: 1 = uso ou consumo pessoal do tomador (padrão para CPF); 0 = não (padrão para CNPJ).' },
};
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const DEFINICOES = [
  { nome: 'listar_empresas', descricao: `Lista as empresas (emitentes) cadastradas na conta, em ordem alfabética, ${EMPRESAS_POR_PAGINA} por página, com regime, ambiente, certificado, rascunhos, pendentes e rejeitadas. Use "busca" para achar uma empresa pelo nome ou CNPJ e "filtro" para panoramas. Se "paginas" for maior que 1, peça as outras antes de responder sobre a conta toda.`, parametros: obj({ busca: { type: 'string', description: 'Parte do nome ou do CNPJ.' }, pagina: { type: 'integer', minimum: 1 }, filtro: { type: 'string', enum: ['pendencias', 'certificado'], description: 'pendencias: notas pendentes ou rejeitadas, certificado a resolver ou consulta recusada. certificado: ausente, vencido ou vencendo em 30 dias.' } }) },
  { nome: 'contexto_empresa', descricao: 'Perfil fiscal completo de uma empresa: CNPJ, município, regime, parâmetros (alíquotas, % de tributos, PIS/COFINS), certificado, procuração, ambiente, o que falta para emitir e o resumo de faturamento.', parametros: obj({ empresaId }) },
  { nome: 'buscar_clientes', descricao: 'Procura clientes (tomadores) salvos da empresa por nome, CPF ou CNPJ. Sem busca, lista os mais recentes.', parametros: obj({ empresaId, busca: { type: 'string' } }) },
  { nome: 'ver_cliente', descricao: 'Dados completos de um cliente salvo (documento, endereço, e-mail).', parametros: obj({ empresaId, clienteId: { type: 'string' } }, ['clienteId']) },
  { nome: 'consultar_cnpj', descricao: 'Consulta a base pública da Receita: razão social, endereço, município, situação cadastral e enquadramento (MEI/Simples/Presumido/Real) de um CNPJ. Use antes de cadastrar cliente PJ.', parametros: obj({ cnpj: { type: 'string' } }, ['cnpj']) },
  { nome: 'cadastrar_cliente', descricao: 'Salva um cliente (tomador) na empresa. CNPJ exige endereço completo (regra E0235). Confirme os dados com o usuário antes, salvo se ele já os deu.', parametros: obj({ empresaId, documento: { type: 'string' }, nome: { type: 'string' }, email: { type: 'string' }, fone: { type: 'string' }, endereco, inscricaoMunicipal: { type: 'string' } }, ['documento', 'nome']) },
  { nome: 'editar_cliente', descricao: 'Altera um cliente salvo (só os campos enviados mudam). Confirme a mudança com o usuário antes.', parametros: obj({ empresaId, clienteId: { type: 'string' }, documento: { type: 'string' }, nome: { type: 'string' }, email: { type: 'string' }, fone: { type: 'string' }, endereco, inscricaoMunicipal: { type: 'string' } }, ['clienteId']) },
  { nome: 'excluir_cliente', descricao: 'Exclui um cliente salvo (as notas já emitidas para ele continuam no histórico). Só com pedido explícito do usuário.', parametros: obj({ empresaId, clienteId: { type: 'string' } }, ['clienteId']) },
  { nome: 'listar_servicos', descricao: 'Serviços salvos da empresa (apelido, código nacional, descrição, valor de costume).', parametros: obj({ empresaId }) },
  { nome: 'cadastrar_servico', descricao: 'Salva um serviço de costume da empresa.', parametros: obj({ empresaId, apelido: { type: 'string' }, cTribNac: { type: 'string' }, descricao: { type: 'string' }, valorPadrao: { type: 'string' }, cTribMun: { type: 'string' }, cNBS: { type: 'string' } }, ['apelido', 'cTribNac', 'descricao']) },
  { nome: 'editar_servico', descricao: 'Altera um serviço salvo (só os campos enviados mudam).', parametros: obj({ empresaId, servicoId: { type: 'string' }, apelido: { type: 'string' }, cTribNac: { type: 'string' }, descricao: { type: 'string' }, valorPadrao: { type: 'string' }, cTribMun: { type: 'string' }, cNBS: { type: 'string' } }, ['servicoId']) },
  { nome: 'excluir_servico', descricao: 'Exclui um serviço salvo. Só com pedido explícito do usuário.', parametros: obj({ empresaId, servicoId: { type: 'string' } }, ['servicoId']) },
  { nome: 'atualizar_parametros_fiscais', descricao: 'Atualiza os parâmetros fiscais da empresa (só os campos enviados mudam), com as mesmas validações da tela Dados da empresa. Não muda CNPJ nem ambiente (produção/testes). SEMPRE mostre ao usuário o antes e o depois e só chame depois que ele confirmar.', parametros: obj({
    empresaId, nome: { type: 'string', description: 'Razão social' }, municipioIbge: { type: 'string' }, inscricaoMunicipal: { type: 'string' }, email: { type: 'string' }, fone: { type: 'string' },
    opSimpNac: { type: 'string', enum: ['1', '2', '3'], description: '1 Lucro Presumido/Real, 2 MEI, 3 ME/EPP do Simples' },
    regApTribSN: { type: 'string', enum: ['1', '2', '3'], description: 'Simples: 1 tudo pelo DAS; 2 federais pelo DAS e ISS fora; 3 tudo fora' },
    pTotTribSN: { type: 'string', description: 'Simples: % aproximado de tributos (alíquota efetiva), ex. "6.00"' },
    aliqIssSN: { type: 'string', description: 'Simples: alíquota do ISS para retenção, entre 1,8 e 5' },
    apuracao: { type: 'string', enum: ['presumido', 'real'] }, cstPisCofins: { type: 'string', enum: ['01', '06', '08', '09'] },
    aliqPis: { type: 'string' }, aliqCofins: { type: 'string' }, pTotTribFed: { type: 'string' }, pTotTribEst: { type: 'string' }, pTotTribMun: { type: 'string' },
    aliqIss: { type: 'string', description: 'Lucro Presumido/Real: alíquota do ISS (usada quando o município não é conveniado)' },
  }) },
  { nome: 'buscar_codigo_servico', descricao: 'Busca na lista nacional (Anexo B / LC 116) o Código de Tributação Nacional por palavras ou código. Devolve código, descrição, local de incidência do ISS (EP = estabelecimento do prestador, LP = local da prestação, ET = estabelecimento do tomador) e se exige grupo especial (obra: informe os dados da obra no rascunho; evento: ainda não suportado no app).', parametros: obj({ busca: { type: 'string' } }, ['busca']) },
  { nome: 'detalhar_codigo_servico', descricao: 'Detalhes de um código nacional: descrição, item da LC 116, incidência e as opções oficiais de IBS/CBS (NBS, cIndOp, cClassTrib).', parametros: obj({ codigo: { type: 'string' } }, ['codigo']) },
  { nome: 'buscar_municipio', descricao: 'Busca município pelo nome (ex.: "Campinas" ou "Campinas-SP") e devolve o código IBGE.', parametros: obj({ nome: { type: 'string' } }, ['nome']) },
  { nome: 'listar_notas', descricao: 'Notas da empresa (emitidas, rascunhos, pendentes, rejeitadas, canceladas), da mais recente para a mais antiga.', parametros: obj({ empresaId, situacao: { type: 'string', enum: ['rascunho', 'enviando', 'pendente', 'rejeitada', 'emitida', 'cancelada'] }, competencia: { type: 'string', description: 'Mês AAAA-MM' }, busca: { type: 'string', description: 'Nome do cliente, número ou chave' }, limite: { type: 'integer', minimum: 1, maximum: 50 } }) },
  { nome: 'ver_nota', descricao: 'Detalhes de uma nota: cliente, serviço, valores, tributação, situação, número, chave de acesso, erros da Receita.', parametros: obj({ empresaId, notaId }, ['notaId']) },
  { nome: 'criar_rascunho', descricao: 'Cria um rascunho de nota (NÃO emite) e já devolve a validação com as regras oficiais. Prefira clienteId e servicoId de cadastros salvos.', parametros: obj({ empresaId, ...camposNota }) },
  { nome: 'alterar_rascunho', descricao: 'Altera campos de um rascunho ou de uma nota rejeitada (só os campos enviados mudam) e devolve a nova validação. Em nota clonada, use confirmarRevisao para marcar como conferidos os campos que o usuário confirmou sem mudar.', parametros: obj({ empresaId, notaId, ...camposNota, confirmarRevisao: { type: 'array', items: { type: 'string', enum: ['competencia', 'valor', 'descricao', 'tributacao'] } } }, ['notaId']) },
  { nome: 'validar_nota', descricao: 'Confere um rascunho com as regras oficiais (Anexo I da NFS-e e convênio do município) sem enviar nada.', parametros: obj({ empresaId, notaId }, ['notaId']) },
  { nome: 'emitir_nota', descricao: 'Emite a NFS-e de um rascunho válido na Receita (Sefin Nacional). Em produção é nota fiscal real. Se o modo de confirmação estiver ligado, o app mostra ao usuário um botão para confirmar e a nota só sai quando ele tocar. Cabem até ' + MAX_AGUARDANDO + ' notas esperando o toque na mesma conversa; além disso, a resposta é "nao_enviada".', parametros: obj({ empresaId, notaId }, ['notaId']) },
  { nome: 'verificar_nota', descricao: 'Consulta na Receita a situação de uma nota pendente de confirmação. Só consulta, nunca envia.', parametros: obj({ empresaId, notaId }, ['notaId']) },
  { nome: 'clonar_nota', descricao: 'Cria um rascunho a partir de uma nota (padrão: a última emitida), com novos identificadores. Competência, valor, descrição e tributação precisam ser conferidos.', parametros: obj({ empresaId, notaId: { type: 'string', description: 'Nota de origem. Omita para clonar a última emitida.' } }) },
  { nome: 'descartar_rascunho', descricao: 'Apaga um rascunho ou nota rejeitada (nunca uma nota emitida).', parametros: obj({ empresaId, notaId }, ['notaId']) },
  { nome: 'resumo_faturamento', descricao: 'Total emitido por mês (últimos 6) e no ano, quantidade de notas por situação e, para MEI, o uso do limite anual.', parametros: obj({ empresaId }) },
  { nome: 'analisar_notas', descricao: 'Soma TODAS as notas emitidas de um período e agrupa por cliente, serviço, mês ou município: total, quantidade, participação, valor com ISS retido e retenções federais. Use para "maiores clientes", "quanto faturei para X", comparações entre períodos e conferência de retenções — nunca some a lista de listar_notas de cabeça.', parametros: obj({ empresaId, de: { type: 'string', description: 'Primeiro mês, AAAA-MM. Padrão: janeiro deste ano.' }, ate: { type: 'string', description: 'Último mês, AAAA-MM. Padrão: o mês atual.' }, agruparPor: { type: 'string', enum: ['cliente', 'servico', 'mes', 'municipio'], description: 'Padrão: cliente.' }, busca: { type: 'string', description: 'Só notas de clientes com este nome ou documento.' } }) },
  { nome: 'calcular_simples', descricao: 'Calcula a alíquota efetiva do Simples Nacional para serviços (Anexos III, IV e V), a parte do ISS e o Fator R, com a conta aberta. Use sempre que precisar dessa conta. Sem rbt12, soma as notas dos 12 meses anteriores que estão no app (confirme com o usuário se há receita fora dele).', parametros: obj({ empresaId, anexo: { type: 'string', enum: ['III', 'IV', 'V'], description: 'Anexo da atividade. III só para as fixas nele (ex.: escritório de contabilidade, agência de viagem, creche). Atividade que depende do Fator R (ex.: engenharia, consultoria, TI, medicina, publicidade): use V e informe folha12; o cálculo passa ao III se o fator chegar a 28%.' }, rbt12: { type: 'string', description: 'Receita bruta dos 12 meses anteriores, em reais com ponto decimal. Omita para usar as notas do app.' }, folha12: { type: 'string', description: 'Folha de salários dos 12 meses, com encargos e pró-labore (Fator R).' }, competencia: { type: 'string', description: 'Mês da nota, AAAA-MM. Padrão: o mês atual.' } }, ['anexo']) },
  { nome: 'listar_nfe_recebidas', descricao: 'NF-e de mercadorias emitidas contra o CNPJ da empresa (busca na SEFAZ pela ACBr), com o prazo de manifestação do destinatário. Só leitura: a manifestação é feita na tela Tomadas › NF-e (mercadorias).', parametros: obj({ empresaId, situacao: { type: 'string', enum: ['pendentes', 'sem_manifestacao', 'ciencia', 'concluidas', 'canceladas', 'vencidas', 'todas'], description: 'Padrão: pendentes (sem manifestação conclusiva).' }, venceEmDias: { type: 'integer', minimum: 0, maximum: 90 }, busca: { type: 'string', description: 'Nome, CNPJ, número ou chave' } }) },
  { nome: 'listar_notas_tomadas', descricao: 'NFS-e recebidas pela empresa (em que ela é a tomadora), baixadas da Receita, com totais.', parametros: obj({ empresaId, competencia: { type: 'string', description: 'Mês AAAA-MM' } }) },
  { nome: 'sincronizar_receita', descricao: 'Busca na Receita (Ambiente de Dados Nacional) as notas emitidas fora do app, as tomadas e os cancelamentos. Só leitura; precisa de certificado.', parametros: obj({ empresaId }) },
];

// ------------------------------------------------------------------ apoio
// "Só os campos enviados mudam" vale também dentro dos grupos: o modelo que manda só o IRRF não pode apagar as outras
// retenções, nem quem manda só o e-mail pode tirar o cliente da nota.
export function mesclarRascunho(atual, mudancas) {
  const base = { ...atual, ...mudancas };
  const grupo = (a, b) => (b && typeof b === 'object' && a && typeof a === 'object' ? { ...a, ...b } : b);
  if (mudancas.retencoesFederais) base.retencoesFederais = grupo(atual.retencoesFederais, mudancas.retencoesFederais);
  if (mudancas.tomador) {
    const t = mudancas.tomador; const antes = atual.tomador;
    const documento = (x) => normalizarCnpj(x?.documento);
    // Outra pessoa: nada do cliente anterior passa para ela.
    const mesmo = antes && !(t.tipo && t.tipo !== antes.tipo) && !(t.documento && documento(t) !== documento(antes));
    base.tomador = mesmo ? { ...antes, ...t, endereco: grupo(antes.endereco, t.endereco === undefined ? antes.endereco : t.endereco) } : t;
  }
  if (mudancas.obra) {
    const o = mudancas.obra; const antes = atual.obra;
    base.obra = antes && (!o.tipo || o.tipo === antes.tipo) ? { ...antes, ...o, endereco: grupo(antes.endereco, o.endereco === undefined ? antes.endereco : o.endereco) } : o;
  }
  return base;
}
// Data que não dá para ler (ex.: "dezembro", 31/02) é recusada: antes, virava hoje sem ninguém saber.
function conferirCompetencia(campos) {
  if (campos.competencia === undefined || campos.competencia === null || campos.competencia === '') return;
  const s = String(campos.competencia);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw invalido('Competência inválida: use uma data que exista, no formato AAAA-MM-DD. Nada foi alterado.', { competencia: 'Use AAAA-MM-DD.' });
}
async function notaCurta(repo, p, n) {
  const r = await resumoNota(repo, p, n, true);
  return {
    id: r.id, situacao: r.situacao, rotulo: r.rotulo, aviso: r.aviso,
    cliente: r.tomadorExibicao ? { nome: r.tomadorExibicao.nome, tipo: r.tomadorExibicao.tipo, documento: r.tomadorExibicao.documentoExibicao } : null,
    valor: r.valor, competencia: r.competencia, descricao: r.descricao,
    servico: r.servicoNacional ? { codigo: r.servicoNacional.codigo, descricao: r.servicoNacional.descricao, incidencia: r.servicoNacional.incidencia } : null,
    localPrestacao: r.localPrestacao ? `${r.localPrestacao.nome}/${r.localPrestacao.uf}` : null,
    tributacao: {
      issRetido: !!r.rascunho?.issRetido, pAliq: r.rascunho?.pAliq || null, pTotTribSN: r.rascunho?.pTotTribSN || null,
      retencoesFederais: r.rascunho?.retencoesFederais || null, cNBS: r.rascunho?.cNBS || null, cIndOp: r.rascunho?.cIndOp || null, cClassTrib: r.rascunho?.cClassTrib || null,
    },
    camposARevisar: r.rascunho?.revisar?.length ? r.rascunho.revisar : undefined,
    // Diga à pessoa: emitir esta nota cancela outra.
    substituicao: ['rascunho', 'rejeitada'].includes(r.situacao) && r.rascunho ? avisoDeSubstituicao(r.rascunho) || undefined : undefined,
    ambiente: r.ambiente, notaDeTeste: r.homologacao,
    numeroNfse: r.nNfse || undefined, chaveAcesso: r.chaveAcesso || undefined, emitidaEm: r.emitidaEm || undefined,
    consultaPublica: r.documentos?.consultaPublica || undefined,
    errosDaReceita: r.erros?.length ? r.erros : undefined, alertas: r.alertas?.length ? r.alertas : undefined,
    origemId: r.origemId || undefined, versao: r.versao,
  };
}

function validacaoCurta(v) {
  const ex = v.exigencias || {};
  const ibs = ex.ibscbs;
  return {
    ok: v.ok,
    erros: v.erros.map((e) => ({ campo: e.campo, mensagem: e.mensagem, regra: e.regra })),
    // Diga à pessoa antes de emitir (não impede a emissão).
    avisos: v.avisos?.length ? v.avisos : undefined,
    exigencias: {
      aliquotaIss: ex.aliquota ? { modo: ex.aliquota.modo, motivo: ex.aliquota.motivo, minimo: ex.aliquota.minimo, maximo: ex.aliquota.maximo, regra: ex.aliquota.regra } : undefined,
      retencaoIssPermitida: ex.retencaoPermitida, retencoesFederaisPermitidas: ex.retencoesFederaisPermitidas,
      pisCofins: ex.pisCofins, retencoesFederaisTotal: ex.retencoesFederais,
      ibscbs: ibs ? { grupo: ibs.grupo, opcoes: (ibs.opcoes || []).slice(0, 8) } : undefined,
    },
  };
}

// Campos que, alterados, contam como "conferidos" na nota clonada.
const REVISAO_DE = { competencia: 'competencia', valor: 'valor', descricao: 'descricao', issRetido: 'tributacao', pAliq: 'tributacao', pTotTribSN: 'tributacao', retencoesFederais: 'tributacao', cIndOp: 'tributacao', cClassTrib: 'tributacao', indFinal: 'tributacao' };

// ------------------------------------------------------------------ execução
export function criarFerramentas(ctx) {
  const { app, usuario, empresaPadrao, ip, emissaoAutonoma, pendentes } = ctx;
  const { repo, db, emissao, consultarCnpj, limites, tomadas, nfeRecebidas } = app;
  const empresa = async (args) => {
    const id = args?.empresaId;
    const p = id ? await repo.prestadorDoUsuarioPorId(usuario.id, id) : (empresaPadrao && await repo.prestadorDoUsuarioPorId(usuario.id, empresaPadrao.id));
    if (!p) throw new ErroApp(409, id ? 'Empresa não encontrada nesta conta. Use listar_empresas.' : 'Nenhuma empresa aberta. Use listar_empresas e informe empresaId.');
    return p;
  };
  const nota = async (p, id) => { const n = await repo.nota(p.id, String(id || '')); if (!n) throw naoEncontrado('Nota'); return n; };
  const reg = (p, acao, extra = {}) => auditar(db, { usuarioId: usuario.id, prestadorId: p?.id ?? null, acao, ip, ...extra, detalhes: { via: 'ia', ...(extra.detalhes || {}) } });

  async function validarId(p, n) {
    const v = await emissao.validarNota(p, n.id);
    return validacaoCurta(v);
  }

  const exec = {
    async listar_empresas(a) {
      const todas = await repo.listarPrestadores(usuario.id);
      const em30dias = Date.now() + 30 * 86_400_000;
      const certificadoAResolver = (e) => !e.certificadoValidoAte || new Date(e.certificadoValidoAte).getTime() <= em30dias;
      const q = semAcento(a.busca).trim();
      const doc = normalizarCnpj(q);
      let lista = q ? todas.filter((e) => semAcento(e.nome).includes(q) || (doc.length >= 3 && String(e.documento || '').includes(doc))) : todas;
      if (a.filtro === 'certificado') lista = lista.filter(certificadoAResolver);
      if (a.filtro === 'pendencias') lista = lista.filter((e) => e.pendentes || e.rejeitadas || e.consultaRecusadaMotivo || certificadoAResolver(e));
      const paginas = Math.max(1, Math.ceil(lista.length / EMPRESAS_POR_PAGINA));
      const pagina = Math.min(paginas, Math.max(1, Math.trunc(Number(a.pagina)) || 1));
      return {
        total: lista.length, totalNaConta: todas.length, pagina, paginas,
        empresas: lista.slice((pagina - 1) * EMPRESAS_POR_PAGINA, pagina * EMPRESAS_POR_PAGINA).map((e) => ({
          id: e.id, nome: e.nome ? String(e.nome).slice(0, 100) : e.nome, cnpj: formatarDocumento(e.tipoDocumento, e.documento), regime: regimeDescricao(e),
          municipio: municipio(e.municipioIbge) ? `${municipio(e.municipioIbge).nome}/${municipio(e.municipioIbge).uf}` : null,
          ambiente: e.ambiente, porProcuracao: !!e.usaProcuracao, certificadoValidoAte: e.certificadoValidoAte,
          rascunhos: e.rascunhos, pendentes: e.pendentes, rejeitadas: e.rejeitadas, emitidasNoMes: e.emitidasNoMes,
          certificadoNfeValidoAte: e.certificadoNfeValidoAte || undefined, aberta: e.id === empresaPadrao?.id,
          receitaRecusou: e.consultaRecusadaMotivo ? String(e.consultaRecusadaMotivo).slice(0, 80) : undefined,
        })),
      };
    },

    async contexto_empresa(a) {
      const p = await empresa(a);
      const cert = await repo.certificadoEmissao(p);
      const eleg = await elegibilidadeDe(emissao, p, cert);
      const { pacote } = escolherPacote({ opSimpNac: p.opSimpNac, competencia: hojeBrasilia() });
      return {
        id: p.id, regime: regimeDescricao(p), perfil: perfilPublico(p),
        certificado: certPublico(cert) || null,
        podeEmitir: eleg.podeEmitir, pendencias: eleg.pendencias.map((x) => ({ titulo: x.titulo, comoResolver: x.comoResolver })),
        avisos: eleg.itens.filter((x) => x.aviso).map((x) => x.aviso),
        regrasVigentes: pacote ? { id: pacote.id, descricao: pacote.descricao, limiteReceitaAnual: (p.opSimpNac === '2' && limiteReceitaMei(hojeBrasilia().slice(0, 4))) || undefined } : null,
        receita: await situacaoReceita(repo, p),
        faturamento: await painelDe(repo, p),
      };
    },

    async buscar_clientes(a) {
      const p = await empresa(a);
      const q = semAcento(a.busca).trim();
      const dig = somenteDigitos(q); const alnum = normalizarCnpj(q);
      let lista = await repo.listarClientes(p.id);
      if (q) lista = lista.filter((c) => semAcento(c.nome).includes(q) || (dig.length >= 3 && c.documento.includes(dig)) || (alnum.length >= 3 && c.documento.includes(alnum)));
      return {
        total: lista.length,
        clientes: lista.slice(0, LIMITE_LISTA).map((c) => ({ id: c.id, nome: c.nome, tipo: c.tipo, documento: formatarDocumento(c.tipo, c.documento),
          municipio: c.endereco?.municipioIbge && municipio(c.endereco.municipioIbge) ? `${municipio(c.endereco.municipioIbge).nome}/${municipio(c.endereco.municipioIbge).uf}` : null, enderecoCompleto: !!c.endereco })),
      };
    },

    async ver_cliente(a) {
      const p = await empresa(a);
      const c = await repo.cliente(p.id, String(a.clienteId || ''));
      if (!c) throw naoEncontrado('Cliente');
      return { id: c.id, tipo: c.tipo, nome: c.nome, documento: formatarDocumento(c.tipo, c.documento), email: c.email, fone: c.fone, inscricaoMunicipal: c.inscricaoMunicipal,
        endereco: c.endereco ? { ...c.endereco, municipio: municipio(c.endereco.municipioIbge) } : null };
    },

    async consultar_cnpj(a) {
      await limites.consumir(`cnpj:${usuario.id}`, 60, 60_000);
      const r = await consultarCnpj(a.cnpj);
      return { ...r, observacao: 'Dados públicos (podem estar defasados, principalmente o enquadramento no Simples/MEI). Confirme com o usuário.' };
    },

    async cadastrar_cliente(a) {
      const p = await empresa(a);
      const dados = lerCliente(a || {});
      const existente = await repo.clientePorDocumento(p.id, dados.documento);
      if (existente) return { jaExistia: true, clienteId: existente.id, nome: existente.nome, mensagem: `Este ${dados.tipo} já está cadastrado como "${existente.nome}". Use este clienteId.` };
      const id = await repo.salvarCliente(p.id, null, dados);
      await reg(p, 'cliente.criado', { entidade: 'cliente', entidadeId: id });
      return { clienteId: id, nome: dados.nome, documento: formatarDocumento(dados.tipo, dados.documento) };
    },

    async editar_cliente(a) {
      const p = await empresa(a);
      const atual = await repo.cliente(p.id, String(a.clienteId || ''));
      if (!atual) throw naoEncontrado('Cliente');
      const mudancas = Object.fromEntries(Object.entries(a).filter(([k, v]) => ['documento', 'nome', 'email', 'fone', 'endereco', 'inscricaoMunicipal'].includes(k) && v !== undefined));
      const dados = lerCliente({ ...atual, ...mudancas });
      const outro = await repo.clientePorDocumento(p.id, dados.documento);
      if (outro && outro.id !== atual.id) throw new ErroApp(409, `Este documento já pertence ao cliente "${outro.nome}".`);
      await repo.salvarCliente(p.id, atual.id, dados);
      await atualizarRascunhosDoCliente(repo, p.id, atual.id);
      await reg(p, 'cliente.editado', { entidade: 'cliente', entidadeId: atual.id });
      return { clienteId: atual.id, nome: dados.nome, documento: formatarDocumento(dados.tipo, dados.documento), alterados: Object.keys(mudancas) };
    },

    async excluir_cliente(a) {
      const p = await empresa(a);
      const c = await repo.cliente(p.id, String(a.clienteId || ''));
      if (!c) throw naoEncontrado('Cliente');
      await repo.removerCliente(p.id, c.id);
      await reg(p, 'cliente.removido', { entidade: 'cliente', entidadeId: c.id });
      return { ok: true, excluido: c.nome };
    },

    async editar_servico(a) {
      const p = await empresa(a);
      const atual = await repo.servico(p.id, String(a.servicoId || ''));
      if (!atual) throw naoEncontrado('Serviço');
      const mudancas = Object.fromEntries(Object.entries(a).filter(([k, v]) => ['apelido', 'cTribNac', 'descricao', 'valorPadrao', 'cTribMun', 'cNBS'].includes(k) && v !== undefined));
      await repo.salvarServico(p.id, atual.id, lerServico({ ...atual, ...mudancas }));
      await reg(p, 'servico.editado', { entidade: 'servico', entidadeId: atual.id });
      return { servicoId: atual.id, servico: await repo.servico(p.id, atual.id), alterados: Object.keys(mudancas) };
    },

    async excluir_servico(a) {
      const p = await empresa(a);
      const s = await repo.servico(p.id, String(a.servicoId || ''));
      if (!s) throw naoEncontrado('Serviço');
      await repo.removerServico(p.id, s.id);
      await reg(p, 'servico.removido', { entidade: 'servico', entidadeId: s.id });
      return { ok: true, excluido: s.apelido };
    },

    async atualizar_parametros_fiscais(a) {
      const p = await empresa(a);
      const CAMPOS = ['nome', 'municipioIbge', 'inscricaoMunicipal', 'email', 'fone', 'opSimpNac', 'regApTribSN', 'pTotTribSN', 'aliqIssSN', 'apuracao', 'cstPisCofins', 'aliqPis', 'aliqCofins', 'pTotTribFed', 'pTotTribEst', 'pTotTribMun', 'aliqIss'];
      const mudancas = Object.fromEntries(Object.entries(a).filter(([k, v]) => CAMPOS.includes(k) && v !== undefined));
      if (!Object.keys(mudancas).length) throw invalido('Informe o que deve mudar.');
      const antes = perfilPublico(p);
      // CNPJ, série e ambiente (produção/testes) ficam como estão: essas mudanças são feitas só na tela, pela pessoa.
      const dados = lerPerfil({ ...antes, ...mudancas, documento: p.documento, serieDps: p.serieDps, ambiente: p.ambiente }, { ambienteAtual: p.ambiente });
      await repo.salvarPrestador(usuario.id, p.id, dados);
      await reg(p, 'perfil.salvo', { detalhes: { campos: Object.keys(mudancas) } });
      const depois = perfilPublico(await repo.prestador(p.id));
      return { alterados: Object.fromEntries(Object.keys(mudancas).map((k) => [k, { antes: antes[k] ?? null, depois: depois[k] ?? null }])), regime: regimeDescricao(depois) };
    },

    async listar_servicos(a) {
      const p = await empresa(a);
      return { servicos: (await repo.listarServicos(p.id)).slice(0, 60).map((s) => {
        const nac = servicoNacional(s.cTribNac);
        return { id: s.id, apelido: s.apelido, cTribNac: s.cTribNac, descricao: s.descricao, valorPadrao: s.valorPadrao, cTribMun: s.cTribMun, cNBS: s.cNBS,
          codigoNacional: nac ? { descricao: nac.descricao, incidencia: nac.incidencia, grupoExigido: nac.grupoExigido } : null };
      }) };
    },

    async cadastrar_servico(a) {
      const p = await empresa(a);
      const id = await repo.salvarServico(p.id, null, lerServico(a));
      await reg(p, 'servico.criado', { entidade: 'servico', entidadeId: id });
      return { servicoId: id, servico: await repo.servico(p.id, id) };
    },

    async buscar_codigo_servico(a) {
      return { resultados: buscarServicos(a.busca, 20).map((s) => ({ codigo: s.codigo, descricao: s.descricao, item: s.item, incidencia: s.incidencia, grupoExigido: s.grupoExigido })) };
    },

    async detalhar_codigo_servico(a) {
      const codigo = somenteDigitos(a.codigo).padStart(6, '0').slice(-6);
      const s = servicoNacional(codigo);
      if (!s) throw new ErroApp(404, 'Código não encontrado na lista nacional. Use buscar_codigo_servico.');
      return { ...s, ibscbs: { obrigatorioDesde: inicioObrigatoriedade(codigo), obrigatorioDesdeSimplesEMei: inicioObrigatoriedade(codigo, { simples: true }), opcoes: opcoesIbsCbs(codigo).slice(0, 12) } };
    },

    async buscar_municipio(a) {
      return { municipios: buscarMunicipios(a.nome, 10) };
    },

    async listar_notas(a) {
      const p = await empresa(a);
      const competencia = /^\d{4}-\d{2}$/.test(String(a.competencia || '')) ? a.competencia : undefined;
      const limite = Math.min(50, Math.max(1, Number(a.limite) || 20));
      const q = semAcento(a.busca).trim();
      // Com busca, varre o histórico (o nome do cliente está cifrado); sem ela, o banco conta e só as exibidas são lidas.
      let notas = await repo.listarNotas(p.id, { situacao: a.situacao || undefined, competencia, limite: q ? MAX_VARREDURA + 1 : limite });
      const incompleto = !!q && notas.length > MAX_VARREDURA;
      let total;
      if (q) {
        notas = notas.slice(0, MAX_VARREDURA).filter((n) => semAcento(n.rascunho?.tomador?.nome).includes(q) || (n.nNfse || '').includes(q) || (n.chaveAcesso || '').includes(q));
        total = notas.length;
      } else {
        const onde = ['prestador_id = ?']; const valores = [p.id];
        if (a.situacao) { onde.push('situacao = ?'); valores.push(a.situacao); }
        if (competencia) { onde.push('substr(competencia, 1, 7) = ?'); valores.push(competencia); }
        total = Number((await db.get(`SELECT COUNT(*) AS n FROM notas WHERE ${onde.join(' AND ')}`, ...valores)).n);
      }
      return {
        total,
        ...(incompleto ? { incompleto: true, aviso: `A busca olhou só as ${MAX_VARREDURA} notas mais recentes: não afirme que não existe nota mais antiga. Informe o mês (competencia) para procurar nele.` } : {}),
        notas: await Promise.all(notas.slice(0, limite).map(async (n) => {
          const r = await resumoNota(repo, p, n);
          return { id: r.id, situacao: r.situacao, rotulo: r.rotulo, cliente: r.clienteNome, valor: r.valor, competencia: r.competencia, descricao: r.descricao, numeroNfse: r.nNfse || undefined, emitidaEm: r.emitidaEm || undefined };
        })),
      };
    },

    async ver_nota(a) { const p = await empresa(a); return await notaCurta(repo, p, await nota(p, a.notaId)); },

    async criar_rascunho(a) {
      const p = await empresa(a);
      // Só os campos da ferramenta: substituir uma nota (que cancela a original) começa na tela da nota, nunca aqui.
      const campos = Object.fromEntries(Object.entries(a).filter(([k]) => k in camposNota));
      conferirCompetencia(campos);
      const r = await comTomadorAtual(repo, p.id, await comServico(repo, p.id, lerRascunho(campos)));
      if (r.clienteId === null && a.clienteId) throw new ErroApp(404, 'Cliente não encontrado. Use buscar_clientes.');
      if (r.servicoId === null && a.servicoId) throw new ErroApp(404, 'Serviço salvo não encontrado. Use listar_servicos.');
      if (!r.competencia) r.competencia = hojeBrasilia();
      const id = await repo.criarNota(p.id, r);
      await reg(p, 'rascunho.criado', { entidade: 'nota', entidadeId: id });
      const n = await repo.nota(p.id, id);
      return { nota: await notaCurta(repo, p, n), validacao: await validarId(p, n) };
    },

    async alterar_rascunho(a) {
      const p = await empresa(a);
      const atual = await nota(p, a.notaId);
      if (!['rascunho', 'rejeitada'].includes(atual.situacao)) throw new ErroApp(409, 'Esta nota já foi enviada e não pode mais ser alterada. Para uma nova, use clonar_nota.');
      const mudancas = Object.fromEntries(Object.entries(a).filter(([k]) => k in camposNota));
      conferirCompetencia(mudancas);
      let base = mesclarRascunho(atual.rascunho, mudancas);
      // Trocou o tomador avulso: sai o vínculo com o cliente salvo (e vice-versa).
      if (mudancas.tomador && !mudancas.clienteId) base.clienteId = null;
      if (mudancas.clienteId) base.tomador = null;
      if ((mudancas.cTribNac && !mudancas.servicoId)) base.servicoId = null;
      const conferidos = new Set([...Object.keys(mudancas).map((k) => REVISAO_DE[k]).filter(Boolean), ...(Array.isArray(a.confirmarRevisao) ? a.confirmarRevisao : [])]);
      base.revisar = (atual.rascunho.revisar || []).filter((c) => !conferidos.has(c));
      let r = lerRascunho(base);
      if (r.servicoId && r.servicoId !== atual.rascunho.servicoId) r = await comServico(repo, p.id, { ...r, descricao: mudancas.descricao ?? '', valor: mudancas.valor ?? '' });
      // Sem isto, o serviço que não existe gravaria o rascunho sem descrição e sem valor.
      if (mudancas.servicoId && !r.servicoId) throw new ErroApp(404, 'Serviço salvo não encontrado. Use listar_servicos. O rascunho não foi alterado.');
      r = await comTomadorAtual(repo, p.id, r);
      // Cadastro inexistente: recusa, em vez de gravar a nota sem cliente.
      if (mudancas.clienteId && !r.clienteId) throw new ErroApp(404, 'Cliente não encontrado. Use buscar_clientes. Nada foi alterado.');
      if (!r.competencia) r.competencia = atual.rascunho.competencia || hojeBrasilia();
      if (!await repo.atualizarRascunho(p.id, atual.id, r, atual.versao)) throw new ErroApp(409, 'O rascunho foi alterado em outro aparelho agora mesmo. Tente de novo.');
      // Valor e tributação mudados pelo assistente também ficam na trilha (só os nomes dos campos).
      await reg(p, 'rascunho.editado', { entidade: 'nota', entidadeId: atual.id, detalhes: { campos: Object.keys(mudancas) } });
      const n = await repo.nota(p.id, atual.id);
      return { nota: await notaCurta(repo, p, n), validacao: await validarId(p, n) };
    },

    async validar_nota(a) {
      const p = await empresa(a);
      const n = await nota(p, a.notaId);
      if (!['rascunho', 'rejeitada'].includes(n.situacao)) return { situacao: n.situacao, mensagem: 'Esta nota já saiu do rascunho; não há o que validar.' };
      return validarId(p, n);
    },

    async emitir_nota(a) {
      const p = await empresa(a);
      const n = await nota(p, a.notaId);
      if (n.situacao === 'emitida') return { situacao: 'emitida', jaEstava: true, mensagem: 'Esta nota já foi emitida. Não emita de novo.', nota: await notaCurta(repo, p, n) };
      if (['pendente', 'enviando'].includes(n.situacao)) return { situacao: n.situacao, jaEstava: true, mensagem: 'Nota pendente de confirmação da Receita. NÃO reenvie: use verificar_nota.' };
      const v = await emissao.validarNota(p, n.id);
      if (!v.ok) return { situacao: 'nao_enviada', mensagem: 'A nota não passou na validação. Nada foi enviado. Corrija com alterar_rascunho.', erros: validacaoCurta(v).erros };
      // Substituta: emitir cancela a nota original, sem volta. Mesmo no modo autônomo, só com o toque da pessoa.
      if (!emissaoAutonoma || n.rascunho.substituicao) {
        const i = pendentes.findIndex((x) => x.notaId === n.id);
        const pedido = { notaId: n.id, empresaId: p.id, versao: v.versao, revisao: v.revisao, pedidoEm: new Date().toISOString(), avisos: (v.avisos || []).slice(0, 5) };
        if (i >= 0) pendentes[i] = pedido; else pendentes.push(pedido);
        // Nada de tirar as mais antigas: a pessoa foi avisada de que elas têm o botão. Só sai da fila o que já não tem cartão
        // (emitida por outra tela ou descartada), senão as vagas acabam para sempre nesta conversa.
        if (i < 0 && pendentes.length > MAX_AGUARDANDO) {
          const comCartao = new Set((await repo.notasDaConta(usuario.id, pendentes.map((x) => x.notaId))).filter((x) => ['rascunho', 'rejeitada'].includes(x.situacao)).map((x) => x.id));
          pendentes.splice(0, pendentes.length, ...pendentes.filter((x) => comCartao.has(x.notaId)));
        }
        if (i < 0 && pendentes.length > MAX_AGUARDANDO) {
          pendentes.pop();
          return { situacao: 'nao_enviada', mensagem: `Já há ${MAX_AGUARDANDO} notas esperando a confirmação nesta conversa. Esta continua como rascunho, sem o botão "Emitir agora". Diga isso ao usuário: depois de confirmar as outras, ele pode pedir esta de novo.`, nota: await notaCurta(repo, p, n) };
        }
        return {
          situacao: 'aguardando_confirmacao',
          mensagem: 'O app mostrou ao usuário o resumo desta nota com o botão "Emitir agora". A NFS-e só será enviada quando ele tocar. Não chame emitir_nota de novo para ela; diga ao usuário que confira o resumo e toque no botão.',
          nota: await notaCurta(repo, p, n),
        };
      }
      await limites.consumir(`custo:${usuario.id}`, 30, 60_000);
      return emitirConfirmada(ctx, p, n.id, { versao: v.versao, revisao: v.revisao, autonoma: true });
    },

    async verificar_nota(a) {
      const p = await empresa(a);
      await nota(p, a.notaId);
      // Só consulta: reenviar a DPS emitiria a nota sem a confirmação da pessoa.
      const r = await emissao.verificar(p, String(a.notaId), { reenviar: false });
      await reg(p, 'emissao.verificada', { entidade: 'nota', entidadeId: a.notaId, detalhes: { situacao: r.situacao } });
      const curta = await notaCurta(repo, p, r);
      return ['pendente', 'enviando'].includes(r.situacao)
        ? { ...curta, mensagem: 'A Receita ainda não confirmou a nota. Esta consulta não envia nada: para tentar de novo, a pessoa toca em "Verificar situação" na tela da nota.' }
        : curta;
    },

    async clonar_nota(a) {
      const p = await empresa(a);
      const origem = a.notaId ? await nota(p, a.notaId) : await repo.ultimaEmitida(p.id);
      const id = await clonarNota({ repo, db }, { usuarioId: usuario.id, prestador: p, origem, ip, via: 'ia' });
      const n = await repo.nota(p.id, id);
      return { nota: await notaCurta(repo, p, n), validacao: await validarId(p, n), atencao: await naoCopiadoNoClone(repo, origem) || undefined, lembrete: 'Confira competência, valor, descrição e tributação com o usuário (ou marque com confirmarRevisao em alterar_rascunho).' };
    },

    async descartar_rascunho(a) {
      const p = await empresa(a);
      if (!await repo.removerRascunho(p.id, String(a.notaId || ''))) throw new ErroApp(409, 'Só rascunhos e notas rejeitadas podem ser descartados.');
      await reg(p, 'rascunho.descartado', { entidade: 'nota', entidadeId: a.notaId });
      return { ok: true };
    },

    async resumo_faturamento(a) {
      const p = await empresa(a);
      return { faturamento: await painelDe(repo, p), notasPorSituacao: await repo.contarNotasPorSituacao(p.id), observacao: 'Totais só das notas emitidas por este app ou trazidas da Receita, por competência, no ambiente atual da empresa.' };
    },

    async analisar_notas(a) {
      const p = await empresa(a);
      const hoje = hojeBrasilia();
      const mesValido = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
      const ate = mesValido(a.ate) ? a.ate : hoje.slice(0, 7);
      const de = mesValido(a.de) ? a.de : `${ate.slice(0, 4)}-01`;
      if (de > ate) throw invalido('O período está invertido: "de" vem depois de "ate".');
      const q = semAcento(a.busca).trim();
      const doc = normalizarCnpj(q);
      const LIMITE = 5000;
      let notas = (await repo.listarNotas(p.id, { situacao: 'emitida', de: `${de}-01`, ate: `${ate}-31`, limite: LIMITE + 1 })).filter((n) => !n.ambiente || n.ambiente === p.ambiente);
      if (notas.length > LIMITE) throw invalido(`São mais de ${LIMITE} notas neste período. Peça um período menor.`);
      if (q) notas = notas.filter((n) => semAcento(n.rascunho?.tomador?.nome).includes(q) || (doc.length >= 3 && String(n.rascunho?.tomador?.documento || '').includes(doc)));
      const centavos = (v) => Math.round(Number(v || 0) * 100);
      const por = ['cliente', 'servico', 'mes', 'municipio'].includes(a.agruparPor) ? a.agruparPor : 'cliente';
      const chave = {
        cliente: (r) => [r.tomador?.documento || r.tomador?.nome || '-', r.tomador?.nome || 'Sem tomador identificado'],
        servico: (r) => [r.cTribNac || '-', r.cTribNac ? `${r.cTribNac.replace(/^(\d{2})(\d{2})(\d{2})$/, '$1.$2.$3')} — ${String(servicoNacional(r.cTribNac)?.descricao || '').slice(0, 90)}` : 'Sem código'],
        mes: (r) => [String(r.competencia || '').slice(0, 7), String(r.competencia || '').slice(0, 7)],
        municipio: (r) => { const m = municipio(r.localPrestacaoIbge || p.municipioIbge); return [m?.ibge || '-', m ? `${m.nome}/${m.uf}` : 'Não informado']; },
      }[por];
      const novo = (nome) => ({ nome, quantidade: 0, valor: 0, comIssRetido: 0, irrf: 0, inss: 0, pisCofinsCsll: 0 });
      const total = novo('total'); const grupos = new Map();
      for (const n of notas) {
        const r = { ...n.rascunho, competencia: n.rascunho?.competencia || n.competencia };
        const [k, nome] = chave(r);
        if (!grupos.has(k)) grupos.set(k, novo(nome));
        for (const g of [total, grupos.get(k)]) {
          const v = centavos(r.valor);
          g.quantidade += 1; g.valor += v; if (r.issRetido) g.comIssRetido += v;
          g.irrf += centavos(r.retencoesFederais?.irrf); g.inss += centavos(r.retencoesFederais?.cp); g.pisCofinsCsll += centavos(r.retencoesFederais?.valorContribuicoes);
        }
      }
      const emReais = ({ nome, quantidade, ...v }) => ({ ...(nome === 'total' ? {} : { nome }), quantidade, ...Object.fromEntries(Object.entries(v).map(([k, c]) => [k, (c / 100).toFixed(2)])) });
      const ordenados = [...grupos.values()].sort((x, y) => (por === 'mes' ? x.nome.localeCompare(y.nome) : y.valor - x.valor));
      return {
        periodo: { de, ate }, agrupadoPor: por, totais: emReais(total),
        grupos: ordenados.slice(0, LIMITE_LISTA).map((g) => ({ ...emReais(g), participacao: total.valor ? ((g.valor / total.valor) * 100).toFixed(1) : '0.0' })),
        outrosGrupos: Math.max(0, ordenados.length - LIMITE_LISTA) || undefined,
        observacao: 'Notas emitidas (sem as canceladas) que estão no app, por competência, no ambiente atual da empresa.',
      };
    },

    async calcular_simples(a) {
      const p = await empresa(a);
      const comp = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(a.competencia || '')) ? a.competencia : hojeBrasilia().slice(0, 7);
      const [ano, mesN] = comp.split('-').map(Number);
      // "500.000" é quinhentos mil, como nas outras telas: Number() leria 500.
      const emReais = (v, nome) => {
        if (v === undefined || v === null || String(v).trim() === '') return null;
        const lido = valorDecimal(v);
        if (lido === '') throw invalido(`Não entendi o valor de ${nome}. Use reais com ponto decimal, ex.: "500000.00".`);
        return lido;
      };
      let rbt12 = emReais(a.rbt12, 'rbt12'); const folha12 = emReais(a.folha12, 'folha12');
      let origem = 'informada pelo usuário'; let issParaRetencao;
      const receitaAntesDe = async (y, m) => { // 12 meses anteriores ao mês m do ano y, pelas notas do app
        const [de, ate] = [new Date(Date.UTC(y - 1, m - 1, 1)), new Date(Date.UTC(y, m - 1, 1))].map((d) => d.toISOString().slice(0, 10));
        const meses = await repo.emitidasPorMes(p.id, p.ambiente, de, ate);
        return { meses: meses.length, total: (meses.reduce((s, x) => s + Number(x.centavos), 0) / 100).toFixed(2) };
      };
      if (rbt12 === null) {
        const atual = await receitaAntesDe(ano, mesN);
        rbt12 = atual.total;
        origem = `notas emitidas no app em ${atual.meses} dos 12 meses anteriores a ${comp.slice(5)}/${comp.slice(0, 4)}: confirme se houve receita fora do app ou meses faltando`;
        // Na retenção, a alíquota é a efetiva do mês ANTERIOR ao da prestação (LC 123/2006, art. 21, § 4º, I).
        const [anoAnt, mesAnt] = mesN === 1 ? [ano - 1, 12] : [ano, mesN - 1];
        const antes = aliquotaSimples({ anexo: a.anexo, rbt12: (await receitaAntesDe(anoAnt, mesAnt)).total, folha12 });
        if (!antes.erro) issParaRetencao = { mes: `${anoAnt}-${String(mesAnt).padStart(2, '0')}`, aliquota: antes.issNaAliquota };
      }
      const r = aliquotaSimples({ anexo: a.anexo, rbt12, folha12 });
      if (r.erro) throw invalido(r.erro);
      return { ...r, issParaRetencao, origemDaReceita: origem, observacao: 'aliquotaEfetiva é o % aproximado de tributos (pTotTribSN); Quando o cliente retém o ISS, a nota informa a alíquota efetiva de ISS do mês anterior ao da prestação (issParaRetencao; com rbt12 informado, calcule de novo com a receita dos 12 meses anteriores àquele mês), e 2% no mês de início de atividades (LC 123/2006, art. 21, § 4º). Empresa com menos de 13 meses de atividade usa a receita média multiplicada por 12 (LC 123/2006, art. 18, § 2º).' };
    },

    async listar_nfe_recebidas(a) {
      const p = await empresa(a);
      if (!nfeRecebidas) throw new ErroApp(409, 'A busca de NF-e recebidas não está disponível neste servidor.');
      const r = await nfeRecebidas.listar(p, { situacao: a.situacao || 'pendentes', vence: a.venceEmDias ?? null, busca: a.busca || '', porPagina: LIMITE_LISTA });
      return { total: r.total, totais: r.totais, notas: r.notas.map((n) => ({ emitente: n.emitente?.nome, cnpjEmitente: n.emitente?.documento, numero: n.numero, serie: n.serie, emissao: String(n.dataEmissao || '').slice(0, 10), valor: n.valor, situacao: n.situacao, diasRestantes: n.diasRestantes ?? null, chaveAcesso: n.chaveAcesso })),
        observacao: 'Se a lista estiver vazia, a busca de NF-e pode não estar ativada nesta empresa (Tomadas › NF-e).' };
    },

    async listar_notas_tomadas(a) {
      const p = await empresa(a);
      const competencia = /^\d{4}-\d{2}$/.test(String(a.competencia || '')) ? a.competencia : undefined;
      const lista = await repo.listarTomadas(p.id, p.ambiente, { competencia, limite: MAX_VARREDURA + 1 });
      // Soma de só uma parte não pode parecer total: o número vai para o fechamento.
      if (lista.length > MAX_VARREDURA) {
        if (!competencia) throw invalido(`São mais de ${MAX_VARREDURA} notas tomadas. Peça um mês (competencia) para somar.`);
        throw invalido(`São mais de ${MAX_VARREDURA} notas tomadas neste mês: não dá para somar por aqui. Oriente o usuário a somar por períodos menores na tela Tomadas, que filtra por datas.`);
      }
      const validas = lista.filter((t) => t.situacao !== 'cancelada');
      const soma = (k) => validas.reduce((s, t) => s + Number(t[k] || 0), 0).toFixed(2);
      return {
        totais: { quantidade: validas.length, valor: soma('valor'), valorLiquido: soma('valorLiquido') },
        notas: lista.slice(0, LIMITE_LISTA).map((t) => ({ id: t.id, fornecedor: t.emitente?.nome, documentoFornecedor: t.emitente?.documento, numero: t.nNfse, competencia: t.competencia,
          valor: t.valor, valorLiquido: t.valorLiquido, issRetido: t.issRetido, situacao: t.situacao, descricao: String(t.descricao || '').slice(0, 120) })),
      };
    },

    async sincronizar_receita(a) {
      const p = await empresa(a);
      const r = await tomadas.sincronizar(p);
      await reg(p, 'tomadas.sincronizadas', { detalhes: { novas: r.novas, canceladas: r.canceladas, emitidas: r.emitidas } });
      return r;
    },
  };

  return async function executar(nome, args) {
    const f = exec[nome];
    if (!f) return { erro: true, conteudo: JSON.stringify({ erro: `Ferramenta desconhecida: ${nome}` }) };
    try {
      const conteudo = JSON.stringify(await f(args || {}));
      return { erro: false, conteudo, passo: passoFeito(nome, args, conteudo) };
    } catch (e) {
      if (e instanceof ErroApp) return { erro: true, conteudo: JSON.stringify({ erro: e.message, status: e.status, ...e.extra }) };
      app.log?.error?.(e);
      return { erro: true, conteudo: JSON.stringify({ erro: 'Falha interna ao executar a ferramenta. Se era uma emissão, use verificar_nota antes de qualquer nova tentativa.' }) };
    }
  };
}

// Emissão de verdade (modo autônomo ou depois do toque em "Emitir agora"). Mesma máquina de estados da tela.
export async function emitirConfirmada({ app, usuario, ip }, p, notaId, { versao, revisao, autonoma = false }) {
  const { repo, db, emissao } = app;
  const n = await repo.nota(p.id, notaId);
  if (!n) throw naoEncontrado('Nota');
  await auditar(db, { usuarioId: usuario.id, prestadorId: p.id, acao: 'emissao.solicitada', entidade: 'nota', entidadeId: notaId, detalhes: { via: 'ia', autonoma }, ip });
  let resultado;
  try {
    resultado = await emissao.emitir(p, notaId, { versao, revisao });
  } catch (e) {
    if (e instanceof ErroApp) {
      await auditar(db, { usuarioId: usuario.id, prestadorId: p.id, acao: 'emissao.nao_concluida', entidade: 'nota', entidadeId: notaId, detalhes: { via: 'ia', status: e.status }, ip });
      // "Já está sendo enviada", "já foi emitida": a recusa é deste pedido, e não da nota. Quem manda é a situação dela agora.
      const agoraNota = await repo.nota(p.id, notaId);
      let outra = ['emitida', 'cancelada', 'pendente', 'enviando'].includes(agoraNota?.situacao) ? agoraNota.situacao : null;
      // O outro pedido ainda está conferindo a nota (segue como rascunho no banco): ela está a caminho, não "não enviada".
      if (!outra && e.extra?.codigo === 'NOTA_EM_PROCESSAMENTO') outra = 'enviando';
      const jaSaiu = !e.extra?.resultadoIncerto && !!outra;
      return { situacao: e.extra?.resultadoIncerto ? 'pendente' : jaSaiu ? outra : 'nao_enviada', ...(jaSaiu ? { jaEstava: true } : {}), mensagem: e.message, ...e.extra, nota: agoraNota ? await notaCurta(repo, p, agoraNota) : undefined };
    }
    throw e;
  }
  await auditar(db, { usuarioId: usuario.id, prestadorId: p.id, acao: `emissao.${resultado.situacao}`, entidade: 'nota', entidadeId: notaId, detalhes: { via: 'ia', autonoma, codigos: resultado.erros?.map((x) => x.codigo) }, ip });
  if (n.rascunho.clienteId) await repo.marcarClienteUsado(p.id, n.rascunho.clienteId);
  if (n.rascunho.servicoId) await repo.marcarServicoUsado(p.id, n.rascunho.servicoId);
  return { situacao: resultado.situacao, nota: await notaCurta(repo, p, resultado) };
}
