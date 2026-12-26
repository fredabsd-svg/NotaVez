# 2. Fluxo do usuário e protótipo das telas

O protótipo é o próprio PWA funcionando. As imagens abaixo são capturadas automaticamente por `server/scripts/capturar-telas.mjs` (celular de 390×844 px, mais o tema escuro e o computador), no **modo demonstração**: a Receita é simulada, e uma faixa no topo avisa isso em todas as telas. Para refazer as imagens depois de mudar a interface: `cd server && node scripts/capturar-telas.mjs`.

## 2.1 Princípios de experiência

- **Um objetivo por tela** e botão principal grande (56 px); os demais controles têm 48 px e nenhum alvo de toque fica abaixo de 44 px.
- **Linguagem comum:** "Emitida", "Rejeitada", "Pendente de confirmação", "Rascunho — ainda não é nota fiscal". Códigos oficiais aparecem só como detalhe.
- **Nada se perde:** o rascunho é salvo a cada digitação, primeiro no aparelho e depois na conta. O botão Voltar nunca apaga dados.
- **Campos extras só quando precisa:** local da prestação, código municipal e NBS ficam recolhidos. O local da prestação abre sozinho quando o serviço escolhido tem incidência no local da prestação (Anexo I). O endereço do cliente só é exigido para CNPJ ou para serviços com incidência no endereço do tomador.
- **Honestidade sobre a situação:** um rascunho nunca parece nota; "Emitida" só aparece com a chave de acesso devolvida pela Receita; sem internet, o app avisa que a nota **ainda não foi emitida**.
- **Acessibilidade:** rótulos associados aos campos, mensagens de erro ligadas por `aria-describedby`, regiões `aria-live`, foco visível, contraste AA, modo escuro e respeito a "reduzir movimento".

## 2.2 Fluxo principal

```mermaid
flowchart TD
  A[Entrar ou fazer o primeiro acesso] --> B{Empresa cadastrada?}
  B -- não --> P[Empresa pelo CNPJ: dados da Receita, município e regime]
  P --> C{Certificado A1 enviado e válido?}
  C -- não --> R0[Pode preparar rascunhos<br/>+ lista 'o que falta']
  C -- sim --> I[Início]
  B -- sim --> I
  R0 --> I
  I -->|Nova nota| N[Nova nota: cliente e valor → serviço sugerido → competência]
  I -->|Clonar a última emitida| K[Novo rascunho com cliente e serviço<br/>competência, valor, descrição e tributação a conferir]
  K --> N
  N -->|autosave| N
  N --> V[Revisão: todos os dados + validação das regras oficiais]
  V -->|erros| N
  V -->|sem internet| OFF[Aviso: rascunho salvo, ainda NÃO emitida]
  V -->|Emitir nota| E((Envio à Sefin Nacional))
  E -->|chave de acesso| OK[Emitida: chave, DANFSe em PDF, XML, compartilhar]
  E -->|erros da Receita| REJ[Rejeitada: motivo + o que fazer]
  REJ -->|Corrigir| N
  E -->|sem resposta / erro 5xx| PEN[Pendente de confirmação]
  PEN -->|Verificar situação: consulta GET /dps/id| E2{NFS-e existe?}
  E2 -- sim --> OK
  E2 -- não, após espera --> RE[Reenvia a MESMA DPS assinada] --> E
  OK --> H[Notas por mês] --> D[Detalhe] -->|Clonar esta nota| K
```

## 2.3 Telas

