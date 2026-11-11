-- J01: ativação somente após reconciliação integral e pré-requisitos 040.
BEGIN;
LOCK TABLE public.projetos_tca,sgtca.inscricoes_campanhas,
 sgtca.ofertas_orientacao,sgtca.campanhas_academicas IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF to_regprocedure('sgtca.consultar_projeto_proprio(uuid)') IS NULL THEN RAISE EXCEPTION 'SGTCA_PRE_REQUISITOS_AUSENTES';END IF;
 -- Nenhum contador, relação ou identidade histórica é reparado por suposição.
 IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
  LEFT JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  LEFT JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE o.id IS NULL OR c.id IS NULL OR c.legado IS NULL
   OR (i.id_ciclo,i.id_etapa,i.id_professor) IS DISTINCT FROM (c.id_ciclo,o.id_etapa,o.id_professor)
   OR i.id_campanha IS DISTINCT FROM o.id_campanha)
 OR EXISTS(SELECT 1 FROM sgtca.ofertas_orientacao o WHERE o.ocupadas IS DISTINCT FROM
  (SELECT count(*)::integer FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada'))
 OR EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  LEFT JOIN public.projetos_tca p ON p.id=i.id_projeto_legado
  WHERE i.id_projeto_legado IS NOT NULL AND (c.legado IS NOT TRUE OR p.id IS NULL
   OR i.estado IS DISTINCT FROM 'confirmada' OR p.id_inscricao_campanha IS DISTINCT FROM i.id
   OR (p.id_aluno,p.id_professor,p.id_ciclo,p.id_etapa) IS DISTINCT FROM (i.id_aluno,i.id_professor,i.id_ciclo,i.id_etapa)))
 OR EXISTS(SELECT 1 FROM public.projetos_tca p LEFT JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
  LEFT JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE p.id_inscricao_campanha IS NOT NULL AND(i.id IS NULL OR i.estado IS DISTINCT FROM 'confirmada'
   OR (p.id_aluno,p.id_professor,p.id_ciclo,p.id_etapa) IS DISTINCT FROM(i.id_aluno,i.id_professor,i.id_ciclo,i.id_etapa)
   OR (c.legado IS TRUE AND i.id_projeto_legado IS DISTINCT FROM p.id)))
 OR EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE c.legado IS TRUE AND i.estado='confirmada' AND (i.id_projeto_legado IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=i.id_projeto_legado AND p.id_inscricao_campanha=i.id)))
 OR EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas WHERE estado='confirmada' GROUP BY id_aluno,id_ciclo,id_etapa HAVING count(*)>1)
 OR EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
  JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha AND c.legado IS FALSE
  JOIN public.projetos_tca p ON p.id_aluno=i.id_aluno AND p.id_ciclo IS NULL
  WHERE i.estado='confirmada') THEN
  RAISE EXCEPTION 'SGTCA_ATIVACAO_CONTEXTUAL_INCONSISTENTE';
 END IF;
END $$;

-- Acesso de migração exclusivo; a função de runtime permanece fechada durante
-- a reconstrução. Os triggers são restaurados antes de qualquer COMMIT.
ALTER TABLE public.projetos_tca DISABLE TRIGGER projeto_identidade_038;
ALTER TABLE sgtca.inscricoes_campanhas DISABLE TRIGGER inscricao_contexto_038;
-- Somente unicidade global de uma coluna; não remover FK, PK ou índices 038.
DO $$ DECLARE v record;BEGIN
 FOR v IN SELECT conname FROM pg_constraint WHERE conrelid='public.projetos_tca'::regclass
  AND contype='u' AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='public.projetos_tca'::regclass AND attname='id_aluno')]::smallint[] LOOP
  EXECUTE format('ALTER TABLE public.projetos_tca DROP CONSTRAINT %I',v.conname);
 END LOOP;
