# Revisão focada do histórico e leitura do canal

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 02/10/2026. Revisão independente inicialmente somente leitura. Não é auditoria final, nota global nem autorização para produção.

## SQL examinado e evidência

A migração 034 adiciona ordem por projeto, atribuída após adquirir lock transacional, contador transacional e recibos dos IDs retornados a cada identidade. A confirmação valida lote explícito de 1–50 IDs previamente listados e confirma somente o lote. O horário de leitura legado não afeta os recibos ou a nova contagem. IDs, projetos, datas e ordem do cursor ficam protegidos contra atualização.

O revisor identificou **P1**: `service_role` ainda podia alterar `enviado_por`, fazendo uma mensagem do orientador parecer própria do aluno e desaparecer da contagem sem confirmação. A migração incremental **035**, preservando a 034 já ensaiada, torna autoria, versão associada e chave de envio imutáveis, incluindo transições para/de `NULL`.

A releitura independente considerou o P1 fechado no código. O ensaio focado do principal passou **14/14 cenários PostgreSQL**, banco sintético preservado `sgtca_test_17e85651a4499876`. Inclui baseline, backfill com preservação de UUID/data e continuidade do contador, paginação, mais de 100 mensagens empatadas, transação iniciada antes e confirmada depois, confirmação de lote exato, página perdida, rollback, revogação, ACK concorrente, replay e negativas de escrita.

O caso de volume usa 2.000 mensagens sintéticas: página de 50 com contagem exata em 126 ms nesta execução, incluindo comunicação do runner com PostgreSQL. Não mede HTTP, navegador, carga de 200 usuários ou meta de produção.

## Aplicação e integração

A suíte SQL integrada 001–035 passou **212/212 cenários**, banco sintético preservado `sgtca_test_51eee1a5190a91fb`, incluindo aplicação em banco novo e segunda execução do migrador preservando registros e validando hashes. O ensaio integrado de 2.000 mensagens retornou 50 itens com contagem exata em 127 ms, incluindo comunicação do runner.

A revisão independente identificou **P2**: após falha temporária da confirmação, o cursor já avançado impedia reenviar os IDs vistos. O implementador acrescentou fila de IDs renderizados, retentativa nas atualizações seguintes e limpeza em troca/recusa de sessão. Corrigiu também incompatibilidade de comprimento Unicode entre SQL e JavaScript na leitura histórica, preservando o limite atual dos novos envios.

A revisão independente final desta fase passou **29/29 testes focados** e não identificou novo achado bloqueante. Cobriu 125 novidades em cinco páginas, retentativa de ACK, sessão trocada durante página/ACK, renovação legítima, histórico/digitação/idempotência, DTOs adversos e HTTP com parâmetros inválidos antes do gateway. A suíte completa `pnpm check`, repetida pelo principal, passou **352/352 testes**.

A demonstração foi reiniciada em loopback e login, página do canal, confirmação explícita e logout passaram por HTTP real contra os adaptadores em memória. Essa verificação não representa Auth/PostgreSQL/Storage reais ou inspeção visual.

O consumidor deve avançar pelo último item efetivamente retornado e drenar `cursor_posterior`; **não** pode saltar diretamente para `limite_superior`, que pode representar mensagem de página ainda não carregada. Confirmação ocorre somente após renderizar os IDs do lote; não é prova de leitura humana.

## Riscos residuais

- `service_role` conserva conteúdo mutável e envio/horário legados. Não recebe acesso às tabelas novas de recibos/watermarks; a migração não conclui F02.
- O owner tem políticas permissivas nas próprias tabelas internas e pode alterar contador, recibos e watermark diretamente. A barreira comprovada é a execução da API, não proteção contra comprometimento do owner.
- Recibos não tornam o conteúdo imutável. Não apresentar confirmação como prova de que o texto atual corresponde exatamente ao texto visto no passado.
- A imutabilidade de `id_versao` impede também o `ON DELETE SET NULL` legado quando uma versão referenciada é excluída. Nenhuma exclusão real foi realizada; a futura política de retenção deve preservar/reconciliar essa relação mediante fluxo específico.
- Auth/Storage/PostgREST reais, navegador e infraestrutura externa não foram homologados. A automação do navegador falhou antes de acessar o site por erro de ACL do ambiente.

Preservar estes limites no relatório de liberação; documentação não transforma privilégios residuais ou decisões pendentes em proteções implementadas.
