# Quadro único de desenvolvimento do SGTCA

Atualização: **08/11/2026**. Este arquivo é a referência de andamento; o [estado consolidado](./ESTADO_ATUAL_SGTCA.md) detalha o checkpoint e o [handoff](./HANDOFF_CONTINUACAO.md) orienta a troca de agente. Requisitos e Plano Diretor continuam definindo o produto. Esta revisão foi documental, sem novos testes ou serviços iniciados; registros datados abaixo preservam seu escopo.

| Jornada | Estado | Resultado esperado / impedimento |
| --- | --- | --- |
| J01 — Inscrição, projeto e tema | Concluído | Entrega local verificada em 25/10: confirmação cria o projeto, link explícito, tema salvo/recarregado e replay sem duplicação. 410 testes da aplicação e 42 cenários focados PostgreSQL/HTTP aprovados; demonstração conferida no navegador. |
| J01 — Ajuste de experiência solicitado | Concluído localmente | Início com Meu TCA/Acervo, bloqueio visual sem projeto, Inscrições apenas durante abertura, escolha → revisão → confirmação sem CPF ou seleção de segmento; bate-papo futuro dentro do projeto. 425 testes da aplicação aprovados e fluxo conferido no navegador. |
| J01B — Intervenções na inscrição | Concluída (pendente revisão independente) | Troca de orientador com projeto (057) e cancelamento com projeto + reinscrição pela coordenação (058), 06/11/2026. |
| J02 — Orientação, documentos e revisão | Em andamento | **02/11:** migrações 048 (início da produção pela coordenação), 049/050 (redução do `service_role`) e opção B do `/OpenAction`/bloqueio PDF implementadas localmente (`pnpm check` 649/646/0/3; revisão de 049/050 pendente). 047 homologada em PostgreSQL 16 sintético (6/6 SQL + 5 HTTP) após corrigir o harness de banca; repetir no 17.11. DOCX: primeira conversão real + inspeção independente com imagem sintética (não antimalware), defeito `/OpenAction` corrigido, bloqueio durável implementado; imagens oficiais por reconstruir no Windows; DOCX desabilitado. Decisões pendentes: transição `inscrito`→`em_producao`, `/OpenAction` em PDFs enviados, alcance do bloqueio, REVOKE `service_role`. Ver `SESSAO_J02_20261102.md`. Registro anterior: Revisão, comentários e preparação PDF entregues localmente (18 grupos SQL, cinco integrados e UX sintética). Entrega oficial047 implementada, mas último SQL `ok:false` após cinco grupos. DOCX isolado tem código/testes focados; último ensaio real falhou sem PDF. Integração DOCX, recuperação completa e serviços reais pendentes. |
| J03 — Banca, notas e resultados | Implementada em ambiente sintético (05/11; pós-banca e versão final em 08/11, migração 061) — revisões de 053 e 061 feitas | Migração 053: modelos de avaliação configuráveis pela coordenação (critérios, pesos opcionais, equação com presets, casas decimais, botão Testar), avaliação por membro, ausência, alteração só pela coordenação, resultado (orientador e coordenação veem; aluno após liberação) e registro de reprovação/revogação. |
| J04 — Arquivos do acervo histórico | Em andamento — A1/A2/A3, autorização, gestão (054–060) e TCAs do sistema no acervo com retirada a pedido (062/063) em ambiente sintético | Envio privado de PDF (15 MB, configurável), inspeção, leitura (prévia para todos; download para professores e coordenação), autorização do aluno, gestão pela coordenação, "Prontos para o acervo" e "Meus TCAs no acervo" (permitir a publicação; retirada no dia seguinte, cancelável); avaliação da banca no acervo (064). Pendente: lote A4 (aguarda coordenação). |
| J05 — Gestão administrativa e relatórios | Pendente | Completar gestão e exportações com escopo e auditoria. |
| J06 — Sessões e operação | Pendente | Concluir sessão protegida, recuperação, implantação e homologação operacional. |
| J07 — Análise crítica final | Pendente | Agente independente usa o sistema completo, entrega relatório/notas e verifica correções após implementação. |

### Preparação privada PDF — verificação local (29/10, consolidada em 30/10/2026)

Migrações 045/046 aplicadas e congeladas; API de preparações, worker v2, reconciliação e interface implementados conforme [contrato](./CONTRATO_PREPARACAO_DOCUMENTO.md). O endpoint antigo de upload não cria versões e devolve incompatibilidade antes de interpretar os bytes. Preparar/inspecionar habilita somente prévia privada; confirmação explícita promove os metadados e a autorização da versão, sem copiar objetos. DOCX continua bloqueado neste protocolo.

PostgreSQL 17.11 sintético: **18 grupos aprovados**, banco final `sgtca_test_e600e444b33e66af`, evidências `.local-test-output/document-preparations-sql.json` e `.local-postgres/document-preparations-evidence.json`. Inclui privacidade, grants/RLS, preservação de uma versão legada e sua tarefa/resultado, promoção única, auditoria com rollback, contexto revogado durante espera, corridas, limite de versões, limpeza e falha operacional distinta de rejeição. O snapshot é uma fixture pequena; não representa migração validada de dados reais. A identidade e as evidências de inspeção dessa suíte são sintéticas. Integração adicional passou **5 grupos HTTP/gateway/login dedicado/scanner Docker real**, em `.local-test-output/document-preparation-http-runtime.json`: quarentena sem versão, prévia bloqueada antes da inspeção, PDF inspecionado pelo worker v2, bytes conferidos e confirmação/replay únicos. Auth e Storage usam adaptadores sintéticos locais; não foram homologados serviços reais nem entrega oficial após confirmar.

Regressão geral: **570 aprovados, 1 ignorado de Linux, zero falhas** em `.local-test-output/j02-preparation-check.log`. Validação independente normal passou 40 casos de SDK/worker/serviço e quatro verificações adicionais do limite de GET; originais privados agora são limitados por chunks antes do Blob, com cancelamento e prazo efetivos. API e fábrica do worker usam o wrapper. Ainda há Blob de até 15 MiB e possíveis cópias; consumo sob concorrência permanece sem medição.

Navegador da demonstração em memória: preparar o PDF fixo → conferir → confirmar versão 2 → abrir revisão; descarte preservou histórico oficial. Pareceres/comentários de versões distintas não se misturam no teste da fixture. Foram corrigidos aviso de saída com operação ambígua, retorno BFCache, seleção do projeto e layout móvel. Em 390px configurados, a área útil e a largura da página foram ambas 375px, sem overflow externo, e o PDF ajustou a largura. Capturas: `.local-test-output/preparation-private-preview-styled.png` e `.local-test-output/preparation-mobile-fixed.png`. Essa demonstração aceita exclusivamente o PDF sintético conhecido e simula processamento; não comprova Auth/Storage, antimalware ou persistência reais.

O recorte de preparação PDF está entregue localmente, com os limites descritos. **Consolidação02/11:** hash integral e reautorização na entrega oficial foram implementados na047 e serviço dedicado; o relatório `official-delivery-v2-sql.json` ainda tem `ok:false`, cinco grupos concluídos e falha no sexto/banca, sem causa específica comprovada. `applied:false` significa que a RPC já existia e não foi reaplicada;047 continua congelada. Conversor/transporte DOCX isolados têm código e15 testes focados relatados; `docx-converter-real.json` registra falha transitória sem PDF. Build posterior e ajuste de `/tmp` exigem novo ensaio no ID correspondente. Bases ClamAV registradas em outubro estão vencidas. DOCX segue desabilitado; não houve publicação, acesso a dados reais ou crítico final.

