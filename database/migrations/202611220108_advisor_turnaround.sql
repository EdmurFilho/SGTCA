-- F4-H (plano METIS 4.8): tempo de devolução por orientador, por campanha. Somente leitura, nenhuma permissão nova.
--
-- Regra (a mesma na visão geral da coordenação e no Início do orientador):
--  * entra cada versão de um trabalho da campanha (inscrição não cancelada, projeto não arquivado: o mesmo conjunto
--    da 083) que já tem parecer PUBLICADO; conta uma vez por versão, pela PRIMEIRA publicação (numero_revisao = 1).
--    Correções de um parecer já publicado (numero_revisao > 1) não mudam a conta;
--  * a devolução de uma versão é o tempo em dias corridos (24 h, com fração; fins de semana e feriados contam) entre
--    o envio da versão (versoes_projeto.criado_em) e a publicação do parecer (revisoes_versao.publicada_em);
--  * o número do orientador é a média dessas devoluções dos pareceres que ELE publicou nessa campanha;
--  * versões ainda sem parecer (inclusive com rascunho) NÃO entram na média: aparecem à parte, como "pareceres à
--    espera" (coordenação) e na fila de revisão (orientador);
--  * a campanha inteira, sem janela de tempo. A 083 usava "pareceres concluídos nas últimas 4 semanas" e contava
--    também as correções: esta migração troca as duas coisas.
--
-- O que muda:
--  1) sgtca._devolucao_campanha_108(campanha): interna (nenhum papel executa); uma linha por orientador que publicou.
--  2) sgtca.visao_geral_coordenacao: o MESMO corpo da 083, com o CTE "dev" lendo a função acima e um campo novo
--     orientadores.devolucao = {dias, versoes}: a média da campanha. Os campos de cada orientador não mudam de nome.
--  3) sgtca.minha_devolucao_orientador(): o Início do orientador. Devolve SÓ o número da própria conta, na campanha
--     corrente dela. Nunca o de outro orientador e, de propósito, NEM a média geral da campanha: as revisões são
--     protegidas por RLS também para sgtca_owner (políticas da 042/057/058: o orientador só lê as revisões dos projetos
--     que orienta; a coordenação, as dos projetos que coordena). Calcular a média geral para o orientador exigiria
--     abrir uma política nova na tabela de pareceres só para isso; não vale o risco. A coordenação vê a média geral.
--     Também por causa da RLS: se o trabalho trocou de orientador (057), os pareceres que o anterior publicou nele
--     deixam de entrar no número do anterior (ele não lê mais aquele projeto). Na visão da coordenação continuam.
-- Custo: coordenação — uma consulta agregada por índice (inscrições da campanha → projetos → versões → revisões por
--  (id_versao, numero_revisao)), dentro da mesma chamada da 083 (o CTE é lido duas vezes e materializado).
--  Orientador — parte das revisões da própria conta (idx_revisoes_versao_professor), uma transação.
-- Auditoria: nenhuma, como a 083 (é o Início; não mostra nada além do que o próprio orientador já sabe).
-- Tom: a métrica serve para acompanhar, não para punir. O banco não ordena orientadores por ela.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.visao_geral_coordenacao(uuid,integer)') IS NULL
  OR to_regprocedure('sgtca._visao_projetos_083(uuid)') IS NULL
  OR to_regprocedure('sgtca.exigir_ator()') IS NULL
  OR to_regprocedure('sgtca._devolucao_campanha_108(uuid)') IS NOT NULL
  OR to_regprocedure('sgtca.minha_devolucao_orientador()') IS NOT NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- Devolução por orientador numa campanha: média em dias corridos e quantas versões entraram. Interna.
