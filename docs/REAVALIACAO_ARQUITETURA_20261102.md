# Reavaliação arquitetural — 02/11/2026 (J02)

Atividade de planejamento, somente leitura, feita antes de novas funcionalidades. Revisor: agente de arquitetura/segurança (Opus 5.5), sobre a árvore local de 02/11 com as alterações pendentes. Não é o crítico final J07 e não atribui notas. Os números de linha referem-se à árvore desta data. Itens marcados "verificado" foram reproduzidos nesta sessão; os demais são achados de leitura.

## Resumo

O núcleo de segurança é adequado e deve ser preservado:

- decisão de acesso em RPCs `SECURITY DEFINER` com `search_path` fixo e negação de NULL;
- gateway de ator transacional (`SET LOCAL ROLE`, `exigir_ator()`);
- fila PostgreSQL serializada, posse por UUID e `falha_processamento` separada de rejeição;
- reserva → upload → confirmação idempotente;
- entrega 047 com DTO estrito, hash integral e reautorização após o Storage, sem lock durante I/O externo;
- adaptadores Docker com rede desligada, rootfs somente leitura, sem capacidades, usuário não root, limites e imagem por ID.

Os problemas estão nas fronteiras, e nenhum justifica reescrita.

## Diagnóstico priorizado

| Prio. | Achado | Evidência | Impacto | Recomendação | Autorização |
| --- | --- | --- | --- | --- | --- |
| P0 | Bloqueio do conversor após limpeza incerta era só em memória. O runtime processa uma tarefa por `run()`, então o bloqueio durava uma tarefa. | `document-conversion-container.js` (`blocked`), `document-worker-runtime.js` | Contêiner órfão com bind do documento; DOCX não pode ser ativado. | Marcador durável no temporário privado mais reconciliação explícita. | Contrato DOCX. **Implementado nesta sessão** (ver abaixo). |
| P0 | O inspetor PDF não grava bloqueio quando a remoção do contêiner é incerta. | `document-inspection-container.js:72-79` | Mesmo risco no fluxo PDF ativo. | Reusar o mesmo marcador (`sgtca-inspection-*` já aceito pelo store). | **Decisão do usuário**: muda o comportamento do PDF já entregue. |
| P0 | O lock do runtime vira bloqueio permanente e indistinto após uma queda. | `document-worker-runtime.js` (`'wx'` com remoção só no `finally`) | O operador tende a apagar o lock e perde a pista. | Gravar PID, hora e recurso no lock, com status próprio. | P3 |
| P1 | Autorização duplicada e divergente: a API pré-checa via `service_role` (`requireProfessorProject`) e a RPC decide de novo. A listagem lê `versoes_projeto` sem a política contextual. | `sgtca-service.js:81-94`, `:341-353` | Divergência a cada nova regra de contexto; impede reduzir o `service_role`. | RPCs de leitura contextuais (048+), um endpoint por vez. | P1/P6 |
| P1 | O `service_role` continua no caminho HTTP: 12 chamadas `supabaseAdmin.from/rpc`, `GRANT ALL` em auditoria, RPCs com ator por parâmetro. A rota `/inscrever` chama uma RPC que só lança `SGTCA_INSCRICAO_EM_TRANSICAO`. | `sgtca-service.js`, `001:131`, `006:341-350`, `routes/student.js:68` | Concentra privilégio (A04). | Inventário efetivo, migração das leituras, REVOKE com teste, rota 410. | **REVOKE: decisão do usuário** |
| P1 | O harness da 047 alterava o fixture retido e misturava banca com HTTP. | `official-delivery-v2-local.cjs` (grupo 6) | Falha não diagnosticável. | Fixture isolado por execução. | Teste local. **Verificado e corrigido** (ver abaixo). |
| P1 | Memória na entrega: Blob + `arrayBuffer` + novo Blob, cerca de 45 MiB por requisição, sem limite de concorrência. | `official-document-delivery.js:36-43` | Esgotamento sob carga. | Hash incremental por stream, reaproveitar o Blob e um semáforo por processo. | P3/P7 |
| P1 | O contrato de erros depende do texto da exceção, sempre com `P0001`. | `sgtca-service.js:228-238`, `official-document-delivery.js:19-20` | Regressões silenciosas. | Catálogo único código → HTTP e teste cruzando com os `RAISE` das migrações. | P1 |
| P1 | **Lacuna de produto**: nenhuma RPC muda um projeto criado pela J01 de `inscrito` para `em_producao`, e `enviar_banca_com_versao` exige `em_producao`. | grep em `database/migrations`; `024:151` | Projetos novos não chegam à banca (J02 → J03). | Definir o evento de transição: tema salvo, primeira versão oficial ou aceite do orientador. | **Decisão de regra de negócio do usuário**. Verificado nesta sessão. |
| P2 | Arquivos densos (linhas de 600+ caracteres) e CSS inline que mantém `style-src 'unsafe-inline'`. | `document-preparation-service.js`, `routes/document-preparations.js`; `dashboard_aluno.html` (859 linhas de CSS) | Dificulta revisão de segurança. | Formatação sem mudar lógica; extrair CSS para `public/`. | P7 |
| P2 | Wrapper de transação por papel copiado em quatro adaptadores; limite de 15 MiB repetido em vários pontos. | `postgres-gateway.js`, `document-worker-postgres.js`, adaptadores de reconciliação | Divergência futura. | Fábrica `createRoleTransaction` e `src/limits.js`. | Refatoração sem mudança de comportamento |
| P2 | Testes de interface por busca de texto. | cerca de 20 arquivos de teste | Prova fraca de comportamento. | Preferir execução em `vm`/DOM, como já fazem os testes de comentários. | — |
| P2 | Quatro eventos de auditoria por entrega (v1 e v2, antes e depois do Storage). | `047:50` | Ruído para a J05. | Distinguir pré e pós em evento futuro. | — |

