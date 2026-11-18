-- F1-B (reforma METIS, tarefa 1.2b): foto e linha de interesse do orientador, enviadas pela coordenação.
-- Desenho (16/11/2026):
--  * onde mora: duas tabelas próprias no esquema sgtca, ligadas ao professor (public.usuarios, tipo 'professor').
--    public.usuarios fica intocada (sgtca_owner não escreve nela, 008/010) e a oferta de campanha
--    (sgtca.ofertas_orientacao) é por campanha/etapa, enquanto foto e linha de interesse valem para todas as campanhas.
--      - sgtca.perfis_orientadores: uma linha por professor, com a linha de interesse (até 60 caracteres; vazia = NULL);
--      - sgtca.fotos_orientadores: um registro por envio (identificador = id; tipo, tamanho, sha256, enviada_em,
--        enviada_por, estado). O conteúdo (até 400 KB) fica na própria linha (bytea) enquanto o envio está em
--        quarentena ou é a foto atual; em todo outro estado o conteúdo é apagado (NULL) e só os metadados ficam.
--        Foto atual = a única linha 'aprovada' do professor (índice único). Sem foto = nenhuma linha 'aprovada'.
--  * por que no banco e não no bucket: a foto é pequena e de tamanho fixo; guardar na linha torna troca, remoção e
--    anonimização atômicas (nenhum objeto órfão no Storage depois de excluir a conta) e dispensa bucket e rotina
--    de limpeza novos. Decisão a confirmar com o dono (relatório F1-B); a alternativa com bucket está descrita lá.
--  * fluxo de antivírus: o envio entra em quarentena; o worker de documentos (papel sgtca_document_worker) reivindica,
--    confere de novo tipo/dimensões, passa o ClamAV com a mesma regra de base com no máximo 24 h e conclui. Só a
--    foto 'aprovada' é entregue. Antivírus indisponível = falha transitória: a foto continua em quarentena (fechado).
--    A foto atual continua visível até a nova ser aprovada.
--  * permissão: listar, alterar a linha de interesse, enviar e remover exigem 'campanhas.gerenciar' com concessão
--    GLOBAL — a mesma guarda de criar_ciclo_academico/criar_unidade_academica/criar_etapa_academica/criar_campanha.
--    Ver a foto: qualquer ator em estado normal (exigir_ator: conta ativa, sessão válida, sem troca de senha
--    pendente e com a verificação em duas etapas quando exigida). Alvo que não é professor = ORIENTADOR_NAO_ENCONTRADO.
--  * auditoria: enviar, remover e alterar a linha de interesse geram evento (quem, de quem, quando; nunca a imagem
--    nem o texto da linha). Aprovação/recusa pelo worker ficam no próprio registro (como no acervo).
--  * LGPD: exportar_meus_dados() passa a incluir a apresentação do orientador (linha, metadados e a foto atual em
--    base64) e painel_excluir_conta() passa a apagar foto e linha. As duas funções aplicadas (069/071) NÃO são
--    editadas: são renomeadas e envolvidas por funções novas com o mesmo nome e assinatura.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._ator_configurado()') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca.painel_excluir_conta(text,uuid,text)') IS NULL
 OR to_regclass('sgtca.ofertas_orientacao') IS NULL OR to_regclass('sgtca.campanhas_academicas') IS NULL
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_document_worker')
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_upload_maintenance') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- tabelas
CREATE TABLE sgtca.perfis_orientadores (
 id_professor uuid PRIMARY KEY REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 linha_interesse text,
 versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 CONSTRAINT chk_perfil_linha CHECK (linha_interesse IS NULL OR (char_length(linha_interesse) BETWEEN 1 AND 60
   AND linha_interesse = btrim(linha_interesse) AND linha_interesse !~ '[[:cntrl:]]'))
);

