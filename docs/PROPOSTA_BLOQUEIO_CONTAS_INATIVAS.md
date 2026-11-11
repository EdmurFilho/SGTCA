# Próximo marco proposto — bloquear contas inativas (A02)

> **Atualização editorial em 02/11/2026.** **Enquadramento de proposta/plano:** requisitos, desenho e critérios aqui registrados continuam orientação, não evidência de entrega. A aprovação persistente P1–P7 cobre implementação e homologação local, sem publicação, infraestrutura remota, descarte de dados reais ou conformidade legal. Consulte o [estado atual](./ESTADO_ATUAL_SGTCA.md) para distinguir concluído, ativo e pendente.


Data: 10/09/2026. Atualização de 11/09/2026: **aprovada e implementada; 41 cenários SQL passaram no PostgreSQL local. Integração Supabase pendente**. Ver [evidências e limites](./HOMOLOGACAO_SQL_LOCAL.md).

O `AGENTS.md` exige apresentar diagnóstico, proposta concreta, impacto e testes antes de mudanças estruturais ainda não autorizadas. O usuário aprovou esta proposta após a explicação do risco. A implementação permanece restrita ao escopo aprovado e não publica nem executa a migração em dados reais.

## Diagnóstico

`getProfile` em `src/services/sgtca-service.js` seleciona `id,nome,email,funcao` e não confere `ativo`. O agente crítico reproduziu localmente, com cliente de banco simulado e serviço real, o retorno de mensagens para aluno com `ativo=false`. Token válido não comprova que a conta continua ativa na instituição.

As RPCs de versões e mensagens têm comparações suscetíveis a `NULL`, conforme A02 das diretrizes. A validação na API isoladamente não comprova proteção do banco. A navegação por função nos HTMLs também diverge de REQ-GER-007, mas migrar todo o modelo de tela é uma etapa separada desta proposta.

## Alteração aprovada e implementada

1. `src/services/sgtca-service.js` exige `ativo === true`, função conhecida e escopo do vínculo em cada método de domínio; ausências, nulos, tipos errados e funções desconhecidas são recusados.
2. O dashboard de inscrição filtra orientadores ativos com função `professor`, sem ampliar os dados enviados.
3. `database/migrations/202609100006_active_accounts.sql` endurece a função auxiliar, as duas entradas de inscrição, registro de versão, revisão e mensagens; também move tema, envio à banca, leitura e marcação de notificação para RPCs transacionais. Preserva contratos, constraints, locks e grants restritos.
4. `tests/active-accounts.test.js` verifica 22 métodos, estados inválidos, mudança após desativação, escopos cruzados e rotas HTTP reais com cliente de banco sintético.

O marco não implementa funções empilhadas, novos papéis, cookies, ampliação de acesso ao PostgREST/Storage ou mudança de chave administrativa. A revogação de sessões no provedor e a homologação externa dependem de ambiente próprio. A migração não foi executada em dados reais.

## Impacto esperado

- Conta inativa com token ainda válido passa a receber recusa nas requisições acadêmicas seguintes.
- Perfis antigos com `ativo` ausente/nulo ou função inválida serão recusados; precisam de inventário e regularização institucional antes da implantação, sem ativação automática.
- Alunos e professores ativos com vínculo válido mantêm seus fluxos atuais.
- Dados acadêmicos históricos são preservados; nenhuma exclusão é necessária.
- URLs assinadas já emitidas permanecem utilizáveis até a expiração. A mudança não promete revogação instantânea de arquivos já entregues.

## Critérios de aceite

| Cenário | Resultado exigido |
| --- | --- |
| Dois alunos e dois professores ativos com vínculos diferentes | Cada conta acessa apenas o próprio escopo |
| Token válido e perfil inativo, ausente, `NULL` ou função desconhecida | Nenhuma leitura, escrita ou emissão de link de domínio |
| Desativação após carregar a tela | Próxima chamada recusada pelo backend |
| Orientador removido do projeto | Leitura, envio, revisão e downloads recusados |
| IDs adulterados na API | A identidade continua derivada do token e o recurso é revalidado |
| RPC direta com ator nulo/inativo e papéis distintos | Negação comprovada no banco de homologação |
| Contas ativas e banco atualizado | Regressões de login, navegação, projetos, mensagens e versões passam |

Os testes com adaptador em memória são evidência da API/serviço. A execução adicional no PostgreSQL real confirma as permissões e transações dos cenários documentados, usando superfícies mínimas de plataforma. A integração Supabase e os demais critérios de liberação continuam pendentes; corrigir A02 sozinho não libera produção.
