-- F03/P1 fundação transicional. Não ativa criação de workspace; 039 deve
-- reconciliar inscrições confirmadas antes de substituir os gates abaixo.
BEGIN;
LOCK TABLE public.projetos_tca, sgtca.inscricoes_campanhas,
  sgtca.ofertas_orientacao, sgtca.campanhas_academicas IN ACCESS EXCLUSIVE MODE;

ALTER TABLE sgtca.inscricoes_campanhas
  ADD COLUMN IF NOT EXISTS id_ciclo uuid,
  ADD COLUMN IF NOT EXISTS id_etapa uuid,
  ADD COLUMN IF NOT EXISTS id_professor uuid;
ALTER TABLE public.projetos_tca
  ADD COLUMN IF NOT EXISTS id_inscricao_campanha uuid,
  ADD COLUMN IF NOT EXISTS id_ciclo uuid,
  ADD COLUMN IF NOT EXISTS id_etapa uuid;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i
    JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
    JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
    WHERE o.id_campanha IS DISTINCT FROM i.id_campanha
      OR (i.id_ciclo IS NOT NULL AND i.id_ciclo IS DISTINCT FROM c.id_ciclo)
      OR (i.id_etapa IS NOT NULL AND i.id_etapa IS DISTINCT FROM o.id_etapa)
      OR (i.id_professor IS NOT NULL AND i.id_professor IS DISTINCT FROM o.id_professor))
    OR EXISTS (SELECT id_projeto_legado FROM sgtca.inscricoes_campanhas
      WHERE id_projeto_legado IS NOT NULL GROUP BY id_projeto_legado HAVING count(*)<>1)
    OR EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i
      JOIN public.projetos_tca p ON p.id=i.id_projeto_legado
      JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
      JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
      WHERE c.legado IS NOT TRUE OR i.estado IS DISTINCT FROM 'confirmada'
        OR p.id_aluno IS DISTINCT FROM i.id_aluno
        OR p.id_professor IS DISTINCT FROM o.id_professor) THEN
    RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';
  END IF;
END $$;

UPDATE sgtca.inscricoes_campanhas i
SET id_ciclo=c.id_ciclo,id_etapa=o.id_etapa,id_professor=o.id_professor
FROM sgtca.campanhas_academicas c,sgtca.ofertas_orientacao o
WHERE c.id=i.id_campanha AND o.id=i.id_oferta
  AND (i.id_ciclo,i.id_etapa,i.id_professor) IS DISTINCT FROM (c.id_ciclo,o.id_etapa,o.id_professor);
-- Somente o vínculo explícito da fotografia 009/015 é evidência suficiente.
-- O lock exclusivo impede operações concorrentes. Suspende somente o carimbo
-- automático durante esta associação técnica; restaura exatamente seu modo.
DO $$ DECLARE v_modo "char"; BEGIN
  SELECT tgenabled INTO v_modo FROM pg_trigger
    WHERE tgrelid='public.projetos_tca'::regclass AND tgname='trg_projetos_atualizado_em';
  IF v_modo IS NOT NULL THEN
    ALTER TABLE public.projetos_tca DISABLE TRIGGER trg_projetos_atualizado_em;
  END IF;
  UPDATE public.projetos_tca p
  SET id_inscricao_campanha=i.id,id_ciclo=i.id_ciclo,id_etapa=i.id_etapa
  FROM sgtca.inscricoes_campanhas i WHERE i.id_projeto_legado=p.id
    AND p.id_inscricao_campanha IS NULL AND p.id_ciclo IS NULL AND p.id_etapa IS NULL;
  IF v_modo='O' THEN ALTER TABLE public.projetos_tca ENABLE TRIGGER trg_projetos_atualizado_em;
  ELSIF v_modo='A' THEN ALTER TABLE public.projetos_tca ENABLE ALWAYS TRIGGER trg_projetos_atualizado_em;
  ELSIF v_modo='R' THEN ALTER TABLE public.projetos_tca ENABLE REPLICA TRIGGER trg_projetos_atualizado_em;
  END IF;
END $$;

ALTER TABLE sgtca.inscricoes_campanhas ALTER COLUMN id_ciclo SET NOT NULL,
  ALTER COLUMN id_etapa SET NOT NULL,ALTER COLUMN id_professor SET NOT NULL;
