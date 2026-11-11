-- J04: gestão do acervo pela coordenação (decisões do usuário, 06/11/2026).
-- A coordenação inclui itens (já existia), publica, retira (recuperável), republica, exclui de vez e substitui o PDF
-- de item já publicado. Excluir de vez esconde o item para sempre e libera todos os PDFs dele para a limpeza do
-- armazenamento (059); o registro do item e a auditoria ficam. O PDF substituído é guardado (não entra na limpeza).
-- Metadados só são editados em rascunho ou retirado (retire, edite e republique). A autoria e a orientação aparecem
-- ao público só quando a coordenação marca ao publicar (com fundamento registrado).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._travar_item_acervo_054(uuid,boolean)') IS NULL OR to_regprocedure('sgtca.reivindicar_limpeza_arquivo_acervo()') IS NULL
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='sgtca.itens_acervo'::regclass AND conname='chk_acervo_publicacao') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

ALTER TABLE sgtca.itens_acervo
 ADD COLUMN publicado_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 ADD COLUMN retirado_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 ADD COLUMN excluido_em timestamptz,
 ADD COLUMN excluido_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 ADD COLUMN motivo_exclusao text CHECK (motivo_exclusao IS NULL OR char_length(btrim(motivo_exclusao)) BETWEEN 10 AND 1000);
DO $$ DECLARE c text; BEGIN
 SELECT conname INTO c FROM pg_constraint WHERE conrelid='sgtca.itens_acervo'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%estado = ANY%' AND pg_get_constraintdef(oid) LIKE '%retirado%' AND conname<>'chk_acervo_publicacao';
 EXECUTE format('ALTER TABLE sgtca.itens_acervo DROP CONSTRAINT %I',c);
END $$;
ALTER TABLE sgtca.itens_acervo ADD CONSTRAINT chk_acervo_estado_060 CHECK (estado IN ('rascunho','publicado','retirado','excluido'));
ALTER TABLE sgtca.itens_acervo DROP CONSTRAINT chk_acervo_publicacao;
ALTER TABLE sgtca.itens_acervo ADD CONSTRAINT chk_acervo_publicacao CHECK (
 estado = 'rascunho' AND publicado_em IS NULL AND retirado_em IS NULL AND excluido_em IS NULL
 OR estado = 'publicado' AND publicado_em IS NOT NULL AND retirado_em IS NULL AND excluido_em IS NULL
    AND aprovado_em IS NOT NULL AND concluido_em IS NOT NULL
    AND publicavel_decisao_em IS NOT NULL AND decisao_fundamento IS NOT NULL
    AND arquivo_inspecionado_em IS NOT NULL AND chave_arquivo_privado IS NOT NULL
    AND sha256_arquivo IS NOT NULL AND tipo_arquivo IS NOT NULL AND tipo_arquivo = 'application/pdf'
 OR estado = 'retirado' AND publicado_em IS NOT NULL AND retirado_em IS NOT NULL AND motivo_retirada IS NOT NULL AND excluido_em IS NULL
 OR estado = 'excluido' AND excluido_em IS NOT NULL AND excluido_por IS NOT NULL AND motivo_exclusao IS NOT NULL);

-- Excluído é definitivo: nenhum campo muda depois (o item continua existindo para auditoria).
CREATE FUNCTION sgtca._item_acervo_excluido_060() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 IF OLD.estado='excluido' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER item_acervo_excluido_060 BEFORE UPDATE OR DELETE ON sgtca.itens_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._item_acervo_excluido_060();

-- Resumo da coordenação: estado e situação do arquivo, sem chave nem hash.
CREATE OR REPLACE FUNCTION sgtca._resumo_rascunho_acervo(p_item sgtca.itens_acervo)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object(
        'id', p_item.id, 'origin', p_item.origem, 'originRef', p_item.referencia_origem,
        'title', p_item.titulo, 'theme', p_item.tema, 'abstract', p_item.resumo,
        'keywords', p_item.palavras_chave, 'year', p_item.ano, 'area', p_item.area,
        'authors', p_item.autores_registro, 'advisor', p_item.orientador_registro,
        'state', p_item.estado, 'createdAt', p_item.criado_em, 'updatedAt', p_item.atualizado_em,
        'publishedAt', p_item.publicado_em, 'withdrawnAt', p_item.retirado_em, 'withdrawReason', p_item.motivo_retirada,
        'deletedAt', p_item.excluido_em, 'hasFile', p_item.arquivo_inspecionado_em IS NOT NULL,
        'showAuthors', cardinality(p_item.autores_publicos) > 0, 'showAdvisor', p_item.orientador_publico IS NOT NULL
    );
