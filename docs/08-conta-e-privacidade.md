# Conta, privacidade e recuperação — F07

## Contrato HTTP

Alterações exigem `X-NotaVez: 1`, mesma origem e cookie HttpOnly. A API tem no-store.

| Endpoint | Acesso | Corpo / retorno |
| --- | --- | --- |
| GET `/api/conta` | sessão | `{usuarioId, prestadorId: string|null, email, temPerfil}` |
| DELETE `/api/conta` | sessão + senha atual | `{senha}`; `200 {ok:true}`; `401` senha incorreta; `409 CONTA_COM_EMISSAO_PENDENTE` com `notaId` |
| POST `/api/conta/recuperar` | público | `{email}`; mensagem genérica; `503` sem entrega; não retorna token |
| POST `/api/conta/redefinir` | público | `{token, senha}`; revoga sessões/tokens; `422` inválido, expirado ou usado |
| POST `/api/conta/senha` | sessão | `{senhaAtual, senhaNova}`; encerra as outras sessões e devolve um código de recuperação novo |
| GET/DELETE `/api/conta/sessoes`, DELETE `/api/conta/sessoes/:id` | sessão | lista (sem IP) e encerra sessões abertas |
| POST `/api/conta/entrar/confirmar` | público, com o cookie da etapa | `{codigo}`; abre a sessão que a senha (ou o gov.br) deixou pela metade; `422` código errado, `409 ETAPA_EXPIRADA` |
| POST `/api/conta/duas-etapas/iniciar`, `/ativar`, `/desligar`, `/codigos` | sessão | `{senha}`, `{codigo}`, `{senha, codigo}`, `{senha, codigo}`; ver "Verificação em duas etapas" |
| GET `/api/conta/transparencia` | público | `{responsavel, contatoPrivacidade, retencao, configurada}` |

As tabelas `recuperacoes_senha` e `limites_conta` fazem parte do esquema (`server/src/db/schema.sql`). Tokens contêm 32 bytes aleatórios e apenas HMAC é persistido, TTL padrão 30 minutos (opção `recuperacaoTtlMs`, até 24 horas). Nova solicitação invalida token anterior. Limites por identidade/IP persistem no banco (PostgreSQL) e expiram em 15 minutos. A chave mestra precisa ser estável entre processos/reinícios.

## Acesso: usuário e senha, primeiro acesso e gov.br

Como no Portal da NFS-e, a tela de entrada tem:

- **Usuário e senha** — o usuário é o **CPF, CNPJ ou e-mail** (`POST /api/conta/entrar` com `usuario`; o campo `email` antigo continua aceito). O CPF/CNPJ fica cifrado, com índice cego para a busca, e é único por conta.
- **Fazer primeiro acesso** — CPF ou CNPJ (usuário), e-mail (para recuperar a senha) e senha (`POST /api/conta/cadastrar` com `documento`). "Esqueci a minha senha" aceita CPF, CNPJ ou e-mail.
- **Manter conectado neste aparelho** — marcado por padrão: sessão de 90 dias **renovada a cada uso** (no máximo uma gravação por dia), então quem usa o app não precisa entrar de novo. Desmarcado: 12 horas e cookie que some ao fechar o navegador. "Sair da conta" encerra a sessão.
- **Entrar com gov.br** — Login Único (OpenID Connect, `code` + PKCE S256, `state` e `nonce`). O retorno só é aceito no mesmo navegador (cookie `nv_govbr`, Lax, uso único, 10 min) e o `id_token` é conferido: assinatura RS256 pela chave publicada em `/jwk`, emissor, público, `nonce`, validade e CPF no `sub`.
  - Primeira entrada cria a conta com o CPF **confirmado**; as próximas reconhecem o vínculo.
  - Se o CPF ou o e-mail verificado já estiverem em uma conta com senha, o app **não junta as contas sozinho**: pede para entrar com a senha e vincular em **Conta › Vincular minha conta gov.br**.
  - O gov.br só **identifica** o titular. Emitir continua exigindo o certificado A1 de cada empresa; a senha gov.br nunca passa pelo app.
  - Depende de credenciais do Login Único (`NOTAVEZ_GOVBR_CLIENT_ID`, `_SECRET`, `_REDIRECT_URI`, `_AMBIENTE`, ver `ops/notavez.env.example`), solicitadas ao governo para a URL `…/api/conta/govbr/retorno`. Sem elas, o botão não aparece. A elegibilidade de aplicativos privados precisa ser confirmada na solicitação da credencial.

