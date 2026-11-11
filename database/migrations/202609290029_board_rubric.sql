-- Fundação da rubrica por banca. Não calcula notas nem resultado acadêmico.
BEGIN;

ALTER TABLE sgtca.bancas_projeto
 ADD COLUMN rubrica_versao integer NOT NULL DEFAULT 0 CHECK (rubrica_versao>=0),
 ADD COLUMN rubrica_publicada boolean NOT NULL DEFAULT false,
 ADD COLUMN rubrica_peso_total numeric(18,4) NOT NULL DEFAULT 0 CHECK (rubrica_peso_total>=0),
 ADD COLUMN rubrica_publicada_em timestamptz,
 ADD COLUMN rubrica_publicada_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 ADD CONSTRAINT chk_banca_rubrica_publicada CHECK
   (rubrica_publicada = (rubrica_publicada_em IS NOT NULL AND rubrica_publicada_por IS NOT NULL)
    AND (NOT rubrica_publicada OR (rubrica_versao>0 AND rubrica_peso_total>0)));

CREATE TABLE sgtca.criterios_rubrica_banca (
 id_banca uuid NOT NULL REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 ordem integer NOT NULL CHECK (ordem BETWEEN 1 AND 20),
 nome text NOT NULL CHECK (char_length(btrim(nome)) BETWEEN 1 AND 160),
 descricao text CHECK (descricao IS NULL OR char_length(descricao)<=1000),
 peso numeric(12,4) NOT NULL CHECK (peso>0 AND peso<=1000000),
 PRIMARY KEY (id_banca,ordem)
);
ALTER TABLE sgtca.criterios_rubrica_banca OWNER TO sgtca_owner;
ALTER TABLE sgtca.criterios_rubrica_banca ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.criterios_rubrica_banca FORCE ROW LEVEL SECURITY;
CREATE POLICY criterios_rubrica_owner ON sgtca.criterios_rubrica_banca
 FOR ALL TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.criterios_rubrica_banca FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;

-- Proteção independente da RPC legada de liberação. A ativação fica atômica
-- com a atualização da banca; leitura continua possível sem rubrica.
CREATE FUNCTION sgtca._exigir_rubrica_ao_liberar_avaliacao()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.avaliacao_liberada IS TRUE AND NEW.rubrica_publicada IS DISTINCT FROM TRUE THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_NAO_PUBLICADA';
 END IF;
 IF OLD.rubrica_publicada IS TRUE AND
   (NEW.rubrica_publicada IS DISTINCT FROM TRUE OR NEW.rubrica_versao IS DISTINCT FROM OLD.rubrica_versao
    OR NEW.rubrica_peso_total IS DISTINCT FROM OLD.rubrica_peso_total
    OR NEW.rubrica_publicada_em IS DISTINCT FROM OLD.rubrica_publicada_em
    OR NEW.rubrica_publicada_por IS DISTINCT FROM OLD.rubrica_publicada_por) THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_IMUTAVEL';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._exigir_rubrica_ao_liberar_avaliacao() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._exigir_rubrica_ao_liberar_avaliacao() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER banca_rubrica_release_guard BEFORE UPDATE ON sgtca.bancas_projeto
 FOR EACH ROW EXECUTE FUNCTION sgtca._exigir_rubrica_ao_liberar_avaliacao();

CREATE FUNCTION sgtca._bloquear_criterio_publicado()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_banca uuid;
BEGIN
 v_banca:=CASE WHEN TG_OP='DELETE' THEN OLD.id_banca ELSE NEW.id_banca END;
 IF TG_OP='UPDATE' AND NEW.id_banca IS DISTINCT FROM OLD.id_banca THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_IMUTAVEL'; END IF;
 PERFORM 1 FROM sgtca.bancas_projeto b WHERE b.id=v_banca
   AND b.rubrica_publicada IS TRUE FOR SHARE;
 IF FOUND THEN RAISE EXCEPTION 'BANCA_RUBRICA_IMUTAVEL'; END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
ALTER FUNCTION sgtca._bloquear_criterio_publicado() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._bloquear_criterio_publicado() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER criterio_rubrica_publicada_guard BEFORE INSERT OR UPDATE OR DELETE
 ON sgtca.criterios_rubrica_banca FOR EACH ROW EXECUTE FUNCTION sgtca._bloquear_criterio_publicado();

