-- F2-D (plano METIS 2.4): visão geral da coordenação com o radar "Precisa de atenção". Somente leitura.
-- UMA chamada devolve tudo o que o Início da coordenação desenha: trabalhos por etapa, o radar, as bancas dos próximos
-- 7 dias, os orientadores (vagas, pareceres à espera e devolução média) e os próximos prazos. Nada de N chamadas.
--
-- Autorização (nenhuma permissão nova):
--  * ator do token (sgtca.exigir_ator: conta ativa, sessão válida, sem troca de senha nem verificação pendentes);
--  * a campanha precisa estar entre as que o ator gerencia: "campanhas.gerenciar" no escopo ciclo/campanha (a mesma
--    porta dos relatórios da 065), não legada, fora de rascunho/cancelada, e o ator não pode ter projeto nela (regra
--    da 067). Campanha inexistente e campanha alheia dão o MESMO erro (SGTCA_ACESSO_NEGADO): nada se enumera;
--  * bancas (radar e bancas da semana) só com "banca.gerenciar" no mesmo escopo (permissão concedida à parte; a 024
--    não a dá a nenhuma função), e um bloqueio dela num projeto ou banca esconde aquela banca, como na 065; prazos
--    (entregas em 48 h, atrasos e próximos prazos) só com "prazos.gerenciar". Sem a permissão, o bloco sai null e
--    "acesso" diz qual faltou.
-- Privacidade: só nomes de alunos e de orientadores (o que a coordenação já vê nos relatórios), contagens e datas.
--  Nenhum e-mail, id de pessoa, motivo de prorrogação ou nota. Até 50 nomes por item do radar.
-- Auditoria: nenhuma. É a página inicial (abre a cada visita) e não mostra nada além do que os relatórios já mostram;
--  os relatórios continuam registrando cada consulta.
-- Custo: uma transação; o conjunto de projetos da campanha é lido algumas vezes por índice, e a situação de prazo
--  (_prazo_projeto_json_067) só é calculada para prazos que vencem nos próximos 2 dias, venceram nos últimos 60 dias
--  ou são os 3 próximos.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca.exigir_ator()') IS NULL
  OR to_regprocedure('sgtca._elegiveis_campanha_065(uuid)') IS NULL
  OR to_regprocedure('sgtca._projetos_campanha_067(uuid)') IS NULL
  OR to_regprocedure('sgtca._prazo_projeto_json_067(sgtca.prazos_campanha,uuid,boolean)') IS NULL
  OR to_regclass('sgtca.liberacoes_producao_campanha') IS NULL
  OR to_regclass('public.revisoes_versao') IS NULL
  OR to_regprocedure('sgtca.visao_geral_coordenacao(uuid,integer)') IS NOT NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- Projetos ativos da campanha com a etapa (mesma regra de student-summary.etapaAtual), o último envio e a banca.
