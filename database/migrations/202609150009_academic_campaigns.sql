-- SGTCA — F03/P1: estrutura acadêmica e campanhas de orientação.
-- Autorizada para desenvolvimento/homologação local em 11/09/2026.
-- Depende de 202609110008_permissions_foundation.sql. Não altera os vínculos
-- legados: apenas os identifica em um ciclo/campanha próprios.

BEGIN;

DO $$
BEGIN
    IF to_regclass('sgtca.eventos_auditoria') IS NULL
       OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique 202609110008 antes das campanhas';
    END IF;
    IF to_regclass('public.projetos_tca') IS NULL
       OR to_regclass('public.vagas_orientacao') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: tabelas legadas de orientação são obrigatórias';
    END IF;
END;
$$;

-- O dono protegido lê somente os identificadores necessários para validar
-- pessoas e preservar a fotografia de vínculos legados.
GRANT SELECT (id, id_aluno, id_professor, criado_em), REFERENCES (id)
    ON public.projetos_tca TO sgtca_owner;
GRANT SELECT (id, id_professor, limite_vagas, vagas_ocupadas), REFERENCES (id)
    ON public.vagas_orientacao TO sgtca_owner;

CREATE TABLE IF NOT EXISTS sgtca.ciclos_academicos (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    codigo TEXT NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    inicia_em DATE NOT NULL,
    termina_em DATE NOT NULL,
    legado BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_ciclo_codigo CHECK (codigo ~ '^[A-Z0-9][A-Z0-9_.-]{2,39}$'),
    CONSTRAINT chk_ciclo_nome CHECK (char_length(trim(nome)) BETWEEN 3 AND 120),
    CONSTRAINT chk_ciclo_periodo CHECK (termina_em >= inicia_em)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ciclo_legado
    ON sgtca.ciclos_academicos (legado) WHERE legado IS TRUE;

CREATE TABLE IF NOT EXISTS sgtca.unidades_academicas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    codigo TEXT NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    ativa BOOLEAN NOT NULL DEFAULT TRUE,
    legado BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_unidade_codigo CHECK (codigo ~ '^[A-Z0-9][A-Z0-9_.-]{2,39}$'),
    CONSTRAINT chk_unidade_nome CHECK (char_length(trim(nome)) BETWEEN 2 AND 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_unidade_legada
    ON sgtca.unidades_academicas (legado) WHERE legado IS TRUE;

CREATE TABLE IF NOT EXISTS sgtca.etapas_academicas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_unidade UUID NOT NULL REFERENCES sgtca.unidades_academicas(id) ON DELETE RESTRICT,
    codigo TEXT NOT NULL,
    nome TEXT NOT NULL,
    ativa BOOLEAN NOT NULL DEFAULT TRUE,
    legado BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_unidade, codigo),
    CONSTRAINT chk_etapa_codigo CHECK (codigo ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$'),
    CONSTRAINT chk_etapa_nome CHECK (char_length(trim(nome)) BETWEEN 2 AND 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_etapa_legada
    ON sgtca.etapas_academicas (legado) WHERE legado IS TRUE;

CREATE TABLE IF NOT EXISTS sgtca.turmas_academicas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_ciclo UUID NOT NULL REFERENCES sgtca.ciclos_academicos(id) ON DELETE RESTRICT,
    id_etapa UUID NOT NULL REFERENCES sgtca.etapas_academicas(id) ON DELETE RESTRICT,
    codigo TEXT NOT NULL,
    nome TEXT NOT NULL,
    ativa BOOLEAN NOT NULL DEFAULT TRUE,
    legado BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_ciclo, codigo),
    CONSTRAINT chk_turma_codigo CHECK (codigo ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$'),
    CONSTRAINT chk_turma_nome CHECK (char_length(trim(nome)) BETWEEN 2 AND 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_turma_legada
    ON sgtca.turmas_academicas (legado) WHERE legado IS TRUE;

CREATE TABLE IF NOT EXISTS sgtca.vinculos_alunos_turmas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_aluno UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    id_turma UUID NOT NULL REFERENCES sgtca.turmas_academicas(id) ON DELETE RESTRICT,
    inicio_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    fim_em TIMESTAMPTZ,
    legado BOOLEAN NOT NULL DEFAULT FALSE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_vinculo_aluno_periodo CHECK (fim_em IS NULL OR fim_em > inicio_em)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_vinculo_aluno_turma_vigente
    ON sgtca.vinculos_alunos_turmas (id_aluno, id_turma) WHERE fim_em IS NULL;

CREATE TABLE IF NOT EXISTS sgtca.campanhas_academicas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_ciclo UUID NOT NULL REFERENCES sgtca.ciclos_academicos(id) ON DELETE RESTRICT,
    codigo TEXT NOT NULL,
    nome TEXT NOT NULL,
    estado TEXT NOT NULL DEFAULT 'rascunho',
    abre_em TIMESTAMPTZ,
    encerra_em TIMESTAMPTZ,
    legado BOOLEAN NOT NULL DEFAULT FALSE,
    criada_por UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    criada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    atualizada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_ciclo, codigo),
    CONSTRAINT chk_campanha_codigo CHECK (codigo ~ '^[A-Z0-9][A-Z0-9_.-]{2,39}$'),
    CONSTRAINT chk_campanha_nome CHECK (char_length(trim(nome)) BETWEEN 3 AND 160),
    CONSTRAINT chk_campanha_estado CHECK (estado IN ('rascunho','agendada','aberta','encerrada','cancelada')),
    CONSTRAINT chk_campanha_janela CHECK (
        (estado = 'rascunho' AND abre_em IS NULL AND encerra_em IS NULL)
        OR (estado IN ('agendada','aberta') AND abre_em IS NOT NULL AND encerra_em IS NOT NULL AND encerra_em > abre_em)
        OR (estado IN ('encerrada','cancelada'))
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_campanha_legada
    ON sgtca.campanhas_academicas (legado) WHERE legado IS TRUE;

CREATE TABLE IF NOT EXISTS sgtca.elegibilidades_campanhas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_campanha UUID NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
    id_turma UUID NOT NULL REFERENCES sgtca.turmas_academicas(id) ON DELETE RESTRICT,
    criada_por UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    criada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_campanha, id_turma)
);

CREATE TABLE IF NOT EXISTS sgtca.ofertas_orientacao (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_campanha UUID NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
    id_etapa UUID NOT NULL REFERENCES sgtca.etapas_academicas(id) ON DELETE RESTRICT,
    id_professor UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    nome_professor_exibicao TEXT NOT NULL,
    capacidade INTEGER NOT NULL,
    ocupadas INTEGER NOT NULL DEFAULT 0,
    area_interesse TEXT,
    ativa BOOLEAN NOT NULL DEFAULT TRUE,
    id_vaga_legada UUID REFERENCES public.vagas_orientacao(id) ON DELETE RESTRICT,
    criada_por UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    criada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    atualizada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_campanha, id_etapa, id_professor),
    CONSTRAINT chk_oferta_capacidade CHECK (capacidade > 0 AND ocupadas >= 0 AND ocupadas <= capacidade),
    CONSTRAINT chk_oferta_nome CHECK (char_length(trim(nome_professor_exibicao)) BETWEEN 2 AND 120),
    CONSTRAINT chk_oferta_area CHECK (area_interesse IS NULL OR char_length(trim(area_interesse)) BETWEEN 2 AND 500)
);

CREATE TABLE IF NOT EXISTS sgtca.inscricoes_campanhas (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_campanha UUID NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
    id_oferta UUID NOT NULL REFERENCES sgtca.ofertas_orientacao(id) ON DELETE RESTRICT,
    id_aluno UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    estado TEXT NOT NULL DEFAULT 'confirmada',
    requisicao_id UUID NOT NULL,
    id_projeto_legado UUID REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
    confirmada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    cancelada_em TIMESTAMPTZ,
    cancelada_por UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    motivo_cancelamento TEXT,
    UNIQUE (id_campanha, id_aluno),
    UNIQUE (id_aluno, requisicao_id),
    CONSTRAINT chk_inscricao_estado CHECK (estado IN ('confirmada','cancelada')),
    CONSTRAINT chk_inscricao_cancelamento CHECK (
        (estado = 'confirmada' AND cancelada_em IS NULL AND cancelada_por IS NULL AND motivo_cancelamento IS NULL)
        OR (estado = 'cancelada' AND cancelada_em IS NOT NULL AND cancelada_por IS NOT NULL
            AND char_length(trim(motivo_cancelamento)) BETWEEN 8 AND 1000)
    )
);

CREATE INDEX IF NOT EXISTS idx_vinculos_aluno_vigencia ON sgtca.vinculos_alunos_turmas(id_aluno, inicio_em, fim_em);
CREATE INDEX IF NOT EXISTS idx_elegibilidade_campanha ON sgtca.elegibilidades_campanhas(id_campanha, id_turma);
CREATE INDEX IF NOT EXISTS idx_ofertas_campanha_etapa ON sgtca.ofertas_orientacao(id_campanha, id_etapa) WHERE ativa IS TRUE;
CREATE INDEX IF NOT EXISTS idx_inscricoes_oferta_ativas ON sgtca.inscricoes_campanhas(id_oferta) WHERE estado = 'confirmada';

INSERT INTO sgtca.permissoes(codigo, descricao) VALUES
    ('campanhas.inscrever', 'Inscrever a própria conta elegível em oferta disponível da campanha.'),
    ('campanhas.intervir', 'Alterar campanha aberta, cancelar ou reatribuir inscrição com justificativa auditada.')
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO sgtca.funcoes_permissoes(funcao_codigo, permissao_codigo) VALUES
    ('aluno', 'campanhas.inscrever'),
    ('coordenacao', 'campanhas.intervir')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION sgtca._campanha_estado_efetivo(
    p_estado TEXT, p_abre_em TIMESTAMPTZ, p_encerra_em TIMESTAMPTZ,
    p_agora TIMESTAMPTZ DEFAULT clock_timestamp()
) RETURNS TEXT
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT CASE
        WHEN p_estado IN ('encerrada','cancelada') THEN p_estado
        WHEN p_estado IN ('agendada','aberta') AND p_agora >= p_encerra_em THEN 'encerrada'
        WHEN p_estado IN ('agendada','aberta') AND p_agora >= p_abre_em THEN 'aberta'
        ELSE p_estado
    END
$$;

CREATE OR REPLACE FUNCTION sgtca.criar_campanha(
    p_id_ciclo UUID, p_codigo TEXT, p_nome TEXT
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_id UUID;
BEGIN
    IF p_id_ciclo IS NULL OR p_codigo IS NULL OR p_nome IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
    v_ator := sgtca.exigir_permissao('campanhas.gerenciar', ARRAY['ciclo'], ARRAY[p_id_ciclo]);
    PERFORM 1 FROM sgtca.ciclos_academicos WHERE id=p_id_ciclo AND legado IS FALSE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CICLO_NAO_ENCONTRADO'; END IF;
    INSERT INTO sgtca.campanhas_academicas(id_ciclo,codigo,nome,criada_por)
      VALUES(p_id_ciclo,upper(trim(p_codigo)),trim(p_nome),v_ator) RETURNING id INTO v_id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.criada','campanha',v_id,jsonb_build_object('id_ciclo',p_id_ciclo));
    RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca.listar_campanhas()
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_agora TIMESTAMPTZ := clock_timestamp(); v_resultado JSONB;
BEGIN
  v_ator := sgtca.exigir_ator();
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id',c.id,'id_ciclo',c.id_ciclo,'codigo',c.codigo,'nome',c.nome,
      'estado',sgtca._campanha_estado_efetivo(c.estado,c.abre_em,c.encerra_em,v_agora),
      'abre_em',c.abre_em,'encerra_em',c.encerra_em,'agora_servidor',v_agora,
      'acoes',jsonb_build_object(
        'consultar',true,
        'gerenciar',sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]),
        'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id])
      )) ORDER BY c.abre_em DESC NULLS LAST,c.codigo), '[]'::jsonb)
    INTO v_resultado
  FROM sgtca.campanhas_academicas c
  WHERE c.legado IS FALSE AND (
    sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
    OR (sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE AND EXISTS (
      SELECT 1 FROM sgtca.vinculos_alunos_turmas vat
      JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=vat.id_turma AND ec.id_campanha=c.id
      WHERE vat.id_aluno=v_ator AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
    ))
  );
  RETURN jsonb_build_object('agora_servidor',v_agora,'campanhas',v_resultado);
