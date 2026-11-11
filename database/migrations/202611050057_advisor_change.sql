-- J01B: troca de orientador com projeto já criado (decisão do usuário, 05/11/2026).
-- "O aluno leva as versões já enviadas do projeto. Comentários e histórico podem permanecer. Apenas as mensagens são arquivadas."
-- Desenho aprovado: a troca só ocorre pela RPC de reatribuição da coordenação (campanhas.intervir), nunca por edição direta;
-- é recusada se o projeto já tiver banca, se a nova oferta for de outra etapa ou se houver parecer em rascunho;
-- cada troca fica registrada em tabela append-only; as mensagens anteriores ao corte ficam ocultas para aluno e
-- orientadores e só a coordenação as lê (consulta auditada, sem conteúdo no evento). Cancelamento com projeto: etapa separada.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid)') IS NULL
 OR to_regprocedure('sgtca._workspace_integridade_041()') IS NULL
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.projetos_tca'::regclass AND conname='fk_projeto_inscricao_038') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE TABLE sgtca.trocas_orientador_projeto (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_inscricao uuid NOT NULL REFERENCES sgtca.inscricoes_campanhas(id) ON DELETE RESTRICT,
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 id_oferta_anterior uuid NOT NULL REFERENCES sgtca.ofertas_orientacao(id) ON DELETE RESTRICT,
 id_oferta_nova uuid NOT NULL REFERENCES sgtca.ofertas_orientacao(id) ON DELETE RESTRICT,
 id_professor_anterior uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 id_professor_novo uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 ordem_corte_canal bigint NOT NULL CHECK (ordem_corte_canal>=0),
 justificativa text NOT NULL CHECK (char_length(justificativa) BETWEEN 8 AND 1000),
 trocado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 trocado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 transacao xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
 CHECK (id_professor_anterior<>id_professor_novo AND id_oferta_anterior<>id_oferta_nova)
);
CREATE INDEX idx_trocas_orientador_projeto ON sgtca.trocas_orientador_projeto(id_projeto,ordem_corte_canal);
CREATE INDEX idx_trocas_orientador_campanha ON sgtca.trocas_orientador_projeto(id_campanha,trocado_em);
ALTER TABLE sgtca.trocas_orientador_projeto OWNER TO sgtca_owner;
ALTER TABLE sgtca.trocas_orientador_projeto ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.trocas_orientador_projeto FORCE ROW LEVEL SECURITY;
CREATE POLICY trocas_orientador_projeto_owner ON sgtca.trocas_orientador_projeto FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.trocas_orientador_projeto FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE FUNCTION sgtca._troca_orientador_append_only() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'SGTCA_TROCA_ORIENTADOR_IMUTAVEL'; END $$;
CREATE TRIGGER troca_orientador_append_only BEFORE UPDATE OR DELETE ON sgtca.trocas_orientador_projeto FOR EACH ROW EXECUTE FUNCTION sgtca._troca_orientador_append_only();
CREATE TRIGGER troca_orientador_sem_truncate BEFORE TRUNCATE ON sgtca.trocas_orientador_projeto FOR EACH STATEMENT EXECUTE FUNCTION sgtca._troca_orientador_append_only();

-- Autorização das triggers de identidade: só vale para a troca registrada NESTA transação, com os mesmos valores.
-- Sem chave GUC: o registro append-only gravado pela RPC é a própria prova.
CREATE FUNCTION sgtca._troca_orientador_em_curso(p_projeto uuid,p_inscricao uuid,p_oferta_anterior uuid,p_oferta_nova uuid,
 p_professor_anterior uuid,p_professor_novo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM sgtca.trocas_orientador_projeto t WHERE t.transacao=pg_catalog.pg_current_xact_id()
  AND (p_projeto IS NULL OR t.id_projeto=p_projeto) AND (p_inscricao IS NULL OR t.id_inscricao=p_inscricao)
  AND (p_oferta_anterior IS NULL OR t.id_oferta_anterior=p_oferta_anterior) AND (p_oferta_nova IS NULL OR t.id_oferta_nova=p_oferta_nova)
  AND (p_professor_anterior IS NULL OR t.id_professor_anterior=p_professor_anterior) AND (p_professor_novo IS NULL OR t.id_professor_novo=p_professor_novo))
