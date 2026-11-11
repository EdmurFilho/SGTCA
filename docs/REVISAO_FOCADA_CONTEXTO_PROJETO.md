# Seleção contextual de projeto — implementação e revisão focada

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 02/10/2026. Escopo: migração 033, API e telas do aluno, com dados sintéticos. Não é auditoria final, nota global ou liberação para produção.

## Comportamento entregue

A API lista os projetos próprios em páginas de até 50 registros e resolve o ID selecionado por proprietário ativo e permissão contextual. O parâmetro `project` acompanha painel, tema, versões, mensagens, revisão, original e prévia. A resposta pública contém apenas os campos previstos no contrato; campos adicionais do banco não são repassados.

A alteração contextual de tema normaliza espaços, exige 10–300 caracteres e aceita somente os estados `inscrito` e `em_producao`. Autorização, atualização e auditoria são transacionais. O papel da API não recebe acesso direto às tabelas. Um trigger invoker também protege a atualização direta pelo owner no caminho afetado.

Esta fase conserva a unicidade global histórica por aluno. Não cria projetos de novas inscrições, não remove constraints existentes e não implementa ainda a regra de um projeto por aluno/ciclo/etapa escolhida pelo usuário.

## Achados e correções

O revisor independente, inicialmente somente leitura, identificou:

- **P1:** dados de revisão permaneciam após troca de sessão e respostas atrasadas do painel/mensagens podiam renderizar conteúdo da conta anterior. As três telas passaram a limpar conteúdo privado e invalidar respostas obsoletas; a revisão limpa também parecer, título, metadados e ações quando não existe prévia PDF.
- **P2:** um contexto recusado encerrava uma sessão válida. A recusa de projeto agora apresenta erro e limpa os dados sem chamar logout; expiração da sessão é tratada separadamente.
- **P2:** o teste de versão alheia usava um ID inexistente. A fixture passou a incluir versão existente de outro projeto para verificar a vinculação efetiva.

A releitura independente executou 39 testes focados com sucesso e identificou um P2 adicional: a comparação do token no download rejeitava renovação normal da mesma identidade. Também pediu negativas explícitas da versão existente alheia em original, prévia e mensagem. A hipótese inicial de logout da nova conta foi retirada pelo revisor após leitura completa e teste com a asserção de que nenhuma sessão foi encerrada.

O implementador corrigiu a comparação para identidade e geração da sessão, acrescentou renovação/troca durante Blob e negativas com versão existente em original, prévia e mensagem. A segunda releitura independente executou **8/8 testes pertinentes**, confirmou os P2 fechados no escopo local e não identificou regressões. O teste contextual verifica que a recusa ocorre antes de consultar Storage ou alterar mensagens; usa gateway/RPC simulados e não representa ensaio SQL desses endpoints.

## Evidências

- `pnpm check`: **335/335 testes passaram**, repetidos pelo agente principal após o complemento. Incluem troca de identidade, JSON/Blob atrasados, revisão sem PDF, renovação de token, paginação, contexto negado preservando sessão e versão existente de outro projeto.
- Runner PostgreSQL integrado: **199/199 cenários passaram**, migrações 001–033, PostgreSQL 17.11, banco sintético preservado `sgtca_test_40604c84f31e2b6a`. O relatório sanitizado local contém hashes das migrações e resultados individuais.
- SQL focado: oito cenários passaram, incluindo perfil ausente/inativo, terceiro, permissão ausente/bloqueada, estado terminal, limites, acesso direto negado, revogação concorrente e rollback de auditoria.
- A tentativa de iniciar a automação do navegador falhou antes de acessar a aplicação: kernel encerrado por `apply deny-read ACLs`. Aparência e uso visual desta fase continuam sem verificação.

## Limites e próximos passos

Auth/Storage/PostgREST reais não foram acessados. As consultas legadas com `service_role` após a resolução transacional ainda têm uma janela de revogação entre operações; este trabalho não conclui a migração integral F02. Ambiguidade e paginação de vários projetos do mesmo aluno não podem ser reproduzidas enquanto a constraint global permanecer.

O próximo passo de F03 deve criar inscrição e projeto sem tema na mesma transação, preservar o legado e garantir unicidade por aluno/ciclo/etapa. Cancelamento, reatribuição e acesso histórico exigem contratos e testes próprios; não devem ampliar leitura por inferência. A auditoria crítica completa continua reservada para quando o conjunto do sistema estiver implementado.
