-- Seleção de turmas permanentes e histórico de inscrições por ciclo.
BEGIN;

ALTER TABLE sgtca.turmas_academicas ADD COLUMN id_turma_permanente uuid
 REFERENCES sgtca.turmas_permanentes(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX uq_turma_permanente_ciclo ON sgtca.turmas_academicas(id_ciclo,id_turma_permanente)
 WHERE id_turma_permanente IS NOT NULL;

UPDATE sgtca.turmas_academicas t SET id_turma_permanente=p.id
 FROM sgtca.turmas_permanentes p
 WHERE NOT t.legado AND t.serie_codigo=p.serie_codigo AND t.id_etapa=p.id_etapa;

-- Um ID permanente é convertido na referência histórica do ciclo da campanha.
-- IDs antigos continuam válidos exclusivamente no próprio ciclo.
CREATE FUNCTION sgtca._turma_campanha_118(p_ciclo uuid,p_turma uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_turma uuid; v_serie text; v_nome text; v_etapa uuid;
BEGIN
 SELECT p.serie_codigo,s.nome,p.id_etapa INTO v_serie,v_nome,v_etapa
 FROM sgtca.turmas_permanentes p JOIN sgtca.series_academicas s ON s.codigo=p.serie_codigo
 JOIN sgtca.etapas_academicas e ON e.id=p.id_etapa AND e.ativa AND NOT e.legado
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa AND NOT u.legado
 WHERE p.id=p_turma AND p.ativa FOR SHARE OF p,e,u;
 IF FOUND THEN
  UPDATE sgtca.turmas_academicas SET id_turma_permanente=p_turma
  WHERE id_ciclo=p_ciclo AND serie_codigo=v_serie AND id_etapa=v_etapa
    AND ativa AND NOT legado AND id_turma_permanente IS NULL;
  INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome,serie_codigo,id_turma_permanente)
  VALUES(p_ciclo,v_etapa,'SERIE-'||v_serie,v_nome,v_serie,p_turma)
  ON CONFLICT DO NOTHING;
  SELECT t.id INTO v_turma FROM sgtca.turmas_academicas t
   WHERE t.id_ciclo=p_ciclo AND t.id_turma_permanente=p_turma AND t.id_etapa=v_etapa AND t.ativa AND NOT t.legado
   FOR SHARE;
 ELSE
  SELECT t.id INTO v_turma FROM sgtca.turmas_academicas t
   WHERE t.id=p_turma AND t.id_ciclo=p_ciclo AND t.ativa AND NOT t.legado FOR SHARE;
 END IF;
 IF v_turma IS NULL THEN RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL'; END IF;
 RETURN v_turma;
END $$;
ALTER FUNCTION sgtca._turma_campanha_118(uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._turma_campanha_118(uuid,uuid) FROM PUBLIC,sgtca_api,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION sgtca._validar_turma_elegibilidade_116() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_permanente uuid;
BEGIN
 SELECT t.id_turma_permanente INTO v_permanente
 FROM sgtca.turmas_academicas t JOIN sgtca.campanhas_academicas c ON c.id_ciclo=t.id_ciclo
 WHERE c.id=NEW.id_campanha AND t.id=NEW.id_turma AND t.ativa FOR SHARE OF t;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL'; END IF;
 IF v_permanente IS NOT NULL THEN
  PERFORM p.id FROM sgtca.turmas_permanentes p WHERE p.id=v_permanente AND p.ativa FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_arquivar_117(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_ativa boolean;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    PERFORM sgtca._travar_turmas_117();
    SELECT ativa INTO v_ativa FROM sgtca.turmas_permanentes WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_NAO_ENCONTRADA'; END IF;
    IF EXISTS (SELECT 1 FROM sgtca.matriculas_permanentes WHERE id_turma=p_id AND fim_em IS NULL) THEN
        RAISE EXCEPTION 'TURMAS_COM_ALUNOS';
    END IF;
    IF EXISTS (
        SELECT 1 FROM sgtca.elegibilidades_campanhas ec
        JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
        JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha
        WHERE t.id_turma_permanente=p_id
          AND sgtca._campanha_estado_efetivo(c.estado,c.abre_em,c.encerra_em) IN ('rascunho','agendada','aberta')
    ) THEN RAISE EXCEPTION 'TURMAS_COM_CAMPANHA'; END IF;
    IF v_ativa THEN
        UPDATE sgtca.turmas_permanentes SET ativa=false WHERE id=p_id;
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_permanente_arquivada','turma_permanente',p_id,'{}'::jsonb);
    END IF;
    RETURN jsonb_build_object('id',p_id,'ativa',false);
END $$;

CREATE VIEW sgtca._matriculas_campanha_118 AS
 SELECT m.id,m.id_aluno,t.id AS id_turma,m.inicio_em,m.fim_em,false AS legado
 FROM sgtca.matriculas_permanentes m
 JOIN sgtca.turmas_academicas t ON t.id_turma_permanente=m.id_turma
 UNION ALL
 SELECT v.id,v.id_aluno,v.id_turma,v.inicio_em,LEAST(v.fim_em,p.inicio_em),v.legado
 FROM sgtca.vinculos_alunos_turmas v
 LEFT JOIN LATERAL (
  SELECT min(m.inicio_em) AS inicio_em FROM sgtca.matriculas_permanentes m WHERE m.id_aluno=v.id_aluno
 ) p ON true;
ALTER VIEW sgtca._matriculas_campanha_118 OWNER TO sgtca_owner;
REVOKE ALL ON sgtca._matriculas_campanha_118 FROM PUBLIC,sgtca_api,anon,authenticated,service_role;

CREATE VIEW sgtca._turmas_campanha_ativas_118 AS
 SELECT t.* FROM sgtca.turmas_academicas t
 LEFT JOIN sgtca.turmas_permanentes p ON p.id=t.id_turma_permanente
 WHERE t.ativa AND (t.id_turma_permanente IS NULL OR p.ativa IS TRUE);
ALTER VIEW sgtca._turmas_campanha_ativas_118 OWNER TO sgtca_owner;
REVOKE ALL ON sgtca._turmas_campanha_ativas_118 FROM PUBLIC,sgtca_api,anon,authenticated,service_role;

ALTER TABLE sgtca.inscricoes_campanhas ADD COLUMN id_turma_confirmacao uuid
 REFERENCES sgtca.turmas_academicas(id) ON DELETE RESTRICT;

CREATE FUNCTION sgtca._turma_confirmacao_118(p_campanha uuid,p_aluno uuid,p_etapa uuid,p_instante timestamptz) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.id_turma FROM sgtca._matriculas_campanha_118 v
 JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=v.id_turma AND t.id_etapa=p_etapa
 JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
 JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa
 WHERE v.id_aluno=p_aluno AND NOT v.legado AND v.inicio_em<=p_instante AND (v.fim_em IS NULL OR v.fim_em>p_instante)
 ORDER BY v.inicio_em DESC,v.id LIMIT 1
$$;
ALTER FUNCTION sgtca._turma_confirmacao_118(uuid,uuid,uuid,timestamptz) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._turma_confirmacao_118(uuid,uuid,uuid,timestamptz) FROM PUBLIC,sgtca_api,anon,authenticated,service_role;

-- Preserva a referência anual que existia ao confirmar inscrições anteriores à migração.
WITH historico AS (
 SELECT i.id, anterior.id_turma FROM sgtca.inscricoes_campanhas i
 JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
 CROSS JOIN LATERAL (
   SELECT v.id_turma FROM sgtca.vinculos_alunos_turmas v
   JOIN sgtca.turmas_academicas t ON t.id=v.id_turma AND t.id_etapa=o.id_etapa
   JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=i.id_campanha
   WHERE v.id_aluno=i.id_aluno AND v.inicio_em<=i.confirmada_em AND (v.fim_em IS NULL OR v.fim_em>i.confirmada_em)
   ORDER BY v.inicio_em DESC,v.id LIMIT 1
 ) anterior
)
UPDATE sgtca.inscricoes_campanhas i SET id_turma_confirmacao=h.id_turma FROM historico h WHERE h.id=i.id;

CREATE FUNCTION sgtca._fixar_turma_inscricao_118() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.id_turma_confirmacao IS DISTINCT FROM OLD.id_turma_confirmacao THEN
   RAISE EXCEPTION 'SGTCA_TURMA_HISTORICA_IMUTAVEL'; END IF;
 ELSE
  NEW.id_turma_confirmacao:=sgtca._turma_confirmacao_118(NEW.id_campanha,NEW.id_aluno,
   (SELECT o.id_etapa FROM sgtca.ofertas_orientacao o WHERE o.id=NEW.id_oferta),NEW.confirmada_em);
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._fixar_turma_inscricao_118() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._fixar_turma_inscricao_118() FROM PUBLIC,sgtca_api,anon,authenticated,service_role;
CREATE TRIGGER fixar_turma_inscricao_118 BEFORE INSERT OR UPDATE OF id_turma_confirmacao
 ON sgtca.inscricoes_campanhas FOR EACH ROW EXECUTE FUNCTION sgtca._fixar_turma_inscricao_118();

CREATE OR REPLACE FUNCTION sgtca._campanha_aluno_elegivel(
    p_ator UUID, p_campanha UUID, p_etapa UUID, p_agora TIMESTAMPTZ
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM sgtca._matriculas_campanha_118 vat
        JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=vat.id_turma AND t.ativa IS TRUE
        JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
        JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
        JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
        JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo
        WHERE vat.id_aluno=p_ator AND vat.legado IS FALSE
          AND vat.inicio_em<=p_agora AND (vat.fim_em IS NULL OR vat.fim_em>p_agora)
          AND (p_etapa IS NULL OR t.id_etapa=p_etapa)
          AND c.estado <> 'rascunho'
    );
$$;

CREATE OR REPLACE FUNCTION sgtca._aluno_da_campanha_111(p_aluno uuid, p_campanha uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.usuarios u
   JOIN sgtca._matriculas_campanha_118 vat ON vat.id_aluno=u.id AND vat.legado IS FALSE
    AND vat.inicio_em<=clock_timestamp() AND (vat.fim_em IS NULL OR vat.fim_em>clock_timestamp())
   JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=vat.id_turma AND t.ativa IS TRUE
   JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
   JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
   JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
   JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo AND c.legado IS FALSE
  WHERE u.id=p_aluno AND u.ativo IS TRUE AND u.funcao::text='aluno'
   AND sgtca._possui_permissao(u.id,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE)
$$;

CREATE OR REPLACE FUNCTION sgtca._elegiveis_campanha_065(p_id_campanha uuid) RETURNS TABLE(id_aluno uuid,turma text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (vat.id_aluno) vat.id_aluno,t.nome
 FROM sgtca._matriculas_campanha_118 vat
  JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=vat.id_turma AND t.ativa IS TRUE
  JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
  JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
  JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_id_campanha
  JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo
  JOIN public.usuarios u ON u.id=vat.id_aluno AND u.ativo IS TRUE
 WHERE vat.legado IS FALSE AND vat.inicio_em<=clock_timestamp() AND (vat.fim_em IS NULL OR vat.fim_em>clock_timestamp())
  AND sgtca._possui_permissao(vat.id_aluno,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
 ORDER BY vat.id_aluno,t.nome $$;

CREATE OR REPLACE FUNCTION sgtca._vagas_garantidas_json_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_agora timestamptz := clock_timestamp(); v_estado text; v_alunos jsonb; v_antes boolean;
BEGIN
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 v_estado := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora);
 v_antes := v_estado IN ('rascunho','agendada');
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'nome',u.nome,'turma',vt.turma,'etapa',vt.etapa,'marcada_em',g.marcada_em,
   'inscrito',EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_campanha AND i.id_aluno=g.id_aluno AND i.estado='confirmada'),
   'elegivel',sgtca._aluno_da_campanha_111(g.id_aluno,p_campanha))
   ORDER BY u.nome,u.id),'[]'::jsonb) INTO v_alunos
  FROM sgtca.vagas_garantidas g JOIN public.usuarios u ON u.id=g.id_aluno
  LEFT JOIN LATERAL (SELECT t.nome AS turma,e.nome AS etapa FROM sgtca._matriculas_campanha_118 vat
     JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=vat.id_turma JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
     JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
    WHERE vat.id_aluno=g.id_aluno AND vat.legado IS FALSE AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
    ORDER BY vat.inicio_em DESC,vat.id LIMIT 1) vt ON true
  WHERE g.id_campanha=p_campanha;
 RETURN jsonb_build_object('id_campanha',v_c.id,'estado',v_estado,'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,
  'inscricao_antecipada_em',v_c.inscricao_antecipada_em,'agora_servidor',v_agora,
  -- Marcar só antes da abertura geral e com a data da janela antecipada definida (desmarcar vale sempre).
  'pode_marcar',(v_antes AND v_c.inscricao_antecipada_em IS NOT NULL),
  -- 112 (M-3): depois da abertura geral, a data só pode ser apagada ou trazida para antes.
  'pode_definir_data',(v_antes OR v_c.inscricao_antecipada_em IS NOT NULL),
  'data_so_recua',(NOT v_antes),
  'alunos',v_alunos);
END $$;

CREATE OR REPLACE FUNCTION sgtca.buscar_alunos_vaga_garantida(p_campanha uuid, p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c_teto CONSTANT integer := 20;
 v_q text; v_c sgtca.campanhas_academicas; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 v_c := sgtca._exigir_gestao_campanha_065(p_campanha,false);
 FOR r IN SELECT x.* FROM (
   SELECT DISTINCT ON (u.id) u.id,u.nome,t.nome AS turma,e.nome AS etapa,sgtca._texto_busca_082(u.nome) AS chave
   FROM public.usuarios u
    JOIN sgtca._matriculas_campanha_118 vat ON vat.id_aluno=u.id AND vat.legado IS FALSE
     AND vat.inicio_em<=clock_timestamp() AND (vat.fim_em IS NULL OR vat.fim_em>clock_timestamp())
    JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=vat.id_turma AND t.ativa IS TRUE AND t.id_ciclo=v_c.id_ciclo
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
   WHERE u.ativo IS TRUE AND u.funcao::text='aluno' AND strpos(sgtca._texto_busca_082(u.nome),v_q)>0
    AND NOT EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=u.id)
   ORDER BY u.id,vat.inicio_em DESC,vat.id) x
  ORDER BY starts_with(x.chave,v_q) DESC,x.chave,x.id LOOP
  CONTINUE WHEN sgtca._aluno_da_campanha_111(r.id,v_c.id) IS NOT TRUE;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,'detalhe',concat_ws(' · ',r.turma,r.etapa)));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_abertura_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_minutos CONSTANT integer := 12;
 v_c sgtca.campanhas_academicas; v_agora timestamptz; v_minuto timestamptz;
 v_ofertas jsonb; v_por_minuto jsonb; v_totais jsonb; v_elegiveis integer; v_sem integer; v_por_etapa jsonb;
