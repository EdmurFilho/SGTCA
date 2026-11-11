-- P3/A03: reconciliacao de reservas expiradas, sem acesso direto ao Storage.
-- A ausencia observada no Storage nao e permanente: uploads iniciados antes da
-- expiracao podem chegar depois. Toda reserva expirada continua elegivel.
BEGIN;

DO $$ BEGIN
    IF to_regclass('sgtca.reservas_upload_documento') IS NULL
       OR to_regclass('sgtca.eventos_auditoria') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: reconciliacao requer reservas e auditoria';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sgtca_upload_maintenance') THEN
        CREATE ROLE sgtca_upload_maintenance NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sgtca_upload_maintenance'
        AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'PAPEL_CONFLITANTE: sgtca_upload_maintenance';
    END IF;
END $$;

ALTER TABLE sgtca.eventos_auditoria DROP CONSTRAINT chk_evento_ator_tipo;
ALTER TABLE sgtca.eventos_auditoria ADD CONSTRAINT chk_evento_ator_tipo
    CHECK (ator_tipo IN ('usuario','migracao','sistema'));
ALTER TABLE sgtca.eventos_auditoria DROP CONSTRAINT chk_evento_ator;
ALTER TABLE sgtca.eventos_auditoria ADD CONSTRAINT chk_evento_ator CHECK (
    (ator_tipo='usuario' AND id_ator IS NOT NULL AND ator_referencia=id_ator::TEXT)
    OR (ator_tipo='migracao' AND id_ator IS NULL)
    OR (ator_tipo='sistema' AND id_ator IS NULL AND ator_referencia='sgtca_upload_maintenance'));

ALTER TABLE sgtca.reservas_upload_documento
    ADD COLUMN limpeza_posse UUID,
    ADD COLUMN limpeza_posse_ate TIMESTAMPTZ,
    ADD COLUMN limpeza_proxima_em TIMESTAMPTZ,
    ADD COLUMN limpeza_tentativas INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN limpeza_ultima_em TIMESTAMPTZ,
    ADD CONSTRAINT chk_reserva_limpeza_posse CHECK ((limpeza_posse IS NULL)=(limpeza_posse_ate IS NULL)),
    ADD CONSTRAINT chk_reserva_limpeza_tentativas CHECK (limpeza_tentativas>=0);
CREATE INDEX idx_reservas_upload_limpeza ON sgtca.reservas_upload_documento(limpeza_proxima_em,expira_em)
    WHERE estado IN ('reservada','expirada');

REVOKE ALL ON SCHEMA sgtca FROM sgtca_upload_maintenance;
GRANT USAGE ON SCHEMA sgtca TO sgtca_upload_maintenance;
REVOKE ALL ON sgtca.reservas_upload_documento FROM sgtca_upload_maintenance;

