-- Busca privada do inventário histórico. Não altera a pesquisa pública.
BEGIN;

CREATE INDEX idx_acervo_rascunho_busca ON sgtca.itens_acervo USING gin (
    pg_catalog.to_tsvector('simple'::regconfig, titulo || ' ' || tema || ' ' || coalesce(referencia_origem, ''))
) WHERE estado = 'rascunho' AND origem = 'historico';
CREATE INDEX idx_acervo_rascunho_ano_area ON sgtca.itens_acervo
    (ano, area, criado_em DESC, id DESC)
    WHERE estado = 'rascunho' AND origem = 'historico';

CREATE FUNCTION sgtca.pesquisar_rascunhos_acervo(
    p_busca TEXT DEFAULT NULL, p_pagina INTEGER DEFAULT 1,
    p_area TEXT DEFAULT NULL, p_ano INTEGER DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_ator UUID;
    v_busca TEXT := nullif(btrim(p_busca), '');
    v_area TEXT := nullif(btrim(p_area), '');
    v_total BIGINT;
    v_items JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
    IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000
       OR (v_busca IS NOT NULL AND char_length(v_busca) > 120)
       OR (v_area IS NOT NULL AND char_length(v_area) > 120)
       OR (p_ano IS NOT NULL AND p_ano NOT BETWEEN 1900 AND 2100) THEN
        RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO';
    END IF;

    SELECT count(*) INTO v_total FROM sgtca.itens_acervo a
    WHERE a.estado = 'rascunho' AND a.origem = 'historico'
      AND (v_area IS NULL OR a.area = v_area)
      AND (p_ano IS NULL OR a.ano = p_ano)
      AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig,
          a.titulo || ' ' || a.tema || ' ' || coalesce(a.referencia_origem, ''))
          @@ pg_catalog.plainto_tsquery('simple'::regconfig, v_busca));
    SELECT coalesce(jsonb_agg(sgtca._resumo_rascunho_acervo(x)
        ORDER BY x.criado_em DESC, x.id DESC), '[]'::jsonb) INTO v_items
    FROM (
        SELECT * FROM sgtca.itens_acervo a
        WHERE a.estado = 'rascunho' AND a.origem = 'historico'
          AND (v_area IS NULL OR a.area = v_area)
          AND (p_ano IS NULL OR a.ano = p_ano)
          AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig,
              a.titulo || ' ' || a.tema || ' ' || coalesce(a.referencia_origem, ''))
              @@ pg_catalog.plainto_tsquery('simple'::regconfig, v_busca))
        ORDER BY a.criado_em DESC, a.id DESC LIMIT 20 OFFSET (p_pagina - 1) * 20
    ) x;
    RETURN jsonb_build_object('items', v_items, 'page', p_pagina,
        'totalPages', ceil(v_total::numeric / 20)::integer, 'total', v_total);
END $$;

ALTER FUNCTION sgtca.pesquisar_rascunhos_acervo(TEXT, INTEGER, TEXT, INTEGER) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.pesquisar_rascunhos_acervo(TEXT, INTEGER, TEXT, INTEGER)
    FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.pesquisar_rascunhos_acervo(TEXT, INTEGER, TEXT, INTEGER) TO sgtca_api;
COMMENT ON FUNCTION sgtca.pesquisar_rascunhos_acervo(TEXT, INTEGER, TEXT, INTEGER) IS
    'Pesquisa privada e paginada de metadados de rascunhos históricos, sujeita à permissão de gestão do catálogo.';
COMMIT;
