-- F1-J (tarefa 1.13): lista de conferência antes do envio da versão.
-- Desenho (17/11/2026):
--  * a coordenação que já gerencia a campanha (campanhas.gerenciar no escopo ciclo/campanha, campanha não legada)
--    define até 8 itens por campanha, cada um com 3 a 120 caracteres, em ordem;
--  * editar o texto de um item troca o item por outro com id novo na mesma posição: quem marcou a versão antiga do
--    texto precisa marcar de novo (o servidor recusa ids que não existem mais);
--  * ao confirmar uma preparação como versão oficial, o aluno envia os ids que marcou; o servidor exige exatamente
--    todos os itens atuais da campanha do projeto, grava um registro por item (texto e ordem copiados) ligado à versão
--    criada, com o instante da confirmação, na MESMA transação da confirmação;
--  * campanha sem itens (e projeto sem campanha) = comportamento anterior, sem lista e sem registro;
--  * a confirmação antiga (4 argumentos) é substituída por CREATE OR REPLACE e passa a delegar à nova com lista vazia:
--    continua igual quando não há itens e recusa quando há (ninguém contorna a lista chamando a RPC antiga).
--    O corpo da confirmação (_acao_tentativa_045, versão da 051) NÃO é copiado nem alterado: a nova função só confere a
--    lista antes e grava o registro depois de chamá-lo.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._acao_tentativa_045(uuid,uuid,uuid,integer,text)') IS NULL
 OR to_regprocedure('sgtca._projeto_tentativa_045(uuid,boolean)') IS NULL
 OR to_regprocedure('sgtca.confirmar_tentativa_documento(uuid,uuid,uuid,integer)') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._possui_permissao_projeto_contextual(uuid,text,uuid)') IS NULL
 OR to_regprocedure('sgtca.autorizar_previa_tentativa_v2(uuid,uuid)') IS NULL
 OR to_regclass('sgtca.operacoes_tentativa_documento') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- dados
CREATE TABLE sgtca.itens_conferencia_campanha (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 ordem smallint NOT NULL CHECK (ordem BETWEEN 1 AND 8),           -- 1..8 e única por campanha => no máximo 8 itens
 texto text NOT NULL CHECK (char_length(texto) BETWEEN 3 AND 120 AND texto=btrim(texto) AND texto !~ '[[:cntrl:]]'),
 criado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT uq_item_conferencia_ordem UNIQUE (id_campanha,ordem) DEFERRABLE INITIALLY DEFERRED
);

-- Registro por versão: o que o aluno marcou e quando. Sem FK para o item (o item pode ser editado/removido depois);
-- texto e ordem ficam copiados como estavam no momento da confirmação. Append-only.
CREATE TABLE sgtca.conferencias_versao (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_versao uuid NOT NULL REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 id_item uuid NOT NULL,
 ordem smallint NOT NULL CHECK (ordem BETWEEN 1 AND 8),
 texto text NOT NULL CHECK (char_length(texto) BETWEEN 3 AND 120),
 marcado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT uq_conferencia_versao_item UNIQUE (id_versao,id_item)
);
CREATE INDEX idx_conferencias_versao_projeto ON sgtca.conferencias_versao(id_projeto,id_versao);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['itens_conferencia_campanha','conferencias_versao'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING(true) WITH CHECK(true)', t||'_owner', t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', t);
 END LOOP;
END $$;

CREATE FUNCTION sgtca._conferencias_imutavel_075() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'CONFERENCIA_REGISTRO_IMUTAVEL'; END $$;
CREATE TRIGGER conferencias_versao_append_only BEFORE UPDATE OR DELETE ON sgtca.conferencias_versao
 FOR EACH ROW EXECUTE FUNCTION sgtca._conferencias_imutavel_075();
CREATE TRIGGER conferencias_versao_sem_truncate BEFORE TRUNCATE ON sgtca.conferencias_versao
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._conferencias_imutavel_075();
CREATE TRIGGER itens_conferencia_sem_truncate BEFORE TRUNCATE ON sgtca.itens_conferencia_campanha
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._conferencias_imutavel_075();

