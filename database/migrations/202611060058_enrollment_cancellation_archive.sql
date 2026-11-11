-- J01B: cancelamento de inscrição com projeto e reinscrição pela coordenação (decisões do usuário, 05–06/11/2026).
-- Cancelar com projeto não apaga nada: a inscrição fica cancelada, o projeto é ARQUIVADO (arquivado_em) e aluno e
-- orientador perdem o acesso (o acesso contextual exige inscrição confirmada). Só a coordenação consulta o projeto
-- arquivado (somente leitura, auditado). A reinscrição é só pela coordenação, que escolhe em cada caso:
--  * mesmo_projeto: reativa a inscrição e o projeto (versões, comentários e histórico voltam); mensagens anteriores
--    ficam arquivadas, como na troca de orientador;
--  * projeto_novo: nova inscrição e novo projeto na campanha; o antigo fica arquivado para sempre.
-- Recusas: banca existente ou projeto enviado/aprovado. Cada passo fica num registro append-only; as triggers de
-- identidade só aceitam as mudanças quando há registro gravado na MESMA transação (sem chave GUC).
BEGIN;

DO $$ BEGIN
 IF to_regclass('sgtca.trocas_orientador_projeto') IS NULL OR to_regprocedure('sgtca._coordena_projeto(uuid)') IS NULL
 OR to_regclass('public.uq_projeto_aluno_contexto_038') IS NULL
 OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='sgtca.inscricoes_campanhas'::regclass AND contype='u'
   AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='sgtca.inscricoes_campanhas'::regclass AND attname='id_campanha'),
                    (SELECT attnum FROM pg_attribute WHERE attrelid='sgtca.inscricoes_campanhas'::regclass AND attname='id_aluno')]::int2[]) THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- Estado de arquivamento no próprio projeto (necessário para a unicidade parcial).
ALTER TABLE public.projetos_tca ADD COLUMN arquivado_em timestamptz;
GRANT SELECT(arquivado_em),UPDATE(arquivado_em) ON public.projetos_tca TO sgtca_owner;
DROP INDEX public.uq_projeto_aluno_contexto_038;
CREATE UNIQUE INDEX uq_projeto_aluno_contexto_ativo_058 ON public.projetos_tca(id_aluno,id_ciclo,id_etapa) WHERE arquivado_em IS NULL;

-- Uma inscrição CONFIRMADA por aluno e campanha; as canceladas ficam como histórico.
DO $$ DECLARE c text; BEGIN
 SELECT conname INTO c FROM pg_constraint WHERE conrelid='sgtca.inscricoes_campanhas'::regclass AND contype='u'
  AND conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='sgtca.inscricoes_campanhas'::regclass AND attname='id_campanha'),
                   (SELECT attnum FROM pg_attribute WHERE attrelid='sgtca.inscricoes_campanhas'::regclass AND attname='id_aluno')]::int2[];
 EXECUTE format('ALTER TABLE sgtca.inscricoes_campanhas DROP CONSTRAINT %I',c);
END $$;
CREATE UNIQUE INDEX uq_inscricao_campanha_aluno_confirmada_058 ON sgtca.inscricoes_campanhas(id_campanha,id_aluno) WHERE estado='confirmada';
CREATE INDEX idx_inscricao_campanha_aluno_058 ON sgtca.inscricoes_campanhas(id_campanha,id_aluno);

