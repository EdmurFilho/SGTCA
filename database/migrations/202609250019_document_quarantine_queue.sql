-- P3/A03: quarentena fail-closed e fila persistente para inspeção futura.
-- Não há nesta migração uma operação de aprovação/liberação de arquivos.
BEGIN;

DO $$ BEGIN
    IF to_regclass('public.versoes_projeto') IS NULL OR to_regnamespace('sgtca') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: versões e schema sgtca são obrigatórios';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_document_worker') THEN
        CREATE ROLE sgtca_document_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_document_worker'
               AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'PAPEL_CONFLITANTE: sgtca_document_worker';
    END IF;
END $$;

ALTER TABLE public.versoes_projeto ADD COLUMN inspecao_estado TEXT NOT NULL DEFAULT 'pendente'
    CONSTRAINT chk_versao_inspecao_estado CHECK (inspecao_estado IN ('pendente','aprovado','rejeitado'));
ALTER TABLE public.versoes_projeto DROP CONSTRAINT versoes_projeto_estado_check;
ALTER TABLE public.versoes_projeto ADD CONSTRAINT versoes_projeto_estado_check CHECK
    (estado IN ('quarentena','pronto','aguardando_conversao','processando','falha_conversao','rejeitado'));

CREATE TABLE sgtca.tarefas_inspecao_documento (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_versao UUID NOT NULL UNIQUE REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
    estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','em_execucao','falhou')),
    tentativas INTEGER NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 3),
    proxima_tentativa_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    posse UUID,
    posse_ate TIMESTAMPTZ,
    criada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    atualizada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT chk_tarefa_posse CHECK ((estado='em_execucao' AND posse IS NOT NULL AND posse_ate IS NOT NULL)
        OR (estado<>'em_execucao' AND posse IS NULL AND posse_ate IS NULL))
);
CREATE INDEX idx_tarefas_inspecao_pendentes ON sgtca.tarefas_inspecao_documento
    (proxima_tentativa_em, criada_em) WHERE estado='pendente';
CREATE UNIQUE INDEX uq_tarefa_inspecao_unica_execucao ON sgtca.tarefas_inspecao_documento
    ((true)) WHERE estado='em_execucao';
ALTER TABLE sgtca.tarefas_inspecao_documento OWNER TO sgtca_owner;
ALTER TABLE sgtca.tarefas_inspecao_documento ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.tarefas_inspecao_documento FORCE ROW LEVEL SECURITY;
CREATE POLICY sgtca_owner_tarefa_select ON sgtca.tarefas_inspecao_documento FOR SELECT TO sgtca_owner USING (true);
CREATE POLICY sgtca_owner_tarefa_insert ON sgtca.tarefas_inspecao_documento FOR INSERT TO sgtca_owner WITH CHECK (true);
CREATE POLICY sgtca_owner_tarefa_update ON sgtca.tarefas_inspecao_documento FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON TABLE sgtca.tarefas_inspecao_documento FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker;
REVOKE ALL ON SCHEMA sgtca FROM sgtca_document_worker;
GRANT USAGE ON SCHEMA sgtca TO sgtca_document_worker;
GRANT SELECT (id, id_projeto, numero_versao, chave_original, tipo_original, sha256_original, inspecao_estado, estado)
    ON public.versoes_projeto TO sgtca_owner;
CREATE POLICY sgtca_owner_versao_inspecao ON public.versoes_projeto FOR SELECT TO sgtca_owner USING (true);

CREATE FUNCTION sgtca.enfileirar_inspecao_documento() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    NEW.estado := 'quarentena';
    NEW.inspecao_estado := 'pendente';
    RETURN NEW;
END $$;
ALTER FUNCTION sgtca.enfileirar_inspecao_documento() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.enfileirar_inspecao_documento() FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker;
CREATE TRIGGER trg_versao_quarentena BEFORE INSERT ON public.versoes_projeto
    FOR EACH ROW EXECUTE FUNCTION sgtca.enfileirar_inspecao_documento();

CREATE FUNCTION sgtca.criar_tarefa_inspecao_documento() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    INSERT INTO sgtca.tarefas_inspecao_documento(id_versao) VALUES (NEW.id);
    RETURN NULL;
END $$;
ALTER FUNCTION sgtca.criar_tarefa_inspecao_documento() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.criar_tarefa_inspecao_documento() FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker;
CREATE TRIGGER trg_versao_tarefa AFTER INSERT ON public.versoes_projeto
    FOR EACH ROW EXECUTE FUNCTION sgtca.criar_tarefa_inspecao_documento();

