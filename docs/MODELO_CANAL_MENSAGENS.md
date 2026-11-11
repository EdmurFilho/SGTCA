# Modelo contextual do canal de mensagens

> **Estado do sistema em 02/11/2026:** J01 foi entregue localmente; J01B está bloqueada por decisão histórica, com reinscrição acionada apenas pela equipe autorizada; J02 está ativa; J03–J06 estão pendentes; J07 será feita somente após o sistema completo. Os resultados específicos abaixo não alteram esse quadro nem constituem aceite geral. Veja o [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data: 04/10/2026, retomada em 05/10. Situação: código do canal integrado e testes da aplicação aprovados antes da adaptação F03; migração 037 ainda não homologada. Escopo M01/P1/P6 aprovado: modelo de tela calculado no backend e envio com autorização contextual. Não amplia leitores nem implementa solicitações ou regras de transferência de orientação.

## Comportamento esperado

A tela atual consulta o perfil e escolhe endpoints de aluno/professor no navegador. Histórico e recibos usam a guarda contextual da 034, enquanto o envio permanece na RPC legada. O modelo deve vir de uma consulta autorizada e mínima: projeto, ações, retorno local e limites. Cada operação continua validando acesso; o modelo não é credencial.

API unificada: modelo em `/api/message-channel/model?project=...`, histórico/envio em `/api/message-channel/:projectId/messages` e confirmação em `/api/message-channel/:projectId/read`. Não aceitar identidade, função, remetente ou URL de destino do cliente. A interface valida o projeto e destinos locais permitidos, preservando paginação, lote exato de recibos, texto em falhas e chave idempotente.

Sem contexto explícito, somente o projeto próprio único elegível pode ser resolvido no servidor. Orientador precisa selecionar o projeto; ausência ou ambiguidade não escolhe registro arbitrário. Vínculos, funções primárias e os cinco estados já admitidos permanecem nesta fase; coordenação/admin/avaliador não recebem leitura por função genérica.

## Integridade e compatibilidade

Nova migração 037, sem reescrever as 001–036. Envio contextual deriva o ator validado, preserva ordem/idempotência/versão/notificação na transação e respeita ordem de locks ator → chave de requisição → projeto → revalidação. Rotas antigas devem usar a mesma operação de envio contextual, sem alternativa permissiva quando falta o gateway.

Privilégios legados de `service_role` e a RPC anterior permanecem resíduos a inventariar, sem afirmar conclusão de F02. Não ampliar grants de tabelas ou execução pública para viabilizar o novo caminho.

## Critérios de verificação

Em 04/10, o primeiro ensaio focado falhou antes de criar banco: o Windows Application Control bloqueou `.local-postgres/runtime/pgsql/bin/psql.exe`. Resultado 0/0, nenhuma migração nova aplicada por esse ensaio. O PostgreSQL foi iniciado, mas isso não comprova a 037. Nenhuma política de segurança do Windows foi alterada.

A revisão independente encontrou autorização expirada durante espera por uma versão: a 037 recebeu revalidação após o primitivo de envio, com rollback total em caso de recusa. O teste preparado cobre envio novo e replay, com barreira de lock e vigência observável. Código corrigido e sintaxe verificada não equivalem à execução PostgreSQL; a homologação permanece pendente.

PostgreSQL real sintético: terceiros, perfis ausentes/inativos, permissão bloqueada/revogada/expirada, orientador substituído, contexto ausente/ambíguo, versão alheia, replay alterado, grants, rollback e concorrência. API: DTO mínimo, campos extras, gateway ausente, identidade autenticada, compatibilidade das rotas antigas e erros sanitizados. Interface: modelo adulterado/tardio, destino externo, troca de conta, renovação legítima, paginação/ACK/rascunho preservados.

Auth/Storage e inspeção visual permanecem separados da execução sintética. Revisão normal independente não substitui a auditoria final completa com notas após concluir o sistema.

## Evidência da aplicação

Em 04/10, `pnpm check` passou 382/382 após a integração do canal e quatro casos do resolver contextual. Revisão independente do canal passou 30/30 focados. HTTP contra a demonstração em memória na porta 4317 confirmou modelo, envio, replay pela rota antiga sem duplicação, acesso da orientadora e recibo exato. Isso não comprova execução da 037 ou segurança PostgreSQL real. Em 05/10, a retomada encontrou testes ainda em correção na adaptação F03; a rodada anterior não comprova a árvore atual antes de nova execução.

O navegador integrado não iniciou por erro de ACL (`apply deny-read ACLs`); aparência e comportamento no navegador real permanecem pendentes. Privilégios residuais da RPC legada e `service_role` não foram removidos. Avisos históricos com trechos antigos não foram reprocessados; somente novos avisos passarão a ser genéricos após aplicar a 037.
