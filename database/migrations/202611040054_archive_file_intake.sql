-- J04/A1+A2: envio privado e inspeção dos arquivos do acervo histórico.
-- Aditiva sobre 016–018 e 045–053; não altera a fila de inspeção dos projetos (019/020/045/046/051).
-- Decisões de 04/11/2026: acervo só aceita PDF; limite inicial de 15 MiB por arquivo, configurável por script auditado.
-- Fila própria (tarefas_inspecao_acervo) consumida pelo mesmo worker/inspetor PDF, com papel sgtca_document_worker.
-- Arquivo aprovado vira o arquivo do item (chave/hash/tipo/inspecionado_em) somente enquanto o item é rascunho.
-- Nada aqui publica item, entrega bytes a leitores ou cria bucket: entrega autenticada é a fatia A3.
BEGIN;

DO $$ BEGIN
 IF to_regclass('sgtca.itens_acervo') IS NULL
 OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR NOT EXISTS(SELECT 1 FROM sgtca.permissoes WHERE codigo='repositorio.catalogo.gerenciar')
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- 1. Configuração (linha única). Acima de 15 MiB exige antes ampliar o limite do inspetor/worker (MAX_FILE_BYTES).
CREATE TABLE sgtca.configuracao_arquivo_acervo (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 limite_bytes bigint NOT NULL DEFAULT 15728640 CHECK (limite_bytes BETWEEN 1048576 AND 104857600),
 atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO sgtca.configuracao_arquivo_acervo DEFAULT VALUES;

-- 2. Arquivos enviados (cada envio é uma linha; histórico preservado).
CREATE TABLE sgtca.arquivos_acervo (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_item uuid NOT NULL REFERENCES sgtca.itens_acervo(id) ON DELETE RESTRICT,
 requisicao uuid NOT NULL UNIQUE,
 nome_original text NOT NULL CHECK (char_length(nome_original) BETWEEN 5 AND 200 AND nome_original ~* '\.pdf$'
   AND nome_original !~ '[\x00-\x1f\x7f/\\]'),
 tipo text NOT NULL DEFAULT 'application/pdf' CHECK (tipo='application/pdf'),
 tamanho bigint NOT NULL CHECK (tamanho BETWEEN 1 AND 104857600),
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 chave text NOT NULL UNIQUE,
 estado text NOT NULL DEFAULT 'recebendo' CHECK (estado IN ('recebendo','quarentena','aprovado','reprovado','falhou','descartado','expirado','substituido')),
 motivo text CHECK (motivo IS NULL OR motivo ~ '^[a-z_]{3,40}$'),
 enviado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 expira_em timestamptz NOT NULL,
 inspecionado_em timestamptz,
 ferramenta text CHECK (ferramenta IS NULL OR char_length(ferramenta) BETWEEN 1 AND 80),
 versao_ferramenta text CHECK (versao_ferramenta IS NULL OR char_length(versao_ferramenta) BETWEEN 1 AND 80),
 evidencia jsonb CHECK (evidencia IS NULL OR (jsonb_typeof(evidencia)='object' AND octet_length(evidencia::text)<=1024)),
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT chk_arquivo_acervo_chave CHECK (chave = id_item::text||'/'||id::text||'/original.pdf'),
 CONSTRAINT chk_arquivo_acervo_inspecao CHECK ((estado IN ('aprovado','reprovado','substituido')) = (inspecionado_em IS NOT NULL)
   OR estado IN ('descartado','falhou'))
);
CREATE UNIQUE INDEX uq_arquivo_acervo_ativo ON sgtca.arquivos_acervo(id_item) WHERE estado IN ('recebendo','quarentena');
CREATE UNIQUE INDEX uq_arquivo_acervo_aprovado ON sgtca.arquivos_acervo(id_item) WHERE estado='aprovado';
CREATE INDEX idx_arquivos_acervo_item ON sgtca.arquivos_acervo(id_item,criado_em DESC,id);

-- 3. Fila própria. Uma tarefa por arquivo; uma em execução por vez (como a fila de projetos).
CREATE TABLE sgtca.tarefas_inspecao_acervo (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_arquivo uuid NOT NULL UNIQUE REFERENCES sgtca.arquivos_acervo(id) ON DELETE RESTRICT,
 estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','em_execucao','concluida','falhou','cancelada')),
 tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 3),
 proxima_tentativa_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 posse uuid, posse_ate timestamptz,
 criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT chk_tarefa_acervo_posse CHECK ((estado='em_execucao' AND posse IS NOT NULL AND posse_ate IS NOT NULL)
   OR (estado<>'em_execucao' AND posse IS NULL AND posse_ate IS NULL))
);
CREATE INDEX idx_tarefas_acervo_pendentes ON sgtca.tarefas_inspecao_acervo(proxima_tentativa_em,criada_em) WHERE estado='pendente';
CREATE UNIQUE INDEX uq_tarefa_acervo_execucao ON sgtca.tarefas_inspecao_acervo((true)) WHERE estado='em_execucao';

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['configuracao_arquivo_acervo','arquivos_acervo','tarefas_inspecao_acervo'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING(true) WITH CHECK(true)',t||'_owner',t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',t);
 END LOOP;