$$;
CREATE FUNCTION sgtca._corte_canal_projeto(p_projeto uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(max(ordem_corte_canal),0) FROM sgtca.trocas_orientador_projeto WHERE id_projeto=p_projeto
$$;

-- A RLS de pareceres para sgtca_owner só mostra linhas ao orientador do projeto. Para recusar a troca quando há parecer
-- em rascunho, a coordenação com campanhas.intervir no contexto do projeto passa a enxergar as linhas (somente em funções
-- do owner; nenhum grant novo a papéis de runtime).
CREATE FUNCTION sgtca._coordena_projeto(p_projeto uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE((SELECT sgtca._possui_permissao(sgtca._ator_configurado(),'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id])
  FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
  JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha WHERE p.id=p_projeto),false) IS TRUE
$$;
CREATE POLICY sgtca_owner_revisao_coordenacao_troca ON public.revisoes_versao FOR SELECT TO sgtca_owner USING (EXISTS (
 SELECT 1 FROM public.versoes_projeto v WHERE v.id=id_versao AND sgtca._coordena_projeto(v.id_projeto)));

-- A FK composta projeto→inscrição passa a ser adiável, mas continua IMEDIATA por padrão; só a RPC de troca a adia.
ALTER TABLE public.projetos_tca ALTER CONSTRAINT fk_projeto_inscricao_038 DEFERRABLE INITIALLY IMMEDIATE;
GRANT UPDATE(id_professor) ON public.projetos_tca TO sgtca_owner;

-- Mesmo corpo da 041; muda apenas o ramo UPDATE para aceitar a troca de professor registrada nesta transação.
CREATE OR REPLACE FUNCTION sgtca._projeto_identidade_038() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  IF current_user IS DISTINCT FROM 'sgtca_owner' OR num_nonnulls(NEW.id_inscricao_campanha,NEW.id_ciclo,NEW.id_etapa)<>3
   OR NEW.tema_proposto IS NOT NULL OR NEW.status::text IS DISTINCT FROM 'inscrito' THEN
   RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
  IF NEW.id_aluno IS DISTINCT FROM sgtca.exigir_ator() THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
  IF NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
   WHERE i.id=NEW.id_inscricao_campanha AND i.estado='confirmada' AND c.legado IS FALSE
   AND(i.id_aluno,i.id_professor,i.id_ciclo,i.id_etapa)=(NEW.id_aluno,NEW.id_professor,NEW.id_ciclo,NEW.id_etapa)) THEN
   RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';END IF;
 ELSIF(NEW.id,NEW.id_aluno,NEW.id_inscricao_campanha,NEW.id_ciclo,NEW.id_etapa)
  IS DISTINCT FROM(OLD.id,OLD.id_aluno,OLD.id_inscricao_campanha,OLD.id_ciclo,OLD.id_etapa) THEN
  RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';
 ELSIF NEW.id_professor IS DISTINCT FROM OLD.id_professor
  AND (NEW.id_professor IS NULL OR OLD.id_professor IS NULL OR OLD.id_inscricao_campanha IS NULL
   OR sgtca._troca_orientador_em_curso(OLD.id,OLD.id_inscricao_campanha,NULL,NULL,OLD.id_professor,NEW.id_professor) IS NOT TRUE) THEN
  RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';
 END IF;RETURN NEW;
END $$;

-- Mesmo corpo da 041; a mudança de oferta de inscrição COM projeto só passa quando há troca registrada nesta transação.
CREATE OR REPLACE FUNCTION sgtca._inscricao_contexto_038() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c record;BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.id_aluno IS DISTINCT FROM sgtca.exigir_ator() THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';END IF;
  SELECT c.id_ciclo,o.id_etapa,o.id_professor INTO v_c FROM sgtca.campanhas_academicas c
   JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id WHERE c.id=NEW.id_campanha AND o.id=NEW.id_oferta AND c.legado IS FALSE;
  IF NOT FOUND OR NEW.estado IS DISTINCT FROM 'confirmada' OR NEW.id_projeto_legado IS NOT NULL
   OR num_nonnulls(NEW.id_ciclo,NEW.id_etapa,NEW.id_professor)<>3
   OR(NEW.id_ciclo,NEW.id_etapa,NEW.id_professor) IS DISTINCT FROM(v_c.id_ciclo,v_c.id_etapa,v_c.id_professor) THEN
   RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';END IF;
 ELSE
  IF(NEW.estado,NEW.id_oferta) IS DISTINCT FROM(OLD.estado,OLD.id_oferta)
   AND EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=OLD.id)
   AND (NEW.estado IS DISTINCT FROM OLD.estado
    OR sgtca._troca_orientador_em_curso(NULL,OLD.id,OLD.id_oferta,NEW.id_oferta,NULL,NULL) IS NOT TRUE) THEN
   RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
  IF(NEW.id,NEW.id_campanha,NEW.id_aluno,NEW.id_projeto_legado,NEW.requisicao_id,NEW.confirmada_em)
   IS DISTINCT FROM(OLD.id,OLD.id_campanha,OLD.id_aluno,OLD.id_projeto_legado,OLD.requisicao_id,OLD.confirmada_em) THEN
   RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';END IF;
  IF NEW.id_oferta IS NOT DISTINCT FROM OLD.id_oferta AND
   (NEW.id_ciclo,NEW.id_etapa,NEW.id_professor) IS DISTINCT FROM(OLD.id_ciclo,OLD.id_etapa,OLD.id_professor) THEN
   RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';END IF;
  SELECT c.id_ciclo,o.id_etapa,o.id_professor INTO NEW.id_ciclo,NEW.id_etapa,NEW.id_professor
   FROM sgtca.campanhas_academicas c JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id
   WHERE c.id=NEW.id_campanha AND o.id=NEW.id_oferta;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';END IF;
 END IF;RETURN NEW;
END $$;

-- Reatribuição: sem projeto, comportamento anterior idêntico; com projeto, troca de orientador.
CREATE OR REPLACE FUNCTION sgtca.reatribuir_inscricao_campanha(
    p_id_inscricao UUID, p_id_nova_oferta UUID, p_justificativa TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE;
  v_antiga sgtca.ofertas_orientacao%ROWTYPE; v_nova sgtca.ofertas_orientacao%ROWTYPE;
  v_ciclo UUID; v_agora TIMESTAMPTZ; v_projeto UUID; v_p record; v_corte bigint; v_troca uuid; v_etapa_nova uuid;
BEGIN
  IF p_id_inscricao IS NULL OR p_id_nova_oferta IS NULL OR p_justificativa IS NULL
     OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
  END IF;
  -- Descoberta sem lock; nada descoberto aqui autoriza a ação.
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha;
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  SELECT o.id_etapa INTO v_etapa_nova FROM sgtca.ofertas_orientacao o WHERE o.id=p_id_nova_oferta AND o.id_campanha=v_i.id_campanha;
  -- Ordem global de locks (revisão independente 06/11): contexto do aluno (o mesmo de inscrever_em_campanha) ->
  -- advisory e linha do projeto (o mesmo do canal) -> inscrição -> campanha -> ofertas em ordem de id.
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:contexto:'||v_i.id_aluno::text||':'||v_ciclo::text||':'||e.x::text,0))
    FROM (SELECT DISTINCT x FROM unnest(ARRAY[v_i.id_etapa,v_etapa_nova]) x WHERE x IS NOT NULL ORDER BY 1) e;
  SELECT p.id INTO v_projeto FROM public.projetos_tca p WHERE p.id_inscricao_campanha=v_i.id;
  IF v_projeto IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
    SELECT p.id,p.id_professor,p.status::text AS status INTO v_p FROM public.projetos_tca p WHERE p.id=v_projeto FOR UPDATE;
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao FOR UPDATE;
  PERFORM 1 FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha FOR SHARE;
  IF v_i.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
  IF v_i.id_oferta=p_id_nova_oferta THEN RAISE EXCEPTION 'SGTCA_OFERTA_INALTERADA'; END IF;

  PERFORM 1 FROM sgtca.ofertas_orientacao
    WHERE id IN (v_i.id_oferta,p_id_nova_oferta) ORDER BY id FOR UPDATE;
  SELECT * INTO v_antiga FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta;
  SELECT * INTO v_nova FROM sgtca.ofertas_orientacao WHERE id=p_id_nova_oferta;
  IF v_nova.id IS NULL OR v_nova.id_campanha IS DISTINCT FROM v_i.id_campanha OR v_nova.ativa IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
  END IF;
  IF v_projeto IS NOT NULL THEN
    -- O projeto mantém ciclo/etapa: a troca só pode ir para oferta da mesma etapa e de outro professor.
    IF v_nova.id_etapa IS DISTINCT FROM v_antiga.id_etapa THEN RAISE EXCEPTION 'SGTCA_TROCA_ETAPA_DIVERGENTE'; END IF;
    IF v_nova.id_professor IS NOT DISTINCT FROM v_antiga.id_professor THEN RAISE EXCEPTION 'SGTCA_TROCA_MESMO_ORIENTADOR'; END IF;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_i.id_aluno::text,0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_nova.id_professor::text,0)) THEN
    RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
  END IF;
  PERFORM u.id FROM public.usuarios u
    WHERE u.id IN (v_i.id_aluno,v_nova.id_professor) AND u.ativo IS TRUE
    ORDER BY u.id FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM public.usuarios u
      WHERE u.id IN (v_i.id_aluno,v_nova.id_professor) AND u.ativo IS TRUE) <> 2 THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO';
  END IF;

  PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
    JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
    JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_i.id_campanha
    WHERE vat.id_aluno=v_i.id_aluno AND vat.legado IS FALSE
      AND t.id_ciclo=v_ciclo AND t.id_etapa=v_nova.id_etapa
    ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;

  IF v_projeto IS NOT NULL THEN
    IF v_p.status NOT IN ('inscrito','em_producao','ajustes_requeridos') THEN RAISE EXCEPTION 'SGTCA_TROCA_PROJETO_ENCERRADO'; END IF;
    IF EXISTS(SELECT 1 FROM sgtca.bancas_projeto b WHERE b.id_projeto=v_projeto) THEN RAISE EXCEPTION 'SGTCA_TROCA_BANCA_EXISTENTE'; END IF;
    IF EXISTS(SELECT 1 FROM public.revisoes_versao r JOIN public.versoes_projeto v ON v.id=r.id_versao
      WHERE v.id_projeto=v_projeto AND r.concluida IS FALSE) THEN RAISE EXCEPTION 'SGTCA_TROCA_PARECER_PENDENTE'; END IF;
    IF v_p.id_professor IS DISTINCT FROM v_antiga.id_professor THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE'; END IF;
  END IF;

  -- Locks anteriores podem ter aguardado outra transação. Autorizações e
  -- vigências são calculadas novamente no instante efetivo da mutação.
  v_agora:=clock_timestamp();
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  IF sgtca._possui_permissao(v_i.id_aluno,'campanhas.inscrever',
       ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO';
  END IF;
  IF sgtca._possui_permissao(v_nova.id_professor,'projeto.orientado.acessar',
       ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO';
  END IF;
  -- A elegibilidade da campanha (janela/turma) só é exigida para inscrição sem projeto; com projeto o aluno já
  -- está em produção e a troca é uma intervenção da coordenação dentro da mesma etapa.
  IF v_projeto IS NULL AND sgtca._campanha_aluno_elegivel(v_i.id_aluno,v_i.id_campanha,v_nova.id_etapa,v_agora) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';
  END IF;

  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora
    WHERE id=v_nova.id AND ocupadas<capacidade;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=v_agora
    WHERE id=v_antiga.id AND ocupadas>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;

  IF v_projeto IS NULL THEN
    UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_reatribuida','inscricao_campanha',v_i.id,
      jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
        'id_oferta_nova',v_nova.id,'justificativa',trim(p_justificativa)));
    RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora,'id_projeto',NULL,'troca_orientador',false);
  END IF;

  SELECT COALESCE((SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=v_projeto),0) INTO v_corte;
  INSERT INTO sgtca.trocas_orientador_projeto(id_projeto,id_inscricao,id_campanha,id_oferta_anterior,id_oferta_nova,
    id_professor_anterior,id_professor_novo,ordem_corte_canal,justificativa,trocado_por,trocado_em)
  VALUES(v_projeto,v_i.id,v_i.id_campanha,v_antiga.id,v_nova.id,v_antiga.id_professor,v_nova.id_professor,v_corte,
    trim(p_justificativa),v_ator,v_agora) RETURNING id INTO v_troca;
  SET CONSTRAINTS public.fk_projeto_inscricao_038 DEFERRED;
  UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
  UPDATE public.projetos_tca SET id_professor=v_nova.id_professor,atualizado_em=v_agora WHERE id=v_projeto;
  SET CONSTRAINTS public.fk_projeto_inscricao_038 IMMEDIATE;
  PERFORM sgtca._registrar_evento(v_ator,'projeto.orientador_trocado','projeto',v_projeto,
    jsonb_build_object('id_troca',v_troca,'id_inscricao',v_i.id,'id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
      'id_oferta_nova',v_nova.id,'id_professor_anterior',v_antiga.id_professor,'id_professor_novo',v_nova.id_professor,
      'mensagens_arquivadas_ate',v_corte,'justificativa',trim(p_justificativa)));
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora,'id_projeto',v_projeto,
    'troca_orientador',true,'id_troca',v_troca,'mensagens_arquivadas',v_corte);
