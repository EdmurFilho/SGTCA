-- K01: início coordenado da produção. Fecha a lacuna inscrito -> em_producao
-- (exigida por enviar_banca_com_versao, 024). A coordenação confirma, depois de
-- encerrada a campanha, todos os projetos de uma vez (lote); inscrições
-- posteriores ao lote são exceções individuais, com justificativa e auditoria.
BEGIN;
DO $$ BEGIN
 IF to_regprocedure('sgtca.enviar_banca_com_versao(uuid,uuid)') IS NULL
 OR to_regprocedure('sgtca.inscrever_em_campanha(uuid,uuid,uuid)') IS NULL
 OR to_regprocedure('sgtca._impedir_alteracao_auditoria()') IS NULL
 OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

INSERT INTO sgtca.permissoes(codigo,descricao) VALUES
 ('projeto.producao.liberar','Confirmar, em lote, o início da produção dos projetos de uma campanha encerrada.'),
 ('projeto.producao.liberar_excecao','Confirmar individualmente o início da produção de projeto inscrito após o lote da campanha.')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES
 ('coordenacao','projeto.producao.liberar'),
 ('coordenacao','projeto.producao.liberar_excecao')
ON CONFLICT DO NOTHING;

-- Registros imutáveis: uma liberação em lote por campanha e uma exceção por projeto.
CREATE TABLE sgtca.liberacoes_producao_campanha (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_campanha uuid NOT NULL UNIQUE REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 confirmada_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 confirmada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 requisicao uuid NOT NULL,
 quantidade integer NOT NULL CHECK (quantidade>=0),
 quantidade_esperada integer NOT NULL CHECK (quantidade_esperada>=0),
 -- Projetos que entraram no lote; distingue exceção legítima de projeto omitido.
 projetos uuid[] NOT NULL,
 UNIQUE (confirmada_por,requisicao),
 CHECK (quantidade=quantidade_esperada AND quantidade=cardinality(projetos))
);
CREATE TABLE sgtca.liberacoes_producao_excecao (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_projeto uuid NOT NULL UNIQUE REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 confirmada_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 confirmada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 requisicao uuid NOT NULL,
 justificativa text NOT NULL,
 UNIQUE (confirmada_por,requisicao),
 CHECK (justificativa=btrim(justificativa) AND char_length(justificativa) BETWEEN 10 AND 500)
);
CREATE TRIGGER liberacoes_producao_campanha_append_only BEFORE UPDATE OR DELETE ON sgtca.liberacoes_producao_campanha
 FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER liberacoes_producao_campanha_append_only_truncate BEFORE TRUNCATE ON sgtca.liberacoes_producao_campanha
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER liberacoes_producao_excecao_append_only BEFORE UPDATE OR DELETE ON sgtca.liberacoes_producao_excecao
 FOR EACH ROW EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();
CREATE TRIGGER liberacoes_producao_excecao_append_only_truncate BEFORE TRUNCATE ON sgtca.liberacoes_producao_excecao
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_alteracao_auditoria();

