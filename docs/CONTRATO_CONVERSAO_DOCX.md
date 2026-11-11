# Proposta para triagem — conversão privada DOCX → PDF (J02/P3)

> **Checkpoint em 02/11/2026:** contrato aceito para implementação local; componentes de conversor/transporte existem, sem integração/ativação DOCX. Último ensaio real disponível: `transient/conversor_indisponivel`, zero bytes PDF; build e correções posteriores precisam de novo ensaio no ID final. Entrega oficial PDF v2 já foi implementada pela047, mas seu SQL não concluiu homologação. Bases ClamAV registradas estão vencidas. Leia [estado atual](./ESTADO_ATUAL_SGTCA.md) e [handoff](./HANDOFF_CONTINUACAO.md); esta atualização não executou testes.

Data: 30/10/2026. **Contrato de implementação local: modelo de execução por posse, limpeza, proveniência e framing aceitos na triagem P3; conversão integrada não entregue nem homologada.** A autorização persistente P3 permite implementação e homologação locais sintéticas; não autoriza publicação, infraestrutura remota, dados reais ou declaração de conformidade. Não reservar número de migração até conferir o histórico atual. Preservar 045/046 aplicadas. Não habilitar recebimento DOCX antes de banco, worker, entrega e backend compatíveis e verificados.

## Resultado e limites do recorte

Estender a preparação privada existente: DOCX recebido → inspeção do original → conversão isolada → inspeção do PDF gerado → prévia explícita do aluno → confirmação ou descarte. Um DOCX nunca gera versão oficial só por terminar a conversão. Original e derivado permanecem privados; promoção é transacional de metadados e autorização, sem mover objetos (diferença técnica explícita da sugestão do Plano).

O preflight legado em `src/document-docx-inspection.js` verifica ZIP/CRC/expansão e padrões conservadores, mas retorna `approved:false`; não é parser XML completo, antivírus ou conversor. Não transformar `safe:true` em aprovação. A imagem do scanner PDF contém qpdf/ClamAV; a imagem separada em `infrastructure/document-conversion/` acrescenta LibreOffice e defusedxml. A revisão de dependências/build está no README desse contexto; presença de LibreOffice não comprova conversão bem-sucedida, validade atual da base nem integração ao worker.

PDF enviado diretamente deve manter o protocolo e as evidências atuais. Versões legadas não devem ser renumeradas nem receber evidência fabricada. DOCX legado permanece bloqueado até existir decisão específica sobre reprocessamento; este recorte trata novas preparações.

## Modelo proposto e invariantes

1. Ampliar tipo/chave de `tentativas_documento` para PDF ou DOCX e `original.pdf` ou `original.docx`, com correspondência obrigatória. Manter identidade, metadados e hash originais imutáveis. Acrescentar `id_conversao_aprovada uuid NULL`, FK para execução da mesma tentativa, não editável depois da aprovação. PDF direto mantém NULL.
2. Nova tabela privada `sgtca.execucoes_conversao_documento`: `id uuid PK` gerado no banco, `id_tentativa uuid NOT NULL`, `id_tarefa uuid NOT NULL`, `posse_inspecao uuid NOT NULL`, `numero_tentativa integer NOT NULL`, `sha256_entrada text NOT NULL`, `chave_pdf text NOT NULL UNIQUE`, estado (`reservada`, `aprovada`, `abandonada`), timestamps, `escrever_ate` e campos de posse/barreira/reagendamento de limpeza. Unicidade tarefa/posse. A chave é `<projeto>/<tentativa>/conversoes/<execucao>/documento.pdf`, derivada exclusivamente no banco.
3. Nova tabela append-only `sgtca.resultados_conversao_documento`: execução única, hashes original e PDF, tamanho PDF, páginas, identificadores de imagem/ferramentas e evidências mínimas de inspeção do original, conversão e PDF final. Não guardar stdout, texto do documento, caminhos locais ou nomes pessoais. Hashes hexadecimais canônicos, tamanho 1–15MiB e páginas 1–300. A evidência aprovada só entra pela conclusão transacional com posse atual. Histórico de falhas também deve ser auditado sem alterar resultados anteriores.
4. Versão oficial acrescenta referência à conversão aprovada; usa a `chave_pdf` existente e novos `sha256_pdf`, `tamanho_pdf`, `paginas_pdf`, com conjunto NULL ou completo. DOCX promovido exige conjunto completo e correspondência exata com tentativa, execução e evidência. Original conserva MIME, nome, tamanho e hash próprios. PDF direto pode continuar usando original, sem inventar uma conversão.

O ID de execução separado da tentativa é necessário: um upload atrasado de uma posse vencida não pode sobrescrever o PDF escolhido por uma posse nova. Não usar uma chave fixa `convertido.pdf` compartilhada entre retries nem presumir saída determinística do LibreOffice. Todas as escritas usam `upsert:false`; chave nunca é reutilizada.

