-- Cadastro de contas e matrícula inicial no mesmo commit. A secretaria só ganha
-- acesso ao vínculo inicial de uma conta criada por essa operação.
BEGIN;

CREATE FUNCTION sgtca.listar_turmas_cadastro_115() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sgtca._exigir_gestao_contas_066(NULL, NULL);
  RETURN jsonb_build_object('turmas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', t.id, 'rotulo', t.nome || ' (' || t.codigo || ') · ' || c.nome)
                     ORDER BY c.nome, t.nome, t.codigo, t.id)
      FROM sgtca._turmas_vigentes_114 t JOIN sgtca.ciclos_academicos c ON c.id = t.id_ciclo
  ), '[]'::jsonb));
END $$;

CREATE FUNCTION sgtca.preparar_criacao_conta_115(p_email text,p_tipo text,p_turma uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_preparo jsonb;
BEGIN
  v_preparo := sgtca.preparar_criacao_conta(p_email,p_tipo);
  IF p_tipo = 'aluno' THEN
    IF p_turma IS NULL THEN RAISE EXCEPTION 'CONTA_TURMA_OBRIGATORIA'; END IF;
    PERFORM sgtca._exigir_turma_vigente_114(p_turma);
  ELSIF p_turma IS NOT NULL THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  RETURN v_preparo;
END $$;

CREATE FUNCTION sgtca.registrar_conta_115(p_id uuid,p_nome text,p_email text,p_tipo text,p_origem text,p_turma uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_conta jsonb; v_vinculo uuid; v_rotulo text;
BEGIN
  PERFORM sgtca.preparar_criacao_conta_115(p_email,p_tipo,p_turma);
  IF p_origem IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  v_conta := sgtca.registrar_conta(p_id,p_nome,p_email,p_tipo,p_origem);
  IF p_tipo = 'aluno' THEN
    v_ator := sgtca.exigir_ator();
    INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma) VALUES(p_id,p_turma) RETURNING id INTO v_vinculo;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.aluno_vinculado','vinculo_aluno_turma',v_vinculo,
      jsonb_build_object('id_aluno',p_id,'id_turma',p_turma));
    SELECT t.nome INTO STRICT v_rotulo FROM sgtca.turmas_academicas t WHERE t.id = p_turma;
  END IF;
  RETURN v_conta || jsonb_build_object('id_turma',p_turma,'turma',v_rotulo);
END $$;

CREATE FUNCTION sgtca.ensaiar_importacao_contas_115(p_emails text[],p_turmas text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_base jsonb; v_turmas jsonb;
BEGIN
  -- Reutiliza a conferência de permissões, tipos e e-mails do ensaio anterior.
  v_base := sgtca.ensaiar_importacao_contas_092(p_emails, ARRAY[]::text[]);
  IF p_turmas IS NULL OR cardinality(p_turmas) > 5000
     OR EXISTS (SELECT 1 FROM unnest(p_turmas) t WHERE t IS NULL OR char_length(btrim(t)) NOT BETWEEN 1 AND 120 OR t ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  WITH chaves AS (SELECT DISTINCT btrim(t) AS chave FROM unnest(p_turmas) t),
  achadas AS (
    SELECT k.chave, t.id, t.nome, t.codigo
      FROM chaves k JOIN sgtca._turmas_vigentes_114 t ON t.codigo = upper(k.chave)
    UNION ALL
    SELECT k.chave, t.id, t.nome, t.codigo
      FROM chaves k JOIN sgtca._turmas_vigentes_114 t ON lower(btrim(t.nome)) = lower(k.chave)
     WHERE NOT EXISTS (SELECT 1 FROM sgtca._turmas_vigentes_114 x WHERE x.codigo = upper(k.chave))),
  resumo AS (
    SELECT k.chave, count(a.id) AS n, (array_agg(a.id))[1] AS id,
           (array_agg(a.nome || ' (' || a.codigo || ')'))[1] AS rotulo
      FROM chaves k LEFT JOIN achadas a ON a.chave = k.chave GROUP BY k.chave)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('chave',r.chave,'encontradas',r.n,
    'id',CASE WHEN r.n = 1 THEN r.id END,'rotulo',CASE WHEN r.n = 1 THEN r.rotulo END,'pode_vincular',r.n = 1)), '[]'::jsonb)
    INTO v_turmas FROM resumo r;
  RETURN v_base || jsonb_build_object('turmas',v_turmas);
