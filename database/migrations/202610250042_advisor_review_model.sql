-- J02A: modelo mínimo de leitura; não amplia as mutações legadas de parecer.
BEGIN;
GRANT SELECT ON public.revisoes_versao TO sgtca_owner;
CREATE POLICY sgtca_owner_revisao_contextual_select ON public.revisoes_versao
 FOR SELECT TO sgtca_owner USING (EXISTS (
  SELECT 1 FROM public.versoes_projeto v WHERE v.id=id_versao
   AND sgtca._possui_permissao_projeto_contextual(sgtca._ator_configurado(),'projeto.orientado.acessar',v.id_projeto) IS TRUE
 ));
CREATE FUNCTION sgtca.modelo_revisao_orientador(p_projeto uuid,p_versao uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_p record;v_v record;v_r record;v_revisoes jsonb;v_atual jsonb:=NULL;
 v_disponivel boolean:=false;v_editar boolean:=false;v_publicada boolean:=false;v_motivo text;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_projeto IS NULL OR p_versao IS NULL THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
 SELECT p.id,p.id_professor,p.tema_proposto,p.status INTO v_p FROM public.projetos_tca p WHERE p.id=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 PERFORM sgtca._bloquear_contexto_projeto_040(p_projeto);
 v_ator:=sgtca.exigir_ator();
 IF v_p.id_professor IS DISTINCT FROM v_ator OR sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 SELECT v.id,v.id_projeto,v.numero_versao,v.nome_original,v.tipo_original,v.tamanho_original,v.estado,v.inspecao_estado,v.congelada_banca,v.criado_em,v.chave_original
 INTO v_v FROM public.versoes_projeto v WHERE v.id=p_versao AND v.id_projeto=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 -- Mesma serialização do histórico utilizada pela publicação 007.
 PERFORM pg_advisory_xact_lock(hashtextextended('parecer:'||p_versao::text,0));
 SELECT r.id,r.id_professor,r.concluida INTO v_r FROM public.revisoes_versao r WHERE r.id_versao=p_versao ORDER BY r.numero_revisao DESC LIMIT 1;
 v_publicada:=FOUND AND v_r.concluida IS TRUE;
 SELECT COALESCE(jsonb_agg(q.dto ORDER BY q.numero_revisao),'[]'::jsonb) INTO v_revisoes FROM (
  SELECT r.numero_revisao,jsonb_build_object('id',r.id,'id_versao',r.id_versao,'id_professor',r.id_professor,
   'parecer',r.parecer,'concluida',r.concluida,'numero_revisao',r.numero_revisao,'versao_controle',r.versao_controle,
   'publicada_em',r.publicada_em,'corrigida_em',r.corrigida_em,'criado_em',r.criado_em,'atualizado_em',r.atualizado_em,
   'justificativa_correcao',r.justificativa_correcao,'id_revisao_anterior',r.id_revisao_anterior) dto
  FROM public.revisoes_versao r WHERE r.id_versao=p_versao AND(r.concluida IS TRUE OR r.id_professor=v_ator)
 ) q;
 IF jsonb_array_length(v_revisoes)>0 THEN v_atual:=v_revisoes->(jsonb_array_length(v_revisoes)-1);END IF;
 v_disponivel:=(v_v.estado IS NOT DISTINCT FROM 'pronto' AND v_v.inspecao_estado IS NOT DISTINCT FROM 'aprovado'
  AND v_v.tipo_original IN('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  AND v_v.tamanho_original BETWEEN 1 AND 15728640 AND char_length(v_v.nome_original) BETWEEN 1 AND 180
  AND v_v.chave_original=p_projeto::text||'/'||p_versao::text||'/original.'||CASE WHEN v_v.tipo_original='application/pdf' THEN 'pdf' ELSE 'docx' END) IS TRUE;
 v_editar:=v_disponivel AND v_v.congelada_banca IS FALSE AND v_p.status::text IN('inscrito','em_producao','ajustes_requeridos')
  AND(v_r.id IS NULL OR v_r.concluida IS TRUE OR v_r.id_professor=v_ator);
 v_editar:=v_editar IS TRUE;
 IF NOT v_disponivel THEN v_motivo:='DOCUMENTO_NAO_DISPONIVEL';
 ELSIF NOT v_editar THEN v_motivo:='REVISAO_BLOQUEADA';END IF;
 -- Rechecagem após toda espera, incluindo lock de parecer e contexto.
 v_ator:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 RETURN jsonb_build_object('projeto',jsonb_build_object('id',v_p.id,'tema',v_p.tema_proposto),'versao',to_jsonb(v_v)-'chave_original',
  'revisoes',v_revisoes,'revisao_atual',v_atual,'motivo_indisponibilidade',v_motivo,
  'acoes',jsonb_build_object('visualizar_pdf',v_disponivel AND v_v.tipo_original IS NOT DISTINCT FROM 'application/pdf','baixar',v_disponivel,
   'salvar_rascunho',v_editar AND NOT v_publicada,'publicar',v_editar AND NOT v_publicada,'corrigir_publicado',v_editar AND v_publicada));
END $$;
ALTER FUNCTION sgtca.modelo_revisao_orientador(uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.modelo_revisao_orientador(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.modelo_revisao_orientador(uuid,uuid) TO sgtca_api;
COMMIT;
