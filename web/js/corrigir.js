// Cada erro (da revisão ou da recusa da Receita) leva direto à tela e ao campo que o corrige:
// cadastro do cliente, Dados da empresa, certificado ou o campo da própria nota.

// Códigos oficiais da Receita (Anexo I) e o campo do app que resolve cada um.
const CERTIFICADO = ['E0714', 'E0715', 'E0716', 'E0717', 'E0718', 'E1200', 'E1203', 'E1205', 'E1207', 'E1208', 'E1209'];
const POR_CODIGO = {
  ...Object.fromEntries(CERTIFICADO.map((c) => [c, 'certificado'])),
  // Cliente (tomador)
  E0188: 'tomador.documento', E0190: 'tomador.documento', E0206: 'tomador.documento', E0207: 'tomador.documento', E0202: 'tomador.documento',
  E0235: 'tomador.endereco', E0238: 'tomador.endereco', E0240: 'tomador.endereco', E0247: 'tomador.email', E0204: 'tomador',
  // Empresa (emitente)
  E0010: 'perfil.avancadas', E0116: 'perfil.avancadas', E0119: 'perfil.avancadas', E0120: 'perfil.avancadas', DPS_DE_OUTRO_SISTEMA: 'perfil.avancadas',
  E0041: 'perfil.municipio', E0084: 'perfil.municipio', E0080: 'perfil.cnpj', E0166: 'perfil.regime', E0712: 'perfil.regime',
  E0678: 'perfil.federais', E0684: 'perfil.federais', E0690: 'perfil.federais',
  // Campos da nota
  E0015: 'competencia', E0016: 'competencia', E0850: 'competencia',
  E0310: 'servico', E0372: 'servico', E0370: 'obra', E0380: 'obra',
  E0928: 'imovel', E0931: 'imovel', E0932: 'imovel', E0933: 'imovel',
  E0595: 'tributacao', E0619: 'tributacao', E0621: 'tributacao', E0628: 'tributacao', E0640: 'tributacao', E0667: 'tributacao',
  E0699: 'retencoes', E0700: 'retencoes', E0701: 'retencoes', E0720: 'retencoes', E0724: 'retencoes',
  E0322: 'ibscbs.nbs', E0901: 'ibscbs.cIndOp', E0958: 'ibscbs.cClassTrib', E0965: 'ibscbs.cClassTrib', E0972: 'ibscbs.cClassTrib',
};

export const campoDoErro = (e) => e?.campo || POR_CODIGO[e?.codigo] || POR_CODIGO[e?.regra] || null;

// { href, rotulo } do lugar que corrige o erro, ou null quando o app não sabe onde fica (ex.: falha de formato).
export function destinoDoErro(e, { notaId, clienteId = null, porProcuracao = false }) {
  const c = campoDoErro(e);
  if (!c) return null;
  if (c === 'tomador' || c.startsWith('tomador.')) {
    if (!clienteId) return { href: `#/clientes?para=${encodeURIComponent(notaId)}`, rotulo: 'Escolher o cliente' };
    const foco = c === 'tomador.endereco' ? 'endereco' : c === 'tomador.documento' ? 'documento' : c === 'tomador.email' ? 'email' : c === 'tomador.fone' ? 'fone' : null;
    return {
      href: `#/clientes/${encodeURIComponent(clienteId)}?para=${encodeURIComponent(notaId)}${foco ? `&campo=${foco}` : ''}`,
      rotulo: foco === 'endereco' ? 'Corrigir o endereço do cliente' : 'Corrigir o cadastro do cliente',
    };
  }
  // O motivo se escreve ao pedir a substituição, a partir da NFS-e original: não há campo na nota.
  if (c === 'substituicao') return { href: '#/notas', rotulo: 'Ir para as notas' };
  if (c === 'certificado') return porProcuracao ? { href: '#/procurador', rotulo: 'Ver o certificado do escritório' } : { href: '#/perfil?secao=certificado', rotulo: 'Ver o certificado' };
  if (c.startsWith('perfil.') || c === 'regime') return { href: '#/perfil', rotulo: 'Corrigir em Dados da empresa' };
  return { href: `#/nota/${encodeURIComponent(notaId)}?campo=${encodeURIComponent(c)}`, rotulo: 'Corrigir na nota' };
}

// Destaca a seção e põe o cursor no campo, depois que a tela chegou (o roteador devolve a rolagem antes).
export function levarAoCampo(alvo) {
  if (!alvo) return;
  setTimeout(() => {
    const secao = alvo.closest('section, details') || alvo;
    secao.classList.add('destaque-campo');
    setTimeout(() => secao.classList.remove('destaque-campo'), 2500);
    alvo.scrollIntoView({ block: 'center' });
    const entrada = alvo.matches('input, select, textarea, a, button') ? alvo : alvo.querySelector('input, select, textarea');
    entrada?.focus({ preventScroll: true });
  }, 80);
}
