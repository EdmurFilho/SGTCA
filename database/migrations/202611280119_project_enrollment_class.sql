BEGIN;
-- Listagem, filtros e exportação usam a turma registrada na inscrição.
CREATE OR REPLACE FUNCTION sgtca._projetos_coordenacao_090(p_campanha uuid,p_ciclo uuid)
RETURNS TABLE(id uuid,aluno text,orientador text,id_professor uuid,status text,tema text,turmas text,turma_ids uuid[],
 versoes integer,ultimo timestamptz,etapa text,chave text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH alvo AS (
  SELECT i.id_turma_confirmacao,pr.id,pr.id_aluno,pr.id_professor,pr.status::text AS status,pr.tema_proposto,
   a.nome AS aluno,COALESCE(NULLIF(btrim(o.nome_professor_exibicao),''),pf.nome) AS orientador
  FROM sgtca.inscricoes_campanhas i
  JOIN public.projetos_tca pr ON pr.id_inscricao_campanha=i.id AND pr.arquivado_em IS NULL
  JOIN public.usuarios a ON a.id=pr.id_aluno
  JOIN public.usuarios pf ON pf.id=pr.id_professor
  LEFT JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  WHERE i.id_campanha=p_campanha AND i.estado='confirmada'),
 lib AS (SELECT b.id_projeto FROM sgtca.bancas_projeto b JOIN sgtca.resultados_banca r ON r.id_banca=b.id
   WHERE r.liberado_aluno IS TRUE AND b.id_projeto IN (SELECT al.id FROM alvo al) GROUP BY b.id_projeto),
 pub AS (SELECT x.id_projeto FROM sgtca.itens_acervo x WHERE x.estado='publicado' AND x.id_projeto IN (SELECT al.id FROM alvo al) GROUP BY x.id_projeto),
 -- M-7: só os envios que contam (os mesmos estados da 083 e da 067); rejeitado/cancelado não conta.
 ver AS (SELECT v.id_projeto,count(*)::integer AS n,max(v.criado_em) AS ultimo
   FROM public.versoes_projeto v WHERE v.id_projeto IN (SELECT al.id FROM alvo al)
    AND v.estado IN ('pronto','quarentena','aguardando_conversao','processando') GROUP BY v.id_projeto)
 SELECT al.id,al.aluno,al.orientador,al.id_professor,al.status,left(btrim(al.tema_proposto),300),t.nome,array_remove(ARRAY[t.id,t.id_turma_permanente],NULL),
  COALESCE(ve.n,0),ve.ultimo,
  CASE al.status
   WHEN 'inscrito' THEN 'tema'
   WHEN 'em_producao' THEN CASE WHEN btrim(COALESCE(al.tema_proposto,''))<>'' THEN 'producao' ELSE 'tema' END
   WHEN 'enviado_banca' THEN CASE WHEN li.id_projeto IS NOT NULL THEN 'resultado' ELSE 'banca' END
   WHEN 'ajustes_requeridos' THEN 'resultado'
   WHEN 'aprovado' THEN CASE WHEN pu.id_projeto IS NOT NULL THEN 'concluido' ELSE 'acervo' END
   ELSE 'inscricao' END,
  sgtca._texto_busca_082(al.aluno||' '||COALESCE(al.orientador,'')||' '||COALESCE(al.tema_proposto,''))
 FROM alvo al LEFT JOIN lib li ON li.id_projeto=al.id LEFT JOIN pub pu ON pu.id_projeto=al.id
  LEFT JOIN ver ve ON ve.id_projeto=al.id LEFT JOIN sgtca.turmas_academicas t ON t.id=al.id_turma_confirmacao AND t.id_ciclo=p_ciclo
$$;
COMMIT;