CREATE TABLE sgtca.arquivamentos_projeto (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 acao text NOT NULL CHECK (acao IN ('cancelamento','reativacao','nova_inscricao')),
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 id_inscricao uuid NOT NULL REFERENCES sgtca.inscricoes_campanhas(id) ON DELETE RESTRICT,
 id_projeto uuid REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 id_oferta uuid NOT NULL REFERENCES sgtca.ofertas_orientacao(id) ON DELETE RESTRICT,
 id_inscricao_nova uuid REFERENCES sgtca.inscricoes_campanhas(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 id_projeto_novo uuid REFERENCES public.projetos_tca(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 ordem_corte_canal bigint CHECK (ordem_corte_canal IS NULL OR ordem_corte_canal>=0),
 justificativa text NOT NULL CHECK (char_length(justificativa) BETWEEN 8 AND 1000),
 registrado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 registrado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 transacao xid8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
 CHECK ((acao='nova_inscricao')=(id_inscricao_nova IS NOT NULL AND id_projeto_novo IS NOT NULL)),
 CHECK ((acao='reativacao')=(ordem_corte_canal IS NOT NULL)),
 CHECK (acao='nova_inscricao' OR id_projeto IS NOT NULL)
);
CREATE INDEX idx_arquivamentos_projeto ON sgtca.arquivamentos_projeto(id_projeto,registrado_em);
CREATE INDEX idx_arquivamentos_campanha ON sgtca.arquivamentos_projeto(id_campanha,registrado_em);
ALTER TABLE sgtca.arquivamentos_projeto OWNER TO sgtca_owner;
ALTER TABLE sgtca.arquivamentos_projeto ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.arquivamentos_projeto FORCE ROW LEVEL SECURITY;
CREATE POLICY arquivamentos_projeto_owner ON sgtca.arquivamentos_projeto FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.arquivamentos_projeto FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE FUNCTION sgtca._arquivamento_append_only() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'SGTCA_ARQUIVAMENTO_IMUTAVEL'; END $$;
CREATE TRIGGER arquivamento_append_only BEFORE UPDATE OR DELETE ON sgtca.arquivamentos_projeto FOR EACH ROW EXECUTE FUNCTION sgtca._arquivamento_append_only();
CREATE TRIGGER arquivamento_sem_truncate BEFORE TRUNCATE ON sgtca.arquivamentos_projeto FOR EACH STATEMENT EXECUTE FUNCTION sgtca._arquivamento_append_only();

CREATE FUNCTION sgtca._arquivamento_em_curso(p_acao text,p_inscricao uuid,p_projeto uuid,p_inscricao_nova uuid,p_projeto_novo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM sgtca.arquivamentos_projeto a WHERE a.transacao=pg_catalog.pg_current_xact_id() AND a.acao=p_acao
  AND (p_inscricao IS NULL OR a.id_inscricao=p_inscricao) AND (p_projeto IS NULL OR a.id_projeto=p_projeto)
  AND (p_inscricao_nova IS NULL OR a.id_inscricao_nova=p_inscricao_nova) AND (p_projeto_novo IS NULL OR a.id_projeto_novo=p_projeto_novo))
$$;

-- Corte do canal: última troca de orientador OU última reativação do mesmo projeto.
CREATE OR REPLACE FUNCTION sgtca._corte_canal_projeto(p_projeto uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT GREATEST(
  COALESCE((SELECT max(ordem_corte_canal) FROM sgtca.trocas_orientador_projeto WHERE id_projeto=p_projeto),0),
  COALESCE((SELECT max(ordem_corte_canal) FROM sgtca.arquivamentos_projeto WHERE id_projeto=p_projeto AND acao='reativacao'),0))
$$;

-- Identidade do projeto (corpo da 057) + inserção pela coordenação na reinscrição e mudança de arquivado_em.
CREATE OR REPLACE FUNCTION sgtca._projeto_identidade_038() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  IF current_user IS DISTINCT FROM 'sgtca_owner' OR num_nonnulls(NEW.id_inscricao_campanha,NEW.id_ciclo,NEW.id_etapa)<>3
   OR NEW.tema_proposto IS NOT NULL OR NEW.status::text IS DISTINCT FROM 'inscrito' OR NEW.arquivado_em IS NOT NULL THEN
   RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
  IF NEW.id_aluno IS DISTINCT FROM sgtca.exigir_ator()
   AND sgtca._arquivamento_em_curso('nova_inscricao',NULL,NULL,NEW.id_inscricao_campanha,NEW.id) IS NOT TRUE THEN
   RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
  IF NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
   WHERE i.id=NEW.id_inscricao_campanha AND i.estado='confirmada' AND c.legado IS FALSE
   AND(i.id_aluno,i.id_professor,i.id_ciclo,i.id_etapa)=(NEW.id_aluno,NEW.id_professor,NEW.id_ciclo,NEW.id_etapa)) THEN
   RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';END IF;
 ELSE
  IF(NEW.id,NEW.id_aluno,NEW.id_inscricao_campanha,NEW.id_ciclo,NEW.id_etapa)
   IS DISTINCT FROM(OLD.id,OLD.id_aluno,OLD.id_inscricao_campanha,OLD.id_ciclo,OLD.id_etapa) THEN
   RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';END IF;
  -- IFs aninhados: as verificações de registro só são avaliadas quando o campo realmente muda.
  IF NEW.id_professor IS DISTINCT FROM OLD.id_professor THEN
   IF NEW.id_professor IS NULL OR OLD.id_professor IS NULL OR OLD.id_inscricao_campanha IS NULL
    OR sgtca._troca_orientador_em_curso(OLD.id,OLD.id_inscricao_campanha,NULL,NULL,OLD.id_professor,NEW.id_professor) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL';END IF;
  END IF;
  IF NEW.arquivado_em IS DISTINCT FROM OLD.arquivado_em THEN
   IF OLD.id_inscricao_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_ARQUIVAMENTO_NAO_AUTORIZADO';END IF;
   IF NEW.arquivado_em IS NOT NULL THEN
    IF OLD.arquivado_em IS NOT NULL OR sgtca._arquivamento_em_curso('cancelamento',OLD.id_inscricao_campanha,OLD.id,NULL,NULL) IS NOT TRUE THEN
     RAISE EXCEPTION 'SGTCA_ARQUIVAMENTO_NAO_AUTORIZADO';END IF;
   ELSIF sgtca._arquivamento_em_curso('reativacao',OLD.id_inscricao_campanha,OLD.id,NULL,NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ARQUIVAMENTO_NAO_AUTORIZADO';END IF;
  END IF;
 END IF;RETURN NEW;
END $$;

-- Contexto da inscrição (corpo da 057) + cancelamento/reativação com projeto e inserção pela coordenação.
CREATE OR REPLACE FUNCTION sgtca._inscricao_contexto_038() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c record;BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.id_aluno IS DISTINCT FROM sgtca.exigir_ator()
   AND sgtca._arquivamento_em_curso('nova_inscricao',NULL,NULL,NEW.id,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';END IF;
  SELECT c.id_ciclo,o.id_etapa,o.id_professor INTO v_c FROM sgtca.campanhas_academicas c
   JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id WHERE c.id=NEW.id_campanha AND o.id=NEW.id_oferta AND c.legado IS FALSE;
  IF NOT FOUND OR NEW.estado IS DISTINCT FROM 'confirmada' OR NEW.id_projeto_legado IS NOT NULL
   OR num_nonnulls(NEW.id_ciclo,NEW.id_etapa,NEW.id_professor)<>3
   OR(NEW.id_ciclo,NEW.id_etapa,NEW.id_professor) IS DISTINCT FROM(v_c.id_ciclo,v_c.id_etapa,v_c.id_professor) THEN
   RAISE EXCEPTION 'SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE';END IF;
 ELSE
  IF(NEW.estado,NEW.id_oferta) IS DISTINCT FROM(OLD.estado,OLD.id_oferta)
   AND EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_inscricao_campanha=OLD.id) THEN
   IF NEW.estado IS NOT DISTINCT FROM OLD.estado THEN
    IF sgtca._troca_orientador_em_curso(NULL,OLD.id,OLD.id_oferta,NEW.id_oferta,NULL,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
   ELSIF NEW.id_oferta IS DISTINCT FROM OLD.id_oferta THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';
   ELSIF OLD.estado='confirmada' AND NEW.estado='cancelada' THEN
    IF sgtca._arquivamento_em_curso('cancelamento',OLD.id,NULL,NULL,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
   ELSIF OLD.estado='cancelada' AND NEW.estado='confirmada' THEN
    IF sgtca._arquivamento_em_curso('reativacao',OLD.id,NULL,NULL,NULL) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';END IF;
   ELSE RAISE EXCEPTION 'SGTCA_WORKSPACE_INDISPONIVEL';
   END IF;
  END IF;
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

-- Integridade adiada (corpo da 041): inscrição confirmada ⇔ projeto ativo; cancelada ⇔ projeto arquivado.
CREATE OR REPLACE FUNCTION sgtca._workspace_integridade_041() RETURNS trigger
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
  IF (v_i.estado='confirmada' AND v_p.arquivado_em IS NOT NULL) OR (v_i.estado='cancelada' AND v_p.arquivado_em IS NULL)
   OR v_i.estado NOT IN ('confirmada','cancelada')
   OR(v_p.id_aluno,v_p.id_professor,v_p.id_ciclo,v_p.id_etapa) IS DISTINCT FROM(v_i.id_aluno,v_i.id_professor,v_i.id_ciclo,v_i.id_etapa)
   OR(v_i.legado IS TRUE AND v_i.id_projeto_legado IS DISTINCT FROM v_p.id) THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
 ELSIF v_i.estado='confirmada' THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
 RETURN NULL;
END $$;

-- Nota da revisão: a política sgtca_owner_revisao_coordenacao_troca (057) abre pareceres em rascunho a funções do owner
-- executadas pela coordenação; toda função do owner que lê revisoes_versao deve filtrar concluída/autor por conta própria.

-- Banca nunca é criada para projeto arquivado (e a gestão de bancas não o lista).
CREATE FUNCTION sgtca._banca_projeto_ativo_058() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.projetos_tca WHERE id=NEW.id_projeto AND arquivado_em IS NOT NULL) THEN RAISE EXCEPTION 'BANCA_PROJETO_ARQUIVADO';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER banca_projeto_ativo_058 BEFORE INSERT ON sgtca.bancas_projeto FOR EACH ROW EXECUTE FUNCTION sgtca._banca_projeto_ativo_058();

CREATE OR REPLACE FUNCTION sgtca.listar_projetos_gestao_banca(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_projeto uuid,tema text,estado_projeto text,aluno_nome text,
              orientador_nome text,id_banca uuid,estado_banca text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator:=sgtca.exigir_ator();
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'BANCA_LIMITE_INVALIDO';
  END IF;
  RETURN QUERY
    SELECT p.id,p.tema_proposto,p.status::text,a.nome,o.nome,b.id,b.estado
    FROM public.projetos_tca p
    JOIN public.usuarios a ON a.id=p.id_aluno
    JOIN public.usuarios o ON o.id=p.id_professor
    LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=p.id
    WHERE (p_cursor IS NULL OR p.id>p_cursor) AND p.arquivado_em IS NULL
      AND sgtca._possui_permissao(v_ator,'banca.gerenciar',
            ARRAY['projeto'],ARRAY[p.id]) IS TRUE
    ORDER BY p.id LIMIT p_limite;
END $$;

-- Consulta do aluno (corpo da 041): com reinscrição pode haver duas inscrições; mostra a confirmada.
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
        -- 058: com reinscrição pode haver uma cancelada e uma confirmada; mostra a confirmada (ou a mais recente).
        ORDER BY (i.estado='confirmada') DESC,i.confirmada_em DESC,i.id LIMIT 1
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

-- Cancelamento: sem projeto, comportamento anterior; com projeto, arquiva o projeto (não apaga nada).
CREATE OR REPLACE FUNCTION sgtca.cancelar_inscricao_campanha(p_id_inscricao UUID, p_justificativa TEXT) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE; v_ciclo UUID; v_projeto uuid; v_p record; v_agora timestamptz;
BEGIN
  IF p_id_inscricao IS NULL OR p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
  -- Descoberta sem lock; depois a ordem global: contexto do aluno -> lote de produção da campanha -> projeto
  -- (advisory e linha, como o canal) -> inscrição -> oferta.
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha;
  v_ator := sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:contexto:'||v_i.id_aluno::text||':'||v_ciclo::text||':'||v_i.id_etapa::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:producao:campanha:'||v_i.id_campanha::text,0));
  SELECT p.id INTO v_projeto FROM public.projetos_tca p WHERE p.id_inscricao_campanha=v_i.id;
  IF v_projeto IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
    SELECT p.id,p.status::text AS status,p.arquivado_em INTO v_p FROM public.projetos_tca p WHERE p.id=v_projeto FOR UPDATE;
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao FOR UPDATE;
  IF v_i.estado <> 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
  IF v_projeto IS NOT NULL THEN
    IF v_p.arquivado_em IS NOT NULL THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE'; END IF;
    IF EXISTS(SELECT 1 FROM sgtca.bancas_projeto b WHERE b.id_projeto=v_projeto) THEN RAISE EXCEPTION 'SGTCA_CANCELAMENTO_BANCA_EXISTENTE'; END IF;
    IF v_p.status NOT IN ('inscrito','em_producao','ajustes_requeridos') THEN RAISE EXCEPTION 'SGTCA_CANCELAMENTO_PROJETO_ENCERRADO'; END IF;
  END IF;
  PERFORM 1 FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta FOR UPDATE;
  v_agora:=clock_timestamp();
  IF v_projeto IS NOT NULL THEN
    INSERT INTO sgtca.arquivamentos_projeto(acao,id_campanha,id_inscricao,id_projeto,id_aluno,id_oferta,justificativa,registrado_por,registrado_em)
    VALUES('cancelamento',v_i.id_campanha,v_i.id,v_projeto,v_i.id_aluno,v_i.id_oferta,trim(p_justificativa),v_ator,v_agora);
  END IF;
  UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=v_agora,
    cancelada_por=v_ator,motivo_cancelamento=trim(p_justificativa) WHERE id=v_i.id AND estado='confirmada';
  IF v_projeto IS NOT NULL THEN
    UPDATE public.projetos_tca SET arquivado_em=v_agora,atualizado_em=v_agora WHERE id=v_projeto;
  END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=v_agora WHERE id=v_i.id_oferta AND ocupadas>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_cancelada','inscricao_campanha',v_i.id,
    jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta',v_i.id_oferta,'justificativa_registrada',true,'id_projeto_arquivado',v_projeto));
  IF v_projeto IS NOT NULL THEN
    PERFORM sgtca._registrar_evento(v_ator,'projeto.arquivado','projeto',v_projeto,
      jsonb_build_object('id_inscricao',v_i.id,'id_campanha',v_i.id_campanha,'justificativa',trim(p_justificativa)));
  END IF;
  RETURN v_i.id;
END; $$;

-- Reinscrição só pela coordenação. p_modo: 'mesmo_projeto' (reativa inscrição e projeto na oferta original) ou
-- 'projeto_novo' (nova inscrição e novo projeto em p_id_oferta; o antigo continua arquivado).
CREATE FUNCTION sgtca.reinscrever_inscricao_campanha(p_id_inscricao uuid,p_modo text,p_id_oferta uuid,p_justificativa text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_i sgtca.inscricoes_campanhas%ROWTYPE; v_c sgtca.campanhas_academicas%ROWTYPE; v_o sgtca.ofertas_orientacao%ROWTYPE;
 v_projeto uuid; v_p record; v_agora timestamptz; v_corte bigint; v_nova uuid; v_novo uuid;
BEGIN
  IF p_id_inscricao IS NULL OR p_modo IS NULL OR p_modo NOT IN ('mesmo_projeto','projeto_novo') THEN RAISE EXCEPTION 'SGTCA_REINSCRICAO_INVALIDA'; END IF;
  IF p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=v_i.id_campanha;
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  IF v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_REINSCRICAO_INVALIDA'; END IF;
  IF p_modo='mesmo_projeto' AND p_id_oferta IS NOT NULL AND p_id_oferta IS DISTINCT FROM v_i.id_oferta THEN RAISE EXCEPTION 'SGTCA_REINSCRICAO_OFERTA_ORIGINAL'; END IF;
  IF p_modo='projeto_novo' AND p_id_oferta IS NULL THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
  SELECT * INTO v_o FROM sgtca.ofertas_orientacao WHERE id=COALESCE(p_id_oferta,v_i.id_oferta);
  IF NOT FOUND OR v_o.id_campanha IS DISTINCT FROM v_c.id OR v_o.ativa IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
  -- Ordem global de locks (revisão independente 06/11): contexto do aluno (etapas em ordem) -> lote de produção da
  -- campanha -> projeto (advisory e linha, como o canal) -> inscrição -> oferta.
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:contexto:'||v_i.id_aluno::text||':'||v_c.id_ciclo::text||':'||e.x::text,0))
   FROM (SELECT DISTINCT x FROM unnest(ARRAY[v_i.id_etapa,v_o.id_etapa]) x ORDER BY 1) e;
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:producao:campanha:'||v_c.id::text,0));
  SELECT p.id INTO v_projeto FROM public.projetos_tca p WHERE p.id_inscricao_campanha=v_i.id;
  IF p_modo='mesmo_projeto' AND v_projeto IS NULL THEN RAISE EXCEPTION 'SGTCA_REINSCRICAO_SEM_PROJETO'; END IF;
  IF v_projeto IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
    SELECT p.id,p.arquivado_em INTO v_p FROM public.projetos_tca p WHERE p.id=v_projeto FOR UPDATE;
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao FOR UPDATE;
  IF v_i.estado IS DISTINCT FROM 'cancelada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_CANCELADA'; END IF;
  IF v_projeto IS NOT NULL AND v_p.arquivado_em IS NULL THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE'; END IF;
  IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas WHERE id_aluno=v_i.id_aluno AND estado='confirmada'
     AND (id_campanha=v_c.id OR (id_ciclo=v_c.id_ciclo AND id_etapa=v_o.id_etapa))) THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE'; END IF;
  IF EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_aluno=v_i.id_aluno AND id_ciclo=v_c.id_ciclo AND id_etapa=v_o.id_etapa
     AND arquivado_em IS NULL) THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_i.id_aluno::text,0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_o.id_professor::text,0)) THEN RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA'; END IF;
  PERFORM u.id FROM public.usuarios u WHERE u.id IN (v_i.id_aluno,v_o.id_professor) AND u.ativo IS TRUE ORDER BY u.id FOR SHARE;
  IF (SELECT count(*) FROM public.usuarios u WHERE u.id IN (v_i.id_aluno,v_o.id_professor) AND u.ativo IS TRUE)<>2 THEN RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO'; END IF;
  PERFORM 1 FROM sgtca.campanhas_academicas WHERE id=v_c.id FOR SHARE;
  PERFORM 1 FROM sgtca.ofertas_orientacao WHERE id=v_o.id FOR UPDATE;
  v_agora:=clock_timestamp();
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  IF sgtca._possui_permissao(v_i.id_aluno,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE
     OR sgtca._possui_permissao(v_o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO'; END IF;
  -- Vínculo atual com turma elegível da etapa de destino (a janela da campanha não se aplica à coordenação).
  IF sgtca._campanha_aluno_elegivel(v_i.id_aluno,v_c.id,v_o.id_etapa,v_agora) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora WHERE id=v_o.id AND ocupadas<capacidade;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;

  IF p_modo='mesmo_projeto' THEN
    SELECT COALESCE((SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=v_projeto),0) INTO v_corte;
    INSERT INTO sgtca.arquivamentos_projeto(acao,id_campanha,id_inscricao,id_projeto,id_aluno,id_oferta,ordem_corte_canal,justificativa,registrado_por,registrado_em)
    VALUES('reativacao',v_c.id,v_i.id,v_projeto,v_i.id_aluno,v_o.id,v_corte,trim(p_justificativa),v_ator,v_agora);
    UPDATE sgtca.inscricoes_campanhas SET estado='confirmada',cancelada_em=NULL,cancelada_por=NULL,motivo_cancelamento=NULL WHERE id=v_i.id;
    UPDATE public.projetos_tca SET arquivado_em=NULL,atualizado_em=v_agora WHERE id=v_projeto;
    PERFORM sgtca._registrar_evento(v_ator,'projeto.reativado','projeto',v_projeto,
      jsonb_build_object('id_inscricao',v_i.id,'id_campanha',v_c.id,'mensagens_arquivadas_ate',v_corte,'justificativa',trim(p_justificativa)));
    RETURN jsonb_build_object('modo',p_modo,'id_inscricao',v_i.id,'id_projeto',v_projeto,'id_oferta',v_o.id,'mensagens_arquivadas',v_corte,'registrado_em',v_agora);
  END IF;

  v_nova:=gen_random_uuid(); v_novo:=gen_random_uuid();
  INSERT INTO sgtca.arquivamentos_projeto(acao,id_campanha,id_inscricao,id_projeto,id_aluno,id_oferta,id_inscricao_nova,id_projeto_novo,justificativa,registrado_por,registrado_em)
  VALUES('nova_inscricao',v_c.id,v_i.id,v_projeto,v_i.id_aluno,v_o.id,v_nova,v_novo,trim(p_justificativa),v_ator,v_agora);
  INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em,id_ciclo,id_etapa,id_professor)
  VALUES(v_nova,v_c.id,v_o.id,v_i.id_aluno,gen_random_uuid(),v_agora,v_c.id_ciclo,v_o.id_etapa,v_o.id_professor);
  INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa,criado_em,atualizado_em)
  VALUES(v_novo,v_i.id_aluno,v_o.id_professor,NULL,'inscrito',v_nova,v_c.id_ciclo,v_o.id_etapa,v_agora,v_agora);
  PERFORM sgtca._registrar_evento(v_ator,'campanha.reinscricao_coordenacao','inscricao_campanha',v_nova,
    jsonb_build_object('id_campanha',v_c.id,'id_oferta',v_o.id,'id_projeto',v_novo,'id_inscricao_anterior',v_i.id,
      'id_projeto_anterior',v_projeto,'justificativa',trim(p_justificativa)));
  RETURN jsonb_build_object('modo',p_modo,'id_inscricao',v_nova,'id_projeto',v_novo,'id_oferta',v_o.id,
    'id_inscricao_anterior',v_i.id,'id_projeto_anterior',v_projeto,'registrado_em',v_agora);
