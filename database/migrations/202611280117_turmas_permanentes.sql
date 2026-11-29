BEGIN;

CREATE TABLE sgtca.turmas_permanentes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    id_etapa uuid NOT NULL REFERENCES sgtca.etapas_academicas(id),
    serie_codigo text NOT NULL UNIQUE REFERENCES sgtca.series_academicas(codigo),
    ativa boolean NOT NULL DEFAULT true
);

CREATE TABLE sgtca.matriculas_permanentes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    id_turma uuid NOT NULL REFERENCES sgtca.turmas_permanentes(id),
    id_aluno uuid NOT NULL REFERENCES public.usuarios(id),
    inicio_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    fim_em timestamptz CHECK (fim_em > inicio_em)
);

CREATE UNIQUE INDEX uq_matricula_permanente_aberta
    ON sgtca.matriculas_permanentes(id_aluno) WHERE fim_em IS NULL;
CREATE INDEX ix_matriculas_permanentes_turma
    ON sgtca.matriculas_permanentes(id_turma, fim_em);
CREATE INDEX ix_matriculas_permanentes_aluno
    ON sgtca.matriculas_permanentes(id_aluno, inicio_em);

CREATE TABLE sgtca.passagens_turmas (
    id_ator uuid NOT NULL REFERENCES public.usuarios(id),
    versao text NOT NULL,
    decisoes_hash text NOT NULL,
    total integer NOT NULL CHECK (total > 0),
    PRIMARY KEY (id_ator, versao)
);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['turmas_permanentes','matriculas_permanentes','passagens_turmas'] LOOP
        EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
        EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY dono_controlado ON sgtca.%I TO sgtca_owner USING (true) WITH CHECK (true)', t);
        EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker, sgtca_upload_maintenance', t);
    END LOOP;
END $$;

-- Preserva classificações inequívocas de todos os ciclos e deixa as tabelas históricas intactas.
INSERT INTO sgtca.turmas_permanentes(id_etapa, serie_codigo, ativa)
WITH classificadas AS (
    SELECT t.id_etapa, t.serie_codigo, t.ativa, c.inicia_em,
        max(c.inicia_em) OVER (PARTITION BY t.serie_codigo) AS ultimo_ciclo
    FROM sgtca.turmas_academicas t JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo
    WHERE t.serie_codigo IS NOT NULL AND NOT t.legado AND NOT c.legado
)
SELECT (array_agg(DISTINCT id_etapa))[1], serie_codigo,
    bool_and(ativa) FILTER (WHERE inicia_em=ultimo_ciclo)
FROM classificadas
GROUP BY serie_codigo HAVING count(DISTINCT id_etapa)=1;

INSERT INTO sgtca.matriculas_permanentes(id_turma, id_aluno, inicio_em)
SELECT (array_agg(p.id))[1], v.id_aluno, min(v.inicio_em)
FROM sgtca.vinculos_alunos_turmas v
JOIN sgtca.turmas_academicas t ON t.id = v.id_turma AND NOT t.legado
JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo AND NOT c.legado
JOIN public.usuarios u ON u.id = v.id_aluno AND u.ativo IS TRUE AND u.funcao::text = 'aluno'
LEFT JOIN sgtca.turmas_permanentes p ON p.serie_codigo = t.serie_codigo AND p.id_etapa = t.id_etapa AND p.ativa AND t.ativa
WHERE v.fim_em IS NULL AND NOT v.legado AND v.inicio_em <= statement_timestamp()
GROUP BY v.id_aluno HAVING count(*) = 1 AND count(p.id) = 1;

DO $$
DECLARE v_series text; v_matriculas integer;
BEGIN
    SELECT string_agg(serie_codigo, ', ' ORDER BY serie_codigo) INTO v_series
    FROM (
        SELECT t.serie_codigo FROM sgtca.turmas_academicas t JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo
        WHERE t.serie_codigo IS NOT NULL AND NOT t.legado AND NOT c.legado
        GROUP BY t.serie_codigo HAVING count(DISTINCT t.id_etapa) > 1
    ) conflitos;
    IF v_series IS NOT NULL THEN
        RAISE WARNING 'Turmas permanentes: conciliar as etapas conflitantes das séries % e cadastrar no catálogo.', v_series;
    END IF;

    SELECT count(*) INTO v_matriculas FROM public.usuarios u
    WHERE u.ativo IS TRUE AND u.funcao::text='aluno'
      AND EXISTS (
        SELECT 1 FROM sgtca.vinculos_alunos_turmas v
        JOIN sgtca.turmas_academicas t ON t.id=v.id_turma AND NOT t.legado
        JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo AND NOT c.legado
        WHERE v.id_aluno=u.id AND v.fim_em IS NULL AND NOT v.legado
      )
      AND NOT EXISTS (SELECT 1 FROM sgtca.matriculas_permanentes m WHERE m.id_aluno=u.id AND m.fim_em IS NULL);
    IF v_matriculas > 0 THEN
        RAISE WARNING 'Turmas permanentes: conferir % contas com vínculo aberto por ciclo sem matrícula permanente. Conciliar em Contas.', v_matriculas;
    END IF;
