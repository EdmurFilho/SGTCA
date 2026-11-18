-- F1-C (reforma METIS, tarefa 1.2): inscrição com grade de orientadores e vagas ao vivo.
-- Duas mudanças, nenhuma em migração já aplicada:
--  1. sgtca.consultar_campanha(uuid) — o corpo vigente (058) é repetido sem alteração de regra (mesmo ator, mesma
--     permissão, mesma elegibilidade por etapa, mesmo FOR SHARE, mesma inscrição exibida, mesmas ações) e cada oferta
--     ganha só dois campos públicos do orientador, cadastrados pela coordenação na 074:
--       * linha_interesse — texto de até 60 caracteres (NULL quando não cadastrado);
--       * foto_versao — os 16 primeiros caracteres do sha256 da foto APROVADA (NULL sem foto). É o que o componente
--         .retrato usa para pedir GET /api/orientadores/:id/foto?v=…; a foto em quarentena nunca aparece.
--     Ver a foto já é permitido a qualquer ator em estado normal (074, exigir_ator); a versão não revela mais nada.
--  2. sgtca.consultar_vagas_campanha(uuid) — leitura leve para a atualização periódica das vagas (10 a 20 s por aluno
--     no pico): a mesma guarda de acesso e o mesmo filtro de ofertas de consultar_campanha, mas devolve só o necessário
--     (estado, janela, hora do servidor, estado da própria inscrição e, por oferta, id/capacidade/vagas restantes).
--     Não toma FOR SHARE na campanha: é só leitura para exibir; quem decide a vaga continua sendo
--     inscrever_em_campanha, com os locks dela. Evita uma escrita de bloqueio por consulta na linha da campanha
--     (centenas de alunos consultando ao mesmo tempo).
-- A inscrição (inscrever_em_campanha) NÃO muda.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.consultar_campanha(uuid)') IS NULL
 OR to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._possui_permissao_projeto_contextual(uuid,text,uuid)') IS NULL
 OR to_regprocedure('sgtca._campanha_aluno_elegivel(uuid,uuid,uuid,timestamptz)') IS NULL
 OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL
 OR to_regclass('sgtca.perfis_orientadores') IS NULL OR to_regclass('sgtca.fotos_orientadores') IS NULL
 OR to_regclass('sgtca.inscricoes_campanhas') IS NULL OR to_regclass('sgtca.ofertas_orientacao') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- Consulta do aluno (corpo da 058) + apresentação pública do orientador em cada oferta.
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
        SELECT i.id,i.id_oferta,i.estado,i.confirmada_em,
          (SELECT p.id FROM public.projetos_tca p WHERE p.id_inscricao_campanha=i.id
           AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE) AS id_projeto
        FROM sgtca.inscricoes_campanhas i
        WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator
        -- 058: com reinscrição pode haver uma cancelada e uma confirmada; mostra a confirmada (ou a mais recente).
        ORDER BY (i.estado='confirmada') DESC,i.confirmada_em DESC,i.id LIMIT 1
    ) x;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',o.id,'id_etapa',o.id_etapa,'id_professor',o.id_professor,
        'nome_professor',o.nome_professor_exibicao,'area_interesse',o.area_interesse,
        'capacidade',o.capacidade,'vagas_restantes',o.capacidade-o.ocupadas,
        -- 077: apresentação pública cadastrada pela coordenação (074). Só a foto aprovada tem versão.
        'linha_interesse',po.linha_interesse,
        'foto_versao',CASE WHEN fo.id IS NULL THEN NULL ELSE left(fo.sha256,16) END
        ) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
    LEFT JOIN sgtca.perfis_orientadores po ON po.id_professor=o.id_professor
    LEFT JOIN sgtca.fotos_orientadores fo ON fo.id_professor=o.id_professor AND fo.estado='aprovada'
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

-- Leitura leve das vagas: mesma guarda e mesmo filtro de ofertas; nada além de contagens e da janela.
CREATE FUNCTION sgtca.consultar_vagas_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ;
    v_elegivel BOOLEAN; v_gerencia BOOLEAN; v_pode_inscrever BOOLEAN; v_inscricao TEXT; v_ofertas JSONB;
BEGIN
    IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
    v_ator:=sgtca.exigir_ator();
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_agora:=clock_timestamp();
    v_gerencia:=sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_pode_inscrever:=sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_elegivel:=sgtca._campanha_aluno_elegivel(v_ator,v_c.id,NULL,v_agora);
    IF v_gerencia IS NOT TRUE AND (v_pode_inscrever IS NOT TRUE OR v_elegivel IS NOT TRUE) THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    -- Só o estado da própria inscrição (a mesma que consultar_campanha mostraria), para outra aba perceber a confirmação.
    SELECT i.estado INTO v_inscricao FROM sgtca.inscricoes_campanhas i
     WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator
     ORDER BY (i.estado='confirmada') DESC,i.confirmada_em DESC,i.id LIMIT 1;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',o.id,'capacidade',o.capacidade,'vagas_restantes',o.capacidade-o.ocupadas
        ) ORDER BY o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
    WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE
        AND sgtca._possui_permissao(p.id,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
        AND (v_gerencia IS TRUE OR sgtca._campanha_aluno_elegivel(v_ator,v_c.id,o.id_etapa,v_agora) IS TRUE);
    RETURN jsonb_build_object('id',v_c.id,
        'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
        'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
        'inscricao_estado',v_inscricao,'ofertas',v_ofertas);
END $$;

ALTER FUNCTION sgtca.consultar_campanha(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_vagas_campanha(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.consultar_campanha(uuid), sgtca.consultar_vagas_campanha(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.consultar_campanha(uuid), sgtca.consultar_vagas_campanha(uuid) TO sgtca_api;
COMMENT ON FUNCTION sgtca.consultar_vagas_campanha(uuid) IS 'F1-C: vagas da campanha para a atualização periódica do aluno; mesma guarda de consultar_campanha, sem lock.';

-- Conferência: só a API executa as duas funções; papéis do navegador e do worker, não.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_function_privilege(r,'sgtca.consultar_campanha(uuid)','EXECUTE')
  OR has_function_privilege(r,'sgtca.consultar_vagas_campanha(uuid)','EXECUTE') THEN
   RAISE EXCEPTION 'INSCRICAO_077_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF NOT has_function_privilege('sgtca_api','sgtca.consultar_vagas_campanha(uuid)','EXECUTE')
 OR NOT has_function_privilege('sgtca_api','sgtca.consultar_campanha(uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'INSCRICAO_077_PRIVILEGIO_AUSENTE';
 END IF;
END $$;
COMMIT;
