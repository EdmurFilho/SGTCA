-- F4-R2: correções da revisão da fase 4 (relatorios/F4-R.md) que precisam do banco. Migração nova; 100 a 108 ficam
-- como estão (ainda não aplicadas no servidor, mas tratadas como fechadas).
--
-- I-1  Lista de Projetos (086/090) com filtro pelo id do projeto: listar_projetos_coordenacao ganha a versão de 8
--      parâmetros (o último, p_projeto). Ao abrir um trabalho pela paleta, a tela filtra por ele SEM pôr o nome do
--      aluno no endereço (q=<nome> ia para o registro de acesso do nginx). Mesmo corpo da 090; só o filtro novo entra
--      em "f" (então contagem, total e página seguem o filtro, como os outros). A permissão não muda: a campanha é
--      conferida antes, e um id de outra campanha ou sem acesso dá a lista vazia, nunca um erro que diga se existe.
--      A versão de 7 parâmetros continua (mesmo dono, SECURITY DEFINER e grant) e passa a chamar a de 8 com NULL.
-- M-1  Fila de texto das versões (102): reivindicar_extracao_texto_versao deixa de varrer versoes_projeto inteira a
--      cada ciclo ocioso. (a) índice parcial só das versões aptas (pronto + aprovado + PDF original sem PDF derivado);
--      (b) primeiro as versões dos últimos 2 dias (um trecho curto do índice: o envio novo é extraído logo);
--      (c) depois as antigas, do cursor para trás (keyset no índice, da mais recente para a mais antiga), uma por vez;
--      (d) quando o cursor chega ao fim, a varredura fica "completa" e só recomeça do topo depois de 1 hora (pega uma
--      versão antiga que só foi aprovada depois). Estado da varredura em sgtca.textos_versao_varredura (uma linha,
--      mesmo isolamento de textos_versao: nenhum papel de execução lê). Fila, posse, tentativas e conclusão: iguais.
--      O ritmo (pausa depois de cada extração) é do worker: DOCUMENT_WORKER_TEXT_PAUSE_SECONDS.
-- M-3  Ata da banca (103) com tema vazio: o "detalhe" de buscar_atas_banca ficava NULL (left(NULL)||…) e a frase do
--      estado sumia. Agora sem tema o detalhe é só o estado. (gerar_ata_banca não muda: o serviço aceita tema null.)
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer)') IS NULL
  OR to_regprocedure('sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid)') IS NOT NULL
  OR to_regprocedure('sgtca._projetos_coordenacao_090(uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca._campanhas_projetos_090(uuid)') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regprocedure('sgtca.reivindicar_extracao_texto_versao()') IS NULL
  OR to_regprocedure('sgtca._versao_apta_texto_102(public.versoes_projeto)') IS NULL
  OR to_regclass('sgtca.textos_versao') IS NULL
  OR to_regclass('sgtca.textos_versao_varredura') IS NOT NULL
  OR to_regprocedure('sgtca.buscar_atas_banca(uuid,text)') IS NULL
  OR to_regprocedure('sgtca._ata_banca_falta_103(uuid,text,jsonb)') IS NULL
  OR to_regrole('sgtca_owner') IS NULL OR to_regrole('sgtca_api') IS NULL OR to_regrole('sgtca_document_worker') IS NULL
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- ───────────── I-1: lista de Projetos filtrada pelo id ─────────────
CREATE FUNCTION sgtca.listar_projetos_coordenacao(p_campanha uuid,p_busca text,p_etapa text,p_turma uuid,p_orientador uuid,
 p_pagina integer,p_limite integer,p_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid; v_q text; v_etapa text := NULLIF(btrim(COALESCE(p_etapa,'')),''); v_camp sgtca.campanhas_academicas%ROWTYPE;
 v_campanhas jsonb; v_padrao uuid; v_res jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 100000 THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 IF v_etapa IS NOT NULL AND v_etapa NOT IN ('inscricao','tema','producao','banca','resultado','acervo','concluido') THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 IF p_busca IS NOT NULL AND (char_length(p_busca)>200 OR p_busca ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 v_q := sgtca._texto_busca_082(p_busca);
 IF char_length(v_q)>80 THEN RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;

 v_campanhas := sgtca._campanhas_projetos_090(v_ator);
 IF jsonb_array_length(v_campanhas)=0 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 IF p_campanha IS NULL THEN
  -- I-3 (090): a primeira que não é rascunho nem cancelada; só se todas forem, a primeira da lista.
  SELECT (x.e->>'id')::uuid INTO v_padrao FROM jsonb_array_elements(v_campanhas) WITH ORDINALITY x(e,n)
   ORDER BY (x.e->>'estado' IN ('rascunho','cancelada')),x.n LIMIT 1;
  SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=v_padrao;
 ELSE
  SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_camp.id_ciclo,v_camp.id]);
 END IF;

 WITH base AS (SELECT * FROM sgtca._projetos_coordenacao_090(v_camp.id,v_camp.id_ciclo)),
 f AS (SELECT * FROM base b WHERE (v_q='' OR strpos(b.chave,v_q)>0)
   AND (p_turma IS NULL OR p_turma=ANY(COALESCE(b.turma_ids,ARRAY[]::uuid[])))
   AND (p_orientador IS NULL OR b.id_professor=p_orientador)
   AND (p_projeto IS NULL OR b.id=p_projeto)),
 cont AS (SELECT f.etapa,count(*) AS n FROM f GROUP BY f.etapa),
 pag AS (SELECT * FROM f WHERE v_etapa IS NULL OR f.etapa=v_etapa
   ORDER BY sgtca._texto_busca_082(f.aluno),f.id OFFSET (p_pagina-1)*p_limite LIMIT p_limite)
 SELECT jsonb_build_object(
   'campanhas',v_campanhas,
   'campanha',jsonb_build_object('id',v_camp.id,'codigo',v_camp.codigo,'nome',v_camp.nome,'estado',v_camp.estado,'id_ciclo',v_camp.id_ciclo),
   'pagina',p_pagina,'limite',p_limite,'agora',clock_timestamp(),
   'total',(SELECT count(*) FROM f WHERE v_etapa IS NULL OR f.etapa=v_etapa),
   'contagens',jsonb_build_object('todas',(SELECT COALESCE(sum(n),0) FROM cont),
     'inscricao',COALESCE((SELECT n FROM cont WHERE etapa='inscricao'),0),'tema',COALESCE((SELECT n FROM cont WHERE etapa='tema'),0),
     'producao',COALESCE((SELECT n FROM cont WHERE etapa='producao'),0),'banca',COALESCE((SELECT n FROM cont WHERE etapa='banca'),0),
     'resultado',COALESCE((SELECT n FROM cont WHERE etapa='resultado'),0),'acervo',COALESCE((SELECT n FROM cont WHERE etapa='acervo'),0),
     'concluido',COALESCE((SELECT n FROM cont WHERE etapa='concluido'),0)),
   'itens',COALESCE((SELECT jsonb_agg(jsonb_build_object('id_projeto',p.id,'aluno',p.aluno,'orientador',p.orientador,'turma',p.turmas,
      'tema',p.tema,'estado_projeto',p.status,'etapa',p.etapa,'versoes',p.versoes,'ultimo_envio',p.ultimo)
      ORDER BY sgtca._texto_busca_082(p.aluno),p.id) FROM pag p),'[]'::jsonb))
 INTO v_res;
 RETURN v_res;
