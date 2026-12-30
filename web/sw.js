// Service worker: guarda só a "casca" do app (HTML, CSS, JS, ícones) para abrir
// sem internet. Respostas da API NUNCA são guardadas aqui (dados fiscais e pessoais).
// A versão termina com o resumo do conteúdo da casca: "npm run versao-web" (em server/) atualiza, e um teste confere.
const VERSAO = 'notavez-v34-e45d769a';
const CASCA = [
  '/', '/index.html', '/manifest.webmanifest', '/css/app.css', '/css/listas.css', '/css/nota.css', '/css/inicio.css', '/css/telas.css',
  '/js/arranque.js', '/js/app.js', '/js/api.js', '/js/ui.js', '/js/store.js', '/js/rascunho.js', '/js/corrigir.js', '/js/trocar-empresa.js',
  '/js/views/entrar.js', '/js/views/conta.js', '/js/views/duas-etapas.js', '/js/views/inicio.js', '/js/views/clientes.js', '/js/views/servicos.js', '/js/views/nota.js',
  '/js/views/revisao.js', '/js/views/resultado.js', '/js/views/historico.js', '/js/views/perfil.js', '/js/views/instalar.js',
  '/js/views/empresas.js', '/js/views/pendencias.js', '/js/views/tomadas.js', '/js/views/nfe-recebidas.js', '/js/views/sefaz.js', '/js/views/sefaz-nfce.js', '/js/views/sefaz-nfe.js', '/js/views/sefaz-cte.js', '/js/views/sefaz-nfcom.js', '/js/views/onedrive.js', '/js/views/assistida.js', '/js/views/procurador.js', '/js/views/assistente.js', '/js/views/assistente-config.js', '/js/ia-partes.js', '/js/markdown.js', '/js/views/empresas-lote.js', '/js/views/backup.js', '/js/views/email.js', '/js/cnpj.js', '/js/zip.js', '/js/periodo.js', '/js/lote.js',
  '/icons/icone.svg', '/icons/marca.svg', '/icons/logo.svg', '/icons/logo-escuro.svg', '/icons/favicon-32.png',
  '/icons/icone-192.png', '/icons/icone-512.png', '/icons/icone-180.png',
];

// Letras e imagens têm cache próprio, para uma versão nova do app não baixar tudo de novo: o nome só muda quando algum
// arquivo de web/img ou web/fontes muda ("npm run versao-web" calcula). Aqui vai o que a moldura precisa sem internet
// (cenas, parede, tampo, marcas e peças pequenas); as demais imagens entram quando aparecem pela primeira vez.
const ARTE = 'notavez-arte-993190a6';
const PECAS = ['ampulheta', 'arquivo', 'assistente', 'busca', 'carimbo', 'certificado', 'clientes', 'concluido', 'conta', 'email', 'empresa', 'erro', 'escaninho', 'fichario', 'nfe', 'notas', 'pasta-rascunho', 'sem-acesso', 'servicos', 'vazio'];
const MOLDURA = [
  '/fontes/texto.woff2', '/fontes/titulo.woff2',
  ...['abre', 'abre-marca', 'cel', 'cel-marca', 'entrada', 'muro', 'mesa'].flatMap((n) => [`/img/${n}.webp`, `/img/${n}-noite.webp`]),
  '/img/marca.svg', '/img/marca-simulacao.svg', '/img/marca-vazia.svg',
  ...PECAS.map((n) => `/img/pecas/${n}-p.webp`),
  // Vazio e erro aparecem justamente quando a rede falha.
  ...['busca', 'erro', 'sem-acesso', 'vazio'].map((n) => `/img/pecas/${n}.webp`),
];

self.addEventListener('install', (e) => {
  // 'reload': direto do servidor, sem o cache do navegador, para nenhuma peça ser da versão anterior.
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(CASCA.map((u) => new Request(u, { cache: 'reload' })))).then(async () => {
    const arte = await caches.open(ARTE);
    // Só o que ainda não está guardado; uma imagem que falhe não impede o app de ser instalado.
    await Promise.all(MOLDURA.map(async (u) => { if (!(await arte.match(u))) await arte.add(new Request(u, { cache: 'reload' })).catch(() => {}); }));
  }).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSAO && k !== ARTE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  // A casca sai sempre da cópia desta versão: abre na hora e nunca mistura arquivos de duas versões (o que deixava a
  // tela em branco). Versão nova = VERSAO nova: o navegador baixa este arquivo a cada abertura, guarda a casca nova
  // inteira e só então troca. O que não é da casca (páginas de privacidade, etc.) vem da rede.
  if (url.pathname.startsWith('/img/') || url.pathname.startsWith('/fontes/')) {
    e.respondWith(caches.open(ARTE).then(async (c) => {
      const guardada = await c.match(url.pathname);
      if (guardada) return guardada;
      const r = await fetch(e.request, { cache: 'no-cache' });
      if (r.status === 200) e.waitUntil(c.put(url.pathname, r.clone()));
      return r;
    }));
    return;
  }
  const pagina = e.request.mode === 'navigate' && ['/', '/index.html'].includes(url.pathname);
  if (!pagina && !CASCA.includes(url.pathname)) {
    if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('/index.html')));
    return;
  }
  e.respondWith(caches.open(VERSAO).then((c) => c.match(pagina ? '/index.html' : url.pathname)).then((r) => r || fetch(e.request)));
});
