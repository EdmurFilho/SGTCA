-- J02/P3: camada SQL da integracao DOCX -> PDF (docs/CONTRATO_CONVERSAO_DOCX.md).
-- Aditiva sobre 045-050. A entrada DOCX fica DESLIGADA por padrao (configuracao_preparacao_documento.docx_habilitado=false).
-- Nenhum privilegio e concedido a service_role/PUBLIC/anon/authenticated; a asserção final desta migracao confere.
--
-- TRIAGEM NECESSARIA EM BASE LEGADA: o CHECK NULL-ou-completo de public.versoes_projeto (chave_pdf, sha256_pdf, tamanho_pdf,
-- paginas_pdf, id_conversao_aprovada) nao admite linha com chave_pdf preenchido e o restante NULL. Tais linhas sao
-- classificadas como PDF legado (preservadas em sgtca.versoes_pdf_legado e auditadas; nao se fabrica evidencia). _dados_entrega_051 bloqueia (DOCUMENTO_NAO_DISPONIVEL) qualquer
-- versao PDF com chave_pdf preenchido e DOCX sem origem/conversao coerente.
-- Desligar docx_habilitado CONGELA DOCX em andamento: recebimento, claim v3, reserva/conclusao de conversao e confirmacao de
-- DOCX sao recusados; descarte, consulta, replay de conclusao ja gravada e entrega de versoes oficiais continuam.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.autorizar_entrega_documento_v2(uuid,uuid,text)') IS NULL
 OR to_regprocedure('sgtca.autorizar_entrega_banca_v2(uuid,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._evidencia_tentativa_045(sgtca.tentativas_documento)') IS NULL
 OR to_regprocedure('sgtca.reivindicar_inspecao_documento_v2()') IS NULL
 OR to_regprocedure('sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)') IS NULL
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- Exige a 050 aplicada: com SELECT de tabela para service_role, as colunas novas desta migracao (chave_pdf etc.)
-- ficariam legiveis por ele automaticamente.
DO $$ BEGIN
 IF to_regrole('service_role') IS NOT NULL AND (has_table_privilege('service_role','public.versoes_projeto','SELECT')
    OR has_any_column_privilege('service_role','public.versoes_projeto','SELECT'))
 THEN RAISE EXCEPTION 'SGTCA_051_EXIGE_050_APLICADA' USING DETAIL='service_role ainda possui SELECT em public.versoes_projeto'; END IF;
END $$;

-- Decisao do usuario (03/11/2026): versoes com chave_pdf legado NAO abortam a migracao. A chave e preservada em tabela
-- append-only (nada e apagado nem fabricado: sem hash/paginas/conversao), a coluna oficial fica NULL e a classificacao e auditada.
-- Essas versoes seguem indisponiveis para entrega oficial v2 (DOCUMENTO_NAO_DISPONIVEL) ate decisao humana futura.
CREATE TABLE sgtca.versoes_pdf_legado (
    id_versao uuid PRIMARY KEY REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
    chave_pdf_legada text NOT NULL,
    classificada_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON sgtca.versoes_pdf_legado FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
ALTER TABLE sgtca.versoes_pdf_legado ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.versoes_pdf_legado FORCE ROW LEVEL SECURITY;
CREATE FUNCTION sgtca._versoes_pdf_legado_imutavel() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $f$
BEGIN RAISE EXCEPTION 'VERSOES_PDF_LEGADO_IMUTAVEL'; END $f$;
REVOKE ALL ON FUNCTION sgtca._versoes_pdf_legado_imutavel() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE TRIGGER versoes_pdf_legado_imutavel BEFORE UPDATE OR DELETE ON sgtca.versoes_pdf_legado
    FOR EACH ROW EXECUTE FUNCTION sgtca._versoes_pdf_legado_imutavel();

DO $$ DECLARE n bigint; BEGIN
 INSERT INTO sgtca.versoes_pdf_legado(id_versao,chave_pdf_legada)
   SELECT id,chave_pdf FROM public.versoes_projeto WHERE chave_pdf IS NOT NULL;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n>0 THEN
   ALTER TABLE public.versoes_projeto DISABLE TRIGGER USER;
   UPDATE public.versoes_projeto SET chave_pdf=NULL WHERE chave_pdf IS NOT NULL;
   ALTER TABLE public.versoes_projeto ENABLE TRIGGER USER;
   INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,metadados)
     VALUES('migracao',current_user,'versao.pdf_legado_classificada','versao_projeto',jsonb_build_object('linhas',n,'migracao','051'));
 END IF;
END $$;

-- 1. Feature flag no banco (padrao desligado).
ALTER TABLE sgtca.configuracao_preparacao_documento ADD COLUMN docx_habilitado boolean NOT NULL DEFAULT false;

-- Auditoria de sistema tambem para o worker de documentos (a 023 so previa a manutencao).
ALTER TABLE sgtca.eventos_auditoria DROP CONSTRAINT chk_evento_ator;
ALTER TABLE sgtca.eventos_auditoria ADD CONSTRAINT chk_evento_ator CHECK (
    (ator_tipo='usuario' AND id_ator IS NOT NULL AND ator_referencia=id_ator::TEXT)
    OR (ator_tipo='migracao' AND id_ator IS NULL)
    OR (ator_tipo='sistema' AND id_ator IS NULL AND ator_referencia IN ('sgtca_upload_maintenance','sgtca_document_worker')));

-- 2. Execucoes de conversao (uma por posse de inspecao DOCX), resultados aprovados e ledger de conclusoes.
CREATE TABLE sgtca.execucoes_conversao_documento (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    id_tentativa uuid NOT NULL REFERENCES sgtca.tentativas_documento(id) ON DELETE RESTRICT,
    id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
    id_tarefa uuid NOT NULL REFERENCES sgtca.tarefas_inspecao_documento(id) ON DELETE RESTRICT,
    posse_inspecao uuid NOT NULL,
    numero_tentativa integer NOT NULL CHECK (numero_tentativa BETWEEN 1 AND 3),
    sha256_entrada text NOT NULL CHECK (sha256_entrada ~ '^[0-9a-f]{64}$'),
    chave_pdf text NOT NULL UNIQUE,
    estado text NOT NULL DEFAULT 'reservada' CHECK (estado IN ('reservada','aprovada','abandonada')),
    criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    escrever_ate timestamptz NOT NULL,
    aprovada_em timestamptz,
    abandonada_em timestamptz,
    limpeza_nao_antes timestamptz NOT NULL,
    limpeza_posse uuid,
    limpeza_posse_ate timestamptz,
    limpeza_proxima_em timestamptz,
    limpeza_ultima_em timestamptz,
    limpeza_tentativas integer NOT NULL DEFAULT 0 CHECK (limpeza_tentativas>=0),
    -- Ausencia do objeto atestada N=3 vezes (>=1h entre elas, apos a barreira): estado final, sai da fila.
    limpeza_confirmacoes integer NOT NULL DEFAULT 0 CHECK (limpeza_confirmacoes BETWEEN 0 AND 3),
    limpeza_concluida_em timestamptz,
    UNIQUE(id_tarefa,posse_inspecao),
    UNIQUE(id,id_tentativa),
    CHECK (chave_pdf=id_projeto::text||'/'||id_tentativa::text||'/conversoes/'||id::text||'/documento.pdf'),
    CHECK ((estado='aprovada')=(aprovada_em IS NOT NULL)),
    CHECK ((estado='abandonada')=(abandonada_em IS NOT NULL)),
    CHECK ((limpeza_posse IS NULL)=(limpeza_posse_ate IS NULL)),
    CHECK ((limpeza_concluida_em IS NOT NULL)=(limpeza_confirmacoes>=3))
);
CREATE UNIQUE INDEX execucoes_conversao_uma_aprovada ON sgtca.execucoes_conversao_documento(id_tentativa) WHERE estado='aprovada';
CREATE INDEX execucoes_conversao_limpeza ON sgtca.execucoes_conversao_documento(limpeza_nao_antes,criada_em,id) WHERE limpeza_concluida_em IS NULL;

CREATE TABLE sgtca.resultados_conversao_documento (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    id_execucao uuid NOT NULL UNIQUE,
    id_tentativa uuid NOT NULL,
    sha256_original text NOT NULL CHECK (sha256_original ~ '^[0-9a-f]{64}$'),
    sha256_pdf text NOT NULL CHECK (sha256_pdf ~ '^[0-9a-f]{64}$'),
    tamanho_pdf bigint NOT NULL CHECK (tamanho_pdf BETWEEN 1 AND 15728640),
    paginas_pdf integer NOT NULL CHECK (paginas_pdf BETWEEN 1 AND 300),
    imagem_sha256 text NOT NULL CHECK (imagem_sha256 ~ '^[0-9a-f]{64}$'),
    libreoffice text NOT NULL CHECK (char_length(libreoffice) BETWEEN 1 AND 80),
    qpdf text NOT NULL CHECK (char_length(qpdf) BETWEEN 1 AND 80),
    clamav text NOT NULL CHECK (char_length(clamav) BETWEEN 1 AND 80),
    base_versao integer NOT NULL CHECK (base_versao>0),
    base_em timestamptz NOT NULL,
    evidencia jsonb NOT NULL CHECK (jsonb_typeof(evidencia)='object' AND octet_length(evidencia::text)<=2048),
    registrada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (id_execucao,id_tentativa) REFERENCES sgtca.execucoes_conversao_documento(id,id_tentativa) ON DELETE RESTRICT
);

CREATE TABLE sgtca.conclusoes_conversao_documento (
    id_execucao uuid PRIMARY KEY REFERENCES sgtca.execucoes_conversao_documento(id) ON DELETE RESTRICT,
    id_tarefa uuid NOT NULL REFERENCES sgtca.tarefas_inspecao_documento(id) ON DELETE RESTRICT,
    id_tentativa uuid NOT NULL REFERENCES sgtca.tentativas_documento(id) ON DELETE RESTRICT,
    posse uuid NOT NULL,
    payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    resultado text NOT NULL CHECK (resultado IN ('limpo','rejeitado','falha_transitoria')),
    motivo text CHECK (motivo IS NULL OR char_length(motivo) BETWEEN 1 AND 40),
    criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((resultado='limpo')=(motivo IS NULL))
);

CREATE FUNCTION sgtca._imutavel_execucao_conversao_051() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF TG_OP='DELETE' OR TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'CONVERSAO_IMUTAVEL'; END IF;
    IF (NEW.id,NEW.id_tentativa,NEW.id_projeto,NEW.id_tarefa,NEW.posse_inspecao,NEW.numero_tentativa,NEW.sha256_entrada,
        NEW.chave_pdf,NEW.criada_em,NEW.escrever_ate)
       IS DISTINCT FROM
       (OLD.id,OLD.id_tentativa,OLD.id_projeto,OLD.id_tarefa,OLD.posse_inspecao,OLD.numero_tentativa,OLD.sha256_entrada,
        OLD.chave_pdf,OLD.criada_em,OLD.escrever_ate) THEN RAISE EXCEPTION 'CONVERSAO_IMUTAVEL'; END IF;
    -- Estado final da limpeza: nunca reabre nem regride o contador.
    IF OLD.limpeza_concluida_em IS NOT NULL AND (NEW.limpeza_concluida_em IS DISTINCT FROM OLD.limpeza_concluida_em
       OR NEW.limpeza_confirmacoes IS DISTINCT FROM OLD.limpeza_confirmacoes) THEN RAISE EXCEPTION 'CONVERSAO_IMUTAVEL'; END IF;
    IF NEW.limpeza_confirmacoes < OLD.limpeza_confirmacoes THEN RAISE EXCEPTION 'CONVERSAO_IMUTAVEL'; END IF;
    IF OLD.estado<>'reservada' AND (NEW.estado IS DISTINCT FROM OLD.estado
       OR NEW.aprovada_em IS DISTINCT FROM OLD.aprovada_em OR NEW.abandonada_em IS DISTINCT FROM OLD.abandonada_em)
       THEN RAISE EXCEPTION 'CONVERSAO_IMUTAVEL'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER execucao_conversao_imutavel BEFORE UPDATE OR DELETE ON sgtca.execucoes_conversao_documento
    FOR EACH ROW EXECUTE FUNCTION sgtca._imutavel_execucao_conversao_051();
CREATE TRIGGER execucao_conversao_imutavel_truncate BEFORE TRUNCATE ON sgtca.execucoes_conversao_documento
    FOR EACH STATEMENT EXECUTE FUNCTION sgtca._imutavel_execucao_conversao_051();
