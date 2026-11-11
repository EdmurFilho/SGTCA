-- SGTCA — A02 aprovado: identidade ativa na API e nas RPCs de domínio.
-- Incremental: não altera dados, constraints, tabelas ou migrações anteriores.
-- Aplicar primeiro em homologação isolada; ver database/tests/README_A02.md.
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.notificacoes') IS NULL
       OR to_regprocedure('public.inscrever_aluno_atomico(uuid,uuid,text)') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique as migrações 001–005 e a RPC inicial antes de A02.';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_get_minha_funcao()
RETURNS public.funcao_usuario
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT funcao FROM public.usuarios
    WHERE id = auth.uid() AND ativo IS TRUE
      AND funcao::TEXT IN ('aluno', 'professor', 'admin', 'avaliador');
$$;

CREATE OR REPLACE FUNCTION public.inscrever_aluno_atomico(
    p_id_aluno UUID, p_id_professor UUID, p_tema TEXT
)
RETURNS JSON LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_vaga public.vagas_orientacao%ROWTYPE;
    v_projeto_id UUID;
BEGIN
    IF p_id_aluno IS NULL THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    -- SHARE impede alteração de ativo/função até o fim da transação.
    -- Quando houver dois perfis, adquirir na mesma ordem para evitar inversões.
    PERFORM id FROM public.usuarios
    WHERE id IN (p_id_aluno, p_id_professor) ORDER BY id FOR SHARE;

    IF NOT EXISTS (SELECT 1 FROM public.usuarios
        WHERE id = p_id_aluno AND ativo IS TRUE AND funcao = 'aluno') THEN
        RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.usuarios
        WHERE id = p_id_professor AND ativo IS TRUE AND funcao = 'professor') THEN
        RAISE EXCEPTION 'PROFESSOR_NAO_ENCONTRADO';
    END IF;

    -- Serializa tentativas da mesma conta, inclusive em orientadores diferentes.
    PERFORM pg_advisory_xact_lock(hashtextextended('inscricao:' || p_id_aluno::TEXT, 0));
    IF EXISTS (SELECT 1 FROM public.projetos_tca WHERE id_aluno = p_id_aluno) THEN
        RAISE EXCEPTION 'JA_INSCRITO';
    END IF;

    SELECT * INTO v_vaga FROM public.vagas_orientacao
    WHERE id_professor = p_id_professor FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROFESSOR_NAO_ENCONTRADO'; END IF;
    IF (v_vaga.vagas_ocupadas < v_vaga.limite_vagas) IS NOT TRUE THEN
        RAISE EXCEPTION 'VAGAS_ESGOTADAS';
    END IF;

    UPDATE public.vagas_orientacao SET vagas_ocupadas = vagas_ocupadas + 1
    WHERE id = v_vaga.id;
    INSERT INTO public.projetos_tca (id_aluno, id_professor, tema_proposto, status)
    VALUES (p_id_aluno, p_id_professor, p_tema, 'inscrito') RETURNING id INTO v_projeto_id;
    RETURN json_build_object('id_projeto', v_projeto_id, 'id_aluno', p_id_aluno,
        'id_professor', p_id_professor, 'tema_proposto', p_tema, 'status', 'inscrito');
END;
$$;