BEGIN
 -- Mesma porta da 065: nega campanha nula, inexistente, legada ou sem "campanhas.gerenciar" (inclui NULL → negado).
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_agora:=clock_timestamp();
 v_minuto:=date_trunc('minute',v_agora);

 WITH o AS MATERIALIZED (
  SELECT o.id,o.id_etapa,o.nome_professor_exibicao,e.nome AS etapa,o.capacidade,o.ocupadas,
   (p.ativo IS TRUE AND sgtca._possui_permissao(o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE) AS visivel,
   (SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') AS ultima_em
  FROM sgtca.ofertas_orientacao o
   JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
   JOIN public.usuarios p ON p.id=o.id_professor
  WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE),
 alu AS MATERIALIZED (
  SELECT DISTINCT ON (vat.id_aluno) vat.id_aluno,t.id_etapa
  FROM sgtca._matriculas_campanha_118 vat
   JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=vat.id_turma AND t.ativa IS TRUE
   JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
   JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
   JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
   JOIN public.usuarios u ON u.id=vat.id_aluno AND u.ativo IS TRUE
  WHERE t.id_ciclo=v_c.id_ciclo AND vat.legado IS FALSE AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
  ORDER BY vat.id_aluno,t.nome),
 ale AS (
  SELECT a.id_etapa,count(*) AS elegiveis,count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
    WHERE i.id_campanha=v_c.id AND i.id_aluno=a.id_aluno AND i.estado='confirmada')) AS sem_inscricao
  FROM alu a
  WHERE sgtca._possui_permissao(a.id_aluno,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
  GROUP BY a.id_etapa),
 ofe AS (
  SELECT o.id_etapa,count(*) AS ofertas,sum(o.capacidade) AS capacidade,sum(o.ocupadas) AS ocupadas,
   sum(GREATEST(o.capacidade-o.ocupadas,0)) AS vagas_restantes,count(*) FILTER (WHERE o.ocupadas>=o.capacidade) AS esgotadas
  FROM o WHERE o.visivel GROUP BY o.id_etapa)
 SELECT
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'professor',o.nome_professor_exibicao,'etapa',o.etapa,
    'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',GREATEST(o.capacidade-o.ocupadas,0),'visivel',o.visivel,
    'ultima_em',o.ultima_em,'esgotou_em',CASE WHEN o.ocupadas>=o.capacidade THEN o.ultima_em END)
    ORDER BY o.nome_professor_exibicao,o.etapa,o.id),'[]'::jsonb) FROM o),
  (SELECT jsonb_build_object('ofertas',count(*) FILTER (WHERE o.visivel),
    'capacidade',COALESCE(sum(o.capacidade) FILTER (WHERE o.visivel),0),
    'ocupadas',COALESCE(sum(o.ocupadas) FILTER (WHERE o.visivel),0),
    'vagas_restantes',COALESCE(sum(GREATEST(o.capacidade-o.ocupadas,0)) FILTER (WHERE o.visivel),0),
    'ofertas_esgotadas',count(*) FILTER (WHERE o.visivel AND o.ocupadas>=o.capacidade)) FROM o),
  (SELECT COALESCE(sum(a.elegiveis),0) FROM ale a),
  (SELECT COALESCE(sum(a.sem_inscricao),0) FROM ale a),
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,
    'ofertas',COALESCE(f.ofertas,0),'capacidade',COALESCE(f.capacidade,0),'ocupadas',COALESCE(f.ocupadas,0),
    'vagas_restantes',COALESCE(f.vagas_restantes,0),'ofertas_esgotadas',COALESCE(f.esgotadas,0),
    'elegiveis',COALESCE(a.elegiveis,0),'sem_inscricao',COALESCE(a.sem_inscricao,0))
    ORDER BY e.nome,e.id),'[]'::jsonb)
   FROM ofe f FULL JOIN ale a ON a.id_etapa=f.id_etapa
    JOIN sgtca.etapas_academicas e ON e.id=COALESCE(f.id_etapa,a.id_etapa))
 INTO v_ofertas,v_totais,v_elegiveis,v_sem,v_por_etapa;

 -- Por minuto: inscrições FEITAS no minuto (confirmada_em), mesmo as canceladas depois. Minuto no horário do servidor.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('minuto',m.minuto,'inscricoes',
   (SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.confirmada_em>=m.minuto AND i.confirmada_em<m.minuto+interval '1 minute'))
   ORDER BY m.minuto),'[]'::jsonb)
 INTO v_por_minuto FROM generate_series(v_minuto-(c_minutos-1)*interval '1 minute',v_minuto,interval '1 minute') AS m(minuto);

 RETURN jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,
  'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
  'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
  -- 111: janela antecipada (só a data; nenhum aluno é identificado aqui).
  'inscricao_antecipada_em',v_c.inscricao_antecipada_em,
  'totais',v_totais||jsonb_build_object('elegiveis',v_elegiveis,'sem_inscricao',v_sem,
   'inscritos',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.estado='confirmada'),
   'ultima_em',(SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id)),
  'por_minuto',v_por_minuto,'ofertas',v_ofertas,'por_etapa',v_por_etapa);