## Verificação em duas etapas (aplicativo autenticador)

Opcional, ligada pela pessoa em **Conta › Verificação em duas etapas**. Depois da senha, o app pede o código de 6 números do Google Authenticator, Microsoft Authenticator, Senhas da Apple ou outro (TOTP, RFC 6238: SHA-1, 30 s, um intervalo de folga para cada lado). Código em `server/src/security/duas-etapas.js`; não depende de nenhum serviço de fora.

- **Ligar:** senha atual, QR (ou o botão "Abrir no autenticador" no próprio celular, ou a chave digitada) e o primeiro código. Só liga com um código certo. As outras sessões caem. Vários celulares podem ler o mesmo QR, que não aparece de novo.
- **Entrar:** a senha certa não abre a sessão. Ela cria uma entrada pela metade (cookie `nv_etapa`, 10 minutos, uso único), e só o código vira sessão. Vale também para o **gov.br** e para a página pública de exclusão. "Manter conectado" continua valendo: o código só é pedido ao entrar.
- **Códigos de reserva:** 10, de 10 números, mostrados uma vez, cada um vale uma vez. Trocar por novos pede senha e código.
- **Recuperar a senha não desliga a verificação**, nem pelo link nem pelo código de recuperação.
- **Tentativas:** 10 erros em 15 minutos e 20 por dia, por conta; um aparelho onde a pessoa já entrou tem contador próprio, e os códigos de reserva têm outro. Cada código do aplicativo vale uma vez.
- **Conta mostra o último código errado:** só chega ao código quem acertou a senha.
- **Guardado:** a chave, cifrada; códigos de reserva e entradas pela metade, só como hash. Fora do backup da conta. A trilha registra ligar, desligar, código errado e se a entrada foi por autenticador ou reserva.
- **Conta que só entra pelo gov.br** não tem senha aqui: usa a verificação em duas etapas do próprio gov.br.

**Perdeu o celular e os códigos de reserva:** só quem administra o banco pode desligar, depois de confirmar por outro meio que é a pessoa dona da conta. No editor SQL do banco (no Neon, *SQL Editor*):

```sql
DELETE FROM segundo_fator WHERE usuario_id = (SELECT id FROM usuarios WHERE email = 'email-da-conta');
```

## Entrega e publicação exigem configuração real

`criarEntregaRecuperacao` em `security/recuperacao-entrega.js` envia POST JSON `{email, token, expiraEm}` por webhook HTTPS com Bearer, sem redirects. Testes usam transporte simulado; nenhuma mensagem real foi enviada.

- **Recuperação de senha** — três caminhos, do que não depende de nada ao que depende de configuração:
  - **Código de recuperação** (sempre disponível): 20 letras e números mostrados uma única vez no primeiro acesso e gerados de novo em Conta (pede a senha atual). Em "Esqueci a minha senha › Tenho o código", troca a senha; o código usado deixa de valer e um novo é mostrado. Guardado só como hash; tentativas limitadas por conta e IP.
  - **Link por e-mail via SMTP**: `NOTAVEZ_SMTP_URL` (`smtps://…:465` ou `smtp://…:587` com STARTTLS obrigatório), `NOTAVEZ_SMTP_DE` e `NOTAVEZ_URL_PUBLICA` (https do app).
  - **Link no terminal** (uso no próprio computador): na demonstração (`npm run demo`) ou com `NOTAVEZ_RECUPERACAO=terminal`, o link aparece na janela onde o servidor roda.
- `NOTAVEZ_RECUPERACAO_WEBHOOK`: endpoint HTTPS do serviço de entrega escolhido (alternativa ao SMTP).
- `NOTAVEZ_RECUPERACAO_WEBHOOK_TOKEN`: segredo Bearer fora do código/logs.
- `NOTAVEZ_RESPONSAVEL`: identificação real do responsável.
- `NOTAVEZ_CONTATO_PRIVACIDADE`: contato real para solicitações.
- `NOTAVEZ_RETENCAO`: texto revisado sobre backups e retenções efetivas: fundamento, dados, duração, eliminação e reaplicação de exclusões ao restaurar.

