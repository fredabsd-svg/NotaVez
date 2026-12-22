// Script comum (fora dos módulos): se o app não abrir, explica e oferece tentar de novo, em vez de uma tela parada.
(function () {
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
