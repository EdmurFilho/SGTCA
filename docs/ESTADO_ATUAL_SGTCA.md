# Estado atual do SGTCA — 02/11/2026

Este é o ponto de entrada da retomada. Consolida código e evidências locais disponíveis nesta data; não substitui [AGENTS](../AGENTS.md), [Diretrizes](../DIRETRIZES_SEGURANCA_E_LGPD.md), [Requisitos](../REQUISITOS_E_FEATURES_SGTCA.md) ou [Plano Diretor](../PLANO_DIRETOR_SGTCA.md). Documentação, teste simulado e aprovação para desenvolver não equivalem a controle homologado ou autorização de produção.

Nesta atualização foram revisados documentos e artefatos existentes. Não houve execução de testes da aplicação, SQL, scanner, conversor, servidores ou serviços reais. Não presumir que algum processo esteja ligado. As evidências abaixo têm suas próprias datas e escopos.

## Atualização da sessão de continuidade — 02/11/2026

Detalhes e evidências: [SESSAO_J02_20261102.md](./SESSAO_J02_20261102.md); reavaliação arquitetural: [REAVALIACAO_ARQUITETURA_20261102.md](./REAVALIACAO_ARQUITETURA_20261102.md). Ensaios feitos num contêiner Linux isolado com PostgreSQL **16.15** e Docker locais, porque o PostgreSQL 17.11/Docker Desktop do Windows não estavam alcançáveis e Docker Hub/`database.clamav.net` estavam bloqueados. As seções seguintes deste arquivo preservam o estado anterior; onde divergem, vale esta atualização.

- **047:** causa da falha do grupo 6 comprovada no *harness* (escolhia versão que não era a mais recente; `enviar_banca_com_versao` corretamente só congela a mais recente). Grupo refeito com projeto J01 sintético novo por execução; **6/6 + HTTP 5/5** em bancos novos, repetível. 045–047 intactas. O sintoma `LOCAL` do Windows não foi reproduzido; repetir no 17.11.
- **Lacuna de produto:** nenhuma RPC leva projeto J01 de `inscrito` a `em_producao`; sem isso não há envio à banca. Requer decisão de regra.
- **DOCX:** `converter.py` rejeitaria toda saída do LibreOffice (`/OpenAction` de visualização); corrigido pela opção de exportação, sem relaxar regras. Primeira conversão real em contêiner com inspeção independente do PDF passou, **com imagem sintética e base ClamAV não assinada (não é evidência antimalware)**. Imagens oficiais continuam por reconstruir no Windows. DOCX segue desabilitado.
- **Bloqueio durável:** implementado no temporário privado (marcadores `.pending/.blocked`, runtime `bloqueado`, reconcile explícito que confere ausência). Inspetor PDF ainda sem marcador (decisão pendente).
- **Regressão Linux:** `pnpm check` 618/615/0 falhas/3 ignorados (Windows).

- **Decisões de 02/11 implementadas localmente:** migração 048 (início da produção pela coordenação, lote + exceções), opção B do `/OpenAction`, bloqueio durável também no PDF, migrações 049/050 (API sem `service_role` para dados; REVOKE com asserção). `pnpm check` 649/646/0/3. Revisão independente de 049/050 pendente. Há agora **50 migrações**; 048–050 só foram aplicadas em bancos sintéticos.

- **Tarde de 02/11:** integração DOCX (051/052, worker, entrega do derivado, limpeza) encontrada no ambiente de ensaio, revisada por Opus e corrigida (P1: ausência no Storage; DOCX bruto restrito ao aluno). DOCX continua **desligado por padrão** (API e banco). `pnpm check` 747/744/0/3; todas as suítes SQL/DOCX verdes em PostgreSQL 16 sintético. **52 migrações**; 048–052 só em bancos sintéticos.

## Jornada e produto

