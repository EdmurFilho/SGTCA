-- 113: capacidade de iniciar campanha independente de campanhas existentes.
-- Mesma resolução de ano da criação085: CICLO-ano, ou o único ciclo não legado do ano.
-- Permissão na origem não concede criação no destino. Ambas as RPCs exigem ator válido.
BEGIN;
CREATE FUNCTION sgtca._capacidade_criar_campanha_113(p_ator uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_global boolean; v_anos jsonb;
BEGIN
 v_global := sgtca._possui_permissao(p_ator,'campanhas.gerenciar') IS TRUE;
 WITH anos AS (
  SELECT DISTINCT extract(year FROM inicia_em)::integer AS ano FROM sgtca.ciclos_academicos WHERE legado IS FALSE
  UNION
  SELECT substring(codigo FROM 7)::integer FROM sgtca.ciclos_academicos
   WHERE legado IS FALSE AND codigo ~ '^CICLO-[0-9]{4}$'
 ), destinos AS (
  SELECT ano, COALESCE(
   (SELECT id FROM sgtca.ciclos_academicos WHERE legado IS FALSE AND codigo='CICLO-'||ano),
   (SELECT min(id::text)::uuid FROM sgtca.ciclos_academicos WHERE legado IS FALSE
      AND extract(year FROM inicia_em)=ano HAVING count(*)=1)) AS id
  FROM anos WHERE ano BETWEEN 2000 AND 2100
 )
 SELECT COALESCE(jsonb_agg(ano ORDER BY ano),'[]'::jsonb) INTO v_anos FROM destinos
 WHERE id IS NOT NULL AND sgtca._possui_permissao(p_ator,'campanhas.gerenciar',ARRAY['ciclo'],ARRAY[id]) IS TRUE;
 RETURN jsonb_build_object('pode_criar',v_global OR jsonb_array_length(v_anos)>0,
  'global',v_global,'anos',v_anos);
END $$;

CREATE OR REPLACE FUNCTION sgtca.listar_campanhas()
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_agora TIMESTAMPTZ; v_resultado JSONB;
BEGIN
    v_ator:=sgtca.exigir_ator();
    v_agora:=clock_timestamp();
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',c.id,'id_ciclo',c.id_ciclo,'codigo',c.codigo,'nome',c.nome,
        'estado',sgtca._campanha_estado_efetivo(c.estado,sgtca._abre_em_aluno_111(v_ator,c.id,c.abre_em,c.inscricao_antecipada_em),c.encerra_em,v_agora),
        'abre_em',sgtca._abre_em_aluno_111(v_ator,c.id,c.abre_em,c.inscricao_antecipada_em),'encerra_em',c.encerra_em,'agora_servidor',v_agora,
        'acoes',jsonb_build_object('consultar',true,
            'gerenciar',sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]),
            'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]))
        ) ORDER BY c.abre_em DESC NULLS LAST,c.codigo),'[]'::jsonb) INTO v_resultado
    FROM sgtca.campanhas_academicas c WHERE c.legado IS FALSE AND (
        sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
        OR (sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
            AND sgtca._campanha_aluno_elegivel(v_ator,c.id,NULL,v_agora) IS TRUE)
    );
    RETURN jsonb_build_object('agora_servidor',v_agora,'campanhas',v_resultado,'pode_criar',(sgtca._capacidade_criar_campanha_113(v_ator)->>'pode_criar')::boolean);
END $$;

CREATE OR REPLACE FUNCTION sgtca.assistente_campanha_inicio() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_rascunhos jsonb; v_origens jsonb; v_capacidade jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 v_capacidade := sgtca._capacidade_criar_campanha_113(v_ator);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,'ano_letivo',r.ano_letivo,'passo',r.passo,'atualizado_em',r.atualizado_em)
   ORDER BY r.atualizado_em DESC,c.id),'[]'::jsonb) INTO v_rascunhos
  FROM sgtca.rascunhos_campanha r JOIN sgtca.campanhas_academicas c ON c.id=r.id_campanha
  WHERE r.concluido_em IS NULL AND c.estado='rascunho' AND c.legado IS FALSE
    AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE;
 SELECT COALESCE(jsonb_agg(x.j ORDER BY x.ano DESC,x.nome),'[]'::jsonb) INTO v_origens FROM (
  SELECT sgtca._ano_campanha_085(c.id) AS ano, c.nome, jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,
    'ano_letivo',sgtca._ano_campanha_085(c.id),'estado',sgtca._campanha_estado_efetivo(c.estado,c.abre_em,c.encerra_em,clock_timestamp()),
    'turmas',(SELECT count(*) FROM sgtca.elegibilidades_campanhas ec WHERE ec.id_campanha=c.id),
    'orientadores',(SELECT count(DISTINCT o.id_professor) FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=c.id AND o.ativa IS TRUE),
    'prazos',(SELECT count(*) FROM sgtca.prazos_campanha p WHERE p.id_campanha=c.id AND p.cancelado_em IS NULL)) AS j
   FROM sgtca.campanhas_academicas c
   WHERE c.legado IS FALSE AND c.estado <> 'rascunho'
     AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE) x;
 IF (v_capacidade->>'pode_criar')::boolean IS NOT TRUE AND jsonb_array_length(v_rascunhos)=0 AND jsonb_array_length(v_origens)=0 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 RETURN jsonb_build_object('rascunhos',v_rascunhos,'origens',v_origens,'pode_criar',(v_capacidade->>'pode_criar')::boolean,'criacao',v_capacidade,'agora_servidor',clock_timestamp());
END $$;


ALTER FUNCTION sgtca._capacidade_criar_campanha_113(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._capacidade_criar_campanha_113(uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
-- CREATE OR REPLACE preserva donos/grants das RPCs; nenhum acesso a tabelas é concedido.
COMMIT;