$$;

-- Corpos da 054/017 com 'somente rascunho' trocado por 'qualquer estado menos excluído' (substituir PDF de item publicado).
CREATE OR REPLACE FUNCTION sgtca._arquivo_item_acervo_guarda() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (NEW.chave_arquivo_privado,NEW.sha256_arquivo,NEW.tipo_arquivo,NEW.arquivo_inspecionado_em)
    IS DISTINCT FROM (OLD.chave_arquivo_privado,OLD.sha256_arquivo,OLD.tipo_arquivo,OLD.arquivo_inspecionado_em) THEN
  IF OLD.estado='excluido' OR pg_catalog.current_setting('sgtca.arquivo_acervo_aprovacao',true) IS DISTINCT FROM 'sim' THEN
   RAISE EXCEPTION 'ACERVO_ARQUIVO_SOMENTE_PELA_INSPECAO'; END IF;
  IF NOT EXISTS(SELECT 1 FROM sgtca.arquivos_acervo a WHERE a.id_item=NEW.id AND a.estado='aprovado' AND a.chave=NEW.chave_arquivo_privado
    AND a.sha256=NEW.sha256_arquivo AND a.inspecionado_em=NEW.arquivo_inspecionado_em) OR NEW.tipo_arquivo IS DISTINCT FROM 'application/pdf' THEN
   RAISE EXCEPTION 'ACERVO_ARQUIVO_SOMENTE_PELA_INSPECAO'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION sgtca._travar_item_acervo_054(p_item uuid,p_exigir_rascunho boolean) RETURNS sgtca.itens_acervo
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v sgtca.itens_acervo;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('acervo:'||p_item::text,0));
 SELECT * INTO v FROM sgtca.itens_acervo i WHERE i.id=p_item FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_ITEM_NAO_ENCONTRADO'; END IF;
 IF p_exigir_rascunho AND v.estado='excluido' THEN RAISE EXCEPTION 'ACERVO_ITEM_NAO_EDITAVEL'; END IF;
 UPDATE sgtca.arquivos_acervo SET estado='expirado',motivo='reserva_expirada',atualizado_em=clock_timestamp()
  WHERE id_item=p_item AND estado='recebendo' AND expira_em<=clock_timestamp();
 RETURN v;
END $$;