CREATE FUNCTION sgtca._devolucao_campanha_108(p_campanha uuid)
RETURNS TABLE(id_professor uuid, dias numeric, n integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r.id_professor,
  avg(GREATEST(extract(epoch FROM (r.publicada_em - v.criado_em)), 0)) / 86400.0,
  count(*)::integer
 FROM sgtca.inscricoes_campanhas i
 JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id AND p.arquivado_em IS NULL
 JOIN public.versoes_projeto v ON v.id_projeto=p.id
 JOIN public.revisoes_versao r ON r.id_versao=v.id AND r.numero_revisao=1 AND r.concluida IS TRUE AND r.publicada_em IS NOT NULL
 WHERE i.id_campanha=p_campanha AND i.cancelada_em IS NULL
 GROUP BY r.id_professor
$$;

-- Corpo da 083; muda só o CTE "dev" e o campo orientadores.devolucao (ver o cabeçalho).
CREATE OR REPLACE FUNCTION sgtca.visao_geral_coordenacao(p_campanha uuid DEFAULT NULL, p_dias_sem_envio integer DEFAULT 14) RETURNS jsonb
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
 -- e liberada pela inspeção, sem parecer concluído) e devolução média na campanha (108: regra em _devolucao_campanha_108).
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
 dev AS (SELECT d.id_professor, d.dias, d.n FROM sgtca._devolucao_campanha_108(v_c.id) d),
 lin AS (
  SELECT o.*, COALESCE((SELECT count(*) FROM ult WHERE ult.id_professor=o.id_professor),0) AS pareceres,
   (SELECT min(ult.criado_em) FROM ult WHERE ult.id_professor=o.id_professor) AS parecer_mais_antigo_em,
   d.dias, d.n AS devolvidos
  FROM o LEFT JOIN dev d ON d.id_professor=o.id_professor)
 SELECT jsonb_build_object('n', count(*), 'pareceres', COALESCE(sum(l.pareceres),0),
   -- 108: média da campanha (por versão, de todos os que publicaram parecer nela) e quantas versões entraram.
   'devolucao', (SELECT jsonb_build_object('dias', round(sum(g.dias*g.n)/NULLIF(sum(g.n),0),1), 'versoes', COALESCE(sum(g.n),0)::integer)
     FROM dev g),
   'itens', COALESCE((jsonb_agg(jsonb_build_object(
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
-- Início do orientador: o próprio tempo de devolução na campanha corrente (a mesma regra de _devolucao_campanha_108).
-- Campanha corrente: não legada, fora de rascunho/cancelada, em que a conta oferece vagas ou orienta trabalhos;
-- primeiro a que tem trabalho ativo orientado pela conta, depois a mais recente.
CREATE FUNCTION sgtca.minha_devolucao_orientador() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid; v_c sgtca.campanhas_academicas; v_dias numeric; v_n integer;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.funcao='professor') THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 SELECT c.* INTO v_c FROM sgtca.campanhas_academicas c
 WHERE c.legado IS FALSE AND c.estado NOT IN ('rascunho','cancelada')
  AND (EXISTS(SELECT 1 FROM sgtca.ofertas_orientacao f WHERE f.id_campanha=c.id AND f.id_professor=v_ator)
   OR EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id
     WHERE i.id_campanha=c.id AND p.id_professor=v_ator))
 ORDER BY EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id
     WHERE i.id_campanha=c.id AND i.cancelada_em IS NULL AND p.arquivado_em IS NULL AND p.id_professor=v_ator) DESC,
  COALESCE(c.abre_em,c.criada_em) DESC, c.id
 LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('campanha', NULL); END IF;

 -- Mesma regra da função interna, mas partindo dos pareceres da própria conta (índice por id_professor).
 SELECT avg(GREATEST(extract(epoch FROM (r.publicada_em - v.criado_em)), 0)) / 86400.0, count(*)::integer
  INTO v_dias, v_n
 FROM public.revisoes_versao r
 JOIN public.versoes_projeto v ON v.id=r.id_versao
 JOIN public.projetos_tca p ON p.id=v.id_projeto AND p.arquivado_em IS NULL
 JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha AND i.id_campanha=v_c.id AND i.cancelada_em IS NULL
 WHERE r.id_professor=v_ator AND r.numero_revisao=1 AND r.concluida IS TRUE AND r.publicada_em IS NOT NULL;

 RETURN jsonb_build_object(
  'campanha', jsonb_build_object('nome', v_c.nome, 'estado', v_c.estado),
  'dias', round(v_dias,1),
  'versoes', COALESCE(v_n,0));
END $$;

ALTER FUNCTION sgtca._devolucao_campanha_108(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.minha_devolucao_orientador() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._devolucao_campanha_108(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.minha_devolucao_orientador()
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.minha_devolucao_orientador() TO sgtca_api;

-- Conferência: só a API executa as funções públicas; a interna não é executável por nenhum papel de fora.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_function_privilege(r,'sgtca._devolucao_campanha_108(uuid)','EXECUTE') THEN RAISE EXCEPTION 'DEVOLUCAO_108_PRIVILEGIO_INDEVIDO: %', r; END IF;
  IF r<>'sgtca_api' AND (has_function_privilege(r,'sgtca.minha_devolucao_orientador()','EXECUTE')
    OR has_function_privilege(r,'sgtca.visao_geral_coordenacao(uuid,integer)','EXECUTE')) THEN
   RAISE EXCEPTION 'DEVOLUCAO_108_PRIVILEGIO_INDEVIDO: %', r; END IF;
 END LOOP;
 IF NOT has_function_privilege('sgtca_api','sgtca.minha_devolucao_orientador()','EXECUTE')
  OR NOT has_function_privilege('sgtca_api','sgtca.visao_geral_coordenacao(uuid,integer)','EXECUTE') THEN RAISE EXCEPTION 'DEVOLUCAO_108_PRIVILEGIO_AUSENTE'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE oid IN ('sgtca._devolucao_campanha_108(uuid)'::regprocedure,'sgtca.minha_devolucao_orientador()'::regprocedure,
   'sgtca.visao_geral_coordenacao(uuid,integer)'::regprocedure)
   AND NOT (prosecdef AND proowner='sgtca_owner'::regrole AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp'])) THEN
  RAISE EXCEPTION 'DEVOLUCAO_108_DEFINICAO_INESPERADA';
 END IF;
END $$;
COMMIT;
