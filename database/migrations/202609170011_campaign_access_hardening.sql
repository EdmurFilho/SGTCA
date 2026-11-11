-- P1/P6: revalidação de prazo, elegibilidade e orientador depois das esperas.
-- Incremental sobre 009; não altera registros ou migrações anteriores.
BEGIN;

CREATE OR REPLACE FUNCTION sgtca._campanha_aluno_elegivel(
    p_ator UUID, p_campanha UUID, p_etapa UUID, p_agora TIMESTAMPTZ
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM sgtca.vinculos_alunos_turmas vat
        JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
        JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
        JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
        JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
        JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo
        WHERE vat.id_aluno=p_ator AND vat.legado IS FALSE
          AND vat.inicio_em<=p_agora AND (vat.fim_em IS NULL OR vat.fim_em>p_agora)
          AND (p_etapa IS NULL OR t.id_etapa=p_etapa)
    );
$$;

CREATE OR REPLACE FUNCTION sgtca.listar_campanhas()
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_agora TIMESTAMPTZ; v_resultado JSONB;
BEGIN
    v_ator:=sgtca.exigir_ator();
    v_agora:=clock_timestamp();
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',c.id,'id_ciclo',c.id_ciclo,'codigo',c.codigo,'nome',c.nome,
        'estado',sgtca._campanha_estado_efetivo(c.estado,c.abre_em,c.encerra_em,v_agora),
        'abre_em',c.abre_em,'encerra_em',c.encerra_em,'agora_servidor',v_agora,
        'acoes',jsonb_build_object('consultar',true,
            'gerenciar',sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]),
            'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]))
        ) ORDER BY c.abre_em DESC NULLS LAST,c.codigo),'[]'::jsonb) INTO v_resultado
    FROM sgtca.campanhas_academicas c WHERE c.legado IS FALSE AND (
        sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
        OR (sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
            AND sgtca._campanha_aluno_elegivel(v_ator,c.id,NULL,v_agora) IS TRUE)
    );
    RETURN jsonb_build_object('agora_servidor',v_agora,'campanhas',v_resultado);
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ;
    v_elegivel BOOLEAN; v_gerencia BOOLEAN; v_pode_inscrever BOOLEAN; v_inscricao JSONB; v_ofertas JSONB;