END $$;

-- A de 7 parâmetros (a tela sem filtro de projeto, e quem já chama assim) passa a ser a de 8 com projeto NULL.
CREATE OR REPLACE FUNCTION sgtca.listar_projetos_coordenacao(p_campanha uuid,p_busca text,p_etapa text,p_turma uuid,p_orientador uuid,
 p_pagina integer,p_limite integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN sgtca.listar_projetos_coordenacao(p_campanha,p_busca,p_etapa,p_turma,p_orientador,p_pagina,p_limite,NULL::uuid);
END $$;

ALTER FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF to_regrole(r) IS NOT NULL THEN
   EXECUTE format('REVOKE ALL ON FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid) FROM %I', r);
  END IF;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid) TO sgtca_api;

-- ───────────── M-1: fila de texto sem varrer versoes_projeto inteira ─────────────
-- Índice parcial com o MESMO predicado literal usado na consulta (o planejador só usa índice parcial assim).
CREATE INDEX IF NOT EXISTS versoes_projeto_texto_apta_109 ON public.versoes_projeto (criado_em, id)
 WHERE estado = 'pronto' AND inspecao_estado = 'aprovado' AND tipo_original = 'application/pdf' AND chave_pdf IS NULL;

CREATE TABLE sgtca.textos_versao_varredura (
    id smallint PRIMARY KEY CHECK (id = 1),
    cursor_criado_em timestamptz,
    cursor_id uuid,
    completa_em timestamptz,
    CHECK ((cursor_criado_em IS NULL) = (cursor_id IS NULL))
);
INSERT INTO sgtca.textos_versao_varredura(id) VALUES (1);
REVOKE ALL ON sgtca.textos_versao_varredura FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF to_regrole(r) IS NOT NULL THEN EXECUTE format('REVOKE ALL ON sgtca.textos_versao_varredura FROM %I', r); END IF;
 END LOOP;
