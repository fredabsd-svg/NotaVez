# 14 · Salvar as notas no OneDrive

Conta › **Salvar no OneDrive**. Conectou, o app copia sozinho para o OneDrive da conta o **XML e o PDF** de **todas as notas de
todas as empresas**, desde a primeira, até o fim. Depois mantém em dia: nota nova, cancelada ou corrigida vai na hora. Ninguém
precisa tocar em botão nem deixar o app aberto.

```
Nota Sem Stress/                              (pasta principal; o nome pode ser trocado)
  EMPRESA EXEMPLO LTDA - 11222333000181/      (uma pasta por empresa: razão social e CNPJ)
    NF-e Entrada/2026-12/                     NF-e recebidas: XML e DANFE (o DANFE só da NF-e completa)
    NF-e Saída/2026-12/                       NF-e emitidas pelo app (inclusive as de entrada própria, na devolução de venda)
    NFS-e Prestadas/2026-12/                  NFS-e emitidas: XML e DANFSe
    NFS-e Tomadas/2026-12/                    NFS-e recebidas: XML e DANFSe
    NFC-e Emitidas/2026-12/                   vendas ao consumidor: XML e DANFE
    CT-e Emitidos/2026-12/                    fretes: XML e DACTE
    NFCom Emitidas/2026-12/                   internet e telefonia: XML e DANFE-COM
```

## Regras

- **Só produção:** notas do ambiente de testes não têm validade e não vão para a pasta.
- **Mês:** competência (NFS-e) ou data de emissão (todas as outras), no formato `AAAA-MM` (as pastas ficam em ordem). Na NF-e vale a
  data local escrita no XML: a nota das 22h30 do dia 30 é desse mês.
- **Só as entradas da empresa:** NF-e em que ela é a transportadora ou está autorizada a baixar o XML (autXML) não vai para
  "NF-e Entrada".
- **Sem duplicar:** cada arquivo é gravado com "substituir". O app guarda o que já copiou; rodar de novo não reenvia.
- **Mudou, vai de novo:** NFS-e cancelada depois da cópia volta com a marca CANCELADA no PDF; NF-e de entrada que só
  tinha o resumo é copiada de novo quando chega a completa (com o DANFE); NFS-e importada que depois foi conferida com a
  Receita também. NF-e, NFC-e, CT-e e NFCom canceladas voltam com a marca no PDF e o XML do evento ao lado; a carta de correção da NF-e também. NF-e de entrada cancelada pelo emitente é copiada de novo, junto com um arquivo com
  `CANCELADA` no nome (o XML do evento; sem ele, um aviso em texto). O arquivo antigo fica, porque o app não apaga.
- **Um arquivo não trava os outros:** o XML vai primeiro. O que falhar (ex.: DANFE com a ACBr fora do ar, nas empresas que buscam por ela) é tentado de novo
  com espera cada vez maior, até uma vez por dia, sempre depois das notas que nunca falharam. A tela diz **qual nota falhou, de que
  empresa e por quê**; o botão **Tentar novamente** só aparece quando há falha.
- **Andamento na tela:** "X de Y arquivos copiados, faltam Z", no total e por empresa, e o estado (copiando, em dia, com falha,
  parada, na fila ou pausada). A tela se atualiza sozinha: a cada 10 segundos enquanto copia, a cada minuto fora disso.
- **Aviso no Início:** aparece quando a conta ainda não conectou o OneDrive (dá para dispensar ali mesmo, na tela do OneDrive), quando a
  conexão expirou ou quando há nota esperando e nada é copiado há mais de um dia. Cópia pausada pela pessoa não gera aviso.
- **Só grava:** o app não lê, não lista e não apaga nada do OneDrive.

## Como a cópia anda sozinha

```
conectar ou reativar ─┐
nota emitida/cancelada├─► fila (só o id da conta) ─► copia por até 4 min ─► sobrou nota e andou? ─► fila de novo
nota nova da Receita ─┤                                                  └► não andou? para
a cada 30 min, se há  ┘
pendência (rede de segurança)
```