END $$;

CREATE OR REPLACE FUNCTION sgtca.criar_ciclo_academico(
    p_codigo TEXT, p_nome TEXT, p_inicia_em DATE, p_termina_em DATE
) RETURNS UUID LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_id UUID;
BEGIN
  IF p_codigo IS NULL OR p_nome IS NULL OR p_inicia_em IS NULL OR p_termina_em IS NULL OR p_termina_em<p_inicia_em THEN
    RAISE EXCEPTION 'SGTCA_CICLO_INVALIDO'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar');
  INSERT INTO sgtca.ciclos_academicos(codigo,nome,inicia_em,termina_em)
    VALUES(upper(trim(p_codigo)),trim(p_nome),p_inicia_em,p_termina_em) RETURNING id INTO v_id;
  PERFORM sgtca._registrar_evento(v_ator,'estrutura.ciclo_criado','ciclo',v_id,'{}'::jsonb);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_catalogo_academico(p_id_ciclo UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_ciclo JSONB; v_unidades JSONB; v_turmas JSONB; v_vinculos JSONB;
BEGIN
  IF p_id_ciclo IS NULL THEN RAISE EXCEPTION 'SGTCA_CICLO_INVALIDO'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[p_id_ciclo]);
  SELECT jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,
      'inicia_em',c.inicia_em,'termina_em',c.termina_em)
    INTO v_ciclo FROM sgtca.ciclos_academicos c
    WHERE c.id=p_id_ciclo AND c.legado IS FALSE FOR SHARE;
  IF v_ciclo IS NULL THEN RAISE EXCEPTION 'SGTCA_CICLO_NAO_ENCONTRADO'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'codigo',u.codigo,'nome',u.nome,
      'etapas',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'codigo',e.codigo,'nome',e.nome)
        ORDER BY e.codigo) FROM sgtca.etapas_academicas e
        WHERE e.id_unidade=u.id AND e.ativa IS TRUE AND e.legado IS FALSE),'[]'::jsonb))
      ORDER BY u.codigo),'[]'::jsonb) INTO v_unidades
    FROM sgtca.unidades_academicas u WHERE u.ativa IS TRUE AND u.legado IS FALSE;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'id_etapa',t.id_etapa,
      'codigo',t.codigo,'nome',t.nome,'ativa',t.ativa) ORDER BY t.codigo),'[]'::jsonb)
    INTO v_turmas FROM sgtca.turmas_academicas t WHERE t.id_ciclo=p_id_ciclo AND t.legado IS FALSE;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',v.id,'id_aluno',v.id_aluno,'id_turma',v.id_turma,
      'inicio_em',v.inicio_em,'fim_em',v.fim_em) ORDER BY v.id_turma,v.inicio_em,v.id),'[]'::jsonb)
    INTO v_vinculos FROM sgtca.vinculos_alunos_turmas v
    JOIN sgtca.turmas_academicas t ON t.id=v.id_turma
    WHERE t.id_ciclo=p_id_ciclo AND v.legado IS FALSE;
  RETURN jsonb_build_object('ciclo',v_ciclo,'unidades',v_unidades,'turmas',v_turmas,
    'vinculos_alunos',v_vinculos,'acoes',jsonb_build_object('gerenciar',true));