END;
$$;

-- Canal: aluno e orientador atual só enxergam mensagens posteriores ao último corte. Corpos da 034 com o corte aplicado.
CREATE OR REPLACE FUNCTION sgtca.listar_mensagens_canal(p_id_projeto uuid,p_limite integer,p_antes uuid DEFAULT NULL,p_apos uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_ordem bigint;v_rows jsonb;v_ids uuid[];v_first bigint;v_last bigint;v_before uuid;v_after uuid;v_boundary uuid;v_unread bigint;v_corte bigint;
BEGIN
 v_ator:=sgtca._exigir_canal(p_id_projeto);
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CANAL_LIMITE_INVALIDO';END IF;
 IF p_antes IS NOT NULL AND p_apos IS NOT NULL THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 v_corte:=sgtca._corte_canal_projeto(p_id_projeto);
 IF COALESCE(p_antes,p_apos) IS NOT NULL THEN
  SELECT ordem_canal INTO v_ordem FROM public.mensagens_projeto WHERE id=COALESCE(p_antes,p_apos) AND id_projeto=p_id_projeto AND ordem_canal>v_corte;
  IF NOT FOUND THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 END IF;
 WITH candidates AS(
  SELECT m.* FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto AND m.ordem_canal>v_corte
   AND(p_antes IS NULL OR m.ordem_canal<v_ordem) AND(p_apos IS NULL OR m.ordem_canal>v_ordem)
  ORDER BY CASE WHEN p_apos IS NOT NULL THEN m.ordem_canal END ASC,
   CASE WHEN p_apos IS NULL THEN m.ordem_canal END DESC LIMIT p_limite+1
 ), page AS(
  SELECT * FROM candidates ORDER BY CASE WHEN p_apos IS NOT NULL THEN ordem_canal END ASC,
   CASE WHEN p_apos IS NULL THEN ordem_canal END DESC LIMIT p_limite
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'id_projeto',p.id_projeto,'id_versao',p.id_versao,
  'enviado_por',p.enviado_por,'conteudo',p.conteudo,'criado_em',p.criado_em,'ordem_canal',p.ordem_canal::text,
  'autor',jsonb_build_object('id',u.id,'nome',u.nome,'funcao',u.funcao)) ORDER BY p.ordem_canal),'[]'::jsonb),
  COALESCE(array_agg(p.id ORDER BY p.ordem_canal),ARRAY[]::uuid[]),min(p.ordem_canal),max(p.ordem_canal)
 INTO v_rows,v_ids,v_first,v_last FROM page p JOIN public.usuarios u ON u.id=p.enviado_por;
 INSERT INTO sgtca.recibos_mensagens_canal(id_projeto,id_usuario,id_mensagem)
 SELECT p_id_projeto,v_ator,unnest(v_ids) ON CONFLICT DO NOTHING;
 IF EXISTS(SELECT 1 FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND ordem_canal>v_corte AND ordem_canal<v_first) THEN v_before:=v_ids[1];END IF;
 IF EXISTS(SELECT 1 FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND ordem_canal>v_last) THEN v_after:=v_ids[cardinality(v_ids)];END IF;
 SELECT id INTO v_boundary FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND ordem_canal>v_corte ORDER BY ordem_canal DESC LIMIT 1;
 SELECT count(*) INTO v_unread FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto AND m.ordem_canal>v_corte AND m.enviado_por<>v_ator
  AND NOT EXISTS(SELECT 1 FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=p_id_projeto AND r.id_usuario=v_ator AND r.id_mensagem=m.id AND r.lida_em IS NOT NULL);
 RETURN jsonb_build_object('mensagens',v_rows,'cursor_anterior',v_before,'cursor_posterior',v_after,'limite_superior',v_boundary,'nao_lidas',v_unread);