ALTER TABLE public.projetos_tca ALTER COLUMN tema_proposto DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_campanha_contexto_038 ON sgtca.campanhas_academicas(id,id_ciclo);
CREATE UNIQUE INDEX IF NOT EXISTS uq_oferta_contexto_038 ON sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inscricao_contexto_038 ON sgtca.inscricoes_campanhas(id,id_ciclo,id_etapa,id_aluno,id_professor);
CREATE UNIQUE INDEX IF NOT EXISTS uq_projeto_inscricao_038 ON public.projetos_tca(id_inscricao_campanha);
-- A unicidade global existente permanece até a ativação contextual autorizada.
CREATE UNIQUE INDEX IF NOT EXISTS uq_projeto_aluno_contexto_038 ON public.projetos_tca(id_aluno,id_ciclo,id_etapa);

DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='sgtca.inscricoes_campanhas'::regclass AND conname='fk_inscricao_ciclo_038') THEN
    ALTER TABLE sgtca.inscricoes_campanhas ADD CONSTRAINT fk_inscricao_ciclo_038
      FOREIGN KEY(id_campanha,id_ciclo) REFERENCES sgtca.campanhas_academicas(id,id_ciclo) ON DELETE RESTRICT;
    ALTER TABLE sgtca.inscricoes_campanhas ADD CONSTRAINT fk_inscricao_oferta_038
      FOREIGN KEY(id_oferta,id_campanha,id_etapa,id_professor) REFERENCES sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor) ON DELETE RESTRICT;
    ALTER TABLE public.projetos_tca ADD CONSTRAINT fk_projeto_inscricao_038
      FOREIGN KEY(id_inscricao_campanha,id_ciclo,id_etapa,id_aluno,id_professor)
      REFERENCES sgtca.inscricoes_campanhas(id,id_ciclo,id_etapa,id_aluno,id_professor) ON DELETE RESTRICT;
    ALTER TABLE public.projetos_tca ADD CONSTRAINT chk_projeto_contexto_038 CHECK
      (num_nonnulls(id_inscricao_campanha,id_ciclo,id_etapa) IN (0,3));
    ALTER TABLE public.projetos_tca ADD CONSTRAINT chk_projeto_tema_038 CHECK
      (tema_proposto IS NULL OR (tema_proposto=btrim(tema_proposto) AND char_length(tema_proposto) BETWEEN 10 AND 300));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION sgtca._projeto_identidade_038() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
  IF TG_OP='INSERT' THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL'; END IF;
  IF (NEW.id,NEW.id_aluno,NEW.id_professor,NEW.id_inscricao_campanha,NEW.id_ciclo,NEW.id_etapa)
    IS DISTINCT FROM (OLD.id,OLD.id_aluno,OLD.id_professor,OLD.id_inscricao_campanha,OLD.id_ciclo,OLD.id_etapa) THEN
    RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS projeto_identidade_038 ON public.projetos_tca;
CREATE TRIGGER projeto_identidade_038 BEFORE INSERT OR UPDATE ON public.projetos_tca
  FOR EACH ROW EXECUTE FUNCTION sgtca._projeto_identidade_038();

CREATE OR REPLACE FUNCTION sgtca._inscricao_contexto_038() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$ BEGIN
  IF TG_OP='INSERT' THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL'; END IF;
  IF (NEW.estado,NEW.id_oferta) IS DISTINCT FROM (OLD.estado,OLD.id_oferta)
    AND EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=OLD.id) THEN
    RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';
  END IF;
  IF (NEW.id,NEW.id_campanha,NEW.id_aluno,NEW.id_projeto_legado,NEW.requisicao_id,NEW.confirmada_em)
    IS DISTINCT FROM (OLD.id,OLD.id_campanha,OLD.id_aluno,OLD.id_projeto_legado,OLD.requisicao_id,OLD.confirmada_em) THEN
    RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';
  END IF;
  IF NEW.id_oferta IS NOT DISTINCT FROM OLD.id_oferta AND
    (NEW.id_ciclo,NEW.id_etapa,NEW.id_professor) IS DISTINCT FROM (OLD.id_ciclo,OLD.id_etapa,OLD.id_professor) THEN
    RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';
  END IF;
  -- A reatribuição sem workspace mantém o comportamento anterior, mas deriva
  -- os novos campos exclusivamente da oferta escolhida, conferida pela FK.
  SELECT c.id_ciclo,o.id_etapa,o.id_professor INTO NEW.id_ciclo,NEW.id_etapa,NEW.id_professor
    FROM sgtca.campanhas_academicas c JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id
    WHERE c.id=NEW.id_campanha AND o.id=NEW.id_oferta;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inscricao_contexto_038 ON sgtca.inscricoes_campanhas;
CREATE TRIGGER inscricao_contexto_038 BEFORE INSERT OR UPDATE ON sgtca.inscricoes_campanhas
 FOR EACH ROW EXECUTE FUNCTION sgtca._inscricao_contexto_038();

