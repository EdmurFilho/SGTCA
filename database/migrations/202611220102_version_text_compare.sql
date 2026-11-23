-- F4-B (plano 4.2): comparar duas versões do trabalho pelo texto. Nenhuma migração anterior é editada.
--
-- Desenho:
--  * onde mora o texto: sgtca.textos_versao, uma linha por versão PDF, ligada a public.versoes_projeto. Versões não são
--    apagadas (o histórico é imutável); o texto vive o mesmo tempo que a versão de onde saiu. Nenhum papel de execução
--    lê a tabela: só as funções abaixo (SECURITY DEFINER, dono sgtca_owner).
--  * quem extrai: o worker de documentos (papel sgtca_document_worker), numa fila própria que só anda quando as filas de
--    inspeção (projetos, acervo, fotos) estão vazias. A fila só entrega versões que JÁ passaram pela quarentena:
--    estado 'pronto', inspecao_estado 'aprovado', PDF original com chave canônica. O worker baixa o objeto, confere que o
--    sha256 dos bytes é o mesmo que foi inspecionado e só então extrai (pdf.js em subprocesso limitado). Versão em
--    quarentena, rejeitada ou DOCX nunca entra na fila. Nada desta migração afrouxa a quarentena nem a regra das 24 h:
--    o worker só roda depois da prévia do ClamAV, como antes.
--  * resultados: 'extraido' (texto guardado), 'sem_texto' (PDF escaneado/só imagem), 'grande_demais' (passou do limite
--    configurado no worker), 'falhou' (o leitor não abriu o arquivo ou três tentativas sem sucesso).
--    Falha transitória devolve a versão à fila com espera crescente; na terceira, 'falhou'.
--  * quem compara: sgtca.comparar_textos_versoes(projeto, a, b) passa CADA versão pela mesma autorização da prévia
--    (autorizar_entrega_documento_v2, uso 'previa'): só quem já pode ver as duas versões recebe o texto, e uma versão
--    de outro projeto é recusada pela própria autorização. Registra 'versao.textos_comparados' (sem texto nos metadados).
--  * limite rígido no banco: 400 000 caracteres por versão (o worker usa um limite configurável menor ou igual).
--  * LGPD: o texto é derivado do arquivo da própria versão, que já fica guardado; não há dado pessoal novo. A exportação
--    (exportar_meus_dados) e a exclusão de conta (painel_excluir_conta) não são alteradas: a versão e o arquivo seguem a
--    mesma regra de antes, e o texto acompanha a versão.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.autorizar_entrega_documento_v2(uuid,uuid,text)') IS NULL
 OR to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regclass('public.versoes_projeto') IS NULL
 OR to_regrole('sgtca_document_worker') IS NULL OR to_regrole('sgtca_api') IS NULL OR to_regrole('sgtca_owner') IS NULL
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS sgtca.textos_versao (
    id_versao uuid PRIMARY KEY REFERENCES public.versoes_projeto(id) ON DELETE CASCADE,
    sha256_origem text NOT NULL CHECK (sha256_origem ~ '^[0-9a-f]{64}$'),
    situacao text NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente','extraido','sem_texto','grande_demais','falhou')),
    texto text CHECK (texto IS NULL OR char_length(texto) BETWEEN 1 AND 400000),
    caracteres integer CHECK (caracteres IS NULL OR caracteres BETWEEN 0 AND 400000),
    paginas integer CHECK (paginas IS NULL OR paginas BETWEEN 1 AND 5000),
    motivo text CHECK (motivo IS NULL OR motivo ~ '^[a-z_]{3,40}$'),
    tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 3),
    posse uuid,
    posse_ate timestamptz,
    proxima_tentativa_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
    concluida_em timestamptz,
    CHECK ((posse IS NULL) = (posse_ate IS NULL)),
    CHECK ((situacao = 'extraido') = (texto IS NOT NULL)),
    CHECK (situacao <> 'extraido' OR caracteres = char_length(texto)),
    CHECK ((situacao = 'pendente') = (concluida_em IS NULL)),
    CHECK (situacao = 'pendente' OR posse IS NULL)
);
CREATE INDEX IF NOT EXISTS textos_versao_fila ON sgtca.textos_versao(proxima_tentativa_em, id_versao) WHERE situacao = 'pendente';
REVOKE ALL ON sgtca.textos_versao FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF to_regrole(r) IS NOT NULL THEN EXECUTE format('REVOKE ALL ON sgtca.textos_versao FROM %I', r); END IF;
 END LOOP;
END $$;
ALTER TABLE sgtca.textos_versao OWNER TO sgtca_owner;
ALTER TABLE sgtca.textos_versao ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.textos_versao FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS textos_versao_dono ON sgtca.textos_versao;
CREATE POLICY textos_versao_dono ON sgtca.textos_versao TO sgtca_owner USING (true) WITH CHECK (true);

