-- J02: escrita contextual; histórico, idempotência e auditoria permanecem na 007.
BEGIN;
GRANT EXECUTE ON FUNCTION public.salvar_parecer_orientacao(uuid,uuid,uuid,uuid,text,boolean,bigint,text) TO sgtca_owner;
CREATE FUNCTION sgtca.salvar_parecer_orientador_contextual(
 p_projeto uuid,p_versao uuid,p_id_revisao uuid,p_id_requisicao uuid,
 p_parecer text,p_concluida boolean,p_versao_esperada bigint,p_justificativa text
) RETURNS public.revisoes_versao LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_p record;v_v record;v_r public.revisoes_versao%ROWTYPE;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_projeto IS NULL OR p_versao IS NULL THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
 SELECT p.id,p.id_professor,p.status INTO v_p FROM public.projetos_tca p WHERE p.id=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 PERFORM sgtca._bloquear_contexto_projeto_040(p_projeto);
 v_ator:=sgtca.exigir_ator();
 IF v_p.id_professor IS DISTINCT FROM v_ator OR (v_p.status::text IN('inscrito','em_producao','ajustes_requeridos')) IS NOT TRUE
  OR sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 SELECT v.estado,v.inspecao_estado,v.congelada_banca INTO v_v FROM public.versoes_projeto v
 WHERE v.id=p_versao AND v.id_projeto=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 IF v_v.estado IS DISTINCT FROM 'pronto' OR v_v.inspecao_estado IS DISTINCT FROM 'aprovado' THEN
  RAISE EXCEPTION 'VERSAO_NAO_INSPECIONADA';END IF;
 IF v_v.congelada_banca IS DISTINCT FROM false THEN RAISE EXCEPTION 'REVISAO_BLOQUEADA';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('parecer:'||p_versao::text,0));
 SELECT * INTO v_r FROM public.revisoes_versao WHERE id_versao=p_versao ORDER BY numero_revisao DESC LIMIT 1;
 IF FOUND AND v_r.concluida IS FALSE AND v_r.id_professor IS DISTINCT FROM v_ator THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 -- Vigência é reavaliada depois de todas as esperas, inclusive em replay.
 v_ator:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 SELECT * INTO v_r FROM public.salvar_parecer_orientacao(p_id_revisao,p_id_requisicao,p_versao,v_ator,
  p_parecer,p_concluida,p_versao_esperada,p_justificativa);
 -- A 007 também pode esperar por locks internos; recusa reverte histórico e evento.
 v_ator:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 RETURN v_r;
END $$;
ALTER FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) TO sgtca_api;
REVOKE ALL ON FUNCTION public.salvar_parecer_orientacao(uuid,uuid,uuid,uuid,text,boolean,bigint,text),
 public.salvar_revisao_versao(uuid,uuid,uuid,text,boolean)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
COMMIT;
