# 15 · NFC-e, CT-e e NFCom direto na SEFAZ

O app emite três documentos **direto na SEFAZ**, sem intermediário e sem custo por nota:

| Nota | Modelo | Para quem | PDF |
| --- | --- | --- | --- |
| NFC-e | 65 | Lojas, mercados, lanchonetes: venda ao consumidor, no balcão ou com entrega | DANFE de 80 mm |
| CT-e | 57 | Transportadoras: frete rodoviário de carga | DACTE |
| NFCom | 62 | Provedores de internet e telefonia | DANFE-COM |

> **Situação:** testado contra uma SEFAZ simulada, com os esquemas XSD oficiais. **Ainda não foi testado na SEFAZ de verdade.**
> Comece em homologação, com uma empresa, e só depois troque para produção.

## Antes de começar

1. **Credenciamento.** A empresa precisa estar credenciada na SEFAZ do estado para cada tipo de nota. Homologação e produção
   costumam ser pedidos separados.
2. **Inscrição estadual** ativa. O CT-e pede também o RNTRC (ANTT). A NFCom de internet pede a autorização da Anatel (SCM).
3. **Certificado A1 do próprio CNPJ** (mesma raiz). A procuração do escritório vale só para a NFS-e.
4. **Responsável técnico**, obrigatório para NFC-e em AM, MS, PE, PR, SC e TO: `NOTAVEZ_RESPTEC_CNPJ`, `_CONTATO`, `_EMAIL` e `_FONE`.

## Como usar

1. Menu **NFC-e, CT-e, NFCom › Ligar**. Confira os dados da empresa, o regime e a série.
2. Se a empresa já emitia por outro sistema, use outra série ou informe o **próximo número**.
3. O ambiente começa em **Homologação (testes)**. As notas de teste vão para a SEFAZ, mas não valem.
4. Preencha, toque em **Revisar nota** e confira "Calculado pelo app" (CFOP e impostos) com o contador na primeira de cada tipo.
5. Marque que conferiu e emita. Só aparece "Emitida" com o protocolo da SEFAZ.
6. Quando os testes saírem certos, troque para **Produção** na configuração. Rascunhos e notas de teste recusadas passam a valer
   como rascunhos de produção; as notas de teste autorizadas ficam no histórico, marcadas como teste.

## Garantias

- O XML assinado e a chave são gravados **antes** do envio. Sem resposta clara, a nota fica **pendente** e o app consulta a chave;
  sozinho, ele nunca reenvia.
- Uma nota recusada mantém número e código: a chave não muda, e nunca saem duas notas do mesmo rascunho.
- Se um envio que parecia perdido foi autorizado, o app guarda o XML que a SEFAZ autorizou, e não o da nova tentativa.
- Número já usado em outro sistema (rejeição 539): a nota recebe o número seguinte na próxima tentativa.
- Com o OneDrive conectado, o XML e o PDF das notas de produção são copiados de hora em hora ([docs/14](14-onedrive.md)).
- Backup e restauração não desfazem nota emitida nem repetem número.
- O assistente de IA não emite nem cancela estas notas.
- `NOTAVEZ_PRODUCAO_LIBERADA=0` impede a emissão em produção também aqui.

## Prazos para cancelar no app

| Nota | Prazo mostrado |
| --- | --- |
| NFC-e | 30 minutos (alguns estados aceitam mais) |
| CT-e | 7 dias, sem MDF-e autorizado e antes de a carga circular |
| NFCom | 120 horas depois do fim do mês da autorização |

Depois do prazo, o app ainda deixa pedir, e a SEFAZ decide.

## O que esta versão não faz

- **Todas:** contingência (emitir sem internet ou com a SEFAZ parada), inutilização de números, carta de correção e notas em lote.
  Também não vão por e-mail pelo app: baixe o PDF e o XML na tela da nota.
- **NFC-e:** CSOSN 900 e CST 90, ICMS-ST retido, venda por aplicativo de terceiros (intermediador), cancelamento por substituição.
- **CT-e:** só rodoviário e normal. Sem subcontratação, redespacho, complementar, substituição e **MDF-e** (exigido antes de o
  veículo sair, em muitos casos: emita em outro sistema).
- **NFCom:** só nota normal. Sem substituição, ajuste, cofaturamento e telefonia pré-paga.

## Reforma tributária

Pelo [comunicado conjunto RFB/CGIBS de 24/12/2026](https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2026/dezembro/comunicado-conjunto-receita-federal-do-brasil-2013-rfb-e-comite-gestor-do-ibs-2013-cgibs):

- Regime normal: destaque de CBS 0,9% e IBS 0,1% em 2026; **CBS 10,4% e IBS 0,1% desde 01/01/2027**, sem cobrança até 28/02/2027.
- PIS e Cofins continuam até 28/02/2027.
- **A partir de 01/03/2027 o app para de emitir estes três documentos** até as regras novas serem incluídas
  (`server/src/fiscal/regras/vigencia.js`). É de propósito: emitir com regra vencida seria pior.

## A confirmar

| Ponto | Onde está |
| --- | --- |
| Endereços de QR Code e consulta da NFC-e por estado (fonte secundária) | `server/src/dfe/modelos/nfce/enderecos.json` |
| Valor a partir do qual o Tocantins exige CPF na NFC-e (o app usa R$ 2.000,00) | `server/src/dfe/modelos/nfce/tabelas.json` |
| Endereços e ações SOAP de CT-e e NFCom | `enderecos.json` de cada modelo |
| ICMS, CFOP, cClass, PIS/Cofins, FUST, FUNTTEL, DIFAL e base do IBS/CBS de cada empresa | Contador, na primeira nota |

## Para quem mexe no código

- `server/src/dfe/servico.js`: rascunho, numeração, emissão, consulta e cancelamento, iguais para os três.
- `server/src/dfe/modelos/<nota>/`: regras, cálculo, XML e PDF de cada nota. O contrato está em `modelos/index.js`.
- `server/src/dfe/xsd/`: esquemas oficiais. Todo XML é validado antes de sair.
- `web/js/views/sefaz.js` e `sefaz-<nota>.js`: telas.
- Testes: `dfe-base`, `dfe-nfce`, `dfe-cte` e `dfe-nfcom`, sempre contra a SEFAZ simulada.