## Aceite verificado da J01

- Confirmação dispensa tema, deriva aluno e contexto no servidor e cria inscrição, projeto, ocupação e auditoria juntos.
- Resposta e replay devolvem o mesmo UUID do projeto; nova tentativa não duplica vagas ou trabalhos.
- Um aluno não possui dois projetos na mesma etapa/ciclo, inclusive entre campanhas diferentes; contextos distintos permanecem separados.
- Projeto novo começa sem tema; o aluno abre o UUID confirmado, salva o tema e o reencontra ao recarregar.
- Terceiros, ator inativo, campanha fechada, oferta inválida e falta de permissão não leem nem alteram o projeto.
- Legado preserva IDs, autoria, datas, filhos e contadores. Relação histórica ambígua impede ativação, sem associação presumida.
- Verificação local inclui jornada HTTP e casos SQL focados de corrida, replay e rollback; regressão geral somente após integração estável.

## Execução

O ajuste de experiência alterou `inicio.html`, `public/home.js`, navegação de sessão/serviço, `campanhas.html`, `public/campaigns.js`, `public/campaigns.css`, `dashboard_aluno.html` e testes/fixture de demonstração relacionados. Conta e etapa vêm do cadastro; nenhum novo campo CPF/segmento é pedido. Inscrições aparece segundo o estado efetivo retornado pelo servidor, com atualização periódica do início. O bate-papo fica desabilitado, marcado “Em breve”, dentro de Meu TCA.

Verificação do ajuste: `pnpm check` passou **425/425**, incluindo 22 casos de interface de campanhas. Validação normal independente identificou e confirmou correções de foco no polling, remoção da oferta revisada e preservação de tentativa ambígua ao voltar à lista/visitar outra campanha. Não houve nova migração ou mudança de autorização SQL neste ajuste; os testes de interface/serviço não ampliam a evidência de segurança do banco. Evidência da execução em `.local-test-output/home-enrollment-check.log`.

No navegador da demonstração sintética, foram conferidos início sem projeto (cadeado, sem link), escolha → revisão → retorno → confirmação → Meu TCA com bate-papo desabilitado → início com projeto liberado. Capturas: `.local-test-output/home-no-project.png`, `enrollment-review.png`, `my-tca-chat-future.png` e `home-active-project.png` no mesmo diretório. A demonstração guarda dados em memória e não comprova Auth/Storage reais nem produção. A análise crítica completa continua reservada para J07.

Uma jornada ativa. Sol implementa; Astra resolve arquitetura/segurança e faz validação normal necessária; Luna atende tarefas mecânicas. Paralelismo somente em arquivos independentes da mesma jornada. Durante J02, não iniciar outros módulos. Teste indisponível vira limitação explícita, nunca aprovação. A aprovação P1–P7 permanece válida para desenvolvimento local; não autoriza publicação, serviços reais ou descarte de dados reais.

## Evidência e limites da J01

Banco sintético preservado `sgtca_test_d3ab33a3c7ea84c1`, PostgreSQL 17.11; migrações 001–041 aplicadas no foco. A identidade Auth e o perfil próprio do teste HTTP são sintéticos; Express, serviços, gateway e operações de domínio usam PostgreSQL real e login sem privilégios administrativos. Revisão normal independente confirmou as correções de recusa403 e ordem de locks do tema, com 20 testes focais. O crítico final permanece reservado para a implementação completa.

Servidor de demonstração: http://127.0.0.1:4317; dados apenas em memória. Fluxo visual confirmado no painel lateral: campanha → inscrição → UUID → tema vazio → salvar → recarregar. Evidência local em `.local-test-output/j01-project-browser.png`. A demonstração não comprova persistência após reiniciar servidor, Auth/Storage reais ou produção.

A regressão SQL geral anterior continuou sem conclusão por falha de processo do Windows; a entrega J01 executou o foco da jornada. A liberação oficial, homologação de serviços reais e recuperação continuam pendentes. Não foi publicado ou eliminado dado real. J02 é agora a jornada ativa.

## J02 — Primeira fatia entregue localmente em 26/10/2026

- Orientador abre `/advisor-review` a partir dos arquivos do projeto. Documento e parecer ficam lado a lado, com rascunho privado, publicação explícita e correção justificada preservando o histórico.
- A leitura usa o novo serviço `src/services/advisor-review-service.js`, GET em `src/routes/professor.js` e migração **042**. Ator/contexto/recurso são revalidados; rascunhos de outro orientador permanecem ocultos e ações são calculadas no backend. A escrita continua na RPC **007**, com suas verificações e limitações; esta entrega não a apresenta como migrada ao gateway contextual.
- `public/pdf-preview.js` compartilha PDF.js **6.4.299** local entre `revisao_orientador.html`/`public/advisor-review.js` e `revisao_versao.html`/`public/review-version.js`. Há páginas, zoom, ajuste à largura e busca na página atual. Bytes vêm da API autenticada; não há URL pública de Storage nem execução de scripts do PDF. O componente cancela tarefas ao sair ou perder acesso. Há limites de páginas, pixels e imagens/canvases intermediários, sem alegar teto absoluto de memória do navegador.
- `src/routes/pdf-assets.js` e `src/app.js` servem somente módulos/recursos do pacote em lista fechada. `src/middleware/security-headers.js` permite Blob somente para frames legados; scripts e objetos continuam restritos. O lockfile foi atualizado; a auditoria de produção retornou zero avisos depois das correções compatíveis de `body-parser` e `proxy-addr` (evidência pontual, não garantia de ausência de vulnerabilidades).
- Interface: aviso de saída com texto não salvo, tentativa incerta preservada, conflito exige atualização sem apagar texto, prévia removida após bloqueio e limpeza/revalidação de sessão e BFCache. Revisão normal independente verificou essas correções; não é a análise crítica final J07.

**Verificações:** `pnpm check` passou **457/457**; log em `.local-test-output/j02-review-check.log`. `node database/tests/run-local.cjs --advisor-review-only` passou **51/51** cenários PostgreSQL 17.11 (nove específicos de 042), banco sintético preservado `sgtca_test_0b9998ea9fd899d7`; relatório em `database/tests/last-sql-test.json`. Não se alteraram migrações já aplicadas. Casos incluem privacidade, perfil/contexto bloqueado, IDs cruzados, grants, estados não liberados e projeto nulo recusado integralmente.

**Demonstração:** `node scripts/demo-local.cjs --review` em http://127.0.0.1:4317 adiciona somente PDF fictício preparado e pareceres em memória; o aviso explica que inspeção real não foi executada e uploads continuam indisponíveis. Isso fica em `tests/helpers/advisor-review-preview.cjs`, separado do processamento normal. No navegador, a orientadora salvou rascunho invisível ao aluno, publicou e o aluno passou a receber o parecer. Uma segunda publicação justificada preservou a primeira revisão nas duas contas. PDF, ajuste à largura e busca foram conferidos na renderização real; capturas em `.local-test-output/j02-student-published.png` e `.local-test-output/j02-advisor-review.png`. A demonstração não é evidência de scanner, conversor, Storage ou Auth reais.

