// Leitura do XML da NF-e e formatação dos valores. O XML vem de terceiros (o fornecedor): sem DTD,
// com tamanho e número de itens limitados.
import { XMLParser } from 'fast-xml-parser';

const TAMANHO_MAX = 8 * 1024 * 1024; // uma NF-e real fica muito abaixo disso
export const ITENS_MAX = 990;

export const lista = (v) => (v === undefined || v === null ? [] : [].concat(v));

// Texto de um campo; grupo, atributo solto ou campo ausente viram vazio.
export function txt(v, max = 2000) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v).trim();
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

export function lerXmlNfe(xml) {
  const fonte = Buffer.isBuffer(xml) ? xml.toString('utf8') : xml;
  if (typeof fonte !== 'string' || !fonte.trim()) throw new Error('XML da NF-e vazio.');
  if (fonte.length > TAMANHO_MAX) throw new Error('XML grande demais para ser uma NF-e.');
  if (/<!(DOCTYPE|ENTITY)/i.test(fonte)) throw new Error('XML com DOCTYPE ou entidades não é aceito: não é uma NF-e.');

  let raiz;
  try {
    raiz = new XMLParser({
      ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, trimValues: true,
      htmlEntities: true, processEntities: { enabled: true, maxExpandedLength: TAMANHO_MAX },
    }).parse(fonte);
  } catch {
    throw new Error('XML malformado: não foi possível ler a NF-e.');
  }

  if (raiz?.resNFe) throw new Error('Este XML é só o resumo da NF-e: o DANFE precisa do XML completo (depois da manifestação).');
  if (raiz?.procEventoNFe || raiz?.resEvento || raiz?.evento) throw new Error('Este XML é um evento da NF-e, não a nota completa.');
  const nfe = raiz?.nfeProc?.NFe ?? raiz?.NFe;
  const inf = nfe?.infNFe;
  if (!inf?.ide || !inf.emit || !inf.det || !inf.total) throw new Error('O XML não é uma NF-e completa (nfeProc com NFe/infNFe).');
  if (txt(inf.ide.mod) && txt(inf.ide.mod) !== '55') throw new Error('O DANFE é só da NF-e modelo 55 (este XML é de outro modelo).');
  const itens = lista(inf.det);
  if (itens.length > ITENS_MAX) throw new Error(`NF-e com mais de ${ITENS_MAX} itens: XML inválido.`);

  const chave = txt(inf['@Id']).replace(/^NFe/, '').toUpperCase();
  if (!/^[0-9A-Z]{44}$/.test(chave)) throw new Error('Chave de acesso ausente ou inválida no XML da NF-e.');

  // Só conta como autorizada com cStat 100, 150 (fora de prazo) ou 120 (com alerta, NT 2026.002, desde 05/10/2026), número de
  // protocolo e da mesma chave.
  const prot = raiz?.nfeProc?.protNFe?.infProt;
  const autorizada = prot && ['100', '120', '150'].includes(txt(prot.cStat)) && txt(prot.nProt)
    && (!txt(prot.chNFe) || txt(prot.chNFe).toUpperCase() === chave);

  return { inf, itens, chave, protocolo: autorizada ? prot : null };
}

// ---------- formatação (sempre sobre o texto do XML: sem arredondar em ponto flutuante) ----------

export function decimal(v, min = 2, max = 10) {
  const s = txt(v, 40);
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) return s;
  let casas = (m[3] || '').replace(/0+$/, '');
  // Casas além do limite só ficam se houver: nunca se perde valor.
  if (casas.length < min) casas = casas.padEnd(min, '0');
  else if (casas.length > max && /^0*$/.test(casas.slice(max))) casas = casas.slice(0, max);
  const inteiro = m[2].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+$)/g, '.');
  return `${m[1]}${inteiro}${casas ? `,${casas}` : ''}`;
}
export const moeda = (v) => decimal(v, 2, 2);
export const quantidade = (v) => decimal(v, 0, 4);
export const unitario = (v) => decimal(v, 2, 10);

// Data e hora como escritas no XML (fuso do emitente, sem conversão).
export function data(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(txt(v));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}
export const hora = (v) => /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})/.exec(txt(v))?.[1] ?? '';

export function documento(p) {
  const cnpj = txt(p?.CNPJ);
  if (cnpj) return cnpj.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\w{2})$/, '$1.$2.$3/$4-$5');
  const cpf = txt(p?.CPF);
  if (cpf) return cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return txt(p?.idEstrangeiro);
}
export const cep = (v) => txt(v).replace(/^(\d{5})(\d{3})$/, '$1-$2');
export const fone = (v) => txt(v).replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');
// A máscara da inscrição estadual muda por UF: só a de São Paulo é aplicada.
export const ie = (v, uf) => (uf === 'SP' ? txt(v).replace(/^(\d{3})(\d{3})(\d{3})(\d{3})$/, '$1.$2.$3.$4') : txt(v));
export const chaveEmGrupos = (c) => c.match(/.{1,4}/g).join(' ');

export function enderecoLinha(e) {
  return [[txt(e?.xLgr), txt(e?.nro)].filter(Boolean).join(', '), txt(e?.xCpl)].filter(Boolean).join(' - ');
}