END $$;
WITH novos AS(
 INSERT INTO public.projetos_tca(id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa,criado_em,atualizado_em)
 SELECT i.id_aluno,i.id_professor,NULL,'inscrito',i.id,i.id_ciclo,i.id_etapa,i.confirmada_em,i.confirmada_em
 FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha AND c.legado IS FALSE
 WHERE i.estado='confirmada' AND NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id_inscricao_campanha=i.id)
 RETURNING id,id_inscricao_campanha
)
INSERT INTO sgtca.eventos_auditoria(ator_tipo,id_ator,ator_referencia,acao,recurso,id_recurso,metadados)
SELECT 'migracao',NULL,'202610250041','projeto.workspace_reconciliado','projeto',id,
 jsonb_build_object('id_inscricao',id_inscricao_campanha) FROM novos;

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE i.estado='confirmada' AND c.legado IS FALSE AND NOT EXISTS(SELECT 1 FROM public.projetos_tca p
   WHERE p.id_inscricao_campanha=i.id AND(p.id_aluno,p.id_professor,p.id_ciclo,p.id_etapa)=(i.id_aluno,i.id_professor,i.id_ciclo,i.id_etapa))) THEN
  RAISE EXCEPTION 'SGTCA_ATIVACAO_CONTEXTUAL_INCONSISTENTE';END IF;
END $$;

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
 ELSIF(NEW.id,NEW.id_aluno,NEW.id_professor,NEW.id_inscricao_campanha,NEW.id_ciclo,NEW.id_etapa)
  IS DISTINCT FROM(OLD.id,OLD.id_aluno,OLD.id_professor,OLD.id_inscricao_campanha,OLD.id_ciclo,OLD.id_etapa) THEN
  RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';
 END IF;RETURN NEW;
END $$;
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
   AND EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=OLD.id) THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
  IF(NEW.id,NEW.id_campanha,NEW.id_aluno,NEW.id_projeto_legado,NEW.requisicao_id,NEW.confirmada_em)
   IS DISTINCT FROM(OLD.id,OLD.id_campanha,OLD.id_aluno,OLD.id_projeto_legado,OLD.requisicao_id,OLD.confirmada_em) THEN
   RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';END IF;
  IF NEW.id_oferta IS NOT DISTINCT FROM OLD.id_oferta AND
   (NEW.id_ciclo,NEW.id_etapa,NEW.id_professor) IS DISTINCT FROM(OLD.id_ciclo,OLD.id_etapa,OLD.id_professor) THEN
   RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';END IF;
  -- Mantém somente a intervenção anterior sem workspace. Contexto novo é
  -- derivado da oferta; inscrições ligadas continuam bloqueadas acima.
  SELECT c.id_ciclo,o.id_etapa,o.id_professor INTO NEW.id_ciclo,NEW.id_etapa,NEW.id_professor
   FROM sgtca.campanhas_academicas c JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id
   WHERE c.id=NEW.id_campanha AND o.id=NEW.id_oferta;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';END IF;
 END IF;RETURN NEW;
END $$;
ALTER TABLE public.projetos_tca ENABLE TRIGGER projeto_identidade_038;
ALTER TABLE sgtca.inscricoes_campanhas ENABLE TRIGGER inscricao_contexto_038;

-- Invariante ao fim de cada transação em ambas as direções. Sem chave GUC.
CREATE FUNCTION sgtca._workspace_integridade_041() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_id uuid;v_i record;v_p record;BEGIN
 IF TG_TABLE_NAME='inscricoes_campanhas' THEN v_id:=COALESCE(NEW.id,OLD.id);
 ELSE v_id:=COALESCE(NEW.id_inscricao_campanha,OLD.id_inscricao_campanha);END IF;
 IF v_id IS NULL THEN RETURN NULL;END IF;
 SELECT i.*,c.legado INTO v_i FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha WHERE i.id=v_id;
 IF NOT FOUND THEN
  IF EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=v_id) THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
  RETURN NULL;
 END IF;
 SELECT * INTO v_p FROM public.projetos_tca WHERE id_inscricao_campanha=v_id;
 IF FOUND THEN
  IF v_i.estado IS DISTINCT FROM 'confirmada'
   OR(v_p.id_aluno,v_p.id_professor,v_p.id_ciclo,v_p.id_etapa) IS DISTINCT FROM(v_i.id_aluno,v_i.id_professor,v_i.id_ciclo,v_i.id_etapa)
   OR(v_i.legado IS TRUE AND v_i.id_projeto_legado IS DISTINCT FROM v_p.id) THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
 ELSIF v_i.estado='confirmada' THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
 RETURN NULL;