CREATE TABLE sgtca.fotos_orientadores (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_professor uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 estado text NOT NULL DEFAULT 'quarentena'
   CHECK (estado IN ('quarentena','aprovada','rejeitada','falhou','descartada','substituida','removida')),
 conteudo bytea,
 tipo text NOT NULL CHECK (tipo IN ('image/jpeg','image/webp')),
 tamanho integer NOT NULL CHECK (tamanho BETWEEN 100 AND 409600),
 largura integer NOT NULL CHECK (largura = 512),
 altura integer NOT NULL CHECK (altura = 512),
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 enviada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 enviada_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 3),
 posse uuid,
 posse_ate timestamptz,
 proxima_tentativa_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 inspecionada_em timestamptz,
 ferramenta text CHECK (ferramenta IS NULL OR ferramenta ~ '^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$'),
 versao_ferramenta text CHECK (versao_ferramenta IS NULL OR versao_ferramenta ~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$'),
 motivo text CHECK (motivo IS NULL OR motivo ~ '^[a-z_]{3,40}$'),
 encerrada_em timestamptz,
 -- conteúdo só existe enquanto em quarentena ou como foto atual; nos demais estados, só metadados.
 CONSTRAINT chk_foto_conteudo CHECK ((estado IN ('quarentena','aprovada')) = (conteudo IS NOT NULL)),
 CONSTRAINT chk_foto_tamanho CHECK (conteudo IS NULL OR octet_length(conteudo) = tamanho),
 -- defesa em profundidade: a assinatura do arquivo bate com o tipo guardado (a API confere tudo antes).
 CONSTRAINT chk_foto_assinatura CHECK (conteudo IS NULL
   OR (tipo = 'image/jpeg' AND substring(conteudo FROM 1 FOR 3) = '\xffd8ff'::bytea)
   OR (tipo = 'image/webp' AND substring(conteudo FROM 1 FOR 4) = '\x52494646'::bytea AND substring(conteudo FROM 9 FOR 4) = '\x57454250'::bytea)),
 CONSTRAINT chk_foto_posse CHECK ((posse IS NULL) = (posse_ate IS NULL) AND (posse IS NULL OR estado = 'quarentena'))
);
-- JPEG e WebP já são comprimidos: sem nova compressão no TOAST.
ALTER TABLE sgtca.fotos_orientadores ALTER COLUMN conteudo SET STORAGE EXTERNAL;
CREATE UNIQUE INDEX uq_foto_orientador_atual ON sgtca.fotos_orientadores(id_professor) WHERE estado = 'aprovada';
CREATE UNIQUE INDEX uq_foto_orientador_quarentena ON sgtca.fotos_orientadores(id_professor) WHERE estado = 'quarentena';
CREATE INDEX idx_fotos_orientadores_fila ON sgtca.fotos_orientadores(proxima_tentativa_em, enviada_em, id) WHERE estado = 'quarentena';
CREATE INDEX idx_fotos_orientadores_professor ON sgtca.fotos_orientadores(id_professor, enviada_em DESC);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['perfis_orientadores','fotos_orientadores'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING (true) WITH CHECK (true)', t || '_owner', t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', t);
 END LOOP;
END $$;
CREATE FUNCTION sgtca._impedir_truncate_orientadores_074() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'SGTCA_ORIENTADORES_TRUNCATE_PROIBIDO'; END $$;
CREATE TRIGGER perfis_orientadores_sem_truncate BEFORE TRUNCATE ON sgtca.perfis_orientadores
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_truncate_orientadores_074();
CREATE TRIGGER fotos_orientadores_sem_truncate BEFORE TRUNCATE ON sgtca.fotos_orientadores
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_truncate_orientadores_074();

-- ---------------------------------------------------------------- utilitários
-- Mesma guarda da administração de campanhas (concessão global de campanhas.gerenciar). Devolve o ator.
CREATE FUNCTION sgtca._exigir_gestao_orientadores_074() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN sgtca.exigir_permissao('campanhas.gerenciar');
END $$;

