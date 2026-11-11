-- SGTCA — P1/P6: fundação incremental de funções, permissões e auditoria.
-- Autorizada para desenvolvimento/homologação local em 11/09/2026.
--
-- A API valida o token e, dentro da mesma transação/conexão, define com
-- set_config(..., true) sgtca.actor_id e sgtca.request_id. Esses valores não
-- são evidência criptográfica: quem comprometer a credencial do backend pode
-- forjá-los. O papel sgtca_api não deve ser exposto ao navegador.
--
-- Protocolo de lock para mutações atuais e futuras:
-- 1. exigir_ator adquire advisory lock exclusivo sgtca:auth:<uuid> e FOR SHARE
--    no perfil até o fim da transação;
-- 2. operações comuns revalidam permissão, vínculo, recurso, estado e prazo;
-- 3. gestão entre ator/alvo tenta o lock do alvo sem espera. Se ele estiver
--    ocupado, retorna SGTCA_AUTORIZACAO_OCUPADA (conflito recuperável/409),
--    sem mutação parcial e sem repetição automática;
-- 4. bloquear/mutar o recurso e gravar o evento na mesma transação.
-- Uma operação futura que precise bloquear vários sujeitos deve fazê-lo em
-- ordem crescente antes da guarda, com suporte correspondente no gateway.
-- Escopos fornecidos às guardas devem ser derivados do recurso pela API. Um
-- escopo recebido do navegador nunca é, por si só, fonte de autorização.

BEGIN;

DO $$
DECLARE
    v_role RECORD;
BEGIN
    IF to_regclass('public.usuarios') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: public.usuarios é obrigatória';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'usuarios'
          AND column_name = 'ativo'
    ) THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique a migração de contas ativas antes desta fundação';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_owner') THEN
        EXECUTE 'CREATE ROLE sgtca_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_api') THEN
        EXECUTE 'CREATE ROLE sgtca_api NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS';
    END IF;

    FOR v_role IN
        SELECT * FROM pg_roles WHERE rolname IN ('sgtca_owner', 'sgtca_api')
    LOOP
        IF v_role.rolcanlogin OR v_role.rolsuper OR v_role.rolcreatedb
           OR v_role.rolcreaterole OR v_role.rolinherit OR v_role.rolreplication
           OR v_role.rolbypassrls THEN
            RAISE EXCEPTION 'PAPEL_CONFLITANTE: % possui atributos incompatíveis', v_role.rolname;
        END IF;
        IF EXISTS (
            SELECT 1 FROM pg_auth_members
            WHERE member = (SELECT oid FROM pg_roles WHERE rolname = v_role.rolname)
        ) THEN
            RAISE EXCEPTION 'PAPEL_CONFLITANTE: % herda outro papel', v_role.rolname;
        END IF;
    END LOOP;

    IF to_regnamespace('sgtca') IS NULL THEN
        EXECUTE 'CREATE SCHEMA sgtca AUTHORIZATION sgtca_owner';
    ELSIF (SELECT nspowner FROM pg_namespace WHERE nspname = 'sgtca')
          IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname = 'sgtca_owner') THEN
        RAISE EXCEPTION 'SCHEMA_CONFLITANTE: sgtca não pertence a sgtca_owner';
    END IF;
END;
$$;

REVOKE ALL ON SCHEMA sgtca FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
GRANT USAGE ON SCHEMA sgtca TO sgtca_api;

-- O dono precisa somente identificar/validar o perfil legado. UPDATE(id) é o
-- privilégio mínimo exigido pelo PostgreSQL para SELECT ... FOR SHARE; uma
-- política restritiva abaixo impede que ele use esse privilégio para escrita.
REVOKE ALL ON TABLE public.usuarios FROM sgtca_owner;
GRANT SELECT (id, ativo, funcao), UPDATE (id), REFERENCES (id)
    ON public.usuarios TO sgtca_owner;

DROP POLICY IF EXISTS sgtca_owner_perfil_minimo ON public.usuarios;
CREATE POLICY sgtca_owner_perfil_minimo
    ON public.usuarios FOR SELECT TO sgtca_owner
    USING (TRUE);

DROP POLICY IF EXISTS sgtca_owner_bloqueio_escrita ON public.usuarios;
CREATE POLICY sgtca_owner_bloqueio_escrita
    ON public.usuarios AS RESTRICTIVE FOR UPDATE TO sgtca_owner
    USING (FALSE)
    WITH CHECK (FALSE);

CREATE TABLE IF NOT EXISTS sgtca.funcoes_institucionais (
    codigo          TEXT PRIMARY KEY,
    nome            TEXT NOT NULL,
    descricao       TEXT NOT NULL,
    ativa           BOOLEAN NOT NULL DEFAULT TRUE,
    criada_em       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_funcao_codigo CHECK (codigo ~ '^[a-z][a-z0-9_.]{2,79}$'),
    CONSTRAINT chk_funcao_nome CHECK (char_length(trim(nome)) BETWEEN 2 AND 100),
    CONSTRAINT chk_funcao_descricao CHECK (char_length(trim(descricao)) BETWEEN 8 AND 500)
);

