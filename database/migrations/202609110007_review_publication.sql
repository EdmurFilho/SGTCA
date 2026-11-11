-- SGTCA — A08/P2 aprovado: privacidade e histórico de pareceres de orientação.
-- Incremental: preserva os pareceres existentes e não altera avaliações de banca.
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.revisoes_versao') IS NULL
       OR to_regclass('public.versoes_projeto') IS NULL
       OR to_regclass('public.notificacoes') IS NULL
       OR to_regclass('public.eventos_auditoria') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique as migrações 001–006 antes de A08.';
    END IF;
END;
$$;

ALTER TABLE public.revisoes_versao
    ADD COLUMN IF NOT EXISTS numero_revisao INTEGER,
    ADD COLUMN IF NOT EXISTS publicada_em TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS justificativa_correcao TEXT,
    ADD COLUMN IF NOT EXISTS id_revisao_anterior UUID,
    ADD COLUMN IF NOT EXISTS versao_controle BIGINT;

-- A linha única legada passa a ser a primeira revisão. Pareceres já concluídos
-- continuam publicados; rascunhos existentes continuam privados.
UPDATE public.revisoes_versao
SET numero_revisao = COALESCE(numero_revisao, 1),
    publicada_em = CASE
        WHEN concluida IS TRUE THEN COALESCE(publicada_em, corrigida_em, atualizado_em, criado_em)
        ELSE NULL
    END,
    versao_controle = COALESCE(versao_controle, 1)
WHERE numero_revisao IS NULL
   OR versao_controle IS NULL
   OR (concluida IS TRUE AND publicada_em IS NULL)
   OR (concluida IS FALSE AND publicada_em IS NOT NULL);

ALTER TABLE public.revisoes_versao
    ALTER COLUMN numero_revisao SET NOT NULL,
    ALTER COLUMN versao_controle SET NOT NULL,
    ALTER COLUMN numero_revisao SET DEFAULT 1,
    ALTER COLUMN versao_controle SET DEFAULT 1;

ALTER TABLE public.revisoes_versao
    DROP CONSTRAINT IF EXISTS revisoes_versao_id_versao_key;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.revisoes_versao'::regclass
          AND conname = 'revisoes_versao_anterior_fkey'
    ) THEN
        ALTER TABLE public.revisoes_versao
            ADD CONSTRAINT revisoes_versao_anterior_fkey
            FOREIGN KEY (id_revisao_anterior)
            REFERENCES public.revisoes_versao(id)
            ON DELETE RESTRICT;
    END IF;
END;
$$;

ALTER TABLE public.revisoes_versao
    DROP CONSTRAINT IF EXISTS revisoes_versao_publicacao_check,
    DROP CONSTRAINT IF EXISTS revisoes_versao_numero_check,
    DROP CONSTRAINT IF EXISTS revisoes_versao_controle_check,
    DROP CONSTRAINT IF EXISTS revisoes_versao_justificativa_check;

ALTER TABLE public.revisoes_versao
    ADD CONSTRAINT revisoes_versao_publicacao_check CHECK (
        (concluida IS FALSE AND publicada_em IS NULL AND corrigida_em IS NULL)
        OR (concluida IS TRUE AND publicada_em IS NOT NULL AND corrigida_em IS NOT NULL)
    ),
    ADD CONSTRAINT revisoes_versao_numero_check CHECK (numero_revisao > 0),
    ADD CONSTRAINT revisoes_versao_controle_check CHECK (versao_controle > 0),
    ADD CONSTRAINT revisoes_versao_justificativa_check CHECK (
        (numero_revisao = 1 AND justificativa_correcao IS NULL AND id_revisao_anterior IS NULL)
        OR (
            numero_revisao > 1
            AND justificativa_correcao IS NOT NULL
            AND char_length(trim(justificativa_correcao)) BETWEEN 10 AND 1000
            AND id_revisao_anterior IS NOT NULL
            AND concluida IS TRUE
        )
    );

CREATE UNIQUE INDEX IF NOT EXISTS uq_revisao_versao_numero
    ON public.revisoes_versao (id_versao, numero_revisao);
CREATE UNIQUE INDEX IF NOT EXISTS uq_revisao_rascunho_por_versao
    ON public.revisoes_versao (id_versao)
    WHERE concluida IS FALSE;
CREATE INDEX IF NOT EXISTS idx_revisoes_versao_publicadas
    ON public.revisoes_versao (id_versao, numero_revisao DESC)
    WHERE concluida IS TRUE;