-- Interna: só as funções desta migração chamam.
CREATE FUNCTION sgtca._visao_projetos_083(p_campanha uuid)
RETURNS TABLE(id uuid, aluno text, id_professor uuid, status text, etapa text, referencia_envio timestamptz,
 id_banca uuid, banca_estado text, agenda_inicio timestamptz, agenda_local text, membros integer, liberado boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id, a.nome, p.id_professor, p.status::text,
  CASE p.status::text
   WHEN 'inscrito' THEN 'tema'
   WHEN 'em_producao' THEN CASE WHEN btrim(COALESCE(p.tema_proposto,''))<>'' THEN 'producao' ELSE 'tema' END
   WHEN 'enviado_banca' THEN CASE WHEN COALESCE(r.liberado_aluno,false) THEN 'resultado' ELSE 'banca' END
   WHEN 'ajustes_requeridos' THEN 'resultado'
   WHEN 'aprovado' THEN 'acervo'
   ELSE 'tema' END,
  -- Último envio que conta (os mesmos estados que cumprem prazo na 067); sem envio, o início da produção.
  GREATEST(uv.criado_em, COALESCE(lx.confirmada_em, lc.confirmada_em, p.criado_em)),
  b.id, b.estado, b.agenda_inicio, b.agenda_local,
  CASE WHEN b.id IS NULL THEN NULL ELSE (SELECT count(*)::integer FROM sgtca.membros_banca m WHERE m.id_banca=b.id) END,
  COALESCE(r.liberado_aluno,false)
 FROM sgtca.inscricoes_campanhas i
 JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id AND p.arquivado_em IS NULL
 JOIN public.usuarios a ON a.id=p.id_aluno
 LEFT JOIN LATERAL (SELECT max(v.criado_em) AS criado_em FROM public.versoes_projeto v
   WHERE v.id_projeto=p.id AND v.estado IN ('pronto','quarentena','aguardando_conversao','processando')) uv ON true
 LEFT JOIN sgtca.liberacoes_producao_excecao lx ON lx.id_projeto=p.id
 LEFT JOIN sgtca.liberacoes_producao_campanha lc ON lc.id_campanha=i.id_campanha
 LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=p.id
 LEFT JOIN sgtca.resultados_banca r ON r.id_banca=b.id
 WHERE i.id_campanha=p_campanha AND i.cancelada_em IS NULL
$$;

CREATE FUNCTION sgtca.visao_geral_coordenacao(p_campanha uuid DEFAULT NULL, p_dias_sem_envio integer DEFAULT 14) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_fuso CONSTANT text := 'America/Sao_Paulo';
 c_nomes CONSTANT integer := 50;
 v_ator uuid; v_agora timestamptz := clock_timestamp(); v_hoje timestamptz;
 v_ids uuid[]; v_c sgtca.campanhas_academicas; v_lista jsonb;
 v_bancas boolean; v_prazos boolean;
 v_etapas jsonb; v_sem_envio jsonb; v_incompletas jsonb; v_48h jsonb; v_atrasados jsonb;
 v_semana jsonb; v_orient jsonb; v_prox jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_dias_sem_envio IS NULL OR p_dias_sem_envio NOT BETWEEN 3 AND 90 THEN RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO'; END IF;

 -- Campanhas que o ator gerencia, da mais relevante para o Início: aberta, depois com trabalhos, depois a mais recente.
 SELECT array_agg(c.id ORDER BY (c.estado='aberta') DESC,
   EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id
     WHERE i.id_campanha=c.id AND i.cancelada_em IS NULL AND p.arquivado_em IS NULL) DESC,
   COALESCE(c.abre_em,c.criada_em) DESC, c.id)
  INTO v_ids
 FROM sgtca.campanhas_academicas c
 WHERE c.legado IS FALSE AND c.estado NOT IN ('rascunho','cancelada')
  AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
  AND NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id
    WHERE i.id_campanha=c.id AND p.id_aluno=v_ator);

 IF v_ids IS NULL THEN
  -- Nenhuma campanha para mostrar: quem gerencia campanhas (global ou em alguma em rascunho) vê o estado vazio;
  -- os demais recebem a mesma negação de sempre (o Início segue com a lista de áreas).
  IF sgtca._possui_permissao(v_ator,'campanhas.gerenciar') IS TRUE OR EXISTS(SELECT 1 FROM sgtca.campanhas_academicas c
    WHERE c.legado IS FALSE AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE) THEN
   RETURN jsonb_build_object('campanha',NULL,'campanhas','[]'::jsonb,'gerado_em',v_agora,'dias_sem_envio',p_dias_sem_envio);
  END IF;
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 IF p_campanha IS NOT NULL AND NOT (p_campanha = ANY(v_ids)) THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=COALESCE(p_campanha, v_ids[1]);

 SELECT jsonb_agg(jsonb_build_object('id',c.id,'nome',c.nome,'estado',c.estado) ORDER BY o.n)
  INTO v_lista FROM unnest(v_ids[1:20]) WITH ORDINALITY o(id,n) JOIN sgtca.campanhas_academicas c ON c.id=o.id;

 v_bancas := sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE;
 v_prazos := sgtca._possui_permissao(v_ator,'prazos.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE;
 v_hoje := (date_trunc('day', v_agora AT TIME ZONE c_fuso)) AT TIME ZONE c_fuso; -- 00:00 de hoje em Brasília

 -- 1) Trabalhos por etapa. "Inscrição" conta alunos elegíveis ainda sem inscrição, só com a campanha aberta ou agendada.
 SELECT jsonb_build_object(
   'inscricao', CASE WHEN v_c.estado IN ('aberta','agendada') THEN (SELECT count(*) FROM sgtca._elegiveis_campanha_065(v_c.id) g
      WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.id_aluno=g.id_aluno AND i.estado='confirmada')) ELSE 0 END,
   'tema', count(*) FILTER (WHERE x.etapa='tema'),
   'producao', count(*) FILTER (WHERE x.etapa='producao'),
   'banca', count(*) FILTER (WHERE x.etapa='banca'),
   'resultado', count(*) FILTER (WHERE x.etapa='resultado'),
   'acervo', count(*) FILTER (WHERE x.etapa='acervo'),
   'banca_com_data', count(*) FILTER (WHERE x.etapa='banca' AND x.agenda_inicio IS NOT NULL),
   'total', count(*))
  INTO v_etapas FROM sgtca._visao_projetos_083(v_c.id) x;

 -- 2) Radar: sem envio há mais de N dias (só quem está na produção), do mais antigo para o mais novo.
 SELECT jsonb_build_object('n', count(*),
   'nomes', COALESCE((jsonb_agg(s.aluno ORDER BY s.referencia_envio, s.aluno, s.id) FILTER (WHERE s.ordem<=c_nomes)),'[]'::jsonb),
   'mais_antigo_em', min(s.referencia_envio))
  INTO v_sem_envio
 FROM (SELECT x.*, row_number() OVER (ORDER BY x.referencia_envio, x.aluno, x.id) AS ordem FROM sgtca._visao_projetos_083(v_c.id) x
   WHERE x.etapa='producao' AND x.referencia_envio < v_agora - make_interval(days => p_dias_sem_envio)) s;

 IF v_bancas THEN
  -- Bloqueio de banca.gerenciar por projeto/banca (conflito de interesse) esconde aquela banca, como na 065.
  -- Radar: bancas sem os três avaliadores (resultado ainda não liberado). A mais próxima com data vai no detalhe.
  SELECT jsonb_build_object('n', count(*),
    'nomes', COALESCE((jsonb_agg(s.aluno ORDER BY s.agenda_inicio NULLS LAST, s.aluno, s.id) FILTER (WHERE s.ordem<=c_nomes)),'[]'::jsonb),
    'sem_data', count(*) FILTER (WHERE s.agenda_inicio IS NULL),
    'proxima_em', min(s.agenda_inicio) FILTER (WHERE s.agenda_inicio>=v_agora),
    'proxima_aluno', (array_agg(s.aluno ORDER BY s.agenda_inicio, s.aluno) FILTER (WHERE s.agenda_inicio>=v_agora))[1])
   INTO v_incompletas
  FROM (SELECT x.*, row_number() OVER (ORDER BY x.agenda_inicio NULLS LAST, x.aluno, x.id) AS ordem FROM sgtca._visao_projetos_083(v_c.id) x
    WHERE x.id_banca IS NOT NULL AND x.liberado IS FALSE AND x.membros<3
     AND sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],ARRAY[v_c.id_ciclo,v_c.id,x.id,x.id_banca]) IS TRUE) s;

  -- Bancas de hoje até 7 dias à frente (horário de Brasília), na ordem da agenda; até 8 linhas.
  SELECT jsonb_build_object('n', count(*), 'itens', COALESCE((jsonb_agg(jsonb_build_object(
     'aluno', s.aluno, 'orientador', s.orientador, 'inicio', s.agenda_inicio, 'local', s.agenda_local,
     'estado', CASE WHEN s.membros<3 THEN 'falta_avaliador' WHEN s.banca_estado<>'enviada' THEN 'sem_versao_final' ELSE 'pronta' END)
     ORDER BY s.agenda_inicio, s.aluno, s.id) FILTER (WHERE s.ordem<=8)),'[]'::jsonb))
   INTO v_semana
  FROM (SELECT x.*, u.nome AS orientador, row_number() OVER (ORDER BY x.agenda_inicio, x.aluno, x.id) AS ordem
    FROM sgtca._visao_projetos_083(v_c.id) x LEFT JOIN public.usuarios u ON u.id=x.id_professor
    WHERE x.agenda_inicio>=v_hoje AND x.agenda_inicio<v_hoje+interval '8 days'
     AND sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],ARRAY[v_c.id_ciclo,v_c.id,x.id,x.id_banca]) IS TRUE) s;
 END IF;

 IF v_prazos THEN
  -- Situação de prazo (regra da 067) só para os prazos que interessam ao radar: entrega de versão e versão final que
  -- vencem até daqui a 48 h ou venceram nos últimos 60 dias. Entrega de versão não vale para quem já está na banca.
  WITH sit AS (
   SELECT z.titulo, x.id AS id_projeto, x.aluno, sgtca._prazo_projeto_json_067(z, x.id, false) AS j
   FROM sgtca.prazos_campanha z
   JOIN sgtca._visao_projetos_083(v_c.id) x ON x.status<>'aprovado' AND (z.tipo='versao_final' OR x.status NOT IN ('enviado_banca'))
   WHERE z.id_campanha=v_c.id AND z.cancelado_em IS NULL AND z.tipo IN ('entrega_versao','versao_final')
    AND z.vence_em <= v_agora + interval '48 hours' AND z.vence_em >= v_agora - interval '60 days'),
  breve AS (SELECT DISTINCT ON (id_projeto) id_projeto, aluno, titulo, (j->>'vence_efetivo')::timestamptz AS vence FROM sit
   WHERE j->>'situacao'='pendente' AND (j->>'vence_efetivo')::timestamptz BETWEEN v_agora AND v_agora + interval '48 hours'
   ORDER BY id_projeto, (j->>'vence_efetivo')::timestamptz),
  atraso AS (SELECT DISTINCT ON (id_projeto) id_projeto, aluno, (j->>'vence_efetivo')::timestamptz AS vence FROM sit
   WHERE j->>'situacao'='atrasado' ORDER BY id_projeto, (j->>'vence_efetivo')::timestamptz)
  SELECT
   (SELECT jsonb_build_object('n', count(*),
      'nomes', COALESCE((jsonb_agg(b.aluno ORDER BY b.vence, b.aluno, b.id_projeto) FILTER (WHERE b.ordem<=c_nomes)),'[]'::jsonb),
      'vence_em', min(b.vence), 'titulo', (array_agg(b.titulo ORDER BY b.vence, b.titulo))[1])
     FROM (SELECT breve.*, row_number() OVER (ORDER BY vence, aluno, id_projeto) AS ordem FROM breve) b),
   (SELECT jsonb_build_object('n', count(*),
      'nomes', COALESCE((jsonb_agg(a.aluno ORDER BY a.vence, a.aluno, a.id_projeto) FILTER (WHERE a.ordem<=c_nomes)),'[]'::jsonb),
      'mais_antigo_em', min(a.vence))
     FROM (SELECT atraso.*, row_number() OVER (ORDER BY vence, aluno, id_projeto) AS ordem FROM atraso) a)
   INTO v_48h, v_atrasados;

  -- Os 3 próximos prazos (qualquer tipo) com quantos trabalhos ainda faltam cumprir (entrega e versão final).
  SELECT COALESCE(jsonb_agg(jsonb_build_object('titulo', z.titulo, 'tipo', z.tipo, 'abre_em', z.abre_em, 'vence_em', z.vence_em,
     'pendentes', CASE WHEN z.tipo='informativo' THEN NULL ELSE (SELECT count(*) FROM sgtca._visao_projetos_083(v_c.id) x
       WHERE x.status<>'aprovado' AND (z.tipo='versao_final' OR x.status<>'enviado_banca')
        AND sgtca._prazo_projeto_json_067(z, x.id, false)->>'situacao' IN ('pendente','atrasado')) END)
     ORDER BY z.vence_em, z.titulo),'[]'::jsonb)
   INTO v_prox
  FROM sgtca.prazos_campanha z
  WHERE z.id IN (SELECT p.id FROM sgtca.prazos_campanha p WHERE p.id_campanha=v_c.id AND p.cancelado_em IS NULL AND p.vence_em>=v_agora
    ORDER BY p.vence_em, p.titulo, p.id LIMIT 3);
 END IF;

 -- 3) Orientadores da campanha: vagas (ofertas ativas), pareceres à espera (a versão mais recente do trabalho, pronta
 -- e liberada pela inspeção, sem parecer concluído) e devolução média dos pareceres concluídos nas últimas 4 semanas.
 WITH o AS (
  SELECT f.id_professor, min(f.nome_professor_exibicao) AS nome, min(f.area_interesse) AS area,
   COALESCE(sum(f.capacidade) FILTER (WHERE f.ativa),0) AS vagas,
   (SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.estado='confirmada'
     AND i.id_oferta IN (SELECT f2.id FROM sgtca.ofertas_orientacao f2 WHERE f2.id_campanha=v_c.id AND f2.id_professor=f.id_professor)) AS ocupadas
  FROM sgtca.ofertas_orientacao f WHERE f.id_campanha=v_c.id GROUP BY f.id_professor),
 ult AS (
  SELECT x.id_professor, v.criado_em FROM sgtca._visao_projetos_083(v_c.id) x
  JOIN LATERAL (SELECT v1.id, v1.estado, v1.inspecao_estado, v1.criado_em FROM public.versoes_projeto v1
    WHERE v1.id_projeto=x.id ORDER BY v1.numero_versao DESC LIMIT 1) v ON true
  WHERE x.status IN ('em_producao','ajustes_requeridos') AND v.estado='pronto' AND v.inspecao_estado='aprovado'
   AND NOT EXISTS(SELECT 1 FROM public.revisoes_versao r WHERE r.id_versao=v.id AND r.concluida IS TRUE)),
 dev AS (
  SELECT r.id_professor, avg(extract(epoch FROM (r.corrigida_em - v.criado_em)))/86400.0 AS dias, count(*) AS n
  FROM public.revisoes_versao r JOIN public.versoes_projeto v ON v.id=r.id_versao
  JOIN sgtca._visao_projetos_083(v_c.id) x ON x.id=v.id_projeto
  WHERE r.concluida IS TRUE AND r.corrigida_em >= v_agora - interval '28 days' GROUP BY r.id_professor),
 lin AS (
  SELECT o.*, COALESCE((SELECT count(*) FROM ult WHERE ult.id_professor=o.id_professor),0) AS pareceres,
   (SELECT min(ult.criado_em) FROM ult WHERE ult.id_professor=o.id_professor) AS parecer_mais_antigo_em,
   d.dias, d.n AS devolvidos
  FROM o LEFT JOIN dev d ON d.id_professor=o.id_professor)
 SELECT jsonb_build_object('n', count(*), 'pareceres', COALESCE(sum(l.pareceres),0), 'itens', COALESCE((jsonb_agg(jsonb_build_object(
   'nome', l.nome, 'area', l.area, 'vagas', l.vagas, 'ocupadas', l.ocupadas, 'pareceres', l.pareceres,
   'parecer_mais_antigo_em', l.parecer_mais_antigo_em, 'devolucao_dias', round(l.dias::numeric,1), 'devolvidos', COALESCE(l.devolvidos,0))
   ORDER BY l.pareceres DESC, l.parecer_mais_antigo_em NULLS LAST, l.nome, l.id_professor) FILTER (WHERE l.ordem<=8)),'[]'::jsonb))
  INTO v_orient
 FROM (SELECT lin.*, row_number() OVER (ORDER BY lin.pareceres DESC, lin.parecer_mais_antigo_em NULLS LAST, lin.nome, lin.id_professor) AS ordem FROM lin) l;

 RETURN jsonb_build_object(
  'campanha', jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em),
  'campanhas', COALESCE(v_lista,'[]'::jsonb),
  'gerado_em', v_agora, 'dias_sem_envio', p_dias_sem_envio,
  'acesso', jsonb_build_object('bancas',v_bancas,'prazos',v_prazos),
  'etapas', v_etapas,
  'atencao', jsonb_build_object('sem_envio',v_sem_envio,'bancas_incompletas',v_incompletas,'entregas_48h',v_48h,'atrasados',v_atrasados),
  'bancas_semana', v_semana,
  'orientadores', v_orient,
  'prazos', v_prox);