END $$;

CREATE OR REPLACE FUNCTION sgtca.marcar_vaga_garantida(p_campanha uuid, p_aluno uuid, p_marcar boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c_teto CONSTANT integer := 300;
 v_ator uuid; v_c sgtca.campanhas_academicas; v_existe boolean; v_n integer;
BEGIN
 IF p_campanha IS NULL THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 -- 112 (M-2): descobre a campanha SEM trava e confere a permissão antes de travar qualquer linha.
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 v_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF p_aluno IS NULL OR p_marcar IS NULL THEN RAISE EXCEPTION 'VAGA_GARANTIDA_INVALIDA'; END IF;
 IF p_marcar THEN
  -- Marcar trava a campanha: serializa com definir_inscricao_antecipada, com outras marcações (teto) e com as
  -- confirmações (que a leem FOR SHARE). Relida sob a trava; o ciclo não muda, mas se mudasse a permissão é conferida de novo.
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=v_c.id AND legado IS FALSE FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 END IF;
 -- Desmarcar não trava a campanha: a linha da marca basta (a inscrição a lê com FOR KEY SHARE e espera, ou é esperada).
 PERFORM 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=p_aluno FOR UPDATE;
 v_existe := FOUND;
 IF p_marcar THEN
  IF NOT v_existe THEN
   IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,clock_timestamp()) NOT IN ('rascunho','agendada') THEN
    RAISE EXCEPTION 'VAGA_GARANTIDA_FORA_DO_PRAZO'; END IF;
   IF v_c.inscricao_antecipada_em IS NULL THEN RAISE EXCEPTION 'VAGA_GARANTIDA_SEM_DATA'; END IF;
   IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||p_aluno::text,0)) THEN RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA'; END IF;
   IF sgtca._aluno_da_campanha_111(p_aluno,v_c.id) IS NOT TRUE THEN RAISE EXCEPTION 'VAGA_GARANTIDA_ALUNO_INVALIDO'; END IF;
   IF (SELECT count(*) FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id) >= c_teto THEN RAISE EXCEPTION 'VAGA_GARANTIDA_LIMITE'; END IF;
   INSERT INTO sgtca.vagas_garantidas(id_campanha,id_aluno) VALUES(v_c.id,p_aluno);
   SELECT count(*) INTO v_n FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id;
   -- Sem nome e sem id do aluno: só a campanha e quantos marcados ela passou a ter.
   PERFORM sgtca._registrar_evento(v_ator,'campanha.vaga_garantida_marcada','campanha',v_c.id,jsonb_build_object('alunos_marcados',v_n));
  END IF;
 ELSIF v_existe THEN
  DELETE FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=p_aluno;
  SELECT count(*) INTO v_n FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.vaga_garantida_desmarcada','campanha',v_c.id,jsonb_build_object('alunos_marcados',v_n));
 END IF;
 RETURN sgtca._vagas_garantidas_json_111(v_c.id) || jsonb_build_object('alterou',(p_marcar <> v_existe));
END $$;

CREATE OR REPLACE FUNCTION sgtca.inscrever_em_campanha(p_id_campanha uuid,p_id_oferta uuid,p_requisicao_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1s' AS $$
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
 -- 081: fila de chegada por oferta. Trava de sessão do PostgreSQL (advisory) COM espera: a fila do gerenciador de
 -- travas atende na ordem de chegada; a espera na linha (FOR UPDATE) não garante essa ordem. Só esta função a usa.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:oferta:'||p_id_oferta::text,0));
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
 -- 081: trava do orientador COM espera (mesma chave da 041). A fila do PostgreSQL atende na ordem de chegada;
 -- a espera é limitada pelo lock_timeout da função e, estourada, cai no handler abaixo (nada registrado).
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_o.id_professor::text,0));
 PERFORM u.id FROM public.usuarios u WHERE u.id=v_o.id_professor AND u.ativo IS TRUE AND u.funcao::text='professor' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
 JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
 JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
 JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
 WHERE vat.id_aluno=v_ator AND vat.legado IS FALSE AND t.id_ciclo=v_c.id_ciclo AND t.id_etapa=v_o.id_etapa
 ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;
 -- O ator já está protegido pela trava de autorização usada pela secretaria.
 PERFORM m.id FROM sgtca.matriculas_permanentes m
 JOIN sgtca.turmas_permanentes tp ON tp.id=m.id_turma AND tp.ativa
 JOIN sgtca.turmas_academicas t ON t.id_turma_permanente=tp.id AND t.id_ciclo=v_c.id_ciclo AND t.ativa
 JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa
 JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
 WHERE m.id_aluno=v_ator AND t.id_etapa=v_o.id_etapa
 ORDER BY m.id FOR SHARE OF m,tp,t,e,u,ec;
 -- 111: a marca de vaga garantida (se houver) fica presa até o COMMIT: desmarcar espera esta confirmação terminar.
 PERFORM 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=v_ator FOR KEY SHARE;
 v_agora:=clock_timestamp();
 PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 -- 111: para o aluno com vaga garantida, a abertura que vale é a da janela antecipada; para os demais, a geral.
 IF sgtca._campanha_estado_efetivo(v_c.estado,sgtca._abre_em_aluno_111(v_ator,v_c.id,v_c.abre_em,v_c.inscricao_antecipada_em),v_c.encerra_em,v_agora) IS DISTINCT FROM 'aberta' THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA';END IF;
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
 -- 081: qualquer espera de trava desta confirmação que passe do lock_timeout (fila da oferta, linha da oferta, orientador,
 -- contexto do aluno, campanha, marca) vira o "ocupado" de sempre. O bloco desfaz tudo o que foi feito nele: nada registrado.
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
END $$;