As novas tabelas terão FORCE RLS, políticas restritas ao proprietário e nenhuma permissão direta para browser/API/worker/manutenção. Imutabilidade de identidade/chave e evidências append-only por constraints/triggers. Runtime recebe somente EXECUTE das RPCs necessárias; funções internas e grants antigos não podem abrir caminho alternativo. Banco não comprova inspeção dos bytes sozinho: coordenador/inspector são parte da fronteira de confiança.

## Estados, fila e protocolo

Reusar a fila única e o estado público `quarentena`; expor opcionalmente uma fase permitida (`inspecao_original`, `conversao`, `inspecao_pdf`) sem caminhos ou detalhes operacionais. Evitar nova máquina de estados pública enquanto não houver necessidade de produto. `pronta_previa` exige original e derivado aprovados. Falha operacional/timeout/OOM → retry limitado e depois `falha_processamento`; somente evidência documental explícita → `rejeitada`.

Antes de criar qualquer objeto derivado, o coordenador chama `reservar_conversao_documento(tarefa,posse)`: sob os locks existentes, valida tarefa DOCX em execução, alvo/hash/prazo e gera a execução/chave. Retorna somente ao worker. Replay da mesma posse retorna a mesma reserva; não aprova nem prolonga arbitrariamente a posse. Uma nova posse gera outra execução.

Processamento local: download limitado + hash original → preflight estrutural completo → antivírus do DOCX → conversão → inspeção estrutural/antimalware do PDF + hash final → upload privado exato → conferência dos bytes do objeto se upload ambíguo → conclusão SQL. O original e a saída devem ser verificados novamente contra troca de arquivo antes de considerar sucesso. Na dúvida, não concluir limpo nem remover arquivos oficiais.

Nova RPC worker `concluir_conversao_documento(tarefa,posse,execucao,resultado,metadados_pdf,evidencia)` usa argumentos/JSON estritos e tamanho limitado. Deriva projeto, aluno, original e chave do banco; não aceita identidade ou chave escolhida pelo chamador. Valida posse atual, prazo após esperas, alvo DOCX, tentativa ainda em quarentena, execução reservada e hashes. Em sucesso grava evidência, marca execução aprovada, liga tentativa ao resultado, conclui tarefa e torna tentativa pronta em uma transação. A RPC PDF existente não pode aprovar tentativa DOCX com mero resultado `limpo` e hash do original.

Após commit ambíguo, consultar estado idempotente da execução/tarefa; não gerar novo PDF nem nova execução pela mesma posse sem resolver o resultado. Descarte/expiração cancelam tarefa e invalidam posse; finish antigo nunca ressuscita tentativa. Preservar ordem ator quando aplicável → mutex global → projeto/contexto → tentativa → tarefa → execução/artefato; definir essa ordem para todas as novas RPCs antes de codificar.

## Isolamento e limites técnicos iniciais

Valores propostos para ensaio, centralizados em configuração interna revisada: entrada15MiB; até1000 entradas ZIP; expansão total60MiB; entrada expandida15MiB; razão100; PDF15MiB/300 páginas; concorrência1; 1CPU, memória1536MiB sem swap adicional,64 processos; tmpfs de trabalho256MiB; logs limitados64KiB. Limites atuais do preflight permanecem como defesa adicional.

Converter com perfil novo por execução, macros/atualização de vínculos desativadas, sem rede, usuário sem privilégios, capacidades removidas, `no-new-privileges`, raiz somente leitura, ambiente sem credenciais, entrada montada somente leitura. Saída em espaço temporário privado limitado; nenhum diretório da aplicação ou socket Docker deve entrar no contêiner. Exportar somente o arquivo regular esperado, recusando symlinks, arquivos extras e caminhos divergentes. Validar XML/OOXML com parser configurado sem DTD/entidades externas; parser/dependência ainda precisa ser escolhido e revisado. Regex atual não supre essa etapa. Documento com criptografia, macros, OLE, relacionamentos externos e estrutura não suportada falha fechado.

Não aumentar silenciosamente o lease120s existente. Proposta: deadline total240s para toda execução DOCX e lease300s específico da tarefa DOCX, sem heartbeat na primeira fatia. Orçamento inclui download/upload15s cada, inspeções/conversão e limpeza; cada fase recebe apenas o tempo restante. Todo subprocesso/contêiner tem deadline e remoção confirmada antes de liberar a exclusão local; se não for possível garantir isso, bloquear novas execuções no runtime. Medir o orçamento com relógio monotônico no coordenador e no entrypoint, incluindo esperas e limpeza, com ferramentas reais antes de habilitar DOCX. O lease SQL usa o relógio do banco; mudanças no relógio civil do host não ampliam o deadline monotônico. Os valores 240s/300s são exclusivos de DOCX e condicionados à medição; PDF conserva 120s. Revalidar lease no banco; resposta tardia falha mesmo com arquivo válido.

### Coordenador no worker: prazos, reservas e comportamento sem conversor (implementado em 02/11/2026)

