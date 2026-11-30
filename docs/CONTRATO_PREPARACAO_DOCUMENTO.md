# Contrato — preparação privada de PDF (J02 / 045–046)

**Conferência documental em 02/11/2026:** escopo e evidências abaixo permanecem locais. A entrega oficial PDF v2 já está implementada pela047, mas sua homologação ainda não concluiu; não presumir que a preparação verificada aprova toda a J02. Consulte o [estado consolidado](./ESTADO_ATUAL_SGTCA.md).

Data: 29/10/2026, consolidado em 30/10. **Situação: preparação PDF entregue e verificada localmente; J02 e liberação oficial permanecem pendentes.** As migrações 045/046 aplicadas ao banco sintético estão congeladas. Passaram 18 grupos SQL e cinco integrados HTTP/gateway/login dedicado/worker v2/scanner Docker, com Auth/Storage sintéticos. A demonstração em memória conferiu preparação, prévia, confirmação da versão 2, abertura da revisão e descarte sem criar versão; ela não comprova inspeção ou persistência reais. Entrega oficial posterior à confirmação está recebendo reforço separado de hash integral e reautorização após leitura do Storage, não abrangido pelos cinco grupos integrados. Evidências e limites no [quadro](./QUADRO_DESENVOLVIMENTO.md). P3 autoriza desenvolvimento e homologação locais; não aprova publicação, serviços reais, eliminação de dados reais ou conformidade institucional. SQL, API/worker e interface devem respeitar conjuntamente este contrato.

## Fluxo do Meu TCA em 27/11/2026

PDF: o aluno escolhe o arquivo, confere os itens da campanha quando exigidos e confirma o envio. A página acompanha a tentativa privada e solicita sua confirmação oficial assim que o servidor libera essa ação. O formato DOCX só aparece quando a API informa que a conversão está habilitada. O PDF oficial fica disponível para leitura no cartão da versão atual.

**DOCX (decisão do dono em 28/11, R6-C).** O passo de envio só envia o DOCX; não há confirmação automática. Quando a conversão e a inspeção terminam, a página abre a prévia autenticada do PDF convertido e mostra, junto dela, a lista de conferência da campanha, "Confirmar esta versão" e "Descartar e enviar outro arquivo". A versão oficial só é pedida por esse botão, com a prévia aberta. A lista de preparações não oferece confirmar DOCX. Quem sai e volta reencontra a conferência aberta. Desde a migração 123 (R6-F), o banco também exige isso: a confirmação de uma tentativa DOCX só passa se o próprio aluno abriu a prévia do PDF convertido (evento `documento.preparacao_previa_v2`, artefato `pdf_derivado`) depois de a conversão ficar pronta. Sem isso, a API responde 409 `TENTATIVA_PREVIA_NAO_VISTA` com uma frase que leva o aluno de volta à prévia, e a tela reabre o PDF convertido. A confirmação de PDF não muda.

**Janela de envio (UI-ENVIO, 30/11).** No Meu TCA, "Enviar nova versão" abre uma janela em 3 passos: escolher o arquivo; preparar (envio, conversão, quarentena, ClamAV e inspeção, com o mesmo acompanhamento de antes); conferir e confirmar. PDF e DOCX passam pelos mesmos passos: o aluno sempre vê o PDF (o convertido, no caso do DOCX) e marca a lista de conferência antes de "Confirmar nova versão". Para o PDF isso é passo de interface; o servidor continua exigindo a prévia só do DOCX (123). Nada é confirmado sozinho. Fechar a janela não cancela nem descarta; o botão a reabre no passo em que o envio está. "Envios em preparação" continua listando as tentativas, com "Acompanhar envio", "Conferir e confirmar" (abrem a janela) e "Descartar preparação"; a confirmação só acontece dentro da janela. Na recusa `TENTATIVA_PREVIA_NAO_VISTA` a janela reabre o PDF convertido e mostra uma frase própria, sem citar o botão da tela antiga.