CREATE OR REPLACE FUNCTION sgtca.definir_elegibilidade_turma(
    p_id_campanha UUID, p_id_turma UUID, p_justificativa TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_id UUID; v_aberta BOOLEAN;
BEGIN
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR p_id_turma IS NULL OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_aberta := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada','cancelada');
    v_ator := sgtca.exigir_permissao(CASE WHEN v_aberta THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
      ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_aberta AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
    p_id_turma:=sgtca._turma_campanha_118(v_c.id_ciclo,p_id_turma);
    INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por)
      VALUES(v_c.id,p_id_turma,v_ator) ON CONFLICT(id_campanha,id_turma) DO UPDATE SET id_turma=excluded.id_turma
      RETURNING id INTO v_id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.elegibilidade_definida','campanha',v_c.id,
      jsonb_build_object('id_turma',p_id_turma,'intervencao',v_aberta,
        'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca.criar_oferta_orientacao(
    p_id_campanha UUID, p_id_etapa UUID, p_id_professor UUID,
    p_nome_professor_exibicao TEXT, p_capacidade INTEGER, p_area_interesse TEXT DEFAULT NULL,
    p_justificativa TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_id UUID; v_aberta BOOLEAN;
BEGIN
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR p_id_etapa IS NULL OR p_id_professor IS NULL OR p_nome_professor_exibicao IS NULL OR p_capacidade IS NULL OR p_capacidade <= 0 OR v_c.legado IS TRUE THEN
      RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
    v_aberta := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada','cancelada');
    v_ator := sgtca.exigir_permissao(CASE WHEN v_aberta THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
      ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_aberta AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA'; END IF;
    PERFORM 1 FROM public.usuarios WHERE id=p_id_professor AND ativo IS TRUE FOR SHARE;
    IF NOT FOUND OR sgtca._possui_permissao(p_id_professor,'projeto.orientado.acessar',
      ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
    PERFORM 1 FROM sgtca.etapas_academicas e
      WHERE e.id=p_id_etapa AND e.ativa IS TRUE
        AND (EXISTS(SELECT 1 FROM sgtca._turmas_campanha_ativas_118 t
          WHERE t.id_ciclo=v_c.id_ciclo AND t.id_etapa=e.id)
          OR EXISTS(SELECT 1 FROM sgtca.turmas_permanentes t WHERE t.id_etapa=e.id AND t.ativa))
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ETAPA_NAO_ENCONTRADA'; END IF;
    INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,area_interesse,criada_por)
      VALUES(v_c.id,p_id_etapa,p_id_professor,trim(p_nome_professor_exibicao),p_capacidade,NULLIF(trim(p_area_interesse),''),v_ator)
      ON CONFLICT(id_campanha,id_etapa,id_professor) DO UPDATE SET
        nome_professor_exibicao=excluded.nome_professor_exibicao, capacidade=excluded.capacidade, area_interesse=excluded.area_interesse, atualizada_em=clock_timestamp()
        WHERE sgtca.ofertas_orientacao.ocupadas <= excluded.capacidade
      RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'SGTCA_CAPACIDADE_ABAIXO_OCUPACAO'; END IF;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.oferta_configurada','oferta_orientacao',v_id,
      jsonb_build_object('id_campanha',v_c.id,'capacidade',p_capacidade,'intervencao',v_aberta,
        'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION sgtca._assistente_json_antes_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_ci sgtca.ciclos_academicos; v_agora timestamptz := clock_timestamp();
 v_turmas jsonb; v_etapas jsonb; v_orient jsonb; v_origem jsonb; v_prazos jsonb; v_por_etapa jsonb; v_alunos integer; v_vagas integer;
 v_n_etapas integer; v_pend jsonb := '[]'::jsonb; v_sel uuid[];
BEGIN
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 SELECT * INTO v_ci FROM sgtca.ciclos_academicos WHERE id=v_c.id_ciclo;
 -- Catálogo permanente, com seleção histórica traduzida para o mesmo ID em qualquer ano.
 WITH grades AS (
  SELECT p.id,'SERIE-'||s.codigo AS codigo,s.nome,p.id_etapa,s.ordem,
   (SELECT count(*) FROM sgtca.matriculas_permanentes m JOIN public.usuarios u ON u.id=m.id_aluno AND u.ativo
     WHERE m.id_turma=p.id AND m.inicio_em<=v_agora AND (m.fim_em IS NULL OR m.fim_em>v_agora)) AS alunos,
   EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
      WHERE ec.id_campanha=p_campanha AND t.id_turma_permanente=p.id) AS selecionada
  FROM sgtca.turmas_permanentes p JOIN sgtca.series_academicas s ON s.codigo=p.serie_codigo
  WHERE p.ativa
  UNION ALL
  SELECT t.id,t.codigo,t.nome,t.id_etapa,100,
   (SELECT count(*) FROM sgtca._matriculas_campanha_118 m WHERE m.id_turma=t.id AND NOT m.legado
      AND m.inicio_em<=v_agora AND (m.fim_em IS NULL OR m.fim_em>v_agora)),
   EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas ec WHERE ec.id_campanha=p_campanha AND ec.id_turma=t.id)
  FROM sgtca.turmas_academicas t
  WHERE t.id_ciclo=v_c.id_ciclo AND t.ativa AND NOT t.legado AND t.id_turma_permanente IS NULL
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',g.id,'codigo',g.codigo,'nome',g.nome,
    'etapa',jsonb_build_object('id',e.id,'nome',e.nome),'alunos',g.alunos,'selecionada',g.selecionada)
   ORDER BY g.ordem,g.codigo),'[]'::jsonb) INTO v_turmas
 FROM grades g JOIN sgtca.etapas_academicas e ON e.id=g.id_etapa AND e.ativa AND NOT e.legado
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa AND NOT u.legado;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'unidade',u.nome) ORDER BY u.nome,e.nome),'[]'::jsonb) INTO v_etapas
  FROM sgtca.etapas_academicas e JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE AND u.legado IS FALSE
  WHERE e.ativa IS TRUE AND e.legado IS FALSE;
 -- Etapas das turmas escolhidas (as mesmas que _sincronizar_ofertas_085 usa).
 SELECT COALESCE(array_agg(DISTINCT t.id_etapa),ARRAY[]::uuid[]) INTO v_sel FROM sgtca.elegibilidades_campanhas ec
  JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha;
 v_n_etapas := cardinality(v_sel);
 -- Orientadores do rascunho, na ordem em que foram adicionados; "orientou" conta inscrições confirmadas na origem.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id_professor',u.id,'nome',u.nome,'vagas',o.v->'vagas',
    'vagas_total',(SELECT COALESCE(sum(sgtca._vagas_etapa_110(o.v,s)),0) FROM unnest(v_sel) s),
    'area',NULLIF(o.v->>'area',''),'apto',sgtca._professor_oferta_085(u.id,v_c.id_ciclo,v_c.id),
    'orientou_na_origem',CASE WHEN v_r.id_campanha_origem IS NULL THEN NULL ELSE (SELECT count(*) FROM sgtca.inscricoes_campanhas i
       JOIN sgtca.ofertas_orientacao oo ON oo.id=i.id_oferta WHERE i.id_campanha=v_r.id_campanha_origem
       AND i.estado='confirmada' AND oo.id_professor=u.id) END)
   ORDER BY o.n),'[]'::jsonb) INTO v_orient
  FROM jsonb_array_elements(v_r.orientadores) WITH ORDINALITY o(v,n) JOIN public.usuarios u ON u.id=(o.v->>'id_professor')::uuid;
 IF v_r.id_campanha_origem IS NOT NULL THEN
  SELECT jsonb_build_object('id',c.id,'nome',c.nome,'codigo',c.codigo,'ano_letivo',sgtca._ano_campanha_085(c.id)) INTO v_origem
    FROM sgtca.campanhas_academicas c WHERE c.id=v_r.id_campanha_origem;
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'tipo',p.tipo,'titulo',p.titulo,'abre_em',p.abre_em,'vence_em',p.vence_em) ORDER BY p.vence_em,p.id),'[]'::jsonb)
   INTO v_prazos FROM sgtca.prazos_campanha p WHERE p.id_campanha=p_campanha AND p.cancelado_em IS NULL;
 -- Por etapa educacional das turmas escolhidas: alunos da etapa x vagas que os orientadores oferecem nela.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'unidade',u.nome,'turmas',x.turmas,'alunos',x.alunos,
    'vagas',(SELECT COALESCE(sum(sgtca._vagas_etapa_110(o,e.id)),0) FROM jsonb_array_elements(v_orient) o),
    'orientadores',(SELECT count(*) FROM jsonb_array_elements(v_orient) o WHERE sgtca._vagas_etapa_110(o,e.id)>0))
   ORDER BY u.nome,e.nome),'[]'::jsonb) INTO v_por_etapa
  FROM (SELECT (t->'etapa'->>'id')::uuid AS id_etapa, count(*) AS turmas, sum((t->>'alunos')::integer) AS alunos
          FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean GROUP BY 1) x
  JOIN sgtca.etapas_academicas e ON e.id=x.id_etapa JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade;
 SELECT COALESCE(sum((t->>'alunos')::integer),0) INTO v_alunos FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean;
 SELECT COALESCE(sum((p->>'vagas')::integer),0) INTO v_vagas FROM jsonb_array_elements(v_por_etapa) p;
 -- O que impede abrir (a mesma conta que assistente_campanha_abrir faz).
 IF v_n_etapas=0 THEN v_pend := v_pend || '"turmas"'::jsonb; END IF;
 IF jsonb_array_length(v_orient)=0 THEN v_pend := v_pend || '"orientadores"'::jsonb;
 ELSIF EXISTS(SELECT 1 FROM jsonb_array_elements(v_orient) o WHERE (o->>'apto')::boolean IS NOT TRUE) THEN v_pend := v_pend || '"orientador_inapto"'::jsonb; END IF;
 IF v_n_etapas>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_orient) o WHERE (o->>'vagas_total')::integer=0) THEN
  v_pend := v_pend || '"orientador_sem_vagas"'::jsonb; END IF;
 IF v_n_etapas>0 AND jsonb_array_length(v_orient)>0
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_por_etapa) p WHERE (p->>'vagas')::integer<(p->>'alunos')::integer) THEN
  v_pend := v_pend || '"vagas"'::jsonb; END IF;
 IF v_r.abre_em IS NULL OR v_r.encerra_em IS NULL THEN v_pend := v_pend || '"datas"'::jsonb;
 ELSIF v_r.encerra_em<=v_agora THEN v_pend := v_pend || '"encerramento_passado"'::jsonb; END IF;
 RETURN jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
  'ano_letivo',v_r.ano_letivo,'descricao',v_r.descricao,'passo',v_r.passo,'atualizado_em',v_r.atualizado_em,'agora_servidor',v_agora,
  'ciclo',jsonb_build_object('id',v_ci.id,'codigo',v_ci.codigo,'nome',v_ci.nome),
  'origem',v_origem,'turmas',v_turmas,'etapas',v_etapas,'orientadores',v_orient,'prazos',v_prazos,'por_etapa',v_por_etapa,
  'inscricoes',jsonb_build_object('abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em),
  'totais',jsonb_build_object('turmas',(SELECT count(*) FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean),
    'alunos',v_alunos,'orientadores',jsonb_array_length(v_orient),'vagas',v_vagas,'etapas',v_n_etapas),
  'pendencias',v_pend);
