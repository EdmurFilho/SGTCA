-- F2-H (plano METIS 2.10): abertura ao vivo das inscrições, só para a coordenação.
-- Uma leitura leve, consultada pela tela a cada 5 a 10 s enquanto a coordenação acompanha a abertura:
--   * campanha: estado efetivo, janela e hora do servidor (a tela calcula a diferença para o relógio do aparelho);
--   * totais: alunos elegíveis, inscritos, sem inscrição, capacidade e vagas restantes das ofertas visíveis;
--   * inscrições por minuto nos últimos 12 minutos (o minuto atual vem parcial);
--   * por oferta: orientador (nome de exibição), etapa, capacidade, ocupadas, vagas restantes, quando esgotou.
--
-- Autorização: a MESMA dos relatórios de campanha da 065 (_exigir_gestao_campanha_065: ator do token, campanha não
-- legada, "campanhas.gerenciar" em ciclo/campanha). Nenhuma permissão nova, nenhuma tabela nova, nenhum índice novo
-- (as contagens usam idx_inscricao_campanha_aluno_058 e idx_inscricoes_oferta_ativas).
-- Elegível = a regra da 065 (_elegiveis_campanha_065), a mesma do relatório "sem inscrição".
-- "Visível" = a oferta que o aluno vê (o mesmo filtro de consultar_campanha/consultar_vagas_campanha: oferta ativa,
-- professor ativo e com "projeto.orientado.acessar" na campanha); só as visíveis entram nos totais de vagas.
-- Privacidade: só contagens e o nome de exibição do orientador (o mesmo que o aluno vê). Nenhum aluno é identificado.
-- Sem lock: não toma FOR SHARE na campanha nem nas ofertas (é só para exibir; quem decide a vaga continua sendo
-- inscrever_em_campanha com as travas da 081).
-- Sem auditoria: é leitura de contagens repetida a cada poucos segundos (cada consulta geraria um evento); os
-- relatórios da 065/073, que mostram pessoas, continuam auditados como antes.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._exigir_gestao_campanha_065(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._elegiveis_campanha_065(uuid)') IS NULL
  OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL
  OR to_regprocedure('sgtca.consultar_vagas_campanha(uuid)') IS NULL
  OR to_regclass('sgtca.idx_inscricao_campanha_aluno_058') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.consultar_abertura_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_minutos CONSTANT integer := 12;
 v_c sgtca.campanhas_academicas; v_agora timestamptz; v_minuto timestamptz;
 v_ofertas jsonb; v_por_minuto jsonb; v_totais jsonb; v_elegiveis integer; v_sem integer;
BEGIN
 -- Mesma porta da 065: nega campanha nula, inexistente, legada ou sem "campanhas.gerenciar" (inclui NULL → negado).
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_agora:=clock_timestamp();
 v_minuto:=date_trunc('minute',v_agora);

 WITH o AS (
  SELECT o.id,o.nome_professor_exibicao,e.nome AS etapa,o.capacidade,o.ocupadas,
   (p.ativo IS TRUE AND sgtca._possui_permissao(o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE) AS visivel,
   (SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') AS ultima_em
  FROM sgtca.ofertas_orientacao o
   JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
   JOIN public.usuarios p ON p.id=o.id_professor
  WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'professor',o.nome_professor_exibicao,'etapa',o.etapa,
   'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',GREATEST(o.capacidade-o.ocupadas,0),'visivel',o.visivel,
   'ultima_em',o.ultima_em,'esgotou_em',CASE WHEN o.ocupadas>=o.capacidade THEN o.ultima_em END)
   ORDER BY o.nome_professor_exibicao,o.etapa,o.id),'[]'::jsonb),
  jsonb_build_object('ofertas',count(*) FILTER (WHERE o.visivel),
   'capacidade',COALESCE(sum(o.capacidade) FILTER (WHERE o.visivel),0),
   'ocupadas',COALESCE(sum(o.ocupadas) FILTER (WHERE o.visivel),0),
   'vagas_restantes',COALESCE(sum(GREATEST(o.capacidade-o.ocupadas,0)) FILTER (WHERE o.visivel),0),
   'ofertas_esgotadas',count(*) FILTER (WHERE o.visivel AND o.ocupadas>=o.capacidade))
 INTO v_ofertas,v_totais FROM o;

 -- Por minuto: inscrições FEITAS no minuto (confirmada_em), mesmo as canceladas depois. Minuto no horário do servidor.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('minuto',m.minuto,'inscricoes',
   (SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.confirmada_em>=m.minuto AND i.confirmada_em<m.minuto+interval '1 minute'))
   ORDER BY m.minuto),'[]'::jsonb)
 INTO v_por_minuto FROM generate_series(v_minuto-(c_minutos-1)*interval '1 minute',v_minuto,interval '1 minute') AS m(minuto);

 SELECT count(*),count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
   WHERE i.id_campanha=v_c.id AND i.id_aluno=g.id_aluno AND i.estado='confirmada'))
 INTO v_elegiveis,v_sem FROM sgtca._elegiveis_campanha_065(v_c.id) g;

 RETURN jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,
  'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
  'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
  'totais',v_totais||jsonb_build_object('elegiveis',v_elegiveis,'sem_inscricao',v_sem,
   'inscritos',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.estado='confirmada'),
   'ultima_em',(SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id)),
  'por_minuto',v_por_minuto,'ofertas',v_ofertas);
END $$;

ALTER FUNCTION sgtca.consultar_abertura_campanha(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.consultar_abertura_campanha(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.consultar_abertura_campanha(uuid) TO sgtca_api;
COMMENT ON FUNCTION sgtca.consultar_abertura_campanha(uuid) IS 'F2-H: abertura ao vivo (contagens por minuto e vagas por orientador) para a coordenação; guarda da 065, sem lock, sem auditoria.';

-- Conferência: dono, SECURITY DEFINER, search_path fixo; só a API executa.
DO $$ DECLARE r text; v pg_proc%ROWTYPE; BEGIN
 SELECT * INTO v FROM pg_proc WHERE oid='sgtca.consultar_abertura_campanha(uuid)'::regprocedure;
 IF pg_get_userbyid(v.proowner)<>'sgtca_owner' OR v.prosecdef IS NOT TRUE
  OR NOT (v.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) THEN
  RAISE EXCEPTION 'ABERTURA_089_DEFINICAO';
 END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_function_privilege(r,'sgtca.consultar_abertura_campanha(uuid)','EXECUTE') THEN
   RAISE EXCEPTION 'ABERTURA_089_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF NOT has_function_privilege('sgtca_api','sgtca.consultar_abertura_campanha(uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'ABERTURA_089_PRIVILEGIO_AUSENTE';
 END IF;
END $$;
COMMIT;
