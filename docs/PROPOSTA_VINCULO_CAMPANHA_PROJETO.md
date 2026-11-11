# Proposta incremental do vínculo campanha/projeto — F03

> **Atualização editorial em 02/11/2026.** **Atualização de contexto:** a decisão consolidada mais recente é J01 entregue localmente; J01B permanece bloqueada até decisão institucional sobre leitura de histórico, e reinscrição só pode ser acionada pela equipe com permissão. Não reativar a alternativa histórica de reinscrição pelo aluno nem tratar proposta como implementação. Situação e evidências no [estado atual](./ESTADO_ATUAL_SGTCA.md).


Data: 02/10/2026. **Desenho, não implementação.** Este registro não altera código, SQL, runners, grants ou dados e não marca F03 concluído. Base: `DIRETRIZES_SEGURANCA_E_LGPD.md`, `REQUISITOS_E_FEATURES_SGTCA.md`, `PLANO_DIRETOR_SGTCA.md`, `docs/PROPOSTA_CONCLUSAO_SISTEMA.md` e `docs/DIAGNOSTICO_VINCULO_CAMPANHA_PROJETO.md`.

## 1. Autorizações e decisões vigentes

P1–P7 já autorizam desenvolvimento e homologação estruturais locais de ciclos/campanhas, preservação do legado e projeto sem tema após confirmação. Não solicitar novamente aprovação genérica desse escopo. A decisão posterior do usuário é **um projeto por aluno, ciclo e etapa**, inclusive quando campanhas diferentes oferecem a mesma etapa. Inscrição e projeto são entidades distintas.

Decisão esclarecida pelo usuário em 03/10/2026: **a reinscrição é do aluno; a ferramenta que a aciona é exclusiva de organizadores, administradores e coordenação devidamente autorizados**. Não é inscrição desses operadores nem autosserviço do aluno. Deve preservar unicidade aluno/ciclo/etapa, sem criar segundo projeto, com permissão específica, justificativa, histórico e revalidação transacional de elegibilidade/capacidade. O nome do perfil administrativo, isoladamente, não concede a permissão.

Continuam pendentes leitores do histórico após cancelamento/reatribuição, detalhes da representação histórica da reinscrição organizacional e intervenção excepcional após banca/congelamento/avaliação/publicação. Não ampliar leitura, apagar histórico ou criar projeto substituto por inferência. A autorização local não abrange publicação, infraestrutura remota, eliminação de dados reais ou declaração de conformidade.

## 2. Evidências e lacuna atual

- Migração 009: campanhas têm `id_ciclo`; ofertas têm `id_etapa`; inscrições não materializam essas duas chaves. Há unicidade aluno/campanha e aluno/requisição, mas não aluno/ciclo/etapa.
- Migração 011, `inscrever_em_campanha`: reserva vaga, cria inscrição e audita; não cria projeto.
- Migração 013, `reatribuir_inscricao_campanha`: troca oferta e contadores, sem atualizar orientador do projeto. Valida elegibilidade da etapa nova, mas não exige igualdade com a etapa antiga.
- Migração 009, `cancelar_inscricao_campanha`: cancela inscrição e libera vaga; não modifica autorização do projeto. Intervenções recusam inscrições com `id_projeto_legado` preenchido.
- Migrações 009/015 preservam IDs dos projetos na fotografia legada. `id_projeto_legado` não deve virar o vínculo geral dos projetos novos.
- Bootstrap histórico define unicidade global de aluno e tema obrigatório. A retirada dessa garantia exige substituição e inspeção do catálogo efetivo em homologação.
- Migração 033 entrega listagem mínima, resolução explícita/única e tema contextual para projetos existentes; não cria workspace nem remove a unicidade global.
- A suíte focada 033 passou 8/8 cenários em PostgreSQL sintético, banco `sgtca_test_80e6547bce53ee05`: atores/permissões/grants, owner direto, estados/limites, revogação concorrente e rollback de auditoria. Isso não comprova o desenho estrutural deste documento. Ambiguidade e múltiplos projetos por aluno não foram reproduzidos enquanto existe unicidade global.
- Upload021 bloqueia linha do projeto antes do advisory; tema033 e banca usam advisory antes da linha. A ordem precisa ser normalizada antes das intervenções integradas.
- O Plano Diretor foi atualizado em 02/10 para registrar a decisão posterior aluno/ciclo/etapa. A implementação continua com unicidade global legada; atualizar o planejamento não substitui a migração estrutural.

