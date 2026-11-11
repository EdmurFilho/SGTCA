-- Conclusão de uma posse de inspeção. Somente o papel isolado do worker executa a RPC.
BEGIN;

DO $$ BEGIN
    IF to_regclass('sgtca.tarefas_inspecao_documento') IS NULL THEN
        RAISE EXCEPTION 'BASELINE_AUSENTE: aplique a migração 019';
    END IF;
END $$;

ALTER TABLE sgtca.tarefas_inspecao_documento
    DROP CONSTRAINT tarefas_inspecao_documento_estado_check;
ALTER TABLE sgtca.tarefas_inspecao_documento
    ADD CONSTRAINT tarefas_inspecao_documento_estado_check
    CHECK (estado IN ('pendente','em_execucao','concluida','falhou'));

GRANT UPDATE (inspecao_estado, estado, atualizado_em) ON public.versoes_projeto TO sgtca_owner;
CREATE POLICY sgtca_owner_versao_inspecao_update ON public.versoes_projeto
    FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (true);
-- A credencial geral da API não pode simular o resultado do worker por UPDATE.
REVOKE UPDATE, DELETE, TRUNCATE ON public.versoes_projeto FROM service_role;

CREATE TABLE sgtca.resultados_inspecao_documento (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    id_tarefa UUID NOT NULL REFERENCES sgtca.tarefas_inspecao_documento(id) ON DELETE RESTRICT,
    id_versao UUID NOT NULL REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
    tentativa INTEGER NOT NULL CHECK (tentativa BETWEEN 1 AND 3),
    posse UUID NOT NULL,
    resultado TEXT NOT NULL CHECK (resultado IN ('limpo','rejeitado','falha_transitoria')),
    sha256_observado TEXT CHECK (sha256_observado ~ '^[0-9a-f]{64}$'),
    ferramenta TEXT NOT NULL CHECK (char_length(ferramenta) BETWEEN 2 AND 80),
    versao_ferramenta TEXT NOT NULL CHECK (char_length(versao_ferramenta) BETWEEN 1 AND 80),
    evidencia JSONB NOT NULL CHECK (jsonb_typeof(evidencia)='object' AND pg_catalog.octet_length(evidencia::text)<=1024),
    registrada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id_tarefa, tentativa),
    UNIQUE (posse)
);
ALTER TABLE sgtca.resultados_inspecao_documento OWNER TO sgtca_owner;
ALTER TABLE sgtca.resultados_inspecao_documento ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.resultados_inspecao_documento FORCE ROW LEVEL SECURITY;
CREATE POLICY sgtca_owner_resultado_select ON sgtca.resultados_inspecao_documento
    FOR SELECT TO sgtca_owner USING (true);
CREATE POLICY sgtca_owner_resultado_insert ON sgtca.resultados_inspecao_documento
    FOR INSERT TO sgtca_owner WITH CHECK (true);
CREATE TRIGGER trg_resultados_inspecao_append_only_row
    BEFORE UPDATE OR DELETE ON sgtca.resultados_inspecao_documento
    FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER trg_resultados_inspecao_append_only_truncate
    BEFORE TRUNCATE ON sgtca.resultados_inspecao_documento
    FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
REVOKE ALL ON TABLE sgtca.resultados_inspecao_documento
    FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker;