END $$;
ALTER FUNCTION sgtca._workspace_integridade_041() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._workspace_integridade_041() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE CONSTRAINT TRIGGER inscricao_workspace_041 AFTER INSERT OR UPDATE OR DELETE ON sgtca.inscricoes_campanhas
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sgtca._workspace_integridade_041();
CREATE CONSTRAINT TRIGGER projeto_workspace_041 AFTER INSERT OR UPDATE OR DELETE ON public.projetos_tca
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sgtca._workspace_integridade_041();
GRANT INSERT(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa,criado_em,atualizado_em)
 ON public.projetos_tca TO sgtca_owner;
CREATE POLICY sgtca_owner_projeto_inscricao_041 ON public.projetos_tca FOR INSERT TO sgtca_owner
 WITH CHECK(id_inscricao_campanha IS NOT NULL AND id_ciclo IS NOT NULL AND id_etapa IS NOT NULL AND tema_proposto IS NULL AND status::text='inscrito');
CREATE OR REPLACE FUNCTION sgtca.inscrever_em_campanha(p_id_campanha uuid,p_id_oferta uuid,p_requisicao_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_c sgtca.campanhas_academicas%ROWTYPE;v_o sgtca.ofertas_orientacao%ROWTYPE;
 v_i sgtca.inscricoes_campanhas%ROWTYPE;v_id uuid;v_projeto uuid;v_agora timestamptz;v_contexto record;
BEGIN
 IF p_id_campanha IS NULL OR p_id_oferta IS NULL OR p_requisicao_id IS NULL THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_INVALIDA';END IF;
 v_ator:=sgtca.exigir_ator();
 IF NOT EXISTS(SELECT 1 FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE AND funcao::text='aluno') THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';END IF;
 -- Descoberta sem lock de linha. Nenhum campo descoberto autoriza a ação.
 SELECT c.id_ciclo,o.id_etapa INTO v_contexto FROM sgtca.campanhas_academicas c
  JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id WHERE c.id=p_id_campanha AND o.id=p_id_oferta AND c.legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:contexto:'||v_ator::text||':'||v_contexto.id_ciclo::text||':'||v_contexto.id_etapa::text,0));
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA';END IF;
 PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 SELECT * INTO v_o FROM sgtca.ofertas_orientacao WHERE id=p_id_oferta FOR UPDATE;
 IF NOT FOUND OR v_o.id_campanha IS DISTINCT FROM v_c.id OR (v_c.id_ciclo,v_o.id_etapa) IS DISTINCT FROM(v_contexto.id_ciclo,v_contexto.id_etapa) THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 SELECT * INTO v_i FROM sgtca.inscricoes_campanhas WHERE id_aluno=v_ator AND(id_campanha=v_c.id OR requisicao_id=p_requisicao_id) ORDER BY id LIMIT 1 FOR UPDATE;
 IF FOUND THEN
  IF v_i.id_campanha IS DISTINCT FROM v_c.id OR v_i.id_oferta IS DISTINCT FROM p_id_oferta OR v_i.requisicao_id IS DISTINCT FROM p_requisicao_id THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';END IF;
  IF v_i.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA';END IF;
  SELECT p.id INTO v_projeto FROM public.projetos_tca p WHERE p.id_inscricao_campanha=v_i.id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
  PERFORM sgtca._bloquear_contexto_projeto_040(v_projeto);
  PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',v_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_i.id_oferta,'id_projeto',v_projeto,'confirmada_em',v_i.confirmada_em,'replay',true,'agora_servidor',clock_timestamp());
 END IF;
 -- Confirmações em outra campanha da mesma etapa também ficam serializadas.
 IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas WHERE id_aluno=v_ator AND id_ciclo=v_c.id_ciclo AND id_etapa=v_o.id_etapa)
  OR EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_aluno=v_ator AND id_ciclo=v_c.id_ciclo AND id_etapa=v_o.id_etapa) THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_o.id_professor::text,0)) THEN RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';END IF;
 PERFORM u.id FROM public.usuarios u WHERE u.id=v_o.id_professor AND u.ativo IS TRUE AND u.funcao::text='professor' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
 JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
 JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
 JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
 WHERE vat.id_aluno=v_ator AND vat.legado IS FALSE AND t.id_ciclo=v_c.id_ciclo AND t.id_etapa=v_o.id_etapa
 ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;
 v_agora:=clock_timestamp();
 PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IS DISTINCT FROM 'aberta' THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA';END IF;
 IF v_o.ativa IS NOT TRUE OR sgtca._possui_permissao(v_o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 IF sgtca._campanha_aluno_elegivel(v_ator,v_c.id,v_o.id_etapa,v_agora) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';END IF;
 UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora WHERE id=v_o.id AND ocupadas<capacidade;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS';END IF;
 v_id:=gen_random_uuid();v_projeto:=gen_random_uuid();
 INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em,id_ciclo,id_etapa,id_professor)
 VALUES(v_id,v_c.id,v_o.id,v_ator,p_requisicao_id,v_agora,v_c.id_ciclo,v_o.id_etapa,v_o.id_professor);
 INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa,criado_em,atualizado_em)
 VALUES(v_projeto,v_ator,v_o.id_professor,NULL,'inscrito',v_id,v_c.id_ciclo,v_o.id_etapa,v_agora,v_agora);
 PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_confirmada','inscricao_campanha',v_id,jsonb_build_object('id_campanha',v_c.id,'id_oferta',v_o.id,'id_projeto',v_projeto));
 RETURN jsonb_build_object('id_inscricao',v_id,'id_oferta',v_o.id,'id_projeto',v_projeto,'confirmada_em',v_agora,'replay',false,'agora_servidor',v_agora);
