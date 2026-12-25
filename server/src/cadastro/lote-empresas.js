// Cadastro de empresas em lote (escritórios): lê a lista de CNPJs (texto colado ou planilha),
// consulta cada um na base pública do CNPJ, monta o perfil fiscal com os padrões do regime e aponta
// o que precisa de revisão. Antes de salvar, a IA da conta revisa cada empresa (rota /api/ia/revisar-empresas);
// aqui ficam só as regras determinísticas, que valem com ou sem IA.
import { cnpjValido, normalizarCnpj, formatarDocumento, somenteDigitos } from '../util/documentos.js';
import { extrairAnexo } from '../ia/anexos.js';
import { municipio } from '../fiscal/tabelas.js';
import { ErroApp, invalido } from '../util/erros.js';
import { lerPerfil } from '../routes/perfil.js';

export const MAX_LOTE = 300;
// Bem acima do que 300 empresas ocupam, mas com teto: o .xlsx é compactado e pode inflar muito.
const LIMITES_DA_PLANILHA = { maxCaracteres: 2_000_000, maxLinhas: 20_000 };
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const pctBr = (v) => String(v).replace('.', ',');

export const REGIMES = {
  mei: { rotulo: 'MEI', familia: 'mei' },
  simples: { rotulo: 'Simples Nacional (ME/EPP)', familia: 'simples' },
  presumido: { rotulo: 'Lucro Presumido', familia: 'lucro' },
  real: { rotulo: 'Lucro Real', familia: 'lucro' },
};

// "Simples", "SN", "ME/EPP optante", "MEI", "SIMEI", "Lucro Presumido", "LP", "Real"... → chave do regime.
export function regimeDoTexto(t) {
  // "Não cumulativo" fala do PIS/COFINS, não nega o regime.
  const s = semAcento(t).replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').replace(/\bnao cumulativ[oa]\b/g, '').trim();
  // "Não optante do Simples", "Não é MEI": a negação não diz qual é o regime; quem escolhe é a pessoa.
  if (!s || /\bnao\b/.test(s)) return null;
  if (/\b(mei|simei)\b|microempreendedor/.test(s)) return 'mei';
  if (/simples|\bsn\b/.test(s)) return 'simples';
  if (/presumido|\blp\b/.test(s)) return 'presumido';
  if (/\breal\b|\blr\b/.test(s)) return 'real';
  return null;
}

// No texto colado, sem coluna de regime, o que vem depois do CNPJ só vale se for um rótulo de regime por
// inteiro: o trecho todo ou uma célula dele (planilha colada sem títulos: CNPJ, nome, regime). Procurar a palavra solta faria "Supermercado Real" virar Lucro Real.
const ROTULOS_DE_REGIME = {
  mei: 'mei', simei: 'mei', simples: 'simples', 'simples nacional': 'simples', sn: 'simples', 'me epp': 'simples',
  presumido: 'presumido', 'lucro presumido': 'presumido', lp: 'presumido', real: 'real', 'lucro real': 'real', lr: 'real',
};
const rotulo = (t) => {
  const s = semAcento(t).replace(/[^a-z]/g, ' ').replace(/\s+/g, ' ').trim();
  return Object.hasOwn(ROTULOS_DE_REGIME, s) ? ROTULOS_DE_REGIME[s] : null;
};
const regimeDoRotulo = (depois) => {
  const achados = new Set([depois, ...depois.split(/[\t;,]/)].map(rotulo).filter(Boolean));
  return achados.size === 1 ? [...achados][0] : null; // duas células dizendo coisas diferentes: a pessoa escolhe
};

export const regimeDoPerfil = (opSimpNac, apuracao) => (opSimpNac === '2' ? 'mei' : opSimpNac === '3' ? 'simples'
  : opSimpNac === '1' ? (apuracao === 'real' ? 'real' : 'presumido') : null);

