# Handoff de continuidade — SGTCA

Preparado em **02/11/2026**. O pedido desta sessão foi atualizar documentação e preparar a troca de agente, sem continuar implementação ou subir serviços. Estado consolidado e evidências: [ESTADO_ATUAL_SGTCA.md](./ESTADO_ATUAL_SGTCA.md). Não tratar esta lista como teste novo ou aceite de produção.

## Atualização de 02/11/2026 (sessão de continuidade)

Feito nesta sessão (ver [SESSAO_J02_20261102.md](./SESSAO_J02_20261102.md) e [reavaliação arquitetural](./REAVALIACAO_ARQUITETURA_20261102.md)): causa do grupo 6 da 047 comprovada no *harness* e corrigida; 047 6/6 + HTTP em PostgreSQL 16 sintético; defeito `/OpenAction` do conversor corrigido; primeira conversão DOCX real com inspeção independente usando **imagem sintética (não antimalware)**; bloqueio durável após limpeza incerta implementado; `pnpm check` 618/615/0/3 em Linux.

Próximas ações, em ordem:

1. **No Windows:** `node database/tests/official-delivery-v2-local.cjs` sobre o fixture retido no PostgreSQL 17.11 (o grupo 6 cria seu próprio projeto) e `pnpm check`.
2. **No Windows:** reconstruir sem cache as imagens oficiais do conversor e do inspetor com `freshclam` atual; validar ID/base; rodar `node scripts/test-docx-converter-local.cjs <docker.exe> <id conversor> <id inspetor> .local-test-output/docx-converter-real-<data>.json`. Confirmar que a opção `InitialPage` omite `/OpenAction` no LibreOffice 25.2.
3. Obter decisões do usuário: transição `inscrito`→`em_producao`; `/OpenAction` em PDFs enviados; bloqueio também no inspetor PDF/PostgreSQL; REVOKE legado de `service_role`.
4. Só depois integrar DOCX (proveniência por execução/posse, orçamento global, RPCs, prévia, promoção, reconciliação, UI).

5. **Pendente desta rodada:** revisão independente (Opus) de 049/050 antes de qualquer aplicação fora do local; ajuste de UX do botão de inscrição legada; corrigir contagem fixa em `review-comments-local.cjs`; decidir segundo aprovador nas exceções de produção; J01B (caminho real de inscrição posterior).

6. **Antes de ativar DOCX:** decisões listadas em `docs/SESSAO_J02_20261102.md` §6 (DOCX bruto a orientador/banca, gate JS, `chave_pdf` legado, procedimento de ativação, imagens oficiais e medição no Windows). Em seguida, concluir J02 e só então iniciar J03.

As instruções abaixo continuam válidas, exceto onde esta atualização registra conclusão.

## Prompt para o próximo agente

Continue o desenvolvimento do SGTCA em `C:\Projects\SGTCA`, preservando todas as alterações locais. Comece lendo `AGENTS.md`, `DIRETRIZES_SEGURANCA_E_LGPD.md`, `REQUISITOS_E_FEATURES_SGTCA.md`, `PLANO_DIRETOR_SGTCA.md`, `docs/ESTADO_ATUAL_SGTCA.md` e este handoff. Depois consulte os contratos específicos da J02. Não use documentos históricos como instruções atuais nem confunda código implementado com funcionalidade homologada.

Estamos na **J02 — orientação, documentos e revisão**, única jornada ativa. J01 foi entregue localmente. Há fundamentos parciais de banca, acervo e gestão, mas as jornadas seguintes não estão concluídas. O acervo deve funcionar como biblioteca acadêmica autenticada dos TCAs anteriores de todos os alunos, pesquisável por título/tema. Não reintroduza CPF, seleção de segmento, senha própria, Google Docs obrigatório ou acesso direto do navegador ao banco.

O usuário aprovou **P1–P7 para desenvolvimento e homologação locais**; essa autorização persiste e não deve ser solicitada novamente para o mesmo escopo. Pode executar servidor, PostgreSQL/Docker locais e navegador lateral com dados sintéticos. Não publicar, acessar serviços/dados reais, mudar infraestrutura remota ou eliminar dados reais. Não imprimir `.env`, pgpass, tokens ou erros contendo credenciais. Não resetar o workspace nem bancos para contornar falhas.

**Prioridade imediata:** concluir a homologação da entrega oficial PDF v2 (migração047), com hash integral e reautorização após Storage. O último relatório SQL tem `ok:false`: cinco grupos concluídos e falha no sexto grupo, de banca, antes de completar HTTP. A causa específica não foi demonstrada. `applied:false` significa que a execução encontrou a RPC e não reaplicou a migração; não significa que a 047 foi removida. 045/046/047 estão congeladas. Confira inventário e use nova migração 048+ para qualquer correção SQL, sem remover locks, constraints, auditoria ou verificações.

**Depois:** finalizar conversão DOCX isolada e integrá-la conforme `docs/CONTRATO_CONVERSAO_DOCX.md`. O último ensaio real registrado falhou com `conversor_indisponivel` e zero bytes PDF. Há correções e build posteriores, mas nenhum sucesso real equivalente comprovado. DOCX continua desabilitado na API/worker/SQL/UI. As assinaturas ClamAV das imagens registradas em outubro estão vencidas: reconstruir sem cache e validar ID final/base antes de testar. Resultado de build ou teste de framing não é prova de conversão/antimalware.

