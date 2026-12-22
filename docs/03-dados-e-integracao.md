# 3. Modelo de dados e desenho da integração com a API

## 3.1 Arquitetura

```mermaid
flowchart LR
  subgraph Celular
    PWA[PWA Nota Sem Stress<br/>HTML/CSS/JS sem build<br/>IndexedDB: rascunhos offline]
  end
  subgraph Servidor Nota Sem Stress
    API[API REST Fastify<br/>contas · clientes · serviços · notas]
    REG[Pacotes de regras fiscais<br/>por regime e vigência]
    DPS[Gerador de DPS + XSD oficial<br/>+ assinatura XMLDSig]
    SEF[Cliente Sefin<br/>TLS mútuo com o A1]
    DB[(Banco: PostgreSQL<br/>Neon na Vercel, PGlite local<br/>dados sensíveis cifrados)]
    JOB[Tarefa periódica:<br/>verifica pendentes]
  end
  RFB[Sefin Nacional / ADN<br/>produção restrita · produção]
  PWA -- HTTPS + cookie de sessão --> API
  API --> REG --> DPS --> SEF -- mTLS --> RFB
  API <--> DB
  JOB --> SEF
```

- **Separação:** o PWA (`web/`) é estático e pode ser servido por qualquer CDN; o servidor (`server/`) concentra contas, dados, regras e integração. No MVP o servidor também serve o PWA, para simplificar a implantação (mesma origem e cookie `SameSite=Strict`).
- **Regras atualizáveis:** o leiaute (XSD), as tabelas (Anexos A, B e I) e os endereços dos ambientes ficam em arquivos de dados. As regras de negócio ficam em **pacotes por regime e vigência** (`server/src/fiscal/regras/`). Novos regimes (ME/EPP) e novas vigências (IBS/CBS 2027) entram como novos pacotes, sem mudar telas nem o fluxo de emissão.

## 3.2 Modelo de dados

```mermaid
erDiagram
  usuarios ||--o{ sessoes : tem
  usuarios ||--o{ prestadores : "perfis fiscais"
  prestadores ||--o{ certificados : "A1 (1 ativo)"
  prestadores ||--o{ clientes : cadastra
  prestadores ||--o{ servicos : salva
  prestadores ||--o{ notas : emite
  notas ||--o{ chamadas_api : registra
  notas }o--o| notas : "origem_id (clonada de)"
  usuarios {
    text id PK
    text email UK
    text senha_hash "scrypt"
  }
  prestadores {
    text id PK
    text documento_cifrado "CNPJ"
    text documento_indice "HMAC"
    text municipio_ibge
    text op_simp_nac "1|2 MEI|3"
    text serie_dps "1..49999"
    text ambiente "producao_restrita|producao"
    text config_fiscal "ME/EPP ou Presumido/Real: parâmetros do regime"
  }
  certificados {
    text pfx_cifrado "AES-256-GCM"
    text senha_cifrada
    text valido_ate
    text removido_em "apaga o material"
  }
  clientes {
    text dados_cifrados "tipo, doc, nome, e-mail, fone, endereço"
    text documento_indice "HMAC — busca exata e unicidade"
  }
  servicos {
    text apelido
    text c_trib_nac "lista nacional"
    text descricao
    text valor_padrao
  }
  notas {
    text situacao "rascunho|enviando|pendente|rejeitada|emitida|cancelada"
    text canal "vazio = app | emissor_nacional = XML trazido | sincronizada = veio do ADN"
    text rascunho_cifrado
    text n_dps
    text id_dps_cifrado
    text id_dps_indice UK
    text dps_xml_cifrado "exatamente como enviada"
    text chave_cifrada
    text chave_indice UK
    text nfse_xml_cifrado "XML oficial"
    text erros_json
    int tentativas
  }
  contadores_dps {
    text emitente_indice PK "por CNPJ, não por conta"
    text ambiente PK
    text serie PK
    int ultimo
  }
```

Tabelas adicionais: `parametros_municipais_cache` (convênios consultados, 12 h), `auditoria` (operações sem dados pessoais) e `chamadas_api` (cada chamada à Receita: operação, HTTP, resultado, códigos, duração).

**Por que o Id da DPS e a chave de acesso são cifrados:** os dois contêm o CPF/CNPJ do emitente. Para buscas e unicidade usamos índices cegos (HMAC com chave derivada).

**Numeração da DPS:** o contador é por **emitente** (CNPJ), ambiente e série, e não por conta. Duas contas do mesmo CNPJ, por exemplo o MEI e o contador dele, compartilham a sequência e não geram a rejeição E0014. Um número nunca é reutilizado: rejeitada → próximo envio com número novo.

## 3.3 Máquina de estados da nota

