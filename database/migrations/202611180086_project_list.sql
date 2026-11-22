-- F2-E (plano METIS 2.5): lista de projetos da coordenação, com a etapa da Trilha de cada trabalho.
-- Somente leitura. Nenhuma tabela nova, nenhuma permissão nova, nenhum dado novo sai do banco além do que a coordenação
-- de campanhas já enxerga (aluno, orientador, turma, tema, estado do projeto).
--
-- Permissão: "campanhas.gerenciar" na campanha (escopo ciclo/campanha), conferida UMA vez por campanha, nunca por linha.
-- A função devolve só as campanhas que a conta pode gerenciar; sem nenhuma, nega acesso.
-- Uma chamada = uma consulta agregada e paginada (CTEs + OFFSET/LIMIT). A etapa da Trilha é calculada no banco com a
-- MESMA tabela estado → etapa do Início do aluno (src/services/student-summary.js, etapaAtual):
--   inscrito ............................................. tema
--   em_producao sem tema proposto ........................ tema
--   em_producao com tema ................................. producao
--   enviado_banca, nota ainda não liberada ............... banca
--   enviado_banca, nota liberada ao aluno ................ resultado
--   ajustes_requeridos ................................... resultado
--   aprovado, item do acervo publicado ................... concluido (todas as etapas feitas)
--   aprovado, sem item publicado ......................... acervo
-- Filtros: texto (aluno, orientador ou tema, sem acento), etapa, turma, orientador. Contagem por etapa respeita os outros filtros.
-- Não grava auditoria (leitura de lista, como listar_contas e as buscas do seletor).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regclass('sgtca.resultados_banca') IS NULL
  OR to_regclass('sgtca.itens_acervo') IS NULL
  OR to_regclass('public.versoes_projeto') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.listar_projetos_coordenacao(p_campanha uuid,p_busca text,p_etapa text,p_turma uuid,p_orientador uuid,
 p_pagina integer,p_limite integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid; v_q text; v_etapa text := NULLIF(btrim(COALESCE(p_etapa,'')),''); v_camp sgtca.campanhas_academicas%ROWTYPE;
 v_campanhas jsonb; v_res jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 100000 THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 IF v_etapa IS NOT NULL AND v_etapa NOT IN ('inscricao','tema','producao','banca','resultado','acervo','concluido') THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 IF p_busca IS NOT NULL AND (char_length(p_busca)>200 OR p_busca ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 v_q := sgtca._texto_busca_082(p_busca);
 IF char_length(v_q)>80 THEN RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;

 -- Campanhas que a conta gerencia: a permissão é conferida por campanha (poucas), não por projeto.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,'estado',c.estado,'id_ciclo',c.id_ciclo)
   ORDER BY c.criada_em DESC,c.id),'[]'::jsonb) INTO v_campanhas
  FROM sgtca.campanhas_academicas c
  WHERE c.legado IS FALSE AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE;
 IF jsonb_array_length(v_campanhas)=0 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 IF p_campanha IS NULL THEN
  SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=(v_campanhas->0->>'id')::uuid;
 ELSE
  SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_camp.id_ciclo,v_camp.id]);
 END IF;

 WITH alvo AS (
  SELECT pr.id,pr.id_aluno,pr.id_professor,pr.status::text AS status,pr.tema_proposto,pr.criado_em,
   a.nome AS aluno,COALESCE(NULLIF(btrim(o.nome_professor_exibicao),''),pf.nome) AS orientador
  FROM sgtca.inscricoes_campanhas i
  JOIN public.projetos_tca pr ON pr.id_inscricao_campanha=i.id AND pr.arquivado_em IS NULL
  JOIN public.usuarios a ON a.id=pr.id_aluno
  JOIN public.usuarios pf ON pf.id=pr.id_professor
  LEFT JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  WHERE i.id_campanha=v_camp.id AND i.estado='confirmada'),
 lib AS (SELECT b.id_projeto FROM sgtca.bancas_projeto b JOIN sgtca.resultados_banca r ON r.id_banca=b.id
   WHERE r.liberado_aluno IS TRUE AND b.id_projeto IN (SELECT id FROM alvo) GROUP BY b.id_projeto),
 pub AS (SELECT x.id_projeto FROM sgtca.itens_acervo x WHERE x.estado='publicado' AND x.id_projeto IN (SELECT id FROM alvo) GROUP BY x.id_projeto),
 ver AS (SELECT v.id_projeto,count(*) AS n,max(v.criado_em) AS ultimo
   FROM public.versoes_projeto v WHERE v.id_projeto IN (SELECT id FROM alvo) GROUP BY v.id_projeto),
 tur AS (SELECT vt.id_aluno,string_agg(t.nome,', ' ORDER BY t.nome) AS turmas,array_agg(t.id) AS ids
   FROM sgtca.vinculos_alunos_turmas vt JOIN sgtca.turmas_academicas t ON t.id=vt.id_turma
   WHERE vt.fim_em IS NULL AND t.id_ciclo=v_camp.id_ciclo AND vt.id_aluno IN (SELECT id_aluno FROM alvo) GROUP BY vt.id_aluno),
 base AS (
  SELECT al.id,al.aluno,al.orientador,al.id_professor,al.status,left(btrim(al.tema_proposto),300) AS tema,tu.turmas,tu.ids AS turma_ids,
   COALESCE(ve.n,0) AS versoes,ve.ultimo,
   CASE al.status
    WHEN 'inscrito' THEN 'tema'
    WHEN 'em_producao' THEN CASE WHEN btrim(COALESCE(al.tema_proposto,''))<>'' THEN 'producao' ELSE 'tema' END
    WHEN 'enviado_banca' THEN CASE WHEN li.id_projeto IS NOT NULL THEN 'resultado' ELSE 'banca' END
    WHEN 'ajustes_requeridos' THEN 'resultado'
    WHEN 'aprovado' THEN CASE WHEN pu.id_projeto IS NOT NULL THEN 'concluido' ELSE 'acervo' END
    ELSE 'inscricao' END AS etapa,
   sgtca._texto_busca_082(al.aluno||' '||COALESCE(al.orientador,'')||' '||COALESCE(al.tema_proposto,'')) AS chave
  FROM alvo al LEFT JOIN lib li ON li.id_projeto=al.id LEFT JOIN pub pu ON pu.id_projeto=al.id
   LEFT JOIN ver ve ON ve.id_projeto=al.id LEFT JOIN tur tu ON tu.id_aluno=al.id_aluno),
 f AS (SELECT * FROM base b WHERE (v_q='' OR strpos(b.chave,v_q)>0)
   AND (p_turma IS NULL OR p_turma=ANY(COALESCE(b.turma_ids,ARRAY[]::uuid[])))
   AND (p_orientador IS NULL OR b.id_professor=p_orientador)),
 cont AS (SELECT f.etapa,count(*) AS n FROM f GROUP BY f.etapa),
 pag AS (SELECT * FROM f WHERE v_etapa IS NULL OR f.etapa=v_etapa
   ORDER BY sgtca._texto_busca_082(f.aluno),f.id OFFSET (p_pagina-1)*p_limite LIMIT p_limite)
 SELECT jsonb_build_object(
   'campanhas',v_campanhas,
   'campanha',jsonb_build_object('id',v_camp.id,'codigo',v_camp.codigo,'nome',v_camp.nome,'estado',v_camp.estado,'id_ciclo',v_camp.id_ciclo),
   'pagina',p_pagina,'limite',p_limite,'agora',clock_timestamp(),
   'total',(SELECT count(*) FROM f WHERE v_etapa IS NULL OR f.etapa=v_etapa),
   'contagens',jsonb_build_object('todas',(SELECT COALESCE(sum(n),0) FROM cont),
     'inscricao',COALESCE((SELECT n FROM cont WHERE etapa='inscricao'),0),'tema',COALESCE((SELECT n FROM cont WHERE etapa='tema'),0),
     'producao',COALESCE((SELECT n FROM cont WHERE etapa='producao'),0),'banca',COALESCE((SELECT n FROM cont WHERE etapa='banca'),0),
     'resultado',COALESCE((SELECT n FROM cont WHERE etapa='resultado'),0),'acervo',COALESCE((SELECT n FROM cont WHERE etapa='acervo'),0),
     'concluido',COALESCE((SELECT n FROM cont WHERE etapa='concluido'),0)),
   'itens',COALESCE((SELECT jsonb_agg(jsonb_build_object('id_projeto',p.id,'aluno',p.aluno,'orientador',p.orientador,'turma',p.turmas,
      'tema',p.tema,'estado_projeto',p.status,'etapa',p.etapa,'versoes',p.versoes,'ultimo_envio',p.ultimo)
      ORDER BY sgtca._texto_busca_082(p.aluno),p.id) FROM pag p),'[]'::jsonb))
 INTO v_res;
 RETURN v_res;
END $$;

ALTER FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer) TO sgtca_api;
COMMIT;
