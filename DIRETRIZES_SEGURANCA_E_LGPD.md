# Diretrizes de segurança, privacidade e continuidade do SGTCA

> **Consolidação técnica em 02/11/2026.** Política vigente; diagnósticos e ensaios datados abaixo preservam seu contexto histórico. A [situação atual](./docs/ESTADO_ATUAL_SGTCA.md) distingue preparação PDF verificada, entrega oficial047 em homologação incompleta e conversão DOCX ainda desabilitada. Esta revisão documental não repetiu testes, revisou legislação nem concede conformidade legal/produção. Relatórios antigos não substituem J07.

Evidência adicional local de 03/10/2026 — consulta administrativa F04: migrações 001–036 passaram 220 cenários SQL, mais 11 focados adicionais, e a aplicação passou 371 testes Node. Consulta exige gestor global explícito e revalida autorização, com DTO mínimo e nenhuma ampliação de grants de tabela. Revisão independente corrigiu retorno BFCache e passou 11 testes de interface após o ajuste. Trata somente consultas; não comprova gestão completa de contas, proteção do último gestor, autogestão, isolamento por unidade ou serviços reais. Ver [escopo e limitações](docs/PAINEL_CONSULTA_ACESSOS.md).

**Revisão:** 10/09/2026 — versão 1.0.  
**Escopo:** aplicação principal desta raiz, API Express, Supabase Auth, PostgreSQL, Storage, páginas HTML, implantação Ubuntu e operação escolar.  
**Situação:** política de desenvolvimento e critérios de liberação; adequação técnica, operacional e jurídica ainda pendente.

## 1. Como aplicar este documento

Estas diretrizes complementam o [Plano Diretor](./PLANO_DIRETOR_SGTCA.md) e os [requisitos funcionais](./REQUISITOS_E_FEATURES_SGTCA.md). São obrigatórias para novas implementações, revisões e publicações do SGTCA. O [AGENTS.md](./AGENTS.md) orienta também os assistentes que trabalham no repositório a consultá-las.

“Deve” indica um requisito interno do projeto. Uma obrigação legal é identificada com sua fonte; limites e rotinas internos não devem ser apresentados como prazos impostos pela lei. A existência de uma regra neste arquivo não prova sua implementação. Só marcar um controle como concluído quando houver evidência reproduzível e responsável identificado.

O usuário solicitou apresentar estruturas inseguras e propostas antes de modificá-las. A proposta A02 foi aprovada em 10/09/2026 e recebeu a migração incremental `database/migrations/202609100006_active_accounts.sql`. Em 11/09/2026, 41 cenários passaram no PostgreSQL local real; integração Supabase e demais critérios de liberação permanecem pendentes. Em 11/09/2026, o usuário também aprovou os pacotes P1–P7 da [proposta de conclusão](./docs/PROPOSTA_CONCLUSAO_SISTEMA.md) para implementação e homologação locais. Essa autorização permanece válida, mas não significa que os controles estejam implementados, homologados ou liberados para produção.

O código permite avaliar controles técnicos, mas não comprova contratos, bases legais, configuração real do servidor, práticas dos funcionários ou cumprimento de toda a legislação aplicável. A escola/controlador, o responsável técnico e a assessoria jurídica devem concluir a avaliação antes do uso com dados reais. Este arquivo não é certificação de conformidade nem garantia de ausência de vulnerabilidades.

## 2. Escopo examinado e evidências

Na revisão inicial de 10/09 foram examinados a estrutura do repositório, `server.js`, os módulos de `src/`, as seis migrações então existentes, a RPC de inscrição, o bootstrap legado, os fluxos dos seis HTMLs, testes e documentos. Esse inventário é histórico: há agora 47 migrações-fonte e módulos adicionais; não equivale a uma auditoria atual integral. Foram considerados também o manifesto de dependências, exemplos de configuração e regras do Git.

Limites da revisão:

- O `.env` real não foi aberto, copiado ou utilizado. Nenhum dado de aluno foi necessário.
- `TCAmanager-main/` é uma cópia ignorada pelo Git da aplicação principal; foi inventariada, mas não auditada integralmente. Não deve entrar no pacote publicado sem revisão própria.
- Dependências instaladas não foram auditadas linha a linha. Não houve teste de intrusão em serviços externos.
- Não foram acessados o banco real, o Storage, o painel Auth, o Nginx em operação ou contratos da escola. Migrações no disco não provam que foram aplicadas.
- Já havia alterações locais no projeto antes desta revisão. Elas foram preservadas.

Verificações executadas em 10/09/2026:

| Verificação | Resultado | Limite da evidência |
| --- | --- | --- |
| `node --test "tests/*.test.js"`, Node v24.19.0 | **87 testes passaram; 0 falharam** (inclui 22 métodos e rotas A02) | Usam serviços simulados; não comprovam RLS, grants, concorrência SQL ou operação real |
| Reprodução histórica de perfil sintético com `ativo=false` em `getMyProfile`, antes de A02 | **Era aceito; API corrigida em A02** | Reprodução com cliente simulado; regressões posteriores confirmam recusa |
| 41 bytes com cabeçalho ZIP e dois nomes de entradas, sem ZIP/DOCX estruturalmente válido | **Aceitos por `validateDocumentUpload`** | Demonstra insuficiência da validação; não utiliza malware |
| Arquivos de ambiente rastreados pelo Git atual | Apenas `.env.example` encontrado | Não equivale a varredura do histórico, backups ou cópias externas |
| `pnpm audit --prod --json` | **Não verificado: consulta remota falhou (`fetch failed`)** | Não permite concluir que as dependências estejam sem vulnerabilidades; repetir com acesso ao serviço de advisories |
| Implantação, restauração e testes SQL reais | **Não verificados** | Precisam de homologação isolada e evidências operacionais |

Atualização de 11/09/2026: **41 cenários SQL passaram no PostgreSQL 17.11 local**, incluindo aplicação/reaplicação das seis migrações, catálogo efetivo, negativas sob `anon`/`authenticated` e concorrência nas duas ordens de desativação. Os 87 testes da aplicação também passaram novamente. A linha anterior sobre SQL não verificado representa a revisão inicial; ver [registro atual](./docs/HOMOLOGACAO_SQL_LOCAL.md). Auth/Storage são superfícies mínimas de teste e `service_role` continua com BYPASSRLS; implantação Supabase, menor privilégio e restauração continuam sem aceite.

## 3. Proteções existentes que devem ser preservadas

- A identidade das ações vem do token verificado por `auth.getUser`, e não de um ID de usuário enviado no corpo da requisição.
- O serviço verifica função e vínculo em diversos fluxos de aluno/professor; downloads conferem versão e projeto.
- Há CORS com lista de origens, Helmet, limitação de requisições, limites de corpo e mensagens HTTP de erro sanitizadas.
- As páginas servidas pelo Express usam uma lista explícita de arquivos. A API de configuração retorna somente parâmetros públicos.
- As migrações restringem acessos de `anon`/`authenticated`; o bucket é privado, e os objetos usam UUIDs e `upsert:false`.
- Prévia/download dos fluxos atuais entregam bytes pela API autenticada, sem URL assinada de Storage ao navegador. A entrega oficial v2 acrescentou hash integral e segunda autorização após Storage; a homologação047 ainda não terminou. URLs de Blob locais não equivalem a links públicos de Storage.
- A inscrição usa serialização de vagas e a regra de um projeto por aluno/etapa/ciclo foi entregue localmente na J01. A atualização de tema confere proprietário, contexto e estado; não reintroduzir a unicidade global legada.
- O registro de versões possui limite de quantidade, hash por projeto e numeração serializada. Mensagens têm chave de idempotência.

Estas proteções são parciais. Em particular, uma consulta com `service_role` não fica limitada pelas políticas RLS do usuário. A documentação do [Supabase sobre RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) explica essa exceção.

## 4. Riscos encontrados e propostas para decisão

**Situação transversal em 02/11:** A03/A09/A10 receberam preparação045/046, worker/limites e ensaios sintéticos locais, mas DOCX e operação completa continuam pendentes. A 047 e o serviço oficial implementam hash integral e reautorização; o último relatório SQL tem cinco grupos concluídos e falha no sexto, sem causa específica comprovada. A04/P6 permanece parcial, inclusive SELECT/REFERENCES/TRIGGER legados de `service_role` em `public.versoes_projeto`. O bloqueio do conversor após limpeza incerta só existe por instância; impedir reinício com novo claim exige controle durável antes da ativação. Bases ClamAV registradas em outubro estão vencidas nesta data. Nenhuma dessas pendências foi removida por atualizar documentos; detalhes e critérios no [estado atual](./docs/ESTADO_ATUAL_SGTCA.md) e [contrato DOCX](./docs/CONTRATO_CONVERSAO_DOCX.md).