O serviço deve enviar ao e-mail cadastrado um link na origem controlada: `/recuperar-conta.html#token=TOKEN`. Não há domínio, remetente ou fornecedor padrão presumido. O fragmento é removido da barra ao carregar; não colocar token na query string. Proteger webhook/payload e evitar logs de tokens. Sem HTTPS/autenticação a inicialização falha. Sem adaptador o endpoint informa indisponibilidade.

Falha de entrega invalida token e mantém resposta genérica para não revelar existência da conta. `relatarFalhaEntrega` opcional em `criarAutenticacao` permite alerta sem identificadores/segredos. O operador precisa monitorar/testar entrega completa antes do lançamento.

## Uso do certificado nas buscas na Receita

O certificado guardado (da empresa ou do escritório, por procuração) também **lê** o Ambiente de Dados Nacional: notas tomadas, notas que a empresa emitiu fora do app e cancelamentos. A leitura acontece quando a pessoa pede ("Buscar na Receita agora", "Buscar notas de todas na Receita") e, de forma automática, a cada `NOTAVEZ_SINCRONIZACAO_HORAS` (padrão 1; `0` desliga). O texto de autorização do envio do certificado diz isso. Nada é transmitido à Receita nessas buscas, e as notas trazidas ficam cifradas como as demais. Uma empresa que só tem cópias vindas da Receita (nenhuma nota enviada pelo app) pode ser removida da conta: as cópias são apagadas e os documentos oficiais continuam na Receita.

No aparelho, a lista "Abertas há pouco" guarda só os identificadores internos das empresas (sem nome nem CNPJ) e é apagada ao sair da conta.

## Exclusão e integridade fiscal

A transação do banco rejeita contas com notas `enviando`/`pendente` antes de remover dados. O claim fiscal exige nota, versão, perfil e certificado existentes antes da chamada externa. Se exclusão vence preparação anterior ao claim, emissão não transmite; se claim vence, exclusão fica bloqueada. Não apagar notas incertas para liberar o fluxo.

São apagados usuário, sessões, tokens, prestadores, A1 (incluindo removidos logicamente), clientes, serviços, notas/rascunhos/XML, chamadas e auditorias associados. Clientes mTLS em memória dos prestadores excluídos são fechados, preservando outras contas. Limites antiabuso não guardam ID/IP em claro e valem de 1 minuto a 24 horas. Reservas `contadores_dps` são compartilhadas por emitente/ambiente/série, preservadas para impedir reutilização; não contêm XML, PFX ou e-mail. Cache municipal público permanece. Empresas com a busca de NF-e recebidas ativa têm a automação desligada na ACBr; se ela não responder, só o CNPJ (cifrado, em `acbr_desligamentos`) fica guardado até conseguir. O cadastro da empresa e o A1 enviados à ACBr na ativação **não** são apagados lá (podem servir a outro app da mesma conta ACBr): quem quiser retirá-los faz isso no painel da ACBr.

Excluir no banco ativo não cancela documentos oficiais nem alcança downloads, compartilhamentos ou aparelhos desconectados. App/página removem dados locais do titular neste navegador quando possível e explicam falha IndexedDB. Sessões revogadas bloqueiam acessos ao servidor. Dados antigos sem dono ficam em quarentena e não são atribuídos/sincronizados; limpar armazenamento do site remove essas cópias.

Restauração de backups não pode reativar contas excluídas. Não existe agendador/registro externo de exclusões ou política de backups implementado neste escopo; o operador precisa estabelecer o processo real antes de prometer duração/retenção. Não existe prazo fiscal universal codificado.

## Páginas

`/excluir-conta.html` efetua login com e-mail/senha informados e exclusão sem app instalado; `/recuperar-conta.html` solicita/redefine senha; `/privacidade.html` mostra dados, finalidades, proteção, destinatários, exclusão e configuração real. `#/conta` no Perfil dispara evento de encerramento/limpeza após exclusão.

Privacidade indica incompletude quando falta responsável, contato ou retenção. Identificar/revisar também fornecedores de hospedagem/entrega e preencher Data safety antes da publicação. Metadados do servidor e IndexedDB local não são todos cifrados; não declarar criptografia integral.

## Verificações

`node --disable-warning=ExperimentalWarning test/conta.test.js` cobre reautenticação, bloqueio fiscal, cascatas/chamadas/auditoria, preservação de outra conta, páginas públicas, tokens secretos uso único/expirados, revogação, invalidação de tokens anteriores, entrega falha, limites persistentes e transporte autenticado sem redirects. Não faz chamadas oficiais nem envia e-mails reais.
