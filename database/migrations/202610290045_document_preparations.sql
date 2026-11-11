-- J02/P3: private preparations, explicit pedagogical promotion, local homologation.
BEGIN;

CREATE TABLE sgtca.configuracao_preparacao_documento (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    capacidade integer NOT NULL CHECK (capacidade BETWEEN 1 AND 10),
    recebimento interval NOT NULL CHECK (recebimento > interval '0'),
    disponibilidade interval NOT NULL CHECK (disponibilidade > interval '0')
);
INSERT INTO sgtca.configuracao_preparacao_documento VALUES (true,3,interval '30 minutes',interval '24 hours');
CREATE TABLE sgtca.tentativas_documento (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
    id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    requisicao_upload uuid NOT NULL,
    nome_original text NOT NULL CHECK (char_length(nome_original) BETWEEN 1 AND 180),
    tipo_original text NOT NULL CHECK (tipo_original='application/pdf'),
    tamanho_original bigint NOT NULL CHECK (tamanho_original BETWEEN 1 AND 15728640),
    sha256_original text NOT NULL CHECK (sha256_original ~ '^[0-9a-f]{64}$'),
    chave_original text NOT NULL UNIQUE,
    estado text NOT NULL CHECK (estado IN ('recebendo','quarentena','pronta_previa','rejeitada','descartada','expirada','confirmada')),
    criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    receber_ate timestamptz NOT NULL,
    expira_em timestamptz NOT NULL,
    versao_controle integer NOT NULL DEFAULT 1 CHECK (versao_controle>0),
    id_versao_confirmada uuid UNIQUE REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
    confirmada_em timestamptz,
    descartada_em timestamptz,
    limpeza_nao_antes timestamptz NOT NULL,
    limpeza_posse uuid,
    limpeza_posse_ate timestamptz,
    limpeza_proxima_em timestamptz,
    limpeza_ultima_em timestamptz,
    limpeza_tentativas integer NOT NULL DEFAULT 0 CHECK (limpeza_tentativas>=0),
    UNIQUE(id_aluno,requisicao_upload),
    CHECK (chave_original=id_projeto::text||'/'||id::text||'/original.pdf'),
    CHECK ((estado='confirmada')=(id_versao_confirmada IS NOT NULL AND confirmada_em IS NOT NULL)),
    CHECK (id_versao_confirmada IS NULL OR id_versao_confirmada=id),
    CHECK ((estado='descartada')=(descartada_em IS NOT NULL)),
    CHECK ((limpeza_posse IS NULL)=(limpeza_posse_ate IS NULL))
);
CREATE INDEX tentativas_documento_projeto ON sgtca.tentativas_documento(id_projeto,criada_em DESC,id DESC);
CREATE TABLE sgtca.operacoes_tentativa_documento (
    id_ator uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
    requisicao uuid NOT NULL,
    payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    resultado jsonb NOT NULL,
    criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(id_ator,requisicao)
);
CREATE TRIGGER operacoes_tentativa_append_only BEFORE UPDATE OR DELETE ON sgtca.operacoes_tentativa_documento
    FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER operacoes_tentativa_append_only_truncate BEFORE TRUNCATE ON sgtca.operacoes_tentativa_documento
    FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();

ALTER TABLE sgtca.tarefas_inspecao_documento ALTER COLUMN id_versao DROP NOT NULL;
ALTER TABLE sgtca.tarefas_inspecao_documento ADD COLUMN id_tentativa uuid UNIQUE REFERENCES sgtca.tentativas_documento(id) ON DELETE RESTRICT;
ALTER TABLE sgtca.tarefas_inspecao_documento ADD CONSTRAINT tarefa_alvo_xor CHECK (num_nonnulls(id_versao,id_tentativa)=1);
ALTER TABLE sgtca.tarefas_inspecao_documento DROP CONSTRAINT tarefas_inspecao_documento_estado_check;
ALTER TABLE sgtca.tarefas_inspecao_documento ADD CONSTRAINT tarefas_inspecao_documento_estado_check
    CHECK (estado IN ('pendente','em_execucao','concluida','falhou','cancelada'));