// Parâmetros fiscais padrão de cada regime. São um ponto de partida declarado como tal: o aviso diz o
// que conferir, e o usuário ajusta depois em Dados da empresa.
export function fiscalPadrao(regime) {
  switch (regime) {
    case 'mei': return { opSimpNac: '2' };
    case 'simples': return { opSimpNac: '3', regApTribSN: '1', pTotTribSN: '6.00' };
    // Serviços no Presumido: PIS 0,65 + COFINS 3,00 + IRPJ 4,80 (15% × 32%) + CSLL 2,88 (9% × 32%) = 11,33%.
    case 'presumido': return { opSimpNac: '1', apuracao: 'presumido', cstPisCofins: '01', aliqPis: '0.65', aliqCofins: '3.00', pTotTribFed: '11.33', pTotTribEst: '0.00', pTotTribMun: '5.00' };
    case 'real': return { opSimpNac: '1', apuracao: 'real', cstPisCofins: '01', aliqPis: '1.65', aliqCofins: '7.60', pTotTribFed: '9.25', pTotTribEst: '0.00', pTotTribMun: '5.00' };
    default: return {};
  }
}
export const AVISO_PADRAO = {
  simples: `Percentual aproximado de tributos preenchido com ${pctBr('6.00')}% (Anexo III, 1ª faixa) e apuração do ISS pelo DAS: ajuste para a alíquota efetiva da empresa em Dados da empresa.`,
  presumido: 'Tributos aproximados com o padrão do Presumido para serviços (federais 11,33% = PIS 0,65 + COFINS 3,00 + IRPJ 4,80 + CSLL 2,88; municipais 5,00%): confira o ISS do município.',
  real: 'PIS 1,65% e COFINS 7,60% (não cumulativos); tributos federais aproximados de 9,25% sem IRPJ/CSLL, que dependem do lucro: ajuste em Dados da empresa.',
};

// ---------------------------------------------------------------- leitura da lista
// CNPJ com ou sem pontuação (inclusive o alfanumérico) ou só números (planilha que perdeu o zero à esquerda).
const PADRAO_CNPJ = /(?<![0-9A-Z])([0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}\/?[0-9A-Z]{4}-?\d{2}|\d{12,13})(?![0-9A-Z])/g;
const COLUNAS = {
  regime: /regime|tributa|enquadra|op[cç][aã]o/,
  inscricaoMunicipal: /inscri[cç][aã]o\s*municipal|insc\.?\s*mun|^im$|ccm/,
  email: /e-?mail/,
};
// Coluna do nome, por prioridade: "Razão social" ganha de "Nome", que ganha de "Empresa" ou "Cliente".
// "Código da empresa", "E-mail do cliente" ou "Nome do responsável" não são o nome da empresa.
const COLUNAS_DO_NOME = [/raz[aã]o/, /^nome/, /empresa|cliente/];
const NAO_E_NOME = /cnpj|fantasia|cod|e-?mail|respons|contat|socio|contador|regime|inscri/;
function colunaDoNome(titulos) {
  for (const re of COLUNAS_DO_NOME) {
    const i = titulos.findIndex((t) => re.test(t) && !NAO_E_NOME.test(t));
    if (i >= 0) return i;
  }
  return -1;
}

// Separa uma linha de CSV respeitando aspas no começo do campo ("ACME, COMERCIO LTDA"; "" é uma aspa).
// Aspas no meio do texto são texto. Na planilha Excel (tabulação) não há o que tratar.
function dividir(linha, sep) {
  if (sep === '\t') return linha.split(sep).map((c) => c.trim());
  const campo = new RegExp(`\\s*(?:"((?:[^"]|"")*)"\\s*(?=${sep}|$)|([^${sep}]*))(${sep}|$)`, 'y');
  const campos = [];
  for (let m = campo.exec(linha); m; m = campo.exec(linha)) {
    campos.push((m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]).trim());
    if (!m[3]) break;
  }
  return campos;
}

// Texto copiado de Word ou PDF troca o hífen por travessão e põe espaços em volta da barra e do hífen.
// Só o trecho com cara de CNPJ é arrumado; o resto da linha (e a tabulação) fica como veio.
const CNPJ_ESPACADO = /(?<![0-9A-Z])[0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}(?:[ \u00a0]*\/[ \u00a0]*)?[0-9A-Z]{4}(?:[ \u00a0]*[-\u2010-\u2015\u2212][ \u00a0]*)?\d{2}(?![0-9A-Z])/gi;
// Sem barra e com poucos números é palavra, não CNPJ ("Distribuidor - 24 horas").
const arrumarCnpjs = (linha) => linha.replace(CNPJ_ESPACADO, (c) => (c.includes('/') || somenteDigitos(c).length >= 8
  ? c.replace(/[ \u00a0]/g, '').replace(/[\u2010-\u2015\u2212]/g, '-') : c));