- **Lease e escrita.** `reivindicar_inspecao_documento_v3(p_aceita_docx boolean)` (argumento obrigatório; NULL falha com `CLAIM_PARAMETRO_INVALIDO`) concede à tarefa DOCX `posse_ate = claim + 300s`, e a reserva fixa `escrever_ate = posse_ate` (nunca renovado). O orçamento de execução é 240s, medido com relógio monotônico (`performance.now`) a partir de **antes** do claim; os 60s restantes até o lease existem só para a(s) chamada(s) SQL de conclusão. O coordenador usa o prazo monotônico derivado do claim; o relógio civil não decide o upload (o SQL continua validando `escrever_ate`).
- **Reservas por fase** (valores centralizados em `src/document-worker.js`): a conversão recebe no máximo `restante − 110s`, onde 110s = inspeção independente 60s (qpdf e ClamAV, cada um até 30s de execução, mais remoção/ausência do contêiner até 10s) + upload 30s (escrita até 15s e releitura de verificação até 15s, quando a resposta for ambígua) + SQL/folga 20s. Se isso deixar menos de 11s, a conversão não inicia e a tarefa termina como `falha_transitoria/timeout`. A inspeção recebe um prazo explícito (`min(60s, restante − 50s)`); cada comando de contêiner só começa se couber, com sua remoção, antes desse prazo, e o worker **aguarda** a limpeza do contêiner (nenhuma corrida abandona contêiner). Upload e releitura usam `min(15s, restante − 20s)`. A conclusão SQL é limitada pelo que resta do lease de 300s (statement_timeout ≤ 10s e nunca iniciada após o lease): lease esgotado significa nenhuma chamada e expiração natural.
- **Sem conversor utilizável.** O preflight do conversor roda no runtime **antes** do claim. Sem `DOCUMENT_WORKER_CONVERTER_IMAGE_ID`, com preflight falho ou com ID divergente, o runtime chama o claim com `p_aceita_docx=false`: tarefas DOCX permanecem `pendente`, com `tentativas` inalterado (não consomem as 3 tentativas), e PDF segue normalmente. Bloqueio durável incerto interrompe a execução inteira, como antes.
- **Preflight JS legado.** `inspectDocxFile` deixou de ser chamado no worker. A camada de host passa a ser o preflight completo dentro do contêiner de conversão (ZIP/CRC/expansão/XML/OOXML, defusedxml, conteúdo ativo, relações externas); a versão JS recusa construções comuns em arquivos reais (descritores de dados, campos extras de ZIP) e, mantida, geraria rejeições definitivas falsas. Deixa, portanto, de ser camada redundante: o contêiner é a única verificação estrutural do original.
- **Motivos.** O coordenador aplica allowlist local ao motivo vindo do cabeçalho do conversor antes de concluir: rejeição só com `estrutura_invalida|malware|conteudo_ativo|limite_documento`; `hash_divergente` do contêiner (sem hash divergente a registrar) e qualquer motivo fora da lista viram `falha_transitoria` (`erro_leitura`/`saida_invalida`). `hash_divergente` definitivo só nasce da comparação do coordenador com o hash do banco.
- **Idade da base de assinaturas.** O adaptador do conversor usa `DOCUMENT_WORKER_DB_MAX_AGE_HOURS` (teto 24h) no preflight, na frescura antes de `convert` e na validação do cabeçalho.
- **Limpeza terminal.** `execucoes_conversao_documento` ganha `limpeza_confirmacoes` (0–3) e `limpeza_concluida_em`: após 3 atestações de ausência (intervalo de 1h entre elas, depois da barreira `escrever_ate + 5min`) a execução é terminal, sai da fila (índice parcial `WHERE limpeza_concluida_em IS NULL`) e o estado não pode ser reaberto nem regredido (gatilho de imutabilidade). A fila é justa: execuções nunca limpas primeiro, depois pela atestação mais antiga.

### Saída concreta do contêiner, sem tar ou montagem gravável do host

Proposta escolhida para ensaio: um entrypoint próprio orquestra preflight/antivírus original, LibreOffice e inspeção do PDF dentro do mesmo contêiner. Entrada `/input/document.docx` somente leitura; perfil e saída em tmpfs privado `/work`, com quota256MiB. O entrypoint espera o conversor terminar e confirma ausência de subprocessos antes de abrir a saída. Abre exatamente `/work/out/document.pdf` com `O_NOFOLLOW`, valida por `fstat` arquivo regular/link count1/tamanho, mantém esse descritor para hash e emissão e confere identidade/tamanho antes e depois da leitura. Não enumera e exporta nomes fornecidos pelo documento. Não há `docker cp`, tar, extração de árvore ou volume gravável do host.

