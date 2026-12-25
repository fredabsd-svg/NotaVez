// Validações comuns a todos os regimes (cliente, serviço, datas, valores) e
// utilitários de tributação. Cada verificação cita a regra oficial do
// ANEXO_I-SEFIN_ADN-DPS_NFSe v1.01 que ela antecipa.
import { municipio, servicoNacional } from '../tabelas.js';
import { cnpjValido, cpfValido } from '../../util/documentos.js';
import { caractereRecusado } from '../../util/texto.js';

const dataExiste = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};
const temAlgumCampo = (en) => ['cep', 'municipioIbge', 'logradouro', 'numero', 'bairro', 'complemento'].some((k) => (en?.[k] || '').trim?.());
export const enderecoCompleto = (en) => !!en && /^\d{8}$/.test(en.cep || '') && /^\d{7}$/.test(en.municipioIbge || '')
  && !!(en.logradouro || '').trim() && !!(en.numero || '').trim() && !!(en.bairro || '').trim();

export const tomadorIdentificado = (t) => !!t && !!t.tipo && t.tipo !== 'NENHUM';

// Município onde o ISS é devido, pela regra de incidência do serviço (Anexo I, MUN.INCID_INFO.SERV.).
export function municipioIncidencia(prestador, nota) {
  const s = servicoNacional(nota.cTribNac);
  if (!s) return null;
  if (s.incidencia === 'EP') return prestador.municipioIbge;
  if (s.incidencia === 'LP') return nota.localPrestacaoIbge || prestador.municipioIbge;
  if (s.incidencia === 'ET') return nota.tomador?.endereco?.municipioIbge || null;
  return null;
}