END $$;
CREATE VIEW sgtca._turmas_ativas_117 AS
SELECT t.id, t.id_etapa, e.id_unidade, t.serie_codigo, 'SERIE-' || t.serie_codigo AS codigo, s.nome, s.ordem
FROM sgtca.turmas_permanentes t
JOIN sgtca.series_academicas s ON s.codigo = t.serie_codigo
JOIN sgtca.etapas_academicas e ON e.id = t.id_etapa
JOIN sgtca.unidades_academicas u ON u.id = e.id_unidade
WHERE t.ativa AND e.ativa AND u.ativa;
ALTER VIEW sgtca._turmas_ativas_117 OWNER TO sgtca_owner;
REVOKE ALL ON sgtca._turmas_ativas_117 FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker, sgtca_upload_maintenance;

CREATE FUNCTION sgtca._exigir_turma_ativa_117(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM t.id FROM sgtca.turmas_permanentes t
    JOIN sgtca.etapas_academicas e ON e.id = t.id_etapa
    JOIN sgtca.unidades_academicas u ON u.id = e.id_unidade
    WHERE t.id = p_id AND t.ativa AND e.ativa AND u.ativa FOR SHARE OF t,e,u;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_VIGENTE'; END IF;
END $$;

CREATE FUNCTION sgtca._adm_turma_117(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object('id',t.id,'id_etapa',t.id_etapa,'serie_codigo',t.serie_codigo,
        'codigo','SERIE-' || t.serie_codigo,'nome',s.nome,'ativa',t.ativa,'vigente',a.id IS NOT NULL,
        'total_alunos',(SELECT count(*) FROM sgtca.matriculas_permanentes m WHERE m.id_turma=t.id AND m.fim_em IS NULL))
    FROM sgtca.turmas_permanentes t
    JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo
    LEFT JOIN sgtca._turmas_ativas_117 a ON a.id=t.id
    WHERE t.id=p_id
$$;

CREATE FUNCTION sgtca.turmas_listar_117() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    RETURN jsonb_build_object(
        'series', (SELECT jsonb_agg(to_jsonb(s) ORDER BY ordem) FROM sgtca.series_academicas s),
        'etapas', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'id_unidade',e.id_unidade)
            ORDER BY e.nome,e.id), '[]'::jsonb) FROM sgtca.etapas_academicas e
            JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade WHERE e.ativa AND u.ativa),
        'turmas', (SELECT COALESCE(jsonb_agg(sgtca._adm_turma_117(t.id) ORDER BY s.ordem), '[]'::jsonb)
            FROM sgtca.turmas_permanentes t JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo)
    );
END $$;