END $$;

-- Coordenação: histórico de arquivamentos/reinscrições da campanha.
CREATE FUNCTION sgtca.listar_arquivamentos_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ciclo uuid;v_r jsonb;
BEGIN
 SELECT id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas WHERE id=p_id_campanha;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA';END IF;
 PERFORM sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,p_id_campanha]);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',a.id,'acao',a.acao,'id_inscricao',a.id_inscricao,'id_projeto',a.id_projeto,
   'id_inscricao_nova',a.id_inscricao_nova,'id_projeto_novo',a.id_projeto_novo,'aluno',u.nome,'registrado_em',a.registrado_em,
   'justificativa',a.justificativa,'projeto_arquivado',p.arquivado_em IS NOT NULL,
   'inscricao_cancelada',i.estado='cancelada') ORDER BY a.registrado_em DESC,a.id),'[]'::jsonb)
 INTO v_r FROM sgtca.arquivamentos_projeto a JOIN public.usuarios u ON u.id=a.id_aluno
  JOIN sgtca.inscricoes_campanhas i ON i.id=a.id_inscricao LEFT JOIN public.projetos_tca p ON p.id=a.id_projeto
  WHERE a.id_campanha=p_id_campanha;
 RETURN jsonb_build_object('id_campanha',p_id_campanha,'arquivamentos',v_r);