CREATE FUNCTION sgtca.reivindicar_limpeza_upload()
RETURNS TABLE (id_requisicao UUID, chave_original TEXT, posse UUID, posse_ate TIMESTAMPTZ)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_candidata RECORD; v_reserva sgtca.reservas_upload_documento%ROWTYPE;
BEGIN
    -- Nenhuma chave vem do chamador. Ordem de locks identica a confirmar_upload.
    SELECT r.id_requisicao,r.id_projeto INTO v_candidata
      FROM sgtca.reservas_upload_documento r
      WHERE r.estado IN ('reservada','expirada')
        AND r.expira_em<=clock_timestamp()-interval '5 minutes'
        AND (r.limpeza_proxima_em IS NULL OR r.limpeza_proxima_em<=clock_timestamp())
        AND (r.limpeza_posse_ate IS NULL OR r.limpeza_posse_ate<=clock_timestamp())
      ORDER BY r.expira_em,r.id_requisicao LIMIT 1;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_candidata.id_projeto::text,0));
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento r
      WHERE r.id_requisicao=v_candidata.id_requisicao FOR UPDATE SKIP LOCKED;
    IF NOT FOUND OR v_reserva.estado NOT IN ('reservada','expirada')
       OR v_reserva.expira_em>clock_timestamp()-interval '5 minutes'
       OR v_reserva.limpeza_proxima_em>clock_timestamp()
       OR v_reserva.limpeza_posse_ate>clock_timestamp() THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM public.versoes_projeto v
        WHERE v.id=v_reserva.id_versao OR v.chave_original=v_reserva.chave_original)
       OR EXISTS (SELECT 1 FROM sgtca.reservas_upload_documento r
        WHERE r.chave_original=v_reserva.chave_original AND r.estado='confirmada') THEN
        RAISE EXCEPTION 'RESERVA_CONFIRMADA_OU_INCONSISTENTE';
    END IF;
    -- Mesmo se o Storage responder tarde, confirmar_upload nao aceita expirada.
    UPDATE sgtca.reservas_upload_documento r
      SET estado='expirada',limpeza_posse=pg_catalog.gen_random_uuid(),
          limpeza_posse_ate=clock_timestamp()+interval '2 minutes',
          limpeza_tentativas=r.limpeza_tentativas+1
      WHERE r.id_requisicao=v_reserva.id_requisicao
      RETURNING r.id_requisicao,r.chave_original,r.limpeza_posse,r.limpeza_posse_ate
      INTO id_requisicao,chave_original,posse,posse_ate;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
    VALUES('sistema','sgtca_upload_maintenance','documento.limpeza_reivindicada','reserva_upload',v_reserva.id_versao,
      pg_catalog.jsonb_build_object('tentativa',v_reserva.limpeza_tentativas+1));
    RETURN NEXT;
END $$;
ALTER FUNCTION sgtca.reivindicar_limpeza_upload() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.reivindicar_limpeza_upload() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_limpeza_upload() TO sgtca_upload_maintenance;

CREATE FUNCTION sgtca.concluir_limpeza_upload(p_id_requisicao UUID,p_posse UUID,p_removido BOOLEAN)
RETURNS VOID LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_pre RECORD; v_reserva sgtca.reservas_upload_documento%ROWTYPE;
BEGIN
    IF p_id_requisicao IS NULL OR p_posse IS NULL OR p_removido IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'LIMPEZA_EVIDENCIA_INVALIDA';
    END IF;
    SELECT r.id_projeto INTO v_pre FROM sgtca.reservas_upload_documento r WHERE r.id_requisicao=p_id_requisicao;
    IF NOT FOUND THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_pre.id_projeto::text,0));
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento r
      WHERE r.id_requisicao=p_id_requisicao FOR UPDATE;
    IF NOT FOUND OR v_reserva.estado IS DISTINCT FROM 'expirada'
       OR v_reserva.limpeza_posse IS DISTINCT FROM p_posse
       OR v_reserva.limpeza_posse_ate<=clock_timestamp() THEN
        RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA';
    END IF;
    IF EXISTS (SELECT 1 FROM public.versoes_projeto v
        WHERE v.id=v_reserva.id_versao OR v.chave_original=v_reserva.chave_original)
       OR EXISTS (SELECT 1 FROM sgtca.reservas_upload_documento r
        WHERE r.chave_original=v_reserva.chave_original AND r.estado='confirmada') THEN
        RAISE EXCEPTION 'RESERVA_CONFIRMADA_OU_INCONSISTENTE';
    END IF;
    UPDATE sgtca.reservas_upload_documento SET limpeza_posse=NULL,limpeza_posse_ate=NULL,
        limpeza_ultima_em=clock_timestamp(),limpeza_proxima_em=clock_timestamp()+
            CASE WHEN v_reserva.limpeza_tentativas<=3 THEN interval '1 hour' ELSE interval '1 day' END
      WHERE id_requisicao=p_id_requisicao;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
    VALUES('sistema','sgtca_upload_maintenance','documento.limpeza_atestada','reserva_upload',v_reserva.id_versao,
      pg_catalog.jsonb_build_object('tentativa',v_reserva.limpeza_tentativas,'verificar_novamente',true));
END $$;
ALTER FUNCTION sgtca.concluir_limpeza_upload(UUID,UUID,BOOLEAN) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.concluir_limpeza_upload(UUID,UUID,BOOLEAN) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.concluir_limpeza_upload(UUID,UUID,BOOLEAN) TO sgtca_upload_maintenance;
COMMIT;
