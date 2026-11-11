# Contrato de implementação — comentários de orientação (J02)

> **Conferência documental em 02/11/2026:** este recorte continua entregue localmente pela044; o contrato não entrega DOCX, busca em todo o PDF, OCR ou produção. Evidências datadas e limitações atuais estão no [estado consolidado](./ESTADO_ATUAL_SGTCA.md). Não houve nova execução de testes nesta atualização. O crítico final continua reservado ao sistema completo.

Desenho autorizado por P3; situação em 29/10/2026: implementado e verificado localmente; serviços reais e produção não homologados. Consultar requisitos/Plano/Diretrizes. Migração incremental 044, sem reescrever anteriores. Somente aluno do projeto e orientador atual com contexto/permissão válidos; coordenação/banca não ganham acesso. Rascunho visível somente ao autor que ainda seja orientador atual. Comentários publicados de orientador anterior conservam autoria e podem ser acompanhados pelo atual.

## Dados e ações

Comentário raiz só é criado pelo orientador. Texto 5–2000 caracteres, sem HTML interpretado. Âncora `{pagina: null|1..300, regiao: null|{x,y,largura,altura}, trecho: null|string<=300}`. Página null significa geral e exige região/trecho null. Região normalizada, dimensões positivas e inteiramente dentro de [0,1]. Trecho é citação informada, não seleção/OCR nesta fatia. Página/região devem funcionar também por teclado. Nenhuma escrita muda bytes da versão.

Estados persistidos: `aberto`, `respondido`, `resolvido`, `reaberto`. Publicação é explícita. Orientador pode salvar/editar rascunho próprio ou publicar diretamente; depois de publicado texto/âncora são imutáveis. Aluno e orientador respondem em comentário publicado não resolvido; resposta estabelece respondido e não significa resolução. Só orientador atual resolve; só ele reabre um resolvido. Não há edição/exclusão de respostas ou eventos. Todas as escritas são bloqueadas quando versão não está pronto/aprovado ou está congelada. Leituras contextuais continuam possíveis, com ações falsas e motivo explícito. Ausências e NULL não liberam nada.

Paginar raízes e eventos separadamente, cursor composto criado_em/id descendente, limite padrão20/máximo50. Filtros de raízes por estado e id_autor. Limites defensivos200 raízes/versão e200 respostas/comentário; recusar excesso sem remover histórico. Controle otimista versao_controle positivo incrementado a cada escrita. Requisição idempotente UUID por ator com hash do payload; replay idêntico mantém IDs, payload divergente conflita. Revalidar identidade/contexto/recurso antes de replay. Auditoria e eventos na mesma transação; sem acesso direto às tabelas pelo runtime/browser.

## Gateway SQL (identidade somente de exigir_ator/contexto)

- `sgtca.modelo_comentarios_versao(p_projeto uuid,p_versao uuid,p_estado text DEFAULT NULL,p_autor uuid DEFAULT NULL,p_antes timestamptz DEFAULT NULL,p_antes_id uuid DEFAULT NULL,p_limite integer DEFAULT 20) RETURNS jsonb`.
- `sgtca.modelo_comentario_versao(p_projeto uuid,p_versao uuid,p_comentario uuid,p_antes_evento timestamptz DEFAULT NULL,p_antes_evento_id uuid DEFAULT NULL,p_limite integer DEFAULT 20) RETURNS jsonb`.
- `sgtca.salvar_comentario_versao(p_projeto uuid,p_versao uuid,p_comentario uuid,p_acao text,p_requisicao uuid,p_esperada integer,p_texto text DEFAULT NULL,p_ancora jsonb DEFAULT NULL) RETURNS jsonb`.

p_acao: `rascunho`, `publicar`, `responder`, `resolver`, `reabrir`. Criar rascunho/publicado usa p_comentario null e p_esperada0; atualizar/responder/transicionar exige ID e revisão atual. Ações que não alteram âncora recebem p_ancora null. Identidade de autor nunca vem do corpo HTTP. Locks: ator/projeto/contexto/versão/comentário em ordem compatível com043; revalidar após esperas.

Lista: `{projeto:{id},versao:{id,id_projeto,numero_versao,congelada_banca,estado,inspecao_estado},ator:{id,papel:'aluno'|'orientador'},itens:[resumo],proxima_pagina:null|{antes,antes_id},acoes:{criar_rascunho:boolean},motivo_indisponibilidade:null|'DOCUMENTO_NAO_DISPONIVEL'|'REVISAO_BLOQUEADA'}`.

Resumo: `{id,id_versao,id_autor,nome_autor,publicado_em:null|ISO,criado_em:ISO,atualizado_em:ISO,versao_controle,estado,ancora,texto,acoes:{editar,publicar,responder,resolver,reabrir}}`. Nenhum email/caminho Storage/rascunho alheio nos DTOs.

Detalhe: `{comentario:resumo,eventos:[{id,id_autor,nome_autor,tipo:'resposta'|'publicacao'|'resolucao'|'reabertura',texto:null|string,estado_anterior:null|string,estado_novo:null|string,criado_em:ISO}],proxima_pagina:null|{antes,antes_id}}`.