END $$;

CREATE OR REPLACE FUNCTION sgtca._assistente_campanha_salvar_antes_111(p_campanha uuid, p_dados jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_turmas uuid[]; v_lista jsonb := '[]'::jsonb; o jsonb; v_prof uuid;
 v_vagas jsonb; v_area text; v_abre timestamptz; v_fecha timestamptz; v_chaves text[]; v_chave text; v_num jsonb; v_etapa uuid;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 IF p_dados IS NULL OR jsonb_typeof(p_dados)<>'object'
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_dados) k WHERE k NOT IN ('nome','descricao','passo','turmas','orientadores','abre_em','encerra_em')) THEN
  RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 SELECT array_agg(k ORDER BY k) INTO v_chaves FROM jsonb_object_keys(p_dados) k;
 BEGIN
  IF p_dados ? 'nome' THEN
   IF jsonb_typeof(p_dados->'nome')<>'string' THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   UPDATE sgtca.campanhas_academicas SET nome=sgtca._texto_085(p_dados->>'nome',3,160), atualizada_em=clock_timestamp() WHERE id=p_campanha;
  END IF;
  IF p_dados ? 'descricao' THEN
   IF jsonb_typeof(p_dados->'descricao') NOT IN ('string','null') THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   UPDATE sgtca.rascunhos_campanha SET descricao=CASE WHEN btrim(COALESCE(p_dados->>'descricao',''))='' THEN NULL ELSE sgtca._texto_085(p_dados->>'descricao',3,500) END
    WHERE id_campanha=p_campanha;
  END IF;
  IF p_dados ? 'passo' THEN
   IF jsonb_typeof(p_dados->'passo')<>'number' OR (p_dados->>'passo')::numeric NOT IN (1,2,3,4,5) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   UPDATE sgtca.rascunhos_campanha SET passo=(p_dados->>'passo')::smallint WHERE id_campanha=p_campanha;
  END IF;
  IF p_dados ? 'turmas' THEN
   IF jsonb_typeof(p_dados->'turmas')<>'array' OR jsonb_array_length(p_dados->'turmas')>100
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_dados->'turmas') e WHERE jsonb_typeof(e)<>'string') THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   SELECT COALESCE(array_agg(DISTINCT e::uuid),ARRAY[]::uuid[]) INTO v_turmas FROM jsonb_array_elements_text(p_dados->'turmas') e;
   SELECT COALESCE(array_agg(DISTINCT sgtca._turma_campanha_118(v_c.id_ciclo,x)),ARRAY[]::uuid[])
    INTO v_turmas FROM (SELECT x FROM unnest(v_turmas) x ORDER BY x) ordenadas;
   DELETE FROM sgtca.elegibilidades_campanhas WHERE id_campanha=p_campanha AND id_turma <> ALL(v_turmas);
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por) SELECT p_campanha,x,v_ator FROM unnest(v_turmas) x
    ON CONFLICT(id_campanha,id_turma) DO NOTHING;
  END IF;
  IF p_dados ? 'orientadores' THEN
   IF jsonb_typeof(p_dados->'orientadores')<>'array' OR jsonb_array_length(p_dados->'orientadores')>200 THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   FOR o IN SELECT * FROM jsonb_array_elements(p_dados->'orientadores') LOOP
    IF jsonb_typeof(o)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(o) k WHERE k NOT IN ('id_professor','vagas','area'))
     OR jsonb_typeof(o->'id_professor')<>'string' OR jsonb_typeof(o->'vagas') IS NULL OR jsonb_typeof(o->'vagas') NOT IN ('number','object')
     OR (o ? 'area' AND jsonb_typeof(o->'area') NOT IN ('string','null')) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
    v_prof := (o->>'id_professor')::uuid;
    IF jsonb_typeof(o->'vagas')='number' THEN
     -- Forma antiga: o mesmo número em todas as etapas das turmas escolhidas.
     IF (o->>'vagas')::numeric <> trunc((o->>'vagas')::numeric) OR (o->>'vagas')::numeric NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INVALIDAS'; END IF;
     v_vagas := to_jsonb((o->>'vagas')::integer);
    ELSE
     IF NOT EXISTS(SELECT 1 FROM jsonb_object_keys(o->'vagas')) THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_SEM_VAGAS'; END IF;
     IF (SELECT count(*) FROM jsonb_object_keys(o->'vagas'))>20 THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
     v_vagas := '{}'::jsonb;
     FOR v_chave, v_num IN SELECT * FROM jsonb_each(o->'vagas') LOOP
      IF jsonb_typeof(v_num)<>'number' THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
      IF (v_num#>>'{}')::numeric <> trunc((v_num#>>'{}')::numeric) OR (v_num#>>'{}')::numeric NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INVALIDAS'; END IF;
      v_etapa := v_chave::uuid;
      PERFORM 1 FROM sgtca.etapas_academicas e WHERE e.id=v_etapa AND e.ativa IS TRUE AND e.legado IS FALSE;
      IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ETAPA_NAO_ENCONTRADA'; END IF;
      -- A chave guardada é o uuid canônico (minúsculo), a mesma que _vagas_etapa_110 procura.
      IF v_vagas ? (v_etapa::text) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
      v_vagas := v_vagas || jsonb_build_object(v_etapa::text,(v_num#>>'{}')::integer);
     END LOOP;
    END IF;
    v_area := CASE WHEN btrim(COALESCE(o->>'area',''))='' THEN NULL ELSE sgtca._texto_085(o->>'area',2,500) END;
    IF v_lista @> jsonb_build_array(jsonb_build_object('id_professor',v_prof)) THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_REPETIDO'; END IF;
    IF sgtca._professor_oferta_085(v_prof,v_c.id_ciclo,p_campanha) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
    v_lista := v_lista || jsonb_build_array(jsonb_build_object('id_professor',v_prof,'vagas',v_vagas,'area',v_area));
   END LOOP;
   UPDATE sgtca.rascunhos_campanha SET orientadores=v_lista WHERE id_campanha=p_campanha;
  END IF;
  IF p_dados ? 'abre_em' OR p_dados ? 'encerra_em' THEN
   IF (p_dados ? 'abre_em' AND jsonb_typeof(p_dados->'abre_em') NOT IN ('string','null'))
    OR (p_dados ? 'encerra_em' AND jsonb_typeof(p_dados->'encerra_em') NOT IN ('string','null')) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   v_abre := CASE WHEN p_dados ? 'abre_em' THEN (p_dados->>'abre_em')::timestamptz ELSE v_r.abre_em END;
   v_fecha := CASE WHEN p_dados ? 'encerra_em' THEN (p_dados->>'encerra_em')::timestamptz ELSE v_r.encerra_em END;
   IF v_abre IS NOT NULL AND v_fecha IS NOT NULL AND v_fecha<=v_abre THEN RAISE EXCEPTION 'ASSISTENTE_DATAS_INVALIDAS'; END IF;
   UPDATE sgtca.rascunhos_campanha SET abre_em=v_abre, encerra_em=v_fecha WHERE id_campanha=p_campanha;
  END IF;
 EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN
   RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS';
 END;
 IF p_dados ? 'turmas' OR p_dados ? 'orientadores' THEN PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator); END IF;
 UPDATE sgtca.rascunhos_campanha SET atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.rascunho_salvo','campanha',p_campanha,jsonb_build_object('campos',to_jsonb(COALESCE(v_chaves,ARRAY[]::text[]))));
 RETURN sgtca._assistente_json_085(p_campanha);
END $$;

CREATE OR REPLACE FUNCTION sgtca.assistente_campanha_copiar(p_campanha uuid, p_partes text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_o sgtca.campanhas_academicas; v_anos integer; v_desloc interval;
 t record; p record; v_turma uuid; v_lista jsonb; v_copia jsonb := '{}'::jsonb;
 n_criadas integer := 0; n_incl integer := 0; n_turma_ign integer := 0; n_or integer := 0; n_or_ign integer := 0; n_pz integer := 0; n_pz_ign integer := 0;
 v_abre timestamptz; v_fecha timestamptz;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 IF p_partes IS NULL OR cardinality(p_partes)=0 OR cardinality(p_partes)>4
  OR EXISTS(SELECT 1 FROM unnest(p_partes) x WHERE x IS NULL OR x NOT IN ('turmas','orientadores','prazos','inscricoes')) THEN
  RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 IF v_r.id_campanha_origem IS NULL THEN RAISE EXCEPTION 'ASSISTENTE_SEM_ORIGEM'; END IF;
 SELECT * INTO v_o FROM sgtca.campanhas_academicas WHERE id=v_r.id_campanha_origem AND legado IS FALSE FOR SHARE;
 IF NOT FOUND OR sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_o.id_ciclo,v_o.id]) IS NOT TRUE THEN
  RAISE EXCEPTION 'ASSISTENTE_ORIGEM_INVALIDA'; END IF;
 v_anos := v_r.ano_letivo - sgtca._ano_campanha_085(v_o.id);
 v_desloc := make_interval(years => v_anos);

 IF 'turmas' = ANY(p_partes) THEN
  FOR t IN SELECT tt.* FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas tt ON tt.id=ec.id_turma
            WHERE ec.id_campanha=v_o.id ORDER BY tt.codigo LOOP
   v_turma := NULL;
   IF t.id_turma_permanente IS NOT NULL THEN
    BEGIN
     v_turma:=sgtca._turma_campanha_118(v_c.id_ciclo,t.id_turma_permanente);
    EXCEPTION WHEN raise_exception THEN
     IF SQLERRM <> 'SGTCA_TURMA_INCOMPATIVEL' THEN RAISE; END IF;
    END;
   ELSE
    SELECT id INTO v_turma FROM sgtca.turmas_academicas
     WHERE id_ciclo=v_c.id_ciclo AND serie_codigo=t.serie_codigo AND id_etapa=t.id_etapa AND id_turma_permanente IS NULL
       AND ativa AND NOT legado FOR SHARE;
   END IF;
   IF v_turma IS NULL THEN
    n_turma_ign := n_turma_ign + 1; CONTINUE;
   END IF;
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por) VALUES(p_campanha,v_turma,v_ator)
    ON CONFLICT(id_campanha,id_turma) DO NOTHING;
   IF FOUND THEN n_incl := n_incl + 1; END IF;
  END LOOP;
 END IF;

 IF 'orientadores' = ANY(p_partes) THEN
  SELECT orientadores INTO v_lista FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
  -- Vagas de cada etapa educacional, da oferta ativa daquela etapa na origem (as etapas são as mesmas entre anos).
  -- Etapa desativada desde então não entra; quem fica sem nenhuma etapa conta como "de fora".
  FOR p IN SELECT o.id_professor,
                  jsonb_object_agg(o.id_etapa::text, LEAST(GREATEST(o.capacidade,1),100)) FILTER (WHERE e.id IS NOT NULL) AS vagas,
                  (array_agg(o.area_interesse ORDER BY o.area_interesse IS NULL, o.criada_em))[1] AS area,
                  min(o.criada_em) AS desde
             FROM sgtca.ofertas_orientacao o
             LEFT JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa AND e.ativa IS TRUE AND e.legado IS FALSE
            WHERE o.id_campanha=v_o.id AND o.ativa IS TRUE
            GROUP BY o.id_professor ORDER BY min(o.criada_em), o.id_professor LOOP
   IF v_lista @> jsonb_build_array(jsonb_build_object('id_professor',p.id_professor)) THEN CONTINUE; END IF;
   IF p.vagas IS NULL OR sgtca._professor_oferta_085(p.id_professor,v_c.id_ciclo,p_campanha) IS NOT TRUE OR jsonb_array_length(v_lista)>=200 THEN
    n_or_ign := n_or_ign + 1; CONTINUE; END IF;
   v_lista := v_lista || jsonb_build_array(jsonb_build_object('id_professor',p.id_professor,'vagas',p.vagas,'area',p.area));
   n_or := n_or + 1;
  END LOOP;
  UPDATE sgtca.rascunhos_campanha SET orientadores=v_lista WHERE id_campanha=p_campanha;
 END IF;
 IF 'turmas' = ANY(p_partes) OR 'orientadores' = ANY(p_partes) THEN PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator); END IF;

 IF 'prazos' = ANY(p_partes) THEN
  IF sgtca._possui_permissao(v_ator,'prazos.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,p_campanha]) IS NOT TRUE THEN
   SELECT count(*) INTO n_pz_ign FROM sgtca.prazos_campanha WHERE id_campanha=v_o.id AND cancelado_em IS NULL;
  ELSE
   FOR p IN SELECT * FROM sgtca.prazos_campanha WHERE id_campanha=v_o.id AND cancelado_em IS NULL ORDER BY vence_em,id LOOP
    IF EXISTS(SELECT 1 FROM sgtca.prazos_campanha x WHERE x.id_campanha=p_campanha AND x.cancelado_em IS NULL AND x.titulo=p.titulo) THEN
     n_pz_ign := n_pz_ign + 1; CONTINUE; END IF;
    PERFORM sgtca.criar_prazo(p_campanha,p.tipo,p.titulo,p.abre_em+v_desloc,p.vence_em+v_desloc);
    n_pz := n_pz + 1;
   END LOOP;
  END IF;
 END IF;

 IF 'inscricoes' = ANY(p_partes) AND v_o.abre_em IS NOT NULL AND v_o.encerra_em IS NOT NULL THEN
  SELECT abre_em, encerra_em INTO v_abre, v_fecha FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
  IF v_abre IS NULL AND v_fecha IS NULL THEN
   UPDATE sgtca.rascunhos_campanha SET abre_em=v_o.abre_em+v_desloc, encerra_em=v_o.encerra_em+v_desloc WHERE id_campanha=p_campanha;
   v_copia := v_copia || jsonb_build_object('janela_copiada',true);
  END IF;
 END IF;

 v_copia := v_copia || jsonb_build_object('turmas_criadas',n_criadas,'turmas_incluidas',n_incl,'turmas_ignoradas',n_turma_ign,
  'orientadores_incluidos',n_or,'orientadores_ignorados',n_or_ign,'prazos_copiados',n_pz,'prazos_ignorados',n_pz_ign,'anos',v_anos);
 UPDATE sgtca.rascunhos_campanha SET atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.estrutura_copiada','campanha',p_campanha,
  jsonb_build_object('id_origem',v_o.id,'partes',to_jsonb(p_partes)) || v_copia);
 RETURN jsonb_build_object('copia',v_copia,'assistente',sgtca._assistente_json_085(p_campanha));