CREATE TRIGGER resultados_conversao_append_only BEFORE UPDATE OR DELETE ON sgtca.resultados_conversao_documento
    FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER resultados_conversao_append_only_truncate BEFORE TRUNCATE ON sgtca.resultados_conversao_documento
    FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER conclusoes_conversao_append_only BEFORE UPDATE OR DELETE ON sgtca.conclusoes_conversao_documento
    FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER conclusoes_conversao_append_only_truncate BEFORE TRUNCATE ON sgtca.conclusoes_conversao_documento
    FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();

DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['execucoes_conversao_documento','resultados_conversao_documento','conclusoes_conversao_documento'] LOOP
        EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',t);
        EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',t);
        EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',t);
        EXECUTE format('CREATE POLICY owner_select ON sgtca.%I FOR SELECT TO sgtca_owner USING (true)',t);
        EXECUTE format('CREATE POLICY owner_insert ON sgtca.%I FOR INSERT TO sgtca_owner WITH CHECK (true)',t);
        EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',t);
    END LOOP;
END $$;
CREATE POLICY owner_update ON sgtca.execucoes_conversao_documento FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (true);

-- 3. Tentativas: PDF ou DOCX (MIME e extensao da chave correspondentes) e conversao aprovada imutavel.
DO $$ DECLARE c record; n integer:=0; BEGIN
    FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='sgtca.tentativas_documento'::regclass AND contype='c'
      AND (pg_get_constraintdef(oid) LIKE '%/original.pdf%' OR pg_get_constraintdef(oid) LIKE '%original.pdf%'
        OR (pg_get_constraintdef(oid) LIKE '%tipo_original%' AND pg_get_constraintdef(oid) LIKE '%application/pdf%')) LOOP
        EXECUTE format('ALTER TABLE sgtca.tentativas_documento DROP CONSTRAINT %I',c.conname); n:=n+1;
    END LOOP;
    IF n<>2 THEN RAISE EXCEPTION 'CONSTRAINT_TENTATIVA_NAO_ENCONTRADA'; END IF;