ALTER TABLE sgtca.resultados_inspecao_documento ALTER COLUMN id_versao DROP NOT NULL;
ALTER TABLE sgtca.resultados_inspecao_documento ADD COLUMN id_tentativa uuid REFERENCES sgtca.tentativas_documento(id) ON DELETE RESTRICT;
ALTER TABLE sgtca.resultados_inspecao_documento ADD CONSTRAINT resultado_alvo_xor CHECK (num_nonnulls(id_versao,id_tentativa)=1);
ALTER TABLE public.versoes_projeto ADD COLUMN id_tentativa_origem uuid UNIQUE REFERENCES sgtca.tentativas_documento(id) ON DELETE RESTRICT;
GRANT SELECT(id_tentativa_origem), INSERT(id_tentativa_origem) ON public.versoes_projeto TO sgtca_owner;

DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['configuracao_preparacao_documento','tentativas_documento','operacoes_tentativa_documento'] LOOP
        EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',t);
        EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',t);
        EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',t);
        EXECUTE format('CREATE POLICY owner_select ON sgtca.%I FOR SELECT TO sgtca_owner USING (true)',t);
        EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',t);
    END LOOP;
END $$;
CREATE POLICY owner_insert ON sgtca.tentativas_documento FOR INSERT TO sgtca_owner WITH CHECK(true);
CREATE POLICY owner_update ON sgtca.tentativas_documento FOR UPDATE TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY owner_insert ON sgtca.operacoes_tentativa_documento FOR INSERT TO sgtca_owner WITH CHECK(true);

CREATE FUNCTION sgtca._identidade_tentativa_045() RETURNS trigger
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
    RETURN NEW;
END $$;
CREATE TRIGGER identidade_tentativa BEFORE UPDATE OR DELETE ON sgtca.tentativas_documento
    FOR EACH ROW EXECUTE FUNCTION sgtca._identidade_tentativa_045();
CREATE TRIGGER identidade_tentativa_truncate BEFORE TRUNCATE ON sgtca.tentativas_documento
    FOR EACH STATEMENT EXECUTE FUNCTION sgtca._identidade_tentativa_045();

-- All callers take actor (when applicable), global mutex, project, context,
-- preparation and task in that order. Context is always revalidated after waits.
CREATE FUNCTION sgtca._projeto_tentativa_045(p_projeto uuid,p_academico boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;
BEGIN
    a:=sgtca.exigir_ator();
    IF p_projeto IS NULL THEN RAISE EXCEPTION 'TENTATIVA_ACESSO_NEGADO'; END IF;
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
    PERFORM id FROM public.projetos_tca WHERE id=p_projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(p_projeto);
    a:=sgtca.exigir_ator();
    IF sgtca._possui_permissao_projeto_contextual(a,'projeto.proprio.acessar',p_projeto) IS NOT TRUE THEN
        RAISE EXCEPTION 'TENTATIVA_ACESSO_NEGADO';
    END IF;
    IF p_academico IS TRUE AND NOT EXISTS(SELECT 1 FROM public.projetos_tca WHERE id=p_projeto
        AND status::text IN ('inscrito','em_producao','ajustes_requeridos')) THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    RETURN a;
END $$;
CREATE FUNCTION sgtca._dto_tentativa_045(p sgtca.tentativas_documento) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'id_projeto',p.id_projeto,'nome_original',p.nome_original,
 'tipo_original',p.tipo_original,'tamanho_original',p.tamanho_original,'estado',p.estado,
 'criada_em',p.criada_em,'expira_em',p.expira_em,'versao_controle',p.versao_controle,
 'versao_confirmada',(SELECT jsonb_build_object('id',v.id,'numero_versao',v.numero_versao)
 FROM public.versoes_projeto v WHERE v.id=p.id_versao_confirmada),
 'acoes',jsonb_build_object('visualizar_previa',p.estado='pronta_previa' AND p.expira_em>clock_timestamp(),
 'confirmar',p.estado='pronta_previa' AND p.expira_em>clock_timestamp() AND EXISTS(SELECT 1 FROM public.projetos_tca x
 WHERE x.id=p.id_projeto AND x.status::text IN ('inscrito','em_producao','ajustes_requeridos')),
 'descartar',p.estado NOT IN ('confirmada','descartada','expirada') AND p.expira_em>clock_timestamp()))