| # | Tela | Imagem |
|---|---|---|
| 1 | **Entrar**: usuário (CPF, CNPJ ou e-mail) e senha, como no Portal da NFS-e; explica que não usamos a senha gov.br | ![](prototipo/01-entrar.png) |
| 2 | Primeiro acesso | ![](prototipo/02-primeiro-acesso.png) |
| 3 | **Empresa pelo CNPJ**: razão social, endereço e enquadramento vêm da base pública | ![](prototipo/03-empresa-pelo-cnpj.png) |
| 4 | Dados da empresa com a lista "O que falta para emitir" | ![](prototipo/04-perfil-pendencias.png) |
| 5 | Dados da empresa: tudo pronto, com o certificado verificado e guardado cifrado | ![](prototipo/05-perfil-pronto.png) |
| 6 | **Início**: alerta mais urgente, Nova nota, Clonar a última emitida e notas recentes; resumo do mês e do ano, gráfico de 6 meses e limite anual do MEI num cartão recolhível (abre sozinho a partir de 80% do limite); atalhos | ![](prototipo/06-inicio.png) |
| 7 | **Cliente**: CPF/CNPJ, com endereço exigido só para CNPJ | ![](prototipo/07-cliente.png) |
| 8 | Clientes: busca por nome, CPF ou CNPJ | ![](prototipo/08-clientes.png) |
| 9 | **Serviço salvo**: código da lista nacional, descrição e valor de costume | ![](prototipo/09-servico.png) |
| 10 | **Nova nota**: cliente e valor primeiro, serviço (sugerido pela última nota do cliente), competência; tributação do MEI explicada | ![](prototipo/10-nova-nota.png) |
| 11 | **Revisão**: todos os dados antes de "Emitir nota"; cada erro tem um link que leva ao campo que o corrige | ![](prototipo/11-revisao.png) |
| 12 | **Resultado — Emitida**: "WhatsApp" (PDF e mensagem curta) e "E-mail" (DANFSe em PDF + XML), ver DANFSe, baixar XML e chave de acesso | ![](prototipo/12-resultado-emitida.png) |
| 13 | **Nota clonada**: campos a conferir destacados | ![](prototipo/13-nota-clonada.png) |
| 14 | **Resultado — Rejeitada**: motivo em linguagem comum + código oficial | ![](prototipo/14-resultado-rejeitada.png) |
| 15 | **Resultado — Pendente de confirmação**: "não emita de novo" | ![](prototipo/15-resultado-pendente.png) |
| 16 | **Notas**: filtro por situação, busca, competência, blocos por mês com o total emitido, "Exportar CSV" e "Buscar na Receita agora" (traz as notas emitidas fora do app e os cancelamentos) | ![](prototipo/16-notas.png) |
| 17 | Detalhe da nota, registro de comunicação e "Clonar esta nota" | ![](prototipo/17-detalhe.png) |
| 18 | **Notas tomadas**: NFS-e que fornecedores emitiram para a empresa, com totais e "Exportar CSV" | ![](prototipo/18-notas-tomadas.png) |
| 19 | Sem internet: prepara o rascunho, com aviso de que não foi emitida | ![](prototipo/19-sem-internet.png) |
| 20 | **Instalar na tela inicial** (Android e iPhone) | ![](prototipo/20-instalar.png) |

### ME/EPP do Simples Nacional

Os campos extras aparecem **só para ME/EPP**, e a alíquota do ISS aparece **só quando a regra oficial exige** (retenção pelo cliente, ou ISS fora do Simples em município não conveniado).

| # | Tela | Imagem |
|---|---|---|
| 21 | Dados da empresa: regime "ME/EPP — Simples Nacional", forma de apuração, % de tributos e alíquota do ISS para retenção | ![](prototipo/21-perfil-me-epp.png) |
| 22 | Nova nota: "O cliente vai reter o ISS" e alíquota com o valor do perfil | ![](prototipo/22-nova-nota-me-epp.png) |

### Lucro Presumido / Lucro Real

A seção de tributação mostra ISS (retenção e alíquota só quando exigida), **retenções federais** no formato da NT 007 (PIS/COFINS/CSLL somados) e o **IBS/CBS** com as opções oficiais para o serviço (NBS, forma de prestação, classificação).

| # | Tela | Imagem |
|---|---|---|
| 23 | Dados da empresa: Lucro Presumido, PIS/COFINS (com alíquotas padrão a confirmar), tributos aproximados e alíquota do ISS | ![](prototipo/23-perfil-presumido.png) |
| 24 | Nova nota: ISS retido, retenções federais e IBS/CBS (NBS e uso pessoal) | ![](prototipo/24-nova-nota-presumido.png) |

