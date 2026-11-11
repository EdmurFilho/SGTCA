-- J03/J04: fase pós-banca e versão final (decisões do usuário, 07–08/11/2026).
-- 1) A coordenação registra a aprovação na tela de resultado, só depois de liberar a nota ao aluno e sem reprovação/
--    revogação registrada. O projeto passa de "enviado_banca" para "ajustes_requeridos" (ajustes pós-banca): o aluno
--    volta a enviar versões pelo fluxo normal (inspeção, pareceres, mensagens).
-- 2) O orientador do projeto ou a coordenação confirma a versão final (PDF aprovado pela inspeção) e o projeto fica
--    "aprovado". Depois disso o projeto não aceita novos envios (o gate já exige inscrito/em_producao/ajustes).
-- O resultado da banca fica fechado a partir do registro da aprovação (a gestão exige "enviado_banca").
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._resultado_banca(uuid,boolean)') IS NULL OR to_regclass('sgtca.resultados_banca') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE TABLE sgtca.conclusoes_projeto (
 id_projeto uuid PRIMARY KEY REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_banca uuid NOT NULL UNIQUE REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 aprovacao_registrada_em timestamptz NOT NULL,
 aprovacao_registrada_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 motivo_aprovacao text NOT NULL CHECK (char_length(btrim(motivo_aprovacao)) BETWEEN 10 AND 1000),
 id_versao_final uuid REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
 versao_final_confirmada_em timestamptz,
 versao_final_confirmada_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 CHECK ((id_versao_final IS NULL)=(versao_final_confirmada_em IS NULL) AND (id_versao_final IS NULL)=(versao_final_confirmada_por IS NULL))
);
ALTER TABLE sgtca.conclusoes_projeto OWNER TO sgtca_owner;
ALTER TABLE sgtca.conclusoes_projeto ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.conclusoes_projeto FORCE ROW LEVEL SECURITY;
CREATE POLICY conclusoes_projeto_owner ON sgtca.conclusoes_projeto FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.conclusoes_projeto FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

-- A aprovação não muda; a versão final é definida uma vez e não muda; nada é apagado.
CREATE FUNCTION sgtca._conclusao_projeto_guarda() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CONCLUSAO_IMUTAVEL'; END IF;
 IF (NEW.id_projeto,NEW.id_banca,NEW.aprovacao_registrada_em,NEW.aprovacao_registrada_por,NEW.motivo_aprovacao)
  IS DISTINCT FROM (OLD.id_projeto,OLD.id_banca,OLD.aprovacao_registrada_em,OLD.aprovacao_registrada_por,OLD.motivo_aprovacao)
  OR OLD.id_versao_final IS NOT NULL THEN RAISE EXCEPTION 'CONCLUSAO_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER conclusao_projeto_guarda BEFORE UPDATE OR DELETE ON sgtca.conclusoes_projeto FOR EACH ROW EXECUTE FUNCTION sgtca._conclusao_projeto_guarda();
CREATE FUNCTION sgtca._conclusao_projeto_sem_truncate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'CONCLUSAO_IMUTAVEL'; END $$;
CREATE TRIGGER conclusao_projeto_sem_truncate BEFORE TRUNCATE ON sgtca.conclusoes_projeto FOR EACH STATEMENT EXECUTE FUNCTION sgtca._conclusao_projeto_sem_truncate();

-- Avisos ao aluno: só estes dois títulos, link /project e chave determinística por projeto.
CREATE POLICY sgtca_owner_aviso_conclusao_061 ON public.notificacoes FOR INSERT TO sgtca_owner
 WITH CHECK(tipo='sistema' AND link='/project' AND titulo IN ('Aprovação registrada','TCA aprovado')
   AND chave_dedup ~ '^conclusao:[0-9a-f-]{36}:(aprovacao|final)$');

