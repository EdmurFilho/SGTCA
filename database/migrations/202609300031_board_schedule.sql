-- P4/P5: agenda versionada e reagendamento individual, sem liberação automática.
BEGIN;
ALTER TABLE sgtca.bancas_projeto
 ADD COLUMN agenda_versao integer NOT NULL DEFAULT 0 CHECK (agenda_versao>=0),
 ADD COLUMN agenda_inicio timestamptz,
 ADD COLUMN agenda_fim timestamptz,
 ADD COLUMN agenda_local text,
 ADD COLUMN agenda_formato text,
 ADD CONSTRAINT chk_banca_agenda CHECK (
   (agenda_versao=0 AND agenda_inicio IS NULL AND agenda_fim IS NULL
     AND agenda_local IS NULL AND agenda_formato IS NULL) OR
   (agenda_versao>0 AND agenda_inicio IS NOT NULL AND agenda_fim IS NOT NULL
     AND isfinite(agenda_inicio) AND isfinite(agenda_fim) AND agenda_inicio<agenda_fim
     AND agenda_local IS NOT NULL AND char_length(btrim(agenda_local)) BETWEEN 1 AND 300
     AND agenda_formato IS NOT NULL AND agenda_formato IN ('presencial','remoto','hibrido')));

CREATE FUNCTION sgtca.configurar_agenda_banca(
 p_id_banca uuid,p_versao_esperada integer,p_inicio timestamptz,p_fim timestamptz,
 p_local text,p_formato text,p_motivo text
) RETURNS TABLE(id_banca uuid,versao integer,inicio timestamptz,fim timestamptz,local text,formato text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto public.projetos_tca%ROWTYPE;
 v_id_projeto uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_antes jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
  RAISE EXCEPTION 'BANCA_AGENDA_ISOLAMENTO_INVALIDO'; END IF;
 IF p_id_banca IS NULL OR p_versao_esperada IS NULL OR p_versao_esperada<0
   OR p_inicio IS NULL OR p_fim IS NULL OR NOT isfinite(p_inicio) OR NOT isfinite(p_fim)
   OR p_inicio>=p_fim OR p_local IS NULL OR char_length(btrim(p_local)) NOT BETWEEN 1 AND 300
   OR p_formato IS NULL OR p_formato NOT IN ('presencial','remoto','hibrido')
   OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN
  RAISE EXCEPTION 'BANCA_AGENDA_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_id_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 -- Toda escrita da agenda serializa antes do lock de projeto das bancas.
 -- A leitura de conflito usa um novo snapshot após a espera, sob READ COMMITTED.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:banca:agenda',0));
 PERFORM pg_advisory_xact_lock(hashtextextended(v_id_projeto::text,0));
 SELECT * INTO v_projeto FROM public.projetos_tca p WHERE p.id=v_id_projeto FOR SHARE;
 IF NOT FOUND OR v_projeto.status IS NULL OR v_projeto.status NOT IN ('em_producao','enviado_banca') THEN
  RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR UPDATE;
 IF NOT FOUND OR v_banca.estado IS NULL OR v_banca.estado NOT IN ('preparada','enviada')
   OR (v_banca.estado='preparada' AND v_projeto.status IS DISTINCT FROM 'em_producao')
   OR (v_banca.estado='enviada' AND v_projeto.status IS DISTINCT FROM 'enviado_banca') THEN
  RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_id_projeto,p_id_banca]);
 IF v_banca.agenda_versao IS DISTINCT FROM p_versao_esperada THEN
  RAISE EXCEPTION 'BANCA_AGENDA_VERSAO_DIVERGENTE'; END IF;
 PERFORM 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca ORDER BY m.posicao FOR SHARE;
 PERFORM 1 FROM public.usuarios u WHERE u.id=v_projeto.id_aluno OR EXISTS
  (SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca AND m.id_usuario=u.id)
  ORDER BY u.id FOR SHARE;
 IF (SELECT count(*) FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca)<>3
   OR NOT EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca
      AND m.posicao='orientador' AND m.id_usuario=v_projeto.id_professor)
   OR NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_projeto.id_aluno AND u.ativo IS TRUE AND u.funcao::text='aluno') THEN
  RAISE EXCEPTION 'BANCA_COMPOSICAO_INVALIDA'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.membros_banca m JOIN public.usuarios u ON u.id=m.id_usuario
   WHERE m.id_banca=p_id_banca AND (u.ativo IS DISTINCT FROM TRUE
     OR u.funcao::text NOT IN ('admin','aluno','professor','avaliador'))) THEN
  RAISE EXCEPTION 'BANCA_MEMBRO_INATIVO'; END IF;
 IF sgtca._possui_permissao(v_projeto.id_professor,'projeto.orientado.acessar',
    ARRAY['projeto'],ARRAY[v_id_projeto]) IS NOT TRUE
   OR EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca
    AND m.posicao IN ('especialista','terceiro') AND sgtca._possui_permissao(m.id_usuario,
    'banca.atribuida.acessar',ARRAY['projeto','banca'],ARRAY[v_id_projeto,p_id_banca]) IS NOT TRUE) THEN
  RAISE EXCEPTION 'BANCA_MEMBRO_NAO_HABILITADO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.bancas_projeto b JOIN public.projetos_tca p ON p.id=b.id_projeto
   WHERE b.id<>p_id_banca AND b.agenda_inicio<p_fim AND p_inicio<b.agenda_fim
   AND EXISTS(SELECT 1 FROM
     (SELECT v_projeto.id_aluno AS id_usuario UNION
      SELECT a.id_usuario FROM sgtca.membros_banca a WHERE a.id_banca=p_id_banca) atuais
     JOIN
     (SELECT p.id_aluno AS id_usuario UNION
      SELECT c.id_usuario FROM sgtca.membros_banca c WHERE c.id_banca=b.id) outros
     USING(id_usuario))) THEN
  RAISE EXCEPTION 'BANCA_AGENDA_CONFLITO'; END IF;
 v_antes:=jsonb_build_object('versao',v_banca.agenda_versao,'inicio',v_banca.agenda_inicio,
  'fim',v_banca.agenda_fim,'local',v_banca.agenda_local,'formato',v_banca.agenda_formato,
  'avaliacao_liberada',v_banca.avaliacao_liberada,'avaliacao_inicio',v_banca.avaliacao_inicio,
  'avaliacao_fim',v_banca.avaliacao_fim);
 UPDATE sgtca.bancas_projeto b SET agenda_versao=b.agenda_versao+1,
  agenda_inicio=p_inicio,agenda_fim=p_fim,agenda_local=btrim(p_local),agenda_formato=p_formato,
  avaliacao_liberada=false,
  avaliacao_inicio=CASE WHEN b.estado='enviada' THEN p_inicio ELSE b.avaliacao_inicio END,
  avaliacao_fim=CASE WHEN b.estado='enviada' THEN p_fim ELSE b.avaliacao_fim END
  WHERE b.id=p_id_banca RETURNING * INTO v_banca;
 PERFORM sgtca._registrar_evento(v_ator,'banca.agenda_configurada','banca',p_id_banca,
  jsonb_build_object('anterior',v_antes,'novo',jsonb_build_object('versao',v_banca.agenda_versao,
   'inicio',p_inicio,'fim',p_fim,'local',btrim(p_local),'formato',p_formato,
   'avaliacao_liberada',v_banca.avaliacao_liberada,'avaliacao_inicio',v_banca.avaliacao_inicio,
   'avaliacao_fim',v_banca.avaliacao_fim),'motivo',btrim(p_motivo)));
 RETURN QUERY SELECT p_id_banca,v_banca.agenda_versao,v_banca.agenda_inicio,
  v_banca.agenda_fim,v_banca.agenda_local,v_banca.agenda_formato;