-- Serializa as operações sobre um orientador e confirma que o alvo é conta do tipo professor
-- (aluno, avaliador, equipe ou id inexistente: ORIENTADOR_NAO_ENCONTRADO).
CREATE FUNCTION sgtca._travar_orientador_074(p_id uuid, p_exigir_ativo boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_id IS NULL THEN RAISE EXCEPTION 'ORIENTADOR_NAO_ENCONTRADO'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:orientador:' || p_id::text, 0));
 PERFORM u.id FROM public.usuarios u
  WHERE u.id = p_id AND u.funcao::text = 'professor' AND (u.ativo IS TRUE OR p_exigir_ativo IS NOT TRUE)
  FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ORIENTADOR_NAO_ENCONTRADO'; END IF;
END $$;

-- Apaga a apresentação (foto atual, foto em verificação e linha de interesse). Usada pela remoção da conta.
CREATE FUNCTION sgtca._apagar_apresentacao_orientador_074(p_id uuid, p_ator uuid, p_origem text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_agora timestamptz := clock_timestamp(); v_n integer; v_total integer := 0;
BEGIN
 IF p_id IS NULL OR p_origem IS NULL OR p_origem !~ '^[a-z_]{3,40}$' THEN RAISE EXCEPTION 'SGTCA_EVENTO_INVALIDO'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:orientador:' || p_id::text, 0));
 UPDATE sgtca.fotos_orientadores SET estado = 'removida', conteudo = NULL, encerrada_em = v_agora, motivo = p_origem
  WHERE id_professor = p_id AND estado = 'aprovada';
 GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
 UPDATE sgtca.fotos_orientadores SET estado = 'descartada', conteudo = NULL, posse = NULL, posse_ate = NULL,
   encerrada_em = v_agora, motivo = p_origem
  WHERE id_professor = p_id AND estado = 'quarentena';
 GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
 DELETE FROM sgtca.perfis_orientadores WHERE id_professor = p_id;
 GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
 IF v_total > 0 AND p_ator IS NOT NULL THEN
  PERFORM sgtca._registrar_evento(p_ator, 'orientador.apresentacao_apagada', 'usuario', p_id, jsonb_build_object('origem', p_origem));
 END IF;
 RETURN v_total > 0;
END $$;

-- ---------------------------------------------------------------- RPCs da coordenação (sgtca_api)
-- Lista para a tela Orientadores: professores ativos, linha de interesse, situação da foto e vagas na campanha
-- corrente (aberta > agendada > rascunho > encerrada; a mais recente; legado e canceladas ficam de fora).
CREATE FUNCTION sgtca.listar_orientadores_coordenacao() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v jsonb; v_limite constant integer := 1000; v_total integer;
BEGIN
 PERFORM sgtca._exigir_gestao_orientadores_074();
 SELECT c.* INTO v_c FROM sgtca.campanhas_academicas c
  WHERE c.legado IS NOT TRUE AND c.estado <> 'cancelada'
  ORDER BY CASE c.estado WHEN 'aberta' THEN 0 WHEN 'agendada' THEN 1 WHEN 'rascunho' THEN 2 ELSE 3 END, c.criada_em DESC, c.id
  LIMIT 1;
 SELECT count(*) INTO v_total FROM public.usuarios u WHERE u.funcao::text = 'professor' AND u.ativo IS TRUE;
 SELECT COALESCE(jsonb_agg(x.j ORDER BY x.nome, x.id), '[]'::jsonb) INTO v FROM (
  SELECT u.id, u.nome, jsonb_build_object(
    'id', u.id,
    'nome', u.nome,
    'linha_interesse', p.linha_interesse,
    'foto', CASE WHEN fa.id IS NULL THEN NULL ELSE jsonb_build_object('versao', left(fa.sha256, 16), 'tipo', fa.tipo, 'enviada_em', fa.enviada_em) END,
    'foto_em_verificacao', CASE WHEN fq.id IS NULL THEN NULL ELSE jsonb_build_object('enviada_em', fq.enviada_em) END,
    'ultima_recusa', (SELECT jsonb_build_object('situacao', f.estado, 'em', COALESCE(f.inspecionada_em, f.encerrada_em, f.enviada_em))
       FROM sgtca.fotos_orientadores f WHERE f.id_professor = u.id AND f.estado <> 'descartada'
       ORDER BY f.enviada_em DESC, f.id LIMIT 1) ,
    'vagas', (SELECT jsonb_build_object('total', sum(o.capacidade), 'ocupadas', sum(o.ocupadas),
         'area', (array_agg(o.area_interesse ORDER BY o.criada_em) FILTER (WHERE o.area_interesse IS NOT NULL))[1])
       FROM sgtca.ofertas_orientacao o
       WHERE v_c.id IS NOT NULL AND o.id_campanha = v_c.id AND o.id_professor = u.id AND o.ativa IS TRUE
       HAVING count(*) > 0)
  ) AS j
  FROM public.usuarios u
  LEFT JOIN sgtca.perfis_orientadores p ON p.id_professor = u.id
  LEFT JOIN sgtca.fotos_orientadores fa ON fa.id_professor = u.id AND fa.estado = 'aprovada'
  LEFT JOIN sgtca.fotos_orientadores fq ON fq.id_professor = u.id AND fq.estado = 'quarentena'
  WHERE u.funcao::text = 'professor' AND u.ativo IS TRUE
  ORDER BY u.nome, u.id
  LIMIT v_limite) x;
 -- ultima_recusa só interessa quando o último envio foi recusado ou falhou.
 SELECT COALESCE(jsonb_agg(CASE WHEN e->'ultima_recusa'->>'situacao' IN ('rejeitada','falhou') THEN e
   ELSE jsonb_set(e, '{ultima_recusa}', 'null'::jsonb) END), '[]'::jsonb) INTO v FROM jsonb_array_elements(v) e;
 RETURN jsonb_build_object(
  'campanha', CASE WHEN v_c.id IS NULL THEN NULL ELSE jsonb_build_object('id', v_c.id, 'nome', v_c.nome, 'codigo', v_c.codigo, 'estado', v_c.estado) END,
  'orientadores', v, 'total', v_total, 'limite', v_limite);
END $$;

CREATE FUNCTION sgtca.definir_linha_interesse_orientador(p_id uuid, p_linha text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_antes text; v_existia boolean;
 v_linha text := NULLIF(btrim(regexp_replace(COALESCE(p_linha, ''), '[[:space:]]+', ' ', 'g')), '');
BEGIN
 v_ator := sgtca._exigir_gestao_orientadores_074();
 IF v_linha IS NOT NULL AND (char_length(v_linha) > 60 OR v_linha ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'ORIENTADOR_LINHA_INVALIDA'; END IF;
 PERFORM sgtca._travar_orientador_074(p_id, true);
 SELECT p.linha_interesse, true INTO v_antes, v_existia FROM sgtca.perfis_orientadores p WHERE p.id_professor = p_id FOR UPDATE;
 INSERT INTO sgtca.perfis_orientadores AS p (id_professor, linha_interesse, atualizado_por)
 VALUES (p_id, v_linha, v_ator)
 ON CONFLICT (id_professor) DO UPDATE SET linha_interesse = EXCLUDED.linha_interesse, versao = p.versao + 1,
   atualizado_em = clock_timestamp(), atualizado_por = EXCLUDED.atualizado_por;
 IF v_antes IS DISTINCT FROM v_linha THEN
  PERFORM sgtca._registrar_evento(v_ator, 'orientador.linha_interesse_alterada', 'usuario', p_id,
   jsonb_build_object('caracteres', COALESCE(char_length(v_linha), 0), 'havia_linha', v_antes IS NOT NULL));
 END IF;
 RETURN jsonb_build_object('id', p_id, 'linha_interesse', v_linha);
END $$;

-- Recebe uma foto já conferida pela API (tipo pelos primeiros bytes, até 400 KB, exatamente 512 × 512).
-- Fica em quarentena até o worker passar o antivírus; um envio anterior ainda em quarentena é descartado.
CREATE FUNCTION sgtca.enviar_foto_orientador(p_id uuid, p_conteudo bytea, p_tipo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_id uuid; v_em timestamptz; v_descartou boolean; v_tinha boolean;
BEGIN
 v_ator := sgtca._exigir_gestao_orientadores_074();
 IF p_conteudo IS NULL OR octet_length(p_conteudo) NOT BETWEEN 100 AND 409600 OR p_tipo IS NULL
    OR p_tipo NOT IN ('image/jpeg','image/webp')
    OR (p_tipo = 'image/jpeg' AND substring(p_conteudo FROM 1 FOR 3) <> '\xffd8ff'::bytea)
    OR (p_tipo = 'image/webp' AND (substring(p_conteudo FROM 1 FOR 4) <> '\x52494646'::bytea
                                  OR substring(p_conteudo FROM 9 FOR 4) <> '\x57454250'::bytea)) THEN
  RAISE EXCEPTION 'ORIENTADOR_FOTO_INVALIDA';
 END IF;
 PERFORM sgtca._travar_orientador_074(p_id, true);
 UPDATE sgtca.fotos_orientadores SET estado = 'descartada', conteudo = NULL, posse = NULL, posse_ate = NULL,
   motivo = 'novo_envio', encerrada_em = clock_timestamp()
  WHERE id_professor = p_id AND estado = 'quarentena';
 v_descartou := FOUND;
 v_tinha := EXISTS (SELECT 1 FROM sgtca.fotos_orientadores f WHERE f.id_professor = p_id AND f.estado = 'aprovada');
 INSERT INTO sgtca.fotos_orientadores (id_professor, conteudo, tipo, tamanho, largura, altura, sha256, enviada_por)
 VALUES (p_id, p_conteudo, p_tipo, octet_length(p_conteudo), 512, 512, encode(sha256(p_conteudo), 'hex'), v_ator)
 RETURNING id, enviada_em INTO v_id, v_em;
 PERFORM sgtca._registrar_evento(v_ator, 'orientador.foto_enviada', 'usuario', p_id, jsonb_build_object(
  'id_foto', v_id, 'tipo', p_tipo, 'tamanho', octet_length(p_conteudo), 'substitui_foto_atual', v_tinha, 'descartou_envio_pendente', v_descartou));
 RETURN jsonb_build_object('id', p_id, 'foto_em_verificacao', jsonb_build_object('enviada_em', v_em), 'tem_foto_atual', v_tinha);
END $$;

-- Remove a foto atual e descarta o envio em verificação, se houver. Sem nada para remover: ORIENTADOR_SEM_FOTO.
CREATE FUNCTION sgtca.remover_foto_orientador(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_removeu boolean; v_descartou boolean; v_agora timestamptz := clock_timestamp();
BEGIN
 v_ator := sgtca._exigir_gestao_orientadores_074();
 PERFORM sgtca._travar_orientador_074(p_id, false);
 UPDATE sgtca.fotos_orientadores SET estado = 'removida', conteudo = NULL, motivo = 'removida_pela_coordenacao', encerrada_em = v_agora
  WHERE id_professor = p_id AND estado = 'aprovada';
 v_removeu := FOUND;
 UPDATE sgtca.fotos_orientadores SET estado = 'descartada', conteudo = NULL, posse = NULL, posse_ate = NULL,
   motivo = 'removida_pela_coordenacao', encerrada_em = v_agora
  WHERE id_professor = p_id AND estado = 'quarentena';
 v_descartou := FOUND;
 IF NOT v_removeu AND NOT v_descartou THEN RAISE EXCEPTION 'ORIENTADOR_SEM_FOTO'; END IF;
 PERFORM sgtca._registrar_evento(v_ator, 'orientador.foto_removida', 'usuario', p_id,
  jsonb_build_object('removeu_foto_atual', v_removeu, 'descartou_envio_pendente', v_descartou));
 RETURN jsonb_build_object('id', p_id, 'foto', NULL, 'foto_em_verificacao', NULL);
END $$;

-- Entrega a foto atual a qualquer ator em estado normal. Com p_sha256_conhecido igual ao atual, não devolve os
-- bytes (o navegador já tem a mesma foto: 304). Sem foto, orientador inativo ou alvo de outro tipo: ORIENTADOR_SEM_FOTO.
CREATE FUNCTION sgtca.ler_foto_orientador(p_id uuid, p_sha256_conhecido text DEFAULT NULL)
RETURNS TABLE(foto_conteudo bytea, foto_tipo text, foto_sha256 text, foto_tamanho integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgtca.exigir_ator();
 IF p_sha256_conhecido IS NOT NULL AND p_sha256_conhecido !~ '^[0-9a-f]{64}$' THEN p_sha256_conhecido := NULL; END IF;
 RETURN QUERY
  SELECT CASE WHEN f.sha256 = p_sha256_conhecido THEN NULL ELSE f.conteudo END, f.tipo, f.sha256, f.tamanho
  FROM sgtca.fotos_orientadores f JOIN public.usuarios u ON u.id = f.id_professor
  WHERE f.id_professor = p_id AND f.estado = 'aprovada' AND u.funcao::text = 'professor' AND u.ativo IS TRUE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ORIENTADOR_SEM_FOTO'; END IF;
END $$;

-- ---------------------------------------------------------------- fila do antivírus (sgtca_document_worker)
CREATE FUNCTION sgtca.reivindicar_inspecao_foto_orientador()
RETURNS TABLE(id_foto uuid, posse uuid, posse_ate timestamptz, tipo text, tamanho integer, sha256_esperado text,
 conteudo bytea, tentativa integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; v sgtca.fotos_orientadores; v_agora timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(746239010273::bigint);
 -- Posses vencidas: volta para a fila ou falha definitiva depois de 3 tentativas (conteúdo apagado).
 FOR r IN SELECT f.id FROM sgtca.fotos_orientadores f
   WHERE f.estado = 'quarentena' AND f.posse IS NOT NULL AND f.posse_ate <= clock_timestamp() ORDER BY f.id LOOP
  SELECT * INTO v FROM sgtca.fotos_orientadores f WHERE f.id = r.id FOR UPDATE;
  IF v.estado <> 'quarentena' OR v.posse IS NULL OR v.posse_ate > clock_timestamp() THEN CONTINUE; END IF;
  IF v.tentativas >= 3 THEN
   UPDATE sgtca.fotos_orientadores SET estado = 'falhou', conteudo = NULL, posse = NULL, posse_ate = NULL,
     motivo = 'tentativas_esgotadas', encerrada_em = clock_timestamp() WHERE id = v.id;
  ELSE
   UPDATE sgtca.fotos_orientadores SET posse = NULL, posse_ate = NULL,
     proxima_tentativa_em = clock_timestamp() + make_interval(mins => v.tentativas) WHERE id = v.id;
  END IF;
 END LOOP;
 -- Uma foto por vez.
 IF EXISTS (SELECT 1 FROM sgtca.fotos_orientadores f WHERE f.estado = 'quarentena' AND f.posse IS NOT NULL) THEN RETURN; END IF;
 SELECT * INTO v FROM sgtca.fotos_orientadores f
  WHERE f.estado = 'quarentena' AND f.posse IS NULL AND f.tentativas < 3 AND f.proxima_tentativa_em <= clock_timestamp()
  ORDER BY f.proxima_tentativa_em, f.enviada_em, f.id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 v_agora := clock_timestamp();
 UPDATE sgtca.fotos_orientadores SET tentativas = tentativas + 1, posse = pg_catalog.gen_random_uuid(),
   posse_ate = v_agora + interval '2 minutes' WHERE id = v.id RETURNING * INTO v;
 RETURN QUERY SELECT v.id, v.posse, v.posse_ate, v.tipo, v.tamanho, v.sha256, v.conteudo, v.tentativas;
END $$;

CREATE FUNCTION sgtca.concluir_inspecao_foto_orientador(p_id_foto uuid, p_posse uuid, p_resultado text,
 p_sha256_observado text, p_ferramenta text, p_versao_ferramenta text, p_motivo text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_prof uuid; v sgtca.fotos_orientadores; v_agora timestamptz;
BEGIN
 IF p_id_foto IS NULL OR p_posse IS NULL OR p_resultado IS NULL OR p_resultado NOT IN ('limpo','rejeitado','falha_transitoria')
    OR p_ferramenta IS NULL OR p_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$'
    OR p_versao_ferramenta IS NULL OR p_versao_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$'
    OR (p_sha256_observado IS NOT NULL AND p_sha256_observado !~ '^[0-9a-f]{64}$')
    OR (p_resultado = 'limpo' AND (p_sha256_observado IS NULL OR p_motivo IS NOT NULL))
    OR (p_resultado = 'rejeitado' AND p_motivo NOT IN ('malware','tipo_invalido','hash_divergente'))
    OR (p_resultado = 'falha_transitoria' AND p_motivo NOT IN ('scanner_indisponivel','timeout','erro_leitura','erro_interno'))
    OR (p_resultado <> 'limpo' AND p_motivo IS NULL) THEN
  RAISE EXCEPTION 'INSPECAO_FOTO_INVALIDA';
 END IF;
 SELECT f.id_professor INTO v_prof FROM sgtca.fotos_orientadores f WHERE f.id = p_id_foto;
 IF NOT FOUND THEN RAISE EXCEPTION 'FOTO_POSSE_INVALIDA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:orientador:' || v_prof::text, 0));
 SELECT * INTO v FROM sgtca.fotos_orientadores f WHERE f.id = p_id_foto FOR UPDATE;
 IF v.estado <> 'quarentena' OR v.posse IS DISTINCT FROM p_posse OR v.posse_ate <= clock_timestamp() THEN
  RAISE EXCEPTION 'FOTO_POSSE_INVALIDA';
 END IF;
 IF p_resultado = 'limpo' AND p_sha256_observado <> v.sha256 THEN RAISE EXCEPTION 'FOTO_HASH_DIVERGENTE'; END IF;
 v_agora := clock_timestamp();
 IF p_resultado = 'falha_transitoria' THEN
  IF v.tentativas >= 3 THEN
   UPDATE sgtca.fotos_orientadores SET estado = 'falhou', conteudo = NULL, posse = NULL, posse_ate = NULL, motivo = p_motivo,
     ferramenta = p_ferramenta, versao_ferramenta = p_versao_ferramenta, encerrada_em = v_agora WHERE id = v.id;
  ELSE
   UPDATE sgtca.fotos_orientadores SET posse = NULL, posse_ate = NULL, motivo = p_motivo,
     proxima_tentativa_em = v_agora + make_interval(mins => v.tentativas) WHERE id = v.id;
  END IF;
  RETURN p_resultado;
 END IF;
 IF p_resultado = 'rejeitado' THEN
  UPDATE sgtca.fotos_orientadores SET estado = 'rejeitada', conteudo = NULL, posse = NULL, posse_ate = NULL, motivo = p_motivo,
    inspecionada_em = v_agora, ferramenta = p_ferramenta, versao_ferramenta = p_versao_ferramenta, encerrada_em = v_agora WHERE id = v.id;
  RETURN p_resultado;
 END IF;
 UPDATE sgtca.fotos_orientadores SET estado = 'substituida', conteudo = NULL, motivo = 'nova_foto_aprovada', encerrada_em = v_agora
  WHERE id_professor = v.id_professor AND estado = 'aprovada';
 UPDATE sgtca.fotos_orientadores SET estado = 'aprovada', posse = NULL, posse_ate = NULL, motivo = NULL, inspecionada_em = v_agora,
   ferramenta = p_ferramenta, versao_ferramenta = p_versao_ferramenta WHERE id = v.id;
 RETURN p_resultado;
END $$;

-- ---------------------------------------------------------------- LGPD: exportação e exclusão da conta
-- As funções aplicadas em 069 e 071 não são editadas: ganham outro nome e passam a ser chamadas pelas novas.
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_069;
ALTER FUNCTION sgtca.painel_excluir_conta(text,uuid,text) RENAME TO _painel_excluir_conta_071;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ator uuid;
BEGIN
 v := sgtca._exportar_meus_dados_069();          -- exige o ator, monta o arquivo e registra a exportação
 v_ator := sgtca._ator_configurado();
 IF EXISTS (SELECT 1 FROM sgtca.perfis_orientadores p WHERE p.id_professor = v_ator)
    OR EXISTS (SELECT 1 FROM sgtca.fotos_orientadores f WHERE f.id_professor = v_ator) THEN
  v := v || jsonb_build_object(
   'observacao', (v->>'observacao') || ' Exceção: se você é orientador, a foto e a frase de apresentação cadastradas pela coordenação '
     || 'aparecem em apresentacao_orientador (a foto atual vai inteira, em base64).',
   'apresentacao_orientador', jsonb_build_object(
    'linha_interesse', (SELECT p.linha_interesse FROM sgtca.perfis_orientadores p WHERE p.id_professor = v_ator),
    'foto_atual', (SELECT jsonb_build_object('tipo', f.tipo, 'largura', f.largura, 'altura', f.altura, 'tamanho_bytes', f.tamanho,
        'enviada_em', f.enviada_em, 'verificada_em', f.inspecionada_em,
        'conteudo_base64', translate(encode(f.conteudo, 'base64'), E'\n', ''))
      FROM sgtca.fotos_orientadores f WHERE f.id_professor = v_ator AND f.estado = 'aprovada'),
    'foto_em_verificacao', (SELECT jsonb_build_object('tipo', f.tipo, 'tamanho_bytes', f.tamanho, 'enviada_em', f.enviada_em)
      FROM sgtca.fotos_orientadores f WHERE f.id_professor = v_ator AND f.estado = 'quarentena'),
    'historico_de_envios', COALESCE((SELECT jsonb_agg(jsonb_build_object('situacao', f.estado, 'enviada_em', f.enviada_em,
        'encerrada_em', f.encerrada_em) ORDER BY f.enviada_em)
      FROM sgtca.fotos_orientadores f WHERE f.id_professor = v_ator), '[]'::jsonb)));
 END IF;
 RETURN v;
END $$;

CREATE FUNCTION sgtca.painel_excluir_conta(p_sessao text, p_id uuid, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
 v := sgtca._painel_excluir_conta_071(p_sessao, p_id, p_confirmacao);   -- autoriza, anonimiza, revoga e audita
 PERFORM sgtca._apagar_apresentacao_orientador_074(p_id, sgtca._ator_configurado(), 'conta_excluida');
 RETURN v;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._impedir_truncate_orientadores_074()','sgtca._exigir_gestao_orientadores_074()',
  'sgtca._travar_orientador_074(uuid,boolean)','sgtca._apagar_apresentacao_orientador_074(uuid,uuid,text)',
  'sgtca.listar_orientadores_coordenacao()','sgtca.definir_linha_interesse_orientador(uuid,text)',
  'sgtca.enviar_foto_orientador(uuid,bytea,text)','sgtca.remover_foto_orientador(uuid)','sgtca.ler_foto_orientador(uuid,text)',
  'sgtca.reivindicar_inspecao_foto_orientador()','sgtca.concluir_inspecao_foto_orientador(uuid,uuid,text,text,text,text,text)',
  'sgtca._exportar_meus_dados_069()','sgtca.exportar_meus_dados()',
  'sgtca._painel_excluir_conta_071(text,uuid,text)','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_orientadores_coordenacao(), sgtca.definir_linha_interesse_orientador(uuid,text),
 sgtca.enviar_foto_orientador(uuid,bytea,text), sgtca.remover_foto_orientador(uuid), sgtca.ler_foto_orientador(uuid,text),
 sgtca.exportar_meus_dados(), sgtca.painel_excluir_conta(text,uuid,text) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_inspecao_foto_orientador(),
 sgtca.concluir_inspecao_foto_orientador(uuid,uuid,text,text,text,text,text) TO sgtca_document_worker;

-- Asserção final: as tabelas novas não ficam legíveis por nenhum papel de execução; as funções renomeadas não são
-- executáveis pela API; o worker não alcança as RPCs da coordenação.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_table_privilege(r, 'sgtca.fotos_orientadores', 'SELECT,INSERT,UPDATE,DELETE')
  OR has_table_privilege(r, 'sgtca.perfis_orientadores', 'SELECT,INSERT,UPDATE,DELETE') THEN
   RAISE EXCEPTION 'ORIENTADORES_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF has_function_privilege('sgtca_api', 'sgtca._exportar_meus_dados_069()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._painel_excluir_conta_071(text,uuid,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca.reivindicar_inspecao_foto_orientador()', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.enviar_foto_orientador(uuid,bytea,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.ler_foto_orientador(uuid,text)', 'EXECUTE') THEN
  RAISE EXCEPTION 'ORIENTADORES_PRIVILEGIO_INDEVIDO: funcoes';
 END IF;
END $$;

COMMENT ON TABLE sgtca.perfis_orientadores IS '074: apresentação do orientador (linha de interesse, até 60 caracteres). Escrita só pelas RPCs da coordenação.';
COMMENT ON TABLE sgtca.fotos_orientadores IS '074: envios de foto do orientador. Conteúdo só em quarentena ou na foto atual (aprovada pelo antivírus); demais estados guardam só metadados.';

COMMIT;