END $$;

CREATE OR REPLACE FUNCTION sgtca._assistente_campanha_abrir_antes_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_estado jsonb; v_pend jsonb; v_res jsonb;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 -- Trava cada referência escolhida, inclusive a série permanente, antes de publicar.
 PERFORM sgtca._turma_campanha_118(v_c.id_ciclo,COALESCE(t.id_turma_permanente,t.id))
 FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
 WHERE ec.id_campanha=p_campanha ORDER BY COALESCE(t.id_turma_permanente,t.id);
 PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator);
 v_estado := sgtca._assistente_json_085(p_campanha);
 v_pend := v_estado->'pendencias';
 IF v_pend ? 'turmas' THEN RAISE EXCEPTION 'ASSISTENTE_SEM_TURMAS'; END IF;
 IF v_pend ? 'orientadores' THEN RAISE EXCEPTION 'ASSISTENTE_SEM_ORIENTADORES'; END IF;
 IF v_pend ? 'orientador_inapto' THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
 IF v_pend ? 'orientador_sem_vagas' THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_SEM_VAGAS'; END IF;
 IF v_pend ? 'vagas' THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES'; END IF;
 IF v_pend ? 'datas' OR v_pend ? 'encerramento_passado' THEN RAISE EXCEPTION 'ASSISTENTE_DATAS_INVALIDAS'; END IF;
 -- Vagas por etapa nas ofertas (a fonte que a inscrição usa): cada etapa com alunos precisa de vagas para todos.
 IF EXISTS(SELECT 1 FROM (SELECT t.id_etapa, count(v.id) AS alunos FROM sgtca.elegibilidades_campanhas ec
             JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=ec.id_turma
             LEFT JOIN sgtca._matriculas_campanha_118 v ON v.id_turma=t.id AND v.legado IS FALSE AND v.inicio_em<=clock_timestamp()
                  AND (v.fim_em IS NULL OR v.fim_em>clock_timestamp())
            WHERE ec.id_campanha=p_campanha GROUP BY t.id_etapa) a
           WHERE a.alunos > (SELECT COALESCE(sum(o.capacidade),0) FROM sgtca.ofertas_orientacao o
                             WHERE o.id_campanha=p_campanha AND o.id_etapa=a.id_etapa AND o.ativa IS TRUE)) THEN
  RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES'; END IF;
 v_res := sgtca.configurar_campanha(p_campanha,'agendada',v_r.abre_em,v_r.encerra_em,NULL);
 UPDATE sgtca.rascunhos_campanha SET passo=5, concluido_em=clock_timestamp(), atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.assistente_concluido','campanha',p_campanha,
  jsonb_build_object('abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em,'turmas',v_estado->'totais'->'turmas','orientadores',v_estado->'totais'->'orientadores'));
 RETURN jsonb_build_object('id',p_campanha,'estado',sgtca._campanha_estado_efetivo('agendada',v_r.abre_em,v_r.encerra_em,clock_timestamp()),
  'abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em,'agora_servidor',clock_timestamp());
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_administracao_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ:=clock_timestamp();
        v_ofertas JSONB; v_inscricoes JSONB; v_elegibilidades JSONB;
BEGIN
  IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'id_etapa',o.id_etapa,
      'id_professor',o.id_professor,'nome_professor',o.nome_professor_exibicao,
      'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',o.capacidade-o.ocupadas,
      'ativa',o.ativa) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb)
    INTO v_ofertas FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=v_c.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'id_aluno',i.id_aluno,'id_oferta',i.id_oferta,
      'id_etapa',o.id_etapa,'id_professor',o.id_professor,'estado',i.estado,
      'confirmada_em',i.confirmada_em,'cancelada_em',i.cancelada_em,
      'id_turma',i.id_turma_confirmacao,'turma',t_confirmacao.nome,'revisar_turma',i.estado='confirmada'
        AND sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IN ('agendada','aberta')
        AND NOT EXISTS (SELECT 1 FROM sgtca._matriculas_campanha_118 atual
          JOIN sgtca._turmas_campanha_ativas_118 turma ON turma.id=atual.id_turma AND turma.ativa AND turma.id_etapa=o.id_etapa
          JOIN sgtca.elegibilidades_campanhas eleg ON eleg.id_turma=turma.id AND eleg.id_campanha=i.id_campanha
          WHERE atual.id_aluno=i.id_aluno AND NOT atual.legado AND atual.inicio_em<=v_agora AND (atual.fim_em IS NULL OR atual.fim_em>v_agora))) ORDER BY i.confirmada_em,i.id),'[]'::jsonb)
    INTO v_inscricoes
    FROM sgtca.inscricoes_campanhas i
    JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
    LEFT JOIN sgtca.turmas_academicas t_confirmacao ON t_confirmacao.id=i.id_turma_confirmacao WHERE i.id_campanha=v_c.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id_turma',t.id,'codigo',t.codigo,'nome',t.nome,
      'id_etapa',t.id_etapa) ORDER BY t.codigo),'[]'::jsonb) INTO v_elegibilidades
    FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
    WHERE ec.id_campanha=v_c.id;
  RETURN jsonb_build_object('id',v_c.id,'id_ciclo',v_c.id_ciclo,'codigo',v_c.codigo,'nome',v_c.nome,
    'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
    'turmas_disponiveis',(
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id',opcao.id,'nome',opcao.nome) ORDER BY opcao.ordem,opcao.nome),'[]'::jsonb)
      FROM (
        SELECT p.id,p.nome,p.ordem FROM sgtca._turmas_ativas_117 p
        UNION ALL
        SELECT t.id,t.nome,100 FROM sgtca.turmas_academicas t
         WHERE t.id_ciclo=v_c.id_ciclo AND t.ativa AND NOT t.legado AND t.id_turma_permanente IS NULL
      ) opcao),
    'elegibilidades',v_elegibilidades,'ofertas',v_ofertas,'inscricoes',v_inscricoes,
    'acoes',jsonb_build_object('gerenciar',true,
      'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;

CREATE OR REPLACE FUNCTION sgtca.relatorio_inscricoes_lista_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 1000;
 c_fuso CONSTANT text := 'America/Sao_Paulo';
 c_formato CONSTANT text := 'DD/MM/YYYY HH24:MI:SS';
 v_c sgtca.campanhas_academicas; v_ator uuid; v_motivo boolean; v_resumo jsonb; v_linhas jsonb;
BEGIN
 -- Mesma porta da 065: nega campanha nula, inexistente, legada ou sem "campanhas.gerenciar" (inclui NULL → negado).
 v_c := sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_ator := sgtca.exigir_ator();
 v_motivo := sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE;

 -- Contagens sobre TODAS as inscrições da campanha (não só as que cabem no teto).
 SELECT jsonb_build_object('total',count(*),
   'confirmadas',count(*) FILTER (WHERE i.estado='confirmada'),
   'canceladas',count(*) FILTER (WHERE i.estado='cancelada'))
  INTO v_resumo FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha;

 WITH todas AS (
  -- Ordem de chegada: horário da confirmação com a precisão do banco (microssegundos); empate exato → id da
  -- inscrição (imutável), mesmo critério da tela de gestão da campanha (009). Canceladas mantêm a sua posição.
  SELECT i.id,i.id_aluno,i.id_oferta,i.estado,i.confirmada_em,i.id_turma_confirmacao,i.cancelada_em,i.motivo_cancelamento,
   row_number() OVER (ORDER BY i.confirmada_em,i.id) AS ordem
  FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha),
 lin AS (SELECT * FROM todas ORDER BY ordem LIMIT c_teto)
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
   'ordem',lin.ordem,
   'confirmada_em',lin.confirmada_em,
   -- Texto já no horário de Brasília: a tela e a planilha não dependem do fuso do computador de quem abre.
   'confirmada_em_local',to_char(lin.confirmada_em AT TIME ZONE c_fuso,c_formato),
   'aluno',u.nome,
   'turma',vt.nome,
   'orientador',o.nome_professor_exibicao,
   'etapa',e.nome,
   'estado',lin.estado,
   'cancelada_em',lin.cancelada_em,
   'cancelada_em_local',to_char(lin.cancelada_em AT TIME ZONE c_fuso,c_formato),
   'motivo_cancelamento',CASE WHEN v_motivo THEN lin.motivo_cancelamento END,
   'motivo_restrito',(lin.estado='cancelada' AND NOT v_motivo),
   -- Reinscrição pela coordenação (058): "projeto_novo" cria outra inscrição; aponta a posição da cancelada.
   'substitui_ordem',(SELECT t.ordem FROM sgtca.arquivamentos_projeto a JOIN todas t ON t.id=a.id_inscricao
     WHERE a.acao='nova_inscricao' AND a.id_inscricao_nova=lin.id ORDER BY a.registrado_em DESC,a.id LIMIT 1),
   -- "mesmo_projeto" reativa a própria inscrição (o horário da confirmação original é mantido).
   'reativada_em_local',(SELECT to_char(max(a.registrado_em) AT TIME ZONE c_fuso,c_formato) FROM sgtca.arquivamentos_projeto a
     WHERE a.acao='reativacao' AND a.id_inscricao=lin.id),
   -- 111: o aluno tem vaga garantida nesta campanha (só a marca; a coordenação é a única que lê este relatório).
   'vaga_garantida',EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_id_campanha AND g.id_aluno=lin.id_aluno))
   ORDER BY lin.ordem),'[]'::jsonb)
  INTO v_linhas
 FROM lin
  JOIN public.usuarios u ON u.id=lin.id_aluno
  JOIN sgtca.ofertas_orientacao o ON o.id=lin.id_oferta
  JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
  -- Turma: vínculo com turma elegível na campanha vigente no momento da confirmação (mesma regra da 009).
  LEFT JOIN sgtca.turmas_academicas vt ON vt.id=lin.id_turma_confirmacao;

 PERFORM sgtca._registrar_evento(v_ator,'relatorio.inscricoes_consultado','campanha',p_id_campanha,'{"relatorio":"lista"}'::jsonb);
 RETURN jsonb_build_object(
  'campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'inscricao_antecipada_em',v_c.inscricao_antecipada_em),
  'gerado_em',clock_timestamp(),
  'gerado_em_local',to_char(clock_timestamp() AT TIME ZONE c_fuso,c_formato),
  'fuso',c_fuso,
  'resumo',v_resumo,
  -- 111: quantos alunos com vaga garantida a campanha tem, inscritos ou não (marca da coordenação; nunca o motivo).
  -- Fica fora de "resumo", que continua só com as contagens de inscrições da 073.
  'vagas_garantidas',(SELECT count(*) FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_id_campanha),
  'inscricoes',v_linhas,
  'teto',c_teto,
  'truncado',(v_resumo->>'total')::bigint>c_teto);
