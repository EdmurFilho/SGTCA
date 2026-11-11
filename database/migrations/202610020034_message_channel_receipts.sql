-- M01, implementação local autorizada em docs/PROPOSTA_CONCLUSAO_SISTEMA.md:
-- seção 3 item 3: mensagens completas, paginação e cursor efetivamente visto;
-- seção 4: implementação/homologação locais, migrações novas preservando dados.
-- Apenas arquivo de migração: não executado aqui. Sem leitores novos/F03/remoto.
BEGIN;
LOCK TABLE public.mensagens_projeto IN ACCESS EXCLUSIVE MODE;
ALTER TABLE public.mensagens_projeto ADD COLUMN ordem_canal bigint;
WITH ordered AS(SELECT id,row_number() OVER(PARTITION BY id_projeto ORDER BY criado_em,id) n FROM public.mensagens_projeto)
UPDATE public.mensagens_projeto m SET ordem_canal=o.n FROM ordered o WHERE o.id=m.id;
ALTER TABLE public.mensagens_projeto ALTER COLUMN ordem_canal SET NOT NULL;
ALTER TABLE public.mensagens_projeto ADD CONSTRAINT uq_mensagem_canal_ordem UNIQUE(id_projeto,ordem_canal);
ALTER TABLE public.mensagens_projeto ADD CONSTRAINT uq_mensagem_canal_id UNIQUE(id_projeto,id);
ALTER TABLE public.mensagens_projeto ADD CONSTRAINT chk_mensagem_canal_ordem CHECK(ordem_canal>0);
CREATE TABLE sgtca.contadores_canal(
 id_projeto uuid PRIMARY KEY REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 ultima_ordem bigint NOT NULL CHECK(ultima_ordem>0)
);
INSERT INTO sgtca.contadores_canal SELECT id_projeto,max(ordem_canal) FROM public.mensagens_projeto GROUP BY id_projeto;
CREATE TABLE sgtca.recibos_mensagens_canal(
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_usuario uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 id_mensagem uuid NOT NULL,
 retornada_em timestamptz NOT NULL DEFAULT clock_timestamp(),lida_em timestamptz,
 PRIMARY KEY(id_projeto,id_usuario,id_mensagem),
 FOREIGN KEY(id_projeto,id_mensagem) REFERENCES public.mensagens_projeto(id_projeto,id) ON DELETE RESTRICT,
 CHECK(lida_em IS NULL OR lida_em>=retornada_em)
);
CREATE TABLE sgtca.watermarks_canal(
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_usuario uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 id_mensagem uuid NOT NULL,
 PRIMARY KEY(id_projeto,id_usuario),
 FOREIGN KEY(id_projeto,id_usuario,id_mensagem) REFERENCES sgtca.recibos_mensagens_canal(id_projeto,id_usuario,id_mensagem) ON DELETE RESTRICT
);
ALTER TABLE sgtca.contadores_canal OWNER TO sgtca_owner;
ALTER TABLE sgtca.recibos_mensagens_canal OWNER TO sgtca_owner;
ALTER TABLE sgtca.watermarks_canal OWNER TO sgtca_owner;
ALTER TABLE sgtca.contadores_canal ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.contadores_canal FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.recibos_mensagens_canal ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.recibos_mensagens_canal FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.watermarks_canal ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.watermarks_canal FORCE ROW LEVEL SECURITY;
CREATE POLICY contador_owner ON sgtca.contadores_canal TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY recibo_owner ON sgtca.recibos_mensagens_canal TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY watermark_owner ON sgtca.watermarks_canal TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.contadores_canal,sgtca.recibos_mensagens_canal,sgtca.watermarks_canal FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
GRANT SELECT ON public.mensagens_projeto TO sgtca_owner;
CREATE POLICY sgtca_owner_mensagens_leitura ON public.mensagens_projeto FOR SELECT TO sgtca_owner USING(true);

