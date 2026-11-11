# Plano — retirada do `service_role` do acesso a dados (P6, local) — 02/11/2026

Aprovado pelo usuário em 02/11 para implementação e homologação **locais** com dados sintéticos. A aplicação em homologação/produção Supabase depende de nova aprovação, com linha de base capturada antes. Plano elaborado pelo agente de arquitetura (somente leitura); implementação registrada em `docs/SESSAO_J02_20261102.md`.

## Inventário de usos do cliente administrativo (`src/services/sgtca-service.js`)

| Uso | Operação | Endpoints | Substituição |
| --- | --- | --- | --- |
| Storage (download) | `.storage` | preparações, arquivo/prévia (aluno, professor, banca) | **Permanece** (autorização já é RPC v2 no gateway). |
| `auth.getUser` | Auth | todos autenticados | **Permanece**. |
| `getProfile` | `from('usuarios')` | `/api/me`, `/api/navigation`, `/api/aluno/*`, notificações, professor | `sgtca.consultar_perfil_sessao()` — situação inexistente/inativo/funcao_invalida/ativo; dados só se ativo. Variante do gateway sem `exigir_ator` restrita a este uso. |
| `requireProfessorProject` | `from('projetos_tca')` | versões, arquivo, prévia, mensagens, enviar-banca do professor | `sgtca.resolver_projeto_orientado(uuid)` — exige `projeto.orientado.acessar` contextual (mais restritivo, coerente com 039). |
| `attachVersionReviews`, `listVersions`, `getVersionReview` | `from('versoes_projeto'/'revisoes_versao')` | versões do aluno/professor, revisão do aluno | `sgtca.listar_versoes_projeto_contextual(uuid, uuid DEFAULT NULL)` — DTO idêntico ao atual, máx. 200; aluno vê só revisões concluídas. |
| `checkReadiness` | contagem em `usuarios` | `/api/health/ready` | `postgresGateway.ready()` (`SELECT 1` + principal), sem tabela. |
| `.rpc('inscrever_aluno_atomico')` | RPC legada que só lança erro desde 038 | `POST /api/aluno/inscrever` | **410** `LEGACY_ENROLLMENT_REMOVED`. |
| `from('vagas_orientacao')` | lista legada de orientadores | dashboard do aluno sem projeto | `orientadores: []` (inscrição legada encerrada; inscrição é pela página Inscrições). |
| `from('notificacoes')` + `.rpc('marcar_notificacao_lida', p_id_usuario…)` | lista/contagem/marcação | `/api/notifications*` | `sgtca.listar_notificacoes(...)` e `sgtca.marcar_notificacao_lida_ator(uuid)` filtrados pelo ator. |

## Privilégios legados do `service_role` (arquivos)

EXECUTE em funções legadas de `public` (`fn_get_minha_funcao`, `fn_inscrever_aluno`, `inscrever_aluno_atomico`, `alterar_tema_projeto`, `enviar_mensagem_projeto`, `marcar_leitura_canal`, `marcar_notificacao_lida`); ALL em `eventos_auditoria`, `mensagens_projeto`, `leituras_canal`, `notificacoes`; SELECT/REFERENCES/TRIGGER residuais em `versoes_projeto`, `revisoes_versao`, `operacoes_revisao_versao`; default privileges da plataforma em `public`; BYPASSRLS. O esquema `sgtca` já foi revogado (008+). O inventário **efetivo** é obtido por `aclexplode` em `pg_class`, `pg_attribute`, `pg_proc`, `pg_namespace` e `pg_default_acl` (consulta registrada no teste da migração de REVOKE).

## Sequência

1. Linha de base do inventário efetivo (local).
2. 410 na rota legada; readiness pelo gateway.
3. Perfil por RPC; projeto orientado por RPC; versões/revisão por RPC; notificações por RPC; dashboard sem lista legada.
4. Serviço deixa de receber o cliente administrativo para dados (`auth` e `storage` apenas); teste de fronteira proíbe `.from(`/`.rpc(` nesses clientes em `src/`.
5. Migração **049** (aditiva): RPCs acima, com o padrão SECURITY DEFINER/`search_path`/REVOKE/GRANT a `sgtca_api`.
6. Migração **050** (REVOKE): tabelas, sequências, funções de `public` e default privileges do aplicador; asserção final de privilégio efetivo zero em `public`/`sgtca`; manter `USAGE ON SCHEMA public` e não tocar em `auth`, `storage`, `extensions`, `realtime`, `vault`, `graphql*`.
7. Testes legados que usavam `SET ROLE service_role` passam a esperar `permission denied`; reversão documentada em `docs/rollback_050.sql` (não aplicada automaticamente).