END $$;

CREATE OR REPLACE FUNCTION sgtca.configurar_campanha(
    p_id_campanha UUID, p_estado TEXT, p_abre_em TIMESTAMPTZ,
    p_encerra_em TIMESTAMPTZ, p_justificativa TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_intervencao BOOLEAN;
BEGIN
    IF p_id_campanha IS NULL OR p_estado IS NULL OR p_estado NOT IN ('rascunho','agendada','aberta','encerrada','cancelada') THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA';
    END IF;
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_intervencao := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada')
        OR p_estado='cancelada';
    v_ator := sgtca.exigir_permissao(CASE WHEN v_intervencao THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
        ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_intervencao AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN
        RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
    END IF;
    -- F2-R2 (I-6): quem já se inscreveu deixaria de ver a campanha (085) e as intervenções falhariam.
    IF p_estado='rascunho' AND v_c.estado<>'rascunho' AND EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
        WHERE i.id_campanha=v_c.id AND i.estado='confirmada') THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_COM_INSCRICOES';
    END IF;
    IF p_estado IN ('agendada','aberta') THEN
        IF p_abre_em IS NULL OR p_encerra_em IS NULL OR p_encerra_em <= p_abre_em THEN RAISE EXCEPTION 'SGTCA_JANELA_INVALIDA'; END IF;
        IF NOT EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas WHERE id_campanha=v_c.id) THEN
            RAISE EXCEPTION 'SGTCA_ELEGIBILIDADE_AUSENTE';
        END IF;
        -- Aprovar uma nova janela disputa as mesmas linhas com o arquivamento.
        PERFORM p.id FROM sgtca.elegibilidades_campanhas ec
         JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
         JOIN sgtca.turmas_permanentes p ON p.id=t.id_turma_permanente
         WHERE ec.id_campanha=v_c.id ORDER BY p.id FOR SHARE OF p;
        IF EXISTS (SELECT 1 FROM sgtca.elegibilidades_campanhas ec
         JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
         JOIN sgtca.turmas_permanentes p ON p.id=t.id_turma_permanente
         WHERE ec.id_campanha=v_c.id AND NOT p.ativa) THEN
            RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL';
        END IF;
    END IF;
    IF v_c.estado IN ('encerrada','cancelada') AND p_estado IS DISTINCT FROM v_c.estado THEN RAISE EXCEPTION 'SGTCA_ESTADO_FINAL'; END IF;
    UPDATE sgtca.campanhas_academicas SET estado=p_estado, abre_em=p_abre_em,
        encerra_em=p_encerra_em, atualizada_em=clock_timestamp() WHERE id=v_c.id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.configurada','campanha',v_c.id,
        jsonb_build_object('estado_anterior',v_c.estado,'estado_novo',p_estado,'intervencao',v_intervencao,
          'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN jsonb_build_object('id',v_c.id,'estado',p_estado,'agora_servidor',clock_timestamp());
END; $$;

COMMIT;