END $$;
ALTER TABLE sgtca.tentativas_documento ADD COLUMN id_conversao_aprovada uuid;
ALTER TABLE sgtca.tentativas_documento
    ADD CONSTRAINT tentativas_documento_tipo_original_check CHECK (tipo_original IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
    ADD CONSTRAINT tentativas_documento_chave_tipo_check CHECK (chave_original=CASE tipo_original
        WHEN 'application/pdf' THEN id_projeto::text||'/'||id::text||'/original.pdf'
        WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN id_projeto::text||'/'||id::text||'/original.docx' END),
    ADD CONSTRAINT tentativas_documento_conversao_tipo_check CHECK (tipo_original<>'application/pdf' OR id_conversao_aprovada IS NULL),
    ADD CONSTRAINT tentativas_documento_docx_pronta_check CHECK (tipo_original<>'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        OR estado NOT IN ('pronta_previa','confirmada') OR id_conversao_aprovada IS NOT NULL),
    ADD CONSTRAINT tentativas_documento_conversao_fk FOREIGN KEY (id_conversao_aprovada,id)
        REFERENCES sgtca.execucoes_conversao_documento(id,id_tentativa) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION sgtca._identidade_tentativa_045() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF TG_OP='DELETE' OR TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'TENTATIVA_IMUTAVEL'; END IF;
    IF (NEW.id,NEW.id_projeto,NEW.id_aluno,NEW.requisicao_upload,NEW.nome_original,NEW.tipo_original,
        NEW.tamanho_original,NEW.sha256_original,NEW.chave_original,NEW.criada_em,NEW.receber_ate,NEW.expira_em)
       IS DISTINCT FROM
       (OLD.id,OLD.id_projeto,OLD.id_aluno,OLD.requisicao_upload,OLD.nome_original,OLD.tipo_original,
        OLD.tamanho_original,OLD.sha256_original,OLD.chave_original,OLD.criada_em,OLD.receber_ate,OLD.expira_em) THEN
        RAISE EXCEPTION 'TENTATIVA_IMUTAVEL';
    END IF;
    IF OLD.estado IN ('confirmada','descartada','expirada') AND NEW.estado IS DISTINCT FROM OLD.estado THEN
        RAISE EXCEPTION 'TENTATIVA_IMUTAVEL';
    END IF;
    IF OLD.id_conversao_aprovada IS NOT NULL AND NEW.id_conversao_aprovada IS DISTINCT FROM OLD.id_conversao_aprovada THEN
        RAISE EXCEPTION 'TENTATIVA_IMUTAVEL';
    END IF;
    IF OLD.id_conversao_aprovada IS NULL AND NEW.id_conversao_aprovada IS NOT NULL
       AND (OLD.estado<>'quarentena' OR NEW.estado<>'pronta_previa') THEN
        RAISE EXCEPTION 'TENTATIVA_IMUTAVEL';
    END IF;
    RETURN NEW;
END $$;

-- 4. Versao oficial: referencia a conversao e metadados do PDF derivado (chave_pdf ja existia).
ALTER TABLE public.versoes_projeto
    ADD COLUMN sha256_pdf text CONSTRAINT versoes_projeto_sha256_pdf_check CHECK (sha256_pdf ~ '^[0-9a-f]{64}$'),
    ADD COLUMN tamanho_pdf bigint CONSTRAINT versoes_projeto_tamanho_pdf_check CHECK (tamanho_pdf BETWEEN 1 AND 15728640),
    ADD COLUMN paginas_pdf integer CONSTRAINT versoes_projeto_paginas_pdf_check CHECK (paginas_pdf BETWEEN 1 AND 300),
    ADD COLUMN id_conversao_aprovada uuid UNIQUE REFERENCES sgtca.execucoes_conversao_documento(id) ON DELETE RESTRICT;
ALTER TABLE public.versoes_projeto
    ADD CONSTRAINT versoes_projeto_pdf_derivado_conjunto_check CHECK (num_nonnulls(chave_pdf,sha256_pdf,tamanho_pdf,paginas_pdf,id_conversao_aprovada) IN (0,5)),
    ADD CONSTRAINT versoes_projeto_pdf_derivado_chave_check CHECK (chave_pdf IS NULL OR
        chave_pdf=id_projeto::text||'/'||id::text||'/conversoes/'||id_conversao_aprovada::text||'/documento.pdf'),
    ADD CONSTRAINT versoes_projeto_pdf_derivado_tipo_check CHECK (id_conversao_aprovada IS NULL OR
        (tipo_original='application/vnd.openxmlformats-officedocument.wordprocessingml.document' AND id_tentativa_origem IS NOT NULL)),
    ADD CONSTRAINT versoes_projeto_docx_preparado_check CHECK (id_tentativa_origem IS NULL OR
        tipo_original<>'application/vnd.openxmlformats-officedocument.wordprocessingml.document' OR id_conversao_aprovada IS NOT NULL);
GRANT SELECT(chave_pdf,sha256_pdf,tamanho_pdf,paginas_pdf,id_conversao_aprovada),
      INSERT(chave_pdf,sha256_pdf,tamanho_pdf,paginas_pdf,id_conversao_aprovada) ON public.versoes_projeto TO sgtca_owner;

CREATE FUNCTION sgtca._imutavel_conversao_versao_051() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF (NEW.chave_pdf,NEW.sha256_pdf,NEW.tamanho_pdf,NEW.paginas_pdf,NEW.id_conversao_aprovada)
       IS DISTINCT FROM (OLD.chave_pdf,OLD.sha256_pdf,OLD.tamanho_pdf,OLD.paginas_pdf,OLD.id_conversao_aprovada)
    THEN RAISE EXCEPTION 'VERSAO_CONVERSAO_IMUTAVEL'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER trg_versao_conversao_imutavel BEFORE UPDATE ON public.versoes_projeto
    FOR EACH ROW EXECUTE FUNCTION sgtca._imutavel_conversao_versao_051();

-- 5. Prova da tentativa: PDF continua exigindo resultado da inspecao PDF; DOCX exige conversao aprovada coerente.
CREATE OR REPLACE FUNCTION sgtca._evidencia_tentativa_045(p sgtca.tentativas_documento) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(CASE p.tipo_original
 WHEN 'application/pdf' THEN
  p.id_conversao_aprovada IS NULL AND p.chave_original=p.id_projeto::text||'/'||p.id::text||'/original.pdf' AND EXISTS(
  SELECT 1 FROM sgtca.tarefas_inspecao_documento t JOIN sgtca.resultados_inspecao_documento r
  ON r.id_tarefa=t.id AND r.id_tentativa=t.id_tentativa AND r.tentativa=t.tentativas
  WHERE t.id_tentativa=p.id AND t.id_versao IS NULL AND t.estado='concluida'
  AND r.id_versao IS NULL AND r.resultado='limpo' AND r.sha256_observado=p.sha256_original
  AND r.evidencia->'estrutura_pdf'='true'::jsonb AND r.evidencia->>'antimalware'='limpo')
 WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN
  p.id_conversao_aprovada IS NOT NULL AND p.chave_original=p.id_projeto::text||'/'||p.id::text||'/original.docx' AND EXISTS(
  SELECT 1 FROM sgtca.execucoes_conversao_documento e
  JOIN sgtca.resultados_conversao_documento r ON r.id_execucao=e.id AND r.id_tentativa=e.id_tentativa
  JOIN sgtca.tarefas_inspecao_documento t ON t.id=e.id_tarefa AND t.id_tentativa=e.id_tentativa
  WHERE e.id=p.id_conversao_aprovada AND e.id_tentativa=p.id AND e.id_projeto=p.id_projeto AND e.estado='aprovada'
  AND e.chave_pdf=p.id_projeto::text||'/'||p.id::text||'/conversoes/'||e.id::text||'/documento.pdf'
  AND e.sha256_entrada=p.sha256_original AND r.sha256_original=p.sha256_original
  AND t.estado='concluida' AND t.id_versao IS NULL
  AND r.tamanho_pdf BETWEEN 1 AND 15728640 AND r.paginas_pdf BETWEEN 1 AND 300
  AND r.evidencia->>'original_antimalware'='limpo' AND r.evidencia->'ooxml_valido'='true'::jsonb
  AND r.evidencia->'pdf_estrutura'='true'::jsonb AND r.evidencia->>'pdf_antimalware'='limpo')
 END,false)
$$;

CREATE FUNCTION sgtca._nome_pdf_051(p_nome text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(nullif(left(btrim(regexp_replace(regexp_replace(coalesce(p_nome,''),'[.]docx$','','i'),'[[:cntrl:]/\\]','_','g')),176),''),'documento')||'.pdf'
$$;

CREATE OR REPLACE FUNCTION sgtca._dto_tentativa_045(p sgtca.tentativas_documento) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'id_projeto',p.id_projeto,'nome_original',p.nome_original,
 'tipo_original',p.tipo_original,'tamanho_original',p.tamanho_original,'estado',p.estado,
 'criada_em',p.criada_em,'expira_em',p.expira_em,'versao_controle',p.versao_controle,
 'versao_confirmada',(SELECT jsonb_build_object('id',v.id,'numero_versao',v.numero_versao)
 FROM public.versoes_projeto v WHERE v.id=p.id_versao_confirmada),
 'previa',CASE WHEN p.estado='pronta_previa' AND p.expira_em>clock_timestamp() AND sgtca._evidencia_tentativa_045(p)
   THEN jsonb_build_object('tipo','application/pdf','paginas',
     (SELECT r.paginas_pdf FROM sgtca.resultados_conversao_documento r WHERE r.id_execucao=p.id_conversao_aprovada)) END,
 'acoes',jsonb_build_object('visualizar_previa',p.estado='pronta_previa' AND p.expira_em>clock_timestamp()
 AND sgtca._evidencia_tentativa_045(p),
 'confirmar',p.estado='pronta_previa' AND p.expira_em>clock_timestamp() AND EXISTS(SELECT 1 FROM public.projetos_tca x
 WHERE x.id=p.id_projeto AND x.status::text IN ('inscrito','em_producao','ajustes_requeridos'))
 AND (p.tipo_original='application/pdf' OR (SELECT cf.docx_habilitado FROM sgtca.configuracao_preparacao_documento cf) IS TRUE),
 'descartar',p.estado NOT IN ('confirmada','descartada','expirada') AND p.expira_em>clock_timestamp()))
$$;

-- Descarte/expiracao tambem invalidam execucoes de conversao e empurram a barreira do derivado.
CREATE OR REPLACE FUNCTION sgtca._terminar_tentativa_045(p_id uuid,p_estado text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p sgtca.tentativas_documento%ROWTYPE; prazo timestamptz; agora timestamptz:=clock_timestamp();
BEGIN
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=p_id FOR UPDATE;
    IF NOT FOUND OR p.estado IN ('confirmada','descartada','expirada') THEN RETURN; END IF;
    IF p_estado IS NULL OR p_estado NOT IN ('descartada','expirada') THEN RAISE EXCEPTION 'TENTATIVA_INVALIDA'; END IF;
    SELECT posse_ate INTO prazo FROM sgtca.tarefas_inspecao_documento WHERE id_tentativa=p_id FOR UPDATE;
    UPDATE sgtca.tarefas_inspecao_documento SET estado='cancelada',posse=NULL,posse_ate=NULL,atualizada_em=agora
      WHERE id_tentativa=p_id;
    UPDATE sgtca.tentativas_documento SET estado=p_estado,versao_controle=versao_controle+1,atualizada_em=agora,
      descartada_em=CASE WHEN p_estado='descartada' THEN agora ELSE NULL END,
      limpeza_nao_antes=greatest(limpeza_nao_antes,p.receber_ate+interval '5 minutes',prazo+interval '5 minutes',agora+interval '5 minutes')
      WHERE id=p_id;
    UPDATE sgtca.execucoes_conversao_documento e SET
      estado=CASE WHEN e.estado='reservada' THEN 'abandonada' ELSE e.estado END,
      abandonada_em=CASE WHEN e.estado='reservada' THEN agora ELSE e.abandonada_em END,
      atualizada_em=agora,
      limpeza_nao_antes=greatest(e.limpeza_nao_antes,e.escrever_ate+interval '5 minutes',prazo+interval '5 minutes',agora+interval '5 minutes')
      WHERE e.id_tentativa=p_id;
END $$;

-- 6. Reserva de tentativa: DOCX somente com a flag ligada; comportamento PDF identico.
CREATE OR REPLACE FUNCTION sgtca.reservar_tentativa_documento(p_projeto uuid,p_requisicao uuid,p_nome text,p_tipo text,p_tamanho bigint,p_sha256 text)
RETURNS sgtca.tentativas_documento LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE; c sgtca.configuracao_preparacao_documento%ROWTYPE; i uuid:=gen_random_uuid(); agora timestamptz; ext text;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto,true);
    IF p_requisicao IS NULL OR p_nome IS NULL OR char_length(p_nome) NOT BETWEEN 1 AND 180
      OR p_tipo IS NULL OR p_tipo NOT IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      OR p_tamanho IS NULL OR p_tamanho NOT BETWEEN 1 AND 15728640
      OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'TENTATIVA_INVALIDA'; END IF;
    ext:=CASE p_tipo WHEN 'application/pdf' THEN 'pdf' ELSE 'docx' END;
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id_aluno=a AND requisicao_upload=p_requisicao FOR UPDATE;
    IF FOUND THEN
        IF (p.id_projeto,p.nome_original,p.tipo_original,p.tamanho_original,p.sha256_original)
          IS DISTINCT FROM (p_projeto,p_nome,p_tipo,p_tamanho,p_sha256) THEN RAISE EXCEPTION 'TENTATIVA_REQUISICAO_CONFLITANTE'; END IF;
        IF p.estado IN ('descartada','expirada') OR (p.estado<>'confirmada' AND p.expira_em<=clock_timestamp())
          OR (p.estado='recebendo' AND p.receber_ate<=clock_timestamp()) THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
        RETURN p;
    END IF;
    SELECT * INTO STRICT c FROM sgtca.configuracao_preparacao_documento;
    IF ext='docx' AND c.docx_habilitado IS NOT TRUE THEN RAISE EXCEPTION 'TENTATIVA_DOCX_DESABILITADO'; END IF;
    IF (SELECT count(*) FROM sgtca.tentativas_documento WHERE id_projeto=p_projeto
      AND estado IN ('recebendo','quarentena','pronta_previa') AND expira_em>clock_timestamp()
      AND (estado<>'recebendo' OR receber_ate>clock_timestamp()))>=c.capacidade THEN RAISE EXCEPTION 'TENTATIVA_LIMITE'; END IF;
    IF EXISTS(SELECT 1 FROM public.versoes_projeto WHERE id_projeto=p_projeto AND sha256_original=p_sha256)
      OR EXISTS(SELECT 1 FROM sgtca.tentativas_documento WHERE id_projeto=p_projeto AND sha256_original=p_sha256
      AND estado IN ('recebendo','quarentena','pronta_previa') AND expira_em>clock_timestamp()
      AND (estado<>'recebendo' OR receber_ate>clock_timestamp())) THEN RAISE EXCEPTION 'TENTATIVA_ARQUIVO_DUPLICADO'; END IF;
    agora:=clock_timestamp();
    INSERT INTO sgtca.tentativas_documento(id,id_projeto,id_aluno,requisicao_upload,nome_original,tipo_original,tamanho_original,
      sha256_original,chave_original,estado,receber_ate,expira_em,limpeza_nao_antes)
    VALUES(i,p_projeto,a,p_requisicao,p_nome,p_tipo,p_tamanho,p_sha256,p_projeto::text||'/'||i::text||'/original.'||ext,
      'recebendo',agora+c.recebimento,agora+c.disponibilidade,agora+c.recebimento+interval '5 minutes') RETURNING * INTO p;
    PERFORM sgtca._registrar_evento(a,'documento.preparacao_reservada','tentativa_documento',i,jsonb_build_object('id_projeto',p_projeto));
    RETURN p;
END $$;

-- 7. Claim v3 (v2 inalterada): tipo/tamanho/prazo; lease de 300s so para tarefa DOCX (PDF/legado 120s).
CREATE FUNCTION sgtca.reivindicar_inspecao_documento_v3(p_aceita_docx boolean)
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,chave_original text,tipo_original text,tamanho_original bigint,
 sha256_original text,tentativa integer,posse uuid,posse_ate timestamptz,prazo_execucao timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; tarefa sgtca.tarefas_inspecao_documento%ROWTYPE; docx boolean; agora timestamptz; flag boolean;
BEGIN
    -- O worker declara se tem conversor utilizavel; sem isso tarefa DOCX nao e reivindicada (nao gasta tentativa).
    IF p_aceita_docx IS NULL THEN RAISE EXCEPTION 'CLAIM_PARAMETRO_INVALIDO'; END IF;
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT cf.docx_habilitado INTO flag FROM sgtca.configuracao_preparacao_documento cf;
    FOR c IN SELECT t.id,coalesce(preparacao.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento preparacao ON preparacao.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
      WHERE t.estado='em_execucao' AND t.posse_ate<=clock_timestamp() ORDER BY t.id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(c.projeto::text,0));
        PERFORM id FROM public.projetos_tca WHERE id=c.projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.projeto);
        IF c.id_tentativa IS NOT NULL THEN
            SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id_tentativa FOR UPDATE;
            IF p.expira_em<=clock_timestamp() AND p.estado NOT IN ('confirmada','descartada','expirada') THEN
                PERFORM sgtca._terminar_tentativa_045(p.id,'expirada');
            ELSIF p.estado='quarentena' AND EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_documento x WHERE x.id=c.id AND x.tentativas>=3) THEN
                UPDATE sgtca.tentativas_documento SET estado='falha_processamento',versao_controle=versao_controle+1,atualizada_em=clock_timestamp() WHERE id=p.id;
            END IF;
            PERFORM x.id FROM sgtca.tarefas_inspecao_documento x WHERE x.id=c.id FOR UPDATE;
            UPDATE sgtca.execucoes_conversao_documento e SET estado='abandonada',abandonada_em=clock_timestamp(),atualizada_em=clock_timestamp()
              WHERE e.id_tarefa=c.id AND e.estado='reservada';
        END IF;
        UPDATE sgtca.tarefas_inspecao_documento t SET estado=CASE WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
          posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE t.id=c.id AND t.estado='em_execucao';
    END LOOP;
    IF EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_documento t WHERE t.estado='em_execucao') THEN RETURN; END IF;
    FOR c IN SELECT t.id,coalesce(preparacao.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento preparacao ON preparacao.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
      WHERE t.estado='pendente' AND t.tentativas<3 AND t.proxima_tentativa_em<=clock_timestamp()
      ORDER BY t.proxima_tentativa_em,t.criada_em,t.id LOOP
        docx:=false;
        PERFORM pg_advisory_xact_lock(hashtextextended(c.projeto::text,0));
        PERFORM id FROM public.projetos_tca WHERE id=c.projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.projeto);
        IF c.id_tentativa IS NOT NULL THEN
            SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id_tentativa FOR UPDATE;
            IF p.expira_em<=clock_timestamp() THEN PERFORM sgtca._terminar_tentativa_045(p.id,'expirada'); CONTINUE; END IF;
            IF p.estado IS DISTINCT FROM 'quarentena' THEN CONTINUE; END IF;
            docx:=p.tipo_original='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
            IF docx AND (flag IS NOT TRUE OR NOT p_aceita_docx) THEN CONTINUE; END IF;
        ELSE
            PERFORM v.id FROM public.versoes_projeto v WHERE v.id=(SELECT t.id_versao FROM sgtca.tarefas_inspecao_documento t WHERE t.id=c.id)
              AND v.estado='quarentena' AND v.inspecao_estado='pendente' FOR UPDATE;
            IF NOT FOUND THEN CONTINUE; END IF;
        END IF;
        SELECT * INTO tarefa FROM sgtca.tarefas_inspecao_documento WHERE id=c.id FOR UPDATE;
        IF tarefa.estado<>'pendente' THEN CONTINUE; END IF;
        agora:=clock_timestamp();
        UPDATE sgtca.tarefas_inspecao_documento t SET estado='em_execucao',tentativas=tentativas+1,
          posse=gen_random_uuid(),posse_ate=agora+CASE WHEN docx THEN interval '300 seconds' ELSE interval '2 minutes' END,
          atualizada_em=agora WHERE t.id=c.id RETURNING * INTO tarefa;
        RETURN QUERY SELECT tarefa.id,tarefa.id_versao,tarefa.id_tentativa,coalesce(p2.chave_original,v.chave_original),
          coalesce(p2.tipo_original,v.tipo_original),coalesce(p2.tamanho_original,v.tamanho_original),
          coalesce(p2.sha256_original,v.sha256_original),tarefa.tentativas,tarefa.posse,tarefa.posse_ate,
          CASE WHEN docx THEN agora+interval '240 seconds' ELSE tarefa.posse_ate END
          FROM sgtca.tarefas_inspecao_documento t LEFT JOIN sgtca.tentativas_documento p2 ON p2.id=t.id_tentativa
          LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao WHERE t.id=tarefa.id;
        RETURN;
    END LOOP;
END $$;