-- Defesa: nenhum lote existe sem o estado final gravado na campanha.
CREATE FUNCTION sgtca._exigir_campanha_encerrada_048() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM sgtca.campanhas_academicas c WHERE c.id=NEW.id_campanha AND c.legado IS FALSE AND c.estado='encerrada')
 THEN RAISE EXCEPTION 'PRODUCAO_CAMPANHA_NAO_ENCERRADA'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER liberacoes_producao_campanha_encerrada BEFORE INSERT ON sgtca.liberacoes_producao_campanha
 FOR EACH ROW EXECUTE FUNCTION sgtca._exigir_campanha_encerrada_048();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['liberacoes_producao_campanha','liberacoes_producao_excecao'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY owner_select ON sgtca.%I FOR SELECT TO sgtca_owner USING (true)',t);
  EXECUTE format('CREATE POLICY owner_insert ON sgtca.%I FOR INSERT TO sgtca_owner WITH CHECK (true)',t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',t);
 END LOOP;
END $$;

-- Contagens sem dados pessoais. O chamador já autorizou e travou a campanha.
CREATE FUNCTION sgtca._contagens_producao_048(p_id_campanha uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'elegiveis',count(*) FILTER (WHERE p.status::text='inscrito'),
  'sem_tema',count(*) FILTER (WHERE p.status::text='inscrito' AND (p.tema_proposto IS NULL OR btrim(p.tema_proposto)='')),
  'em_outros_estados',count(*) FILTER (WHERE p.status::text<>'inscrito'),
  'orientador_inativo',count(*) FILTER (WHERE p.status::text='inscrito' AND po.ativo IS NOT TRUE),
  'aluno_inativo',count(*) FILTER (WHERE p.status::text='inscrito' AND pa.ativo IS NOT TRUE),
  'inscricoes_sem_projeto',(SELECT count(*) FROM sgtca.inscricoes_campanhas i2
    WHERE i2.id_campanha=p_id_campanha AND i2.estado='confirmada'
    AND NOT EXISTS(SELECT 1 FROM public.projetos_tca p2 WHERE p2.id_inscricao_campanha=i2.id)))
 FROM sgtca.inscricoes_campanhas i
 JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id
 LEFT JOIN public.usuarios po ON po.id=p.id_professor
 LEFT JOIN public.usuarios pa ON pa.id=p.id_aluno
 WHERE i.id_campanha=p_id_campanha AND i.estado='confirmada';
$$;

CREATE FUNCTION sgtca.previa_inicio_producao_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas%ROWTYPE; v_l sgtca.liberacoes_producao_campanha%ROWTYPE;
 v_estado text; v_n jsonb; v_agora timestamptz;
BEGIN
 IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'PRODUCAO_PARAMETROS_INVALIDOS'; END IF;
 v_ator:=sgtca.exigir_ator();
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
 IF NOT FOUND THEN
  -- Campanha inexistente não pode ser sondada por quem não tem permissão global.
  IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar') IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE
 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 v_agora:=clock_timestamp();
 v_estado:=sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora);
 SELECT * INTO v_l FROM sgtca.liberacoes_producao_campanha WHERE id_campanha=v_c.id;
 v_n:=sgtca._contagens_producao_048(v_c.id);
 RETURN jsonb_build_object('id_campanha',v_c.id,'estado',v_estado,
  'lote',CASE WHEN v_l.id IS NULL THEN NULL ELSE jsonb_build_object('confirmada_em',v_l.confirmada_em,'quantidade',v_l.quantidade) END,
  'contagens',v_n,
  'pode_iniciar',(v_estado='encerrada' AND v_l.id IS NULL AND (v_n->>'inscricoes_sem_projeto')::integer=0
   AND (v_n->>'orientador_inativo')::integer=0 AND (v_n->>'aluno_inativo')::integer=0),
  'agora_servidor',v_agora);
END $$;

CREATE FUNCTION sgtca.iniciar_producao_campanha(p_id_campanha uuid,p_requisicao uuid,p_quantidade_esperada integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas%ROWTYPE; v_l sgtca.liberacoes_producao_campanha%ROWTYPE;
 v_ids uuid[]; v_n integer; v_agora timestamptz; v_linhas integer;
BEGIN
 IF p_id_campanha IS NULL OR p_requisicao IS NULL OR p_quantidade_esperada IS NULL OR p_quantidade_esperada<0
 THEN RAISE EXCEPTION 'PRODUCAO_PARAMETROS_INVALIDOS'; END IF;
 v_ator:=sgtca.exigir_ator();
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
 IF NOT FOUND THEN
  IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar') IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE
 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 -- Ordem de locks: ator (exigir_ator) -> advisory da campanha -> campanha -> lote -> projetos por id.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:producao:campanha:'||v_c.id::text,0));
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 -- A espera pelos locks pode ter durado; a autorização é reavaliada com o relógio atual.
 IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE
 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 SELECT * INTO v_l FROM sgtca.liberacoes_producao_campanha WHERE id_campanha=v_c.id OR (confirmada_por=v_ator AND requisicao=p_requisicao)
  ORDER BY (id_campanha=v_c.id) DESC LIMIT 1;
 IF FOUND THEN
  IF v_l.id_campanha IS DISTINCT FROM v_c.id THEN RAISE EXCEPTION 'PRODUCAO_REQUISICAO_REUTILIZADA'; END IF;
  IF v_l.confirmada_por IS DISTINCT FROM v_ator OR v_l.requisicao IS DISTINCT FROM p_requisicao THEN
   RAISE EXCEPTION 'PRODUCAO_JA_LIBERADA'; END IF;
  IF v_l.quantidade_esperada IS DISTINCT FROM p_quantidade_esperada THEN RAISE EXCEPTION 'PRODUCAO_REQUISICAO_REUTILIZADA'; END IF;
  RETURN jsonb_build_object('id_campanha',v_c.id,'quantidade',v_l.quantidade,'confirmada_em',v_l.confirmada_em,
   'replay',true,'agora_servidor',clock_timestamp());
 END IF;

 v_agora:=clock_timestamp();
 IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IS DISTINCT FROM 'encerrada'
 THEN RAISE EXCEPTION 'PRODUCAO_CAMPANHA_NAO_ENCERRADA'; END IF;

 SELECT COALESCE(array_agg(x.id ORDER BY x.id),ARRAY[]::uuid[]) INTO v_ids FROM (
  SELECT p.id FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
  WHERE i.id_campanha=v_c.id AND i.estado='confirmada' AND p.status::text='inscrito'
  ORDER BY p.id FOR UPDATE OF p) x;
 v_n:=cardinality(v_ids);
 IF v_n IS DISTINCT FROM p_quantidade_esperada THEN RAISE EXCEPTION 'PRODUCAO_CONTAGEM_DIVERGENTE'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.estado='confirmada'
  AND NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id_inscricao_campanha=i.id))
 THEN RAISE EXCEPTION 'PRODUCAO_INCONSISTENCIA'; END IF;
 -- Aluno ou orientador inativo (ou sem orientador) é inconsistência bloqueante, como na exceção.
 PERFORM u.id FROM public.usuarios u WHERE u.id IN (SELECT p.id_aluno FROM public.projetos_tca p WHERE p.id=ANY(v_ids)
   UNION SELECT p.id_professor FROM public.projetos_tca p WHERE p.id=ANY(v_ids)) ORDER BY u.id FOR SHARE;
 IF EXISTS(SELECT 1 FROM public.projetos_tca p LEFT JOIN public.usuarios ua ON ua.id=p.id_aluno LEFT JOIN public.usuarios up ON up.id=p.id_professor
  WHERE p.id=ANY(v_ids) AND (ua.ativo IS NOT TRUE OR up.ativo IS NOT TRUE))
 THEN RAISE EXCEPTION 'PRODUCAO_INCONSISTENCIA'; END IF;

 -- Estado final gravado (a janela vencida de 'aberta' é só efetiva): impede reabertura por configurar_campanha.
 UPDATE sgtca.campanhas_academicas SET estado='encerrada',atualizada_em=v_agora WHERE id=v_c.id;
 UPDATE public.projetos_tca SET status='em_producao',atualizado_em=v_agora
  WHERE id=ANY(v_ids) AND status::text='inscrito';
 GET DIAGNOSTICS v_linhas=ROW_COUNT;
 IF v_linhas IS DISTINCT FROM v_n THEN RAISE EXCEPTION 'PRODUCAO_INCONSISTENCIA'; END IF;
 INSERT INTO sgtca.liberacoes_producao_campanha(id_campanha,confirmada_por,confirmada_em,requisicao,quantidade,quantidade_esperada,projetos)
  VALUES(v_c.id,v_ator,v_agora,p_requisicao,v_n,p_quantidade_esperada,v_ids);
 PERFORM sgtca._registrar_evento(v_ator,'projeto.producao_lote_liberada','campanha',v_c.id,
  jsonb_build_object('id_campanha',v_c.id,'quantidade',v_n));
 RETURN jsonb_build_object('id_campanha',v_c.id,'quantidade',v_n,'confirmada_em',v_agora,
  'replay',false,'agora_servidor',clock_timestamp());