-- ---------------------------------------------------------------- utilitários
-- Trava da lista de uma campanha: exclusiva para quem edita, compartilhada para quem confirma.
CREATE FUNCTION sgtca._trava_conferencia_075(p_campanha uuid,p_exclusiva boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_exclusiva THEN PERFORM pg_advisory_xact_lock(hashtextextended('sgtca.conferencia:'||p_campanha::text,0));
 ELSE PERFORM pg_advisory_xact_lock_shared(hashtextextended('sgtca.conferencia:'||p_campanha::text,0)); END IF;
END $$;

CREATE FUNCTION sgtca._texto_conferencia_075(p text) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text;
BEGIN
 IF p IS NULL OR p ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN RAISE EXCEPTION 'CONFERENCIA_TEXTO_INVALIDO'; END IF;
 v := btrim(regexp_replace(p,'[[:space:]]+',' ','g'));
 IF char_length(v) NOT BETWEEN 3 AND 120 THEN RAISE EXCEPTION 'CONFERENCIA_TEXTO_INVALIDO'; END IF;
 RETURN v;
END $$;

-- Mesma porta da administração de campanha (009/065): ator ativo, campanha não legada, campanhas.gerenciar no escopo.
CREATE FUNCTION sgtca._exigir_gestao_conferencia_075(p_campanha uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 IF sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 RETURN v_ator;
END $$;

CREATE FUNCTION sgtca._lista_conferencia_json_075(p_campanha uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id_campanha',p_campanha,'limite',8,'tamanho_maximo',120,
  'itens',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'ordem',i.ordem,'texto',i.texto) ORDER BY i.ordem)
   FROM sgtca.itens_conferencia_campanha i WHERE i.id_campanha=p_campanha),'[]'::jsonb))
$$;