$$;
CREATE FUNCTION sgtca._evidencia_tentativa_045(p sgtca.tentativas_documento) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.chave_original=p.id_projeto::text||'/'||p.id::text||'/original.pdf' AND EXISTS(
 SELECT 1 FROM sgtca.tarefas_inspecao_documento t JOIN sgtca.resultados_inspecao_documento r
 ON r.id_tarefa=t.id AND r.id_tentativa=t.id_tentativa AND r.tentativa=t.tentativas
 WHERE t.id_tentativa=p.id AND t.id_versao IS NULL AND t.estado='concluida'
 AND r.id_versao IS NULL AND r.resultado='limpo' AND r.sha256_observado=p.sha256_original
 AND r.evidencia->'estrutura_pdf'='true'::jsonb AND r.evidencia->>'antimalware'='limpo')
$$;
-- Terminal records remain for periodic reconciliation. Preserve the previous
-- worker lease before clearing it, and never clean a confirmed preparation.
CREATE FUNCTION sgtca._terminar_tentativa_045(p_id uuid,p_estado text) RETURNS void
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
END $$;

CREATE FUNCTION sgtca.reservar_tentativa_documento(p_projeto uuid,p_requisicao uuid,p_nome text,p_tipo text,p_tamanho bigint,p_sha256 text)
RETURNS sgtca.tentativas_documento LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE; c sgtca.configuracao_preparacao_documento%ROWTYPE; i uuid:=gen_random_uuid(); agora timestamptz;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto,true);
    IF p_requisicao IS NULL OR p_nome IS NULL OR char_length(p_nome) NOT BETWEEN 1 AND 180
      OR p_tipo IS DISTINCT FROM 'application/pdf' OR p_tamanho IS NULL OR p_tamanho NOT BETWEEN 1 AND 15728640
      OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'TENTATIVA_INVALIDA'; END IF;
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id_aluno=a AND requisicao_upload=p_requisicao FOR UPDATE;
    IF FOUND THEN
        IF (p.id_projeto,p.nome_original,p.tipo_original,p.tamanho_original,p.sha256_original)
          IS DISTINCT FROM (p_projeto,p_nome,p_tipo,p_tamanho,p_sha256) THEN RAISE EXCEPTION 'TENTATIVA_REQUISICAO_CONFLITANTE'; END IF;
        IF p.estado IN ('descartada','expirada') OR (p.estado<>'confirmada' AND p.expira_em<=clock_timestamp())
          OR (p.estado='recebendo' AND p.receber_ate<=clock_timestamp()) THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
        RETURN p;
    END IF;
    SELECT * INTO STRICT c FROM sgtca.configuracao_preparacao_documento;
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
    VALUES(i,p_projeto,a,p_requisicao,p_nome,p_tipo,p_tamanho,p_sha256,p_projeto::text||'/'||i::text||'/original.pdf',
      'recebendo',agora+c.recebimento,agora+c.disponibilidade,agora+c.recebimento+interval '5 minutes') RETURNING * INTO p;
    PERFORM sgtca._registrar_evento(a,'documento.preparacao_reservada','tentativa_documento',i,jsonb_build_object('id_projeto',p_projeto));
    RETURN p;
