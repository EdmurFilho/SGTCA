-- J02: additive, versioned official PDF delivery. No DOCX activation or fabricated hash.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('sgtca.autorizar_entrega_documento(uuid,uuid,text)') IS NULL
 OR to_regprocedure('sgtca.autorizar_entrega_banca(uuid,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._evidencia_tentativa_045(sgtca.tentativas_documento)') IS NULL
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;
GRANT SELECT(sha256_original,id_tentativa_origem) ON public.versoes_projeto TO sgtca_owner;

-- Internal formatter called only after the established policy has locked and authorized the version.
CREATE FUNCTION sgtca._dados_entrega_pdf_047(p_projeto uuid,p_versao uuid)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v record; t sgtca.tentativas_documento%ROWTYPE;
BEGIN
 SELECT x.id,x.id_projeto,x.nome_original,x.tipo_original,x.tamanho_original,
 x.chave_original,x.sha256_original,x.id_tentativa_origem,x.estado,x.inspecao_estado
 INTO v FROM public.versoes_projeto x WHERE x.id=p_versao AND x.id_projeto=p_projeto FOR SHARE;
 IF NOT FOUND OR v.estado IS DISTINCT FROM 'pronto' OR v.inspecao_estado IS DISTINCT FROM 'aprovado'
 OR v.tipo_original IS DISTINCT FROM 'application/pdf' OR v.sha256_original IS NULL
 OR v.sha256_original !~ '^[0-9a-f]{64}$' OR v.tamanho_original IS NULL
 OR v.tamanho_original NOT BETWEEN 1 AND 15728640 OR v.nome_original IS NULL
 OR char_length(v.nome_original) NOT BETWEEN 1 AND 180
 OR v.nome_original ~ '[[:cntrl:]/\\]'
 OR v.chave_original IS DISTINCT FROM p_projeto::text||'/'||p_versao::text||'/original.pdf'
 THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 IF v.id_tentativa_origem IS NOT NULL THEN
  SELECT * INTO t FROM sgtca.tentativas_documento WHERE id=v.id_tentativa_origem;
  IF NOT FOUND OR t.estado IS DISTINCT FROM 'confirmada' OR t.id_versao_confirmada IS DISTINCT FROM v.id
  OR (t.id,t.id_projeto,t.nome_original,t.tipo_original,t.tamanho_original,t.chave_original,t.sha256_original)
    IS DISTINCT FROM (v.id,v.id_projeto,v.nome_original,v.tipo_original,v.tamanho_original,v.chave_original,v.sha256_original)
  OR sgtca._evidencia_tentativa_045(t) IS NOT TRUE THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 END IF;
 RETURN QUERY SELECT 2,v.id_projeto,v.id,v.id_tentativa_origem,NULL::uuid,'original'::text,
 v.nome_original,v.tipo_original,v.tamanho_original,v.chave_original,v.sha256_original,NULL::integer;
END $$;

CREATE FUNCTION sgtca.autorizar_entrega_documento_v2(p_id_projeto uuid,p_id_versao uuid,p_uso text)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- Preserve the contextual policy, identity, lock order and mandatory audit from 040.
 PERFORM * FROM sgtca.autorizar_entrega_documento(p_id_projeto,p_id_versao,p_uso);
 RETURN QUERY SELECT * FROM sgtca._dados_entrega_pdf_047(p_id_projeto,p_id_versao);
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'documento.entrega_v2_autorizada','versao_projeto',p_id_versao,
  jsonb_build_object('id_projeto',p_id_projeto,'uso',p_uso,'artefato','original','schema',2));
END $$;

CREATE FUNCTION sgtca.autorizar_entrega_banca_v2(p_id_banca uuid,p_id_versao uuid,p_uso text)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projeto uuid;
BEGIN
 -- Preserve the effective assigned-member/frozen-version reading gate; do not add evaluation-window rules to reading.
 SELECT gate.id_projeto INTO projeto FROM sgtca.autorizar_entrega_banca(p_id_banca,p_id_versao,p_uso) gate;
 RETURN QUERY SELECT * FROM sgtca._dados_entrega_pdf_047(projeto,p_id_versao);
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'banca.documento.entrega_v2_autorizada','versao_projeto',p_id_versao,
  jsonb_build_object('id_banca',p_id_banca,'uso',p_uso,'artefato','original','schema',2));
END $$;

ALTER FUNCTION sgtca._dados_entrega_pdf_047(uuid,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.autorizar_entrega_documento_v2(uuid,uuid,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.autorizar_entrega_banca_v2(uuid,uuid,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._dados_entrega_pdf_047(uuid,uuid),
 sgtca.autorizar_entrega_documento_v2(uuid,uuid,text),sgtca.autorizar_entrega_banca_v2(uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.autorizar_entrega_documento_v2(uuid,uuid,text),
 sgtca.autorizar_entrega_banca_v2(uuid,uuid,text) TO sgtca_api;
COMMIT;
