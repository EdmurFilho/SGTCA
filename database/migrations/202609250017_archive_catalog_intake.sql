-- P5: catalogação interna de trabalhos históricos; sem publicação ou arquivo.
BEGIN;

INSERT INTO sgtca.permissoes(codigo, descricao)
VALUES ('repositorio.catalogo.gerenciar', 'Cadastrar e revisar metadados privados do acervo histórico.')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo, permissao_codigo)
VALUES ('coordenacao', 'repositorio.catalogo.gerenciar')
ON CONFLICT DO NOTHING;

ALTER TABLE sgtca.itens_acervo
    ADD COLUMN autores_registro TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN orientador_registro TEXT;
ALTER TABLE sgtca.itens_acervo ADD CONSTRAINT chk_acervo_autores_registro
    CHECK (cardinality(autores_registro) <= 20 AND array_position(autores_registro, NULL) IS NULL);
ALTER TABLE sgtca.itens_acervo ADD CONSTRAINT chk_acervo_orientador_registro
    CHECK (orientador_registro IS NULL OR char_length(btrim(orientador_registro)) BETWEEN 2 AND 180);

CREATE FUNCTION sgtca._resumo_rascunho_acervo(p_item sgtca.itens_acervo)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object(
        'id', p_item.id, 'origin', p_item.origem, 'originRef', p_item.referencia_origem,
        'title', p_item.titulo, 'theme', p_item.tema, 'abstract', p_item.resumo,
        'keywords', p_item.palavras_chave, 'year', p_item.ano, 'area', p_item.area,
        'authors', p_item.autores_registro, 'advisor', p_item.orientador_registro,
        'state', p_item.estado, 'createdAt', p_item.criado_em, 'updatedAt', p_item.atualizado_em
    );
$$;

CREATE FUNCTION sgtca._validar_dados_rascunho_acervo(p_dados JSONB)
RETURNS VOID LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_chave TEXT;
BEGIN
    IF jsonb_typeof(p_dados) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS';
    END IF;
    FOR v_chave IN SELECT jsonb_object_keys(p_dados) LOOP
        IF v_chave <> ALL(ARRAY['origin','originRef','title','theme','abstract','keywords','year','area','authors','advisor']) THEN
            RAISE EXCEPTION 'SGTCA_ACERVO_CAMPO_PROIBIDO';
        END IF;
    END LOOP;
    IF p_dados->>'origin' IS DISTINCT FROM 'historico'
       OR nullif(btrim(p_dados->>'originRef'), '') IS NULL
       OR char_length(btrim(p_dados->>'originRef')) > 180
       OR char_length(btrim(p_dados->>'title')) NOT BETWEEN 3 AND 300
       OR char_length(btrim(p_dados->>'theme')) NOT BETWEEN 3 AND 300
       OR p_dados->>'year' !~ '^[0-9]{4}$'
       OR (p_dados->>'year')::integer NOT BETWEEN 1900 AND 2100
       OR (p_dados ? 'abstract' AND p_dados->'abstract' <> 'null'::jsonb
           AND char_length(btrim(p_dados->>'abstract')) NOT BETWEEN 10 AND 5000)
       OR (p_dados ? 'area' AND p_dados->'area' <> 'null'::jsonb
           AND char_length(btrim(p_dados->>'area')) NOT BETWEEN 2 AND 120)
       OR (p_dados ? 'advisor' AND p_dados->'advisor' <> 'null'::jsonb
           AND char_length(btrim(p_dados->>'advisor')) NOT BETWEEN 2 AND 180)
       OR (p_dados ? 'keywords' AND jsonb_typeof(p_dados->'keywords') IS DISTINCT FROM 'array')
       OR (p_dados ? 'authors' AND jsonb_typeof(p_dados->'authors') IS DISTINCT FROM 'array')
       OR jsonb_array_length(COALESCE(p_dados->'keywords','[]'::jsonb)) > 20
       OR jsonb_array_length(COALESCE(p_dados->'authors','[]'::jsonb)) > 20
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_dados->'keywords','[]'::jsonb)) x
                  WHERE jsonb_typeof(x) <> 'string' OR char_length(btrim(x #>> '{}')) NOT BETWEEN 2 AND 100)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_dados->'authors','[]'::jsonb)) x
                  WHERE jsonb_typeof(x) <> 'string' OR char_length(btrim(x #>> '{}')) NOT BETWEEN 2 AND 180)
    THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
END $$;

CREATE FUNCTION sgtca.criar_rascunho_acervo(p_dados JSONB)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_item sgtca.itens_acervo;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
    PERFORM sgtca._validar_dados_rascunho_acervo(p_dados);
    INSERT INTO sgtca.itens_acervo(
        origem, referencia_origem, titulo, tema, resumo, palavras_chave, ano, area,
        autores_registro, orientador_registro
    ) VALUES (
        'historico', btrim(p_dados->>'originRef'), btrim(p_dados->>'title'), btrim(p_dados->>'theme'),
        nullif(btrim(p_dados->>'abstract'), ''),
        ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'keywords','[]'::jsonb)) x),
        (p_dados->>'year')::integer, nullif(btrim(p_dados->>'area'), ''),
        ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'authors','[]'::jsonb)) x),
        nullif(btrim(p_dados->>'advisor'), '')
    ) RETURNING * INTO v_item;
    PERFORM sgtca._registrar_evento(v_ator, 'acervo.rascunho_criado', 'item_acervo', v_item.id,
        jsonb_build_object('origem', 'historico', 'referencia_registrada', TRUE));
    RETURN sgtca._resumo_rascunho_acervo(v_item);