-- P1: a v2 (runtime atual, lease de 120s) nao reivindica mais tarefa DOCX; mesma assinatura e retorno da 046.
CREATE OR REPLACE FUNCTION sgtca.reivindicar_inspecao_documento_v2()
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,chave_original text,tipo_original text,sha256_original text,tentativa integer,posse uuid,posse_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; tarefa sgtca.tarefas_inspecao_documento%ROWTYPE; projeto uuid;
BEGIN
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    FOR c IN SELECT t.id,coalesce(preparacao.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento preparacao ON preparacao.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
      WHERE t.estado='em_execucao' AND t.posse_ate<=clock_timestamp() ORDER BY t.id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(c.projeto::text,0));
        PERFORM id FROM public.projetos_tca WHERE id=c.projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.projeto);
        IF c.id_tentativa IS NOT NULL THEN
            SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id_tentativa FOR UPDATE;
            IF p.expira_em<=clock_timestamp() AND p.estado NOT IN ('confirmada','descartada','expirada') THEN
                PERFORM sgtca._terminar_tentativa_045(p.id,'expirada');
            ELSIF p.estado='quarentena' AND EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_documento x WHERE x.id=c.id AND x.tentativas>=3) THEN
                UPDATE sgtca.tentativas_documento SET estado='falha_processamento',versao_controle=versao_controle+1,atualizada_em=clock_timestamp() WHERE id=p.id;
            END IF;
            PERFORM x.id FROM sgtca.tarefas_inspecao_documento x WHERE x.id=c.id FOR UPDATE;
            UPDATE sgtca.execucoes_conversao_documento e SET estado='abandonada',abandonada_em=clock_timestamp(),atualizada_em=clock_timestamp()
              WHERE e.id_tarefa=c.id AND e.estado='reservada';
        END IF;
        UPDATE sgtca.tarefas_inspecao_documento t SET estado=CASE WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
          posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE t.id=c.id AND t.estado='em_execucao';
    END LOOP;
    IF EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_documento t WHERE t.estado='em_execucao') THEN RETURN; END IF;
    FOR c IN SELECT t.id,coalesce(preparacao.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento preparacao ON preparacao.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
      WHERE t.estado='pendente' AND t.tentativas<3 AND t.proxima_tentativa_em<=clock_timestamp()
      AND (preparacao.id IS NULL OR preparacao.tipo_original='application/pdf')
      ORDER BY t.proxima_tentativa_em,t.criada_em,t.id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(c.projeto::text,0));
        PERFORM id FROM public.projetos_tca WHERE id=c.projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.projeto);
        IF c.id_tentativa IS NOT NULL THEN
            SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id_tentativa FOR UPDATE;
            IF p.expira_em<=clock_timestamp() THEN PERFORM sgtca._terminar_tentativa_045(p.id,'expirada'); CONTINUE; END IF;
            IF p.estado IS DISTINCT FROM 'quarentena' THEN CONTINUE; END IF;
        ELSE
            PERFORM v.id FROM public.versoes_projeto v WHERE v.id=(SELECT t.id_versao FROM sgtca.tarefas_inspecao_documento t WHERE t.id=c.id)
              AND v.estado='quarentena' AND v.inspecao_estado='pendente' FOR UPDATE;
            IF NOT FOUND THEN CONTINUE; END IF;
        END IF;
        SELECT * INTO tarefa FROM sgtca.tarefas_inspecao_documento WHERE id=c.id FOR UPDATE;
        IF tarefa.estado<>'pendente' THEN CONTINUE; END IF;
        UPDATE sgtca.tarefas_inspecao_documento t SET estado='em_execucao',tentativas=tentativas+1,
          posse=gen_random_uuid(),posse_ate=clock_timestamp()+interval '2 minutes',atualizada_em=clock_timestamp() WHERE t.id=c.id RETURNING * INTO tarefa;
        RETURN QUERY SELECT tarefa.id,tarefa.id_versao,tarefa.id_tentativa,coalesce(p2.chave_original,v.chave_original),
          coalesce(p2.tipo_original,v.tipo_original),coalesce(p2.sha256_original,v.sha256_original),tarefa.tentativas,tarefa.posse,tarefa.posse_ate
          FROM sgtca.tarefas_inspecao_documento t LEFT JOIN sgtca.tentativas_documento p2 ON p2.id=t.id_tentativa
          LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao WHERE t.id=tarefa.id;
        RETURN;
    END LOOP;
END $$;

