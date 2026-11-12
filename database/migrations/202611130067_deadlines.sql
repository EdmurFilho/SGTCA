-- B1 (§13.1): prazos gerais por campanha e prorrogações individuais/coletivas.
-- Desenho (12/11/2026, "seguir com o desenvolvimento"):
--  * prazo geral por campanha: tipo entrega_versao (cumprido por versão enviada a partir de abre_em), versao_final
--    (cumprido pela confirmação da versão final) ou informativo (só data); título, abre_em opcional, vence_em;
--  * prorrogação = exceção por projeto (nunca pelo próprio aluno), sempre para depois do prazo geral; concedida a um
--    ou vários projetos de uma vez (lote, motivo único); alterar uma prorrogação preserva o histórico;
--  * prazo efetivo = prorrogação vigente, senão o geral. Atraso só depois do prazo efetivo. Prazos NÃO bloqueiam
--    entregas (a escola definirá depois se algum tipo deve bloquear); servem para acompanhamento e avisos;
--  * histórico append-only com data anterior/nova, motivo e responsável; o motivo é visível só para quem gerencia
--    prazos (aluno e orientador veem as datas e "prorrogado", nunca o motivo); avisos sem motivo;
--  * permissão nova prazos.gerenciar (coordenação), checada no escopo ciclo/campanha.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._possui_permissao_projeto_contextual(uuid,text,uuid)') IS NULL
 OR to_regclass('sgtca.conclusoes_projeto') IS NULL
 OR to_regprocedure('sgtca._exigir_sessao_valida_066(uuid)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

INSERT INTO sgtca.permissoes(codigo,descricao) VALUES
 ('prazos.gerenciar','Definir prazos gerais da campanha e conceder, alterar ou revogar prorrogações.')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
SELECT 'coordenacao','prazos.gerenciar' WHERE EXISTS(SELECT 1 FROM sgtca.funcoes_institucionais WHERE codigo='coordenacao')
ON CONFLICT DO NOTHING;

CREATE TABLE sgtca.prazos_campanha (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 tipo text NOT NULL CHECK (tipo IN ('entrega_versao','versao_final','informativo')),
 titulo text NOT NULL CHECK (char_length(titulo) BETWEEN 3 AND 120 AND titulo=btrim(titulo)),
 abre_em timestamptz,
 vence_em timestamptz NOT NULL,
 revisao integer NOT NULL DEFAULT 1 CHECK (revisao>=1),
 cancelado_em timestamptz,
 criado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (abre_em IS NULL OR abre_em<vence_em)
);
CREATE INDEX idx_prazos_campanha ON sgtca.prazos_campanha(id_campanha,vence_em);

CREATE TABLE sgtca.prorrogacoes_prazo (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_prazo uuid NOT NULL REFERENCES sgtca.prazos_campanha(id) ON DELETE RESTRICT,
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 nova_data timestamptz NOT NULL,
 motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 8 AND 1000),
 id_lote uuid NOT NULL,
 concedida_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 concedida_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 revogada_em timestamptz,
 revogada_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 CHECK ((revogada_em IS NULL)=(revogada_por IS NULL))
);
CREATE UNIQUE INDEX uq_prorrogacao_vigente ON sgtca.prorrogacoes_prazo(id_prazo,id_projeto) WHERE revogada_em IS NULL;
CREATE INDEX idx_prorrogacoes_projeto ON sgtca.prorrogacoes_prazo(id_projeto);