### Várias empresas, tema escuro e computador

| # | Tela | Imagem |
|---|---|---|
| 25 | **Empresas** da conta: busca, filtros e o que precisa de atenção em cada uma | ![](prototipo/25-empresas.png) |
| 26 | Início no tema escuro (segue o aparelho) | ![](prototipo/26-inicio-escuro.png) |
| 27 | Início no computador: menu com a empresa aberta, o que falta resolver nela, notas recentes e o emitido no mês | ![](prototipo/27-inicio-computador.png) |
| 28 | Notas no computador: colunas alinhadas, como tabela | ![](prototipo/28-notas-computador.png) |

### DANFSe (NT 008)

O DANFSe é gerado pelo servidor a partir do XML oficial da NFS-e. Abaixo, o do modo demonstração: tem "NFS-e SEM VALIDADE JURÍDICA" (homologação) e a marca d'água "SIMULAÇÃO". [Exemplo em PDF](exemplos/danfse-demonstracao.pdf).

| # | Tela | Imagem |
|---|---|---|
| 29 | DANFSe em PDF, página única, com QR Code da Consulta Pública | ![](prototipo/29-danfse.png) |

## 2.4 Navegação

- Celular: abas fixas **Início · Notas · Nova nota · Tomadas · Mais**; "Mais" abre Pendências (com mais de uma empresa), Clientes, Serviços, Assistente, Empresas, Conta, NF-e recebidas e Dados da empresa. Nova nota e revisão deixam a ação principal fixa logo acima das abas. Nas listas, o que é menos usado (importar, exportar, baixar em lote, buscar na Receita) fica em "Mais ações".
- Computador (≥ 900 px): menu lateral com todas as áreas e, no alto dele, a empresa aberta (nome, CNPJ, procuração e ambiente); listas viram tabelas que ordenam pelo título da coluna, e o número de colunas acompanha a largura.
- Início: só a empresa aberta (o que falta resolver nela, clonar, notas recentes e o emitido).
- Pendências: com mais de uma empresa, o menu (no celular, "Mais") traz a tela que junta o que está parado em todas: nota pendente ou rejeitada, procuração ou certificado e rascunhos, com filtro por tipo e o botão que abre a empresa certa. O número ao lado do nome é o de empresas que pedem atenção. Fora dessa tela e da lista de Empresas, nada de outra empresa aparece.
- Revisão no celular: "Emitir nota" só liga depois que a nota inteira passou pela tela; até lá, o botão diz o que falta ver e leva ao trecho.
- E-mail ao cliente: antes de enviar, um diálogo mostra para quem vai, o assunto e os anexos.
- Filtros e competência ficam no endereço (`#/notas?situacao=emitida&mes=2026-10`); voltar de um detalhe devolve a lista na mesma posição. O filtro "Canceladas" só aparece para quem tem nota cancelada.
- Troca de empresa: a barra da empresa (no computador, no alto da barra lateral) ou Ctrl/⌘ + K abre um painel sobre a tela, com busca por nome, CNPJ ou cidade e as abertas há pouco. Escolhida a empresa, a pessoa continua na mesma área e com o mesmo período e situação da lista (Notas de novembro de uma → Notas de novembro da outra). "Voltar" para um registro da empresa anterior mostra a área da empresa de agora. Com uma nota a caminho da Receita, o app não troca de empresa. Cada aba do navegador guarda a sua empresa.
- Escritório por procuração: Empresas começa pelo cartão do certificado do escritório (validade e quantas empresas o usam); a empresa nova já vem marcada "por procuração" e abre pronta para a primeira nota; a barra da empresa mostra "por procuração"; a revisão da nota diz quem assina. Se a Receita recusar a consulta por procuração, a empresa ganha o marcador "Procuração recusada pela Receita" e o Início avisa antes da emissão.
- Ambiente: produção é o normal e não leva selo; só o ambiente de testes aparece ("Testes"). Com a produção liberada, Empresas oferece "Passar para produção" às que ainda estão em testes.
- Escritório: em Empresas, "Buscar notas de todas na Receita" consulta todas as empresas com certificado válido em segundo plano e mostra o andamento; em Certificado do escritório, a lista "Empresas atendidas por procuração" liga ou desliga a procuração em várias de uma vez.
- A escolha de cliente ou serviço a partir da nota abre a lista em "modo seleção" (`#/clientes?para=<nota>`) e volta para a nota com o item aplicado. Dá para cadastrar um novo cliente no meio do caminho sem perder a nota.
- Atalhos do ícone instalado (manifest): "Nova nota", "Clonar a última emitida", "Clientes".