-- Entrada histórica preserva assinatura e passa pela mesma validação.
-- auth.uid() ausente resulta em recusa; execução continua exclusiva do backend.
CREATE OR REPLACE FUNCTION public.fn_inscrever_aluno(p_id_professor UUID, p_tema TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RETURN (public.inscrever_aluno_atomico(auth.uid(), p_id_professor, p_tema)->>'id_projeto')::UUID;
END;
$$;

CREATE OR REPLACE FUNCTION public.registrar_versao_projeto(
    p_id UUID, p_id_projeto UUID, p_id_ator UUID, p_nome_original TEXT,
    p_tipo_original TEXT, p_tamanho_original BIGINT, p_sha256_original TEXT,
    p_chave_original TEXT
)
RETURNS public.versoes_projeto LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_projeto public.projetos_tca%ROWTYPE;
    v_numero INTEGER;
    v_total INTEGER;
    v_resultado public.versoes_projeto%ROWTYPE;
BEGIN
    PERFORM id FROM public.usuarios
    WHERE id = p_id_ator AND ativo IS TRUE AND funcao = 'aluno' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    SELECT * INTO v_projeto FROM public.projetos_tca
    WHERE id = p_id_projeto AND id_aluno = p_id_ator FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
    IF (v_projeto.status IN ('inscrito', 'em_producao', 'ajustes_requeridos')) IS NOT TRUE THEN
        RAISE EXCEPTION 'UPLOAD_BLOQUEADO_PELO_ESTADO';
    END IF;

    -- Preserva o lock de versões; estado/vínculo ficam protegidos pelo lock acima.
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::TEXT, 0));
    IF EXISTS (SELECT 1 FROM public.versoes_projeto
        WHERE id_projeto = p_id_projeto AND sha256_original = p_sha256_original) THEN
        RAISE EXCEPTION 'ARQUIVO_DUPLICADO';
    END IF;
    SELECT COUNT(*), COALESCE(MAX(numero_versao), 0) + 1 INTO v_total, v_numero
    FROM public.versoes_projeto WHERE id_projeto = p_id_projeto;
    IF v_total >= 10 THEN RAISE EXCEPTION 'LIMITE_DE_VERSOES'; END IF;

    INSERT INTO public.versoes_projeto (
        id, id_projeto, numero_versao, nome_original, tipo_original,
        tamanho_original, sha256_original, chave_original, estado, enviado_por
    ) VALUES (
        p_id, p_id_projeto, v_numero, p_nome_original, p_tipo_original,
        p_tamanho_original, p_sha256_original, p_chave_original,
        CASE WHEN p_tipo_original = 'application/pdf' THEN 'pronto' ELSE 'aguardando_conversao' END,
        p_id_ator
    ) RETURNING * INTO v_resultado;
    RETURN v_resultado;
END;
$$;

CREATE OR REPLACE FUNCTION public.salvar_revisao_versao(
    p_id UUID, p_id_versao UUID, p_id_professor UUID, p_parecer TEXT, p_concluida BOOLEAN
)
RETURNS public.revisoes_versao LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_resultado public.revisoes_versao%ROWTYPE;
BEGIN
    PERFORM id FROM public.usuarios
    WHERE id = p_id_professor AND ativo IS TRUE AND funcao = 'professor' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    PERFORM p.id FROM public.projetos_tca p
    JOIN public.versoes_projeto v ON v.id_projeto = p.id
    WHERE v.id = p_id_versao AND p.id_professor = p_id_professor
    FOR SHARE OF p, v;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA'; END IF;

    INSERT INTO public.revisoes_versao (
        id, id_versao, id_professor, parecer, concluida, corrigida_em
    ) VALUES (
        p_id, p_id_versao, p_id_professor, trim(p_parecer), p_concluida,
        CASE WHEN p_concluida THEN NOW() ELSE NULL END
    ) ON CONFLICT (id_versao) DO UPDATE SET
        parecer = EXCLUDED.parecer, concluida = EXCLUDED.concluida,
        corrigida_em = CASE WHEN EXCLUDED.concluida THEN NOW() ELSE NULL END,
        atualizado_em = NOW()
    WHERE public.revisoes_versao.id_professor = EXCLUDED.id_professor
    RETURNING * INTO v_resultado;
    IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA'; END IF;
    RETURN v_resultado;
END;
$$;

CREATE OR REPLACE FUNCTION public.enviar_mensagem_projeto(
    p_id UUID, p_id_projeto UUID, p_id_versao UUID, p_id_ator UUID,
    p_requisicao_cliente UUID, p_conteudo TEXT
)
RETURNS public.mensagens_projeto LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_projeto public.projetos_tca%ROWTYPE;
    v_funcao public.funcao_usuario;
    v_destinatario UUID;
    v_resultado public.mensagens_projeto%ROWTYPE;
