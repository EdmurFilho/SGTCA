BEGIN;

CREATE TABLE IF NOT EXISTS sgtca.series_academicas (
    codigo text PRIMARY KEY CHECK (codigo IN ('8','9','1EM','2EM','3EM')),
    nome text NOT NULL,
    ordem integer NOT NULL CHECK (ordem BETWEEN 1 AND 5),
    CONSTRAINT uq_series_ordem UNIQUE (ordem) DEFERRABLE
);
ALTER TABLE sgtca.series_academicas OWNER TO sgtca_owner;
ALTER TABLE sgtca.series_academicas ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.series_academicas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dono_controlado ON sgtca.series_academicas;
CREATE POLICY dono_controlado ON sgtca.series_academicas TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.series_academicas FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
INSERT INTO sgtca.series_academicas(codigo,nome,ordem) VALUES
    ('8','8º ano',1),('9','9º ano',2),('1EM','1º Ensino Médio',3),('2EM','2º Ensino Médio',4),('3EM','3º Ensino Médio',5)
ON CONFLICT (codigo) DO NOTHING;

ALTER TABLE sgtca.turmas_academicas ADD COLUMN IF NOT EXISTS serie_codigo text REFERENCES sgtca.series_academicas(codigo);
CREATE UNIQUE INDEX IF NOT EXISTS uq_turma_serie_ciclo
    ON sgtca.turmas_academicas(id_ciclo,serie_codigo) WHERE serie_codigo IS NOT NULL;

-- Reaproveita somente códigos canônicos. Outros nomes e códigos exigem classificação explícita.
UPDATE sgtca.turmas_academicas t SET serie_codigo=s.codigo
FROM sgtca.series_academicas s
WHERE NOT t.legado AND t.serie_codigo IS NULL AND t.codigo='SERIE-'||s.codigo
  AND NOT EXISTS (SELECT 1 FROM sgtca.turmas_academicas x
                  WHERE x.id_ciclo=t.id_ciclo AND x.serie_codigo=s.codigo);

CREATE OR REPLACE VIEW sgtca._turmas_vigentes_114 AS
SELECT t.id,t.id_ciclo,t.id_etapa,t.serie_codigo,t.codigo,t.nome
FROM sgtca.turmas_academicas t
JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo
JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade
WHERE t.ativa AND NOT t.legado AND NOT c.legado AND e.ativa AND u.ativa
  AND (statement_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN c.inicia_em AND c.termina_em;
ALTER VIEW sgtca._turmas_vigentes_114 OWNER TO sgtca_owner;
REVOKE ALL ON sgtca._turmas_vigentes_114 FROM PUBLIC,anon,authenticated,service_role,sgtca_api;

CREATE OR REPLACE FUNCTION sgtca._exigir_turma_vigente_114(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM t.id
    FROM sgtca.turmas_academicas t
    JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
    JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade
    WHERE t.id=p_id FOR SHARE OF t,c,e,u;
    IF NOT EXISTS (SELECT 1 FROM sgtca._turmas_vigentes_114 WHERE id=p_id) THEN
        RAISE EXCEPTION 'TURMAS_NAO_VIGENTE';
    END IF;
END $$;

-- Serializa novas matrículas por pessoa e verifica a unicidade no ciclo mesmo para RPCs anteriores.
-- Os vínculos legados e históricos ficam como estavam; inconsistências antigas não são corrigidas por inferência.
CREATE OR REPLACE FUNCTION sgtca._validar_matricula_114() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ciclo uuid;
BEGIN
    IF NEW.legado OR NEW.fim_em IS NOT NULL THEN RETURN NEW; END IF;
    IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||NEW.id_aluno::text,0)) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    PERFORM id FROM public.usuarios WHERE id=NEW.id_aluno AND ativo IS TRUE AND funcao::text='aluno' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ALUNO_INVALIDO'; END IF;
    SELECT id_ciclo INTO v_ciclo FROM sgtca.turmas_academicas WHERE id=NEW.id_turma AND ativa FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    IF EXISTS (
        SELECT 1 FROM sgtca.vinculos_alunos_turmas v
        JOIN sgtca.turmas_academicas t ON t.id=v.id_turma
        WHERE v.id_aluno=NEW.id_aluno AND v.id<>NEW.id AND v.fim_em IS NULL AND t.id_ciclo=v_ciclo
    ) THEN RAISE EXCEPTION 'TURMAS_MATRICULA_EXISTENTE'; END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS validar_matricula_114 ON sgtca.vinculos_alunos_turmas;