| Jornada | Situação real |
| --- | --- |
| J01 — inscrição, projeto e tema | Entregue localmente: inscrição cria projeto sem exigir tema, vagas/idempotência e unicidade por aluno, etapa e ciclo; tema pode ser salvo depois. |
| J01 — experiência inicial | Entregue localmente: Início oferece Meu TCA e Acervo; Meu TCA fica visualmente bloqueado sem projeto; Inscrições aparece durante campanha aberta. Conta fornece identidade/etapa, sem CPF nem seleção entre anos finais/ensino médio. |
| J01B — intervenções | Pendente de decisão sobre acesso histórico após cancelamento/troca. Reinscrição é do aluno e só pode ser acionada por organizadores, administradores e coordenação com permissão específica. Intervenções em projeto vinculado continuam bloqueadas quando a regra atual exige. |
| **J02 — orientação, documentos e revisão** | **Única jornada ativa.** Pareceres, comentários e preparação privada PDF entregues localmente. Entrega oficial PDF v2 homologada em PostgreSQL 16 sintético (02/11), repetição no 17.11 pendente; conversão DOCX isolada com primeiro ensaio real (imagem sintética) e bloqueio durável, sem integração/ativação. |
| J03 — banca, notas e resultados | Fundamentos parciais já existem: composição, versão congelada, liberações, rubrica, membros, agenda e calendário. Avaliações, consolidação/publicação e jornada completa ainda pendentes. |
| J04 — arquivos do acervo histórico | Catálogo, busca por título/tema, metadados e inventário administrativo existem parcialmente. Armazenamento/inspeção/disponibilização de arquivos e jornada completa pendentes. |
| J05 — gestão e relatórios | Consulta de acessos e fundamentos parciais; gestão completa, relatórios e exportações pendentes. |
| J06 — sessões e operação | Pendentes cookies protegidos/CSRF/recuperação conforme projeto, implantação efetiva, restauração, carga e operação institucional. |
| J07 — análise crítica final | Não iniciada. Só depois de implementar o sistema completo; avaliação independente de funcionalidade, aparência, eficiência, segurança e confiabilidade, relatório consolidado e notas 0–10. |

O acervo desejado é uma biblioteca acadêmica autenticada, semelhante a um Google Acadêmico dos TCAs anteriores de todos os alunos, pesquisável por título e tema, com armazenamento e registro institucional. Não confundir esse catálogo com as versões privadas do projeto. Bate-papo continua indicado como futuro dentro de Meu TCA. Google Docs não é obrigatório; `TCAmanager-main/` serve apenas de referência de experiência, sem incorporar seu código à produção.

## J02 implementada e evidência disponível

- **Pareceres:** migrações 042/043, gateway contextual, rascunho privado, publicação explícita, correção justificada e histórico.
- **Comentários:** 044; gerais ou por página/região, publicação, respostas, resolução/reabertura, filtros, paginação, replay e auditoria. Não há OCR nem seleção textual automática. Busca PDF ainda é na página atual.
- **Preparação PDF:** 045/046; tentativa privada → inspeção → prévia → confirmação oficial ou descarte. Inspeção limpa não cria versão oficial automaticamente. `falha_processamento` distingue indisponibilidade operacional de rejeição documental. Limpeza exige chave exata, posse, barreira e rechecagem; objetos oficiais são protegidos.
- **Entrega oficial PDF v2:** 047 e `src/services/official-document-delivery.js`; DTO interno estrito, hash integral, autorização antes/depois do Storage, comparação de metadados, identidade/requestId, bytes autenticados. Fonte e testes focados foram revisados, mas a homologação SQL/HTTP ainda não terminou.
- **Worker PDF:** fila PostgreSQL, login dedicado, temporário privado/ACL Windows, Docker local por ID imutável, rede desligada, limites e remoção confirmada. SDK GET de originais tem limite por chunks antes do Blob e cancelamento/prazo; ainda pode haver Blob de até 15 MiB e cópias.

