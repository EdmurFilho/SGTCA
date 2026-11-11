-- P3: reserva idempotente antes de escrever no Storage. A confirmação é atestada
-- pela API depois do upload privado; o banco não consulta o Storage.
BEGIN;

-- FOR SHARE precisa de UPDATE(id) no PostgreSQL; a política restritiva impede
-- mutação direta do projeto pelo proprietário das funções.
GRANT SELECT (status), UPDATE (id) ON public.projetos_tca TO sgtca_owner;
CREATE POLICY sgtca_owner_projeto_upload_select ON public.projetos_tca FOR SELECT TO sgtca_owner USING (true);
CREATE POLICY sgtca_owner_projeto_upload_lock ON public.projetos_tca AS PERMISSIVE
    FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (false);
CREATE POLICY sgtca_owner_projeto_upload_no_update ON public.projetos_tca AS RESTRICTIVE
    FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (false);
GRANT SELECT ON public.versoes_projeto TO sgtca_owner;
GRANT INSERT (id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
    ON public.versoes_projeto TO sgtca_owner;
CREATE POLICY sgtca_owner_versao_upload_insert ON public.versoes_projeto FOR INSERT TO sgtca_owner WITH CHECK (true);

CREATE TABLE sgtca.reservas_upload_documento (
    id_requisicao UUID PRIMARY KEY,
    id_versao UUID NOT NULL UNIQUE DEFAULT pg_catalog.gen_random_uuid(),
    id_projeto UUID NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
    id_aluno UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    nome_original TEXT NOT NULL CHECK (char_length(nome_original) BETWEEN 1 AND 180),
    tipo_original TEXT NOT NULL CHECK (tipo_original IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
    tamanho_original BIGINT NOT NULL CHECK (tamanho_original BETWEEN 1 AND 15728640),
    sha256_original TEXT NOT NULL CHECK (sha256_original ~ '^[0-9a-f]{64}$'),
    chave_original TEXT NOT NULL UNIQUE,
    estado TEXT NOT NULL DEFAULT 'reservada' CHECK (estado IN ('reservada','confirmada','expirada')),
    criada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expira_em TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp()+interval '30 minutes'),
    confirmada_em TIMESTAMPTZ,
    CONSTRAINT chk_reserva_confirmacao CHECK ((estado='confirmada')=(confirmada_em IS NOT NULL)),
    CONSTRAINT chk_reserva_chave CHECK (chave_original = id_projeto::text||'/'||id_versao::text||'/original.'||
        CASE WHEN tipo_original='application/pdf' THEN 'pdf' ELSE 'docx' END)
);
CREATE INDEX idx_reservas_upload_projeto ON sgtca.reservas_upload_documento(id_projeto,estado,expira_em);
ALTER TABLE sgtca.reservas_upload_documento OWNER TO sgtca_owner;
ALTER TABLE sgtca.reservas_upload_documento ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.reservas_upload_documento FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_reserva_select ON sgtca.reservas_upload_documento FOR SELECT TO sgtca_owner USING (true);
CREATE POLICY owner_reserva_insert ON sgtca.reservas_upload_documento FOR INSERT TO sgtca_owner WITH CHECK (true);
CREATE POLICY owner_reserva_update ON sgtca.reservas_upload_documento FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.reservas_upload_documento FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker;

CREATE FUNCTION sgtca.reservar_upload_documento(
    p_id_projeto UUID, p_id_requisicao UUID, p_nome TEXT, p_tipo TEXT,
    p_tamanho BIGINT, p_sha256 TEXT
) RETURNS sgtca.reservas_upload_documento
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_reserva sgtca.reservas_upload_documento%ROWTYPE; v_total INTEGER; v_versao UUID;
BEGIN
    v_ator := sgtca.exigir_ator();
    PERFORM 1 FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE AND funcao='aluno' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
    IF p_id_requisicao IS NULL OR p_id_projeto IS NULL OR p_nome IS NULL OR char_length(p_nome) NOT BETWEEN 1 AND 180
       OR p_tipo IS NULL OR p_tipo NOT IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
       OR p_tamanho IS NULL OR p_tamanho NOT BETWEEN 1 AND 15728640 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'RESERVA_ENTRADA_INVALIDA';
    END IF;
    PERFORM 1 FROM public.projetos_tca WHERE id=p_id_projeto AND id_aluno=v_ator FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_id_projeto::text,0));
    -- Lock do projeto serializa banca, reservas e confirmação.
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento WHERE id_requisicao=p_id_requisicao FOR UPDATE;
    IF FOUND THEN
        IF v_reserva.id_projeto IS DISTINCT FROM p_id_projeto OR v_reserva.id_aluno IS DISTINCT FROM v_ator
           OR v_reserva.nome_original IS DISTINCT FROM p_nome OR v_reserva.tipo_original IS DISTINCT FROM p_tipo
           OR v_reserva.tamanho_original IS DISTINCT FROM p_tamanho OR v_reserva.sha256_original IS DISTINCT FROM p_sha256 THEN
            RAISE EXCEPTION 'REQUISICAO_REUTILIZADA';
        END IF;
        RETURN v_reserva;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.projetos_tca WHERE id=p_id_projeto AND id_aluno=v_ator
        AND status IN ('inscrito','em_producao','ajustes_requeridos')) THEN
        RAISE EXCEPTION 'UPLOAD_BLOQUEADO_PELO_ESTADO';
    END IF;
    UPDATE sgtca.reservas_upload_documento SET estado='expirada'
      WHERE id_projeto=p_id_projeto AND estado='reservada' AND expira_em<=clock_timestamp();
    IF EXISTS (SELECT 1 FROM public.versoes_projeto WHERE id_projeto=p_id_projeto AND sha256_original=p_sha256)
       OR EXISTS (SELECT 1 FROM sgtca.reservas_upload_documento WHERE id_projeto=p_id_projeto AND sha256_original=p_sha256
          AND estado='reservada') THEN RAISE EXCEPTION 'ARQUIVO_DUPLICADO'; END IF;
    SELECT (SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=p_id_projeto) +
           (SELECT count(*) FROM sgtca.reservas_upload_documento WHERE id_projeto=p_id_projeto AND estado='reservada') INTO v_total;
    IF v_total>=10 THEN RAISE EXCEPTION 'LIMITE_DE_VERSOES'; END IF;
    v_versao := pg_catalog.gen_random_uuid();
    INSERT INTO sgtca.reservas_upload_documento(id_requisicao,id_versao,id_projeto,id_aluno,nome_original,tipo_original,tamanho_original,sha256_original,chave_original)
    VALUES(p_id_requisicao,v_versao,p_id_projeto,v_ator,p_nome,p_tipo,p_tamanho,p_sha256,
      p_id_projeto::text||'/'||v_versao::text||'/original.'||CASE WHEN p_tipo='application/pdf' THEN 'pdf' ELSE 'docx' END)
    RETURNING * INTO v_reserva;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,id_ator,ator_referencia,acao,recurso,id_recurso,request_id,metadados)
    VALUES('usuario',v_ator,v_ator::text,'documento.upload_reservado','reserva_upload',v_versao,p_id_requisicao::text,
      jsonb_build_object('id_projeto',p_id_projeto));
    RETURN v_reserva;