END $$;
CREATE FUNCTION sgtca.concluir_recebimento_tentativa(p_projeto uuid,p_tentativa uuid,p_requisicao uuid) RETURNS jsonb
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
        UPDATE sgtca.tentativas_documento SET estado='quarentena',versao_controle=versao_controle+1,atualizada_em=clock_timestamp()
          WHERE id=p.id RETURNING * INTO p;
        INSERT INTO sgtca.tarefas_inspecao_documento(id_tentativa) VALUES(p.id);
        PERFORM sgtca._registrar_evento(a,'documento.preparacao_recebida','tentativa_documento',p.id,jsonb_build_object('id_projeto',p_projeto));
    END IF;
    PERFORM sgtca._projeto_tentativa_045(p_projeto,true);
    RETURN sgtca._dto_tentativa_045(p);
END $$;
CREATE FUNCTION sgtca.modelo_tentativas_documento(p_projeto uuid,p_antes timestamptz DEFAULT NULL,p_antes_id uuid DEFAULT NULL,p_limite integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; itens jsonb:='[]'; cursor jsonb; p sgtca.tentativas_documento%ROWTYPE; n integer:=0; anterior sgtca.tentativas_documento%ROWTYPE;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto);
    IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR ((p_antes IS NULL)<>(p_antes_id IS NULL)) THEN RAISE EXCEPTION 'TENTATIVA_INVALIDA'; END IF;
    FOR p IN SELECT * FROM sgtca.tentativas_documento WHERE id_projeto=p_projeto AND id_aluno=a
       AND (p_antes IS NULL OR (criada_em,id)<(p_antes,p_antes_id)) ORDER BY criada_em DESC,id DESC LIMIT p_limite+1 LOOP
        n:=n+1;
        IF n>p_limite THEN cursor:=jsonb_build_object('antes',anterior.criada_em,'antes_id',anterior.id); EXIT; END IF;
        itens:=itens||jsonb_build_array(sgtca._dto_tentativa_045(p)); anterior:=p;
    END LOOP;
    PERFORM sgtca._projeto_tentativa_045(p_projeto);
    RETURN jsonb_build_object('projeto',jsonb_build_object('id',p_projeto),'itens',itens,'proxima_pagina',cursor);
