-- P6 (02/11/2026): RPCs que substituem o uso de dados do service_role pela API.
-- Aditiva. Não remove nenhum privilégio (isso é a 050). Todas as funções:
-- SECURITY DEFINER, dono sgtca_owner, search_path fixo, execução somente para sgtca_api e
-- identidade exclusivamente de sgtca.actor_id (nunca de parâmetro).
BEGIN;

-- Privilégios mínimos de leitura do dono nas tabelas legadas de public. Cada leitura é
-- filtrada pelo ator configurado dentro das funções e, quando há política nova, também pela política.
GRANT SELECT (email) ON public.usuarios TO sgtca_owner;

GRANT SELECT (id, id_usuario, tipo, titulo, corpo, link, lida_em, criado_em) ON public.notificacoes TO sgtca_owner;
GRANT UPDATE (lida_em) ON public.notificacoes TO sgtca_owner;
CREATE POLICY sgtca_owner_notificacao_ator_select ON public.notificacoes
 FOR SELECT TO sgtca_owner USING (id_usuario = sgtca._ator_configurado());
CREATE POLICY sgtca_owner_notificacao_ator_update ON public.notificacoes
 FOR UPDATE TO sgtca_owner USING (id_usuario = sgtca._ator_configurado())
 WITH CHECK (id_usuario = sgtca._ator_configurado());

-- Revisões concluídas do projeto próprio do aluno (a 042 cobre somente o professor orientador).
CREATE POLICY sgtca_owner_revisao_aluno_select ON public.revisoes_versao
 FOR SELECT TO sgtca_owner USING (concluida IS TRUE AND EXISTS (
  SELECT 1 FROM public.versoes_projeto v WHERE v.id = id_versao
   AND sgtca._possui_permissao_projeto_contextual(sgtca._ator_configurado(), 'projeto.proprio.acessar', v.id_projeto) IS TRUE
 ));

-- 1. Perfil da sessão: distingue inexistente/inativo/funcao_invalida/ativo sem exigir ator ativo.
CREATE FUNCTION sgtca.consultar_perfil_sessao()
RETURNS TABLE(situacao text, id uuid, nome text, email text, funcao text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE v_ator uuid; v_u record;
BEGIN
 v_ator := sgtca._ator_configurado();
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || v_ator::text, 0));
 SELECT u.id AS uid, u.nome AS unome, u.email AS uemail, u.funcao::text AS ufuncao, u.ativo AS uativo
 INTO v_u FROM public.usuarios u WHERE u.id = v_ator FOR SHARE;
 IF NOT FOUND THEN
  RETURN QUERY SELECT 'inexistente'::text, NULL::uuid, NULL::text, NULL::text, NULL::text; RETURN;
 END IF;
 IF v_u.uativo IS NOT TRUE THEN
  RETURN QUERY SELECT 'inativo'::text, NULL::uuid, NULL::text, NULL::text, NULL::text; RETURN;
 END IF;
 IF v_u.ufuncao IS NULL OR v_u.ufuncao NOT IN ('admin', 'aluno', 'professor', 'avaliador') THEN
  RETURN QUERY SELECT 'funcao_invalida'::text, NULL::uuid, NULL::text, NULL::text, NULL::text; RETURN;
 END IF;
 RETURN QUERY SELECT 'ativo'::text, v_u.uid, v_u.unome, v_u.uemail, v_u.ufuncao;
END $$;