END $$;

CREATE FUNCTION sgtca.consultar_agenda_gestao_banca(p_id_banca uuid)
RETURNS TABLE(id_banca uuid,versao integer,inicio timestamptz,fim timestamptz,local text,formato text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto uuid;
BEGIN
 PERFORM sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'BANCA_AGENDA_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 RETURN QUERY SELECT b.id,b.agenda_versao,b.agenda_inicio,b.agenda_fim,b.agenda_local,b.agenda_formato
  FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR SHARE;
END $$;
ALTER FUNCTION sgtca.configurar_agenda_banca(uuid,integer,timestamptz,timestamptz,text,text,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_agenda_gestao_banca(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.configurar_agenda_banca(uuid,integer,timestamptz,timestamptz,text,text,text),
 sgtca.consultar_agenda_gestao_banca(uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.configurar_agenda_banca(uuid,integer,timestamptz,timestamptz,text,text,text),
 sgtca.consultar_agenda_gestao_banca(uuid) TO sgtca_api;

-- Envio usa o lock de projeto da fundação. Não adquire o lock global aqui:
-- a composição não muda e a transição não cria/modifica agenda ou conflitos.
CREATE FUNCTION sgtca._transportar_agenda_ao_enviar_banca()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.estado='preparada' AND NEW.estado='enviada' AND NEW.agenda_versao>0 THEN
  NEW.avaliacao_inicio:=NEW.agenda_inicio;
  NEW.avaliacao_fim:=NEW.agenda_fim;
  NEW.avaliacao_liberada:=false;
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._transportar_agenda_ao_enviar_banca() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._transportar_agenda_ao_enviar_banca()
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER banca_transportar_agenda BEFORE UPDATE ON sgtca.bancas_projeto
 FOR EACH ROW EXECUTE FUNCTION sgtca._transportar_agenda_ao_enviar_banca();
COMMIT;
