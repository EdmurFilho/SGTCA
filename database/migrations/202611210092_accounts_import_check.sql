-- F3-B: importação de contas por planilha com ensaio (validação sem gravar) e registro da importação na auditoria.
-- Nenhuma regra de conta muda: criar continua sendo preparar_criacao_conta + Auth + registrar_conta (066), uma conta
-- por vez, e colocar o aluno na turma continua sendo vincular_aluno_turma (009), com as permissões de sempre.
-- ensaiar_importacao_contas_092: só leitura. Exige a mesma permissão de quem já lista e busca contas por e-mail
--   (usuarios.cadastros.gerenciar, via _exigir_gestao_contas_066), então não revela nada além do que essa pessoa já vê;
--   e devolve só QUAIS dos e-mails enviados já estão em uso (nem nome, nem tipo, nem situação, nem identificador).
--   Para cada turma citada: quantas turmas vigentes (ativa, não legada, ciclo não legado e não encerrado) casam pelo
--   código (ou, sem código igual, pelo nome); se for uma só, o id, o rótulo e se quem importa pode vincular alunos nela.
-- registrar_importacao_contas_092: grava em sgtca.eventos_auditoria o resumo de uma parte da importação (hash do
--   arquivo, linhas pedidas, criadas, recusadas, vinculadas à turma). Cada conta criada continua com o seu próprio
--   evento conta.criada (origem importacao). Sem nomes, e-mails, nome do arquivo nem senhas.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._exigir_gestao_contas_066(uuid,text)') IS NULL
  OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
  OR to_regprocedure('sgtca.vincular_aluno_turma(uuid,uuid,timestamptz)') IS NULL
  OR to_regclass('sgtca.turmas_academicas') IS NULL
  OR to_regclass('sgtca.ciclos_academicos') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.ensaiar_importacao_contas_092(p_emails text[], p_turmas text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_gestor boolean; v_res jsonb;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(NULL, NULL);
  IF p_emails IS NULL OR p_turmas IS NULL OR cardinality(p_emails) > 5000 OR cardinality(p_turmas) > 5000
     OR EXISTS (SELECT 1 FROM unnest(p_emails) e WHERE e IS NULL OR char_length(e) > 254 OR e ~ '[[:cntrl:]]')
     OR EXISTS (SELECT 1 FROM unnest(p_turmas) t WHERE t IS NULL OR char_length(btrim(t)) NOT BETWEEN 1 AND 120 OR t ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  v_gestor := sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE;
  WITH chaves AS (SELECT DISTINCT btrim(t) AS chave FROM unnest(p_turmas) t),
  vigentes AS (
    SELECT t.id, t.id_ciclo, t.codigo, t.nome, c.codigo AS ciclo
      FROM sgtca.turmas_academicas t JOIN sgtca.ciclos_academicos c ON c.id = t.id_ciclo
     WHERE t.ativa AND NOT t.legado AND NOT c.legado AND c.termina_em >= current_date),
  achadas AS (
    SELECT k.chave, v.*
      FROM chaves k JOIN vigentes v ON v.codigo = upper(k.chave)
    UNION ALL
    SELECT k.chave, v.*
      FROM chaves k JOIN vigentes v ON lower(btrim(v.nome)) = lower(k.chave)
     WHERE NOT EXISTS (SELECT 1 FROM vigentes x WHERE x.codigo = upper(k.chave))),
  resumo AS (
    SELECT k.chave, count(a.id) AS n, (array_agg(a.id))[1] AS id, (array_agg(a.id_ciclo))[1] AS id_ciclo,
           (array_agg(a.nome || ' (' || a.codigo || ')'))[1] AS rotulo
      FROM chaves k LEFT JOIN achadas a ON a.chave = k.chave GROUP BY k.chave)
  SELECT jsonb_build_object(
    'pode_criar_equipe', v_gestor,
    'emails_em_uso', COALESCE((SELECT jsonb_agg(DISTINCT lower(btrim(e))) FROM unnest(p_emails) e
        WHERE EXISTS (SELECT 1 FROM public.usuarios u WHERE lower(u.email) = lower(btrim(e)))), '[]'::jsonb),
    'turmas', COALESCE((SELECT jsonb_agg(jsonb_build_object('chave', r.chave, 'encontradas', r.n,
        'id', CASE WHEN r.n = 1 THEN r.id END, 'rotulo', CASE WHEN r.n = 1 THEN r.rotulo END,
        'pode_vincular', CASE WHEN r.n = 1 THEN sgtca._possui_permissao(v_ator, 'campanhas.gerenciar', ARRAY['ciclo','turma'], ARRAY[r.id_ciclo, r.id]) IS TRUE ELSE false END))
      FROM resumo r), '[]'::jsonb))
  INTO v_res;
  RETURN v_res;
END $$;

CREATE FUNCTION sgtca.registrar_importacao_contas_092(p_hash text, p_formato text, p_linhas integer, p_criadas integer, p_recusadas integer, p_vinculadas integer)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(NULL, NULL);
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' OR p_formato IS NULL OR p_formato NOT IN ('csv','xlsx')
     OR p_linhas IS NULL OR p_linhas NOT BETWEEN 1 AND 5000
     OR p_criadas IS NULL OR p_recusadas IS NULL OR p_vinculadas IS NULL
     OR p_criadas < 0 OR p_recusadas < 0 OR p_vinculadas < 0 OR p_criadas + p_recusadas <> p_linhas OR p_vinculadas > p_criadas THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  RETURN sgtca._registrar_evento(v_ator, 'conta.importacao_lote', 'importacao_contas', NULL,
    jsonb_build_object('hash', p_hash, 'formato', p_formato, 'linhas', p_linhas, 'criadas', p_criadas,
                       'recusadas', p_recusadas, 'vinculadas', p_vinculadas));
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.ensaiar_importacao_contas_092(text[],text[])',
  'sgtca.registrar_importacao_contas_092(text,text,integer,integer,integer,integer)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api', f);
 END LOOP;
END $$;

COMMIT;