CREATE FUNCTION sgtca.turmas_detalhar_117(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_turma jsonb;
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    v_turma := sgtca._adm_turma_117(p_id);
    IF v_turma IS NULL THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    RETURN v_turma || (SELECT jsonb_build_object(
        'alunos', COALESCE(jsonb_agg(dados ORDER BY nome, id_aluno) FILTER (WHERE fim_em IS NULL), '[]'::jsonb),
        'historico', COALESCE(jsonb_agg(dados ORDER BY fim_em DESC, nome, id_aluno) FILTER (WHERE fim_em IS NOT NULL), '[]'::jsonb))
        FROM (SELECT u.nome, m.id_aluno, m.fim_em, jsonb_build_object('id',u.id,'nome',u.nome,'ativo',u.ativo,
                'id_vinculo',m.id,'inicio_em',m.inicio_em,'fim_em',m.fim_em) AS dados
            FROM sgtca.matriculas_permanentes m JOIN public.usuarios u ON u.id=m.id_aluno
            WHERE m.id_turma=p_id) h)
        || jsonb_build_object('alunos_disponiveis', COALESCE((
            SELECT jsonb_agg(to_jsonb(a) ORDER BY a.nome,a.id) FROM (
                SELECT u.id,u.nome FROM public.usuarios u
                WHERE u.ativo IS TRUE AND u.funcao::text='aluno' AND (v_turma->>'vigente')::boolean
                  AND NOT EXISTS (SELECT 1 FROM sgtca.matriculas_permanentes m WHERE m.id_aluno=u.id AND m.fim_em IS NULL)
                ORDER BY u.nome,u.id LIMIT 500) a), '[]'::jsonb));
END $$;

CREATE FUNCTION sgtca.turmas_criar_117(p_etapa uuid, p_serie text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_id uuid;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    PERFORM sgtca._travar_turmas_117();
    PERFORM s.codigo FROM sgtca.series_academicas s WHERE s.codigo=p_serie FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    PERFORM e.id FROM sgtca.etapas_academicas e JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade
    WHERE e.id=p_etapa AND e.ativa AND u.ativa FOR SHARE OF e,u;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;

    INSERT INTO sgtca.turmas_permanentes AS t(id_etapa, serie_codigo) VALUES (p_etapa, p_serie)
    ON CONFLICT (serie_codigo) DO UPDATE SET ativa=true WHERE NOT t.ativa AND t.id_etapa=excluded.id_etapa
    RETURNING id INTO v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_CONFLITO'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_permanente_ativada','turma_permanente',v_id,
        jsonb_build_object('id_etapa',p_etapa,'serie',p_serie));
    RETURN jsonb_build_object('id',v_id);
END $$;

CREATE FUNCTION sgtca.turmas_arquivar_117(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_ativa boolean;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    PERFORM sgtca._travar_turmas_117();
    SELECT ativa INTO v_ativa FROM sgtca.turmas_permanentes WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    IF EXISTS (SELECT 1 FROM sgtca.matriculas_permanentes WHERE id_turma=p_id AND fim_em IS NULL) THEN
        RAISE EXCEPTION 'TURMAS_COM_ALUNOS';
    END IF;
    IF v_ativa THEN
        UPDATE sgtca.turmas_permanentes SET ativa=false WHERE id=p_id;
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_permanente_arquivada','turma_permanente',p_id,'{}'::jsonb);
    END IF;
    RETURN jsonb_build_object('id',p_id,'ativa',false);
END $$;

-- Exige a mesma trava de identidade que os fluxos de conta e de campanha.
CREATE FUNCTION sgtca._aluno_matricula_117(p_aluno uuid, p_permitir_inativo boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
    IF p_aluno IS NULL THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    v_ator := sgtca._exigir_gestao_contas_066(p_aluno,NULL);
    IF NOT EXISTS (SELECT 1 FROM public.usuarios WHERE id=p_aluno AND funcao::text='aluno'
        AND (ativo IS TRUE OR p_permitir_inativo IS TRUE)) THEN
        RAISE EXCEPTION 'TURMAS_ALUNO_INVALIDO';
    END IF;
    RETURN v_ator;
END $$;

CREATE FUNCTION sgtca._alterar_matricula_117(p_aluno uuid, p_destino uuid, p_esperado uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_matricula sgtca.matriculas_permanentes%ROWTYPE; v_novo uuid; v_agora timestamptz;
BEGIN
    v_ator := sgtca._aluno_matricula_117(p_aluno,false);
    PERFORM sgtca._travar_turmas_117();
    PERFORM sgtca._exigir_turma_ativa_117(p_destino);
    SELECT * INTO v_matricula FROM sgtca.matriculas_permanentes WHERE id_aluno=p_aluno AND fim_em IS NULL FOR UPDATE;
    IF v_matricula.id IS DISTINCT FROM p_esperado THEN
        RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA';
    END IF;
    IF v_matricula.id_turma=p_destino THEN RETURN jsonb_build_object('id',v_matricula.id); END IF;

    v_agora := greatest(clock_timestamp(),v_matricula.inicio_em + interval '1 microsecond');
    UPDATE sgtca.matriculas_permanentes SET fim_em=v_agora WHERE id=v_matricula.id;
    INSERT INTO sgtca.matriculas_permanentes(id_turma,id_aluno,inicio_em)
    VALUES (p_destino,p_aluno,v_agora) RETURNING id INTO v_novo;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.matricula_permanente_alterada','matricula_permanente',v_novo,
        jsonb_build_object('id_aluno',p_aluno,'id_turma',p_destino,'id_vinculo_origem',v_matricula.id,
            'id_turma_origem',v_matricula.id_turma));
    RETURN jsonb_build_object('id',v_novo);
END $$;

CREATE FUNCTION sgtca.turmas_matricular_117(p_id uuid,p_aluno uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT sgtca._alterar_matricula_117(p_aluno,p_id,NULL)
$$;

CREATE FUNCTION sgtca.turmas_trocar_117(p_id uuid,p_aluno uuid,p_destino uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_matricula uuid;
BEGIN
    PERFORM sgtca._aluno_matricula_117(p_aluno,false);
    IF p_id IS NULL OR p_id=p_destino THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    SELECT id INTO v_matricula FROM sgtca.matriculas_permanentes WHERE id_aluno=p_aluno AND id_turma=p_id AND fim_em IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
    RETURN sgtca._alterar_matricula_117(p_aluno,p_destino,v_matricula);
END $$;

CREATE FUNCTION sgtca._travar_turmas_117() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:turmas-permanentes',0)) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
END $$;

CREATE FUNCTION sgtca._passagem_turmas_117(p_turmas uuid[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_turmas jsonb; v_alunos jsonb;
BEGIN
    IF cardinality(p_turmas) IS NULL OR cardinality(p_turmas) NOT BETWEEN 1 AND 5
        OR (SELECT count(*) FROM sgtca._turmas_ativas_117 WHERE id=ANY(p_turmas))<>cardinality(p_turmas) THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    WITH origens AS (
        SELECT t.id, t.ordem, t.ordem = (SELECT max(ordem) FROM sgtca.series_academicas) AS final,
            d.id AS id_destino
        FROM sgtca._turmas_ativas_117 t
        LEFT JOIN sgtca._turmas_ativas_117 d ON d.ordem=t.ordem+1 AND d.id_unidade=t.id_unidade
        WHERE t.id=ANY(p_turmas)
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]'::jsonb),
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'id_aluno',m.id_aluno,'nome',u.nome,'ativo',u.ativo,'id_vinculo',m.id,
            'id_turma',r.id,'id_destino',r.id_destino,
            'resultado',CASE WHEN u.ativo IS NOT TRUE THEN 'saida' WHEN r.final THEN 'conclusao' ELSE 'avanco' END)
            ORDER BY r.ordem,u.nome,m.id_aluno)
            FROM origens r
            JOIN sgtca.matriculas_permanentes m ON m.id_turma=r.id AND m.fim_em IS NULL
            JOIN public.usuarios u ON u.id=m.id_aluno), '[]'::jsonb)
    INTO v_turmas,v_alunos FROM origens o;
    IF jsonb_array_length(v_alunos)>5000 THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    RETURN jsonb_build_object('alunos',v_alunos,
        'versao',encode(sha256(convert_to(jsonb_build_array(v_turmas,v_alunos)::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION sgtca.turmas_prever_passagem_117(p_turmas uuid[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    RETURN sgtca._passagem_turmas_117(p_turmas);
END $$;

CREATE FUNCTION sgtca.turmas_confirmar_passagem_117(p_turmas uuid[], p_alunos jsonb, p_versao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_previa jsonb; v_hash text; v_turmas jsonb; v_recibo sgtca.passagens_turmas%ROWTYPE;
        v_total integer; r record; v_destino uuid; v_novo uuid; v_agora timestamptz; v_inicio timestamptz;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF p_versao IS NULL OR p_versao !~ '^[0-9a-f]{64}$'
        OR cardinality(p_turmas) IS NULL OR cardinality(p_turmas) NOT BETWEEN 1 AND 5
        OR (SELECT count(DISTINCT t) FROM unnest(p_turmas) t)<>cardinality(p_turmas)
        OR jsonb_typeof(p_alunos) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    v_total := jsonb_array_length(p_alunos);
    IF v_total NOT BETWEEN 1 AND 5000 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_alunos) a
        WHERE jsonb_typeof(a) IS DISTINCT FROM 'object'
           OR (a->>'id_vinculo') IS NULL OR (a->>'id_vinculo') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
           OR (a->>'resultado') IS NULL OR (a->>'resultado') NOT IN ('avanco','repetencia','saida','conclusao')
    ) THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    IF (SELECT count(DISTINCT id_vinculo) FROM jsonb_to_recordset(p_alunos) a(id_vinculo uuid))<>v_total THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    SELECT jsonb_agg(t ORDER BY t) INTO v_turmas FROM unnest(p_turmas) t;
    SELECT encode(sha256(convert_to(jsonb_build_array(v_turmas,jsonb_agg(to_jsonb(a) ORDER BY a.id_vinculo))::text,'UTF8')),'hex')
    INTO v_hash FROM jsonb_to_recordset(p_alunos) a(id_vinculo uuid, resultado text);

    PERFORM sgtca._travar_turmas_117();
    SELECT * INTO v_recibo FROM sgtca.passagens_turmas WHERE id_ator=v_ator AND versao=p_versao;
    IF FOUND THEN
        IF v_recibo.decisoes_hash IS DISTINCT FROM v_hash THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
        RETURN jsonb_build_object('total',v_recibo.total);
    END IF;

    PERFORM codigo FROM sgtca.series_academicas ORDER BY codigo FOR SHARE;
    PERFORM t.id FROM sgtca.turmas_permanentes t JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
      JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade ORDER BY t.id FOR SHARE OF t,e,u;

    v_previa := sgtca._passagem_turmas_117(p_turmas);
    IF v_previa->>'versao' IS DISTINCT FROM p_versao OR jsonb_array_length(v_previa->'alunos')<>v_total
        OR EXISTS (
            SELECT 1 FROM jsonb_to_recordset(p_alunos) a(id_vinculo uuid)
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_previa->'alunos') p(id_vinculo uuid)
                WHERE p.id_vinculo=a.id_vinculo)
        ) THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;

    -- A lista original fica materializada antes de atualizar qualquer matrícula.
    FOR r IN SELECT p.*, a.resultado
        FROM jsonb_to_recordset(v_previa->'alunos') p(id_aluno uuid,id_vinculo uuid,id_turma uuid,id_destino uuid)
        JOIN jsonb_to_recordset(p_alunos) a(id_vinculo uuid,resultado text) USING(id_vinculo)
        ORDER BY p.id_aluno
    LOOP
        PERFORM sgtca._aluno_matricula_117(r.id_aluno,r.resultado IN ('saida','conclusao'));
    END LOOP;
    IF sgtca._passagem_turmas_117(p_turmas)->>'versao' IS DISTINCT FROM p_versao THEN
        RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA';
    END IF;

    FOR r IN SELECT p.*, a.resultado AS decisao
        FROM jsonb_to_recordset(v_previa->'alunos') p(id_aluno uuid,id_vinculo uuid,id_turma uuid,id_destino uuid)
        JOIN jsonb_to_recordset(p_alunos) a(id_vinculo uuid,resultado text) USING(id_vinculo)
        ORDER BY p.id_aluno
    LOOP
        IF (r.decisao='avanco' AND r.id_destino IS NULL)
            OR (r.decisao='conclusao' AND NOT EXISTS (
                SELECT 1 FROM sgtca._turmas_ativas_117 t WHERE t.id=r.id_turma
                    AND t.ordem=(SELECT max(ordem) FROM sgtca.series_academicas)
            )) THEN RAISE EXCEPTION 'TURMAS_DESTINO_INVALIDO'; END IF;
        v_destino := CASE r.decisao WHEN 'avanco' THEN r.id_destino WHEN 'repetencia' THEN r.id_turma END;
        SELECT inicio_em INTO STRICT v_inicio FROM sgtca.matriculas_permanentes WHERE id=r.id_vinculo AND fim_em IS NULL;
        v_agora := greatest(clock_timestamp(),v_inicio + interval '1 microsecond');
        UPDATE sgtca.matriculas_permanentes SET fim_em=v_agora WHERE id=r.id_vinculo;
        v_novo := NULL;
        IF v_destino IS NULL THEN
            PERFORM sgtca.alterar_situacao_conta(r.id_aluno,false,
                CASE WHEN r.decisao='conclusao' THEN 'Finalizou o percurso na escola.' ELSE 'Saiu da escola.' END);
        ELSE
            INSERT INTO sgtca.matriculas_permanentes(id_turma,id_aluno,inicio_em)
            VALUES (v_destino,r.id_aluno,v_agora) RETURNING id INTO v_novo;
        END IF;
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_aluno','matricula_permanente',r.id_vinculo,
            jsonb_build_object('id_aluno',r.id_aluno,'resultado',r.decisao,'id_turma_origem',r.id_turma,
                'id_turma_destino',v_destino,'id_vinculo_destino',v_novo));
    END LOOP;
    INSERT INTO sgtca.passagens_turmas(id_ator,versao,decisoes_hash,total) VALUES(v_ator,p_versao,v_hash,v_total);
    RETURN jsonb_build_object('total',v_total);
END $$;

CREATE OR REPLACE FUNCTION sgtca.listar_turmas_cadastro_115() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sgtca._exigir_gestao_contas_066(NULL, NULL);
  RETURN jsonb_build_object('turmas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', t.id, 'rotulo', t.nome || ' (' || t.codigo || ')')
                     ORDER BY t.ordem)
      FROM sgtca._turmas_ativas_117 t
  ), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION sgtca.preparar_criacao_conta_115(p_email text,p_tipo text,p_turma uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_preparo jsonb;
BEGIN
  v_preparo := sgtca.preparar_criacao_conta(p_email,p_tipo);
  IF p_tipo = 'aluno' THEN
    IF p_turma IS NULL THEN RAISE EXCEPTION 'CONTA_TURMA_OBRIGATORIA'; END IF;
    PERFORM sgtca._travar_turmas_117();
    PERFORM sgtca._exigir_turma_ativa_117(p_turma);
  ELSIF p_turma IS NOT NULL THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  RETURN v_preparo;
END $$;

CREATE OR REPLACE FUNCTION sgtca.registrar_conta_115(p_id uuid,p_nome text,p_email text,p_tipo text,p_origem text,p_turma uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_conta jsonb; v_rotulo text;
BEGIN
  PERFORM sgtca.preparar_criacao_conta_115(p_email,p_tipo,p_turma);
  IF p_origem IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  v_conta := sgtca.registrar_conta(p_id,p_nome,p_email,p_tipo,p_origem);
  IF p_tipo = 'aluno' THEN
    PERFORM sgtca._alterar_matricula_117(p_id,p_turma,NULL);
    SELECT t.nome INTO STRICT v_rotulo FROM sgtca._turmas_ativas_117 t WHERE t.id = p_turma;
  END IF;
  RETURN v_conta || jsonb_build_object('id_turma',p_turma,'turma',v_rotulo);
END $$;

CREATE OR REPLACE FUNCTION sgtca.ensaiar_importacao_contas_115(p_emails text[],p_turmas text[]) RETURNS jsonb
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
      FROM chaves k JOIN sgtca._turmas_ativas_117 t ON upper(k.chave) IN (t.codigo,t.serie_codigo)
    UNION ALL
    SELECT k.chave, t.id, t.nome, t.codigo
      FROM chaves k JOIN sgtca._turmas_ativas_117 t ON lower(btrim(t.nome)) = lower(k.chave)
     WHERE NOT EXISTS (SELECT 1 FROM sgtca._turmas_ativas_117 x WHERE upper(k.chave) IN (x.codigo,x.serie_codigo))),
  resumo AS (
    SELECT k.chave, count(a.id) AS n, (array_agg(a.id))[1] AS id,
           (array_agg(a.nome || ' (' || a.codigo || ')'))[1] AS rotulo
      FROM chaves k LEFT JOIN achadas a ON a.chave = k.chave GROUP BY k.chave)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('chave',r.chave,'encontradas',r.n,
    'id',CASE WHEN r.n = 1 THEN r.id END,'rotulo',CASE WHEN r.n = 1 THEN r.rotulo END,'pode_vincular',r.n = 1)), '[]'::jsonb)
    INTO v_turmas FROM resumo r;
  RETURN v_base || jsonb_build_object('turmas',v_turmas);
END $$;

CREATE OR REPLACE FUNCTION sgtca._matricula_vigente_conta_115(p_aluno uuid) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
  SELECT v.id FROM sgtca.matriculas_permanentes v WHERE v.id_aluno=p_aluno AND v.fim_em IS NULL
$$;

CREATE OR REPLACE FUNCTION sgtca.modelo_matricula_conta_115(p_aluno uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_vinculo uuid; v_turma uuid;
BEGIN
  IF p_aluno IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  PERFORM sgtca._exigir_gestao_contas_066(p_aluno,NULL);
  IF NOT EXISTS (SELECT 1 FROM public.usuarios WHERE id=p_aluno AND ativo IS TRUE AND funcao::text='aluno') THEN
    RAISE EXCEPTION 'TURMAS_ALUNO_INVALIDO';
  END IF;
  v_vinculo := sgtca._matricula_vigente_conta_115(p_aluno);
  SELECT v.id_turma INTO v_turma
  FROM sgtca.matriculas_permanentes v WHERE v.id=v_vinculo;
  RETURN jsonb_build_object('id_vinculo',v_vinculo,'id_turma',v_turma,'turmas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id',t.id,'rotulo',t.nome || ' (' || t.codigo || ')')
                     ORDER BY t.ordem)
    FROM sgtca._turmas_ativas_117 t

  ),'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION sgtca.alterar_matricula_conta_115(p_aluno uuid,p_destino uuid,p_vinculo_esperado uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT sgtca._alterar_matricula_117(p_aluno,p_destino,p_vinculo_esperado)
$$;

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
              FROM sgtca.matriculas_permanentes vt JOIN sgtca._turmas_ativas_117 t ON t.id = vt.id_turma
             WHERE vt.id_aluno = p.id AND vt.fim_em IS NULL))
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
      'turma', (SELECT string_agg(t.nome, ', ' ORDER BY t.nome) FROM sgtca.matriculas_permanentes vt
                  JOIN sgtca._turmas_ativas_117 t ON t.id = vt.id_turma WHERE vt.id_aluno = p_id AND vt.fim_em IS NULL),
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