CREATE FUNCTION sgtca._estado_conclusao_projeto(p_id_projeto uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('estado_projeto',p.status::text,
  'aprovacao_registrada_em',c.aprovacao_registrada_em,'id_versao_final',c.id_versao_final,
  'versao_final_numero',(SELECT v.numero_versao FROM public.versoes_projeto v WHERE v.id=c.id_versao_final),
  'versao_final_confirmada_em',c.versao_final_confirmada_em)
 FROM public.projetos_tca p LEFT JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id WHERE p.id=p_id_projeto $$;

-- (1) Coordenação: registrar aprovação e abrir os ajustes pós-banca.
CREATE FUNCTION sgtca.registrar_aprovacao_banca(p_id_banca uuid,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_r sgtca.resultados_banca; v_res jsonb; v_aluno uuid; v_agora timestamptz:=clock_timestamp();
BEGIN
 IF p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'AVALIACAO_MOTIVO_OBRIGATORIO'; END IF;
 v_banca:=sgtca._exigir_gestao_avaliacao(p_id_banca,true);
 v_ator:=sgtca.exigir_ator();
 SELECT * INTO v_r FROM sgtca.resultados_banca r WHERE r.id_banca=p_id_banca FOR UPDATE;
 IF v_r.id_banca IS NULL OR v_r.liberado_aluno IS NOT TRUE THEN RAISE EXCEPTION 'CONCLUSAO_RESULTADO_NAO_LIBERADO'; END IF;
 IF v_r.situacao IS NOT NULL THEN RAISE EXCEPTION 'CONCLUSAO_SITUACAO_REGISTRADA'; END IF;
 v_res:=sgtca._resultado_banca(p_id_banca,false);
 IF v_res->>'nota_final' IS NULL THEN RAISE EXCEPTION 'CONCLUSAO_SEM_NOTA_FINAL'; END IF;
 -- Nada da fase pós-banca antes do dia agendado da banca (data de São Paulo): o orientador não pode inferir o resultado.
 IF v_banca.agenda_inicio IS NULL OR (v_banca.agenda_inicio AT TIME ZONE 'America/Sao_Paulo')::date>(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date THEN
  RAISE EXCEPTION 'CONCLUSAO_ANTES_DA_BANCA'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.conclusoes_projeto c WHERE c.id_projeto=v_banca.id_projeto) THEN RAISE EXCEPTION 'CONCLUSAO_JA_REGISTRADA'; END IF;
 INSERT INTO sgtca.conclusoes_projeto(id_projeto,id_banca,aprovacao_registrada_em,aprovacao_registrada_por,motivo_aprovacao)
  VALUES(v_banca.id_projeto,p_id_banca,v_agora,v_ator,btrim(p_motivo));
 UPDATE public.projetos_tca SET status='ajustes_requeridos',atualizado_em=v_agora WHERE id=v_banca.id_projeto RETURNING id_aluno INTO v_aluno;
 PERFORM sgtca._registrar_evento(v_ator,'banca.aprovacao_registrada','banca',p_id_banca,
  jsonb_build_object('id_projeto',v_banca.id_projeto,'motivo',btrim(p_motivo)));
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT u.id,'sistema','Aprovação registrada','A coordenação registrou a aprovação da banca. Envie a versão corrigida do seu TCA pelo painel do projeto.','/project',
  'conclusao:'||v_banca.id_projeto::text||':aprovacao'
 FROM public.usuarios u WHERE u.id=v_aluno AND u.ativo IS TRUE ON CONFLICT DO NOTHING;
 RETURN sgtca._estado_conclusao_projeto(v_banca.id_projeto);
END $$;

-- Candidatas à versão final: PDFs prontos e aprovados pela inspeção (mais recentes primeiro).
CREATE FUNCTION sgtca._exigir_confirmacao_final(p_id_projeto uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p record; v_banca uuid; v_coord boolean;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'CONCLUSAO_NAO_AUTORIZADA'; END IF;
 -- Autoriza antes de qualquer trava (leitura sem lock), depois trava e confere de novo.
 SELECT p.id,p.id_professor INTO v_p FROM public.projetos_tca p WHERE p.id=p_id_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONCLUSAO_NAO_AUTORIZADA'; END IF;
 SELECT c.id_banca INTO v_banca FROM sgtca.conclusoes_projeto c WHERE c.id_projeto=p_id_projeto;
 v_coord:=v_banca IS NOT NULL AND sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['projeto','banca'],ARRAY[p_id_projeto,v_banca]) IS TRUE;
 IF NOT (v_coord OR (v_p.id_professor=v_ator AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_id_projeto) IS TRUE)) THEN
  RAISE EXCEPTION 'CONCLUSAO_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT p.id,p.id_professor,p.status::text AS status INTO v_p FROM public.projetos_tca p WHERE p.id=p_id_projeto FOR UPDATE;
 IF NOT v_coord AND v_p.id_professor IS DISTINCT FROM v_ator THEN RAISE EXCEPTION 'CONCLUSAO_NAO_AUTORIZADA'; END IF;
 IF v_banca IS NULL OR v_p.status<>'ajustes_requeridos' THEN RAISE EXCEPTION 'CONCLUSAO_ESTADO_INVALIDO'; END IF;
 RETURN v_ator;
END $$;

CREATE FUNCTION sgtca.listar_candidatas_versao_final(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_aprov timestamptz;
BEGIN
 PERFORM sgtca._exigir_confirmacao_final(p_id_projeto);
 SELECT aprovacao_registrada_em INTO v_aprov FROM sgtca.conclusoes_projeto WHERE id_projeto=p_id_projeto;
 RETURN jsonb_build_object('id_projeto',p_id_projeto,'aprovacao_registrada_em',v_aprov,'versoes',COALESCE((
  SELECT jsonb_agg(jsonb_build_object('id',v.id,'numero_versao',v.numero_versao,'nome_original',v.nome_original,'criado_em',v.criado_em,
   'pos_banca',v.criado_em>v_aprov) ORDER BY v.numero_versao DESC)
  FROM public.versoes_projeto v WHERE v.id_projeto=p_id_projeto AND v.estado='pronto' AND v.inspecao_estado='aprovado'
   AND v.tipo_original='application/pdf'),'[]'::jsonb));
END $$;

-- (2) Orientador ou coordenação: confirmar a versão final → projeto aprovado.
CREATE FUNCTION sgtca.confirmar_versao_final(p_id_projeto uuid,p_id_versao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_aluno uuid; v_numero integer; v_agora timestamptz:=clock_timestamp();
BEGIN
 v_ator:=sgtca._exigir_confirmacao_final(p_id_projeto);
 IF p_id_versao IS NULL THEN RAISE EXCEPTION 'CONCLUSAO_VERSAO_INVALIDA'; END IF;
 SELECT v.numero_versao INTO v_numero FROM public.versoes_projeto v WHERE v.id=p_id_versao AND v.id_projeto=p_id_projeto
  AND v.estado='pronto' AND v.inspecao_estado='aprovado' AND v.tipo_original='application/pdf' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONCLUSAO_VERSAO_INVALIDA'; END IF;
 -- Envio ainda em processamento não pode ficar para trás sem decisão.
 IF EXISTS(SELECT 1 FROM public.versoes_projeto v WHERE v.id_projeto=p_id_projeto AND v.estado IN ('quarentena','aguardando_conversao','processando'))
  OR EXISTS(SELECT 1 FROM sgtca.tentativas_documento t WHERE t.id_projeto=p_id_projeto AND t.estado IN ('recebendo','quarentena','pronta_previa') AND t.expira_em>clock_timestamp())
  THEN RAISE EXCEPTION 'CONCLUSAO_ENVIO_EM_ANDAMENTO'; END IF;
 UPDATE sgtca.conclusoes_projeto SET id_versao_final=p_id_versao,versao_final_confirmada_em=v_agora,versao_final_confirmada_por=v_ator WHERE id_projeto=p_id_projeto;
 UPDATE public.projetos_tca SET status='aprovado',atualizado_em=v_agora WHERE id=p_id_projeto RETURNING id_aluno INTO v_aluno;
 PERFORM sgtca._registrar_evento(v_ator,'projeto.versao_final_confirmada','projeto',p_id_projeto,
  jsonb_build_object('id_versao',p_id_versao,'numero_versao',v_numero));
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT u.id,'sistema','TCA aprovado','A versão final do seu TCA foi confirmada (versão '||v_numero||').','/project','conclusao:'||p_id_projeto::text||':final'
 FROM public.usuarios u WHERE u.id=v_aluno AND u.ativo IS TRUE ON CONFLICT DO NOTHING;
 RETURN sgtca._estado_conclusao_projeto(p_id_projeto);
END $$;

-- Resultado (corpo da 053 + estado de conclusão): coordenação e orientador veem a fase pós-banca.
CREATE OR REPLACE FUNCTION sgtca.consultar_resultado_banca(p_id_banca uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_prof uuid; v_r sgtca.resultados_banca; v_coord boolean; v_dia timestamptz;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 SELECT p.id_professor INTO v_prof FROM public.projetos_tca p WHERE p.id=v_projeto;
 v_coord:=sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]) IS TRUE;
 IF NOT v_coord AND NOT (v_prof=v_ator AND sgtca._possui_permissao(v_ator,'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[v_projeto]) IS TRUE) THEN
  RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 IF NOT v_coord THEN
  SELECT b.agenda_inicio INTO v_dia FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
  IF v_dia IS NULL OR (v_dia AT TIME ZONE 'America/Sao_Paulo')::date>(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date THEN
   RETURN jsonb_build_object('disponivel',false,'data_banca',v_dia,'pode_gerenciar',false);
  END IF;
 END IF;
 SELECT * INTO v_r FROM sgtca.resultados_banca r WHERE r.id_banca=p_id_banca;
 RETURN jsonb_build_object('disponivel',true)||sgtca._resultado_banca(p_id_banca,true)||jsonb_build_object('liberado_aluno',COALESCE(v_r.liberado_aluno,false),'liberado_em',v_r.liberado_em,
  'situacao',v_r.situacao,'situacao_motivo',CASE WHEN v_coord THEN v_r.situacao_motivo END,'situacao_em',v_r.situacao_em,
  'pode_gerenciar',v_coord AND EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=v_projeto AND p.status='enviado_banca'),
  'id_projeto',v_projeto,'conclusao',sgtca._estado_conclusao_projeto(v_projeto),'pode_registrar_aprovacao',v_coord,
  'pode_confirmar_final',v_coord OR v_prof=v_ator);
END $$;

-- Aluno: o resultado liberado traz também a fase (para a tela "Meu TCA").
CREATE OR REPLACE FUNCTION sgtca.consultar_meu_resultado_banca(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca uuid; v_r sgtca.resultados_banca; v_res jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL OR NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=p_id_projeto AND p.id_aluno=v_ator) THEN
  RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT b.id INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id_projeto=p_id_projeto;
 SELECT * INTO v_r FROM sgtca.resultados_banca r WHERE r.id_banca=v_banca;
 IF v_banca IS NULL OR v_r.liberado_aluno IS NOT TRUE THEN RETURN jsonb_build_object('liberado',false); END IF;
 v_res:=sgtca._resultado_banca(v_banca,false);
 RETURN jsonb_build_object('liberado',true,'liberado_em',v_r.liberado_em,'nota_final',v_res->'nota_final','nota_maxima',v_res->'nota_maxima',
  'casas_decimais',v_res->'casas_decimais','situacao',v_r.situacao,'conclusao',sgtca._estado_conclusao_projeto(p_id_projeto));
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._conclusao_projeto_guarda()','sgtca._conclusao_projeto_sem_truncate()','sgtca._estado_conclusao_projeto(uuid)',
  'sgtca.registrar_aprovacao_banca(uuid,text)','sgtca._exigir_confirmacao_final(uuid)','sgtca.listar_candidatas_versao_final(uuid)',
  'sgtca.confirmar_versao_final(uuid,uuid)','sgtca.consultar_resultado_banca(uuid)','sgtca.consultar_meu_resultado_banca(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.registrar_aprovacao_banca(uuid,text),sgtca.listar_candidatas_versao_final(uuid),sgtca.confirmar_versao_final(uuid,uuid),
 sgtca.consultar_resultado_banca(uuid),sgtca.consultar_meu_resultado_banca(uuid) TO sgtca_api;
COMMIT;