END $$;

CREATE FUNCTION sgtca.iniciar_producao_projeto_excecao(p_id_projeto uuid,p_id_aluno uuid,p_requisicao uuid,p_justificativa text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_just text; v_d record; v_c sgtca.campanhas_academicas%ROWTYPE;
 v_l sgtca.liberacoes_producao_campanha%ROWTYPE; v_e sgtca.liberacoes_producao_excecao%ROWTYPE;
 v_p public.projetos_tca%ROWTYPE; v_agora timestamptz; v_ativos integer;
BEGIN
 IF p_id_projeto IS NULL OR p_id_aluno IS NULL OR p_requisicao IS NULL OR p_justificativa IS NULL
 THEN RAISE EXCEPTION 'PRODUCAO_PARAMETROS_INVALIDOS'; END IF;
 v_just:=btrim(p_justificativa);
 IF char_length(v_just) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'PRODUCAO_JUSTIFICATIVA_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 -- Descoberta sem lock; nenhum campo descoberto autoriza a ação.
 SELECT i.id_campanha INTO v_d FROM public.projetos_tca p
  JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
  JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha AND c.legado IS FALSE
  WHERE p.id=p_id_projeto;
 IF NOT FOUND THEN
  IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar_excecao') IS TRUE THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO'; END IF;
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=v_d.id_campanha;
 IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar_excecao',ARRAY['ciclo','campanha','projeto'],
   ARRAY[v_c.id_ciclo,v_c.id,p_id_projeto]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 -- Mesma ordem do lote: advisory da campanha -> campanha -> lote -> projeto.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:producao:campanha:'||v_c.id::text,0));
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=v_c.id AND legado IS FALSE FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar_excecao',ARRAY['ciclo','campanha','projeto'],
   ARRAY[v_c.id_ciclo,v_c.id,p_id_projeto]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 SELECT * INTO v_e FROM sgtca.liberacoes_producao_excecao WHERE id_projeto=p_id_projeto OR (confirmada_por=v_ator AND requisicao=p_requisicao)
  ORDER BY (id_projeto=p_id_projeto) DESC LIMIT 1;
 IF FOUND THEN
  IF v_e.id_projeto IS DISTINCT FROM p_id_projeto THEN RAISE EXCEPTION 'PRODUCAO_REQUISICAO_REUTILIZADA'; END IF;
  IF v_e.confirmada_por IS DISTINCT FROM v_ator OR v_e.requisicao IS DISTINCT FROM p_requisicao THEN
   RAISE EXCEPTION 'PRODUCAO_JA_LIBERADA'; END IF;
  IF v_e.id_aluno IS DISTINCT FROM p_id_aluno OR v_e.justificativa IS DISTINCT FROM v_just THEN
   RAISE EXCEPTION 'PRODUCAO_REQUISICAO_REUTILIZADA'; END IF;
  RETURN jsonb_build_object('id_projeto',p_id_projeto,'id_campanha',v_c.id,'confirmada_em',v_e.confirmada_em,
   'replay',true,'agora_servidor',clock_timestamp());
 END IF;

 -- Tabela imutável (append-only): leitura sem lock; a política do dono não cobre FOR SHARE.

 IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,clock_timestamp()) IS DISTINCT FROM 'encerrada'
 THEN RAISE EXCEPTION 'PRODUCAO_CAMPANHA_NAO_ENCERRADA'; END IF;
 SELECT * INTO v_l FROM sgtca.liberacoes_producao_campanha WHERE id_campanha=v_c.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCAO_LOTE_AUSENTE'; END IF;
 SELECT * INTO v_p FROM public.projetos_tca WHERE id=p_id_projeto FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO'; END IF;
 IF v_p.id_aluno IS DISTINCT FROM p_id_aluno THEN RAISE EXCEPTION 'PRODUCAO_ALUNO_DIVERGENTE'; END IF;
 -- Projeto que já existia no lote não pode usar a via de exceção.
 IF p_id_projeto=ANY(v_l.projetos) THEN RAISE EXCEPTION 'PRODUCAO_EXCECAO_INVALIDA'; END IF;
 IF NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id=v_p.id_inscricao_campanha
   AND i.id_campanha=v_c.id AND i.estado='confirmada' AND i.confirmada_em>v_l.confirmada_em) THEN RAISE EXCEPTION 'PRODUCAO_EXCECAO_INVALIDA'; END IF;
 IF v_p.status::text IS DISTINCT FROM 'inscrito' THEN RAISE EXCEPTION 'PRODUCAO_PROJETO_ESTADO_INVALIDO'; END IF;
 IF v_p.id_professor IS NULL THEN RAISE EXCEPTION 'PRODUCAO_PESSOA_INATIVA'; END IF;
 SELECT count(*) INTO v_ativos FROM (SELECT u.id FROM public.usuarios u
  WHERE u.id IN (v_p.id_aluno,v_p.id_professor) AND u.ativo IS TRUE ORDER BY u.id FOR SHARE) x;
 IF v_ativos IS DISTINCT FROM (SELECT count(DISTINCT x) FROM unnest(ARRAY[v_p.id_aluno,v_p.id_professor]) x)
 THEN RAISE EXCEPTION 'PRODUCAO_PESSOA_INATIVA'; END IF;

 v_agora:=clock_timestamp();
 UPDATE public.projetos_tca SET status='em_producao',atualizado_em=v_agora WHERE id=p_id_projeto AND status::text='inscrito';
 INSERT INTO sgtca.liberacoes_producao_excecao(id_projeto,id_aluno,confirmada_por,confirmada_em,requisicao,justificativa)
  VALUES(p_id_projeto,p_id_aluno,v_ator,v_agora,p_requisicao,v_just);
 PERFORM sgtca._registrar_evento(v_ator,'projeto.producao_excecao_liberada','projeto',p_id_projeto,
  jsonb_build_object('id_campanha',v_c.id));
 RETURN jsonb_build_object('id_projeto',p_id_projeto,'id_campanha',v_c.id,'confirmada_em',v_agora,
  'replay',false,'agora_servidor',clock_timestamp());
END $$;

ALTER FUNCTION sgtca._contagens_producao_048(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._exigir_campanha_encerrada_048() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.previa_inicio_producao_campanha(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.iniciar_producao_campanha(uuid,uuid,integer) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._contagens_producao_048(uuid),sgtca._exigir_campanha_encerrada_048(),
 sgtca.previa_inicio_producao_campanha(uuid),sgtca.iniciar_producao_campanha(uuid,uuid,integer),
 sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.previa_inicio_producao_campanha(uuid),sgtca.iniciar_producao_campanha(uuid,uuid,integer),
 sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text) TO sgtca_api;
COMMIT;