CREATE TABLE IF NOT EXISTS public.operacoes_revisao_versao (
    id_requisicao       UUID PRIMARY KEY,
    id_professor        UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    id_versao           UUID NOT NULL REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
    id_revisao_resultado UUID NOT NULL REFERENCES public.revisoes_versao(id) ON DELETE RESTRICT,
    versao_esperada     BIGINT NOT NULL CHECK (versao_esperada >= 0),
    versao_resultado    BIGINT NOT NULL CHECK (versao_resultado > 0),
    concluida           BOOLEAN NOT NULL,
    criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.operacoes_revisao_versao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.operacoes_revisao_versao FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.operacoes_revisao_versao FROM service_role;
GRANT SELECT ON TABLE public.operacoes_revisao_versao TO service_role;

-- Pareceres e chaves idempotentes são históricos. O backend lê as linhas,
-- mas toda escrita ocorre pelas funções controladas abaixo.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.revisoes_versao FROM service_role;
GRANT SELECT ON TABLE public.revisoes_versao TO service_role;

CREATE OR REPLACE FUNCTION public.proteger_operacao_revisao_versao()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'OPERACAO_REVISAO_IMUTAVEL';
END;
$$;

DROP TRIGGER IF EXISTS trg_proteger_operacao_revisao_versao ON public.operacoes_revisao_versao;
CREATE TRIGGER trg_proteger_operacao_revisao_versao
BEFORE UPDATE OR DELETE ON public.operacoes_revisao_versao
FOR EACH ROW EXECUTE FUNCTION public.proteger_operacao_revisao_versao();

CREATE OR REPLACE FUNCTION public.proteger_truncamento_historico_revisao()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'HISTORICO_REVISAO_IMUTAVEL';
END;
$$;

DROP TRIGGER IF EXISTS trg_proteger_truncamento_revisao_versao ON public.revisoes_versao;
CREATE TRIGGER trg_proteger_truncamento_revisao_versao
BEFORE TRUNCATE ON public.revisoes_versao
FOR EACH STATEMENT EXECUTE FUNCTION public.proteger_truncamento_historico_revisao();

DROP TRIGGER IF EXISTS trg_proteger_truncamento_operacao_revisao ON public.operacoes_revisao_versao;
CREATE TRIGGER trg_proteger_truncamento_operacao_revisao
BEFORE TRUNCATE ON public.operacoes_revisao_versao
FOR EACH STATEMENT EXECUTE FUNCTION public.proteger_truncamento_historico_revisao();

CREATE OR REPLACE FUNCTION public.proteger_historico_revisao_versao()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.numero_revisao = 1 AND (
            NEW.id_revisao_anterior IS NOT NULL OR NEW.versao_controle <> 1
        ) THEN
            RAISE EXCEPTION 'CADEIA_REVISAO_INVALIDA';
        END IF;
        IF NEW.numero_revisao > 1 AND NOT EXISTS (
            SELECT 1 FROM public.revisoes_versao anterior
            WHERE anterior.id = NEW.id_revisao_anterior
              AND anterior.id_versao = NEW.id_versao
              AND anterior.concluida IS TRUE
              AND anterior.numero_revisao = NEW.numero_revisao - 1
              AND anterior.versao_controle = NEW.versao_controle - 1
        ) THEN
            RAISE EXCEPTION 'CADEIA_REVISAO_INVALIDA';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'HISTORICO_REVISAO_IMUTAVEL';
    END IF;
    IF OLD.concluida IS TRUE THEN
        RAISE EXCEPTION 'REVISAO_PUBLICADA_IMUTAVEL';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.id_versao IS DISTINCT FROM OLD.id_versao
       OR NEW.id_professor IS DISTINCT FROM OLD.id_professor
       OR NEW.numero_revisao IS DISTINCT FROM OLD.numero_revisao
       OR NEW.id_revisao_anterior IS DISTINCT FROM OLD.id_revisao_anterior
       OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
        RAISE EXCEPTION 'IDENTIDADE_REVISAO_IMUTAVEL';
    END IF;
    IF NEW.versao_controle IS DISTINCT FROM OLD.versao_controle + 1 THEN
        RAISE EXCEPTION 'CONTROLE_REVISAO_INVALIDO';
    END IF;
    IF OLD.concluida IS FALSE AND NEW.concluida IS FALSE
       AND NEW.publicada_em IS NOT NULL THEN
        RAISE EXCEPTION 'RASCUNHO_NAO_PUBLICADO';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_proteger_historico_revisao_versao ON public.revisoes_versao;
CREATE TRIGGER trg_proteger_historico_revisao_versao
BEFORE INSERT OR UPDATE OR DELETE ON public.revisoes_versao
FOR EACH ROW EXECUTE FUNCTION public.proteger_historico_revisao_versao();

-- A publicação inicial e cada retificação geram avisos distintos pela
-- identidade imutável da revisão. Repetir a mesma requisição não reinsere a
-- revisão e, portanto, não dispara outro aviso.
CREATE OR REPLACE FUNCTION public.fn_notificar_revisao_concluida()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_aluno UUID;
    v_numero_versao INTEGER;
    v_notificar BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_notificar := NEW.concluida IS TRUE;
    ELSE
        v_notificar := NEW.concluida IS TRUE AND OLD.concluida IS FALSE;
    END IF;

    IF v_notificar THEN
        SELECT p.id_aluno, v.numero_versao
        INTO v_aluno, v_numero_versao
        FROM public.versoes_projeto v
        JOIN public.projetos_tca p ON p.id = v.id_projeto
        WHERE v.id = NEW.id_versao;

        INSERT INTO public.notificacoes (
            id_usuario, tipo, titulo, corpo, link, chave_dedup
        ) VALUES (
            v_aluno,
            'revisao_concluida',
            'Correção disponível',
            'Seu orientador concluiu a correção da versão ' || v_numero_versao || '.',
            '/review?version=' || NEW.id_versao::TEXT,
            'review:' || NEW.id::TEXT
        ) ON CONFLICT (id_usuario, chave_dedup) DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.salvar_parecer_orientacao(
    p_id_revisao UUID,
    p_id_requisicao UUID,
    p_id_versao UUID,
    p_id_professor UUID,
    p_parecer TEXT,
    p_concluida BOOLEAN,
    p_versao_esperada BIGINT,
    p_justificativa TEXT
)
RETURNS public.revisoes_versao
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_atual public.revisoes_versao%ROWTYPE;
    v_resultado public.revisoes_versao%ROWTYPE;
    v_operacao public.operacoes_revisao_versao%ROWTYPE;
    v_parecer TEXT := trim(p_parecer);
    v_justificativa TEXT := NULLIF(trim(p_justificativa), '');
    v_agora TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF p_id_revisao IS NULL OR p_id_requisicao IS NULL OR p_id_versao IS NULL
       OR p_id_professor IS NULL OR p_concluida IS NULL
       OR p_versao_esperada IS NULL OR p_versao_esperada < 0 THEN
        RAISE EXCEPTION 'REVISAO_ENTRADA_INVALIDA';
    END IF;
    IF v_parecer IS NULL OR char_length(v_parecer) NOT BETWEEN 5 AND 5000
       OR v_parecer ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
        RAISE EXCEPTION 'REVISAO_ENTRADA_INVALIDA';
    END IF;

    PERFORM id FROM public.usuarios
    WHERE id = p_id_professor AND ativo IS TRUE AND funcao = 'professor'
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    -- Protege o vínculo e a versão durante toda a decisão. Uma substituição de
    -- orientador concorrente precisa aguardar e será revalidada pelo seu UPDATE.
    PERFORM p.id
    FROM public.projetos_tca p
    JOIN public.versoes_projeto v ON v.id_projeto = p.id
    WHERE v.id = p_id_versao
      AND p.id_professor = p_id_professor
      AND p.status IN ('inscrito', 'em_producao', 'ajustes_requeridos')
    FOR SHARE OF p, v;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA'; END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('parecer:' || p_id_versao::TEXT, 0));

    SELECT * INTO v_operacao
    FROM public.operacoes_revisao_versao
    WHERE id_requisicao = p_id_requisicao;
    IF FOUND THEN
        SELECT * INTO v_resultado FROM public.revisoes_versao
        WHERE id = v_operacao.id_revisao_resultado;
        IF v_operacao.id_professor IS DISTINCT FROM p_id_professor
           OR v_operacao.id_versao IS DISTINCT FROM p_id_versao
           OR v_operacao.versao_esperada IS DISTINCT FROM p_versao_esperada
           OR v_operacao.concluida IS DISTINCT FROM p_concluida
           OR v_resultado.versao_controle IS DISTINCT FROM v_operacao.versao_resultado
           OR v_resultado.parecer IS DISTINCT FROM v_parecer
           OR v_resultado.justificativa_correcao IS DISTINCT FROM v_justificativa THEN
            RAISE EXCEPTION 'REQUISICAO_REVISAO_REUTILIZADA';
        END IF;
        RETURN v_resultado;
    END IF;

    SELECT * INTO v_atual
    FROM public.revisoes_versao
    WHERE id_versao = p_id_versao
    ORDER BY numero_revisao DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        IF p_versao_esperada <> 0 OR v_justificativa IS NOT NULL THEN
            RAISE EXCEPTION 'REVISAO_DESATUALIZADA';
        END IF;
        INSERT INTO public.revisoes_versao (
            id, id_versao, id_professor, parecer, concluida, corrigida_em,
            numero_revisao, publicada_em, versao_controle
        ) VALUES (
            p_id_revisao, p_id_versao, p_id_professor, v_parecer, p_concluida,
            CASE WHEN p_concluida THEN v_agora ELSE NULL END,
            1, CASE WHEN p_concluida THEN v_agora ELSE NULL END, 1
        ) RETURNING * INTO v_resultado;
    ELSIF v_atual.versao_controle IS DISTINCT FROM p_versao_esperada THEN
        RAISE EXCEPTION 'REVISAO_DESATUALIZADA';
    ELSIF v_atual.concluida IS FALSE THEN
        IF v_justificativa IS NOT NULL THEN
            RAISE EXCEPTION 'JUSTIFICATIVA_INDEVIDA';
        END IF;
        UPDATE public.revisoes_versao
        SET parecer = v_parecer,
            concluida = p_concluida,
            corrigida_em = CASE WHEN p_concluida THEN v_agora ELSE NULL END,
            publicada_em = CASE WHEN p_concluida THEN v_agora ELSE NULL END,
            atualizado_em = v_agora,
            versao_controle = versao_controle + 1
        WHERE id = v_atual.id AND concluida IS FALSE
        RETURNING * INTO v_resultado;
        IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_DESATUALIZADA'; END IF;
    ELSE
        IF p_concluida IS NOT TRUE THEN
            RAISE EXCEPTION 'REVISAO_PUBLICADA_IMUTAVEL';
        END IF;
        IF v_justificativa IS NULL OR char_length(v_justificativa) NOT BETWEEN 10 AND 1000
           OR v_justificativa ~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
            RAISE EXCEPTION 'JUSTIFICATIVA_OBRIGATORIA';
        END IF;
        INSERT INTO public.revisoes_versao (
            id, id_versao, id_professor, parecer, concluida, corrigida_em,
            numero_revisao, publicada_em, justificativa_correcao,
            id_revisao_anterior, versao_controle
        ) VALUES (
            p_id_revisao, p_id_versao, p_id_professor, v_parecer, TRUE, v_agora,
            v_atual.numero_revisao + 1, v_agora, v_justificativa,
            v_atual.id, v_atual.versao_controle + 1
        ) RETURNING * INTO v_resultado;
    END IF;

    INSERT INTO public.operacoes_revisao_versao (
        id_requisicao, id_professor, id_versao, id_revisao_resultado,
        versao_esperada, versao_resultado, concluida
    ) VALUES (
        p_id_requisicao, p_id_professor, p_id_versao, v_resultado.id,
        p_versao_esperada, v_resultado.versao_controle, p_concluida
    );

    -- O evento registra somente metadados da ação. O texto permanece apenas
    -- no histórico acadêmico destinado ao parecer.
    INSERT INTO public.eventos_auditoria (
        id_ator, evento, recurso, id_recurso, request_id, metadados
    ) VALUES (
        p_id_professor,
        CASE WHEN v_resultado.concluida THEN 'parecer_orientacao_publicado' ELSE 'rascunho_parecer_salvo' END,
        'revisao_versao',
        v_resultado.id,
        p_id_requisicao::TEXT,
        jsonb_build_object(
            'id_versao', p_id_versao,
            'numero_revisao', v_resultado.numero_revisao,
            'versao_controle', v_resultado.versao_controle,
            'correcao', v_resultado.numero_revisao > 1
        )
    );

    RETURN v_resultado;
END;
$$;

-- Compatibilidade estrita com o ensaio A02 e clientes ainda na primeira
-- inclusão: o UUID da linha também é a chave idempotente e expected=0 impede
-- qualquer edição/correção pelo contrato antigo.
CREATE OR REPLACE FUNCTION public.salvar_revisao_versao(
    p_id UUID, p_id_versao UUID, p_id_professor UUID, p_parecer TEXT, p_concluida BOOLEAN
)
RETURNS public.revisoes_versao
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RETURN public.salvar_parecer_orientacao(
        p_id,
        p_id,
        p_id_versao,
        p_id_professor,
        p_parecer,
        p_concluida,
        0,
        NULL
    );
END;
$$;

REVOKE ALL ON FUNCTION public.proteger_historico_revisao_versao() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proteger_operacao_revisao_versao() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proteger_truncamento_historico_revisao() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_notificar_revisao_concluida() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salvar_parecer_orientacao(UUID, UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, TEXT)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salvar_revisao_versao(UUID, UUID, UUID, TEXT, BOOLEAN)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.salvar_parecer_orientacao(UUID, UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, TEXT)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.salvar_revisao_versao(UUID, UUID, UUID, TEXT, BOOLEAN)
    TO service_role;

COMMIT;