function separador(linha) {
  if (linha.includes('\t')) return '\t';
  if (linha.includes(';')) return ';';
  return ',';
}

function cnpjsDaLinha(linha) {
  const achados = [];
  for (const m of linha.toUpperCase().matchAll(PADRAO_CNPJ)) {
    let c = normalizarCnpj(m[1]);
    if (/^\d{12,13}$/.test(c)) c = c.padStart(14, '0');
    achados.push({ original: m[1], cnpj: c, valido: cnpjValido(c) });
  }
  return achados;
}

// Devolve as empresas a consultar (sem repetição), os trechos que pareciam CNPJ mas não são e quantas linhas repetiam.
// `cadastradas`: CNPJs que a conta já tem. Quando a lista passa do limite, as novas entram primeiro, para
// reenviar a mesma planilha alcançar o restante.
export async function lerLista({ texto, arquivo, cadastradas = new Set() } = {}) {
  let conteudo = String(texto || '');
  let origem = 'texto';
  if (arquivo?.base64) {
    const a = await extrairAnexo({ nome: arquivo.nome, base64: arquivo.base64 }, LIMITES_DA_PLANILHA);
    // Ler só um pedaço faria empresas sumirem sem ninguém saber: melhor recusar.
    if (a.cortado) throw invalido('A planilha é grande demais e não coube inteira. Nenhuma empresa foi lida. Divida em arquivos menores e envie um de cada vez.');
    conteudo = `${conteudo}\n${a.texto}`;
    origem = a.nome;
  }
  if (!conteudo.trim()) throw invalido('Cole os CNPJs ou envie uma planilha.');
  let cabecalho = null;
  const vistos = new Map();
  const invalidos = [];
  let repetidos = 0;
  for (const bruta of conteudo.split(/\r?\n/)) {
    const linha = arrumarCnpjs(bruta.trim());
    if (!linha || linha.startsWith('### Aba')) { if (linha.startsWith('### Aba')) cabecalho = null; continue; }
    const achados = cnpjsDaLinha(linha);
    if (!achados.length) {
      // Linha de títulos: guarda onde estão regime, inscrição municipal, e-mail e nome.
      if (/cnpj/i.test(linha)) {
        const sep = separador(linha);
        const titulos = dividir(linha, sep).map((t) => semAcento(t));
        cabecalho = { sep, cnpj: titulos.findIndex((t) => t.includes('cnpj')), nome: colunaDoNome(titulos),
          ...Object.fromEntries(Object.entries(COLUNAS).map(([k, re]) => [k, titulos.findIndex((t) => re.test(t) && !t.includes('cnpj'))])) };
      }
      continue;
    }
    const celulas = cabecalho ? dividir(linha, cabecalho.sep) : null;
    // Cortada já na leitura: a mesma célula enorme seria reprocessada a cada CNPJ da linha.
    const coluna = (k) => (celulas && cabecalho[k] >= 0 ? (celulas[cabecalho[k]] || '').slice(0, 300) : '');
    for (const a of achados) {
      if (!a.valido) { if (invalidos.length < 50) invalidos.push(a.original); continue; }
      if (vistos.has(a.cnpj)) { repetidos += 1; continue; }
      // Um CNPJ só na linha ("11.222.333/0001-81 Simples"): o que vem depois dele pode dizer o regime. Vale sem
      // cabeçalho, com cabeçalho sem coluna de regime e nas linhas que não seguem as colunas (título solto
      // que só menciona "CNPJ").
      const semColunaDeRegime = !cabecalho || cabecalho.regime < 0 || celulas.length < 2;
      const depois = achados.length === 1 ? linha.toUpperCase().split(a.original)[1] : '';
      const regimeDeclarado = regimeDoTexto(coluna('regime')) || (semColunaDeRegime ? regimeDoRotulo(depois) : null);
      const email = coluna('email').toLowerCase();
      vistos.set(a.cnpj, {
        cnpj: a.cnpj, cnpjFormatado: formatarDocumento('CNPJ', a.cnpj), regimeDeclarado,
        inscricaoMunicipal: somenteDigitos(coluna('inscricaoMunicipal')).slice(0, 15) || null,
        // Tamanho antes da expressão: numa célula enorme cheia de pontos ela leva tempo quadrático.
        email: email.length <= 254 && EMAIL.test(email) ? email.slice(0, 80) : null,
        nome: coluna('nome').slice(0, 300) || null,
      });
    }
  }
  const linhas = [...vistos.values()];
  if (!linhas.length) throw new ErroApp(422, invalidos.length ? 'Nenhum CNPJ válido encontrado: confira os dígitos.' : 'Nenhum CNPJ encontrado. Cole um por linha ou envie a planilha com a coluna CNPJ.', { invalidos });
  if (linhas.length <= MAX_LOTE) return { origem, linhas, excedente: 0, invalidos, repetidos };
  const novas = linhas.filter((l) => !cadastradas.has(l.cnpj));
  return { origem, linhas: [...novas, ...linhas.filter((l) => cadastradas.has(l.cnpj))].slice(0, MAX_LOTE), excedente: Math.max(0, novas.length - MAX_LOTE), invalidos, repetidos };
}

