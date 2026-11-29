-- R6-B (revisão R5, M-4 e M-5). Mudanças só de leitura e de permissão; nenhuma tabela é alterada.
--  * buscar_alunos_ciclo, consultar_catalogo_academico e reatribuir_inscricao_campanha deixam de ler só os vínculos
--    anuais antigos (vinculos_alunos_turmas) e passam a ler a matrícula vigente das turmas permanentes (117) pela visão
--    _matriculas_campanha_118, a mesma da elegibilidade. Assinaturas, dono e permissões não mudam.
--  * criar_turma_academica e vincular_aluno_turma (009) perdem o EXECUTE da API: não têm mais rota, e um vínculo anual
--    criado por elas ainda daria elegibilidade pelo ramo antigo da visão a um aluno sem matrícula permanente.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.buscar_alunos_ciclo(uuid,text)') IS NULL
  OR to_regprocedure('sgtca.consultar_catalogo_academico(uuid)') IS NULL
  OR to_regprocedure('sgtca.reatribuir_inscricao_campanha(uuid,uuid,text)') IS NULL
  OR to_regprocedure('sgtca.criar_turma_academica(uuid,uuid,text,text)') IS NULL
  OR to_regprocedure('sgtca.vincular_aluno_turma(uuid,uuid,timestamptz)') IS NULL
  OR to_regclass('sgtca._matriculas_campanha_118') IS NULL THEN
  RAISE EXCEPTION 'MIGRACAO_122_PRE_REQUISITO';
 END IF;
END $$;

-- Aluno para a busca do catálogo do ciclo: a turma mostrada é a da matrícula vigente (permanente ou anual).
CREATE OR REPLACE FUNCTION sgtca.buscar_alunos_ciclo(p_id_ciclo uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false; v_turma text; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 IF p_id_ciclo IS NULL THEN RAISE EXCEPTION 'SGTCA_CICLO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[p_id_ciclo]);
 PERFORM 1 FROM sgtca.ciclos_academicos WHERE id=p_id_ciclo AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CICLO_NAO_ENCONTRADO'; END IF;
 FOR r IN SELECT u.id,u.nome,u.email FROM public.usuarios u
   WHERE u.ativo IS TRUE AND strpos(sgtca._texto_busca_082(u.nome),v_q)>0
   ORDER BY starts_with(sgtca._texto_busca_082(u.nome),v_q) DESC,sgtca._texto_busca_082(u.nome),u.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(r.id,'campanhas.inscrever',ARRAY['ciclo'],ARRAY[p_id_ciclo]) IS NOT TRUE;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  -- Turma vigente no ciclo, quando houver (o que a coordenação já vê no catálogo).
  SELECT t.nome INTO v_turma FROM sgtca._matriculas_campanha_118 v JOIN sgtca.turmas_academicas t ON t.id=v.id_turma
   WHERE v.id_aluno=r.id AND t.id_ciclo=p_id_ciclo AND v.legado IS FALSE AND v.inicio_em<=clock_timestamp()
     AND (v.fim_em IS NULL OR v.fim_em>clock_timestamp())
   ORDER BY v.inicio_em DESC,v.id LIMIT 1;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,
   'detalhe',concat_ws(' · ',COALESCE(v_turma,'Sem turma neste ciclo'),sgtca._email_mascarado_082(r.email))));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