END $$;

-- Coordenação: projeto arquivado em somente leitura (dados, histórico, versões, pareceres e comentários publicados).
CREATE FUNCTION sgtca.consultar_projeto_arquivado(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_p record;v_hist jsonb;v_vers jsonb;v_par jsonb;v_com jsonb;
BEGIN
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO';END IF;
 SELECT p.id,p.tema_proposto,p.status::text AS status,p.arquivado_em,a.nome AS aluno,o.nome AS orientador,i.id_campanha,c.id_ciclo
 INTO v_p FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha
  JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha JOIN public.usuarios a ON a.id=p.id_aluno JOIN public.usuarios o ON o.id=p.id_professor
  WHERE p.id=p_id_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO';END IF;
 v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_p.id_ciclo,v_p.id_campanha]);
 IF v_p.arquivado_em IS NULL THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ARQUIVADO';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('acao',a.acao,'registrado_em',a.registrado_em,'justificativa',a.justificativa,
   'id_projeto_novo',a.id_projeto_novo) ORDER BY a.registrado_em,a.id),'[]'::jsonb)
 INTO v_hist FROM sgtca.arquivamentos_projeto a WHERE a.id_projeto=p_id_projeto;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',v.id,'numero_versao',v.numero_versao,'nome_original',v.nome_original,
   'estado',v.estado,'inspecao_estado',v.inspecao_estado,'criado_em',v.criado_em) ORDER BY v.numero_versao),'[]'::jsonb)
 INTO v_vers FROM public.versoes_projeto v WHERE v.id_projeto=p_id_projeto;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('numero_versao',v.numero_versao,'numero_revisao',r.numero_revisao,'parecer',r.parecer,
   'publicada_em',r.publicada_em,'professor',u.nome) ORDER BY v.numero_versao,r.numero_revisao),'[]'::jsonb)
 INTO v_par FROM public.revisoes_versao r JOIN public.versoes_projeto v ON v.id=r.id_versao JOIN public.usuarios u ON u.id=r.id_professor
  WHERE v.id_projeto=p_id_projeto AND r.concluida IS TRUE AND r.publicada_em IS NOT NULL;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('numero_versao',v.numero_versao,'texto',c.texto,'estado',c.estado,
   'publicado_em',c.publicado_em,'autor',u.nome) ORDER BY v.numero_versao,c.publicado_em,c.id),'[]'::jsonb)
 INTO v_com FROM sgtca.comentarios_orientacao c JOIN public.versoes_projeto v ON v.id=c.id_versao JOIN public.usuarios u ON u.id=c.id_autor
  WHERE v.id_projeto=p_id_projeto AND c.publicado_em IS NOT NULL;
 PERFORM sgtca._registrar_evento(v_ator,'projeto.arquivo_consultado','projeto',p_id_projeto,jsonb_build_object('id_campanha',v_p.id_campanha));
 RETURN jsonb_build_object('id_projeto',v_p.id,'tema',v_p.tema_proposto,'estado',v_p.status,'arquivado_em',v_p.arquivado_em,
  'aluno',v_p.aluno,'orientador',v_p.orientador,'historico',v_hist,'versoes',v_vers,'pareceres',v_par,'comentarios',v_com);
