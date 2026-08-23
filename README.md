# SGTCA

Sistema de Gestão de Trabalhos de Conclusão de Ano. O projeto está em desenvolvimento e seguirá o [Plano Diretor](./PLANO_DIRETOR_SGTCA.md), com suporte planejado a DOCX/PDF, revisão integrada sobre PDF, banca, auditoria e proteção de dados.

## Estado atual

A primeira entrega de fundação contém:

- API Express modular;
- configuração validada na inicialização;
- autenticação por token do Supabase;
- CORS restritivo, Helmet, limites de requisição e identificador de rastreamento;
- endpoints de liveness e readiness;
- endpoints legados de inscrição e envio à banca preservados;
- acesso aos dados acadêmicos exclusivamente pela API, sem consultas PostgREST no navegador;
- respostas de erro sem vazamento de detalhes internos;
- migração incremental de endurecimento e auditoria;
- testes automatizados de configuração, validação e contratos HTTP.

Os painéis HTML existentes são um protótipo e serão migrados gradualmente para a aplicação React/TypeScript prevista no plano. O script `sgtca_infraestrutura.sql` é um bootstrap legado e destrutivo; ele está bloqueado por padrão e não deve ser usado para atualizar bancos existentes.

## Requisitos

- Node.js 20 ou superior;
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

Rotas operacionais:

- `GET /api/health/live`: confirma que o processo está respondendo;
- `GET /api/health/ready`: confirma acesso ao banco;
- `GET /api/config`: fornece apenas a URL e a chave pública do Supabase.
- `GET /api/me`: fornece o perfil do usuário autenticado;
- `GET /api/aluno/dashboard`: consolida projeto e orientadores do aluno;
- `GET /api/professor/dashboard`: consolida vagas e orientandos do professor.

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

## Próxima entrega

A próxima etapa prevista é o módulo de documentos: modelo de versões imutáveis, bucket privado, upload em quarentena, validação de DOCX/PDF e fila de processamento. A conversão com LibreOffice e a visualização com PDF.js serão adicionadas sobre essa base.
