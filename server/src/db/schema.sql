-- Esquema do Nota Sem Stress em PostgreSQL (Neon na Vercel; PGlite nos testes e na demonstração).
-- Campos *_cifrado usam AES-256-GCM (security/cripto.js). *_indice são HMACs
-- para busca exata sem expor CPF/CNPJ.

CREATE TABLE IF NOT EXISTS usuarios (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessoes (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TEXT NOT NULL,
  expira_em TEXT NOT NULL
);

-- Perfil fiscal do prestador (emitente). Um usuário pode ter mais de um no futuro
-- (ex.: escritório contábil), por isso a separação.
CREATE TABLE IF NOT EXISTS prestadores (
  id TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  documento_cifrado TEXT,
  documento_indice TEXT,
  tipo_documento TEXT,              -- 'CNPJ' | 'CPF'
  nome TEXT,
  municipio_ibge TEXT,
  op_simp_nac TEXT,                 -- 1 Não optante | 2 MEI | 3 ME/EPP
  reg_esp_trib TEXT DEFAULT '0',
  inscricao_municipal TEXT,
  contato_cifrado TEXT,             -- {email, fone}
  serie_dps TEXT NOT NULL DEFAULT '1',
  versao INTEGER NOT NULL DEFAULT 1,
  config_fiscal TEXT,               -- parâmetros do regime (ME/EPP: regApTribSN, pTotTribSN, aliqIssSN; não optante: PIS/COFINS, pTotTrib, aliqIss)
  ambiente TEXT NOT NULL DEFAULT 'producao_restrita',
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_prestadores_usuario ON prestadores(usuario_id);

CREATE TABLE IF NOT EXISTS certificados (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  pfx_cifrado TEXT NOT NULL,
  senha_cifrada TEXT NOT NULL,
  titular TEXT,
  documento_cifrado TEXT,
  emissor TEXT,
  valido_de TEXT,
  valido_ate TEXT,
  criado_em TEXT NOT NULL,
  removido_em TEXT
);

CREATE TABLE IF NOT EXISTS clientes (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  dados_cifrados TEXT NOT NULL,     -- {tipo, documento, nome, email, fone, endereco, im}
  documento_indice TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  usado_em TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_clientes_documento ON clientes(prestador_id, documento_indice);

CREATE TABLE IF NOT EXISTS servicos (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  apelido TEXT NOT NULL,
  c_trib_nac TEXT NOT NULL,
  c_trib_mun TEXT,
  c_nbs TEXT,
  descricao TEXT NOT NULL,
  valor_padrao TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  usado_em TEXT
);

-- Uma "nota" nasce como rascunho e só vira NFS-e com confirmação oficial.
-- situacao: rascunho | enviando | pendente | rejeitada | emitida
CREATE TABLE IF NOT EXISTS notas (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  situacao TEXT NOT NULL,
  origem_id TEXT,                   -- nota clonada (apenas referência)
  rascunho_cifrado TEXT NOT NULL,   -- dados preenchidos pelo usuário
  valor TEXT,
  competencia TEXT,
  ambiente TEXT,
  contexto_emitente_cifrado TEXT,   -- snapshot imutável do perfil aprovado
  processamento_token TEXT,
  processamento_ate TEXT,
  proxima_verificacao_em TEXT,
  verificacoes INTEGER NOT NULL DEFAULT 0,
  serie TEXT,
  n_dps TEXT,
  id_dps_cifrado TEXT,              -- o Id da DPS e a chave contêm o CNPJ/CPF do emitente
  id_dps_indice TEXT,
  dps_xml_cifrado TEXT,             -- DPS assinada exatamente como enviada
  chave_cifrada TEXT,
  chave_indice TEXT,
  n_nfse TEXT,
  nfse_xml_cifrado TEXT,            -- XML oficial devolvido pela Sefin
  erros_json TEXT,
  alertas_json TEXT,
  tentativas INTEGER NOT NULL DEFAULT 0,
  ultimo_envio_em TEXT,
  emitida_em TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  versao INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ix_notas_prestador ON notas(prestador_id, atualizado_em);
-- Contagens por situação e totais por competência (Início e lista de notas) sem varrer a tabela.
CREATE INDEX IF NOT EXISTS ix_notas_prestador_situacao ON notas(prestador_id, situacao, competencia);
-- O Id da DPS é único por EMPRESA. Único no servidor inteiro, uma conta que restaurasse um backup editado reservaria os
-- Ids futuros de outra (eles são previsíveis) e a impediria de emitir. A numeração compartilhada é a de contadores_dps.
DROP INDEX IF EXISTS ux_notas_id_dps;
CREATE UNIQUE INDEX IF NOT EXISTS ux_notas_id_dps_empresa ON notas(prestador_id, ambiente, id_dps_indice) WHERE id_dps_indice IS NOT NULL;
-- A mesma NFS-e pode estar em mais de uma conta (dono e contador): única por empresa.
CREATE UNIQUE INDEX IF NOT EXISTS ux_notas_chave ON notas(prestador_id, chave_indice) WHERE chave_indice IS NOT NULL;

-- Numeração da DPS por EMITENTE (índice cego do CNPJ/CPF), ambiente e série.
-- Duas contas com o mesmo CNPJ compartilham a sequência (evita E0014). Nunca reutilizada.
CREATE TABLE IF NOT EXISTS contadores_dps (
  emitente_indice TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  serie TEXT NOT NULL,
  ultimo INTEGER NOT NULL,
  PRIMARY KEY (emitente_indice, ambiente, serie)
);

-- Cada chamada à API oficial (sem dados pessoais).
CREATE TABLE IF NOT EXISTS chamadas_api (
  id BIGSERIAL PRIMARY KEY,
  nota_id TEXT,
  operacao TEXT NOT NULL,           -- envio | reenvio | consulta_dps | consulta_nfse
  http_status INTEGER,
  resultado TEXT NOT NULL,          -- emitida | rejeitada | incerta | nao_enviada | encontrada | nao_encontrada
  codigos TEXT,
  duracao_ms INTEGER,
  criado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auditoria (
  id BIGSERIAL PRIMARY KEY,
  usuario_id TEXT,
  prestador_id TEXT,
  acao TEXT NOT NULL,
  entidade TEXT,
  entidade_id TEXT,
  detalhes TEXT,
  ip TEXT,
  criado_em TEXT NOT NULL
);

-- Cache das consultas à API de Parâmetros Municipais (dados públicos do município).
CREATE TABLE IF NOT EXISTS parametros_municipais_cache (
  chave TEXT PRIMARY KEY,           -- ex.: convenio:3550308
  dados TEXT NOT NULL,
  obtido_em TEXT NOT NULL
);

-- NFS-e recebidas: a empresa é a TOMADORA. Baixadas do ADN (distribuição por NSU)
-- com o certificado da própria empresa; o XML oficial é guardado cifrado.
CREATE TABLE IF NOT EXISTS notas_tomadas (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  ambiente TEXT NOT NULL,
  nsu BIGINT NOT NULL,
  chave_cifrada TEXT NOT NULL,
  chave_indice TEXT NOT NULL,
  resumo_cifrado TEXT NOT NULL,     -- {emitente, descricao, servico, municípios}
  n_nfse TEXT,
  competencia TEXT,
  emitida_em TEXT,
  valor TEXT,
  valor_liquido TEXT,
  iss_retido INTEGER NOT NULL DEFAULT 0,
  situacao TEXT NOT NULL DEFAULT 'normal',  -- normal | cancelada
  xml_cifrado TEXT NOT NULL,
  baixada_em TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_tomadas_chave ON notas_tomadas(prestador_id, ambiente, chave_indice);
CREATE INDEX IF NOT EXISTS ix_tomadas_prestador ON notas_tomadas(prestador_id, ambiente, competencia);

-- Último NSU lido do ADN por empresa, ambiente e CNPJ consultado.
CREATE TABLE IF NOT EXISTS distribuicao_dfe (
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  ambiente TEXT NOT NULL,
  documento_indice TEXT NOT NULL,
  ultimo_nsu BIGINT NOT NULL DEFAULT 0,
  sincronizado_em TEXT,
  -- Versão da leitura: 2 = a fila já foi lida guardando também as notas emitidas pela empresa.
  leitura INTEGER NOT NULL DEFAULT 2,
  -- Última recusa da Receita a esta consulta (ex.: procuração não vigente); some na consulta seguinte que der certo.
  falha_em TEXT,
  falha_cifrada TEXT,
  PRIMARY KEY (prestador_id, ambiente, documento_indice)
);

-- Certificado do procurador (escritório/contador) da conta: usado pelas empresas
-- que concederam procuração eletrônica NFS-e no Portal de Serviços da Receita.
CREATE TABLE IF NOT EXISTS certificados_procurador (
  id TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  pfx_cifrado TEXT NOT NULL,
  senha_cifrada TEXT NOT NULL,
  titular TEXT,
  tipo_documento TEXT,
  documento_cifrado TEXT,
  emissor TEXT,
  valido_de TEXT,
  valido_ate TEXT,
  criado_em TEXT NOT NULL,
  removido_em TEXT
);
CREATE INDEX IF NOT EXISTS ix_cert_procurador_usuario ON certificados_procurador(usuario_id, removido_em);

-- Assistente de IA: provedor, modelo e chave de API por conta (a chave fica cifrada e nunca volta ao app).
CREATE TABLE IF NOT EXISTS ia_config (
  usuario_id TEXT PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  provedor TEXT NOT NULL,
  modelo TEXT NOT NULL,
  chave_cifrada TEXT,
  base_url TEXT,
  esforco TEXT,
  emissao_autonoma INTEGER NOT NULL DEFAULT 0,
  atualizado_em TEXT NOT NULL
);

-- Conversas com o assistente (cifradas: citam clientes, CPF/CNPJ e valores).
CREATE TABLE IF NOT EXISTS ia_conversas (
  id TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  prestador_id TEXT,
  titulo_cifrado TEXT,
  mensagens_cifradas TEXT NOT NULL,
  pendentes_cifrados TEXT,
  versao INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_ia_conversas_usuario ON ia_conversas(usuario_id, atualizado_em);

-- Colunas acrescentadas depois da primeira versão (idempotente: roda em bancos já criados).
ALTER TABLE notas ADD COLUMN IF NOT EXISTS ordem BIGSERIAL;             -- ordem de criação (desempate das listas)
ALTER TABLE notas ADD COLUMN IF NOT EXISTS canal TEXT;                  -- NULL = API pelo app; 'emissor_nacional' | 'sincronizada'
ALTER TABLE notas ADD COLUMN IF NOT EXISTS importada_conferida INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notas ADD COLUMN IF NOT EXISTS cancelamento_cifrado TEXT;  -- {tipo: cancelamento|substituicao, em, cMotivo, xMotivo, eventoXml, substituta}
ALTER TABLE prestadores ADD COLUMN IF NOT EXISTS usa_procuracao INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS tipo_documento TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS documento_cifrado TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS documento_indice TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS documento_verificado INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS nome TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS govbr_indice TEXT;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS documento_origem TEXT;   -- 'vinculo_govbr' = CPF veio de um gov.br vinculado depois
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS codigo_recuperacao_hash TEXT;
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS lembrar INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS ultimo_uso_em TEXT;       -- lista de sessões abertas em Conta
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS cookie_novo INTEGER NOT NULL DEFAULT 0; -- 0 = criada antes do cookie __Host-
CREATE INDEX IF NOT EXISTS ix_auditoria_entidade ON auditoria(entidade_id);
-- Backup que esta sessão pode baixar, porque a senha da conta foi confirmada há pouco, e até quando.
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS backup_liberado TEXT;
ALTER TABLE sessoes ADD COLUMN IF NOT EXISTS backup_liberado_ate TEXT;
CREATE INDEX IF NOT EXISTS ix_notas_verificacao ON notas(situacao, proxima_verificacao_em);
CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_documento ON usuarios(documento_indice) WHERE documento_indice IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_govbr ON usuarios(govbr_indice) WHERE govbr_indice IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_sessoes_usuario ON sessoes(usuario_id);

-- Recuperação de senha, limites de tentativa e aparelhos confiáveis (nada em claro: só hashes).
CREATE TABLE IF NOT EXISTS recuperacoes_senha (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_recuperacoes_usuario ON recuperacoes_senha(usuario_id);
CREATE TABLE IF NOT EXISTS limites_conta (
  chave_hash TEXT PRIMARY KEY, quantidade INTEGER NOT NULL, ate_ms BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS aparelhos_confiaveis (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TEXT NOT NULL,
  ordem BIGSERIAL
);
CREATE INDEX IF NOT EXISTS ix_aparelhos_usuario ON aparelhos_confiaveis(usuario_id);

-- Verificação em duas etapas (aplicativo autenticador). Sem linha, ou sem ativado_em, a conta entra só com a senha.
CREATE TABLE IF NOT EXISTS segundo_fator (
  usuario_id TEXT PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  segredo_cifrado TEXT NOT NULL,
  criado_em TEXT NOT NULL,
  ativado_em TEXT,                    -- NULL: QR mostrado, falta o primeiro código
  ultimo_passo BIGINT NOT NULL DEFAULT 0, -- último intervalo de 30 s usado: o mesmo código não vale duas vezes
  ultima_falha_em TEXT
);
CREATE TABLE IF NOT EXISTS codigos_reserva (
  codigo_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_codigos_reserva_usuario ON codigos_reserva(usuario_id);
-- Senha (ou gov.br) conferida, falta o código: ainda não é uma sessão.
CREATE TABLE IF NOT EXISTS entradas_pendentes (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  lembrar INTEGER NOT NULL DEFAULT 1,
  expira_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_entradas_pendentes_usuario ON entradas_pendentes(usuario_id);

-- Entrar com gov.br: fluxos OAuth em andamento.
CREATE TABLE IF NOT EXISTS govbr_fluxos (
  token_hash TEXT PRIMARY KEY, state TEXT NOT NULL, nonce TEXT NOT NULL, verificador TEXT NOT NULL,
  modo TEXT NOT NULL, usuario_id TEXT REFERENCES usuarios(id) ON DELETE CASCADE, expira_em TEXT NOT NULL
);

-- Limites de requisições (só hashes das chaves).
CREATE TABLE IF NOT EXISTS limites_requisicoes (
  chave TEXT PRIMARY KEY, quantidade INTEGER NOT NULL, expira_em BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_limites_expira ON limites_requisicoes(expira_em);

-- Backup e restauração por conta. O arquivo (já cifrado com a senha do backup) é guardado em partes de até
-- ~1,9 MB, cada uma cifrada também com a chave do servidor, para baixar/enviar abaixo do limite de 4,5 MB por
-- requisição da Vercel. A senha nunca é guardada.
CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL,                 -- manual | seguranca (antes de restaurar) | enviado (arquivo trazido para restaurar)
  situacao TEXT NOT NULL,             -- gravando | recebendo | guardado | removido (só os dados, a linha fica no histórico)
  nome_arquivo TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,               -- SHA-256 do arquivo inteiro
  partes INTEGER NOT NULL,
  formato INTEGER,
  esquema INTEGER,
  versao_app TEXT,
  gerado_em TEXT,                     -- data e hora do backup (do próprio arquivo)
  resumo TEXT,                        -- contagens (sem nomes nem documentos)
  criado_em TEXT NOT NULL,
  verificado_em TEXT,                 -- o servidor abriu o arquivo e conferiu tudo
  baixado_em TEXT,                    -- o aparelho baixou e conferiu o SHA-256
  restaurado_em TEXT,
  origem_id TEXT                      -- backup de segurança: o backup cuja restauração o gerou
);
CREATE INDEX IF NOT EXISTS ix_backups_usuario ON backups(usuario_id, criado_em);
CREATE TABLE IF NOT EXISTS backup_partes (
  backup_id TEXT NOT NULL REFERENCES backups(id) ON DELETE CASCADE,
  parte INTEGER NOT NULL,
  dados_cifrados TEXT NOT NULL,
  PRIMARY KEY (backup_id, parte)
);
-- Uma operação de backup ou restauração por conta de cada vez (com prazo, se o processo cair no meio).
CREATE TABLE IF NOT EXISTS backup_operacoes (
  usuario_id TEXT PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  operacao TEXT NOT NULL,
  token TEXT NOT NULL,
  expira_em BIGINT NOT NULL
);

-- Envio das notas ao cliente por e-mail: servidor SMTP da própria conta. Tudo cifrado (servidor, usuário,
-- senha, remetente) num JSON só.
CREATE TABLE IF NOT EXISTS email_config (
  usuario_id TEXT PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  dados_cifrados TEXT NOT NULL,       -- {host, porta, seguranca, usuario, senha, remetenteEmail, remetenteNome, responderPara, copiaParaMim}
  atualizado_em TEXT NOT NULL
);
-- E-mails enviados com cada nota (destinatários e assunto cifrados).
CREATE TABLE IF NOT EXISTS notas_emails (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  nota_id TEXT NOT NULL REFERENCES notas(id) ON DELETE CASCADE,
  dados_cifrados TEXT NOT NULL,       -- {para, cco, assunto, anexos}
  enviado_em TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notas_emails_nota ON notas_emails(nota_id, enviado_em);

-- Conexão do e-mail de envio com a conta Google ou Microsoft (OAuth): fluxo de uso único, por 10 minutos,
-- ligado à conta que pediu e a um cookie deste navegador (só o hash do cookie fica aqui).
CREATE TABLE IF NOT EXISTS email_oauth_fluxos (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  provedor TEXT NOT NULL,
  state TEXT NOT NULL,
  verificador_cifrado TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  voltar TEXT,
  expira_em TEXT NOT NULL
);

-- NF-e recebidas (mercadorias): a empresa é a DESTINATÁRIA. A ACBr API consulta a SEFAZ (distribuição de DF-e)
-- com o certificado A1 da própria empresa; aqui ficam a configuração, os documentos lidos e as manifestações.
-- Chave de acesso, emitente e XML ficam cifrados (a chave tem índice cego para juntar nota, eventos e manifestações).
CREATE TABLE IF NOT EXISTS nfe_distribuicao (
  prestador_id TEXT PRIMARY KEY REFERENCES prestadores(id) ON DELETE CASCADE,
  ativa INTEGER NOT NULL DEFAULT 0,
  ambiente TEXT NOT NULL DEFAULT 'producao',  -- producao | homologacao (notas de fornecedores existem na produção)
  ciencia_automatica INTEGER NOT NULL DEFAULT 0,
  intervalo_horas INTEGER NOT NULL DEFAULT 24,
  cadastro_cifrado TEXT,             -- {email, fone, ie, endereco} enviados no cadastro da empresa na ACBr
  empresa_cadastrada_em TEXT,
  certificado_enviado_id TEXT,
  certificado_enviado_em TEXT,
  configurada_em TEXT,
  ultima_sincronizacao_em TEXT,
  ultimo_nsu BIGINT NOT NULL DEFAULT 0,
  cursor TEXT,                       -- {nsu, pular, maiorNsu}: leitura longa que continua na próxima rodada
  sincronizando_ate TEXT,
  ultimo_erro_cifrado TEXT,
  ultimo_erro_em TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nfe_documentos (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  ambiente TEXT NOT NULL,
  acbr_id TEXT NOT NULL,
  nsu BIGINT,
  esquema TEXT NOT NULL,             -- resNFe, procNFe, resEvento, procEventoNFe (com a versão)
  tipo_documento TEXT NOT NULL,      -- nota | evento
  resumo INTEGER NOT NULL DEFAULT 0,
  chave_cifrada TEXT,
  chave_indice TEXT,
  tipo_evento TEXT,
  numero_sequencial INTEGER,
  data_evento TEXT,
  data_autorizacao TEXT,             -- dhRecbto: autorização da NF-e (início dos prazos de manifestação)
  data_emissao TEXT,
  tipo_nfe INTEGER,
  valor TEXT,
  dados_cifrados TEXT,               -- {emitenteDocumento, emitenteNome, emitenteIe, numeroProtocolo, digestValue}
  xml_cifrado TEXT,
  xml_sha256 TEXT,
  xml_baixado_em TEXT,
  recebido_em TEXT,
  criado_em TEXT NOT NULL
);
-- Download do XML que falhou: espera antes de tentar de novo (cada vez maior), sem travar os outros documentos.
ALTER TABLE nfe_documentos ADD COLUMN IF NOT EXISTS xml_tentativas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nfe_documentos ADD COLUMN IF NOT EXISTS xml_proxima_em TEXT;
-- NF-e completa: 1 = o destinatário é outro CNPJ/CPF (a empresa é transportadora ou está no autXML); 0 = é a empresa; NULL = ainda não conferido.
ALTER TABLE nfe_documentos ADD COLUMN IF NOT EXISTS terceiro INTEGER;
-- Última tentativa de leitura (deu certo ou não): a fila da rodada automática começa pela mais antiga.
ALTER TABLE nfe_distribuicao ADD COLUMN IF NOT EXISTS ultima_tentativa_em TEXT;
-- Quando a ACBr confirmou a configuração guardada aqui. NULL = não se sabe (backup restaurado, resposta perdida): a leitura
-- seguinte envia tudo de novo.
ALTER TABLE nfe_distribuicao ADD COLUMN IF NOT EXISTS acbr_confirmada_em TEXT;
-- De quem é cada CNPJ na conta ACBr do servidor (que é uma só para todas as contas do app). Sem isto, qualquer conta que
-- cadastrasse o CNPJ de outra empresa leria e manifestaria as NF-e dela. Só entra aqui quem comprovou o CNPJ com o
-- certificado da ICP-Brasil; não vai para o backup nem volta dele. Na criação, valem as empresas que já usavam a busca.
DO $posse$ BEGIN
  IF to_regclass('nfe_titulares') IS NULL THEN
    CREATE TABLE nfe_titulares (
      documento_indice TEXT PRIMARY KEY,
      usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
      desde TEXT NOT NULL
    );
    INSERT INTO nfe_titulares (documento_indice, usuario_id, desde)
      SELECT DISTINCT ON (p.documento_indice) p.documento_indice, p.usuario_id, d.empresa_cadastrada_em
        FROM nfe_distribuicao d JOIN prestadores p ON p.id = d.prestador_id
        WHERE d.empresa_cadastrada_em IS NOT NULL ORDER BY p.documento_indice, d.ativa DESC, d.empresa_cadastrada_em;
  END IF;
END $posse$;
CREATE INDEX IF NOT EXISTS ix_nfe_titulares_usuario ON nfe_titulares(usuario_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_nfe_documentos_acbr ON nfe_documentos(prestador_id, acbr_id);
CREATE INDEX IF NOT EXISTS ix_nfe_documentos_chave ON nfe_documentos(prestador_id, chave_indice);
-- Manifestação do destinatário. Gravada como 'enviando' ANTES de chamar a ACBr; o índice parcial impede duas iguais
-- em andamento ou registradas (duplo clique, duas abas, lote repetido).
CREATE TABLE IF NOT EXISTS nfe_manifestacoes (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  ambiente TEXT NOT NULL,
  chave_cifrada TEXT NOT NULL,
  chave_indice TEXT NOT NULL,
  tipo_evento TEXT NOT NULL,         -- 210210 ciência, 210200 confirmação, 210220 desconhecimento, 210240 não realizada
  justificativa_cifrada TEXT,
  situacao TEXT NOT NULL,            -- enviando | pendente | registrado | rejeitado | erro
  acbr_id TEXT,
  codigo_status INTEGER,
  motivo_status TEXT,
  numero_protocolo TEXT,
  data_registro TEXT,
  automatica INTEGER NOT NULL DEFAULT 0,
  criado_por TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
-- Por empresa: o mesmo CNPJ pode passar de uma conta para outra, e a manifestação da ACBr tem de entrar nas duas.
-- O índice novo é criado antes de o antigo (único no servidor inteiro) sair.
CREATE UNIQUE INDEX IF NOT EXISTS ux_nfe_manifestacoes_empresa_acbr ON nfe_manifestacoes(prestador_id, acbr_id) WHERE acbr_id IS NOT NULL;
DROP INDEX IF EXISTS ux_nfe_manifestacoes_acbr;
CREATE UNIQUE INDEX IF NOT EXISTS ux_nfe_manifestacoes_ativa ON nfe_manifestacoes(prestador_id, chave_indice, tipo_evento)
  WHERE situacao IN ('enviando', 'pendente', 'registrado');
-- Uma manifestação conclusiva em andamento por nota, mesmo que de outro tipo (Confirmação e Desconhecimento ao mesmo tempo).
-- Se o banco já tiver duas, fica em andamento a mais nova; a outra vira resultado incerto, que o app confere com a ACBr.
UPDATE nfe_manifestacoes m SET situacao = 'erro', motivo_status = 'Duas manifestações conclusivas em andamento: será conferida com a ACBr.'
  WHERE m.situacao IN ('enviando', 'pendente') AND m.tipo_evento IN ('210200', '210220', '210240')
    AND EXISTS (SELECT 1 FROM nfe_manifestacoes o WHERE o.prestador_id = m.prestador_id AND o.chave_indice = m.chave_indice AND o.situacao IN ('enviando', 'pendente')
      AND o.tipo_evento IN ('210200', '210220', '210240') AND (o.criado_em, o.id) > (m.criado_em, m.id));
DO $$ BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS ux_nfe_manifestacoes_conclusiva ON nfe_manifestacoes(prestador_id, chave_indice)
    WHERE situacao IN ('enviando', 'pendente') AND tipo_evento IN ('210200', '210220', '210240');
-- Outra gravada no mesmo instante: o deploy segue e o próximo cria o índice.
EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ux_nfe_manifestacoes_conclusiva fica para o próximo deploy';
END $$;
CREATE INDEX IF NOT EXISTS ix_nfe_manifestacoes_chave ON nfe_manifestacoes(prestador_id, chave_indice);
-- Token da ACBr API (OAuth2 client_credentials): a ACBr emite no máximo 4 por hora, então ele é guardado (cifrado)
-- e compartilhado por todas as instâncias do servidor. Não é dado de conta: fica fora do backup.
CREATE TABLE IF NOT EXISTS acbr_tokens (
  chave TEXT PRIMARY KEY,
  token_cifrado TEXT,
  expira_em TEXT,
  falha_em TEXT,
  falha_mensagem TEXT,
  atualizado_em TEXT NOT NULL
);

-- Empresa, conta ou certificado removidos do app: CNPJ cuja busca e Ciência automáticas ainda precisam ser desligadas na
-- ACBr. A linha sai assim que a ACBr confirma (ou se o CNPJ voltar a ficar ativo no app). Sem vínculo com a conta.
CREATE TABLE IF NOT EXISTS acbr_desligamentos (
  documento_indice TEXT PRIMARY KEY,
  documento_cifrado TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  intervalo_horas INTEGER NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_em TEXT NOT NULL,
  criado_em TEXT NOT NULL
);

-- Cópia das notas no OneDrive da conta (Microsoft Graph, permissão Files.ReadWrite). A conexão guarda só o refresh token
-- (cifrado). A cada hora, os XML e PDF novos vão para <pasta>/<Empresa - CNPJ>/<tipo>/<AAAA-MM>/.
CREATE TABLE IF NOT EXISTS onedrive_config (
  usuario_id TEXT PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
  dados_cifrados TEXT NOT NULL,      -- {conta, nome, refreshToken}
  pasta_raiz TEXT NOT NULL DEFAULT 'Nota Sem Stress',
  ativo INTEGER NOT NULL DEFAULT 1,
  conectado_em TEXT NOT NULL,
  ultima_exportacao_em TEXT,
  exportando_ate TEXT,
  ultimo_erro_cifrado TEXT,
  ultimo_erro_em TEXT,
  atualizado_em TEXT NOT NULL
);
-- O que já foi copiado (registro técnico: se sumir, os arquivos só são enviados de novo, substituindo os mesmos).
CREATE TABLE IF NOT EXISTS onedrive_envios (
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  origem TEXT NOT NULL,              -- nfse_prestada | nfse_tomada | nfe_entrada | nfe_saida
  ref_id TEXT NOT NULL,
  arquivo TEXT NOT NULL,             -- xml | pdf
  situacao TEXT,                     -- situação da nota no envio (uma nota cancelada depois é enviada de novo)
  bytes INTEGER,
  enviado_em TEXT NOT NULL,
  PRIMARY KEY (prestador_id, origem, ref_id, arquivo)
);

-- Cancelamento lido na fila da Receita antes de o app conhecer a nota (ex.: envio pendente de confirmação).
CREATE TABLE IF NOT EXISTS cancelamentos_sem_nota (
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  chave_indice TEXT NOT NULL,
  visto_em TEXT NOT NULL,
  PRIMARY KEY (prestador_id, chave_indice)
);
-- Última tentativa de consulta à fila de notas da Receita, com ou sem resposta: ordena o rodízio das empresas.
ALTER TABLE distribuicao_dfe ADD COLUMN IF NOT EXISTS tentativa_em TEXT;

-- Arquivo que falhou (sem situação, ou com a da última cópia que deu certo): quando tentar de novo.
ALTER TABLE onedrive_envios ADD COLUMN IF NOT EXISTS tentativas INTEGER NOT NULL DEFAULT 0;
ALTER TABLE onedrive_envios ADD COLUMN IF NOT EXISTS proxima_em TEXT;
-- Rodízio: a rodada seguinte começa pela empresa depois desta.
ALTER TABLE onedrive_config ADD COLUMN IF NOT EXISTS ultima_empresa_id TEXT;
-- Assistente: até quando a conversa está reservada para a resposta em andamento (uma por vez, em todas as instâncias).
ALTER TABLE ia_conversas ADD COLUMN IF NOT EXISTS ocupada_ate TEXT;
-- Buscas por conta, empresa ou nota que varriam a tabela inteira.
CREATE INDEX IF NOT EXISTS ix_chamadas_api_nota ON chamadas_api(nota_id) WHERE nota_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_auditoria_usuario ON auditoria(usuario_id);
CREATE INDEX IF NOT EXISTS ix_certificados_prestador ON certificados(prestador_id);
CREATE INDEX IF NOT EXISTS ix_servicos_prestador ON servicos(prestador_id);
CREATE INDEX IF NOT EXISTS ix_notas_emails_prestador ON notas_emails(prestador_id);

-- Quando cada tarefa agendada terminou bem pela última vez (mostrado em /api/saude). Sem dado de conta.
CREATE TABLE IF NOT EXISTS tarefas_agendadas (nome TEXT PRIMARY KEY, concluida_em TEXT NOT NULL);
-- Com que certificado (CPF/CNPJ dele, cifrado) a Receita respondeu à última consulta: trocado o certificado que assina,
-- a resposta antiga não vale como "procuração aceita". NULL = consulta anterior a esta coluna (ou restaurada de backup).
ALTER TABLE distribuicao_dfe ADD COLUMN IF NOT EXISTS certificado_cifrado TEXT;
-- Autorização para enviar o certificado A1 e a senha à ACBr API (busca de NF-e): quando e qual versão do texto.
ALTER TABLE nfe_distribuicao ADD COLUMN IF NOT EXISTS aceite_acbr_em TEXT;
ALTER TABLE nfe_distribuicao ADD COLUMN IF NOT EXISTS aceite_acbr_versao TEXT;

-- De onde vêm as NF-e recebidas desta empresa: 'acbr' (pela ACBr API) ou 'sefaz' (direto no Ambiente Nacional, sem custo).
ALTER TABLE nfe_distribuicao ADD COLUMN IF NOT EXISTS fonte TEXT NOT NULL DEFAULT 'acbr';
-- Direto na SEFAZ: faixas de NSU que outro programa leu antes do app ([{de, ate, vazias}], buscadas aos poucos, uma a uma).
ALTER TABLE nfe_distribuicao ADD COLUMN IF NOT EXISTS nsu_lacunas TEXT;
-- Regras de uso da SEFAZ por CNPJ (não por conta): sem nota nova, só outra consulta depois de 1 hora; no máximo 20 consultas
-- pontuais por hora. Fica fora do backup e sobrevive à remoção da empresa: a contagem é da SEFAZ. Só o índice cego do CNPJ.
CREATE TABLE IF NOT EXISTS nfe_sefaz_controle (
  documento_indice TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  proxima_em TEXT,                   -- consulta por NSU (distNSU): só a partir daqui
  bloqueado_ate TEXT,                -- "consumo indevido" (656): nenhuma consulta até aqui
  pontuais TEXT,                     -- horários das consultas por chave ou NSU na última hora (JSON)
  atualizado_em TEXT NOT NULL,
  PRIMARY KEY (documento_indice, ambiente)
);

-- Emissão direta na SEFAZ, sem intermediário: NFC-e (65), CT-e (57) e NFCom (62). Dados da empresa que a SEFAZ exige e a NFS-e não
-- (inscrição estadual, regime, endereço), comuns aos três.
CREATE TABLE IF NOT EXISTS dfe_emitentes (
  prestador_id TEXT PRIMARY KEY REFERENCES prestadores(id) ON DELETE CASCADE,
  dados_cifrados TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
-- Um modelo ligado em uma empresa: ambiente, série e o que só ele precisa (código do consumidor, RNTRC…).
CREATE TABLE IF NOT EXISTS dfe_config (
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  modelo TEXT NOT NULL,              -- 65 | 57 | 62
  ativa INTEGER NOT NULL DEFAULT 0,
  ambiente TEXT NOT NULL DEFAULT 'homologacao',  -- homologacao | producao
  serie INTEGER NOT NULL DEFAULT 1,
  dados_cifrados TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL,
  PRIMARY KEY (prestador_id, modelo)
);
-- Último número usado, por CNPJ (e não por conta): um número já enviado à SEFAZ nunca volta.
CREATE TABLE IF NOT EXISTS dfe_numeracao (
  documento_indice TEXT NOT NULL,
  modelo TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  serie INTEGER NOT NULL,
  ultimo INTEGER NOT NULL,
  PRIMARY KEY (documento_indice, modelo, ambiente, serie)
);
CREATE TABLE IF NOT EXISTS dfe_documentos (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  modelo TEXT NOT NULL,
  ambiente TEXT NOT NULL,
  situacao TEXT NOT NULL DEFAULT 'rascunho',  -- rascunho | enviando | pendente | emitida | rejeitada | cancelada
  serie INTEGER,
  numero INTEGER,
  codigo TEXT,                       -- código numérico da chave: o mesmo em todas as tentativas, para a chave não mudar
  chave_cifrada TEXT,
  chave_indice TEXT,
  rascunho_cifrado TEXT NOT NULL,
  destinatario_cifrado TEXT,         -- {nome, documento}: para a lista
  valor TEXT,
  emitido_em TEXT,
  xml_cifrado TEXT,                  -- assinado, gravado ANTES do envio
  xml_anterior_cifrado TEXT,         -- {chave, xml} do envio anterior sem recusa clara: se for ele o autorizado, é nele que o protocolo entra
  xml_autorizado_cifrado TEXT,       -- com o protocolo da SEFAZ
  protocolo TEXT,
  autorizado_em TEXT,
  erros_json TEXT,
  tentativas INTEGER NOT NULL DEFAULT 0,
  enviado_em TEXT,
  processamento_ate TEXT,
  proxima_verificacao_em TEXT,
  cancelamento_cifrado TEXT,         -- {situacao, justificativa, protocolo, em, motivo, xml}
  origem_id TEXT,
  versao INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
-- Cartas de correção: [{sequencia, texto, situacao (registrada | incerta | recusada), protocolo, em, motivo, xml}] e quantas valem.
ALTER TABLE dfe_documentos ADD COLUMN IF NOT EXISTS correcoes_cifrado TEXT;
ALTER TABLE dfe_documentos ADD COLUMN IF NOT EXISTS correcoes INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_dfe_documentos_lista ON dfe_documentos(prestador_id, modelo, criado_em);
CREATE UNIQUE INDEX IF NOT EXISTS ux_dfe_documentos_numero ON dfe_documentos(prestador_id, modelo, ambiente, serie, numero) WHERE numero IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_dfe_documentos_chave ON dfe_documentos(prestador_id, chave_indice) WHERE chave_indice IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_dfe_documentos_abertos ON dfe_documentos(proxima_verificacao_em) WHERE situacao IN ('enviando', 'pendente');
-- Produtos e serviços de venda, com o que a nota pede de cada um (NCM, CFOP, tributação).
CREATE TABLE IF NOT EXISTS dfe_produtos (
  id TEXT PRIMARY KEY,
  prestador_id TEXT NOT NULL REFERENCES prestadores(id) ON DELETE CASCADE,
  modelo TEXT NOT NULL,              -- 65 (mercadoria) | 62 (serviço de comunicação)
  codigo TEXT NOT NULL,
  dados_cifrados TEXT NOT NULL,
  usado_em TEXT,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_dfe_produtos_codigo ON dfe_produtos(prestador_id, modelo, codigo);

-- Cópia no OneDrive pela fila: até quando há uma mensagem publicada para esta conta (evita publicar outra) e, quando a
-- Microsoft pede para esperar, falta espaço ou a conexão caiu, até quando não insistir.
ALTER TABLE onedrive_config ADD COLUMN IF NOT EXISTS na_fila_ate TEXT;
ALTER TABLE onedrive_config ADD COLUMN IF NOT EXISTS esperar_ate TEXT;
-- Por que este arquivo falhou da última vez (mostrado na tela).
ALTER TABLE onedrive_envios ADD COLUMN IF NOT EXISTS erro_cifrado TEXT;
-- Tomada cujo XML veio com o identificador fora do padrão: 1 = procurar a chave oficial na Receita; 2 = nem ela tem.
ALTER TABLE notas_tomadas ADD COLUMN IF NOT EXISTS chave_irregular INTEGER NOT NULL DEFAULT 0;