## 2.5 Instruções de instalação (também dentro do app, em Conta › Instalar na tela inicial)

**Android (Chrome):** abrir o Nota Sem Stress no Chrome → menu **⋮** → **Instalar app** (ou **Adicionar à tela inicial**) → **Instalar**. Quando o navegador permite, o app mostra o botão **Instalar agora**.

**iPhone (Safari):** abrir o Nota Sem Stress no Safari → botão **Compartilhar** (quadrado com seta para cima) → **Adicionar à Tela de Início** → **Adicionar**.

## 2.6 Identidade visual

- **Persona:** dono de MEI ou de pequena empresa, no celular, sem formação fiscal. Quer emitir a nota do mês em menos de um minuto e ter certeza de que deu certo.
- **Direção, "Balcão e carimbo":** o trabalho acontece em cima do balcão, e só a Receita faz o carimbo bater. Verde é o lugar (parede e menu), papel é o trabalho (folhas e listas), madeira é a mesa, azul é a tinta (o que se pode clicar e o que já foi emitido). Âmbar, vermelho e cinza tracejado são só situação, sempre com palavra e ícone. Verde nunca quer dizer "certo".
- **O carimbo azul é uma afirmação:** a marca só aparece na nota que a Receita confirmou. Simulação, ambiente de testes, cancelada e nota do Emissor Nacional ainda não conferida levam selo cinza ou tracejado com o nome da situação.
- **Logo:** o carimbo do balcão. No ícone do celular (180, 192 e 512 px e o *maskable* do Android) ele é a peça em 3D sobre a mesa; na aba do navegador, no menu e no logotipo é o mesmo carimbo em desenho simples, que se lê a partir de 16 px. O selo azul com o visto não entra no logo: ele só pode dizer "nota confirmada pela Receita". Logotipo em Bricolage Grotesque convertida em curvas, em verde escuro, com versão clara para fundo escuro. No ícone instalado, o nome curto é "Sem Stress", porque "Nota Sem Stress" é cortado nas telas iniciais do Android e do iPhone.
- **Variáveis:** parede `#033222`, tampo `#3a2a0f`, fundo `#f1ebdf`, papel `#fffcf6`, tinta `#1d2420`, azul `#0b5cab`, latão `#e8c079`, âmbar `#fff0c9` com texto `#6d4400`, vermelho `#a82318`. Letras Bricolage Grotesque (títulos) e Figtree (texto), servidas pelo próprio app; escala de 12 a 56 px; espaços em múltiplos de 4 px; raio de 6 px nas folhas e 10 px nos botões. A base fica em `web/css/app.css`; `listas.css`, `nota.css`, `inicio.css` e `telas.css` têm só o que é de cada grupo de telas. Nenhum componente usa cor literal, e os pares de cor passam no contraste AA nos dois temas. A página de apresentação (`docs/index.html`) usa a mesma paleta.
- **Imagens:** as cenas e as peças (carimbo, ampulheta, fichário etc.) foram modeladas em 3D para o app e ficam em `web/img/`. São decoração: nunca ficam atrás de texto nem dizem algo que não esteja escrito.
- **Padrões de tela:** listas em bloco com divisórias (tabela no computador), situação sempre com texto e cor, estado vazio com o próximo passo, erro com "Tentar de novo", esqueleto de carregamento só quando a tela demora.
- **Arquivos:** `web/icons/` (logo.svg, logo-escuro.svg, marca.svg, icone.svg, icone-maskable.svg, PNG 180/192/512, favicon de 32 px) e cópias em `docs/assets/`.
