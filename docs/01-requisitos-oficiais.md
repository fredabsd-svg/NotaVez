# 1. Requisitos oficiais verificados e impedimentos encontrados

> Pesquisa feita em **25/09/2026**. Cada item cita o documento oficial de onde veio. O que não veio de fonte oficial está marcado como **não verificado**.

## 1.1 Fontes consultadas (Portal Nacional da NFS-e)

| Documento | Versão / data | Onde |
|---|---|---|
| Documentação atual (produção) | página consultada em 25/09/2026 | gov.br/nfse › Biblioteca › Documentação técnica › Documentação Atual |
| APIs – Produção Restrita e Produção | página consultada em 25/09/2026 | gov.br/nfse › … › APIs - Prod. Restrita e Produção |
| API – Manual de Contribuintes – Emissor Público | v1.2 (out/2025; histórico v1.0 de 17/03/2025) | Documentação atual |
| API – Manual de Contribuintes – APIs do ADN | v1.0 (12/02/2026) | Documentação atual |
| ANEXO_I-SEFIN_ADN-DPS_NFSe (leiautes e regras de negócio) | v1.01-20260209 | Documentação atual e Produção restrita |
| ANEXO_A (municípios IBGE / países) | v1.00-20251210 | Documentação atual |
| ANEXO_B (lista nacional de serviços / NBS) | v1.01-20260122 | Documentação atual |
| Esquemas XSD | produção: v1.01-20260209 · produção restrita: **esquemas-nfse-rtc-v1-01-20260727** (usado pelo Nota Sem Stress) | Documentação atual / Produção restrita |
| Nota Técnica 008 (especificações do DANFSe) | v1.02 (14/07/2026) | Documentação técnica › RTC |
| Notas Técnicas 004 (v2.00, 10/12/2025), 005 e 007 (07/02/2026) — leiaute RTC (IBS/CBS) | — | Documentação técnica › RTC |
| Anexo VI (leiautes e RN do RTC, v1.03.00 — NT 007), Anexo VII (cIndOp, v1.02.00), Anexo VIII (item × NBS × cIndOp × cClassTrib, v1.01.00) | — | Documentação técnica › RTC |
| Notícia SE/CGNFS-e "CGNFS-e orienta sobre os prazos para destaque de IBS/CBS" (Ato Conjunto RFB/CGIBS nº 4/2026) | consultada em 26/09/2026 | gov.br/nfse › Notícias |
| Ato Conjunto RFB/CGIBS nº 4, de 30/07/2026, e nº 7, de 11/11/2026 (altera o nº 4: novas datas da NFS-e e do Simples Nacional) | lidos em 24/11/2026 | cgibs.gov.br |
| Ato Conjunto RFB/CGIBS nº 27, de 22/12/2026 (Simples não optante pelo regime regular, bens imateriais, condomínios e locações: 01/03/2027) | lido em 25/12/2026 | [PDF no cgibs.gov.br](https://www.cgibs.gov.br/upload/arquivos/202612/23212123-ato-conjunto-rfb-cgibs-27pdf-261223-212048.pdf) |
| [Comunicado conjunto RFB/CGIBS](https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/dezembro/comunicado-conjunto-receita-federal-do-brasil-2013-rfb-e-comite-gestor-do-ibs-2013-cgibs) e [cronograma dos documentos fiscais](https://www.gov.br/receitafederal/pt-br/acesso-a-informacao/acoes-e-programas/reforma-tributaria-do-consumo/orientacoes-da-reforma-tributaria/cronograma) | lidos em 25/12/2026 | gov.br/receitafederal |
| [LC 224/2025](https://www.planalto.gov.br/ccivil_03/leis/lcp/Lcp224.htm) e [LC 239/2026](https://www.planalto.gov.br/ccivil_03/leis/lcp/Lcp239.htm) (acréscimo na presunção do Lucro Presumido, usado só pelo assistente); [Lei 10.833/2003, art. 32, III](https://www.planalto.gov.br/ccivil_03/leis/2003/l10.833.htm) e [IN RFB 765/2007](https://normas.receita.fazenda.gov.br/sijut2consulta/link.action?idAto=15713) (retenções do Simples) | consultados em 25/12/2026 (a IN, só por resultado de busca) | planalto.gov.br, normas.receita.fazenda.gov.br |
| Nota Técnica 009 v1.01 (11/09/2026), XSD da produção restrita de 20/10/2026 e Anexo I da produção restrita (v1.01, 20/10/2026) | lidos em 24/11/2026 | Documentação técnica › RTC / Produção restrita |
| Comunicado CGNFS-e "leiaute em produção, regras de preenchimento de IBS/CBS e status da NT 009" (29/10/2026) | lido em 24/11/2026 | gov.br/nfse › Notícias |
| Regras E0928, E0931, E0932 e E0933 (grupo `IBSCBS/imovel`), conferidas em reprodução do Anexo I (buscadorncm.com.br) | consultadas em 24/11/2026 | — |
| Notícia "CGSN prorroga a obrigatoriedade de emissão… pelo Emissor Nacional" (Resolução CGSN nº 191/2026) | consultada em 26/09/2026 | gov.br/nfse › Notícias |
| Atualizações e Implantações | entradas de 13/03 a 10/08/2026 | Documentação técnica |

Os arquivos oficiais de que o código depende estão versionados no repositório: XSD em `server/src/fiscal/xsd/`; tabelas geradas dos Anexos A, B e I em `server/src/data/` (script `server/scripts/atualizar_tabelas.py`).

## 1.2 Como funciona a emissão pela API (Emissor Público Nacional / Sefin Nacional)

Fonte: *Manual de Contribuintes – Emissor Público*, seções 1.3 a 1.5.

| Método | Endpoint | Uso no Nota Sem Stress |
|---|---|---|
| `POST /nfse` | Recebe a DPS assinada. Processamento **síncrono**: devolve o XML da NFS-e ou os motivos da rejeição | Emissão |
| `GET /nfse/{chaveAcesso}` | Consulta a NFS-e pela chave de acesso | Obter o XML oficial |
| `GET /dps/{id}` | Devolve a chave de acesso gerada a partir de uma DPS. **Só responde se o certificado da conexão for de um ator da nota** (prestador, tomador ou intermediário) | Consulta **antes** de reenviar um envio com resposta incerta |
| `HEAD /dps/{id}` | Informa se a DPS gerou NFS-e (qualquer certificado válido) | Alternativa para a consulta |
| `POST /nfse/{chave}/eventos` | Cancelamento (pedido de evento e101101 assinado: `pedRegEvento`, Id `PRE` + chave + `101101`, autor = CNPJ/CPF do emitente; validado no `pedRegEvento_v1.01.xsd`) | "Corrigir esta nota › Cancelar nota" |
| `GET /nfse/{chave}/eventos/101101/1` | Confirma o cancelamento quando a resposta se perde (repetir o pedido é seguro) | Automático |
| DPS com grupo `subst` (`chSubstda`, `cMotivo`, `xMotivo`) | Substituição: a nova NFS-e cancela a original (evento 105102 gerado pela Receita) | "Corrigir esta nota › Substituir nota" |
| `GET /parametros_municipais/...` | Alíquotas, benefícios e retenções municipais | Necessário para atender ME/EPP (futuro) |

Ambientes (página *APIs – Prod. Restrita e Produção*):

| | Produção restrita (homologação/testes) | Produção |
|---|---|---|
| Sefin Nacional (Swagger) | `https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional/docs/index` | `https://sefin.nfse.gov.br/SefinNacional/docs/index` |
| ADN / DANFSe / Parâmetros | `https://adn.producaorestrita.nfse.gov.br/...` | `https://adn.nfse.gov.br/...` |

Regra E0006: o campo `tpAmb` (1 = produção, 2 = homologação) precisa corresponder ao ambiente chamado.

## 1.3 Credenciamento, acesso e certificado

1. **Os manuais não preveem cadastro nem credencial própria (chave de API) para o contribuinte.** A identificação e a autorização vêm do **certificado digital usado na conexão TLS** (TLS mútuo). As regras da aba `RN_RECEPCAO_DPS` (Anexo I) validam o *certificado de transmissão*:
   - E1200 inválido (exige versão 3, não pode ser certificado de AC, precisa de *Autenticação Cliente*);
   - E1203 vencido; E1205 cadeia não cadastrada na RFB; E1206 LCR; E1207 revogado;
   - **E1208 raiz diferente de ICP-Brasil**; **E1209 sem a extensão de CNPJ/CPF (OID 2.16.76.1.3.3)**.
   - Na prática: ao conectar nos servidores da produção restrita, o servidor **pediu certificado de cliente** já na negociação TLS.
2. **Assinatura da DPS** (aba `RN DPS_NFS-e`, regras 642 a 646):
   - E0717: a assinatura é **obrigatória** no envio pela API;
   - E0714: a assinatura precisa ser válida; E0715/E0716: certificado ICP-Brasil, versão 3, com *Assinatura Digital* e *Não Recusa*, e com o OID de CNPJ (2.16.76.1.3.3) ou de CPF (2.16.76.1.3.1);
   - **E0718: "A assinatura deve ser feita com o certificado digital do emitente da DPS".**
   - **Atualização de 01/11/2026 — procuração eletrônica NFS-e:** o Guia do Emissor Público Nacional Web v1.3 (tópico 11) e a notícia "Nova funcionalidade possibilita representação e alternância de perfis na NFS-e" (31/10/2026) dizem que as APIs de **Emissão** (`POST /nfse`) e **Distribuição** (ADN) também podem ser usadas **em nome de terceiros** com base no serviço NFS-e do *Procurações Eletrônicas* (Portal de Serviços da Receita › "Nova Autorização") ou nos vínculos da base CNPJ (responsável legal; mesma raiz de CNPJ). "As validações se darão a partir do certificado digital utilizado nas conexões com as APIs e as assinaturas dos emitentes dos documentos." O Nota Sem Stress permite que cada empresa assine com o **certificado do procurador da conta** (e-CNPJ do escritório ou e-CPF do contador). **A confirmar na produção restrita:** o aceite da DPS assinada pelo procurador e os códigos de rejeição quando a procuração não está vigente.
3. **O login gov.br NÃO autoriza o uso da API.** Nenhum documento da API prevê autenticação por gov.br: a API autentica pelo certificado ICP-Brasil. O login gov.br (níveis prata e ouro, todos os contribuintes desde a alternância de perfis) e o usuário e senha dão acesso ao **Emissor Nacional** (site e app oficiais), onde o contador alterna para a empresa em "Procuração/Representação"; não autorizam aplicativos de terceiros. O Nota Sem Stress **nunca pede nem guarda senha gov.br**.
4. **Ambiguidade encontrada:** o manual do Emissor Público (item 1.6) diz que o Swagger da produção restrita é "destinada a testes por parte dos municípios conveniados"; já o manual do ADN (item 1.2) diz "destinada a testes por parte dos contribuintes". **É preciso confirmar na primeira rodada de homologação** se a produção restrita aceita o certificado de um contribuinte no `POST /nfse` (roteiro em `docs/05`).

## 1.4 Leiaute e regras que afetam o MEI

Leiaute da DPS v1.01 (`DPS_v1.01.xsd`). O produto aplica estas regras **antes do envio** (`server/src/fiscal/regras/mei-2026.js`):

| Regra | Exigência | O que o Nota Sem Stress faz |
|---|---|---|
| E0121 | Com `tpEmit = 1`, **não** informar o nome do prestador | Omite `prest/xNome` |
| E0174 / E0162 | MEI: `regEspTrib = 0`; sem `regApTribSN` | Valores fixos no pacote de regras |
| E0583 | MEI: sem retenção de ISS (`tpRetISSQN = 1`) | Valor fixo |
| E0600 | MEI: **não** informar alíquota (`pAliq`) | Omite o campo |
| E0676 | MEI: sem tributos federais | Omite `tribFed` |
| E0710 / E1302 | MEI: sem `pTotTribSN` nem valores além dos permitidos | Usa `totTrib/indTotTrib = 0` |
| E0015 | Competência ≤ data de emissão | Bloqueia datas futuras |
| E0041 | Município emissor = município do CNPJ do MEI | O perfil pede o "município do seu CNPJ" |
| E0010 | Faixa de série: **00001 a 49999 = aplicativo próprio** (50000–69999 móvel, 70000–79999 web, 80000–89999 transcrição) | Série padrão 1, limitada a 1–49999 |
| E0014 | Série + número + município + CNPJ já usados ⇒ rejeição | Numeração por CNPJ, nunca reutilizada |
| E0080 / E0188 / E0206 | Dígitos verificadores de CNPJ/CPF (emitente e cliente) | Validação local, inclusive do **CNPJ alfanumérico** (em produção desde 10/08/2026) |
| E0235 | Cliente identificado por CNPJ ⇒ endereço nacional obrigatório | Exige o endereço |
| Anexo I (MUN.INCID) | Serviços cujo ISS é devido no local da prestação ou no endereço do cliente | Mostra o "local da prestação" ou exige endereço só quando necessário |
| Anexo I (grupo obra, E0370/E0372/E0380) | 13 serviços de construção civil exigem os dados da obra | Seção "Dados da obra" na nota: endereço da obra no Brasil (com busca do CEP, que define o local da prestação), CIB ou CNO/CEI, e a inscrição imobiliária (opcional); vai no grupo `serv/obra` da DPS |
| Anexo I (grupo atvEvento) | 19 serviços exigem dados de evento | Bloqueia esses serviços e indica o Emissor Nacional |
| Leiaute | `xDescServ` com até 1.000 caracteres | Conta os caracteres e bloqueia o excesso |
| E1228 / E1229 / E1225 | Sem prefixo de namespace, UTF-8, GZip + Base64 | Garantido pelo gerador |
| IBS/CBS | "Para optantes dos Simples Nacional, os grupos IBSCBS só serão obrigatórios a partir de 2027" (Anexo I, leiaute) | Omite os grupos: para o Simples não optante pelo regime regular, o destaque só é obrigatório a partir de 01/03/2027 (Ato Conjunto nº 27/2026). **De março de 2027 em diante as competências ficam bloqueadas** até a atualização das regras (o Início avisa a partir de 60 dias antes) |

### 1.4.1 Regras para ME/EPP do Simples Nacional (`opSimpNac = 3`)

Pacote `server/src/fiscal/regras/me-epp-2026.js`, conferido regra a regra na aba `RN DPS_NFS-e` do Anexo I:

| Regra | Exigência | O que o Nota Sem Stress faz |
|---|---|---|
| E0166 / E0162 | `regApTribSN` obrigatório para ME/EPP: 1 = federais e ISS pelo Simples; 2 = federais pelo Simples e ISS fora; 3 = tudo fora do Simples | O perfil pergunta, em linguagem comum, como a empresa paga os tributos |
| E0175 | Com `regApTribSN = 1`, `regEspTrib = 0` | Valor fixo |
| E0712 | ME/EPP **não** pode usar `indTotTrib` | Envia `totTrib/pTotTribSN` (percentual aproximado do Simples, informado no perfil e ajustável por nota) |
| E0621 / E0628 | `regApTribSN = 1` **com** ISS retido ⇒ alíquota obrigatória, **mínimo 1,8%** | A alíquota aparece só quando o cliente retém; o padrão vem do perfil |
| E0625 / E0631 | `regApTribSN = 1` **sem** retenção ⇒ alíquota proibida | Não envia a alíquota |
| E0635 | `regApTribSN = 2/3` e município de incidência **conveniado** ⇒ alíquota proibida (a Sefin usa a parametrização municipal) | Consulta o convênio; se ativo, não envia a alíquota |
| E0640 | `regApTribSN = 2/3` e município de incidência **não** conveniado ⇒ alíquota obrigatória | Pede a alíquota do município |
| E0595 | Alíquota nunca acima de 5% | Bloqueia |
| E0204 | Retenção exige tomador identificado | Bloqueia |
| E0667 | Retenção por tomador **pessoa física** só se o município autorizar | Nesta versão, retenção só com cliente CNPJ |
| E0037 / E0038 / E0039 | Fora do MEI, o município emissor precisa ser conveniado, ativo e usar os emissores nacionais | Consulta o convênio (API de Parâmetros Municipais) e, se não houver, explica que a nota deve ser emitida no sistema da prefeitura |
| E0116 / E0120 / E0119 | Inscrição municipal: obrigatória se houver cadastro complementar (CNC) no município; proibida se não houver | O perfil explica quando preencher; as mensagens de rejeição orientam |

Município de incidência (para E0635/E0640 e E0617/E0619): calculado pela regra do Anexo I (MUN.INCID_INFO.SERV.): estabelecimento do prestador, local da prestação ou endereço do tomador, conforme o serviço.

### 1.4.2 Regras para Lucro Presumido e Lucro Real (não optante, `opSimpNac = 1`)

No leiaute da NFS-e, Presumido e Real são o mesmo regime ("Não Optante"); as diferenças estão nos valores de PIS/COFINS. Pacote `server/src/fiscal/regras/nao-optante-2026.js`:

| Regra | Exigência | O que o Nota Sem Stress faz |
|---|---|---|
| E0617 / E0619 | Alíquota do ISS proibida com convênio do município de incidência ativo; obrigatória sem convênio | Consulta o convênio; usa a alíquota da nota ou a do perfil |
| E0162 | Sem `regApTribSN` | Não envia |
| E0713 | Sem `indTotTrib` e `pTotTribSN` | Envia `pTotTrib` (federal/estadual/municipal, Lei 12.741/2012) do perfil |
| E0678, E0684, E0690, E0694, E0696, E0682 | PIS/COFINS da apuração própria: CST, base, alíquotas e valores = base × alíquota (tolerância de R$ 0,01, arredondamento bancário — NT 007); CST 00/08/09 sem base | Monta o grupo `piscofins` com CST e alíquotas do perfil (01, 06, 08 ou 09) |
| NT 007 + E0698, E0720, E0724 | **Retenções de PIS, COFINS e CSLL somadas em `vRetCSLL`**, com `tpRetPisCofins` (0 e 3–9; 1 e 2 serão suprimidos); `vPis`/`vCofins` nunca recebem valores retidos | Caixas "PIS/COFINS/CSLL retidos" + valor somado; calcula o código de retenção |
| E0699, E0700, E0701 | CP, IRRF e CSLL retidos > 0 e < valor do serviço | Valida; só para cliente CNPJ |
| E0595, E0204, E0667 | Alíquota ≤ 5%; retenção de ISS exige tomador identificado, CPF só com autorização municipal | Como no ME/EPP |

### 1.4.3 IBS/CBS na DPS (não optantes)

- **Obrigatoriedade:** a NT 004 (10/12/2025) suspendeu a validação de obrigatoriedade dos grupos IBS/CBS ("facultativos"). O **Ato Conjunto RFB/CGIBS nº 4/2026**, com as redações do **nº 7/2026** (11/11/2026) e do **nº 27/2026** (22/12/2026), art. 1º, III, fixa para a NFS-e: serviços da LC 116 em geral a partir de **01/10/2026** (alínea "d"); subitens 1.03, 1.05 e 1.09, subitem 16.01 e plataformas digitais a partir de **01/03/2027** (alíneas "a" a "c"); bens imateriais, condomínios e locações a partir de **01/03/2027** (alíneas "e" a "g"); demais fornecimentos a partir de **01/01/2027** (alínea "h"; no código 990101 depende da natureza da operação). Para o **Simples Nacional e o MEI não optantes pelo regime regular** (§ 1º): **01/03/2027** em todos os casos. Nota com competência anterior a 2026 sai sem o grupo (E0850). **Até 31/12/2026 a ausência não gera rejeição, mas deixa o documento em desconformidade, sujeito a sanções.** Por isso o Nota Sem Stress informa o grupo em **todas** as notas de não optante (permitido desde 01/01/2026, regra E0850).
- **Na DPS o grupo é declarativo:** `finNFSe` (0), `indFinal` (uso ou consumo pessoal, art. 57 da LC 214/2025), `cIndOp`, `indDest` (0 = destinatário é o tomador) e `gIBSCBS` (CST + `cClassTrib`). Base, alíquotas e valores são calculados pela Sefin (calculadora oficial). A NBS passa a ser obrigatória (E0322), e os 3 primeiros dígitos do `cClassTrib` devem ser o CST (E0959).
- **Tabelas oficiais:** as opções vêm do Anexo VIII (980 NBS em 203 itens da LC 116, lidas com as células mescladas expandidas) e só incluem `cIndOp` existentes no Anexo VII (o Anexo VIII cita um código, 050104, que não consta no Anexo VII e foi descartado).
- **Operações com imóveis:** com `cIndOp` 020101, 020201 ou 020301, o grupo `IBSCBS/imovel` (inscrição imobiliária opcional + `cCIB` ou `end`) é obrigatório (E0932), **exceto** nos subitens de construção civil 07.02.01, 07.02.02, 07.04.01, 07.05.01, 07.05.02, 07.06.01, 07.06.02, 07.07.01, 07.08.01, 07.17.01 e 07.19.01, em que o imóvel vai em `serv/obra` e o grupo é proibido (E0931); fora das operações com imóveis o grupo também é proibido (E0928). O CIB tem 8 caracteres (E0933). O app usa o mesmo bloco da tela ("Dados da obra" / "Dados do imóvel", campo `obra` do rascunho) e monta o grupo certo. Na construção civil a classificação é escolhida entre as oficiais (ex.: 200046, "Operações com bens imóveis"). A NT 009 (produção restrita desde 20/10/2026) reestrutura o grupo (`cMun`, `gUnidImob/cCIB`, `gLocacao`): ao migrar a produção para o novo leiaute, o grupo deve ser revisto.
- **Não suportado nesta versão, com bloqueio e explicação:** tomador/destinatário diferente ou no exterior; grupos `gTribRegular` e `gDif` (dependem de indicadores da tabela de cClassTrib que não estão nos anexos da NFS-e — se a classificação escolhida exigir, a Sefin rejeita com E0965/E0972 e o app explica).

### 1.4.4 Transição do leiaute da DPS (NT 009)

- **O que muda:** a NT 009 (v1.01, aprovada pelo Ato Técnico Conjunto RFB/CGIBS nº 7/2026) reestrutura o XML **mantendo `versao="1.01"`**. O "release 1" está na produção restrita desde **20/10/2026** (XSD `esquemas_prod_restrita_20261020`); o comunicado do CGNFS-e de 29/10/2026 diz que os "releases 1 a 3 deverão estar em produção em 01/12/2026" e que o cronograma formal será publicado. Até lá a produção segue a NT 004 (com o domínio do `tpRetPisCofins` da NT 007).
- **Diferenças que afetam o app** (comparação dos XSD oficiais):
  - `finNFSe` sai do grupo `IBSCBS` e passa a ser **obrigatório na raiz do `infDPS`** (depois de `tpEmit`), em **todas** as notas (MEI, ME/EPP e Presumido/Real). Uma DPS no leiaute atual é recusada pelo XSD novo.
  - Em `cServ`, `xDescServ` vai para o fim, depois de `cNBS`.
  - `CST` e `cClassTrib` sobem para `IBSCBS/valores/trib` (item 2.16); `gIBSCBS` e `cIndOp` só existem quando a classificação tem tributação de IBS/CBS (`ind_gIBSCBS = 1`, regras E0859/E0860/E0960/E0961). O app trata CST 400, 410 e 820 como sem tributação.
  - O grupo `imovel` passa a ter `cMun` + `gUnidImob` (inscrição imobiliária, CIB ou endereço; `xBairro` opcional), obrigatório nos `cIndOp` 020101/020201/020301 (E0938).
  - `vDedRed` e `gReeRepRes` viram `vAjusteBC` (o app não usa esses grupos).
- **No Nota Sem Stress:** `server/src/fiscal/xsd/` (NT 004) e `server/src/fiscal/xsd-nt009/` (NT 009 release 1). A DPS é montada e validada no leiaute **preferido do ambiente** (`ambientes.json › leiauteNt009Desde`: produção restrita 20/10/2026; produção segue na NT 004) ou no último que a Receita aceitou. Se a Receita recusar por **falha de esquema (E1235)**, a **mesma DPS** (mesmo número, Id e `dhEmi`) é montada no outro leiaute, conferida no XSD dele e reenviada uma vez — recusa de esquema não registra a DPS, então não há duplicidade. `NOTAVEZ_LEIAUTE_DPS=nt004|nt009` fixa o primeiro a tentar. DANFSe, importação e roteiro leem os dois leiautes.
- **Produção desde 08/12/2026** (gov.br/nfse, "Releases 1, 2 e 3 em produção"): a NT 009 entrou em **endereços novos** (`https://sefin.nfse.gov.br/v2` e `https://adn.nfse.gov.br/v2`), que aceitam só a versão **1.02**. Os endereços que o app usa "permanecerão disponíveis durante o período de transição suportando a versão 1.01 do layout (NT004 + NT007)"; a data de desativação sairá em nota técnica. O release 4 (Simples Nacional) está "em desenvolvimento", sem data oficial (cronograma de 18/12/2026).
- **Chave de acesso com letras (NT 009 v1.02, item 2.17):** continua com 50 posições, mas depois do ano e mês vêm a série da DPS (5), um código de **4 posições que pode ter letras** e o dígito verificador. Padrão oficial do XSD 1.02 (`esquemas-xsd-v1.02-20261208.zip`, `TSChaveNFSe`): `[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]`; as chaves anteriores também cabem nele. Essas notas chegam pela distribuição que o app já lê, mesmo ele enviando no 1.01. No app: `chaveNfseValida` (`util/documentos.js`) segue o padrão 1.02; `fiscal/xsd-v102/` serve só para **ler** XML trazido de fora; o PDF lê os campos que mudaram de lugar (`vAjusteBC`, `vCalcAjusteBCISSQN`, `vCalcAjusteBCIBSCBS`, `dest`).
- **O que falta para o 1.02:** emitir, cancelar e substituir nos endereços novos. O pedido no 1.01 não aceita chave com letras, então o app não tenta: avisa para cancelar ou substituir no Emissor Nacional e reconhece o resultado na busca seguinte.
- **Pendente:** os "releases 2 e 3" (por exemplo, `indDest`/`dest` na raiz do `infDPS`, item 2.11, e os campos do Simples de 2027) ainda não têm XSD publicado; quando tiverem, entram como mais um leiaute.

**Regras municipais:** várias regras (E0016, E0037–E0039, E0119, E0312, E0314) valem "**exceto quando o emitente da DPS for MEI**". Por isso o MEI pode emitir pelo sistema nacional mesmo em municípios sem convênio ou sem parametrização. Para os demais prestadores essas regras valem integralmente: convênio, CNC/inscrição municipal, alíquotas, benefícios e retenções via `parametros_municipais`. Por isso, fora do MEI, o Nota Sem Stress consulta o convênio municipal antes de emitir e só libera a emissão em município conveniado.

## 1.5 DANFSe e documentos

- **API do DANFSe desativada:** "Desativação da API do DANFSe do ADN (versão 1.0)" em **03/08/2026** (*Atualizações e Implantações*). A NT 008 determina que o DANFSe seja gerado pelo software emissor, seguindo o modelo que ela especifica.
- O QR Code do DANFSe aponta para `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=<chave>` (NT 008, item 2.4.3). O DANFSe de produção restrita deve trazer "NFS-e SEM VALIDADE JURÍDICA".
- **No Nota Sem Stress:** depois da confirmação oficial, o app mostra a **chave de acesso**, oferece o **XML oficial da NFS-e** (como devolvido pela Sefin) e gera o **DANFSe em PDF conforme a NT 008** (`server/src/fiscal/danfse/`, rota `GET /api/notas/{id}/danfse`). O PDF sai **só do XML oficial**, em página única, com a logomarca da NFS-e, o QR Code da Consulta Pública, as descrições dos códigos e as supressões permitidas no item 2.3. Em homologação (`tpAmb = 2`) traz "NFS-e SEM VALIDADE JURÍDICA"; no modo demonstração, a marca d'água "SIMULAÇÃO".
- **Diferenças conhecidas em relação à NT 008:** (1) a NT pede Arial nos rótulos e Microsoft Sans Serif nos conteúdos; como essas fontes não podem ser embutidas livremente, o PDF usa Helvetica, de métrica equivalente à Arial; (2) o canhoto é opcional e não é impresso; (3) quando o prestador é o próprio emitente, nome e endereço vêm de `infNFSe/emit`, porque a DPS não repete esses dados; (4) sem `vTotTrib` ou `pTotTrib`, a linha de totais aproximados mostra o `pTotTribSN` (ME/EPP) ou traços (MEI), porque a NT não trata esse caso. Os dois últimos pontos devem ser conferidos contra um DANFSe oficial na homologação.

## 1.6 Perfis que podem emitir diretamente pelo Nota Sem Stress

| Perfil | Emite direto? | Por quê | O que o app faz |
|---|---|---|---|
| **MEI com e-CNPJ A1 (ICP-Brasil) do próprio CNPJ, dentro da validade** | **Sim** | Atende E1200–E1209 e E0714–E0718 | Emite em produção (padrão do servidor); com `NOTAVEZ_PRODUCAO_LIBERADA=0`, só no ambiente de testes |
| MEI só com login gov.br | Não pela API | A API não aceita gov.br nem usuário/senha; exige certificado ICP-Brasil | **Emissão assistida:** roteiro com os valores da DPS na ordem das telas do Emissor Nacional (botões de copiar), a pessoa emite no site oficial e importa o XML assinado para o histórico (`GET /api/notas/{id}/assistida`, `POST /api/notas/importar`) |
| MEI com certificado A3 (cartão ou token) | Não (MVP) | O servidor não tem acesso ao token físico | Rascunhos. Futuro: certificado em nuvem (PSC) com assinatura remota |
| MEI só com o e-CPF do titular | Não suportado | A E0718 exige o certificado do emitente; não há garantia de aceite de e-CPF para emitente CNPJ | Recusa o envio do certificado e explica o motivo |
| Contador ou procurador emitindo por um cliente | Sim, desde 01/11/2026 (a confirmar na produção restrita) | Procuração eletrônica NFS-e (Portal de Serviços da Receita) ou vínculo na base CNPJ, validados pelo certificado da conexão e pela assinatura | Certificado do escritório na conta (`/api/procurador/certificado`) e opção "por procuração" em cada empresa (`PUT /api/perfil/procuracao`); emissão, consultas e notas tomadas usam esse certificado |
| **ME/EPP do Simples com e-CNPJ A1**, em município **conveniado** ao Sistema Nacional | **Sim** | Regras 1.4.1; convênio consultado na API de Parâmetros Municipais | Emite; retenção de ISS só com cliente CNPJ |
| ME/EPP em município **não** conveniado | Não | E0037–E0039: fora do MEI, o sistema nacional só atende municípios conveniados | Rascunhos + orientação para o sistema da prefeitura |
| **Lucro Presumido / Lucro Real** (não optante) com e-CNPJ A1, em município conveniado | **Sim** | Regras 1.4.2 e 1.4.3 | Emite com PIS/COFINS, retenções federais e grupo IBS/CBS |
| Não optante com serviço que exige dados de evento | Não | Grupo ainda não suportado | Rascunho + orientação para o Emissor Nacional |

## 1.7 Impedimentos encontrados (na data de hoje)

1. **Não havia certificado real disponível nesta sessão.** Por isso os testes no ambiente oficial **não foram executados**. O script está pronto (`npm run homologacao`, ver `docs/05`).
2. **A rede desta sessão** passa por um proxy que termina a conexão TLS: as chamadas a `sefin.producaorestrita.nfse.gov.br` voltaram **HTTP 503**, o que torna o TLS mútuo impossível daqui. É preciso rodar a partir de um servidor com saída direta para a internet.
3. **O Swagger da Sefin exige certificado.** Por isso a URL-base exata (`/SefinNacional` ou `/API/SefinNacional`) e os nomes dos campos JSON (`dpsXmlGZipB64`, `chaveAcesso`, `nfseXmlGZipB64`, `erros[{codigo, descricao, complemento}]`) foram **conferidos em bibliotecas de código aberto** que implementam a API, e não no Swagger. Tudo é ajustável em `server/src/fiscal/sefin/ambientes.json` e no cliente, sem mexer no restante do código.
4. **URL da Consulta Pública na produção restrita:** não confirmada (a conexão foi reiniciada). A URL de produção foi confirmada (HTTP 200).
5. **Produção restrita para contribuintes:** ver a ambiguidade do item 1.3 (4).
6. **API de Parâmetros Municipais:** o host (`adn…/parametrizacao`) está na página oficial de APIs, mas as rotas (`/{municipio}/convenio`, `/{municipio}/{servico}/{competencia}/aliquota`) e o formato das respostas vieram de bibliotecas de código aberto: o Swagger exige certificado. Estão configuráveis em `ambientes.json`. Se a consulta falhar, o Nota Sem Stress **não supõe nada**: para ISS fora do Simples, pede para tentar de novo; nos demais casos, a Sefin valida o convênio no envio.
7. **2027 (atualizado em 22/12/2026):** o STF homologou em 21/12/2026 (ADIs 8.053 e 8.071, min. Dias Toffoli, decisão monocrática com efeito imediato, ainda a ser julgada pelo plenário) o acordo que leva a **CBS, as novas alíquotas do IBS e o Imposto Seletivo para 01/03/2027**; PIS, COFINS, ICMS e ISS seguem até 28/02/2027 como em 31/12/2026. Fontes lidas: Migalhas, Lefosse, Fenacon e Spedy (a decisão no portal do STF não abriu). Por isso as regras de 2026 valem no app até **28/02/2027** (`server/src/fiscal/regras/vigencia.js`); competências de março em diante ficam bloqueadas até um novo pacote. **Se o plenário derrubar a decisão, `FIM_REGRAS_2026` volta para 2026-12-31.** O [comunicado conjunto RFB/CGIBS de 24/12/2026](https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/dezembro/comunicado-conjunto-receita-federal-do-brasil-2013-rfb-e-comite-gestor-do-ibs-2013-cgibs) confirma as datas e manda destacar, **desde 01/01/2027**, as alíquotas reais (CBS 10,4% e IBS 0,1%), como teste e sem recolhimento até 28/02/2027. Na NFS-e quem calcula é a Receita; na NFC-e, no CT-e e na NFCom, o app usa essas alíquotas no regime normal. No Simples e no MEI, o destaque de IBS/CBS também só passou a ser exigido em **01/03/2027** (Ato Conjunto nº 27/2026, item 1.4.3): a nota de janeiro e fevereiro sai sem o grupo, sem aviso. Liberação decidida pelo escritório em 22/12/2026. O DANFSe segue a NT 008 (linha de PIS/COFINS próprio só para competências até o fim de 2026; conferido em 25/12/2026 na [versão 1.03.01, de 15/12/2026](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20261215-v-1-03-01.pdf/@@display-file/file), anterior ao adiamento da CBS). Com PIS/COFINS devidos até 28/02/2027, o PDF de janeiro e fevereiro não mostra o débito próprio, que está no XML: rever quando sair NT nova.
7a. **E0680 × E0677:** o Anexo VI (NT 007) diz que a base do PIS/COFINS deve ser "menor que" o valor do serviço (E0680), enquanto a E0677 diz "menor **ou igual**". O Nota Sem Stress usa base = valor do serviço (caso usual); confirmar na homologação.
7b. **Simples Nacional:** a obrigatoriedade do Emissor Nacional para optantes foi adiada para **01/11/2026** (Resolução CGSN nº 191/2026).
8. **NT 009 (leiaute 1.04):** publicada, mas ainda sem vigência segundo a página oficial; acompanhar.
9. Informações encontradas **fora das fontes oficiais e não verificadas** (por exemplo, prazos de obrigatoriedade do Emissor Nacional para o Simples e tolerância do IBS/CBS até 31/12/2026 para não optantes) **não** foram usadas em nenhuma decisão do produto.