## 3. Estrutura e constraints propostas

Preservar `public.projetos_tca` e todos os IDs referenciados por versões, mensagens, pareceres, bancas e acervo. Não mover o domínio para outra tabela nem reaproveitar projeto de ciclo anterior.

Adicionar `id_inscricao_campanha` ao projeto, com FK `ON DELETE RESTRICT` e unicidade. Conservar `id_projeto_legado` como fotografia histórica. Materializar `id_ciclo` e `id_etapa` em inscrições e projetos para constraints reais; evitar unicidade baseada somente em consulta de trigger ou lock advisory.

Nas inscrições, FKs compostas devem garantir campanha/ciclo e oferta/campanha/etapa concordantes. Criar as chaves únicas compostas necessárias nas referências: campanha `(id,id_ciclo)` e oferta `(id,id_campanha,id_etapa)`. Nas inscrições, uma chave composta de referência permite que projeto/inscrição/aluno/ciclo/etapa concordem. Nenhuma chave redundante pode ser aceita apenas porque veio da API.

Nos projetos, `UNIQUE(id_aluno,id_ciclo,id_etapa)` inclui projetos históricos, mesmo após cancelamento: a decisão aprovada não autoriza um segundo projeto da mesma etapa. Um índice único parcial nas inscrições confirmadas por aluno/ciclo/etapa protege a disputa antes da criação do projeto, além das unicidades atuais aluno/campanha e aluno/requisição.

Constraint trigger diferida deve conferir no commit a correspondência 1:1 entre inscrição confirmada e projeto e orientador versus oferta, permitindo alterar inscrição e projeto na mesma transação sem estados intermediários persistentes. Exceção histórica de inscrições canceladas sem projeto deve ser explícita. Aluno, ciclo, etapa e vínculo do projeto não podem ser arbitrariamente trocados. Orientador muda somente por intervenção autorizada e auditada. Impedir projetos órfãos novos, inclusive por caminhos legados.

`tema_proposto` pode ser `NULL` no projeto sem tema; quando preenchido mantém comprimento 10–300. Estado inicial técnico `inscrito`, apresentado como orientador definido. Não criar texto fictício nem converter automaticamente estados históricos. Aprovação e histórico completo de tema permanecem requisitos próprios.

O aluno continua impedido de reinscrever-se pela RPC comum quando já existe inscrição cancelada ou projeto correspondente. Reinscrição será uma operação exclusiva dos organizadores, com permissão específica distinta de `campanhas.inscrever`, justificativa obrigatória e histórico append-only de tentativas/intervenções. Depois dos locks, revalidar organizador/aluno/orientador, permissões e bloqueios, elegibilidade vigente, campanha/etapa/ciclo e capacidade; atualizar reserva, vínculo e auditoria atomicamente. Nunca criar segundo projeto aluno/ciclo/etapa, transferir conteúdo para outro ciclo ou permitir reativação pelo aluno.

Detalhe estrutural ainda a escolher antes da implementação desse recurso: reativar a inscrição preservando cancelamento em histórico próprio, ou representar nova tentativa associada ao mesmo projeto por vínculo governado. A segunda alternativa exige rever o vínculo 1:1 inscrição/projeto aqui proposto sem perder a unicidade acadêmica. Não simplesmente sobrescrever `cancelada_em`, `cancelada_por` e motivo, pois isso apagaria evidência histórica. A escolha não autoriza ampliar leitores. Até esse fluxo específico estar implementado e testado, a operação comum continua recusando reinscrição.