END $$;
CREATE FUNCTION sgtca.autorizar_previa_tentativa(p_projeto uuid,p_tentativa uuid)
RETURNS TABLE(id_tentativa uuid,id_projeto uuid,nome_original text,tipo_original text,tamanho_original bigint,chave_original text,sha256_original text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE;
BEGIN
    a:=sgtca._projeto_tentativa_045(p_projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento t WHERE t.id=p_tentativa AND t.id_projeto=p_projeto AND t.id_aluno=a FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENTATIVA_NAO_ENCONTRADA'; END IF;
    IF p.expira_em<=clock_timestamp() THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
    IF p.estado IS DISTINCT FROM 'pronta_previa' OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    PERFORM sgtca._projeto_tentativa_045(p_projeto);
    PERFORM sgtca._registrar_evento(a,'documento.preparacao_previa','tentativa_documento',p.id,jsonb_build_object('id_projeto',p_projeto));
    RETURN QUERY SELECT p.id,p.id_projeto,p.nome_original,p.tipo_original,p.tamanho_original,p.chave_original,p.sha256_original;
END $$;

-- Promotion provenance is checked in the INSERT trigger itself; no session flag.
CREATE OR REPLACE FUNCTION sgtca.enfileirar_inspecao_documento() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p sgtca.tentativas_documento%ROWTYPE; a uuid;
BEGIN
    IF NEW.id_tentativa_origem IS NULL THEN NEW.estado:='quarentena'; NEW.inspecao_estado:='pendente'; RETURN NEW; END IF;
    a:=sgtca.exigir_ator();
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=NEW.id_tentativa_origem;
    IF NOT FOUND OR p.estado IS DISTINCT FROM 'pronta_previa' OR p.expira_em<=clock_timestamp()
      OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE
      OR (NEW.id,NEW.id_projeto,NEW.enviado_por,NEW.nome_original,NEW.tipo_original,NEW.tamanho_original,NEW.sha256_original,NEW.chave_original)
        IS DISTINCT FROM (p.id,p.id_projeto,p.id_aluno,p.nome_original,p.tipo_original,p.tamanho_original,p.sha256_original,p.chave_original)
      OR a IS DISTINCT FROM p.id_aluno OR sgtca._possui_permissao_projeto_contextual(a,'projeto.proprio.acessar',p.id_projeto) IS NOT TRUE
      OR NOT EXISTS(SELECT 1 FROM public.projetos_tca WHERE id=p.id_projeto AND status::text IN ('inscrito','em_producao','ajustes_requeridos'))
      THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    NEW.estado:='pronto'; NEW.inspecao_estado:='aprovado'; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION sgtca.criar_tarefa_inspecao_documento() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NEW.id_tentativa_origem IS NULL THEN INSERT INTO sgtca.tarefas_inspecao_documento(id_versao) VALUES(NEW.id); END IF;
    RETURN NULL;
END $$;
CREATE FUNCTION sgtca._acao_tentativa_045(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer,p_acao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p sgtca.tentativas_documento%ROWTYPE; op sgtca.operacoes_tentativa_documento%ROWTYPE;
    payload text; resultado jsonb; numero integer;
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
        RETURN jsonb_set(op.resultado,'{replay}','true');
    END IF;
    IF p.expira_em<=clock_timestamp() OR p.estado='expirada' THEN RAISE EXCEPTION 'TENTATIVA_EXPIRADA'; END IF;
    IF p.versao_controle<>p_esperada THEN RAISE EXCEPTION 'TENTATIVA_CONFLITO'; END IF;
    IF p_acao='confirmar' THEN
        PERFORM sgtca._projeto_tentativa_045(p_projeto,true);
        IF p.estado IS DISTINCT FROM 'pronta_previa' OR sgtca._evidencia_tentativa_045(p) IS NOT TRUE
          OR p.limpeza_posse IS NOT NULL THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
        SELECT coalesce(max(numero_versao),0)+1 INTO numero FROM public.versoes_projeto WHERE id_projeto=p_projeto;
        IF numero>10 OR (SELECT count(*) FROM public.versoes_projeto WHERE id_projeto=p_projeto)>=10 THEN RAISE EXCEPTION 'TENTATIVA_LIMITE'; END IF;
        IF EXISTS(SELECT 1 FROM public.versoes_projeto WHERE id_projeto=p_projeto AND sha256_original=p.sha256_original) THEN RAISE EXCEPTION 'TENTATIVA_ARQUIVO_DUPLICADO'; END IF;
        INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,
          sha256_original,chave_original,estado,enviado_por,id_tentativa_origem)
        VALUES(p.id,p.id_projeto,numero,p.nome_original,p.tipo_original,p.tamanho_original,p.sha256_original,p.chave_original,'pronto',a,p.id);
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
CREATE FUNCTION sgtca.confirmar_tentativa_documento(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT sgtca._acao_tentativa_045(p_projeto,p_tentativa,p_requisicao,p_esperada,'confirmar') $$;
CREATE FUNCTION sgtca.descartar_tentativa_documento(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ SELECT sgtca._acao_tentativa_045(p_projeto,p_tentativa,p_requisicao,p_esperada,'descartar') $$;

CREATE FUNCTION sgtca.reivindicar_inspecao_documento_v2()
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,chave_original text,tipo_original text,sha256_original text,tentativa integer,posse uuid,posse_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; tarefa sgtca.tarefas_inspecao_documento%ROWTYPE; projeto uuid;
BEGIN
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    -- Recover one stale lease at a time using the same project -> target -> task order.
    FOR c IN SELECT t.id,coalesce(p.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento p ON p.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
      WHERE t.estado='em_execucao' AND t.posse_ate<=clock_timestamp() ORDER BY t.id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(c.projeto::text,0));
        PERFORM id FROM public.projetos_tca WHERE id=c.projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.projeto);
        IF c.id_tentativa IS NOT NULL THEN
            SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id_tentativa FOR UPDATE;
            IF p.expira_em<=clock_timestamp() AND p.estado NOT IN ('confirmada','descartada','expirada') THEN PERFORM sgtca._terminar_tentativa_045(p.id,'expirada'); END IF;
        END IF;
        UPDATE sgtca.tarefas_inspecao_documento t SET estado=CASE WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
          posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE t.id=c.id AND t.estado='em_execucao';
    END LOOP;
    IF EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_documento t WHERE t.estado='em_execucao') THEN RETURN; END IF;
    FOR c IN SELECT t.id,coalesce(p.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento p ON p.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
      WHERE t.estado='pendente' AND t.tentativas<3 AND t.proxima_tentativa_em<=clock_timestamp()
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

-- The legacy implementation remains internal, called only after global/project
-- locks. Its seven-argument validation and immutable evidence remain intact.
ALTER FUNCTION sgtca.concluir_inspecao_documento(uuid,uuid,text,text,text,text,jsonb) RENAME TO _concluir_inspecao_legada_045;
CREATE FUNCTION sgtca.concluir_inspecao_documento(p_id_tarefa uuid,p_posse uuid,p_resultado text,p_sha256_observado text,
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
        UPDATE sgtca.tentativas_documento SET estado=CASE WHEN p_resultado='limpo' THEN 'pronta_previa' ELSE 'rejeitada' END,
          versao_controle=versao_controle+1,atualizada_em=agora WHERE id=p.id;
    END IF;
    RETURN p_resultado;
END $$;

CREATE FUNCTION sgtca.reivindicar_limpeza_tentativa()
RETURNS TABLE(id_tentativa uuid,chave_original text,posse uuid,posse_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE;
BEGIN
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    FOR c IN SELECT t.id,t.id_projeto FROM sgtca.tentativas_documento t WHERE t.estado<>'confirmada'
      AND ((t.estado IN ('descartada','expirada') AND t.limpeza_nao_antes<=clock_timestamp()
      AND (t.limpeza_proxima_em IS NULL OR t.limpeza_proxima_em<=clock_timestamp())
      AND (t.limpeza_posse_ate IS NULL OR t.limpeza_posse_ate<=clock_timestamp()))
      OR (t.estado NOT IN ('descartada','expirada') AND (t.expira_em<=clock_timestamp() OR (t.estado='recebendo' AND t.receber_ate<=clock_timestamp()))))
      ORDER BY t.criada_em,t.id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(c.id_projeto::text,0));
        PERFORM id FROM public.projetos_tca WHERE id=c.id_projeto FOR SHARE;
        PERFORM sgtca._bloquear_contexto_projeto_040(c.id_projeto);
        SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id FOR UPDATE;
        IF p.estado='confirmada' THEN CONTINUE; END IF;
        IF p.estado NOT IN ('descartada','expirada') THEN
            IF p.expira_em>clock_timestamp() AND (p.estado<>'recebendo' OR p.receber_ate>clock_timestamp()) THEN CONTINUE; END IF;
            PERFORM sgtca._terminar_tentativa_045(p.id,'expirada');
            SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=c.id;
        END IF;
        IF p.limpeza_nao_antes>clock_timestamp() OR p.limpeza_proxima_em>clock_timestamp() OR p.limpeza_posse_ate>clock_timestamp() THEN CONTINUE; END IF;
        IF EXISTS(SELECT 1 FROM public.versoes_projeto v WHERE v.id=p.id OR v.chave_original=p.chave_original OR v.id_tentativa_origem=p.id) THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
        UPDATE sgtca.tentativas_documento t SET limpeza_posse=gen_random_uuid(),limpeza_posse_ate=clock_timestamp()+interval '2 minutes',
          limpeza_tentativas=t.limpeza_tentativas+1 WHERE t.id=p.id
          RETURNING t.id,t.chave_original,t.limpeza_posse,t.limpeza_posse_ate INTO id_tentativa,chave_original,posse,posse_ate;
        INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
          VALUES('sistema','sgtca_upload_maintenance','documento.preparacao_limpeza_reivindicada','tentativa_documento',p.id,jsonb_build_object('tentativa',p.limpeza_tentativas+1));
        RETURN NEXT; RETURN;
    END LOOP;
END $$;
CREATE FUNCTION sgtca.concluir_limpeza_tentativa(p_tentativa uuid,p_posse uuid,p_removido boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE projeto uuid; p sgtca.tentativas_documento%ROWTYPE;
BEGIN
    IF p_tentativa IS NULL OR p_posse IS NULL OR p_removido IS NOT TRUE THEN RAISE EXCEPTION 'LIMPEZA_EVIDENCIA_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    SELECT id_projeto INTO projeto FROM sgtca.tentativas_documento WHERE id=p_tentativa;
    IF NOT FOUND THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(projeto::text,0));
    PERFORM id FROM public.projetos_tca WHERE id=projeto FOR SHARE;
    PERFORM sgtca._bloquear_contexto_projeto_040(projeto);
    SELECT * INTO p FROM sgtca.tentativas_documento WHERE id=p_tentativa FOR UPDATE;
    IF p.estado NOT IN ('descartada','expirada') OR p.limpeza_posse IS DISTINCT FROM p_posse OR p.limpeza_posse_ate<=clock_timestamp()
      OR p.limpeza_nao_antes>clock_timestamp() THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
    IF EXISTS(SELECT 1 FROM public.versoes_projeto v WHERE v.id=p.id OR v.chave_original=p.chave_original OR v.id_tentativa_origem=p.id) THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
    UPDATE sgtca.tentativas_documento SET limpeza_posse=NULL,limpeza_posse_ate=NULL,limpeza_ultima_em=clock_timestamp(),
      limpeza_proxima_em=clock_timestamp()+CASE WHEN limpeza_tentativas<=3 THEN interval '1 hour' ELSE interval '1 day' END WHERE id=p.id;
    INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
      VALUES('sistema','sgtca_upload_maintenance','documento.preparacao_limpeza_atestada','tentativa_documento',p.id,jsonb_build_object('verificar_novamente',true));
END $$;

-- Explicit function ownership and allowlist. No table access for any runtime.
DO $$ DECLARE f record; BEGIN
    FOR f IN SELECT p.oid::regprocedure assinatura FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='sgtca' AND (p.proname LIKE '%tentativa%' OR p.proname IN ('_identidade_tentativa_045',
       'reivindicar_inspecao_documento_v2','concluir_inspecao_documento','_concluir_inspecao_legada_045')) LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f.assinatura);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f.assinatura);
    END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.reservar_tentativa_documento(uuid,uuid,text,text,bigint,text),
 sgtca.concluir_recebimento_tentativa(uuid,uuid,uuid),sgtca.modelo_tentativas_documento(uuid,timestamptz,uuid,integer),
 sgtca.autorizar_previa_tentativa(uuid,uuid),sgtca.confirmar_tentativa_documento(uuid,uuid,uuid,integer),
 sgtca.descartar_tentativa_documento(uuid,uuid,uuid,integer) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_inspecao_documento_v2(),sgtca.concluir_inspecao_documento(uuid,uuid,text,text,text,text,jsonb) TO sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_limpeza_tentativa(),sgtca.concluir_limpeza_tentativa(uuid,uuid,boolean) TO sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.reivindicar_inspecao_documento() FROM sgtca_document_worker;
REVOKE ALL ON FUNCTION sgtca.reservar_upload_documento(uuid,uuid,text,text,bigint,text),sgtca.confirmar_upload_documento(uuid) FROM sgtca_api;
COMMIT;
