# Preparação contextual da inscrição e do projeto

> **Atualização editorial em 02/11/2026.** **Atualização de contexto:** a jornada J01 foi concluída localmente; J01B continua bloqueada pela definição de histórico e intervenção, com reinscrição acionada somente pela equipe autorizada. Evidências desta fundação não significam que J02–J07 estejam concluídas. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data: 05/10/2026. Situação: adaptação da aplicação concluída localmente; criação automática do projeto e nova unicidade acadêmica ainda pendentes. Usa a RPC033 existente, sem migração nova nesta fase.

## Comportamento entregue

O getter do aluno resolve o projeto pelo gateway em contexto explícito ou `NULL`, sem consulta privilegiada por aluno escolhendo um registro. A RPC existente só resolve um projeto elegível único; ausência e ambiguidade continuam distintas. O adapter valida um único retorno, UUID, proprietário, orientador e estado conhecido.

Dashboard mostra ofertas somente diante de ausência implícita 404; negação 403, ambiguidade 409 ou indisponibilidade 503 não são convertidas em aluno sem projeto. Consulta dos metadados usa o ID resolvido e proprietário. Tema ausente é apresentado como “Tema pendente”, sem armazenar texto fictício.

Alteração de tema sem ID resolve o contexto único e usa a mutação contextual para o mesmo ID; essa RPC revalida proprietário, permissão e estado e registra o evento. Identidade e request ID vêm da API. Consumidores de versões e entregas também passam pela resolução contextual; ausência do gateway não ativa caminho privilegiado alternativo.

## Evidência e limites

`pnpm check`: 386/386 aprovados em 05/10. Validação normal independente `/root/sql_driver_plan`: 64/64 em contexto, serviço, contas ativas e interface simulada. Casos incluem ausência/ambiguidade, acesso bloqueado, proprietário/estado alterados, respostas malformadas e tema sem contexto. Fixtures não comprovam segurança real do banco; a RPC033 tinha homologação PostgreSQL anterior, e esta integração ainda precisa de ensaio real específico.

A resolução termina uma transação antes das leituras legadas via `service_role`; permanece a possibilidade de revogação entre operações. Esta preparação não conclui F02. Inspeção visual e serviços Auth/Storage reais permanecem pendentes.

Não foi removida a unicidade global legada, criada inscrição com workspace ou definida leitura histórica após intervenção. A regra decidida de um projeto por aluno/ciclo/etapa exige migração integrada, reconciliação, FKs e adaptação das intervenções. A reinscrição continua sendo do aluno, por ferramenta exclusiva dos responsáveis autorizados, ainda pendente de implementação.


## Complemento da preparação da banca

Em 05/10, catálogo de gestão passou a aceitar tema NULL, exibindo Tema pendente como texto e preservando ID/autorização. Validação independente encontrou nomes de candidatos e justificativas no DOM após logout/troca; implementação corrigiu limpeza de formulários, opções, critérios e avisos, descartando respostas antigas. Implementador passou 16 testes de interface e 390 no pnpm check; o agente principal confirmou 389 antes desta última correção. A releitura independente da correção foi interrompida por limite de uso e permanece pendente. Não representa teste de navegador real.


Validação independente em 06/10/2026, agente board_revalidation: 26/26 casos (16 UI e 10 preparação) passaram. Confirmados tema NULL e matriz logout/troca × sucesso/HTTP503/rede sem restauração dos dados ou novos POSTs. A matriz em voo cobre consulta de candidatos; DOM/Auth simulados, sem navegador ou SQL. O agente principal repetiu pnpm check: 390/390 antes da adaptação do gate de campanhas.