BEGIN
    IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
    v_ator:=sgtca.exigir_ator();
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_agora:=clock_timestamp();
    v_gerencia:=sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_pode_inscrever:=sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_elegivel:=sgtca._campanha_aluno_elegivel(v_ator,v_c.id,NULL,v_agora);
    IF v_gerencia IS NOT TRUE AND (v_pode_inscrever IS NOT TRUE OR v_elegivel IS NOT TRUE) THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    SELECT to_jsonb(x) INTO v_inscricao FROM (
        SELECT i.id,i.id_oferta,i.estado,i.confirmada_em FROM sgtca.inscricoes_campanhas i
        WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator
    ) x;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',o.id,'id_etapa',o.id_etapa,'id_professor',o.id_professor,
        'nome_professor',o.nome_professor_exibicao,'area_interesse',o.area_interesse,
        'capacidade',o.capacidade,'vagas_restantes',o.capacidade-o.ocupadas
        ) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
    WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE
        AND sgtca._possui_permissao(p.id,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
        AND (v_gerencia IS TRUE OR sgtca._campanha_aluno_elegivel(v_ator,v_c.id,o.id_etapa,v_agora) IS TRUE);
    RETURN jsonb_build_object('id',v_c.id,'nome',v_c.nome,
        'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
        'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
        'elegivel',v_elegivel,'inscricao',v_inscricao,'ofertas',v_ofertas,
        'acoes',jsonb_build_object(
            'inscrever',v_pode_inscrever AND v_elegivel AND v_inscricao IS NULL
                AND sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora)='aberta',
            'gerenciar',v_gerencia,
            'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;

CREATE OR REPLACE FUNCTION sgtca.inscrever_em_campanha(
    p_id_campanha UUID, p_id_oferta UUID, p_requisicao_id UUID
) RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_o sgtca.ofertas_orientacao%ROWTYPE;
    v_existente sgtca.inscricoes_campanhas%ROWTYPE; v_id UUID; v_agora TIMESTAMPTZ;
BEGIN
    IF p_id_campanha IS NULL OR p_id_oferta IS NULL OR p_requisicao_id IS NULL THEN
        RAISE EXCEPTION 'SGTCA_INSCRICAO_INVALIDA';
    END IF;
    v_ator:=sgtca.exigir_ator();
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:campanha:aluno:'||p_id_campanha::text||':'||v_ator::text,0));
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR SHARE;
    IF NOT FOUND OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    SELECT * INTO v_existente FROM sgtca.inscricoes_campanhas
        WHERE id_campanha=v_c.id AND id_aluno=v_ator FOR UPDATE;
    IF FOUND THEN
        IF v_existente.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA'; END IF;
        IF v_existente.requisicao_id=p_requisicao_id AND v_existente.id_oferta=p_id_oferta THEN
            RETURN jsonb_build_object('id_inscricao',v_existente.id,'id_oferta',v_existente.id_oferta,
                'confirmada_em',v_existente.confirmada_em,'replay',true,'agora_servidor',clock_timestamp());
        END IF;
        RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';
    END IF;
    SELECT * INTO v_o FROM sgtca.ofertas_orientacao WHERE id=p_id_oferta FOR UPDATE;
    IF NOT FOUND OR v_o.id_campanha IS DISTINCT FROM v_c.id OR v_o.ativa IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
    END IF;
    -- Concessões do orientador não podem ser revogadas durante a confirmação.
    -- Não aguardar um segundo ator evita ciclos entre contas com funções acumuladas.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_o.id_professor::text,0)) THEN
        RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    PERFORM p.id FROM public.usuarios p WHERE p.id=v_o.id_professor AND p.ativo IS TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA'; END IF;
    -- Mantém os vínculos e a estrutura escolar usados nesta decisão até o commit.
    PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
        JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
        JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
        JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
        JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
        WHERE vat.id_aluno=v_ator AND vat.legado IS FALSE AND t.id_ciclo=v_c.id_ciclo AND t.id_etapa=v_o.id_etapa
        ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;
    v_agora:=clock_timestamp();
    -- Relógio e vigências são avaliados depois de todas as esperas de locks.
    PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IS DISTINCT FROM 'aberta' THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA';
    END IF;
    IF sgtca._possui_permissao(v_o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';
    END IF;
    IF sgtca._campanha_aluno_elegivel(v_ator,v_c.id,v_o.id_etapa,v_agora) IS NOT TRUE THEN
        RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';
    END IF;
    UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora WHERE id=v_o.id AND ocupadas<capacidade;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS'; END IF;
    INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em)
        VALUES(v_c.id,v_o.id,v_ator,p_requisicao_id,v_agora) RETURNING id INTO v_id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_confirmada','inscricao_campanha',v_id,
        jsonb_build_object('id_campanha',v_c.id,'id_oferta',v_o.id));
    RETURN jsonb_build_object('id_inscricao',v_id,'id_oferta',v_o.id,'confirmada_em',v_agora,'replay',false,'agora_servidor',v_agora);
END $$;

ALTER FUNCTION sgtca._campanha_aluno_elegivel(UUID,UUID,UUID,TIMESTAMPTZ) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_campanhas() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_campanha(UUID) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.inscrever_em_campanha(UUID,UUID,UUID) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._campanha_aluno_elegivel(UUID,UUID,UUID,TIMESTAMPTZ)
    FROM PUBLIC,anon,authenticated,service_role,sgtca_api;
REVOKE ALL ON FUNCTION sgtca.listar_campanhas(),sgtca.consultar_campanha(UUID),sgtca.inscrever_em_campanha(UUID,UUID,UUID)
    FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sgtca.listar_campanhas(),sgtca.consultar_campanha(UUID),sgtca.inscrever_em_campanha(UUID,UUID,UUID)
    TO sgtca_api;
COMMIT;