A autorização dada nessa tela vale para a tentativa selecionada e para a sessão em curso. Se o aluno sair antes da conclusão, pode retomar a preparação manualmente. Tentativas preexistentes continuam com as ações que o servidor autorizar. A API mantém a separação entre enviar bytes, inspecionar o documento e criar a versão oficial.

## Escopo original das migrações 045–046

PDF privado → inspeção → prévia do aluno → confirmação pedagógica ou descarte. DOCX fica explicitamente indisponível neste novo fluxo até conversão segura. Não iniciar outras jornadas. Não entregar apenas um botão enquanto o caminho antigo ainda criar versões oficiais automaticamente.

As implementações vigentes de reserva, confirmação técnica e entrega estão na migração 040, que substitui funções da 021/022. A 019 vincula fila às versões; a 020 registra inspeção; a 023 reconcilia reservas antigas. Não reescrever migrações aplicadas nem renumerar versões antigas.

## Dados da 045

Nova tabela `sgtca.tentativas_documento`, com colunas fixas:

| Coluna | Tipo e significado |
| --- | --- |
| id | uuid PK, gerado no banco; será também o ID da versão oficial se confirmada |
| id_projeto | uuid NOT NULL, FK public.projetos_tca |
| id_aluno | uuid NOT NULL, FK public.usuarios |
| requisicao_upload | uuid NOT NULL; UNIQUE(id_aluno,requisicao_upload) |
| nome_original | text NOT NULL, 1–180 caracteres |
| tipo_original | text NOT NULL, somente application/pdf nesta fatia |
| tamanho_original | bigint NOT NULL, 1–15728640 bytes |
| sha256_original | text NOT NULL, 64 caracteres hexadecimais minúsculos |
| chave_original | text NOT NULL UNIQUE, igual a id_projeto/id/original.pdf |
| estado | text NOT NULL: recebendo, quarentena, pronta_previa, rejeitada, falha_processamento, descartada, expirada, confirmada |
| criada_em / atualizada_em | timestamptz NOT NULL, relógio do servidor |
| receber_ate | timestamptz NOT NULL, limite para conclusão técnica do recebimento |
| expira_em | timestamptz NOT NULL, limite de disponibilidade provisória |
| versao_controle | integer NOT NULL positivo, incrementado nas transições |
| id_versao_confirmada | uuid NULL UNIQUE, FK public.versoes_projeto; não nulo somente em confirmada |
| confirmada_em / descartada_em | timestamptz NULL, coerentes com a transição |
| limpeza_nao_antes | timestamptz NOT NULL, barreira conservadora de remoção |
| limpeza_posse / limpeza_posse_ate | uuid / timestamptz NULL, ambos presentes ou ambos ausentes |
| limpeza_proxima_em / limpeza_ultima_em | timestamptz NULL |
| limpeza_tentativas | integer NOT NULL DEFAULT 0, não negativo |

Identidade, projeto, requisição de upload, metadados declarados, hash e chave são imutáveis. Não excluir registro para descartar documento. Manter auditoria e ledger idempotente append-only. Usar FORCE RLS, políticas explícitas para sgtca_owner e nenhuma permissão direta para runtime/browser/worker/manutenção.

Ledger `sgtca.operacoes_tentativa_documento`: `id_ator uuid`, `requisicao uuid`, `payload_hash text`, `resultado jsonb`, `criada_em timestamptz`, PK(id_ator,requisicao). Impedir UPDATE/DELETE/TRUNCATE. Requisição repetida com payload diferente conflita; identidade/contexto/recurso são revalidados antes de replay.

Adicionar `id_tentativa uuid` às tabelas `sgtca.tarefas_inspecao_documento` e `sgtca.resultados_inspecao_documento`, com FK para a tentativa. Tornar `id_versao` nullable e exigir `num_nonnulls(id_versao,id_tentativa)=1`. Preservar IDs, resultados antigos, FKs e unicidade de tarefa por alvo. Resultados continuam append-only. A tarefa recebe estado terminal `cancelada`, sem posse.

