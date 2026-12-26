// Tabelas da NFCom: cClass (portal da NFCom), endereços dos serviços e regras com vigência por data.
import { readFileSync } from 'node:fs';

const ler = (n) => JSON.parse(readFileSync(new URL(`./${n}`, import.meta.url), 'utf8'));
export const regras = ler('regras.json');
export const enderecos = ler('enderecos.json');

// Grupos que esta versão não emite: cada um pede campos que o app ainda não tem.
const NAO_EMITE = {
  '050': 'pré-pago', 110: 'cobrança de terceiros', 120: 'faturamento centralizado', 130: 'cofaturamento',
};
export const classes = new Map(ler('cclass.json').itens.map(([codigo, descricao]) => [codigo, { codigo, descricao, recusado: NAO_EMITE[codigo.slice(0, 3)] ?? null }]));
// Deduções (grupo 590) vão com valor positivo e diminuem o total (MOC Visão Geral, 7.7).
export const ehDeducao = (cClass) => String(cClass).startsWith('59');

export const vigente = (regra, data) => (!regra.de || data >= regra.de) && (!regra.ate || data <= regra.ate);
export const ibsCbsEm = (data) => regras.ibsCbs.find((r) => vigente(r, data)) ?? null;

export const TIPOS_ASSINANTE = { 1: 'Comercial', 2: 'Industrial', 3: 'Residencial ou pessoa física', 4: 'Produtor rural', 5: 'Órgão público estadual', 6: 'Prestador de telecomunicação', 7: 'Missão diplomática', 8: 'Igreja ou templo', 99: 'Outros' };
export const TIPOS_SERVICO = { 4: 'Acesso à internet', 5: 'Multimídia (SCM)', 1: 'Telefonia', 2: 'Comunicação de dados', 3: 'TV por assinatura', 6: 'Outros', 7: 'Vários' };
export const UNIDADES = { 4: 'UN', 1: 'MIN', 2: 'MB', 3: 'GB' };
export const CFOP_POR_ATIVIDADE = { comunicacao: '301', industria: '302', comercio: '303', transporte: '304', energia: '305', rural: '306' };
// Estados que não aceitam destinatário "isento de inscrição" (rejeição 432).
export const UF_SEM_ISENTO = new Set(['AM', 'BA', 'CE', 'GO', 'MG', 'MS', 'MT', 'PE', 'RN', 'SE', 'SP', 'PI', 'PA', 'RJ']);
export const CST_ICMS = ['00', '20', '40', '41', '51', '90'];
export const CST_PIS_COFINS = ['01', '02', '06', '07', '08', '09', '49'];