CREATE OR REPLACE FUNCTION sgtca.concluir_recebimento_arquivo_acervo(p_item uuid,p_arquivo uuid,p_requisicao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_item sgtca.itens_acervo; v_a sgtca.arquivos_acervo;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_item IS NULL OR p_arquivo IS NULL OR p_requisicao IS NULL THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_ENTRADA_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(p_item,false);
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=p_arquivo AND a.id_item=p_item AND a.requisicao=p_requisicao FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_NAO_ENCONTRADO'; END IF;
 IF v_a.estado='recebendo' THEN
  IF v_item.estado='excluido' THEN RAISE EXCEPTION 'ACERVO_ITEM_NAO_EDITAVEL'; END IF;
  UPDATE sgtca.arquivos_acervo SET estado='quarentena',atualizado_em=clock_timestamp() WHERE id=v_a.id RETURNING * INTO v_a;
  INSERT INTO sgtca.tarefas_inspecao_acervo(id_arquivo) VALUES(v_a.id);
  PERFORM sgtca._registrar_evento(v_ator,'acervo.arquivo_recebido','item_acervo',p_item,jsonb_build_object('id_arquivo',v_a.id));
 ELSIF v_a.estado NOT IN ('quarentena','aprovado','reprovado','falhou','substituido') THEN
  RAISE EXCEPTION 'ARQUIVO_ACERVO_ESTADO_INVALIDO';
 END IF;
 RETURN sgtca._dto_arquivo_acervo(v_a,v_item.chave_arquivo_privado);
END $$;

CREATE OR REPLACE FUNCTION sgtca.reivindicar_inspecao_acervo()
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,chave_original text,tipo_original text,tamanho_original bigint,
 sha256_original text,tentativa integer,posse uuid,posse_ate timestamptz,prazo_execucao timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; v_item sgtca.itens_acervo; v_a sgtca.arquivos_acervo; v_t sgtca.tarefas_inspecao_acervo; v_agora timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(746239010201::bigint);
 -- Posses vencidas: volta para pendente ou falha definitiva após 3 tentativas.
 FOR c IN SELECT t.id,a.id_item FROM sgtca.tarefas_inspecao_acervo t JOIN sgtca.arquivos_acervo a ON a.id=t.id_arquivo
   WHERE t.estado='em_execucao' AND t.posse_ate<=clock_timestamp() ORDER BY t.id LOOP
  v_item:=sgtca._travar_item_acervo_054(c.id_item,false);
  SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id=c.id FOR UPDATE;
  IF v_t.estado<>'em_execucao' THEN CONTINUE; END IF;
  IF v_t.tentativas>=3 THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='falhou',posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE id=c.id;
   UPDATE sgtca.arquivos_acervo SET estado='falhou',motivo='tentativas_esgotadas',atualizado_em=clock_timestamp() WHERE id=v_t.id_arquivo AND estado='quarentena';
  ELSE
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='pendente',posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE id=c.id;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_acervo t WHERE t.estado='em_execucao') THEN RETURN; END IF;
 FOR c IN SELECT t.id,a.id_item FROM sgtca.tarefas_inspecao_acervo t JOIN sgtca.arquivos_acervo a ON a.id=t.id_arquivo
   WHERE t.estado='pendente' AND t.tentativas<3 AND t.proxima_tentativa_em<=clock_timestamp()
   ORDER BY t.proxima_tentativa_em,t.criada_em,t.id LOOP
  v_item:=sgtca._travar_item_acervo_054(c.id_item,false);
  SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id=c.id FOR UPDATE;
  IF v_t.estado<>'pendente' THEN CONTINUE; END IF;
  SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=v_t.id_arquivo FOR UPDATE;
  IF v_a.estado<>'quarentena' THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',atualizada_em=clock_timestamp() WHERE id=v_t.id; CONTINUE;
  END IF;
  IF v_item.estado='excluido' THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',atualizada_em=clock_timestamp() WHERE id=v_t.id;
   UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='item_nao_editavel',atualizado_em=clock_timestamp() WHERE id=v_a.id;
   CONTINUE;
  END IF;
  v_agora:=clock_timestamp();
  UPDATE sgtca.tarefas_inspecao_acervo SET estado='em_execucao',tentativas=tentativas+1,posse=pg_catalog.gen_random_uuid(),
   posse_ate=v_agora+interval '2 minutes',atualizada_em=v_agora WHERE id=v_t.id RETURNING * INTO v_t;
  RETURN QUERY SELECT v_t.id,NULL::uuid,v_a.id,v_a.chave,v_a.tipo,v_a.tamanho,v_a.sha256,v_t.tentativas,v_t.posse,v_t.posse_ate,v_t.posse_ate;
  RETURN;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION sgtca.concluir_inspecao_acervo(p_id_tarefa uuid,p_posse uuid,p_resultado text,p_sha256_observado text,
 p_ferramenta text,p_versao_ferramenta text,p_evidencia jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item_id uuid; v_item sgtca.itens_acervo; v_t sgtca.tarefas_inspecao_acervo; v_a sgtca.arquivos_acervo; v_motivo text; v_agora timestamptz;
BEGIN
 IF p_id_tarefa IS NULL OR p_posse IS NULL OR p_resultado NOT IN ('limpo','rejeitado','falha_transitoria')
    OR p_ferramenta IS NULL OR p_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$'
    OR p_versao_ferramenta IS NULL OR p_versao_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$'
    OR p_evidencia IS NULL OR jsonb_typeof(p_evidencia)<>'object' OR octet_length(p_evidencia::text)>1024
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_evidencia) k WHERE k NOT IN ('estrutura_pdf','antimalware','motivo'))
    OR (p_sha256_observado IS NOT NULL AND p_sha256_observado !~ '^[0-9a-f]{64}$') THEN RAISE EXCEPTION 'INSPECAO_ACERVO_INVALIDA'; END IF;
 v_motivo:=p_evidencia->>'motivo';
 IF p_resultado='limpo' AND (p_sha256_observado IS NULL OR p_evidencia->'estrutura_pdf' IS DISTINCT FROM 'true'::jsonb OR p_evidencia->>'antimalware' IS DISTINCT FROM 'limpo' OR v_motivo IS NOT NULL)
    OR p_resultado='rejeitado' AND v_motivo NOT IN ('estrutura_invalida','malware','hash_divergente','tipo_invalido','conteudo_ativo','limite_documento')
    OR p_resultado='falha_transitoria' AND v_motivo NOT IN ('scanner_indisponivel','timeout','erro_leitura','erro_interno')
    OR (p_resultado<>'limpo' AND v_motivo IS NULL) THEN RAISE EXCEPTION 'INSPECAO_ACERVO_INVALIDA'; END IF;
 SELECT a.id_item INTO v_item_id FROM sgtca.tarefas_inspecao_acervo t JOIN sgtca.arquivos_acervo a ON a.id=t.id_arquivo WHERE t.id=p_id_tarefa;
 IF NOT FOUND THEN RAISE EXCEPTION 'TAREFA_ACERVO_POSSE_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(v_item_id,false);
 SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id=p_id_tarefa FOR UPDATE;
 IF v_t.estado<>'em_execucao' OR v_t.posse IS DISTINCT FROM p_posse OR v_t.posse_ate<=clock_timestamp() THEN
  RAISE EXCEPTION 'TAREFA_ACERVO_POSSE_INVALIDA'; END IF;
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=v_t.id_arquivo FOR UPDATE;
 IF v_a.estado<>'quarentena' THEN RAISE EXCEPTION 'TAREFA_ACERVO_POSSE_INVALIDA'; END IF;
 v_agora:=clock_timestamp();
 IF p_resultado='limpo' AND p_sha256_observado<>v_a.sha256 THEN RAISE EXCEPTION 'INSPECAO_ACERVO_HASH_DIVERGENTE'; END IF;
 IF p_resultado='limpo' AND v_item.estado='excluido' THEN
  -- Item deixou de ser rascunho durante a inspeção: o arquivo não é vinculado.
  UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',posse=NULL,posse_ate=NULL,atualizada_em=v_agora WHERE id=v_t.id;
  UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='item_nao_editavel',atualizado_em=v_agora WHERE id=v_a.id;
  RETURN 'descartado';
 END IF;
 IF p_resultado='falha_transitoria' THEN
  IF v_t.tentativas>=3 THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='falhou',posse=NULL,posse_ate=NULL,atualizada_em=v_agora WHERE id=v_t.id;
   UPDATE sgtca.arquivos_acervo SET estado='falhou',motivo=v_motivo,ferramenta=p_ferramenta,versao_ferramenta=p_versao_ferramenta,
    evidencia=p_evidencia,atualizado_em=v_agora WHERE id=v_a.id;
  ELSE
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='pendente',posse=NULL,posse_ate=NULL,
    proxima_tentativa_em=v_agora+make_interval(mins=>v_t.tentativas),atualizada_em=v_agora WHERE id=v_t.id;
  END IF;
  RETURN p_resultado;
 END IF;
 UPDATE sgtca.tarefas_inspecao_acervo SET estado='concluida',posse=NULL,posse_ate=NULL,atualizada_em=v_agora WHERE id=v_t.id;
 IF p_resultado='rejeitado' THEN
  UPDATE sgtca.arquivos_acervo SET estado='reprovado',motivo=v_motivo,inspecionado_em=v_agora,ferramenta=p_ferramenta,
   versao_ferramenta=p_versao_ferramenta,evidencia=p_evidencia,atualizado_em=v_agora WHERE id=v_a.id;
  RETURN p_resultado;
 END IF;
 UPDATE sgtca.arquivos_acervo SET estado='substituido',motivo='substituido_por_novo',atualizado_em=v_agora
  WHERE id_item=v_item.id AND estado='aprovado';
 UPDATE sgtca.arquivos_acervo SET estado='aprovado',motivo=NULL,inspecionado_em=v_agora,ferramenta=p_ferramenta,
  versao_ferramenta=p_versao_ferramenta,evidencia=p_evidencia,atualizado_em=v_agora WHERE id=v_a.id RETURNING * INTO v_a;
 PERFORM pg_catalog.set_config('sgtca.arquivo_acervo_aprovacao','sim',true);
 UPDATE sgtca.itens_acervo SET chave_arquivo_privado=v_a.chave,sha256_arquivo=v_a.sha256,tipo_arquivo='application/pdf',
  arquivo_inspecionado_em=v_agora,atualizado_em=v_agora WHERE id=v_item.id;
 PERFORM pg_catalog.set_config('sgtca.arquivo_acervo_aprovacao','',true);
 RETURN p_resultado;