CREATE TABLE sgtca.historico_prazos (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_prazo uuid NOT NULL REFERENCES sgtca.prazos_campanha(id) ON DELETE RESTRICT,
 id_prorrogacao uuid REFERENCES sgtca.prorrogacoes_prazo(id) ON DELETE RESTRICT,
 id_projeto uuid REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 acao text NOT NULL CHECK (acao IN ('prazo_criado','prazo_alterado','prazo_cancelado',
   'prorrogacao_concedida','prorrogacao_alterada','prorrogacao_revogada')),
 data_anterior timestamptz,
 data_nova timestamptz,
 motivo text CHECK (motivo IS NULL OR char_length(motivo) BETWEEN 8 AND 1000),
 id_ator uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 ocorrido_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_historico_prazos ON sgtca.historico_prazos(id_prazo,ocorrido_em);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['prazos_campanha','prorrogacoes_prazo','historico_prazos'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING(true) WITH CHECK(true)', t||'_owner', t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', t);
 END LOOP;
END $$;

CREATE FUNCTION sgtca._historico_prazos_imutavel_067() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'SGTCA_HISTORICO_PRAZOS_IMUTAVEL'; END $$;
CREATE TRIGGER historico_prazos_append_only BEFORE UPDATE OR DELETE ON sgtca.historico_prazos FOR EACH ROW EXECUTE FUNCTION sgtca._historico_prazos_imutavel_067();
CREATE TRIGGER historico_prazos_sem_truncate BEFORE TRUNCATE ON sgtca.historico_prazos FOR EACH STATEMENT EXECUTE FUNCTION sgtca._historico_prazos_imutavel_067();
CREATE TRIGGER prazos_sem_truncate BEFORE TRUNCATE ON sgtca.prazos_campanha FOR EACH STATEMENT EXECUTE FUNCTION sgtca._historico_prazos_imutavel_067();
CREATE TRIGGER prorrogacoes_sem_truncate BEFORE TRUNCATE ON sgtca.prorrogacoes_prazo FOR EACH STATEMENT EXECUTE FUNCTION sgtca._historico_prazos_imutavel_067();
CREATE TRIGGER prazos_sem_delete BEFORE DELETE ON sgtca.prazos_campanha FOR EACH ROW EXECUTE FUNCTION sgtca._historico_prazos_imutavel_067();
CREATE TRIGGER prorrogacoes_sem_delete BEFORE DELETE ON sgtca.prorrogacoes_prazo FOR EACH ROW EXECUTE FUNCTION sgtca._historico_prazos_imutavel_067();

-- Avisos: só INSERT, com título e chave fixos (sem motivo no corpo).
GRANT INSERT(id_usuario,tipo,titulo,corpo,link,chave_dedup) ON public.notificacoes TO sgtca_owner;
CREATE POLICY sgtca_owner_aviso_prazo_067 ON public.notificacoes FOR INSERT TO sgtca_owner
 WITH CHECK(tipo='sistema' AND link='/my-deadlines'
   AND titulo IN ('Prazo prorrogado','Prorrogação revogada','Prazo alterado','Novo prazo','Prazo cancelado')
   AND chave_dedup ~ '^prazo:[0-9a-f-]{36}:[0-9a-f-]{36}$');

-- ---------------------------------------------------------------- utilitários
CREATE FUNCTION sgtca._data_br_067(p timestamptz) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_char(p AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY HH24:MI')
$$;

CREATE FUNCTION sgtca._motivo_067(p text) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text := btrim(regexp_replace(COALESCE(p,''), '[[:cntrl:]]+', ' ', 'g'));
BEGIN
 IF char_length(v) NOT BETWEEN 8 AND 1000 THEN RAISE EXCEPTION 'PRAZO_ENTRADA_INVALIDA'; END IF;
 RETURN v;
END $$;

-- Campanha do prazo + permissão no escopo (ciclo/campanha). Bloqueia o prazo para escrita quando pedido.
CREATE FUNCTION sgtca._exigir_gestao_prazo_067(p_campanha uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ciclo uuid; v_ator uuid;
BEGIN
 SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=p_campanha;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 v_ator := sgtca.exigir_permissao('prazos.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,p_campanha]);
 -- Quem tem projeto na campanha nunca gerencia os prazos dela (nem o geral, que também é o seu).
 IF EXISTS(SELECT 1 FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
           WHERE i.id_campanha=p_campanha AND p.id_aluno=v_ator) THEN RAISE EXCEPTION 'PRAZO_PROPRIO_PROJETO'; END IF;
 RETURN v_ator;
END $$;

-- Projetos ativos de uma campanha (inscrição não cancelada, projeto não arquivado).
CREATE FUNCTION sgtca._projetos_campanha_067(p_campanha uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
  WHERE i.id_campanha=p_campanha AND i.cancelada_em IS NULL AND p.arquivado_em IS NULL
$$;

-- Situação de um prazo para um projeto. p_motivo: incluir motivo/autor da prorrogação (só para gestão).
CREATE FUNCTION sgtca._prazo_projeto_json_067(p_prazo sgtca.prazos_campanha, p_projeto uuid, p_motivo boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_e sgtca.prorrogacoes_prazo; v_efetivo timestamptz; v_cumprido timestamptz; v_situacao text; v_autor text; v_desde timestamptz;
BEGIN
 SELECT * INTO v_e FROM sgtca.prorrogacoes_prazo e WHERE e.id_prazo=p_prazo.id AND e.id_projeto=p_projeto AND e.revogada_em IS NULL;
 -- Prorrogação superada (o geral passou dela) não vale nem aparece como prorrogação.
 IF v_e.id IS NOT NULL AND v_e.nova_data<=p_prazo.vence_em THEN v_e := NULL; END IF;
 v_efetivo := GREATEST(COALESCE(v_e.nova_data, p_prazo.vence_em), p_prazo.vence_em); -- nunca antes do geral
 IF p_prazo.tipo='entrega_versao' THEN
  -- Sem abertura: contam versões enviadas depois do prazo de entrega anterior da campanha (o primeiro conta qualquer uma).
  v_desde := COALESCE(p_prazo.abre_em, (SELECT max(o.vence_em) FROM sgtca.prazos_campanha o WHERE o.id_campanha=p_prazo.id_campanha
    AND o.tipo='entrega_versao' AND o.cancelado_em IS NULL AND o.id<>p_prazo.id AND o.vence_em<p_prazo.vence_em), '-infinity'::timestamptz);
  SELECT min(v.criado_em) INTO v_cumprido FROM public.versoes_projeto v
   WHERE v.id_projeto=p_projeto AND v.estado IN ('pronto','quarentena','aguardando_conversao','processando') AND v.criado_em>v_desde;
 ELSIF p_prazo.tipo='versao_final' THEN
  SELECT c.versao_final_confirmada_em INTO v_cumprido FROM sgtca.conclusoes_projeto c WHERE c.id_projeto=p_projeto;
 END IF;
 v_situacao := CASE
  WHEN p_prazo.cancelado_em IS NOT NULL THEN 'cancelado'
  WHEN p_prazo.tipo='informativo' THEN CASE WHEN clock_timestamp()>v_efetivo THEN 'encerrado' ELSE 'pendente' END
  WHEN v_cumprido IS NOT NULL THEN CASE WHEN v_cumprido<=v_efetivo THEN 'cumprido' ELSE 'cumprido_com_atraso' END
  WHEN clock_timestamp()>v_efetivo THEN 'atrasado' ELSE 'pendente' END;
 IF p_motivo AND v_e.id IS NOT NULL THEN SELECT u.nome INTO v_autor FROM public.usuarios u WHERE u.id=v_e.concedida_por; END IF;
 RETURN jsonb_build_object('id_prazo',p_prazo.id,'titulo',p_prazo.titulo,'tipo',p_prazo.tipo,'abre_em',p_prazo.abre_em,
  'vence_geral',p_prazo.vence_em,'vence_efetivo',v_efetivo,'prorrogado',v_e.id IS NOT NULL,'situacao',v_situacao,'cumprido_em',v_cumprido)
  || CASE WHEN p_motivo AND v_e.id IS NOT NULL THEN jsonb_build_object('prorrogacao',jsonb_build_object('id',v_e.id,'nova_data',v_e.nova_data,
       'motivo',v_e.motivo,'concedida_por',v_autor,'concedida_em',v_e.atualizada_em,'id_lote',v_e.id_lote)) ELSE '{}'::jsonb END;
END $$;

CREATE FUNCTION sgtca._prazo_json_067(p sgtca.prazos_campanha) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'id_campanha',p.id_campanha,'tipo',p.tipo,'titulo',p.titulo,'abre_em',p.abre_em,'vence_em',p.vence_em,
  'revisao',p.revisao,'cancelado',p.cancelado_em IS NOT NULL,
  'prorrogacoes',(SELECT count(*) FROM sgtca.prorrogacoes_prazo e WHERE e.id_prazo=p.id AND e.revogada_em IS NULL AND e.nova_data>p.vence_em))
$$;

-- Aviso a aluno e orientador do projeto (no máximo um por evento).
CREATE FUNCTION sgtca._avisar_prazo_067(p_projeto uuid, p_titulo text, p_corpo text, p_evento uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT u.id,'sistema',p_titulo,left(p_corpo,500),'/my-deadlines','prazo:'||p_evento::text||':'||p_projeto::text
  FROM public.projetos_tca p JOIN public.usuarios u ON u.id IN (p.id_aluno,p.id_professor) AND u.ativo IS TRUE
  WHERE p.id=p_projeto
 ON CONFLICT DO NOTHING;
END $$;

-- ---------------------------------------------------------------- coordenação
CREATE FUNCTION sgtca.listar_campanhas_prazos() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,'estado',c.estado) ORDER BY c.criada_em DESC)
  FROM sgtca.campanhas_academicas c
  WHERE sgtca._possui_permissao(v_ator,'prazos.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE),'[]'::jsonb);
END $$;

CREATE FUNCTION sgtca.listar_prazos_campanha(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgtca._exigir_gestao_prazo_067(p_campanha);
 RETURN COALESCE((SELECT jsonb_agg(sgtca._prazo_json_067(p) ORDER BY p.cancelado_em IS NOT NULL, p.vence_em)
  FROM sgtca.prazos_campanha p WHERE p.id_campanha=p_campanha),'[]'::jsonb);
END $$;

CREATE FUNCTION sgtca.criar_prazo(p_campanha uuid, p_tipo text, p_titulo text, p_abre_em timestamptz, p_vence_em timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p sgtca.prazos_campanha; v_proj uuid;
BEGIN
 v_ator := sgtca._exigir_gestao_prazo_067(p_campanha);
 IF p_tipo NOT IN ('entrega_versao','versao_final','informativo') OR p_vence_em IS NULL
  OR char_length(btrim(COALESCE(p_titulo,''))) NOT BETWEEN 3 AND 120 OR (p_abre_em IS NOT NULL AND p_abre_em>=p_vence_em) THEN
  RAISE EXCEPTION 'PRAZO_ENTRADA_INVALIDA'; END IF;
 INSERT INTO sgtca.prazos_campanha(id_campanha,tipo,titulo,abre_em,vence_em,criado_por)
  VALUES(p_campanha,p_tipo,btrim(p_titulo),p_abre_em,p_vence_em,v_ator) RETURNING * INTO v_p;
 INSERT INTO sgtca.historico_prazos(id_prazo,acao,data_nova,id_ator) VALUES(v_p.id,'prazo_criado',v_p.vence_em,v_ator);
 PERFORM sgtca._registrar_evento(v_ator,'prazo.criado','prazo_campanha',v_p.id,jsonb_build_object('id_campanha',p_campanha,'tipo',p_tipo,'vence_em',v_p.vence_em));
 FOR v_proj IN SELECT sgtca._projetos_campanha_067(p_campanha) LOOP
  PERFORM sgtca._avisar_prazo_067(v_proj,'Novo prazo','Novo prazo "'||v_p.titulo||'": '||sgtca._data_br_067(v_p.vence_em)||' (horário de Brasília).',v_p.id);
 END LOOP;
 RETURN sgtca._prazo_json_067(v_p);
END $$;

-- Altera título/abertura/vencimento do prazo geral (CAS por revisão). Prorrogações que ficariam antes do novo
-- vencimento continuam valendo como estão (o efetivo nunca é anterior ao geral: ver _efetivo no painel).
CREATE FUNCTION sgtca.alterar_prazo(p_prazo uuid, p_revisao integer, p_titulo text, p_abre_em timestamptz, p_vence_em timestamptz, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p sgtca.prazos_campanha; v_antes timestamptz; v_motivo text; v_evento uuid := pg_catalog.gen_random_uuid(); v_proj uuid;
BEGIN
 v_ator := sgtca._exigir_gestao_prazo_067((SELECT id_campanha FROM sgtca.prazos_campanha WHERE id=p_prazo)); -- autoriza antes de bloquear
 SELECT * INTO v_p FROM sgtca.prazos_campanha WHERE id=p_prazo FOR UPDATE;
 v_motivo := sgtca._motivo_067(p_motivo);
 IF v_p.cancelado_em IS NOT NULL THEN RAISE EXCEPTION 'PRAZO_CANCELADO'; END IF;
 IF p_revisao IS DISTINCT FROM v_p.revisao THEN RAISE EXCEPTION 'PRAZO_REVISAO_DESATUALIZADA'; END IF;
 IF p_vence_em IS NULL OR char_length(btrim(COALESCE(p_titulo,''))) NOT BETWEEN 3 AND 120 OR (p_abre_em IS NOT NULL AND p_abre_em>=p_vence_em) THEN
  RAISE EXCEPTION 'PRAZO_ENTRADA_INVALIDA'; END IF;
 v_antes := v_p.vence_em;
 UPDATE sgtca.prazos_campanha SET titulo=btrim(p_titulo),abre_em=p_abre_em,vence_em=p_vence_em,revisao=revisao+1,atualizado_em=clock_timestamp()
  WHERE id=p_prazo RETURNING * INTO v_p;
 INSERT INTO sgtca.historico_prazos(id_prazo,acao,data_anterior,data_nova,motivo,id_ator) VALUES(v_p.id,'prazo_alterado',v_antes,v_p.vence_em,v_motivo,v_ator);
 PERFORM sgtca._registrar_evento(v_ator,'prazo.alterado','prazo_campanha',v_p.id,jsonb_build_object('vence_anterior',v_antes,'vence_novo',v_p.vence_em,'motivo_registrado',true));
 IF v_antes IS DISTINCT FROM v_p.vence_em THEN
  FOR v_proj IN SELECT sgtca._projetos_campanha_067(v_p.id_campanha) LOOP
   PERFORM sgtca._avisar_prazo_067(v_proj,'Prazo alterado','Prazo geral "'||v_p.titulo||'": de '||sgtca._data_br_067(v_antes)||' para '
    ||sgtca._data_br_067(v_p.vence_em)||' (horário de Brasília).'
    ||CASE WHEN EXISTS(SELECT 1 FROM sgtca.prorrogacoes_prazo e WHERE e.id_prazo=v_p.id AND e.id_projeto=v_proj AND e.revogada_em IS NULL AND e.nova_data>v_p.vence_em)
       THEN ' Sua prorrogação individual continua valendo.' ELSE '' END,v_evento);
  END LOOP;
 END IF;
 RETURN sgtca._prazo_json_067(v_p);
END $$;

CREATE FUNCTION sgtca.cancelar_prazo(p_prazo uuid, p_revisao integer, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p sgtca.prazos_campanha; v_motivo text; v_proj uuid; v_evento uuid := pg_catalog.gen_random_uuid();
BEGIN
 v_ator := sgtca._exigir_gestao_prazo_067((SELECT id_campanha FROM sgtca.prazos_campanha WHERE id=p_prazo)); -- autoriza antes de bloquear
 SELECT * INTO v_p FROM sgtca.prazos_campanha WHERE id=p_prazo FOR UPDATE;
 v_motivo := sgtca._motivo_067(p_motivo);
 IF v_p.cancelado_em IS NOT NULL THEN RAISE EXCEPTION 'PRAZO_CANCELADO'; END IF;
 IF p_revisao IS DISTINCT FROM v_p.revisao THEN RAISE EXCEPTION 'PRAZO_REVISAO_DESATUALIZADA'; END IF;
 UPDATE sgtca.prazos_campanha SET cancelado_em=clock_timestamp(),revisao=revisao+1,atualizado_em=clock_timestamp() WHERE id=p_prazo RETURNING * INTO v_p;
 INSERT INTO sgtca.historico_prazos(id_prazo,acao,data_anterior,motivo,id_ator) VALUES(v_p.id,'prazo_cancelado',v_p.vence_em,v_motivo,v_ator);
 PERFORM sgtca._registrar_evento(v_ator,'prazo.cancelado','prazo_campanha',v_p.id,jsonb_build_object('motivo_registrado',true));
 FOR v_proj IN SELECT sgtca._projetos_campanha_067(v_p.id_campanha) LOOP
  PERFORM sgtca._avisar_prazo_067(v_proj,'Prazo cancelado','O prazo "'||v_p.titulo||'" foi cancelado pela coordenação.',v_evento);
 END LOOP;
 RETURN sgtca._prazo_json_067(v_p);
END $$;

-- Panorama do prazo por projeto (gestão): aluno, orientador, turma, datas, prorrogação (com motivo) e situação.
CREATE FUNCTION sgtca.panorama_prazo(p_prazo uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_p sgtca.prazos_campanha; v_ciclo uuid;
BEGIN
 SELECT * INTO v_p FROM sgtca.prazos_campanha WHERE id=p_prazo;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 PERFORM sgtca._exigir_gestao_prazo_067(v_p.id_campanha);
 SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_p.id_campanha;
 RETURN jsonb_build_object('prazo',sgtca._prazo_json_067(v_p),'projetos',COALESCE((
  SELECT jsonb_agg(sgtca._prazo_projeto_json_067(v_p,p.id,true) || jsonb_build_object('id_projeto',p.id,'aluno',a.nome,'orientador',o.nome,
    'titulo_projeto',p.tema_proposto,
    'turma',(SELECT string_agg(t.codigo,', ' ORDER BY t.codigo) FROM sgtca.vinculos_alunos_turmas vt JOIN sgtca.turmas_academicas t ON t.id=vt.id_turma
              WHERE vt.id_aluno=p.id_aluno AND vt.fim_em IS NULL AND t.id_ciclo=v_ciclo)) ORDER BY a.nome, p.id)
  FROM sgtca._projetos_campanha_067(v_p.id_campanha) x(id) JOIN public.projetos_tca p ON p.id=x.id
  JOIN public.usuarios a ON a.id=p.id_aluno JOIN public.usuarios o ON o.id=p.id_professor),'[]'::jsonb));
END $$;

-- Concede (ou altera, preservando histórico) a prorrogação de um ou mais projetos da campanha do prazo.
CREATE FUNCTION sgtca.prorrogar_prazo(p_prazo uuid, p_projetos uuid[], p_nova_data timestamptz, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p sgtca.prazos_campanha; v_motivo text; v_lote uuid := pg_catalog.gen_random_uuid(); v_proj uuid;
 v_e sgtca.prorrogacoes_prazo; v_novas integer := 0; v_alteradas integer := 0; v_antes timestamptz;
BEGIN
 v_ator := sgtca._exigir_gestao_prazo_067((SELECT id_campanha FROM sgtca.prazos_campanha WHERE id=p_prazo)); -- autoriza antes de bloquear
 SELECT * INTO v_p FROM sgtca.prazos_campanha WHERE id=p_prazo FOR UPDATE;
 v_motivo := sgtca._motivo_067(p_motivo);
 IF v_p.cancelado_em IS NOT NULL THEN RAISE EXCEPTION 'PRAZO_CANCELADO'; END IF;
 IF p_projetos IS NULL OR cardinality(p_projetos) NOT BETWEEN 1 AND 300 OR array_position(p_projetos,NULL) IS NOT NULL
  OR (SELECT count(DISTINCT x) FROM unnest(p_projetos) x)<>cardinality(p_projetos) THEN RAISE EXCEPTION 'PRAZO_ENTRADA_INVALIDA'; END IF;
 IF p_nova_data IS NULL OR p_nova_data<=v_p.vence_em OR p_nova_data>v_p.vence_em+interval '2 years' THEN RAISE EXCEPTION 'PRAZO_DATA_INVALIDA'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(p_projetos) x WHERE x NOT IN (SELECT sgtca._projetos_campanha_067(v_p.id_campanha))) THEN
  RAISE EXCEPTION 'PRAZO_PROJETO_FORA_DA_CAMPANHA'; END IF;
 -- O titular nunca concede prazo a si mesmo (mesmo se tiver a função).
 IF EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=ANY(p_projetos) AND p.id_aluno=v_ator) THEN RAISE EXCEPTION 'PRAZO_PROPRIO_PROJETO'; END IF;
 FOREACH v_proj IN ARRAY (SELECT array_agg(x ORDER BY x) FROM unnest(p_projetos) x) LOOP
  SELECT * INTO v_e FROM sgtca.prorrogacoes_prazo e WHERE e.id_prazo=v_p.id AND e.id_projeto=v_proj AND e.revogada_em IS NULL FOR UPDATE;
  IF FOUND THEN
   v_antes := v_e.nova_data;
   UPDATE sgtca.prorrogacoes_prazo SET nova_data=p_nova_data,motivo=v_motivo,id_lote=v_lote,concedida_por=v_ator,atualizada_em=clock_timestamp()
    WHERE id=v_e.id;
   INSERT INTO sgtca.historico_prazos(id_prazo,id_prorrogacao,id_projeto,acao,data_anterior,data_nova,motivo,id_ator)
    VALUES(v_p.id,v_e.id,v_proj,'prorrogacao_alterada',v_antes,p_nova_data,v_motivo,v_ator);
   v_alteradas := v_alteradas+1;
  ELSE
   v_antes := v_p.vence_em;
   INSERT INTO sgtca.prorrogacoes_prazo(id_prazo,id_projeto,nova_data,motivo,id_lote,concedida_por)
    VALUES(v_p.id,v_proj,p_nova_data,v_motivo,v_lote,v_ator) RETURNING * INTO v_e;
   INSERT INTO sgtca.historico_prazos(id_prazo,id_prorrogacao,id_projeto,acao,data_anterior,data_nova,motivo,id_ator)
    VALUES(v_p.id,v_e.id,v_proj,'prorrogacao_concedida',v_antes,p_nova_data,v_motivo,v_ator);
   v_novas := v_novas+1;
  END IF;
  PERFORM sgtca._avisar_prazo_067(v_proj,'Prazo prorrogado','Prazo "'||v_p.titulo||'": de '||sgtca._data_br_067(v_antes)||' para '
   ||sgtca._data_br_067(p_nova_data)||' (horário de Brasília).',v_lote);
 END LOOP;
 PERFORM sgtca._registrar_evento(v_ator,'prazo.prorrogado','prazo_campanha',v_p.id,
  jsonb_build_object('id_lote',v_lote,'projetos',cardinality(p_projetos),'nova_data',p_nova_data,'motivo_registrado',true));
 RETURN jsonb_build_object('id_lote',v_lote,'concedidas',v_novas,'alteradas',v_alteradas);
END $$;

CREATE FUNCTION sgtca.revogar_prorrogacao(p_prorrogacao uuid, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_e sgtca.prorrogacoes_prazo; v_p sgtca.prazos_campanha; v_motivo text; v_evento uuid := pg_catalog.gen_random_uuid();
BEGIN
 -- Autoriza sem bloquear; depois bloqueia na mesma ordem de prorrogar_prazo (prazo, depois prorrogação).
 v_ator := sgtca._exigir_gestao_prazo_067((SELECT pr.id_campanha FROM sgtca.prorrogacoes_prazo e JOIN sgtca.prazos_campanha pr ON pr.id=e.id_prazo WHERE e.id=p_prorrogacao));
 SELECT pr.* INTO v_p FROM sgtca.prazos_campanha pr JOIN sgtca.prorrogacoes_prazo e ON e.id_prazo=pr.id WHERE e.id=p_prorrogacao FOR UPDATE OF pr;
 SELECT * INTO v_e FROM sgtca.prorrogacoes_prazo WHERE id=p_prorrogacao FOR UPDATE;
 v_motivo := sgtca._motivo_067(p_motivo);
 IF v_e.revogada_em IS NOT NULL THEN RAISE EXCEPTION 'PRAZO_PRORROGACAO_REVOGADA'; END IF;
 UPDATE sgtca.prorrogacoes_prazo SET revogada_em=clock_timestamp(),revogada_por=v_ator,atualizada_em=clock_timestamp() WHERE id=v_e.id;
 INSERT INTO sgtca.historico_prazos(id_prazo,id_prorrogacao,id_projeto,acao,data_anterior,data_nova,motivo,id_ator)
  VALUES(v_p.id,v_e.id,v_e.id_projeto,'prorrogacao_revogada',v_e.nova_data,v_p.vence_em,v_motivo,v_ator);
 PERFORM sgtca._registrar_evento(v_ator,'prazo.prorrogacao_revogada','prorrogacao_prazo',v_e.id,jsonb_build_object('id_prazo',v_p.id,'motivo_registrado',true));
 PERFORM sgtca._avisar_prazo_067(v_e.id_projeto,'Prorrogação revogada','Prazo "'||v_p.titulo||'": volta a valer o prazo geral, '
  ||sgtca._data_br_067(v_p.vence_em)||' (horário de Brasília).',v_evento);
 RETURN jsonb_build_object('id',v_e.id,'revogada',true);
END $$;

CREATE FUNCTION sgtca.historico_prazo(p_prazo uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_campanha uuid;
BEGIN
 SELECT id_campanha INTO v_campanha FROM sgtca.prazos_campanha WHERE id=p_prazo;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 PERFORM sgtca._exigir_gestao_prazo_067(v_campanha);
 RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('acao',h.acao,'data_anterior',h.data_anterior,'data_nova',h.data_nova,'motivo',h.motivo,
   'ator',u.nome,'ocorrido_em',h.ocorrido_em,'aluno',a.nome) ORDER BY h.ocorrido_em DESC, h.id)
  FROM sgtca.historico_prazos h JOIN public.usuarios u ON u.id=h.id_ator
  LEFT JOIN public.projetos_tca p ON p.id=h.id_projeto LEFT JOIN public.usuarios a ON a.id=p.id_aluno
  WHERE h.id_prazo=p_prazo),'[]'::jsonb);
END $$;

-- Relação de prorrogações vigentes da campanha (exportação para usuários autorizados).
CREATE FUNCTION sgtca.relacao_prorrogacoes(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca._exigir_gestao_prazo_067(p_campanha);
 PERFORM sgtca._registrar_evento(v_ator,'prazo.relacao_exportada','campanha',p_campanha,'{}'::jsonb);
 RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('prazo',pr.titulo,'vence_geral',pr.vence_em,'nova_data',e.nova_data,'aluno',a.nome,
   'orientador',o.nome,'motivo',e.motivo,'concedida_por',u.nome,'concedida_em',e.atualizada_em) ORDER BY pr.vence_em,a.nome)
  FROM sgtca.prorrogacoes_prazo e JOIN sgtca.prazos_campanha pr ON pr.id=e.id_prazo AND pr.cancelado_em IS NULL
  JOIN public.projetos_tca p ON p.id=e.id_projeto JOIN public.usuarios a ON a.id=p.id_aluno JOIN public.usuarios o ON o.id=p.id_professor
  JOIN public.usuarios u ON u.id=e.concedida_por
  WHERE pr.id_campanha=p_campanha AND e.revogada_em IS NULL AND e.nova_data>pr.vence_em
    AND e.id_projeto IN (SELECT sgtca._projetos_campanha_067(p_campanha))),'[]'::jsonb);
END $$;

-- ---------------------------------------------------------------- aluno e orientador
-- Prazos dos projetos do ator: aluno (próprios) ou orientador (orientandos). Sem motivo da prorrogação.
CREATE FUNCTION sgtca.meus_prazos() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_funcao text;
BEGIN
 v_ator := sgtca.exigir_ator();
 SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id=v_ator;
 RETURN jsonb_build_object('papel',CASE WHEN v_funcao='aluno' THEN 'aluno' ELSE 'orientador' END,'projetos',COALESCE((
  SELECT jsonb_agg(jsonb_build_object('id_projeto',p.id,'titulo_projeto',p.tema_proposto,'aluno',a.nome,
    'prazos',COALESCE((SELECT jsonb_agg(sgtca._prazo_projeto_json_067(pr,p.id,false) ORDER BY pr.vence_em)
      FROM sgtca.prazos_campanha pr WHERE pr.id_campanha=i.id_campanha AND pr.cancelado_em IS NULL),'[]'::jsonb)) ORDER BY a.nome, p.id)
  FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha AND i.cancelada_em IS NULL
  JOIN public.usuarios a ON a.id=p.id_aluno
  WHERE p.arquivado_em IS NULL
    AND ((v_funcao='aluno' AND p.id_aluno=v_ator) OR (v_funcao='professor' AND p.id_professor=v_ator))
    AND sgtca._possui_permissao_projeto_contextual(v_ator,CASE WHEN v_funcao='aluno' THEN 'projeto.proprio.acessar' ELSE 'projeto.orientado.acessar' END,p.id) IS TRUE
  ),'[]'::jsonb));
END $$;

-- ---------------------------------------------------------------- donos e grants
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._historico_prazos_imutavel_067()','sgtca._data_br_067(timestamptz)','sgtca._motivo_067(text)',
  'sgtca._exigir_gestao_prazo_067(uuid)','sgtca._projetos_campanha_067(uuid)',
  'sgtca._prazo_projeto_json_067(sgtca.prazos_campanha,uuid,boolean)','sgtca._prazo_json_067(sgtca.prazos_campanha)',
  'sgtca._avisar_prazo_067(uuid,text,text,uuid)','sgtca.listar_campanhas_prazos()','sgtca.listar_prazos_campanha(uuid)',
  'sgtca.criar_prazo(uuid,text,text,timestamptz,timestamptz)','sgtca.alterar_prazo(uuid,integer,text,timestamptz,timestamptz,text)',
  'sgtca.cancelar_prazo(uuid,integer,text)','sgtca.panorama_prazo(uuid)','sgtca.prorrogar_prazo(uuid,uuid[],timestamptz,text)',
  'sgtca.revogar_prorrogacao(uuid,text)','sgtca.historico_prazo(uuid)','sgtca.relacao_prorrogacoes(uuid)','sgtca.meus_prazos()'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_campanhas_prazos(), sgtca.listar_prazos_campanha(uuid),
 sgtca.criar_prazo(uuid,text,text,timestamptz,timestamptz), sgtca.alterar_prazo(uuid,integer,text,timestamptz,timestamptz,text),
 sgtca.cancelar_prazo(uuid,integer,text), sgtca.panorama_prazo(uuid), sgtca.prorrogar_prazo(uuid,uuid[],timestamptz,text),
 sgtca.revogar_prorrogacao(uuid,text), sgtca.historico_prazo(uuid), sgtca.relacao_prorrogacoes(uuid), sgtca.meus_prazos()
 TO sgtca_api;

COMMENT ON TABLE sgtca.prazos_campanha IS '067: prazos gerais por campanha (entrega_versao, versao_final, informativo). Não bloqueiam entregas.';
COMMENT ON TABLE sgtca.prorrogacoes_prazo IS '067: prorrogação vigente por projeto (uma por prazo); alterações e revogações ficam em historico_prazos.';
COMMENT ON TABLE sgtca.historico_prazos IS '067: histórico append-only de prazos e prorrogações (data anterior/nova, motivo, responsável).';

COMMIT;