Prioridades internas: **P0** impede exposição pública na configuração afetada; **P1** impede liberação do fluxo afetado com dados reais; **P2** deve ter tratamento planejado antes de ampliar o uso. A classificação considera impacto e condições observadas, sem afirmar que ocorreu invasão. Todos os itens abaixo estão abertos.

### A01 — P0: raiz do repositório publicada pelo exemplo de Nginx

**Evidência atualizada em 23/09/2026:** o exemplo inseguro com `root /var/www/sgtca` e `try_files` foi removido de `INSTRUCOES_DEPLOY_UBUNTU.md`. O modelo `deploy/nginx/sgtca.conf` encaminha todas as rotas ao Express em `127.0.0.1:3001`, sem diretiva de publicação estática da raiz; a aplicação preserva sua lista explícita de páginas e assets. Testes HTTP locais contra o Express real confirmam 403/404 para caminhos internos e travessia, além de páginas, assets e cabeçalhos de cache esperados. O modelo ainda não foi validado com `nginx -t`, TLS, rede ou URL externa e não comprova a configuração do servidor real; por isso A01 permanece pendente de homologação operacional.

**Risco:** se adotado assim, arquivos presentes e legíveis como código, SQL, documentação, metadados `.git` e eventualmente `.env` podem ser servidos. É um risco confirmado no exemplo, condicionado à implantação; não foi demonstrada exposição do servidor real. O Helmet do Express também não protege automaticamente HTML servido diretamente pelo Nginx. As rotas curtas e `/vendor/supabase.js` dependem do Express e não são atendidas pelo exemplo estático atual.

**Proposta preferida para o protótipo:** Nginx encaminhar as rotas da aplicação ao Express, com `SERVE_STATIC=true` explicitamente configurado e sua lista de páginas preservada, sem servir a raiz do repositório. Alternativa futura: pacote `public/` ou `dist/` contendo somente os artefatos publicados e cabeçalhos equivalentes no proxy. Não é necessário migrar para React para corrigir isto.

**Aceite:** em homologação, confirmar 403/404 e ausência de conteúdo interno para arquivos sentinela inofensivos representando `.env`, `.git/config`, SQL e código; testar login, páginas, biblioteca local, HTTPS e cabeçalhos pela URL externa. Se já existir exposição real, aplicar também o procedimento de incidente e avaliar rotação de credenciais.

### A02 — P1: desativação de conta não bloqueia todos os acessos

**Evidência:** `getProfile` em `src/services/sgtca-service.js` consulta `id,nome,email,funcao`, sem `ativo`. `authenticate` valida a sessão no Auth, mas não a situação institucional. A aceitação de perfil inativo foi reproduzida localmente.