-- Helper de sequência, não autoriza leitores/escritores. Todo INSERT serializa
-- antes de atribuir ordem; UPDATE de cursor e DELETE não podem quebrar recibos.
CREATE FUNCTION sgtca._atribuir_ordem_canal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CANAL_MENSAGEM_IMUTAVEL';END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.ordem_canal IS DISTINCT FROM OLD.ordem_canal OR NEW.id IS DISTINCT FROM OLD.id
   OR NEW.id_projeto IS DISTINCT FROM OLD.id_projeto OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
   RAISE EXCEPTION 'CANAL_MENSAGEM_IMUTAVEL';END IF;RETURN NEW;
 END IF;
 IF NEW.id_projeto IS NULL THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.id_projeto::text,0));
 INSERT INTO sgtca.contadores_canal(id_projeto,ultima_ordem) VALUES(NEW.id_projeto,1)
 ON CONFLICT(id_projeto) DO UPDATE SET ultima_ordem=sgtca.contadores_canal.ultima_ordem+1
 RETURNING ultima_ordem INTO NEW.ordem_canal;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._atribuir_ordem_canal() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._atribuir_ordem_canal() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER mensagem_ordem_canal BEFORE INSERT OR UPDATE OR DELETE ON public.mensagens_projeto FOR EACH ROW EXECUTE FUNCTION sgtca._atribuir_ordem_canal();

-- Normaliza o lock do envio legado e verifica replay antes de alocar outra ordem.
-- Privilégios legados residuais não concedem acesso aos recibos; migração F02 futura.
CREATE OR REPLACE FUNCTION public.enviar_mensagem_projeto(
 p_id uuid,p_id_projeto uuid,p_id_versao uuid,p_id_ator uuid,p_requisicao_cliente uuid,p_conteudo text
) RETURNS public.mensagens_projeto LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto public.projetos_tca%ROWTYPE;v_funcao public.funcao_usuario;v_destinatario uuid;v_resultado public.mensagens_projeto%ROWTYPE;
BEGIN
 SELECT funcao INTO v_funcao FROM public.usuarios WHERE id=p_id_ator AND ativo IS TRUE AND funcao IN('aluno','professor') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO';END IF;
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:mensagem:requisicao:'||p_id_ator::text||':'||p_requisicao_cliente::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT * INTO v_projeto FROM public.projetos_tca WHERE id=p_id_projeto FOR SHARE;
 IF NOT FOUND OR ((v_funcao='aluno' AND v_projeto.id_aluno=p_id_ator)
  OR(v_funcao='professor' AND v_projeto.id_professor=p_id_ator)) IS NOT TRUE THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 -- Perfil/vínculo estabilizados e revalidados após as esperas.
 IF NOT EXISTS(SELECT 1 FROM public.usuarios WHERE id=p_id_ator AND ativo IS TRUE AND funcao=v_funcao) THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO';END IF;
 IF p_id_versao IS NOT NULL THEN
  PERFORM id FROM public.versoes_projeto WHERE id=p_id_versao AND id_projeto=p_id_projeto FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'VERSAO_INVALIDA';END IF;
 END IF;
 SELECT * INTO v_resultado FROM public.mensagens_projeto WHERE enviado_por=p_id_ator AND requisicao_cliente=p_requisicao_cliente;
 IF FOUND THEN
  IF v_resultado.id_projeto IS DISTINCT FROM p_id_projeto OR v_resultado.id_versao IS DISTINCT FROM p_id_versao
   OR v_resultado.conteudo IS DISTINCT FROM trim(p_conteudo) THEN RAISE EXCEPTION 'REQUISICAO_REUTILIZADA';END IF;
  RETURN v_resultado;
 END IF;
 INSERT INTO public.mensagens_projeto(id,id_projeto,id_versao,enviado_por,requisicao_cliente,conteudo)
 VALUES(p_id,p_id_projeto,p_id_versao,p_id_ator,p_requisicao_cliente,trim(p_conteudo)) RETURNING * INTO v_resultado;
 v_destinatario:=CASE WHEN v_funcao='aluno' THEN v_projeto.id_professor ELSE v_projeto.id_aluno END;
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 VALUES(v_destinatario,'nova_mensagem','Nova mensagem no TCA',left(trim(p_conteudo),500),
  CASE WHEN v_funcao='aluno' THEN '/teacher' ELSE '/messages' END,'message:'||v_resultado.id::text)
 ON CONFLICT(id_usuario,chave_dedup) DO NOTHING;
 RETURN v_resultado;
END $$;

