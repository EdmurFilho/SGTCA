# Decisões de 03/11/2026 — DOCX + PDF juntos (J02)

Direção do usuário: PDF e DOCX permanecem no escopo da J02; revisões independentes de alto risco ocorrem **ao final de cada funcionalidade** (não por etapa); testes de validação rodam no Windows do usuário; pendências decididas de uma vez.

| # | Decisão | Implementação |
|---|---|---|
| 1 | DOCX original baixável **só pelo aluno**; orientador/banca recebem o PDF derivado inspecionado | Já era o comportamento; mantido e testado (docx-conversion/http) |
| 2 | API só confere tamanho, extensão e assinatura ZIP; inspeção profunda (OOXML, macros, vínculos externos, antivírus) só nos contêineres isolados | `inspectDocxBuffer` removido de `document-preparation-service.js`; módulo permanece para testes/uso futuro. DOCX com macro é recebido e **rejeitado pelo worker** (teste HTTP ajustado: 201 + descarte) |
| 3 | Versões com `chave_pdf` legado são **classificadas como PDF legado**, sem apagar nem fabricar evidência | 051: tabela append-only `sgtca.versoes_pdf_legado` (RLS forçada, sem privilégio a nenhum papel), `chave_pdf` oficial vira NULL, evento `versao.pdf_legado_classificada`. Continuam indisponíveis para entrega v2 |
| 4 | DOCX habilitado por **script auditado após testes com imagens oficiais no Windows** | `scripts/set-docx-enabled.cjs` (simulação por padrão; `--aplicar` para efetivar). Exige: `--env-file` da API com `DOCX_PREPARATION_ENABLED` coerente com o alvo; para ligar, relatório JSON com `ok:true`, `officialImages:true`, `converterImage`/`inspectorImage` (`sha256:<64 hex>`) e `clamavSignaturesDate` (AAAA-MM-DD). Flag + evento de auditoria na mesma transação; credencial só por `SGTCA_ADMIN_DATABASE_URL` (fora do repositório) |

A 051 continua **desligada por padrão** (`docx_habilitado=false`). Nada foi aplicado fora de bancos sintéticos.

## Roteiro no seu Windows (PowerShell, na raiz do projeto)
1. Docker Desktop ligado. `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verificar-windows.ps1 -ConstruirImagens -Completo`
2. Opcional: DOCX sintéticos reais em `.local-samples\docx` (prefixos `aceitar-` / `recusar-`).
3. Envie-me `.local-test-output\windows-*\resumo.txt` e `resumo.json` (sem dados reais). Falhas não interrompem os demais passos.
4. Com tudo verde e imagens oficiais (ClamAV vigente), gero o relatório de homologação e você roda `node scripts\set-docx-enabled.cjs --ligar --env-file <env da API> --relatorio <json>` (simulação) e depois com `--aplicar`.

## Pendências residuais (sem decisão necessária agora)
Retenção dos derivados; fidelidade/fontes (amostras reais do passo 2); medição de 240 s/300 s; preflight do conversor por ciclo do worker; policy legada `USING(true)` e `SELECT(email)` do dono (só detecção). Revisão independente de alto risco: única, ao concluir a J02.

## Resultado no Windows, PostgreSQL 17.11 (04/11/2026) — sem Docker
Passaram: testes Node (`node --check server.js` + `node --test tests/*.test.js`), conversor Python (com defusedxml), SQL 045–046 (18), 047 (6), 048 (15), 049/050 (27), 051 (23), 052 (6), HTTP DOCX (12) e `run-local` 251/251.
Achados da execução real: (1) PG 17 acrescenta o privilégio `MAINTAIN` ao `ALL` de tabelas — verificações de privilégio efetivo na 050/051 e nos testes agora incluem `MAINTAIN` quando `server_version_num >= 170000`; (2) o rollback da 050 depende da versão: `docs/rollback_050.sql` (PG 16) e `docs/rollback_050.pg17.sql` (PG 17), ambos conferidos pelo teste, que também prova que aplicar a reversão restaura exatamente a linha de base; (3) `verificar-windows.ps1` corrigido (cast `[void]` em pipeline, PostgreSQL herdando canais de saída, `pnpm` ausente do PATH, Python fora da pasta do conversor).
**Não executado:** build das imagens oficiais, conversão DOCX real, scanner PDF real e worker com Docker — Docker Desktop estava parado. Sem isso não há relatório de homologação e o DOCX segue desligado.


## Atualização 05/11/2026 — homologação concluída
- Homologação com imagens oficiais **verde** (`docs/homologacao/HOMOLOGACAO_DOCX_20261105.md`/`.json`). DOCX segue **desligado** até pedido explícito do usuário.
- **Medição 240 s/300 s:** no worker real (Windows + Docker), DOCX limpo levou 18,5 s de trabalho contado contra o orçamento de 240 s (27,8 s no total da execução, com os dois preflights); DOCX com macro 0,9 s; commit ambíguo 18,3 s; PDF direto 7,4 s no total. Folga ampla; os limites não foram alterados.
- **Preflight do conversor por ciclo:** já implementado em `src/document-worker-runtime.js` — cada execução faz o preflight do conversor ANTES de reivindicar; sem preflight válido (imagem ausente, base de assinaturas vencida, bloqueio durável) a tarefa DOCX fica pendente e o worker processa só PDF. Exercitado no passo 37.
- **Ainda dependem do usuário:** política de retenção do original DOCX e do PDF derivado (por quanto tempo guardar versões substituídas/descartadas) e fidelidade de fontes/layout com amostras reais (documentos sintéticos parecidos com os da escola, sem dados de alunos).