// Converte "2,5" / "2.5" em número; null se vazio ou inválido.
export function percentual(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// Grupo da obra (Anexo I): obrigatório nos serviços de construção civil (E0370) — endereço da obra no Brasil, CIB
// ou CNO/CEI, e a inscrição imobiliária (opcional). O CEP da obra é do município do local da prestação (E0380).
// Identificação do imóvel, comum à obra (serv/obra) e ao IBS/CBS (IBSCBS/imovel): CIB, CNO (só na obra) ou
// endereço completo no Brasil. Devolve true quando está tudo certo.
export function conferirIdentificacaoImovel(o, add, { campo, nome }) {
  const antes = [];
  const anotar = (...x) => { antes.push(x); add(...x); };
  if (o.tipo === 'cib' && !/^[0-9A-Z]{8}$/.test(o.cib || '')) anotar(campo, 'O código CIB (Cadastro Imobiliário Brasileiro) tem 8 caracteres.', 'E0933');
  if (o.tipo === 'cno' && !/^\d{12}$/.test(o.cno || '')) anotar(campo, 'O CNO (Cadastro Nacional de Obras) ou CEI tem 12 dígitos.', 'XSD');
  if (o.tipo === 'endereco') {
    const e = o.endereco || {};
    const faltam = [!/^\d{8}$/.test(e.cep || '') && 'CEP', !e.logradouro && 'logradouro', !e.numero && 'número', !e.bairro && 'bairro'].filter(Boolean);
    if (faltam.length) anotar(campo, `Endereço ${nome}: informe ${faltam.join(', ').replace(/, ([^,]*)$/, ' e $1')}.`, 'XSD');
  }
  return antes.length === 0;
}

export function validarObra(nota, add, { localPadrao = null } = {}) {
  const o = nota.obra;
  if (!o) {
    add('obra', 'Serviço de obra: informe os dados da obra (endereço da obra, CIB ou CNO).', 'E0370');
    return;
  }
  conferirIdentificacaoImovel(o, add, { campo: 'obra', nome: 'da obra' });
  if (o.tipo === 'endereco') {
    const e = o.endereco || {};
    // O município vem da consulta do CEP: precisa ser o do local da prestação (onde o ISS da obra é devido).
    const local = nota.localPrestacaoIbge || localPadrao;
    if (e.municipioIbge && local && e.municipioIbge !== local) {
      const m = municipio(e.municipioIbge);
      add('obra', `O CEP da obra é de ${m ? `${m.nome} - ${m.uf}` : 'outro município'}, mas o local da prestação está em outra cidade. Em obra, o local da prestação é o município da obra: ajuste um dos dois.`, 'E0380');
    }
  }
}

export function validarComum({ prestador, nota, hoje }) {
  const e = [];
  const add = (campo, mensagem, regra) => e.push({ campo, mensagem, regra });

  if (prestador.tipoDocumento !== 'CNPJ' || !cnpjValido(prestador.documento)) add('perfil.cnpj', 'O CNPJ do perfil está inválido.', 'E0080');
  if (!municipio(prestador.municipioIbge)) add('perfil.municipio', 'Informe no perfil o município do seu CNPJ.', 'E0084');
  // Cadastro antigo com telefone incompleto: o leiaute exige de 6 a 20 dígitos.
  if (prestador.fone && !/^\d{6,20}$/.test(prestador.fone)) add('perfil.fone', 'O telefone da empresa está incompleto. Em Dados da empresa, complete com DDD e número ou apague.', 'XSD');

  // Competência (E0015: não pode ser futura).
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nota.competencia || '')) add('competencia', 'Informe a data da competência (quando o serviço foi prestado).', 'XSD');
  // Dia que não existe no calendário (31/11, 29/02 fora de bissexto): só o XSD reclamaria, depois de reservar o número.
  else if (!dataExiste(nota.competencia)) add('competencia', 'Esta data não existe no calendário. Confira o dia e o mês.', 'XSD');
  else if (nota.competencia > hoje) add('competencia', 'A competência não pode ser uma data futura.', 'E0015');

  const v = Number(nota.valor);
  if (!Number.isFinite(v) || v <= 0) add('valor', 'Informe o valor do serviço.', 'XSD');
  else if (v >= 1e15) add('valor', 'Valor acima do limite do leiaute.', 'XSD');

  // Serviço (E0310) e grupos específicos ainda não suportados.
  const s = servicoNacional(nota.cTribNac);
  if (!s) add('servico', 'Escolha um código de serviço da lista nacional.', 'E0310');
  else {
    if (s.grupoExigido === 'obra') validarObra(nota, add, { localPadrao: prestador.municipioIbge });
    if (s.grupoExigido === 'atvEvento') add('servico', 'Este serviço exige os dados do evento, ainda não disponíveis no Nota Sem Stress. Use o Emissor Nacional para ele.', 'Anexo I');
    if (!s.incidencia || s.incidencia === 'OUTRO') add('servico', 'Este serviço tem regra de local especial não suportada nesta versão.', 'Anexo I');
  }
  if (nota.cTribMun && !/^\d{3}$/.test(nota.cTribMun)) add('cTribMun', 'O código municipal deve ter 3 dígitos.', 'XSD');
  if (nota.cNBS && !/^\d{9}$/.test(nota.cNBS)) add('cNBS', 'O código NBS deve ter 9 dígitos.', 'E0316');

  const desc = (nota.descricao || '').trim();
  if (!desc) add('descricao', 'Descreva o serviço prestado.', 'XSD');
  else if (desc.length > 1000) add('descricao', `A descrição pode ter até 1.000 caracteres (tem ${desc.length}).`, 'Leiaute');

  if (nota.localPrestacaoIbge && !municipio(nota.localPrestacaoIbge)) add('localPrestacao', 'Município do local da prestação inválido.', 'E0302');

  const t = nota.tomador;
  if (tomadorIdentificado(t)) {
    if (t.tipo === 'CNPJ' && !cnpjValido(t.documento)) add('tomador.documento', 'O CNPJ do cliente está inválido.', 'E0188');
    if (t.tipo === 'CPF' && !cpfValido(t.documento)) add('tomador.documento', 'O CPF do cliente está inválido.', 'E0206');
    if (!t.nome || !t.nome.trim()) add('tomador.nome', 'Informe o nome do cliente.', 'XSD');
    if (t.nome && t.nome.length > 300) add('tomador.nome', 'Nome do cliente muito longo (máx. 300).', 'XSD');
    if (t.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t.email)) add('tomador.email', 'O e-mail do cliente parece inválido.', 'E0247');
    if (t.email && t.email.length > 80) add('tomador.email', 'E-mail do cliente muito longo (máx. 80).', 'XSD');
    if (t.fone && !/^\d{6,20}$/.test(t.fone)) add('tomador.fone', 'Telefone do cliente: use DDD + número, só dígitos.', 'XSD');
    const precisaEndereco = t.tipo === 'CNPJ' || s?.incidencia === 'ET';
    if (precisaEndereco && !enderecoCompleto(t.endereco)) {
      add('tomador.endereco', t.tipo === 'CNPJ'
        ? 'Para cliente com CNPJ, o endereço completo é obrigatório.'
        : 'Para este serviço, o endereço do cliente é obrigatório.', t.tipo === 'CNPJ' ? 'E0235' : 'Anexo I');
    }
    if (t.endereco && temAlgumCampo(t.endereco)) {
      if (!enderecoCompleto(t.endereco)) add('tomador.endereco', 'Complete o endereço do cliente (CEP, município, rua, número e bairro) ou deixe todos em branco.', 'XSD');
      else if (!municipio(t.endereco.municipioIbge)) add('tomador.endereco', 'Município do endereço do cliente inválido.', 'E0238');
    }
    if (prestador.tipoDocumento === 'CNPJ' && t.tipo === 'CNPJ' && t.documento === prestador.documento) {
      add('tomador.documento', 'O cliente não pode ser o seu próprio CNPJ.', 'E0202');
    }
  } else if (s?.incidencia === 'ET') {
    add('tomador', 'Este serviço exige identificar o cliente com endereço.', 'Anexo I');
  }
  // Emoji ou letra de outro alfabeto: a Receita recusa o arquivo inteiro. Diz qual campo corrigir, antes de gastar um número.
  const enderecoTexto = (en) => [en?.logradouro, en?.numero, en?.complemento, en?.bairro].filter(Boolean).join(' ');
  for (const [campo, onde, texto] of [['descricao', 'na descrição', desc],
    ...(tomadorIdentificado(t) ? [['tomador.nome', 'no nome do cliente', t.nome], ['tomador.endereco', 'no endereço do cliente', enderecoTexto(t.endereco)]] : []),
    ['obra', 'no endereço da obra ou do imóvel', enderecoTexto(nota.obra?.endereco)],
    ['substituicao', 'no motivo da substituição', nota.substituicao?.xMotivo]]) {
    const c = caractereRecusado(texto);
    // O motivo não se edita na nota: a saída é pedir a substituição de novo, que atualiza este rascunho.
    const comoCorrigir = campo === 'substituicao' ? 'Abra a NFS-e original, toque em Substituir de novo e escreva o motivo sem ele.' : 'Apague ou troque por texto comum.';
    if (c) add(campo, `O caractere "${c}" ${onde} não é aceito pela Receita. ${comoCorrigir}`, 'XSD');
  }
  return e;
}

// Arredondamento bancário (half-even), adotado pela NT 007 para vPis/vCofins.
export function arredondarBancario(v) {
  const x = Math.round(Number(v) * 1e6) / 1e6 * 100;
  const piso = Math.floor(x);
  const dif = x - piso;
  const r = Math.abs(dif - 0.5) < 1e-6 ? (piso % 2 === 0 ? piso : piso + 1) : Math.round(x);
  return r / 100;
}