```mermaid
stateDiagram-v2
  [*] --> rascunho: criar / clonar (novos ids, sem número, sem chave)
  rascunho --> rascunho: editar (autosave)
  rascunho --> enviando: Emitir (valida regras + XSD, reserva nº, assina)
  rejeitada --> enviando: corrigir e emitir (NOVO nº de DPS)
  enviando --> emitida: 2xx com chave de acesso
  enviando --> rejeitada: 4xx com erros da Receita
  enviando --> rascunho: não enviada (sem conexão, 401/403, 429)
  enviando --> pendente: timeout, erro de rede após conectar, 5xx, resposta incompleta
  enviando --> pendente: E0014 (duplicidade) → consulta imediata
  pendente --> emitida: GET /dps/{id} encontrou → GET /nfse/{chave} traz a DPS enviada
  pendente --> rejeitada: a nota encontrada é de outro sistema (mesma série e número)
  pendente --> pendente: não encontrada e espera < 60 s, ou mais de 3 reenvios automáticos ("Verificar situação" reenvia sempre)
  pendente --> enviando: não encontrada → reenvia a MESMA DPS assinada
  [*] --> emitida: sincronização com o ADN (emitida fora do app, XML oficial)
  emitida --> cancelada: evento de cancelamento visto no ADN, cancelada pelo app (e101101) ou substituída (DPS com subst)
  emitida --> [*]
  cancelada --> [*]
```

Garantias:

1. **"Emitida" só com a chave de acesso oficial.** Qualquer dúvida vira "pendente".
2. **Consultar antes de reenviar:** o reenvio só acontece depois que `GET /dps/{id}` responde "não encontrada", passado o tempo mínimo de espera (`NOTAVEZ_ESPERA_REENVIO_MS`, padrão 60 s).
3. **O reenvio é idempotente:** usa o **mesmo XML assinado** (mesmo Id). Se a primeira tentativa tiver sido processada nesse meio-tempo, a Receita responde E0014, e o Nota Sem Stress consulta e recupera a nota. Não há como gerar duas NFS-e para o mesmo rascunho.
4. **A nota encontrada precisa ser a da DPS enviada.** O Id da DPS é município + CNPJ + série + número, e outro sistema da empresa pode já ter usado a mesma série e o mesmo número. Por isso a nota só é concluída como emitida quando a NFS-e devolvida pela Receita traz, dentro dela, a DPS que o app enviou (mesma data e hora de emissão; `fiscal/conferencia.js`). Se for a nota de outro sistema, a do app volta como **não emitida** (`DPS_DE_OUTRO_SISTEMA`), com a orientação de trocar a série; sem o XML para conferir, continua **pendente**. Na sincronização, a nota do outro sistema entra como "emitida fora do app".
5. **Travas:** transição de estado atômica (compare-and-set no banco) e trava por nota no processo, contra toque duplo.
6. **Clonar** copia só cliente, serviço, descrição, valor e local. Nunca copia número de DPS, Id, chave, XML ou situação. Competência, valor, descrição e tributação ficam marcados em `revisar` e bloqueiam a emissão até serem conferidos.

## 3.4 Sequência de emissão

```mermaid
sequenceDiagram
  participant U as PWA
  participant S as Servidor Nota Sem Stress
  participant R as Sefin Nacional
  U->>S: POST /api/notas/{id}/emitir
  S->>S: elegibilidade (perfil, MEI, certificado válido do mesmo CNPJ)
  opt ME/EPP
    S->>R: GET parametrizacao/{município}/convenio (cache 12 h)
  end
  S->>S: pacote de regras do regime (Anexo I) → erros em linguagem comum
  S->>S: reserva nDPS (por CNPJ) · monta DPS v1.01 · assina · valida XSD oficial
  S->>S: grava DPS assinada (cifrada) · situação = enviando
  S->>R: POST /nfse {dpsXmlGZipB64} (TLS mútuo com o A1)
  alt 201 com chaveAcesso
    R-->>S: chaveAcesso + nfseXmlGZipB64
    S-->>U: Emitida (chave, nº, XML)
  else 400 com erros
    R-->>S: erros[{codigo, descricao}]
    S-->>U: Rejeitada (mensagem + próximo passo + código)
  else timeout / 5xx
    S-->>U: Pendente de confirmação
    Note over S,R: depois (toque do usuário ou tarefa a cada 2 min)
    S->>R: GET /dps/{id}
    alt encontrada
      S->>R: GET /nfse/{chave}
      S-->>U: Emitida
    else 404 (após espera)
      S->>R: POST /nfse (mesma DPS assinada)
    end
  end
```

## 3.5 Detalhes da integração