- **Na Vercel**, a fila é o [Vercel Queues](https://vercel.com/docs/queues) (beta). Quem recebe é a função privada
  `api/onedrive-fila.mjs`: uma mensagem por vez (`maxConcurrency` 1), até 8 entregas. **Num servidor contínuo** (`npm start`), o
  mesmo laço roda no próprio processo, sem a fila.
- **Nunca em laço infinito:** só pede outra rodada se algum arquivo deixou de faltar. Sem progresso, para, e a rede de segurança
  tenta depois.
- **Uma cópia por conta de cada vez** (trava `exportando_ate`) e no máximo uma mensagem esperando por conta (`na_fila_ate`).
  Mensagem repetida não duplica arquivo nem perde registro. Se a função cair no meio, a entrega seguinte continua de onde parou.
- **Ritmo:** lote atrás de lote (200 notas de cada tipo), até 4 notas ao mesmo tempo. Quando a Microsoft pede calma (429 ou 503), todas
  esperam o `Retry-After` e passa a ir metade por vez; espera longa vira atraso da mensagem seguinte.
- **Erro da conta inteira** (coluna `esperar_ate`): sem espaço ou sem permissão espera 1 hora; conexão desfeita, 6 horas ou até conectar de
  novo; os demais, 15 minutos. A tela mostra o motivo e quando tenta de novo. Um arquivo só recusado não conta como erro da conta.
- **`/api/saude`** anota `onedrive` quando uma cópia termina, ou quando está tudo em dia. Data velha = cópia parada.
- **A leitura das NF-e recebidas** não faz mais parte da cópia: ela é da rotina `sincronizar`, de hora em hora, com pelo menos 40%
  do tempo dela.
- **No log**, cada rodada escreve só contagens, a duração e a CPU gasta: `[onedrive] {"arquivos":…,"restantes":…,"cpuSegundos":…}`.

### Nota tomada com a chave fora do padrão

O PDF da NFS-e precisa da chave de 50 posições. Alguns XML de tomadas chegam com o identificador fora do padrão. O app usa então a
**chave oficial que a Receita manda junto do documento**. Nas notas guardadas antes disso, a busca seguinte na Receita relê aquele
documento, pelo número dele (NSU), e troca a chave. Se nem a Receita informar uma chave válida, **nada é inventado**: o XML é
copiado, e a tela diz qual nota ficou sem PDF. Quando a chave é trocada, o PDF sai com a chave certa no nome; o XML que já estava no
OneDrive fica com o nome antigo, porque o app não apaga nem renomeia nada lá.

Desde 08/12/2026 a chave pode ter **letras no fim** (leiaute 1.02 da Receita). Ela é válida: as notas que uma versão anterior recusou por
isso são aceitas na busca seguinte, e o PDF volta sozinho para a cópia. A mesma busca relê a fila da empresa uma vez, para trazer as
notas emitidas fora do app com essa chave, que antes eram puladas.

### Consumo no plano Hobby

| Limite do plano, por mês | Uso esperado |
| --- | --- |
| 5.000 execuções de agenda | cerca de 2.260 (a cada 30 min, mais a busca de hora em hora e uma diária) |
| 4 h de CPU ativa | cerca de 24 ms por arquivo copiado (medido em produção: 799 arquivos em 19,5 s): 10 mil arquivos gastam 4 minutos. As agendas somam cerca de 1 a 1,5 h |
| 1 milhão de operações da fila | poucas milhares |

O **banco** também conta: no plano gratuito do Neon são 100 CU-horas por mês (cerca de 400 horas ligado), e ele só desliga depois de 5
minutos parado. Por isso a rede de segurança confere a cada **30 minutos**, nos minutos 7 e 37: a do minuto 7 aproveita o banco já
acordado pela busca de hora em hora. As agendas, sozinhas, gastam pela estimativa de 45 a 60 dessas 100 CU-horas; o uso do app
soma por cima. Se o painel do Neon mostrar o limite perto, troque o agendamento `onedrive` no `vercel.json` para `7 * * * *`: os
disparos na hora continuam, só a retomada depois de uma falha demora mais.

## Conexão

- Usa o **mesmo app registrado na Microsoft** do "Entrar com a Microsoft" do e-mail (docs/12), com o **mesmo endereço de
  retorno**, pedindo a permissão `Files.ReadWrite`. Funciona com conta pessoal e com Microsoft 365 (OneDrive for
  Business); no Microsoft 365, o administrador pode precisar aprovar a permissão.
- Fica guardado só o **refresh token**, cifrado. A conexão e o registro do que já foi copiado **não** entram no backup:
  depois de restaurar, basta conectar de novo (os arquivos são reenviados substituindo os mesmos).
- Conectar outra conta Microsoft (ou conectar de novo depois de desconectar) copia todas as notas para o OneDrive conectado.
- Conexão expirada ou desfeita: a cópia para e a tela mostra "Conecte de novo". OneDrive sem espaço também aparece ali.
- Pausar: desmarque "Copiar sozinho". Desconectar não apaga o que já está no OneDrive.