O processo é iniciado por `docker run` sem TTY, com stdout binário em pipe e stderr separado. stdout de LibreOffice/qpdf/ClamAV é capturado internamente com limite, nunca herdado pelo pipe do protocolo. Somente o entrypoint emite: magic ASCII `SGTCADOCX1\n`, comprimento uint32 big-endian do JSON (máximo4096), JSON UTF-8 estrito, seguido dos bytes PDF declarados e EOF. JSON de sucesso tem exatamente `{schema:1,outcome:"clean",inputSha256,outputSha256,outputSize,pages,libreOfficeVersion,qpdfVersion,clamavVersion,databaseVersion,databaseTimestamp}`. Versões são textos limitados, nunca comandos; O header não contém `imageVersion`: embutir o próprio ID final da imagem criaria uma autorreferência impossível. O coordenador acrescenta `imagem_sha256` à evidência SQL a partir do ID configurado, conferido no preflight e usado na execução, nunca a partir da saída documental. JSON de falha tem exatamente `{schema:1,outcome:"rejected"|"transient",reason}` e zero bytes PDF; reason pertence à allowlist de conclusão abaixo. Código de saída0 é exigido para frame completo, inclusive resultado documental; falha de transporte/processo permanece transitória.

O coordenador faz parsing incremental (não converte stdout inteiro em string): recusa magic/tamanho/chaves/tipos inválidos, mais de15MiB, tamanho declarado divergente, bytes extras e EOF truncado. Escreve bytes exclusivamente em arquivo local aleatório criado `wx`/0600 sob temporário previamente validado, enquanto calcula hash. Conteúdo do header não escolhe caminho, chave, comando ou estadoSQL. Só aceita sucesso depois de EOF, exit0, hash/tamanho exatos e remoção/ausência do contêiner confirmada. Em timeout/estouro, encerra e remove o contêiner e apaga arquivo parcial. A cópia de saída atravessa o pipe **antes** de o contêiner encerrar/remover o tmpfs, evitando dependência de tmpfs após `stop`. Não usar a execução textual atual que acumula stdout para esse protocolo.

O manifesto da imagem continua validado fora da entrada documental e antes do claim; o header não substitui essa confiança. O isolamento não torna a saída confiável por si: protocolo, limites e hash precisam ser rechecados no host, e inspeção PDF deve ser repetida pelo adaptador independente já existente sobre o arquivo extraído antes do upload. O orçamento240s precisa contemplar essa segunda inspeção; se não couber no ensaio, revisar orçamento/arquitetura antes de ativar DOCX, sem suprimir inspeção para cumprir prazo.

## Contratos exatos propostos para implementação após triagem

Assinaturas worker (EXECUTE somente `sgtca_document_worker`; tipos e nomes são proposta a aprovar):

```sql
sgtca.reservar_conversao_documento(p_tarefa uuid,p_posse uuid)
RETURNS TABLE(id_execucao uuid,id_tentativa uuid,id_projeto uuid,
 chave_original text,sha256_original text,tamanho_original bigint,
 chave_pdf text,escrever_ate timestamptz);

sgtca.concluir_conversao_documento(
 p_tarefa uuid,p_posse uuid,p_execucao uuid,p_resultado text,
 p_sha256_original_observado text,p_sha256_pdf text,p_tamanho_pdf bigint,
 p_paginas_pdf integer,p_evidencia jsonb)
RETURNS jsonb;

sgtca.consultar_resultado_conversao(p_tarefa uuid,p_posse uuid,p_execucao uuid)
RETURNS jsonb;
```

`p_resultado`: `limpo`, `rejeitado`, `falha_transitoria`. Para limpo todos os hashes/tamanho/páginas são obrigatórios e evidência tem exatamente `{original_antimalware:"limpo",ooxml_valido:true,pdf_estrutura:true,pdf_antimalware:"limpo",imagem_sha256,libreoffice,qpdf,clamav,base_versao,base_em}`. `imagem_sha256`64hex; versões texto1–80 sem controles; base_versao inteiro positivo; base_em timestamp UTC. Para falha, os camposPDF são NULL e evidência tem exatamente `{motivo}`: rejeição aceita `estrutura_invalida`, `malware`, `hash_divergente`, `conteudo_ativo`, `limite_documento`; transitória aceita `scanner_indisponivel`, `timeout`, `erro_leitura`, `conversor_indisponivel`, `saida_invalida`, `erro_armazenamento`, `erro_interno`. Limite2048bytes no JSON SQL; chaves extras/NULLs incoerentes são recusados. Scanner/manifesto reais fornecem a evidência; fixture não homologa antimalware.

Retorno de concluir é exatamente `{id_execucao,id_tentativa,resultado,replay,estado_tentativa}`. Ledger append-only por execução/posse registra hash canônico de **todos** os argumentos e resultado; mesmo payload retorna replay sem reaplicar, payload diferente conflita. Consulta após commit ambíguo retorna exatamente `{id_execucao,id_tentativa,situacao:"pendente"|"concluida"|"invalidada",resultado:null|"limpo"|"rejeitado"|"falha_transitoria",estado_tentativa}`; não retorna chave nem evidência. Consulta valida a vinculação tarefa/execução/posse registrada mesmo quando expirada e não concede posse de escrita. Se concluída mas tentativa depois descartada, informa estado atual sem reabrir disponibilidade. Pendência com posse expirada fica invalidada; novo claim não reutiliza objeto antigo.

Reivindicar inspeção deve retornar também MIME/tamanho/prazo DOCX, usando nova assinatura versionada se o tipo de retorno existente mudar. Não trocar retorno de função em uso sem migração/adaptador coordenados. Reserva só ocorre após claim; `escrever_ate` é limite fixo da posse, nunca renovado por replay.