-- 8. A RPC PDF nunca aprova DOCX (nem rejeita: DOCX so conclui por concluir_conversao_documento).
CREATE OR REPLACE FUNCTION sgtca.concluir_inspecao_documento(p_id_tarefa uuid,p_posse uuid,p_resultado text,p_sha256_observado text,
 p_ferramenta text,p_versao_ferramenta text,p_evidencia jsonb DEFAULT '{}'::jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; t sgtca.tarefas_inspecao_documento%ROWTYPE; agora timestamptz;
BEGIN
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT x.id_tentativa,coalesce(p2.id_projeto,v.id_projeto) projeto INTO c FROM sgtca.tarefas_inspecao_documento x
      LEFT JOIN sgtca.tentativas_documento p2 ON p2.id=x.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=x.id_versao WHERE x.id=p_id_tarefa;
    IF NOT FOUND THEN RAISE EXCEPTION 'POSSE_INSPECAO_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c.projeto::text,0));
    PERFORM id FROM public.projetos_tca WHERE id=c.projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(c.projeto);
    IF c.id_tentativa IS NULL THEN RETURN sgtca._concluir_inspecao_legada_045(p_id_tarefa,p_posse,p_resultado,p_sha256_observado,p_ferramenta,p_versao_ferramenta,p_evidencia); END IF;
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id_tentativa FOR UPDATE;
    SELECT * INTO t FROM sgtca.tarefas_inspecao_documento WHERE id=p_id_tarefa FOR UPDATE;
    agora:=clock_timestamp();
    IF p.tipo_original IS DISTINCT FROM 'application/pdf' THEN RAISE EXCEPTION 'POSSE_INSPECAO_INVALIDA'; END IF;
    IF p.estado IS DISTINCT FROM 'quarentena' OR p.expira_em<=agora OR t.estado IS DISTINCT FROM 'em_execucao'
      OR p_posse IS NULL OR t.posse IS DISTINCT FROM p_posse OR t.posse_ate<=agora THEN RAISE EXCEPTION 'POSSE_INSPECAO_INVALIDA'; END IF;
    IF p_resultado IS NULL OR p_resultado NOT IN ('limpo','rejeitado','falha_transitoria')
      OR (p_sha256_observado IS NOT NULL AND p_sha256_observado !~ '^[0-9a-f]{64}$')
      OR p_ferramenta IS NULL OR p_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$'
      OR p_versao_ferramenta IS NULL OR p_versao_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$'
      OR p_evidencia IS NULL OR jsonb_typeof(p_evidencia)<>'object' OR octet_length(p_evidencia::text)>1024
      OR p_evidencia-'estrutura_pdf'-'antimalware'-'motivo'<>'{}'::jsonb THEN RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO'; END IF;
    IF p_resultado='limpo' AND (p_sha256_observado IS DISTINCT FROM p.sha256_original
      OR p_evidencia->'estrutura_pdf' IS DISTINCT FROM 'true'::jsonb OR p_evidencia->>'antimalware' IS DISTINCT FROM 'limpo')
      THEN RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO'; END IF;
    IF p_resultado='rejeitado' AND coalesce(p_evidencia->>'motivo','') NOT IN ('estrutura_invalida','malware','hash_divergente','tipo_invalido')
      THEN RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO'; END IF;
    IF p_resultado='falha_transitoria' AND coalesce(p_evidencia->>'motivo','') NOT IN ('scanner_indisponivel','timeout','erro_leitura','erro_interno')
      THEN RAISE EXCEPTION 'RESULTADO_INSPECAO_INVALIDO'; END IF;
    INSERT INTO sgtca.resultados_inspecao_documento(id_tarefa,id_tentativa,tentativa,posse,resultado,sha256_observado,ferramenta,versao_ferramenta,evidencia)
      VALUES(t.id,p.id,t.tentativas,p_posse,p_resultado,p_sha256_observado,p_ferramenta,p_versao_ferramenta,p_evidencia);
    UPDATE sgtca.tarefas_inspecao_documento SET estado=CASE WHEN p_resultado<>'falha_transitoria' THEN 'concluida' WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
      posse=NULL,posse_ate=NULL,atualizada_em=agora,proxima_tentativa_em=agora+CASE tentativas WHEN 1 THEN interval '1 minute' ELSE interval '5 minutes' END WHERE id=t.id;
    IF p_resultado<>'falha_transitoria' OR t.tentativas>=3 THEN
        UPDATE sgtca.tentativas_documento SET estado=CASE WHEN p_resultado='limpo' THEN 'pronta_previa' WHEN p_resultado='rejeitado' THEN 'rejeitada' ELSE 'falha_processamento' END,
          versao_controle=versao_controle+1,atualizada_em=agora WHERE id=p.id;
    END IF;
    RETURN p_resultado;
END $$;

-- 9. RPCs do worker de conversao.
CREATE FUNCTION sgtca.reservar_conversao_documento(p_tarefa uuid,p_posse uuid)
RETURNS TABLE(id_execucao uuid,id_tentativa uuid,id_projeto uuid,chave_original text,sha256_original text,tamanho_original bigint,
 chave_pdf text,escrever_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projeto uuid; p sgtca.tentativas_documento%ROWTYPE; t sgtca.tarefas_inspecao_documento%ROWTYPE;
    e sgtca.execucoes_conversao_documento%ROWTYPE; agora timestamptz; i uuid:=gen_random_uuid();
BEGIN
    IF p_tarefa IS NULL OR p_posse IS NULL THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT tt.id_projeto INTO projeto FROM sgtca.tarefas_inspecao_documento x JOIN sgtca.tentativas_documento tt ON tt.id=x.id_tentativa WHERE x.id=p_tarefa;
    IF NOT FOUND THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(projeto::text,0));
    PERFORM pr.id FROM public.projetos_tca pr WHERE pr.id=projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento x WHERE x.id=(SELECT y.id_tentativa FROM sgtca.tarefas_inspecao_documento y WHERE y.id=p_tarefa) FOR UPDATE;
    SELECT * INTO t FROM sgtca.tarefas_inspecao_documento x WHERE x.id=p_tarefa FOR UPDATE;
    agora:=clock_timestamp();
    IF p.tipo_original IS DISTINCT FROM 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      OR p.estado IS DISTINCT FROM 'quarentena' OR p.expira_em<=agora OR t.estado IS DISTINCT FROM 'em_execucao'
      OR t.posse IS DISTINCT FROM p_posse OR t.posse_ate<=agora
      -- Posse curta (120s, vinda da v2/legado) nunca serve a DOCX: o claim v3 grava posse_ate=atualizada_em+300s.
      OR t.posse_ate<t.atualizada_em+interval '300 seconds' THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    IF (SELECT cf.docx_habilitado FROM sgtca.configuracao_preparacao_documento cf) IS NOT TRUE THEN RAISE EXCEPTION 'CONVERSAO_DESABILITADA'; END IF;
    SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id_tarefa=t.id AND x.posse_inspecao=p_posse FOR UPDATE;
    IF FOUND THEN
        IF e.estado IS DISTINCT FROM 'reservada' OR e.escrever_ate<=agora THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
        RETURN QUERY SELECT e.id,e.id_tentativa,e.id_projeto,p.chave_original,p.sha256_original,p.tamanho_original,e.chave_pdf,e.escrever_ate;
        RETURN;
    END IF;
    UPDATE sgtca.execucoes_conversao_documento x SET estado='abandonada',abandonada_em=agora,atualizada_em=agora,
      limpeza_nao_antes=greatest(x.limpeza_nao_antes,x.escrever_ate+interval '5 minutes',agora+interval '5 minutes')
      WHERE x.id_tarefa=t.id AND x.estado='reservada';
    INSERT INTO sgtca.execucoes_conversao_documento(id,id_tentativa,id_projeto,id_tarefa,posse_inspecao,numero_tentativa,sha256_entrada,
      chave_pdf,estado,escrever_ate,limpeza_nao_antes)
    VALUES(i,p.id,p.id_projeto,t.id,p_posse,t.tentativas,p.sha256_original,
      p.id_projeto::text||'/'||p.id::text||'/conversoes/'||i::text||'/documento.pdf','reservada',t.posse_ate,t.posse_ate+interval '5 minutes')
      RETURNING * INTO e;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
      VALUES('sistema','sgtca_document_worker','documento.conversao_reservada','tentativa_documento',p.id,jsonb_build_object('numero_tentativa',t.tentativas));
    RETURN QUERY SELECT e.id,e.id_tentativa,e.id_projeto,p.chave_original,p.sha256_original,p.tamanho_original,e.chave_pdf,e.escrever_ate;
END $$;

CREATE FUNCTION sgtca.concluir_conversao_documento(
 p_tarefa uuid,p_posse uuid,p_execucao uuid,p_resultado text,
 p_sha256_original_observado text,p_sha256_pdf text,p_tamanho_pdf bigint,
 p_paginas_pdf integer,p_evidencia jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; t sgtca.tarefas_inspecao_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE;
    l sgtca.conclusoes_conversao_documento%ROWTYPE; agora timestamptz; hash text; motivo text; ev jsonb:=p_evidencia; k text; est text;
BEGIN
    -- Forma dos argumentos (sem estado).
    IF p_tarefa IS NULL OR p_posse IS NULL OR p_execucao IS NULL OR p_resultado IS NULL
      OR p_resultado NOT IN ('limpo','rejeitado','falha_transitoria')
      OR ev IS NULL OR jsonb_typeof(ev)<>'object' OR octet_length(ev::text)>2048
      OR (p_sha256_original_observado IS NOT NULL AND p_sha256_original_observado !~ '^[0-9a-f]{64}$')
    THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;
    IF p_resultado='limpo' THEN
        IF p_sha256_original_observado IS NULL OR p_sha256_pdf IS NULL OR p_sha256_pdf !~ '^[0-9a-f]{64}$'
          OR p_tamanho_pdf IS NULL OR p_tamanho_pdf NOT BETWEEN 1 AND 15728640
          OR p_paginas_pdf IS NULL OR p_paginas_pdf NOT BETWEEN 1 AND 300
          OR (SELECT count(*) FROM jsonb_object_keys(ev))<>10
          OR NOT ev ?& ARRAY['original_antimalware','ooxml_valido','pdf_estrutura','pdf_antimalware','imagem_sha256','libreoffice','qpdf','clamav','base_versao','base_em']
          OR ev->'original_antimalware' IS DISTINCT FROM '"limpo"'::jsonb OR ev->'ooxml_valido' IS DISTINCT FROM 'true'::jsonb
          OR ev->'pdf_estrutura' IS DISTINCT FROM 'true'::jsonb OR ev->'pdf_antimalware' IS DISTINCT FROM '"limpo"'::jsonb
          OR jsonb_typeof(ev->'imagem_sha256')<>'string' OR (ev->>'imagem_sha256') !~ '^[0-9a-f]{64}$'
          OR jsonb_typeof(ev->'base_versao')<>'number' OR (ev->>'base_versao') !~ '^[1-9][0-9]{0,8}$'
          OR jsonb_typeof(ev->'base_em')<>'string'
          OR (ev->>'base_em') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$'
        THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;
        FOREACH k IN ARRAY ARRAY['libreoffice','qpdf','clamav'] LOOP
            IF jsonb_typeof(ev->k)<>'string' OR char_length(ev->>k) NOT BETWEEN 1 AND 80 OR (ev->>k) ~ '[[:cntrl:]]'
            THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;
        END LOOP;
        BEGIN PERFORM (ev->>'base_em')::timestamptz;
        EXCEPTION WHEN others THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END;
    ELSE
        IF p_sha256_pdf IS NOT NULL OR p_tamanho_pdf IS NOT NULL OR p_paginas_pdf IS NOT NULL
          OR (SELECT count(*) FROM jsonb_object_keys(ev))<>1 OR NOT ev ? 'motivo' OR jsonb_typeof(ev->'motivo')<>'string'
        THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;
        motivo:=ev->>'motivo';
        IF (p_resultado='rejeitado' AND motivo NOT IN ('estrutura_invalida','malware','hash_divergente','conteudo_ativo','limite_documento'))
          OR (p_resultado='falha_transitoria' AND motivo NOT IN ('scanner_indisponivel','timeout','erro_leitura','conversor_indisponivel','saida_invalida','erro_armazenamento','erro_interno'))
        THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;
    END IF;
    hash:=encode(sha256(convert_to(jsonb_build_array(p_tarefa,p_posse,p_execucao,p_resultado,p_sha256_original_observado,
      p_sha256_pdf,p_tamanho_pdf,p_paginas_pdf,p_evidencia)::text,'UTF8')),'hex');

    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT x.id_tentativa,x.id_projeto INTO c FROM sgtca.execucoes_conversao_documento x
      WHERE x.id=p_execucao AND x.id_tarefa=p_tarefa AND x.posse_inspecao=p_posse;
    IF NOT FOUND THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c.id_projeto::text,0));
    PERFORM pr.id FROM public.projetos_tca pr WHERE pr.id=c.id_projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(c.id_projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento x WHERE x.id=c.id_tentativa FOR UPDATE;
    SELECT * INTO t FROM sgtca.tarefas_inspecao_documento x WHERE x.id=p_tarefa FOR UPDATE;
    SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=p_execucao FOR UPDATE;
    SELECT * INTO l FROM sgtca.conclusoes_conversao_documento x WHERE x.id_execucao=p_execucao;
    IF FOUND THEN
        IF l.id_tarefa IS DISTINCT FROM p_tarefa OR l.posse IS DISTINCT FROM p_posse OR l.payload_hash IS DISTINCT FROM hash
        THEN RAISE EXCEPTION 'CONVERSAO_REQUISICAO_CONFLITANTE'; END IF;
        RETURN jsonb_build_object('id_execucao',l.id_execucao,'id_tentativa',l.id_tentativa,'resultado',l.resultado,
          'replay',true,'estado_tentativa',p.estado);
    END IF;
    IF (SELECT cf.docx_habilitado FROM sgtca.configuracao_preparacao_documento cf) IS NOT TRUE THEN RAISE EXCEPTION 'CONVERSAO_DESABILITADA'; END IF;
    agora:=clock_timestamp();
    IF p.tipo_original IS DISTINCT FROM 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      OR p.estado IS DISTINCT FROM 'quarentena' OR p.expira_em<=agora OR t.id_tentativa IS DISTINCT FROM p.id
      OR t.estado IS DISTINCT FROM 'em_execucao' OR t.posse IS DISTINCT FROM p_posse OR t.posse_ate<=agora
      OR e.estado IS DISTINCT FROM 'reservada' OR e.escrever_ate<=agora OR e.id_tentativa IS DISTINCT FROM p.id
      THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    IF p_resultado='limpo' AND p_sha256_original_observado IS DISTINCT FROM p.sha256_original
      THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;
    IF motivo='hash_divergente' AND (p_sha256_original_observado IS NULL OR p_sha256_original_observado=p.sha256_original)
      THEN RAISE EXCEPTION 'CONVERSAO_RESULTADO_INVALIDO'; END IF;

    IF p_resultado='limpo' THEN
        INSERT INTO sgtca.resultados_conversao_documento(id_execucao,id_tentativa,sha256_original,sha256_pdf,tamanho_pdf,paginas_pdf,
          imagem_sha256,libreoffice,qpdf,clamav,base_versao,base_em,evidencia)
        VALUES(e.id,p.id,p.sha256_original,p_sha256_pdf,p_tamanho_pdf,p_paginas_pdf,ev->>'imagem_sha256',ev->>'libreoffice',
          ev->>'qpdf',ev->>'clamav',(ev->>'base_versao')::integer,(ev->>'base_em')::timestamptz,ev);
        UPDATE sgtca.execucoes_conversao_documento SET estado='aprovada',aprovada_em=agora,atualizada_em=agora WHERE id=e.id;
        UPDATE sgtca.tentativas_documento SET id_conversao_aprovada=e.id,estado='pronta_previa',versao_controle=versao_controle+1,
          atualizada_em=agora WHERE id=p.id;
        UPDATE sgtca.tarefas_inspecao_documento SET estado='concluida',posse=NULL,posse_ate=NULL,atualizada_em=agora WHERE id=t.id;
    ELSE
        UPDATE sgtca.execucoes_conversao_documento SET estado='abandonada',abandonada_em=agora,atualizada_em=agora,
          limpeza_nao_antes=greatest(limpeza_nao_antes,escrever_ate+interval '5 minutes',agora+interval '5 minutes') WHERE id=e.id;
        IF p_resultado='rejeitado' THEN
            UPDATE sgtca.tarefas_inspecao_documento SET estado='concluida',posse=NULL,posse_ate=NULL,atualizada_em=agora WHERE id=t.id;
            UPDATE sgtca.tentativas_documento SET estado='rejeitada',versao_controle=versao_controle+1,atualizada_em=agora WHERE id=p.id;
        ELSE
            UPDATE sgtca.tarefas_inspecao_documento SET estado=CASE WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
              posse=NULL,posse_ate=NULL,atualizada_em=agora,
              proxima_tentativa_em=agora+CASE tentativas WHEN 1 THEN interval '1 minute' ELSE interval '5 minutes' END WHERE id=t.id;
            IF t.tentativas>=3 THEN
                UPDATE sgtca.tentativas_documento SET estado='falha_processamento',versao_controle=versao_controle+1,atualizada_em=agora WHERE id=p.id;
            END IF;
        END IF;
    END IF;
    INSERT INTO sgtca.conclusoes_conversao_documento(id_execucao,id_tarefa,id_tentativa,posse,payload_hash,resultado,motivo)
      VALUES(e.id,t.id,p.id,p_posse,hash,p_resultado,motivo);
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
      VALUES('sistema','sgtca_document_worker','documento.conversao_concluida','tentativa_documento',p.id,
        jsonb_strip_nulls(jsonb_build_object('resultado',p_resultado,'motivo',motivo,'numero_tentativa',t.tentativas)));
    SELECT x.estado INTO est FROM sgtca.tentativas_documento x WHERE x.id=p.id;
    RETURN jsonb_build_object('id_execucao',e.id,'id_tentativa',p.id,'resultado',p_resultado,'replay',false,'estado_tentativa',est);
END $$;

CREATE FUNCTION sgtca.consultar_resultado_conversao(p_tarefa uuid,p_posse uuid,p_execucao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; t sgtca.tarefas_inspecao_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE;
    l sgtca.conclusoes_conversao_documento%ROWTYPE; agora timestamptz; sit text; res text;
BEGIN
    IF p_tarefa IS NULL OR p_posse IS NULL OR p_execucao IS NULL THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT x.id_tentativa,x.id_projeto INTO c FROM sgtca.execucoes_conversao_documento x
      WHERE x.id=p_execucao AND x.id_tarefa=p_tarefa AND x.posse_inspecao=p_posse;
    IF NOT FOUND THEN RAISE EXCEPTION 'POSSE_CONVERSAO_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c.id_projeto::text,0));
    PERFORM pr.id FROM public.projetos_tca pr WHERE pr.id=c.id_projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(c.id_projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento x WHERE x.id=c.id_tentativa FOR SHARE;
    SELECT * INTO t FROM sgtca.tarefas_inspecao_documento x WHERE x.id=p_tarefa FOR SHARE;
    SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=p_execucao FOR SHARE;
    SELECT * INTO l FROM sgtca.conclusoes_conversao_documento x WHERE x.id_execucao=p_execucao;
    agora:=clock_timestamp();
    IF FOUND THEN sit:='concluida'; res:=l.resultado;
    ELSIF e.estado='reservada' AND t.estado='em_execucao' AND t.posse=p_posse AND t.posse_ate>agora AND e.escrever_ate>agora
      AND p.estado='quarentena' AND p.expira_em>agora THEN sit:='pendente';
    ELSE sit:='invalidada'; END IF;
    RETURN jsonb_build_object('id_execucao',e.id,'id_tentativa',p.id,'situacao',sit,'resultado',res,'estado_tentativa',p.estado);
END $$;

-- 10. Limpeza do derivado (somente sgtca_upload_maintenance).
CREATE FUNCTION sgtca.reivindicar_limpeza_conversao()
RETURNS TABLE(id_execucao uuid,chave_pdf text,posse uuid,posse_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; t sgtca.tarefas_inspecao_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE; agora timestamptz;
BEGIN
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    FOR c IN SELECT x.id,x.id_projeto,x.id_tentativa FROM sgtca.execucoes_conversao_documento x
      JOIN sgtca.tentativas_documento tt ON tt.id=x.id_tentativa
      WHERE x.limpeza_concluida_em IS NULL AND x.limpeza_nao_antes<=clock_timestamp()
      AND (x.limpeza_proxima_em IS NULL OR x.limpeza_proxima_em<=clock_timestamp())
      AND (x.limpeza_posse_ate IS NULL OR x.limpeza_posse_ate<=clock_timestamp())
      AND (x.estado IN ('abandonada','reservada')
        OR (x.estado='aprovada' AND tt.estado IN ('descartada','expirada'))
        OR (x.estado='aprovada' AND tt.estado<>'confirmada' AND tt.expira_em<=clock_timestamp()))
      -- Justo: execucoes nunca limpas primeiro; as demais pela ultima atestacao mais antiga.
      ORDER BY x.limpeza_ultima_em NULLS FIRST,x.criada_em,x.id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(c.id_projeto::text,0));
        PERFORM pr.id FROM public.projetos_tca pr WHERE pr.id=c.id_projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.id_projeto);
        SELECT * INTO p FROM sgtca.tentativas_documento x WHERE x.id=c.id_tentativa FOR UPDATE;
        SELECT * INTO t FROM sgtca.tarefas_inspecao_documento x WHERE x.id=(SELECT y.id_tarefa FROM sgtca.execucoes_conversao_documento y WHERE y.id=c.id) FOR UPDATE;
        SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=c.id FOR UPDATE;
        agora:=clock_timestamp();
        IF e.estado='aprovada' AND p.estado='confirmada' THEN CONTINUE; END IF;
        IF EXISTS(SELECT 1 FROM public.versoes_projeto v WHERE v.id_conversao_aprovada=e.id OR v.chave_pdf=e.chave_pdf) THEN
            IF p.estado='confirmada' THEN CONTINUE; END IF;
            -- Linha incoerente nao trava a limpeza das demais: audita e segue.
            INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
              VALUES('sistema','sgtca_upload_maintenance','documento.conversao_limpeza_ignorada','tentativa_documento',e.id_tentativa,
                jsonb_build_object('motivo','referencia_oficial_incoerente'));
            CONTINUE;
        END IF;
        IF e.estado='reservada' THEN
            IF t.estado='em_execucao' AND t.posse IS NOT DISTINCT FROM e.posse_inspecao AND t.posse_ate>agora AND e.escrever_ate>agora THEN CONTINUE; END IF;
            UPDATE sgtca.execucoes_conversao_documento x SET estado='abandonada',abandonada_em=agora,atualizada_em=agora WHERE x.id=e.id;
            SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=c.id;
        END IF;
        IF e.estado='aprovada' AND p.estado NOT IN ('descartada','expirada') THEN
            IF p.expira_em>agora THEN CONTINUE; END IF;
            PERFORM sgtca._terminar_tentativa_045(p.id,'expirada');
            CONTINUE;
        END IF;
        SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=c.id;
        IF e.limpeza_nao_antes>agora OR e.limpeza_proxima_em>agora OR e.limpeza_posse_ate>agora THEN CONTINUE; END IF;
        UPDATE sgtca.execucoes_conversao_documento x SET limpeza_posse=gen_random_uuid(),limpeza_posse_ate=clock_timestamp()+interval '2 minutes',
          limpeza_tentativas=x.limpeza_tentativas+1,atualizada_em=agora WHERE x.id=e.id
          RETURNING x.id,x.chave_pdf,x.limpeza_posse,x.limpeza_posse_ate INTO id_execucao,chave_pdf,posse,posse_ate;
        INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
          VALUES('sistema','sgtca_upload_maintenance','documento.conversao_limpeza_reivindicada','tentativa_documento',e.id_tentativa,
            jsonb_build_object('tentativa',e.limpeza_tentativas+1));
        RETURN NEXT; RETURN;
    END LOOP;
END $$;

CREATE FUNCTION sgtca.concluir_limpeza_conversao(p_execucao uuid,p_posse uuid,p_removido boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projeto uuid; p sgtca.tentativas_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE; agora timestamptz;
BEGIN
    IF p_execucao IS NULL OR p_posse IS NULL OR p_removido IS NOT TRUE THEN RAISE EXCEPTION 'LIMPEZA_EVIDENCIA_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT x.id_projeto INTO projeto FROM sgtca.execucoes_conversao_documento x WHERE x.id=p_execucao;
    IF NOT FOUND THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(projeto::text,0));
    PERFORM pr.id FROM public.projetos_tca pr WHERE pr.id=projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento x WHERE x.id=(SELECT y.id_tentativa FROM sgtca.execucoes_conversao_documento y WHERE y.id=p_execucao) FOR UPDATE;
    PERFORM x.id FROM sgtca.tarefas_inspecao_documento x WHERE x.id=(SELECT y.id_tarefa FROM sgtca.execucoes_conversao_documento y WHERE y.id=p_execucao) FOR UPDATE;
    SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=p_execucao FOR UPDATE;
    agora:=clock_timestamp();
    IF e.estado='reservada' OR (e.estado='aprovada' AND p.estado NOT IN ('descartada','expirada'))
      OR e.limpeza_posse IS DISTINCT FROM p_posse OR e.limpeza_posse_ate<=agora OR e.limpeza_nao_antes>agora
      THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
    IF EXISTS(SELECT 1 FROM public.versoes_projeto v WHERE v.id_conversao_aprovada=e.id OR v.chave_pdf=e.chave_pdf) THEN RAISE EXCEPTION 'CONVERSAO_BLOQUEADA'; END IF;
    IF e.limpeza_concluida_em IS NOT NULL THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
    UPDATE sgtca.execucoes_conversao_documento SET limpeza_posse=NULL,limpeza_posse_ate=NULL,limpeza_ultima_em=agora,atualizada_em=agora,
      limpeza_confirmacoes=limpeza_confirmacoes+1,
      limpeza_concluida_em=CASE WHEN limpeza_confirmacoes+1>=3 THEN agora END,
      limpeza_proxima_em=CASE WHEN limpeza_confirmacoes+1>=3 THEN NULL ELSE agora+interval '1 hour' END WHERE id=e.id;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
      VALUES('sistema','sgtca_upload_maintenance','documento.conversao_limpeza_atestada','tentativa_documento',e.id_tentativa,
        jsonb_build_object('verificar_novamente',e.limpeza_confirmacoes+1<3,'confirmacoes',e.limpeza_confirmacoes+1));
END $$;

-- 11. Confirmacao: promove DOCX preservando o original e acrescentando a conversao aprovada.
CREATE OR REPLACE FUNCTION sgtca._acao_tentativa_045(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer,p_acao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE; op sgtca.operacoes_tentativa_documento%ROWTYPE;
    payload text; resultado jsonb; numero integer; e sgtca.execucoes_conversao_documento%ROWTYPE; r sgtca.resultados_conversao_documento%ROWTYPE;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto);
    IF p_requisicao IS NULL OR p_esperada IS NULL OR p_esperada<1 OR p_acao IS NULL OR p_acao NOT IN ('confirmar','descartar') THEN RAISE EXCEPTION 'TENTATIVA_INVALIDA'; END IF;
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=p_tentativa AND id_projeto=p_projeto AND id_aluno=a FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENTATIVA_NAO_ENCONTRADA'; END IF;
    payload:=encode(sha256(convert_to(jsonb_build_array(p_projeto,p_tentativa,p_esperada,p_acao)::text,'UTF8')),'hex');
    SELECT * INTO op FROM sgtca.operacoes_tentativa_documento WHERE id_ator=a AND requisicao=p_requisicao;
    IF FOUND THEN
        IF op.payload_hash IS DISTINCT FROM payload THEN RAISE EXCEPTION 'TENTATIVA_REQUISICAO_CONFLITANTE'; END IF;
        IF p.estado<>'confirmada' AND p.expira_em<=clock_timestamp() THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
        PERFORM sgtca._projeto_tentativa_045(p_projeto);
        RETURN jsonb_set(op.resultado,'{replay}','true');
    END IF;
    IF p.expira_em<=clock_timestamp() OR p.estado='expirada' THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
    IF p.versao_controle<>p_esperada THEN RAISE EXCEPTION 'TENTATIVA_CONFLITO'; END IF;
    IF p_acao='confirmar' THEN
        PERFORM sgtca._projeto_tentativa_045(p_projeto,true);
        IF p.estado IS DISTINCT FROM 'pronta_previa' OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE
          OR p.limpeza_posse IS NOT NULL THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
        IF p.tipo_original='application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN
            IF (SELECT cf.docx_habilitado FROM sgtca.configuracao_preparacao_documento cf) IS NOT TRUE THEN RAISE EXCEPTION 'TENTATIVA_DOCX_DESABILITADO'; END IF;
            SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=p.id_conversao_aprovada FOR SHARE;
            SELECT * INTO r FROM sgtca.resultados_conversao_documento x WHERE x.id_execucao=p.id_conversao_aprovada;
            IF e.id IS NULL OR r.id IS NULL OR e.estado IS DISTINCT FROM 'aprovada' OR e.limpeza_posse IS NOT NULL
              THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
        END IF;
        SELECT coalesce(max(numero_versao),0)+1 INTO numero FROM public.versoes_projeto WHERE id_projeto=p_projeto;
        IF numero>10 OR (SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=p_projeto)>=10 THEN RAISE EXCEPTION 'TENTATIVA_LIMITE'; END IF;
        IF EXISTS(SELECT 1 FROM public.versoes_projeto WHERE id_projeto=p_projeto AND sha256_original=p.sha256_original) THEN RAISE EXCEPTION 'TENTATIVA_ARQUIVO_DUPLICADO'; END IF;
        INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,
          sha256_original,chave_original,estado,enviado_por,id_tentativa_origem,chave_pdf,sha256_pdf,tamanho_pdf,paginas_pdf,id_conversao_aprovada)
        VALUES(p.id,p.id_projeto,numero,p.nome_original,p.tipo_original,p.tamanho_original,p.sha256_original,p.chave_original,'pronto',a,p.id,
          e.chave_pdf,r.sha256_pdf,r.tamanho_pdf,r.paginas_pdf,e.id);
        UPDATE sgtca.tentativas_documento SET estado='confirmada',id_versao_confirmada=id,confirmada_em=clock_timestamp(),
          versao_controle=versao_controle+1,atualizada_em=clock_timestamp() WHERE id=p.id RETURNING * INTO p;
    ELSE
        IF p.estado IN ('confirmada','descartada') THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
        PERFORM sgtca._terminar_tentativa_045(p.id,'descartada');
        SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=p.id;
    END IF;
    PERFORM sgtca._projeto_tentativa_045(p_projeto,p_acao='confirmar');
    resultado:=jsonb_build_object('tentativa',sgtca._dto_tentativa_045(p),'replay',false);
    INSERT INTO sgtca.operacoes_tentativa_documento(id_ator,requisicao,payload_hash,resultado) VALUES(a,p_requisicao,payload,resultado);
    PERFORM sgtca._registrar_evento(a,'documento.preparacao_'||p_acao,'tentativa_documento',p.id,jsonb_build_object('id_projeto',p_projeto));
    RETURN resultado;
END $$;

-- Promocao: gatilho confere tentativa, original, execucao e evidencia (sem flag de sessao).
CREATE OR REPLACE FUNCTION sgtca.enfileirar_inspecao_documento() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p sgtca.tentativas_documento%ROWTYPE; a uuid; e sgtca.execucoes_conversao_documento%ROWTYPE; r sgtca.resultados_conversao_documento%ROWTYPE;
BEGIN
    IF NEW.id_tentativa_origem IS NULL THEN
        IF num_nonnulls(NEW.chave_pdf,NEW.sha256_pdf,NEW.tamanho_pdf,NEW.paginas_pdf,NEW.id_conversao_aprovada)>0 THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
        NEW.estado:='quarentena'; NEW.inspecao_estado:='pendente'; RETURN NEW;
    END IF;
    a:=sgtca.exigir_ator();
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=NEW.id_tentativa_origem;
    IF NOT FOUND OR p.estado IS DISTINCT FROM 'pronta_previa' OR p.expira_em<=clock_timestamp()
      OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE
      OR (NEW.id,NEW.id_projeto,NEW.enviado_por,NEW.nome_original,NEW.tipo_original,NEW.tamanho_original,NEW.sha256_original,NEW.chave_original)
        IS DISTINCT FROM (p.id,p.id_projeto,p.id_aluno,p.nome_original,p.tipo_original,p.tamanho_original,p.sha256_original,p.chave_original)
      OR a IS DISTINCT FROM p.id_aluno OR sgtca._possui_permissao_projeto_contextual(a,'projeto.proprio.acessar',p.id_projeto) IS NOT TRUE
      OR NOT EXISTS(SELECT 1 FROM public.projetos_tca WHERE id=p.id_projeto AND status::text IN ('inscrito','em_producao','ajustes_requeridos'))
      THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    IF p.tipo_original='application/pdf' THEN
        IF num_nonnulls(NEW.chave_pdf,NEW.sha256_pdf,NEW.tamanho_pdf,NEW.paginas_pdf,NEW.id_conversao_aprovada)>0 THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    ELSE
        SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=p.id_conversao_aprovada;
        SELECT * INTO r FROM sgtca.resultados_conversao_documento x WHERE x.id_execucao=p.id_conversao_aprovada;
        IF e.id IS NULL OR r.id IS NULL OR e.estado IS DISTINCT FROM 'aprovada'
          OR (NEW.id_conversao_aprovada,NEW.chave_pdf,NEW.sha256_pdf,NEW.tamanho_pdf,NEW.paginas_pdf)
             IS DISTINCT FROM (e.id,e.chave_pdf,r.sha256_pdf,r.tamanho_pdf,r.paginas_pdf)
          THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    END IF;
    NEW.estado:='pronto'; NEW.inspecao_estado:='aprovado'; RETURN NEW;
END $$;

-- Recebimento de DOCX congelado com a flag desligada (descarte continua permitido).
CREATE OR REPLACE FUNCTION sgtca.concluir_recebimento_tentativa(p_projeto uuid,p_tentativa uuid,p_requisicao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto,true);
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=p_tentativa AND id_projeto=p_projeto AND id_aluno=a FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENTATIVA_NAO_ENCONTRADA'; END IF;
    IF p_requisicao IS NULL OR p.requisicao_upload IS DISTINCT FROM p_requisicao THEN RAISE EXCEPTION 'TENTATIVA_REQUISICAO_CONFLITANTE'; END IF;
    IF p.estado IN ('descartada','expirada') OR (p.estado<>'confirmada' AND p.expira_em<=clock_timestamp()) THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
    IF p.estado='recebendo' THEN
        IF p.receber_ate<=clock_timestamp() THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
        IF p.tipo_original<>'application/pdf'
          AND (SELECT cf.docx_habilitado FROM sgtca.configuracao_preparacao_documento cf) IS NOT TRUE THEN RAISE EXCEPTION 'TENTATIVA_DOCX_DESABILITADO'; END IF;
        UPDATE sgtca.tentativas_documento SET estado='quarentena',versao_controle=versao_controle+1,atualizada_em=clock_timestamp()
          WHERE id=p.id RETURNING * INTO p;
        INSERT INTO sgtca.tarefas_inspecao_documento(id_tentativa) VALUES(p.id);
        PERFORM sgtca._registrar_evento(a,'documento.preparacao_recebida','tentativa_documento',p.id,jsonb_build_object('id_projeto',p_projeto));
    END IF;
    PERFORM sgtca._projeto_tentativa_045(p_projeto,true);
    RETURN sgtca._dto_tentativa_045(p);
END $$;

-- v1 de entrega: escopo PDF apenas (DOCX so pelas v2, que usam as portas 051).
CREATE OR REPLACE FUNCTION sgtca.autorizar_entrega_documento(
    p_id_projeto UUID, p_id_versao UUID, p_uso TEXT
) RETURNS TABLE (
    id_versao UUID, id_projeto UUID, nome_original TEXT, tipo_original TEXT,
    tamanho_original BIGINT, chave_original TEXT
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    v_ator UUID;
    v_funcao TEXT;
    v_projeto RECORD;
    v_versao RECORD;
    v_extensao TEXT;
BEGIN
    v_ator := sgtca.exigir_ator();
    IF p_id_projeto IS NULL OR p_id_versao IS NULL
       OR p_uso IS NULL OR p_uso NOT IN ('download','previa') THEN
        RAISE EXCEPTION 'ENTREGA_ENTRADA_INVALIDA';
    END IF;
    SELECT u.funcao::TEXT INTO v_funcao FROM public.usuarios u
      WHERE u.id=v_ator AND u.ativo IS TRUE FOR SHARE;
    IF NOT FOUND OR v_funcao IS NULL OR v_funcao NOT IN ('aluno','professor') THEN
        RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
    SELECT p.id,p.id_aluno,p.id_professor INTO v_projeto
      FROM public.projetos_tca p WHERE p.id=p_id_projeto FOR SHARE;
    IF NOT FOUND OR NOT (
        (v_funcao='aluno' AND v_projeto.id_aluno=v_ator)
        OR (v_funcao='professor' AND v_projeto.id_professor=v_ator)
    ) THEN RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA'; END IF;

    SELECT v.id,v.id_projeto,v.nome_original,v.tipo_original,v.tamanho_original,
           v.chave_original,v.estado,v.inspecao_estado INTO v_versao
      FROM public.versoes_projeto v
      WHERE v.id=p_id_versao AND v.id_projeto=p_id_projeto FOR SHARE;
    IF NOT FOUND OR v_versao.estado IS DISTINCT FROM 'pronto'
       OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado' THEN
        RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL';
    END IF;
    PERFORM sgtca._bloquear_contexto_projeto_040(p_id_projeto);
    v_ator:=sgtca.exigir_ator();
    IF sgtca._possui_permissao_projeto_contextual(v_ator,CASE WHEN v_funcao='aluno' THEN 'projeto.proprio.acessar' ELSE 'projeto.orientado.acessar' END,p_id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA';END IF;
    v_extensao := CASE v_versao.tipo_original
        WHEN 'application/pdf' THEN 'pdf'
        ELSE NULL END;
    IF v_extensao IS NULL
       OR v_versao.chave_original IS DISTINCT FROM
          (p_id_projeto::TEXT||'/'||p_id_versao::TEXT||'/original.'||v_extensao)
       OR v_versao.tamanho_original NOT BETWEEN 1 AND 15728640
       OR v_versao.nome_original IS NULL OR char_length(v_versao.nome_original) NOT BETWEEN 1 AND 180 THEN
        RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL';
    END IF;

    PERFORM sgtca._registrar_evento(v_ator,
      CASE p_uso WHEN 'download' THEN 'documento.download_autorizado'
                 ELSE 'documento.previa_autorizada' END,
      'versao_projeto',v_versao.id,
      pg_catalog.jsonb_build_object('id_projeto',p_id_projeto));

    RETURN QUERY SELECT v_versao.id,v_versao.id_projeto,v_versao.nome_original,
      v_versao.tipo_original,v_versao.tamanho_original,v_versao.chave_original;
END $$;

CREATE OR REPLACE FUNCTION sgtca.autorizar_entrega_banca(
 p_id_banca UUID,p_id_versao UUID,p_uso TEXT
) RETURNS TABLE (
 id_versao UUID,id_projeto UUID,nome_original TEXT,tipo_original TEXT,
 tamanho_original BIGINT,chave_original TEXT
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto UUID; v_congelada UUID; v_versao public.versoes_projeto%ROWTYPE;
 v_extensao TEXT; v_ator UUID;
BEGIN
 IF p_id_banca IS NULL OR p_id_versao IS NULL OR p_uso IS NULL
    OR p_uso NOT IN ('download','previa') THEN
  RAISE EXCEPTION 'BANCA_ENTREGA_ENTRADA_INVALIDA'; END IF;
 SELECT gate.id_projeto,gate.id_versao INTO v_projeto,v_congelada
 FROM sgtca.autorizar_acesso_banca(p_id_banca,'leitura') gate;
 IF NOT FOUND OR v_congelada IS DISTINCT FROM p_id_versao THEN
  RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 SELECT * INTO v_versao FROM public.versoes_projeto v
  WHERE v.id=p_id_versao AND v.id_projeto=v_projeto FOR SHARE;
 IF NOT FOUND OR v_versao.congelada_banca IS DISTINCT FROM TRUE
    OR v_versao.estado IS DISTINCT FROM 'pronto'
    OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado' THEN
  RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 v_extensao:=CASE v_versao.tipo_original
  WHEN 'application/pdf' THEN 'pdf'
  ELSE NULL END;
 IF v_extensao IS NULL
    OR v_versao.chave_original IS DISTINCT FROM
       (v_projeto::text||'/'||p_id_versao::text||'/original.'||v_extensao)
    OR v_versao.tamanho_original NOT BETWEEN 1 AND 15728640
    OR v_versao.nome_original IS NULL OR char_length(v_versao.nome_original) NOT BETWEEN 1 AND 180 THEN
  RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 PERFORM sgtca._registrar_evento(v_ator,
  CASE p_uso WHEN 'download' THEN 'banca.documento.download_autorizado'
             ELSE 'banca.documento.previa_autorizada' END,
  'versao_projeto',p_id_versao,jsonb_build_object('id_banca',p_id_banca));
 RETURN QUERY SELECT v_versao.id,v_projeto,v_versao.nome_original,
  v_versao.tipo_original,v_versao.tamanho_original,v_versao.chave_original;
END $$;

-- 12. Entrega. A previa v1 da preparacao continua restrita a PDF.
CREATE OR REPLACE FUNCTION sgtca.autorizar_previa_tentativa(p_projeto uuid,p_tentativa uuid)
RETURNS TABLE(id_tentativa uuid,id_projeto uuid,nome_original text,tipo_original text,tamanho_original bigint,chave_original text,sha256_original text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento t WHERE t.id=p_tentativa AND t.id_projeto=p_projeto AND t.id_aluno=a FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENTATIVA_NAO_ENCONTRADA'; END IF;
    IF p.expira_em<=clock_timestamp() THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
    IF p.estado IS DISTINCT FROM 'pronta_previa' OR p.tipo_original IS DISTINCT FROM 'application/pdf'
      OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    PERFORM sgtca._projeto_tentativa_045(p_projeto);
    PERFORM sgtca._registrar_evento(a,'documento.preparacao_previa','tentativa_documento',p.id,jsonb_build_object('id_projeto',p_projeto));
    RETURN QUERY SELECT p.id,p.id_projeto,p.nome_original,p.tipo_original,p.tamanho_original,p.chave_original,p.sha256_original;
END $$;

CREATE FUNCTION sgtca.autorizar_previa_tentativa_v2(p_projeto uuid,p_tentativa uuid)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE; r sgtca.resultados_conversao_documento%ROWTYPE; docx boolean;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento t WHERE t.id=p_tentativa AND t.id_projeto=p_projeto AND t.id_aluno=a FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENTATIVA_NAO_ENCONTRADA'; END IF;
    IF p.expira_em<=clock_timestamp() THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
    IF p.estado IS DISTINCT FROM 'pronta_previa' OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    docx:=p.tipo_original='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    IF docx THEN
        SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=p.id_conversao_aprovada FOR SHARE;
        SELECT * INTO r FROM sgtca.resultados_conversao_documento x WHERE x.id_execucao=p.id_conversao_aprovada;
        IF e.id IS NULL OR r.id IS NULL OR e.estado IS DISTINCT FROM 'aprovada' OR e.limpeza_posse IS NOT NULL THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    END IF;
    PERFORM sgtca._projeto_tentativa_045(p_projeto);
    PERFORM sgtca._registrar_evento(a,'documento.preparacao_previa_v2','tentativa_documento',p.id,
      jsonb_build_object('id_projeto',p_projeto,'artefato',CASE WHEN docx THEN 'pdf_derivado' ELSE 'original' END,'schema',2));
    IF docx THEN
        RETURN QUERY SELECT 2,p.id_projeto,NULL::uuid,p.id,e.id,'pdf_derivado'::text,sgtca._nome_pdf_051(p.nome_original),
          'application/pdf'::text,r.tamanho_pdf,e.chave_pdf,r.sha256_pdf,r.paginas_pdf;
    ELSE
        RETURN QUERY SELECT 2,p.id_projeto,NULL::uuid,p.id,NULL::uuid,'original'::text,p.nome_original,p.tipo_original,
          p.tamanho_original,p.chave_original,p.sha256_original,NULL::integer;
    END IF;
END $$;

-- Formatador interno comum (apos a politica contextual ter autorizado e travado a versao).
-- Politica de entrega do DOCX bruto (decisao conservadora, pendente de confirmacao do usuario): o original DOCX so e
-- entregue ao proprio aluno (p_original=true, uso 'download'). Orientador e banca (p_original=false) recebem SEMPRE o PDF
-- derivado inspecionado, tanto na previa quanto no download. PDF legado/original PDF nao muda.
CREATE FUNCTION sgtca._dados_entrega_051(p_projeto uuid,p_versao uuid,p_uso text,p_original boolean)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v record; t sgtca.tentativas_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE; r sgtca.resultados_conversao_documento%ROWTYPE; ext text;
BEGIN
 IF p_uso IS NULL OR p_uso NOT IN ('download','previa') OR p_original IS NULL THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 SELECT x.id,x.id_projeto,x.nome_original,x.tipo_original,x.tamanho_original,x.chave_original,x.sha256_original,
 x.id_tentativa_origem,x.estado,x.inspecao_estado,x.chave_pdf,x.sha256_pdf,x.tamanho_pdf,x.paginas_pdf,x.id_conversao_aprovada
 INTO v FROM public.versoes_projeto x WHERE x.id=p_versao AND x.id_projeto=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 ext:=CASE v.tipo_original WHEN 'application/pdf' THEN 'pdf'
   WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN 'docx' END;
 IF v.estado IS DISTINCT FROM 'pronto' OR v.inspecao_estado IS DISTINCT FROM 'aprovado' OR ext IS NULL
 OR v.sha256_original IS NULL OR v.sha256_original !~ '^[0-9a-f]{64}$' OR v.tamanho_original IS NULL
 OR v.tamanho_original NOT BETWEEN 1 AND 15728640 OR v.nome_original IS NULL
 OR char_length(v.nome_original) NOT BETWEEN 1 AND 180
 OR v.nome_original ~ '[[:cntrl:]/\\]'
 OR v.chave_original IS DISTINCT FROM p_projeto::text||'/'||p_versao::text||'/original.'||ext
 THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 IF ext='pdf' THEN
  IF num_nonnulls(v.chave_pdf,v.sha256_pdf,v.tamanho_pdf,v.paginas_pdf,v.id_conversao_aprovada)<>0 THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 ELSE
  -- DOCX legado/sem preparacao permanece bloqueado: exige origem, conversao e conjunto PDF completo.
  IF v.id_tentativa_origem IS NULL OR num_nonnulls(v.chave_pdf,v.sha256_pdf,v.tamanho_pdf,v.paginas_pdf,v.id_conversao_aprovada)<>5
  THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
 END IF;
 IF v.id_tentativa_origem IS NOT NULL THEN
  SELECT * INTO t FROM sgtca.tentativas_documento WHERE id=v.id_tentativa_origem;
  IF NOT FOUND OR t.estado IS DISTINCT FROM 'confirmada' OR t.id_versao_confirmada IS DISTINCT FROM v.id
  OR (t.id,t.id_projeto,t.nome_original,t.tipo_original,t.tamanho_original,t.chave_original,t.sha256_original)
    IS DISTINCT FROM (v.id,v.id_projeto,v.nome_original,v.tipo_original,v.tamanho_original,v.chave_original,v.sha256_original)
  OR t.id_conversao_aprovada IS DISTINCT FROM v.id_conversao_aprovada
  OR sgtca._evidencia_tentativa_045(t) IS NOT TRUE THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
  IF ext='docx' THEN
   SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=v.id_conversao_aprovada;
   SELECT * INTO r FROM sgtca.resultados_conversao_documento x WHERE x.id_execucao=v.id_conversao_aprovada;
   IF e.id IS NULL OR r.id IS NULL OR e.estado IS DISTINCT FROM 'aprovada' OR e.id_tentativa IS DISTINCT FROM t.id
   OR e.chave_pdf IS DISTINCT FROM v.chave_pdf OR r.sha256_pdf IS DISTINCT FROM v.sha256_pdf
   OR r.tamanho_pdf IS DISTINCT FROM v.tamanho_pdf OR r.paginas_pdf IS DISTINCT FROM v.paginas_pdf
   OR r.sha256_original IS DISTINCT FROM v.sha256_original
   OR v.chave_pdf IS DISTINCT FROM p_projeto::text||'/'||p_versao::text||'/conversoes/'||e.id::text||'/documento.pdf'
   THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
  END IF;
 END IF;
 IF ext='docx' AND (p_uso='previa' OR p_original IS NOT TRUE) THEN
  RETURN QUERY SELECT 2,v.id_projeto,v.id,v.id_tentativa_origem,e.id,'pdf_derivado'::text,sgtca._nome_pdf_051(v.nome_original),
  'application/pdf'::text,v.tamanho_pdf,v.chave_pdf,v.sha256_pdf,v.paginas_pdf;
 ELSE
  RETURN QUERY SELECT 2,v.id_projeto,v.id,v.id_tentativa_origem,CASE WHEN ext='docx' THEN v.id_conversao_aprovada END,'original'::text,
  v.nome_original,v.tipo_original,v.tamanho_original,v.chave_original,v.sha256_original,NULL::integer;
 END IF;
END $$;

-- Porta de leitura da previa DOCX (a v1 so serve previa PDF). Mesma politica da 040, sem auditoria propria.
CREATE FUNCTION sgtca._gate_entrega_documento_051(p_id_projeto uuid,p_id_versao uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_funcao text; v_projeto record; v_versao record;
BEGIN
    v_ator:=sgtca.exigir_ator();
    IF p_id_projeto IS NULL OR p_id_versao IS NULL THEN RAISE EXCEPTION 'ENTREGA_ENTRADA_INVALIDA'; END IF;
    SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE FOR SHARE;
    IF NOT FOUND OR v_funcao IS NULL OR v_funcao NOT IN ('aluno','professor') THEN RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
    SELECT p.id,p.id_aluno,p.id_professor INTO v_projeto FROM public.projetos_tca p WHERE p.id=p_id_projeto FOR SHARE;
    IF NOT FOUND OR NOT ((v_funcao='aluno' AND v_projeto.id_aluno=v_ator) OR (v_funcao='professor' AND v_projeto.id_professor=v_ator))
    THEN RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA'; END IF;
    SELECT v.id,v.estado,v.inspecao_estado INTO v_versao FROM public.versoes_projeto v WHERE v.id=p_id_versao AND v.id_projeto=p_id_projeto FOR SHARE;
    IF NOT FOUND OR v_versao.estado IS DISTINCT FROM 'pronto' OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado' THEN RAISE EXCEPTION 'DOCUMENTO_NAO_DISPONIVEL'; END IF;
    PERFORM sgtca._bloquear_contexto_projeto_040(p_id_projeto);
    v_ator:=sgtca.exigir_ator();
    IF sgtca._possui_permissao_projeto_contextual(v_ator,CASE WHEN v_funcao='aluno' THEN 'projeto.proprio.acessar' ELSE 'projeto.orientado.acessar' END,p_id_projeto) IS NOT TRUE
    THEN RAISE EXCEPTION 'ENTREGA_NAO_AUTORIZADA'; END IF;
END $$;

CREATE FUNCTION sgtca._gate_entrega_banca_051(p_id_banca uuid,p_id_versao uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto uuid; v_congelada uuid; v_versao record;
BEGIN
 SELECT gate.id_projeto,gate.id_versao INTO v_projeto,v_congelada FROM sgtca.autorizar_acesso_banca(p_id_banca,'leitura') gate;
 IF NOT FOUND OR v_congelada IS DISTINCT FROM p_id_versao THEN RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 SELECT v.congelada_banca,v.estado,v.inspecao_estado INTO v_versao FROM public.versoes_projeto v WHERE v.id=p_id_versao AND v.id_projeto=v_projeto FOR SHARE;
 IF NOT FOUND OR v_versao.congelada_banca IS DISTINCT FROM TRUE OR v_versao.estado IS DISTINCT FROM 'pronto'
    OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado' THEN RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 RETURN v_projeto;
END $$;

CREATE OR REPLACE FUNCTION sgtca.autorizar_entrega_documento_v2(p_id_projeto uuid,p_id_versao uuid,p_uso text)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE tipo text; derivado boolean; docx boolean; aluno boolean;
BEGIN
 PERFORM sgtca.exigir_ator();
 IF p_id_projeto IS NULL OR p_id_versao IS NULL OR p_uso IS NULL OR p_uso NOT IN ('download','previa') THEN RAISE EXCEPTION 'ENTREGA_ENTRADA_INVALIDA'; END IF;
 SELECT x.tipo_original INTO tipo FROM public.versoes_projeto x WHERE x.id=p_id_versao AND x.id_projeto=p_id_projeto;
 docx:=tipo='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
 -- O DOCX bruto so e servido ao proprio aluno; o gate abaixo restringe o ator a aluno do projeto ou orientador dele.
 aluno:=EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=sgtca.exigir_ator() AND u.ativo IS TRUE AND u.funcao::text='aluno');
 derivado:=docx AND (p_uso='previa' OR NOT aluno);
 IF docx THEN
  PERFORM sgtca._gate_entrega_documento_051(p_id_projeto,p_id_versao);
 ELSE
  -- Preserve the contextual policy, identity, lock order and mandatory audit from 040.
  PERFORM * FROM sgtca.autorizar_entrega_documento(p_id_projeto,p_id_versao,p_uso);
 END IF;
 RETURN QUERY SELECT * FROM sgtca._dados_entrega_051(p_id_projeto,p_id_versao,p_uso,aluno);
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'documento.entrega_v2_autorizada','versao_projeto',p_id_versao,
  jsonb_build_object('id_projeto',p_id_projeto,'uso',p_uso,'artefato',CASE WHEN derivado THEN 'pdf_derivado' ELSE 'original' END,'schema',2));
END $$;

CREATE OR REPLACE FUNCTION sgtca.autorizar_entrega_banca_v2(p_id_banca uuid,p_id_versao uuid,p_uso text)
RETURNS TABLE(schema integer,id_projeto uuid,id_versao uuid,id_tentativa uuid,
 id_execucao uuid,artefato text,nome_entrega text,tipo_entrega text,
 tamanho_entrega bigint,chave_entrega text,sha256_entrega text,paginas integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projeto uuid; tipo text; derivado boolean; docx boolean;
BEGIN
 IF p_id_banca IS NULL OR p_id_versao IS NULL OR p_uso IS NULL OR p_uso NOT IN ('download','previa') THEN RAISE EXCEPTION 'BANCA_ENTREGA_ENTRADA_INVALIDA'; END IF;
 SELECT x.tipo_original INTO tipo FROM public.versoes_projeto x WHERE x.id=p_id_versao;
 docx:=tipo='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
 derivado:=docx; -- banca nunca recebe o DOCX bruto: previa e download servem o PDF derivado
 -- Preserve the effective assigned-member/frozen-version reading gate; do not add evaluation-window rules to reading.
 IF docx THEN projeto:=sgtca._gate_entrega_banca_051(p_id_banca,p_id_versao);
 ELSE SELECT gate.id_projeto INTO projeto FROM sgtca.autorizar_entrega_banca(p_id_banca,p_id_versao,p_uso) gate; END IF;
 RETURN QUERY SELECT * FROM sgtca._dados_entrega_051(projeto,p_id_versao,p_uso,false);
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'banca.documento.entrega_v2_autorizada','versao_projeto',p_id_versao,
  jsonb_build_object('id_banca',p_id_banca,'uso',p_uso,'artefato',CASE WHEN derivado THEN 'pdf_derivado' ELSE 'original' END,'schema',2));
END $$;

-- 13. Propriedade e ACL explicitas; nada para PUBLIC/anon/authenticated/service_role.
DO $$ DECLARE f record; BEGIN
    FOR f IN SELECT p.oid::regprocedure assinatura FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace
      AND p.proname IN ('_imutavel_execucao_conversao_051','_imutavel_conversao_versao_051','_nome_pdf_051',
       'reivindicar_inspecao_documento_v3','reservar_conversao_documento','concluir_conversao_documento',
       'consultar_resultado_conversao','reivindicar_limpeza_conversao','concluir_limpeza_conversao',
       'autorizar_previa_tentativa_v2','_dados_entrega_051','_gate_entrega_documento_051','_gate_entrega_banca_051') LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f.assinatura);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f.assinatura);
    END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_inspecao_documento_v3(boolean),sgtca.reservar_conversao_documento(uuid,uuid),
 sgtca.concluir_conversao_documento(uuid,uuid,uuid,text,text,text,bigint,integer,jsonb),
 sgtca.consultar_resultado_conversao(uuid,uuid,uuid) TO sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_limpeza_conversao(),sgtca.concluir_limpeza_conversao(uuid,uuid,boolean) TO sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.autorizar_previa_tentativa_v2(uuid,uuid) TO sgtca_api;

-- Asserção final: nenhuma das novas tabelas/funcoes concede algo a service_role, PUBLIC, anon ou authenticated.
DO $$
DECLARE v_viol text[]; r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['service_role','anon','authenticated','public'] LOOP
  SELECT array_agg(item) INTO v_viol FROM (
   SELECT 'tabela:'||c.oid::regclass::text AS item FROM pg_class c WHERE c.relnamespace='sgtca'::regnamespace
     AND c.relname IN ('execucoes_conversao_documento','resultados_conversao_documento','conclusoes_conversao_documento')
     AND (CASE WHEN r='public' THEN EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0)
          ELSE has_table_privilege(r,c.oid,(CASE WHEN pg_catalog.current_setting('server_version_num')::int>=170000 THEN 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN' ELSE 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' END)) OR has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') END)
   UNION ALL
   SELECT 'funcao:'||p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace
     AND p.proname IN ('_imutavel_execucao_conversao_051','_imutavel_conversao_versao_051','_nome_pdf_051',
       'reivindicar_inspecao_documento_v3','reservar_conversao_documento','concluir_conversao_documento',
       'consultar_resultado_conversao','reivindicar_limpeza_conversao','concluir_limpeza_conversao',
       'autorizar_previa_tentativa_v2','_dados_entrega_051','_gate_entrega_documento_051','_gate_entrega_banca_051')
     AND (CASE WHEN r='public' THEN EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0)
          ELSE has_function_privilege(r,p.oid,'EXECUTE') END)
   UNION ALL
   SELECT 'coluna_versao:'||t.attname FROM pg_attribute t, aclexplode(t.attacl) a
     WHERE t.attrelid='public.versoes_projeto'::regclass AND t.attname IN ('sha256_pdf','tamanho_pdf','paginas_pdf','id_conversao_aprovada','chave_pdf')
     AND r<>'public' AND a.grantee=r::regrole
  ) x;
  IF v_viol IS NOT NULL THEN RAISE EXCEPTION 'PRIVILEGIOS_NOVOS_INDEVIDOS' USING DETAIL=r||': '||array_to_string(v_viol,', '); END IF;
 END LOOP;
END $$;
COMMIT;