END $$;
CREATE OR REPLACE FUNCTION sgtca.consultar_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ;
    v_elegivel BOOLEAN; v_gerencia BOOLEAN; v_pode_inscrever BOOLEAN; v_inscricao JSONB; v_ofertas JSONB;
BEGIN
    IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
    v_ator:=sgtca.exigir_ator();
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_agora:=clock_timestamp();
    v_gerencia:=sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_pode_inscrever:=sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_elegivel:=sgtca._campanha_aluno_elegivel(v_ator,v_c.id,NULL,v_agora);
    IF v_gerencia IS NOT TRUE AND (v_pode_inscrever IS NOT TRUE OR v_elegivel IS NOT TRUE) THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    SELECT to_jsonb(x) INTO v_inscricao FROM (
        SELECT i.id,i.id_oferta,i.estado,i.confirmada_em,
          (SELECT p.id FROM public.projetos_tca p WHERE p.id_inscricao_campanha=i.id
           AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE) AS id_projeto
        FROM sgtca.inscricoes_campanhas i
        WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator
    ) x;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',o.id,'id_etapa',o.id_etapa,'id_professor',o.id_professor,
        'nome_professor',o.nome_professor_exibicao,'area_interesse',o.area_interesse,
        'capacidade',o.capacidade,'vagas_restantes',o.capacidade-o.ocupadas
        ) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
    WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE
        AND sgtca._possui_permissao(p.id,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
        AND (v_gerencia IS TRUE OR sgtca._campanha_aluno_elegivel(v_ator,v_c.id,o.id_etapa,v_agora) IS TRUE);
    RETURN jsonb_build_object('id',v_c.id,'nome',v_c.nome,
        'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
        'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
        'elegivel',v_elegivel,'inscricao',v_inscricao,'ofertas',v_ofertas,
        'acoes',jsonb_build_object(
            'inscrever',v_pode_inscrever AND v_elegivel AND v_inscricao IS NULL
                AND sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora)='aberta',
            'gerenciar',v_gerencia,
            'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;
COMMIT;
