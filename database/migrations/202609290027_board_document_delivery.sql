-- P4: entrega privada apenas da versão congelada, após liberação explícita.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.autorizar_acesso_banca(uuid,text)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE: liberação da banca não aplicada';
 END IF;
END $$;

CREATE FUNCTION sgtca.autorizar_entrega_banca(
 p_id_banca UUID,p_id_versao UUID,p_uso TEXT
) RETURNS TABLE (
 id_versao UUID,id_projeto UUID,nome_original TEXT,tipo_original TEXT,
 tamanho_original BIGINT,chave_original TEXT
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto UUID; v_congelada UUID; v_versao public.versoes_projeto%ROWTYPE;
 v_extensao TEXT; v_ator UUID;
BEGIN
 IF p_id_banca IS NULL OR p_id_versao IS NULL OR p_uso IS NULL
    OR p_uso NOT IN ('download','previa') THEN
  RAISE EXCEPTION 'BANCA_ENTREGA_ENTRADA_INVALIDA'; END IF;
 -- A chamada conserva os locks de projeto, banca, membro e versão até o COMMIT.
 SELECT gate.id_projeto,gate.id_versao INTO v_projeto,v_congelada
 FROM sgtca.autorizar_acesso_banca(p_id_banca,'leitura') gate;
 IF NOT FOUND OR v_congelada IS DISTINCT FROM p_id_versao THEN
  RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 SELECT * INTO v_versao FROM public.versoes_projeto v
  WHERE v.id=p_id_versao AND v.id_projeto=v_projeto FOR SHARE;
 IF NOT FOUND OR v_versao.congelada_banca IS DISTINCT FROM TRUE
    OR v_versao.estado IS DISTINCT FROM 'pronto'
    OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado' THEN
  RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 v_extensao:=CASE v_versao.tipo_original
  WHEN 'application/pdf' THEN 'pdf'
  WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN 'docx'
  ELSE NULL END;
 IF v_extensao IS NULL OR (p_uso='previa' AND v_extensao<>'pdf')
    OR v_versao.chave_original IS DISTINCT FROM
       (v_projeto::text||'/'||p_id_versao::text||'/original.'||v_extensao)
    OR v_versao.tamanho_original NOT BETWEEN 1 AND 15728640
    OR v_versao.nome_original IS NULL OR char_length(v_versao.nome_original) NOT BETWEEN 1 AND 180 THEN
  RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 PERFORM sgtca._registrar_evento(v_ator,
  CASE p_uso WHEN 'download' THEN 'banca.documento.download_autorizado'
             ELSE 'banca.documento.previa_autorizada' END,
  'versao_projeto',p_id_versao,jsonb_build_object('id_banca',p_id_banca));
 RETURN QUERY SELECT v_versao.id,v_projeto,v_versao.nome_original,
  v_versao.tipo_original,v_versao.tamanho_original,v_versao.chave_original;
END $$;

ALTER FUNCTION sgtca.autorizar_entrega_banca(UUID,UUID,TEXT) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.autorizar_entrega_banca(UUID,UUID,TEXT)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.autorizar_entrega_banca(UUID,UUID,TEXT) TO sgtca_api;

COMMIT;