BEGIN
    SELECT funcao INTO v_funcao FROM public.usuarios
    WHERE id = p_id_ator AND ativo IS TRUE AND funcao IN ('aluno', 'professor') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    SELECT * INTO v_projeto FROM public.projetos_tca WHERE id = p_id_projeto FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO'; END IF;
    IF ((v_funcao = 'aluno' AND v_projeto.id_aluno = p_id_ator)
        OR (v_funcao = 'professor' AND v_projeto.id_professor = p_id_ator)) IS NOT TRUE THEN
        RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';
    END IF;

    IF p_id_versao IS NOT NULL THEN
        PERFORM id FROM public.versoes_projeto
        WHERE id = p_id_versao AND id_projeto = p_id_projeto FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'VERSAO_INVALIDA'; END IF;
    END IF;

    INSERT INTO public.mensagens_projeto (
        id, id_projeto, id_versao, enviado_por, requisicao_cliente, conteudo
    ) VALUES (
        p_id, p_id_projeto, p_id_versao, p_id_ator, p_requisicao_cliente, trim(p_conteudo)
    ) ON CONFLICT (enviado_por, requisicao_cliente) DO NOTHING RETURNING * INTO v_resultado;
    IF NOT FOUND THEN
        SELECT * INTO v_resultado FROM public.mensagens_projeto
        WHERE enviado_por = p_id_ator AND requisicao_cliente = p_requisicao_cliente;
        IF NOT FOUND OR v_resultado.id_projeto IS DISTINCT FROM p_id_projeto THEN
            RAISE EXCEPTION 'REQUISICAO_REUTILIZADA';
        END IF;
        RETURN v_resultado;
    END IF;

    v_destinatario := CASE WHEN v_funcao = 'aluno' THEN v_projeto.id_professor ELSE v_projeto.id_aluno END;
    INSERT INTO public.notificacoes (id_usuario, tipo, titulo, corpo, link, chave_dedup)
    VALUES (v_destinatario, 'nova_mensagem', 'Nova mensagem no TCA', left(trim(p_conteudo), 500),
        CASE WHEN v_funcao = 'aluno' THEN '/teacher' ELSE '/messages' END,
        'message:' || v_resultado.id::TEXT)
    ON CONFLICT (id_usuario, chave_dedup) DO NOTHING;
    RETURN v_resultado;
END;
$$;

CREATE OR REPLACE FUNCTION public.alterar_tema_projeto(
    p_id_aluno UUID, p_tema TEXT
)
RETURNS public.projetos_tca LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_projeto public.projetos_tca%ROWTYPE;
BEGIN
    PERFORM id FROM public.usuarios
    WHERE id = p_id_aluno AND ativo IS TRUE AND funcao = 'aluno' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    SELECT * INTO v_projeto FROM public.projetos_tca
    WHERE id_aluno = p_id_aluno FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
    IF (v_projeto.status IN ('inscrito', 'em_producao')) IS NOT TRUE THEN
        RAISE EXCEPTION 'TEMA_BLOQUEADO';
    END IF;

    UPDATE public.projetos_tca SET tema_proposto = p_tema, atualizado_em = NOW()
    WHERE id = v_projeto.id AND id_aluno = p_id_aluno
      AND status IN ('inscrito', 'em_producao')
    RETURNING * INTO v_projeto;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJECT_STATE_CHANGED'; END IF;
    RETURN v_projeto;
END;
$$;