Limpeza de derivado (somente `sgtca_upload_maintenance`):

```sql
sgtca.reivindicar_limpeza_conversao()
RETURNS TABLE(id_execucao uuid,chave_pdf text,posse uuid,posse_ate timestamptz);
sgtca.concluir_limpeza_conversao(p_execucao uuid,p_posse uuid,p_removido boolean)
RETURNS void;
```

Reusar a semântica de ausência comprovada/reconciliação/barreira da preparação, com contrato separado; não renomear silenciosamente id_tentativa para id_execucao. Campo `escrever_ate` e contexto/projeto são imutáveis na execução; limpeza possui `limpeza_nao_antes`, `limpeza_posse`, `limpeza_posse_ate`, `limpeza_proxima_em`, `limpeza_ultima_em`, `limpeza_tentativas` com mesmas constraints de045. Estados de execução não autorizam entrega sozinhos: a referência selecionada e a evidência precisam concordar.

HTTP mantém rotas de preparações, upload bruto, Idempotency-Key e nome codificado. MIME permitido passa a PDF/DOCX somente após backend/worker/migrações compatíveis. DTO de tentativa preserva campos atuais; `tipo_original` admite os dois tipos e acrescenta apenas `previa:null|{tipo:"application/pdf",paginas:integer}` (PDF direto pode usar paginas:null até metadado disponível, sem fabricar número). `previa` não carrega hash/chave/versão do conversor. `acoes.visualizar_previa` só é true quando prova do artefato selecionado está válida. Resposta interna da RPC de autorização de prévia usa o contrato v2 exato definido na seção de entrega abaixo; serviço deve usar whitelist e validar chave conforme origem, nunca aceitar composite bruto. Rotas de versões oficiais e banca precisam de adaptadores equivalentes para o derivado antes da primeira promoção DOCX.

Fluxo de confiança: API → reserva/recebimentoSQL → claimworker → reservaexecuçãoSQL → contêinersemcredenciais → pipePDF limitado → inspeçãoPDF independente → Storageprivado → conclusãoSQL → préviaautorizada → confirmaçãoSQL. Em cada seta assíncrona, resposta ambígua permanece bloqueada até replay/consulta; nenhum resultado do documento atua como instrução.

## Entrega, confirmação e limpeza

### Contrato versionado de entrega a implementar antes da ativação

Não alterar o retorno das RPCs existentes. Acrescentar as seguintes RPCs `SECURITY DEFINER`, proprietário `sgtca_owner`, `search_path=pg_catalog,pg_temp`, EXECUTE exclusivamente para `sgtca_api` (revogar PUBLIC, anon, authenticated, service_role, worker e manutenção):

```sql
sgtca.autorizar_previa_tentativa_v2(p_projeto uuid,p_tentativa uuid)
sgtca.autorizar_entrega_documento_v2(p_id_projeto uuid,p_id_versao uuid,p_uso text)
sgtca.autorizar_entrega_banca_v2(p_id_banca uuid,p_id_versao uuid,p_uso text)
-- Todas retornam exatamente uma linha com o contrato abaixo, ou erro.
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer);
```

`schema=2`; `p_uso` é estritamente `download` (original) ou `previa` (PDF), inclusive para banca. A RPC de preparação permite apenas a prévia ao próprio aluno ativo e nunca ao professor/avaliador. Nela `id_versao=NULL`, `id_tentativa` obrigatório. Na entrega oficial `id_versao` obrigatório e `id_tentativa` é a origem persistida, podendo ser NULL apenas no PDF legado. Para DOCX novo `id_tentativa=id_versao` conforme promoção atual, e `id_execucao` sempre corresponde à conversão aprovada, inclusive quando entregando original. Para PDF direto/legado `id_execucao=NULL`.

`artefato` é `original` ou `pdf_derivado`. `download` retorna nome/MIME/tamanho/hash/chave do original; `previa` de PDF direto também usa `original`; `previa` de DOCX exige `pdf_derivado`, MIME `application/pdf`, nome sanitizado com extensão `.pdf` e os metadados do resultado selecionado. `paginas` é obrigatório 1–300 para derivado; original permite NULL. Hash sempre 64hex canônico; tamanho 1–15728640. Chave original é `<projeto>/<versao-ou-tentativa>/original.pdf|docx`; derivada é `<projeto>/<tentativa>/conversoes/<execucao>/documento.pdf`. Validar todos os UUIDs e correspondência completa, não apenas o formato da chave. Identidades, MIME, nome, hash e caminho são derivados pelo banco; o chamador nunca os fornece. PDF legado usa somente hash já persistido, sem fabricar evidência ou conversão; metadado obrigatório ausente bloqueia entrega e exige triagem específica.

