-- SGTCA P5: acervo institucional separado do workspace privado.
-- Aplicar após 015. Esta migração não importa nem publica documentos automaticamente.
BEGIN;

DO $$ BEGIN
    IF to_regclass('sgtca.permissoes') IS NULL
       OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique 008 antes do acervo';
    END IF;
END $$;

CREATE TABLE sgtca.itens_acervo (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    origem TEXT NOT NULL CHECK (origem IN ('historico', 'sgtca')),
    referencia_origem TEXT,
    titulo TEXT NOT NULL CHECK (char_length(btrim(titulo)) BETWEEN 3 AND 300),
    tema TEXT NOT NULL CHECK (char_length(btrim(tema)) BETWEEN 3 AND 300),
    resumo TEXT CHECK (resumo IS NULL OR char_length(btrim(resumo)) BETWEEN 10 AND 5000),
    palavras_chave TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
        CHECK (cardinality(palavras_chave) <= 20),
    ano INTEGER NOT NULL CHECK (ano BETWEEN 1900 AND 2100),
    area TEXT CHECK (area IS NULL OR char_length(btrim(area)) BETWEEN 2 AND 120),
    autores_publicos TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
        CHECK (cardinality(autores_publicos) <= 20),
    orientador_publico TEXT CHECK (orientador_publico IS NULL OR char_length(btrim(orientador_publico)) BETWEEN 2 AND 180),
    autoria_liberada BOOLEAN NOT NULL DEFAULT FALSE,
    estado TEXT NOT NULL DEFAULT 'rascunho' CHECK (estado IN ('rascunho', 'publicado', 'retirado')),
    aprovado_em TIMESTAMPTZ,
    concluido_em TIMESTAMPTZ,
    publicavel_decisao_em TIMESTAMPTZ,
    decisao_fundamento TEXT CHECK (decisao_fundamento IS NULL OR char_length(btrim(decisao_fundamento)) BETWEEN 10 AND 1000),
    arquivo_inspecionado_em TIMESTAMPTZ,
    chave_arquivo_privado TEXT UNIQUE CHECK (chave_arquivo_privado IS NULL OR char_length(chave_arquivo_privado) BETWEEN 10 AND 500),
    sha256_arquivo TEXT CHECK (sha256_arquivo IS NULL OR sha256_arquivo ~ '^[0-9a-f]{64}$'),
    tipo_arquivo TEXT CHECK (tipo_arquivo IS NULL OR tipo_arquivo = 'application/pdf'),
    publicado_em TIMESTAMPTZ,
    retirado_em TIMESTAMPTZ,
    motivo_retirada TEXT CHECK (motivo_retirada IS NULL OR char_length(btrim(motivo_retirada)) BETWEEN 10 AND 1000),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    atualizado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_acervo_autoria CHECK (
        (cardinality(autores_publicos) = 0 AND orientador_publico IS NULL)
        OR autoria_liberada IS TRUE
    ),
    CONSTRAINT chk_acervo_publicacao CHECK (
        estado = 'rascunho' AND publicado_em IS NULL AND retirado_em IS NULL
        OR estado = 'publicado' AND publicado_em IS NOT NULL AND retirado_em IS NULL
           AND aprovado_em IS NOT NULL AND concluido_em IS NOT NULL
           AND publicavel_decisao_em IS NOT NULL AND decisao_fundamento IS NOT NULL
           AND arquivo_inspecionado_em IS NOT NULL AND chave_arquivo_privado IS NOT NULL
           AND sha256_arquivo IS NOT NULL AND tipo_arquivo IS NOT NULL
           AND tipo_arquivo = 'application/pdf'
        OR estado = 'retirado' AND publicado_em IS NOT NULL AND retirado_em IS NOT NULL
           AND motivo_retirada IS NOT NULL
    )
);

CREATE UNIQUE INDEX uq_acervo_origem_ref ON sgtca.itens_acervo (origem, referencia_origem)
    WHERE referencia_origem IS NOT NULL;
CREATE INDEX idx_acervo_publicado_ano ON sgtca.itens_acervo (ano DESC, publicado_em DESC, id)
    WHERE estado = 'publicado';
CREATE INDEX idx_acervo_publicado_area ON sgtca.itens_acervo (area, ano DESC, publicado_em DESC)
    WHERE estado = 'publicado';
CREATE INDEX idx_acervo_busca ON sgtca.itens_acervo USING gin (
    pg_catalog.to_tsvector('simple'::regconfig, titulo || ' ' || tema)
) WHERE estado = 'publicado';

