# Homologação PostgreSQL do A02 — contas ativas

**Atualização documental: 02/11/2026.** Evidências A02 são históricas; não houve nova execução deste roteiro.

Este roteiro define o aceite, incluindo integração externa ainda pendente. Em 11/09/2026, o runner `run-local.cjs` passou **41 cenários em PostgreSQL local real**, com dados sintéticos e superfícies mínimas de plataforma. Consulte [evidências e limites](../../docs/HOMOLOGACAO_SQL_LOCAL.md). O resultado não comprova implantação Supabase.

Consulte o [estado atual e handoff](../../docs/ESTADO_ATUAL_SGTCA.md): este roteiro é focado em A02, não a homologação integral atual. Existem 47 migrações; 045–047 aplicadas estão congeladas. Os 41 cenários abaixo são evidência histórica de 11/09, não execução da árvore atual.

## Pré-condições

1. Aplicar o bootstrap somente se o banco estiver vazio e explicitamente autorizado; em banco existente aplicar as migrações incrementais em ordem.
2. Conferir o inventário já aplicado e aplicar somente incrementais pendentes; não reaplicar isoladamente A02 em uma cadeia mais recente. Para a evidência A02, conferir `202609100006_active_accounts.sql` e registrar a versão, owner das funções, `prosecdef`, `proconfig` (`search_path`) e grants em `pg_proc`, `pg_roles` e `information_schema.role_routine_grants`.
3. Criar apenas contas, projetos, vagas, versões e mensagens sintéticas. Manter `anon`/`authenticated` sem acesso às tabelas de domínio e às RPCs A02.

## Casos de autorização

- Para aluno e professor ativos, consultar/enviar mensagens, listar versões, obter bytes privados pela API autenticada, registrar leitura e executar a operação permitida pelo vínculo.
- Alterar `usuarios.ativo` para `false`, `NULL` (somente em fixture que permita testar nulo), `'true'` ou `1` por fixture apropriada: API e RPC devem negar com perfil inativo; não deve haver leitura/escrita de projeto, Storage ou notificação.
- Remover ou alterar a função para `NULL`, valor desconhecido e `toString`/`__proto__`: negar antes de domínio.
- Remover o perfil: negar sem resposta de existência de projeto.
- Reativar a conta e confirmar que o histórico continua presente e que o vínculo válido volta a funcionar.
- Trocar o orientador depois de iniciar uma chamada e repetir a chamada: exigir vínculo atual; não transferir autoria histórica.

## Casos concorrentes obrigatórios

1. Transação A chama cada RPC enquanto transação B tenta desativar o ator. O lock deve produzir uma ordem determinística: a RPC autorizada antes do commit termina com sua decisão transacional; a chamada seguinte após `ativo=false` é recusada.
2. Duas inscrições simultâneas do mesmo aluno para professores distintos resultam em um projeto e uma vaga ocupada; a outra recebe `JA_INSCRITO` ou conflito equivalente.
3. Última vaga concorrente mantém `vagas_ocupadas <= limite_vagas`.
4. Upload e mudança de estado do mesmo projeto não admitem versão depois de o estado ser fechado; testar também limite de 10 e hash duplicado.
5. Dois envios com a mesma chave pelo mesmo ator retornam o mesmo registro; reutilização em outro projeto recebe `REQUISICAO_REUTILIZADA`.
6. Duas revisões concorrentes por professor distinto não criam acesso de professor sem vínculo; versão concluída preserva a regra institucional ainda pendente de decisão.

## Aceite e limitações

Guardar resultados, horários, isolamento do papel executor e consulta dos locks. O teste não deve usar `service_role` como prova de RLS do usuário: registrar que `service_role` ultrapassa RLS e que o acesso comum é API-only. Se PostgreSQL/Supabase não estiver disponível, marcar SQL, grants, RLS e concorrência como **não verificados**, sem afirmar que o A02 está pronto para produção.