## 4. Migração, legado e reconciliação

Fotografar contagens, IDs, vínculos e contadores antes da migração. Inspecionar constraints/grants/RLS efetivos. Abortar integralmente diante de projeto legado referenciado por mais de uma inscrição, divergência aluno/professor/oferta, múltiplos projetos ou inscrições confirmadas aluno/ciclo/etapa, associação não recuperável, contador inconsistente ou ciclo/etapa não determinável. Não escolher último registro, apagar duplicatas ou inventar vínculo.

Vincular cada projeto legado à inscrição recuperada pela fotografia009/015, mantendo IDs, conteúdo, autoria e `id_projeto_legado`. Usar ciclo/etapa legados explicitamente registrados, sem presumir uma etapa escolar real. Conferir todas as relações de versões/mensagens/pareceres/bancas antes e depois.

Criar projeto sem tema apenas para inscrições **confirmadas sem projeto**. Derivar ciclo/etapa da campanha/oferta e orientador da oferta. Inscrições canceladas sem projeto permanecem históricas; regularização exige decisão específica.

Reconciliação transacional e idempotente: associação correta existente é preservada; divergência aborta. Não alterar contadores para criar workspace de uma inscrição já confirmada. Emitir relatório antes/depois e auditoria mínima de associação/reconciliação, sem conteúdo acadêmico integral.

Remover a unicidade global de aluno somente quando novas garantias estiverem validadas e todos os consumidores tiverem contratos contextuais e autorização por vínculo. Não reescrever001–033 já aplicadas, executar bootstrap destrutivo ou deixar janela permissiva entre constraints.

## 5. Inscrição atômica e contrato

Substituir `sgtca.inscrever_em_campanha(UUID,UUID,UUID)` em migração nova, mantendo ator transacional, concessões, bloqueios, vigências, elegibilidade e relógio após esperas. Verificar aluno/ciclo/etapa antes de consumir vaga. Na mesma transação: incrementar contador com condição de capacidade, criar inscrição, criar projeto sem tema, registrar eventos obrigatórios e retornar inscrição/projeto/campanha/ciclo/etapa.

Replay da mesma requisição/oferta devolve o mesmo projeto e não consome outra vaga. Requisição reutilizada com oferta diferente continua conflitante. Falha de projeto, constraint ou auditoria desfaz projeto, inscrição e contador. Não criar workspace após a confirmação HTTP.

## 6. Ordem de locks e autorização

Normalizar todos os consumidores afetados, não apenas inscrição/intervenção. Ordem proposta:

1. `exigir_ator` valida e serializa o ator.
2. Outros atores necessários recebem locks de autorização não bloqueantes; conflito retorna erro recuperável, mantendo o padrão que evita ciclos entre contas com funções acumuladas.
3. Advisory por aluno/ciclo/etapa para disputa/intervenção.
4. Advisory do projeto, quando existente, antes de bloquear sua linha ou filhos.
5. Campanhas ordenadas por UUID, inscrição, ofertas ordenadas por UUID, projeto e depois versões/reservas/banca/outros filhos.
6. Revalidar perfil ativo, concessões, bloqueios, vínculo, recurso, estado, elegibilidade e relógio depois das esperas.

Leitura preliminar para descobrir IDs não autoriza operação. Releitura bloqueada deve confirmar que contexto/IDs continuam válidos. Configuração de campanha/oferta deve preservar ciclo/etapa quando há inscrições ou seguir o protocolo apropriado. Locks existentes de autorização não podem ser removidos para contornar erro.

Todas as operações por projeto devem usar o mesmo advisory antes dos row locks de inscrição/projeto/filhos; leituras autorizadoras mantêm estabilidade até o commit. Esse desenho precisa ser comprovado com concorrência e ordem inversa das operações. Não garante interromper uma transferência HTTP já autorizada após a transação terminar.

## 7. Cancelamento, reatribuição e histórico