DO $$
DECLARE f regprocedure;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'sgtca._exigir_turma_ativa_117(uuid)'::regprocedure,
        'sgtca._adm_turma_117(uuid)'::regprocedure,
        'sgtca._aluno_matricula_117(uuid,boolean)'::regprocedure,
        'sgtca._alterar_matricula_117(uuid,uuid,uuid)'::regprocedure,
        'sgtca._travar_turmas_117()'::regprocedure,
        'sgtca._passagem_turmas_117(uuid[])'::regprocedure,
        'sgtca.turmas_listar_117()'::regprocedure,
        'sgtca.turmas_detalhar_117(uuid)'::regprocedure,
        'sgtca.turmas_criar_117(uuid,text)'::regprocedure,
        'sgtca.turmas_arquivar_117(uuid)'::regprocedure,
        'sgtca.turmas_matricular_117(uuid,uuid)'::regprocedure,
        'sgtca.turmas_trocar_117(uuid,uuid,uuid)'::regprocedure,
        'sgtca.turmas_prever_passagem_117(uuid[])'::regprocedure,
        'sgtca.turmas_confirmar_passagem_117(uuid[],jsonb,text)'::regprocedure
    ] LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
        IF f::text LIKE 'sgtca.turmas_%' THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f);
        END IF;
    END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION sgtca.turmas_listar_114(), sgtca.turmas_detalhar_114(uuid),
    sgtca.turmas_criar_ciclo_114(integer), sgtca.turmas_criar_114(uuid,uuid,text),
    sgtca.turmas_classificar_114(uuid,text), sgtca.turmas_arquivar_114(uuid),
    sgtca.turmas_matricular_114(uuid,uuid), sgtca.turmas_trocar_114(uuid,uuid,uuid),
    sgtca.turmas_passagem_114(uuid,uuid,jsonb)
FROM sgtca_api;

-- Preserva o histórico por ciclo e acrescenta somente as matrículas do próprio titular.
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_antes_117;
CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_exportacao jsonb;
BEGIN
    v_ator := sgtca.exigir_ator();
    v_exportacao := sgtca._exportar_meus_dados_antes_117();
    RETURN v_exportacao || jsonb_build_object('turmas_permanentes', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('turma','SERIE-' || t.serie_codigo,'nome',s.nome,
            'inicio_em',m.inicio_em,'fim_em',m.fim_em) ORDER BY m.inicio_em,m.id)
        FROM sgtca.matriculas_permanentes m
        JOIN sgtca.turmas_permanentes t ON t.id=m.id_turma
        JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo
        WHERE m.id_aluno=v_ator
    ),'[]'::jsonb));
END $$;
ALTER FUNCTION sgtca.exportar_meus_dados() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.exportar_meus_dados(), sgtca._exportar_meus_dados_antes_117()
FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.exportar_meus_dados() TO sgtca_api;

COMMIT;