// ---------------------------------------------------------------- preparação de cada empresa
const SETORES = [[1, 3, 'agropecuária'], [5, 9, 'extração mineral'], [10, 33, 'indústria'], [45, 47, 'comércio']];
const dataBr = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

export async function prepararEmpresa({ consultarCnpj }, entrada, { existentes = new Set() } = {}) {
  const cnpj = normalizarCnpj(entrada?.cnpj);
  const base = { cnpj, cnpjFormatado: formatarDocumento('CNPJ', cnpj), regimeDeclarado: REGIMES[entrada?.regimeDeclarado] ? entrada.regimeDeclarado : null };
  if (!cnpjValido(cnpj)) return { ...base, situacao: 'erro', problemas: ['CNPJ inválido.'], avisos: [] };
  if (existentes.has(cnpj)) return { ...base, situacao: 'ja_cadastrada', problemas: ['Esta empresa já está cadastrada na sua conta.'], avisos: [] };
  let d;
  try {
    d = await consultarCnpj(cnpj);
  } catch (e) {
    const temporario = !e.status || e.status >= 500 || e.status === 429;
    return { ...base, situacao: 'erro', temporario, problemas: [e.message || 'Falha ao consultar a base pública.'], avisos: [] };
  }
  const problemas = [];
  const avisos = [];
  if (d.ativa === false) problemas.push(`Situação cadastral na Receita: ${d.situacaoCadastral}. Empresa que não está ativa não deve emitir NFS-e.`);
  const ibge = municipio(d.endereco?.municipioIbge) ? String(d.endereco.municipioIbge) : null;
  if (!ibge) problemas.push('O município do endereço não foi identificado na base pública: cadastre esta empresa pela tela "Adicionar empresa".');

  // Regime: o que a planilha diz vale como escolha do usuário; a base pública confere.
  const enq = d.enquadramento || {};
  const publico = regimeDoPerfil(enq.opSimpNac, enq.apuracao);
  const familiaPublica = publico ? REGIMES[publico].familia : null;
  const apuracaoConhecida = enq.opSimpNac !== '1' || !!enq.apuracao;
  const declarado = base.regimeDeclarado;
  let regime = declarado || publico;
  let conflito = false;
  if (declarado && publico && (REGIMES[declarado].familia !== familiaPublica || (familiaPublica === 'lucro' && apuracaoConhecida && declarado !== publico))) {
    conflito = true;
    avisos.push(`A planilha diz ${REGIMES[declarado].rotulo}, mas a base pública indica ${enq.descricao || REGIMES[publico].rotulo}. Confira qual vale antes de salvar (a base aberta pode estar defasada).`);
  }
  // Presumido marcado sem nada que o confirme (a base só diz que não é do Simples; imune, isenta e
  // arbitrado também caem aqui) não é "Dados conferidos": a pessoa precisa olhar.
  const presumidoPorChute = !declarado && enq.opSimpNac === '1' && !enq.apuracao;
  const semInformacaoDoSimples = !declarado && !!enq.simplesNaoInformado;
  if (!regime) {
    problemas.push('A base pública não informa o regime: escolha MEI, Simples, Presumido ou Real.');
  } else if (presumidoPorChute) {
    avisos.push('A base pública só diz que a empresa não é do Simples: marcada como Lucro Presumido. Mude para Real se for o caso.');
    const ecf = [...(d.regimes || [])].sort((x, y) => y.ano - x.ano)[0];
    if (/imune|isent|arbitrad/.test(semAcento(ecf?.forma))) avisos.push(`A última ECF (${ecf.ano}) informa "${ecf.forma}". Confira o regime e o PIS/COFINS antes de salvar.`);
  }
  if (semInformacaoDoSimples) avisos.push(`A base pública não informa se a empresa é do Simples. ${REGIMES[publico].rotulo} veio da última declaração (ECF): confirme antes de salvar.`);
  if (d.simples?.excluidoEm) avisos.push(`Excluída do Simples Nacional em ${dataBr(d.simples.excluidoEm)}.`);
  if (d.mei?.excluidoEm && regime !== 'mei') avisos.push(`Desenquadrada do MEI em ${dataBr(d.mei.excluidoEm)}.`);
  if (regime === 'mei' && d.naturezaJuridica && !/empres.*individual/.test(semAcento(d.naturezaJuridica))) {
    avisos.push(`Natureza jurídica "${d.naturezaJuridica}" não é a de empresário individual, típica do MEI: confira o enquadramento.`);
  }
  if (regime === 'mei' && d.porte === 'DEMAIS') avisos.push('Porte "Demais" na Receita não combina com MEI: confira o enquadramento.');
  const divisao = Number(String(d.cnae?.codigo || '').slice(0, 2));
  const setor = SETORES.find(([de, ate]) => divisao >= de && divisao <= ate);
  if (setor) avisos.push(`Atividade principal de ${setor[2]} (CNAE ${d.cnae.codigo} — ${d.cnae.descricao}): confira se a empresa presta serviços sujeitos à NFS-e.`);
  // O lembrete dos parâmetros padrão (AVISO_PADRAO) a tela mostra conforme o regime escolhido nela.

  // O e-mail da base pública às vezes vem quebrado ou com dois endereços: assim ele impediria salvar, e
  // a tela do lote não tem onde corrigir.
  const email = [entrada?.email, d.email].find((e) => typeof e === 'string' && e.length <= 80 && EMAIL.test(e)) || null;
  if (!email && (entrada?.email || d.email)) avisos.push('O e-mail da base pública não é um endereço válido e ficou em branco. Preencha depois em Dados da empresa.');
  // A razão social da Receita vale mais que a coluna da planilha, que é só a reserva.
  const perfil = {
    documento: cnpj, nome: (d.razaoSocial || entrada?.nome || '').slice(0, 300), municipioIbge: ibge,
    inscricaoMunicipal: entrada?.inscricaoMunicipal || null, email, fone: d.fone || null,
  };
  const situacao = problemas.length ? (d.ativa === false || !ibge ? 'bloqueada' : 'revisar') : conflito || presumidoPorChute || semInformacaoDoSimples ? 'revisar' : 'pronta';
  return {
    ...base, situacao, regime, regimePublico: publico, problemas, avisos, perfil,
    dados: {
      razaoSocial: d.razaoSocial, nomeFantasia: d.nomeFantasia, situacaoCadastral: d.situacaoCadastral, ativa: d.ativa, abertura: d.abertura,
      naturezaJuridica: d.naturezaJuridica, porte: d.porte, cnae: d.cnae, municipio: d.municipio ? { nome: d.municipio.nome, uf: d.municipio.uf } : null,
      enquadramento: enq.descricao || null, simples: d.simples, mei: d.mei, regimes: d.regimes || [], fonte: d.fonte,
    },
  };
}

// Corpo de cadastro (o mesmo de POST /api/empresas) a partir do perfil preparado e do regime escolhido.
export function corpoDoCadastro(perfil = {}, regime) {
  if (!REGIMES[regime]) throw invalido('Escolha o regime da empresa.');
  return {
    documento: perfil.documento, nome: perfil.nome, municipioIbge: perfil.municipioIbge, inscricaoMunicipal: perfil.inscricaoMunicipal || null,
    email: perfil.email || null, fone: perfil.fone || null, ...fiscalPadrao(regime),
  };
}

export const lerCadastro = (perfil, regime) => lerPerfil(corpoDoCadastro(perfil, regime));
