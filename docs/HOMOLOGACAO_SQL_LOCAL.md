# Homologação SQL local — A02 e P3

> **Atualização editorial em 02/11/2026.** **Atualização de evidência:** este é um histórico cumulativo de rodadas, não um resultado global atual. O conjunto-fonte chegou a 47 migrações; 045–047 estão aplicadas/congeladas no banco sintético, mas a execução da 047 terminou sem aprovação integral (cinco grupos aprovados; sexto com falha de infraestrutura). A regressão geral mais recente aprovada, 570 testes e 1 ignorado, é anterior às mudanças de conversão e 047. Não extrapole resultados de migrações anteriores para elas. Consulte o [estado atual do SGTCA](./ESTADO_ATUAL_SGTCA.md) para o quadro consolidado.


Atualização de **03/10/2026 — F04 consulta de acessos**: migrações 001–036 passaram **220/220 cenários integrados** no PostgreSQL 17.11, banco sintético preservado `sgtca_test_2adc80387fe131e4`. A execução focada adicional passou **11/11**, banco `sgtca_test_06c6e023f5ac2505`, incluindo catálogo desativado e vigências dos bloqueios. As três consultas exigem gestor global explícito e revalidam autorização; nenhum grant de tabela foi ampliado. Os testes incluem campos mínimos, cursores por alvo/tipo, datas infinitas, papéis reais, ausência de mutação e revogação concorrente. A reaplicação preservou registros/hashes. `pnpm check` passou 371/371. Ver [painel](PAINEL_CONSULTA_ACESSOS.md) e [revisão](REVISAO_FOCADA_CONSULTA_ACESSOS.md). Não homologa Auth/Storage reais, navegador ou gestão administrativa completa.

Rodada SQL de 29/09/2026, integrada em 30/09/2026, para descoberta das bancas do membro: banco sintético preservado `sgtca_test_d156473522eadc71`, migrações 001–030 e **176/176 cenários SQL** aprovados em PostgreSQL 17.11. A consulta restringe a descoberta ao vínculo ativo e contextual; oculta tema e versão antes da leitura e revalida inspeção, estado e janela. A integração passou em `pnpm check` com 297/297 testes Node. Auth/Storage reais e inspeção visual continuam fora dessa evidência.

Rodada de 29/09/2026 para a rubrica da banca: banco sintético preservado `sgtca_test_8fcba306ae61912b`, migrações 001–029 e **170/170 cenários SQL** aprovados em PostgreSQL 17.11. Sete casos focados verificaram configuração contextual, controle de versão, validação dos critérios, publicação, imutabilidade após publicar, bloqueio da segunda liberação sem rubrica e grants. `pnpm check` aprovou 287/287 testes Node. Ainda não foram executados Auth/Storage reais, notas, resultado acadêmico ou teste visual no navegador.

Rodada de 29/09/2026 para o catálogo da banca: banco sintético preservado `sgtca_test_e67c763fa294f9b9`, migrações 001–028 e **164/164 cenários SQL** aprovados em PostgreSQL 17.11. A consulta limita os projetos ao escopo de gestão e os candidatos a contas ativas com permissão contextual, com paginação e campos mínimos; papéis públicos e `service_role` não executam as RPCs. Após acrescentar a negativa de candidato habilitado apenas em outro projeto, a suíte focada passou em **5/5** no banco sintético `sgtca_test_3adaa9d10966060a`. `pnpm check` aprovou 279/279 testes Node. Não houve integração Auth/Storage real nem inspeção visual no navegador.

Rodada de 29/09/2026 para a entrega da banca: banco sintético preservado `sgtca_test_9221c31f454ff146`, migrações 001–027 e **160/160 cenários SQL** aprovados em PostgreSQL 17.11. Os dois casos adicionais verificaram autorização da versão exata congelada somente para membro liberado e recusa de chave alterada ou falha da auditoria antes de devolver metadados. A aplicação passou em `pnpm check` com 268/268 testes Node, inclusive rota HTTP com Storage simulado. Auth, Storage e entrega de bytes reais não foram homologados.

Rodada de 29/09/2026 para as liberações da banca: banco sintético preservado `sgtca_test_977dd7cd3d9db99f`, migrações 001–026 e **158/158 cenários SQL** aprovados em PostgreSQL 17.11. Leitura e avaliação exigem decisões separadas; avaliação exige janela finita vigente no relógio do servidor. Casos novos recusaram membro não atribuído, inativo ou revogado, versão reprovada e papel externo; verificaram rollback de auditoria e revogação concorrente. O gate não entregou arquivos nem gravou notas e não houve homologação Auth/Storage real.