CREATE FUNCTION sgtca.configurar_rubrica_banca(
 p_id_banca uuid,p_versao_esperada integer,p_criterios jsonb,p_motivo text
) RETURNS TABLE(id_banca uuid,versao integer,estado text,quantidade_criterios integer,peso_total numeric)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_banca sgtca.bancas_projeto%ROWTYPE;
 v_item jsonb; v_ordem integer; v_nome text; v_descricao text; v_peso numeric;
 v_total numeric(18,4):=0; v_contagem integer; v_nomes text[]:=ARRAY[]::text[];
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL OR p_versao_esperada IS NULL OR p_versao_esperada<0
   OR p_criterios IS NULL OR jsonb_typeof(p_criterios) IS DISTINCT FROM 'array'
   OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_ENTRADA_INVALIDA';
 END IF;
 v_contagem:=jsonb_array_length(p_criterios);
 IF v_contagem NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'BANCA_RUBRICA_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca p WHERE p.id=v_projeto AND
   p.status IN ('em_producao','enviado_banca') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR UPDATE;
 IF NOT FOUND OR v_banca.estado NOT IN ('preparada','enviada') OR
   v_banca.rubrica_publicada IS TRUE OR v_banca.avaliacao_liberada IS TRUE THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_IMUTAVEL'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 IF v_banca.rubrica_versao IS DISTINCT FROM p_versao_esperada THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_VERSAO_DIVERGENTE'; END IF;
 FOR v_item IN SELECT value FROM jsonb_array_elements(p_criterios) LOOP
  IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR
    EXISTS(SELECT 1 FROM jsonb_object_keys(v_item) AS k(chave)
      WHERE k.chave NOT IN ('nome','descricao','peso','ordem')) OR
    jsonb_typeof(v_item->'nome') IS DISTINCT FROM 'string' OR
    jsonb_typeof(v_item->'ordem') IS DISTINCT FROM 'number' OR
    jsonb_typeof(v_item->'peso') IS DISTINCT FROM 'number' OR
    (v_item ? 'descricao' AND jsonb_typeof(v_item->'descricao') NOT IN ('string','null')) THEN
   RAISE EXCEPTION 'BANCA_RUBRICA_CRITERIO_INVALIDO'; END IF;
  IF (v_item->>'ordem') !~ '^[0-9]+$' OR char_length(v_item->>'ordem')>2 OR
     (v_item->>'ordem')::integer NOT BETWEEN 1 AND v_contagem OR
     (v_item->>'peso') !~ '^[0-9]+(\.[0-9]{1,4})?$' OR
     char_length(v_item->>'peso')>16 THEN
   RAISE EXCEPTION 'BANCA_RUBRICA_CRITERIO_INVALIDO'; END IF;
  v_ordem:=(v_item->>'ordem')::integer;
  v_nome:=btrim(v_item->>'nome');
  v_descricao:=NULLIF(btrim(v_item->>'descricao'),'');
  v_peso:=(v_item->>'peso')::numeric;
  IF char_length(v_nome) NOT BETWEEN 1 AND 160 OR
     char_length(coalesce(v_descricao,''))>1000 OR
     v_peso<=0 OR v_peso>1000000 OR
     lower(v_nome)=ANY(v_nomes) THEN
   RAISE EXCEPTION 'BANCA_RUBRICA_CRITERIO_INVALIDO'; END IF;
  v_nomes:=array_append(v_nomes,lower(v_nome));
  v_total:=v_total+v_peso;
 END LOOP;
 IF v_total<=0 THEN RAISE EXCEPTION 'BANCA_RUBRICA_CRITERIO_INVALIDO'; END IF;
 DELETE FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=p_id_banca;
 INSERT INTO sgtca.criterios_rubrica_banca(id_banca,ordem,nome,descricao,peso)
 SELECT p_id_banca,(value->>'ordem')::integer,btrim(value->>'nome'),
        NULLIF(btrim(value->>'descricao'),''),(value->>'peso')::numeric
 FROM jsonb_array_elements(p_criterios);
 -- A chave primária exige ordem única; contagem e intervalo 1..N completam sequência.
 UPDATE sgtca.bancas_projeto b SET rubrica_versao=b.rubrica_versao+1,
   rubrica_peso_total=v_total WHERE b.id=p_id_banca RETURNING b.rubrica_versao INTO versao;
 PERFORM sgtca._registrar_evento(v_ator,'banca.rubrica_configurada','banca',p_id_banca,
  jsonb_build_object('versao_anterior',p_versao_esperada,'versao_nova',versao,
   'quantidade_criterios',v_contagem,'peso_total',v_total,'motivo',btrim(p_motivo)));
 id_banca:=p_id_banca; estado:='rascunho'; quantidade_criterios:=v_contagem; peso_total:=v_total;
 RETURN NEXT;