| Evidência local existente | Resultado e limite |
| --- | --- |
| `.local-test-output/j02-preparation-check.log`, 29/10 | **571 testes: 570 aprovados, 1 Linux ignorado, zero falhas.** Última regressão geral verde localizada; antecede 047 e componentes DOCX. Não representa a árvore atual inteira. |
| `.local-test-output/document-preparations-sql.json` | **18 grupos aprovados**, PostgreSQL 17.11, banco sintético `sgtca_test_e600e444b33e66af`; preservação de fixture legada pequena, permissões, concorrência, replay, auditoria e limpeza. |
| `.local-test-output/document-preparation-http-runtime.json` | **5 grupos aprovados**: HTTP/gateway/login dedicado/worker v2/scanner Docker. Auth é sintético e Storage é mapa em memória; termina na confirmação, sem comprovar entrega oficial posterior. |
| `.local-test-output/official-delivery-v2-sql.json`, 30/10 | **`ok:false`**, cinco grupos concluídos; falha no sexto grupo, de banca, antes de completar integração HTTP. Erro sanitizado `LOCAL`; causa específica não comprovada. Investigar conexão/timeout/locks, sem remover proteções. |
| Mesmo relatório, `applied:false` | Significa que a execução encontrou a RPC v2 e **não reaplicou** a migração. Não significa rollback/desaplicação da 047. |
| `.local-test-output/j02-scanner-real-20261030.json` | `passed:true`; PDFs sintéticos válido, inválido/ativo e hash divergente. Imagem `sha256:c2fe72e4a053ac096b77d12c5827cdfefc2ec96e76f78d09c9df0451197e0af7`. |
| `.local-document-worker/scanner-recovery/last-run.json`, 29/10 | Detecção EICAR isolada em tmpfs, timeout/OOM reais, remoção e scans benignos posteriores. Executor de teste substituído; não comprova detecção em PDF, recuperação de fila/restart nem isolamento contra escapes. |
| Testes focados DOCX e revisão normal anteriores | 15 casos de protocolo/transporte e 10 de entrega PDF/banca passaram nas rodadas registradas na conversa; não há relatório único de regressão geral atual que permita extrapolar esses resultados. |

As capturas da demonstração em `.local-test-output/` registram UX sintética, inclusive prévia/confirmar/descartar e layout móvel. Essa demonstração não comprova banco persistente ou Auth/Storage reais. Relatórios podem estar em diretórios locais ignorados e não acompanhar uma cópia somente do Git; se ausentes, registrar a ausência e repetir o ensaio pertinente, sem inventar resultado.

## Ponto exato da conversão DOCX

Implementados como componentes isolados, **sem ativação na API, worker, SQL ou interface**:

- `infrastructure/document-conversion/`: Dockerfile separado, `converter.py`, `converter-info.py`, testes e README. ZIP/XML conservadores, defusedxml, ClamAV original, LibreOffice sem GUI, qpdf/antimalware do PDF, limite de páginas/tamanho e saída binária enquadrada.
- `src/document-conversion-protocol.js`: parsing incremental estrito, UTF-8/duplicatas/chaves, hash/tamanho, arquivo exclusivo e remoção de parcial.
- `src/infra/document-conversion-container.js`: imagem/daemon locais, temporário validado, entrada somente leitura, orçamento e remoção; latch de falha de limpeza apenas na instância.
- `tests/document-conversion-protocol.test.js` e `tests/document-conversion-container.test.js`: testes focados do transporte, incluindo cancelamento, metadados e encerramento.

**Último ensaio real registrado:** `.local-test-output/docx-converter-real.json`, imagem `sha256:500150f17804664543927b9b1cda380f0866d4c323e813ca5d114587f51707a2`, caso `portuguese` → `transient`, `conversor_indisponivel`, **zero bytes PDF**. Isso é falha, não conversão entregue. Um build posterior consta em `docx-converter-build.log`, mas manifesto de build não prova sucesso nem identifica por si o artefato ensaiado. Não confundir digest de manifest list com ID/config da imagem.

O código/Dockerfile recebeu depois o ajuste `/tmp` → `/work` privado e verificações de órfãos/PID namespace. Ainda falta repetir o ensaio no ID final correspondente ao código. A lista OOXML é conservadora e recusa extensões/estruturas desconhecidas; não alegar compatibilidade geral com Word ou fidelidade visual já validada.

**Todos os aceites das bases ClamAV registradas em 29/30 de outubro estão vencidos em 02/11**, pelo TTL padrão de 24h. Reconstruir sem cache e verificar manifesto/base antes de qualquer novo ensaio; não aumentar o TTL para contornar expiração.

## Migrações e limitações de segurança

