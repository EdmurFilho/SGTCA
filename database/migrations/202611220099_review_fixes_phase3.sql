-- F3-R2: correções da revisão da fase 3 (F3-R). Nenhuma migração anterior é editada; 091 a 098 continuam como estão.
--
-- I-2) A coordenação de ciclo ou de campanha (098) compõe a banca e já consegue APLICAR um modelo de avaliação
--      (aplicar_modelo_avaliacao_banca passa por configurar_rubrica_banca, 029, que confere banca.gerenciar com
--      ['projeto','banca'] e, desde a 098, com o alcance da campanha). Faltava LISTAR os modelos: listar_modelos_avaliacao
--      (053) confere a permissão sem escopo e só a coordenação global passa. Sem modelo, os membros recebem
--      BANCA_MODELO_NAO_DEFINIDO ao avaliar.
--      listar_modelos_avaliacao_banca(banca): os modelos VIGENTES, para quem tem banca.gerenciar no escopo daquela banca
--      (projeto + banca, com a derivação da 098). Só leitura, sem dado pessoal, sem auditoria (como a 053).
--      O catálogo (criar, testar, salvar e ver o histórico de modelos) continua só com a coordenação global: 053 intacta.
--
-- M-1) _possui_permissao (098): a 098 derivava a campanha e o ciclo do projeto em TODA conferência de banca.gerenciar
--      com projeto ou banca, antes de saber se a conta tinha algo com esse escopo; aluno e professor pagavam a junção.
--      Agora a derivação é feita dentro das consultas de bloqueio e de atribuição, só para as linhas da própria conta
--      com escopo ciclo ou campanha (_escopo_banca_derivado_099). Mesmo resultado da 098 (o ensaio da 099 compara as
--      duas em 40 mil casos), inclusive o bloqueio por campanha sobre coordenação global; as demais permissões, como na
--      008. Sem nenhuma dessas linhas, o custo volta ao da 008.
BEGIN;

DO $$
BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca.aplicar_modelo_avaliacao_banca(uuid,uuid,integer,text)') IS NULL
  OR to_regprocedure('sgtca._dto_modelo_avaliacao(sgtca.modelos_avaliacao)') IS NULL
  OR NOT EXISTS(SELECT 1 FROM sgtca.funcoes_permissoes WHERE funcao_codigo='coordenacao' AND permissao_codigo='banca.gerenciar') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- I-2
