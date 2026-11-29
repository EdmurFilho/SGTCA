BEGIN;

-- A inscrição continua sendo um vínculo próprio com a campanha. A elegibilidade
-- por matrícula e os recortes de turma acompanham transferências e saídas.
CREATE OR REPLACE FUNCTION sgtca._comunicado_alcanca_088(c sgtca.comunicados_coordenacao, p_pessoa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH alunos_da_turma AS (
  SELECT v.id_aluno FROM sgtca._matriculas_campanha_118 v
  JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=v.id_turma AND t.legado IS FALSE
  JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
  JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
  JOIN public.usuarios a ON a.id=v.id_aluno AND a.ativo IS TRUE AND a.funcao::text='aluno'
  WHERE c.recorte='turma' AND v.id_turma=c.id_turma AND v.legado IS FALSE
    AND v.inicio_em<=statement_timestamp() AND (v.fim_em IS NULL OR v.fim_em>statement_timestamp())
 )
 SELECT EXISTS (
  SELECT 1 FROM public.usuarios u
  WHERE u.id=p_pessoa AND u.ativo IS TRUE AND (
   (u.funcao::text='aluno' AND c.publico IN ('alunos','todos') AND (
    c.recorte='geral'
    OR (c.recorte='campanha' AND (
     EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=c.id_campanha AND i.id_aluno=u.id)
     OR sgtca._aluno_da_campanha_111(u.id,c.id_campanha)))
    OR (c.recorte='turma' AND EXISTS (SELECT 1 FROM alunos_da_turma a WHERE a.id_aluno=u.id))))
   OR (u.funcao::text='professor' AND c.publico IN ('orientadores','todos') AND (
    c.recorte='geral'
    OR (c.recorte='campanha' AND (
     EXISTS (SELECT 1 FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=c.id_campanha AND o.id_professor=u.id)
     OR EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=c.id_campanha AND i.id_professor=u.id AND i.estado='confirmada')))
    OR (c.recorte='turma' AND EXISTS (SELECT 1 FROM public.projetos_tca p
     JOIN alunos_da_turma a ON a.id_aluno=p.id_aluno WHERE p.id_professor=u.id AND p.arquivado_em IS NULL))))
  ))
$$;

-- O panorama de prazos é histórico por projeto: o identificador de turma
-- registrado na inscrição não muda ao trocar o aluno de série.
CREATE OR REPLACE FUNCTION sgtca.panorama_prazo(p_prazo uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_p sgtca.prazos_campanha;
BEGIN
 SELECT * INTO v_p FROM sgtca.prazos_campanha WHERE id=p_prazo;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 PERFORM sgtca._exigir_gestao_prazo_067(v_p.id_campanha);
 RETURN jsonb_build_object('prazo',sgtca._prazo_json_067(v_p),'projetos',COALESCE((
  SELECT jsonb_agg(sgtca._prazo_projeto_json_067(v_p,p.id,true) || jsonb_build_object(
    'id_projeto',p.id,'aluno',a.nome,'orientador',o.nome,'titulo_projeto',p.tema_proposto,'turma',t.codigo) ORDER BY a.nome,p.id)
  FROM sgtca._projetos_campanha_067(v_p.id_campanha) x(id)
  JOIN public.projetos_tca p ON p.id=x.id
  JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha AND i.id_campanha=v_p.id_campanha
  JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  LEFT JOIN sgtca.turmas_academicas t ON t.id=i.id_turma_confirmacao AND t.id_ciclo=c.id_ciclo
  JOIN public.usuarios a ON a.id=p.id_aluno JOIN public.usuarios o ON o.id=p.id_professor),'[]'::jsonb));
END $$;

COMMIT;