END $$;

-- 4. Integridade: identidade imutável, nada é apagado, configuração não some.
CREATE FUNCTION sgtca._arquivo_acervo_integridade() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_IMUTAVEL'; END IF;
 IF (NEW.id,NEW.id_item,NEW.requisicao,NEW.nome_original,NEW.tipo,NEW.tamanho,NEW.sha256,NEW.chave,NEW.enviado_por,NEW.criado_em)
    IS DISTINCT FROM (OLD.id,OLD.id_item,OLD.requisicao,OLD.nome_original,OLD.tipo,OLD.tamanho,OLD.sha256,OLD.chave,OLD.enviado_por,OLD.criado_em)
 THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_IMUTAVEL'; END IF;
 -- Estados finais não voltam; aprovado só pode virar substituído.
 IF OLD.estado IN ('reprovado','falhou','descartado','expirado','substituido') AND NEW.estado IS DISTINCT FROM OLD.estado
    OR OLD.estado='aprovado' AND NEW.estado NOT IN ('aprovado','substituido') THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_TRANSICAO_INVALIDA'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER arquivo_acervo_integridade BEFORE UPDATE OR DELETE ON sgtca.arquivos_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._arquivo_acervo_integridade();
CREATE TRIGGER arquivo_acervo_integridade_truncate BEFORE TRUNCATE ON sgtca.arquivos_acervo FOR EACH STATEMENT EXECUTE FUNCTION sgtca._arquivo_acervo_integridade();
CREATE FUNCTION sgtca._sem_remocao_acervo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'ARQUIVO_ACERVO_IMUTAVEL'; END $$;
CREATE TRIGGER tarefa_acervo_sem_remocao BEFORE DELETE ON sgtca.tarefas_inspecao_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._sem_remocao_acervo();
CREATE TRIGGER tarefa_acervo_sem_truncate BEFORE TRUNCATE ON sgtca.tarefas_inspecao_acervo FOR EACH STATEMENT EXECUTE FUNCTION sgtca._sem_remocao_acervo();
CREATE TRIGGER config_acervo_sem_remocao BEFORE DELETE ON sgtca.configuracao_arquivo_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._sem_remocao_acervo();
CREATE TRIGGER config_acervo_sem_truncate BEFORE TRUNCATE ON sgtca.configuracao_arquivo_acervo FOR EACH STATEMENT EXECUTE FUNCTION sgtca._sem_remocao_acervo();