**Para concluir J02:** executar processamento real isolado e sua operação/recuperação; completar DOCX → PDF derivado com inspeção e autorização; separar tentativa processada da confirmação pedagógica da versão oficial; finalizar homologação dos comentários. Busca em todo o documento também permanece pendente. O bate-papo continua reservado para desenvolvimento futuro. Não foi iniciada J03 nem acionado o crítico final.

### Comentários de orientação — entrega local verificada (29/10/2026)

A migração incremental 044 e o gateway implementam rascunhos privados do autor, publicação, respostas, resolução/reabertura, histórico append-only, autorização contextual, limites, paginação e replay idempotente. A evidência PostgreSQL local sintética registra 15/15 grupos aprovados (`.local-postgres/review-comments-evidence.json`), incluindo troca de orientador, revogação durante espera, IDs cruzados/NULL, guardas de proprietário, RLS forçada, falha de auditoria com rollback, concorrência, limites e paginação. O harness de identidade real foi bloqueado deliberadamente pelas proteções das migrações 038/041; fixtures de autores históricos não contornaram essas proteções. Auth/Storage reais não foram testados.

Backend HTTP e composição passaram 22 casos; a suíte geral mais recente antes dos aprimoramentos de navegação passou 524 testes e ignorou 1 cenário Linux (`.local-test-output/j02-comments-final-check.log`), não cobrindo alterações posteriores. Testes locais de regiões passaram 28 casos. No browser sintético foram conferidos rascunho invisível ao aluno, publicação, resposta, resolução/reabertura, navegação de página PDF e arraste de região; a captura está em `.local-test-output/comments-orientation-history.png`. A demonstração é em memória, na porta 4317, e não comprova serviços reais.

As corridas de navegação atrasada e troca do compositor durante seleção foram corrigidas e revalidadas independentemente: **55 testes focados passaram**. A verificação geral posterior passou **532 testes, 1 ignorado de Linux e zero falhas** (533 no total), em `.local-test-output/j02-comments-region-final-check.log`. No navegador, após renovar a sessão sintética, o salto para a âncora mostrou a região publicada no PDF; captura `.local-test-output/comments-pdf-region-final.png`. A seleção usa mouse/toque e alternativa por porcentagens com teclado; seleção textual automática e OCR não foram entregues. Comentários estão **entregues localmente**, sem encerrar J02 nem liberar uso com dados reais. O contrato e critérios estão em [comentários de orientação](./CONTRATO_COMENTARIOS_ORIENTACAO.md).

### Avanço de 28/10 — Gravação contextual de pareceres

A migração incremental `database/migrations/202610280043_contextual_advisor_review_write.sql` integra a escrita ao mesmo contexto do projeto utilizado na leitura. O serviço `src/services/advisor-review-service.js` salva pelo gateway; `src/services/sgtca-service.js` deixou de usar a RPC privilegiada diretamente para esta mutação. `src/routes/professor.js` mantém o contrato HTTP e transmite o identificador da requisição. A autoria de retorno deve coincidir com o ator autenticado; falha no contrato é recusada dentro da transação.

A autorização é revalidada após esperas nos locks. Versão cruzada, sem inspeção aprovada, congelada, contexto bloqueado/revogado e rascunho de outro orientador não podem ser alterados. A 007 permanece como núcleo interno de histórico, publicação, correção justificada, idempotência e auditoria; execução direta das duas entradas legadas é revogada da API e de `service_role`. Não houve concessão de tabelas ao papel da API. Isso substitui a limitação de escrita descrita na entrega histórica de 26/10; não conclui a migração dos demais serviços do sistema.

**Verificação:** `pnpm check` passou **462/462**, log `.local-test-output/j02-write-check.log`. O modo `node database/tests/run-local.cjs --advisor-review-write-only` passou **63/63** (51 anteriores + 12 específicos de escrita), PostgreSQL 17.11, banco sintético preservado `sgtca_test_704c558a1f0e2c44`; evidência em `database/tests/last-sql-test.json` e cópia local `.local-test-output/j02-write-sql.json`. Inclui disputa entre duas abas e revogação durante espera no projeto e no parecer, sem alteração indevida ou duplicação de evento no replay. Revisão normal independente não encontrou bloqueador concreto; não é o crítico final.

**Limites:** cancelamento de inscrição com workspace permanece impedido pela invariante existente; o ensaio confirma esse impedimento e a preservação do estado, sem alegar teste da escrita em um estado cancelado inalcançável. A suíte não homologa todos os cenários de troca concorrente de orientador ou falha de auditoria nem substitui a regressão SQL geral. Auth/Storage reais, processamento e produção continuam pendentes. Os testes da API de demonstração usam dados em memória e não comprovam estes controles PostgreSQL.

### Avanço de 28/10 — Preparação do processamento isolado

Implementados `src/document-worker-config.js`, `src/document-worker-runtime.js`, `scripts/process-document.cjs` e `src/infra/document-inspection-container.js`, reutilizando os adaptadores privados de fila e Storage. A execução trata uma tarefa, exige preflight antes de Pool/Storage/aquisição e mantém lock exclusivo por diretório temporário. Sem Docker/imagem/base válida, o arquivo não é processado nem aprovado. A CLI sem configuração retornou somente `{"status":"indisponivel"}`, sem acessar serviços.

A imagem usa qpdf e ClamAV, ID `sha256` obrigatório, daemon local, rede desabilitada, usuário sem privilégios, arquivo único somente leitura, filesystem somente leitura e limites de CPU/memória/processos/saída/tempo. A remoção é solicitada e sua ausência conferida; falha na limpeza impede aprovação. A base tem TTL interno padrão de 24h (máximo configurável de 48h), conferido pela data efetiva informada pelo ClamAV. Interrupções/OOM são falhas transitórias, sem classificar o documento como estruturalmente inválido. O banco do worker só aceita loopback; suporte remoto precisa de TLS com validação de certificado.

Receita, manifesto e testes Python estão em `infrastructure/document-inspection/`; guia e modelo de ambiente em [operação local](../infrastructure/document-inspection/README.md) e `docs/document-worker.env.example`. Arquivos `.env.*` e temporários locais foram adicionados às exclusões do Git. O scanner não recebe credenciais do coordenador. Nenhum componente do Windows foi instalado, nenhuma imagem construída e nenhum serviço real acessado.

**Verificações:** `pnpm check` passou **484 testes, 0 falhas e 1 ignorado** (permissões Linux, em host Windows); log `.local-test-output/j02-worker-check.log`. `python -m unittest discover -s infrastructure/document-inspection -p test_inspector_info.py` passou **3/3**. Validação normal independente confirmou as correções de banco remoto sem TLS e morte do scanner tratada como rejeição definitiva: **22 testes passaram e 1 Linux foi ignorado** no foco revalidado. Não foi acionado o crítico final.

