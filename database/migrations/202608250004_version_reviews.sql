-- SGTCA — Migração incremental 202608250004
-- Parecer do orientador por versão, usado pelo visualizador de revisão.

BEGIN;

CREATE TABLE IF NOT EXISTS public.revisoes_versao (
    id              UUID PRIMARY KEY,
    id_versao       UUID NOT NULL UNIQUE REFERENCES public.versoes_projeto(id) ON DELETE CASCADE,
    id_professor    UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    parecer         TEXT NOT NULL CHECK (char_length(parecer) BETWEEN 5 AND 5000),
    concluida       BOOLEAN NOT NULL DEFAULT FALSE,
    corrigida_em    TIMESTAMPTZ,
    criado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((concluida = FALSE AND corrigida_em IS NULL) OR (concluida = TRUE AND corrigida_em IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_revisoes_versao_professor
    ON public.revisoes_versao (id_professor, atualizado_em DESC);

ALTER TABLE public.revisoes_versao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.revisoes_versao FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.revisoes_versao TO service_role;

CREATE OR REPLACE FUNCTION public.salvar_revisao_versao(
    p_id UUID,
    p_id_versao UUID,
    p_id_professor UUID,
    p_parecer TEXT,
    p_concluida BOOLEAN
)
RETURNS public.revisoes_versao
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_resultado public.revisoes_versao%ROWTYPE;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.versoes_projeto v
        JOIN public.projetos_tca p ON p.id = v.id_projeto
        JOIN public.usuarios u ON u.id = p_id_professor
        WHERE v.id = p_id_versao
          AND p.id_professor = p_id_professor
          AND u.funcao = 'professor'
          AND u.ativo = TRUE
    ) THEN
        RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';
    END IF;

    INSERT INTO public.revisoes_versao (
        id, id_versao, id_professor, parecer, concluida, corrigida_em
    ) VALUES (
        p_id, p_id_versao, p_id_professor, trim(p_parecer), p_concluida,
        CASE WHEN p_concluida THEN NOW() ELSE NULL END
    )
    ON CONFLICT (id_versao) DO UPDATE SET
        parecer = EXCLUDED.parecer,
        concluida = EXCLUDED.concluida,
        corrigida_em = CASE WHEN EXCLUDED.concluida THEN NOW() ELSE NULL END,
        atualizado_em = NOW()
    WHERE public.revisoes_versao.id_professor = EXCLUDED.id_professor
    RETURNING * INTO v_resultado;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';
    END IF;
    RETURN v_resultado;
END;
$$;

REVOKE ALL ON FUNCTION public.salvar_revisao_versao(UUID, UUID, UUID, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_revisao_versao(UUID, UUID, UUID, TEXT, BOOLEAN)
    TO service_role;

COMMIT;