END $$;

CREATE FUNCTION sgtca._matricula_vigente_conta_115(p_aluno uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ids uuid[];
BEGIN
  SELECT array_agg(v.id) INTO v_ids
  FROM sgtca.vinculos_alunos_turmas v JOIN sgtca._turmas_vigentes_114 t ON t.id=v.id_turma
  WHERE v.id_aluno=p_aluno AND NOT v.legado AND v.inicio_em<=statement_timestamp() AND v.fim_em IS NULL;
  IF cardinality(v_ids) > 1 THEN RAISE EXCEPTION 'TURMAS_MATRICULA_AMBIGUA'; END IF;
  RETURN v_ids[1];
END $$;
ALTER FUNCTION sgtca._matricula_vigente_conta_115(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._matricula_vigente_conta_115(uuid)
  FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE FUNCTION sgtca.modelo_matricula_conta_115(p_aluno uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_vinculo uuid; v_turma uuid; v_ciclo uuid;
BEGIN
  IF p_aluno IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  PERFORM sgtca._exigir_gestao_contas_066(p_aluno,NULL);
  IF NOT EXISTS (SELECT 1 FROM public.usuarios WHERE id=p_aluno AND ativo AND funcao::text='aluno') THEN
    RAISE EXCEPTION 'TURMAS_ALUNO_INVALIDO';
  END IF;
  v_vinculo := sgtca._matricula_vigente_conta_115(p_aluno);
  SELECT v.id_turma,t.id_ciclo INTO v_turma,v_ciclo
  FROM sgtca.vinculos_alunos_turmas v JOIN sgtca.turmas_academicas t ON t.id=v.id_turma WHERE v.id=v_vinculo;
  RETURN jsonb_build_object('id_vinculo',v_vinculo,'id_turma',v_turma,'turmas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id',t.id,'rotulo',t.nome || ' (' || t.codigo || ') · ' || c.nome)
                     ORDER BY c.nome,t.nome,t.codigo,t.id)
    FROM sgtca._turmas_vigentes_114 t JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo
    WHERE v_ciclo IS NULL OR t.id_ciclo=v_ciclo
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION sgtca.alterar_matricula_conta_115(p_aluno uuid,p_destino uuid,p_vinculo_esperado uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_vinculo uuid; v_turma uuid;
BEGIN
  IF p_aluno IS NULL OR p_destino IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  PERFORM sgtca._exigir_gestao_contas_066(p_aluno,NULL);
  IF NOT EXISTS (SELECT 1 FROM public.usuarios WHERE id=p_aluno AND ativo AND funcao::text='aluno') THEN
    RAISE EXCEPTION 'TURMAS_ALUNO_INVALIDO';
  END IF;
  PERFORM sgtca._exigir_turma_vigente_114(p_destino);
  v_vinculo := sgtca._matricula_vigente_conta_115(p_aluno);
  IF v_vinculo IS DISTINCT FROM p_vinculo_esperado THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
  IF v_vinculo IS NULL THEN RETURN sgtca.turmas_matricular_114(p_destino,p_aluno); END IF;
  SELECT id_turma INTO STRICT v_turma FROM sgtca.vinculos_alunos_turmas WHERE id=v_vinculo;
  IF v_turma=p_destino THEN RETURN jsonb_build_object('id',v_vinculo); END IF;
  RETURN sgtca.turmas_trocar_114(v_turma,p_aluno,p_destino);
END $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['sgtca.listar_turmas_cadastro_115()', 'sgtca.preparar_criacao_conta_115(text,text,uuid)',
    'sgtca.registrar_conta_115(uuid,text,text,text,text,uuid)', 'sgtca.ensaiar_importacao_contas_115(text[],text[])',
    'sgtca.modelo_matricula_conta_115(uuid)', 'sgtca.alterar_matricula_conta_115(uuid,uuid,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api', f);
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION sgtca.preparar_criacao_conta(text,text), sgtca.registrar_conta(uuid,text,text,text,text)
  FROM sgtca_api;
CREATE OR REPLACE FUNCTION sgtca.listar_contas_091(p_busca text, p_tipo text, p_situacao text, p_pagina integer, p_limite integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_gestor boolean; v_padrao text; v_tipo text := NULLIF(btrim(COALESCE(p_tipo,'')),''); v_sit text := NULLIF(btrim(COALESCE(p_situacao,'')),''); v_res jsonb;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(NULL, NULL);
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 100000
     OR p_busca IS NULL OR char_length(p_busca) > 120 OR p_busca ~ '[[:cntrl:]]'
     OR (v_tipo IS NOT NULL AND v_tipo NOT IN ('aluno','professor','avaliador','admin'))
     OR (v_sit IS NOT NULL AND v_sit NOT IN ('ativa','pendente','desativada')) THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  v_gestor := sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE;
  v_padrao := '%' || replace(replace(replace(btrim(p_busca), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  WITH b AS (
    SELECT u.id, u.nome, u.funcao::text AS tipo,
           u.ativo AS ativa, (u.ativo AND COALESCE(c.troca_senha_pendente, false)) AS pendente, NOT u.ativo AS desativada
      FROM public.usuarios u LEFT JOIN sgtca.contas_acesso c ON c.id_usuario = u.id
     WHERE btrim(p_busca) = '' OR u.nome ILIKE v_padrao OR u.email ILIKE v_padrao),
  f AS (SELECT * FROM b WHERE (v_tipo IS NULL OR b.tipo = v_tipo)
          AND (v_sit IS NULL OR (v_sit = 'ativa' AND b.ativa) OR (v_sit = 'pendente' AND b.pendente) OR (v_sit = 'desativada' AND b.desativada))),
  pag AS (SELECT f.id, f.nome FROM f ORDER BY sgtca._texto_busca_082(f.nome), f.id OFFSET (p_pagina - 1) * p_limite LIMIT p_limite)
  SELECT jsonb_build_object(
    'pagina', p_pagina, 'limite', p_limite, 'pode_criar_equipe', v_gestor,
    'total', (SELECT count(*) FROM f),
    'resumo', jsonb_build_object('contas', (SELECT count(*) FROM public.usuarios),
       'pendentes', (SELECT count(*) FROM public.usuarios u JOIN sgtca.contas_acesso c ON c.id_usuario = u.id WHERE u.ativo AND c.troca_senha_pendente)),
    'contagens', jsonb_build_object(
      'tipo', jsonb_build_object(
        'todas', (SELECT count(*) FROM b WHERE v_sit IS NULL OR (v_sit = 'ativa' AND ativa) OR (v_sit = 'pendente' AND pendente) OR (v_sit = 'desativada' AND desativada)),
        'aluno', (SELECT count(*) FROM b WHERE tipo = 'aluno' AND (v_sit IS NULL OR (v_sit = 'ativa' AND ativa) OR (v_sit = 'pendente' AND pendente) OR (v_sit = 'desativada' AND desativada))),
        'professor', (SELECT count(*) FROM b WHERE tipo = 'professor' AND (v_sit IS NULL OR (v_sit = 'ativa' AND ativa) OR (v_sit = 'pendente' AND pendente) OR (v_sit = 'desativada' AND desativada))),
        'avaliador', (SELECT count(*) FROM b WHERE tipo = 'avaliador' AND (v_sit IS NULL OR (v_sit = 'ativa' AND ativa) OR (v_sit = 'pendente' AND pendente) OR (v_sit = 'desativada' AND desativada))),
        'admin', (SELECT count(*) FROM b WHERE tipo = 'admin' AND (v_sit IS NULL OR (v_sit = 'ativa' AND ativa) OR (v_sit = 'pendente' AND pendente) OR (v_sit = 'desativada' AND desativada)))),
      'situacao', jsonb_build_object(
        'todas', (SELECT count(*) FROM b WHERE v_tipo IS NULL OR tipo = v_tipo),
        'ativa', (SELECT count(*) FROM b WHERE ativa AND (v_tipo IS NULL OR tipo = v_tipo)),
        'pendente', (SELECT count(*) FROM b WHERE pendente AND (v_tipo IS NULL OR tipo = v_tipo)),
        'desativada', (SELECT count(*) FROM b WHERE desativada AND (v_tipo IS NULL OR tipo = v_tipo)))),
    'contas', COALESCE((SELECT jsonb_agg(sgtca._conta_json_066(p.id, v_ator, v_gestor)
        || jsonb_build_object('turma', (SELECT string_agg(t.nome, ', ' ORDER BY t.nome)
              FROM sgtca.vinculos_alunos_turmas vt JOIN sgtca._turmas_vigentes_114 t ON t.id = vt.id_turma
             WHERE vt.id_aluno = p.id AND NOT vt.legado AND vt.inicio_em<=statement_timestamp() AND vt.fim_em IS NULL))
        ORDER BY sgtca._texto_busca_082(p.nome), p.id) FROM pag p), '[]'::jsonb))
  INTO v_res;
  RETURN v_res;
END $$;

CREATE OR REPLACE FUNCTION sgtca.detalhe_conta_091(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_gestor boolean; v_res jsonb;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(NULL, NULL);
  IF p_id IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id) THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
  v_gestor := sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE;
  SELECT sgtca._conta_json_066(p_id, v_ator, v_gestor)
    || jsonb_build_object(
      'turma', (SELECT string_agg(t.nome, ', ' ORDER BY t.nome) FROM sgtca.vinculos_alunos_turmas vt
                  JOIN sgtca._turmas_vigentes_114 t ON t.id = vt.id_turma WHERE vt.id_aluno = p_id AND NOT vt.legado AND vt.inicio_em<=statement_timestamp() AND vt.fim_em IS NULL),
      'origem', (SELECT c.origem FROM sgtca.contas_acesso c WHERE c.id_usuario = p_id),
      'historico', COALESCE((SELECT jsonb_agg(jsonb_build_object('acao', h.acao, 'ocorrido_em', h.ocorrido_em, 'ator', h.ator,
            'ator_e_a_conta', h.id_ator = p_id, 'tipo', h.tipo, 'origem', h.origem, 'motivo', h.motivo, 'funcao', h.funcao,
            'campos', h.campos, 'senha_obrigatoria', h.obrigatoria) ORDER BY h.ocorrido_em DESC, h.id DESC)
         FROM (SELECT e.id, e.acao, e.ocorrido_em, e.id_ator, a.nome AS ator,
                      e.metadados->>'tipo' AS tipo, e.metadados->>'origem' AS origem,
                      CASE WHEN e.acao IN ('conta.desativada','conta.reativada') THEN e.metadados->>'motivo' END AS motivo,
                      (SELECT f.nome FROM sgtca.funcoes_institucionais f WHERE f.codigo = e.metadados->>'funcao') AS funcao,
                      CASE WHEN jsonb_typeof(e.metadados->'campos') = 'array' THEN e.metadados->'campos' END AS campos,
                      (e.acao = 'conta.senha_alterada' AND e.metadados->>'obrigatoria' = 'true') AS obrigatoria
                 FROM sgtca.eventos_auditoria e LEFT JOIN public.usuarios a ON a.id = e.id_ator
                WHERE (e.recurso = 'usuario' AND e.id_recurso = p_id AND e.acao LIKE 'conta.%')
                   OR (e.acao IN ('funcao.concedida','funcao.revogada') AND e.metadados->>'id_usuario' = p_id::text
                       AND COALESCE(e.metadados->>'origem', '') <> 'criacao_conta') -- a função inicial já está em "conta criada"
                ORDER BY e.ocorrido_em DESC, e.id DESC LIMIT 50) h), '[]'::jsonb))
  INTO v_res;
  RETURN v_res;
END $$;
COMMIT;