END $$;

CREATE FUNCTION sgtca.atualizar_rascunho_acervo(p_id UUID, p_dados JSONB)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_item sgtca.itens_acervo;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
    PERFORM sgtca._validar_dados_rascunho_acervo(p_dados);
    SELECT * INTO v_item FROM sgtca.itens_acervo WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    IF v_item.estado <> 'rascunho' OR v_item.origem <> 'historico' THEN
        RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO';
    END IF;
    IF v_item.referencia_origem IS DISTINCT FROM btrim(p_dados->>'originRef') THEN
        RAISE EXCEPTION 'SGTCA_ACERVO_REFERENCIA_IMUTAVEL';
    END IF;
    UPDATE sgtca.itens_acervo SET
        referencia_origem = btrim(p_dados->>'originRef'),
        titulo = btrim(p_dados->>'title'), tema = btrim(p_dados->>'theme'),
        resumo = nullif(btrim(p_dados->>'abstract'), ''),
        palavras_chave = ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'keywords','[]'::jsonb)) x),
        ano = (p_dados->>'year')::integer, area = nullif(btrim(p_dados->>'area'), ''),
        autores_registro = ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'authors','[]'::jsonb)) x),
        orientador_registro = nullif(btrim(p_dados->>'advisor'), ''), atualizado_em = clock_timestamp()
    WHERE id = p_id RETURNING * INTO v_item;
    PERFORM sgtca._registrar_evento(v_ator, 'acervo.rascunho_editado', 'item_acervo', v_item.id,
        jsonb_build_object('origem', 'historico', 'referencia_registrada', TRUE));
    RETURN sgtca._resumo_rascunho_acervo(v_item);
END $$;

CREATE FUNCTION sgtca.listar_rascunhos_acervo(p_pagina INTEGER DEFAULT 1)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_total BIGINT; v_itens JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
    IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000 THEN
        RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO';
    END IF;
    SELECT count(*) INTO v_total FROM sgtca.itens_acervo WHERE estado = 'rascunho' AND origem = 'historico';
    SELECT coalesce(jsonb_agg(sgtca._resumo_rascunho_acervo(x) ORDER BY x.criado_em DESC, x.id DESC), '[]'::jsonb)
    INTO v_itens FROM (
        SELECT * FROM sgtca.itens_acervo WHERE estado = 'rascunho' AND origem = 'historico'
        ORDER BY criado_em DESC, id DESC LIMIT 20 OFFSET (p_pagina - 1) * 20
    ) x;
    RETURN jsonb_build_object('items', v_itens, 'page', p_pagina,
        'totalPages', ceil(v_total::numeric / 20)::integer, 'total', v_total);
END $$;

ALTER FUNCTION sgtca._resumo_rascunho_acervo(sgtca.itens_acervo) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._validar_dados_rascunho_acervo(JSONB) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_rascunho_acervo(JSONB) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.atualizar_rascunho_acervo(UUID, JSONB) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_rascunhos_acervo(INTEGER) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._resumo_rascunho_acervo(sgtca.itens_acervo),
    sgtca._validar_dados_rascunho_acervo(JSONB), sgtca.criar_rascunho_acervo(JSONB),
    sgtca.atualizar_rascunho_acervo(UUID, JSONB), sgtca.listar_rascunhos_acervo(INTEGER)
    FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_rascunho_acervo(JSONB),
    sgtca.atualizar_rascunho_acervo(UUID, JSONB),
    sgtca.listar_rascunhos_acervo(INTEGER) TO sgtca_api;
COMMIT;