**Pendências explícitas:** Docker/WSL ausentes impedem ensaio real de scanner e isolamento; é necessário escolher e preparar o ambiente antes de homologar. ACL privada do temporário Windows, recursos e interrupção precisam de evidência operacional. O lock não garante exclusão entre diretórios/hosts distintos; não há deadline explícito do SDK de Storage nesta composição. Faltam provisionamento do login/Storage reais, operação/recuperação e conversão DOCX. J02 continua em andamento, sem aprovação para dados reais ou produção.

### Instalação local autorizada — 28/10/2026

Após o usuário autorizar expressamente instalar Docker/WSL, foram verificados Windows 11 Home x64, virtualização ativa, aproximadamente 32 GB de RAM e 194 GB livres. O WSL 3.0.3 foi instalado com `--no-distribution` e a plataforma de máquina virtual foi habilitada; o instalador terminou com código 0 e informou necessidade de reinício. O script pontual `scripts/install-wsl-local.ps1` solicitou elevação pelo UAC, sem alterar a política de execução nem reiniciar automaticamente.

Docker Desktop **4.97.0.244584** foi baixado do domínio oficial `desktop.docker.com`, com assinatura Authenticode **Valid**, emissor Docker Inc. SHA-256 local do instalador: `2668273F82B342A058A28F9AB53EA7BDDDE10BB6D51307CE2EC54C2D36459744` (registro de integridade; não foi comparado a checksum independente publicado). Instalação por usuário, backend WSL 2 e sem integração Windows containers, concluída com código 0. Não se usou `--accept-license`. Cliente confirmado: Docker **29.9.2**, build `a82e528`, em `%LOCALAPPDATA%\Programs\DockerDesktop\resources\bin\docker.exe`. O instalador fica em `.local-installers/`, excluído do Git.

**Pendente para continuar:** o usuário deve salvar seu trabalho, reiniciar o Windows e abrir Docker Desktop para avaliar/aceitar o contrato de uso pessoalmente, se concordar. Não houve reinício automático, aceite de contrato, teste do engine, build da imagem ou inspeção real de documentos. Isso atualiza a ausência de componentes registrada acima, mas não homologa o processamento. Após esses passos, verificar cliente/servidor, construir a imagem fixada e executar casos sintéticos antes de qualquer liberação.

### Diagnóstico da primeira abertura do Docker — 28/10/2026

- Após o reinício do Windows, o lançador 4.97.0 falhou por ausência da chave `SOFTWARE\Docker Inc.\Docker Desktop` em HKCU/HKLM. Atalho correto e assinatura do lançador válida; entrada de desinstalação HKCU preservada.
- Reaplicação do instalador oficial assinado, com os mesmos parâmetros por usuário, retornou código 3: `Existing installation is up to date`. Não reparou o registro.
- Não foram criadas chaves de registro manualmente, aceitos termos, removidos dados ou iniciados testes de inspeção. Engine continua não homologado.
- Alternativa proposta: substituir instalação por usuário por instalação oficial para todos os usuários. Exige administrador e amplia escopo/privilégios; aguarda decisão do usuário. Antes de desinstalar, verificar novamente e preservar dados Docker existentes. Referências: https://github.com/docker/desktop-feedback/issues/677 e https://docs.docker.com/desktop/setup/install/windows-install/.

### Reinstalação por usuário executada — 28/10/2026

- Usuário autorizou expressamente desinstalar e reinstalar no mesmo modo por usuário. Antes da remoção não foram encontrados processos Docker nem discos VHDX em LOCALAPPDATA/Docker. Nenhuma distribuição WSL foi listada. Não houve remoção manual de diretórios ou alteração manual de registro.
- Desinstalador oficial e instalador com assinatura Docker Inc válida retornaram código 0. Reinstalado Desktop 4.97.0 com `--user --backend=wsl-2 --no-windows-containers --quiet`, sem aceite automático de licença.
- A abertura subsequente iniciou backend/interface sem repetir o erro naquele lançamento. Consulta ao endpoint local explícito `npipe:////./pipe/docker_engine` confirmou Server 29.9.2, linux/amd64, API 1.56, kernel WSL2 6.18.54.1; retorno 0.
- As chaves consultadas ainda estavam ausentes antes da abertura; não se afirma causa raiz corrigida nem estabilidade entre reinícios. Se a falha reaparecer, preservar logs e investigar. Nenhuma troca para instalação de todos os usuários foi necessária.
- Imagem de inspeção, ClamAV/qpdf, isolamento e processamento real de documentos ainda aguardam homologação.

### Ensaio real sintético do scanner — 28/10/2026

- Build inicial detectou ClamAV 1.4.3. Foi substituído pela base oficial 1.4.6 fixada em digest, com healthcheck de daemon desativado e entrypoint explícito; o apt não substitui o scanner. Piso de versões estáveis revisadas conferido no preflight, inclusive negativa para versão com newline.
- Build corrigido: `sha256:72fc3da7cfa2dde929ccfde6c38b839c1bbe902e0d471038a3ccbb87cb76a15f`; ClamAV 1.4.6/qpdf 12.2.0; assinaturas 28167, `2026-10-28T06:24:17Z`. TTL padrão 24h continua obrigatório.
- Harness `scripts/test-document-container-local.cjs` passou com ferramentas reais: válido limpo; malformado, ação automática inerte e hash divergente recusados; temporários privados e limpeza de contêineres conferidos. Evidência `.local-test-output/j02-scanner-real.json`.
- Sonda separada: UID 65532, CapEff zero, NoNewPrivs 1, sem rotas, escrita na raiz negada e em /tmp permitida. HostConfig confirma rede none, raiz somente leitura, 1536 MiB, memória+swap 1536 MiB, 1 CPU, 64 PIDs, sem portas publicadas ou volumes automáticos. Evidências `.local-test-output/j02-scanner-isolation-config.json` e `j02-scanner-isolation-output.txt`; não é prova contra escape.
- `pnpm check`: 486 testes, 485 passaram, 1 Linux ignorado, zero falhas. Ajuste canônico posterior: 16 passaram/1 Linux ignorado no foco. Revisão normal independente Astra não encontrou bloqueador e recomendou o ajuste canônico já atendido. Crítico final não acionado.
- Pendências: teste de detecção antimalware, interrupção/OOM e recuperação reais, integração completa de fila/Storage e identidade exclusiva, ACL operacional do worker, deadline do SDK, DOCX e demais itens J02. A ACL verificada pertence apenas ao temporário sintético do harness. Nenhum dado de aluno ou serviço remoto foi usado. Nenhuma aprovação de produção.

### Evidência local de 29/10 — integração do worker e ACL temporária

O worker agora valida a ACL Windows do diretório temporário antes de reivindicar uma tarefa: proprietário atual, DACL canônica e permissões limitadas ao usuário atual, SYSTEM e Administradores. ACL ampla, proprietário incorreto ou herança para terceiros são recusados; a herança privada confiável é permitida. Ensaios com diretório privado e com permissões ampliadas confirmaram bloqueio antes de qualquer ação do runtime. O download do Storage usa timeout padrão de 15 segundos com `AbortSignal` real propagado pelo SDK, cancela o fluxo e sanitiza erros; isso não limita o tamanho do Blob materializado em memória. Conclusão transitória ocorre uma vez e falha de limpeza mantém o documento sem inspeção/aprovação.