ALTER FUNCTION sgtca._projeto_identidade_038() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._inscricao_contexto_038() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._projeto_identidade_038(),sgtca._inscricao_contexto_038()
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api;
-- SELECT interno, nenhum grant API.
GRANT SELECT(id_inscricao_campanha) ON public.projetos_tca TO sgtca_owner;
CREATE OR REPLACE FUNCTION sgtca.inscrever_em_campanha(
    p_id_campanha UUID, p_id_oferta UUID, p_requisicao_id UUID
) RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_o sgtca.ofertas_orientacao%ROWTYPE;
    v_existente sgtca.inscricoes_campanhas%ROWTYPE; v_id UUID; v_agora TIMESTAMPTZ;
BEGIN
    IF p_id_campanha IS NULL OR p_id_oferta IS NULL OR p_requisicao_id IS NULL THEN
        RAISE EXCEPTION 'SGTCA_INSCRICAO_INVALIDA';
    END IF;
    v_ator:=sgtca.exigir_ator();
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:campanha:aluno:'||p_id_campanha::text||':'||v_ator::text,0));
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR SHARE;
    IF NOT FOUND OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    RAISE EXCEPTION 'SGTCA_INSCRICAO_EM_TRANSICAO';
    SELECT * INTO v_existente FROM sgtca.inscricoes_campanhas
        WHERE id_campanha=v_c.id AND id_aluno=v_ator FOR UPDATE;
    IF FOUND THEN
        IF v_existente.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
        IF v_existente.requisicao_id=p_requisicao_id AND v_existente.id_oferta=p_id_oferta THEN
            RETURN jsonb_build_object('id_inscricao',v_existente.id,'id_oferta',v_existente.id_oferta,
                'confirmada_em',v_existente.confirmada_em,'replay',true,'agora_servidor',clock_timestamp());
        END IF;
        RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';
    END IF;
    SELECT * INTO v_o FROM sgtca.ofertas_orientacao WHERE id=p_id_oferta FOR UPDATE;
    IF NOT FOUND OR v_o.id_campanha IS DISTINCT FROM v_c.id OR v_o.ativa IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
    END IF;
    -- Concessões do orientador não podem ser revogadas durante a confirmação.
    -- Não aguardar um segundo ator evita ciclos entre contas com funções acumuladas.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_o.id_professor::text,0)) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    PERFORM p.id FROM public.usuarios p WHERE p.id=v_o.id_professor AND p.ativo IS TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
    -- Mantém os vínculos e a estrutura escolar usados nesta decisão até o commit.
    PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
        JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
        JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
        JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
        JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
        WHERE vat.id_aluno=v_ator AND vat.legado IS FALSE AND t.id_ciclo=v_c.id_ciclo AND t.id_etapa=v_o.id_etapa
        ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;
    v_agora:=clock_timestamp();
    -- Relógio e vigências são avaliados depois de todas as esperas de locks.
    PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IS DISTINCT FROM 'aberta' THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA';
    END IF;
    IF sgtca._possui_permissao(v_o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
    END IF;
    IF sgtca._campanha_aluno_elegivel(v_ator,v_c.id,v_o.id_etapa,v_agora) IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';
    END IF;
    UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora WHERE id=v_o.id AND ocupadas<capacidade;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
    INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em)
        VALUES(v_c.id,v_o.id,v_ator,p_requisicao_id,v_agora) RETURNING id INTO v_id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_confirmada','inscricao_campanha',v_id,
        jsonb_build_object('id_campanha',v_c.id,'id_oferta',v_o.id));
    RETURN jsonb_build_object('id_inscricao',v_id,'id_oferta',v_o.id,'confirmada_em',v_agora,'replay',false,'agora_servidor',v_agora);
END $$;