-- Campanha do projeto (vínculo canônico projeto -> inscrição -> campanha). NULL para projeto sem inscrição.
CREATE FUNCTION sgtca._campanha_projeto_075(p_projeto uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT i.id_campanha FROM public.projetos_tca p JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha WHERE p.id=p_projeto
$$;

-- ---------------------------------------------------------------- coordenação
CREATE FUNCTION sgtca.listar_conferencia_campanha(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgtca._exigir_gestao_conferencia_075(p_campanha);
 RETURN sgtca._lista_conferencia_json_075(p_campanha);
END $$;

CREATE FUNCTION sgtca.criar_item_conferencia(p_campanha uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_texto text; v_n integer; v_id uuid;
BEGIN
 v_ator := sgtca._exigir_gestao_conferencia_075(p_campanha);
 v_texto := sgtca._texto_conferencia_075(p_texto);
 PERFORM sgtca._trava_conferencia_075(p_campanha,true);
 SELECT count(*) INTO v_n FROM sgtca.itens_conferencia_campanha WHERE id_campanha=p_campanha;
 IF v_n>=8 THEN RAISE EXCEPTION 'CONFERENCIA_LIMITE'; END IF;
 INSERT INTO sgtca.itens_conferencia_campanha(id_campanha,ordem,texto,criado_por) VALUES(p_campanha,v_n+1,v_texto,v_ator) RETURNING id INTO v_id;
 PERFORM sgtca._registrar_evento(v_ator,'conferencia.item_criado','campanha',p_campanha,jsonb_build_object('id_item',v_id,'ordem',v_n+1));
 RETURN sgtca._lista_conferencia_json_075(p_campanha);
END $$;

-- Editar = substituir por item novo (id novo) na mesma posição: marcações feitas sobre o texto antigo deixam de valer.
CREATE FUNCTION sgtca.alterar_item_conferencia(p_campanha uuid,p_item uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_texto text; v_old sgtca.itens_conferencia_campanha; v_id uuid;
BEGIN
 v_ator := sgtca._exigir_gestao_conferencia_075(p_campanha);
 v_texto := sgtca._texto_conferencia_075(p_texto);
 PERFORM sgtca._trava_conferencia_075(p_campanha,true);
 SELECT * INTO v_old FROM sgtca.itens_conferencia_campanha WHERE id=p_item AND id_campanha=p_campanha FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONFERENCIA_ITEM_NAO_ENCONTRADO'; END IF;
 IF v_old.texto=v_texto THEN RETURN sgtca._lista_conferencia_json_075(p_campanha); END IF;
 DELETE FROM sgtca.itens_conferencia_campanha WHERE id=v_old.id;
 INSERT INTO sgtca.itens_conferencia_campanha(id_campanha,ordem,texto,criado_por) VALUES(p_campanha,v_old.ordem,v_texto,v_ator) RETURNING id INTO v_id;
 PERFORM sgtca._registrar_evento(v_ator,'conferencia.item_alterado','campanha',p_campanha,
  jsonb_build_object('id_item_anterior',v_old.id,'id_item',v_id,'ordem',v_old.ordem));
 RETURN sgtca._lista_conferencia_json_075(p_campanha);
END $$;

CREATE FUNCTION sgtca.remover_item_conferencia(p_campanha uuid,p_item uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_old sgtca.itens_conferencia_campanha;
BEGIN
 v_ator := sgtca._exigir_gestao_conferencia_075(p_campanha);
 PERFORM sgtca._trava_conferencia_075(p_campanha,true);
 SELECT * INTO v_old FROM sgtca.itens_conferencia_campanha WHERE id=p_item AND id_campanha=p_campanha FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONFERENCIA_ITEM_NAO_ENCONTRADO'; END IF;
 DELETE FROM sgtca.itens_conferencia_campanha WHERE id=v_old.id;
 UPDATE sgtca.itens_conferencia_campanha SET ordem=ordem-1 WHERE id_campanha=p_campanha AND ordem>v_old.ordem;
 PERFORM sgtca._registrar_evento(v_ator,'conferencia.item_removido','campanha',p_campanha,jsonb_build_object('id_item',v_old.id,'ordem',v_old.ordem));
 RETURN sgtca._lista_conferencia_json_075(p_campanha);
END $$;

-- Reordenar: recebe TODOS os ids na nova ordem; qualquer diferença com a lista atual é recusada (lista mudou).
CREATE FUNCTION sgtca.ordenar_itens_conferencia(p_campanha uuid,p_itens uuid[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_atuais uuid[];
BEGIN
 v_ator := sgtca._exigir_gestao_conferencia_075(p_campanha);
 IF p_itens IS NULL OR cardinality(p_itens)>8 OR array_position(p_itens,NULL) IS NOT NULL
  OR (SELECT count(DISTINCT x) FROM unnest(p_itens) x)<>cardinality(p_itens) THEN RAISE EXCEPTION 'CONFERENCIA_ORDEM_INVALIDA'; END IF;
 PERFORM sgtca._trava_conferencia_075(p_campanha,true);
 SELECT COALESCE(array_agg(id),'{}') INTO v_atuais FROM sgtca.itens_conferencia_campanha WHERE id_campanha=p_campanha;
 IF NOT (v_atuais @> p_itens AND p_itens @> v_atuais) OR cardinality(v_atuais)<>cardinality(p_itens) THEN
  RAISE EXCEPTION 'CONFERENCIA_LISTA_MUDOU'; END IF;
 UPDATE sgtca.itens_conferencia_campanha SET ordem=array_position(p_itens,id) WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'conferencia.itens_reordenados','campanha',p_campanha,jsonb_build_object('itens',cardinality(p_itens)));
 RETURN sgtca._lista_conferencia_json_075(p_campanha);
END $$;

-- ---------------------------------------------------------------- aluno
-- Lista que o aluno precisa marcar para o SEU projeto. Mesma permissão das preparações (projeto.proprio.acessar).
CREATE FUNCTION sgtca.lista_conferencia_projeto(p_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_camp uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_projeto IS NULL OR sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'TENTATIVA_ACESSO_NEGADO'; END IF;
 v_camp := sgtca._campanha_projeto_075(p_projeto);
 RETURN jsonb_build_object('id_projeto',p_projeto,'itens',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'ordem',i.ordem,'texto',i.texto) ORDER BY i.ordem)
   FROM sgtca.itens_conferencia_campanha i WHERE v_camp IS NOT NULL AND i.id_campanha=v_camp),'[]'::jsonb));
END $$;

-- Confirmação com lista: confere, delega à confirmação existente (inalterada) e grava o registro na mesma transação.
CREATE FUNCTION sgtca.confirmar_tentativa_conferida(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer,p_itens uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; v_camp uuid; v_marcados uuid[] := COALESCE(p_itens,'{}'::uuid[]); v_atuais uuid[]; r jsonb; v_versao uuid;
BEGIN
 -- Mesma autorização e mesmas travas da confirmação (ator, mutex global, projeto, contexto); recusa aluno de outro
 -- projeto, orientador, avaliador e conta sem permissão antes de olhar a lista.
 a := sgtca._projeto_tentativa_045(p_projeto);
 -- Repetição da mesma requisição já gravada: a confirmação existente decide (replay/conflito), sem nova conferência.
 IF p_requisicao IS NOT NULL AND EXISTS(SELECT 1 FROM sgtca.operacoes_tentativa_documento o WHERE o.id_ator=a AND o.requisicao=p_requisicao) THEN
  RETURN sgtca._acao_tentativa_045(p_projeto,p_tentativa,p_requisicao,p_esperada,'confirmar');
 END IF;
 IF cardinality(v_marcados)>8 OR array_position(v_marcados,NULL) IS NOT NULL
  OR (SELECT count(DISTINCT x) FROM unnest(v_marcados) x)<>cardinality(v_marcados) THEN RAISE EXCEPTION 'CONFERENCIA_INVALIDA'; END IF;
 v_camp := sgtca._campanha_projeto_075(p_projeto);
 IF v_camp IS NOT NULL THEN PERFORM sgtca._trava_conferencia_075(v_camp,false); END IF;
 SELECT COALESCE(array_agg(i.id ORDER BY i.ordem),'{}') INTO v_atuais FROM sgtca.itens_conferencia_campanha i
  WHERE v_camp IS NOT NULL AND i.id_campanha=v_camp;
 IF NOT (v_atuais @> v_marcados) THEN RAISE EXCEPTION 'CONFERENCIA_DESATUALIZADA'; END IF;   -- marcou item que não existe mais
 IF NOT (v_marcados @> v_atuais) THEN RAISE EXCEPTION 'CONFERENCIA_INCOMPLETA'; END IF;      -- faltou marcar algum
 r := sgtca._acao_tentativa_045(p_projeto,p_tentativa,p_requisicao,p_esperada,'confirmar');
 IF cardinality(v_atuais)>0 AND (r->>'replay')::boolean IS FALSE THEN
  v_versao := (r->'tentativa'->'versao_confirmada'->>'id')::uuid;
  IF v_versao IS NULL THEN RAISE EXCEPTION 'TENTATIVA_BLOQUEADA'; END IF;
  INSERT INTO sgtca.conferencias_versao(id_versao,id_projeto,id_campanha,id_aluno,id_item,ordem,texto,marcado_em)
   SELECT v_versao,p_projeto,v_camp,a,i.id,i.ordem,i.texto,clock_timestamp()
   FROM sgtca.itens_conferencia_campanha i WHERE i.id_campanha=v_camp;
  PERFORM sgtca._registrar_evento(a,'documento.conferencia_registrada','versao_projeto',v_versao,
   jsonb_build_object('id_projeto',p_projeto,'id_campanha',v_camp,'itens',cardinality(v_atuais)));
 END IF;
 RETURN r;
END $$;

-- A confirmação antiga (mesma assinatura, mesmo dono, mesmas permissões) passa pela lista com nada marcado:
-- sem itens, idêntica ao que era; com itens, recusa CONFERENCIA_INCOMPLETA.
CREATE OR REPLACE FUNCTION sgtca.confirmar_tentativa_documento(p_projeto uuid,p_tentativa uuid,p_requisicao uuid,p_esperada integer) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT sgtca.confirmar_tentativa_conferida(p_projeto,p_tentativa,p_requisicao,p_esperada,NULL::uuid[]) $$;

-- ---------------------------------------------------------------- donos e grants
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._conferencias_imutavel_075()','sgtca._trava_conferencia_075(uuid,boolean)','sgtca._texto_conferencia_075(text)',
  'sgtca._exigir_gestao_conferencia_075(uuid)','sgtca._lista_conferencia_json_075(uuid)','sgtca._campanha_projeto_075(uuid)',
  'sgtca.listar_conferencia_campanha(uuid)','sgtca.criar_item_conferencia(uuid,text)','sgtca.alterar_item_conferencia(uuid,uuid,text)',
  'sgtca.remover_item_conferencia(uuid,uuid)','sgtca.ordenar_itens_conferencia(uuid,uuid[])','sgtca.lista_conferencia_projeto(uuid)',
  'sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[])','sgtca.confirmar_tentativa_documento(uuid,uuid,uuid,integer)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_conferencia_campanha(uuid), sgtca.criar_item_conferencia(uuid,text),
 sgtca.alterar_item_conferencia(uuid,uuid,text), sgtca.remover_item_conferencia(uuid,uuid), sgtca.ordenar_itens_conferencia(uuid,uuid[]),
 sgtca.lista_conferencia_projeto(uuid), sgtca.confirmar_tentativa_conferida(uuid,uuid,uuid,integer,uuid[]),
 sgtca.confirmar_tentativa_documento(uuid,uuid,uuid,integer)
 TO sgtca_api;

COMMENT ON TABLE sgtca.itens_conferencia_campanha IS '075: lista de conferência por campanha (até 8 itens, 3 a 120 caracteres). Editar troca o id.';
COMMENT ON TABLE sgtca.conferencias_versao IS '075: itens marcados pelo aluno em cada versão oficial confirmada (cópia do texto, instante da confirmação). Append-only.';

COMMIT;