END $$;

CREATE OR REPLACE FUNCTION sgtca.atualizar_rascunho_acervo(p_id UUID, p_dados JSONB)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_item sgtca.itens_acervo;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
    PERFORM sgtca._validar_dados_rascunho_acervo(p_dados);
    IF NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id = p_id) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    v_item := sgtca._travar_item_acervo_054(p_id, false);
    IF v_item.estado NOT IN ('rascunho','retirado') OR v_item.origem <> 'historico' THEN
        RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO';
    END IF;
    IF v_item.referencia_origem IS DISTINCT FROM btrim(p_dados->>'originRef') THEN
        RAISE EXCEPTION 'SGTCA_ACERVO_REFERENCIA_IMUTAVEL';
    END IF;
    UPDATE sgtca.itens_acervo SET
        referencia_origem = btrim(p_dados->>'originRef'),
        titulo = btrim(p_dados->>'title'), tema = btrim(p_dados->>'theme'),
        resumo = nullif(btrim(p_dados->>'abstract'), ''),
        palavras_chave = ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'keywords','[]'::jsonb)) x),
        ano = (p_dados->>'year')::integer, area = nullif(btrim(p_dados->>'area'), ''),
        autores_registro = ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'authors','[]'::jsonb)) x),
        orientador_registro = nullif(btrim(p_dados->>'advisor'), ''), atualizado_em = clock_timestamp()
    WHERE id = p_id RETURNING * INTO v_item;
    PERFORM sgtca._registrar_evento(v_ator, 'acervo.rascunho_editado', 'item_acervo', v_item.id,
        jsonb_build_object('origem', 'historico', 'referencia_registrada', TRUE));
    RETURN sgtca._resumo_rascunho_acervo(v_item);
