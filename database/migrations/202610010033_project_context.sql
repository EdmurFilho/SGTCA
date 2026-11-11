-- F03: seleção explícita de projetos existentes; não altera unicidade ou ciclos.
BEGIN;
GRANT UPDATE(tema_proposto,atualizado_em) ON public.projetos_tca TO sgtca_owner;
-- Políticas anteriores autorizam o owner nas mutações de banca. O novo grant
-- de tema recebe proteção própria, inclusive contra UPDATE direto do owner.
CREATE FUNCTION sgtca._validar_tema_contextual() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 IF current_user='sgtca_owner' THEN
  v_ator:=sgtca.exigir_ator();
  IF OLD.id_aluno IS DISTINCT FROM v_ator OR NEW.id_aluno IS DISTINCT FROM OLD.id_aluno
   OR OLD.status IS NULL OR OLD.status::text NOT IN ('inscrito','em_producao')
   OR NEW.status IS DISTINCT FROM OLD.status
   OR sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['projeto'],ARRAY[OLD.id]) IS NOT TRUE THEN
   RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._validar_tema_contextual() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._validar_tema_contextual() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER projeto_tema_contextual BEFORE UPDATE OF tema_proposto ON public.projetos_tca
 FOR EACH ROW EXECUTE FUNCTION sgtca._validar_tema_contextual();

CREATE FUNCTION sgtca.listar_projetos_proprios(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_projeto uuid,tema text,estado text,orientador_nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_reg record;v_count integer:=0;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'PROJETO_LIMITE_INVALIDO';END IF;
 FOR v_reg IN SELECT p.id,p.tema_proposto,p.status,p.id_professor FROM public.projetos_tca p
  WHERE p.id_aluno=v_ator AND (p_cursor IS NULL OR p.id>p_cursor) ORDER BY p.id FOR SHARE
 LOOP
  IF v_reg.status IS NULL OR v_reg.status::text NOT IN ('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos')
   OR sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['projeto'],ARRAY[v_reg.id]) IS NOT TRUE THEN CONTINUE;END IF;
  id_projeto:=v_reg.id;tema:=v_reg.tema_proposto;estado:=v_reg.status::text;
  orientador_nome:=NULL;
  SELECT u.nome INTO orientador_nome FROM public.usuarios u WHERE u.id=v_reg.id_professor AND u.ativo IS TRUE
   AND u.funcao::text IN ('admin','aluno','professor','avaliador') FOR SHARE;
  RETURN NEXT;v_count:=v_count+1;EXIT WHEN v_count>=p_limite;
 END LOOP;
END $$;

CREATE FUNCTION sgtca.resolver_projeto_proprio(p_id_projeto uuid DEFAULT NULL)
RETURNS TABLE(id uuid,id_aluno uuid,id_professor uuid,status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_reg record;v_count integer:=0;v_exists boolean:=false;
BEGIN
 v_ator:=sgtca.exigir_ator();
 FOR v_reg IN SELECT p.id,p.id_aluno,p.id_professor,p.status FROM public.projetos_tca p
  WHERE p.id_aluno=v_ator AND (p_id_projeto IS NULL OR p.id=p_id_projeto) ORDER BY p.id FOR SHARE
 LOOP
  v_exists:=true;
  IF v_reg.status IS NULL OR v_reg.status::text NOT IN ('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos')
   OR sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['projeto'],ARRAY[v_reg.id]) IS NOT TRUE THEN CONTINUE;END IF;
  v_count:=v_count+1;
  IF v_count>1 THEN RAISE EXCEPTION 'PROJETO_CONTEXTO_AMBIGUO';END IF;
  id:=v_reg.id;id_aluno:=v_reg.id_aluno;id_professor:=v_reg.id_professor;status:=v_reg.status::text;
 END LOOP;
 IF v_count=0 THEN
  IF p_id_projeto IS NOT NULL OR v_exists THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';
  ELSE RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';END IF;
 END IF;
 RETURN NEXT;
END $$;

CREATE FUNCTION sgtca.alterar_tema_projeto_contextual(p_id_projeto uuid,p_tema text)
RETURNS TABLE(id uuid,tema_proposto text,status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_reg record;v_tema text;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 IF p_tema IS NULL OR p_tema ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN RAISE EXCEPTION 'TEMA_INVALIDO';END IF;
 v_tema:=btrim(regexp_replace(p_tema,'[[:space:]]+',' ','g'));
 IF char_length(v_tema) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'TEMA_INVALIDO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT p.id,p.id_aluno,p.status INTO v_reg FROM public.projetos_tca p WHERE p.id=p_id_projeto FOR UPDATE;
 IF NOT FOUND OR v_reg.id_aluno IS DISTINCT FROM v_ator
  OR sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE THEN
  RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 IF v_reg.status IS NULL OR v_reg.status::text NOT IN ('inscrito','em_producao') THEN RAISE EXCEPTION 'PROJETO_ESTADO_INVALIDO';END IF;
 UPDATE public.projetos_tca p SET tema_proposto=v_tema,atualizado_em=clock_timestamp() WHERE p.id=p_id_projeto;
 PERFORM sgtca._registrar_evento(v_ator,'projeto.tema_alterado','projeto',p_id_projeto,'{}'::jsonb);
 id:=p_id_projeto;tema_proposto:=v_tema;status:=v_reg.status::text;RETURN NEXT;
END $$;
ALTER FUNCTION sgtca.listar_projetos_proprios(integer,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.resolver_projeto_proprio(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.alterar_tema_projeto_contextual(uuid,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_projetos_proprios(integer,uuid),sgtca.resolver_projeto_proprio(uuid),
 sgtca.alterar_tema_projeto_contextual(uuid,text) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.listar_projetos_proprios(integer,uuid),sgtca.resolver_projeto_proprio(uuid),
 sgtca.alterar_tema_projeto_contextual(uuid,text) TO sgtca_api;
COMMIT;