**Evidências:** `pnpm check` passou **500 testes, 499 aprovados, 1 ignorado (Linux), 0 falhas**, em `.local-test-output/j02-worker-integration-final.log`. Revisão independente dos focos ACL/configuração/runtime passou **19/19**; Storage/worker/runtime passou **25/25** antes de um teste negativo unitário adicional. O harness `database/tests/worker-runtime-local.cjs` aplicou 43 migrações em PostgreSQL local efêmero e passou verificações do papel de worker exclusivo, negações a acessos diretos/roles privilegiados, lease expirado/desconhecido/substituído, claim concorrente único e aceitação/rejeição de PDF sintético; resultado em `.local-test-output/worker-runtime-local.json`. ACL real do temporário foi validada pelo runtime.

**Limites e pendências:** Auth e Storage deste harness são simulados e sintéticos; não houve upload HTTP nem acesso a serviços reais. A configuração do loader foi injetada no teste. Os dois limites do scanner foram reduzidos de 180 para 80 segundos; isso não constitui orçamento global de lease. A limpeza tem prazo de 5 segundos para remoção e 5 segundos para confirmar a ausência, e ambas as verificações são obrigatórias. Blob completo ainda pode ocupar memória; permanecem recuperação de lock após interrupção, detecção antimalware, ensaio de timeout/OOM, conversão DOCX e homologação do pipeline institucional. Um ensaio intermediário falhou enquanto arquivos estavam sendo alterados e não foi reproduzido no resultado final; não há causa afirmada. J02 permanece em andamento e não há liberação para dados reais ou produção.

## Adiado (decisão do usuário, 05/11/2026): TCA opcional em dupla
Alunos mais novos podem fazer TCA opcional, às vezes em dupla, fora da campanha de vagas dos orientadores. Fica para depois. Para não criar problema futuro: a autorização do acervo será registrada **por aluno** (projeto + aluno), nunca uma por projeto; quando vier, a mudança será aditiva (modalidade com padrão "regular" e tabela de coautores), sem alterar o fluxo atual. Perguntas pendentes: como a dupla obtém orientador, se há banca, quem pode participar, tamanho máximo, saída de um integrante e autorização de responsáveis (menores de 18 anos).

## Decisão 05/11/2026 (J01B destravada)
Cancelamento de inscrição ou troca de orientador: o histórico fica arquivado e visível **apenas para a coordenação**. Reinscrição após cancelamento só pela **coordenação** (caso de exceção, julgamento dela).

## J01B — troca de orientador (implementada em 05/11/2026, migração 057)
- A troca é a própria reatribuição da coordenação (`campanhas.intervir`) quando a inscrição já tem projeto. Nunca por edição direta: as triggers de identidade só aceitam a mudança se houver registro de troca gravado na mesma transação.
- Recusas: oferta de outra etapa (`SGTCA_TROCA_ETAPA_DIVERGENTE`), projeto com banca (`SGTCA_TROCA_BANCA_EXISTENTE`), projeto enviado/aprovado (`SGTCA_TROCA_PROJETO_ENCERRADO`), parecer em rascunho do orientador atual (`SGTCA_TROCA_PARECER_PENDENTE` — ele precisa concluir antes), vagas esgotadas.
- Versões, pareceres publicados, comentários e histórico continuam no projeto; o novo orientador passa a vê-los e o antigo perde o acesso. Rascunhos de comentário do antigo continuam privados dele (invisíveis).
- Mensagens: corte pela ordem do canal; aluno e orientadores só veem as posteriores à última troca. A coordenação lê o arquivo em `/archived-messages?project=…` (link na seção "Trocas de orientador" da coordenação de campanhas); cada leitura é auditada sem conteúdo.
- Registro append-only em `sgtca.trocas_orientador_projeto`; evento `projeto.orientador_trocado`.
- Harness: `database/tests/advisor-change-local.cjs` (8 verificações).

## Decisão 05/11/2026 (noite): autorização do acervo pode mudar
Quem escolheu "Não autorizo" (ou revogou) pode autorizar depois em "Meu TCA", relendo e aceitando a versão vigente do termo. Vale sempre a decisão mais recente; o histórico continua append-only (migração 056 ajustada antes de qualquer aplicação real; RPC `autorizar_acervo_depois`). O texto do termo continua minuta e será escrito depois.

## Decisão 05/11/2026 (23h): DOCX aprovado para ligar; bucket do acervo
- **DOCX:** o usuário autorizou ligar. Ainda não há ambiente instalado (só bancos sintéticos descartáveis), então a ativação é passo obrigatório da instalação (J06): `DOCX_PREPARATION_ENABLED=true` no ambiente da API e `node scripts/set-docx-enabled.cjs --ligar --env-file <env da API> --relatorio <homologação com imagens oficiais> --aplicar`, com relatório de homologação recente (ClamAV dentro de 24h). Até lá o modelo `.env.example` continua `false`.
- **Bucket `acervo-tca`:** aprovado apenas se fosse local. Ele fica no Storage do Supabase (serviço real, não no PostgreSQL local), então **não** foi criado; nos testes o armazenamento é simulado e não precisa de bucket. Criação fica para a instalação, com aprovação explícita.

## Decisão 06/11/2026: hospedagem do Supabase adiada para a implantação (J06)
Supabase na nuvem ou self-hosted: decidir na implantação na escola (depende de haver TI para manter servidor e de exigência de dados na instituição). Programar autenticação própria foi descartado. O SGTCA só usa Auth (login/sessão) e Storage; toda regra fica na API e no PostgreSQL, e URL/chaves vêm do ambiente — o código é o mesmo nos dois casos. Na implantação conferir: versão das imagens self-hosted (podem atrasar em relação à nuvem), SMTP e URLs de redirecionamento do Auth, criação dos buckets, chaves de assinatura/API, papéis anon/authenticated/service_role e rodar a verificação completa contra o ambiente escolhido.

## J01B — cancelamento com projeto e reinscrição (implementada em 06/11/2026, migração 058)
- Cancelar (coordenação) uma inscrição com projeto **arquiva** o projeto (`projetos_tca.arquivado_em`); nada é apagado. Aluno e orientador perdem o acesso (o acesso contextual exige inscrição confirmada) e a vaga é liberada. Recusas: banca existente, projeto enviado/aprovado.
- Só a coordenação consulta o projeto arquivado (`/archived-project?project=…`: dados, histórico, versões, pareceres e comentários publicados) e todas as suas mensagens (`/archived-messages`). Consultas auditadas sem conteúdo.
- Reinscrição só pela coordenação (botão "Reinscrever" na inscrição cancelada), escolhendo em cada caso (decisão do usuário):
  - **mesmo projeto**: volta à oferta original com versões, comentários e histórico; mensagens anteriores arquivadas (mesmo corte da troca de orientador). Para outro orientador, fazer depois a troca.
  - **projeto novo**: nova inscrição e novo projeto na oferta escolhida (aluno precisa de vínculo com turma elegível da etapa; janela da campanha não se aplica); o antigo fica arquivado.