CREATE TABLE IF NOT EXISTS sgtca.permissoes (
    codigo          TEXT PRIMARY KEY,
    descricao       TEXT NOT NULL,
    ativa           BOOLEAN NOT NULL DEFAULT TRUE,
    criada_em       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_permissao_codigo CHECK (codigo ~ '^[a-z][a-z0-9_.]{2,99}$'),
    CONSTRAINT chk_permissao_descricao CHECK (char_length(trim(descricao)) BETWEEN 8 AND 500)
);

CREATE TABLE IF NOT EXISTS sgtca.funcoes_permissoes (
    funcao_codigo       TEXT NOT NULL REFERENCES sgtca.funcoes_institucionais(codigo) ON DELETE RESTRICT,
    permissao_codigo    TEXT NOT NULL REFERENCES sgtca.permissoes(codigo) ON DELETE RESTRICT,
    criada_em           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (funcao_codigo, permissao_codigo)
);

CREATE TABLE IF NOT EXISTS sgtca.atribuicoes_funcoes (
    id                  UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_usuario          UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    funcao_codigo       TEXT NOT NULL REFERENCES sgtca.funcoes_institucionais(codigo) ON DELETE RESTRICT,
    escopo_tipo         TEXT NOT NULL DEFAULT 'global',
    escopo_id           UUID,
    inicio_em           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    fim_em              TIMESTAMPTZ,
    revogada_em         TIMESTAMPTZ,
    concedida_por       UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    revogada_por        UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    motivo_concessao    TEXT NOT NULL,
    motivo_revogacao    TEXT,
    criada_em           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_atribuicao_escopo_tipo CHECK (
        escopo_tipo IN ('global', 'ciclo', 'turma', 'campanha', 'projeto', 'banca')
    ),
    CONSTRAINT chk_atribuicao_escopo_id CHECK (
        (escopo_tipo = 'global' AND escopo_id IS NULL)
        OR (escopo_tipo <> 'global' AND escopo_id IS NOT NULL)
    ),
    CONSTRAINT chk_atribuicao_vigencia CHECK (fim_em IS NULL OR fim_em > inicio_em),
    CONSTRAINT chk_atribuicao_revogacao CHECK (
        (revogada_em IS NULL AND revogada_por IS NULL AND motivo_revogacao IS NULL)
        OR (revogada_em IS NOT NULL AND revogada_por IS NOT NULL
            AND motivo_revogacao IS NOT NULL
            AND char_length(trim(motivo_revogacao)) BETWEEN 8 AND 1000)
    ),
    CONSTRAINT chk_atribuicao_motivo CHECK (
        char_length(trim(motivo_concessao)) BETWEEN 8 AND 1000
    )
);

CREATE INDEX IF NOT EXISTS idx_atribuicoes_usuario_vigencia
    ON sgtca.atribuicoes_funcoes (id_usuario, inicio_em, fim_em)
    WHERE revogada_em IS NULL;
CREATE INDEX IF NOT EXISTS idx_atribuicoes_funcao_escopo
    ON sgtca.atribuicoes_funcoes (funcao_codigo, escopo_tipo, escopo_id)
    WHERE revogada_em IS NULL;

CREATE TABLE IF NOT EXISTS sgtca.bloqueios_permissoes (
    id                  UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_usuario          UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    permissao_codigo    TEXT NOT NULL REFERENCES sgtca.permissoes(codigo) ON DELETE RESTRICT,
    escopo_tipo         TEXT NOT NULL DEFAULT 'global',
    escopo_id           UUID,
    inicio_em           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    fim_em              TIMESTAMPTZ,
    revogada_em         TIMESTAMPTZ,
    criado_por          UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    revogado_por        UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    motivo              TEXT NOT NULL,
    motivo_revogacao    TEXT,
    criada_em           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_bloqueio_escopo_tipo CHECK (
        escopo_tipo IN ('global', 'ciclo', 'turma', 'campanha', 'projeto', 'banca')
    ),
    CONSTRAINT chk_bloqueio_escopo_id CHECK (
        (escopo_tipo = 'global' AND escopo_id IS NULL)
        OR (escopo_tipo <> 'global' AND escopo_id IS NOT NULL)
    ),
    CONSTRAINT chk_bloqueio_vigencia CHECK (fim_em IS NULL OR fim_em > inicio_em),
    CONSTRAINT chk_bloqueio_motivo CHECK (char_length(trim(motivo)) BETWEEN 8 AND 1000),
    CONSTRAINT chk_bloqueio_revogacao CHECK (
        (revogada_em IS NULL AND revogado_por IS NULL AND motivo_revogacao IS NULL)
        OR (revogada_em IS NOT NULL AND revogado_por IS NOT NULL
            AND motivo_revogacao IS NOT NULL
            AND char_length(trim(motivo_revogacao)) BETWEEN 8 AND 1000)
    )
);