CREATE OR REPLACE FUNCTION public.enviar_projeto_banca(
    p_id_professor UUID, p_id_projeto UUID
)
RETURNS public.projetos_tca LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_projeto public.projetos_tca%ROWTYPE;
BEGIN
    PERFORM id FROM public.usuarios
    WHERE id = p_id_professor AND ativo IS TRUE AND funcao = 'professor' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    SELECT * INTO v_projeto FROM public.projetos_tca
    WHERE id = p_id_projeto FOR UPDATE;
    IF NOT FOUND OR v_projeto.id_professor IS DISTINCT FROM p_id_professor THEN
        RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';
    END IF;
    IF v_projeto.status IS DISTINCT FROM 'em_producao' THEN
        RAISE EXCEPTION 'ESTADO_INVALIDO';
    END IF;

    UPDATE public.projetos_tca SET status = 'enviado_banca', atualizado_em = NOW()
    WHERE id = p_id_projeto AND id_professor = p_id_professor AND status = 'em_producao'
    RETURNING * INTO v_projeto;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJECT_STATE_CHANGED'; END IF;
    RETURN v_projeto;
END;
$$;

CREATE OR REPLACE FUNCTION public.marcar_leitura_canal(
    p_id_usuario UUID, p_id_projeto UUID, p_lido_ate TIMESTAMPTZ
)
RETURNS public.leituras_canal LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_funcao public.funcao_usuario;
    v_projeto public.projetos_tca%ROWTYPE;
    v_resultado public.leituras_canal%ROWTYPE;
BEGIN
    SELECT funcao INTO v_funcao FROM public.usuarios
    WHERE id = p_id_usuario AND ativo IS TRUE
      AND funcao IN ('aluno', 'professor') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
    SELECT * INTO v_projeto FROM public.projetos_tca WHERE id = p_id_projeto FOR SHARE;
    IF NOT FOUND OR ((v_funcao = 'aluno' AND v_projeto.id_aluno = p_id_usuario)
        OR (v_funcao = 'professor' AND v_projeto.id_professor = p_id_usuario)) IS NOT TRUE THEN
        RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';
    END IF;
    INSERT INTO public.leituras_canal (id_projeto, id_usuario, lido_ate, atualizado_em)
    VALUES (p_id_projeto, p_id_usuario, p_lido_ate, NOW())
    ON CONFLICT (id_projeto, id_usuario) DO UPDATE SET
        lido_ate = EXCLUDED.lido_ate, atualizado_em = NOW()
    RETURNING * INTO v_resultado;
    RETURN v_resultado;
END;
$$;

CREATE OR REPLACE FUNCTION public.marcar_notificacao_lida(
    p_id_usuario UUID, p_id_notificacao UUID, p_lida_em TIMESTAMPTZ
)
RETURNS public.notificacoes LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_resultado public.notificacoes%ROWTYPE;
BEGIN
    PERFORM id FROM public.usuarios
    WHERE id = p_id_usuario AND ativo IS TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
    UPDATE public.notificacoes SET lida_em = p_lida_em
    WHERE id = p_id_notificacao AND id_usuario = p_id_usuario
    RETURNING * INTO v_resultado;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOTIFICACAO_NAO_ENCONTRADA'; END IF;
    RETURN v_resultado;
END;
$$;

-- Nenhum caminho direto é aberto ao navegador. CREATE OR REPLACE preserva
-- proprietários atuais; sua adequação deve ser conferida na homologação (A04).
REVOKE ALL ON FUNCTION public.fn_get_minha_funcao() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_inscrever_aluno(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inscrever_aluno_atomico(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.registrar_versao_projeto(UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.salvar_revisao_versao(UUID, UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enviar_mensagem_projeto(UUID, UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.alterar_tema_projeto(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enviar_projeto_banca(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.marcar_leitura_canal(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.marcar_notificacao_lida(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_inscrever_aluno(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.inscrever_aluno_atomico(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.registrar_versao_projeto(UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.salvar_revisao_versao(UUID, UUID, UUID, TEXT, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.enviar_mensagem_projeto(UUID, UUID, UUID, UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.alterar_tema_projeto(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.enviar_projeto_banca(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.marcar_leitura_canal(UUID, UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.marcar_notificacao_lida(UUID, UUID, TIMESTAMPTZ) TO service_role;

COMMIT;
