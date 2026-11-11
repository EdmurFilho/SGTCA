-- P3/A03: decisão e auditoria de cada entrega privada, na mesma transação.
-- A chave retornada é exclusivamente para a API; nunca vai ao navegador.
BEGIN;

DO $$ BEGIN
    IF to_regclass('public.versoes_projeto') IS NULL
       OR to_regclass('sgtca.eventos_auditoria') IS NULL
       OR to_regprocedure('sgtca.exigir_ator()') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: entrega documental requer P1 e P3';
    END IF;
END $$;

CREATE FUNCTION sgtca.autorizar_entrega_documento(
    p_id_projeto UUID, p_id_versao UUID, p_uso TEXT
) RETURNS TABLE (
    id_versao UUID, id_projeto UUID, nome_original TEXT, tipo_original TEXT,
    tamanho_original BIGINT, chave_original TEXT
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    v_ator UUID;
    v_funcao TEXT;
    v_projeto RECORD;
    v_versao RECORD;
    v_extensao TEXT;
BEGIN
    v_ator := sgtca.exigir_ator();
    IF p_id_projeto IS NULL OR p_id_versao IS NULL
       OR p_uso IS NULL OR p_uso NOT IN ('download','previa') THEN
        RAISE EXCEPTION 'ENTREGA_ENTRADA_INVALIDA';
    END IF;

    -- O lock mantém vínculo/perfil estáveis até o evento confirmar. A próxima
    -- requisição revalida novamente; não há autorização baseada só em UUID.
    SELECT u.funcao::TEXT INTO v_funcao FROM public.usuarios u
      WHERE u.id=v_ator AND u.ativo IS TRUE FOR SHARE;
    IF NOT FOUND OR v_funcao NOT IN ('aluno','professor') THEN
        RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA';
    END IF;
    SELECT p.id,p.id_aluno,p.id_professor INTO v_projeto
      FROM public.projetos_tca p WHERE p.id=p_id_projeto FOR SHARE;
    IF NOT FOUND OR NOT (
        (v_funcao='aluno' AND v_projeto.id_aluno=v_ator)
        OR (v_funcao='professor' AND v_projeto.id_professor=v_ator)
    ) THEN RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA'; END IF;

    SELECT v.id,v.id_projeto,v.nome_original,v.tipo_original,v.tamanho_original,
           v.chave_original,v.estado,v.inspecao_estado INTO v_versao
      FROM public.versoes_projeto v
      WHERE v.id=p_id_versao AND v.id_projeto=p_id_projeto FOR SHARE;
    IF NOT FOUND OR v_versao.estado IS DISTINCT FROM 'pronto'
       OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado' THEN
        RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL';
    END IF;
    v_extensao := CASE v_versao.tipo_original
        WHEN 'application/pdf' THEN 'pdf'
        WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN 'docx'
        ELSE NULL END;
    IF v_extensao IS NULL OR (p_uso='previa' AND v_extensao<>'pdf')
       OR v_versao.chave_original IS DISTINCT FROM
          (p_id_projeto::TEXT||'/'||p_id_versao::TEXT||'/original.'||v_extensao)
       OR v_versao.tamanho_original NOT BETWEEN 1 AND 15728640
       OR v_versao.nome_original IS NULL OR char_length(v_versao.nome_original) NOT BETWEEN 1 AND 180 THEN
        RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL';
    END IF;

    PERFORM sgtca._registrar_evento(v_ator,
      CASE p_uso WHEN 'download' THEN 'documento.download_autorizado'
                 ELSE 'documento.previa_autorizada' END,
      'versao_projeto',v_versao.id,
      pg_catalog.jsonb_build_object('id_projeto',p_id_projeto));

    RETURN QUERY SELECT v_versao.id,v_versao.id_projeto,v_versao.nome_original,
      v_versao.tipo_original,v_versao.tamanho_original,v_versao.chave_original;
END $$;

ALTER FUNCTION sgtca.autorizar_entrega_documento(UUID,UUID,TEXT) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.autorizar_entrega_documento(UUID,UUID,TEXT)
    FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.autorizar_entrega_documento(UUID,UUID,TEXT) TO sgtca_api;

COMMENT ON FUNCTION sgtca.autorizar_entrega_documento(UUID,UUID,TEXT) IS
  'Autoriza e audita download/prévia privados na transação; retorno exclusivo ao backend.';
COMMIT;