Antes de ativar DOCX, fechar o bloqueio durável após limpeza incerta, que atualmente existe apenas por instância; comprovar que reiniciar não permite novo claim. Implementar proveniência de original/derivado por execução e posse, orçamento global monotônico, permissões/RPCs, prévia autorizada, promoção explícita, reconciliação e UI. Testar corrida de posse antiga, descarte/finish, limpeza/promoção, hashes trocados, auditoria com rollback, revogação durante leitura e preservação de PDF legado. Não habilitar DOCX apenas relaxando MIME.

Use Astra para arquitetura/segurança/triagem, Sol para implementação e Luna para tarefas mecânicas, conforme disponibilidade real. Delegue de verdade, com propriedade de arquivos e critérios claros. Validação normal independente pode ocorrer durante o desenvolvimento. **O crítico final separado só entra depois da implementação completa do sistema**, antes da entrega, com relatório consolidado, prioridades, evidências e notas 0–10 nas cinco dimensões. Não acioná-lo por marco, nem dar nota global agora.

Execute os testes pertinentes e `pnpm check` sobre uma árvore estável; registre resultados e limitações e atualize requisitos/quadro. O último geral verde localizado é de 29/10: 570 aprovados, 1 Linux ignorado, anterior às alterações 047/DOCX. Não o apresente como resultado atual. Não faça testes que só procuram palavras na documentação para alegar segurança. Avance autonomamente no escopo já aprovado, informe problemas concretos e conclua J02 antes de iniciar J03.

## Arquivos para retomar a entrega oficial PDF

- `database/migrations/202610300047_official_pdf_delivery_v2.sql` — aplicada/congelada; hash no estado consolidado.
- `src/services/official-document-delivery.js` — valida DTO v2, identidade/chave, tamanho/MIME/hash e repete autorização após I/O.
- `src/services/sgtca-service.js` e `src/routes/{student,professor,board}.js` — composição, ator e requestId.
- `database/tests/official-delivery-v2-local.cjs` — sexto grupo banca a diagnosticar.
- `database/tests/official-delivery-v2-http.cjs` — ensaio HTTP com PostgreSQL e adaptadores Auth/Storage sintéticos.
- `.local-test-output/official-delivery-v2-sql.json` — resultado incompleto existente, não homologação verde.

## Arquivos para retomar DOCX

- `infrastructure/document-conversion/{Dockerfile,converter.py,converter-info.py,test_converter.py,README.md}`.
- `src/document-conversion-protocol.js`, `src/infra/document-conversion-container.js` e testes correspondentes.
- `.local-test-output/docx-converter-real.json` — falha registrada no ID 500150…, não extrapolar para build posterior.
- `.local-test-output/docx-converter-build.log`, `docx-apt-policy-simulation.log` — procedência/build, sem prova de conversão aprovada.
- `src/document-worker.js`, `src/document-worker-runtime.js`, adaptadores e serviços de preparação — ainda precisam da integração DOCX.

O protocolo é `SGTCADOCX1\n` + comprimento JSON uint32 + header estrito + PDF até EOF. Header não contém `imageVersion`; a identidade da imagem é vinculada pelo coordenador ao ID verificado no preflight. O PDF precisa de inspeção independente após a extração. O adaptador aceita orçamento restante; 240 segundos isolados não comprovam o pipeline inteiro nem o lease de 300 segundos proposto.

## Cuidados operacionais na retomada

- PostgreSQL 17.11: loopback na porta 55432; não presumir ligado. Usar Node/`pg` e os helpers do projeto; `psql.exe` foi bloqueado pelo sistema. Credencial interna permanece privada.
- Em recovery `57P03`, aguardar e consultar progresso. Não iniciar repetidamente nem remover arquivos PID/lock. Inicializações anteriores levaram 2–4 minutos.
- Docker Desktop: CLI por usuário e endpoint explícito documentados no estado consolidado. Iniciar apenas se necessário; não reinstalar/desabilitar proteções nem aceitar contratos automaticamente.
- Algumas execuções locais HTTP/ACL exigiram permissão adicional após EACCES. Usar o mecanismo normal de aprovação; não afrouxar ACL, rede ou políticas do Windows.
- Demonstração da interface: `node scripts/demo-local.cjs --review`, loopback na porta 4317, credenciais sintéticas em `docs/ACESSO_DEMONSTRACAO_LOCAL.md`. Não afirmar servidor ativo sem verificar. Demo não prova Auth/Storage/SQL.
- `service_role` ainda possui privilégios legados; tratar como limitação documentada. Não alegar menor privilégio concluído.
- O workspace contém muitas alterações locais anteriores. Não limpar, reverter, commitar, publicar ou excluir dados por conveniência.

## Entrega esperada do agente sucessor

Implementar e verificar as pendências na sequência acima; distinguir fonte, teste simulado, PostgreSQL real sintético e serviços externos. Informar arquivos alterados, comportamento, evidência e riscos residuais. Manter decisões institucionais/operacionais pendentes explícitas, sem declarar conformidade legal total.