Rodada de 29/09/2026 para a fundação da banca: banco sintético preservado `sgtca_test_0b10273db7e94752`, migrações 001–025 e **149/149 cenários SQL** aprovados em PostgreSQL 17.11. Os novos casos cobrem composição de três contas ativas e distintas, permissão explícita de gestão, versão aprovada congelada na mesma transação do envio, revogação da RPC legada para `service_role`, rollback de auditoria e corridas com upload e troca de orientador. A suíte não ensaiou Auth/Storage reais nem resultados; as liberações ainda não tinham sido implementadas nesta rodada.

Rodada de 28/09/2026 para reconciliação: banco sintético preservado `sgtca_test_6c53aab25de83157`, migrações 001–023 e **140/140 cenários SQL** aprovados em PostgreSQL 17.11. A migração 023 criou papel isolado para reivindicar reservas expiradas com posse temporária, recusou versão confirmada e atestado falso, recuperou posse vencida e reprogramou verificações. Uma corrida real confirmou que a reivindicação antes da confirmação impede publicação tardia da versão. O Storage foi simulado; nenhuma exclusão de objeto real foi executada.

Rodada de 28/09/2026 para reserva e entrega privada: banco sintético preservado `sgtca_test_ff4acf4152182166`, migrações 001–022 e **133/133 cenários SQL** aprovados em PostgreSQL 17.11. A migração 021 acrescentou reserva idempotente, confirmação em quarentena e duas corridas reais por vaga/banca; a 022 restringiu autorização de download/prévia ao papel da API e registrou o evento na mesma transação. Foram testados perfil, vínculo, estado, chave, finalidade, grants, rollback de auditoria e `request_id`. O banco não valida a existência do objeto no Storage; Auth, Storage, antivírus, conversão e entrega efetiva de bytes reais não fizeram parte desta suíte.

Rodada de 27/09/2026 para conclusão da inspeção: banco sintético preservado `sgtca_test_9fc1d00dce766652`, migrações 001–020 e **121/121 cenários SQL** aprovados em PostgreSQL 17.11. Cinco casos novos confirmaram aprovação de PDF somente com hash/evidência e posse vigente, rejeição com histórico imutável, recusa de posse vencida ou reutilizada, retentativa transitória, recusa de DOCX sem conversão e bloqueio de execução/alteração direta para `service_role` e papéis públicos. Ferramentas de arquivo, Storage e Auth reais não foram testados nessa suíte.

Rodada de 26/09/2026 para quarentena documental: banco sintético preservado `sgtca_test_43fc9bfb4b9689dd`, migrações 001–019 e **116/116 cenários SQL** aprovados em PostgreSQL 17.11. Os novos casos verificaram que PDF/DOCX inseridos ficam pendentes com tarefa atômica, rollback não deixa tarefa órfã, papéis comuns não consultam a fila, a posse temporária é única e o papel do futuro worker não aprova por escrita direta. Parecer e envio à banca de versão pendente foram recusados. Não foram executados scanner, conversão, Storage/Auth reais nem reprocessamento de arquivo legado; a migração marca legado pendente por definição.

Rodada de 25/09/2026 para busca privada do inventário: banco sintético preservado `sgtca_test_b9eb0fb828f262f6`, migrações 001–018 e **113/113 cenários SQL** aprovados em PostgreSQL 17.11. O novo cenário confirmou pesquisa por título, tema e referência, filtros de ano/área e recusa para aluno, conta inativa, ator ausente e papéis sem execução direta; rascunhos não apareceram na busca pública. No navegador da demonstração, a coordenação localizou um rascunho por referência e um termo inexistente retornou zero, enquanto a busca pública continuou sem o trabalho. São dados fictícios; Auth e Storage reais permanecem fora do ensaio.

## Atualização de 25/09/2026 — campanhas e acervo

Nova rodada no banco sintético preservado `sgtca_test_e32db80c4feb562c`: migrações 001–017 e **111/111 cenários SQL** aprovados. Os seis casos acrescentados à migração 017 verificaram execução restrita ao runtime, recusa de aluno/gestor inativo/ator ausente, criação de rascunho com autoria privada e auditoria, duplicidade e tentativa de promoção por campos extras, edição/listagem autorizadas e recusa de editar itens publicados/retirados. O ensaio pelo navegador confirmou cadastro sintético no inventário da coordenação e ausência na busca pública; não substitui integração com Storage/Auth reais.