END $$;
-- Pesquisa da coordenação em qualquer estado (padrão: tudo menos excluídos).
CREATE FUNCTION sgtca.pesquisar_itens_gestao_acervo(p_busca text,p_pagina integer,p_area text,p_ano integer,p_estado text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_busca text:=nullif(btrim(p_busca),''); v_area text:=nullif(btrim(p_area),''); v_estado text:=nullif(btrim(p_estado),''); v_total bigint; v_items jsonb;
BEGIN
 PERFORM sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000 OR (v_busca IS NOT NULL AND char_length(v_busca)>120)
  OR (v_area IS NOT NULL AND char_length(v_area)>120) OR (p_ano IS NOT NULL AND p_ano NOT BETWEEN 1900 AND 2100)
  OR (v_estado IS NOT NULL AND v_estado NOT IN ('rascunho','publicado','retirado','excluido')) THEN RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO'; END IF;
 SELECT count(*) INTO v_total FROM sgtca.itens_acervo a
  WHERE a.origem='historico' AND (CASE WHEN v_estado IS NULL THEN a.estado<>'excluido' ELSE a.estado=v_estado END)
   AND (v_area IS NULL OR a.area=v_area) AND (p_ano IS NULL OR a.ano=p_ano)
   AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig,a.titulo||' '||a.tema||' '||coalesce(a.referencia_origem,''))
    @@ pg_catalog.plainto_tsquery('simple'::regconfig,v_busca));
 SELECT coalesce(jsonb_agg(sgtca._resumo_rascunho_acervo(x) ORDER BY x.criado_em DESC,x.id DESC),'[]'::jsonb) INTO v_items FROM (
  SELECT * FROM sgtca.itens_acervo a
  WHERE a.origem='historico' AND (CASE WHEN v_estado IS NULL THEN a.estado<>'excluido' ELSE a.estado=v_estado END)
   AND (v_area IS NULL OR a.area=v_area) AND (p_ano IS NULL OR a.ano=p_ano)
   AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig,a.titulo||' '||a.tema||' '||coalesce(a.referencia_origem,''))
    @@ pg_catalog.plainto_tsquery('simple'::regconfig,v_busca))
  ORDER BY a.criado_em DESC,a.id DESC LIMIT 20 OFFSET (p_pagina-1)*20) x;
 RETURN jsonb_build_object('items',v_items,'page',p_pagina,'totalPages',ceil(v_total::numeric/20)::integer,'total',v_total);