END $$;
ALTER FUNCTION sgtca.reservar_upload_documento(UUID,UUID,TEXT,TEXT,BIGINT,TEXT) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.reservar_upload_documento(UUID,UUID,TEXT,TEXT,BIGINT,TEXT) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.reservar_upload_documento(UUID,UUID,TEXT,TEXT,BIGINT,TEXT) TO sgtca_api;

CREATE FUNCTION sgtca.confirmar_upload_documento(p_id_requisicao UUID)
RETURNS public.versoes_projeto
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_reserva sgtca.reservas_upload_documento%ROWTYPE; v_versao public.versoes_projeto%ROWTYPE; v_numero INTEGER;
BEGIN
    v_ator := sgtca.exigir_ator();
    PERFORM 1 FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE AND funcao='aluno' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
    IF p_id_requisicao IS NULL THEN RAISE EXCEPTION 'RESERVA_NAO_ENCONTRADA'; END IF;
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento WHERE id_requisicao=p_id_requisicao;
    IF NOT FOUND OR v_reserva.id_aluno IS DISTINCT FROM v_ator THEN RAISE EXCEPTION 'RESERVA_NAO_ENCONTRADA'; END IF;
    PERFORM 1 FROM public.projetos_tca WHERE id=v_reserva.id_projeto AND id_aluno=v_ator FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_reserva.id_projeto::text,0));
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento WHERE id_requisicao=p_id_requisicao FOR UPDATE;
    IF v_reserva.estado='confirmada' THEN
        SELECT * INTO v_versao FROM public.versoes_projeto WHERE id=v_reserva.id_versao;
        IF NOT FOUND THEN RAISE EXCEPTION 'RESERVA_INCONSISTENTE'; END IF;
        RETURN v_versao;
    END IF;
    IF v_reserva.estado IS DISTINCT FROM 'reservada' OR v_reserva.expira_em<=clock_timestamp() THEN
        RAISE EXCEPTION 'RESERVA_EXPIRADA';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.projetos_tca WHERE id=v_reserva.id_projeto AND id_aluno=v_ator
        AND status IN ('inscrito','em_producao','ajustes_requeridos')) THEN RAISE EXCEPTION 'UPLOAD_BLOQUEADO_PELO_ESTADO'; END IF;
    IF EXISTS (SELECT 1 FROM public.versoes_projeto WHERE id_projeto=v_reserva.id_projeto
        AND sha256_original=v_reserva.sha256_original) THEN RAISE EXCEPTION 'ARQUIVO_DUPLICADO'; END IF;
    SELECT COALESCE(max(numero_versao),0)+1 INTO v_numero FROM public.versoes_projeto WHERE id_projeto=v_reserva.id_projeto;
    IF v_numero>10 THEN RAISE EXCEPTION 'LIMITE_DE_VERSOES'; END IF;
    INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por)
    VALUES(v_reserva.id_versao,v_reserva.id_projeto,v_numero,v_reserva.nome_original,v_reserva.tipo_original,v_reserva.tamanho_original,
      v_reserva.sha256_original,v_reserva.chave_original,'quarentena',v_ator) RETURNING * INTO v_versao;
    UPDATE sgtca.reservas_upload_documento SET estado='confirmada',confirmada_em=clock_timestamp() WHERE id_requisicao=p_id_requisicao;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,id_ator,ator_referencia,acao,recurso,id_recurso,request_id,metadados)
    VALUES('usuario',v_ator,v_ator::text,'documento.upload_confirmado','versao_projeto',v_versao.id,p_id_requisicao::text,
      jsonb_build_object('id_projeto',v_reserva.id_projeto,'numero_versao',v_numero));
    RETURN v_versao;
END $$;
ALTER FUNCTION sgtca.confirmar_upload_documento(UUID) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.confirmar_upload_documento(UUID) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.confirmar_upload_documento(UUID) TO sgtca_api;

-- Caminho legado permitia escrever no Storage antes de reservar capacidade.
REVOKE EXECUTE ON FUNCTION public.registrar_versao_projeto(UUID,UUID,UUID,TEXT,TEXT,BIGINT,TEXT,TEXT) FROM service_role;
REVOKE INSERT ON public.versoes_projeto FROM service_role;
COMMIT;