END $$;

CREATE OR REPLACE FUNCTION sgtca.criar_unidade_academica(p_codigo TEXT,p_nome TEXT)
RETURNS UUID LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_id UUID;
BEGIN
  IF p_codigo IS NULL OR p_nome IS NULL THEN RAISE EXCEPTION 'SGTCA_UNIDADE_INVALIDA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar');
  INSERT INTO sgtca.unidades_academicas(codigo,nome) VALUES(upper(trim(p_codigo)),trim(p_nome)) RETURNING id INTO v_id;
  PERFORM sgtca._registrar_evento(v_ator,'estrutura.unidade_criada','unidade',v_id,'{}'::jsonb);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION sgtca.criar_etapa_academica(p_id_unidade UUID,p_codigo TEXT,p_nome TEXT)
RETURNS UUID LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_id UUID;
BEGIN
  IF p_id_unidade IS NULL OR p_codigo IS NULL OR p_nome IS NULL THEN RAISE EXCEPTION 'SGTCA_ETAPA_INVALIDA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar');
  PERFORM 1 FROM sgtca.unidades_academicas WHERE id=p_id_unidade AND ativa IS TRUE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_UNIDADE_NAO_ENCONTRADA'; END IF;
  INSERT INTO sgtca.etapas_academicas(id_unidade,codigo,nome) VALUES(p_id_unidade,upper(trim(p_codigo)),trim(p_nome)) RETURNING id INTO v_id;
  PERFORM sgtca._registrar_evento(v_ator,'estrutura.etapa_criada','etapa',v_id,jsonb_build_object('id_unidade',p_id_unidade)); RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION sgtca.criar_turma_academica(p_id_ciclo UUID,p_id_etapa UUID,p_codigo TEXT,p_nome TEXT)
