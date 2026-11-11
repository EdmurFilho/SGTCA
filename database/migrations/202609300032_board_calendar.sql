-- P4/P5: calendário próprio, sem concessão de acesso ao documento ou notas.
BEGIN;
CREATE FUNCTION sgtca.listar_agenda_participante(p_limite integer,p_cursor uuid)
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
  IF v_reg.estado IS NULL OR v_reg.estado NOT IN ('preparada','enviada')
   OR (v_reg.estado='preparada' AND v_reg.status IS DISTINCT FROM 'em_producao')
   OR (v_reg.estado='enviada' AND v_reg.status IS DISTINCT FROM 'enviado_banca') THEN CONTINUE; END IF;
  v_autorizado:=false;
  IF v_reg.id_aluno=v_ator AND sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',
   ARRAY['projeto'],ARRAY[v_reg.id_projeto]) IS TRUE THEN v_autorizado:=true; END IF;
  SELECT m.posicao INTO v_posicao FROM sgtca.membros_banca m
   WHERE m.id_banca=v_reg.id AND m.id_usuario=v_ator FOR SHARE;
  IF FOUND THEN
   IF v_posicao='orientador' AND v_reg.id_professor=v_ator
    AND sgtca._possui_permissao(v_ator,'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[v_reg.id_projeto]) IS TRUE THEN
    v_autorizado:=true;
   ELSIF v_posicao IN ('especialista','terceiro') AND sgtca._possui_permissao(v_ator,
    'banca.atribuida.acessar',ARRAY['projeto','banca'],ARRAY[v_reg.id_projeto,v_reg.id]) IS TRUE THEN
    v_autorizado:=true;
   END IF;
  END IF;
  IF v_autorizado IS NOT TRUE THEN CONTINUE; END IF;
  id_banca:=v_reg.id;versao:=v_reg.agenda_versao;inicio:=v_reg.agenda_inicio;
  fim:=v_reg.agenda_fim;local:=v_reg.agenda_local;formato:=v_reg.agenda_formato;
  RETURN NEXT;v_count:=v_count+1;EXIT WHEN v_count>=p_limite;
 END LOOP;
END $$;
ALTER FUNCTION sgtca.listar_agenda_participante(integer,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_agenda_participante(integer,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.listar_agenda_participante(integer,uuid) TO sgtca_api;

-- Somente INSERT nas sete colunas usadas, sem SELECT/UPDATE/DELETE nem acesso da API.
GRANT INSERT(id,id_usuario,tipo,titulo,corpo,link,chave_dedup) ON public.notificacoes TO sgtca_owner;
CREATE POLICY sgtca_owner_aviso_agenda ON public.notificacoes FOR INSERT TO sgtca_owner
 WITH CHECK(tipo='sistema' AND link='/calendar'
   AND titulo IN ('Apresentação agendada','Apresentação reagendada')
   AND chave_dedup ~ '^[0-9a-f-]{36}:agenda:[1-9][0-9]*$');
CREATE FUNCTION sgtca._notificar_agenda_banca()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_aluno uuid;v_corpo text;
BEGIN
 IF NEW.agenda_versao<=OLD.agenda_versao THEN RETURN NEW; END IF;
 SELECT p.id_aluno INTO v_aluno FROM public.projetos_tca p WHERE p.id=NEW.id_projeto FOR SHARE;
 PERFORM 1 FROM sgtca.membros_banca m WHERE m.id_banca=NEW.id ORDER BY m.posicao FOR SHARE;
 PERFORM 1 FROM public.usuarios u WHERE u.id=v_aluno OR EXISTS
  (SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=NEW.id AND m.id_usuario=u.id)
  ORDER BY u.id FOR SHARE;
 v_corpo:='Novo horário (UTC): '||to_char(NEW.agenda_inicio AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
  ||' até '||to_char(NEW.agenda_fim AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')||'.';
 IF OLD.agenda_versao>0 THEN
  v_corpo:='Horário anterior (UTC): '||to_char(OLD.agenda_inicio AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')
   ||' até '||to_char(OLD.agenda_fim AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')||'. '||v_corpo;
 END IF;
 INSERT INTO public.notificacoes(id,id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT gen_random_uuid(),u.id,'sistema',CASE WHEN OLD.agenda_versao=0
  THEN 'Apresentação agendada' ELSE 'Apresentação reagendada' END,v_corpo,'/calendar',
  NEW.id::text||':agenda:'||NEW.agenda_versao::text
 FROM public.usuarios u WHERE u.ativo IS TRUE
  AND u.funcao::text IN ('admin','aluno','professor','avaliador')
  AND (u.id=v_aluno OR EXISTS(SELECT 1 FROM sgtca.membros_banca m
    WHERE m.id_banca=NEW.id AND m.id_usuario=u.id))
 ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._notificar_agenda_banca() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._notificar_agenda_banca()
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER banca_notificar_agenda AFTER UPDATE ON sgtca.bancas_projeto
 FOR EACH ROW EXECUTE FUNCTION sgtca._notificar_agenda_banca();
COMMIT;
