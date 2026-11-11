-- P1/P6: revalida as autorizações da intervenção depois dos locks.
-- Incremental sobre 012; não altera registros existentes.
BEGIN;

CREATE OR REPLACE FUNCTION sgtca.reatribuir_inscricao_campanha(
    p_id_inscricao UUID, p_id_nova_oferta UUID, p_justificativa TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE;
  v_antiga sgtca.ofertas_orientacao%ROWTYPE; v_nova sgtca.ofertas_orientacao%ROWTYPE;
  v_ciclo UUID; v_agora TIMESTAMPTZ;
BEGIN
  IF p_id_inscricao IS NULL OR p_id_nova_oferta IS NULL OR p_justificativa IS NULL
     OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i
    WHERE i.id=p_id_inscricao FOR UPDATE;
  IF NOT FOUND OR v_i.id_projeto_legado IS NOT NULL THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c
    WHERE c.id=v_i.id_campanha FOR SHARE;
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  IF v_i.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
  IF v_i.id_oferta=p_id_nova_oferta THEN RAISE EXCEPTION 'SGTCA_OFERTA_INALTERADA'; END IF;

  PERFORM 1 FROM sgtca.ofertas_orientacao
    WHERE id IN (v_i.id_oferta,p_id_nova_oferta) ORDER BY id FOR UPDATE;
  SELECT * INTO v_antiga FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta;
  SELECT * INTO v_nova FROM sgtca.ofertas_orientacao WHERE id=p_id_nova_oferta;
  IF v_nova.id IS NULL OR v_nova.id_campanha IS DISTINCT FROM v_i.id_campanha OR v_nova.ativa IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_i.id_aluno::text,0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_nova.id_professor::text,0)) THEN
    RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
  END IF;
  PERFORM u.id FROM public.usuarios u
    WHERE u.id IN (v_i.id_aluno,v_nova.id_professor) AND u.ativo IS TRUE
    ORDER BY u.id FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM public.usuarios u
      WHERE u.id IN (v_i.id_aluno,v_nova.id_professor) AND u.ativo IS TRUE) <> 2 THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO';
  END IF;

  PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
    JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
    JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_i.id_campanha
    WHERE vat.id_aluno=v_i.id_aluno AND vat.legado IS FALSE
      AND t.id_ciclo=v_ciclo AND t.id_etapa=v_nova.id_etapa
    ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;

  -- Locks anteriores podem ter aguardado outra transação. Autorizações e
  -- vigências são calculadas novamente no instante efetivo da mutação.
  v_agora:=clock_timestamp();
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  IF sgtca._possui_permissao(v_i.id_aluno,'campanhas.inscrever',
       ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO';
  END IF;
  IF sgtca._possui_permissao(v_nova.id_professor,'projeto.orientado.acessar',
       ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_DESTINO_INVALIDO';
  END IF;
  IF sgtca._campanha_aluno_elegivel(v_i.id_aluno,v_i.id_campanha,v_nova.id_etapa,v_agora) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';
  END IF;

  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora
    WHERE id=v_nova.id AND ocupadas<capacidade;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=v_agora
    WHERE id=v_antiga.id AND ocupadas>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;
  UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_reatribuida','inscricao_campanha',v_i.id,
    jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
      'id_oferta_nova',v_nova.id,'justificativa',trim(p_justificativa)));
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora);
END;
$$;

ALTER FUNCTION sgtca.reatribuir_inscricao_campanha(UUID,UUID,TEXT) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.reatribuir_inscricao_campanha(UUID,UUID,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sgtca.reatribuir_inscricao_campanha(UUID,UUID,TEXT) TO sgtca_api;

COMMIT;