END $$;

CREATE OR REPLACE FUNCTION sgtca.confirmar_leitura_canal(p_id_projeto uuid,p_ids_mensagens uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_ordem bigint;v_current bigint;v_changed integer;v_target uuid;v_watermark uuid;v_read_at timestamptz;v_unread bigint;v_corte bigint;
BEGIN
 v_ator:=sgtca._exigir_canal(p_id_projeto);
 IF p_ids_mensagens IS NULL OR cardinality(p_ids_mensagens) NOT BETWEEN 1 AND 50
  OR array_ndims(p_ids_mensagens) IS DISTINCT FROM 1
  OR EXISTS(SELECT 1 FROM unnest(p_ids_mensagens) x WHERE x IS NULL)
  OR(SELECT count(DISTINCT x) FROM unnest(p_ids_mensagens) x)<>cardinality(p_ids_mensagens) THEN RAISE EXCEPTION 'CANAL_LEITURA_INVALIDA';END IF;
 IF(SELECT count(*) FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=p_id_projeto AND r.id_usuario=v_ator AND r.id_mensagem=ANY(p_ids_mensagens))<>cardinality(p_ids_mensagens) THEN RAISE EXCEPTION 'CANAL_LEITURA_INVALIDA';END IF;
 v_corte:=sgtca._corte_canal_projeto(p_id_projeto);
 -- Recibos de antes da troca continuam guardados, mas mensagens arquivadas não podem mais ser confirmadas.
 IF EXISTS(SELECT 1 FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND id=ANY(p_ids_mensagens) AND ordem_canal<=v_corte) THEN RAISE EXCEPTION 'CANAL_LEITURA_INVALIDA';END IF;
 SELECT id,ordem_canal INTO v_target,v_ordem FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND id=ANY(p_ids_mensagens) ORDER BY ordem_canal DESC LIMIT 1;
 UPDATE sgtca.recibos_mensagens_canal SET lida_em=clock_timestamp()
 WHERE id_projeto=p_id_projeto AND id_usuario=v_ator AND id_mensagem=ANY(p_ids_mensagens) AND lida_em IS NULL;
 GET DIAGNOSTICS v_changed=ROW_COUNT;
 SELECT m.ordem_canal INTO v_current FROM sgtca.watermarks_canal w JOIN public.mensagens_projeto m ON m.id=w.id_mensagem WHERE w.id_projeto=p_id_projeto AND w.id_usuario=v_ator;
 IF v_current IS NULL OR v_ordem>v_current THEN
  INSERT INTO sgtca.watermarks_canal(id_projeto,id_usuario,id_mensagem) VALUES(p_id_projeto,v_ator,v_target)
  ON CONFLICT(id_projeto,id_usuario) DO UPDATE SET id_mensagem=EXCLUDED.id_mensagem;
 END IF;
 SELECT w.id_mensagem,r.lida_em INTO v_watermark,v_read_at FROM sgtca.watermarks_canal w
 JOIN sgtca.recibos_mensagens_canal r ON r.id_projeto=w.id_projeto AND r.id_usuario=w.id_usuario AND r.id_mensagem=w.id_mensagem
 WHERE w.id_projeto=p_id_projeto AND w.id_usuario=v_ator;
 IF v_changed>0 THEN PERFORM sgtca._registrar_evento(v_ator,'canal.leitura_confirmada','projeto',p_id_projeto,jsonb_build_object('id_mensagem',v_target,'quantidade',v_changed));END IF;
 SELECT count(*) INTO v_unread FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto AND m.ordem_canal>v_corte AND m.enviado_por<>v_ator
  AND NOT EXISTS(SELECT 1 FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=p_id_projeto AND r.id_usuario=v_ator AND r.id_mensagem=m.id AND r.lida_em IS NOT NULL);
 RETURN jsonb_build_object('id_projeto',p_id_projeto,'id_mensagem',v_watermark,'lido_ate',v_read_at,'nao_lidas',v_unread);
END $$;

-- Corpo da 037; o replay de uma requisição cuja mensagem foi arquivada passa a ser recusado (não devolve conteúdo arquivado).
CREATE OR REPLACE FUNCTION sgtca.enviar_mensagem_canal(p_id_projeto uuid,p_id_versao uuid,p_requisicao_cliente uuid,p_conteudo text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_m public.mensagens_projeto%ROWTYPE;v_autor jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_requisicao_cliente IS NULL THEN RAISE EXCEPTION 'CANAL_REQUISICAO_INVALIDA';END IF;
 IF p_conteudo IS NULL OR char_length(btrim(p_conteudo)) NOT BETWEEN 1 AND 2000
  OR p_conteudo ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
  RAISE EXCEPTION 'CANAL_CONTEUDO_INVALIDO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:mensagem:requisicao:'||v_ator::text||':'||p_requisicao_cliente::text,0));
 PERFORM sgtca._exigir_canal(p_id_projeto);
 SELECT * INTO v_m FROM public.enviar_mensagem_projeto(gen_random_uuid(),p_id_projeto,p_id_versao,v_ator,p_requisicao_cliente,p_conteudo);
 PERFORM sgtca._exigir_canal(p_id_projeto);
 IF v_m.ordem_canal<=sgtca._corte_canal_projeto(p_id_projeto) THEN RAISE EXCEPTION 'REQUISICAO_REUTILIZADA';END IF;
 SELECT jsonb_build_object('id',u.id,'nome',u.nome,'funcao',u.funcao) INTO v_autor
 FROM public.usuarios u WHERE u.id=v_m.enviado_por;
 RETURN jsonb_build_object('id',v_m.id,'id_projeto',v_m.id_projeto,'id_versao',v_m.id_versao,
  'enviado_por',v_m.enviado_por,'conteudo',v_m.conteudo,'criado_em',v_m.criado_em,
  'ordem_canal',v_m.ordem_canal::text,'autor',v_autor);