ALTER TABLE sgtca.itens_acervo OWNER TO sgtca_owner;
ALTER TABLE sgtca.itens_acervo ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.itens_acervo FORCE ROW LEVEL SECURITY;
CREATE POLICY dono_controlado ON sgtca.itens_acervo FOR ALL TO sgtca_owner
    USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.itens_acervo FROM PUBLIC, anon, authenticated, service_role, sgtca_api;

-- Apenas metadados publicáveis saem destas funções. A chave privada do objeto,
-- fundamento interno e dados de revisão nunca integram a resposta.
CREATE FUNCTION sgtca.pesquisar_acervo(
    p_busca TEXT DEFAULT NULL, p_pagina INTEGER DEFAULT 1,
    p_area TEXT DEFAULT NULL, p_ano INTEGER DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_ator UUID;
    v_busca TEXT := NULLIF(btrim(p_busca), '');
    v_area TEXT := NULLIF(btrim(p_area), '');
    v_total BIGINT;
    v_items JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.publicado.consultar');
    IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000
       OR (v_busca IS NOT NULL AND char_length(v_busca) > 120)
       OR (v_area IS NOT NULL AND char_length(v_area) > 120)
       OR (p_ano IS NOT NULL AND p_ano NOT BETWEEN 1900 AND 2100) THEN
        RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO';
    END IF;
    SELECT count(*) INTO v_total FROM sgtca.itens_acervo a
    WHERE a.estado = 'publicado'
      AND (v_area IS NULL OR a.area = v_area)
      AND (p_ano IS NULL OR a.ano = p_ano)
      AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig, a.titulo || ' ' || a.tema)
           @@ pg_catalog.plainto_tsquery('simple'::regconfig, v_busca));
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.titulo, 'theme', x.tema, 'abstract', x.resumo,
        'keywords', x.palavras_chave, 'year', x.ano, 'area', x.area,
        'authors', x.autores_publicos, 'advisor', x.orientador_publico
    ) ORDER BY x.ano DESC, x.publicado_em DESC, x.id), '[]'::jsonb) INTO v_items
    FROM (SELECT a.id, a.titulo, a.tema, a.resumo, a.palavras_chave,
                 a.ano, a.area, a.autores_publicos, a.orientador_publico, a.publicado_em
          FROM sgtca.itens_acervo a
          WHERE a.estado = 'publicado'
            AND (v_area IS NULL OR a.area = v_area)
            AND (p_ano IS NULL OR a.ano = p_ano)
            AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig, a.titulo || ' ' || a.tema)
                 @@ pg_catalog.plainto_tsquery('simple'::regconfig, v_busca))
          ORDER BY a.ano DESC, a.publicado_em DESC, a.id
          LIMIT 20 OFFSET (p_pagina - 1) * 20) x;
    RETURN jsonb_build_object('items', v_items, 'page', p_pagina,
        'totalPages', ceil(v_total::numeric / 20)::integer, 'total', v_total);
END $$;

CREATE FUNCTION sgtca.consultar_item_acervo(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_resultado JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.publicado.consultar');
    IF p_id IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    SELECT jsonb_build_object(
        'id', a.id, 'title', a.titulo, 'theme', a.tema, 'abstract', a.resumo,
        'keywords', a.palavras_chave, 'year', a.ano, 'area', a.area,
        'authors', a.autores_publicos, 'advisor', a.orientador_publico
    ) INTO v_resultado
    FROM sgtca.itens_acervo a WHERE a.id = p_id AND a.estado = 'publicado';
    IF v_resultado IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    RETURN v_resultado;
END $$;

ALTER FUNCTION sgtca.pesquisar_acervo(TEXT, INTEGER, TEXT, INTEGER) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_item_acervo(UUID) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.pesquisar_acervo(TEXT, INTEGER, TEXT, INTEGER),
    sgtca.consultar_item_acervo(UUID) FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.pesquisar_acervo(TEXT, INTEGER, TEXT, INTEGER),
    sgtca.consultar_item_acervo(UUID) TO sgtca_api;

COMMENT ON TABLE sgtca.itens_acervo IS
    'Acervo separado do projeto privado; importação histórica não requer projeto SGTCA. Publicação real depende de decisão institucional e arquivo final inspecionado.';
COMMENT ON FUNCTION sgtca.pesquisar_acervo(TEXT, INTEGER, TEXT, INTEGER) IS
    'Pesquisa paginada de metadados liberados; até 20 resultados por página e 1000 páginas.';
COMMENT ON FUNCTION sgtca.consultar_item_acervo(UUID) IS
    'Detalhe somente de item publicado, sem chave privada de armazenamento.';

COMMIT;
