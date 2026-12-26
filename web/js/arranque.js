// Script comum (fora dos módulos): se o app não abrir, explica e oferece tentar de novo, em vez de uma tela parada.
(function () {
  // Sai do documento depois de lido: o CSS encosta a mesa na abertura (.abertura + main) e nada pode ficar no meio.
  if (document.currentScript) document.currentScript.remove();
  // Antes do app: a moldura já nasce como vai ficar (com menu, ou a tela de entrada), para nada pular.
  var conectado = false;
  try { conectado = localStorage.getItem('nss-menu') === '1'; } catch (e) { /* sem armazenamento */ }
  var rota = location.hash.split('?')[0];
  var noComeco = rota === '' || rota === '#/';
  if (conectado && rota !== '#/entrar') {
    document.body.classList.remove('sem-menu', 'sem-empresa');
    var listas = ['#/notas', '#/tomadas', '#/nfe-recebidas', '#/empresas', '#/clientes', '#/servicos'];
    var tipo = noComeco ? 'inicio' : listas.indexOf(rota) >= 0 ? 'lista' : 'trabalho';
    document.getElementById('abertura').className = 'abertura abertura-' + tipo;
    // A cena do Início abre a tela: pedida já, só no tema em uso.
    if (noComeco) {
      var cena = document.createElement('link');
      cena.rel = 'preload'; cena.as = 'image';
      cena.href = window.matchMedia('(prefers-color-scheme: dark)').matches ? '/img/abre-noite.webp' : '/img/abre.webp';
      document.head.appendChild(cena);
    }
  } else if (!conectado && (noComeco || rota === '#/entrar')) {
    document.body.classList.add('tela-entrada');
    document.getElementById('abertura').className = 'abertura abertura-entrada';
  }

  var avisou = false;
  function falhou() {
    if (avisou || document.documentElement.dataset.pronto) return;
    avisou = true;
    var main = document.getElementById('conteudo');
    var caixa = document.createElement('div');
    caixa.className = 'cartao cartao-alerta';
    caixa.setAttribute('role', 'alert');
    var p = document.createElement('p');
    p.textContent = 'O app não terminou de abrir. Confira a conexão e tente de novo. Suas notas e rascunhos não foram alterados.';
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-primario'; b.textContent = 'Tentar de novo';
    b.onclick = function () { location.reload(); };
    caixa.appendChild(p); caixa.appendChild(b);
    main.replaceChildren(caixa);
  }
  // Um módulo que não carregou impede o app inteiro de rodar: avisa na hora.
  window.addEventListener('error', function (e) { if (e.target && e.target.tagName === 'SCRIPT') falhou(); }, true);
  setTimeout(falhou, 60000);
})();