Adicionar `id_tentativa_origem uuid NULL UNIQUE` à versão oficial, FK para tentativa. Não editar resultados antigos para transferi-los: a proveniência liga versão à evidência original. A versão confirmada usa o mesmo UUID da tentativa e mantém a chave privada compatível com a autorização de entrega da 040.

O arquivo não é copiado nem movido na confirmação; há promoção transacional dos metadados e da autorização. Isso é uma diferença técnica explícita da sugestão de mover o arquivo do Plano, mantendo o objeto sempre privado e evitando janela entre dois objetos.

Defaults técnicos locais: três tentativas não terminais por projeto; 30 minutos para recebimento; 24 horas para disponibilidade provisória, contadas da criação. Centralizar esses limites em configuração interna do banco, não em campos HTTP. São limites operacionais, não política legal/institucional de retenção. Expiradas não ocupam capacidade, mas permanecem registradas para reconciliação. Dez versões oficiais continuam sendo o limite, incluindo linhas legadas já numeradas mesmo em quarentena. Tentativas não consomem número oficial.

## Autorização e locks

Aluno ativo proprietário apenas. Usar `sgtca.exigir_ator()`, `_bloquear_contexto_projeto_040(p_projeto)` e `_possui_permissao_projeto_contextual(ator,'projeto.proprio.acessar',p_projeto) IS TRUE`, preservando o padrão da 040. Negar ausência, NULL, escopo revogado e estado desconhecido. Professor, banca e coordenação não obtêm tentativas nem conhecendo seu ID.

Receber/confirmar requerem estado acadêmico inscrito, em_producao ou ajustes_requeridos. Descartar tentativa própria ainda não confirmada pode revogar sua disponibilidade mesmo que o projeto tenha deixado esses estados, desde que identidade/contexto continuem válidos. Limpeza/expiração sistêmicas não dependem de aluno ativo. Replay revalida acesso e propriedade; não reaplica transição nem exige a revisão esperada antiga.

Ordem para novas operações que cruzam fila/tentativa: ator quando aplicável → mutex global existente `746239010101` → advisory lock do projeto → linha do projeto/contexto → tentativa → tarefa. Claim/finish podem consultar identificação sem lock primeiro, mas devem tomar essa ordem e revalidar antes de agir. Nenhuma operação pode segurar tentativa e depois solicitar o mutex. Coordenar todas as alterações de claim/finish/descarte/limpeza; preservar o branch legado e examinar interações com locks de banca/upload existentes. Revalidar vigência após esperas e antes do commit.

## RPCs para API

```sql
sgtca.reservar_tentativa_documento(
 p_projeto uuid,p_requisicao uuid,p_nome text,p_tipo text,p_tamanho bigint,p_sha256 text
) RETURNS sgtca.tentativas_documento;

sgtca.concluir_recebimento_tentativa(
 p_projeto uuid,p_tentativa uuid,p_requisicao uuid
) RETURNS jsonb;

sgtca.modelo_tentativas_documento(
 p_projeto uuid,p_antes timestamptz DEFAULT NULL,
 p_antes_id uuid DEFAULT NULL,p_limite integer DEFAULT 20
) RETURNS jsonb;

sgtca.autorizar_previa_tentativa(p_projeto uuid,p_tentativa uuid)
RETURNS TABLE(id_tentativa uuid,id_projeto uuid,nome_original text,
 tipo_original text,tamanho_original bigint,chave_original text,sha256_original text);

sgtca.confirmar_tentativa_documento(
 p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer
) RETURNS jsonb;

sgtca.descartar_tentativa_documento(
 p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer
) RETURNS jsonb;
```

EXECUTE somente para sgtca_api. Identidade não é parâmetro RPC. Reserva retorna registro interno exclusivamente ao backend, que confere projeto, ator, UUID, chave e metadados. A chave não atravessa HTTP. O serviço calcula hash sobre bytes, reserva antes do Storage e usa upsert:false. Em upload repetido/duplicado, conferir bytes/hash do objeto privado antes de concluir recebimento. Replay em quarentena/pronta/confirmada não reenvia bytes nem cria nova tarefa; descartada/expirada falha sem escrever.

