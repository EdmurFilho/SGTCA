-- F3-A: tela de Contas (lista paginada com filtros e contagens; gaveta com o histórico da conta). Só leitura.
-- Nenhuma regra de conta muda: quem pode ver (usuarios.cadastros.gerenciar), quem é "gerenciável" e o que cada ação
-- permite continuam sendo decididos por _exigir_gestao_contas_066 / _conta_json_066 (066), como antes.
-- listar_contas_091: uma única consulta devolve a página, o total e as contagens por tipo e por situação
--   (cada contagem respeita a busca e o OUTRO filtro, para os botões da tela mostrarem quantas contas há em cada um).
--   A listar_contas (066, por cursor) continua como está.
-- detalhe_conta_091: dados da conta e os últimos eventos dela em sgtca.eventos_auditoria (conta.* sobre a conta e
--   concessão/revogação de função dela). Sem e-mail nem texto livre além da justificativa de desativar/reativar,
--   que a própria secretaria escreveu. Leitura: não grava auditoria (como listar_contas).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._exigir_gestao_contas_066(uuid,text)') IS NULL
  OR to_regprocedure('sgtca._conta_json_066(uuid,uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regclass('sgtca.contas_acesso') IS NULL
  OR to_regclass('sgtca.eventos_auditoria') IS NULL
  OR to_regclass('sgtca.vinculos_alunos_turmas') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.listar_contas_091(p_busca text, p_tipo text, p_situacao text, p_pagina integer, p_limite integer) RETURNS jsonb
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
              FROM sgtca.vinculos_alunos_turmas vt JOIN sgtca.turmas_academicas t ON t.id = vt.id_turma
             WHERE vt.id_aluno = p.id AND vt.fim_em IS NULL))
        ORDER BY sgtca._texto_busca_082(p.nome), p.id) FROM pag p), '[]'::jsonb))
  INTO v_res;
  RETURN v_res;
END $$;

CREATE FUNCTION sgtca.detalhe_conta_091(p_id uuid) RETURNS jsonb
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
                  JOIN sgtca.turmas_academicas t ON t.id = vt.id_turma WHERE vt.id_aluno = p_id AND vt.fim_em IS NULL),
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

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.listar_contas_091(text,text,text,integer,integer)','sgtca.detalhe_conta_091(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api', f);
 END LOOP;
END $$;
COMMIT;