- Unicidades passaram a ser parciais: uma inscrição *confirmada* por aluno e campanha; um projeto *ativo* por aluno, ciclo e etapa. Registro append-only `sgtca.arquivamentos_projeto`; triggers de identidade só aceitam as mudanças com registro na mesma transação.
- Ajuste de segurança encontrado no teste: a autorização do acervo (056) passou a exigir o acesso contextual — aluno com inscrição cancelada não decide sobre o projeto arquivado.
- Fora do escopo: download dos PDFs de projetos arquivados pela coordenação.
- Harness: `database/tests/enrollment-cancellation-local.cjs` (8 verificações).

### Revisão independente J01B (06/11/2026)
Sem vazamento de acesso nem escalada de privilégio. Corrigido o que foi reproduzido:
- **Deadlock** entre coordenação (troca/cancelamento/reinscrição) e uso do canal/parecer: ordem global de locks agora é contexto do aluno → lote de produção → projeto (advisory e linha) → inscrição → campanha → ofertas. Teste concorrente no harness falha com o código antigo e passa com o novo.
- **Projeto reativado depois do lote de produção** ficava preso em "inscrito": a exceção de produção aceita projeto reativado depois do lote.
- **Corrida lote × cancelamento:** cancelamento e reinscrição usam o mesmo lock do lote de produção.
- **Tentativa repetida de inscrição do aluno** com duas inscrições na campanha: escolha determinística.
- Decisão do usuário (06/11): mantido — o novo orientador pode corrigir um parecer publicado pelo orientador anterior; o original fica no histórico e a correção sai com o nome do novo orientador.

## J04 — limpeza do armazenamento do acervo (06/11/2026, migração 059)
- Remove do bucket `acervo-tca` apenas arquivos nunca aprovados: descartado, reprovado, falhou e expirado (reserva "recebendo" só 5 minutos depois de vencer). Aprovados e substituídos não são removidos — o substituído fica como histórico (retenção a decidir com a coordenação).
- Execução manual/agendada: `node scripts/cleanup-archive-files.cjs` com login dedicado membro de `sgtca_upload_maintenance` (`ARCHIVE_CLEANUP_DATABASE_URL`, `ARCHIVE_CLEANUP_STORAGE_URL`, `ARCHIVE_CLEANUP_STORAGE_KEY`, opcional `ARCHIVE_CLEANUP_BUCKET`). Chave exata vinda do banco, ausência confirmada antes de concluir, posse de 2 minutos, linha nunca apagada (`removido_em`), auditoria sem chave. Saída: só estado e contagens.
- Testes: 6 unitários (`tests/archive-file-cleanup.test.js`) e verificação SQL no `archive-files-local.cjs` (13 no total).

## Revisões independentes de J02 (049/050) e J03 (053) — 06/11/2026
**049/050 (redução do service_role):** sem escalada nem vazamento. Corrigido: a 050 usava `REVOKE ... ON FUNCTION`, que falha se o banco hospedado tiver um *procedure* em `public`/`sgtca`; agora `ON ROUTINE`. Riscos residuais registrados (sem mudança agora): a chave service_role ainda tem poder total sobre Auth/Storage fora do PostgreSQL (mitigado pelo proxy de Storage restrito no processo); políticas do dono dependem de cada função filtrar por conta própria.
**053 (avaliação da banca):** sem falha de acesso nem XSS. Corrigido o cálculo:
- Validação do modelo por amostragem (extremos, cada critério de 0 ao máximo em 20 passos, pontos espalhados) e, na equação final, todas as combinações de membros ausentes — antes só os extremos eram testados (nota 12,5 de 10 passava).
- Precisão: o valor é normalizado em 8 casas antes de truncar (7/3×3 dava 6,9; agora 7,0).
- Cálculo seguro em tempo de execução: fora da escala ou incalculável não confirma (`AVALIACAO_CALCULO_INVALIDO`), não quebra o resultado e não libera.
- Pesos viram variáveis p1..pN (mudar o peso muda o cálculo); novas funções `mediap(valor;peso;…)` e `mediana(…)` ignoram ausentes; presets atualizados ("Orientador com peso 2" = `mediap(orientador;2;especialista;1;terceiro;1)`).
- Alteração pela coordenação mantém os comentários do avaliador quando não envia comentário.
- Resultado liberado não muda por baixo: alterar notas ou ausências exige ocultar antes (`RESULTADO_LIBERADO_OCULTE_ANTES`).
Pontos para o usuário confirmar: o orientador vê as notas confirmadas dos outros membros mesmo antes de confirmar a própria (regra atual); o motivo digitado pela coordenação vai para a auditoria (não colocar notas no texto).

## Decisões de 06/11/2026 (18h) — orientador e gestão do acervo
- **Orientador e notas da banca:** antes do dia agendado da banca não vê nenhuma nota (nem os outros membros, nem a final). A partir do dia (data local de São Paulo, relógio do servidor) vê as notas confirmadas dos três membros e a nota final. Sem data agendada, nada. A coordenação vê sempre. A própria avaliação continua visível ao avaliador na tela de avaliação.
- **Gestão do acervo pela coordenação (migração 060):** incluir (já existia), **publicar** (exige PDF aprovado pela inspeção; a coordenação marca se autoria e orientação aparecem e registra o fundamento), **retirar** (some do acervo, recuperável), **republicar**, **excluir de vez** (exige digitar EXCLUIR; definitivo; todos os PDFs do item entram na limpeza do armazenamento; o registro e a auditoria ficam) e **substituir o PDF** de item publicado (o novo aprovado passa a ser servido; o **PDF antigo é guardado**). Metadados só são editados em rascunho ou retirado. Para trabalhos históricos sem data de aprovação registrada, a data da decisão de publicação preenche esses campos.
- Testes: `archive-files-local.cjs` (14 verificações), `board-evaluation-local.cjs` (13), UI do catálogo (`tests/archive-admin-ui.test.js`) e do resultado (`tests/board-result-ui.test.js`).

## J03 — pós-banca e versão final (08/11/2026, migração 061)
Decisões do usuário (07–08/11): a coordenação publica TCAs do sistema manualmente a partir de "Prontos para o acervo", só com "Autorizo", usando a versão final pós-banca; a retirada pedida pelo aluno é um pedido que vale no dia seguinte, avisa a coordenação e pode ser cancelada pelo aluno, por um caminho mais longo ("Meus TCAs publicados" no menu do perfil); a versão final é confirmada pelo **orientador ou pela coordenação**.
- **Registrar aprovação** (coordenação, tela de resultado): exige nota liberada ao aluno, nenhuma reprovação/revogação e nota final válida. O projeto vai para "ajustes pós-banca" (`ajustes_requeridos`) e o aluno volta a enviar versões; o aluno é avisado. A partir daí o resultado da banca fica fechado (não oculta, não altera notas).
- **Confirmar versão final** (orientador do projeto ou coordenação): escolhe um PDF do projeto aprovado pela inspeção; recusa se houver envio em processamento. O projeto fica `aprovado` (não aceita novos envios) e o aluno é avisado.
- Registro em `sgtca.conclusoes_projeto` (imutável, sem exclusão), auditoria `banca.aprovacao_registrada` e `projeto.versao_final_confirmada`.
- API: `POST /api/board/:boardId/approval {motivo}`, `GET|POST /api/board/projects/:projectId/final-version {id_versao}`; `/result` e `/my-result` trazem a fase (`conclusao`).
- Telas: seção "Ajustes pós-banca e versão final" em `resultado_banca.html`; no painel do aluno, quadro "Banca" com a nota (só depois da liberação) e a fase.
- Correção encontrada no caminho: a API transformava o "notas indisponíveis antes do dia da banca" do orientador em erro 503; agora devolve a mensagem.
- Testes: `board-evaluation-local.cjs` (14), `tests/board-evaluation.test.js`, `tests/board-result-ui.test.js`, `tests/student-dashboard-lifecycle-ui.test.js`; run-local 251/251; `npm test` 819 aprovados.