END $$;

-- Mensagens arquivadas (corpo da 057): projeto arquivado mostra TODAS as mensagens; ativo, as anteriores ao último corte.
CREATE OR REPLACE FUNCTION sgtca.consultar_mensagens_arquivadas_projeto(p_id_projeto uuid,p_limite integer,p_antes_ordem bigint DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_campanha uuid;v_ciclo uuid;v_arquivado timestamptz;v_corte bigint;v_rows jsonb;v_min bigint;v_trocas jsonb;v_mais boolean;v_n integer;
BEGIN
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO';END IF;
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CANAL_LIMITE_INVALIDO';END IF;
 IF p_antes_ordem IS NOT NULL AND p_antes_ordem<1 THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 SELECT i.id_campanha,c.id_ciclo,p.arquivado_em INTO v_campanha,v_ciclo,v_arquivado FROM public.projetos_tca p
  JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE p.id=p_id_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_PROJETO_NAO_ENCONTRADO';END IF;
 v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_campanha]);
 IF v_arquivado IS NOT NULL THEN
  v_corte:=COALESCE((SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=p_id_projeto),0);
 ELSE
  v_corte:=sgtca._corte_canal_projeto(p_id_projeto);
  IF NOT EXISTS(SELECT 1 FROM sgtca.trocas_orientador_projeto WHERE id_projeto=p_id_projeto)
   AND NOT EXISTS(SELECT 1 FROM sgtca.arquivamentos_projeto WHERE id_projeto=p_id_projeto AND acao='reativacao') THEN RAISE EXCEPTION 'CANAL_SEM_ARQUIVO';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(x.j ORDER BY x.em,x.id),'[]'::jsonb) INTO v_trocas FROM (
  SELECT t.id,t.trocado_em AS em,jsonb_build_object('id',t.id,'tipo','troca_orientador','trocado_em',t.trocado_em,'orientador_anterior',pa.nome,
   'orientador_novo',pn.nome,'justificativa',t.justificativa,'mensagens_arquivadas_ate',t.ordem_corte_canal) AS j
  FROM sgtca.trocas_orientador_projeto t JOIN public.usuarios pa ON pa.id=t.id_professor_anterior
   JOIN public.usuarios pn ON pn.id=t.id_professor_novo WHERE t.id_projeto=p_id_projeto
  UNION ALL
  SELECT a.id,a.registrado_em,jsonb_build_object('id',a.id,'tipo',a.acao,'trocado_em',a.registrado_em,'justificativa',a.justificativa,
   'mensagens_arquivadas_ate',a.ordem_corte_canal)
  FROM sgtca.arquivamentos_projeto a WHERE a.id_projeto=p_id_projeto) x;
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
 RETURN jsonb_build_object('id_projeto',p_id_projeto,'arquivado',v_arquivado IS NOT NULL,'trocas',v_trocas,'mensagens',v_rows,
  'cursor_anterior',CASE WHEN v_mais THEN v_min::text END);