## Limites e decisões ainda abertas

- Localmente não se prova Storage/Auth reais, Studio nem os default ACLs `FOR ROLE supabase_admin` do Supabase hospedado.
- A chave secreta continua poderosa no Auth Admin API e no Storage; a redução vale para o banco.
- A credencial de Storage do worker (`DOCUMENT_WORKER_STORAGE_KEY`) provavelmente é a mesma chave: separar exige decisão de infraestrutura.
- Professor sem atribuição contextual `projeto.orientado.acessar` perde acesso a versões/mensagens (mais restritivo que hoje).

## Riscos específicos do Supabase hospedado (não provados localmente) e controles adicionados após a revisão independente

- **Concessões com grantor `supabase_admin` não são revogáveis pelo `postgres`.** O `REVOKE` do aplicador só remove concessões feitas por ele (ou por papel do qual é membro); o que a plataforma concedeu como `supabase_admin` permanece. A 050 **falha fechada**: a asserção final inspeciona privilégios efetivos e explícitos e aborta a transação (`SERVICE_ROLE_PRIVILEGIOS_REMANESCENTES`, com `DETAIL`) em vez de declarar sucesso. Se isso ocorrer, a migração não deve ser forçada: capturar a linha de base real e decidir com a plataforma (ex.: pedido ao suporte ou aceitar o resíduo documentado), nunca enfraquecer a asserção.
- **`CREATE ON SCHEMA public` para `service_role`.** Dependendo da versão/projeto, a plataforma pode conceder `CREATE` em `public` por herança ou por ACL do esquema. A 050 faz `REVOKE CREATE ON SCHEMA public` e a asserção cobre o caso, mas vale a mesma limitação de grantor acima; `USAGE` em `public` é mantido de propósito.
- **Funções de extensões em `public`** (ex.: `uuid-ossp`, `pgcrypto`) têm dono/ACL da extensão e ficam fora do REVOKE em massa e da asserção (filtro `pg_depend` tipo `e`). Mantêm EXECUTE para `PUBLIC` por desenho da extensão e não dão acesso a dados do SGTCA; a linha de base de homologação deve listá-las para revisão humana. Funções criadas por extensões depois da 050 não são cobertas.
- **ACL padrão `FOR ROLE supabase_admin`** continua reconcedendo privilégios a objetos futuros daquele papel; a 050 apenas avisa. Qualquer objeto novo criado por `supabase_admin` em `public` pode nascer acessível ao `service_role`; repetir a consulta de inventário após cada operação da plataforma.
- **Associação de papéis.** A asserção final da 050 também falha se `service_role` for membro (direto ou indireto, com qualquer opção `INHERIT`/`SET`/`ADMIN`) de `sgtca_owner`, `sgtca_api`, `sgtca_document_worker` ou `sgtca_upload_maintenance` (`pg_auth_members` e `pg_has_role(..., 'MEMBER'|'SET'|'USAGE')`). O harness prova a detecção com `GRANT ... TO service_role WITH INHERIT FALSE` (e variantes `SET FALSE`) dentro de transação descartada.
- **`GRANT SELECT (email)` ao dono** (049): risco residual e alternativa avaliada em `DIRETRIZES_SEGURANCA_E_LGPD.md` (A04). O harness limita as funções do dono que citam `usuarios.email` a `consultar_perfil_sessao`.
- **Controles de aplicação adicionados:** `gateway.withSessionProfile` é o único caminho sem ator ativo (só `getProfile`; `withActor` recusa `requireActiveActor`); `src/infra/restricted-storage.js` entrega aos serviços apenas `.from(documentBucket)` com `download`/`upload`; `failure()` só trata 42883 como "RPC não instalada" quando a mensagem cita a própria RPC; a visão do aluno descarta revisões não concluídas; `marcar_notificacao_lida_ator` devolve `lida_em` em texto jsonb idêntico ao da listagem.