Cancelamento: mudar inscrição para cancelada, liberar vaga e auditar na mesma transação, preservando projeto/documentos. Negar novas mutações, reservas/confirmações de upload e novas entregas pelo vínculo cancelado. O vínculo registra cancelamento; não introduzir enum novo apenas por conveniência. Leitura histórica permanece pendente de regra explícita.

Reatribuição comum: mesma campanha e **mesma etapa**, mantendo projeto/ciclo. Contadores, oferta da inscrição e professor do projeto mudam juntos. Orientador anterior perde novas autorizações. Autoria de mensagens/pareceres/rascunhos/avaliações não é transferida.

Recusar intervenção comum quando houver banca preparada, versão congelada, avaliação ou publicação que exija fluxo excepcional. Não alterar membros ou liberações silenciosamente.

Sem definição de leitores históricos, opção conservadora é recusar reatribuição comum quando conteúdo privado ganharia novo leitor e permitir somente projeto ainda vazio. Preservar histórico não concede acesso. Novo orientador não ganha notas individuais ou rascunhos alheios por padrão. Permissão de coordenação da campanha não concede documentos/conversas.

Inspeção pode terminar para preservar tentativa após intervenção, mas não torna arquivo disponível sob vínculo cancelado. Quarentena/rejeição continuam bloqueando entrega. Limpeza nunca remove objeto de versão confirmada. URLs anteriores e entregas em andamento têm limites próprios; testar e registrar, sem alegar revogação retroativa.

## 8. Inventário dos consumidores impactados

| Área | Funções/consumidores e ajuste necessário |
| --- | --- |
| Campanhas009/011/013 | `inscrever_em_campanha`, `cancelar_inscricao_campanha`, `reatribuir_inscricao_campanha`, `consultar_campanha`, consulta administrativa: projeto/contexto, unicidade entre campanhas e capacidades de intervenção |
| Contexto033 | `listar_projetos_proprios`, `resolver_projeto_proprio`, `alterar_tema_projeto_contextual`, trigger owner: vínculo e escopos ciclo/campanha/projeto; resolução ausente/ambígua fail-closed |
| Upload021 | `reservar_upload_documento`, `confirmar_upload_documento`: vínculo nas duas fases e normalização de locks |
| Entrega022/027 | `autorizar_entrega_documento`, `autorizar_entrega_banca`: vínculo/contexto em cada nova entrega, quarentena e estado |
| Worker019/020/023 | reivindicação/conclusão de inspeção e limpeza: processamento não concede disponibilidade; preservar tentativas e versões confirmadas |
| Mensagens006 | `enviar_mensagem_projeto`, `marcar_leitura_canal`, listagens/paginação/contagens: vínculo e leitores, não apenas `id_professor` |
| Pareceres007 | `salvar_parecer_orientacao`, wrapper `salvar_revisao_versao`, leitura e notificações: orientador vigente e sigilo/autoria preservados |
| Banca024–032 | preparação/envio, liberação/acesso, entrega, gestão/candidatos/membros, rubrica e agenda/notificações: vínculo/ciclo e intervenção concorrente |
| Legado006 | `inscrever_aluno_atomico`, `fn_inscrever_aluno`, `alterar_tema_projeto`, envio antigo de banca e registro antigo de versão: eliminar criação órfã/resolução por aluno único; wrappers substituídos revogados ou compatíveis e fail-closed |
| Aplicação | `src/services/sgtca-service.js`: getters/dashboard, listagem docente, versões, pareceres, mensagens, leitura, documentos e notificações; `project-context-service.js`; serviços/rotas de campanhas/banca e gateways |
| Navegação | destinos de campanhas/notificações, tela de projeto, mensagens, painéis aluno/docente e banca: contexto explícito e erro de seleção; tema pendente; histórico sem mistura |

