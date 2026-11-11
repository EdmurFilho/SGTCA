-- Consultas mínimas para a coordenação preparar bancas. Nenhuma concessão nova.
BEGIN;

GRANT SELECT (id,id_aluno,id_professor,tema_proposto,status) ON public.projetos_tca TO sgtca_owner;
GRANT SELECT (nome) ON public.usuarios TO sgtca_owner;

CREATE FUNCTION sgtca.listar_projetos_gestao_banca(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_projeto uuid,tema text,estado_projeto text,aluno_nome text,
              orientador_nome text,id_banca uuid,estado_banca text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator:=sgtca.exigir_ator();
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'BANCA_LIMITE_INVALIDO';
  END IF;
  RETURN QUERY
    SELECT p.id,p.tema_proposto,p.status::text,a.nome,o.nome,b.id,b.estado
    FROM public.projetos_tca p
    JOIN public.usuarios a ON a.id=p.id_aluno
    JOIN public.usuarios o ON o.id=p.id_professor
    LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=p.id
    WHERE (p_cursor IS NULL OR p.id>p_cursor)
      AND sgtca._possui_permissao(v_ator,'banca.gerenciar',
            ARRAY['projeto'],ARRAY[p.id]) IS TRUE
    ORDER BY p.id LIMIT p_limite;
END $$;
ALTER FUNCTION sgtca.listar_projetos_gestao_banca(integer,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_projetos_gestao_banca(integer,uuid)
  FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.listar_projetos_gestao_banca(integer,uuid) TO sgtca_api;

CREATE FUNCTION sgtca.listar_candidatos_banca(p_id_projeto uuid,p_limite integer,p_cursor uuid)
RETURNS TABLE(id_usuario uuid,nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto public.projetos_tca%ROWTYPE;
BEGIN
  v_ator:=sgtca.exigir_ator();
  IF p_id_projeto IS NULL OR p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'BANCA_ENTRADA_INVALIDA';
  END IF;
  SELECT * INTO v_projeto FROM public.projetos_tca WHERE id=p_id_projeto;
  IF NOT FOUND OR sgtca._possui_permissao(v_ator,'banca.gerenciar',
       ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
  END IF;
  RETURN QUERY
    SELECT u.id,u.nome FROM public.usuarios u
    WHERE u.ativo IS TRUE
      AND u.id<>v_projeto.id_aluno AND u.id<>v_projeto.id_professor
      AND (p_cursor IS NULL OR u.id>p_cursor)
      AND sgtca._possui_permissao(u.id,'banca.atribuida.acessar',
            ARRAY['projeto'],ARRAY[p_id_projeto]) IS TRUE
    ORDER BY u.id LIMIT p_limite;
END $$;
ALTER FUNCTION sgtca.listar_candidatos_banca(uuid,integer,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_candidatos_banca(uuid,integer,uuid)
  FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.listar_candidatos_banca(uuid,integer,uuid) TO sgtca_api;

COMMIT;
