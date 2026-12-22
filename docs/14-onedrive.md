# 14 · Salvar as notas no OneDrive

Conta › **Salvar no OneDrive**. De hora em hora, o app copia para o OneDrive da conta o **XML e o PDF** de cada nota
nova de **todas as empresas** da conta:

```
Nota Sem Stress/                              (pasta principal; o nome pode ser trocado)
  EMPRESA EXEMPLO LTDA - 11222333000181/      (uma pasta por empresa: razão social e CNPJ)
    NF-e Entrada/2026-12/                     NF-e recebidas: XML e DANFE (o DANFE só da NF-e completa)
    NF-e Saída/2026-12/                       quando a emissão de NF-e estiver no app
    NFS-e Prestadas/2026-12/                  NFS-e emitidas: XML e DANFSe
    NFS-e Tomadas/2026-12/                    NFS-e recebidas: XML e DANFSe
```

## Regras

- **Só produção:** notas do ambiente de testes não têm validade e não vão para a pasta.
- **Mês:** competência (NFS-e) ou data de emissão (NF-e), no formato `AAAA-MM` (as pastas ficam em ordem).
- **Sem duplicar:** cada arquivo é gravado com "substituir". O app guarda o que já copiou; rodar de novo não reenvia.
- **Mudou, vai de novo:** NFS-e cancelada depois da cópia volta com a marca CANCELADA no PDF; NF-e de entrada que só
  tinha o resumo é copiada de novo quando chega a completa (com o DANFE).
- **Ritmo:** a rodada usa até 4 minutos por hora (horário próprio, aos 37 minutos de cada hora) e o botão **Enviar agora**
  copia por até 1 minuto. Na primeira vez, com muitas notas, a cópia termina em algumas rodadas.
- **Só grava:** o app não lê, não lista e não apaga nada do OneDrive.

## Conexão

- Usa o **mesmo app registrado na Microsoft** do "Entrar com a Microsoft" do e-mail (docs/12), com o **mesmo endereço de
  retorno**, pedindo a permissão `Files.ReadWrite`. Funciona com conta pessoal e com Microsoft 365 (OneDrive for
  Business); no Microsoft 365, o administrador pode precisar aprovar a permissão.
- Fica guardado só o **refresh token**, cifrado. A conexão e o registro do que já foi copiado **não** entram no backup:
  depois de restaurar, basta conectar de novo (os arquivos são reenviados substituindo os mesmos).
- Conexão expirada ou desfeita: a cópia para e a tela mostra "Conecte de novo". OneDrive sem espaço também aparece ali.
- Pausar: desmarque "Copiar de hora em hora". Desconectar não apaga o que já está no OneDrive.