CREATE FUNCTION sgtca.concluir_inspecao_documento(
    p_id_tarefa UUID, p_posse UUID, p_resultado TEXT,
    p_sha256_observado TEXT, p_ferramenta TEXT, p_versao_ferramenta TEXT,
    p_evidencia JSONB DEFAULT '{}'::jsonb
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    v_tarefa sgtca.tarefas_inspecao_documento%ROWTYPE;
    v_versao RECORD;
    v_agora TIMESTAMPTZ;
BEGIN
    -- Mesmo mutex usado na retirada: evita que a posse vença/reentre durante conclusão.
    PERFORM pg_catalog.pg_advisory_xact_lock(746239010101::bigint);
    v_agora := clock_timestamp();
    SELECT * INTO v_tarefa FROM sgtca.tarefas_inspecao_documento
      WHERE id=p_id_tarefa FOR UPDATE;
    IF NOT FOUND OR v_tarefa.estado IS DISTINCT FROM 'em_execucao'
       OR v_tarefa.posse IS DISTINCT FROM p_posse OR v_tarefa.posse_ate <= v_agora THEN
        RAISE EXCEPTION 'POSSE_INSPECAO_INVALIDA';
    END IF;
    SELECT id,tipo_original,sha256_original,inspecao_estado,estado INTO v_versao
      FROM public.versoes_projeto WHERE id=v_tarefa.id_versao FOR UPDATE;
    IF NOT FOUND OR v_versao.inspecao_estado IS DISTINCT FROM 'pendente'
       OR v_versao.estado IS DISTINCT FROM 'quarentena' THEN
        RAISE EXCEPTION 'VERSAO_INSPECAO_INVALIDA';
    END IF;
    IF p_resultado NOT IN ('limpo','rejeitado','falha_transitoria') OR p_resultado IS NULL
       OR (p_sha256_observado IS NOT NULL AND p_sha256_observado !~ '^[0-9a-f]{64}$')
       OR p_ferramenta IS NULL OR p_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$'
       OR p_versao_ferramenta IS NULL OR p_versao_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$'
       OR p_evidencia IS NULL OR pg_catalog.jsonb_typeof(p_evidencia) <> 'object'
       OR pg_catalog.octet_length(p_evidencia::text)>1024
       OR p_evidencia - 'estrutura_pdf' - 'antimalware' - 'motivo' <> '{}'::jsonb THEN
        RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO';
    END IF;
    IF p_resultado='limpo' AND (
        v_versao.tipo_original IS DISTINCT FROM 'application/pdf'
        OR p_sha256_observado IS DISTINCT FROM v_versao.sha256_original
        OR p_evidencia->'estrutura_pdf' IS DISTINCT FROM 'true'::jsonb
        OR p_evidencia->>'antimalware' IS DISTINCT FROM 'limpo'
    ) THEN RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO'; END IF;
    IF p_resultado='rejeitado' AND p_evidencia->>'motivo' NOT IN
       ('estrutura_invalida','malware','hash_divergente','tipo_invalido') THEN
        RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO';
    END IF;
    IF p_resultado='falha_transitoria' AND p_evidencia->>'motivo' NOT IN
       ('scanner_indisponivel','timeout','erro_leitura','erro_interno') THEN
        RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO';
    END IF;

    INSERT INTO sgtca.resultados_inspecao_documento
      (id_tarefa,id_versao,tentativa,posse,resultado,sha256_observado,ferramenta,versao_ferramenta,evidencia)
    VALUES (v_tarefa.id,v_versao.id,v_tarefa.tentativas,p_posse,p_resultado,
      p_sha256_observado,p_ferramenta,p_versao_ferramenta,p_evidencia);
    IF p_resultado='limpo' THEN
        UPDATE public.versoes_projeto SET inspecao_estado='aprovado',estado='pronto',atualizado_em=v_agora
          WHERE id=v_versao.id;
        UPDATE sgtca.tarefas_inspecao_documento SET estado='concluida',posse=NULL,posse_ate=NULL,
          atualizada_em=v_agora WHERE id=v_tarefa.id;
    ELSIF p_resultado='rejeitado' THEN
        UPDATE public.versoes_projeto SET inspecao_estado='rejeitado',estado='rejeitado',atualizado_em=v_agora
          WHERE id=v_versao.id;
        UPDATE sgtca.tarefas_inspecao_documento SET estado='concluida',posse=NULL,posse_ate=NULL,
          atualizada_em=v_agora WHERE id=v_tarefa.id;
    ELSE
        UPDATE sgtca.tarefas_inspecao_documento SET
          estado=CASE WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
          posse=NULL,posse_ate=NULL,
          proxima_tentativa_em=v_agora + CASE tentativas WHEN 1 THEN interval '1 minute'
            WHEN 2 THEN interval '5 minutes' ELSE interval '15 minutes' END,
          atualizada_em=v_agora WHERE id=v_tarefa.id;
    END IF;
    RETURN p_resultado;
END $$;
ALTER FUNCTION sgtca.concluir_inspecao_documento(UUID,UUID,TEXT,TEXT,TEXT,TEXT,JSONB) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.concluir_inspecao_documento(UUID,UUID,TEXT,TEXT,TEXT,TEXT,JSONB)
    FROM PUBLIC, anon, authenticated, service_role, sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.concluir_inspecao_documento(UUID,UUID,TEXT,TEXT,TEXT,TEXT,JSONB)
    TO sgtca_document_worker;

COMMIT;