END $$;

CREATE FUNCTION sgtca.publicar_rubrica_banca(
 p_id_banca uuid,p_versao_esperada integer,p_motivo text
) RETURNS TABLE(id_banca uuid,versao integer,estado text,quantidade_criterios integer,peso_total numeric)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_banca sgtca.bancas_projeto%ROWTYPE;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL OR p_versao_esperada IS NULL OR p_versao_esperada<1 OR
    p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca p WHERE p.id=v_projeto AND p.status='enviado_banca' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR UPDATE;
 IF NOT FOUND OR v_banca.estado IS DISTINCT FROM 'enviada' OR
    v_banca.avaliacao_liberada IS TRUE THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 IF v_banca.rubrica_publicada IS TRUE THEN
  IF v_banca.rubrica_versao IS DISTINCT FROM p_versao_esperada THEN
   RAISE EXCEPTION 'BANCA_RUBRICA_VERSAO_DIVERGENTE'; END IF;
  id_banca:=p_id_banca; versao:=v_banca.rubrica_versao; estado:='publicada';
  SELECT count(*)::integer INTO quantidade_criterios FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=p_id_banca;
  peso_total:=v_banca.rubrica_peso_total; RETURN NEXT; RETURN;
 END IF;
 IF v_banca.rubrica_versao IS DISTINCT FROM p_versao_esperada THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_VERSAO_DIVERGENTE'; END IF;
 SELECT count(*)::integer INTO quantidade_criterios FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=p_id_banca;
 IF quantidade_criterios NOT BETWEEN 1 AND 20 OR v_banca.rubrica_peso_total<=0 THEN
  RAISE EXCEPTION 'BANCA_RUBRICA_INCOMPLETA'; END IF;
 UPDATE sgtca.bancas_projeto b SET rubrica_publicada=true,
  rubrica_publicada_em=clock_timestamp(),rubrica_publicada_por=v_ator
  WHERE b.id=p_id_banca;
 PERFORM sgtca._registrar_evento(v_ator,'banca.rubrica_publicada','banca',p_id_banca,
  jsonb_build_object('versao',p_versao_esperada,'quantidade_criterios',quantidade_criterios,
   'peso_total',v_banca.rubrica_peso_total,'motivo',btrim(p_motivo)));
 id_banca:=p_id_banca; versao:=p_versao_esperada; estado:='publicada';
 peso_total:=v_banca.rubrica_peso_total; RETURN NEXT;
END $$;

CREATE FUNCTION sgtca.consultar_rubrica_gestao_banca(p_id_banca uuid)
RETURNS TABLE(id_banca uuid,versao integer,estado text,quantidade_criterios integer,
 peso_total numeric,criterios jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_banca sgtca.bancas_projeto%ROWTYPE;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'BANCA_RUBRICA_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT count(*)::integer,coalesce(jsonb_agg(jsonb_build_object('ordem',c.ordem,
   'nome',c.nome,'descricao',c.descricao,'peso',c.peso) ORDER BY c.ordem),'[]'::jsonb)
 INTO quantidade_criterios,criterios FROM sgtca.criterios_rubrica_banca c
 WHERE c.id_banca=p_id_banca;
 id_banca:=p_id_banca;versao:=v_banca.rubrica_versao;
 estado:=CASE WHEN v_banca.rubrica_publicada THEN 'publicada'
   WHEN v_banca.rubrica_versao=0 THEN 'ausente' ELSE 'rascunho' END;
 peso_total:=v_banca.rubrica_peso_total; RETURN NEXT;
END $$;

ALTER FUNCTION sgtca.configurar_rubrica_banca(uuid,integer,jsonb,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.publicar_rubrica_banca(uuid,integer,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_rubrica_gestao_banca(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.configurar_rubrica_banca(uuid,integer,jsonb,text),
 sgtca.publicar_rubrica_banca(uuid,integer,text),
 sgtca.consultar_rubrica_gestao_banca(uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.configurar_rubrica_banca(uuid,integer,jsonb,text),
 sgtca.publicar_rubrica_banca(uuid,integer,text),
 sgtca.consultar_rubrica_gestao_banca(uuid) TO sgtca_api;
COMMIT;