-- Catálogo do ciclo: 'vinculos_alunos' passa a listar a matrícula vigente e o histórico das duas fontes, com as mesmas chaves.
CREATE OR REPLACE FUNCTION sgtca.consultar_catalogo_academico(p_id_ciclo UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_ciclo JSONB; v_unidades JSONB; v_turmas JSONB; v_vinculos JSONB;
BEGIN
  IF p_id_ciclo IS NULL THEN RAISE EXCEPTION 'SGTCA_CICLO_INVALIDO'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[p_id_ciclo]);
  SELECT jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,
      'inicia_em',c.inicia_em,'termina_em',c.termina_em)
    INTO v_ciclo FROM sgtca.ciclos_academicos c
    WHERE c.id=p_id_ciclo AND c.legado IS FALSE FOR SHARE;
  IF v_ciclo IS NULL THEN RAISE EXCEPTION 'SGTCA_CICLO_NAO_ENCONTRADO'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'codigo',u.codigo,'nome',u.nome,
      'etapas',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'codigo',e.codigo,'nome',e.nome)
        ORDER BY e.codigo) FROM sgtca.etapas_academicas e
        WHERE e.id_unidade=u.id AND e.ativa IS TRUE AND e.legado IS FALSE),'[]'::jsonb))
      ORDER BY u.codigo),'[]'::jsonb) INTO v_unidades
    FROM sgtca.unidades_academicas u WHERE u.ativa IS TRUE AND u.legado IS FALSE;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'id_etapa',t.id_etapa,
      'codigo',t.codigo,'nome',t.nome,'ativa',t.ativa) ORDER BY t.codigo),'[]'::jsonb)
    INTO v_turmas FROM sgtca.turmas_academicas t WHERE t.id_ciclo=p_id_ciclo AND t.legado IS FALSE;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',v.id,'id_aluno',v.id_aluno,'id_turma',v.id_turma,
      'inicio_em',v.inicio_em,'fim_em',v.fim_em) ORDER BY v.id_turma,v.inicio_em,v.id),'[]'::jsonb)
    INTO v_vinculos FROM sgtca._matriculas_campanha_118 v
    JOIN sgtca.turmas_academicas t ON t.id=v.id_turma
    WHERE t.id_ciclo=p_id_ciclo AND v.legado IS FALSE;
  RETURN jsonb_build_object('ciclo',v_ciclo,'unidades',v_unidades,'turmas',v_turmas,
    'vinculos_alunos',v_vinculos,'acoes',jsonb_build_object('gerenciar',true));
END $$;

