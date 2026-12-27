import { gerarDanfse } from '../fiscal/danfse/index.js';
import { formatarDocumento } from '../util/documentos.js';
import { naoEncontrado } from '../util/erros.js';
import { config } from '../config.js';
import { exigirPrestador } from './perfil.js';
import { sincronizarEmpresa, sincronizacaoPublica, periodoDaConsulta, situacaoDoCertificado } from './notas.js';

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const publica = (t, completo = false) => ({
  id: t.id, chaveAcesso: t.chaveAcesso, nNfse: t.nNfse, competencia: t.competencia, emitidaEm: t.emitidaEm,
  valor: t.valor, valorLiquido: t.valorLiquido, issRetido: t.issRetido, situacao: t.situacao,
  homologacao: t.ambiente === 'producao_restrita',
  emitente: t.emitente ? { tipo: t.emitente.tipo, nome: t.emitente.nome, documentoFormatado: formatarDocumento(t.emitente.tipo, t.emitente.documento) } : null,
  descricao: completo ? t.descricao : (t.descricao || '').slice(0, 80),
  ...(completo ? { cTribNac: t.cTribNac, servico: t.servico, localPrestacao: t.localPrestacao, vIss: t.vIss, baixadaEm: t.baixadaEm } : {}),
});

export async function rotasTomadas(app) {
  const { repo } = app.ctx;

  // ?competencia=AAAA-MM filtra pelo mês; ?de=&ate= (AAAA-MM-DD) por período de competências;
  // ?q= por fornecedor, CNPJ, número ou chave.
  app.get('/', async (req) => {
    const p = exigirPrestador(req);
    const { de, ate } = periodoDaConsulta(req.query);
    const competencia = !de && !ate && /^\d{4}-\d{2}$/.test(req.query?.competencia || '') ? req.query.competencia : undefined;
    const q = semAcento(req.query?.q).trim();
    const LIMITE = 2000;
    let lista = await repo.listarTomadas(p.id, p.ambiente, { competencia, de, ate, limite: LIMITE + 1 });
    const limitado = lista.length > LIMITE;
    lista = lista.slice(0, LIMITE);
    if (q) {
      const dig = q.replace(/[^0-9a-z]/g, '');
      lista = lista.filter((t) => semAcento(t.emitente?.nome).includes(q) || (/^\d+$/.test(q) && String(t.nNfse || '') === q) || (dig.length >= 3 && ((t.emitente?.documento || '').toLowerCase().includes(dig) || (t.nNfse || '').includes(dig) || (t.chaveAcesso || '').includes(dig))));
    }
    const validas = lista.filter((t) => t.situacao !== 'cancelada');
    const soma = (k) => validas.reduce((s, t) => s + Number(t[k] || 0), 0).toFixed(2);
    return {
      tomadas: lista.map((t) => publica(t)),
      limitado,
      totais: { quantidade: validas.length, valor: soma('valor'), valorLiquido: soma('valorLiquido') },
      sincronizacao: await sincronizacaoPublica(repo, p),
      ...await situacaoDoCertificado(repo, p),
      porProcuracao: !!p.usaProcuracao,
    };
  });

  app.post('/sincronizar', async (req) => await sincronizarEmpresa(app, req));

  app.get('/:id', async (req) => {
    const t = await repo.tomada(exigirPrestador(req).id, req.params.id);
    if (!t) throw naoEncontrado('Nota tomada');
    return { tomada: publica(t, true) };
  });

  app.get('/:id/xml', async (req, reply) => {
    const p = exigirPrestador(req);
    const t = await repo.tomada(p.id, req.params.id);
    if (!t) throw naoEncontrado('Nota tomada');
    return reply.header('Content-Type', 'application/xml; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="NFSe-${t.chaveAcesso}.xml"`).send(await repo.xmlTomada(p.id, t.id));
  });

  app.get('/:id/danfse', async (req, reply) => {
    const p = exigirPrestador(req);
    const t = await repo.tomada(p.id, req.params.id);
    if (!t) throw naoEncontrado('Nota tomada');
    const pdf = await gerarDanfse(await repo.xmlTomada(p.id, t.id), { chave: t.chaveAcesso, marcaDagua: config.demo ? 'SIMULAÇÃO' : t.situacao === 'cancelada' ? 'CANCELADA' : null }).catch(async (e) => {
      if (e.codigo !== 'CHAVE_FORA_DO_PADRAO') throw e;
      await repo.marcarChaveIrregular(p.id, t.id); // a próxima busca na Receita procura a chave oficial
      throw new ErroApp(422, `${e.message} O XML continua disponível.`);
    });
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `${req.query?.baixar === '1' ? 'attachment' : 'inline'}; filename="DANFSe-${t.chaveAcesso}.pdf"`).send(pdf);
  });
}
