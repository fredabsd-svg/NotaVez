<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/marca-nota-sem-stress-escuro.svg">
    <img src="docs/assets/marca-nota-sem-stress.svg" alt="Nota Sem Stress" width="320">
  </picture>
</p>

<h3 align="center">Nota fiscal de serviço sem stress, pelo celular.</h3>

<p align="center">
  App instalável (PWA) para emitir a <strong>NFS-e do Padrão Nacional</strong> em poucos toques:<br>
  MEI, ME/EPP do Simples Nacional, Lucro Presumido e Lucro Real.
</p>

<p align="center">
  <img alt="Testes" src="https://img.shields.io/badge/testes-automatizados-1a7f37">
  <img alt="NFS-e" src="https://img.shields.io/badge/NFS--e-leiaute%20v1.01%20%2B%20IBS%2FCBS-0b5cab">
  <img alt="DANFSe" src="https://img.shields.io/badge/DANFSe-NT%20008-0b5cab">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B-339933">
  <img alt="Vercel + Neon" src="https://img.shields.io/badge/Vercel-%2B%20Neon%20(Postgres)-000000">
  <img alt="Licença MIT" src="https://img.shields.io/badge/licen%C3%A7a-MIT-57606a">
</p>

<p align="center">
  <a href="#como-experimentar"><strong>Experimentar em 1 minuto</strong></a> ·
  <a href="docs/02-fluxo-e-prototipo.md">Ver todas as telas</a> ·
  <a href="docs/01-requisitos-oficiais.md">Requisitos oficiais</a>
</p>

<p align="center">
  <img src="docs/assets/vitrine-nota-sem-stress.png" alt="Telas do Nota Sem Stress: início com o resumo do mês, lista de notas por competência, nota emitida e o DANFSe em PDF" width="100%">
</p>