Nova rodada após adicionar importação por lote: banco sintético preservado `sgtca_test_3f5bdf2c070a0392`, migrações 001–017 e **112/112 cenários SQL**. O caso adicional abriu uma transação com dois registros, provocou duplicidade no segundo e verificou que o primeiro não persistiu. A API usa o mesmo gateway transacional para todo o lote e valida todos os itens antes de iniciar a escrita. A demonstração no navegador importou dois metadados de `MODELO_IMPORTACAO_ACERVO.csv`; ambos permaneceram rascunhos privados fora da pesquisa. A prova não abrange arquivos nem infraestrutura externa.

O runner criou e preservou o banco sintético `sgtca_test_0684d2d5e63738a7`, aplicou as migrações 001–016 com hashes registrados e concluiu **105/105 cenários SQL** em PostgreSQL local 17.11. O relatório completo, sem credenciais, está em `database/tests/last-sql-test.json` (ignorado pelo Git). Uma segunda execução do migrador no mesmo banco não alterou os dados e detectou hash divergente.

A migração 016 acrescentou o catálogo histórico independente dos projetos em andamento. Os cinco novos cenários verificaram: acesso direto e execução recusados a papéis públicos; rascunhos invisíveis e publicação incompleta recusada; conta inativa ou ator ausente recusados; busca por título e tema somente depois da decisão registrada; retirada removendo imediatamente busca e detalhe. A resposta pública não expôs chave privada do arquivo nem fundamento interno.

Essa evidência **não comprova** inspeção de PDF, existência do arquivo, autorização jurídica da publicação, importação dos TCAs reais, entrega de documentos, integração Supabase ou uso oficial. Os campos de evidência da publicação foram preenchidos apenas com dados sintéticos pelo migrador de teste.

Data: 11/09/2026. Execução pelo agente principal. Revisão crítica independente reservada para a conclusão do sistema, conforme o fluxo atualizado pelo usuário.

## Resultado observado

**41 cenários SQL passaram; nenhuma falha.** PostgreSQL real 17.11 em `127.0.0.1:55432`, banco sintético `sgtca_test_8cceb74629340b46`. A suíte da aplicação também passou: **87 testes, zero falhas**.

As migrações 001–006 foram aplicadas sem alteração. O bootstrap legado foi utilizado exclusivamente em banco novo criado pelo runner. Registros foram inseridos antes de A02 para verificar preservação; a reaplicação das migrações manteve o conteúdo de projetos, versões e mensagens.

## Cobertura e evidências

- `anon` e `authenticated`: tentativas reais de SELECT, INSERT e DELETE nas tabelas de domínio, UPDATE de usuário e execução das dez funções A02 recusadas por falta de permissão. Criação de tabela no schema público também recusada.
- As tabelas de domínio mantêm RLS habilitada. As dez funções A02 possuem `SECURITY DEFINER`, owner `sgtca_local` e `search_path=pg_catalog, pg_temp`. O catálogo efetivo de funções, ACLs e tabelas fica no relatório JSON local.
- As oito mutações são chamadas sob `SET ROLE service_role`, não diretamente sob o superusuário. Casos positivos passam; atores ausentes, inativos e UUID NULL são recusados. Funções incompatíveis, vínculos cruzados, notificações de terceiro e estados fechados são recusados.
- `NOT NULL` e ENUM rejeitam valores inválidos no esquema persistido. A defesa adicional para `ativo=NULL` é exercitada somente em uma transação de fixture, com remoção temporária da constraint revertida pela desconexão após o erro; não altera o esquema persistido nem contorna uma falha funcional.
- Desativação concorrente nas oito mutações, nas duas ordens: a desativação aguarda uma operação já autorizada; uma operação que aguardou a desativação confirmada é recusada. O runner observa espera real de lock em `pg_stat_activity`.
- Mesmo aluno disputando dois orientadores: uma inscrição; última vaga disputada por dois alunos: capacidade preservada.
- Banca fechando o projeto enquanto upload aguarda: upload recusado. Troca de orientação durante espera: mensagem/revisão do antigo orientador recusada.
- Envios concorrentes com a mesma chave produzem uma mensagem e uma notificação. Reuso em outro projeto e versão de projeto alheio são recusados.
- Uploads concorrentes recebem números distintos; hash duplicado e limite de dez versões são respeitados.
- Reativação permite novamente uma operação válida e preserva o histórico.

## Reprodução

Atualização integrada de **02/10/2026**: **212/212 cenários passaram**, migrações 001–035, PostgreSQL 17.11, banco sintético preservado `sgtca_test_51eee1a5190a91fb`. As 034–035 adicionam paginação por ordem estável, recibos exatos e proteção da autoria/versão/chave; o backfill preservou UUIDs/datas históricos e continuou o contador. A reaplicação pelo migrador preservou registros e validou hashes. Ver [revisão focada de mensagens](./REVISAO_FOCADA_HISTORICO_MENSAGENS.md) para achados, correções e privilégios residuais. Testes reais locais não homologam Auth/Storage ou implantação externa.