As RPCs oficiais preservam autorização contextual vigente: aluno próprio/orientador vinculado ativo, ou avaliador atribuído à banca e à versão congelada, dentro da janela e estado permitidos. Usar a política efetiva existente de banca, sem ampliar acesso por ser professor. Preparação, execução e evidência precisam concordar; estado `aprovada` isolado não autoriza. Auditoria deve identificar uso/artefato e recurso sem guardar bytes, chave ou nome pessoal. Os grants de colunas em `public.versoes_projeto` ao proprietário precisam ser ampliados explicitamente apenas para os novos campos necessários; FORCE RLS não substitui privilégios SQL. As tabelas novas não concedem SELECT/INSERT/UPDATE direto a runtime, nem `service_role` como atalho.

O backend chama a RPC, valida a whitelist acima, lê o objeto com limite/timeout e calcula SHA-256 integral. Antes de enviar qualquer byte HTTP, chama novamente a mesma RPC sob ator validado e compara todos os campos, recusando mudança de vínculo, janela, versão, hash ou seleção. Cada autorização é auditada; não criar uma segunda RPC de revalidação sem auditoria. A transação de autorização não fica aberta durante I/O de Storage. Resposta binária mantém `no-store`, `nosniff`, Content-Type efetivo e Content-Disposition sanitizado (`inline` na prévia, `attachment` no download), sem URL assinada/chave/evidência.

DTO público de disponibilidade, agregado por whitelist à versão já autorizada: `documentos:{original:{disponivel:boolean,tipo:string,nome:string,tamanho:integer},previa:null|{tipo:"application/pdf",paginas:integer|null}}`. Nenhum UUID de execução, hash, chave, imagem ou evidência sai no DTO. `original.disponivel` e `previa` são calculados pela autorização e proveniência, não apenas pelo MIME. Metadados de versão inacessível não são retornados. Preservar rotas existentes de aluno/professor/banca e `download` como original; a rota `previa` entrega o PDF derivado. Adaptar também o cálculo atual de links, hoje limitado a `tipo_original===PDF_MIME`. Não oferecer preparação em rotas de orientador/banca.

Compatibilidade exige migração incremental antes do backend v2, e backend v2 antes da habilitação DOCX. RPCs v1 continuam servindo apenas seu escopo PDF atual; não conceder a elas uma aprovação/entrega DOCX alternativa. Novos grants devem ser testados por papel real e NULL, incluindo tentativa de invocar helper interno. Rollback de aplicação desabilita entrada DOCX e mantém esses registros bloqueados no adaptador antigo, sem apagar evidência/objetos.

### Política de entrega do DOCX bruto (decisão conservadora padrão — PENDENTE DE DECISÃO DO USUÁRIO)

Como padrão seguro até decisão explícita do usuário, o **original DOCX só pode ser baixado pelo próprio aluno** (`autorizar_entrega_documento_v2` com `p_uso='download'` e ator de função `aluno`). **Orientador e banca recebem sempre o PDF derivado inspecionado**, tanto na prévia quanto no download: nesses casos `artefato='pdf_derivado'`, `tipo_entrega='application/pdf'`, nome `.pdf` e `id_execucao` da conversão aprovada (`sgtca._dados_entrega_051(...,p_original)`; `autorizar_entrega_banca_v2` nunca devolve DOCX bruto). Não existe pedido de `original` DOCX por orientador/banca que seja atendido: ele é convertido na resposta PDF, e o backend (`restrictOriginal`) e as interfaces (`teacher-dashboard.js`, `advisor-review.js`, `my-boards.js`) recusam qualquer resposta DOCX para esses perfis. O PDF legado (original PDF, sem derivado) continua sendo entregue como antes. `modelo_revisao_orientador.acoes.baixar` significa, para o orientador, "baixar o PDF". A auditoria registra `artefato='pdf_derivado'` nesses usos.

**Decisão pendente:** liberar o DOCX bruto a orientador e/ou banca (por exemplo, para revisão com controle de alterações) depende de decisão do usuário e exigiria nova revisão de segurança (conteúdo ativo/metadados do DOCX), mudança das RPCs v2, do contrato Node e das interfaces. Enquanto não houver essa decisão, não ampliar.

### Evidências e lacunas observadas na triagem de 30/10

Leitura dos artefatos locais `.local-test-output/document-preparations-sql.json` (18 verificações, `ok:true`) e `document-preparation-http-runtime.json` (5 verificações, `ok:true`) e dos harnesses, sem reexecução SQL: evidenciam preparação PDF local, promoção explícita/replay, papéis SQL e inspeção PDF pelo Docker. Auth é sintético; Storage é mapa em memória no HTTP e limpeza tardia é modelada no SQL. Isso não homologa DOCX, transporte real do Storage, amostra antimalware, entrega oficial pós-confirmação nem visualização por professor/banca.

Lacunas identificadas na triagem inicial: a entrega oficial anterior lia apenas `chave_original` e seis campos da RPC, sem hash integral ou reautorização após Storage. **Situação em 02/11:** a047 e `src/services/official-document-delivery.js` implementaram esses controles para PDF original, com DTOv2 de12 campos; cinco grupos SQL concluíram e o sexto falhou com erroLOCAL sem causa específica comprovada. Não considerar homologação completa. `document-preparation-service.js` continua aceitando só PDF; original/derivado DOCX, proveniência de execução e ativação conjunta permanecem pendentes. A045 concede colunas de origem ao proprietário e EXECUTE separado a API/worker/manutenção; preservar essa separação. O ensaio anterior de preparação termina na confirmação e não substitui o novo ensaio da entrega oficial.

