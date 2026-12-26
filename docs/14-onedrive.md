# 14 · Salvar as notas no OneDrive

Conta › **Salvar no OneDrive**. De hora em hora, o app copia para o OneDrive da conta o **XML e o PDF** de cada nota
nova de **todas as empresas** da conta:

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
  com espera cada vez maior, até uma vez por dia, sempre depois das notas que nunca falharam, e a tela mostra quantos
  arquivos esperam. Cada rodada começa pela empresa depois da última atendida.
- **Ritmo:** a rodada usa até 4 minutos por hora (horário próprio, aos 37 minutos de cada hora; até 45% desse tempo vai para
  uma leitura das NF-e recebidas, antes da cópia) e o botão **Enviar agora** copia por até 1 minuto. Na primeira vez, com muitas notas, a cópia termina em algumas rodadas.
- **Aviso no Início:** aparece quando a conta ainda não conectou o OneDrive (dá para dispensar ali mesmo, na tela do OneDrive), quando a
  conexão expirou ou quando nada roda há mais de um dia. Cópia pausada pela pessoa não gera aviso.
- **Só grava:** o app não lê, não lista e não apaga nada do OneDrive.

## Conexão

- Usa o **mesmo app registrado na Microsoft** do "Entrar com a Microsoft" do e-mail (docs/12), com o **mesmo endereço de
  retorno**, pedindo a permissão `Files.ReadWrite`. Funciona com conta pessoal e com Microsoft 365 (OneDrive for
  Business); no Microsoft 365, o administrador pode precisar aprovar a permissão.
- Fica guardado só o **refresh token**, cifrado. A conexão e o registro do que já foi copiado **não** entram no backup:
  depois de restaurar, basta conectar de novo (os arquivos são reenviados substituindo os mesmos).
- Conectar outra conta Microsoft (ou conectar de novo depois de desconectar) copia todas as notas para o OneDrive conectado.
- Conexão expirada ou desfeita: a cópia para e a tela mostra "Conecte de novo". OneDrive sem espaço também aparece ali.
- Pausar: desmarque "Copiar de hora em hora". Desconectar não apaga o que já está no OneDrive.