CREATE INDEX IF NOT EXISTS idx_bloqueios_usuario_acao_vigencia
    ON sgtca.bloqueios_permissoes
       (id_usuario, permissao_codigo, escopo_tipo, escopo_id, inicio_em, fim_em)
    WHERE revogada_em IS NULL;

CREATE TABLE IF NOT EXISTS sgtca.eventos_auditoria (
    id                  UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    ator_tipo           TEXT NOT NULL,
    id_ator             UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    ator_referencia     TEXT NOT NULL,
    acao                TEXT NOT NULL,
    recurso             TEXT NOT NULL,
    id_recurso          UUID,
    request_id          TEXT,
    metadados           JSONB NOT NULL DEFAULT '{}'::jsonb,
    ocorrido_em         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_evento_ator_tipo CHECK (ator_tipo IN ('usuario', 'migracao')),
    CONSTRAINT chk_evento_ator CHECK (
        (ator_tipo = 'usuario' AND id_ator IS NOT NULL AND ator_referencia = id_ator::TEXT)
        OR (ator_tipo = 'migracao' AND id_ator IS NULL)
    ),
    CONSTRAINT chk_evento_ator_referencia CHECK (char_length(ator_referencia) BETWEEN 1 AND 100),
    CONSTRAINT chk_evento_acao CHECK (char_length(acao) BETWEEN 3 AND 100),
    CONSTRAINT chk_evento_recurso CHECK (char_length(recurso) BETWEEN 2 AND 80),
    CONSTRAINT chk_evento_request CHECK (request_id IS NULL OR char_length(request_id) BETWEEN 1 AND 100),
    CONSTRAINT chk_evento_metadados CHECK (jsonb_typeof(metadados) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_ocorrido
    ON sgtca.eventos_auditoria (ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_recurso
    ON sgtca.eventos_auditoria (recurso, id_recurso, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_ator
    ON sgtca.eventos_auditoria (id_ator, ocorrido_em DESC)
    WHERE id_ator IS NOT NULL;

INSERT INTO sgtca.funcoes_institucionais (codigo, nome, descricao) VALUES
    ('aluno', 'Aluno', 'Atua somente no próprio projeto e nos fluxos acadêmicos vinculados.'),
    ('professor_orientador', 'Professor orientador', 'Atua somente nos projetos para os quais possui vínculo de orientação.'),
    ('avaliador', 'Avaliador', 'Atua somente nas bancas para as quais possui vínculo explícito.'),
    ('coordenacao', 'Coordenação', 'Configura e acompanha o processo acadêmico dentro das permissões concedidas.'),
    ('secretaria', 'Secretaria', 'Apoia cadastros e relatórios administrativos expressamente autorizados.'),
    ('administrador_tecnico', 'Administrador técnico', 'Mantém aspectos técnicos sem acesso acadêmico irrestrito.'),
    ('gestor_permissoes', 'Gestor de permissões', 'Concede e revoga funções institucionais com justificativa e auditoria.')
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO sgtca.permissoes (codigo, descricao) VALUES
    ('projeto.proprio.acessar', 'Acessar projeto próprio quando vínculo, estado e prazo permitirem.'),
    ('projeto.orientado.acessar', 'Acessar projeto orientado quando vínculo, estado e prazo permitirem.'),
    ('banca.atribuida.acessar', 'Acessar banca atribuída quando liberações, estado e prazo permitirem.'),
    ('repositorio.publicado.consultar', 'Consultar somente trabalhos finais aprovados e publicados.'),
    ('campanhas.gerenciar', 'Gerenciar campanhas acadêmicas dentro do escopo concedido.'),
    ('usuarios.cadastros.gerenciar', 'Gerenciar somente cadastros institucionais autorizados.'),
    ('relatorios.administrativos.gerar', 'Gerar relatórios administrativos com minimização e escopo.'),
    ('infraestrutura.gerenciar', 'Executar operações técnicas sem acesso acadêmico implícito.'),
    ('permissoes.gerenciar', 'Conceder e revogar funções; exige concessão global e justificativa.')
ON CONFLICT (codigo) DO NOTHING;

-- Permissões indicam capacidade abstrata. Cada função de domínio ainda deve
-- conferir vínculo, recurso, estado, campos e prazo sob lock.
INSERT INTO sgtca.funcoes_permissoes (funcao_codigo, permissao_codigo) VALUES
    ('aluno', 'projeto.proprio.acessar'),
    ('aluno', 'repositorio.publicado.consultar'),
    ('professor_orientador', 'projeto.orientado.acessar'),
    ('professor_orientador', 'repositorio.publicado.consultar'),
    ('avaliador', 'banca.atribuida.acessar'),
    ('avaliador', 'repositorio.publicado.consultar'),
    ('coordenacao', 'campanhas.gerenciar'),
    ('coordenacao', 'relatorios.administrativos.gerar'),
    ('coordenacao', 'repositorio.publicado.consultar'),
    ('secretaria', 'usuarios.cadastros.gerenciar'),
    ('secretaria', 'relatorios.administrativos.gerar'),
    ('secretaria', 'repositorio.publicado.consultar'),
    ('administrador_tecnico', 'infraestrutura.gerenciar'),
    ('gestor_permissoes', 'permissoes.gerenciar')
ON CONFLICT (funcao_codigo, permissao_codigo) DO NOTHING;

-- Compatibilidade incremental: preserva papéis acadêmicos legados. O antigo
-- admin fica deliberadamente sem atribuição e não recebe novos poderes.
WITH candidatos AS (
    SELECT u.id,
           CASE u.funcao::TEXT
               WHEN 'aluno' THEN 'aluno'
               WHEN 'professor' THEN 'professor_orientador'
               WHEN 'avaliador' THEN 'avaliador'
           END AS funcao_codigo
    FROM public.usuarios u
    WHERE u.funcao::TEXT IN ('aluno', 'professor', 'avaliador')
), inseridas AS (
    INSERT INTO sgtca.atribuicoes_funcoes (
        id_usuario, funcao_codigo, escopo_tipo, motivo_concessao
    )
    SELECT c.id, c.funcao_codigo, 'global',
           'Migração explícita do perfil acadêmico legado 202609110008.'
    FROM candidatos c
    WHERE NOT EXISTS (
        SELECT 1 FROM sgtca.atribuicoes_funcoes a
        WHERE a.id_usuario = c.id AND a.funcao_codigo = c.funcao_codigo
          AND a.escopo_tipo = 'global' AND a.escopo_id IS NULL
          AND a.revogada_em IS NULL
    )
    RETURNING id, id_usuario, funcao_codigo
)
INSERT INTO sgtca.eventos_auditoria (
    ator_tipo, ator_referencia, acao, recurso, id_recurso, metadados
)
SELECT 'migracao', current_user, 'funcao.legado_migrada', 'atribuicao_funcao', i.id,
       jsonb_build_object('id_usuario', i.id_usuario, 'funcao', i.funcao_codigo)
FROM inseridas i;

CREATE OR REPLACE FUNCTION sgtca._ator_configurado()
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_texto TEXT;
BEGIN
    v_texto := NULLIF(current_setting('sgtca.actor_id', true), '');
    IF v_texto IS NULL THEN
        RAISE EXCEPTION 'SGTCA_ATOR_AUSENTE';
    END IF;
    BEGIN
        RETURN v_texto::UUID;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'SGTCA_ATOR_INVALIDO';
    END;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca._validar_escopos(
    p_tipos TEXT[], p_ids UUID[]
)
RETURNS VOID
LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_tipo TEXT;
    v_id UUID;
BEGIN
    IF cardinality(COALESCE(p_tipos, ARRAY[]::TEXT[]))
       IS DISTINCT FROM cardinality(COALESCE(p_ids, ARRAY[]::UUID[])) THEN
        RAISE EXCEPTION 'SGTCA_ESCOPOS_INVALIDOS';
    END IF;
    FOR v_tipo, v_id IN
        SELECT d.tipo, d.id
        FROM unnest(
            COALESCE(p_tipos, ARRAY[]::TEXT[]),
            COALESCE(p_ids, ARRAY[]::UUID[])
        ) AS d(tipo, id)
    LOOP
        IF v_tipo IS NULL OR v_tipo NOT IN ('ciclo', 'turma', 'campanha', 'projeto', 'banca')
           OR v_id IS NULL THEN
            RAISE EXCEPTION 'SGTCA_ESCOPOS_INVALIDOS';
        END IF;
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca._possui_permissao(
    p_ator UUID,
    p_permissao TEXT,
    p_escopos_tipo TEXT[] DEFAULT ARRAY[]::TEXT[],
    p_escopos_id UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_agora TIMESTAMPTZ := clock_timestamp();
BEGIN
    PERFORM sgtca._validar_escopos(p_escopos_tipo, p_escopos_id);

    IF p_permissao IS NULL OR NOT EXISTS (
        SELECT 1 FROM sgtca.permissoes p
        WHERE p.codigo = p_permissao AND p.ativa IS TRUE
    ) THEN
        RETURN FALSE;
    END IF;

    -- Bloqueio vigente e aplicável sempre prevalece, inclusive sobre função global.
    IF EXISTS (
        SELECT 1
        FROM sgtca.bloqueios_permissoes b
        WHERE b.id_usuario = p_ator
          AND b.permissao_codigo = p_permissao
          AND b.revogada_em IS NULL
          AND b.inicio_em <= v_agora
          AND (b.fim_em IS NULL OR b.fim_em > v_agora)
          AND (
              b.escopo_tipo = 'global'
              OR EXISTS (
                  SELECT 1
                  FROM unnest(
                      COALESCE(p_escopos_tipo, ARRAY[]::TEXT[]),
                      COALESCE(p_escopos_id, ARRAY[]::UUID[])
                  ) AS d(tipo, id)
                  WHERE d.tipo = b.escopo_tipo AND d.id = b.escopo_id
              )
          )
    ) THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM sgtca.atribuicoes_funcoes a
        JOIN sgtca.funcoes_institucionais f
          ON f.codigo = a.funcao_codigo AND f.ativa IS TRUE
        JOIN sgtca.funcoes_permissoes fp
          ON fp.funcao_codigo = f.codigo
        WHERE a.id_usuario = p_ator
          AND fp.permissao_codigo = p_permissao
          AND a.revogada_em IS NULL
          AND a.inicio_em <= v_agora
          AND (a.fim_em IS NULL OR a.fim_em > v_agora)
          AND (
              a.escopo_tipo = 'global'
              OR EXISTS (
                  SELECT 1
                  FROM unnest(
                      COALESCE(p_escopos_tipo, ARRAY[]::TEXT[]),
                      COALESCE(p_escopos_id, ARRAY[]::UUID[])
                  ) AS d(tipo, id)
                  WHERE d.tipo = a.escopo_tipo AND d.id = a.escopo_id
              )
          )
    );
END;
$$;

CREATE OR REPLACE FUNCTION sgtca.exigir_ator()
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ator UUID;
BEGIN
    v_ator := sgtca._ator_configurado();
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || v_ator::TEXT, 0));
    PERFORM u.id FROM public.usuarios u
    WHERE u.id = v_ator AND u.ativo IS TRUE
      AND u.funcao::TEXT IN ('admin', 'aluno', 'professor', 'avaliador')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'SGTCA_ATOR_NAO_AUTORIZADO';
    END IF;
    RETURN v_ator;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca.exigir_permissao(
    p_permissao TEXT,
    p_escopos_tipo TEXT[] DEFAULT ARRAY[]::TEXT[],
    p_escopos_id UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ator UUID;
BEGIN
    v_ator := sgtca.exigir_ator();
    IF sgtca._possui_permissao(v_ator, p_permissao, p_escopos_tipo, p_escopos_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    RETURN v_ator;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca.contexto_sessao()
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ator UUID;
    v_agora TIMESTAMPTZ;
    v_funcoes JSONB;
    v_concessoes JSONB;
BEGIN
    v_ator := sgtca.exigir_ator();
    -- exigir_ator pode aguardar um lock de autorização. A vigência precisa ser
    -- avaliada depois dessa espera, com o instante efetivo da resposta.
    v_agora := clock_timestamp();

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'codigo', a.funcao_codigo,
        'escopo_tipo', a.escopo_tipo,
        'escopo_id', a.escopo_id,
        'inicio_em', a.inicio_em,
        'fim_em', a.fim_em
    ) ORDER BY a.funcao_codigo, a.escopo_tipo, a.escopo_id), '[]'::JSONB)
    INTO v_funcoes
    FROM sgtca.atribuicoes_funcoes a
    JOIN sgtca.funcoes_institucionais f ON f.codigo = a.funcao_codigo AND f.ativa IS TRUE
    WHERE a.id_usuario = v_ator AND a.revogada_em IS NULL
      AND a.inicio_em <= v_agora AND (a.fim_em IS NULL OR a.fim_em > v_agora);

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'permissao', x.permissao_codigo,
        'via_funcao', x.funcao_codigo,
        'escopo_tipo', x.escopo_tipo,
        'escopo_id', x.escopo_id,
        'fim_em', x.fim_em,
        'bloqueada_globalmente', EXISTS (
            SELECT 1 FROM sgtca.bloqueios_permissoes b
            WHERE b.id_usuario = v_ator
              AND b.permissao_codigo = x.permissao_codigo
              AND b.escopo_tipo = 'global' AND b.revogada_em IS NULL
              AND b.inicio_em <= v_agora AND (b.fim_em IS NULL OR b.fim_em > v_agora)
        )
    ) ORDER BY x.permissao_codigo, x.funcao_codigo, x.escopo_tipo, x.escopo_id), '[]'::JSONB)
    INTO v_concessoes
    FROM (
        SELECT a.funcao_codigo, fp.permissao_codigo, a.escopo_tipo, a.escopo_id, a.fim_em
        FROM sgtca.atribuicoes_funcoes a
        JOIN sgtca.funcoes_institucionais f ON f.codigo = a.funcao_codigo AND f.ativa IS TRUE
        JOIN sgtca.funcoes_permissoes fp ON fp.funcao_codigo = a.funcao_codigo
        JOIN sgtca.permissoes p ON p.codigo = fp.permissao_codigo AND p.ativa IS TRUE
        WHERE a.id_usuario = v_ator AND a.revogada_em IS NULL
          AND a.inicio_em <= v_agora AND (a.fim_em IS NULL OR a.fim_em > v_agora)
    ) x;

    RETURN jsonb_build_object(
        'ator_id', v_ator,
        'funcoes', v_funcoes,
        'concessoes', v_concessoes
    );
