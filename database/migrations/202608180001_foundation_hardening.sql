-- SGTCA — Migração incremental 202608180001
-- Fundação de governança e endurecimento sobre o esquema legado.
-- Esta migração não apaga tabelas nem dados existentes.

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.usuarios') IS NULL
       OR to_regclass('public.projetos_tca') IS NULL THEN
        RAISE EXCEPTION
            'BASELINE_AUSENTE: aplique primeiro o esquema inicial em um banco vazio; não use o bootstrap legado sobre um banco com dados.';
    END IF;
END;
$$;

-- A senha pertence exclusivamente ao Supabase Auth. A coluna legado passa a
-- aceitar NULL e não deve receber novos valores. Sua remoção definitiva exige
-- inventário e aprovação específica para não destruir dados sem validação.
ALTER TABLE public.usuarios
    ALTER COLUMN senha_hash DROP NOT NULL;

COMMENT ON COLUMN public.usuarios.senha_hash IS
    'DEPRECIADA: deve permanecer NULL. Credenciais são gerenciadas exclusivamente pelo Supabase Auth.';

ALTER TABLE public.usuarios
    ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS public.periodos_letivos (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nome            TEXT NOT NULL CHECK (char_length(trim(nome)) BETWEEN 2 AND 80),
    inicio          DATE NOT NULL,
    fim             DATE NOT NULL,
    ativo           BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_periodo_datas CHECK (fim >= inicio)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_periodo_letivo_ativo
    ON public.periodos_letivos (ativo)
    WHERE ativo = TRUE;

CREATE TABLE IF NOT EXISTS public.eventos_auditoria (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    id_ator         UUID REFERENCES public.usuarios(id) ON DELETE SET NULL,
    evento          TEXT NOT NULL CHECK (char_length(evento) BETWEEN 3 AND 100),
    recurso         TEXT NOT NULL CHECK (char_length(recurso) BETWEEN 2 AND 80),
    id_recurso      UUID,
    request_id      TEXT CHECK (char_length(request_id) <= 100),
    metadados       JSONB NOT NULL DEFAULT '{}'::jsonb,
    ocorrido_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_auditoria_metadados_objeto CHECK (jsonb_typeof(metadados) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_ocorrido
    ON public.eventos_auditoria (ocorrido_em DESC);

CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_recurso
    ON public.eventos_auditoria (recurso, id_recurso, ocorrido_em DESC);

ALTER TABLE public.periodos_letivos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eventos_auditoria ENABLE ROW LEVEL SECURITY;

-- Impede que SECURITY DEFINER resolva objetos injetados por search_path.
CREATE OR REPLACE FUNCTION public.fn_get_minha_funcao()
RETURNS public.funcao_usuario
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT funcao FROM public.usuarios WHERE id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.fn_get_minha_funcao() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO authenticated, service_role;

-- A função legado deriva a identidade de auth.uid(). Mantemos sua execução
-- limitada a usuários autenticados e fixamos o search_path.
ALTER FUNCTION public.fn_inscrever_aluno(UUID, TEXT)
    SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.fn_inscrever_aluno(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_inscrever_aluno(UUID, TEXT) TO authenticated, service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'periodos_letivos'
          AND policyname = 'periodos: leitura autenticada'
    ) THEN
        CREATE POLICY "periodos: leitura autenticada"
            ON public.periodos_letivos FOR SELECT
            TO authenticated
            USING (auth.uid() IS NOT NULL);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'periodos_letivos'
          AND policyname = 'periodos: gestão administrativa'
    ) THEN
        CREATE POLICY "periodos: gestão administrativa"
            ON public.periodos_letivos FOR ALL
            TO authenticated
            USING (public.fn_get_minha_funcao() = 'admin')
            WITH CHECK (public.fn_get_minha_funcao() = 'admin');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'eventos_auditoria'
          AND policyname = 'auditoria: leitura administrativa'
    ) THEN
        CREATE POLICY "auditoria: leitura administrativa"
            ON public.eventos_auditoria FOR SELECT
            TO authenticated
            USING (public.fn_get_minha_funcao() = 'admin');
    END IF;
END;
$$;

-- Eventos são gravados apenas pelo backend com service_role; clientes
-- autenticados não recebem políticas de INSERT, UPDATE ou DELETE.
REVOKE ALL ON public.eventos_auditoria FROM anon, authenticated;
GRANT SELECT ON public.eventos_auditoria TO authenticated;
GRANT ALL ON public.eventos_auditoria TO service_role;

-- Toda mutação do domínio passa pela API/RPC. O navegador conserva apenas
-- leitura protegida por RLS, evitando que uma policy permissiva permita mudar
-- papel, vínculos, estado ou nota por uma chamada direta ao PostgREST.
REVOKE INSERT, UPDATE, DELETE ON public.usuarios FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.vagas_orientacao FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.projetos_tca FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.historico_versoes FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.avaliacoes_banca FROM anon, authenticated;

GRANT SELECT ON public.usuarios TO authenticated;
GRANT SELECT ON public.vagas_orientacao TO authenticated;
GRANT SELECT ON public.projetos_tca TO authenticated;
GRANT SELECT ON public.historico_versoes TO authenticated;
GRANT SELECT ON public.avaliacoes_banca TO authenticated;

COMMIT;
