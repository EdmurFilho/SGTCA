-- Recupera somente os projetos que já existiam quando a migração 009 registrou
-- a fotografia legada. A 009 criou ofertas e o evento no mesmo statement; por
-- visibilidade de snapshot, a inserção de inscrições não enxergava essas ofertas.

DO $$
DECLARE
  v_fotografia_em TIMESTAMPTZ;
  v_campanha UUID;
  v_etapa UUID;
  v_recuperadas INTEGER := 0;
BEGIN
  SELECT ocorrido_em INTO v_fotografia_em
  FROM sgtca.eventos_auditoria
  WHERE acao='campanha.legado_identificado'
  ORDER BY ocorrido_em, id
  LIMIT 1;

  SELECT id INTO v_campanha
  FROM sgtca.campanhas_academicas
  WHERE legado IS TRUE AND codigo='LEGADO-PRE-F03';

  SELECT id INTO v_etapa
  FROM sgtca.etapas_academicas
  WHERE legado IS TRUE AND codigo='LEGADO'
  ORDER BY criado_em, id
  LIMIT 1;

  IF v_fotografia_em IS NULL OR v_campanha IS NULL OR v_etapa IS NULL THEN
    RAISE EXCEPTION 'SGTCA_FOTOGRAFIA_LEGADA_AUSENTE';
  END IF;

  INSERT INTO sgtca.ofertas_orientacao(
    id_campanha,id_etapa,id_professor,nome_professor_exibicao,
    capacidade,ocupadas,id_vaga_legada
  )
  SELECT v_campanha,v_etapa,p.id_professor,'Professor legado',
    GREATEST(COALESCE(v.limite_vagas,0),COALESCE(v.vagas_ocupadas,0),count(*),1),
    COALESCE(v.vagas_ocupadas,0),v.id
  FROM public.projetos_tca p
  LEFT JOIN public.vagas_orientacao v ON v.id_professor=p.id_professor
  WHERE p.criado_em <= v_fotografia_em
  GROUP BY p.id_professor,v.id,v.limite_vagas,v.vagas_ocupadas
  ON CONFLICT(id_campanha,id_etapa,id_professor) DO NOTHING;

  INSERT INTO sgtca.inscricoes_campanhas(
    id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado,confirmada_em
  )
  SELECT v_campanha,o.id,p.id_aluno,p.id,p.id,p.criado_em
  FROM public.projetos_tca p
  JOIN sgtca.ofertas_orientacao o
    ON o.id_campanha=v_campanha AND o.id_professor=p.id_professor
  WHERE p.criado_em <= v_fotografia_em
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_recuperadas = ROW_COUNT;

  UPDATE sgtca.ofertas_orientacao o
  SET ocupadas=x.quantidade,
      capacidade=GREATEST(o.capacidade,x.quantidade),
      atualizada_em=clock_timestamp()
  FROM (
    SELECT id_oferta,count(*)::INTEGER AS quantidade
    FROM sgtca.inscricoes_campanhas
    WHERE id_campanha=v_campanha AND estado='confirmada'
    GROUP BY id_oferta
  ) x
  WHERE o.id=x.id_oferta AND o.id_campanha=v_campanha;

  INSERT INTO sgtca.eventos_auditoria(
    ator_tipo,ator_referencia,acao,recurso,metadados
  ) VALUES(
    'migracao',current_user,'campanha.legado_inscricoes_recuperadas','campanha',
    jsonb_build_object(
      'campanha_codigo','LEGADO-PRE-F03',
      'fotografia_em',v_fotografia_em,
      'inscricoes_recuperadas',v_recuperadas
    )
  );
END $$;

