-- SGTCA — Migração incremental 202609080005
-- Canal privado por projeto e notificações internas idempotentes.

BEGIN;

CREATE TABLE IF NOT EXISTS public.mensagens_projeto (
    id                  UUID PRIMARY KEY,
    id_projeto          UUID NOT NULL REFERENCES public.projetos_tca(id) ON DELETE CASCADE,
    id_versao           UUID REFERENCES public.versoes_projeto(id) ON DELETE SET NULL,
    enviado_por         UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    requisicao_cliente  UUID NOT NULL,
    conteudo            TEXT NOT NULL CHECK (char_length(trim(conteudo)) BETWEEN 1 AND 2000),
    criado_em           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mensagem_requisicao UNIQUE (enviado_por, requisicao_cliente)
);

CREATE INDEX IF NOT EXISTS idx_mensagens_projeto_ordem
    ON public.mensagens_projeto (id_projeto, criado_em DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.leituras_canal (
    id_projeto      UUID NOT NULL REFERENCES public.projetos_tca(id) ON DELETE CASCADE,
    id_usuario      UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
    lido_ate        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (id_projeto, id_usuario)
);

CREATE TABLE IF NOT EXISTS public.notificacoes (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    id_usuario      UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
    tipo            TEXT NOT NULL CHECK (tipo IN ('nova_mensagem', 'nova_versao', 'revisao_concluida', 'sistema')),
    titulo          TEXT NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 120),
    corpo           TEXT NOT NULL CHECK (char_length(corpo) BETWEEN 1 AND 500),
    link            TEXT CHECK (link IS NULL OR link ~ '^/[a-z0-9_/?=&%#.-]+$'),
    chave_dedup     TEXT NOT NULL,
    lida_em         TIMESTAMPTZ,
    criado_em       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_notificacao_dedup UNIQUE (id_usuario, chave_dedup)
);

CREATE INDEX IF NOT EXISTS idx_notificacoes_usuario_ordem
    ON public.notificacoes (id_usuario, criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_notificacoes_nao_lidas
    ON public.notificacoes (id_usuario, criado_em DESC) WHERE lida_em IS NULL;

ALTER TABLE public.mensagens_projeto ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leituras_canal ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notificacoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mensagens_projeto, public.leituras_canal, public.notificacoes
    FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.mensagens_projeto, public.leituras_canal, public.notificacoes
    TO service_role;

CREATE OR REPLACE FUNCTION public.enviar_mensagem_projeto(
    p_id UUID,
    p_id_projeto UUID,
    p_id_versao UUID,
    p_id_ator UUID,
    p_requisicao_cliente UUID,
    p_conteudo TEXT
)
RETURNS public.mensagens_projeto
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_projeto public.projetos_tca%ROWTYPE;
    v_funcao public.funcao_usuario;
    v_destinatario UUID;
    v_resultado public.mensagens_projeto%ROWTYPE;
BEGIN
    SELECT funcao INTO v_funcao
    FROM public.usuarios WHERE id = p_id_ator AND ativo = TRUE;

    SELECT * INTO v_projeto FROM public.projetos_tca WHERE id = p_id_projeto;
    IF NOT FOUND OR NOT (
        (v_funcao = 'aluno' AND v_projeto.id_aluno = p_id_ator)
        OR (v_funcao = 'professor' AND v_projeto.id_professor = p_id_ator)
    ) THEN
        RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';
    END IF;

    IF p_id_versao IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.versoes_projeto
        WHERE id = p_id_versao AND id_projeto = p_id_projeto
    ) THEN
        RAISE EXCEPTION 'VERSAO_INVALIDA';
    END IF;

    INSERT INTO public.mensagens_projeto (
        id, id_projeto, id_versao, enviado_por, requisicao_cliente, conteudo
    ) VALUES (
        p_id, p_id_projeto, p_id_versao, p_id_ator, p_requisicao_cliente, trim(p_conteudo)
    )
    ON CONFLICT (enviado_por, requisicao_cliente) DO NOTHING
    RETURNING * INTO v_resultado;

    IF NOT FOUND THEN
        SELECT * INTO v_resultado FROM public.mensagens_projeto
        WHERE enviado_por = p_id_ator AND requisicao_cliente = p_requisicao_cliente;
        IF v_resultado.id_projeto <> p_id_projeto THEN
            RAISE EXCEPTION 'REQUISICAO_REUTILIZADA';
        END IF;
        RETURN v_resultado;
    END IF;

    v_destinatario := CASE WHEN v_funcao = 'aluno'
        THEN v_projeto.id_professor ELSE v_projeto.id_aluno END;
    INSERT INTO public.notificacoes (
        id_usuario, tipo, titulo, corpo, link, chave_dedup
    ) VALUES (
        v_destinatario,
        'nova_mensagem',
        'Nova mensagem no TCA',
        left(trim(p_conteudo), 500),
        CASE WHEN v_funcao = 'aluno'
            THEN '/teacher' ELSE '/messages' END,
        'message:' || v_resultado.id::TEXT
    ) ON CONFLICT (id_usuario, chave_dedup) DO NOTHING;

    RETURN v_resultado;