-- Reatribuição: igual à 057, mais a trava da matrícula permanente vigente (ver o bloco marcado com "122").
CREATE OR REPLACE FUNCTION sgtca.reatribuir_inscricao_campanha(
    p_id_inscricao UUID, p_id_nova_oferta UUID, p_justificativa TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator UUID; v_i sgtca.inscricoes_campanhas%ROWTYPE;
  v_antiga sgtca.ofertas_orientacao%ROWTYPE; v_nova sgtca.ofertas_orientacao%ROWTYPE;
  v_ciclo UUID; v_agora TIMESTAMPTZ; v_projeto UUID; v_p record; v_corte bigint; v_troca uuid; v_etapa_nova uuid;
BEGIN
  IF p_id_inscricao IS NULL OR p_id_nova_oferta IS NULL OR p_justificativa IS NULL
     OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000 THEN
    RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
  END IF;
  -- Descoberta sem lock; nada descoberto aqui autoriza a ação.
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_NAO_ENCONTRADA'; END IF;
  SELECT c.id_ciclo INTO v_ciclo FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha;
  v_ator:=sgtca.exigir_permissao('campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_ciclo,v_i.id_campanha]);
  SELECT o.id_etapa INTO v_etapa_nova FROM sgtca.ofertas_orientacao o WHERE o.id=p_id_nova_oferta AND o.id_campanha=v_i.id_campanha;
  -- Ordem global de locks (revisão independente 06/11): contexto do aluno (o mesmo de inscrever_em_campanha) ->
  -- advisory e linha do projeto (o mesmo do canal) -> inscrição -> campanha -> ofertas em ordem de id.
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:contexto:'||v_i.id_aluno::text||':'||v_ciclo::text||':'||e.x::text,0))
    FROM (SELECT DISTINCT x FROM unnest(ARRAY[v_i.id_etapa,v_etapa_nova]) x WHERE x IS NOT NULL ORDER BY 1) e;
  SELECT p.id INTO v_projeto FROM public.projetos_tca p WHERE p.id_inscricao_campanha=v_i.id;
  IF v_projeto IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
    SELECT p.id,p.id_professor,p.status::text AS status INTO v_p FROM public.projetos_tca p WHERE p.id=v_projeto FOR UPDATE;
  END IF;
  SELECT i.* INTO v_i FROM sgtca.inscricoes_campanhas i WHERE i.id=p_id_inscricao FOR UPDATE;
  PERFORM 1 FROM sgtca.campanhas_academicas c WHERE c.id=v_i.id_campanha FOR SHARE;
  IF v_i.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
  IF v_i.id_oferta=p_id_nova_oferta THEN RAISE EXCEPTION 'SGTCA_OFERTA_INALTERADA'; END IF;

  PERFORM 1 FROM sgtca.ofertas_orientacao
    WHERE id IN (v_i.id_oferta,p_id_nova_oferta) ORDER BY id FOR UPDATE;
  SELECT * INTO v_antiga FROM sgtca.ofertas_orientacao WHERE id=v_i.id_oferta;
  SELECT * INTO v_nova FROM sgtca.ofertas_orientacao WHERE id=p_id_nova_oferta;
  IF v_nova.id IS NULL OR v_nova.id_campanha IS DISTINCT FROM v_i.id_campanha OR v_nova.ativa IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
  END IF;
  IF v_projeto IS NOT NULL THEN
    -- O projeto mantém ciclo/etapa: a troca só pode ir para oferta da mesma etapa e de outro professor.
    IF v_nova.id_etapa IS DISTINCT FROM v_antiga.id_etapa THEN RAISE EXCEPTION 'SGTCA_TROCA_ETAPA_DIVERGENTE'; END IF;
    IF v_nova.id_professor IS NOT DISTINCT FROM v_antiga.id_professor THEN RAISE EXCEPTION 'SGTCA_TROCA_MESMO_ORIENTADOR'; END IF;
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
  -- 122: a matrícula vigente das turmas permanentes (117) também fica presa até o COMMIT, como em inscrever_em_campanha
  -- (118). A elegibilidade já lê as duas fontes pela visão _matriculas_campanha_118; faltava a trava.
  PERFORM m.id FROM sgtca.matriculas_permanentes m
    JOIN sgtca.turmas_permanentes tp ON tp.id=m.id_turma AND tp.ativa
    JOIN sgtca.turmas_academicas t ON t.id_turma_permanente=tp.id AND t.id_ciclo=v_ciclo AND t.ativa
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa
    JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_i.id_campanha
    WHERE m.id_aluno=v_i.id_aluno AND t.id_etapa=v_nova.id_etapa
    ORDER BY m.id FOR SHARE OF m,tp,t,e,u,ec;

  IF v_projeto IS NOT NULL THEN
    IF v_p.status NOT IN ('inscrito','em_producao','ajustes_requeridos') THEN RAISE EXCEPTION 'SGTCA_TROCA_PROJETO_ENCERRADO'; END IF;
    IF EXISTS(SELECT 1 FROM sgtca.bancas_projeto b WHERE b.id_projeto=v_projeto) THEN RAISE EXCEPTION 'SGTCA_TROCA_BANCA_EXISTENTE'; END IF;
    IF EXISTS(SELECT 1 FROM public.revisoes_versao r JOIN public.versoes_projeto v ON v.id=r.id_versao
      WHERE v.id_projeto=v_projeto AND r.concluida IS FALSE) THEN RAISE EXCEPTION 'SGTCA_TROCA_PARECER_PENDENTE'; END IF;
    IF v_p.id_professor IS DISTINCT FROM v_antiga.id_professor THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE'; END IF;
  END IF;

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
  -- A elegibilidade da campanha (janela/turma) só é exigida para inscrição sem projeto; com projeto o aluno já
  -- está em produção e a troca é uma intervenção da coordenação dentro da mesma etapa.
  IF v_projeto IS NULL AND sgtca._campanha_aluno_elegivel(v_i.id_aluno,v_i.id_campanha,v_nova.id_etapa,v_agora) IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';
  END IF;

  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora
    WHERE id=v_nova.id AND ocupadas<capacidade;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
  UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas-1,atualizada_em=v_agora
    WHERE id=v_antiga.id AND ocupadas>0;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CONTADOR_INCONSISTENTE'; END IF;

  IF v_projeto IS NULL THEN
    UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_reatribuida','inscricao_campanha',v_i.id,
      jsonb_build_object('id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
        'id_oferta_nova',v_nova.id,'justificativa',trim(p_justificativa)));
    RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora,'id_projeto',NULL,'troca_orientador',false);
  END IF;

  SELECT COALESCE((SELECT ultima_ordem FROM sgtca.contadores_canal WHERE id_projeto=v_projeto),0) INTO v_corte;
  INSERT INTO sgtca.trocas_orientador_projeto(id_projeto,id_inscricao,id_campanha,id_oferta_anterior,id_oferta_nova,
    id_professor_anterior,id_professor_novo,ordem_corte_canal,justificativa,trocado_por,trocado_em)
  VALUES(v_projeto,v_i.id,v_i.id_campanha,v_antiga.id,v_nova.id,v_antiga.id_professor,v_nova.id_professor,v_corte,
    trim(p_justificativa),v_ator,v_agora) RETURNING id INTO v_troca;
  SET CONSTRAINTS public.fk_projeto_inscricao_038 DEFERRED;
  UPDATE sgtca.inscricoes_campanhas SET id_oferta=v_nova.id WHERE id=v_i.id;
  UPDATE public.projetos_tca SET id_professor=v_nova.id_professor,atualizado_em=v_agora WHERE id=v_projeto;
  SET CONSTRAINTS public.fk_projeto_inscricao_038 IMMEDIATE;
  PERFORM sgtca._registrar_evento(v_ator,'projeto.orientador_trocado','projeto',v_projeto,
    jsonb_build_object('id_troca',v_troca,'id_inscricao',v_i.id,'id_campanha',v_i.id_campanha,'id_oferta_anterior',v_antiga.id,
      'id_oferta_nova',v_nova.id,'id_professor_anterior',v_antiga.id_professor,'id_professor_novo',v_nova.id_professor,
      'mensagens_arquivadas_ate',v_corte,'justificativa',trim(p_justificativa)));
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_nova.id,'atualizada_em',v_agora,'id_projeto',v_projeto,
    'troca_orientador',true,'id_troca',v_troca,'mensagens_arquivadas',v_corte);
END;
$$;

-- CREATE OR REPLACE preserva dono e permissões; confere, e fecha as duas RPCs antigas.
REVOKE EXECUTE ON FUNCTION sgtca.criar_turma_academica(uuid,uuid,text,text),
 sgtca.vincular_aluno_turma(uuid,uuid,timestamptz) FROM sgtca_api;

DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.buscar_alunos_ciclo(uuid,text)','sgtca.consultar_catalogo_academico(uuid)',
   'sgtca.reatribuir_inscricao_campanha(uuid,uuid,text)'] LOOP
  IF pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid=f::regprocedure))<>'sgtca_owner'
   OR NOT has_function_privilege('sgtca_api',f,'EXECUTE') THEN RAISE EXCEPTION 'MIGRACAO_122_PERMISSAO %',f; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'MIGRACAO_122_PERMISSAO %',f; END IF;
  END LOOP;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['sgtca.criar_turma_academica(uuid,uuid,text,text)','sgtca.vincular_aluno_turma(uuid,uuid,timestamptz)'] LOOP
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'MIGRACAO_122_PERMISSAO %',f; END IF;
  END LOOP;
 END LOOP;
END $$;

COMMIT;