-- Versão apta à extração: já liberada pela quarentena, PDF original com a chave canônica e o hash inspecionado.
CREATE OR REPLACE FUNCTION sgtca._versao_apta_texto_102(v public.versoes_projeto) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.estado = 'pronto' AND v.inspecao_estado = 'aprovado' AND v.tipo_original = 'application/pdf'
  AND v.chave_original = v.id_projeto::text || '/' || v.id::text || '/original.pdf'
  AND v.sha256_original ~ '^[0-9a-f]{64}$' AND v.tamanho_original BETWEEN 1 AND 15728640
  AND v.chave_pdf IS NULL
$$;

-- ---------------------------------------------------------------- fila do worker (sgtca_document_worker)
CREATE OR REPLACE FUNCTION sgtca.reivindicar_extracao_texto_versao()
RETURNS TABLE(id_versao uuid, id_projeto uuid, chave_original text, sha256_original text, tamanho_original bigint,
 posse uuid, posse_ate timestamptz, tentativa integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; t sgtca.textos_versao; v public.versoes_projeto; v_agora timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(746239010275::bigint);
 -- Posses vencidas: voltam para a fila ou, depois de 3 tentativas, terminam em 'falhou'.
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
 -- Primeiro as que já estão na fila (nova tentativa); depois a versão apta mais recente ainda sem linha.
 SELECT x.* INTO t FROM sgtca.textos_versao x JOIN public.versoes_projeto p ON p.id = x.id_versao
  WHERE x.situacao = 'pendente' AND x.posse IS NULL AND x.tentativas < 3 AND x.proxima_tentativa_em <= clock_timestamp()
    AND sgtca._versao_apta_texto_102(p) AND p.sha256_original = x.sha256_origem
  ORDER BY x.proxima_tentativa_em, x.id_versao LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN
  SELECT p.* INTO v FROM public.versoes_projeto p
   WHERE sgtca._versao_apta_texto_102(p) AND NOT EXISTS (SELECT 1 FROM sgtca.textos_versao x WHERE x.id_versao = p.id)
   ORDER BY p.criado_em DESC, p.id LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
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

CREATE OR REPLACE FUNCTION sgtca.concluir_extracao_texto_versao(p_id_versao uuid, p_posse uuid, p_resultado text,
 p_sha256_observado text, p_paginas integer, p_texto text, p_motivo text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t sgtca.textos_versao; v_agora timestamptz;
BEGIN
 IF p_id_versao IS NULL OR p_posse IS NULL OR p_resultado IS NULL
    OR p_resultado NOT IN ('extraido','sem_texto','grande_demais','falhou','falha_transitoria')
    OR (p_sha256_observado IS NOT NULL AND p_sha256_observado !~ '^[0-9a-f]{64}$')
    OR (p_paginas IS NOT NULL AND p_paginas NOT BETWEEN 1 AND 5000)
    OR (p_resultado = 'extraido' AND (p_texto IS NULL OR char_length(p_texto) NOT BETWEEN 1 AND 400000 OR p_paginas IS NULL
        OR p_sha256_observado IS NULL OR p_motivo IS NOT NULL))
    OR (p_resultado <> 'extraido' AND p_texto IS NOT NULL)
    OR (p_resultado IN ('sem_texto','grande_demais') AND (p_sha256_observado IS NULL OR p_motivo IS NOT NULL))
    OR (p_resultado = 'sem_texto' AND p_paginas IS NULL)
    OR (p_resultado = 'falhou' AND (p_motivo IS NULL OR p_motivo NOT IN ('estrutura_invalida','hash_divergente')))
    OR (p_resultado = 'falha_transitoria' AND (p_motivo IS NULL OR p_motivo NOT IN ('timeout','erro_leitura','erro_interno','extrator_indisponivel'))) THEN
  RAISE EXCEPTION 'EXTRACAO_TEXTO_INVALIDA';
 END IF;
 SELECT * INTO t FROM sgtca.textos_versao x WHERE x.id_versao = p_id_versao FOR UPDATE;
 IF NOT FOUND OR t.situacao <> 'pendente' OR t.posse IS DISTINCT FROM p_posse OR t.posse_ate <= clock_timestamp() THEN
  RAISE EXCEPTION 'EXTRACAO_TEXTO_POSSE_INVALIDA';
 END IF;
 -- Texto só de bytes idênticos aos inspecionados. Divergência declarada precisa de hash diferente observado.
 IF p_resultado IN ('extraido','sem_texto','grande_demais') AND p_sha256_observado <> t.sha256_origem THEN
  RAISE EXCEPTION 'EXTRACAO_TEXTO_HASH_DIVERGENTE';
 END IF;
 IF p_resultado = 'falhou' AND p_motivo = 'hash_divergente'
    AND (p_sha256_observado IS NULL OR p_sha256_observado = t.sha256_origem) THEN RAISE EXCEPTION 'EXTRACAO_TEXTO_INVALIDA'; END IF;
 v_agora := clock_timestamp();
 IF p_resultado = 'falha_transitoria' THEN
  IF t.tentativas >= 3 THEN
   UPDATE sgtca.textos_versao x SET situacao = 'falhou', posse = NULL, posse_ate = NULL, motivo = p_motivo, concluida_em = v_agora
    WHERE x.id_versao = t.id_versao;
  ELSE
   UPDATE sgtca.textos_versao x SET posse = NULL, posse_ate = NULL, motivo = p_motivo,
     proxima_tentativa_em = v_agora + make_interval(mins => 2 * t.tentativas) WHERE x.id_versao = t.id_versao;
  END IF;
  RETURN p_resultado;
 END IF;
 UPDATE sgtca.textos_versao x SET situacao = p_resultado, texto = p_texto,
   caracteres = CASE WHEN p_resultado = 'extraido' THEN char_length(p_texto) WHEN p_resultado = 'sem_texto' THEN 0 END,
   paginas = p_paginas, motivo = CASE WHEN p_resultado = 'falhou' THEN p_motivo END,
   posse = NULL, posse_ate = NULL, concluida_em = v_agora WHERE x.id_versao = t.id_versao;
 RETURN p_resultado;
END $$;

-- ---------------------------------------------------------------- comparação (sgtca_api)
-- situacao devolvida por versão: 'pronto' (texto vem junto), 'pendente' (ainda na fila), 'sem_texto' (PDF sem texto,
-- p.ex. escaneado), 'grande_demais', 'falhou', 'nao_pdf' (DOCX: sem extração enquanto o DOCX está desligado).
CREATE OR REPLACE FUNCTION sgtca.comparar_textos_versoes(p_id_projeto uuid, p_versao_a uuid, p_versao_b uuid)
RETURNS TABLE(id_versao uuid, numero_versao integer, enviada_em timestamptz, situacao text, caracteres integer,
 paginas integer, texto text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_id_projeto IS NULL OR p_versao_a IS NULL OR p_versao_b IS NULL OR p_versao_a = p_versao_b THEN
  RAISE EXCEPTION 'COMPARACAO_ENTRADA_INVALIDA';
 END IF;
 -- A mesma autorização da prévia, versão por versão: perfil, vínculo com o projeto, versão do projeto, quarentena.
 PERFORM * FROM sgtca.autorizar_entrega_documento_v2(p_id_projeto, p_versao_a, 'previa');
 PERFORM * FROM sgtca.autorizar_entrega_documento_v2(p_id_projeto, p_versao_b, 'previa');
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(), 'versao.textos_comparados', 'versao_projeto', p_versao_b,
  jsonb_build_object('id_projeto', p_id_projeto, 'versao_a', p_versao_a, 'versao_b', p_versao_b));
 RETURN QUERY
  SELECT p.id, p.numero_versao, p.criado_em,
   CASE WHEN p.tipo_original <> 'application/pdf' THEN 'nao_pdf'
        WHEN x.id_versao IS NULL OR x.situacao = 'pendente' THEN 'pendente'
        WHEN x.sha256_origem <> p.sha256_original THEN 'falhou'
        WHEN x.situacao = 'extraido' THEN 'pronto'
        ELSE x.situacao END,
   CASE WHEN x.situacao IN ('extraido','sem_texto') THEN x.caracteres END,
   x.paginas,
   CASE WHEN x.situacao = 'extraido' AND x.sha256_origem = p.sha256_original THEN x.texto END
  FROM public.versoes_projeto p LEFT JOIN sgtca.textos_versao x ON x.id_versao = p.id
  WHERE p.id_projeto = p_id_projeto AND p.id IN (p_versao_a, p_versao_b)
  ORDER BY p.numero_versao, p.id;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._versao_apta_texto_102(public.versoes_projeto)',
  'sgtca.reivindicar_extracao_texto_versao()','sgtca.concluir_extracao_texto_versao(uuid,uuid,text,text,integer,text,text)',
  'sgtca.comparar_textos_versoes(uuid,uuid,uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF to_regrole(r) IS NOT NULL THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END IF;
  END LOOP;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.comparar_textos_versoes(uuid,uuid,uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_extracao_texto_versao(),
 sgtca.concluir_extracao_texto_versao(uuid,uuid,text,text,integer,text,text) TO sgtca_document_worker;

-- Asserção final: a tabela não é legível por nenhum papel de execução; o worker não compara e a API não extrai.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF to_regrole(r) IS NOT NULL AND has_table_privilege(r, 'sgtca.textos_versao', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
   RAISE EXCEPTION 'TEXTOS_VERSAO_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF has_function_privilege('sgtca_api', 'sgtca.reivindicar_extracao_texto_versao()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca.concluir_extracao_texto_versao(uuid,uuid,text,text,integer,text,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.comparar_textos_versoes(uuid,uuid,uuid)', 'EXECUTE')
 OR has_function_privilege('public', 'sgtca.comparar_textos_versoes(uuid,uuid,uuid)', 'EXECUTE') THEN
  RAISE EXCEPTION 'TEXTOS_VERSAO_PRIVILEGIO_INDEVIDO: funcoes';
 END IF;
END $$;

COMMENT ON TABLE sgtca.textos_versao IS '102: texto extraído (pelo worker, depois da quarentena) de cada versão PDF, para a comparação entre versões. Lido só por sgtca.comparar_textos_versoes.';

COMMIT;
