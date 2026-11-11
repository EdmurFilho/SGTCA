# Acesso à demonstração local

Esta prévia executa somente em `127.0.0.1:4317`, usa dados fictícios em memória e não carrega `.env`, Supabase, PostgreSQL, Storage ou qualquer serviço real. Ela serve para navegar e experimentar os fluxos atuais; não representa autenticação Supabase nem ambiente de produção.

Consulte o [estado atual e handoff](./ESTADO_ATUAL_SGTCA.md). Não se afirma que a porta esteja ativa em 02/11/2026; esta revisão não iniciou processo.

## Iniciar

Na raiz do projeto:

```powershell
node scripts/demo-local.cjs
```

Abra `http://127.0.0.1:4317`. Encerre com `Ctrl+C`. Todos os dados alterados durante a execução são descartados ao encerrar.

Para a revisão PDF e preparação simulada, há modo opcional:

```powershell
node scripts/demo-local.cjs --review
```

Esse modo aceita somente o exemplo sintético fixo previsto no helper tests/helpers/advisor-review-preview.cjs. Não é upload geral: processamento, inspeção, confirmação e bytes são fixtures em memória; não comprova scanner, conversor ou Storage.

## Contas de teste

| Perfil | E-mail | Senha |
| --- | --- | --- |
| Aluno | `aluno@example.test` | `SgtcaTeste2026!` |
| Aluno sem projeto, elegível em campanha | `campanha@example.test` | `SgtcaTeste2026!` |
| Coordenação de campanhas | `coordenacao@example.test` | `SgtcaTeste2026!` |
| Gestora de acessos, consulta global explícita | `acessos@example.test` | `SgtcaTeste2026!` |
| Orientadora | `orientadora@example.test` | `SgtcaTeste2026!` |

As credenciais são públicas e exclusivas desta demonstração. O servidor valida a senha, emite tokens aleatórios com validade de uma hora e revoga o token no logout. Tokens fixos usados em outros testes não são aceitos.

## Limites intencionais

- O projeto, tema, mensagens, leituras e notificações persistem somente enquanto o processo está aberto.
- A inscrição do aluno de campanha e as ações de coordenação (configuração, ofertas, cancelamento e reatribuição) persistem somente em memória. A inscrição não cria um projeto automaticamente.
- A conta de coordenação recebe uma concessão nominal sintética para campanhas; o perfil legado `admin` não é tratado como autorização implícita.
- A conta `acessos@example.test` pode consultar pessoas, funções e bloqueios em `/access-admin`. A autorização global é uma fixture explícita, sem concessão automática à coordenação. Não há botões de conceder, revogar ou bloquear nesta etapa; a demonstração não consulta o PostgreSQL.
- O acervo em `/archive` contém dois TCAs fictícios para exercitar busca por título e tema, filtros e detalhes. Não há arquivo real nem importação histórica nesta prévia.
- A coordenação pode catalogar rascunhos históricos fictícios em `/archive-admin`; esses registros aparecem só no inventário administrativo e não na busca do aluno. A prévia não publica nem armazena arquivos.
- A mesma tela aceita CSV UTF-8 de até 20 trabalhos para catalogação de metadados. O exemplo sintético está em [MODELO_IMPORTACAO_ACERVO.csv](./MODELO_IMPORTACAO_ACERVO.csv). A seleção exibe uma prévia; o envio confirmado cria apenas rascunhos. O CSV bruto não sai do navegador.
- O inventário privado permite buscar rascunhos por título, tema ou referência e filtrar por ano e área. Esses registros não entram na busca de trabalhos publicados dos alunos.
- No modo padrão, upload e download indisponíveis respondem 503. No modo --review há PDF fictício e preparação exclusivamente do exemplo fixo sintético, sem armazenamento real. A interface não deve apresentar outros arquivos como processados.
- A faixa amarela nas páginas identifica dados de demonstração.
- O servidor aceita login apenas pela mesma origem e aplica limite de tentativas.
- O processo fica ligado somente ao endereço de loopback; não o publique nem use com dados reais.

## Verificar

```powershell
node --test tests/demo-local.test.js
```

Os testes cobrem credenciais erradas e corretas, origem, token forjado, revogação no logout, aluno, professor, tema, mensagens, notificações, pesquisa do acervo sintético, recusa explícita de documentos e regras sintéticas de campanha. A homologação SQL do acervo está registrada separadamente em [HOMOLOGACAO_SQL_LOCAL.md](./HOMOLOGACAO_SQL_LOCAL.md). O comando acima não foi reexecutado nesta revisão documental.

## Verificação manual registrada

Em 15/09/2026, a prévia foi aberta no navegador local e foram verificados o login do aluno, a página inicial, o painel do projeto, o envio de mensagem, sua permanência após recarregar a página e o logout. Depois foi reiniciada para entregar uma sessão limpa, sem documentos fictícios apresentados como disponíveis. Essa verificação é limitada ao ambiente sintético e não comprova integração com Supabase, banco ou Storage reais.

Em 25/09/2026, a página do acervo foi aberta no navegador do painel local com a conta de aluno. Os dois resultados fictícios apareceram; a busca por “história oral” retornou um trabalho e a página de detalhes mostrou título, tema, ano, área, autoria e resumo. A prévia não apresenta link para arquivo inexistente.