CREATE FUNCTION sgtca._exigir_canal(p_id_projeto uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_funcao text;v_p record;v_perm text;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT id_aluno,id_professor,status INTO v_p FROM public.projetos_tca WHERE id=p_id_projeto FOR SHARE;
 IF NOT FOUND OR v_p.status IS NULL OR v_p.status::text NOT IN('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos') THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 SELECT funcao::text INTO v_funcao FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE;
 IF v_funcao='aluno' AND v_p.id_aluno=v_ator THEN v_perm:='projeto.proprio.acessar';
 ELSIF v_funcao='professor' AND v_p.id_professor=v_ator THEN v_perm:='projeto.orientado.acessar';
 ELSE RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 IF sgtca._possui_permissao(v_ator,v_perm,ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
 RETURN v_ator;
END $$;

CREATE FUNCTION sgtca.listar_mensagens_canal(p_id_projeto uuid,p_limite integer,p_antes uuid DEFAULT NULL,p_apos uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_ordem bigint;v_rows jsonb;v_ids uuid[];v_first bigint;v_last bigint;v_before uuid;v_after uuid;v_boundary uuid;v_unread bigint;
BEGIN
 v_ator:=sgtca._exigir_canal(p_id_projeto);
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CANAL_LIMITE_INVALIDO';END IF;
 IF p_antes IS NOT NULL AND p_apos IS NOT NULL THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 IF COALESCE(p_antes,p_apos) IS NOT NULL THEN
  SELECT ordem_canal INTO v_ordem FROM public.mensagens_projeto WHERE id=COALESCE(p_antes,p_apos) AND id_projeto=p_id_projeto;
  IF NOT FOUND THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 END IF;
 WITH candidates AS(
  SELECT m.* FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto
   AND(p_antes IS NULL OR m.ordem_canal<v_ordem) AND(p_apos IS NULL OR m.ordem_canal>v_ordem)
  ORDER BY CASE WHEN p_apos IS NOT NULL THEN m.ordem_canal END ASC,
   CASE WHEN p_apos IS NULL THEN m.ordem_canal END DESC LIMIT p_limite+1
 ), page AS(
  SELECT * FROM candidates ORDER BY CASE WHEN p_apos IS NOT NULL THEN ordem_canal END ASC,
   CASE WHEN p_apos IS NULL THEN ordem_canal END DESC LIMIT p_limite
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'id_projeto',p.id_projeto,'id_versao',p.id_versao,
  'enviado_por',p.enviado_por,'conteudo',p.conteudo,'criado_em',p.criado_em,'ordem_canal',p.ordem_canal::text,
  'autor',jsonb_build_object('id',u.id,'nome',u.nome,'funcao',u.funcao)) ORDER BY p.ordem_canal),'[]'::jsonb),
  COALESCE(array_agg(p.id ORDER BY p.ordem_canal),ARRAY[]::uuid[]),min(p.ordem_canal),max(p.ordem_canal)
 INTO v_rows,v_ids,v_first,v_last FROM page p JOIN public.usuarios u ON u.id=p.enviado_por;
 INSERT INTO sgtca.recibos_mensagens_canal(id_projeto,id_usuario,id_mensagem)
 SELECT p_id_projeto,v_ator,unnest(v_ids) ON CONFLICT DO NOTHING;
 IF EXISTS(SELECT 1 FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND ordem_canal<v_first) THEN v_before:=v_ids[1];END IF;
 IF EXISTS(SELECT 1 FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND ordem_canal>v_last) THEN v_after:=v_ids[cardinality(v_ids)];END IF;
 SELECT id INTO v_boundary FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto ORDER BY ordem_canal DESC LIMIT 1;
 SELECT count(*) INTO v_unread FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto AND m.enviado_por<>v_ator
  AND NOT EXISTS(SELECT 1 FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=p_id_projeto AND r.id_usuario=v_ator AND r.id_mensagem=m.id AND r.lida_em IS NOT NULL);
 RETURN jsonb_build_object('mensagens',v_rows,'cursor_anterior',v_before,'cursor_posterior',v_after,'limite_superior',v_boundary,'nao_lidas',v_unread);
END $$;

CREATE FUNCTION sgtca.confirmar_leitura_canal(p_id_projeto uuid,p_ids_mensagens uuid[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_ordem bigint;v_current bigint;v_changed integer;v_target uuid;v_watermark uuid;v_read_at timestamptz;v_unread bigint;
BEGIN
 v_ator:=sgtca._exigir_canal(p_id_projeto);
 IF p_ids_mensagens IS NULL OR cardinality(p_ids_mensagens) NOT BETWEEN 1 AND 50
  OR array_ndims(p_ids_mensagens) IS DISTINCT FROM 1
  OR EXISTS(SELECT 1 FROM unnest(p_ids_mensagens) x WHERE x IS NULL)
  OR(SELECT count(DISTINCT x) FROM unnest(p_ids_mensagens) x)<>cardinality(p_ids_mensagens) THEN RAISE EXCEPTION 'CANAL_LEITURA_INVALIDA';END IF;
 IF(SELECT count(*) FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=p_id_projeto AND r.id_usuario=v_ator AND r.id_mensagem=ANY(p_ids_mensagens))<>cardinality(p_ids_mensagens) THEN RAISE EXCEPTION 'CANAL_LEITURA_INVALIDA';END IF;
 SELECT id,ordem_canal INTO v_target,v_ordem FROM public.mensagens_projeto WHERE id_projeto=p_id_projeto AND id=ANY(p_ids_mensagens) ORDER BY ordem_canal DESC LIMIT 1;
 UPDATE sgtca.recibos_mensagens_canal SET lida_em=clock_timestamp()
 WHERE id_projeto=p_id_projeto AND id_usuario=v_ator AND id_mensagem=ANY(p_ids_mensagens) AND lida_em IS NULL;
 GET DIAGNOSTICS v_changed=ROW_COUNT;
 SELECT m.ordem_canal INTO v_current FROM sgtca.watermarks_canal w JOIN public.mensagens_projeto m ON m.id=w.id_mensagem WHERE w.id_projeto=p_id_projeto AND w.id_usuario=v_ator;
 IF v_current IS NULL OR v_ordem>v_current THEN
  INSERT INTO sgtca.watermarks_canal(id_projeto,id_usuario,id_mensagem) VALUES(p_id_projeto,v_ator,v_target)
  ON CONFLICT(id_projeto,id_usuario) DO UPDATE SET id_mensagem=EXCLUDED.id_mensagem;
 END IF;
 -- Horário de confirmação gerado pelo servidor, nunca timestamp futuro ou
 -- arbitrário da mensagem/cliente. A ordem máxima é apenas informativa.
 SELECT w.id_mensagem,r.lida_em INTO v_watermark,v_read_at FROM sgtca.watermarks_canal w
 JOIN sgtca.recibos_mensagens_canal r ON r.id_projeto=w.id_projeto AND r.id_usuario=w.id_usuario AND r.id_mensagem=w.id_mensagem
 WHERE w.id_projeto=p_id_projeto AND w.id_usuario=v_ator;
 IF v_changed>0 THEN PERFORM sgtca._registrar_evento(v_ator,'canal.leitura_confirmada','projeto',p_id_projeto,jsonb_build_object('id_mensagem',v_target,'quantidade',v_changed));END IF;
 SELECT count(*) INTO v_unread FROM public.mensagens_projeto m WHERE m.id_projeto=p_id_projeto AND m.enviado_por<>v_ator
  AND NOT EXISTS(SELECT 1 FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=p_id_projeto AND r.id_usuario=v_ator AND r.id_mensagem=m.id AND r.lida_em IS NOT NULL);
 RETURN jsonb_build_object('id_projeto',p_id_projeto,'id_mensagem',v_watermark,'lido_ate',v_read_at,'nao_lidas',v_unread);
END $$;
ALTER FUNCTION sgtca._exigir_canal(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.confirmar_leitura_canal(uuid,uuid[]) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._exigir_canal(uuid),sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid),sgtca.confirmar_leitura_canal(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.listar_mensagens_canal(uuid,integer,uuid,uuid),sgtca.confirmar_leitura_canal(uuid,uuid[]) TO sgtca_api;
-- leituras_canal/RPC timestamp legada ficam preservadas; NÃO influenciam recibos,
-- watermark ou contagem nova. Privilégio residual registrado para futura F02.
-- Recibos duráveis deduplicados não duplicam conteúdo; retenção exige política.
COMMIT;