## J04 — TCAs do sistema no acervo (08/11/2026, migrações 062 e 063)
**Prontos para o acervo (062).** Aparecem os projetos aprovados (versão final confirmada), não arquivados, com autorização vigente do aluno ("Autorizo"). Fluxo da coordenação em "Catalogação do acervo":
1. "Preparar para o acervo" cria o registro como rascunho (origem "TCA do sistema"), com título, ano, autor e orientador vindos do projeto.
2. "Copiar versão final" faz a API ler o PDF oficial da versão final no bucket documental (só leitura) e conferir tamanho, hash e assinatura. Depois grava no bucket do acervo pelo mesmo fluxo do envio manual, com nova inspeção.
3. A coordenação completa resumo, área e palavras-chave e publica, marcando o que aparece ao público.

Regras:
- Publicar exige a autorização vigente no momento da publicação.
- Excluir de vez libera o projeto para ser preparado de novo.
- A referência de origem de itens do sistema é gerada (SGTCA-…) e não pode ser criada à mão.
- A lista da coordenação ganhou o filtro por origem.

**Retirada a pedido do aluno (063).** O caminho, longo de propósito, é menu do perfil → "Meus TCAs publicados" → "Revogar permissão de publicação / retirar do acervo" → ler o aviso, marcar e confirmar.
- O pedido vale às 00:00 do dia seguinte (horário de São Paulo), e a coordenação é avisada.
- Até essa hora o aluno pode cancelar (a coordenação é avisada do cancelamento).
- Na hora marcada o item some para os leitores imediatamente. A manutenção (`scripts/cleanup-archive-files.cjs`, mesmo login dedicado da limpeza) aplica a retirada: o item fica "retirado", a autorização vira "revogada" e aluno e coordenação são avisados.
- Enquanto o TCA está publicado, o link simples de revogar em "Meu TCA" some e aponta para "Meus TCAs publicados". O banco também recusa (`ACERVO_REVOGACAO_PELO_ACERVO`).
- O aluno pode autorizar de novo depois, e a coordenação decide se republica.
- Pedidos são imutáveis (pendente → cancelado ou aplicado).

**Rotas e telas:**
- API: `GET /api/archive/administration/ready`, `POST /api/archive/administration/ready/:projectId/prepare`, `POST /api/archive/administration/:id/files/copy-final {id_requisicao}`, `GET /api/archive/administration?origin=`.
- API: `GET /api/aluno/acervo/meus-publicados`, `POST /api/aluno/acervo/itens/:itemId/retirada {confirmacao:"RETIRAR"}`, `POST /api/aluno/acervo/retiradas/:withdrawalId/cancelar`.
- Página `/my-published` (`meus_tcas_publicados.html`). Menu do perfil no painel do aluno.

**Testes:**
- `board-evaluation-local.cjs`: 16 verificações, cobrindo 061, 062 e 063.
- `archive-files-local.cjs`: 14 verificações.
- run-local: 251/251.
- `npm test`: 829 aprovados.
- Windows (PG17), 08/11: validado.

## Revisão independente de 061–063 (08/11/2026)
Nenhum achado crítico ou alto. Os quatro médios foram reproduzidos pelo revisor e corrigidos nas próprias migrações, que ainda não foram aplicadas fora de bancos sintéticos.
- **M1 — fase pós-banca antes do dia da banca.** "Registrar aprovação" agora exige o dia agendado da banca (data de São Paulo) (`CONCLUSAO_ANTES_DA_BANCA`). Antes, o orientador podia inferir o resultado pelo estado do projeto e confirmar a versão final antes da sessão.
- **M2 — contorno do pedido de retirada.** O pedido vale para o projeto, não só para o registro do acervo:
  - Com pedido pendente, a coordenação não prepara, publica nem exclui item do projeto (`SGTCA_ACERVO_RETIRADA_PENDENTE`).
  - Os leitores escondem qualquer item do projeto quando o pedido vence.
  - A manutenção retira todos os itens publicados do projeto.
- **M3 — aluno sem acesso ao ciclo.** Quem já saiu do ciclo (atribuição encerrada) continua podendo pedir e cancelar a retirada. A verificação passou a ser a titularidade do projeto, com conta ativa.
- **M4 — PDF diferente da versão final.** O PDF de item do sistema é sempre a versão final confirmada:
  - Qualquer envio com outro conteúdo é recusado na reserva, e a publicação confere o hash (`SGTCA_ACERVO_ARQUIVO_DIVERGENTE`).
  - Autoria e orientação desses itens não são editáveis.
- **Baixos corrigidos:**
  - TRUNCATE bloqueado nas tabelas imutáveis novas.
  - A lista de versões candidatas autoriza antes de travar.
  - Links novos das notificações (`/archive-admin`, `/my-published`, `/calendar`) clicáveis.
  - Manutenção aplica cada pedido em subtransação (um item travado não derruba o lote).
- **Em aberto para decisão da escola:** registrar aprovação não exige nota mínima. Hoje vale a regra "a coordenação registra reprovação ou aprovação". Também em aberto: as retiradas vencidas dependem da configuração de Storage do script de manutenção para rodar (os leitores já escondem no vencimento).
- **Testes após as correções:** `board-evaluation-local.cjs` 16 (com as novas verificações M1–M4), run-local 251/251, `npm test` 829 aprovados.

## J04 — avaliação da banca no acervo e "Meus TCAs no acervo" (08/11/2026, migração 064)
Decisões do usuário (08/11):
- A nota não decide a aprovação (o TCA é atividade com nota no boletim), então "Registrar aprovação" não exige nota mínima.
- A maioria dos alunos não corrige depois da banca, por isso o acervo pode mostrar, junto ao TCA, a **nota final, o parecer de cada membro e os comentários por critério**. As notas individuais ficam de fora e os membros aparecem **só pela função**.
- Quem decide é a coordenação, na publicação: a caixa "Exibir nota e pareceres da banca" vem marcada por padrão.
- Quem recusou no início pode **permitir a publicação pelo mesmo caminho da retirada**. A página do menu do perfil passou a se chamar **"Meus TCAs no acervo"**.

Como ficou:
- **Congelamento:** a avaliação é copiada no momento da publicação. Republicar refaz a cópia conforme a escolha. Trabalhos históricos não têm avaliação (`SGTCA_ACERVO_SEM_AVALIACAO`).
- **Leitura:** o detalhe do trabalho mostra a seção "Avaliação da banca", com textos sempre exibidos como texto.
- **"Meus TCAs no acervo":** lista os TCAs concluídos do aluno, com a situação da autorização, do item e do pedido de retirada. As ações são:
  - Publicado: pedir a retirada (vale no dia seguinte e pode ser cancelada).
  - Não autorizado, revogado ou sem decisão: "Permitir a publicação no acervo" (termo vigente, marcação e confirmação). A coordenação é avisada e o TCA aparece em "Prontos para o acervo".
  - Autorizado e ainda não publicado: retirar a autorização (vale na hora).