END $$;

-- Coordenação: trocas da campanha e leitura das mensagens arquivadas (somente leitura, auditada sem conteúdo).
CREATE FUNCTION sgtca.listar_trocas_orientador_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ciclo uuid;v_r jsonb;
BEGIN
 SELECT id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas WHERE id=p_id_campanha;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA';END IF;
 PERFORM sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,p_id_campanha]);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'id_projeto',t.id_projeto,'id_inscricao',t.id_inscricao,
   'aluno',a.nome,'orientador_anterior',pa.nome,'orientador_novo',pn.nome,'trocado_em',t.trocado_em,
   'justificativa',t.justificativa,'mensagens_arquivadas',t.ordem_corte_canal) ORDER BY t.trocado_em DESC,t.id),'[]'::jsonb)
 INTO v_r FROM sgtca.trocas_orientador_projeto t JOIN public.projetos_tca p ON p.id=t.id_projeto
  JOIN public.usuarios a ON a.id=p.id_aluno JOIN public.usuarios pa ON pa.id=t.id_professor_anterior
  JOIN public.usuarios pn ON pn.id=t.id_professor_novo WHERE t.id_campanha=p_id_campanha;
 RETURN jsonb_build_object('id_campanha',p_id_campanha,'trocas',v_r);
END $$;

