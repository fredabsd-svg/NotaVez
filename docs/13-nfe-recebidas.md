# 13 · NF-e recebidas (mercadorias) no app unificado

Primeira parte da unificação com o app de NF-e: as **NF-e emitidas contra o CNPJ da empresa** (compras de mercadorias)
ficam na aba **Tomadas › NF-e (mercadorias)**, ao lado das NFS-e tomadas. O app mostra o prazo de manifestação de cada
nota e permite manifestar uma a uma ou em lote.

## Como funciona

Cada empresa escolhe **de onde buscar** (Configuração da busca › De onde buscar). As empresas novas começam direto na SEFAZ;
as que já usavam a ACBr continuam nela até alguém trocar.

- **Direto na SEFAZ (sem custo):** o app consulta o serviço `NFeDistribuicaoDFe` do Ambiente Nacional com o certificado A1
  da própria empresa, **de hora em hora** (dá para escolher até 24 horas). Como a SEFAZ exige 1 hora entre consultas e a
  rodada tem horário próprio, na prática cada empresa é consultada a cada 1h a 1h30. Nada é cadastrado fora do app e o certificado não sai dele. O
  DANFE é gerado aqui, a partir do XML. Detalhes em "Busca direta na SEFAZ".
- **Pela ACBr API (consome créditos):** a ACBr consulta a SEFAZ pela empresa, no intervalo escolhido (nunca menos de 1 hora).
  O app **lê** o que a ACBr já trouxe, de hora em hora junto com a busca das NFS-e, sem consumir créditos; o primeiro
  download de cada XML também é gratuito. Fica como reserva.
- **Certificado:** a SEFAZ só entrega as NF-e ao certificado A1 do **próprio CNPJ** destinatário. A procuração eletrônica
  do escritório vale só para a NFS-e: empresas por procuração precisam enviar também o certificado próprio
  (Dados da empresa › Certificado). Só na busca pela ACBr o certificado é enviado a ela, uma vez e de novo só quando muda.
  Antes do envio, a pessoa marca uma autorização própria na ativação (o certificado e a senha ficam guardados na ACBr);
  o app registra a data e a versão do texto, na empresa e na auditoria.
- **Cadastro na ACBr:** razão social, endereço e e-mail vêm da base pública do CNPJ na ativação; o e-mail pode ser trocado.
- **Notas de terceiros:** a SEFAZ também entrega a NF-e à transportadora e aos CNPJ autorizados a baixar o XML (autXML, comum
  em escritórios de contabilidade). Quando o XML completo traz outro destinatário, a nota fica em "Todas" com o selo "De
  terceiros", sem prazo nem manifestação.
- **Ciência automática:** opcional e desligada por padrão. Registra a Ciência em toda nota que chegar (libera o XML
  completo e o DANFE), mas **nunca** a manifestação conclusiva. Pela ACBr, cada Ciência consome 1 crédito.

## Busca direta na SEFAZ

Regras da NT 2014.002 v1.40 (08/07/2026), item 3.11.4, e como o app as cumpre:

| Regra da SEFAZ | No app |
| --- | --- |
| As notas de cada CNPJ ficam numa fila numerada (NSU). A consulta parte sempre do último número devolvido; fora da ordem, bloqueio de 1 hora (656). | O número fica guardado por empresa e só avança depois de as notas estarem salvas. |
| Chegou ao fim da fila: só outra consulta depois de 1 hora. Insistir recomeça a contagem. | A espera (65 minutos) é gravada **antes** de consultar, por CNPJ, em `nfe_sefaz_controle`. O botão "Buscar na SEFAZ" não consulta antes da hora e diz quando pode. |
| A fila é uma só para todos os programas que consultam o CNPJ. | Se outro programa leu antes, o app segue do ponto que a SEFAZ informa e busca o que faltou, um a um, dos mais novos para os mais antigos. A tela mostra quantos faltam. |
| Consulta por chave ou por número: 20 por hora. | O app usa no máximo 12 para as faltas e 18 no total. |
| Notas disponíveis por 90 dias. A fila só começa a existir depois da primeira consulta do CNPJ, e para depois de 60 dias sem consultas. | A tela avisa na primeira consulta. A busca automática mantém a fila ativa. |

- **Manifestação:** evento assinado com o certificado da empresa (RSA-SHA1, exigido pelo leiaute da NF-e) e enviado ao
  `NFeRecepcaoEvento4` do Ambiente Nacional. O identificador do evento é a própria nota e o tipo, então a SEFAZ não registra
  dois iguais: se um envio ficar sem resposta, repetir a mesma manifestação confere o resultado (a rejeição 573, duplicidade,
  vale como registrada). Uma manifestação diferente só é aceita 10 minutos depois de um envio sem resposta.
