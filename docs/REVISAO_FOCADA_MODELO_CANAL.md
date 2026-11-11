# Revisão focada — modelo e envio contextual do canal

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 04/10/2026, registrada em 05/10 após interrupção por limite. Agente independente `/root/channel_review`, preferência de roteamento Astra. Somente leitura e testes sintéticos da aplicação; sem notas e sem auditoria final do sistema.

## Achado e correção

P1: a concessão poderia expirar durante espera pelo lock de uma versão, após a guarda inicial. A migração 037 recebeu revalidação após o primitivo de envio, inclusive no replay. Recusa deve reverter mensagem, contador e aviso. O teste preparado usa espera observável e snapshot dos três registros, mas ainda não foi executado no PostgreSQL: o Windows Application Control bloqueou `psql.exe` antes de criar banco. Achado tratado no código, homologação SQL pendente.

## Verificação independente

30/30 testes de `message-channel`, `messages-ui` e `message-history-route` passaram. Contrato SQL/serviço/interface alinhado ao array de três ações; identidade deriva da autenticação, destinos são locais e conhecidos, DTO mínimo, campos extras recusados, ausência do gateway negada. Conferidos respostas tardias, renovação/troca de conta, BigInt, paginação, ACK explícito e preservação de rascunho/chave. Não identificado outro defeito concreto impeditivo no escopo por leitura/testes da aplicação.

## Limites

Sem execução da 037/casos concorrentes, inspeção visual ou Auth/Storage reais. Perfil primário e estados já admitidos continuam necessários; não implementa funções acumuladas no canal, solicitações ou leitores excepcionais. Ambiguidade do modelo está defendida, mas não exercitável no esquema atual com unicidade global por aluno. F02 e redução integral de privilégios permanecem pendentes. Alterações F03 posteriores exigem sua própria verificação; esta revisão não as homologa.