CREATE FUNCTION sgtca.consultar_mensagens_arquivadas_projeto(p_id_projeto uuid,p_limite integer,p_antes_ordem bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_campanha uuid;v_ciclo uuid;v_corte bigint;v_rows jsonb;v_min bigint;v_trocas jsonb;v_mais boolean;v_n integer;
BEGIN
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO';END IF;
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CANAL_LIMITE_INVALIDO';END IF;
 IF p_antes_ordem IS NOT NULL AND p_antes_ordem<1 THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 SELECT i.id_campanha,c.id_ciclo INTO v_campanha,v_ciclo FROM public.projetos_tca p
  JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE p.id=p_id_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO';END IF;
 v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_campanha]);
 v_corte:=sgtca._corte_canal_projeto(p_id_projeto);
 IF v_corte=0 AND NOT EXISTS(SELECT 1 FROM sgtca.trocas_orientador_projeto WHERE id_projeto=p_id_projeto) THEN RAISE EXCEPTION 'CANAL_SEM_ARQUIVO';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'trocado_em',t.trocado_em,'orientador_anterior',pa.nome,'orientador_novo',pn.nome,
   'justificativa',t.justificativa,'mensagens_arquivadas_ate',t.ordem_corte_canal) ORDER BY t.trocado_em,t.id),'[]'::jsonb)
 INTO v_trocas FROM sgtca.trocas_orientador_projeto t JOIN public.usuarios pa ON pa.id=t.id_professor_anterior
  JOIN public.usuarios pn ON pn.id=t.id_professor_novo WHERE t.id_projeto=p_id_projeto;
 WITH page AS(
  SELECT m.* FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto AND m.ordem_canal<=v_corte
   AND(p_antes_ordem IS NULL OR m.ordem_canal<p_antes_ordem) ORDER BY m.ordem_canal DESC LIMIT p_limite)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'id_versao',p.id_versao,'conteudo',p.conteudo,'criado_em',p.criado_em,
   'ordem_canal',p.ordem_canal::text,'autor',jsonb_build_object('nome',u.nome,'funcao',u.funcao)) ORDER BY p.ordem_canal),'[]'::jsonb),
   min(p.ordem_canal),count(*)
 INTO v_rows,v_min,v_n FROM page p JOIN public.usuarios u ON u.id=p.enviado_por;
 v_mais:=v_min IS NOT NULL AND EXISTS(SELECT 1 FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND ordem_canal<v_min);
 PERFORM sgtca._registrar_evento(v_ator,'canal.arquivo_consultado','projeto',p_id_projeto,
  jsonb_build_object('quantidade',v_n,'antes_ordem',p_antes_ordem));
 RETURN jsonb_build_object('id_projeto',p_id_projeto,'trocas',v_trocas,'mensagens',v_rows,
  'cursor_anterior',CASE WHEN v_mais THEN v_min::text END);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._troca_orientador_append_only()','sgtca._troca_orientador_em_curso(uuid,uuid,uuid,uuid,uuid,uuid)',
  'sgtca._corte_canal_projeto(uuid)','sgtca._coordena_projeto(uuid)','sgtca._projeto_identidade_038()','sgtca._inscricao_contexto_038()',
  'sgtca.reatribuir_inscricao_campanha(uuid,uuid,text)','sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid)',
  'sgtca.confirmar_leitura_canal(uuid,uuid[])','sgtca.enviar_mensagem_canal(uuid,uuid,uuid,text)',
  'sgtca.listar_trocas_orientador_campanha(uuid)','sgtca.consultar_mensagens_arquivadas_projeto(uuid,integer,bigint)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.reatribuir_inscricao_campanha(uuid,uuid,text),sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid),
 sgtca.confirmar_leitura_canal(uuid,uuid[]),sgtca.enviar_mensagem_canal(uuid,uuid,uuid,text),
 sgtca.listar_trocas_orientador_campanha(uuid),sgtca.consultar_mensagens_arquivadas_projeto(uuid,integer,bigint) TO sgtca_api;
COMMIT;
