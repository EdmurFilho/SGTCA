BEGIN;

-- 123 (R6-F): o DOCX so vira versao oficial se o proprio aluno abriu a previa do PDF convertido.
-- Decisao do dono (28/11): o aluno ve o PDF convertido antes de confirmar. A R6-C garantiu isso na tela; aqui a
-- garantia passa a valer no banco, para qualquer cliente da API.
--
-- Como: a confirmacao (_acao_tentativa_045, corpo vigente da 051, chamada por confirmar_tentativa_conferida da 075)
-- exige, para tentativa DOCX, um evento documento.preparacao_previa_v2 do mesmo aluno, para a mesma tentativa, com
-- artefato pdf_derivado e registrado depois de execucoes_conversao_documento.aprovada_em. Sem isso: TENTATIVA_PREVIA_NAO_VISTA.
-- Sem tabela, coluna ou evento novo. autorizar_previa_tentativa_v2 (051) nao muda. A confirmacao de PDF nao muda.
-- Repeticao de pedido ja gravado continua devolvendo o resultado gravado (replay) antes desta conferencia.
-- O resto do corpo e identico ao da 051: lista de conferencia (075), idempotencia, evidencia de quarentena/ClamAV,
-- prazo de 24 h (expira_em), limite de versoes, duplicidade e auditoria.

DO $$ BEGIN
 IF to_regprocedure('sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[])') IS NULL
  OR to_regprocedure('sgtca.autorizar_previa_tentativa_v2(uuid,uuid)') IS NULL
  OR to_regclass('sgtca.execucoes_conversao_documento') IS NULL THEN
  RAISE EXCEPTION 'MIGRACAO_123_PRE_REQUISITO_AUSENTE';
 END IF;
END $$;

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
            -- 123: o proprio aluno precisa ter aberto a previa do PDF convertido DEPOIS de a conversao ficar pronta.
            -- O evento e gravado por autorizar_previa_tentativa_v2 (051) em eventos_auditoria, que so aceita insercao.
            IF NOT EXISTS(SELECT 1 FROM sgtca.eventos_auditoria ev
                WHERE ev.id_recurso=p.id AND ev.recurso='tentativa_documento' AND ev.acao='documento.preparacao_previa_v2'
                  AND ev.ator_tipo='usuario' AND ev.id_ator=a AND ev.metadados->>'artefato'='pdf_derivado'
                  AND ev.ocorrido_em>e.aprovada_em)
              THEN RAISE EXCEPTION 'TENTATIVA_PREVIA_NAO_VISTA'; END IF;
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

-- Pela busca: eventos_auditoria ja tem idx_eventos_auditoria_id_recurso (id_recurso, ocorrido_em DESC) da 068.
-- Dono e permissoes como na 045/051: so sgtca_owner; os clientes chegam pela 075 (confirmar_tentativa_conferida).
ALTER FUNCTION sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)
  FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

COMMIT;