-- Trabalho anterior não tem comprovação de inspeção; revoga disponibilidade.
UPDATE public.versoes_projeto SET estado='quarentena', inspecao_estado='pendente'
WHERE estado IS DISTINCT FROM 'quarentena' OR inspecao_estado IS DISTINCT FROM 'pendente';
INSERT INTO sgtca.tarefas_inspecao_documento(id_versao)
SELECT id FROM public.versoes_projeto ON CONFLICT (id_versao) DO NOTHING;

-- Credencial de worker futura pode retirar uma tarefa por vez, por até 2 min.
-- Timeout recua para pendente; 3 falhas deixam o arquivo bloqueado.
CREATE FUNCTION sgtca.reivindicar_inspecao_documento()
RETURNS TABLE(id_tarefa UUID, id_versao UUID, chave_original TEXT, tipo_original TEXT,
              sha256_original TEXT, tentativa INTEGER, posse UUID, posse_ate TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_id UUID; v_posse UUID := pg_catalog.gen_random_uuid();
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(746239010101::bigint);
    UPDATE sgtca.tarefas_inspecao_documento t SET
        estado=CASE WHEN tentativas >= 3 THEN 'falhou' ELSE 'pendente' END,
        posse=NULL, posse_ate=NULL, atualizada_em=clock_timestamp()
    WHERE t.estado='em_execucao' AND t.posse_ate <= clock_timestamp();
    IF EXISTS (SELECT 1 FROM sgtca.tarefas_inspecao_documento t WHERE t.estado='em_execucao') THEN
        RETURN;
    END IF;
    SELECT t.id INTO v_id FROM sgtca.tarefas_inspecao_documento t
    WHERE t.estado='pendente' AND t.tentativas<3 AND t.proxima_tentativa_em<=clock_timestamp()
    ORDER BY t.proxima_tentativa_em,t.criada_em,t.id FOR UPDATE SKIP LOCKED LIMIT 1;
    IF v_id IS NULL THEN RETURN; END IF;
    UPDATE sgtca.tarefas_inspecao_documento t SET estado='em_execucao', tentativas=tentativas+1,
        posse=v_posse, posse_ate=clock_timestamp()+interval '2 minutes', atualizada_em=clock_timestamp()
    WHERE t.id=v_id;
    RETURN QUERY SELECT t.id,v.id,v.chave_original,v.tipo_original,v.sha256_original,
        t.tentativas,t.posse,t.posse_ate
    FROM sgtca.tarefas_inspecao_documento t JOIN public.versoes_projeto v ON v.id=t.id_versao
    WHERE t.id=v_id AND v.inspecao_estado='pendente' AND v.estado='quarentena';
END $$;
ALTER FUNCTION sgtca.reivindicar_inspecao_documento() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.reivindicar_inspecao_documento() FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_inspecao_documento() TO sgtca_document_worker;
COMMENT ON FUNCTION sgtca.reivindicar_inspecao_documento() IS
    'Somente posse temporária; nunca aprova ou divulga documento. A etapa de inspeção ainda será implementada.';

CREATE FUNCTION sgtca.bloquear_decisao_documento_pendente() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF TG_TABLE_NAME='revisoes_versao' THEN
        IF NOT EXISTS (SELECT 1 FROM public.versoes_projeto v WHERE v.id=NEW.id_versao
            AND v.inspecao_estado='aprovado' AND v.estado='pronto') THEN
            RAISE EXCEPTION 'VERSAO_NAO_INSPECIONADA';
        END IF;
    ELSIF NEW.status='enviado_banca' AND OLD.status IS DISTINCT FROM 'enviado_banca' THEN
        IF NOT EXISTS (SELECT 1 FROM public.versoes_projeto v WHERE v.id_projeto=NEW.id
            AND v.inspecao_estado='aprovado' AND v.estado='pronto'
            AND v.numero_versao=(SELECT max(numero_versao) FROM public.versoes_projeto WHERE id_projeto=NEW.id)) THEN
            RAISE EXCEPTION 'VERSAO_NAO_INSPECIONADA';
        END IF;
    END IF;
    RETURN NEW;
END $$;
-- O gatilho acompanha os locks já tomados pelas RPCs de parecer e banca.
ALTER FUNCTION sgtca.bloquear_decisao_documento_pendente() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.bloquear_decisao_documento_pendente() FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker;
CREATE TRIGGER trg_parecer_documento_inspecionado BEFORE INSERT OR UPDATE ON public.revisoes_versao
    FOR EACH ROW EXECUTE FUNCTION sgtca.bloquear_decisao_documento_pendente();
CREATE TRIGGER trg_banca_documento_inspecionado BEFORE UPDATE OF status ON public.projetos_tca
    FOR EACH ROW EXECUTE FUNCTION sgtca.bloquear_decisao_documento_pendente();
COMMIT;
