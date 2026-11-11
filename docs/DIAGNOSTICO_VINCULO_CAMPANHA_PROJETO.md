# Diagnóstico do vínculo entre campanha e projeto — F03

> **Atualização editorial em 02/11/2026.** **Atualização de contexto:** a decisão consolidada mais recente é J01 entregue localmente; J01B permanece bloqueada até decisão institucional sobre leitura de histórico, e reinscrição só pode ser acionada pela equipe com permissão. Não reativar a alternativa histórica de reinscrição pelo aluno nem tratar proposta como implementação. Situação e evidências no [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data: 01/10/2026. Situação: diagnóstico e proposta; nenhuma alteração de código, SQL, permissões ou dados foi implementada neste trabalho. Leitura local dos documentos e fontes; sem acesso a ambiente real, arquivos de ambiente ou execução de banco. Não é auditoria crítica final nem aceite de segurança.

Decisão posterior do usuário em 01/10/2026: **um projeto por etapa do ciclo**. A implementação deverá garantir unicidade por aluno, ciclo e etapa, inclusive quando duas campanhas diferentes oferecem a mesma etapa. Inscrição e projeto continuam distintos: a disputa precisa verificar essa unicidade na transação, antes de consumir outra vaga. Não criar/reutilizar projeto de outro ciclo. A alternativa de um projeto independente por campanha abaixo é histórica e deve ser ajustada a esta decisão. Reinscrição, leitura após cancelamento e intervenção após banca continuam sem regra adicional aprovada; não ampliar acessos nem apagar histórico por inferência.

## 1. Lacuna comprovada

Decisão de 02/10 esclarecida em 03/10/2026: **a reinscrição é do aluno e só pode ser acionada por organizadores, administradores e coordenação com a permissão correspondente**, sem ação autônoma do aluno. Não é reinscrição dos operadores. O desenho deve preservar a unicidade aluno/ciclo/etapa e o histórico, com permissão específica, justificativa e revalidação transacional. Esta decisão ainda não está implementada. Leitores do histórico após cancelamento/reatribuição e o fluxo excepcional após banca continuam pendentes de definição.

Os requisitos 5–8 exigem inscrição anual isolada por campanha, disputa sem tema, espaço de projeto após confirmação, documentos e comunicação por projeto. P1 autoriza localmente ciclos, campanhas, unicidade aluno/campanha, preservação do legado e tema posterior. O Plano Diretor, seção 7, também separa evolução acadêmica e versões imutáveis; usa estados diferentes dos exemplos da seção 6 dos requisitos, cuja nomenclatura precisa ser conciliada sem conversão automática de estados históricos.

Evidências verificadas por leitura:

- `database/migrations/202609170011_campaign_access_hardening.sql:86–148`: `inscrever_em_campanha` reserva vaga, insere em `sgtca.inscricoes_campanhas`, registra evento e retorna inscrição; não cria `public.projetos_tca`.
- `database/migrations/202609150009_academic_campaigns.sql:159–178`: inscrição única por campanha/aluno, com `id_projeto_legado` opcional. Esse campo identifica a fotografia histórica; não deve passar a identificar projetos novos, pois cancelamento e reatribuição recusam inscrições quando ele está preenchido.
- `sgtca_infraestrutura.sql:129–133`: bootstrap histórico define `id_aluno NOT NULL UNIQUE` e tema obrigatório com pelo menos dez caracteres. As migrações examinadas não estabelecem o vínculo de projeto novo à campanha nem removem essa unicidade. O catálogo do banco efetivo não foi consultado; é necessário conferi-lo em homologação.
- `src/services/sgtca-service.js:88–97` e `:380–394`: getter de projeto e dashboard consultam somente aluno com `maybeSingle`. Diversas operações de tema, versões e mensagens dependem desse getter. Criar vários projetos sem mudar esses contratos causa resposta ambígua/erro e pode selecionar indevidamente o ciclo.
- `database/migrations/202609150009_academic_campaigns.sql:532–558`: cancelamento conserva inscrição, libera vaga e audita; não modifica projeto. A implementação vigente de reatribuição em `202609230013_campaign_reassignment_authorization.sql` troca oferta/contadores; não troca o professor de um projeto acadêmico.
- `database/migrations/202609250015_recover_legacy_campaign_snapshot.sql`: recuperação histórica preserva os IDs dos projetos na fotografia de inscrições. Reaproveitar um projeto anterior para inscrição nova misturaria documentos, mensagens e banca de ciclos diferentes.
- `REQUISITOS_E_FEATURES_SGTCA.md:802` já registra que novas inscrições não criam automaticamente o espaço de projeto. Não há divergência nesse registro; existe lacuna funcional reconhecida.

Consequência: confirmação de inscrição nova não fornece o espaço exigido pela seção 6. A simples inserção no modelo antigo falha para aluno com projeto anterior e exige tema durante a disputa. Tema fictício ou atualização do projeto legado seriam correções inadequadas.

## 2. Proposta mínima incremental

Preservar `public.projetos_tca` e suas chaves de versões, mensagens e bancas; não mover todo o domínio para novas tabelas. Adicionar vínculo geral explícito, distinto de `id_projeto_legado`, entre inscrição e projeto. Preferência: `id_inscricao_campanha` no projeto, único e com FK restritiva para inscrição; o ciclo/campanha são derivados desse vínculo. Um trigger ou operação controlada deve assegurar que aluno e professor correspondam à inscrição/oferta e que os vínculos não possam ser arbitrariamente trocados. Se forem armazenados ciclo/campanha redundantes, exigir integridade equivalente no banco, sem confiar apenas no frontend.

Associar projetos anteriores às inscrições legadas recuperadas, verificando correspondência 1:1, aluno e professor. Não alterar IDs, temas, versões, mensagens, notas ou vagas históricas. Antes da migração, fotografar contagens e relações; ambiguidades devem bloquear a migração para diagnóstico, sem escolher o registro mais recente ou inventar associação. Remover a unicidade global de aluno só após substituir sua garantia por vínculo único inscrição/projeto, unicidade aluno/campanha da inscrição e seleção contextual em todos os consumidores. Não permitir projetos órfãos novos; compatibilidade temporária para dados legados deve ter inventário e limite definido.

Permitir `tema_proposto = NULL` no projeto ainda sem tema, preservando validação de comprimento quando preenchido. Não usar texto fictício. Manter inicialmente o estado técnico `inscrito`, exibido como orientador definido, evitando alteração ampla do enum nesta correção. Aprovação/rejeição de tema e histórico são requisitos próprios que não serão considerados concluídos pelo vínculo.

Substituir a RPC vigente em migração nova: reserva, inscrição, projeto sem tema e auditoria na mesma transação. A confirmação retorna também `id_projeto`, campanha e ciclo. Replay devolve o mesmo projeto, sem segunda reserva; chave reutilizada com oferta diferente continua conflitante. Falha de projeto ou evento reverte inscrição e contador. Não criar o projeto depois da confirmação HTTP, pois uma falha deixaria sucesso sem workspace. Conservar locks/autorização vigentes e definir ordem única de locks antes de codificar.

Para inscrições novas já confirmadas sem projeto, executar reconciliação transacional idempotente por inscrição, com relatório antes/depois. Não associá-las ao projeto anterior do aluno. Inscrições canceladas existentes sem projeto devem permanecer históricas; sua regularização precisa ser deliberada, não inferida como autorização para criar workspace ativo.

## 3. Seleção e autorização

A conta pode possuir projetos de campanhas distintas. Listar os próprios projetos com contexto e permitir seleção explícita. Não assumir que o maior ano, último registro ou primeiro resultado seja o projeto autorizado. Rotas de mutação, upload, mensagens e revisão precisam identificar o projeto selecionado e conferir proprietário, vínculo confirmado, ciclo, permissões e estado no backend. O ID recebido é apenas referência, nunca autorização. Rotas antigas sem contexto só podem resolver um único projeto elegível; se houver ambiguidade, devolver conflito orientando seleção, sem aplicar `limit(1)`.

O getter por aluno e o dashboard devem ser revistos juntos. Também revisar acesso do professor, notificações que abrem destino, listagens de versões, entregas privadas, worker/reservas de upload e banca. A existência de `id_professor` sozinha não substitui atribuição vigente ou permissão contextual. Revalidar bloqueios explícitos e perfil ativo após esperas de locks. Permissão de coordenação de campanha não concede automaticamente conversas/documentos privados. Manter API-only e grants mínimos; `service_role` não comprova RLS.

## 4. Intervenções e impactos

| Área | Comportamento proposto e proteção necessária |
| --- | --- |
| Cancelamento | Liberar vaga e encerrar vínculo de inscrição na mesma transação; preservar projeto e histórico. Impedir novas mutações, reservas/confirmações de upload e novos links pelo vínculo cancelado. Não apagar arquivos ou reaproveitar projeto. Acesso histórico do aluno e acesso posterior do professor precisam de política explícita; não ampliar leitura por inferência. |
| Reatribuição | Manter o mesmo projeto na mesma campanha; trocar oferta e orientador do projeto atomicamente, com locks de ofertas ordenados e lock de projeto compartilhado pelas mutações. Orientador anterior perde novas autorizações; autoria de pareceres/mensagens permanece. Professor novo não ganha notas individuais nem rascunhos privados alheios por padrão. Histórico de mensagens depende de decisão institucional. |
| Upload/worker | Vínculo deve estar confirmado na reserva e na confirmação final; cancelamento ou mudança concorrente não podem confirmar material sob autorização antiga. Inspeção pode terminar para preservar a tentativa, sem disponibilizá-la indevidamente. Reconciliar objetos sem apagar versão confirmada. Quarentena permanece bloqueada, inclusive após mudança de ciclo. |
| Banca | Cancelamento/reatribuição não podem alterar silenciosamente membro orientador, versão congelada ou avaliações. Proposta conservadora: recusar intervenção comum quando existe banca preparada ou material congelado; intervenção excepcional requer fluxo próprio de P4, motivo e preservação de autoria. Todas as funções de banca devem verificar vínculo/ciclo do projeto. |
| Notificações e interface | Sucesso da campanha direciona ao projeto correto; tema ausente aparece como pendente. Destinos carregam projeto/contexto e revalidam acesso. Histórico de ciclos deve ser distinguível; ocultar botão não é controle de acesso. |

URLs já emitidas não são magicamente revogadas por atualizar o banco. Entrega pela API deve revalidar autorização; eventual URL assinada residual tem validade própria e deve entrar no teste de revogação. Nenhuma proposta acima está comprovada como proteção implementada.

## 5. Decisões e alcance de P1

Já coberto pela aprovação persistente P1: campanhas e ciclos isolados, inscrição única aluno/campanha, tema posterior, preservação do legado, intervenções justificadas/auditadas e desenvolvimento/homologação locais. Não pedir novamente autorização para esses padrões.

Detalhamento técnico compatível com P1, sujeito à revisão da proposta estrutural antes de alterar: vínculo geral inscrição/projeto, criação atômica após confirmação, seleção contextual e migração incremental preservando relações. Não é necessário serviço externo nem novo fornecedor.

Decisões que os padrões aprovados não definem completamente:

1. Um aluno pode desenvolver dois projetos simultaneamente em campanhas diferentes do mesmo ciclo, ou campanhas representam etapas de um único projeto? A proposta mínima usa um projeto por inscrição/campanha; unicidade aluno/ciclo seria regra adicional, não consequência automática de P1.
2. Cancelamento permite reinscrição na mesma campanha? A constraint vigente impede qualquer segunda inscrição, inclusive após cancelamento. Não mudar para unicidade parcial nem reativar silenciosamente; isso exige regra de histórico, idempotência e capacidade específica.
3. Quem conserva leitura histórica após cancelamento e quais conversas o orientador substituto pode ler? Requisito 8 remete às regras da escola; P1/P2 não concedem leitura universal de histórico privado.
4. O que ocorre com intervenção após banca preparada, avaliações ou publicação? A recusa conservadora proposta não substitui decisão do fluxo excepcional.
5. Qual campanha/projeto aparece inicialmente quando existem vários? Seleção explícita evita inferência; um padrão automático precisa ser definido e nunca substituir autorização.

Essas decisões podem ser apresentadas ao usuário em conjunto, mantendo independente o trabalho já autorizado e evitando reaprovação genérica de P1–P7.

## 6. Arquivos previstos para uma implementação posterior

- Nova migração em `database/migrations/`: vínculo/constraints, tema opcional validado, criação atômica, reconciliação, intervenções e grants explícitos. Não editar migrations aplicadas nem executar bootstrap.
- `src/services/sgtca-service.js`, `src/services/campaigns-service.js`, `src/routes/student.js`, `src/routes/professor.js`, `src/routes/campaigns.js`: contratos contextuais, resolução do projeto e erros seguros.
- Funções SQL de upload/entrega, mensagens/revisões e banca: inventariar chamadas com autorização antiga e substituir em novas migrações, mantendo políticas e locks.
- `public/campaigns.js`, `public/messages.js`, página/script do projeto e painel docente: passagem e seleção de contexto, tema ausente e histórico. Confirmar os arquivos concretos do workspace antes da edição.
- `database/tests/academic-campaigns.cjs`, suíte SQL local, casos de upload/banca e testes de serviços/rotas: casos reais de integridade e negativos; adaptar fixtures preservando cenários legados.
- `REQUISITOS_E_FEATURES_SGTCA.md` e registros de homologação: atualizar situação somente após evidência. Este diagnóstico não marca F03 concluído.

## 7. Critérios de verificação

1. Migração aplicada e reaplicada em PostgreSQL sintético: projetos legados mantêm IDs e todas as relações; vínculo legado não mistura ofertas atuais; inconsistência bloqueia sem perda. Conferir catálogo real de constraints, grants/RLS e restauração da fotografia.
2. Aluno com projeto antigo confirma campanha nova sem tema: recebe outro projeto, ciclo correto, nenhuma mensagem/versão antiga no novo workspace. Cadastro posterior de tema nulo/curto inválido deve respeitar estado e autoria.
3. Duzentos alunos/últimas vagas e múltiplas abas: uma inscrição e um projeto por aluno/campanha; ocupação correta; replay estável. Injetar falha na criação e auditoria: rollback integral. Medir latência p95 e erros, sem inventar meta de produção.
4. Dois ciclos e duas campanhas no mesmo ciclo: seleção explícita; IDs de terceiros, troca de campanha/ciclo, contexto ausente/ambíguo e perfil nulo/inativo negados; teste HTTP confirma ausência de campos privados.
5. Cancelamento versus upload, mensagem, entrega, tema e banca nas duas ordens: nenhum sucesso sob vínculo revogado; contador e histórico consistentes; nenhuma exclusão de documento confirmado.
6. Reatribuição versus upload, parecer, mensagem e preparação/liberação de banca: orientador antigo perde acesso; novo não recebe rascunhos/avaliações alheias; contadores e professor do projeto concordam; bloqueios/eligibilidade são revalidados após espera.
7. Papéis reais `anon`, `authenticated`, API e dono das funções: navegador sem acesso direto, API sem DDL, funções auxiliares inacessíveis e auditoria protegida. Simulação de serviço não substitui esse ensaio.
8. Navegador local sintético: campanha → confirmação → projeto sem tema → tema → upload/versão → mensagem → orientação/banca permitida; retorno ao projeto anterior mostra histórico correto. Testar URLs/destinos antigos e revalidação.
9. Executar `pnpm check` e suítes pertinentes após implementação; registrar explicitamente integração Auth/Storage, TLS, recuperação e demais testes externos não disponíveis. Checklist da seção 10 das diretrizes continua obrigatório para liberação real.

Verificação realizada nesta entrega: leitura de documentação e código local, sem executar alteração funcional ou testes de segurança. Controle permanece pendente de implementação e homologação; não há nota nem alegação de conformidade.