RETURNS UUID LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_id UUID;
BEGIN
  IF p_id_ciclo IS NULL OR p_id_etapa IS NULL OR p_codigo IS NULL OR p_nome IS NULL THEN RAISE EXCEPTION 'SGTCA_TURMA_INVALIDA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[p_id_ciclo]);
  PERFORM 1 FROM sgtca.ciclos_academicos WHERE id=p_id_ciclo AND legado IS FALSE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CICLO_NAO_ENCONTRADO'; END IF;
  PERFORM 1 FROM sgtca.etapas_academicas WHERE id=p_id_etapa AND ativa IS TRUE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ETAPA_NAO_ENCONTRADA'; END IF;
  INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome) VALUES(p_id_ciclo,p_id_etapa,upper(trim(p_codigo)),trim(p_nome)) RETURNING id INTO v_id;
  PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_criada','turma',v_id,jsonb_build_object('id_ciclo',p_id_ciclo,'id_etapa',p_id_etapa)); RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION sgtca.vincular_aluno_turma(p_id_aluno UUID,p_id_turma UUID,p_inicio_em TIMESTAMPTZ DEFAULT clock_timestamp())
RETURNS UUID LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_id UUID; v_ciclo UUID;
BEGIN
  IF p_id_aluno IS NULL OR p_id_turma IS NULL OR p_inicio_em IS NULL THEN RAISE EXCEPTION 'SGTCA_VINCULO_INVALIDO'; END IF;
  SELECT id_ciclo INTO v_ciclo FROM sgtca.turmas_academicas WHERE id=p_id_turma AND ativa IS TRUE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_TURMA_NAO_ENCONTRADA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','turma'],ARRAY[v_ciclo,p_id_turma]);
  PERFORM 1 FROM public.usuarios WHERE id=p_id_aluno AND ativo IS TRUE FOR SHARE;
  IF NOT FOUND OR sgtca._possui_permissao(p_id_aluno,'campanhas.inscrever',ARRAY['ciclo'],ARRAY[v_ciclo]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ALUNO_NAO_AUTORIZADO'; END IF;
  INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(p_id_aluno,p_id_turma,p_inicio_em) RETURNING id INTO v_id;
  PERFORM sgtca._registrar_evento(v_ator,'estrutura.aluno_vinculado','vinculo_aluno_turma',v_id,jsonb_build_object('id_aluno',p_id_aluno,'id_turma',p_id_turma)); RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION sgtca.configurar_campanha(
    p_id_campanha UUID, p_estado TEXT, p_abre_em TIMESTAMPTZ,
    p_encerra_em TIMESTAMPTZ, p_justificativa TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_intervencao BOOLEAN;
BEGIN
    IF p_id_campanha IS NULL OR p_estado IS NULL OR p_estado NOT IN ('rascunho','agendada','aberta','encerrada','cancelada') THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA';
    END IF;
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_intervencao := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada')
        OR p_estado='cancelada';
    v_ator := sgtca.exigir_permissao(CASE WHEN v_intervencao THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
        ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_intervencao AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN
        RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
    END IF;
    IF p_estado IN ('agendada','aberta') THEN
        IF p_abre_em IS NULL OR p_encerra_em IS NULL OR p_encerra_em <= p_abre_em THEN RAISE EXCEPTION 'SGTCA_JANELA_INVALIDA'; END IF;
        IF NOT EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas WHERE id_campanha=v_c.id) THEN
            RAISE EXCEPTION 'SGTCA_ELEGIBILIDADE_AUSENTE';
        END IF;
    END IF;
    IF v_c.estado IN ('encerrada','cancelada') AND p_estado IS DISTINCT FROM v_c.estado THEN RAISE EXCEPTION 'SGTCA_ESTADO_FINAL'; END IF;
    UPDATE sgtca.campanhas_academicas SET estado=p_estado, abre_em=p_abre_em,
        encerra_em=p_encerra_em, atualizada_em=clock_timestamp() WHERE id=v_c.id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.configurada','campanha',v_c.id,
        jsonb_build_object('estado_anterior',v_c.estado,'estado_novo',p_estado,'intervencao',v_intervencao,
          'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN jsonb_build_object('id',v_c.id,'estado',p_estado,'agora_servidor',clock_timestamp());
END; $$;

CREATE OR REPLACE FUNCTION sgtca.definir_elegibilidade_turma(
    p_id_campanha UUID, p_id_turma UUID, p_justificativa TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_id UUID; v_aberta BOOLEAN;
BEGIN
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR p_id_turma IS NULL OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_aberta := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada','cancelada');
    v_ator := sgtca.exigir_permissao(CASE WHEN v_aberta THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
      ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_aberta AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
    PERFORM 1 FROM sgtca.turmas_academicas t WHERE t.id=p_id_turma AND t.id_ciclo=v_c.id_ciclo AND t.ativa IS TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL'; END IF;
    INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por)
      VALUES(v_c.id,p_id_turma,v_ator) ON CONFLICT(id_campanha,id_turma) DO UPDATE SET id_turma=excluded.id_turma
      RETURNING id INTO v_id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.elegibilidade_definida','campanha',v_c.id,
      jsonb_build_object('id_turma',p_id_turma,'intervencao',v_aberta,
        'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca.criar_oferta_orientacao(
    p_id_campanha UUID, p_id_etapa UUID, p_id_professor UUID,
    p_nome_professor_exibicao TEXT, p_capacidade INTEGER, p_area_interesse TEXT DEFAULT NULL,
    p_justificativa TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_id UUID; v_aberta BOOLEAN;
BEGIN
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR p_id_etapa IS NULL OR p_id_professor IS NULL OR p_nome_professor_exibicao IS NULL OR p_capacidade IS NULL OR p_capacidade <= 0 OR v_c.legado IS TRUE THEN
      RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
    v_aberta := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada','cancelada');
    v_ator := sgtca.exigir_permissao(CASE WHEN v_aberta THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
      ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_aberta AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
    PERFORM 1 FROM public.usuarios WHERE id=p_id_professor AND ativo IS TRUE FOR SHARE;
    IF NOT FOUND OR sgtca._possui_permissao(p_id_professor,'projeto.orientado.acessar',
      ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
    PERFORM 1 FROM sgtca.etapas_academicas e
      WHERE e.id=p_id_etapa AND e.ativa IS TRUE
        AND EXISTS(SELECT 1 FROM sgtca.turmas_academicas t
          WHERE t.id_ciclo=v_c.id_ciclo AND t.id_etapa=e.id AND t.ativa IS TRUE)
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ETAPA_NAO_ENCONTRADA'; END IF;
    INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,area_interesse,criada_por)
      VALUES(v_c.id,p_id_etapa,p_id_professor,trim(p_nome_professor_exibicao),p_capacidade,NULLIF(trim(p_area_interesse),''),v_ator)
      ON CONFLICT(id_campanha,id_etapa,id_professor) DO UPDATE SET
        nome_professor_exibicao=excluded.nome_professor_exibicao, capacidade=excluded.capacidade, area_interesse=excluded.area_interesse, atualizada_em=clock_timestamp()
        WHERE sgtca.ofertas_orientacao.ocupadas <= excluded.capacidade
      RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'SGTCA_CAPACIDADE_ABAIXO_OCUPACAO'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.oferta_configurada','oferta_orientacao',v_id,
      jsonb_build_object('id_campanha',v_c.id,'capacidade',p_capacidade,'intervencao',v_aberta,
        'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ:=clock_timestamp();
        v_elegivel BOOLEAN; v_gerencia BOOLEAN; v_pode_inscrever BOOLEAN; v_inscricao JSONB; v_ofertas JSONB;
BEGIN
  IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
  v_ator:=sgtca.exigir_ator();
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  v_gerencia:=sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  v_pode_inscrever:=sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  SELECT EXISTS(SELECT 1 FROM sgtca.vinculos_alunos_turmas vat
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=vat.id_turma AND ec.id_campanha=v_c.id
    WHERE vat.id_aluno=v_ator AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)) INTO v_elegivel;
  IF v_gerencia IS NOT TRUE AND v_elegivel IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
  SELECT to_jsonb(x) INTO v_inscricao FROM (SELECT i.id,i.id_oferta,i.estado,i.confirmada_em
    FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator) x;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'id_etapa',o.id_etapa,'id_professor',o.id_professor,
    'nome_professor',o.nome_professor_exibicao,'area_interesse',o.area_interesse,'capacidade',o.capacidade,
    'vagas_restantes',o.capacidade-o.ocupadas) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE;
  RETURN jsonb_build_object('id',v_c.id,'nome',v_c.nome,'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,'elegivel',v_elegivel,
    'inscricao',v_inscricao,'ofertas',v_ofertas,'acoes',jsonb_build_object(
      'inscrever',v_pode_inscrever AND v_elegivel AND v_inscricao IS NULL AND sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora)='aberta',
      'gerenciar',v_gerencia,'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;

CREATE OR REPLACE FUNCTION sgtca.inscrever_em_campanha(
    p_id_campanha UUID, p_id_oferta UUID, p_requisicao_id UUID
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_o sgtca.ofertas_orientacao%ROWTYPE;
        v_existente sgtca.inscricoes_campanhas%ROWTYPE; v_id UUID; v_agora TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF p_id_campanha IS NULL OR p_id_oferta IS NULL OR p_requisicao_id IS NULL THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_INVALIDA'; END IF;
    v_ator := sgtca.exigir_ator();
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:campanha:aluno:'||p_id_campanha::text||':'||v_ator::text,0));
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR SHARE;
    IF NOT FOUND OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    SELECT * INTO v_existente FROM sgtca.inscricoes_campanhas
      WHERE id_campanha=v_c.id AND id_aluno=v_ator FOR UPDATE;
    IF FOUND THEN
      IF v_existente.requisicao_id=p_requisicao_id AND v_existente.id_oferta=p_id_oferta THEN
        RETURN jsonb_build_object('id_inscricao',v_existente.id,'id_oferta',v_existente.id_oferta,
          'confirmada_em',v_existente.confirmada_em,'replay',true,'agora_servidor',v_agora);
      END IF;
      RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';
    END IF;
    IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) <> 'aberta' THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA'; END IF;
    SELECT * INTO v_o FROM sgtca.ofertas_orientacao WHERE id=p_id_oferta FOR UPDATE;
    IF NOT FOUND OR v_o.id_campanha IS DISTINCT FROM v_c.id OR v_o.ativa IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM sgtca.vinculos_alunos_turmas vat
      JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
      JOIN sgtca.elegibilidades_campanhas e ON e.id_turma=t.id AND e.id_campanha=v_c.id
      WHERE vat.id_aluno=v_ator AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
        AND t.id_etapa=v_o.id_etapa
    ) THEN RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL'; END IF;
    UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora
      WHERE id=v_o.id AND ocupadas<capacidade;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
    INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em)
      VALUES(v_c.id,v_o.id,v_ator,p_requisicao_id,v_agora) RETURNING id INTO v_id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_confirmada','inscricao_campanha',v_id,
      jsonb_build_object('id_campanha',v_c.id,'id_oferta',v_o.id));
    RETURN jsonb_build_object('id_inscricao',v_id,'id_oferta',v_o.id,'confirmada_em',v_agora,'replay',false,'agora_servidor',v_agora);
END; $$;

CREATE OR REPLACE FUNCTION sgtca.cancelar_inscricao_campanha(
    p_id_inscricao UUID, p_justificativa TEXT
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE; v_ciclo UUID;
BEGIN
    IF p_id_inscricao IS NULL OR p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
      RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
    SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i
      WHERE i.id=p_id_inscricao FOR UPDATE;
    IF NOT FOUND OR v_i.id_projeto_legado IS NOT NULL THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
    SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha;
    v_ator := sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
    IF v_i.estado <> 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
    PERFORM 1 FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta FOR UPDATE;
    UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=clock_timestamp(),
      cancelada_por=v_ator,motivo_cancelamento=trim(p_justificativa) WHERE id=v_i.id AND estado='confirmada';
    UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=clock_timestamp()
      WHERE id=v_i.id_oferta AND ocupadas>0;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_cancelada','inscricao_campanha',v_i.id,
      jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta',v_i.id_oferta,'justificativa_registrada',true));
    RETURN v_i.id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca.reatribuir_inscricao_campanha(
    p_id_inscricao UUID, p_id_nova_oferta UUID, p_justificativa TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE;
        v_antiga sgtca.ofertas_orientacao%ROWTYPE; v_nova sgtca.ofertas_orientacao%ROWTYPE;
        v_ciclo UUID; v_agora TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_id_inscricao IS NULL OR p_id_nova_oferta IS NULL OR p_justificativa IS NULL
     OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i
    WHERE i.id=p_id_inscricao FOR UPDATE;
  IF NOT FOUND OR v_i.id_projeto_legado IS NOT NULL THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha;
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  IF v_i.estado <> 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
  IF v_i.id_oferta=p_id_nova_oferta THEN RAISE EXCEPTION 'SGTCA_OFERTA_INALTERADA'; END IF;
  -- Ordem determinística evita deadlock em duas reatribuições cruzadas.
  PERFORM 1 FROM sgtca.ofertas_orientacao
    WHERE id IN (v_i.id_oferta,p_id_nova_oferta) ORDER BY id FOR UPDATE;
  SELECT * INTO v_antiga FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta;
  SELECT * INTO v_nova FROM sgtca.ofertas_orientacao WHERE id=p_id_nova_oferta;
  IF v_nova.id IS NULL OR v_nova.id_campanha IS DISTINCT FROM v_i.id_campanha OR v_nova.ativa IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sgtca.vinculos_alunos_turmas vat
    JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
    JOIN sgtca.elegibilidades_campanhas e ON e.id_turma=t.id AND e.id_campanha=v_i.id_campanha
    WHERE vat.id_aluno=v_i.id_aluno AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
      AND t.id_etapa=v_nova.id_etapa
  ) THEN RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora
    WHERE id=v_nova.id AND ocupadas<capacidade;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=v_agora
    WHERE id=v_antiga.id AND ocupadas>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;
  UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_reatribuida','inscricao_campanha',v_i.id,
    jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
      'id_oferta_nova',v_nova.id,'justificativa',trim(p_justificativa)));
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora);
END; $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_administracao_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ:=clock_timestamp();
        v_ofertas JSONB; v_inscricoes JSONB; v_elegibilidades JSONB;
BEGIN
  IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'id_etapa',o.id_etapa,
      'id_professor',o.id_professor,'nome_professor',o.nome_professor_exibicao,
      'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',o.capacidade-o.ocupadas,
      'ativa',o.ativa) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb)
    INTO v_ofertas FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=v_c.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'id_aluno',i.id_aluno,'id_oferta',i.id_oferta,
      'id_etapa',o.id_etapa,'id_professor',o.id_professor,'estado',i.estado,
      'confirmada_em',i.confirmada_em,'cancelada_em',i.cancelada_em,
      'id_turma',vt.id_turma) ORDER BY i.confirmada_em,i.id),'[]'::jsonb)
    INTO v_inscricoes
    FROM sgtca.inscricoes_campanhas i
    JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
    LEFT JOIN LATERAL (
      SELECT vat.id_turma FROM sgtca.vinculos_alunos_turmas vat
      JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=vat.id_turma AND ec.id_campanha=i.id_campanha
      WHERE vat.id_aluno=i.id_aluno AND vat.inicio_em<=i.confirmada_em
        AND (vat.fim_em IS NULL OR vat.fim_em>i.confirmada_em)
      ORDER BY vat.inicio_em DESC,vat.id LIMIT 1
    ) vt ON true WHERE i.id_campanha=v_c.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id_turma',t.id,'codigo',t.codigo,'nome',t.nome,
      'id_etapa',t.id_etapa) ORDER BY t.codigo),'[]'::jsonb) INTO v_elegibilidades
    FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
    WHERE ec.id_campanha=v_c.id;
  RETURN jsonb_build_object('id',v_c.id,'id_ciclo',v_c.id_ciclo,'codigo',v_c.codigo,'nome',v_c.nome,
    'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
    'elegibilidades',v_elegibilidades,'ofertas',v_ofertas,'inscricoes',v_inscricoes,
    'acoes',jsonb_build_object('gerenciar',true,
      'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;

-- Fotografia incremental do legado. Os códigos fixos identificam claramente
-- que estes registros não pertencem a uma campanha anual configurada.
WITH guard AS (
  SELECT 1 AS permitido
  WHERE NOT EXISTS (
    SELECT 1 FROM sgtca.eventos_auditoria WHERE acao='campanha.legado_identificado'
  )
), c AS (
  INSERT INTO sgtca.ciclos_academicos(codigo,nome,inicia_em,termina_em,legado)
  SELECT 'LEGADO-PRE-F03','Ciclo legado anterior às campanhas',DATE '2000-01-01',DATE '2099-12-31',true FROM guard
  ON CONFLICT(codigo) DO UPDATE SET codigo=excluded.codigo RETURNING id
), u AS (
  INSERT INTO sgtca.unidades_academicas(codigo,nome,legado)
  SELECT 'LEGADO','Unidade legado',true FROM guard ON CONFLICT(codigo) DO UPDATE SET codigo=excluded.codigo RETURNING id
), e AS (
  INSERT INTO sgtca.etapas_academicas(id_unidade,codigo,nome,legado)
  SELECT u.id,'LEGADO','Etapa legado',true FROM u
  ON CONFLICT(id_unidade,codigo) DO UPDATE SET codigo=excluded.codigo RETURNING id
), t AS (
  INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome,legado)
  SELECT c.id,e.id,'LEGADO','Turma legado',true FROM c,e
  ON CONFLICT(id_ciclo,codigo) DO UPDATE SET codigo=excluded.codigo RETURNING id
), ca AS (
  INSERT INTO sgtca.campanhas_academicas(id_ciclo,codigo,nome,estado,legado)
  SELECT c.id,'LEGADO-PRE-F03','Campanha legado anterior à F03','encerrada',true FROM c
  ON CONFLICT(id_ciclo,codigo) DO UPDATE SET codigo=excluded.codigo RETURNING id
), ve AS (
  INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em,legado)
  SELECT DISTINCT p.id_aluno,t.id,COALESCE(p.criado_em,clock_timestamp()),true FROM public.projetos_tca p CROSS JOIN t
  WHERE NOT EXISTS(SELECT 1 FROM sgtca.vinculos_alunos_turmas x WHERE x.id_aluno=p.id_aluno AND x.id_turma=t.id)
), ofe AS (
  INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas,id_vaga_legada)
  SELECT ca.id,e.id,v.id_professor,'Professor legado',GREATEST(v.limite_vagas,v.vagas_ocupadas,1),v.vagas_ocupadas,v.id
  FROM public.vagas_orientacao v CROSS JOIN ca CROSS JOIN e
  ON CONFLICT(id_campanha,id_etapa,id_professor) DO NOTHING
), ins AS (
  INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado,confirmada_em)
  SELECT ca.id,o.id,p.id_aluno,p.id,p.id,COALESCE(p.criado_em,clock_timestamp())
  FROM public.projetos_tca p CROSS JOIN ca
  JOIN sgtca.ofertas_orientacao o ON o.id_campanha=ca.id AND o.id_professor=p.id_professor
  WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=ca.id AND i.id_aluno=p.id_aluno)
  RETURNING id
)
INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,metadados)
SELECT 'migracao',current_user,'campanha.legado_identificado','campanha',
  jsonb_build_object('campanha_codigo','LEGADO-PRE-F03','inscricoes_criadas',(SELECT count(*) FROM ins))
