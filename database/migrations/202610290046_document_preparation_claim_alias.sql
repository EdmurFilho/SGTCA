-- Incremental correction after first local 045 application: disambiguate composite variable and join alias.
BEGIN;
ALTER TABLE sgtca.tentativas_documento DROP CONSTRAINT tentativas_documento_estado_check;
ALTER TABLE sgtca.tentativas_documento ADD CONSTRAINT tentativas_documento_estado_check CHECK
 (estado IN ('recebendo','quarentena','pronta_previa','rejeitada','falha_processamento','descartada','expirada','confirmada'));
CREATE OR REPLACE FUNCTION sgtca.reivindicar_inspecao_documento_v2()
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,chave_original text,tipo_original text,sha256_original text,tentativa integer,posse uuid,posse_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; p sgtca.tentativas_documento%ROWTYPE; tarefa sgtca.tarefas_inspecao_documento%ROWTYPE; projeto uuid;
BEGIN
    PERFORM pg_advisory_xact_lock(746239010101::bigint);
    -- Recover one stale lease at a time using the same project -> target -> task order.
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
        END IF;
        UPDATE sgtca.tarefas_inspecao_documento t SET estado=CASE WHEN tentativas>=3 THEN 'falhou' ELSE 'pendente' END,
          posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE t.id=c.id AND t.estado='em_execucao';
    END LOOP;
    IF EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_documento t WHERE t.estado='em_execucao') THEN RETURN; END IF;
    FOR c IN SELECT t.id,coalesce(preparacao.id_projeto,v.id_projeto) projeto,t.id_tentativa FROM sgtca.tarefas_inspecao_documento t
      LEFT JOIN sgtca.tentativas_documento preparacao ON preparacao.id=t.id_tentativa LEFT JOIN public.versoes_projeto v ON v.id=t.id_versao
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

CREATE OR REPLACE FUNCTION sgtca._acao_tentativa_045(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer,p_acao text) RETURNS jsonb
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
        PERFORM sgtca._projeto_tentativa_045(p_projeto);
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
COMMIT;
