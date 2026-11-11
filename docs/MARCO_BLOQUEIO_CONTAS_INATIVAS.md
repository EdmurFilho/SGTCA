# Marco A02 — bloqueio de contas inativas

> **Atualização editorial em 02/11/2026.** **Enquadramento histórico:** os achados, notas ou resultados, se houver, pertencem somente ao recorte e à data indicados no relatório. Não são auditoria final nem aceite atual. A análise crítica final J07 só ocorrerá após o sistema completo; o [estado atual](./ESTADO_ATUAL_SGTCA.md) contém a situação vigente.


Data: 10/09/2026. A proposta foi aprovada explicitamente pelo usuário antes da implementação.

## Resultado

O backend agora exige `ativo === true` e função institucional reconhecida em cada método de domínio. Perfil ausente, `false`, `NULL`, tipos não booleanos e funções desconhecidas são recusados antes de consultar projetos, mensagens, versões, notificações, Storage ou RPCs. A próxima chamada depois de uma desativação é avaliada novamente; não há cache de autorização entre requisições.

O dashboard de inscrição também filtra ofertas para mostrar somente orientadores com conta ativa e função `professor`. O histórico de projetos e mensagens não é apagado pela desativação.

## Banco

`database/migrations/202609100006_active_accounts.sql` é incremental e cobre:

- `fn_get_minha_funcao`;
- `inscrever_aluno_atomico` e a assinatura histórica `fn_inscrever_aluno`;
- `registrar_versao_projeto`;
- `salvar_revisao_versao`;
- `enviar_mensagem_projeto`.
- `alterar_tema_projeto`, `enviar_projeto_banca`, `marcar_leitura_canal` e `marcar_notificacao_lida`.

As funções usam referências qualificadas, `search_path` restrito, grants explícitos apenas para `service_role`, locks de identidade/vínculo e revalidação sob transação. O lock de projeto e o advisory lock de versões foram preservados. As mutações de tema, banca, leitura e notificação não fazem mais `UPDATE` direto pela API. Em 11/09/2026, a migração foi aplicada no PostgreSQL real local; 41 cenários passaram. Ver [homologação e limites](./HOMOLOGACAO_SQL_LOCAL.md).

## Evidências locais

`tests/active-accounts.test.js` verifica 22 métodos de domínio, 9 formas de perfil inválido, perfil ausente, mudança após desativação, mudança de função, vínculo professor/projeto, filtragem de ofertas, erro de RPC e rotas HTTP reais sobre banco/Auth sintéticos. A suíte completa passou com **87 testes, 0 falhas**; o helper de memória não é prova de PostgreSQL, RLS ou concorrência.

O relatório crítico histórico está em [RELATORIO_CRITICO_MARCO_A02.md](./RELATORIO_CRITICO_MARCO_A02.md). Conforme o novo fluxo do usuário, a próxima revisão independente ocorrerá somente na conclusão do sistema. O roteiro de aceite está em [database/tests/README_A02.md](../database/tests/README_A02.md).

## Pendências de liberação

- repetir a validação da plataforma e a integração da API em Supabase de homologação; execução SQL local já realizada;
- conferir no ambiente alvo os owners, grants, políticas e caminhos de acesso; catálogo local registrado, sem comprovar privilégio mínimo do owner;
- ampliar ensaios para carga e recuperação; corridas de desativação, inscrições, última vaga, vínculo e upload/fechamento já testadas localmente;
- decidir e testar revogação de sessões no provedor Auth;
- manter A01 e demais riscos P0/P1/P2 das diretrizes abertos até suas próprias evidências.

Este marco reduz o risco A02, mas não é certificação de segurança nem autorização para dados reais ou uso oficial.