Concluir recebimento apenas recebendo→quarentena e cria tarefa atomicamente; não cria versão oficial. Reserva e conclusão técnica usam a mesma requisicao_upload, sem competir com o ledger das ações pedagógicas. A prova de existência/hash do objeto é responsabilidade da API; o banco não consulta Storage.

DTO público de tentativa:

```text
{id,id_projeto,nome_original,tipo_original,tamanho_original,estado,
 criada_em,expira_em,versao_controle,
 versao_confirmada:null|{id,numero_versao},
 acoes:{visualizar_previa:boolean,confirmar:boolean,descartar:boolean}}
```

Concluir recebimento retorna esse DTO. Lista retorna `{projeto:{id},itens:[DTO],proxima_pagina:null|{antes,antes_id}}`; cursor composto criada_em/id descendente, padrão20/máximo50, sem duplicatas. Confirmar/descarte retornam `{tentativa:DTO,replay:boolean}`. Serviço aplica whitelist/validações de identidade, estado, tipos e ações antes de responder; JSON HTTP sempre `{data:...}`. Nunca devolver composite SQL bruto.

Prévia só para pronta_previa não expirada, inspecionada limpa, com chave/hash coerentes; autorizar/auditar antes de consultar Storage. O hash interno também é devolvido exclusivamente ao serviço para conferir os bytes lidos. Revalidar autorização/estado depois da leitura e imediatamente antes de devolver o documento; descarte concorrente deve bloquear a resposta quando observado nessa revalidação. Não prometer revogação de bytes já enviados. A confirmação passa ao caminho normal de versões oficiais. Respostas binárias autenticadas, sem URL assinada nem acesso direto do navegador ao Storage.

Marcadores conhecidos `TENTATIVA_INVALIDA`, `TENTATIVA_ACESSO_NEGADO`, `TENTATIVA_NAO_ENCONTRADA`, `TENTATIVA_EXPIRADA`, `TENTATIVA_BLOQUEADA`, `TENTATIVA_CONFLITO`, `TENTATIVA_REQUISICAO_CONFLITANTE`, `TENTATIVA_LIMITE`, `TENTATIVA_ARQUIVO_DUPLICADO`; mapear erros contextuais existentes e sanitizar demais falhas.

## Promoção e gatilhos 019

Confirmar exige pronta_previa, prazo válido, tarefa concluída e resultado limpo da mesma tentativa/hash. Sob lock do projeto, recontar versões, conferir duplicidade e revalidar estado/vínculo. Na mesma transação: criar versão sequencial com proveniência, marcar tentativa confirmada, registrar ledger e auditoria. Replay devolve a mesma versão. Não aceitar número, hash, estado de inspeção ou chave enviados pelo navegador.

Atualizar as funções de gatilho `sgtca.enfileirar_inspecao_documento()` e `sgtca.criar_tarefa_inspecao_documento()` pela 045. Sem proveniência, preservar quarentena/fila legadas. Com proveniência, o próprio banco verifica tentativa, evidência, metadados, identidade e correspondência do UUID; somente a promoção válida nasce pronta/aprovada e não cria segunda tarefa. Não usar SET CONFIG, variável de sessão, desabilitação de trigger ou flag do chamador como bypass. Conceder somente as colunas necessárias ao proprietário da função. Não marcar controle aprovado só porque a função existe.

## Worker v2

```sql
sgtca.reivindicar_inspecao_documento_v2()
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,
 chave_original text,tipo_original text,sha256_original text,
 tentativa integer,posse uuid,posse_ate timestamptz);
```

EXACTAMENTE um entre id_versao/id_tentativa. Para legado, id_tentativa NULL e demais campos preservados. EXECUTE somente para sgtca_document_worker. `src/infra/document-worker-postgres.js` passa a chamar v2; `validClaim` em `src/document-worker.js` valida XOR, UUIDs, hash e chave. Não trocar identidade de alvo em resposta do Storage.