Escrita: `{id_comentario,id_evento:null|uuid,versao_controle,estado,publicado_em:null|ISO}`. Marcadores de erro com prefixo COMENTARIO_: ACESSO_NEGADO, INVALIDO, NAO_ENCONTRADO, BLOQUEADO, CONFLITO, REQUISICAO_CONFLITANTE, LIMITE. Usar mesmos marcadores existentes para ator/contexto se aplicável, traduzir no serviço.

## HTTP e composição

Novo router `src/routes/review-comments.js`, montado `/api/review-comments` em app.js, autenticação existente e token validado. Serviço novo `src/services/review-comments-service.js` usa postgresGateway apenas, sem fallback supabase. Compor em createSgtcaService com métodos listVersionComments, getVersionComment, saveVersionComment.

- GET `/projects/:projectId/versions/:versionId` query `estado`, `autor`, `antes`, `antes_id`, `limite`.
- GET `/projects/:projectId/versions/:versionId/:commentId` query `antes`, `antes_id`, `limite`.
- POST `/projects/:projectId/versions/:versionId` body `{id_comentario:null|UUID,acao,requisicao_cliente:UUID,versao_esperada:int,texto:null|string,ancora:null|objeto}`.

Resposta `{data: DTO}`; nenhum id_autor aceito no body. Limite de mutações e validação estrita de campos/ações/cursores. req.actor.id e req.requestId seguem middleware existente (conferir nomes reais). Serviço valida campos/links e ações booleanas dos DTOs antes de devolver.

## Interface

Componente compartilhado novo public/review-comments.js/css carregado em revisao_orientador.html e revisao_versao.html; composição nas páginas existentes sem quebrar parecer/visualizador/sessão. Contrato componente `window.SgtcaReviewComments({root,projectId,versionId,request,onLocate,isSessionValid})`, com `load()`, `clear()`, `hasUnsavedChanges()`; request é fetch autenticado da página e isSessionValid pode ser assíncrono. Integradores podem adaptar nomes por acordo antes de divergir. PDF preview deve oferecer `getCurrentPage()` e `goToPage(numero)`, com evento callback opcional `onPageChange`, sem quebrar interface atual. Região pode ser selecionada por campos normalizados acessíveis; marcador/navegação por página obrigatório. Não alegar seleção textual/OCR ou região desenhada se não entregue.

UI distingue geral/localizado, rascunho/visível ao aluno e estados; preserva texto em conflito e tentativa ambígua com payload/chave congelados; oferece repetição explícita e atualização. Não altera texto silenciosamente. Filtros estado/autor e paginação raízes/eventos. Histórico append-only. Publicar é ação explícita. Em troca de conta, perda de acesso, pagehide/BFCache limpa conteúdo privado e revalida; ações dependem do backend. DOM textContent, nunca HTML de comentário. Demonstração sintética opcional não comprova SQL/Auth/Storage reais.

## Verificação

SQL real sintético: migrações, grants negativos, rascunho privado, publicação e resposta/resolve/reabre, troca de orientador, estados/NULL, IDs cruzados, usuário estranho/banca/inativo, congelamento/inspeção, coordenadas/payload inválidos, replay divergente, concorrência controle otimista, rollback/auditoria. HTTP/serviço: identidade derivada, corpo malicioso/DTO inesperado, mensagens sanitizadas, gateway ausente sem fallback. UI: XSS, conflitos, replay, paginação, navegação PDF, sessão/BFCache e fluxo orientador→aluno→orientador no browser. Não é o crítico final.

## Evidências e pendências — 29/10/2026

- PostgreSQL local sintético: 15/15 grupos aprovados, evidência `.local-postgres/review-comments-evidence.json`. Cobriu rascunhos privados/publicados, resposta e resolve/reabre, escopo e expiração durante espera, IDs cruzados/NULL, guardas append-only e proprietário, FORCE RLS, rollback por falha de auditoria, replay, corridas e limites/paginação.
- O ensaio de reatribuição com identidade real foi bloqueado pelas migrações 038/041. Fixtures históricas de autoria não contornaram as proteções. Auth/Storage reais permanecem sem teste.
- Backend HTTP/composição: 22 casos passaram. A execução geral anterior aos aprimoramentos de navegação passou 524 testes e ignorou 1 teste Linux, em `.local-test-output/j02-comments-final-check.log`; essa execução não cobre as alterações posteriores. Testes locais de regiões passaram 28 casos.
- Browser sintético em memória conferiu privacidade do rascunho, publicação, resposta do aluno, resolução/reabertura, salto de página e arraste de região; captura `.local-test-output/comments-orientation-history.png`. Não homologa serviços reais.
- Restam duas corridas de interface em correção: marcador antigo em `goToPage` e troca do compositor durante seleção. A recuperação mais recente da sobreposição também aguarda correção. Até validação dessas correções, o recurso permanece em homologação final; não conclui J02.