END;
$$;

REVOKE ALL ON FUNCTION public.enviar_mensagem_projeto(UUID, UUID, UUID, UUID, UUID, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enviar_mensagem_projeto(UUID, UUID, UUID, UUID, UUID, TEXT)
    TO service_role;

-- Notifica o professor quando o aluno registra uma versão.
CREATE OR REPLACE FUNCTION public.fn_notificar_nova_versao()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_professor UUID;
BEGIN
    SELECT id_professor INTO v_professor FROM public.projetos_tca WHERE id = NEW.id_projeto;
    INSERT INTO public.notificacoes (id_usuario, tipo, titulo, corpo, link, chave_dedup)
    VALUES (v_professor, 'nova_versao', 'Nova versão recebida',
        'O aluno enviou a versão ' || NEW.numero_versao || ': ' || NEW.nome_original,
        '/teacher', 'version:' || NEW.id::TEXT)
    ON CONFLICT (id_usuario, chave_dedup) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notificar_nova_versao ON public.versoes_projeto;
CREATE TRIGGER trg_notificar_nova_versao
AFTER INSERT ON public.versoes_projeto
FOR EACH ROW EXECUTE FUNCTION public.fn_notificar_nova_versao();

-- Notifica o aluno quando uma correção passa a concluída.
CREATE OR REPLACE FUNCTION public.fn_notificar_revisao_concluida()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_aluno UUID; v_versao INTEGER; v_notificar BOOLEAN := FALSE;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_notificar := NEW.concluida;
    ELSE
        v_notificar := NEW.concluida AND OLD.concluida = FALSE;
    END IF;

    IF v_notificar THEN
        SELECT p.id_aluno, v.numero_versao INTO v_aluno, v_versao
        FROM public.versoes_projeto v JOIN public.projetos_tca p ON p.id = v.id_projeto
        WHERE v.id = NEW.id_versao;
        INSERT INTO public.notificacoes (id_usuario, tipo, titulo, corpo, link, chave_dedup)
        VALUES (v_aluno, 'revisao_concluida', 'Correção disponível',
            'Seu orientador concluiu a correção da versão ' || v_versao || '.',
            '/review?version=' || NEW.id_versao::TEXT,
            'review:' || NEW.id_versao::TEXT || ':' || NEW.atualizado_em::TEXT)
        ON CONFLICT (id_usuario, chave_dedup) DO NOTHING;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notificar_revisao_concluida ON public.revisoes_versao;
CREATE TRIGGER trg_notificar_revisao_concluida
AFTER INSERT OR UPDATE ON public.revisoes_versao
FOR EACH ROW EXECUTE FUNCTION public.fn_notificar_revisao_concluida();

COMMIT;