-- 2. Projeto orientado pelo professor autenticado (vínculo + permissão contextual).
CREATE FUNCTION sgtca.resolver_projeto_orientado(p uuid)
RETURNS TABLE(id uuid, id_professor uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE v_ator uuid; v_funcao text; v_p record;
BEGIN
 v_ator := sgtca.exigir_ator();
 SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id = v_ator;
 IF v_funcao IS DISTINCT FROM 'professor' THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
 IF p IS NULL THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
 SELECT t.id AS pid, t.id_professor AS pprof, t.status::text AS pstatus INTO v_p
 FROM public.projetos_tca t WHERE t.id = p;
 IF NOT FOUND OR v_p.pprof IS DISTINCT FROM v_ator
  OR sgtca._possui_permissao_projeto_contextual(v_ator, 'projeto.orientado.acessar', p) IS NOT TRUE THEN
  RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';
 END IF;
 RETURN QUERY SELECT v_p.pid, v_p.pprof, v_p.pstatus;
END $$;

-- 3. Versões do projeto com revisões, para o aluno dono ou o professor orientador.
CREATE FUNCTION sgtca.listar_versoes_projeto_contextual(p_projeto uuid, p_versao uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_funcao text; v_p record; v_perm text; v_dono boolean; v_itens jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id = v_ator;
 IF v_funcao IS NULL OR v_funcao NOT IN ('aluno', 'professor') THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
 IF p_projeto IS NULL THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
 SELECT t.id, t.id_aluno, t.id_professor INTO v_p FROM public.projetos_tca t WHERE t.id = p_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
 IF v_funcao = 'aluno' THEN v_perm := 'projeto.proprio.acessar'; v_dono := v_p.id_aluno IS NOT DISTINCT FROM v_ator;
 ELSE v_perm := 'projeto.orientado.acessar'; v_dono := v_p.id_professor IS NOT DISTINCT FROM v_ator; END IF;
 IF v_dono IS NOT TRUE OR sgtca._possui_permissao_projeto_contextual(v_ator, v_perm, p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';
 END IF;
 IF p_versao IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.versoes_projeto v WHERE v.id = p_versao AND v.id_projeto = p_projeto) THEN
  RAISE EXCEPTION 'VERSAO_NAO_ENCONTRADA';
 END IF;
 SELECT COALESCE(jsonb_agg(q.dto ORDER BY q.numero_versao DESC), '[]'::jsonb) INTO v_itens FROM (
  SELECT v.numero_versao, jsonb_build_object(
    'id', v.id, 'id_projeto', v.id_projeto, 'numero_versao', v.numero_versao, 'nome_original', v.nome_original,
    'tipo_original', v.tipo_original, 'tamanho_original', v.tamanho_original, 'estado', v.estado,
    'inspecao_estado', v.inspecao_estado, 'congelada_banca', v.congelada_banca, 'criado_em', v.criado_em,
    'revisao', CASE WHEN jsonb_array_length(h.historico) > 0 THEN h.historico -> -1 ELSE NULL END,
    'revisoes', h.historico) AS dto
  FROM (SELECT x.* FROM public.versoes_projeto x
         WHERE x.id_projeto = p_projeto AND (p_versao IS NULL OR x.id = p_versao)
         ORDER BY x.numero_versao DESC LIMIT 200) v
  CROSS JOIN LATERAL (
   SELECT COALESCE(jsonb_agg(jsonb_build_object(
     'id', r.id, 'id_versao', r.id_versao, 'id_professor', r.id_professor, 'numero_revisao', r.numero_revisao,
     'parecer', r.parecer, 'concluida', r.concluida, 'publicada_em', r.publicada_em,
     'justificativa_correcao', r.justificativa_correcao, 'id_revisao_anterior', r.id_revisao_anterior,
     'versao_controle', r.versao_controle, 'criado_em', r.criado_em, 'atualizado_em', r.atualizado_em
    ) ORDER BY r.numero_revisao ASC), '[]'::jsonb) AS historico
   FROM public.revisoes_versao r
   WHERE r.id_versao = v.id AND (r.concluida IS TRUE OR (v_funcao = 'professor' AND r.id_professor = v_ator))
  ) h
 ) q;
 RETURN v_itens;
END $$;

-- 4. Notificações do ator autenticado.
CREATE FUNCTION sgtca.listar_notificacoes(p_limite integer, p_nao_lidas boolean, p_cursor_em timestamptz, p_cursor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_itens jsonb; v_total integer; v_nao_lidas bigint; v_ha_mais boolean;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite < 1 OR p_limite > 50 OR p_nao_lidas IS NULL
  OR (p_cursor_em IS NULL) <> (p_cursor_id IS NULL) THEN
  RAISE EXCEPTION 'NOTIFICACAO_PAGINA_INVALIDA';
 END IF;
 SELECT count(*) INTO v_nao_lidas FROM public.notificacoes n WHERE n.id_usuario = v_ator AND n.lida_em IS NULL;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'tipo', q.tipo, 'titulo', q.titulo, 'corpo', q.corpo,
         'link', q.link, 'lida_em', q.lida_em, 'criado_em', q.criado_em) ORDER BY q.criado_em DESC, q.id DESC), '[]'::jsonb),
        count(*)
 INTO v_itens, v_total FROM (
  SELECT n.id, n.tipo, n.titulo, n.corpo, n.link, n.lida_em, n.criado_em
  FROM public.notificacoes n
  WHERE n.id_usuario = v_ator
    AND (NOT p_nao_lidas OR n.lida_em IS NULL)
    AND (p_cursor_em IS NULL OR n.criado_em < p_cursor_em OR (n.criado_em = p_cursor_em AND n.id < p_cursor_id))
  ORDER BY n.criado_em DESC, n.id DESC LIMIT p_limite + 1
 ) q;
 v_ha_mais := v_total > p_limite;
 IF v_ha_mais THEN v_itens := (SELECT COALESCE(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb)
   FROM jsonb_array_elements(v_itens) WITH ORDINALITY e(value, ord) WHERE e.ord <= p_limite); END IF;
 RETURN jsonb_build_object('itens', v_itens, 'nao_lidas', v_nao_lidas, 'ha_mais', v_ha_mais);
