-- F3-E (migração 095): pesquisa do acervo com filtros que trazem a contagem de cada opção, calculada no banco.
-- Só leitura: nenhuma tabela, permissão ou política nova. A função usa a MESMA guarda (repositorio.publicado.consultar) e a
-- MESMA regra de visibilidade da pesquisa atual (sgtca._item_acervo_visivel_063): item publicado, sem pedido de retirada
-- em vigor e, se do sistema, com autorização do aluno vigente. Item revogado, retirado, rascunho ou excluído sai do conjunto
-- visível antes de qualquer conta; por isso não aparece nos resultados, nem nos números de cada filtro, nem no total geral.
-- Contagem por filtro: cada grupo (ano, área, orientação) conta com os OUTROS filtros aplicados, não com o próprio grupo.
-- Assim a pessoa vê quantos trabalhos teria ao marcar mais uma opção do mesmo grupo. A busca por texto vale para todos.
-- A pesquisa antiga (sgtca.pesquisar_acervo) continua como está.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._item_acervo_visivel_063(sgtca.itens_acervo)') IS NULL
  OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.pesquisar_acervo_facetado(
 p_busca text DEFAULT NULL, p_pagina integer DEFAULT 1, p_areas text[] DEFAULT NULL, p_anos integer[] DEFAULT NULL,
 p_orientador text DEFAULT NULL, p_ordem text DEFAULT 'ano'
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid;
 v_busca text := NULLIF(btrim(p_busca),'');
 v_areas text[] := COALESCE(p_areas,ARRAY[]::text[]);
 v_anos integer[] := COALESCE(p_anos,ARRAY[]::integer[]);
 v_orient text := NULLIF(btrim(p_orientador),'');
 v_ordem text := COALESCE(NULLIF(btrim(p_ordem),''),'ano');
 v_resultado jsonb;
BEGIN
 v_ator := sgtca.exigir_permissao('repositorio.publicado.consultar');
 IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000
  OR (v_busca IS NOT NULL AND char_length(v_busca)>120)
  OR (v_orient IS NOT NULL AND char_length(v_orient)>180)
  OR v_ordem NOT IN ('ano','titulo')
  OR cardinality(v_areas)>20 OR cardinality(v_anos)>40
  OR EXISTS(SELECT 1 FROM unnest(v_areas) x WHERE x IS NULL OR char_length(btrim(x)) NOT BETWEEN 2 AND 120)
  OR EXISTS(SELECT 1 FROM unnest(v_anos) x WHERE x IS NULL OR x NOT BETWEEN 1900 AND 2100) THEN
  RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO';
 END IF;
 v_areas := ARRAY(SELECT DISTINCT btrim(x) FROM unnest(v_areas) x);
 v_anos := ARRAY(SELECT DISTINCT x FROM unnest(v_anos) x);

 WITH vis AS MATERIALIZED (
   SELECT a.id,a.titulo,a.tema,a.resumo,a.palavras_chave,a.ano,a.area,a.autores_publicos,a.orientador_publico,a.publicado_em
   FROM sgtca.itens_acervo a WHERE a.estado='publicado' AND sgtca._item_acervo_visivel_063(a)
 ), base AS MATERIALIZED (
   SELECT * FROM vis v WHERE v_busca IS NULL
    OR pg_catalog.to_tsvector('simple'::regconfig,v.titulo||' '||v.tema) @@ pg_catalog.plainto_tsquery('simple'::regconfig,v_busca)
 ), sel AS MATERIALIZED (
   SELECT * FROM base b WHERE (cardinality(v_areas)=0 OR b.area=ANY(v_areas))
    AND (cardinality(v_anos)=0 OR b.ano=ANY(v_anos)) AND (v_orient IS NULL OR b.orientador_publico=v_orient)
 ), pagina AS (
   SELECT * FROM sel s
   ORDER BY CASE WHEN v_ordem='ano' THEN s.ano END DESC NULLS LAST, CASE WHEN v_ordem='ano' THEN s.publicado_em END DESC NULLS LAST,
    CASE WHEN v_ordem='titulo' THEN pg_catalog.lower(s.titulo) END ASC, s.id
   LIMIT 20 OFFSET (p_pagina-1)*20
 ), f_ano AS (
   SELECT o.v AS valor,(SELECT count(*) FROM base b WHERE b.ano=o.v AND (cardinality(v_areas)=0 OR b.area=ANY(v_areas))
     AND (v_orient IS NULL OR b.orientador_publico=v_orient)) AS n
   FROM (SELECT ano AS v FROM base UNION SELECT x FROM unnest(v_anos) x) o
 ), f_area AS (
   SELECT o.v AS valor,(SELECT count(*) FROM base b WHERE b.area=o.v AND (cardinality(v_anos)=0 OR b.ano=ANY(v_anos))
     AND (v_orient IS NULL OR b.orientador_publico=v_orient)) AS n
   FROM (SELECT area AS v FROM base WHERE area IS NOT NULL UNION SELECT x FROM unnest(v_areas) x) o
 ), f_orient AS (
   SELECT o.v AS valor,(SELECT count(*) FROM base b WHERE b.orientador_publico=o.v AND (cardinality(v_areas)=0 OR b.area=ANY(v_areas))
     AND (cardinality(v_anos)=0 OR b.ano=ANY(v_anos))) AS n
   FROM (SELECT orientador_publico AS v FROM base WHERE orientador_publico IS NOT NULL UNION SELECT v_orient WHERE v_orient IS NOT NULL) o
 ), tot AS (SELECT count(*)::bigint AS n FROM sel)
 SELECT jsonb_build_object(
   'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'title',p.titulo,'theme',p.tema,'abstract',p.resumo,
      'keywords',p.palavras_chave,'year',p.ano,'area',p.area,'authors',p.autores_publicos,'advisor',p.orientador_publico)
      ORDER BY CASE WHEN v_ordem='ano' THEN p.ano END DESC NULLS LAST, CASE WHEN v_ordem='ano' THEN p.publicado_em END DESC NULLS LAST,
       CASE WHEN v_ordem='titulo' THEN pg_catalog.lower(p.titulo) END ASC, p.id) FROM pagina p),'[]'::jsonb),
   'page',p_pagina,'total',(SELECT n FROM tot),'totalPages',ceil((SELECT n FROM tot)::numeric/20)::integer,
   'facets',jsonb_build_object(
     'years',COALESCE((SELECT jsonb_agg(jsonb_build_object('value',f.valor,'count',f.n) ORDER BY f.valor DESC) FROM f_ano f),'[]'::jsonb),
     'areas',COALESCE((SELECT jsonb_agg(jsonb_build_object('value',f.valor,'count',f.n) ORDER BY f.valor) FROM f_area f),'[]'::jsonb),
     'advisors',COALESCE((SELECT jsonb_agg(jsonb_build_object('value',f.valor,'count',f.n) ORDER BY f.valor) FROM f_orient f),'[]'::jsonb)),
   'overall',jsonb_build_object('total',(SELECT count(*) FROM vis),'firstYear',(SELECT min(ano) FROM vis),'lastYear',(SELECT max(ano) FROM vis))
 ) INTO v_resultado;
 RETURN v_resultado;
END $$;

ALTER FUNCTION sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text) TO sgtca_api;
COMMENT ON FUNCTION sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text) IS
 'Acervo: pesquisa com filtros por ano, área e orientação e contagem de cada opção. Mesma guarda e mesma visibilidade da pesquisa simples.';

DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid='sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text)'::regprocedure
   AND p.prosecdef AND pg_get_userbyid(p.proowner)='sgtca_owner' AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp'])
  OR has_function_privilege('anon','sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text)','EXECUTE')
  OR has_function_privilege('authenticated','sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text)','EXECUTE')
  OR NOT has_function_privilege('sgtca_api','sgtca.pesquisar_acervo_facetado(text,integer,text[],integer[],text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'POS_CONDICAO_095'; END IF;
END $$;
COMMIT;
