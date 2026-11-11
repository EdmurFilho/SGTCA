-- P1/P6: leitura docente contextual. Mantém gates e unicidade da 038.
BEGIN;
GRANT SELECT(id_inscricao_campanha,id_ciclo,id_etapa) ON public.projetos_tca TO sgtca_owner;
GRANT SELECT(nome) ON public.usuarios TO sgtca_owner;
-- Campos legados de projeto/perfil e UPDATE(id), exigido por FOR SHARE,
-- já são concedidos pelas migrações anteriores; nenhum grant de tabela à API.

CREATE FUNCTION sgtca._possui_permissao_projeto_contextual(
 p_ator uuid,p_permissao text,p_projeto uuid
) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_p record; v_contexto record; v_tipos text[]:=ARRAY['projeto'];
 v_ids uuid[]:=ARRAY[p_projeto]; v_funcao text;
BEGIN
 IF p_ator IS NULL OR p_projeto IS NULL OR p_permissao IS NULL
  OR p_permissao NOT IN ('projeto.proprio.acessar','projeto.orientado.acessar') THEN RETURN false; END IF;
 SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id=p_ator AND u.ativo IS TRUE;
 IF NOT FOUND OR v_funcao IS NULL OR v_funcao NOT IN ('admin','aluno','professor','avaliador') THEN RETURN false; END IF;
 SELECT p.id,p.id_aluno,p.id_professor,p.id_inscricao_campanha,p.id_ciclo,p.id_etapa,p.status
 INTO v_p FROM public.projetos_tca p WHERE p.id=p_projeto;
 IF NOT FOUND THEN RETURN false; END IF;
 IF v_p.status IS NULL OR v_p.status::text NOT IN ('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos') THEN RETURN false; END IF;
 IF (p_permissao='projeto.proprio.acessar' AND (v_funcao IS DISTINCT FROM 'aluno' OR v_p.id_aluno IS DISTINCT FROM p_ator))
  OR (p_permissao='projeto.orientado.acessar' AND (v_funcao IS DISTINCT FROM 'professor' OR v_p.id_professor IS DISTINCT FROM p_ator)) THEN RETURN false; END IF;
 IF num_nonnulls(v_p.id_inscricao_campanha,v_p.id_ciclo,v_p.id_etapa)=3 THEN
  SELECT i.id_campanha,c.id_ciclo INTO v_contexto
  FROM sgtca.inscricoes_campanhas i
  JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta AND o.id_campanha=i.id_campanha
   AND o.id_etapa=i.id_etapa AND o.id_professor=i.id_professor
  JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha AND c.id_ciclo=i.id_ciclo
  WHERE i.id=v_p.id_inscricao_campanha AND i.estado='confirmada'
   AND i.id_ciclo=v_p.id_ciclo AND i.id_etapa=v_p.id_etapa
   AND i.id_aluno=v_p.id_aluno AND i.id_professor=v_p.id_professor;
  IF NOT FOUND OR v_contexto.id_campanha IS NULL OR v_contexto.id_ciclo IS NULL THEN RETURN false; END IF;
  v_tipos:=v_tipos||ARRAY['campanha','ciclo'];
  v_ids:=v_ids||ARRAY[v_contexto.id_campanha,v_contexto.id_ciclo];
 ELSIF num_nonnulls(v_p.id_inscricao_campanha,v_p.id_ciclo,v_p.id_etapa)<>0 THEN RETURN false;
 END IF;
 -- Não há escopo etapa na 008. Turma atual não é contexto histórico.
 RETURN sgtca._possui_permissao(p_ator,p_permissao,v_tipos,v_ids) IS TRUE;
END $$;

CREATE FUNCTION sgtca.listar_projetos_orientados(p_limite integer DEFAULT 20,p_cursor uuid DEFAULT NULL)
RETURNS TABLE(id_projeto uuid,tema text,estado text,aluno_nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p record; v_ids uuid[]:=ARRAY[]::uuid[];
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE AND u.funcao::text='professor') THEN
  RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO'; END IF;
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'PROJETO_LIMITE_INVALIDO'; END IF;
 FOR v_p IN SELECT p.id,p.id_aluno,p.id_inscricao_campanha,p.status FROM public.projetos_tca p
  WHERE p.id_professor=v_ator AND (p_cursor IS NULL OR p.id>p_cursor) ORDER BY p.id FOR SHARE
 LOOP
  IF v_p.status IS NULL OR v_p.status::text NOT IN ('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos') THEN CONTINUE; END IF;
  IF v_p.id_inscricao_campanha IS NOT NULL THEN
   PERFORM i.id FROM sgtca.inscricoes_campanhas i
    JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
    JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
    WHERE i.id=v_p.id_inscricao_campanha FOR SHARE OF i,o,c;
  END IF;
  -- Perfil do aluno é somente campo de apresentação, não autorização docente.
  PERFORM u.id FROM public.usuarios u WHERE u.id=v_p.id_aluno FOR SHARE;
  v_ids:=array_append(v_ids,v_p.id);
 END LOOP;
 -- Todas as esperas precedem o retorno. Revalida vigência e vínculo usando
 -- relógio efetivo; locks mantêm projetos, contexto e nomes até o commit.
 v_ator:=sgtca.exigir_ator();
 RETURN QUERY SELECT p.id,p.tema_proposto,p.status::text,
  CASE WHEN u.ativo IS TRUE AND u.funcao::text='aluno' THEN u.nome ELSE NULL::text END
 FROM public.projetos_tca p LEFT JOIN public.usuarios u ON u.id=p.id_aluno
 WHERE p.id=ANY(v_ids) AND p.id_professor=v_ator
  AND p.status::text IN ('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos')
  AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p.id) IS TRUE
 ORDER BY p.id LIMIT p_limite;
END $$;
CREATE FUNCTION sgtca.consultar_perfil_orientador()
RETURNS TABLE(nome text) LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator:=sgtca.exigir_ator();
 RETURN QUERY SELECT u.nome FROM public.usuarios u
  WHERE u.id=v_ator AND u.ativo IS TRUE AND u.funcao::text='professor';
 IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO'; END IF;
END $$;
ALTER FUNCTION sgtca._possui_permissao_projeto_contextual(uuid,text,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_projetos_orientados(integer,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_perfil_orientador() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._possui_permissao_projeto_contextual(uuid,text,uuid),sgtca.listar_projetos_orientados(integer,uuid),sgtca.consultar_perfil_orientador()
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.listar_projetos_orientados(integer,uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.consultar_perfil_orientador() TO sgtca_api;
COMMIT;