## Sequência incremental recomendada

**Dentro das autorizações P1–P7 e dos contratos:**

1. ~~Harness 047~~ (concluído).
2. ~~Bloqueio durável do conversor~~ (concluído).
3. Diagnóstico do lock do runtime.
4. Memória e semáforo na entrega.
5. RPCs de leitura contextuais.
6. Catálogo de erros, fábrica de transação e constantes únicas.
7. Rota `/inscrever` passa a responder 410.
8. Formatação e extração do CSS.
9. Integração DOCX conforme o contrato.

**Exigem opinião do usuário antes:**

1. REVOKE dos privilégios legados do `service_role`.
2. ~~Bloqueio também no inspetor PDF~~ (aprovado e implementado em 02/11); bloqueio registrado no PostgreSQL com botão de liberação — aprovado pelo usuário para J05/J06.
3. Credencial de Storage do worker separada da service key.
4. Quem pode liberar um bloqueio, se ele for registrado no banco com auditoria.
5. Evento de transição `inscrito` → `em_producao`.

## Alternativa registrada: bloqueio também no PostgreSQL (não implementada)

**Proposta (numeração a definir; 048–050 já usadas):** uma migração futura criaria `sgtca.bloqueios_processamento_documento`, com estas características:

- só inserção pelo worker;
- reconciliação gravada uma única vez;
- liberação por `sgtca_api`, com permissão própria, justificativa, idempotência e auditoria na mesma transação;
- trigger que impede DELETE e sobrescrita.

`reivindicar_inspecao_documento_v2` seria redefinida para não fazer claim enquanto houver bloqueio aberto, mantendo a recuperação de leases.

**Vantagem:** vale também para um worker em outro host e deixa a liberação auditada.

**Custo:** nova superfície SQL, permissão e interface operacional.

O contrato atual pede o marcador no temporário privado, que foi o que se implementou. A camada SQL fica como opção para decisão.
