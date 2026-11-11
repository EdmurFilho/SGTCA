# SGTCA

Sistema de Gestão de Trabalhos de Conclusão de Ano. O projeto está em desenvolvimento e seguirá o [Plano Diretor](./PLANO_DIRETOR_SGTCA.md), com suporte planejado a DOCX/PDF, revisão integrada sobre PDF, banca, auditoria e proteção de dados.

## Segurança e proteção de dados

Consulte as [Diretrizes de segurança e LGPD](./DIRETRIZES_SEGURANCA_E_LGPD.md) antes de alterar ou publicar o sistema. Elas registram riscos encontrados, propostas de correção, controles obrigatórios e evidências para liberação. As [instruções de trabalho](./AGENTS.md) incorporam essa revisão ao desenvolvimento. Há pendências técnicas e institucionais; a documentação não certifica conformidade nem implementa bloqueio automático de implantação.

## Estado atual

Para testes SQL isolados, há uma [instância PostgreSQL local](./database/POSTGRES_LOCAL.md) dentro do projeto, com início manual e credenciais separadas. A instalação não substitui a homologação das migrações e integrações Supabase.

A implementação local reúne projetos, campanhas, mensagens, acervo, consulta de acessos, banca, revisão PDF e comentários. O frontend segue em HTML/JavaScript; React/TypeScript é direção do plano. Preparação PDF em quarentena, inspeção e confirmação têm evidências locais parciais. DOCX e nova entrega oficial ainda exigem conclusão e verificação. Consulte o [estado atual e handoff](./docs/ESTADO_ATUAL_SGTCA.md).

Há 47 migrações na fonte; 045–047 aplicadas estão congeladas. Correções exigem nova migração incremental. O bootstrap legado é destrutivo e não atualiza bancos existentes. Não há liberação para dados reais ou uso oficial.

## Requisitos

- Node.js 24 LTS, com a atualização de correção disponível para essa série; a homologação local atual usa 24.19.0;
- pnpm 11;
- Supabase self-hosted configurado;
- PostgreSQL 15 ou superior.

## Execução local

```bash
pnpm install --frozen-lockfile
cp .env.example .env
pnpm start
```

Preencha no `.env` somente os valores da sua própria instância. Nunca versione esse arquivo.

Em desenvolvimento, `SERVE_STATIC=true` faz a API servir o protótipo completo.
Depois de iniciar, acesse `http://127.0.0.1:3001`.

## Verificação

```bash
pnpm test
```

Rotas atuais resumidas (contratos completos em src/routes; rotas privadas exigem autenticação e autorização):

- GET /api/health/live, /api/health/ready, /api/config: saúde e configuração pública mínima.
- GET /api/me, /api/navigation, /api/access-context: identidade e acessos.
- GET /api/aluno/projetos, /api/aluno/dashboard; PATCH /api/aluno/projeto/tema: contexto e tema.
- GET|POST /api/aluno/projetos/:projectId/preparacoes: lista/recebe PDF até 15 MiB; GET .../:attemptId/previa e POST .../:attemptId/confirmacao|descarte: prévia e confirmação/descarte.
- GET /api/aluno/projeto/versoes; GET .../:versionId/arquivo|previa|revisao: histórico, bytes privados e revisão. O antigo POST /api/aluno/projeto/versoes retorna 409 DOCUMENT_PREPARATION_REQUIRED.
- GET /api/professor/dashboard, /api/professor/projetos/:projectId/versoes; GET .../:versionId/arquivo|previa|revisao e PUT .../:versionId/revisao: orientação e parecer.
- GET|POST /api/aluno/projeto/mensagens e /api/professor/projetos/:projectId/mensagens; POST .../mensagens/lidas; /api/message-channel: canais e leitura.
- GET /api/notifications, PATCH /api/notifications/:notificationId/read: notificações.
- /api/campaigns, /api/archive, /api/access-admin, /api/board e /api/review-comments: campanhas, acervo, consulta administrativa, banca e comentários, com operações e permissões específicas.

Preparação recebe binário application/pdf, X-File-Name codificado por encodeURIComponent e Idempotency-Key UUID. Confirmação/descarte recebem somente versao_esperada inteira positiva e chave de idempotência. Os fluxos principais entregam bytes pela API autenticada. Não seguir o roteiro legado de URLs assinadas no navegador; Auth/Storage reais e URL externa ainda exigem homologação.

Após login, /home é o portal e /project o espaço do aluno. Para execução sintética sem serviços reais, use o [roteiro local](./docs/ACESSO_DEMONSTRACAO_LOCAL.md). Esta revisão não iniciou servidor.

Não aplique somente 003–006 como no roteiro inicial: são parte histórica da cadeia completa. Inventarie versões/hashes já aplicados, prepare recuperação e homologue as incrementais pendentes sem reescrever aplicadas. Ver o [estado atual e handoff](./docs/ESTADO_ATUAL_SGTCA.md) e [PostgreSQL local](./database/POSTGRES_LOCAL.md).

## Estrutura principal

```text
src/
  app.js                 composição e segurança HTTP
  config.js              validação de ambiente
  infra/                  clientes de infraestrutura
  middleware/             autenticação, erros e rastreamento
  routes/                 contratos HTTP
  services/               regras e acesso a dados
database/migrations/      mudanças incrementais do banco
tests/                    testes automatizados
```

## Evidências e continuidade

A última suíte geral verde registrada antes de 047/DOCX passou 570 testes, com um ignorado, em 29/10/2026; não é resultado da árvore atual. Preparação PDF tem 18 grupos SQL e cinco HTTP locais com PostgreSQL/Docker, mas Auth/Storage simulados. A nova entrega com hash integral e reautorização está implementada; o último relatório SQL tem ok:false, cinco grupos concluídos e erro local no sexto. O conversor tem 15 testes de componentes, porém o ensaio real retornou conversor_indisponivel, sem PDF. As bases antimalware de 29–30/10 estão vencidas em 02/11/2026. Consulte o [estado atual e handoff](./docs/ESTADO_ATUAL_SGTCA.md) para fontes e limitações.
