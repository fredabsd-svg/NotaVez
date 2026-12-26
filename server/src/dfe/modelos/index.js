// Os documentos que o app emite direto na SEFAZ. Cada modelo é uma pasta ao lado, com o que só ele sabe; o caminho comum
// (número, assinatura, gravação antes do envio, conferência do que ficou sem resposta, cancelamento) está em ../servico.js.
//
// Contrato de um modelo (funções puras: não falam com o banco nem com a rede):
//
//   codigo, nome, nomeLongo      '65', 'NFC-e', 'Nota Fiscal de Consumidor Eletrônica'
//   elemento                     elemento assinado ('infNFe', 'infCte', 'infNFCom')
//   configPadrao(prestador)      dados próprios do modelo na configuração, ao ligar
//   validarConfig(dados, ctx)    [{ campo, mensagem }]; ctx = { prestador, emitente, ambiente }
//   normalizar(rascunho)         rascunho só com os campos conhecidos, nos formatos certos (nunca confia na tela)
//   validar(ctx)                 [{ campo, mensagem }] do rascunho; ctx = { prestador, emitente, config, ambiente, rascunho, em (Date), uf ('TO'),
//                                cUF ('17'), respTec ({ cnpj, contato, email, fone } | null), versaoApp }. `campo` usa o caminho no rascunho (itens.0.ncm)
//   avisos(ctx)                  [texto] que a pessoa precisa saber, sem impedir a emissão (opcional)
//   previa(ctx)                  [[rótulo, texto]] do que o app calculou (CFOP, tributos), para conferir na revisão, antes de emitir
//   resumo(rascunho)             { valor: '0.00', destinatario: { nome, documento } | null }
//   finalDaChave(codigo)         o que vem depois do tipo de emissão na chave
//   montar(ctx)                  XML sem assinatura, já com o suplemento do QR Code; ctx acima + { serie, numero, codigo, chave, emissao (com fuso) }.
//                                A base assina `elemento` e põe a <Signature> no fim do documento
//   xsd: { pasta, raiz }         esquema oficial, conferido antes do envio (ou uma lista; com `trecho: 'rodo'`, confere só esse elemento;
//                                pode ser função de ctx, quando o esquema muda com a data de emissão)
//   endereco(uf, ambiente, servico)  servico: autorizacao | consulta | evento | status
//   pedidoAutorizacao(xml, ctx), pedidoConsulta(chave, ctx), pedidoCancelamento({ chave, protocolo, justificativa }, ctx, assinar)
//                                { servico, acao, corpo (o conteúdo do Body do SOAP), cabecalho?, xmlEvento? }; assinar(xml, elemento) → XML assinado
//   lerAutorizacao(texto), lerConsulta(texto)   null (não é a resposta esperada) ou { cStat, motivo, protocolo }
//                                protocolo = null ou { cStat, motivo, numero, em, chave, xml }
//   lerEvento(texto)             null ou { cStat, motivo, protocolo, em, xml }
//   juntar(xmlAssinado, protocoloXml)           documento autorizado (nfeProc, cteProc, nfcomProc)
//   pdf(xmlAutorizado, { cancelada }) Promise<Buffer>
//   normalizarConfig(dados)      configuração só com os campos conhecidos
//   normalizarProduto(p), validarProduto(p, ctx)   cadastro de produtos (opcional); p.codigo é único na empresa
//   catalogo                     código do modelo dono do cadastro de produtos (opcional; a NF-e usa o da NFC-e)
//   juntarEvento(xmlEvento, retornoXml)            evento registrado (opcional)
//   pedidoCorrecao({ chave, sequencia, texto }, ctx, assinar), maximoCorrecoes   carta de correção (opcional)
//   tamanhoDoCodigo              dígitos do código numérico da chave (8; na NFCom, 7)
//   prazoReenvioMs               até quando o MESMO XML pode ser reenviado (a SEFAZ recusa data de emissão antiga)
//   explicar(cStat)              ajuda em linguagem comum para as rejeições mais frequentes (ou null)
//   limiteCancelamento(autorizadoEm)            Date | null, só para orientar a tela
import nfe from './nfe/index.js';
import nfce from './nfce/index.js';
import cte from './cte/index.js';
import nfcom from './nfcom/index.js';

export const MODELOS = { 55: nfe, 65: nfce, 57: cte, 62: nfcom };
export const modeloDe = (codigo) => MODELOS[codigo] ?? null;
