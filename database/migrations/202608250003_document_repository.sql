-- SGTCA — Migração incremental 202608250003
-- Repositório privado de documentos e versionamento atômico.

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.usuarios') IS NULL
       OR to_regclass('public.projetos_tca') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique as migrações anteriores antes do repositório.';
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.versoes_projeto (
    id                  UUID PRIMARY KEY,
    id_projeto          UUID NOT NULL REFERENCES public.projetos_tca(id) ON DELETE CASCADE,
    numero_versao       INTEGER NOT NULL CHECK (numero_versao >= 1),
    nome_original       TEXT NOT NULL CHECK (char_length(nome_original) BETWEEN 1 AND 180),
    tipo_original       TEXT NOT NULL CHECK (
        tipo_original IN (
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        )
    ),
    tamanho_original    BIGINT NOT NULL CHECK (tamanho_original BETWEEN 1 AND 15728640),
    sha256_original     TEXT NOT NULL CHECK (sha256_original ~ '^[0-9a-f]{64}$'),
    chave_original      TEXT NOT NULL UNIQUE CHECK (char_length(chave_original) BETWEEN 10 AND 500),
    chave_pdf           TEXT UNIQUE,
    estado              TEXT NOT NULL CHECK (
        estado IN ('pronto', 'aguardando_conversao', 'processando', 'falha_conversao', 'rejeitado')
    ),
    enviado_por         UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    congelada_banca     BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_versao_projeto_numero UNIQUE (id_projeto, numero_versao),
    CONSTRAINT uq_versao_projeto_hash UNIQUE (id_projeto, sha256_original)
);

CREATE INDEX IF NOT EXISTS idx_versoes_projeto_projeto_data
    ON public.versoes_projeto (id_projeto, numero_versao DESC);

ALTER TABLE public.versoes_projeto ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.versoes_projeto FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.versoes_projeto TO service_role;

COMMENT ON TABLE public.versoes_projeto IS
    'Metadados imutáveis das versões do TCA. Arquivos permanecem em bucket privado e o acesso ocorre somente pela API.';

-- A API envia o objeto ao Storage usando uma chave aleatória e chama esta
-- função para reservar o próximo número de versão dentro de uma transação.
CREATE OR REPLACE FUNCTION public.registrar_versao_projeto(
    p_id UUID,
    p_id_projeto UUID,
    p_id_ator UUID,
    p_nome_original TEXT,
    p_tipo_original TEXT,
    p_tamanho_original BIGINT,
    p_sha256_original TEXT,
    p_chave_original TEXT
)
RETURNS public.versoes_projeto
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_projeto public.projetos_tca%ROWTYPE;
    v_numero INTEGER;
    v_total INTEGER;
    v_resultado public.versoes_projeto%ROWTYPE;
BEGIN
    IF (SELECT funcao FROM public.usuarios WHERE id = p_id_ator AND ativo = TRUE) <> 'aluno' THEN
        RAISE EXCEPTION 'ATOR_NAO_AUTORIZADO';
    END IF;

    SELECT * INTO v_projeto
    FROM public.projetos_tca
    WHERE id = p_id_projeto
      AND id_aluno = p_id_ator;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';
    END IF;

    IF v_projeto.status NOT IN ('inscrito', 'em_producao', 'ajustes_requeridos') THEN
        RAISE EXCEPTION 'UPLOAD_BLOQUEADO_PELO_ESTADO';
    END IF;

    -- Serializa somente as versões deste projeto, sem bloquear outros alunos.
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::TEXT, 0));

    IF EXISTS (
        SELECT 1 FROM public.versoes_projeto
        WHERE id_projeto = p_id_projeto
          AND sha256_original = p_sha256_original
    ) THEN
        RAISE EXCEPTION 'ARQUIVO_DUPLICADO';
    END IF;

    SELECT COUNT(*), COALESCE(MAX(numero_versao), 0) + 1
    INTO v_total, v_numero
    FROM public.versoes_projeto
    WHERE id_projeto = p_id_projeto;

    IF v_total >= 10 THEN
        RAISE EXCEPTION 'LIMITE_DE_VERSOES';
    END IF;

    INSERT INTO public.versoes_projeto (
        id, id_projeto, numero_versao, nome_original, tipo_original,
        tamanho_original, sha256_original, chave_original, estado, enviado_por
    ) VALUES (
        p_id, p_id_projeto, v_numero, p_nome_original, p_tipo_original,
        p_tamanho_original, p_sha256_original, p_chave_original,
        CASE WHEN p_tipo_original = 'application/pdf'
            THEN 'pronto' ELSE 'aguardando_conversao' END,
        p_id_ator
    )
    RETURNING * INTO v_resultado;

    RETURN v_resultado;
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_versao_projeto(
    UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_versao_projeto(
    UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT
) TO service_role;

-- Bucket privado. Clientes não recebem policies de acesso; a API cria links
-- assinados curtos somente depois de verificar o vínculo acadêmico.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'documentos-tca',
    'documentos-tca',
    FALSE,
    15728640,
    ARRAY[
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = FALSE,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;