END $$;

-- lida_em volta como texto no MESMO formato de sgtca.listar_notificacoes (jsonb: ISO-8601 com 'T' e deslocamento,
-- fuso UTC fixado pelo gateway), para que marcação e listagem sejam idênticas byte a byte.
CREATE FUNCTION sgtca.marcar_notificacao_lida_ator(p_id uuid)
RETURNS TABLE(id uuid, lida_em text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE v_ator uuid; v_lida timestamptz;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_id IS NULL THEN RAISE EXCEPTION 'NOTIFICACAO_NAO_ENCONTRADA'; END IF;
 UPDATE public.notificacoes n SET lida_em = clock_timestamp()
 WHERE n.id = p_id AND n.id_usuario = v_ator AND n.lida_em IS NULL
 RETURNING n.lida_em INTO v_lida;
 IF NOT FOUND THEN
  SELECT n.lida_em INTO v_lida FROM public.notificacoes n WHERE n.id = p_id AND n.id_usuario = v_ator;
  IF NOT FOUND OR v_lida IS NULL THEN RAISE EXCEPTION 'NOTIFICACAO_NAO_ENCONTRADA'; END IF;
 END IF;
 RETURN QUERY SELECT p_id, pg_catalog.to_jsonb(v_lida) #>> '{}';
END $$;

ALTER FUNCTION sgtca.consultar_perfil_sessao() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.resolver_projeto_orientado(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_versoes_projeto_contextual(uuid, uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_notificacoes(integer, boolean, timestamptz, uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.marcar_notificacao_lida_ator(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.consultar_perfil_sessao() FROM PUBLIC, anon, authenticated, service_role, sgtca_document_worker, sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.resolver_projeto_orientado(uuid) FROM PUBLIC, anon, authenticated, service_role, sgtca_document_worker, sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.listar_versoes_projeto_contextual(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, sgtca_document_worker, sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.listar_notificacoes(integer, boolean, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role, sgtca_document_worker, sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.marcar_notificacao_lida_ator(uuid) FROM PUBLIC, anon, authenticated, service_role, sgtca_document_worker, sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.consultar_perfil_sessao() TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.resolver_projeto_orientado(uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.listar_versoes_projeto_contextual(uuid, uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.listar_notificacoes(integer, boolean, timestamptz, uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.marcar_notificacao_lida_ator(uuid) TO sgtca_api;
COMMIT;