-- O arquivo do item só muda por esta migração (aprovação na fila) e só enquanto rascunho.
CREATE FUNCTION sgtca._arquivo_item_acervo_guarda() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (NEW.chave_arquivo_privado,NEW.sha256_arquivo,NEW.tipo_arquivo,NEW.arquivo_inspecionado_em)
    IS DISTINCT FROM (OLD.chave_arquivo_privado,OLD.sha256_arquivo,OLD.tipo_arquivo,OLD.arquivo_inspecionado_em) THEN
  IF OLD.estado<>'rascunho' OR pg_catalog.current_setting('sgtca.arquivo_acervo_aprovacao',true) IS DISTINCT FROM 'sim' THEN
   RAISE EXCEPTION 'ACERVO_ARQUIVO_SOMENTE_PELA_INSPECAO'; END IF;
  IF NOT EXISTS(SELECT 1 FROM sgtca.arquivos_acervo a WHERE a.id_item=NEW.id AND a.estado='aprovado' AND a.chave=NEW.chave_arquivo_privado
    AND a.sha256=NEW.sha256_arquivo AND a.inspecionado_em=NEW.arquivo_inspecionado_em) OR NEW.tipo_arquivo IS DISTINCT FROM 'application/pdf' THEN
   RAISE EXCEPTION 'ACERVO_ARQUIVO_SOMENTE_PELA_INSPECAO'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER arquivo_item_acervo_guarda BEFORE UPDATE ON sgtca.itens_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._arquivo_item_acervo_guarda();

-- 5. Auxiliares.
CREATE FUNCTION sgtca._dto_arquivo_acervo(a sgtca.arquivos_acervo, p_atual text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',a.id,'id_item',a.id_item,'nome',a.nome_original,'tamanho',a.tamanho,'sha256',a.sha256,
  'estado',a.estado,'motivo',a.motivo,'criado_em',a.criado_em,'inspecionado_em',a.inspecionado_em,'atual',a.chave=p_atual) $$;

-- Trava o item (ordem: advisory do item -> item -> arquivo -> tarefa) e expira reservas vencidas.
CREATE FUNCTION sgtca._travar_item_acervo_054(p_item uuid,p_exigir_rascunho boolean) RETURNS sgtca.itens_acervo
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v sgtca.itens_acervo;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('acervo:'||p_item::text,0));
 SELECT * INTO v FROM sgtca.itens_acervo i WHERE i.id=p_item FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_ITEM_NAO_ENCONTRADO'; END IF;
 IF p_exigir_rascunho AND v.estado<>'rascunho' THEN RAISE EXCEPTION 'ACERVO_ITEM_NAO_EDITAVEL'; END IF;
 UPDATE sgtca.arquivos_acervo SET estado='expirado',motivo='reserva_expirada',atualizado_em=clock_timestamp()
  WHERE id_item=p_item AND estado='recebendo' AND expira_em<=clock_timestamp();
 RETURN v;
END $$;