CREATE OR REPLACE FUNCTION sgtca.listar_modelos_avaliacao_banca(p_id_banca uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto uuid;
BEGIN
 PERFORM sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 RETURN (SELECT COALESCE(jsonb_agg(sgtca._dto_modelo_avaliacao(m) ORDER BY m.nome,m.id_familia),'[]'::jsonb)
  FROM (SELECT * FROM sgtca.modelos_avaliacao x WHERE NOT x.substituido ORDER BY x.criado_em DESC LIMIT 200) m);
END $$;
ALTER FUNCTION sgtca.listar_modelos_avaliacao_banca(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_modelos_avaliacao_banca(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.listar_modelos_avaliacao_banca(uuid) TO sgtca_api;

-- M-1
-- Par (ciclo, campanha) derivado do projeto ou do projeto da banca recebidos (mesmo caminho da 098). Chamada só de
-- dentro de _possui_permissao (que roda como sgtca_owner); não é SECURITY DEFINER e ninguém mais a executa.
CREATE OR REPLACE FUNCTION sgtca._escopo_banca_derivado_099(p_tipos TEXT[], p_ids UUID[], p_escopo_tipo TEXT, p_escopo_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1
        FROM (
            SELECT d.id AS id_projeto FROM unnest(p_tipos, p_ids) AS d(tipo, id) WHERE d.tipo = 'projeto'
            UNION
            SELECT b.id_projeto FROM unnest(p_tipos, p_ids) AS d(tipo, id)
            JOIN sgtca.bancas_projeto b ON b.id = d.id WHERE d.tipo = 'banca'
        ) alvo
        JOIN public.projetos_tca pr ON pr.id = alvo.id_projeto
        JOIN sgtca.inscricoes_campanhas i ON i.id = pr.id_inscricao_campanha
        JOIN sgtca.campanhas_academicas c ON c.id = i.id_campanha
        WHERE (p_escopo_tipo = 'campanha' AND c.id = p_escopo_id)
           OR (p_escopo_tipo = 'ciclo' AND c.id_ciclo = p_escopo_id));
END $$;
ALTER FUNCTION sgtca._escopo_banca_derivado_099(TEXT[], UUID[], TEXT, UUID) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._escopo_banca_derivado_099(TEXT[], UUID[], TEXT, UUID)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE OR REPLACE FUNCTION sgtca._possui_permissao(
    p_ator UUID,
    p_permissao TEXT,
    p_escopos_tipo TEXT[] DEFAULT ARRAY[]::TEXT[],
    p_escopos_id UUID[] DEFAULT ARRAY[]::UUID[]
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_agora TIMESTAMPTZ := clock_timestamp();
    v_derivar BOOLEAN;
BEGIN
    PERFORM sgtca._validar_escopos(p_escopos_tipo, p_escopos_id);

    IF p_permissao IS NULL OR NOT EXISTS (
        SELECT 1 FROM sgtca.permissoes p
        WHERE p.codigo = p_permissao AND p.ativa IS TRUE
    ) THEN
        RETURN FALSE;
    END IF;

    -- 098: banca.gerenciar segue o alcance da campanha (projeto -> inscrição -> campanha -> ciclo, lido do banco).
    -- 099 (M-1): a derivação não roda mais em toda conferência. Ela só é feita DENTRO das duas consultas, para cada
    -- bloqueio ou atribuição da própria conta com escopo ciclo ou campanha. Quem não tem nenhum (aluno, professor,
    -- coordenação global sem bloqueio por campanha) volta ao custo da 008.
    v_derivar := p_permissao = 'banca.gerenciar'
        AND ('projeto' = ANY(COALESCE(p_escopos_tipo, ARRAY[]::TEXT[])) OR 'banca' = ANY(COALESCE(p_escopos_tipo, ARRAY[]::TEXT[])));

    IF EXISTS (
        SELECT 1
        FROM sgtca.bloqueios_permissoes b
        WHERE b.id_usuario = p_ator
          AND b.permissao_codigo = p_permissao
          AND b.revogada_em IS NULL
          AND b.inicio_em <= v_agora
          AND (b.fim_em IS NULL OR b.fim_em > v_agora)
          AND (
              b.escopo_tipo = 'global'
              OR EXISTS (
                  SELECT 1
                  FROM unnest(COALESCE(p_escopos_tipo, ARRAY[]::TEXT[]), COALESCE(p_escopos_id, ARRAY[]::UUID[])) AS d(tipo, id)
                  WHERE d.tipo = b.escopo_tipo AND d.id = b.escopo_id
              )
              OR (v_derivar AND b.escopo_tipo IN ('ciclo', 'campanha') AND sgtca._escopo_banca_derivado_099(
                  p_escopos_tipo, p_escopos_id, b.escopo_tipo, b.escopo_id))
          )
    ) THEN
        RETURN FALSE;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM sgtca.atribuicoes_funcoes a
        JOIN sgtca.funcoes_institucionais f
          ON f.codigo = a.funcao_codigo AND f.ativa IS TRUE
        JOIN sgtca.funcoes_permissoes fp
          ON fp.funcao_codigo = f.codigo
        WHERE a.id_usuario = p_ator
          AND fp.permissao_codigo = p_permissao
          AND a.revogada_em IS NULL
          AND a.inicio_em <= v_agora
          AND (a.fim_em IS NULL OR a.fim_em > v_agora)
          AND (
              a.escopo_tipo = 'global'
              OR EXISTS (
                  SELECT 1
                  FROM unnest(COALESCE(p_escopos_tipo, ARRAY[]::TEXT[]), COALESCE(p_escopos_id, ARRAY[]::UUID[])) AS d(tipo, id)
                  WHERE d.tipo = a.escopo_tipo AND d.id = a.escopo_id
              )
              OR (v_derivar AND a.escopo_tipo IN ('ciclo', 'campanha') AND sgtca._escopo_banca_derivado_099(
                  p_escopos_tipo, p_escopos_id, a.escopo_tipo, a.escopo_id))
          )
    );
END;
$$;

ALTER FUNCTION sgtca._possui_permissao(UUID, TEXT, TEXT[], UUID[]) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._possui_permissao(UUID, TEXT, TEXT[], UUID[])
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
COMMIT;