Esse inventário delimita dependências, não implementa nem duplica trabalho de aplicação. Adaptar somente getter do aluno é insuficiente: `service_role` ultrapassa RLS e leituras legadas filtradas apenas por aluno/professor podem ignorar vínculo. Todos os campos privados precisam ser filtrados antes da resposta HTTP. Navegação/UUID/botão não autorizam.

## 9. Grants, RLS e escrita direta

RPCs novas/substituídas executáveis apenas por `sgtca_api`; helpers sem execução pública. Owner recebe somente grants de colunas necessários; API sem DDL ou escrita direta; worker permanece limitado. Preservar RLS/API-only.

Revogar criação legada órfã quando a substituição integrada estiver pronta; não retirar constraint deixando `service_role` inserir projeto arbitrário. Constraints/triggers devem validar escrita direta no contexto, inclusive owner com ator ausente/terceiro/inativo. Proteção baseada em `current_user` usa trigger invoker; `SECURITY DEFINER` mudaria o usuário efetivo. Alterações de grant/trigger de funções internas devem preservar banca e legado permitido, com negativos significativos.

## 10. Critérios de homologação

1. Migração sobre legado e reaplicação controlada: IDs/filhos/conteúdo/autoria preservados; associação e contadores conferidos; inconsistência aborta sem mudança parcial.
2. Duas campanhas na mesma etapa/ciclo concorrendo pelo mesmo aluno: uma inscrição confirmada/projeto e uma vaga consumida. Etapas/ciclos diferentes geram projetos distintos.
3. Duzentos alunos disputando últimas vagas, múltiplas abas, replay e chave conflitante: contadores corretos, projeto estável e sem duplicação. Reinscrição pelo aluno negada; organizador sem permissão específica, sem justificativa ou com elegibilidade/capacidade inválida negado. Reinscrição organizacional concorrente/replay preserva um único projeto e histórico de cancelamento/intervenção; falha de evento reverte vaga/vínculo. Medir p95/erros sem inventar meta oficial.
4. Falha na criação do projeto, constraint ou auditoria: rollback integral de inscrição/projeto/contador.
5. Cancelamento/reatribuição contra tema, mensagem, reserva/confirmação de upload, entrega, parecer e banca, nas duas ordens: autorização atual revalidada; sem sucesso sob vínculo revogado; histórico/contadores consistentes.
6. Revogação, inatividade, escopo incorreto e bloqueio explícito durante espera; terceiros/ciclo/etapa trocados e contexto ausente/ambíguo negados.
7. Papéis efetivos anon/authenticated/service_role/API/worker/owner: helpers/grants/RLS/escrita direta e auditoria protegidos. Teste simulado de serviço não prova banco.
8. Novo orientador sem rascunhos/avaliações alheias; intervenção sem regra de leitura recusada conforme opção conservadora adotada.
9. Reserva/objeto órfão reconciliado sem apagar versão confirmada; quarentena intacta; inspeção concluída depois do cancelamento não libera documento.
10. HTTP sem campos privados; campanha → projeto sem tema → tema → documentos → mensagens → banca permitida; retorno ao ciclo anterior sem mistura; destinos/URLs antigos revalidam acesso.
11. `pnpm check` e suítes pertinentes após implementação. Registrar integração Auth/Storage, TLS, restauração e testes externos indisponíveis. Checklist da seção10 das diretrizes permanece obrigatório para liberação.

## 11. Rollback e limites

Falha antes do commit reverte a migração. Depois de existirem vários projetos por aluno, não prometer down migration que reinstala unicidade global: exigiria perda ou falharia. Preparar fotografia/backup e restauração ensaiada, ou correção incremental preservando dados. Não eliminar projetos para permitir downgrade.

Esta proposta decorre de leitura de código/documentação e da evidência separada da033; não constitui homologação das mudanças aqui desenhadas. Não acessou serviços reais nem `.env`. Infraestrutura remota, Auth/Storage reais, recuperação, leitores históricos e fluxo excepcional continuam pendentes. Não há nota de produção, proteção de CI presumida nem declaração de conformidade legal.