Aceite adicional obrigatório: bytes PDF diferentes com mesmo tamanho/assinatura devem falhar por hash; troca de original/hash/execução entre projetos deve falhar; replay idêntico é idempotente e payload alterado conflita; posse antiga não conclui nem sobrescreve nova execução; resultado `limpo` sem PDF/evidência completa nunca habilita prévia; alteração de vínculo/janela durante download impede resposta; limpeza de execução velha preserva original e derivado oficial; executar os mesmos casos para aluno, orientador, avaliador atribuído, terceiro e perfil inativo. Revalidar PDF legado sem renumerar e comparar o PDF visto pelo aluno ao entregue oficialmente por hash.

A prévia DOCX lê somente o PDF aprovado: autorização SQL retorna metadados do derivado ao backend, valida proveniência/hash/tamanho, audita e revalida após leitura antes da resposta. HTTP entrega `application/pdf` sem chave/URL assinada. O nome de apresentação é derivado com sanitização; não confundir nome original DOCX com MIME PDF. Downloads oficiais distinguem original e PDF; original DOCX só fica disponível se sua inspeção estiver comprovada e a versão confirmada for autorizada. Orientador/banca seguem sem conhecer preparações.

O wrapper de transporte atual limita somente chaves de originais. A nova fatia deve acrescentar reconhecimento estrito da chave derivada acima (três UUIDs, sem prefixo arbitrário) para GET/POST, na API e no worker. Preservar pass-through de Auth/outros buckets/métodos. Limitar15MiB nos chunks antes de materializar Blob, negar redirecionamento e cancelar de fato a conexão por timeout/estouro; testar também clones e Content-Length enganoso. O limite de objeto não equivale a limite total de memória/concorrência.

Confirmação exige evidência original+PDF válida, execução escolhida, estado/prazo/contexto e limites de versões. Trigger da promoção confere referência, metadados originais e derivados; não usa flag de sessão/bypass. Nunca converter novamente para servir prévia: o aluno confirma exatamente o hash PDF apresentado.

Limpeza percorre objetos exatos registrados: original da tentativa descartada/expirada e todas as execuções não promovidas. Nenhuma exclusão por prefixo. Antes de claim e finish conferir referência oficial por tentativa, execução e ambas as chaves; a execução escolhida por versão oficial é intocável. Execuções antigas podem ser limpas mesmo quando outra execução da tentativa foi promovida, sem afetar original/derivado oficial.

Barreira inclui prazo de upload do original, `escrever_ate` da execução, posse anterior de inspeção e instante de descarte/abandono, mais margem5min. Preservar reconciliação repetida após ausência para uploads tardios. Reservas de execução devem existir antes do upload para impedir órfãos desconhecidos após crash. Limpeza parcial de dois objetos registra resultado por objeto, nunca sucesso global antecipado. Manter política institucional de retenção fora deste recorte.

## Aceite necessário

### Recuperação obrigatória antes da ativação DOCX

A revisão normal de 30/10 identificou que o bloqueio após limpeza inconclusiva do adaptador atual existe somente na instância em memória. Isso é suficiente para impedir outra chamada nessa instância, mas reiniciar o coordenador perde esse estado. **Não habilitar DOCX com essa limitação.** A integração deve preservar um bloqueio durável no temporário privado/lock operacional e recusar novo claim após reinício até reconciliação comprovada ou intervenção operacional explícita. Falha ao gravar o bloqueio também não pode liberar trabalho novo: preservar o lock existente e falhar fechado. Registrar somente identificadores técnicos permitidos, sem documento, credencial ou saída bruta.

Teste obrigatório: tornar remoção/ausência inconclusiva, encerrar e recriar o coordenador e demonstrar zero novo claim/conversão; arquivo de bloqueio inválido/ilegível deve negar processamento. A recuperação precisa conferir a ausência efetiva dos contêineres envolvidos antes de remover o impedimento. Não apagar locks automaticamente para fazer o teste passar. O adaptador isolado ainda não entrega esse controle durável, e seus testes simulados não comprovam recuperação da fila.