Preservar assinatura efetiva da 020:

```sql
sgtca.concluir_inspecao_documento(
 p_id_tarefa uuid,p_posse uuid,p_resultado text,p_sha256_observado text,
 p_ferramenta text,p_versao_ferramenta text,p_evidencia jsonb DEFAULT '{}'::jsonb
) RETURNS text;
```

Finish deriva alvo da tarefa no banco; Node não envia ID de tentativa/versão adicional. Resultado limpo de tentativa habilita somente pronta_previa. Após três posses expiradas ou três falhas transitórias, a tarefa fica falhou e a tentativa fica falha_processamento, nunca rejeitada sem evidência documental. Esse estado terminal não permite prévia/confirmação, admite descarte, não ocupa o limite de tentativas ativas e continua sujeito à expiração/limpeza. A interface deve informar falha de processamento e permitir preparar novamente. Essa correção será incremental na 046, preservando a 045 já aplicada em homologação. Hash, ferramentas, evidências, tentativas, posse e negativas preservam as garantias atuais. Descarte/expiração invalidam posse e cancelam tarefa; conclusão antiga não ressuscita documento. Resultado legado mantém comportamento existente. Atualizar grants de claim antigo para impedir que runtime antigo reivindique alvos novos.

## Descarte, expiração e limpeza

Descartar não exclui linha nem altera bytes oficiais: torna a tentativa terminal, revoga ações e invalida posse. Capturar o prazo anterior da posse antes de apagá-la. Fixar `limpeza_nao_antes` no máximo entre: `receber_ate + 5 minutos`, prazo anterior de posse de inspeção + 5 minutos (quando houver) e instante do descarte/expiração + 5 minutos. Isso evita remover durante janela declarada de upload ou inspeção; não garante que rede/processo externo pare imediatamente. Confirmar e limpeza são mutuamente exclusivos sob os locks e estado terminal.

```sql
sgtca.reivindicar_limpeza_tentativa()
RETURNS TABLE(id_tentativa uuid,chave_original text,posse uuid,posse_ate timestamptz);
sgtca.concluir_limpeza_tentativa(
 p_tentativa uuid,p_posse uuid,p_removido boolean
) RETURNS void;
```

EXECUTE somente para sgtca_upload_maintenance. Claim expira candidatos vencidos sob locks, cancela tarefas e só entrega chave após limpeza_nao_antes. Conferir que nenhuma versão oficial referencia UUID/chave/proveniência; negar inconsistência. Node remove apenas chave exata e confirma ausência, nunca prefixo/bucket do chamador. Posse de limpeza de dois minutos, conclusão exige posse atual e removido IS TRUE. Resultados ambíguos deixam a posse expirar; não declarar remoção.

Após ausência confirmada, manter reconciliação: primeira a terceira verificação em uma hora; posteriores em um dia, como 023. Repetição captura objeto enviado tardiamente. Não tratar primeira ausência como permanente nem reaproveitar chave. Manter caminho 023 para reservas antigas, com adaptador específico de tentativas; não mudar silenciosamente id_requisicao para id_tentativa. Retenção definitiva/eliminação institucional de dados reais permanece fora desta autorização.

## Serviço, rotas e interface original das migrações 045–046

Novo `src/services/document-preparation-service.js`, composto em createSgtcaService:

```text
prepareStudentDocument({studentId,projectId,requestId,file,idempotencyKey})
listStudentDocumentPreparations({studentId,projectId,requestId,query})
createStudentPreparationPreview({studentId,projectId,requestId,attemptId})
confirmStudentDocumentPreparation({studentId,projectId,requestId,attemptId,idempotencyKey,expectedVersion})
discardStudentDocumentPreparation({studentId,projectId,requestId,attemptId,idempotencyKey,expectedVersion})
```

Router novo montado em `/api/aluno`:

```text
POST /projetos/:projectId/preparacoes
GET  /projetos/:projectId/preparacoes
GET  /projetos/:projectId/preparacoes/:attemptId/previa
POST /projetos/:projectId/preparacoes/:attemptId/confirmacao
POST /projetos/:projectId/preparacoes/:attemptId/descarte
```

Upload: raw PDF, Idempotency-Key UUID, X-File-Name, limite15MiB, validação existente e autenticação antes do trabalho. Lista: antes/antes_id/limite. Confirmar/descarte: JSON estrito `{versao_esperada:integer}` e Idempotency-Key. Derivar studentId do token validado. Cache-Control:no-store, rate limit, erro sanitizado, gateway ausente falha fechado. Prévia usa sendPrivateDocument e limite binário existente, após validação do DTO interno de autorização.

No projeto do aluno, separar “Envios em preparação” e “Versões oficiais”. Preparar → acompanhar inspeção → conferir PDF → confirmar ou descartar explicitamente. Após confirmar mostrar o número retornado, atualizar histórico e permitir abrir revisão. Reusar PDF.js local. Estado sobrevive ao recarregamento pelo servidor; payload/chave de resultado ambíguo ficam congelados para replay. Não permitir alterações/segunda ação concorrente durante tentativa incerta. Em descarte/expiração/sessão revogada, limpar visualizador e referências locais. Não prometer revogação retroativa de bytes já recebidos. Nenhuma tentativa aparece para orientador, banca, parecer ou comentários.

## Fechar legado e ordem de ativação local

No mesmo pacote, revogar sgtca_api das RPCs antigas reservar_upload_documento/confirmar_upload_documento. POST antigo `/api/aluno/projeto/versoes` retorna `409 DOCUMENT_PREPARATION_REQUIRED`, antes de interpretar/armazenar bytes, orientando atualização. O método legado `uploadStudentVersion` também deixa de produzir versões: pode preservar a checagem de perfil ativo e retorna a incompatibilidade sem tocar Storage/SQL de upload. Não chamar o método antigo para fazer clientes anteriores passarem. Leituras/versões legadas permanecem. Reservas antigas ainda não confirmadas não são promovidas e seguem reconciliação 023.

Parar API/worker locais, aplicar045, iniciar versões compatíveis e testar. Não há implantação remota autorizada. Se futuramente houver rollout gradual, desenhar compatibilidade explicitamente; não manter dois protocolos capazes de contornar a confirmação. Não remover funções antigas com dependências sem inventário; revogar execução é suficiente para fechar runtime.

## Aceite antes de concluir a fatia

PostgreSQL real sintético: aplicar045 preservando snapshot das versões/resultados antigos; grants/NULL; tentativa invisível a professor/banca/estranho; acesso revogado/inativo/expirado inclusive replay; prévia antes/depois da inspeção; tentativa pronta não cria versão; promoção cria exatamente uma versão sem segunda tarefa; evidência falsa/hash divergente recusados; auditoria obrigatória falhando reverte tudo; último slot; confirmar/confirmar, confirmar/descarte, descarte/finish e confirmar/limpeza concorrentes; posse antiga; limpeza antes da barreira recusada; upload tardio reconcilia sem ressuscitar tentativa; rota/RPC antigas incapazes de criar oficial.

Node/HTTP: identidade derivada, parâmetros e DTOs validados, original privado, gateway indisponível, limites de bytes/tempo, replay com objeto conflitante, erros sem segredos e limpeza com ausência incerta. UI: preparar/aguardar/visualizar/confirmar ou descartar, refresh, conflito, resultado ambíguo, mudança de conta/BFCache, preservação de histórico e PDF não carregado automaticamente. pnpm check e navegador sintético. Testes simulados não comprovam Auth/Storage reais.

Entrega mínima inclui banco045, worker v2, API, reconciliação, fechamento legado e UI. SQL, backend/worker e UI podem ser delegados a agentes distintos após concordância sobre este contrato, sem duplicar arquivos. Não realizar crítico final antes do sistema completo. Registrar limitações de scanner, DOCX, serviços reais e operação; não marcar J02 ou produção concluídos apenas por esta fatia.