> [!IMPORTANT]
> **Situação atual:** o servidor sobe em **produção** (notas fiscais de verdade) e foi feito para o escritório que atende as empresas por **procuração eletrônica**. Os testes automatizados cobrem emissão, contas e sincronização contra uma Receita **simulada**; a integração **ainda não foi exercitada contra a Receita real**. São as primeiras consultas e a primeira nota de cada regime que confirmam endereços, assinatura e formato das respostas: comece por "Conferir todas na Receita" (só leitura, nada é emitido) e acompanhe a primeira emissão. Quem quiser ensaiar antes usa o ambiente de testes da Receita ([roteiro em `docs/05`](docs/05-testes-homologacao.md#52-roteiro-no-ambiente-oficial-de-produção-restrita)).

## Por que Nota Sem Stress

| | |
|---|---|
| **Entrar como no Portal da NFS-e** | Usuário CPF/CNPJ (ou e-mail) e senha, "Fazer primeiro acesso", "Esqueci a minha senha" e **Entrar com gov.br** (Login Único, quando configurado). "Manter conectado" deixa o app aberto no aparelho sem pedir login de novo. |
| **Sem certificado? Emissão assistida** | A Receita só aceita aplicativos com o certificado A1. Sem ele, o app monta o roteiro da nota na ordem das telas do **Emissor Nacional** (com botões de copiar), você emite no site oficial com usuário e senha ou gov.br e traz o XML: a nota entra no histórico com DANFSe e pode ser clonada. |
| **Procuração eletrônica: o caminho principal** | Desde 1º/11/2026 a Receita aceita procuração eletrônica NFS-e também na API: o escritório envia **um único certificado** (e-CNPJ ou e-CPF do contador) e emite e busca as notas de todas as empresas que concederam a procuração. A empresa nova **já nasce por procuração**, as existentes são marcadas várias de uma vez, e o app mostra, por empresa, se a Receita **aceitou ou recusou** a procuração na última consulta, antes de qualquer nota ser emitida. |
| **Várias empresas na mesma conta** | Escritórios cadastram quantas empresas quiserem e escolhem numa lista (com busca e filtros como "sem certificado" ou "pendências"). Cada empresa tem seu ambiente: emitir, clonar, notas emitidas, **notas tomadas**, clientes, serviços e dados fiscais. |
| **Troca rápida de empresa** | Trocar pela barra do topo mantém a área: das notas de uma empresa para as notas da outra. A lista guarda as **abertas há pouco**, e digitar parte do nome ou do CNPJ e apertar Enter abre a primeira encontrada. |
| **Sincronização com a Receita** | Com certificado (da empresa ou do escritório), o app busca no Ambiente de Dados Nacional as notas que a empresa **emitiu fora do app** (Emissor Nacional, outro sistema) e as guarda em "Notas" com o XML oficial e o DANFSe. Cancelamento feito no portal aparece como **Cancelada** e sai dos totais. A busca roda **sozinha de hora em hora** para todas as empresas com certificado, por empresa com um toque, ou para **todas as empresas de uma vez**. |
| **Cadastro pelo CNPJ** | Digitou o CNPJ, o app busca na base pública da Receita a razão social, o endereço, o município e o **enquadramento** (MEI, Simples, Lucro Presumido ou Real) — para a empresa e para os clientes. |
| **Cancelar e substituir** | Na nota emitida, "Corrigir esta nota": **Substituir** cria uma nota igual, ligada à original, para corrigir e emitir (a Receita cancela a original); **Cancelar** envia o evento de cancelamento assinado, com motivo, e confirma na Receita se a resposta se perder. |
| **Notas tomadas** | Baixa do Ambiente de Dados Nacional as NFS-e que fornecedores emitiram para a empresa, marca as canceladas e mostra totais do mês, PDF, XML e **exportação em CSV**. |
| **Emitir em poucos toques** | A nota começa por cliente e valor; o serviço da última nota daquele cliente vem sugerido; revisão em uma tela, e cada erro leva direto ao campo que o corrige (cadastro do cliente, dados da empresa, certificado ou o campo da nota). **"Clonar a última emitida"** refaz a nota do mês com novos identificadores e pede para conferir competência, valor, descrição e tributação. |
| **Resumo do mês à vista** | O Início abre pelo que se faz todo dia (alerta, Nova nota, Clonar e notas recentes); num cartão recolhível, ele mostra quanto foi emitido no mês e no ano, o gráfico dos últimos 6 meses e, para o MEI, quanto do **limite anual** (R$ 81.000,00 em 2026) as notas emitidas pelo app já ocupam. Avisa também quando o certificado está perto de vencer. |
| **Histórico que fecha o mês** | Notas agrupadas por competência com o total emitido, busca, filtros por situação e **exportação em CSV** para o contador. No computador, a lista vira tabela. |
| **Sem susto com a Receita** | As regras oficiais (Anexo I) rodam **antes** do envio e aparecem em linguagem comum. Se a resposta não vier, o app **consulta antes de reenviar** e mantém a mesma DPS nos reenvios. |
| **Honesto sobre a situação** | "Emitida" só aparece com a chave de acesso oficial. Rascunho, envio pendente e simulação nunca se passam por nota fiscal. |
| **Pronto para imprimir e enviar** | **DANFSe em PDF no modelo da NT 008**, com QR Code da Consulta Pública, gerado a partir do XML oficial. Na nota emitida, **WhatsApp** compartilha o PDF com uma mensagem curta (no celular, em um toque; no computador, com o link da Consulta Pública) e **E-mail** manda o PDF e o XML, para o e-mail do cadastro do cliente (editável), com o texto do seu modelo (número, competência, valor e retenção preenchidos sozinhos; a IA escreve o tipo do serviço e ajusta quando você pede), que você revisa antes. O e-mail sai pela sua conta Google ou Microsoft ("Entrar com…", sem senha guardada) ou pelo SMTP do seu domínio. [Detalhes](docs/11-email-das-notas.md) |
| **NF-e recebidas (mercadorias)** | Na aba Tomadas, as NF-e emitidas contra o CNPJ da empresa, trazidas **direto da SEFAZ, sem custo** (ou pela ACBr API), com o **prazo de manifestação** em cores (90 dias da autorização; Ciência em 10), filtro "vence em até N dias" e **manifestação em lote**. [Detalhes](docs/13-nfe-recebidas.md) |
| **NF-e, NFC-e, CT-e e NFCom** | Venda de produtos (dentro e fora do estado), venda ao consumidor, frete rodoviário e internet/telefonia, emitidos **direto na SEFAZ, sem custo por nota**, com o certificado A1 da empresa. A revisão mostra o CFOP e os impostos calculados antes de emitir; DANFE, DACTE e DANFE-COM saem do próprio app; cancelamento incluído. [Detalhes e limites](docs/15-nfce-cte-nfcom.md) |
| **Cópia no OneDrive** | Sozinha, do histórico inteiro às notas novas: o XML e o PDF das notas de todas as empresas vão para o OneDrive, numa pasta por empresa › tipo (NF-e, NFS-e prestadas e tomadas, NFC-e, CT-e e NFCom) › mês. [Detalhes](docs/14-onedrive.md) |
| **Funciona sem internet** | Prepara a nota offline como rascunho e avisa que ela **ainda não foi emitida**. |
| **Assistente fiscal com IA** | Um chat que já conhece os parâmetros do emissor (empresa, regime, alíquotas, certificado, clientes, serviços, faturamento) e tem no System Prompt as regras da NFS-e Nacional, ISS, Simples, MEI, Presumido/Real, retenções e IBS/CBS. Ele **emite a nota sozinho** pelas mesmas regras e máquina de estados das telas: por padrão mostra o resumo com o botão "Emitir agora"; o modo autônomo envia direto. Funciona com Anthropic, OpenAI, xAI (Grok), OpenRouter, DeepSeek, Qwen, Kimi, GLM, MiniMax, Doubao, ERNIE, StepFun e qualquer API compatível com OpenAI. [Detalhes](#assistente-de-ia) |
| **Backup e restauração** | Conta › Backup e Restauração: um arquivo `.nsbackup` cifrado com a sua senha (AES-256-GCM) com tudo da conta, conferido pelo servidor e pelo aparelho antes de dizer "pronto". A restauração confere o arquivo, guarda um backup de segurança do estado atual e troca os dados numa operação única que se desfaz sozinha se algo falhar. [Detalhes](docs/10-backup-e-restauracao.md) |
| **Verificação em duas etapas** | Opcional: além da senha (ou do gov.br), o código de 6 números do Google Authenticator, Microsoft Authenticator ou outro, com 10 códigos de reserva para quando faltar o celular. |
| **Dados protegidos** | Não pede nem guarda a senha gov.br. Certificado A1, CPF, CNPJ e dados dos clientes ficam cifrados (AES-256-GCM), e toda operação fica registrada. O nome da empresa é gravado como foi informado: se a razão social traz o CPF (MEI antigo), ele aparece nesse nome. |

## Para quem

| Regime | O que o app faz |
|---|---|
| **MEI** | Emite com a tributação do MEI já resolvida. |
| **ME/EPP do Simples Nacional** | Confere o convênio do município, retenção do ISS pelo cliente, ISS fora do Simples e `% aproximado` de tributos. |
| **Lucro Presumido / Real** | PIS/COFINS, retenções federais (NT 007) e o grupo **IBS/CBS** com as opções oficiais para cada serviço (Ato Conjunto RFB/CGIBS nº 4/2026). |

## Assistente de IA

Em **Assistente › Configurar**, cada conta escolhe o provedor, o modelo e informa a **própria chave de API** (guardada cifrada no servidor; nunca volta para o aparelho). As chamadas ao provedor saem do servidor, nunca do navegador.

- **O que ele sabe:** o System Prompt tem duas partes. A fixa (em cache no provedor) traz as regras do produto, o roteiro de emissão e o conhecimento fiscal: NFS-e Padrão Nacional (DPS, Anexo I, códigos de erro, convênio, incidência do ISS pela LC 116), MEI, Simples (regApTribSN, Fator R, anexos, retenção de ISS), Lucro Presumido/Real (PIS/COFINS, IRRF, CSRF, INSS, retenção de órgãos federais) e a Reforma Tributária (IBS/CBS, cClassTrib, cIndOp). A variável é lida do emissor a cada mensagem: data, empresa aberta com todos os parâmetros fiscais, certificado, pendências para emitir, pacote de regras vigente, faturamento, limite do MEI, serviços salvos e as demais empresas da conta.
- **O que ele faz:** ferramentas sobre o próprio app (consultar empresas, clientes, CNPJ, serviços, código nacional e opções de IBS/CBS, criar e ajustar rascunho, validar, **emitir**, verificar pendente, clonar, faturamento, análise das notas por cliente, serviço, mês ou município, alíquota efetiva do Simples e Fator R, notas tomadas, NF-e recebidas, sincronizar com a Receita). Toda ferramenta passa pela validação oficial, pela auditoria (`via: ia`) e pelo dono da empresa: a IA nunca alcança empresa de outra conta.
- **Emissão:** por padrão, *com confirmação*: o assistente prepara e valida a nota e o chat mostra o resumo com **Emitir agora**; se o rascunho mudar depois da revisão, a confirmação é recusada. No modo **autônomo** (ligado pela pessoa, com aviso), o assistente emite sozinho quando o pedido tem dados completos. Nos dois modos valem as regras de sempre: só "emitida" com chave de acesso, pendente é verificada e nunca reenviada.
- **Ao vivo:** a resposta é transmitida (Server-Sent Events) enquanto é escrita: o resumo do raciocínio, cada consulta com o que foi procurado e encontrado, e o texto. **Parar** interrompe entre um passo e outro (um envio à Receita em curso termina). Fechou o app no meio? A resposta termina no servidor e aparece ao voltar.
- **Conversas por empresa:** cada conversa pertence à empresa em que começou, e o histórico mostra só as da empresa aberta. Com outra empresa aberta, o servidor recusa a mensagem, para nada sair pela empresa errada.
- **Provedores:** Anthropic pela SDK oficial (`@anthropic-ai/sdk`, com cache do prompt fixo, raciocínio devolvido intacto e fallback do servidor nos modelos que aceitam); os demais pelo formato Chat Completions da OpenAI. "Outro compatível com OpenAI" aceita um endereço próprio, só `https` e servidor público.
- **Padrão da instalação (opcional):** `NOTAVEZ_IA_PROVEDOR`, `NOTAVEZ_IA_MODELO`, `NOTAVEZ_IA_CHAVE` e `NOTAVEZ_IA_BASE_URL` servem às contas que não configuraram a própria chave. Como o cadastro é aberto, cada uma dessas contas tem um teto de pedidos por dia: `NOTAVEZ_IA_COTA_DIARIA` (padrão 100; 0 = a chave do servidor não é usada).

> [!NOTE]
> As mensagens e os dados que o assistente consulta (nomes, CPF/CNPJ, valores) são enviados ao provedor escolhido. As conversas ficam cifradas no banco (AES-256-GCM); ficam guardadas as 50 mais recentes de cada empresa.

## DANFSe local (NT 008)

A API de DANFSe da Receita foi desativada em 03/08/2026, e o documento auxiliar passou a ser gerado por quem emite. O Nota Sem Stress gera o PDF **a partir do XML oficial da NFS-e** (nunca do rascunho), seguindo a NT 008 v1.02:

- A4 retrato, **página única**, blocos e grade do Anexo I, sombreamento e espessuras de linha da norma.
- Cabeçalho com a logomarca da NFS-e, **"DANFSe v2.0"** e, em homologação, **"NFS-e SEM VALIDADE JURÍDICA"** em vermelho.
- QR Code para `nfse.gov.br/ConsultaPublica` com a chave de acesso.
- Descrições em vez de códigos, reticências nos limites da NT, traço nos campos vazios e as supressões permitidas (tomador, destinatário, intermediário, ISSQN).
- Linha de **Totais Aproximados dos Tributos** (Lei 12.741/2012) sempre presente.
- No modo demonstração, marca d'água **"SIMULAÇÃO"**.

[Veja um exemplo em PDF](docs/exemplos/danfse-demonstracao.pdf) · rota `GET /api/notas/{id}/danfse`

## Como experimentar

Requisitos: **Node.js 22+**. O banco é PostgreSQL: na Vercel, o Neon; no computador, um Postgres embutido (PGlite) que não precisa instalar nada.

```bash
cd server
npm install
npm run demo      # abre em http://localhost:8080 com a Receita SIMULADA
```

O terminal mostra um CNPJ e um certificado **fictício** para testar o app inteiro. Uma faixa fixa avisa que nada ali é nota fiscal real.
Contas, empresas e certificados da demonstração ficam em `server/dados-demo/` e **continuam depois de reiniciar** (apague a pasta para começar do zero). Esqueceu a senha? Use o código de recuperação mostrado no primeiro acesso, ou "Esqueci a minha senha": na demonstração o link aparece no terminal.

```bash
npm test          # regras fiscais, emissão, contas, offline, operação e segurança
npx playwright install chromium
npm run test:web  # fluxo móvel no Chromium, com Receita simulada e CSP ativa
```

## Publicar na Vercel (com banco Neon)

O repositório já vem pronto para a Vercel (`vercel.json`): o PWA (`web/`) sai como site estático, a API roda numa função (`api/index.mjs`, o mesmo servidor do app) e o banco é o **Neon** (Postgres). É o mesmo caminho da Agenda Fiscal.

1. Em [vercel.com](https://vercel.com), entre com o GitHub e crie um projeto importando este repositório. Deixe o *Framework* como **Other**, a pasta raiz como está e os comandos padrão: o `vercel.json` já diz como instalar, montar e publicar.
2. No projeto, em **Storage › Create Database › Neon**, crie o banco e ligue-o ao projeto. Isso cria a variável `DATABASE_URL`.
3. Em **Settings › Environment Variables**, para *Production*:
   - `NOTAVEZ_MASTER_KEY` (**obrigatória**): 32 bytes em base64, gerados uma única vez com `npm run gerar-chave` (na pasta `server`) ou `openssl rand -base64 32`. Ela cifra certificados A1, CPF/CNPJ, clientes, notas e chaves de IA. **Guarde uma cópia num cofre**: sem ela, os dados do banco não podem ser lidos; nunca a troque num banco em uso.
   - `CRON_SECRET` (**obrigatória**): um texto longo e aleatório. É a senha das tarefas agendadas: **sem ela nenhuma roda** (verificar notas pendentes, buscar notas na Receita, ler as NF-e recebidas e copiar para o OneDrive); os registros mostram só erro 401.
   - Para emitir **NF-e e NFC-e em AM, MS, PE, PR, SC e TO**: `NOTAVEZ_RESPTEC_CNPJ`, `_CONTATO`, `_EMAIL` e `_FONE` (o responsável técnico pelo sistema, que vai dentro da nota; [detalhes](docs/15-nfce-cte-nfcom.md)).
   - Opcionais: `NOTAVEZ_PRODUCAO_LIBERADA=0` para um servidor só de ensaio (ambiente de testes da Receita); `NOTAVEZ_IA_PROVEDOR`, `NOTAVEZ_IA_MODELO` e `NOTAVEZ_IA_CHAVE` para um assistente de IA padrão; as do gov.br e da recuperação de senha por e-mail (veja `ops/notavez.env.example`).
4. Faça um novo deploy (**Deployments › Redeploy**). O build de produção cria e atualiza as tabelas no Neon (`server/scripts/migrar.mjs`). Os deploys de pré-visualização **não** mexem no banco: como eles usam o mesmo `DATABASE_URL` da produção por padrão, ligue a eles um banco separado (variável `DATABASE_URL` só para *Preview*) e, nele, `NOTAVEZ_MIGRAR_PREVIEW=1`.
5. Abra o endereço do projeto (ex.: `https://nota-sem-stress.vercel.app`), crie a conta e siga o roteiro do escritório abaixo.

> [!WARNING]
> Na Vercel a produção é o padrão: **as notas emitidas são notas fiscais de verdade**. Comece por "Conferir todas na Receita" (só leitura) e acompanhe a primeira emissão de cada regime.

**O que muda na Vercel em relação a um servidor próprio**
- **Tarefas agendadas** (`schedules` no `vercel.json`): a busca na Receita das notas emitidas e tomadas de todas as empresas, e das NF-e recebidas, roda **de hora em hora**. A fila anda em rodízio (quem está há mais tempo sem consulta vai primeiro), pula empresa consultada há menos de 30 minutos e para antes do tempo máximo da função; o que faltar fica para a hora seguinte. A verificação de notas pendentes roda junto (e há um agendamento diário só dela); uma nota pendente também se resolve na hora pelo botão "Verificar situação". Num servidor contínuo (`npm start`), tudo isso roda sozinho (`NOTAVEZ_SINCRONIZACAO_HORAS`).
- **Cópia para o OneDrive**: anda por uma fila ([Vercel Queues](https://vercel.com/docs/queues), beta, incluída no Hobby), na função privada `api/onedrive-fila.mjs`. Um agendamento a cada 15 minutos só confere se ficou algo para trás. Os três agendamentos somam cerca de 3.750 execuções por mês, das 5.000 do Hobby ([docs/14](docs/14-onedrive.md)).
- **"Conferir todas na Receita"** responde quando a busca termina (a função tem até 300 s). Com muitas empresas, o que não couber fica para a tarefa agendada.
- **Backup:** o Neon guarda o histórico e restaura o banco num ponto do tempo pelo painel. Para uma cópia própria: `DATABASE_URL=... node server/scripts/backup.mjs /pasta/nova` (os dados saem cifrados; a chave mestra fica fora).

<details>
<summary><strong>Colocar em produção num servidor próprio</strong></summary>

```bash
cd server
npm ci --omit=dev
# Só na primeira instalação: gera a chave mestra num arquivo que só você lê (nunca sobrescreve um que já existe).
(umask 077; set -C; npm run -s gerar-chave > ~/.notavez-chave)
# Guarde uma cópia do conteúdo num cofre e NUNCA gere outra: sem esta chave, o que está no banco não abre mais.
export NOTAVEZ_MASTER_KEY=$(cat ~/.notavez-chave)    # em todas as subidas
export DATABASE_URL=postgres://usuario:senha@servidor/notavez   # ou, sem Postgres: NOTAVEZ_DB=/dados/banco (PGlite numa pasta)
npm start                                             # produção: as notas emitidas são notas fiscais de verdade
# Servidor só de ensaio, no ambiente de testes da Receita (produção restrita):
export NOTAVEZ_PRODUCAO_LIBERADA=0
```

Roteiro do escritório, por procuração:

1. **Empresas › Certificado do escritório**: envie o A1 do escritório (e-CNPJ) ou do contador (e-CPF).
2. **Adicionar empresa**: basta o CNPJ; a empresa já nasce por procuração e em produção.
3. **Conferir todas na Receita**: consulta só de leitura (notas tomadas e emitidas). A empresa com procuração não vigente aparece como "Procuração recusada pela Receita", com o motivo.
4. **Nova nota**: a revisão mostra que a assinatura é por procuração; a primeira nota de cada regime merece ser acompanhada de perto.

Empresas cadastradas antes, ainda no ambiente de testes, passam para a produção de uma vez em Empresas › "Passar para produção". As notas de teste continuam marcadas como teste.

Sirva atrás de HTTPS (proxy reverso). Variáveis úteis: `PORT`, `NOTAVEZ_LEIAUTE_DPS` (`auto`, padrão; ou `nt004`/`nt009` para fixar o leiaute da DPS tentado primeiro na transição da NT 009), `NOTAVEZ_TIMEOUT_SEFIN_MS` (30000), `NOTAVEZ_ESPERA_REENVIO_MS` (60000), `NOTAVEZ_C14N`, `NOTAVEZ_SERVIR_WEB=0` (para servir o PWA por uma CDN separada).

Teste no ambiente oficial: `npm run homologacao` ([roteiro](docs/05-testes-homologacao.md)).
</details>

## Documentação

| # | Entrega | |
|---|---|---|
| 1 | Requisitos oficiais verificados e impedimentos | [docs/01](docs/01-requisitos-oficiais.md) |
| 2 | Fluxo do usuário e protótipo das telas (29 capturas: celular, tema escuro e computador) | [docs/02](docs/02-fluxo-e-prototipo.md) |
| 3 | Modelo de dados e integração com a API | [docs/03](docs/03-dados-e-integracao.md) |
| 4 | **MVP funcional do PWA** | este repositório (`web/` + `server/`) |
| 5 | Testes de emissão e rejeição (homologação) | [docs/05](docs/05-testes-homologacao.md) |
| 6 | Plano para App Store e Google Play | [docs/06](docs/06-plano-apps-nativos.md) |
| 7 | Operação, backup e critérios de liberação | [docs/07](docs/07-operacao-e-release.md) |
| 8 | Conta, recuperação, exclusão e privacidade | [docs/08](docs/08-conta-e-privacidade.md) |
| 9 | Estado da preparação para a Google Play | [docs/09](docs/09-preparacao-play.md) |
| 10 | Backup e restauração de dados (formato, garantias, testes e limitações) | [docs/10](docs/10-backup-e-restauracao.md) |
| 11 | E-mail das notas ao cliente (configuração, texto pela IA, segurança e limitações) | [docs/11](docs/11-email-das-notas.md) |
| 12 | Ativar "Entrar com o Google / a Microsoft" para o e-mail das notas | [docs/12](docs/12-entrar-com-google-microsoft.md) |
| Android | Gerador TWA e roteiro de build | [android-twa](android-twa/README.md) |

A página de apresentação estática fica em [`docs/index.html`](docs/index.html) e pode ser publicada pelo GitHub Pages (Settings › Pages › branch `main`, pasta `/docs`).

## Regras que o produto nunca quebra

- Só mostra **"Emitida"** com a chave de acesso devolvida pela Receita.
- Rascunho, simulação e envio pendente **nunca** aparecem como nota emitida.
- Resposta incerta → **consulta a Receita antes** de qualquer reenvio; o reenvio usa a **mesma DPS assinada**.
- Clonar gera **novos identificadores**: nunca reaproveita número, chave ou situação, e exige revisar competência, valor, descrição e tributação.
- O DANFSe sai **só do XML oficial** da NFS-e, nunca do rascunho.
- **Não pede nem guarda a senha gov.br.** A emissão pela API exige o certificado A1 do próprio CNPJ.

<details>
<summary><strong>Estrutura do código</strong></summary>

```
api/index.mjs             função da Vercel (encaminha /api/* ao servidor)
vercel.json               publicação na Vercel: estáticos, função, cabeçalhos e tarefas agendadas
web/                      PWA (HTML/CSS/JS sem etapa de build)
  js/views/               telas: início, clientes, serviços, nova nota, revisão, resultado, histórico, perfil, instalar
  js/store.js             IndexedDB: rascunhos offline e tabelas oficiais para busca sem internet
  icons/                  logo, ícones do app (192/512/maskable/180) e favicon
  sw.js                   service worker (só a "casca" do app; nunca dados da API)
server/
  src/fiscal/
    regras/               pacotes de regras por regime e vigência (MEI-2026, ME-EPP-2026, NAO-OPTANTE-2026)
    ibscbs.js             grupo IBS/CBS (opções oficiais dos Anexos VII e VIII)
    dps.js                gerador da DPS v1.01
    danfse/               DANFSe em PDF conforme a NT 008 (a partir do XML oficial)
    xsd/ + xsd.js         esquemas XSD oficiais e validação local
    assinatura.js         XMLDSig (RSA-SHA256)
    certificado.js        leitura e checagem do A1 ICP-Brasil
    sefin/                cliente mTLS + endereços dos ambientes
    emissao.js            máquina de estados: emitida | rejeitada | pendente (consulta antes de reenviar)
    mensagens.js          códigos oficiais → linguagem comum
  src/ia/                 assistente de IA: provedores, adaptadores (Anthropic SDK / formato OpenAI), ferramentas, System Prompt e conversas
  src/data/               tabelas geradas dos Anexos A, B e I (scripts/atualizar_tabelas.py)
  src/db/                 esquema Postgres, conexão (Neon/pg ou PGlite) e repositório (dados sensíveis cifrados)
  test/                   testes + Sefin simulada
  scripts/                demo, homologação, captura do protótipo, atualização de tabelas
docs/                     entregas 1 a 6, página de apresentação, imagens e exemplo de DANFSe
```
</details>

## Nome e identificadores técnicos

O app se chamava **NotaVez** e passou a se chamar **Nota Sem Stress**. Alguns identificadores internos mantêm o nome antigo de propósito, porque trocá-los faria perder dados já gravados ou quebraria instalações existentes, sem nenhum ganho para quem usa o app:

- variáveis de ambiente `NOTAVEZ_*` (ex.: `NOTAVEZ_MASTER_KEY`);
- cabeçalho anti-CSRF `X-NotaVez`;
- contexto da derivação de chaves (HKDF), que protege os dados cifrados;
- IndexedDB `notavez` (rascunhos offline) e cache do service worker.

## Aviso

O Nota Sem Stress não é um aplicativo oficial da Receita Federal nem do Comitê Gestor da NFS-e. A logomarca da NFS-e aparece apenas no DANFSe, como exige a NT 008.

Licença [MIT](LICENSE). As letras do app (Bricolage Grotesque e Figtree) usam a SIL Open Font License 1.1: [web/fontes/LICENCAS.txt](web/fontes/LICENCAS.txt).