- PostgreSQL real sintético: grants/NULL, XOR/identidades, tentativaDOCX inacessível a terceiros, aprovação sem resultado original/PDF negada, hash/chave/execução trocados, auditoria falhando reverte, promoção única, RPC PDF incapaz de aprovar DOCX, versões PDF/legadas preservadas.
- Corridas: posse antiga versus nova execução; upload atrasado versus limpeza; conclusão versus descarte/expiração; promoção versus limpeza; falha de commit e replay; execução antiga nunca altera PDF promovido. Verificar ausência de versões/tarefas extras e recuperação após restart em cada fronteira SQL/Storage.
- HTTP/SDK: limites efetivos antes do Blob, hash divergente, objeto ausente, upload ambíguo, cache privado, autorização revogada durante leitura, nenhum campo/chave interna em DTO. Sem gateway/worker compatível, DOCX permanece desabilitado.
- Container real local: DOCX sintético com texto/tabelas/imagens e caracteres portugueses; ZIP bomb/traversal/duplicidade/CRC; XML com DTD/entidades; macro/OLE/link externo; criptografia; saída vazia/ativa/>15MiB/>300p; scanner indisponível; amostra de teste oficial antimalware isolada; timeout/OOM/morte de processo/contêiner, diretório cheio e limpeza incompleta. Medir rede/UID/capacidades/memória/temp e verificar que credenciais não entram na imagem/processo.
- Navegador sintético: selecionarDOCX, acompanhar, prévia somente após aprovação, conferir paginação/layout, confirmar exatamente esse derivado, atualizar histórico, descartar, recarregar, replay ambíguo e troca de conta/BFCache. Registrar fidelidade visual e fontes; conversão não garante preservação perfeita de layout.

Antes de implementação: agente principal decide esquema/protocolo, orçamento/lease e estratégia de saída privada do contêiner. Depois de implementação, validação independente normal focada e atualização de requisitos/quadro com evidência. Não realizar auditoria crítica final nem notas globais antes do sistema completo. Sem Auth/Storage reais, restauração, operação institucional e testes externos, não declarar DOCX liberado para uso oficial.

## Dependências e imagem separada — consulta primária em29/10/2026

O [catálogo Debian13 de libreoffice-writer-nogui](https://packages.debian.org/trixie/libreoffice-writer-nogui) apresenta `4:25.2.3-2+deb13u8` como pacote de segurança, com dependência do core e biblioteca base na mesma versão. Preferir esse pacote sem GUI ao metapacote completo, com `--no-install-recommends`, verificando a resolução efetiva. O [tracker de segurança Debian](https://security-tracker.debian.org/tracker/source-package/libreoffice) distingue trixie base `deb13u6` e segurança `deb13u8`; não usar somente o número upstream25.2.3 para julgar patches. Confirmar candidato e avisos novamente no build; não declarar ausência de vulnerabilidades por esse levantamento.

[python3-defusedxml](https://packages.debian.org/trixie/python3-defusedxml) está disponível via apt como `0.7.1-3` e depende de Python3. Proposta: parser explícito `defusedxml.ElementTree` com `forbid_dtd=True`, `forbid_entities=True`, `forbid_external=True`; não usar monkeypatch global. DTD não é proibido por padrão segundo a [documentação do projeto](https://github.com/tiran/defusedxml), portanto os três controles devem ser explícitos. Acrescentar limites de profundidade/nós/bytes e validação dos namespaces, content types e relaçõesOOXML; defusedxml sozinho não valida DOCX.

Contexto novo `infrastructure/document-conversion/`, Dockerfile e manifesto próprios, preservando imagem/adaptadorPDF vigente até homologação. Base proposta: imagemClamAV Debian13 já revisada, novamente conferida e fixada por digest; não substituir seu ClamAV por pacoteapt. Acréscimos diretos: `libreoffice-writer-nogui`, `python3-defusedxml`, qpdf, Python mínimo, certificados e conjunto explícito de fontes livres para ensaio de fidelidade. Candidatos de fontes precisam de inventário/licença e validação visual; não baixar fontes proprietárias nem arquivos do aluno durante build. Sem pip/npm externo para XML ou conversão.

Esqueleto **não executável como entrega**, para o novo Dockerfile após triagem:

```dockerfile
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
ARG LIBREOFFICE_VERSION
ARG DEFUSEDXML_VERSION=0.7.1-3
# Exigir BASE_IMAGE com digest e origem revisada; validar fontes apt Debian13
# incluindo trixie-security e assinatura InRelease, sem misturar testing/backports.
RUN test -n "$LIBREOFFICE_VERSION" && apt-get update && \
    apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui="$LIBREOFFICE_VERSION" \
      python3-defusedxml="$DEFUSEDXML_VERSION" python3-minimal qpdf ca-certificates && \
    rm -rf /var/lib/apt/lists/*
# Acrescentar fontes aprovadas, entrypoint e manifesto em arquivos separados;
# renovar/validar assinaturas e registrar dpkg-query + hashes + IDs efetivos.
# Não copiar a raiz do projeto ou arquivos de ambiente para o contexto.
HEALTHCHECK NONE
USER 65532:65532
WORKDIR /work
# ENTRYPOINT será o orquestrador binário definido acima, ainda não implementado.
```

O exemplo não fixa dependências transitivas nem substitui revisão do `apt` simulado e manifesto completo. A reprodução é vinculada ao ID final da imagem e inventário de pacotes. Build pode acessar repositórios oficiais/assinaturas sem documentos; execução de conversão permanece sem rede e sem segredos. Não construir nem ativar a imagem antes da triagem da proposta.

> Atualização 03/11/2026: a API não executa mais `inspectDocxBuffer`; ver docs/DECISOES_PENDENCIAS_DOCX_20261103.md.