WHERE NOT EXISTS(SELECT 1 FROM sgtca.eventos_auditoria WHERE acao='campanha.legado_identificado');

-- Ownership, RLS forçado e acesso exclusivamente por RPC.
DO $$ DECLARE n TEXT;
BEGIN
  FOREACH n IN ARRAY ARRAY['ciclos_academicos','unidades_academicas','etapas_academicas','turmas_academicas',
    'vinculos_alunos_turmas','campanhas_academicas','elegibilidades_campanhas','ofertas_orientacao','inscricoes_campanhas'] LOOP
    EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',n);
    EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',n);
    EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',n);
    IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='sgtca' AND tablename=n AND policyname='dono_controlado') THEN
      EXECUTE format('CREATE POLICY dono_controlado ON sgtca.%I FOR ALL TO sgtca_owner USING (true) WITH CHECK (true)',n);
    END IF;
  END LOOP;
END $$;

ALTER FUNCTION sgtca._campanha_estado_efetivo(TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_campanha(UUID,TEXT,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_campanhas() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_ciclo_academico(TEXT,TEXT,DATE,DATE) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_catalogo_academico(UUID) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_unidade_academica(TEXT,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_etapa_academica(UUID,TEXT,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_turma_academica(UUID,UUID,TEXT,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.vincular_aluno_turma(UUID,UUID,TIMESTAMPTZ) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.configurar_campanha(UUID,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.definir_elegibilidade_turma(UUID,UUID,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.criar_oferta_orientacao(UUID,UUID,UUID,TEXT,INTEGER,TEXT,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_campanha(UUID) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.inscrever_em_campanha(UUID,UUID,UUID) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.cancelar_inscricao_campanha(UUID,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.reatribuir_inscricao_campanha(UUID,UUID,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_administracao_campanha(UUID) OWNER TO sgtca_owner;

REVOKE ALL ON ALL TABLES IN SCHEMA sgtca FROM PUBLIC,anon,authenticated,service_role,sgtca_api;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sgtca FROM PUBLIC,anon,authenticated,service_role,sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.exigir_ator() TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.exigir_permissao(TEXT,TEXT[],UUID[]) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.contexto_sessao() TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.conceder_funcao(UUID,TEXT,TEXT,UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.revogar_funcao(UUID,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.listar_campanhas() TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_ciclo_academico(TEXT,TEXT,DATE,DATE) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.consultar_catalogo_academico(UUID) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_unidade_academica(TEXT,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_etapa_academica(UUID,TEXT,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_turma_academica(UUID,UUID,TEXT,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.vincular_aluno_turma(UUID,UUID,TIMESTAMPTZ) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_campanha(UUID,TEXT,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.configurar_campanha(UUID,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.definir_elegibilidade_turma(UUID,UUID,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.criar_oferta_orientacao(UUID,UUID,UUID,TEXT,INTEGER,TEXT,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.consultar_campanha(UUID) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.consultar_administracao_campanha(UUID) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.inscrever_em_campanha(UUID,UUID,UUID) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.cancelar_inscricao_campanha(UUID,TEXT) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.reatribuir_inscricao_campanha(UUID,UUID,TEXT) TO sgtca_api;

COMMENT ON TABLE sgtca.inscricoes_campanhas IS 'Reserva anual confirmada; tema não integra a corrida e será definido no projeto.';
COMMENT ON FUNCTION sgtca.inscrever_em_campanha(UUID,UUID,UUID) IS 'Inscrição atômica e idempotente usando ator transacional, cadastro escolar, horário do servidor e lock da oferta.';

COMMIT;