END $$;
ALTER TABLE sgtca.textos_versao_varredura OWNER TO sgtca_owner;
ALTER TABLE sgtca.textos_versao_varredura ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.textos_versao_varredura FORCE ROW LEVEL SECURITY;
CREATE POLICY textos_versao_varredura_dono ON sgtca.textos_versao_varredura TO sgtca_owner USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION sgtca.reivindicar_extracao_texto_versao()
RETURNS TABLE(id_versao uuid, id_projeto uuid, chave_original text, sha256_original text, tamanho_original bigint,
 posse uuid, posse_ate timestamptz, tentativa integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; t sgtca.textos_versao; v public.versoes_projeto; v_agora timestamptz; w sgtca.textos_versao_varredura;
BEGIN
 PERFORM pg_advisory_xact_lock(746239010275::bigint);
 -- Posses vencidas: voltam para a fila ou, depois de 3 tentativas, terminam em 'falhou'. (Igual à 102.)
 FOR r IN SELECT x.id_versao FROM sgtca.textos_versao x
   WHERE x.situacao = 'pendente' AND x.posse IS NOT NULL AND x.posse_ate <= clock_timestamp() ORDER BY x.id_versao LOOP
  SELECT * INTO t FROM sgtca.textos_versao x WHERE x.id_versao = r.id_versao FOR UPDATE;
  IF t.situacao <> 'pendente' OR t.posse IS NULL OR t.posse_ate > clock_timestamp() THEN CONTINUE; END IF;
  IF t.tentativas >= 3 THEN
   UPDATE sgtca.textos_versao x SET situacao = 'falhou', posse = NULL, posse_ate = NULL, motivo = 'tentativas_esgotadas',
     concluida_em = clock_timestamp() WHERE x.id_versao = t.id_versao;
  ELSE
   UPDATE sgtca.textos_versao x SET posse = NULL, posse_ate = NULL,
     proxima_tentativa_em = clock_timestamp() + make_interval(mins => t.tentativas) WHERE x.id_versao = t.id_versao;
  END IF;
 END LOOP;
 -- Uma extração por vez.
 IF EXISTS (SELECT 1 FROM sgtca.textos_versao x WHERE x.situacao = 'pendente' AND x.posse IS NOT NULL) THEN RETURN; END IF;
 -- Primeiro as que já estão na fila (nova tentativa). (Igual à 102.)
 SELECT x.* INTO t FROM sgtca.textos_versao x JOIN public.versoes_projeto p ON p.id = x.id_versao
  WHERE x.situacao = 'pendente' AND x.posse IS NULL AND x.tentativas < 3 AND x.proxima_tentativa_em <= clock_timestamp()
    AND sgtca._versao_apta_texto_102(p) AND p.sha256_original = x.sha256_origem
  ORDER BY x.proxima_tentativa_em, x.id_versao LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN
  -- Depois, versão apta ainda sem linha. (b) As dos últimos 2 dias, pelo trecho final do índice parcial.
  SELECT p.* INTO v FROM public.versoes_projeto p
   WHERE p.estado = 'pronto' AND p.inspecao_estado = 'aprovado' AND p.tipo_original = 'application/pdf' AND p.chave_pdf IS NULL
     AND p.criado_em >= clock_timestamp() - interval '2 days'
     AND sgtca._versao_apta_texto_102(p) AND NOT EXISTS (SELECT 1 FROM sgtca.textos_versao x WHERE x.id_versao = p.id)
   ORDER BY p.criado_em DESC, p.id DESC LIMIT 1;
  IF NOT FOUND THEN
   -- (c) As antigas, do cursor para trás; (d) varredura completa há menos de 1 hora: nada a fazer.
   SELECT * INTO w FROM sgtca.textos_versao_varredura x WHERE x.id = 1 FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'TEXTOS_VERSAO_VARREDURA_AUSENTE'; END IF;
   IF w.cursor_criado_em IS NULL AND w.completa_em IS NOT NULL AND w.completa_em > clock_timestamp() - interval '1 hour' THEN RETURN; END IF;
   SELECT p.* INTO v FROM public.versoes_projeto p
    WHERE p.estado = 'pronto' AND p.inspecao_estado = 'aprovado' AND p.tipo_original = 'application/pdf' AND p.chave_pdf IS NULL
      AND (w.cursor_criado_em IS NULL OR (p.criado_em, p.id) < (w.cursor_criado_em, w.cursor_id))
      AND sgtca._versao_apta_texto_102(p) AND NOT EXISTS (SELECT 1 FROM sgtca.textos_versao x WHERE x.id_versao = p.id)
    ORDER BY p.criado_em DESC, p.id DESC LIMIT 1;
   IF NOT FOUND THEN
    UPDATE sgtca.textos_versao_varredura x SET cursor_criado_em = NULL, cursor_id = NULL, completa_em = clock_timestamp() WHERE x.id = 1;
    RETURN;
   END IF;
   UPDATE sgtca.textos_versao_varredura x SET cursor_criado_em = v.criado_em, cursor_id = v.id WHERE x.id = 1;
  END IF;
  INSERT INTO sgtca.textos_versao(id_versao, sha256_origem) VALUES (v.id, v.sha256_original)
   ON CONFLICT ON CONSTRAINT textos_versao_pkey DO NOTHING;
  SELECT x.* INTO t FROM sgtca.textos_versao x WHERE x.id_versao = v.id AND x.situacao = 'pendente' AND x.posse IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
 END IF;
 SELECT p.* INTO v FROM public.versoes_projeto p WHERE p.id = t.id_versao;
 v_agora := clock_timestamp();
 UPDATE sgtca.textos_versao x SET tentativas = x.tentativas + 1, posse = pg_catalog.gen_random_uuid(),
   posse_ate = v_agora + interval '3 minutes' WHERE x.id_versao = t.id_versao RETURNING * INTO t;
 RETURN QUERY SELECT v.id, v.id_projeto, v.chave_original, v.sha256_original, v.tamanho_original, t.posse, t.posse_ate, t.tentativas;
END $$;
-- CREATE OR REPLACE mantém dono e grants da 102; reafirmados aqui.
ALTER FUNCTION sgtca.reivindicar_extracao_texto_versao() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.reivindicar_extracao_texto_versao() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_extracao_texto_versao() TO sgtca_document_worker;

-- ───────────── M-3: busca de atas com tema vazio ─────────────
CREATE OR REPLACE FUNCTION sgtca.buscar_atas_banca(p_id_campanha uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_ator uuid; v_c sgtca.campanhas_academicas; v_itens jsonb:='[]'::jsonb; v_n integer:=0; v_mais boolean:=false; r record;
 v_falta text; v_tema text;
BEGIN
 v_q:=sgtca._exigir_texto_busca_082(p_texto,2);
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,true);
 v_ator:=sgtca.exigir_ator();
 FOR r IN SELECT p.id,a.nome AS aluno,p.tema_proposto AS tema,b.id AS id_banca,b.estado AS estado_banca
   FROM sgtca.inscricoes_campanhas i
   JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id AND p.arquivado_em IS NULL
   JOIN public.usuarios a ON a.id=p.id_aluno
   LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=p.id
   WHERE i.id_campanha=v_c.id AND i.estado='confirmada'
    AND (strpos(sgtca._texto_busca_082(a.nome),v_q)>0 OR strpos(sgtca._texto_busca_082(p.tema_proposto),v_q)>0)
   ORDER BY starts_with(sgtca._texto_busca_082(a.nome),v_q) DESC,sgtca._texto_busca_082(a.nome),p.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],
   ARRAY[v_c.id_ciclo,v_c.id,r.id,COALESCE(r.id_banca,r.id)]) IS NOT TRUE;
  IF v_n>=c_teto THEN v_mais:=true; EXIT; END IF;
  v_falta:=sgtca._ata_banca_falta_103(r.id_banca,r.estado_banca,
   CASE WHEN r.id_banca IS NOT NULL AND r.estado_banca='enviada' THEN sgtca._resultado_banca(r.id_banca,false) END);
  v_tema:=NULLIF(btrim(COALESCE(r.tema,'')),'');
  v_itens:=v_itens||jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.aluno,
   'detalhe',CASE WHEN v_tema IS NULL THEN '' ELSE left(v_tema,80)||CASE WHEN char_length(v_tema)>80 THEN '…' ELSE '' END||' · ' END||
    CASE WHEN v_falta IS NULL THEN 'ata disponível' WHEN v_falta='sem_banca' THEN 'sem banca'
     WHEN v_falta='banca_nao_enviada' THEN 'banca ainda não enviada' ELSE 'resultado pendente' END));
  v_n:=v_n+1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;
ALTER FUNCTION sgtca.buscar_atas_banca(uuid,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.buscar_atas_banca(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sgtca.buscar_atas_banca(uuid,text) TO sgtca_api;

-- Asserção final: nenhuma das tabelas de texto é legível pelos papéis de execução; grants mínimos.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF to_regrole(r) IS NOT NULL AND (has_table_privilege(r, 'sgtca.textos_versao_varredura', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege(r, 'sgtca.textos_versao', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) THEN
   RAISE EXCEPTION 'TEXTOS_VERSAO_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF has_function_privilege('public', 'sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid)', 'EXECUTE')
  OR NOT has_function_privilege('sgtca_api', 'sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer,uuid)', 'EXECUTE')
  OR has_function_privilege('sgtca_api', 'sgtca.reivindicar_extracao_texto_versao()', 'EXECUTE')
  OR NOT has_function_privilege('sgtca_document_worker', 'sgtca.reivindicar_extracao_texto_versao()', 'EXECUTE') THEN
  RAISE EXCEPTION 'REVISAO_109_PRIVILEGIO_INDEVIDO';
 END IF;
END $$;
COMMIT;