END $$;

ALTER FUNCTION sgtca._visao_projetos_083(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.visao_geral_coordenacao(uuid,integer) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._visao_projetos_083(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.visao_geral_coordenacao(uuid,integer)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.visao_geral_coordenacao(uuid,integer) TO sgtca_api;

-- Conferência: só a API executa a função pública; a interna não é executável por nenhum papel de fora.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_function_privilege(r,'sgtca._visao_projetos_083(uuid)','EXECUTE') THEN RAISE EXCEPTION 'VISAO_083_PRIVILEGIO_INDEVIDO: %', r; END IF;
  IF r<>'sgtca_api' AND has_function_privilege(r,'sgtca.visao_geral_coordenacao(uuid,integer)','EXECUTE') THEN
   RAISE EXCEPTION 'VISAO_083_PRIVILEGIO_INDEVIDO: %', r; END IF;
 END LOOP;
 IF NOT has_function_privilege('sgtca_api','sgtca.visao_geral_coordenacao(uuid,integer)','EXECUTE') THEN RAISE EXCEPTION 'VISAO_083_PRIVILEGIO_AUSENTE'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE oid IN ('sgtca._visao_projetos_083(uuid)'::regprocedure,'sgtca.visao_geral_coordenacao(uuid,integer)'::regprocedure)
   AND NOT (prosecdef AND proowner='sgtca_owner'::regrole AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp'])) THEN
  RAISE EXCEPTION 'VISAO_083_DEFINICAO_INESPERADA';
 END IF;
END $$;
COMMIT;
