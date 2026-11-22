-- F3-P: a coordenação recebe "banca.gerenciar" por padrão (decisão do dono em 21/11: "Sim e deve").
-- Regra da plataforma, não ajuste do servidor de teste. Nenhuma migração anterior é editada.
--
-- Como a autorização funciona (008) e o que esta migração muda:
--  * Função -> permissão (sgtca.funcoes_permissoes) não tem alcance. O alcance fica na ATRIBUIÇÃO da função à pessoa
--    (sgtca.atribuicoes_funcoes.escopo_tipo/escopo_id: global, ciclo, turma, campanha, projeto ou banca).
--  * _possui_permissao(ator, permissão, tipos[], ids[]) aceita a atribuição global ou a atribuição cujo (tipo, id) seja
--    EXATAMENTE um dos pares recebidos. Não existe herança automática (ciclo -> campanha -> projeto -> banca): quem chama
--    é que passa os ancestrais. Por isso campanhas.gerenciar é sempre conferida com ['ciclo','campanha'].
--  * Bloqueios (sgtca.bloqueios_permissoes) seguem a mesma regra e sempre prevalecem.
--
-- 1) ('coordenacao','banca.gerenciar') em funcoes_permissoes, como a 008 fez com campanhas.gerenciar e a 067 com
--    prazos.gerenciar. Como a permissão é resolvida na hora da conferência, vale para todas as atribuições de
--    coordenação, as que já existem e as futuras, com o alcance de cada uma. Nenhuma outra função recebe a permissão.
--
-- 2) Alcance da banca = alcance da campanha. A coordenação pode ser atribuída por ciclo ou por campanha (painel de
--    contas, 071). A 065 e a 083 já conferem banca.gerenciar com ['ciclo','campanha','projeto','banca'], mas as RPCs
--    de banca (024, 026, 028, 029, 031, 053, 058, 061, 087) passam só ['projeto'] ou ['projeto','banca']. Sem mudança,
--    uma coordenação de campanha veria os blocos de bancas da visão geral e não conseguiria compor a banca.
--    Em vez de reescrever essas RPCs, _possui_permissao passa a acrescentar, SÓ para banca.gerenciar, o ciclo e a
--    campanha do projeto (ou do projeto da banca) recebido, derivados do banco pelo mesmo caminho da 065/083
--    (projetos_tca.id_inscricao_campanha -> inscricoes_campanhas.id_campanha -> campanhas_academicas.id_ciclo).
--    O escopo vindo do recurso nunca é ampliado pelo navegador: os pares acrescentados saem das tabelas.
--    Efeitos:
--     - coordenação global: todas as bancas (inclusive de projetos legados sem campanha);
--     - coordenação de um ciclo ou de uma campanha: só as bancas dos projetos inscritos naquela campanha/ciclo;
--     - coordenação de turma: não alcança bancas (a turma atual não é contexto histórico do projeto, como na 039);
--     - catálogo de modelos de avaliação (053), conferido sem escopo: só coordenação global, como a criação de ciclos;
--     - bloqueio de banca.gerenciar por ciclo ou campanha passa a valer também nas RPCs que passam só projeto/banca.
--    As demais permissões continuam exatamente como antes.
BEGIN;

DO $$
BEGIN
 IF to_regclass('sgtca.funcoes_permissoes') IS NULL OR to_regclass('sgtca.bancas_projeto') IS NULL
  OR to_regclass('sgtca.inscricoes_campanhas') IS NULL OR to_regclass('sgtca.campanhas_academicas') IS NULL
  OR NOT EXISTS(SELECT 1 FROM sgtca.permissoes WHERE codigo='banca.gerenciar')
  OR NOT EXISTS(SELECT 1 FROM sgtca.funcoes_institucionais WHERE codigo='coordenacao') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

UPDATE sgtca.permissoes
 SET descricao='Preparar e acompanhar bancas nos projetos do escopo concedido; padrão da coordenação desde a 098.'
 WHERE codigo='banca.gerenciar';

WITH nova AS (
 INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
 VALUES('coordenacao','banca.gerenciar')
 ON CONFLICT (funcao_codigo,permissao_codigo) DO NOTHING
 RETURNING funcao_codigo,permissao_codigo
)
INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,metadados)
SELECT 'migracao',current_user,'permissao.funcao_padrao','funcao_permissao',
 jsonb_build_object('funcao',n.funcao_codigo,'permissao',n.permissao_codigo,'migracao','202611210098')
FROM nova n;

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
    v_tipos TEXT[] := COALESCE(p_escopos_tipo, ARRAY[]::TEXT[]);
    v_ids UUID[] := COALESCE(p_escopos_id, ARRAY[]::UUID[]);
    v_extra RECORD;
BEGIN
    PERFORM sgtca._validar_escopos(p_escopos_tipo, p_escopos_id);

    IF p_permissao IS NULL OR NOT EXISTS (
        SELECT 1 FROM sgtca.permissoes p
        WHERE p.codigo = p_permissao AND p.ativa IS TRUE
    ) THEN
        RETURN FALSE;
    END IF;

    -- 098: banca.gerenciar segue o alcance da campanha. Para cada projeto (ou projeto da banca) recebido, acrescenta a
    -- campanha e o ciclo da inscrição do projeto, lidos do banco. Projeto sem inscrição de campanha não ganha nada.
    IF p_permissao = 'banca.gerenciar' AND ('projeto' = ANY(v_tipos) OR 'banca' = ANY(v_tipos)) THEN
        FOR v_extra IN
            SELECT DISTINCT c.id AS id_campanha, c.id_ciclo
            FROM (
                SELECT d.id AS id_projeto FROM unnest(v_tipos, v_ids) AS d(tipo, id) WHERE d.tipo = 'projeto'
                UNION
                SELECT b.id_projeto FROM unnest(v_tipos, v_ids) AS d(tipo, id)
                JOIN sgtca.bancas_projeto b ON b.id = d.id WHERE d.tipo = 'banca'
            ) alvo
            JOIN public.projetos_tca pr ON pr.id = alvo.id_projeto
            JOIN sgtca.inscricoes_campanhas i ON i.id = pr.id_inscricao_campanha
            JOIN sgtca.campanhas_academicas c ON c.id = i.id_campanha
        LOOP
            v_tipos := v_tipos || ARRAY['campanha', 'ciclo'];
            v_ids := v_ids || ARRAY[v_extra.id_campanha, v_extra.id_ciclo];
        END LOOP;
    END IF;

    -- Bloqueio vigente e aplicável sempre prevalece, inclusive sobre função global.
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
                  FROM unnest(v_tipos, v_ids) AS d(tipo, id)
                  WHERE d.tipo = b.escopo_tipo AND d.id = b.escopo_id
              )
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
                  FROM unnest(v_tipos, v_ids) AS d(tipo, id)
                  WHERE d.tipo = a.escopo_tipo AND d.id = a.escopo_id
              )
          )
    );
END;
$$;

ALTER FUNCTION sgtca._possui_permissao(UUID, TEXT, TEXT[], UUID[]) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._possui_permissao(UUID, TEXT, TEXT[], UUID[])
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
COMMIT;