END $$;

-- Publicar (rascunho) ou republicar (retirado). Exige PDF aprovado pela inspeção vinculado ao item.
-- Para trabalhos históricos não há data de aprovação/conclusão registrada: usa-se a data da decisão de publicação.
CREATE FUNCTION sgtca.publicar_item_acervo(p_id uuid,p_exibir_autores boolean,p_exibir_orientador boolean,p_fundamento text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.itens_acervo; v_agora timestamptz:=clock_timestamp(); v_republicacao boolean;
BEGIN
 IF p_id IS NULL OR p_exibir_autores IS NULL OR p_exibir_orientador IS NULL OR p_fundamento IS NULL
  OR char_length(btrim(p_fundamento)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id=p_id) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 v:=sgtca._travar_item_acervo_054(p_id,false);
 IF v.estado NOT IN ('rascunho','retirado') OR v.origem<>'historico' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 IF v.arquivo_inspecionado_em IS NULL OR NOT EXISTS(SELECT 1 FROM sgtca.arquivos_acervo a WHERE a.id_item=v.id AND a.estado='aprovado'
   AND a.chave=v.chave_arquivo_privado AND a.sha256=v.sha256_arquivo) THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_ARQUIVO'; END IF;
 IF p_exibir_autores AND cardinality(v.autores_registro)=0 OR p_exibir_orientador AND v.orientador_registro IS NULL THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 v_republicacao:=v.estado='retirado';
 UPDATE sgtca.itens_acervo SET estado='publicado',publicado_em=v_agora,publicado_por=v_ator,retirado_em=NULL,retirado_por=NULL,motivo_retirada=NULL,
  aprovado_em=COALESCE(aprovado_em,v_agora),concluido_em=COALESCE(concluido_em,v_agora),publicavel_decisao_em=v_agora,decisao_fundamento=btrim(p_fundamento),
  autoria_liberada=(p_exibir_autores OR p_exibir_orientador),
  autores_publicos=CASE WHEN p_exibir_autores THEN autores_registro ELSE ARRAY[]::text[] END,
  orientador_publico=CASE WHEN p_exibir_orientador THEN orientador_registro END,atualizado_em=v_agora
  WHERE id=v.id RETURNING * INTO v;
 PERFORM sgtca._registrar_evento(v_ator,CASE WHEN v_republicacao THEN 'acervo.item_republicado' ELSE 'acervo.item_publicado' END,'item_acervo',v.id,
  jsonb_build_object('exibe_autores',p_exibir_autores,'exibe_orientador',p_exibir_orientador,'fundamento',btrim(p_fundamento)));
 RETURN sgtca._resumo_rascunho_acervo(v);
END $$;

-- Retirar: some do acervo para todos; registro e PDF ficam; pode ser republicado.
CREATE FUNCTION sgtca.retirar_item_acervo(p_id uuid,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.itens_acervo;
BEGIN
 IF p_id IS NULL OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id=p_id) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 v:=sgtca._travar_item_acervo_054(p_id,false);
 IF v.estado<>'publicado' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 UPDATE sgtca.itens_acervo SET estado='retirado',retirado_em=clock_timestamp(),retirado_por=v_ator,motivo_retirada=btrim(p_motivo),atualizado_em=clock_timestamp()
  WHERE id=v.id RETURNING * INTO v;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.item_retirado','item_acervo',v.id,jsonb_build_object('motivo',btrim(p_motivo)));
 RETURN sgtca._resumo_rascunho_acervo(v);
END $$;

-- Excluir de vez: exige digitar EXCLUIR. Envios em andamento são descartados; todos os PDFs do item ficam
-- elegíveis para a limpeza do armazenamento. Não tem volta.
CREATE FUNCTION sgtca.excluir_item_acervo(p_id uuid,p_motivo text,p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.itens_acervo; v_agora timestamptz:=clock_timestamp(); v_pendentes integer;
BEGIN
 IF p_id IS NULL OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 IF p_confirmacao IS DISTINCT FROM 'EXCLUIR' THEN RAISE EXCEPTION 'SGTCA_ACERVO_CONFIRMACAO_EXCLUSAO'; END IF;
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id=p_id) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 v:=sgtca._travar_item_acervo_054(p_id,false);
 IF v.estado='excluido' OR v.origem<>'historico' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 -- Inspeção em execução: o worker descarta ao concluir (item excluído). Pendentes/recebendo: descartados agora.
 UPDATE sgtca.tarefas_inspecao_acervo t SET estado='cancelada',atualizada_em=v_agora
  FROM sgtca.arquivos_acervo a WHERE a.id=t.id_arquivo AND a.id_item=v.id AND t.estado='pendente';
 UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='item_excluido',atualizado_em=v_agora
  WHERE id_item=v.id AND estado IN ('recebendo') OR id_item=v.id AND estado='quarentena'
   AND NOT EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_acervo t WHERE t.id_arquivo=arquivos_acervo.id AND t.estado='em_execucao');
 GET DIAGNOSTICS v_pendentes=ROW_COUNT;
 UPDATE sgtca.itens_acervo SET estado='excluido',excluido_em=v_agora,excluido_por=v_ator,motivo_exclusao=btrim(p_motivo),atualizado_em=v_agora
  WHERE id=v.id RETURNING * INTO v;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.item_excluido','item_acervo',v.id,
  jsonb_build_object('motivo',btrim(p_motivo),'envios_descartados',v_pendentes,'estado_anterior',CASE WHEN v.publicado_em IS NULL THEN 'rascunho' ELSE 'publicado_ou_retirado' END));
 RETURN sgtca._resumo_rascunho_acervo(v);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._item_acervo_excluido_060()','sgtca._resumo_rascunho_acervo(sgtca.itens_acervo)',
  'sgtca._arquivo_item_acervo_guarda()','sgtca._travar_item_acervo_054(uuid,boolean)','sgtca.concluir_recebimento_arquivo_acervo(uuid,uuid,uuid)',
  'sgtca.reivindicar_inspecao_acervo()','sgtca.atualizar_rascunho_acervo(uuid,jsonb)',
  'sgtca.pesquisar_itens_gestao_acervo(text,integer,text,integer,text)','sgtca.publicar_item_acervo(uuid,boolean,boolean,text)',
  'sgtca.retirar_item_acervo(uuid,text)','sgtca.excluir_item_acervo(uuid,text,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
DO $$ DECLARE f text; BEGIN
 SELECT p.oid::regprocedure::text INTO f FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace AND p.proname='concluir_inspecao_acervo';
 EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_upload_maintenance',f);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_document_worker',f);
END $$;
REVOKE ALL ON FUNCTION sgtca.reivindicar_inspecao_acervo() FROM sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_inspecao_acervo() TO sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.concluir_recebimento_arquivo_acervo(uuid,uuid,uuid),sgtca.atualizar_rascunho_acervo(uuid,jsonb),
 sgtca.pesquisar_itens_gestao_acervo(text,integer,text,integer,text),sgtca.publicar_item_acervo(uuid,boolean,boolean,text),
 sgtca.retirar_item_acervo(uuid,text),sgtca.excluir_item_acervo(uuid,text,text) TO sgtca_api;
COMMIT;