Há uma segunda fragilidade nas RPCs: `registrar_versao_projeto` compara uma subconsulta com `<> 'aluno'`, e `enviar_mensagem_projeto` usa uma função possivelmente nula em `IF NOT (...)`. Sem usuário ativo, a expressão pode resultar em `NULL`; o bloqueio não entra como se fosse `TRUE`. Além disso, o segundo `SELECT` substitui o indicador `FOUND` do primeiro. É uma conclusão da leitura SQL, ainda sem execução em banco de teste. Ver [semântica de comparação com NULL no PostgreSQL](https://www.postgresql.org/docs/15/functions-comparison.html).

**Evidência adicional de 10/09/2026:** o agente crítico do marco de mensagens reproduziu `listStudentMessages` retornando mensagens para aluno sintético com `ativo=false`, usando o serviço real e cliente de banco simulado. A melhoria de tratamento de erros na tela não corrige essa autorização. A proposta foi aprovada pelo usuário e a API agora nega o perfil; a migração SQL cobre as RPCs, mas a execução em PostgreSQL de homologação ainda está pendente. Ver [proposta específica](./docs/PROPOSTA_BLOQUEIO_CONTAS_INATIVAS.md), [relatório crítico anterior](./docs/RELATORIO_CRITICO_MARCO_MENSAGENS.md) e [roteiro SQL de homologação](./database/tests/README_A02.md).

**Implementação A02:** a API confere `ativo === true` e função reconhecida em cada método de domínio; a próxima chamada após desativação é recusada e orientadores inativos deixam de aparecer na oferta. A migração incremental usa verificações positivas, `IS DISTINCT FROM` na reutilização de chave e locks `FOR SHARE`/`FOR UPDATE` nas identidades, vínculos e mutações de tema, banca, leitura e notificações. As verificações locais em PostgreSQL real passaram em 11/09/2026; revogação de sessões no Auth e homologação da integração Supabase ainda são pendências operacionais.

**Aceite:** tokens válidos de aluno/professor inativo não podem consultar projetos, mensagens, revisões, notificações ou gerar links; não podem escrever por API ou RPC. Testar também perfil ausente, mudança de função e revogação do orientador. URLs já assinadas podem continuar utilizáveis até expirar; não prometer revogação instantânea delas.

### A03 — P1: documentos são disponibilizados sem inspeção suficiente

**Atualização local em 26/09/2026:** a migração 019 cria estado de inspeção pendente por padrão e fila privada persistente; PDFs e DOCX novos entram em quarentena e versões existentes perdem disponibilidade até reprocessamento. A API deixou de gerar links de download/prévia sem `inspecao_estado='aprovado'` e `estado='pronto'`, e a revisão e o envio à banca recusam versões pendentes. A interface informa o bloqueio. Passaram 116 cenários SQL sintéticos e 203 testes Node. Ainda não existe worker de validação estrutural/antimalware, conclusão autorizada de tarefa, entrega por streaming autenticado nem homologação Auth/Storage; A03 permanece aberto e arquivos ficam bloqueados.

**Atualização local em 27/09/2026:** a migração 020 acrescentou conclusão transacional por posse válida, evidência limitada, rejeição e retentativa, e retirou de `service_role` a atualização direta das versões. Um núcleo Node para PDF verifica hash/tamanho, requer qpdf estrutural e ClamAV e mantém falhas bloqueadas; um orquestrador de uma tarefa usa temporário privado e descarta DOCX enquanto não houver conversão segura. Foram aprovados 121 cenários SQL sintéticos e 215 testes Node. Os testes Node usam ferramentas simuladas; qpdf/ClamAV não estão instalados neste computador. Não há adaptadores operacionais de banco/Storage, isolamento do processo do scanner, conversão DOCX nem entrega autenticada por streaming. A03 continua aberto e não há liberação de documentos reais.

**Atualização local em 28/09/2026:** adaptadores injetáveis do worker verificam login PostgreSQL exclusivo e papel transacional restrito, limitam as operações às duas RPCs de fila e leem somente o original do bucket privado `documentos-tca`, recusando objeto vazio ou acima de 15 MiB. A suíte passou com 223 testes Node no total, mas os novos testes usam clientes simulados. Não houve provisionamento do login real, execução de qpdf/ClamAV, teste de permissões efetivas, isolamento de subprocesso ou medição de memória; o SDK pode materializar o Blob completo antes do stream. A03 continua aberto, e não há liberação de documentos reais.

**Correção adicional local em 28/09/2026:** o envio deixou de apagar o objeto privado após erro de transporte, resposta sem confirmação ou outro resultado ambíguo da RPC de registro. A remoção agora depende de uma recusa SQL conhecida e identificada por código `P0001`; 19 testes específicos passaram, inclusive casos em que a mensagem do erro imita uma recusa. Ainda faltam reserva idempotente e reconciliador de objetos privados órfãos. Essa correção evita perda de um arquivo cuja versão possa ter sido confirmada, mas não conclui A03.

**Reserva e DOCX locais em 28/09/2026:** a migração 021 e a API implementam reserva idempotente antes do Storage e confirmação transacional após o upload; revogam o registro legado e `INSERT` direto de `service_role`. A suíte PostgreSQL sintética completa passou com 125 cenários e os testes Node passaram com 234 casos antes da mudança de entrega de arquivos. Um pré-validador conservador de DOCX passou cinco testes com arquivos ZIP sintéticos, mas não autoriza aprovação. Sem reconciliador, parser OOXML completo, antimalware/conversão isolados e homologação Auth/Storage, A03 permanece aberto.

**Entrega local em 28/09/2026:** URLs assinadas foram retiradas das respostas de prévia e download. Aluno e orientador obtêm bytes por endpoints autenticados que revalidam perfil, vínculo, estado aprovado e chave do objeto em cada chamada; o navegador limita a leitura e usa URL de Blob temporária. Passaram 241 testes Node e 127 cenários PostgreSQL sintéticos, com duas corridas de reserva. O SDK pode montar o Blob completo em memória. Ainda faltam auditoria transacional de download, reconciliação, homologação Auth/Storage real e inspeção/conversão operacional. A03 permanece aberto e não há evidência para liberar documentos reais.

**Autorização de leitura em 28/09/2026:** a migração 022 move a decisão de acesso aos bytes para uma RPC transacional restrita a `sgtca_api` e registra o evento de autorização junto da decisão. A API falha fechada sem gateway e consulta Storage somente após retorno válido. Passaram 246 testes Node e 133 cenários PostgreSQL sintéticos, com negativas de vínculo, estado, finalidade e rollback de auditoria. O evento não prova que os bytes foram entregues, e não substitui homologação de Auth/Storage, medição de memória nem inspeção antimalware real. A03 permanece aberto.

**Reconciliação de reservas em 28/09/2026:** a migração 023 e um runner manual separado exigem posse temporária, reserva expirada e ausência de versão confirmada antes de remover a chave exata do bucket privado. A ausência é conferida no Storage antes do atestado, e o banco agenda rechecagem para objetos tardios. Foram aprovados 253 testes Node com clientes simulados e 140 cenários SQL sintéticos, inclusive corrida com confirmação. Nenhuma remoção em Storage real foi executada; o login dedicado e a rotina operacional ainda não foram homologados. A03 continua aberto.

**DOCX no worker em 29/09/2026:** a pré-validação estrutural passou a ser executada no arquivo privado obtido pelo worker. Entrada malformada é rejeitada e arquivo que passa na etapa não recebe aprovação: continua bloqueado até antimalware, conversão e inspeção do derivado. O arquivo temporário é removido; 263 testes Node passaram, com ferramentas e Storage simulados. Isso reduz a fila de arquivos malformados, mas não encerra A03 nem autoriza documentos reais.

**Entrega da banca em 29/09/2026:** a migração 027 confere novamente membro, leitura liberada, versão exata congelada, inspeção, estado e chave interna antes de retornar metadados mínimos à API, com auditoria transacional da autorização. As rotas binárias autenticadas não expõem a chave de Storage. Passaram 160 cenários SQL sintéticos e 268 testes Node; o teste HTTP usa Storage simulado. A03 continua aberto por falta de inspeção/conversão operacional e homologação Auth/Storage real.

**Catálogo da banca em 29/09/2026:** a migração 028 restringe a listagem de projetos à concessão contextual `banca.gerenciar` e candidatos a contas ativas habilitadas naquele projeto, em páginas limitadas e sem e-mail. API e tela de coordenação preservam o ator do token; a composição continua revalidada na transação de escrita. Passaram 164 cenários SQL sintéticos completos e 5 focados após negativa adicional de escopo cruzado, além de 279 testes Node. Isso não comprova Auth/Storage reais ou liberação para uso oficial; A07 e a conclusão da banca permanecem abertos.

**Rubrica da banca em 29/09/2026:** a migração 029 exige publicação explícita de critérios configurados para permitir a segunda liberação. Rascunho usa controle otimista de versão; critérios publicados são bloqueados contra alteração direta e as decisões são auditadas. A API não devolve notas e a interface preserva entradas em conflito. Passaram 170 cenários SQL sintéticos e 287 testes Node. Não há ainda lançamento ou publicação de notas, integração Auth/Storage real nem decisão institucional de cálculo; A07 continua aberto.

**Acesso do membro em 30/09/2026:** a migração 030 descobre apenas bancas atribuídas e habilitadas; tema/versão só retornam após leitura válida. A tela usa bytes autenticados, cancela respostas inválidas e revoga Blobs temporários na limpeza da sessão. Passaram 176 cenários SQL e 299 testes Node. A [revisão focada do Astra](./docs/REVISAO_FOCADA_ACESSO_MEMBRO_BANCA.md) teve dois P2 corrigidos e relidos. Revogação não interrompe uma entrega previamente autorizada em voo; memória do SDK e Auth/Storage reais seguem sem homologação. A03/A07 permanecem abertos.

**Evidência:** `validateDocumentUpload` testa marcadores de PDF ou busca nomes em bytes de ZIP. `uploadStudentVersion` grava diretamente no bucket; `registrar_versao_projeto` marca PDF como `pronto`. `createSignedDownload` e `getVersionReview` não exigem resultado de inspeção nem recusam explicitamente estado `rejeitado`.

**Risco:** arquivos malformados, conteúdo ativo e documentos perigosos podem chegar ao leitor ou ao futuro conversor. Assinatura de arquivo e hash não são análise de segurança. Não foi demonstrada execução de código.

**Proposta:** fila no próprio PostgreSQL e worker isolado, já previstos no Plano Diretor; uma conversão simultânea inicialmente. Estados de quarentena/validação devem impedir prévia, download e publicação até aprovação. Fazer análise estrutural e antimalware; falhas ou indisponibilidade do verificador mantêm o arquivo bloqueado. Manter os limites de 15 MiB e 10 versões até decisão expressa sobre alteração. Não exige serviço externo pago nem arquitetura distribuída.

**Aceite:** arquivos inválidos, rejeitados ou pendentes nunca geram link; testar arquivos sintéticos malformados, expansão excessiva, timeout e indisponibilidade do worker. Medir memória/CPU e validar que a API continua respondendo durante o processamento.

### A04 — P1: credencial administrativa concentra o acesso da aplicação

**Evidência:** `src/infra/supabase.js` cria um único cliente administrativo utilizado em todas as operações de `src/services/sgtca-service.js`. Migrações concedem `GRANT ALL` ao papel `service_role`.

**Risco:** um erro de autorização ou comprometimento da API pode alcançar dados e operações além do usuário. RLS ativa não corrige esse acesso privilegiado. Não foi encontrado, nesta revisão, um caminho comprovado para um aluno assumir essa chave.

**Proposta:** manter a API como única porta de dados e separar acesso comum de rotinas administrativas. Avaliar papel de banco exclusivo da API, sem `BYPASSRLS`, com privilégios mínimos e operações controladas. Outra opção é contexto JWT do usuário via API, mas exige redesenhar permissões e a rede conjuntamente. Não basta trocar a chave: a migração API-only revoga os acessos de `authenticated`. Não reabrir PostgREST ao navegador para contornar esse bloqueio. Credencial de migração e privilégios administrativos ficam separados do processo comum.

**Aceite:** testar os privilégios com o papel efetivamente utilizado em produção; uma operação comum não pode ler outro projeto, alterar função, apagar auditoria ou executar DDL. Registrar os privilégios residuais indispensáveis ao Auth e Storage.

**Situação em 02/11/2026 — redução do `service_role` (P6), implementação e ensaio locais:** o serviço `src/services/sgtca-service.js` passou a receber somente `auth` (validação do token) e `storage` (bytes dos documentos) do cliente administrativo; perfil da sessão, projeto orientado, versões com revisões e notificações usam as RPCs `sgtca.consultar_perfil_sessao`, `resolver_projeto_orientado`, `listar_versoes_projeto_contextual`, `listar_notificacoes` e `marcar_notificacao_lida_ator` (migração 049, `SECURITY DEFINER`, dono `sgtca_owner`, `search_path` fixo, execução somente por `sgtca_api`, identidade apenas de `sgtca.actor_id`). `POST /api/aluno/inscrever` responde 410 `LEGACY_ENROLLMENT_REMOVED` antes da autenticação, a prontidão usa `SELECT 1` pelo gateway e o dashboard do aluno sem projeto devolve `orientadores: []` sem consulta. A migração 050 revoga de `service_role` todas as tabelas, sequências e funções de `public` e `sgtca` (inclusive o EXECUTE herdado de `PUBLIC` pelas funções de gatilho e legadas) e as ACL padrão do aplicador (e de `postgres`, se membro), mantém `USAGE` em `public` e termina com asserção que aborta se restar qualquer privilégio efetivo. O teste de fronteira em `tests/static-boundary.test.js` falha se `src/` ou `server.js` chamarem `.rpc(` ou `.from(` de tabela em cliente Supabase. A reversão exata está em `docs/rollback_050.sql` (não aplicada) e foi verificada em transação descartada contra a linha de base capturada em `.local-test-output/service-role-baseline.json`.

**Provado localmente (PostgreSQL 17 sintético, Node 24):** `database/tests/service-role-reduction-local.cjs` (24 verificações: linha de base efetiva, inventário efetivo vazio após a 050, 235 comandos de tabela e 142 chamadas de função negados a `service_role`, objetos descartáveis do aplicador sem privilégio, gatilhos disparando para papéis comuns, asserção final com 11 mutações, negativas e DTO exato das cinco RPCs e reversão exata); `production-start-local`, `document-preparations-local`, `run-official-delivery-v2-linux` (HTTP real Express/serviço/gateway/PostgreSQL com perfil e projeto orientado pelas RPCs) e `run-local` (251 cenários; aplica lista fixa de migrações até a 043 e portanto não inclui a 049/050, mantendo seus casos legados `asService` válidos para o estado anterior à 050) passaram; `pnpm check` verde com testes de contrato do serviço, do gateway (`requireActiveActor:false` apenas no perfil de sessão) e da fronteira.

**Não provado:** Storage e Auth reais (a chave secreta continua poderosa no Auth Admin API e no Storage, e o worker documental pode usar a mesma chave); Studio e demais clientes da plataforma; ACL padrão `FOR ROLE supabase_admin` do Supabase hospedado (o aplicador não é membro; a 050 as deixa e emite aviso; o ensaio só prova que permanecem sem derrubar a migração); a linha de base de homologação/produção, que deve ser capturada antes da aplicação (consulta registrada no harness) e depende de nova aprovação do usuário; BYPASSRLS de `service_role` é atributo da plataforma e não foi alterado. Funções novas criadas sem `REVOKE ALL ... FROM PUBLIC` herdam EXECUTE de `PUBLIC`, inclusive para `service_role`: o padrão de migração do projeto continua obrigatório. Professor sem atribuição contextual `projeto.orientado.acessar` perde o acesso a versões e mensagens do projeto (mais restritivo que antes). O risco A04 fica **reduzido localmente, não encerrado**.

**Risco residual da 049 — `GRANT SELECT (email) ON public.usuarios TO sgtca_owner` (A04/LGPD, minimização):** `consultar_perfil_sessao` precisa devolver o e-mail do ator e a política legada de `usuarios` para o dono é ampla; portanto o dono `sgtca_owner` passa a poder ler a coluna `email` (dado pessoal) de **todos** os usuários, e toda função `SECURITY DEFINER` do dono, atual ou futura, herda essa leitura. A contenção hoje é: a função filtra por `sgtca._ator_configurado()`, `search_path` é fixo, EXECUTE é restrito a `sgtca_api` e o harness `service-role-reduction-local.cjs` confere que nenhum outro papel (inclusive `service_role`, `anon`, `authenticated`, worker e manutenção) lê a coluna e que apenas funções de uma lista fechada do dono citam `email`. Alternativa avaliada e **não adotada**: função auxiliar de outro dono com concessão mínima. Exigiria um novo papel de banco (objeto de cluster, `CREATE ROLE` fora do alcance de migrações no Supabase hospedado, ajuste do provisionamento e das ACL de plataforma) e não elimina o risco, apenas o desloca para a nova função; o custo operacional e de regressão supera o ganho nesta fase. Decisão a revisar antes da produção: (a) exigir revisão de segurança para toda nova função do dono que leia `usuarios`; (b) reavaliar o papel auxiliar quando houver provisionamento de papéis no ambiente hospedado; (c) registrar no RIPD que o e-mail é lido por funções internas apenas para o próprio titular.

### A05 — P1: sessão persistida em JavaScript e CSP permissiva

**Evidência histórica:** os HTMLs usavam `persistSession:true` e scripts inline; `src/app.js` permitia `'unsafe-inline'` em `scriptSrc`.

**Atualização local de 24/09/2026:** os oito blocos de script das sete páginas principais foram extraídos para assets locais explicitamente servidos. A política de scripts passou a `script-src 'self'`, preservando temporariamente os estilos inline. Testes HTTP conferem o cabeçalho e a entrega dos assets; testes de sintaxe e de comportamento simulado passaram. Ainda não houve confirmação desta alteração em navegador real nesta sessão. A sessão continua acessível ao JavaScript: cookies protegidos, CSRF, renovação e logout no backend permanecem pendentes. A05 está parcialmente tratado, não encerrado.

**Risco:** uma futura falha de injeção de script pode comprometer a sessão acessível ao navegador. Não foi comprovado XSS nesta revisão; uso de `innerHTML` isoladamente não prova uma vulnerabilidade.

**Proposta em etapas:** extrair scripts para arquivos próprios, usar APIs de texto para conteúdo não confiável e restringir CSP com arquivos da origem, hashes ou nonces. Avaliar a migração de sessão para cookies `HttpOnly`, `Secure`, `SameSite`, prevista no Plano Diretor; ela deve incluir proteção CSRF, renovação e logout. Não aplicar apenas os cookies sem esses controles.

**Aceite:** carga de teste em nome, tema, mensagem, nome de arquivo e parecer permanece texto; scripts não autorizados são bloqueados; login, renovação, recuperação e logout continuam funcionando. Se houver cookies, chamadas mutáveis de origem indevida falham.

### A06 — P1: auditoria de negócio ainda não é produzida pelo fluxo principal

**Evidência:** `eventos_auditoria` existe na migração de fundação, mas não foram encontradas gravações nessa tabela nos serviços/RPCs examinados. Há `GRANT ALL` ao papel de serviço. Logs HTTP registram rota e status, não substituindo autoria e histórico da ação acadêmica.

**Proposta:** inserir eventos mínimos na mesma transação das mutações críticas; usar trilha que a credencial comum não possa atualizar/apagar e cópia protegida fora da máquina. Para downloads/exportações, registrar autorização/entrega sem copiar documento ou URL assinada. Uma tabela chamada “auditoria” não basta.

**Aceite:** matrícula, troca de papel/vínculo, desativação, transição, conclusão de revisão, descarte e exportação produzem ator, ação, recurso, horário e resultado; falha na auditoria obrigatória impede a mutação ou garante registro transacional para entrega posterior. A credencial de aplicação não apaga eventos.

### A07 — P1: concorrência entre upload e envio à banca; congelamento incompleto

**Evidência:** `registrar_versao_projeto` lê o estado antes de adquirir um advisory lock apenas de versões. `sendProjectToBoard` altera o estado do projeto, sem participar desse lock e sem escolher/congelar uma versão em transação. O campo `congelada_banca` existe, mas esse método não o altera.

**Risco inferido:** uma corrida pode admitir versão após a decisão de envio; a banca ainda não possui garantia técnica de qual documento foi congelado. O cenário não foi reproduzido em PostgreSQL real.

**Proposta:** reservar versão e enviar à banca por operações transacionais que compartilhem bloqueio da linha do projeto, revalidando estado e vínculos sob o bloqueio. Associar explicitamente a versão aprovada e inspecionada e registrar hash/ator/evento. Testar inscrição concorrente preservando os limites já existentes.

**Aceite:** corrida entre upload, envio e troca de orientador tem resultado consistente; jamais muda a versão de uma banca já congelada. Para o fluxo futuro, testar separadamente liberação de leitura, janela de avaliação e publicação dos resultados.

**Evidência local em 29/09/2026:** as migrações 024/025 criam composição de três membros distintos e envio transacional com versão pronta e inspecionada, compartilhando lock de upload e revalidando orientador, membros e estado. A API deixou de chamar o envio legado, cuja execução por `service_role` foi revogada. A suíte PostgreSQL sintética passou em 149/149 cenários, incluindo corridas com confirmação de upload e troca de orientador; 259 testes Node passaram. A concessão `banca.gerenciar` continua dependente de decisão explícita. A07 está mitigado para este fluxo local, mas não encerrado: faltam as duas liberações, avaliações, publicação, integração Auth/Storage e ensaio operacional antes de uso oficial.

**Gate da banca em 29/09/2026:** a migração 026 separa as liberações de leitura e avaliação e exige janela finita para a segunda. As decisões e autorizações de gate são auditadas na transação; o membro precisa estar ativo, atribuído à banca específica e habilitado, e a versão congelada precisa permanecer aprovada. Os 158 cenários PostgreSQL sintéticos incluíram acesso externo, revogação e corrida. A API de configuração passou em 265 testes Node totais. Esse gate não fornece bytes nem autoriza gravação de nota; rubrica, entrega privada da banca e integração externa ainda precisam ser implementadas e verificadas. A07 permanece parcialmente mitigado.

### A08 — P1: rascunho de parecer chega ao aluno e conclusão pode ser sobrescrita

**Evidência:** `VERSION_PUBLIC_FIELDS`, `listVersions` e `getVersionReview` incluem o parecer sem filtrar `concluida`. `revisao_versao.html` exibe `parecer` sempre que existir. `salvar_revisao_versao` permite atualizar parecer concluído ou retorná-lo a rascunho sem preservar uma versão anterior.

**Proposta para avaliação do usuário:** tornar rascunho privado do orientador, publicar apenas mediante conclusão e manter histórico de alterações posteriores. Se a intenção pedagógica for edição compartilhada, definir isso explicitamente e dar nomes coerentes ao fluxo; não chamar de rascunho privado algo enviado ao aluno. Parecer de orientação e nota de banca têm regras diferentes.

**Aceite:** a resposta HTTP do aluno omite o conteúdo não publicado; ocultar na tela é insuficiente. Correções de conteúdo já concluído preservam autoria, instante, justificativa e versão anterior.

**Evidência adicional A08/P2 — 28/10/2026:** as migrações 042/043 e a API oferecem leitura e gravação de pareceres pelo contexto do projeto. A escrita revalida ator, vínculo, permissão, inspeção e congelamento após esperas; preserva o núcleo de histórico/publicação/idempotência da 007 e recusa assumir rascunho alheio. Entradas legadas foram revogadas do runtime. Passaram 462 testes Node e 63 cenários PostgreSQL locais, incluindo concorrência e revogação; ver [evidências e limites](docs/QUADRO_DESENVOLVIMENTO.md). Isso complementa os controles de pareceres, sem declarar encerramento de todos os riscos ou homologação de Auth/Storage/produção.

### A09 — P2: inconsistências de configuração e integração

**Atualização de implementação local:** validação integral de configuração, limite máximo de 15 MiB e exigência de HTTPS público em produção foram implementados, com 17 testes de configuração passando em 11/09/2026. HTTP interno foi limitado a loopback ou IPv4 privado literal. Ver [escopo e incompatibilidades](./docs/CONFIGURACAO_VALIDADA.md). A integração externa de documentos e a configuração efetiva de produção continuam pendentes; a evidência histórica abaixo descreve o estado anterior.

**Evidência:** `MAX_UPLOAD_BYTES` aceita até 25 MiB, enquanto tabela/bucket limitam 15 MiB e a tela usa 15 MiB. `parseInt` em `src/config.js` aceita prefixos numéricos de valores malformados. URLs HTTP públicas não são recusadas em produção. O guia bloqueia todo `/storage/v1/`, mas o navegador recebe URLs assinadas que precisam alcançar o Storage, potencialmente ainda com endereço interno.

**Proposta:** validar integralmente os valores numéricos e as URLs, rejeitar credenciais embutidas em URL e exigir HTTPS nos endereços públicos de produção; permitir HTTP interno apenas em rede privada explicitamente prevista. Alinhar limite entre tela, API, banco, bucket e proxy. Decidir entre entrega de arquivo pela API autenticada ou exposição estrita da rota de objeto assinado; não liberar toda a API de Storage. Testar o endereço assinado externo, sem substituição improvisada de URLs no cliente.

**Aceite:** configuração inválida impede inicialização; uploads no limite se comportam igualmente em todas as camadas; prévia e download funcionam externamente, e listagem/escrita direta continuam proibidas.

### A10 — P2: consumo de recursos e falhas parciais precisam de recuperação

**Evidência:** `express.raw` recebe todo arquivo em memória; limitadores atuais usam IP e armazenamento padrão em memória. Limites de login no Auth não foram verificados. Se a RPC falha após upload, há tentativa de remoção, mas o resultado dessa remoção não é conferido. A limpeza também não é garantida se o processo cair entre Storage e banco.

**Proposta:** limites por identidade e operação após autenticação, além de IP; quota total por projeto e de armazenamento, controle de uploads simultâneos e reconciliação de objetos órfãos com período de segurança. Para a escala atual, começar com limites locais e um único processo; compartilhar contadores somente quando houver mais instâncias. Não bloquear uma escola inteira por alunos que compartilham o mesmo IP. Adotar streaming se as medidas de concorrência demonstrarem necessidade.

**Aceite:** simular falhas de banco/Storage e reinício sem perder arquivo confirmado; limpar só objetos comprovadamente órfãos. Medir os picos planejados de inscrição e upload, preservando memória e disponibilidade.

### A11 — P2: contratos duplicados e plataforma sem restrição de suporte

**Atualização de implementação local:** as rotas duplicadas foram removidas e a [central de notificações](./docs/CENTRAL_NOTIFICACOES.md) passou a ter paginação e contagem total por conta. O lockfile usa `qs@6.16.0` e a auditoria npm de produção retornou zero avisos em 11/09/2026, conforme [registro de dependências](./docs/CONFIGURACAO_VALIDADA.md). Isso não comprova ausência de vulnerabilidades. A restrição de runtime e a homologação externa permanecem pendentes.

**Evidência:** `src/routes/session.js` declara três vezes `GET /notifications` e duas vezes `PATCH /notifications/:notificationId/read`, com formatos diferentes. Só o primeiro handler que responde é efetivamente usado. `package.json` e o guia aceitam Node `>=20`; a linha 20 já consta como encerrada na [tabela oficial de versões](https://nodejs.org/en/about/previous-releases).

**Proposta:** manter uma definição por rota, contrato de resposta único e testes de integração. Fixar uma linha LTS suportada e a política de atualização, alinhando documentação, ambiente e automação. O ambiente local desta revisão usa Node 24.19.0; isso não comprova a versão implantada.

**Aceite:** notificações têm contrato único e teste do limite/paginação/contagem; construção e implantação recusam runtime fora do suporte definido. Avaliar também os limites máximos de listagens e a contagem total de não lidas, hoje calculada apenas sobre a página retornada.

### A12 — P1: governança e liberação não possuem evidência suficiente

**Evidência:** não foram encontrados, nos arquivos examinados, inventário de tratamento aprovado, política final de retenção, procedimento operacional de direitos dos titulares, prova de restauração ou configuração de CI que execute e imponha todos os controles desta política. Parte dos documentos descreve como futuras funcionalidades que já têm implementação parcial.

**Proposta:** designar responsáveis reais, preencher a seção 6 e usar a seção 10 em cada liberação; implementar automação de revisão e testes depois de escolhida a plataforma de colaboração. Manter o estado real das funcionalidades nos documentos. Ausência de evidência no repositório não prova ausência desses processos na escola: solicitar comprovação restrita ao responsável.

**Aceite:** responsáveis e evidências preenchidos; controles críticos aprovados em homologação; obrigações legais avaliadas conforme o público e a instituição. Até lá, a política recomenda restringir a validação a dados sintéticos.

## 5. Regras técnicas obrigatórias

### SEG-01 — Identidade e autorização

1. Negar por padrão: token inválido, perfil ausente/inativo, função desconhecida, vínculo revogado ou estado não permitido não autorizam acesso.
2. A API deve validar ator, ação, recurso, instituição/ciclo quando existentes e janela de acesso em **cada** chamada, inclusive listagem, contagem, pesquisa, notificações, prévia, download e exportação.
3. Nunca aceitar do cliente função, proprietário, remetente, autor de nota, estado final ou caminho de Storage como fonte de autoridade. Campos extras não podem chegar automaticamente a uma escrita no banco.
4. Centralizar políticas de acesso reutilizáveis no backend, preservando verificações transacionais nas mutações. O modelo de navegação ajuda a interface; não substitui autorização.
5. Quando houver múltiplas funções, definir precedência dos bloqueios e vínculos contextuais; ser professor/admin não concede automaticamente acesso a todas as mensagens, notas e bancas. Não liberar funcionalidades futuras por papel genérico.
6. Contas administrativas devem ser individuais, usar MFA e privilégio temporário quando possível. Revisar desligamento, mudança de função e recuperação de conta; não depender apenas do logout do navegador.

### SEG-02 — Banco, SQL e integridade

1. Toda migração nova deve declarar permissões de tabelas, sequências, views e funções e testar o papel executor. Manter acesso direto do navegador a dados de domínio proibido.
2. Funções `SECURITY DEFINER` devem ter dono com privilégio mínimo, `search_path` seguro, objetos qualificados e execução revogada de `PUBLIC`. Schemas usados na resolução não podem aceitar criação de objetos por papéis não confiáveis.
3. Não construir SQL por concatenação de entradas. Rejeitar identidade nula explicitamente e não usar comparações com `NULL` como validação de autorização.
4. Garantir no banco relações, unicidade, limites, sequência de estados e concorrência. Estado/vínculo conferido antes de uma espera deve ser revalidado sob o bloqueio usado pela mutação.
5. Nunca aplicar `sgtca_infraestrutura.sql` sobre banco com dados. Criar migrações incrementais novas, validar homologação e recuperação; não reescrever silenciosamente migrações já aplicadas.
6. Não usar `CASCADE`, truncamento ou exclusão de conta como atalho para retenção. Enumerar dependências, versões, avaliações, arquivos e evidências antes do descarte autorizado.
7. `senha_hash` é legado: não alimentar, retornar ou copiar. Sua remoção ou expurgo exige inventário e migração específica; não presumir que esteja vazio.

### SEG-03 — Sessões, navegador e HTTP

1. HTTPS em todos os endereços públicos. Restringir portas internas, origens CORS e confiança no proxy; CORS não autentica usuários nem impede clientes HTTP diretos.
2. Aplicar a política de cabeçalhos também na camada que realmente entrega HTML. Evitar scripts inline não controlados; manter enquadramento, tipos de conteúdo, política de referência e cache sob teste.
3. Tratar nomes, mensagens, temas, pareceres e nomes de arquivo como texto. Se houver HTML/Markdown rico, usar sanitização adequada e lista de elementos permitidos. Não usar `eval` ou templates executáveis com conteúdo de usuário.
4. Não colocar tokens, senhas ou chaves em URLs, logs, analytics ou mensagens. URLs assinadas não devem ser guardadas como localização permanente do documento.
5. Respostas privadas e links temporários devem usar `Cache-Control: no-store`; configurar proxies/CDNs para não compartilhar respostas autenticadas entre usuários.
6. Na adoção de cookies de sessão, exigir `HttpOnly`, `Secure`, `SameSite`, proteção CSRF e validação de origem em ações mutáveis. Invalidar sessões no fluxo de revogação e testar a renovação concorrente.
7. Mensagens de login/recuperação não devem permitir enumeração de contas. Verificar rate limiting também no serviço Auth público, fora da API Express.

### SEG-04 — Arquivos, conversão e disponibilidade

1. Exigir tipo/extensão permitidos, tamanho limitado e estrutura efetivamente válida. Antimalware complementa essas verificações e não é prova absoluta de inocuidade.
2. Toda entrada deve ficar em quarentena privada. Apenas arquivos aprovados podem gerar prévia, download ou versão de banca; não liberar em caso de erro do verificador.
3. Validar ZIP/DOCX com limites de entradas, bytes descompactados e tempo; rejeitar traversal, arquivos criptografados não inspecionáveis, macros/componentes ativos proibidos e relacionamentos externos perigosos. Desativar entidades externas e DTD nos parsers XML.
4. Inspecionar PDF com ferramenta mantida; tratar conteúdo ativo, anexos e recursos externos conforme política explícita. A prévia deve usar renderizador atualizado e isolamento adequado à origem.
5. Converter em worker sem privilégios, sem credenciais administrativas e sem acesso de rede durante a conversão, com limites de memória, CPU, processos, disco temporário e tempo. Não interpolar nome fornecido pelo aluno em comandos do sistema.
6. Manter quota total, limite de simultaneidade, backpressure da fila e limpeza segura de temporários. Uma tarefa inválida não pode travar os demais alunos.
7. Usar nomes internos aleatórios; registrar hash para integridade e deduplicar apenas no escopo autorizado. Hash e UUID continuam vinculáveis e não tornam dados anônimos.
8. Revalidar autorização e resultado da inspeção antes de cada link. Definir duração, cache e estratégia de revogação; acesso por URL assinada permanece possível a quem obtiver a URL enquanto válida.
9. Recuperar falhas parciais Storage/banco com idempotência, estado persistido e reconciliação. Não apagar arquivos apenas porque não apareceram numa consulta incompleta ou temporariamente indisponível.

Referência técnica complementar: [OWASP — segurança de upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html). Os limites de capacidade e o worker único decorrem do Plano Diretor do SGTCA.

### SEG-05 — Sigilo acadêmico e regras de negócio

1. Separar workspace privado, material congelado da banca e acervo institucional publicado. Permissão de acervo não alcança mensagens, rascunhos, versões intermediárias ou notas privadas.
2. Implementar duas liberações da banca no servidor: leitura e avaliação. Conferir membro ativo, versão, horário e estado mesmo em chamadas feitas fora da tela.
3. Proteger rascunhos e avaliações individuais; publicar somente no momento autorizado. Guardar alterações administrativas como novos eventos, sem sobrescrever autoria.
4. Exportações exigem escopo por finalidade, colunas mínimas, quota, expiração, armazenamento privado e auditoria. Em CSV/XLSX, prevenir fórmulas injetadas em células controladas por usuário.
5. Notificações devem transportar o mínimo necessário; evitar reproduzir conteúdo confidencial de mensagens ou nomes pessoais em canais externos e telas compartilhadas. Revalidar acesso ao abrir o destino.
6. IA, serviços de plágio e webhooks futuros ficam fora do fluxo até avaliação de segurança e privacidade. Se adotados, verificar assinatura, replay, idempotência e saída de dados; conteúdo de documentos não pode instruir ferramentas ou autorizar operações.

## 6. LGPD e demais obrigações: decisões e registros necessários

### 6.1 Referência legal e enquadramento

A [LGPD, Lei 13.709/2018](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm) exige finalidade e base legal adequadas, necessidade, transparência, segurança e prestação de contas. Documentar operações (art. 37), hipóteses de tratamento (arts. 7 e 11), retenção/exceções (arts. 15 e 16), direitos (art. 18) e eventual RIPD (art. 38). Consentimento não é base universal. Dados acadêmicos não são todos sensíveis por definição; documentos podem revelar categorias sensíveis. Confirmação/acesso têm resposta simplificada imediata ou declaração completa em até 15 dias, nos termos do art. 19; não aplicar esse prazo indiscriminadamente a todos os direitos. Estes pontos precisam de enquadramento jurídico concreto.

| Norma/tema | Ação necessária para o SGTCA |
| --- | --- |
| [Enunciado ANPD 1/2023 — menores](https://www.gov.br/anpd/pt-br/assuntos/noticias/anpd-divulga-enunciado-sobre-o-tratamento-de-dados-pessoais-de-criancas-e-adolescentes) | Avaliar o melhor interesse em cada finalidade; podem ser utilizadas as hipóteses dos arts. 7 ou 11, conforme o caso. Quando o fundamento for consentimento para criança, observar os requisitos específicos de responsabilidade parental e verificação. Não presumir consentimento obrigatório em todo tratamento escolar |
| [Estatuto Digital da Criança e do Adolescente, Lei 15.211/2025](https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2025/lei/l15211.htm), vigente desde 17/03/2026, e [Decreto 12.880/2026](https://planalto.gov.br/ccivil_03/_ato2023-2026/2026/decreto/d12880.htm) | O uso escolar por menores torna o enquadramento prioritário. Avaliar deveres proporcionais de proteção por padrão, prevenção de abuso no canal de mensagens, informação acessível, mecanismos de denúncia e demais exigências pertinentes; não presumir dispensa por ser um sistema interno. Formalizar a análise jurídica e das regulamentações aplicáveis |
| [Atuação do encarregado — ANPD](https://www.gov.br/anpd/pt-br/assuntos/noticias/anpd-lanca-guia-sobre-atuacao-do-encarregado), Resolução 18/2024 | Formalizar indicação e canal público de contato quando exigidos; registrar substituto e atribuições. Eventual dispensa depende de enquadramento documentado, não do número de usuários |
| [Transferências internacionais — Resolução ANPD 19/2024](https://www.gov.br/anpd/pt-br/acesso-a-informacao/institucional/atos-normativos/regulamentacoes_anpd/resolucao-cd-anpd-no-19-de-23-de-agosto-de-2024) | Inventariar região de hospedagem, backup, suporte remoto e suboperadores; documentar mecanismo jurídico aplicável e instrumentos exigidos. Self-hosting não elimina transferências por e-mail, suporte ou integrações |
| [Marco Civil da Internet, Lei 12.965/2014, art. 15](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2014/lei/l12965.htm) | Avaliar se o operador da aplicação se enquadra na obrigação de guardar registros de acesso por seis meses, sob sigilo. Não transformar esse prazo em retenção universal de documentos/mensagens; avaliar preservações legais específicas |
| Normas educacionais, proteção da criança, direitos autorais, acessibilidade, relações de consumo e regras locais da instituição | A assessoria jurídica deve identificar as normas efetivamente aplicáveis, considerando escola pública/privada, localidade, idades e uso do acervo. Anexar referência oficial, obrigação, responsável e evidência; esta revisão não declara esse levantamento concluído |

### 6.2 Inventário inicial a completar pelo controlador

Este é um mapa técnico inicial, não um registro de tratamento aprovado. Para **cada linha**, preencher finalidade, base legal e justificativa, categorias/faixa etária dos titulares, responsáveis, fornecedores/países, volume, acesso, prazo/evento de retenção, descarte e referência à evidência. Não inserir dados reais de alunos neste arquivo.

| Conjunto identificado | Local/fluxo | Restrição inicial | Decisões pendentes |
| --- | --- | --- | --- |
| Conta e credenciais | Supabase Auth; `usuarios` | Senhas exclusivamente no Auth; função e situação decididas no servidor | Quem convida, política de inativação e retenção, MFA, recuperação |
| Nome, e-mail e vínculos | `usuarios`, `vagas_orientacao`, `projetos_tca` | Próprio titular e equipe com necessidade funcional | Finalidade por campo; necessidade do e-mail em listagens; base legal |
| Projetos e versões | `projetos_tca`, `versoes_projeto`, Storage; `historico_versoes` legado | Projeto do aluno e orientação correspondente | Conteúdo potencialmente sensível, prazo por fase, descarte de originais e conversões |
| Pareceres, mensagens e leitura | `revisoes_versao`, `mensagens_projeto`, `leituras_canal` | Participantes atuais autorizados; rascunhos conforme decisão A08 | Visibilidade, retenção, transferência de orientação e atendimento a denúncias |
| Notificações | `notificacoes` | Destinatário, com acesso ao recurso revalidado | Minimizar trechos copiados; expiração e destino das cópias |
| Banca e acervo | `avaliacoes_banca` e módulos planejados | Membro atribuído e liberação; acervo somente versão publicável | Guarda acadêmica, publicação, autoria/licença, retirada e efeitos sobre notas |
| Auditoria, logs e backups | `eventos_auditoria`, API, proxy, Auth, cópias externas | Equipe operacional autorizada; acesso auditado | Prazos por tipo, obrigações de preservação, localização, chaves e restauração |

### 6.3 Procedimentos internos de privacidade

1. Antes do piloto, identificar nominalmente controlador, operadores, responsável técnico e encarregado/canal aplicável. A escola é candidata a controladora; confirmar pelas decisões efetivamente tomadas e pelos contratos.
2. Publicar aviso de privacidade claro e apropriado às idades atendidas: o que é usado, para quê, compartilhamentos, conservação, direitos e contato. Informar mudanças relevantes; não usar um checkbox genérico para legitimar todas as finalidades.
3. Não coletar CPF, biometria, documentos de identidade, endereço ou justificativas médicas sem necessidade específica aprovada. Verificar idade/responsável de forma proporcional, aproveitando dados escolares já validados quando cabível.
4. Manter canal acessível para pedidos, protocolo, responsável e rastreamento de prazo. Verificar identidade e representação sem exigir documentos excessivos. A entrega deve ocorrer em canal privado, sem dados de terceiros.
5. Ter fluxo de confirmação/acesso, correção, oposição/revogação quando cabíveis, revisão de decisões automatizadas e análise de bloqueio/eliminação. Não apagar registros de terceiros ou provas acadêmicas automaticamente a partir de um pedido.
6. Manter tabela de retenção por categoria e finalidade com evento inicial, prazo, fundamento, suspensão por preservação legal e método de eliminação/anonimização. Prazos sugeridos em planos anteriores continuam pendentes de validação.
7. Descarte deve abranger banco, objetos, PDFs derivados, índices, exportações, notificações e caches. Backups devem expirar conforme calendário aprovado; numa restauração, reaplicar restrições/desativações e descartes registrados antes de reabrir acesso.
8. Firmar instrumentos com fornecedores prevendo escopo, segurança, subcontratação, incidentes, devolução/descarte e transferência internacional quando aplicável. Não enviar trabalhos a serviços externos de IA sem decisão jurídica e institucional prévia.
9. Avaliar risco de menores, conteúdo sensível, monitoramento e ferramentas automatizadas; documentar a necessidade de RIPD e produzi-lo quando exigido ou definido pela governança. Não tratar pseudonimização como anonimização.

## 7. Proteção contra falhas internas e abuso de funcionários

- Separar quem concede acesso, quem desenvolve/publica, quem administra banco e quem revisa a auditoria. Na equipe pequena, usar ao menos revisão por outra pessoa em concessões de privilégio, exportações amplas e operações destrutivas.
- Proibir contas compartilhadas e uso de contas administrativas para tarefas cotidianas. Acesso excepcional a dados de aluno exige finalidade, escopo, duração e registro; acesso emergencial deve expirar e ser revisado.
- Revogar acesso em desligamento e mudança de função nos sistemas relacionados: aplicação, Auth, servidor, banco, backups, Git e fornecedores. Conferir sessões existentes e arquivos exportados.
- Manter produção separada de desenvolvimento/homologação e credenciais diferentes. Usar dados sintéticos; cópia de produção para suporte só por procedimento específico com minimização e autorização institucional.
- Treinar funcionários contra phishing, compartilhamento indevido, instalação de programas não autorizados e encaminhamento de documentos a contas pessoais. Dispositivos de trabalho devem ter bloqueio de tela, atualização e proteção de disco.
- Não colocar segredos ou dados pessoais em commits, issues, screenshots, prompts de IA ou evidências de teste. Revisar também histórico e artefatos com ferramenta apropriada, sem imprimir valores encontrados.
- Usar cofre de segredos ou arquivo de ambiente fora da área pública com permissão mínima. Rotacionar em suspeita de exposição e desligamentos pertinentes; limpar o arquivo do Git não revoga uma chave.
- Logs devem usar códigos e campos permitidos: não registrar cabeçalho Authorization, cookies, corpos, conteúdo acadêmico, URL assinada ou erro bruto de dependência sem sanitização. Rotas e identificadores também podem ser dados vinculáveis e precisam de retenção definida.
- Alertar sobre exportações em massa, mudanças de função, falhas de autorização, desativação de auditoria e remoção de backups. Guardar evidências fora do alcance da credencial comprometida.

## 8. Operação, dependências e recuperação

1. Rodar a API sem root, com rede privada para banco/administração e limites de processo. Manter o conjunto pequeno de serviços previsto no Plano Diretor; usar fila PostgreSQL antes de adicionar infraestrutura desnecessária.
2. Definir versão LTS suportada de Node e versões mantidas de PostgreSQL, Supabase, Nginx, sistema operacional, renderizadores e antivírus. Registrar versão implantada e responsável por atualização.
3. Instalar com lockfile congelado; revisar origem, scripts de instalação e alterações transitivas. Não atualizar automaticamente tudo para resolver um alerta sem avaliar compatibilidade.
4. Executar auditoria de dependências com fonte de advisories atualizada e varredura de segredos no código/histórico/artefato. A indisponibilidade do scanner deve ficar como “não verificado”, nunca “sem vulnerabilidades”. Não executar correção automática que altere dependências sem revisão.
5. Configurar alertas de disponibilidade, erros, disco, memória, conexões, fila, certificados e backups. Definir responsável e resposta; apenas coletar métricas não resolve falhas.
6. Backup deve cobrir banco, arquivos do Storage, configurações necessárias e material de recuperação de chaves protegido separadamente. Criptografar, manter cópia fora do servidor e restringir a capacidade da credencial de produção de apagar todas as cópias.
7. Validar restauração completa em ambiente isolado, inclusive Auth, vínculo documento/metadados e permissões. Registrar tempo, data, resultado e responsável. Proposta operacional: teste trimestral e antes de períodos críticos; a direção deve confirmar metas de perda máxima de dados (RPO) e tempo de retorno (RTO) já sugeridas no Plano Diretor.
8. Em deploy, validar migrações e compatibilidade, health checks e rollback/recuperação; encerrar requisições com prazo controlado em reinícios. Não fazer retry ilimitado nem reinício contínuo quando a dependência está indisponível.
9. Antes das inscrições, medir o cenário previsto de aproximadamente 200 tentativas concorrentes, incluindo escola sob IP compartilhado e falhas parciais. Limites de arquivo e workers devem ser compatíveis com 4 vCPU/16 GB e armazenamento planejado, a confirmar por medição.

## 9. Resposta a incidentes

Um incidente inclui vazamento, leitura indevida, alteração de notas, ransomware, perda de dados, indisponibilidade relevante e abuso interno. A equipe deve conhecer responsável primário, substituto e canal interno **antes** do uso com dados reais; contatos ainda precisam ser preenchidos pela instituição.

1. Registrar descoberta e horário em que o controlador soube que dados pessoais foram afetados; preservar logs e evidências sob acesso restrito. Evitar copiar o conteúdo vazado desnecessariamente.
2. Conter o fluxo afetado, isolar componentes e revogar credenciais conforme o caso, preservando provas. Não apagar logs, formatar sistemas ou restaurar cegamente a máquina comprometida.
3. Avaliar confidencialidade, integridade e disponibilidade; titulares/categorias atingidas, duração, alcance, risco, menores e dados sensíveis. Envolver direção, responsável técnico e encarregado/jurídico imediatamente. Como meta interna, iniciar triagem no mesmo dia e escalar incidente crítico sem espera por reunião.
4. Quando houver risco ou dano relevante, cabe ao controlador comunicar à ANPD e aos titulares, em regra em **três dias úteis** contados do conhecimento de que o incidente afetou dados pessoais, ressalvada legislação específica. Se necessário, fundamentar comunicação preliminar e complementar as informações à ANPD em **vinte dias úteis a partir da comunicação**. Confirmar requisitos e eventual regime especial com o jurídico; não presumir prazo em dobro por a escola ser pequena. Fonte: [orientações oficiais da ANPD para comunicação de incidentes](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis).
5. Registrar também a justificativa quando o incidente não for comunicado. Manter os registros de incidentes com dados pessoais por ao menos **cinco anos**, segundo o regulamento; isso não define a retenção de todos os logs do sistema. Fonte: [ANPD — Regulamento de Comunicação de Incidente de Segurança](https://www.gov.br/anpd/pt-br/assuntos/noticias/anpd-aprova-o-regulamento-de-comunicacao-de-incidente-de-seguranca).
6. Corrigir a causa, testar recuperação em ambiente isolado, revalidar permissões e voltar ao serviço de forma controlada. Registrar lições, tarefas, responsáveis e evidência de prevenção de recorrência; não declarar incidente encerrado só porque a API voltou a responder.

## 10. Como exigir o cumprimento antes de cada liberação

### 10.1 Estado atual da imposição

`AGENTS.md` e este documento orientam o trabalho no repositório. **Não existe, nesta entrega, um bloqueio automático de implantação ou uma auditoria operacional contínua.** O responsável pela liberação deve aplicar o checklist abaixo e registrar evidências. A implementação de CI, proteção de branch e permissões do ambiente deve ser uma tarefa específica na plataforma escolhida, sem presumir que estejam ativas.

Nenhum item P0/P1 aplicável ao fluxo pode ser considerado resolvido só por haver uma proposta ou teste simulado. Até haver evidência, não liberar o fluxo afetado com dados reais. A indisponibilidade de um verificador deve produzir pendência explícita; nunca remover testes ou ampliar privilégios para obter um resultado verde.

### 10.2 Matriz mínima de verificação

| Controle | Casos obrigatórios | Evidência de aceite | Responsável pela execução |
| --- | --- | --- | --- |
| Autorização | Dois alunos, dois professores, perfil ausente/inativo, vínculo removido, versão de outro projeto, notificação de terceiro | Testes da API e do serviço, com permissão positiva e negativa; verificar ausência de retorno/escrita indevida | Desenvolvimento |
| Banco e RPC | Papéis `anon`, `authenticated`, API real e migração; `NULL`, funções privilegiadas, acesso direto negado | Testes em PostgreSQL/Supabase de homologação, com grants/RLS efetivos | Desenvolvimento + administração de banco |
| Concorrência | Última vaga, mesmo aluno simultâneo, upload concorrendo com banca/revogação, revisão concorrente | Resultado determinístico, limites e vínculos preservados | Desenvolvimento |
| Arquivos | Limites, arquivo malformado, quarentena, rejeição, quota, expiração, falha de verificador/conversor | Nenhum arquivo bloqueado é disponibilizado; API disponível; recuperação sem perda de versão confirmada | Desenvolvimento + operação |
| Sessão/HTTP | Revogação, logout/renovação, XSS de teste, CSRF se cookies, proxy e CORS | Testes pela origem pública de homologação e navegador | Desenvolvimento + operação |
| Implantação | Arquivos privados, portas, URLs assinadas, TLS, headers, rotas e runtime suportado | Artefato publicado inspecionado e testes externos com sentinelas sintéticas | Operação |
| Auditoria/interno | Ações críticas, acesso emergencial, privilégio removido, tentativa de apagar eventos | Evento mínimo completo e protegido, com ator recuperável | Segurança + operação |
| Recuperação | Falha de banco/Storage, objeto órfão, restauração, reaplicação de desativação/descarte | Relatório de restauração com RPO/RTO medidos | Operação |
| Privacidade/legal | Inventário, aviso, retenção, pedidos, menores, fornecedores e incidente | Decisões aprovadas e documentos restritos referenciados | Controlador + encarregado/jurídico |
| Dependências/segredos | Lockfile, código, histórico e artefato; advisories atuais | Relatório sanitizado e tratamento dos alertas | Desenvolvimento + segurança |

Para funcionalidades futuras, ampliar essa matriz antes da primeira liberação: múltiplas funções, bancos de instituições distintas, permissões da banca, publicação de acervo, exportações e integrações externas.

### 10.3 Checklist copiável de liberação

- [ ] Versão/revisão, data, escopo da mudança e responsável identificados.
- [ ] Riscos A01–A12 aplicáveis tratados ou fluxo afetado indisponível para dados reais; decisões do usuário registradas.
- [ ] Autorização no servidor, minimização de respostas e proteção de rascunhos conferidas.
- [ ] Testes pertinentes executados; relatório registra exatamente o que foi e não foi verificado.
- [ ] Permissões, migrações, concorrência e uploads validados em homologação quando afetados.
- [ ] Dependências/segredos revisados e alertas relevantes resolvidos.
- [ ] Artefato e proxy não expõem arquivos internos; TLS, sessão e URLs de arquivo testados externamente.
- [ ] Eventos de auditoria, limites e alertas funcionando; responsável por incidente disponível.
- [ ] Backup e recuperação comprovados; implantação possui plano de reversão ou restauração.
- [ ] Inventário, bases legais, aviso, retenção e fornecedores atualizados quando a mudança altera tratamento.
- [ ] Revisão por pessoa diferente do autor para autorização, SQL, infraestrutura e exposição de dados.
- [ ] Decisão final de liberação registrada pelo responsável institucional/técnico.

Registro por controle: `ID | situação (pendente/verificado/não aplicável) | responsável nominal | evidência e data | escopo testado | risco residual | prazo de revisão`. Guardar evidências com dados pessoais ou segredos em local restrito; no Git, manter apenas referências sanitizadas.

## 11. Ordem sugerida para as mudanças, após opinião do usuário

Evidência técnica local de 02/10/2026 — mensagens 034–035: **212/212 cenários SQL integrados passaram**, PostgreSQL 17.11, banco sintético preservado `sgtca_test_51eee1a5190a91fb`. A ordem é atribuída dentro da serialização do projeto; confirmação exige recibo prévio e lote exato de IDs, sem confiar no horário do cliente/legado. A autoria, versão associada e chave de envio também foram protegidas após achado independente de contagem adulterável. UUIDs/datas históricos foram preservados no backfill. Owner privilegiado ainda pode alterar controles internos, e `service_role` conserva conteúdo/fluxos legados: não concluir A04/F02 ou alegar prova de conteúdo imutável. O trigger de identidade bloqueia o `ON DELETE SET NULL` legado de versões referenciadas; a futura retenção precisa tratar essa relação. Ver [revisão focada](docs/REVISAO_FOCADA_HISTORICO_MENSAGENS.md). UI final, serviços reais e liberação institucional permanecem fora desta evidência SQL.

1. **Primeira entrega:** corrigir a publicação do protótipo (A01), bloquear contas inativas de forma consistente na API/RPC (A02) e decidir a privacidade de rascunhos (A08). Preserva Express, Supabase e telas atuais.
2. **Antes de aceitar documentos reais:** implementar quarentena e worker único (A03), congelamento transacional (A07), entrega externa segura e limites coerentes (A09/A10).
3. **Antes de ampliar o piloto:** reduzir privilégios da API (A04), concluir auditoria (A06), restringir scripts/sessões (A05), eliminar duplicações e fixar runtime suportado (A11).
4. **Em paralelo, pela instituição:** concluir enquadramento legal, retenção, responsabilidades, recuperação e critérios de liberação (A12). Obrigações aplicáveis não podem ser dispensadas por conveniência técnica.

Os agrupamentos são uma proposta de execução, não autorização para publicar um fluxo com P0/P1 aberto. Estimativas dependem da topologia real e de quais recursos já foram implantados. As soluções propostas mantêm o monólito e o custo operacional previstos; não exigem microserviços ou migração completa de frontend.

Revisar este documento a cada alteração de autenticação, acesso, dados tratados, fornecedor, público atendido ou legislação aplicável, e após incidentes. Conferir as fontes oficiais novamente antes de decisões jurídicas; consulta de referência realizada em 10/09/2026.

Evidência local de 02/10/2026: a migração 033 acrescenta resolução/listagem própria e alteração contextual de tema com ator ativo, permissão, estado e auditoria transacional, preservando API-only. A suíte integrada 001–033 passou **199/199 cenários PostgreSQL** no banco sintético `sgtca_test_40604c84f31e2b6a`. A revisão focada das telas e suas correções está registrada em [docs/REVISAO_FOCADA_CONTEXTO_PROJETO.md](docs/REVISAO_FOCADA_CONTEXTO_PROJETO.md). A resolução transacional seguida de consultas legadas com `service_role` ainda não elimina a janela de revogação entre operações: A04/F02 permanecem parciais. Esta fase não cria projetos por ciclo/etapa, não homologa Auth/Storage reais e não representa liberação oficial.

Evidência adicional local em 01/10/2026: agenda e calendário (031–032) usam permissão contextual e participação revalidada; DTO/avisos excluem motivo, notas e conteúdo dos trabalhos. Revisão focada independente encontrou conflito aluno-avaliador, corrigido e relido (docs/REVISAO_FOCADA_AGENDA_BANCA.md). Passaram 317 testes Node, 10 SQL focados da agenda e 8 do calendário. Ensaio integrado em execução após timeout do runner anterior; serviços reais e inspeção visual continuam sem homologação. Esses controles não concluem A07 nem constituem liberação oficial.

Homologação integrada de 01/10/2026: 192/192 cenários PostgreSQL reais locais passaram com migrações 001–032, banco sintético preservado sgtca_test_41bcffd971b019fd. Agenda e calendário têm revisões focadas independentes registradas em docs/REVISAO_FOCADA_AGENDA_BANCA.md e docs/REVISAO_FOCADA_CALENDARIO.md. A suíte da aplicação passou 321 testes após corrigir retorno BFCache. Navegador real, Auth/Storage e critérios institucionais permanecem pendentes.