CREATE TRIGGER validar_matricula_114 BEFORE INSERT OR UPDATE OF id_aluno,id_turma,fim_em
    ON sgtca.vinculos_alunos_turmas FOR EACH ROW EXECUTE FUNCTION sgtca._validar_matricula_114();

CREATE OR REPLACE FUNCTION sgtca.turmas_autorizar_114() RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    SELECT sgtca._exigir_gestao_contas_066(NULL,NULL)
$$;

CREATE OR REPLACE FUNCTION sgtca.turmas_listar_114() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    RETURN jsonb_build_object(
        'ciclos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'nome',nome,'ano',extract(year FROM inicia_em)::integer,
            'inicio_em',inicia_em,'termino_em',termina_em,'vigente',
            (statement_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN inicia_em AND termina_em)
            ORDER BY inicia_em DESC,nome), '[]'::jsonb) FROM sgtca.ciclos_academicos WHERE NOT legado),
        'series', (SELECT jsonb_agg(to_jsonb(s) ORDER BY ordem) FROM sgtca.series_academicas s),
        'etapas', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'id_unidade',e.id_unidade)
            ORDER BY e.nome,e.id), '[]'::jsonb) FROM sgtca.etapas_academicas e
            JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade WHERE e.ativa AND u.ativa),
        'turmas', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'id_ciclo',t.id_ciclo,'id_etapa',t.id_etapa,
            'serie_codigo',t.serie_codigo,'codigo',t.codigo,'nome',t.nome,'ativa',t.ativa,'vigente',
            EXISTS (SELECT 1 FROM sgtca._turmas_vigentes_114 w WHERE w.id=t.id),'total_alunos',
            (SELECT count(*) FROM sgtca.vinculos_alunos_turmas v WHERE v.id_turma=t.id AND v.fim_em IS NULL))
            ORDER BY s.ordem NULLS LAST,t.nome,t.id), '[]'::jsonb)
            FROM sgtca.turmas_academicas t LEFT JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo WHERE NOT t.legado)
    );
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_detalhar_114(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t sgtca.turmas_academicas%ROWTYPE;
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    SELECT * INTO t FROM sgtca.turmas_academicas WHERE id=p_id AND NOT legado;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    RETURN jsonb_build_object('id',t.id,'id_ciclo',t.id_ciclo,'id_etapa',t.id_etapa,'serie_codigo',t.serie_codigo,
        'codigo',t.codigo,'nome',t.nome,'ativa',t.ativa,
        'vigente',EXISTS (SELECT 1 FROM sgtca._turmas_vigentes_114 WHERE id=t.id),
        'alunos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'nome',u.nome,'ativo',u.ativo,'id_vinculo',v.id)
            ORDER BY u.nome,u.id),'[]'::jsonb)
            FROM sgtca.vinculos_alunos_turmas v JOIN public.usuarios u ON u.id=v.id_aluno
            WHERE v.id_turma=p_id AND v.fim_em IS NULL),
        'alunos_disponiveis', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'nome',a.nome)
            ORDER BY a.nome,a.id),'[]'::jsonb) FROM (
            SELECT u.id,u.nome FROM public.usuarios u
            WHERE u.ativo IS TRUE AND u.funcao::text='aluno'
              AND EXISTS (SELECT 1 FROM sgtca._turmas_vigentes_114 WHERE id=t.id)
              AND NOT EXISTS (SELECT 1 FROM sgtca.vinculos_alunos_turmas v
                JOIN sgtca.turmas_academicas x ON x.id=v.id_turma
                WHERE v.id_aluno=u.id AND v.fim_em IS NULL AND x.id_ciclo=t.id_ciclo)
            ORDER BY u.nome,u.id LIMIT 500) a)
    );
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_criar_ciclo_114(p_ano integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_id uuid;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF p_ano IS NULL OR p_ano NOT BETWEEN 2000 AND 2100 THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:ciclo:'||p_ano::text,0));
    SELECT id INTO v_id FROM sgtca.ciclos_academicos
    WHERE NOT legado AND extract(year FROM inicia_em)=p_ano
    ORDER BY (codigo='CICLO-'||p_ano) DESC,id LIMIT 1;
    IF FOUND THEN RETURN jsonb_build_object('id',v_id); END IF;
    INSERT INTO sgtca.ciclos_academicos(codigo,nome,inicia_em,termina_em)
    VALUES ('CICLO-'||p_ano,'Ano letivo '||p_ano,make_date(p_ano,1,1),make_date(p_ano,12,31))
    ON CONFLICT (codigo) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN
        SELECT id INTO v_id FROM sgtca.ciclos_academicos WHERE codigo='CICLO-'||p_ano AND NOT legado;
        IF v_id IS NULL THEN RAISE EXCEPTION 'TURMAS_CONFLITO'; END IF;
    ELSE
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.ciclo_criado','ciclo',v_id,jsonb_build_object('ano',p_ano));
    END IF;
    RETURN jsonb_build_object('id',v_id);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_criar_114(p_ciclo uuid,p_etapa uuid,p_serie text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_id uuid; v_nome text;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    SELECT nome INTO v_nome FROM sgtca.series_academicas WHERE codigo=p_serie;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    PERFORM id FROM sgtca.ciclos_academicos WHERE id=p_ciclo AND NOT legado FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    PERFORM e.id FROM sgtca.etapas_academicas e JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade
    WHERE e.id=p_etapa AND e.ativa AND u.ativa FOR SHARE OF e,u;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    INSERT INTO sgtca.turmas_academicas AS t(id_ciclo,id_etapa,serie_codigo,codigo,nome)
    VALUES (p_ciclo,p_etapa,p_serie,'SERIE-'||p_serie,v_nome)
    ON CONFLICT (id_ciclo,serie_codigo) WHERE serie_codigo IS NOT NULL DO UPDATE SET ativa=true
    WHERE NOT t.ativa AND NOT t.legado AND t.id_etapa=excluded.id_etapa
    RETURNING id INTO v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_CONFLITO'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_ativada','turma',v_id,
        jsonb_build_object('id_ciclo',p_ciclo,'id_etapa',p_etapa,'serie',p_serie));
    RETURN jsonb_build_object('id',v_id);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_classificar_114(p_id uuid,p_serie text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF NOT EXISTS (SELECT 1 FROM sgtca.series_academicas WHERE codigo=p_serie) THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    UPDATE sgtca.turmas_academicas SET serie_codigo=p_serie
    WHERE id=p_id AND NOT legado AND ativa AND serie_codigo IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_CONFLITO'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_classificada','turma',p_id,jsonb_build_object('serie',p_serie));
    RETURN jsonb_build_object('id',p_id);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_ordenar_114(p_series text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF cardinality(p_series) IS DISTINCT FROM 5 OR
        (SELECT count(DISTINCT s.codigo) FROM sgtca.series_academicas s WHERE s.codigo=ANY(p_series))<>5 THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    PERFORM codigo FROM sgtca.series_academicas ORDER BY codigo FOR UPDATE;
    UPDATE sgtca.series_academicas s SET ordem=r.pos
    FROM unnest(p_series) WITH ORDINALITY r(codigo,pos) WHERE r.codigo=s.codigo;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.series_ordenadas','serie',NULL,jsonb_build_object('series',p_series));
    RETURN jsonb_build_object('series',p_series);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_arquivar_114(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_ativa boolean;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    SELECT ativa INTO v_ativa FROM sgtca.turmas_academicas WHERE id=p_id AND NOT legado FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    IF EXISTS (SELECT 1 FROM sgtca.vinculos_alunos_turmas WHERE id_turma=p_id AND fim_em IS NULL) THEN
        RAISE EXCEPTION 'TURMAS_COM_ALUNOS';
    END IF;
    IF EXISTS (
        SELECT 1 FROM sgtca.elegibilidades_campanhas e JOIN sgtca.campanhas_academicas c ON c.id=e.id_campanha
        -- Uma campanha aberta/agendada pode ter a janela prorrogada até ser encerrada formalmente.
        WHERE e.id_turma=p_id AND c.estado IN ('rascunho','agendada','aberta')
    ) THEN RAISE EXCEPTION 'TURMAS_COM_CAMPANHA'; END IF;
    IF v_ativa THEN
        UPDATE sgtca.turmas_academicas SET ativa=false WHERE id=p_id;
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_arquivada','turma',p_id,'{}'::jsonb);
    END IF;
    RETURN jsonb_build_object('id',p_id,'ativa',false);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_matricular_114(p_id uuid,p_aluno uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_vinculo uuid;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    PERFORM sgtca._exigir_turma_vigente_114(p_id);
    IF p_aluno IS NULL THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    INSERT INTO sgtca.vinculos_alunos_turmas(id_turma,id_aluno) VALUES (p_id,p_aluno) RETURNING id INTO v_vinculo;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.aluno_vinculado','vinculo_aluno_turma',v_vinculo,
        jsonb_build_object('id_turma',p_id,'id_aluno',p_aluno));
    RETURN jsonb_build_object('id',v_vinculo);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_trocar_114(p_id uuid,p_aluno uuid,p_destino uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_vinculo uuid; v_novo uuid; v_agora timestamptz;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF p_id IS NULL OR p_aluno IS NULL OR p_destino IS NULL OR p_id=p_destino THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    PERFORM sgtca._exigir_turma_vigente_114(least(p_id,p_destino));
    PERFORM sgtca._exigir_turma_vigente_114(greatest(p_id,p_destino));
    IF NOT EXISTS (SELECT 1 FROM sgtca._turmas_vigentes_114 a JOIN sgtca._turmas_vigentes_114 b ON a.id_ciclo=b.id_ciclo
        WHERE a.id=p_id AND b.id=p_destino) THEN RAISE EXCEPTION 'TURMAS_DESTINO_INVALIDO'; END IF;
    IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||p_aluno::text,0)) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    SELECT id INTO v_vinculo FROM sgtca.vinculos_alunos_turmas
    WHERE id_aluno=p_aluno AND id_turma=p_id AND fim_em IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
    v_agora := clock_timestamp();
    UPDATE sgtca.vinculos_alunos_turmas SET fim_em=v_agora WHERE id=v_vinculo AND inicio_em<v_agora;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
    INSERT INTO sgtca.vinculos_alunos_turmas(id_turma,id_aluno,inicio_em) VALUES (p_destino,p_aluno,v_agora)
    RETURNING id INTO v_novo;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_trocada','vinculo_aluno_turma',v_vinculo,
        jsonb_build_object('id_origem',p_id,'id_destino',p_destino,'id_vinculo_destino',v_novo,'id_aluno',p_aluno));
    RETURN jsonb_build_object('id',v_novo);
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_passagem_114(p_id uuid,p_ciclo uuid,p_alunos jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_origem record; v_destino record; r record; v_vinculo uuid; v_novo uuid; v_agora timestamptz;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF jsonb_typeof(p_alunos) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    IF jsonb_array_length(p_alunos) NOT BETWEEN 1 AND 500 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_alunos) a
        WHERE jsonb_typeof(a) IS DISTINCT FROM 'object'
    ) THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    -- Mantém a ordem de progressão estável até o commit e serializa a lista de origem com inclusões/trocas.
    PERFORM codigo FROM sgtca.series_academicas ORDER BY codigo FOR SHARE;
    SELECT t.id,t.id_ciclo,t.id_etapa,s.ordem,c.inicia_em,e.id_unidade INTO v_origem
    FROM sgtca.turmas_academicas t JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo
    JOIN sgtca.ciclos_academicos c ON c.id=t.id_ciclo
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
    WHERE t.id=p_id AND t.ativa AND NOT t.legado AND NOT c.legado FOR UPDATE OF t;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    PERFORM id FROM sgtca.ciclos_academicos
    WHERE id=p_ciclo AND NOT legado AND extract(year FROM inicia_em)=extract(year FROM v_origem.inicia_em)+1 FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_DESTINO_INVALIDO'; END IF;
    IF (SELECT count(DISTINCT a.id_aluno) FROM jsonb_to_recordset(p_alunos) a(id_aluno uuid))
          <> jsonb_array_length(p_alunos)
       OR (SELECT count(*) FROM sgtca.vinculos_alunos_turmas WHERE id_turma=p_id AND fim_em IS NULL)
          <> jsonb_array_length(p_alunos) THEN
        RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA';
    END IF;
    v_agora := clock_timestamp();
    FOR r IN SELECT * FROM jsonb_to_recordset(p_alunos) a(id_aluno uuid, resultado text, id_turma_destino uuid)
        ORDER BY id_aluno LOOP
        IF r.resultado IS NULL OR r.resultado NOT IN ('avanco','repetencia','saida','conclusao')
            OR (r.resultado='conclusao' AND v_origem.ordem<>5)
            OR ((r.resultado IN ('saida','conclusao')) IS DISTINCT FROM (r.id_turma_destino IS NULL)) THEN
            RAISE EXCEPTION 'TURMAS_DESTINO_INVALIDO';
        END IF;
        IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||r.id_aluno::text,0)) THEN
            RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
        END IF;
        PERFORM id FROM public.usuarios
        WHERE id=r.id_aluno AND funcao::text='aluno'
          AND (r.id_turma_destino IS NULL OR ativo IS TRUE)
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_ALUNO_INVALIDO'; END IF;

        UPDATE sgtca.vinculos_alunos_turmas SET fim_em=v_agora
        WHERE id_aluno=r.id_aluno AND id_turma=p_id AND fim_em IS NULL AND inicio_em<v_agora
        RETURNING id INTO v_vinculo;
        IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
        v_novo := NULL;
        IF r.id_turma_destino IS NOT NULL THEN
            SELECT t.id,s.ordem INTO v_destino
            FROM sgtca.turmas_academicas t JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo
            JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade
            WHERE t.id=r.id_turma_destino AND t.id_ciclo=p_ciclo AND t.ativa AND NOT t.legado
              AND e.ativa AND u.ativa AND e.id_unidade=v_origem.id_unidade FOR SHARE OF t,e,u;
            IF NOT FOUND OR v_destino.ordem<>v_origem.ordem+(CASE WHEN r.resultado='avanco' THEN 1 ELSE 0 END) THEN
                RAISE EXCEPTION 'TURMAS_DESTINO_INVALIDO';
            END IF;
            INSERT INTO sgtca.vinculos_alunos_turmas(id_turma,id_aluno,inicio_em)
            VALUES (r.id_turma_destino,r.id_aluno,v_agora) RETURNING id INTO v_novo;
        ELSE
            -- Uma matrícula paralela em outro ciclo precisa ser conciliada antes de encerrar o acesso.
            IF EXISTS (SELECT 1 FROM sgtca.vinculos_alunos_turmas v JOIN sgtca.turmas_academicas t ON t.id=v.id_turma
                       WHERE v.id_aluno=r.id_aluno AND v.fim_em IS NULL AND NOT t.legado
                         AND t.id_ciclo<>v_origem.id_ciclo) THEN
                RAISE EXCEPTION 'TURMAS_MATRICULA_EXISTENTE';
            END IF;
            PERFORM sgtca.alterar_situacao_conta(r.id_aluno,false,
                CASE WHEN r.resultado='conclusao' THEN 'Finalizou o percurso na escola.' ELSE 'Saiu da escola.' END);
        END IF;
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_aluno','vinculo_aluno_turma',v_vinculo,
            jsonb_build_object('id_aluno',r.id_aluno,'resultado',r.resultado,'id_turma_origem',p_id,
                'id_turma_destino',r.id_turma_destino,'id_vinculo_destino',v_novo,'id_ciclo_destino',p_ciclo));
    END LOOP;
    RETURN jsonb_build_object('total',jsonb_array_length(p_alunos));
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'sgtca._exigir_turma_vigente_114(uuid)'::regprocedure,
        'sgtca._validar_matricula_114()'::regprocedure,
        'sgtca.turmas_autorizar_114()'::regprocedure,
        'sgtca.turmas_listar_114()'::regprocedure,
        'sgtca.turmas_detalhar_114(uuid)'::regprocedure,
        'sgtca.turmas_criar_ciclo_114(integer)'::regprocedure,
        'sgtca.turmas_criar_114(uuid,uuid,text)'::regprocedure,
        'sgtca.turmas_classificar_114(uuid,text)'::regprocedure,
        'sgtca.turmas_ordenar_114(text[])'::regprocedure,
        'sgtca.turmas_arquivar_114(uuid)'::regprocedure,
        'sgtca.turmas_matricular_114(uuid,uuid)'::regprocedure,
        'sgtca.turmas_trocar_114(uuid,uuid,uuid)'::regprocedure,
        'sgtca.turmas_passagem_114(uuid,uuid,jsonb)'::regprocedure
    ] LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api',f);
        IF f::text LIKE 'sgtca.turmas_%' THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f);
        END IF;
    END LOOP;
END $$;

COMMIT;