Com o usuário proprietário da instalação local, a partir da raiz do projeto:

```powershell
./database/local-postgres.ps1 start
node ./database/tests/run-local.cjs
./database/local-postgres.ps1 stop
```

Cada execução cria um banco novo, sem remover bancos anteriores. O resultado sanitizado mais recente fica em `database/tests/last-sql-test.json` (ignorado pelo Git), incluindo versão real, hashes das migrações, resultado de cada cenário e catálogo. Falha de conexão é reportada como falha geral e não como aprovação de zero testes.

## Limites

`local-platform.sql` fornece apenas a superfície mínima de `auth.uid()`, `storage.buckets` e permissões iniciais de plataforma. Não valida JWTs e não implementa Auth, PostgREST ou Storage. Nenhum `.env` real, credencial Supabase ou dado de aluno foi utilizado.

`service_role` continua com BYPASSRLS; os owners das funções são superusuários locais. A evidência confirma a barreira API-only e a lógica transacional testada, não uma arquitetura de privilégio mínimo nem políticas RLS de um Supabase implantado. A03 (arquivos), A04 (privilégios), A07 (congelamento de versão) e A08 (privacidade de pareceres) permanecem com suas pendências.

Ainda faltam integração da API com Auth/PostgREST/Storage reais em homologação, restauração completa, ensaio de carga, implantação/TLS, governança institucional e revisão crítica final. Não há nova nota global nem liberação para produção neste marco.

Homologação integrada de 01/10/2026: 192/192 cenários PostgreSQL reais locais passaram com migrações 001–032, banco sintético preservado sgtca_test_41bcffd971b019fd. Agenda e calendário têm revisões focadas independentes registradas em docs/REVISAO_FOCADA_AGENDA_BANCA.md e docs/REVISAO_FOCADA_CALENDARIO.md. A suíte da aplicação passou 321 testes após corrigir retorno BFCache. Navegador real, Auth/Storage e critérios institucionais permanecem pendentes.

Homologação integrada de 02/10/2026: **199/199 cenários passaram**, migrações 001–033, PostgreSQL 17.11, banco sintético preservado `sgtca_test_40604c84f31e2b6a`. A 033 adiciona listagem/resolução própria e alteração de tema contextual, sem remover a unicidade global histórica ou criar espaços de novas inscrições. O ensaio inclui negativas de ator/permissão/estado, grants efetivos, revogação concorrente e rollback de auditoria. Ambiguidade e vários projetos do mesmo aluno ainda não podem ser exercitados com a constraint atual. Ver [revisão focada do contexto](./REVISAO_FOCADA_CONTEXTO_PROJETO.md); Auth/Storage reais e inspeção visual permanecem pendentes.


Ensaio inicial real em 09/10/2026: 11/11 cenários focados passaram em PostgreSQL17.11, banco preservado sgtca_test_38e2f6deaa16d92a. A038 foi aplicada e passa a ser imutável. Verificados backfill determinístico/carimbos/filhos, gates sem consumo, autorização antes de recusa de intervenção, legado bloqueado, adulteração inclusiveNULL, tema ausente e reaplicação. Cobertura ampliada posterior de inscrições sem workspace e outros papéis ainda será executada na regressão integrada; esse primeiro resultado não comprova todas as áreas nem ativação automática.


## Jornada J01 — 25/10/2026

42/42 cenários focados aprovados em PostgreSQL17.11, banco preservado `sgtca_test_d3ab33a3c7ea84c1`, migrações001–041. Inclui pré-requisitos038/039, ativação040/041, reconciliação, histórico preservado, ausência de vaga adicional no backfill, idempotência, campanhas concorrentes, separação de ciclos, última vaga, vigências após espera, rollback de auditoria, adulteração/NULL/grants e ordem de tema/upload. O último caso percorre Express→serviços→gateway→PostgreSQL com papel de runtime sem superusuário/BYPASSRLS, confirmando inscrição, tema, recarga, replay e terceiro recusado. Auth e leitura de perfil próprio são sintéticos.

A injeção de estado fechado do upload foi isolada em transação revertida e confere restauração de estado, triggers e privilégios; não autoriza fechar documento sem inspeção. O teste de perfil039 recebeu subquery para converter retorno de uma coluna em JSON; o helper da barreira recebeu terminador explícito. Migrações aplicadas foram preservadas. A regressão SQL geral anterior não concluiu por falha de processo; este resultado é focal, não aprovação geral ou operacional.