-- 6. RPCs da catalogação (permissão repositorio.catalogo.gerenciar).
CREATE FUNCTION sgtca.reservar_arquivo_acervo(p_item uuid,p_requisicao uuid,p_nome text,p_tamanho bigint,p_sha256 text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_item sgtca.itens_acervo; v_a sgtca.arquivos_acervo; v_limite bigint; v_id uuid;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_item IS NULL OR p_requisicao IS NULL OR p_nome IS NULL OR p_tamanho IS NULL OR p_sha256 IS NULL
    OR char_length(p_nome) NOT BETWEEN 5 AND 200 OR p_nome !~* '\.pdf$' OR p_nome ~ '[\x00-\x1f\x7f/\\]'
    OR p_tamanho<1 OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_ENTRADA_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(p_item,true);
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.requisicao=p_requisicao;
 IF FOUND THEN
  IF v_a.id_item<>p_item OR v_a.enviado_por<>v_ator OR v_a.nome_original<>p_nome OR v_a.tamanho<>p_tamanho OR v_a.sha256<>p_sha256 THEN
   RAISE EXCEPTION 'ARQUIVO_ACERVO_REQUISICAO_CONFLITANTE'; END IF;
  RETURN sgtca._dto_arquivo_acervo(v_a,v_item.chave_arquivo_privado)||jsonb_build_object('chave',v_a.chave);
 END IF;
 SELECT c.limite_bytes INTO v_limite FROM sgtca.configuracao_arquivo_acervo c;
 IF p_tamanho>v_limite THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_GRANDE' USING DETAIL=v_limite::text; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.arquivos_acervo a WHERE a.id_item=p_item AND a.estado IN ('recebendo','quarentena')) THEN
  RAISE EXCEPTION 'ARQUIVO_ACERVO_EM_ANDAMENTO'; END IF;
 v_id:=pg_catalog.gen_random_uuid();
 INSERT INTO sgtca.arquivos_acervo(id,id_item,requisicao,nome_original,tamanho,sha256,chave,enviado_por,expira_em)
  VALUES(v_id,p_item,p_requisicao,p_nome,p_tamanho,p_sha256,p_item::text||'/'||v_id::text||'/original.pdf',v_ator,clock_timestamp()+interval '1 hour')
  RETURNING * INTO v_a;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.arquivo_reservado','item_acervo',p_item,jsonb_build_object('id_arquivo',v_a.id,'tamanho',p_tamanho));
 RETURN sgtca._dto_arquivo_acervo(v_a,v_item.chave_arquivo_privado)||jsonb_build_object('chave',v_a.chave);
END $$;

CREATE FUNCTION sgtca.concluir_recebimento_arquivo_acervo(p_item uuid,p_arquivo uuid,p_requisicao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_item sgtca.itens_acervo; v_a sgtca.arquivos_acervo;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_item IS NULL OR p_arquivo IS NULL OR p_requisicao IS NULL THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_ENTRADA_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(p_item,false);
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=p_arquivo AND a.id_item=p_item AND a.requisicao=p_requisicao FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_NAO_ENCONTRADO'; END IF;
 IF v_a.estado='recebendo' THEN
  IF v_item.estado<>'rascunho' THEN RAISE EXCEPTION 'ACERVO_ITEM_NAO_EDITAVEL'; END IF;
  UPDATE sgtca.arquivos_acervo SET estado='quarentena',atualizado_em=clock_timestamp() WHERE id=v_a.id RETURNING * INTO v_a;
  INSERT INTO sgtca.tarefas_inspecao_acervo(id_arquivo) VALUES(v_a.id);
  PERFORM sgtca._registrar_evento(v_ator,'acervo.arquivo_recebido','item_acervo',p_item,jsonb_build_object('id_arquivo',v_a.id));
 ELSIF v_a.estado NOT IN ('quarentena','aprovado','reprovado','falhou','substituido') THEN
  RAISE EXCEPTION 'ARQUIVO_ACERVO_ESTADO_INVALIDO';
 END IF;
 RETURN sgtca._dto_arquivo_acervo(v_a,v_item.chave_arquivo_privado);
END $$;

CREATE FUNCTION sgtca.descartar_arquivo_acervo(p_item uuid,p_arquivo uuid,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_item sgtca.itens_acervo; v_a sgtca.arquivos_acervo; v_t sgtca.tarefas_inspecao_acervo;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_item IS NULL OR p_arquivo IS NULL OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN
  RAISE EXCEPTION 'ARQUIVO_ACERVO_ENTRADA_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(p_item,false);
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=p_arquivo AND a.id_item=p_item FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_NAO_ENCONTRADO'; END IF;
 IF v_a.estado NOT IN ('recebendo','quarentena') THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_ESTADO_INVALIDO'; END IF;
 SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id_arquivo=v_a.id FOR UPDATE;
 IF FOUND AND v_t.estado='em_execucao' THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_EM_INSPECAO'; END IF;
 IF FOUND THEN UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',atualizada_em=clock_timestamp() WHERE id=v_t.id; END IF;
 UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='descartado_catalogacao',atualizado_em=clock_timestamp() WHERE id=v_a.id RETURNING * INTO v_a;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.arquivo_descartado','item_acervo',p_item,
  jsonb_build_object('id_arquivo',v_a.id,'motivo',btrim(p_motivo)));
 RETURN sgtca._dto_arquivo_acervo(v_a,v_item.chave_arquivo_privado);
END $$;

CREATE FUNCTION sgtca.listar_arquivos_acervo(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item sgtca.itens_acervo; v_lista jsonb; v_limite bigint;
BEGIN
 PERFORM sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_item IS NULL THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_ENTRADA_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(p_item,false);
 SELECT COALESCE(jsonb_agg(sgtca._dto_arquivo_acervo(a,v_item.chave_arquivo_privado) ORDER BY a.criado_em DESC,a.id),'[]'::jsonb) INTO v_lista
  FROM (SELECT * FROM sgtca.arquivos_acervo x WHERE x.id_item=p_item ORDER BY x.criado_em DESC,x.id LIMIT 20) a;
 SELECT c.limite_bytes INTO v_limite FROM sgtca.configuracao_arquivo_acervo c;
 RETURN jsonb_build_object('id_item',p_item,'estado_item',v_item.estado,'limite_bytes',v_limite,
  'arquivo_inspecionado_em',v_item.arquivo_inspecionado_em,'arquivos',v_lista);
END $$;

-- 7. RPCs do worker (mesmo formato de linha da v3 da fila de projetos: id_versao NULL, id_tentativa = id do arquivo).
CREATE FUNCTION sgtca.reivindicar_inspecao_acervo()
RETURNS TABLE(id_tarefa uuid,id_versao uuid,id_tentativa uuid,chave_original text,tipo_original text,tamanho_original bigint,
 sha256_original text,tentativa integer,posse uuid,posse_ate timestamptz,prazo_execucao timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c record; v_item sgtca.itens_acervo; v_a sgtca.arquivos_acervo; v_t sgtca.tarefas_inspecao_acervo; v_agora timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(746239010201::bigint);
 -- Posses vencidas: volta para pendente ou falha definitiva após 3 tentativas.
 FOR c IN SELECT t.id,a.id_item FROM sgtca.tarefas_inspecao_acervo t JOIN sgtca.arquivos_acervo a ON a.id=t.id_arquivo
   WHERE t.estado='em_execucao' AND t.posse_ate<=clock_timestamp() ORDER BY t.id LOOP
  v_item:=sgtca._travar_item_acervo_054(c.id_item,false);
  SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id=c.id FOR UPDATE;
  IF v_t.estado<>'em_execucao' THEN CONTINUE; END IF;
  IF v_t.tentativas>=3 THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='falhou',posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE id=c.id;
   UPDATE sgtca.arquivos_acervo SET estado='falhou',motivo='tentativas_esgotadas',atualizado_em=clock_timestamp() WHERE id=v_t.id_arquivo AND estado='quarentena';
  ELSE
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='pendente',posse=NULL,posse_ate=NULL,atualizada_em=clock_timestamp() WHERE id=c.id;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_acervo t WHERE t.estado='em_execucao') THEN RETURN; END IF;
 FOR c IN SELECT t.id,a.id_item FROM sgtca.tarefas_inspecao_acervo t JOIN sgtca.arquivos_acervo a ON a.id=t.id_arquivo
   WHERE t.estado='pendente' AND t.tentativas<3 AND t.proxima_tentativa_em<=clock_timestamp()
   ORDER BY t.proxima_tentativa_em,t.criada_em,t.id LOOP
  v_item:=sgtca._travar_item_acervo_054(c.id_item,false);
  SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id=c.id FOR UPDATE;
  IF v_t.estado<>'pendente' THEN CONTINUE; END IF;
  SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=v_t.id_arquivo FOR UPDATE;
  IF v_a.estado<>'quarentena' THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',atualizada_em=clock_timestamp() WHERE id=v_t.id; CONTINUE;
  END IF;
  IF v_item.estado<>'rascunho' THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',atualizada_em=clock_timestamp() WHERE id=v_t.id;
   UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='item_nao_editavel',atualizado_em=clock_timestamp() WHERE id=v_a.id;
   CONTINUE;
  END IF;
  v_agora:=clock_timestamp();
  UPDATE sgtca.tarefas_inspecao_acervo SET estado='em_execucao',tentativas=tentativas+1,posse=pg_catalog.gen_random_uuid(),
   posse_ate=v_agora+interval '2 minutes',atualizada_em=v_agora WHERE id=v_t.id RETURNING * INTO v_t;
  RETURN QUERY SELECT v_t.id,NULL::uuid,v_a.id,v_a.chave,v_a.tipo,v_a.tamanho,v_a.sha256,v_t.tentativas,v_t.posse,v_t.posse_ate,v_t.posse_ate;
  RETURN;
 END LOOP;
END $$;

CREATE FUNCTION sgtca.concluir_inspecao_acervo(p_id_tarefa uuid,p_posse uuid,p_resultado text,p_sha256_observado text,
 p_ferramenta text,p_versao_ferramenta text,p_evidencia jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item_id uuid; v_item sgtca.itens_acervo; v_t sgtca.tarefas_inspecao_acervo; v_a sgtca.arquivos_acervo; v_motivo text; v_agora timestamptz;
BEGIN
 IF p_id_tarefa IS NULL OR p_posse IS NULL OR p_resultado NOT IN ('limpo','rejeitado','falha_transitoria')
    OR p_ferramenta IS NULL OR p_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._ -]{1,79}$'
    OR p_versao_ferramenta IS NULL OR p_versao_ferramenta !~ '^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$'
    OR p_evidencia IS NULL OR jsonb_typeof(p_evidencia)<>'object' OR octet_length(p_evidencia::text)>1024
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_evidencia) k WHERE k NOT IN ('estrutura_pdf','antimalware','motivo'))
    OR (p_sha256_observado IS NOT NULL AND p_sha256_observado !~ '^[0-9a-f]{64}$') THEN RAISE EXCEPTION 'INSPECAO_ACERVO_INVALIDA'; END IF;
 v_motivo:=p_evidencia->>'motivo';
 IF p_resultado='limpo' AND (p_sha256_observado IS NULL OR p_evidencia->'estrutura_pdf' IS DISTINCT FROM 'true'::jsonb OR p_evidencia->>'antimalware' IS DISTINCT FROM 'limpo' OR v_motivo IS NOT NULL)
    OR p_resultado='rejeitado' AND v_motivo NOT IN ('estrutura_invalida','malware','hash_divergente','tipo_invalido','conteudo_ativo','limite_documento')
    OR p_resultado='falha_transitoria' AND v_motivo NOT IN ('scanner_indisponivel','timeout','erro_leitura','erro_interno')
    OR (p_resultado<>'limpo' AND v_motivo IS NULL) THEN RAISE EXCEPTION 'INSPECAO_ACERVO_INVALIDA'; END IF;
 SELECT a.id_item INTO v_item_id FROM sgtca.tarefas_inspecao_acervo t JOIN sgtca.arquivos_acervo a ON a.id=t.id_arquivo WHERE t.id=p_id_tarefa;
 IF NOT FOUND THEN RAISE EXCEPTION 'TAREFA_ACERVO_POSSE_INVALIDA'; END IF;
 v_item:=sgtca._travar_item_acervo_054(v_item_id,false);
 SELECT * INTO v_t FROM sgtca.tarefas_inspecao_acervo t WHERE t.id=p_id_tarefa FOR UPDATE;
 IF v_t.estado<>'em_execucao' OR v_t.posse IS DISTINCT FROM p_posse OR v_t.posse_ate<=clock_timestamp() THEN
  RAISE EXCEPTION 'TAREFA_ACERVO_POSSE_INVALIDA'; END IF;
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=v_t.id_arquivo FOR UPDATE;
 IF v_a.estado<>'quarentena' THEN RAISE EXCEPTION 'TAREFA_ACERVO_POSSE_INVALIDA'; END IF;
 v_agora:=clock_timestamp();
 IF p_resultado='limpo' AND p_sha256_observado<>v_a.sha256 THEN RAISE EXCEPTION 'INSPECAO_ACERVO_HASH_DIVERGENTE'; END IF;
 IF p_resultado='limpo' AND v_item.estado<>'rascunho' THEN
  -- Item deixou de ser rascunho durante a inspeção: o arquivo não é vinculado.
  UPDATE sgtca.tarefas_inspecao_acervo SET estado='cancelada',posse=NULL,posse_ate=NULL,atualizada_em=v_agora WHERE id=v_t.id;
  UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='item_nao_editavel',atualizado_em=v_agora WHERE id=v_a.id;
  RETURN 'descartado';
 END IF;
 IF p_resultado='falha_transitoria' THEN
  IF v_t.tentativas>=3 THEN
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='falhou',posse=NULL,posse_ate=NULL,atualizada_em=v_agora WHERE id=v_t.id;
   UPDATE sgtca.arquivos_acervo SET estado='falhou',motivo=v_motivo,ferramenta=p_ferramenta,versao_ferramenta=p_versao_ferramenta,
    evidencia=p_evidencia,atualizado_em=v_agora WHERE id=v_a.id;
  ELSE
   UPDATE sgtca.tarefas_inspecao_acervo SET estado='pendente',posse=NULL,posse_ate=NULL,
    proxima_tentativa_em=v_agora+make_interval(mins=>v_t.tentativas),atualizada_em=v_agora WHERE id=v_t.id;
  END IF;
  RETURN p_resultado;
 END IF;
 UPDATE sgtca.tarefas_inspecao_acervo SET estado='concluida',posse=NULL,posse_ate=NULL,atualizada_em=v_agora WHERE id=v_t.id;
 IF p_resultado='rejeitado' THEN
  UPDATE sgtca.arquivos_acervo SET estado='reprovado',motivo=v_motivo,inspecionado_em=v_agora,ferramenta=p_ferramenta,
   versao_ferramenta=p_versao_ferramenta,evidencia=p_evidencia,atualizado_em=v_agora WHERE id=v_a.id;
  RETURN p_resultado;
 END IF;
 UPDATE sgtca.arquivos_acervo SET estado='substituido',motivo='substituido_por_novo',atualizado_em=v_agora
  WHERE id_item=v_item.id AND estado='aprovado';
 UPDATE sgtca.arquivos_acervo SET estado='aprovado',motivo=NULL,inspecionado_em=v_agora,ferramenta=p_ferramenta,
  versao_ferramenta=p_versao_ferramenta,evidencia=p_evidencia,atualizado_em=v_agora WHERE id=v_a.id RETURNING * INTO v_a;
 PERFORM pg_catalog.set_config('sgtca.arquivo_acervo_aprovacao','sim',true);
 UPDATE sgtca.itens_acervo SET chave_arquivo_privado=v_a.chave,sha256_arquivo=v_a.sha256,tipo_arquivo='application/pdf',
  arquivo_inspecionado_em=v_agora,atualizado_em=v_agora WHERE id=v_item.id;
 PERFORM pg_catalog.set_config('sgtca.arquivo_acervo_aprovacao','',true);
 RETURN p_resultado;
END $$;

-- 8. Propriedade e privilégios mínimos.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure::text AS assinatura,p.proname FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace
   AND p.proname IN ('_arquivo_acervo_integridade','_sem_remocao_acervo','_arquivo_item_acervo_guarda','_dto_arquivo_acervo',
    '_travar_item_acervo_054','reservar_arquivo_acervo','concluir_recebimento_arquivo_acervo','descartar_arquivo_acervo',
    'listar_arquivos_acervo','reivindicar_inspecao_acervo','concluir_inspecao_acervo') LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f.assinatura);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f.assinatura);
  IF f.proname IN ('reservar_arquivo_acervo','concluir_recebimento_arquivo_acervo','descartar_arquivo_acervo','listar_arquivos_acervo') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f.assinatura);
  ELSIF f.proname IN ('reivindicar_inspecao_acervo','concluir_inspecao_acervo') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_document_worker',f.assinatura);
  END IF;
 END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE ON sgtca.arquivos_acervo,sgtca.tarefas_inspecao_acervo TO sgtca_owner;
GRANT SELECT,UPDATE ON sgtca.configuracao_arquivo_acervo TO sgtca_owner;

DO $$ DECLARE v text[]; BEGIN
 SELECT array_agg(c.relname||':'||r) INTO v FROM pg_class c, unnest(ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) r
  WHERE c.relnamespace='sgtca'::regnamespace AND c.relname IN ('configuracao_arquivo_acervo','arquivos_acervo','tarefas_inspecao_acervo')
   AND (has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'));
 IF v IS NOT NULL THEN RAISE EXCEPTION 'SGTCA_054_PRIVILEGIO_INDEVIDO' USING DETAIL=array_to_string(v,','); END IF;
END $$;
COMMIT;