END $$;


-- Exceção de produção (corpo da 048) aceitando projeto reativado depois do lote (revisão independente 06/11).
CREATE OR REPLACE FUNCTION sgtca.iniciar_producao_projeto_excecao(p_id_projeto uuid,p_id_aluno uuid,p_requisicao uuid,p_justificativa text)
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
   AND i.id_campanha=v_c.id AND i.estado='confirmada'
   AND (i.confirmada_em>v_l.confirmada_em
    -- 058: projeto reativado pela coordenação depois do lote também pode entrar pela exceção.
    OR EXISTS(SELECT 1 FROM sgtca.arquivamentos_projeto a WHERE a.id_projeto=p_id_projeto AND a.acao='reativacao'
     AND a.registrado_em>v_l.confirmada_em))) THEN RAISE EXCEPTION 'PRODUCAO_EXCECAO_INVALIDA'; END IF;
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

-- Inscrição do aluno (corpo da 041) com escolha determinística entre inscrições da mesma campanha.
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
 -- 058: com reinscrição pode haver uma cancelada e uma confirmada na campanha; a resposta precisa ser determinística.
 SELECT * INTO v_i FROM sgtca.inscricoes_campanhas WHERE id_aluno=v_ator AND(id_campanha=v_c.id OR requisicao_id=p_requisicao_id)
  ORDER BY (requisicao_id=p_requisicao_id) DESC,(estado='confirmada') DESC,confirmada_em DESC,id LIMIT 1 FOR UPDATE;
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

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._arquivamento_append_only()','sgtca._arquivamento_em_curso(text,uuid,uuid,uuid,uuid)',
  'sgtca._corte_canal_projeto(uuid)','sgtca._projeto_identidade_038()','sgtca._inscricao_contexto_038()','sgtca._workspace_integridade_041()',
  'sgtca._banca_projeto_ativo_058()','sgtca.listar_projetos_gestao_banca(integer,uuid)','sgtca.cancelar_inscricao_campanha(uuid,text)',
  'sgtca.reinscrever_inscricao_campanha(uuid,text,uuid,text)','sgtca.listar_arquivamentos_campanha(uuid)',
  'sgtca.consultar_projeto_arquivado(uuid)','sgtca.consultar_mensagens_arquivadas_projeto(uuid,integer,bigint)','sgtca.consultar_campanha(uuid)',
  'sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text)','sgtca.inscrever_em_campanha(uuid,uuid,uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_projetos_gestao_banca(integer,uuid),sgtca.cancelar_inscricao_campanha(uuid,text),
 sgtca.reinscrever_inscricao_campanha(uuid,text,uuid,text),sgtca.listar_arquivamentos_campanha(uuid),sgtca.consultar_projeto_arquivado(uuid),
 sgtca.consultar_mensagens_arquivadas_projeto(uuid,integer,bigint),sgtca.consultar_campanha(uuid),
 sgtca.iniciar_producao_projeto_excecao(uuid,uuid,uuid,text),sgtca.inscrever_em_campanha(uuid,uuid,uuid) TO sgtca_api;
COMMIT;