CREATE OR REPLACE FUNCTION sgtca.cancelar_inscricao_campanha(
    p_id_inscricao UUID, p_justificativa TEXT
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE; v_ciclo UUID;
BEGIN
    IF p_id_inscricao IS NULL OR p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
      RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
    SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i
      WHERE i.id=p_id_inscricao FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
    SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha;
    v_ator := sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  IF EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=v_i.id) THEN
    RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';
  END IF;
    IF v_i.estado <> 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
    PERFORM 1 FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta FOR UPDATE;
    UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=clock_timestamp(),
      cancelada_por=v_ator,motivo_cancelamento=trim(p_justificativa) WHERE id=v_i.id AND estado='confirmada';
    UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=clock_timestamp()
      WHERE id=v_i.id_oferta AND ocupadas>0;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_cancelada','inscricao_campanha',v_i.id,
      jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta',v_i.id_oferta,'justificativa_registrada',true));
    RETURN v_i.id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca.reatribuir_inscricao_campanha(
    p_id_inscricao UUID, p_id_nova_oferta UUID, p_justificativa TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE;
  v_antiga sgtca.ofertas_orientacao%ROWTYPE; v_nova sgtca.ofertas_orientacao%ROWTYPE;
  v_ciclo UUID; v_agora TIMESTAMPTZ;
BEGIN
  IF p_id_inscricao IS NULL OR p_id_nova_oferta IS NULL OR p_justificativa IS NULL
     OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i
    WHERE i.id=p_id_inscricao FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c
    WHERE c.id=v_i.id_campanha FOR SHARE;
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  IF EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=v_i.id) THEN
    RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';
  END IF;
  IF v_i.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
  IF v_i.id_oferta=p_id_nova_oferta THEN RAISE EXCEPTION 'SGTCA_OFERTA_INALTERADA'; END IF;

  PERFORM 1 FROM sgtca.ofertas_orientacao
    WHERE id IN (v_i.id_oferta,p_id_nova_oferta) ORDER BY id FOR UPDATE;
  SELECT * INTO v_antiga FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta;
  SELECT * INTO v_nova FROM sgtca.ofertas_orientacao WHERE id=p_id_nova_oferta;
  IF v_nova.id IS NULL OR v_nova.id_campanha IS DISTINCT FROM v_i.id_campanha OR v_nova.ativa IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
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
  IF sgtca._campanha_aluno_elegivel(v_i.id_aluno,v_i.id_campanha,v_nova.id_etapa,v_agora) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';
  END IF;

  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora
    WHERE id=v_nova.id AND ocupadas<capacidade;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=v_agora
    WHERE id=v_antiga.id AND ocupadas>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;
  UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_reatribuida','inscricao_campanha',v_i.id,
    jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
      'id_oferta_nova',v_nova.id,'justificativa',trim(p_justificativa)));
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora);
END;
$$;

CREATE OR REPLACE FUNCTION public.inscrever_aluno_atomico(
    p_id_aluno UUID, p_id_professor UUID, p_tema TEXT
)
RETURNS JSON LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_vaga public.vagas_orientacao%ROWTYPE;
    v_projeto_id UUID;
BEGIN
    IF p_id_aluno IS NULL THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;

    -- SHARE impede alteração de ativo/função até o fim da transação.
    -- Quando houver dois perfis, adquirir na mesma ordem para evitar inversões.
    PERFORM id FROM public.usuarios
    WHERE id IN (p_id_aluno, p_id_professor) ORDER BY id FOR SHARE;

    IF NOT EXISTS (SELECT 1 FROM public.usuarios
        WHERE id = p_id_aluno AND ativo IS TRUE AND funcao = 'aluno') THEN
        RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.usuarios
        WHERE id = p_id_professor AND ativo IS TRUE AND funcao = 'professor') THEN
        RAISE EXCEPTION 'PROFESSOR_NAO_ENCONTRADO';
    END IF;

    RAISE EXCEPTION 'SGTCA_INSCRICAO_EM_TRANSICAO';
    -- Serializa tentativas da mesma conta, inclusive em orientadores diferentes.
    PERFORM pg_advisory_xact_lock(hashtextextended('inscricao:' || p_id_aluno::TEXT, 0));
    IF EXISTS (SELECT 1 FROM public.projetos_tca WHERE id_aluno = p_id_aluno) THEN
        RAISE EXCEPTION 'JA_INSCRITO';
    END IF;

    SELECT * INTO v_vaga FROM public.vagas_orientacao
    WHERE id_professor = p_id_professor FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PROFESSOR_NAO_ENCONTRADO'; END IF;
    IF (v_vaga.vagas_ocupadas < v_vaga.limite_vagas) IS NOT TRUE THEN
        RAISE EXCEPTION 'VAGAS_ESGOTADAS';
    END IF;

    UPDATE public.vagas_orientacao SET vagas_ocupadas = vagas_ocupadas + 1
    WHERE id = v_vaga.id;
    INSERT INTO public.projetos_tca (id_aluno, id_professor, tema_proposto, status)
    VALUES (p_id_aluno, p_id_professor, p_tema, 'inscrito') RETURNING id INTO v_projeto_id;
    RETURN json_build_object('id_projeto', v_projeto_id, 'id_aluno', p_id_aluno,
        'id_professor', p_id_professor, 'tema_proposto', p_tema, 'status', 'inscrito');
END;
$$;
COMMIT;