| Tema | Implementação | Arquivo |
|---|---|---|
| Leiaute | DPS v1.01 montada na ordem do XSD; escape XML; `dhEmi` com fuso -03:00 recuado 60 s (E0008) | `server/src/fiscal/dps.js` |
| Validação | XSD oficial `esquemas-nfse-rtc-v1-01-20260727`, via `xmllint-wasm`, **antes do envio** | `server/src/fiscal/xsd.js` |
| Assinatura | XMLDSig enveloped sobre `infDPS` (Reference `#Id`), RSA-SHA256, digest SHA-256, C14N, `X509Certificate` no KeyInfo | `server/src/fiscal/assinatura.js` |
| Certificado | Leitura do PKCS#12, localização do OID 2.16.76.1.3.3 (CNPJ), checagem de validade, uso e cadeia ICP-Brasil | `server/src/fiscal/certificado.js` |
| Transporte | HTTPS com `key`/`cert` do A1 (convertido para PEM, compatível com PFX antigos), keep-alive, timeout configurável; corpo GZip + Base64 | `server/src/fiscal/sefin/cliente.js` |
| Classificação | Erros **antes da conexão TLS** = "não enviada"; depois da conexão = "incerta" | idem |
| Mensagens | Códigos oficiais → texto comum + próximo passo; códigos desconhecidos mostram a descrição oficial | `server/src/fiscal/mensagens.js` |
| Parâmetros municipais | Convênio do município emissor (não-MEI) e do município de incidência (ISS fora do Simples), com o mesmo certificado e cache de 12 h. Falha na consulta = "desconhecido", nunca "ativo" | `emissao.js` (`convenio`, `parametrosPara`), `sefin/cliente.js` |
| IBS/CBS | `ibscbs.js`: opções por serviço a partir dos Anexos VII/VIII (`src/data/ibscbs-correlacao.json`), padrões só quando há opção única (ou 000001), CST derivado do cClassTrib; grupo `IBSCBS` montado depois de `valores` | `fiscal/ibscbs.js`, `dps.js` |
| Pacotes de regras | `escolherPacote` por regime e competência: `MEI-2026`, `ME-EPP-2026`, `NAO-OPTANTE-2026`. Cada pacote informa o que precisa consultar, monta `regTrib`/`tributacao` e devolve as **exigências** (alíquota obrigatória/proibida, retenção permitida) para a tela de revisão | `regras/` |
| DANFSe | PDF conforme a NT 008 a partir do XML oficial da NFS-e (`GET /api/notas/{id}/danfse`): A4, página única, grade do Anexo I, QR Code da Consulta Pública, descrições dos códigos, supressões do item 2.3 e "SEM VALIDADE JURÍDICA" em homologação | `server/src/fiscal/danfse/` |
| Várias empresas | Uma conta tem várias empresas (`prestadores`). A empresa ativa vem do cabeçalho `X-NotaVez-Prestador` (ou `?empresa=` em links de download) e é **sempre conferida contra o dono da conta**; empresa de outra conta ou removida → `409 EMPRESA_INDISPONIVEL`. Sem indicação, vale a primeira empresa (compatível com quem tem uma só). `GET /api/conta?empresa=` só devolve `prestadorId` automaticamente quando há uma única empresa. Rascunhos e cópias locais do app ficam separados por `[usuário, empresa]`. Remover empresa só é possível sem notas enviadas | `app.js`, `routes/empresas.js`, `db/repositorio.js` |
| Consulta de CNPJ | `GET /api/cnpj/{cnpj}`: base pública do CNPJ (BrasilAPI; CNPJ.ws de reserva), cache de 24 h só em memória, 60 consultas/min por conta. Sugere razão social, endereço, município (IBGE), contato e **enquadramento**: MEI → 2, Simples → 3, senão não optante com Lucro Presumido/Real pela última ECF informada. O usuário confere antes de salvar | `cadastro/consulta-cnpj.js` |
| Sincronização com o ADN | `POST /api/notas/sincronizar` (ou `/api/tomadas/sincronizar`: é a mesma busca) lê o ADN (`GET /contribuintes/DFe/{NSU}?lote=true&cnpjConsulta=`) com o A1 da empresa ou o do escritório (procuração), em lotes de até 50 a partir do último NSU guardado (no máximo 20 lotes e 1 busca por minuto por empresa). É só leitura: nada é enviado à Receita. **Empresa tomadora** → `notas_tomadas`. **Empresa emitente** → `notas` com `canal = 'sincronizada'`, XML oficial cifrado e rótulo "Emitida (fora do app)"; não duplica a nota que o app emitiu (mesma chave), nem a que ele enviou e ainda está pendente (mesmo Id de DPS: quem conclui é a verificação da própria nota), e confere o XML que a pessoa tinha trazido sem certificado. Eventos de cancelamento (e101101, e105102, e105104) marcam a tomada ou a emitida como **cancelada**: fica no histórico com XML e DANFSe (marca "CANCELADA") e não soma em nenhum total. Bancos de versões anteriores (que só guardavam as tomadas) releem a fila desde o NSU 0 uma única vez (`distribuicao_dfe.leitura`). **Formato da resposta do ADN (`LoteDFe`, `ArquivoXml` GZip+Base64) a confirmar na produção restrita** | `fiscal/tomadas.js`, `sefin/cliente.js` (`distribuirDfe`), `routes/notas.js`, `routes/tomadas.js` |
| Sincronização em lote e periódica | `POST /api/empresas/sincronizar` consulta em segundo plano todas as empresas da conta com certificado válido, uma por vez, com pausa entre elas; `GET /api/empresas/sincronizacao` devolve o andamento e as falhas (com o motivo dado pela Receita, por exemplo procuração não vigente). O servidor repete a busca de todas as empresas a cada `NOTAVEZ_SINCRONIZACAO_HORAS` (padrão 6; `0` desliga), a primeira vez 5 minutos depois de ligar | `fiscal/tomadas.js`, `routes/empresas.js`, `index.js` |
| Procuração em lote | `PUT /api/procurador/empresas { empresas: [ids], ativa }` liga ou desliga a procuração em várias empresas da conta (ignora ids de outra conta); `POST /api/empresas` aceita `usaProcuracao: true` para a empresa já nascer usando o certificado do escritório. Cada mudança fica na auditoria | `routes/empresas.js` |
| Ambientes | URLs em JSON. **Produção é o padrão do servidor**: `NOTAVEZ_PRODUCAO_LIBERADA=0` prende o servidor ao ambiente de testes da Receita (produção restrita); em desenvolvimento e nos testes automatizados a produção só abre com `=1`, e na demonstração (Receita simulada) nunca. A empresa nova nasce no ambiente padrão; cada empresa pode ficar em testes (Dados da empresa › Ambiente da Receita) e `PUT /api/empresas/ambiente { empresas, ambiente }` passa várias de uma vez. Editar a empresa sem informar o ambiente não a tira de onde está. Toda mudança de ambiente fica na auditoria (`empresa.ambiente_alterado`); as notas já enviadas continuam no ambiente em que foram enviadas | `server/src/config.js` (`producaoLiberadaEm`), `server/src/fiscal/sefin/ambientes.json`, `routes/perfil.js`, `routes/empresas.js` |
| Situação da procuração | Quando a Receita **recusa** a consulta do ADN (HTTP 401/403 ou mensagem de erro), o motivo fica guardado cifrado em `distribuicao_dfe` (`falha_em`, `falha_cifrada`) até a próxima consulta que der certo. As telas mostram: marcador "Procuração recusada pela Receita" em Empresas, alerta no Início, cartão em Dados da empresa, linha em Notas e Notas tomadas, e "Aceita pela Receita na consulta de…" na lista de empresas por procuração. Na emissão por procuração, a recusa E0718 e a falha de autorização apontam para a procuração (e não para o certificado da empresa) | `fiscal/tomadas.js`, `fiscal/mensagens.js` (`explicarPorProcuracao`), `db/repositorio.js` |

