-- J01: pré-requisitos transacionais; a 038 continua fechando a criação.
BEGIN;
CREATE FUNCTION sgtca._bloquear_contexto_projeto_040(p_projeto uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM i.id FROM public.projetos_tca p
 JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
 JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
 JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
 WHERE p.id=p_projeto FOR SHARE OF i,o,c;
END $$;
ALTER FUNCTION sgtca._bloquear_contexto_projeto_040(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._bloquear_contexto_projeto_040(uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE OR REPLACE FUNCTION sgtca._validar_tema_contextual() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 IF current_user='sgtca_owner' THEN
  v_ator:=sgtca.exigir_ator();
  IF OLD.id_aluno IS DISTINCT FROM v_ator OR NEW.id_aluno IS DISTINCT FROM OLD.id_aluno
   OR OLD.status IS NULL OR OLD.status::text NOT IN ('inscrito','em_producao')
   OR NEW.status IS DISTINCT FROM OLD.status
   OR sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',OLD.id) IS NOT TRUE THEN
   RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION sgtca.alterar_tema_projeto_contextual(p_id_projeto uuid,p_tema text)
RETURNS TABLE(id uuid,tema_proposto text,status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_reg record;v_tema text;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 IF p_tema IS NULL OR p_tema ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN RAISE EXCEPTION 'TEMA_INVALIDO';END IF;
 v_tema:=btrim(regexp_replace(p_tema,'[[:space:]]+',' ','g'));
 IF char_length(v_tema) NOT BETWEEN 10 AND 300 THEN RAISE EXCEPTION 'TEMA_INVALIDO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT p.id,p.id_aluno,p.status INTO v_reg FROM public.projetos_tca p WHERE p.id=p_id_projeto FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 PERFORM sgtca._bloquear_contexto_projeto_040(p_id_projeto);
 v_ator:=sgtca.exigir_ator();
 IF v_reg.id_aluno IS DISTINCT FROM v_ator
  OR sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p_id_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 IF v_reg.status IS NULL OR v_reg.status::text NOT IN ('inscrito','em_producao') THEN RAISE EXCEPTION 'PROJETO_ESTADO_INVALIDO';END IF;
 UPDATE public.projetos_tca p SET tema_proposto=v_tema,atualizado_em=clock_timestamp() WHERE p.id=p_id_projeto;
 PERFORM sgtca._registrar_evento(v_ator,'projeto.tema_alterado','projeto',p_id_projeto,'{}'::jsonb);
 id:=p_id_projeto;tema_proposto:=v_tema;status:=v_reg.status::text;RETURN NEXT;
END $$;
CREATE OR REPLACE FUNCTION sgtca.listar_projetos_proprios(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_projeto uuid,tema text,estado text,orientador_nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_p record;v_ids uuid[]:=ARRAY[]::uuid[];
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'PROJETO_LIMITE_INVALIDO';END IF;
 FOR v_p IN SELECT p.id,p.id_professor FROM public.projetos_tca p
  WHERE p.id_aluno=v_ator AND(p_cursor IS NULL OR p.id>p_cursor) ORDER BY p.id FOR SHARE LOOP
  PERFORM sgtca._bloquear_contexto_projeto_040(v_p.id);
  PERFORM u.id FROM public.usuarios u WHERE u.id=v_p.id_professor FOR SHARE;
  v_ids:=array_append(v_ids,v_p.id);
 END LOOP;
 v_ator:=sgtca.exigir_ator();
 RETURN QUERY SELECT p.id,p.tema_proposto,p.status::text,
  CASE WHEN u.ativo IS TRUE AND u.funcao::text='professor' THEN u.nome ELSE NULL::text END
 FROM public.projetos_tca p LEFT JOIN public.usuarios u ON u.id=p.id_professor
 WHERE p.id=ANY(v_ids) AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE
 ORDER BY p.id LIMIT p_limite;
END $$;
CREATE OR REPLACE FUNCTION sgtca.resolver_projeto_proprio(p_id_projeto uuid DEFAULT NULL)
RETURNS TABLE(id uuid,id_aluno uuid,id_professor uuid,status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_p record;v_ids uuid[]:=ARRAY[]::uuid[];v_count integer;
BEGIN
 v_ator:=sgtca.exigir_ator();
 FOR v_p IN SELECT p.id FROM public.projetos_tca p WHERE p.id_aluno=v_ator
  AND(p_id_projeto IS NULL OR p.id=p_id_projeto) ORDER BY p.id FOR SHARE LOOP
  PERFORM sgtca._bloquear_contexto_projeto_040(v_p.id);v_ids:=array_append(v_ids,v_p.id);
 END LOOP;
 v_ator:=sgtca.exigir_ator();
 SELECT count(*) INTO v_count FROM public.projetos_tca p WHERE p.id=ANY(v_ids)
  AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE;
 IF v_count>1 THEN RAISE EXCEPTION 'PROJETO_CONTEXTO_AMBIGUO';END IF;
 IF v_count=0 THEN
  IF p_id_projeto IS NOT NULL OR cardinality(v_ids)>0 THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';
  ELSE RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';END IF;
 END IF;
 RETURN QUERY SELECT p.id,p.id_aluno,p.id_professor,p.status::text FROM public.projetos_tca p
 WHERE p.id=ANY(v_ids) AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE;
END $$;
CREATE FUNCTION sgtca.consultar_projeto_proprio(p_id_projeto uuid DEFAULT NULL)
RETURNS TABLE(id uuid,tema_proposto text,status text,orientador_nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_id uuid;v_professor uuid;v_ator uuid;
BEGIN
 SELECT r.id,r.id_professor INTO v_id,v_professor FROM sgtca.resolver_projeto_proprio(p_id_projeto) r;
 PERFORM u.id FROM public.usuarios u WHERE u.id=v_professor FOR SHARE;
 v_ator:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',v_id) IS NOT TRUE THEN
  RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 RETURN QUERY SELECT p.id,p.tema_proposto,p.status::text,
 CASE WHEN u.ativo IS TRUE AND u.funcao::text='professor' THEN u.nome ELSE NULL::text END
 FROM public.projetos_tca p LEFT JOIN public.usuarios u ON u.id=p.id_professor WHERE p.id=v_id;
END $$;
ALTER FUNCTION sgtca.consultar_projeto_proprio(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.consultar_projeto_proprio(uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.consultar_projeto_proprio(uuid) TO sgtca_api;
CREATE OR REPLACE FUNCTION sgtca.reservar_upload_documento(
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
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
    PERFORM 1 FROM public.projetos_tca WHERE id=p_id_projeto AND id_aluno=v_ator FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
    PERFORM sgtca._bloquear_contexto_projeto_040(p_id_projeto);
    v_ator:=sgtca.exigir_ator();
    IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p_id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
    IF NOT EXISTS(SELECT 1 FROM public.projetos_tca WHERE id=p_id_projeto AND status::text IN ('inscrito','em_producao','ajustes_requeridos')) THEN RAISE EXCEPTION 'UPLOAD_BLOQUEADO_PELO_ESTADO';END IF;
    -- Lock do projeto serializa banca, reservas e confirmação.
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento WHERE id_requisicao=p_id_requisicao FOR UPDATE;
    IF FOUND THEN
        PERFORM sgtca.exigir_ator();
        IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p_id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
        IF v_reserva.id_projeto IS DISTINCT FROM p_id_projeto OR v_reserva.id_aluno IS DISTINCT FROM v_ator
           OR v_reserva.nome_original IS DISTINCT FROM p_nome OR v_reserva.tipo_original IS DISTINCT FROM p_tipo
           OR v_reserva.tamanho_original IS DISTINCT FROM p_tamanho OR v_reserva.sha256_original IS DISTINCT FROM p_sha256 THEN
            RAISE EXCEPTION 'REQUISICAO_REUTILIZADA';
        END IF;
        IF v_reserva.estado IS NULL OR v_reserva.estado NOT IN ('reservada','confirmada') OR (v_reserva.estado='reservada' AND v_reserva.expira_em<=clock_timestamp()) THEN RAISE EXCEPTION 'RESERVA_EXPIRADA';END IF;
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
CREATE OR REPLACE FUNCTION sgtca.confirmar_upload_documento(p_id_requisicao UUID)
RETURNS public.versoes_projeto
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_reserva sgtca.reservas_upload_documento%ROWTYPE; v_versao public.versoes_projeto%ROWTYPE; v_numero INTEGER; v_projeto uuid;
BEGIN
    v_ator := sgtca.exigir_ator();
    PERFORM 1 FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE AND funcao='aluno' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
    IF p_id_requisicao IS NULL THEN RAISE EXCEPTION 'RESERVA_NAO_ENCONTRADA'; END IF;
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento WHERE id_requisicao=p_id_requisicao;
    IF NOT FOUND OR v_reserva.id_aluno IS DISTINCT FROM v_ator THEN RAISE EXCEPTION 'RESERVA_NAO_ENCONTRADA';END IF;
    v_projeto:=v_reserva.id_projeto;
    PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
    PERFORM 1 FROM public.projetos_tca WHERE id=v_projeto AND id_aluno=v_ator FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';END IF;
    PERFORM sgtca._bloquear_contexto_projeto_040(v_projeto);
    SELECT * INTO v_reserva FROM sgtca.reservas_upload_documento WHERE id_requisicao=p_id_requisicao FOR UPDATE;
    IF NOT FOUND OR v_reserva.id_projeto IS DISTINCT FROM v_projeto OR v_reserva.id_aluno IS DISTINCT FROM v_ator THEN RAISE EXCEPTION 'RESERVA_NAO_ENCONTRADA';END IF;
    v_ator:=sgtca.exigir_ator();
    IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',v_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
    IF NOT EXISTS(SELECT 1 FROM public.projetos_tca WHERE id=v_projeto AND status::text IN ('inscrito','em_producao','ajustes_requeridos')) THEN RAISE EXCEPTION 'UPLOAD_BLOQUEADO_PELO_ESTADO';END IF;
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
CREATE OR REPLACE FUNCTION sgtca._exigir_canal(p_id_projeto uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_funcao text;v_p record;v_perm text;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT id_aluno,id_professor,status INTO v_p FROM public.projetos_tca WHERE id=p_id_projeto FOR SHARE;
 IF NOT FOUND OR v_p.status IS NULL OR v_p.status::text NOT IN('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos') THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 SELECT funcao::text INTO v_funcao FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE;
 IF v_funcao='aluno' AND v_p.id_aluno=v_ator THEN v_perm:='projeto.proprio.acessar';
 ELSIF v_funcao='professor' AND v_p.id_professor=v_ator THEN v_perm:='projeto.orientado.acessar';
 ELSE RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 PERFORM sgtca._bloquear_contexto_projeto_040(p_id_projeto);
 v_ator:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(v_ator,v_perm,p_id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 RETURN v_ator;
END $$;
CREATE OR REPLACE FUNCTION sgtca.modelo_canal_mensagens(p_id_projeto uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_funcao text;v_id uuid;v_ids uuid[];
BEGIN
 v_ator:=sgtca.exigir_ator();
 SELECT funcao::text INTO v_funcao FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE;
 v_id:=p_id_projeto;
 IF v_id IS NULL THEN
  IF v_funcao IS DISTINCT FROM 'aluno' THEN RAISE EXCEPTION 'CANAL_PROJETO_OBRIGATORIO';END IF;
  -- Seleção não adquire locks de projeto em ordem inversa ao advisory da 034.
  -- Nenhum dado é retornado sem _exigir_canal revalidar o candidato escolhido.
  SELECT array_agg(q.id) INTO v_ids FROM(
   SELECT p.id FROM public.projetos_tca p WHERE p.id_aluno=v_ator
    AND p.status::text IN('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos')
    AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE
   ORDER BY p.id LIMIT 2
  ) q;
  IF COALESCE(cardinality(v_ids),0)=0 THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
  IF cardinality(v_ids)>1 THEN RAISE EXCEPTION 'CANAL_PROJETO_AMBIGUO';END IF;
  v_id:=v_ids[1];
 END IF;
 PERFORM sgtca._exigir_canal(v_id);
 RETURN jsonb_build_object('projeto',jsonb_build_object('id',v_id),
  'acoes',jsonb_build_array('listar_mensagens','confirmar_leitura','enviar_mensagem'),
  'retorno',jsonb_build_object('href',CASE WHEN v_funcao='aluno' THEN '/project?project='||v_id::text ELSE '/teacher' END,
   'rotulo',CASE WHEN v_funcao='aluno' THEN 'Voltar ao projeto' ELSE 'Voltar aos projetos' END),
  'limites',jsonb_build_object('pagina',30,'confirmacao',50,'conteudo',2000));
END $$;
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

    -- O lock mantém vínculo/perfil estáveis até o evento confirmar. A próxima
    -- requisição revalida novamente; não há autorização baseada só em UUID.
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
        WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN 'docx'
        ELSE NULL END;
    IF v_extensao IS NULL OR (p_uso='previa' AND v_extensao<>'pdf')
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
CREATE OR REPLACE FUNCTION sgtca.listar_agenda_participante(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_banca uuid,versao integer,inicio timestamptz,fim timestamptz,local text,formato text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_reg record; v_posicao text; v_autorizado boolean; v_count integer:=0;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN
  RAISE EXCEPTION 'BANCA_LIMITE_INVALIDO'; END IF;
 FOR v_reg IN SELECT b.id,b.id_projeto,b.estado,b.agenda_versao,b.agenda_inicio,
   b.agenda_fim,b.agenda_local,b.agenda_formato,p.id_aluno,p.id_professor,p.status
  FROM sgtca.bancas_projeto b JOIN public.projetos_tca p ON p.id=b.id_projeto
  WHERE b.agenda_versao>0 AND (p_cursor IS NULL OR b.id>p_cursor)
   AND (p.id_aluno=v_ator OR EXISTS(SELECT 1 FROM sgtca.membros_banca m
       WHERE m.id_banca=b.id AND m.id_usuario=v_ator))
  ORDER BY b.id FOR SHARE OF b,p
 LOOP
  PERFORM sgtca._bloquear_contexto_projeto_040(v_reg.id_projeto);
  IF v_reg.estado IS NULL OR v_reg.estado NOT IN ('preparada','enviada')
   OR (v_reg.estado='preparada' AND v_reg.status IS DISTINCT FROM 'em_producao')
   OR (v_reg.estado='enviada' AND v_reg.status IS DISTINCT FROM 'enviado_banca') THEN CONTINUE; END IF;
  v_autorizado:=false;
  IF v_reg.id_aluno=v_ator AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',v_reg.id_projeto) IS TRUE THEN v_autorizado:=true; END IF;
  SELECT m.posicao INTO v_posicao FROM sgtca.membros_banca m
   WHERE m.id_banca=v_reg.id AND m.id_usuario=v_ator FOR SHARE;
  IF FOUND THEN
   IF v_posicao='orientador' AND v_reg.id_professor=v_ator
    AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',v_reg.id_projeto) IS TRUE THEN
    v_autorizado:=true;
   ELSIF v_posicao IN ('especialista','terceiro') AND sgtca._possui_permissao(v_ator,
    'banca.atribuida.acessar',ARRAY['projeto','banca'],ARRAY[v_reg.id_projeto,v_reg.id]) IS TRUE THEN
    v_autorizado:=true;
   END IF;
  END IF;
  v_ator:=sgtca.exigir_ator();
  IF v_reg.id_aluno=v_ator OR (v_posicao='orientador' AND v_reg.id_professor=v_ator) THEN
   v_autorizado:=sgtca._possui_permissao_projeto_contextual(v_ator,CASE WHEN v_reg.id_aluno=v_ator THEN 'projeto.proprio.acessar' ELSE 'projeto.orientado.acessar' END,v_reg.id_projeto);
  END IF;
  IF v_autorizado IS NOT TRUE THEN CONTINUE; END IF;
  id_banca:=v_reg.id;versao:=v_reg.agenda_versao;inicio:=v_reg.agenda_inicio;
  fim:=v_reg.agenda_fim;local:=v_reg.agenda_local;formato:=v_reg.agenda_formato;
  RETURN NEXT;v_count:=v_count+1;EXIT WHEN v_count>=p_limite;
 END LOOP;
END $$;
COMMIT;