Há **47 arquivos de migração** no repositório. 045, 046 e 047 foram aplicadas em homologação sintética e estão **congeladas**. Não as reescrever, renumerar nem reaplicar cegamente. A 047 no disco tem SHA-256 `9c3d7414960f24d9494cef51296dde3c0894a05bdbda8129745cf815ca36bccc`. Antes de corrigir SQL, conferir inventário/estado do banco; usar nova migração 048 ou superior, se ainda livre. A presença do arquivo ou da RPC não comprova implantação remota.

- `service_role` conserva privilégios legados, inclusive SELECT/REFERENCES/TRIGGER em `public.versoes_projeto`; 047 não os removeu. A04/P6 não estão encerrados.
- Limpeza incerta do conversor bloqueia só a instância atual. **Antes de habilitar DOCX**, implementar impedimento durável que sobreviva ao reinício e bloqueie novo claim até reconciliação/manual comprovada; não apagar locks automaticamente.
- Orçamento global DOCX proposto: 240s monotônicos e lease específico de 300s, ainda sem implementação SQL/worker e sem medição completa. O prazo do adaptador isolado não comprova download + conversão + segunda inspeção + upload + limpeza.
- Faltam persistência/proveniência dos derivados por execução/posse, entrega autorizada original/derivado, grants/RPCs, promoção, reconciliação e integração UI. Não basta liberar MIME DOCX.
- Falta homologar serviços Auth/Storage reais, carga/consumo agregado, recuperação completa, implantação/TLS, backups/restauração e decisões institucionais. Não há certificação LGPD ou liberação oficial.

## Próxima sequência de trabalho

1. Ler o [handoff detalhado](./HANDOFF_CONTINUACAO.md) e confirmar estado do workspace e artefatos sem descartar alterações locais.
2. Concluir 047: reproduzir o sexto grupo da banca e a integração HTTP com PostgreSQL, tratando a causa comprovada. Depois executar a regressão geral sobre a árvore estável.
3. Reconstruir/verificar imagens vencidas; concluir conversão sintética real no ID final e a inspeção independente do PDF pelo adaptador existente. Testar também rejeições, timeout/OOM, órfãos e remoção.
4. Fechar bloqueio durável após limpeza incerta. Só então integrar o [contrato DOCX](./CONTRATO_CONVERSAO_DOCX.md) com SQL incremental, worker, entrega e UI, mantendo PDF legado e confirmação explícita.
5. Concluir J02 antes de avançar para J03. Não iniciar o crítico final agora.

## Operação local e autorizações

Desenvolvimento em `C:\Projects\SGTCA`, PowerShell, Node 24, pnpm conforme lockfile. PostgreSQL portátil 17.11 em `127.0.0.1:55432`, administrador local separado; credenciais privadas não devem ser impressas. `psql.exe` foi bloqueado pelo sistema: usar os helpers Node/`pg` já existentes. Durante recovery `57P03`, aguardar; houve inicializações de 2–4 minutos. Não reiniciar repetidamente nem remover PID/lock. Ver [operação PostgreSQL](../database/POSTGRES_LOCAL.md).

Docker Desktop instalado por usuário; CLI em `C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe`, endpoint explícito `npipe:////./pipe/docker_engine`. Não presumir daemon ativo. Não reinstalar, alterar proteções do Windows ou aceitar contratos automaticamente para resolver falha de teste.

Aprovação P1–P7 é persistente para implementação/homologação **locais com dados sintéticos**, incluindo servidor, navegador lateral e instância PostgreSQL/Docker locais autorizados. Não pedir novamente para esse mesmo escopo. Não autoriza publicação, infraestrutura remota, serviços/dados reais, exclusão de dados reais ou conformidade legal. Seguir [AGENTS](../AGENTS.md) e [proposta aprovada](./PROPOSTA_CONCLUSAO_SISTEMA.md).

Para UX, iniciar explicitamente a demonstração conforme [acesso local](./ACESSO_DEMONSTRACAO_LOCAL.md); contas ali são públicas e sintéticas. A demo aceita somente o PDF fixo no modo `--review`, simula processamento e perde alterações ao reiniciar. Não confundir seu login com Auth ou SQL real.