- **Quem pode decidir:** vale pela titularidade do projeto (conta ativa e dono do projeto), então quem já se formou continua decidindo.
- **API:**
  - `GET /api/aluno/acervo/meus-tcas`
  - `POST /api/aluno/acervo/projetos/:projectId/permitir {versao_termo}`
  - `POST /api/aluno/acervo/projetos/:projectId/retirar-autorizacao`
  - Publicação: `showEvaluation`.
- **Testes:** `board-evaluation-local.cjs` 17, `npm test` 832 aprovados, novo `tests/archive-reader-ui.test.js`.
- **Para o texto do termo (a ser escrito):** precisa mencionar que a nota final e os pareceres da banca podem ser exibidos junto ao trabalho.

## Revisão independente de 064 (08/11/2026)
Nenhum achado crítico. Correções:
- **Alto — termo de autorização:** o termo não cobria a exibição da nota e dos pareceres. A minuta v1 (ainda não aplicada fora de bancos sintéticos) foi atualizada:
  - Ganhou a cláusula 3, "Avaliação da banca": nota final, parecer e comentários por critério, membros só pela função, sem notas individuais.
  - A cláusula de revogação passou a descrever os dois caminhos (antes e depois da publicação).
  - A cláusula de dados pessoais passou a incluir a nota final.
  - A tela de avaliação da banca avisa os membros que o parecer e os comentários podem ser publicados sem o nome deles.
- **Médio — um único membro presente:** com só um membro presente, a nota final seria a nota individual dele. Nesse caso não há avaliação publicável (`SGTCA_ACERVO_SEM_AVALIACAO`). O painel de publicação avisa que, com a orientação exibida, o parecer do orientador fica identificável.
- **Médio — textos alterados pela coordenação:** passam a vir marcados ("texto alterado pela coordenação").
- **Médio — avisos repetidos:** a coordenação recebe no máximo um aviso de autorização por projeto por dia.
- **Baixos corrigidos:**
  - "Permitir" recusa projeto arquivado.
  - A lista "Meus TCAs no acervo" vale para qualquer conta ativa (só mostra projetos dos quais a pessoa é titular).
- **Observações:**
  - A migração 064 e a API nova precisam entrar juntas na implantação (064 remove as assinaturas antigas).
  - Projetos sem decisão inicial (anteriores à 056) também podem ser autorizados pela página nova.
- **Testes após as correções:** `board-evaluation-local.cjs` 17, demais SQL verdes, `npm test` 832 aprovados.

## Validação no Windows (PG17), 08/11/2026 — 061 a 064
- Testes do banco: `board-evaluation-local.cjs` 17, `archive-files-local.cjs` 14, `advisor-change-local.cjs` 8, `enrollment-cancellation-local.cjs` 10, `service-role-reduction-local.cjs` 27, todos aprovados.
- `npm test`: 830 aprovados, 0 falhas, 5 ignorados.
- PostgreSQL local desligado ao final.

**Decisão do usuário (08/11, 22h):** manter como está a combinação "nome do orientador + pareceres da banca". O painel de publicação só avisa que, com a orientação exibida, o parecer do orientador fica identificável; não há bloqueio.

## Relatórios da coordenação (08/11/2026, migração 065)
Prioridade do usuário: inscrições e vagas, bancas e notas, acervo. Somente leitura, sem permissão nova:
- **Inscrições e vagas** (por campanha; exige `campanhas.gerenciar` na campanha):
  - Resumo: elegíveis, inscritos, sem inscrição, cancelados, vagas e vagas livres.
  - Vagas por etapa e por orientador, contadas pelas inscrições confirmadas.
  - Lista dos alunos elegíveis sem inscrição (nome e turma, até 1000).
  - Elegível = vínculo vigente com turma elegível e conta ativa.
- **Bancas e notas** (por campanha; exige também `banca.gerenciar`):
  - Uma linha por projeto ativo: aluno, orientador, etapa, situação, banca, data e local, avaliações confirmadas, ausências, nota final e nota máxima, liberação, reprovação/revogação, aprovação registrada e versão final.
  - Resumo com contagens, média, menor e maior nota final.
  - Nunca traz notas individuais nem pareceres.
- **Acervo** (exige `repositorio.catalogo.gerenciar`; filtro opcional por ano):
  - Itens por origem e estado; publicados por ano e por área.
  - TCAs aprovados por autorização (autoriza, não autoriza, revogou, sem decisão), prontos sem registro e publicados.
  - Pedidos de retirada pendentes.
- **Auditoria:** cada consulta gera um evento sem copiar os dados.
- **Tela:** `/reports` (`relatorios.html`) com abas e exportação CSV (separador `;`, compatível com o Excel em português; células que começam com `= + - @` são neutralizadas). O item "Relatórios" aparece no início para quem administra campanhas ou o acervo.
- **API:** `GET /api/reports/campaigns/:campaignId/enrollments`, `GET /api/reports/campaigns/:campaignId/boards`, `GET /api/reports/archive?year=`.
- **Testes:** `board-evaluation-local.cjs` 18 (verificação 065), `tests/reports.test.js`, `npm test` 838 aprovados.

## Revisão independente de 065 (08/11/2026)
Nenhum achado crítico. Correções:
- **Médio/alto — bloqueios por projeto ignorados:** bloqueios de `banca.gerenciar` por projeto ou banca (ex.: conflito de interesse) eram ignorados no relatório de notas. Agora a permissão é conferida linha a linha com os mesmos escopos das demais telas de banca. Sem permissão, a linha aparece como "sem acesso", sem dados de banca e nota, e fica fora das médias. Para abrir o relatório, basta `banca.gerenciar` no escopo da campanha (coordenação de ciclo também usa).
- **Médio — definição de "elegível":** passou a seguir a mesma regra da inscrição:
  - Turma, etapa e unidade ativas, ciclo da campanha e vínculo vigente não legado.
  - Conta ativa e permissão de se inscrever.
- **Baixos corrigidos:**
  - Somas por etapa contam só ofertas ativas; inscritos em ofertas inativas aparecem à parte, e a oferta inativa mostra 0 vaga livre.
  - Pedidos de retirada respeitam o filtro de ano.
  - Conta desativada recebe 403, e não "indisponível".
- **Observações:**
  - Projetos cancelados ou arquivados saem de "Bancas e notas".
  - O filtro de ano do acervo usa o ano do trabalho nos itens e o ano de confirmação da versão final nos TCAs aprovados.
- **Testes:** `board-evaluation-local.cjs` 18 (com bloqueio por projeto, turma desativada e oferta inativa), `npm test` 838 aprovados.

**Validação no Windows (PG17), 08/11/2026 — 065:** `board-evaluation-local.cjs` 18, `archive-files-local.cjs` 14, `service-role-reduction-local.cjs` 27; `npm test` 836 aprovados, 0 falhas, 5 ignorados. Na nuvem: run-local 251/251. PostgreSQL local desligado ao final.
