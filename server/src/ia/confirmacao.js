// O cartão "Nota pronta para emitir": tudo o que vai na nota e a pessoa precisa ver ANTES de tocar em "Emitir agora".
// O que falta aqui é emitido sem ninguém ter conferido, então entra tudo o que muda valor, imposto ou destinatário.
import { municipio } from '../fiscal/tabelas.js';
import { MOTIVOS_SUBSTITUICAO } from '../util/entrada.js';

const reais = (v) => `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v) => `${Number(v).toFixed(2).replace('.', ',')}%`;
const cidade = (ibge) => { const m = municipio(ibge); return m ? `${m.nome}/${m.uf}` : ibge; };
const enderecoCurto = (e) => [e.logradouro && `${e.logradouro}, ${e.numero || 's/n'}`, e.complemento, e.bairro, e.municipioIbge && cidade(e.municipioIbge), e.cep && `CEP ${e.cep}`].filter(Boolean).join(' · ');

export function linhasDaConfirmacao(p, r) {
  const linhas = [];
  const por = (rotulo, valor) => { if (valor) linhas.push({ rotulo, valor }); };
  const t = r.tomador;
  por('Endereço do cliente', t?.endereco && enderecoCurto(t.endereco));
  por('E-mail do cliente', t?.email);
  if (r.localPrestacaoIbge && r.localPrestacaoIbge !== p.municipioIbge) por('Local da prestação', cidade(r.localPrestacaoIbge));
  const aliquota = r.pAliq ?? (r.issRetido && p.opSimpNac === '3' && p.regApTribSN === '1' ? p.aliqIssSN : null);
  if (p.opSimpNac !== '2') por('Alíquota do ISS na nota', aliquota && `${pct(aliquota)}${r.issRetido ? ` (≈ ${reais(Number(r.valor) * Number(aliquota) / 100)} retidos)` : ''}`);
  const f = r.retencoesFederais;
  if (f) {
    const contribuicoes = [f.pis && 'PIS', f.cofins && 'COFINS', f.csll && 'CSLL'].filter(Boolean).join('/');
    por('Retenção de contribuições', contribuicoes && `${contribuicoes}${f.valorContribuicoes ? `: ${reais(f.valorContribuicoes)}` : ''}`);
    por('IRRF retido', Number(f.irrf) > 0 && reais(f.irrf));
    por('INSS retido', Number(f.cp) > 0 && reais(f.cp));
  }
  if (p.opSimpNac === '3') por('Tributos aproximados (Simples)', (r.pTotTribSN ?? p.pTotTribSN) && pct(r.pTotTribSN ?? p.pTotTribSN));
  por('Código municipal', r.cTribMun);
  por('NBS', r.cNBS);
  por('IBS/CBS', r.cClassTrib && `classificação ${r.cClassTrib}${r.cIndOp ? `, indicador ${r.cIndOp}` : ''}`);
  const o = r.obra;
  if (o) por('Obra', [o.cno && `CNO ${o.cno}`, o.cib && `CIB ${o.cib}`, o.endereco && enderecoCurto(o.endereco), o.inscImobFisc && `inscrição ${o.inscImobFisc}`].filter(Boolean).join(' · '));
  return linhas;
}

// Emitir uma substituta cancela a original: precisa estar escrito em destaque, com todas as letras.
export function avisoDeSubstituicao(r) {
  const s = r.substituicao;
  return s ? `Ao emitir, a NFS-e ${s.nNfse ? `nº ${s.nNfse}` : s.chave} é CANCELADA e substituída por esta (motivo: ${s.xMotivo || MOTIVOS_SUBSTITUICAO[s.cMotivo] || 'outros'}). Não dá para desfazer.` : null;
}