END;
$$;

CREATE OR REPLACE FUNCTION sgtca._registrar_evento(
    p_ator UUID,
    p_acao TEXT,
    p_recurso TEXT,
    p_id_recurso UUID,
    p_metadados JSONB DEFAULT '{}'::JSONB
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id UUID;
    v_request_id TEXT := NULLIF(current_setting('sgtca.request_id', true), '');
BEGIN
    IF p_ator IS NULL OR jsonb_typeof(p_metadados) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'SGTCA_EVENTO_INVALIDO';
    END IF;
    INSERT INTO sgtca.eventos_auditoria (
        ator_tipo, id_ator, ator_referencia, acao, recurso,
        id_recurso, request_id, metadados
    ) VALUES (
        'usuario', p_ator, p_ator::TEXT, p_acao, p_recurso,
        p_id_recurso, v_request_id, p_metadados
    ) RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca.conceder_funcao(
    p_id_usuario UUID,
    p_funcao_codigo TEXT,
    p_escopo_tipo TEXT DEFAULT 'global',
    p_escopo_id UUID DEFAULT NULL,
    p_inicio_em TIMESTAMPTZ DEFAULT clock_timestamp(),
    p_fim_em TIMESTAMPTZ DEFAULT NULL,
    p_motivo TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ator UUID;
    v_id UUID;
BEGIN
    v_ator := sgtca._ator_configurado();
    IF p_id_usuario IS NULL OR p_funcao_codigo IS NULL
       OR p_escopo_tipo NOT IN ('global', 'ciclo', 'turma', 'campanha', 'projeto', 'banca')
       OR ((p_escopo_tipo = 'global') IS DISTINCT FROM (p_escopo_id IS NULL))
       OR p_inicio_em IS NULL OR (p_fim_em IS NOT NULL AND p_fim_em <= p_inicio_em)
       OR p_motivo IS NULL OR char_length(trim(p_motivo)) NOT BETWEEN 8 AND 1000 THEN
        RAISE EXCEPTION 'SGTCA_CONCESSAO_INVALIDA';
    END IF;

    -- O gateway já chama exigir_ator antes do callback; a chamada é reentrante.
    v_ator := sgtca.exigir_ator();
    IF p_id_usuario IS DISTINCT FROM v_ator AND NOT pg_try_advisory_xact_lock(
        hashtextextended('sgtca:auth:' || p_id_usuario::TEXT, 0)
    ) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    PERFORM u.id FROM public.usuarios u
    WHERE u.id = p_id_usuario AND u.ativo IS TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ALVO_NAO_AUTORIZADO'; END IF;

    IF sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM sgtca.funcoes_institucionais f
        WHERE f.codigo = p_funcao_codigo AND f.ativa IS TRUE
    ) THEN
        RAISE EXCEPTION 'SGTCA_FUNCAO_DESCONHECIDA';
    END IF;
    IF EXISTS (
        SELECT 1 FROM sgtca.atribuicoes_funcoes a
        WHERE a.id_usuario = p_id_usuario AND a.funcao_codigo = p_funcao_codigo
          AND a.escopo_tipo = p_escopo_tipo AND a.escopo_id IS NOT DISTINCT FROM p_escopo_id
          AND a.revogada_em IS NULL AND a.inicio_em < COALESCE(p_fim_em, 'infinity'::TIMESTAMPTZ)
          AND COALESCE(a.fim_em, 'infinity'::TIMESTAMPTZ) > p_inicio_em
    ) THEN
        RAISE EXCEPTION 'SGTCA_CONCESSAO_SOBREPOSTA';
    END IF;

    INSERT INTO sgtca.atribuicoes_funcoes (
        id_usuario, funcao_codigo, escopo_tipo, escopo_id,
        inicio_em, fim_em, concedida_por, motivo_concessao
    ) VALUES (
        p_id_usuario, p_funcao_codigo, p_escopo_tipo, p_escopo_id,
        p_inicio_em, p_fim_em, v_ator, trim(p_motivo)
    ) RETURNING id INTO v_id;

    PERFORM sgtca._registrar_evento(
        v_ator, 'funcao.concedida', 'atribuicao_funcao', v_id,
        jsonb_build_object(
            'id_usuario', p_id_usuario, 'funcao', p_funcao_codigo,
            'escopo_tipo', p_escopo_tipo, 'escopo_id', p_escopo_id,
            'inicio_em', p_inicio_em, 'fim_em', p_fim_em,
            'motivo_registrado', TRUE
        )
    );
    RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca.revogar_funcao(
    p_id_atribuicao UUID,
    p_motivo TEXT
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ator UUID;
    v_alvo UUID;
    v_funcao TEXT;
BEGIN
    v_ator := sgtca._ator_configurado();
    IF p_id_atribuicao IS NULL OR p_motivo IS NULL
       OR char_length(trim(p_motivo)) NOT BETWEEN 8 AND 1000 THEN
        RAISE EXCEPTION 'SGTCA_REVOGACAO_INVALIDA';
    END IF;
    SELECT a.id_usuario INTO v_alvo
    FROM sgtca.atribuicoes_funcoes a WHERE a.id = p_id_atribuicao;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ATRIBUICAO_NAO_ENCONTRADA'; END IF;

    v_ator := sgtca.exigir_ator();
    IF v_alvo IS DISTINCT FROM v_ator AND NOT pg_try_advisory_xact_lock(
        hashtextextended('sgtca:auth:' || v_alvo::TEXT, 0)
    ) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    -- Atribuições de conta já inativa também podem ser revogadas; inatividade
    -- continua negando todo acesso, mas não impede saneamento administrativo.
    PERFORM u.id FROM public.usuarios u WHERE u.id = v_alvo FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ALVO_NAO_ENCONTRADO'; END IF;

    IF sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;

    SELECT a.id_usuario, a.funcao_codigo INTO v_alvo, v_funcao
    FROM sgtca.atribuicoes_funcoes a
    WHERE a.id = p_id_atribuicao FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ATRIBUICAO_NAO_ENCONTRADA'; END IF;
    IF EXISTS (
        SELECT 1 FROM sgtca.atribuicoes_funcoes a
        WHERE a.id = p_id_atribuicao AND a.revogada_em IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'SGTCA_ATRIBUICAO_JA_REVOGADA';
    END IF;

    UPDATE sgtca.atribuicoes_funcoes
    SET revogada_em = clock_timestamp(), revogada_por = v_ator,
        motivo_revogacao = trim(p_motivo)
    WHERE id = p_id_atribuicao AND revogada_em IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ATRIBUICAO_JA_REVOGADA'; END IF;

    PERFORM sgtca._registrar_evento(
        v_ator, 'funcao.revogada', 'atribuicao_funcao', p_id_atribuicao,
        jsonb_build_object(
            'id_usuario', v_alvo, 'funcao', v_funcao,
            'motivo_registrado', TRUE
        )
    );
    RETURN p_id_atribuicao;
END;
$$;

-- Ação única do migrador para estabelecer a primeira autoridade. Não recebe
-- EXECUTE por sgtca_api nem por papéis de plataforma e não é bootstrap aberto.
CREATE OR REPLACE FUNCTION sgtca.inicializar_primeiro_gestor(
    p_id_usuario UUID,
    p_motivo TEXT
)
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_id UUID;
BEGIN
    IF p_id_usuario IS NULL OR p_motivo IS NULL
       OR char_length(trim(p_motivo)) NOT BETWEEN 8 AND 1000 THEN
        RAISE EXCEPTION 'SGTCA_INICIALIZACAO_INVALIDA';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:primeiro_gestor', 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || p_id_usuario::TEXT, 0));
    PERFORM u.id FROM public.usuarios u
    WHERE u.id = p_id_usuario AND u.ativo IS TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ALVO_NAO_AUTORIZADO'; END IF;
    IF EXISTS (
        SELECT 1
        FROM sgtca.atribuicoes_funcoes a
        JOIN sgtca.funcoes_permissoes fp ON fp.funcao_codigo = a.funcao_codigo
        WHERE fp.permissao_codigo = 'permissoes.gerenciar'
          AND a.revogada_em IS NULL AND a.inicio_em <= clock_timestamp()
          AND (a.fim_em IS NULL OR a.fim_em > clock_timestamp())
    ) THEN
        RAISE EXCEPTION 'SGTCA_PRIMEIRO_GESTOR_JA_EXISTE';
    END IF;

    INSERT INTO sgtca.atribuicoes_funcoes (
        id_usuario, funcao_codigo, escopo_tipo, motivo_concessao
    ) VALUES (
        p_id_usuario, 'gestor_permissoes', 'global', trim(p_motivo)
    ) RETURNING id INTO v_id;
    INSERT INTO sgtca.eventos_auditoria (
        ator_tipo, ator_referencia, acao, recurso, id_recurso, metadados
    ) VALUES (
        'migracao', current_user, 'permissoes.primeiro_gestor',
        'atribuicao_funcao', v_id,
        jsonb_build_object('id_usuario', p_id_usuario, 'motivo_registrado', TRUE)
    );
    RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION sgtca._impedir_alteracao_auditoria()
RETURNS TRIGGER
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'SGTCA_AUDITORIA_APPEND_ONLY';
END;
$$;

DROP TRIGGER IF EXISTS trg_eventos_auditoria_append_only_row ON sgtca.eventos_auditoria;
CREATE TRIGGER trg_eventos_auditoria_append_only_row
BEFORE UPDATE OR DELETE ON sgtca.eventos_auditoria
FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();

DROP TRIGGER IF EXISTS trg_eventos_auditoria_append_only_truncate ON sgtca.eventos_auditoria;
CREATE TRIGGER trg_eventos_auditoria_append_only_truncate
BEFORE TRUNCATE ON sgtca.eventos_auditoria
FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();

-- Todos os objetos protegidos pertencem ao papel sem login.
ALTER TABLE sgtca.funcoes_institucionais OWNER TO sgtca_owner;
ALTER TABLE sgtca.permissoes OWNER TO sgtca_owner;
ALTER TABLE sgtca.funcoes_permissoes OWNER TO sgtca_owner;
ALTER TABLE sgtca.atribuicoes_funcoes OWNER TO sgtca_owner;
ALTER TABLE sgtca.bloqueios_permissoes OWNER TO sgtca_owner;
ALTER TABLE sgtca.eventos_auditoria OWNER TO sgtca_owner;

ALTER FUNCTION sgtca._ator_configurado() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._validar_escopos(TEXT[], UUID[]) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._possui_permissao(UUID, TEXT, TEXT[], UUID[]) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.exigir_ator() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.exigir_permissao(TEXT, TEXT[], UUID[]) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.contexto_sessao() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._registrar_evento(UUID, TEXT, TEXT, UUID, JSONB) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.conceder_funcao(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.revogar_funcao(UUID, TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.inicializar_primeiro_gestor(UUID, TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._impedir_alteracao_auditoria() OWNER TO sgtca_owner;

-- RLS sem política para o runtime: todas as leituras/escritas diretas negam.
-- A política do dono mantém as funções SECURITY DEFINER funcionais mesmo com
-- FORCE ROW LEVEL SECURITY.
ALTER TABLE sgtca.funcoes_institucionais ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.funcoes_institucionais FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.permissoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.permissoes FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.funcoes_permissoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.funcoes_permissoes FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.atribuicoes_funcoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.atribuicoes_funcoes FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.bloqueios_permissoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.bloqueios_permissoes FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.eventos_auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.eventos_auditoria FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_tabela TEXT;
BEGIN
    FOREACH v_tabela IN ARRAY ARRAY[
        'funcoes_institucionais', 'permissoes', 'funcoes_permissoes',
        'atribuicoes_funcoes', 'bloqueios_permissoes', 'eventos_auditoria'
    ] LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies
            WHERE schemaname = 'sgtca' AND tablename = v_tabela
              AND policyname = 'dono_controlado'
        ) THEN
            EXECUTE format(
                'CREATE POLICY dono_controlado ON sgtca.%I FOR ALL TO sgtca_owner USING (true) WITH CHECK (true)',
                v_tabela
            );
        END IF;
    END LOOP;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA sgtca
    FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sgtca
    FROM PUBLIC, anon, authenticated, service_role, sgtca_api;

GRANT EXECUTE ON FUNCTION sgtca.exigir_ator() TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.exigir_permissao(TEXT, TEXT[], UUID[]) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.contexto_sessao() TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.conceder_funcao(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.revogar_funcao(UUID, TEXT) TO sgtca_api;

ALTER DEFAULT PRIVILEGES FOR ROLE sgtca_owner IN SCHEMA sgtca
    REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
ALTER DEFAULT PRIVILEGES FOR ROLE sgtca_owner IN SCHEMA sgtca
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role, sgtca_api;

COMMENT ON SCHEMA sgtca IS
    'Domínio protegido do SGTCA; runtime usa somente funções autorizadas e identidade transacional definida pela API.';
COMMENT ON FUNCTION sgtca.exigir_ator() IS
    'Valida sgtca.actor_id, serializa alterações de autorização e bloqueia o perfil ativo até o fim da transação.';
COMMENT ON FUNCTION sgtca.exigir_permissao(TEXT, TEXT[], UUID[]) IS
    'Exige permissão vigente; bloqueios explícitos prevalecem. Escopos devem ser derivados do recurso pelo backend.';
COMMENT ON FUNCTION sgtca.contexto_sessao() IS
    'Retorna identidade mínima, funções e concessões vigentes para apresentação; não substitui autorização por operação.';
COMMENT ON TABLE sgtca.eventos_auditoria IS
    'Trilha append-only mínima. Não armazenar texto acadêmico integral, tokens, segredos ou URLs assinadas.';

COMMIT;
