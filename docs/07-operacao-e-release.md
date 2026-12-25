# Operação e liberação Android

Este roteiro acompanha as correções da branch de preparação para a Play. Não comprova implantação, homologação oficial ou aprovação na loja.

## Hospedagem sem Docker

1. Use Node 22 ou 24 LTS, um usuário de serviço dedicado e disco persistente. Instale dependências pelo lockfile (`cd server && npm ci --omit=dev --ignore-scripts`).
2. Configure domínio real e DNS; adapte `ops/Caddyfile` e `ops/notavez.service` à instalação. O modelo usa Caddy com HTTPS e backend restrito a `127.0.0.1:8080`.
3. Crie `/etc/notavez/notavez.env` a partir do exemplo com permissão 0600. Gere e armazene a chave mestra em cofre separado; não a inclua em commits, prints ou tickets. Não troque a chave de um banco existente sem migração de cifra/índices.
4. Configure apenas IPs/CIDRs de proxies controlados em `NOTAVEZ_PROXIES_CONFIAVEIS`; o padrão é não confiar em cabeçalhos encaminhados. Não exponha a porta 8080 diretamente. Adicione proteção de volume no ingress conforme carga real.
5. Preencha responsável, contato de privacidade, política de retenção e entrega de recuperação antes do teste público. Não há contatos de produção inventados no código.
6. A produção é o padrão do servidor: as notas emitidas são notas fiscais de verdade. Para um servidor de ensaio, defina `NOTAVEZ_PRODUCAO_LIBERADA=0` (ambiente de testes da Receita, produção restrita). A integração ainda não foi exercitada contra a Receita real: antes da primeira nota, confira o certificado do escritório e as procurações com "Conferir todas na Receita" (só leitura) e acompanhe a primeira emissão, a consulta, o XML e o DANFSe de cada regime anunciado.

O banco é PostgreSQL (`DATABASE_URL`; na Vercel, o Neon). Sem `DATABASE_URL`, o servidor usa um Postgres embutido (PGlite) na pasta de `NOTAVEZ_DB`, que só serve a uma instância. Os limites do aplicativo ficam no banco, sobrevivem ao restart e são compartilhados por todas as instâncias ligadas ao mesmo Postgres. Para publicar na Vercel, siga a seção "Publicar na Vercel" do README.

## Backup e exercício de restauração

`cd server && DATABASE_URL=... npm run backup -- /destino/backup-NOVO`

No banco embutido (PGlite), pare o serviço antes: `systemctl stop notavez && NOTAVEZ_DB=/pasta-do-banco npm run backup -- /destino/backup-NOVO; systemctl start notavez`. Ele aceita um processo por vez, e abrir a mesma pasta duas vezes estraga o banco; o servidor e o backup agora se recusam a fazer isso. O comando termina com erro (saída 1) quando não há o que copiar.

A rotina grava cada tabela em um arquivo `.jsonl` (um registro por linha; campos sensíveis continuam cifrados) e um manifesto com SHA-256 de cada arquivo. Exige uma pasta de destino nova.

Para restaurar, com o serviço parado e a mesma chave mestra, num banco **vazio**:

`cd server && NOTAVEZ_DB=/pasta-nova-do-banco node scripts/backup.mjs --restaurar /destino/backup` (ou `DATABASE_URL=...`)

O comando cria as tabelas, confere os hashes e recusa um banco que já tenha qualquer dado. Cópias antigas (`.json`) continuam valendo. No Neon, prefira também a restauração no tempo do próprio painel. O backup contém dados pessoais/metadados e precisa de armazenamento cifrado e controle de acesso. A chave mestra não acompanha o arquivo: preserve-a separadamente com recuperação controlada.

Antes de liberar produção: restaurar uma cópia num banco novo e isolado (os hashes são conferidos na restauração), carregar a mesma chave e validar leitura de amostras cifradas. Nunca testar restauração substituindo o banco ativo. Definir frequência, retenção, RPO/RTO e expiração das cópias conforme a operação; não há prazo fictício configurado.

Exclusões precisam ser consideradas ao restaurar backup antigo: ele pode reintroduzir dados apagados. Restrinja a retenção de backups e mantenha procedimento seguro para reaplicar exclusões antes de reabrir acesso. A rotina de backup não torna esse procedimento automático.

## Monitoramento

- Verificar processo e `/api/saude` por monitor externo. Ele responde 503 quando o banco não responde e informa em `tarefas` quando cada tarefa agendada (`pendentes`, `notas`, `nfe`, `onedrive`) terminou bem pela última vez: alerte se uma data ficar velha. Não atesta a disponibilidade da Receita.
- Acompanhar quantidade/idade das notas em `pendente` e `enviando`, erros 5xx/429, disco e validade dos certificados. Logs não devem incluir tokens, senhas, XMLs ou conteúdo do certificado.
- A verificação periódica de pendentes deve continuar após restart; testar indisponibilidade oficial e recuperação antes do rollout.
- Monitorar backup e testar restauração periodicamente. Dimensionar alertas e destinatários antes da operação comercial.

## Android e Google Play

Veja `android-twa/README.md`. Domínio, package ID e fingerprint devem ser do titular. Sirva o DAL gerado configurando `NOTAVEZ_ASSETLINKS_FILE` no servidor; sem configuração (ou com arquivo ausente ou inválido, com aviso no log) a rota retorna 404, nunca HTML do PWA. Na Vercel, a função só leva os arquivos de `vercel.json` (`includeFiles`): ponha o DAL em `server/src/assetlinks.json` e defina `NOTAVEZ_ASSETLINKS_FILE=server/src/assetlinks.json`. O certificado de assinatura de distribuição pode diferir da chave de upload.

O pipeline executa testes Node em 22 e 24 e testes do gerador Android. Não produz AAB de release sem a configuração e credenciais necessárias. Não há chave privada no repositório.

Conta pessoal: confirmar data de criação; se criada após 13/11/2023, cumprir 12 participantes inscritos continuamente por 14 dias e solicitar acesso à produção. Validar API 36+, privacidade, exclusão, Data safety, conta do revisor, classificação, screenshots atuais e monetização no Console.

## Critérios de liberação

- Testes fiscais/offline/conta e CI aprovados; falhas reproduzidas cobertas por regressão.
- Teste oficial em produção restrita e documentos conferidos; competências de março de 2027 em diante continuam bloqueadas até pacote fiscal próprio validado.
- Domínio/backend e configuração de privacidade completos, backup/restauração e suporte preparados.
- AAB assinado instalado pelo canal de teste da Play; DAL, voltar, teclado, offline, A1, PDF/XML e compartilhamento validados em aparelhos reais.
- Teste fechado, declarações e revisão Play concluídos. Cancelamento e substituição conferidos no ambiente oficial.

Fontes de implementação: [Fastify trustProxy](https://fastify.dev/docs/latest/Reference/Server/), [TWA](https://developer.chrome.com/docs/android/trusted-web-activity/quick-start), [teste pessoal Play](https://support.google.com/googleplay/android-developer/answer/14151465).
