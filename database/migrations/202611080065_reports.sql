-- Relatórios da coordenação (prioridade do usuário, 07/11/2026): inscrições e vagas, bancas e notas, acervo.
-- Somente leitura. Sem permissão nova: inscrições usa "campanhas.gerenciar" no escopo da campanha; bancas e notas exige
-- também "banca.gerenciar" (notas são dado sensível); acervo usa "repositorio.catalogo.gerenciar".
-- Cada relatório gera um evento de auditoria (quem consultou o quê), sem copiar os dados para o evento.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._resultado_banca(uuid,boolean)') IS NULL OR to_regclass('sgtca.conclusoes_projeto') IS NULL
  OR to_regclass('sgtca.pedidos_retirada_acervo') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca._exigir_gestao_campanha_065(p_id_campanha uuid,p_notas boolean) RETURNS sgtca.campanhas_academicas
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 IF sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE
  OR (p_notas AND sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE) THEN
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 RETURN v_c;
END $$;

-- Elegível = mesma regra da inscrição (_campanha_aluno_elegivel: turma/etapa/unidade ativas, ciclo da campanha, vínculo
-- vigente não legado), conta ativa e permissão de se inscrever nesta campanha.
CREATE FUNCTION sgtca._elegiveis_campanha_065(p_id_campanha uuid) RETURNS TABLE(id_aluno uuid,turma text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (vat.id_aluno) vat.id_aluno,t.nome
 FROM sgtca.vinculos_alunos_turmas vat
  JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
  JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
  JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
  JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_id_campanha
  JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo
  JOIN public.usuarios u ON u.id=vat.id_aluno AND u.ativo IS TRUE
 WHERE vat.legado IS FALSE AND vat.inicio_em<=clock_timestamp() AND (vat.fim_em IS NULL OR vat.fim_em>clock_timestamp())
  AND sgtca._possui_permissao(vat.id_aluno,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
 ORDER BY vat.id_aluno,t.nome $$;

-- 1) Inscrições e vagas.
CREATE FUNCTION sgtca.relatorio_inscricoes_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_ofertas jsonb; v_etapas jsonb; v_sem jsonb; v_resumo jsonb; v_total_sem bigint;
BEGIN
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 WITH o AS (
  SELECT o.*,e.nome AS etapa,(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') AS inscritos
  FROM sgtca.ofertas_orientacao o JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa WHERE o.id_campanha=p_id_campanha)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('professor',o.nome_professor_exibicao,'etapa',o.etapa,'capacidade',o.capacidade,
   'inscritos',o.inscritos,'livres',CASE WHEN o.ativa THEN GREATEST(o.capacidade-o.inscritos,0) ELSE 0 END,'ativa',o.ativa,'area',o.area_interesse)
   ORDER BY o.etapa,o.nome_professor_exibicao),'[]'::jsonb),
  (SELECT COALESCE(jsonb_agg(x ORDER BY x->>'etapa'),'[]'::jsonb) FROM (
    SELECT jsonb_build_object('etapa',o2.etapa,'ofertas',count(*) FILTER (WHERE o2.ativa),'capacidade',COALESCE(sum(o2.capacidade) FILTER (WHERE o2.ativa),0),
     'inscritos',COALESCE(sum(o2.inscritos) FILTER (WHERE o2.ativa),0),'livres',COALESCE(sum(GREATEST(o2.capacidade-o2.inscritos,0)) FILTER (WHERE o2.ativa),0),
     'inscritos_ofertas_inativas',COALESCE(sum(o2.inscritos) FILTER (WHERE NOT o2.ativa),0)) x FROM o o2 GROUP BY o2.etapa) s)
 INTO v_ofertas,v_etapas FROM o;
 SELECT count(*) INTO v_total_sem FROM sgtca._elegiveis_campanha_065(p_id_campanha) g
  WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.id_aluno=g.id_aluno AND i.estado='confirmada');
 SELECT COALESCE(jsonb_agg(jsonb_build_object('aluno',s.nome,'turma',s.turma) ORDER BY s.nome,s.id),'[]'::jsonb) INTO v_sem
 FROM (SELECT u.id,u.nome,g.turma FROM sgtca._elegiveis_campanha_065(p_id_campanha) g JOIN public.usuarios u ON u.id=g.id_aluno
   WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.id_aluno=g.id_aluno AND i.estado='confirmada')
   ORDER BY u.nome,u.id LIMIT 1000) s;
 SELECT jsonb_build_object(
  'elegiveis',(SELECT count(*) FROM sgtca._elegiveis_campanha_065(p_id_campanha)),
  'inscritos',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.estado='confirmada'),
  'cancelados',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.estado='cancelada'),
  'sem_inscricao',v_total_sem,
  'vagas',(SELECT COALESCE(sum(o.capacidade),0) FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=p_id_campanha AND o.ativa),
  'vagas_livres',(SELECT COALESCE(sum(GREATEST(o.capacidade-(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada'),0)),0)
    FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=p_id_campanha AND o.ativa)) INTO v_resumo;
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'relatorio.inscricoes_consultado','campanha',p_id_campanha,'{}'::jsonb);
 RETURN jsonb_build_object('campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
   'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'ciclo',(SELECT c.nome FROM sgtca.ciclos_academicos c WHERE c.id=v_c.id_ciclo)),
  'gerado_em',clock_timestamp(),'resumo',v_resumo,'etapas',v_etapas,'ofertas',v_ofertas,
  'sem_inscricao',v_sem,'sem_inscricao_truncado',v_total_sem>1000);
END $$;

-- 2) Bancas e notas: projetos ativos com inscrição confirmada na campanha.
CREATE FUNCTION sgtca.relatorio_bancas_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_linhas jsonb; v_ator uuid;
BEGIN
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,true);
 v_ator:=sgtca.exigir_ator();
 WITH p0 AS (
  SELECT pr.id,pr.status::text AS status,
   -- Bloqueio/escopo de banca.gerenciar vale por projeto/banca (como nas demais RPCs de banca): sem permissão na linha,
   -- os dados de banca e nota ficam fora (linha "restrita").
   sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],
    ARRAY[v_c.id_ciclo,v_c.id,pr.id,COALESCE(b.id,pr.id)]) IS TRUE AS pode,a.nome AS aluno,o.nome_professor_exibicao AS orientador,e.nome AS etapa,b.id AS id_banca,b.estado AS estado_banca,
   b.agenda_inicio,b.agenda_local,b.agenda_formato,c.aprovacao_registrada_em,c.versao_final_confirmada_em,
   r.liberado_aluno,r.situacao,
   NULL::jsonb AS res
  FROM sgtca.inscricoes_campanhas i
  JOIN public.projetos_tca pr ON pr.id_inscricao_campanha=i.id AND pr.arquivado_em IS NULL
  JOIN public.usuarios a ON a.id=pr.id_aluno
  JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
  LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=pr.id
  LEFT JOIN sgtca.resultados_banca r ON r.id_banca=b.id
  LEFT JOIN sgtca.conclusoes_projeto c ON c.id_projeto=pr.id
  WHERE i.id_campanha=p_id_campanha AND i.estado='confirmada'),
 p AS (SELECT p0.id,p0.status,p0.aluno,p0.orientador,p0.etapa,p0.pode,
   CASE WHEN p0.pode THEN p0.id_banca END AS id_banca,CASE WHEN p0.pode THEN p0.estado_banca END AS estado_banca,
   CASE WHEN p0.pode THEN p0.agenda_inicio END AS agenda_inicio,CASE WHEN p0.pode THEN p0.agenda_local END AS agenda_local,
   CASE WHEN p0.pode THEN p0.agenda_formato END AS agenda_formato,CASE WHEN p0.pode THEN p0.aprovacao_registrada_em END AS aprovacao_registrada_em,
   CASE WHEN p0.pode THEN p0.versao_final_confirmada_em END AS versao_final_confirmada_em,
   CASE WHEN p0.pode THEN p0.liberado_aluno END AS liberado_aluno,CASE WHEN p0.pode THEN p0.situacao END AS situacao,
   CASE WHEN p0.pode AND p0.id_banca IS NOT NULL THEN sgtca._resultado_banca(p0.id_banca,false) END AS res
  FROM p0)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('aluno',p.aluno,'orientador',p.orientador,'etapa',p.etapa,'estado_projeto',p.status,'restrito',NOT p.pode,
   'banca',CASE WHEN NOT p.pode THEN NULL WHEN p.id_banca IS NULL THEN 'sem_banca' ELSE p.estado_banca END,
   'data_banca',p.agenda_inicio,'local',p.agenda_local,'formato',p.agenda_formato,
   'avaliacoes_confirmadas',CASE WHEN p.pode THEN (SELECT count(*) FROM jsonb_array_elements(COALESCE(p.res->'membros','[]'::jsonb)) m WHERE m->>'estado'='confirmada') END,
   'ausencias',CASE WHEN p.pode THEN (SELECT count(*) FROM jsonb_array_elements(COALESCE(p.res->'membros','[]'::jsonb)) m WHERE m->>'estado' IN ('ausente','impedido')) END,
   'membros',CASE WHEN p.pode THEN (SELECT count(*) FROM sgtca.membros_banca mb WHERE mb.id_banca=p.id_banca) END,
   'nota_final',p.res->'nota_final','nota_maxima',p.res->'nota_maxima','casas_decimais',p.res->'casas_decimais',
   'liberada',CASE WHEN p.pode THEN COALESCE(p.liberado_aluno,false) END,'situacao',p.situacao,
   'aprovacao_registrada_em',p.aprovacao_registrada_em,'versao_final_confirmada_em',p.versao_final_confirmada_em)
   ORDER BY p.etapa,p.aluno,p.id),'[]'::jsonb) INTO v_linhas FROM p;
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'relatorio.bancas_consultado','campanha',p_id_campanha,'{}'::jsonb);
 RETURN jsonb_build_object('campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado),
  'gerado_em',clock_timestamp(),'projetos',v_linhas,
  'resumo',(SELECT jsonb_build_object('projetos',count(*),'restritos',count(*) FILTER (WHERE (x->>'restrito')::boolean),
    'com_banca',count(*) FILTER (WHERE x->>'banca' IS NOT NULL AND x->>'banca'<>'sem_banca'),
    'banca_enviada',count(*) FILTER (WHERE x->>'banca'='enviada'),
    'agendadas',count(*) FILTER (WHERE x->>'data_banca' IS NOT NULL),
    'com_nota_final',count(*) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'),
    'liberadas',count(*) FILTER (WHERE (x->>'liberada')::boolean),
    'aprovacoes_registradas',count(*) FILTER (WHERE x->>'aprovacao_registrada_em' IS NOT NULL),
    'aprovados',count(*) FILTER (WHERE x->>'estado_projeto'='aprovado'),
    'reprovados',count(*) FILTER (WHERE x->>'situacao'='reprovado'),
    'revogados',count(*) FILTER (WHERE x->>'situacao'='revogado'),
    'nota_media',round(avg((x->>'nota_final')::numeric) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'),2),
    'nota_minima',min((x->>'nota_final')::numeric) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'),
    'nota_maxima_obtida',max((x->>'nota_final')::numeric) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'))
   FROM jsonb_array_elements(v_linhas) x));
END $$;

-- 3) Acervo (opcionalmente por ano do trabalho).
CREATE FUNCTION sgtca.relatorio_acervo(p_ano integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_ano IS NOT NULL AND p_ano NOT BETWEEN 1900 AND 2100 THEN RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO'; END IF;
 PERFORM sgtca._registrar_evento(v_ator,'relatorio.acervo_consultado','acervo',NULL,jsonb_build_object('ano',p_ano));
 RETURN jsonb_build_object('gerado_em',clock_timestamp(),'ano',p_ano,
  'por_estado',(SELECT COALESCE(jsonb_agg(jsonb_build_object('origem',s.origem,'estado',s.estado,'total',s.n) ORDER BY s.origem,s.estado),'[]'::jsonb)
    FROM (SELECT i.origem,i.estado,count(*) n FROM sgtca.itens_acervo i WHERE p_ano IS NULL OR i.ano=p_ano GROUP BY 1,2) s),
  'publicados_por_ano',(SELECT COALESCE(jsonb_agg(jsonb_build_object('ano',s.ano,'total',s.n) ORDER BY s.ano DESC),'[]'::jsonb)
    FROM (SELECT i.ano,count(*) n FROM sgtca.itens_acervo i WHERE i.estado='publicado' AND (p_ano IS NULL OR i.ano=p_ano) GROUP BY 1) s),
  'publicados_por_area',(SELECT COALESCE(jsonb_agg(jsonb_build_object('area',s.area,'total',s.n) ORDER BY s.n DESC,s.area),'[]'::jsonb)
    FROM (SELECT COALESCE(i.area,'(sem área)') area,count(*) n FROM sgtca.itens_acervo i WHERE i.estado='publicado' AND (p_ano IS NULL OR i.ano=p_ano) GROUP BY 1) s),
  'tcas_aprovados',(SELECT jsonb_build_object('total',count(*),
     'autoriza',count(*) FILTER (WHERE d='autoriza'),'nao_autoriza',count(*) FILTER (WHERE d='nao_autoriza'),
     'revoga',count(*) FILTER (WHERE d='revoga'),'pendente',count(*) FILTER (WHERE d IS NULL),
     'prontos_sem_item',count(*) FILTER (WHERE d='autoriza' AND NOT tem_item),
     'publicados',count(*) FILTER (WHERE publicado))
    FROM (SELECT (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao d,
      EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id_projeto=p.id AND i.estado<>'excluido') tem_item,
      EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id_projeto=p.id AND i.estado='publicado') publicado
     FROM public.projetos_tca p JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
     WHERE p.status::text='aprovado' AND p.arquivado_em IS NULL AND c.id_versao_final IS NOT NULL
      AND (p_ano IS NULL OR extract(year FROM c.versao_final_confirmada_em AT TIME ZONE 'America/Sao_Paulo')=p_ano)) t),
  'retiradas_pendentes',(SELECT COALESCE(jsonb_agg(jsonb_build_object('titulo',i.titulo,'solicitado_em',r.solicitado_em,'efetivo_em',r.efetivo_em) ORDER BY r.efetivo_em),'[]'::jsonb)
    FROM sgtca.pedidos_retirada_acervo r JOIN sgtca.itens_acervo i ON i.id=r.id_item WHERE r.estado='pendente' AND (p_ano IS NULL OR i.ano=p_ano)));
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._exigir_gestao_campanha_065(uuid,boolean)','sgtca._elegiveis_campanha_065(uuid)',
  'sgtca.relatorio_inscricoes_campanha(uuid)','sgtca.relatorio_bancas_campanha(uuid)','sgtca.relatorio_acervo(integer)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.relatorio_inscricoes_campanha(uuid),sgtca.relatorio_bancas_campanha(uuid),sgtca.relatorio_acervo(integer) TO sgtca_api;
COMMIT;