- **Troca da ACBr para a SEFAZ:** o app lê o que falta na ACBr, desliga a busca automática dela para o CNPJ (duas leituras da
  mesma fila bloqueariam o CNPJ), continua do mesmo número e respeita a hora da última consulta dela. As notas, os prazos e as
  manifestações continuam. O certificado já enviado à ACBr continua lá. Dá para voltar.
- **Endereços** em `server/src/nfe/sefaz-enderecos.json` (mudou na SEFAZ, muda ali). Os testes usam uma SEFAZ simulada que
  cobra essas regras; em desenvolvimento, nos testes e na demonstração, nada vai à SEFAZ de verdade.
- **Outro programa no mesmo CNPJ** (o sistema da empresa, por exemplo): os dois funcionam, mas um atrapalha o outro. O melhor é
  deixar só um buscando.

## Prazos (Ajuste SINIEF 14/2026 e NT 2020.001 v1.60, desde 01/06/2026)

| Evento | Prazo desde a autorização da NF-e |
| --- | --- |
| Ciência da Operação (210210) | 10 dias |
| Confirmação (210200), Desconhecimento (210220), Operação não Realizada (210240) | 90 dias |

- Sem manifestação conclusiva em 90 dias, a operação vale como **confirmada** (inclusive uma nota fria contra o CNPJ).
- A Ciência **não** encerra a pendência: a lista e o detalhe dizem isso.
- Cores do prazo: cinza; **amarelo** a partir de 15 dias; **vermelho** a partir de 5 dias e quando vencido. Filtros
  "A manifestar", "Prazo vencido", "Só com ciência", "Manifestadas", "Canceladas" e "vence em até 5/15/30 dias".
- Situação da nota (autorizada ou cancelada pelo emitente) e situação da manifestação aparecem em selos separados.
  Nota cancelada pelo emitente pede o estorno do lançamento.

## Garantias

- Cada manifestação é gravada como "enviando" **antes** de sair do app, e um índice único impede duas iguais em
  andamento ou registradas (duplo clique, duas abas, lote repetido).
- Pela ACBr, queda de conexão depois de ela registrar: o app não reenvia; na tentativa seguinte confere com a ACBr e mostra o
  resultado (teste "queda de conexão depois de a ACBr registrar"). Envio interrompido no meio vira resultado incerto depois
  de 10 minutos e passa pela mesma conferência; sem conseguir conferir, nada é enviado. Nos 10 minutos depois de um envio
  sem resposta, nenhum outro é aceito para a mesma nota (ele ainda pode chegar à ACBr).
- Só uma manifestação conclusiva por nota fica em andamento de cada vez, mesmo de tipos diferentes e em duas instâncias.
- A configuração da busca só vale como confirmada depois da resposta da ACBr. Backup restaurado ou resposta perdida: a
  leitura seguinte envia o cadastro, o certificado e a automação de novo.
- Um documento que falha não trava os outros: ele espera cada vez mais (até um dia) para ser tentado de novo, e a rodada
  automática começa pela empresa que espera há mais tempo desde a última tentativa.
- **Empresa, conta ou certificado removidos do app:** a busca e a Ciência automáticas do CNPJ são desligadas na ACBr (o
  cadastro e o certificado continuam lá, porque outro app da mesma conta ACBr pode usá-los). Se a ACBr não responder, o CNPJ
  (cifrado, sem vínculo com a conta) fica numa fila que a rodada automática repete até conseguir.
- Token da ACBr: a ACBr emite no máximo 4 por hora; o token fica cifrado no banco e é compartilhado, com trava.
- O mesmo CNPJ não fica ativo em duas contas (a conta ACBr do servidor é uma só, e a fila da SEFAZ também).
- Chave de acesso, emitente, justificativas e XML ficam cifrados (AES-256-GCM); a chave tem índice cego. Na API e nas
  telas a nota é identificada pelo id interno (a chave não vai na URL).
- Tudo entra no **backup** da conta (esquema 3); backups anteriores continuam restaurando, com as tabelas novas vazias.

## Configuração no servidor (Vercel)

A busca direta na SEFAZ não precisa de nenhuma variável. Para oferecer também a ACBr, no projeto do app (nota-sem-stress), em Settings › Environment Variables, as mesmas credenciais da ACBr usadas no app
de NF-e:

| Variável | Valor |
| --- | --- |
| `ACBR_CLIENT_ID` | Client ID da conta ACBr API |
| `ACBR_CLIENT_SECRET` | Client Secret da conta ACBr API |
| `ACBR_API_URL`, `ACBR_AUTH_URL`, `ACBR_SCOPES` | opcionais (padrão: produção da ACBr e `empresa nfe distribuicao-nfe`) |

Sem elas, a escolha não aparece: as empresas novas buscam direto na SEFAZ, e nada é enviado à ACBr.

## Ainda não

- Emissão de NF-e e NFC-e no app unificado (próxima etapa).
- Migração dos dados do app de NF-e antigo (antes de desligá-lo).
- Download em lote (ZIP) das NF-e recebidas.