## 3.6 Segurança e privacidade (LGPD)

- **Senha gov.br:** nunca é pedida nem armazenada.
- **Certificado A1:** chega por HTTPS com consentimento explícito e é verificado na hora (senha, CNPJ igual ao do perfil, validade, ICP-Brasil). Fica guardado com **AES-256-GCM**, junto com a senha, usando chave derivada (HKDF) da chave mestra `NOTAVEZ_MASTER_KEY`, que em produção deve vir de um **KMS/HSM**. Nunca volta para o aplicativo. "Remover" apaga o material criptográfico, não só marca como removido.
- **Dados de clientes:** CPF/CNPJ, nome, contato e endereço ficam cifrados. A busca por documento usa HMAC; a busca por nome é feita em memória, só com os clientes do próprio usuário. Nas listas, o CPF aparece mascarado.
- **Rascunho, DPS e XML:** cifrados em repouso. O teste automatizado confere que CPF, CNPJ e nome não aparecem em claro no banco.
- **Sessão:** cookie `HttpOnly`, `Secure` e `SameSite=Strict`; token aleatório de 256 bits guardado como HMAC. Proteção CSRF por cabeçalho `X-NotaVez` obrigatório nas alterações. Limite de 5 tentativas de login a cada 15 min.
- **Cabeçalhos:** CSP restritiva (`default-src 'self'`, sem scripts inline), HSTS, `X-Frame-Options: DENY`, `no-store` nas respostas da API.
- **No aparelho:** o service worker guarda só a "casca" do app, nunca respostas da API. Rascunhos e cópias de apoio ficam no IndexedDB e são apagados ao sair da conta.
- **Registro de operações:** `auditoria` (quem, o quê, quando, IP, sem dados pessoais) e `chamadas_api` (todas as chamadas à Receita).
- **Isolamento:** toda consulta filtra pelo prestador da sessão (testado).
