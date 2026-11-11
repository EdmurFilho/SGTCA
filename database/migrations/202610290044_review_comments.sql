-- J02: private orientation comments. The API receives DTOs, never table grants.
BEGIN;
CREATE TABLE sgtca.comentarios_orientacao (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 id_versao uuid NOT NULL REFERENCES public.versoes_projeto(id),
 id_autor uuid NOT NULL REFERENCES public.usuarios(id),
 texto text NOT NULL CHECK(char_length(texto) BETWEEN 5 AND 2000),
 ancora jsonb NOT NULL,
 estado text NOT NULL DEFAULT 'aberto' CHECK(estado IN('aberto','respondido','resolvido','reaberto')),
 publicado_em timestamptz,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 versao_controle integer NOT NULL DEFAULT 1 CHECK(versao_controle>0)
);
CREATE INDEX comentarios_orientacao_pagina ON sgtca.comentarios_orientacao(id_versao,criado_em DESC,id DESC);
CREATE TABLE sgtca.eventos_comentario (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 id_comentario uuid NOT NULL REFERENCES sgtca.comentarios_orientacao(id),
 id_autor uuid NOT NULL REFERENCES public.usuarios(id),
 tipo text NOT NULL CHECK(tipo IN('resposta','publicacao','resolucao','reabertura')),
 texto text CHECK(texto IS NULL OR char_length(texto) BETWEEN 5 AND 2000),
 estado_anterior text,estado_novo text,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX eventos_comentario_pagina ON sgtca.eventos_comentario(id_comentario,criado_em DESC,id DESC);
CREATE TABLE sgtca.operacoes_comentario (
 id_ator uuid NOT NULL REFERENCES public.usuarios(id),
 requisicao uuid NOT NULL,payload_hash text NOT NULL,resultado jsonb NOT NULL,
 PRIMARY KEY(id_ator,requisicao)
);
ALTER TABLE sgtca.comentarios_orientacao OWNER TO sgtca_owner;
ALTER TABLE sgtca.eventos_comentario OWNER TO sgtca_owner;
ALTER TABLE sgtca.operacoes_comentario OWNER TO sgtca_owner;
REVOKE ALL ON sgtca.comentarios_orientacao,sgtca.eventos_comentario,sgtca.operacoes_comentario
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
ALTER TABLE sgtca.comentarios_orientacao ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.comentarios_orientacao FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.eventos_comentario ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.eventos_comentario FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.operacoes_comentario ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.operacoes_comentario FORCE ROW LEVEL SECURITY;
CREATE POLICY comentarios_owner ON sgtca.comentarios_orientacao TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY eventos_comentario_owner ON sgtca.eventos_comentario TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY operacoes_comentario_owner ON sgtca.operacoes_comentario TO sgtca_owner USING(true) WITH CHECK(true);
CREATE FUNCTION sgtca._preservar_comentario() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN('DELETE','TRUNCATE') OR TG_TABLE_NAME<>'comentarios_orientacao' THEN RAISE EXCEPTION 'COMENTARIO_IMUTAVEL';END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.id_versao IS DISTINCT FROM OLD.id_versao
 OR NEW.id_autor IS DISTINCT FROM OLD.id_autor OR NEW.criado_em IS DISTINCT FROM OLD.criado_em
 OR(OLD.publicado_em IS NOT NULL AND(NEW.texto IS DISTINCT FROM OLD.texto OR NEW.ancora IS DISTINCT FROM OLD.ancora OR NEW.publicado_em IS DISTINCT FROM OLD.publicado_em))
 THEN RAISE EXCEPTION 'COMENTARIO_IMUTAVEL';END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._preservar_comentario() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._preservar_comentario() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE TRIGGER preservar_comentario BEFORE UPDATE OR DELETE ON sgtca.comentarios_orientacao FOR EACH ROW EXECUTE FUNCTION sgtca._preservar_comentario();
CREATE TRIGGER preservar_evento_comentario BEFORE UPDATE OR DELETE ON sgtca.eventos_comentario FOR EACH ROW EXECUTE FUNCTION sgtca._preservar_comentario();
CREATE TRIGGER preservar_operacao_comentario BEFORE UPDATE OR DELETE ON sgtca.operacoes_comentario FOR EACH ROW EXECUTE FUNCTION sgtca._preservar_comentario();
CREATE TRIGGER preservar_comentario_truncate BEFORE TRUNCATE ON sgtca.comentarios_orientacao FOR EACH STATEMENT EXECUTE FUNCTION sgtca._preservar_comentario();
CREATE TRIGGER preservar_evento_comentario_truncate BEFORE TRUNCATE ON sgtca.eventos_comentario FOR EACH STATEMENT EXECUTE FUNCTION sgtca._preservar_comentario();
CREATE TRIGGER preservar_operacao_comentario_truncate BEFORE TRUNCATE ON sgtca.operacoes_comentario FOR EACH STATEMENT EXECUTE FUNCTION sgtca._preservar_comentario();

-- Project advisory lock precedes project/context/version locks, matching 043.
CREATE FUNCTION sgtca._contexto_comentario(p_projeto uuid,p_versao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;p record;v record;papel text;perm text;disponivel boolean;escrever boolean;
BEGIN
 a:=sgtca.exigir_ator();
 IF p_projeto IS NULL OR p_versao IS NULL THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
 SELECT id,id_aluno,id_professor,status INTO p FROM public.projetos_tca WHERE id=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 PERFORM sgtca._bloquear_contexto_projeto_040(p_projeto);
 a:=sgtca.exigir_ator();
 IF p.id_aluno=a THEN papel:='aluno';perm:='projeto.proprio.acessar';
 ELSIF p.id_professor=a THEN papel:='orientador';perm:='projeto.orientado.acessar';
 ELSE RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 IF sgtca._possui_permissao_projeto_contextual(a,perm,p_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 SELECT id,id_projeto,numero_versao,congelada_banca,estado,inspecao_estado INTO v
 FROM public.versoes_projeto WHERE id=p_versao AND id_projeto=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 a:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(a,perm,p_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 disponivel:=v.estado IS NOT DISTINCT FROM 'pronto' AND v.inspecao_estado IS NOT DISTINCT FROM 'aprovado';
 escrever:=(disponivel AND v.congelada_banca IS FALSE AND p.status::text IN('inscrito','em_producao','ajustes_requeridos')) IS TRUE;
 RETURN jsonb_build_object('projeto',jsonb_build_object('id',p.id),'versao',to_jsonb(v),
 'ator',jsonb_build_object('id',a,'papel',papel),'acoes',jsonb_build_object('criar_rascunho',escrever AND papel='orientador'),
 'motivo_indisponibilidade',CASE WHEN NOT disponivel THEN 'DOCUMENTO_NAO_DISPONIVEL' WHEN NOT escrever THEN 'REVISAO_BLOQUEADA' END);
END $$;

CREATE FUNCTION sgtca._resumo_comentario(c sgtca.comentarios_orientacao,ctx jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_jsonb(c)||jsonb_build_object('nome_autor',(SELECT nome FROM public.usuarios WHERE id=c.id_autor),
 'acoes',jsonb_build_object(
 'editar',ctx->>'motivo_indisponibilidade' IS NULL AND ctx#>>'{ator,papel}'='orientador' AND c.publicado_em IS NULL AND c.id_autor=(ctx#>>'{ator,id}')::uuid,
 'publicar',ctx->>'motivo_indisponibilidade' IS NULL AND ctx#>>'{ator,papel}'='orientador' AND c.publicado_em IS NULL AND c.id_autor=(ctx#>>'{ator,id}')::uuid,
 'responder',ctx->>'motivo_indisponibilidade' IS NULL AND c.publicado_em IS NOT NULL AND c.estado<>'resolvido',
 'resolver',ctx->>'motivo_indisponibilidade' IS NULL AND ctx#>>'{ator,papel}'='orientador' AND c.publicado_em IS NOT NULL AND c.estado<>'resolvido',
 'reabrir',ctx->>'motivo_indisponibilidade' IS NULL AND ctx#>>'{ator,papel}'='orientador' AND c.publicado_em IS NOT NULL AND c.estado='resolvido'));
$$;

CREATE FUNCTION sgtca.modelo_comentarios_versao(p_projeto uuid,p_versao uuid,p_estado text DEFAULT NULL,p_autor uuid DEFAULT NULL,p_antes timestamptz DEFAULT NULL,p_antes_id uuid DEFAULT NULL,p_limite integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb;itens jsonb;cursor jsonb;
BEGIN
 ctx:=sgtca._contexto_comentario(p_projeto,p_versao);
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR num_nonnulls(p_antes,p_antes_id)=1
 OR(p_estado IS NOT NULL AND p_estado NOT IN('aberto','respondido','resolvido','reaberto')) THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 SELECT coalesce(jsonb_agg(q.dto ORDER BY q.criado_em DESC,q.id DESC),'[]'::jsonb) INTO itens FROM(
 SELECT c.id,c.criado_em,sgtca._resumo_comentario(c,ctx) dto FROM sgtca.comentarios_orientacao c
 WHERE c.id_versao=p_versao AND(c.publicado_em IS NOT NULL OR(ctx#>>'{ator,papel}'='orientador' AND c.id_autor=(ctx#>>'{ator,id}')::uuid))
 AND(p_estado IS NULL OR c.estado=p_estado) AND(p_autor IS NULL OR c.id_autor=p_autor)
 AND(p_antes IS NULL OR(c.criado_em,c.id)<(p_antes,p_antes_id)) ORDER BY c.criado_em DESC,c.id DESC LIMIT p_limite+1)q;
 IF jsonb_array_length(itens)>p_limite THEN
 itens:=itens-(jsonb_array_length(itens)-1);
 cursor:=jsonb_build_object('antes',itens->(p_limite-1)->'criado_em','antes_id',itens->(p_limite-1)->'id');END IF;
 RETURN ctx||jsonb_build_object('itens',itens,'proxima_pagina',cursor);
END $$;

CREATE FUNCTION sgtca.modelo_comentario_versao(p_projeto uuid,p_versao uuid,p_comentario uuid,p_antes_evento timestamptz DEFAULT NULL,p_antes_evento_id uuid DEFAULT NULL,p_limite integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb;c sgtca.comentarios_orientacao;itens jsonb;cursor jsonb;
BEGIN
 ctx:=sgtca._contexto_comentario(p_projeto,p_versao);
 IF p_comentario IS NULL OR p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR num_nonnulls(p_antes_evento,p_antes_evento_id)=1 THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 SELECT * INTO c FROM sgtca.comentarios_orientacao WHERE id=p_comentario AND id_versao=p_versao
 AND(publicado_em IS NOT NULL OR(ctx#>>'{ator,papel}'='orientador' AND id_autor=(ctx#>>'{ator,id}')::uuid));
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIO_NAO_ENCONTRADO';END IF;
 SELECT coalesce(jsonb_agg(q.dto ORDER BY q.criado_em DESC,q.id DESC),'[]'::jsonb) INTO itens FROM(
 SELECT e.id,e.criado_em,(to_jsonb(e)-'id_comentario')||jsonb_build_object('nome_autor',u.nome) dto
 FROM sgtca.eventos_comentario e JOIN public.usuarios u ON u.id=e.id_autor WHERE e.id_comentario=c.id
 AND(p_antes_evento IS NULL OR(e.criado_em,e.id)<(p_antes_evento,p_antes_evento_id))
 ORDER BY e.criado_em DESC,e.id DESC LIMIT p_limite+1)q;
 IF jsonb_array_length(itens)>p_limite THEN itens:=itens-(jsonb_array_length(itens)-1);
 cursor:=jsonb_build_object('antes',itens->(p_limite-1)->'criado_em','antes_id',itens->(p_limite-1)->'id');END IF;
 RETURN jsonb_build_object('comentario',sgtca._resumo_comentario(c,ctx),'eventos',itens,'proxima_pagina',cursor);
END $$;

CREATE FUNCTION sgtca.salvar_comentario_versao(p_projeto uuid,p_versao uuid,p_comentario uuid,p_acao text,p_requisicao uuid,p_esperada integer,p_texto text DEFAULT NULL,p_ancora jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb;a uuid;c sgtca.comentarios_orientacao;op sgtca.operacoes_comentario;h text;
 resultado jsonb;evento uuid;anterior text;tipo text;k text;r jsonb;n numeric;
BEGIN
 ctx:=sgtca._contexto_comentario(p_projeto,p_versao);a:=(ctx#>>'{ator,id}')::uuid;
 IF p_requisicao IS NULL OR p_esperada IS NULL OR p_esperada<0 OR p_acao IS NULL OR p_acao NOT IN('rascunho','publicar','responder','resolver','reabrir') THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 -- A key is global per actor, including requests crossing project boundaries.
 PERFORM pg_advisory_xact_lock(hashtextextended('comentario-op:'||a::text||':'||p_requisicao::text,0));
 IF p_comentario IS NOT NULL THEN
 SELECT * INTO c FROM sgtca.comentarios_orientacao WHERE id=p_comentario AND id_versao=p_versao FOR UPDATE;
 IF NOT FOUND OR(c.publicado_em IS NULL AND(ctx#>>'{ator,papel}' IS DISTINCT FROM 'orientador' OR c.id_autor IS DISTINCT FROM a)) THEN RAISE EXCEPTION 'COMENTARIO_NAO_ENCONTRADO';END IF;
 END IF;
 ctx:=sgtca._contexto_comentario(p_projeto,p_versao);
 h:=encode(sha256(convert_to(jsonb_build_array(p_projeto,p_versao,p_comentario,p_acao,p_esperada,p_texto,p_ancora)::text,'UTF8')),'hex');
 SELECT * INTO op FROM sgtca.operacoes_comentario WHERE id_ator=a AND requisicao=p_requisicao;
 IF FOUND THEN IF op.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'COMENTARIO_REQUISICAO_CONFLITANTE';END IF;RETURN op.resultado;END IF;
 IF ctx->>'motivo_indisponibilidade' IS NOT NULL THEN RAISE EXCEPTION 'COMENTARIO_BLOQUEADO';END IF;
 IF p_acao IN('rascunho','publicar') THEN
 IF ctx#>>'{ator,papel}' IS DISTINCT FROM 'orientador' OR(p_comentario IS NOT NULL AND(c.publicado_em IS NOT NULL OR c.id_autor IS DISTINCT FROM a)) THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 -- Publishing a saved draft may omit text/anchor; both remain immutable afterwards.
 IF p_comentario IS NOT NULL AND p_acao='publicar' THEN p_texto:=coalesce(p_texto,c.texto);p_ancora:=coalesce(p_ancora,c.ancora);END IF;
 IF p_ancora IS NULL OR jsonb_typeof(p_ancora) IS DISTINCT FROM 'object' OR NOT(p_ancora ?& ARRAY['pagina','regiao','trecho']) OR(p_ancora-'pagina'-'regiao'-'trecho')<>'{}'::jsonb THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 IF p_ancora->'pagina'='null'::jsonb THEN
 IF p_ancora->'regiao'<>'null'::jsonb OR p_ancora->'trecho'<>'null'::jsonb THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 ELSE
 IF jsonb_typeof(p_ancora->'pagina') IS DISTINCT FROM 'number' OR(p_ancora->>'pagina')!~'^[0-9]{1,3}$' THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 IF(p_ancora->>'pagina')::integer NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 IF p_ancora->'trecho'<>'null'::jsonb AND(jsonb_typeof(p_ancora->'trecho') IS DISTINCT FROM 'string' OR char_length(p_ancora->>'trecho')>300) THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 r:=p_ancora->'regiao';
 IF r<>'null'::jsonb THEN
 IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR NOT(r ?& ARRAY['x','y','largura','altura']) OR(r-'x'-'y'-'largura'-'altura')<>'{}'::jsonb THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 FOREACH k IN ARRAY ARRAY['x','y','largura','altura'] LOOP
 IF jsonb_typeof(r->k) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 n:=(r->>k)::numeric;IF n<0 OR n>1 OR(k IN('largura','altura') AND n<=0) THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;END LOOP;
 IF(r->>'x')::numeric+(r->>'largura')::numeric>1 OR(r->>'y')::numeric+(r->>'altura')::numeric>1 THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 END IF;END IF;
 ELSE
 IF p_ancora IS NOT NULL OR(p_acao IN('resolver','reabrir') AND p_texto IS NOT NULL) THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 END IF;
 IF p_acao IN('rascunho','publicar','responder') AND(p_texto IS NULL OR char_length(p_texto) NOT BETWEEN 5 AND 2000 OR p_texto ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]') THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 IF p_comentario IS NULL THEN
 IF p_esperada<>0 OR p_acao NOT IN('rascunho','publicar') THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO';END IF;
 IF(SELECT count(*) FROM sgtca.comentarios_orientacao WHERE id_versao=p_versao)>=200 THEN RAISE EXCEPTION 'COMENTARIO_LIMITE';END IF;
 INSERT INTO sgtca.comentarios_orientacao(id_versao,id_autor,texto,ancora) VALUES(p_versao,a,p_texto,p_ancora) RETURNING * INTO c;
 ELSE
 IF c.versao_controle IS DISTINCT FROM p_esperada THEN RAISE EXCEPTION 'COMENTARIO_CONFLITO';END IF;
 IF p_acao NOT IN('rascunho','publicar') AND c.publicado_em IS NULL THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 IF p_acao IN('resolver','reabrir') AND ctx#>>'{ator,papel}' IS DISTINCT FROM 'orientador' THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO';END IF;
 IF(p_acao IN('responder','resolver') AND c.estado='resolvido') OR(p_acao='reabrir' AND c.estado<>'resolvido') THEN RAISE EXCEPTION 'COMENTARIO_CONFLITO';END IF;
 IF p_acao='responder' AND(SELECT count(*) FROM sgtca.eventos_comentario e WHERE e.id_comentario=c.id AND e.tipo='resposta')>=200 THEN RAISE EXCEPTION 'COMENTARIO_LIMITE';END IF;
 c.versao_controle:=c.versao_controle+1;
 END IF;
 anterior:=c.estado;
 IF p_acao IN('rascunho','publicar') THEN c.texto:=p_texto;c.ancora:=p_ancora;END IF;
 IF p_acao='publicar' THEN c.publicado_em:=clock_timestamp();tipo:='publicacao';
 ELSIF p_acao='responder' THEN c.estado:='respondido';tipo:='resposta';
 ELSIF p_acao='resolver' THEN c.estado:='resolvido';tipo:='resolucao';
 ELSIF p_acao='reabrir' THEN c.estado:='reaberto';tipo:='reabertura';END IF;
 UPDATE sgtca.comentarios_orientacao SET texto=c.texto,ancora=c.ancora,estado=c.estado,publicado_em=c.publicado_em,versao_controle=c.versao_controle,atualizado_em=clock_timestamp() WHERE id=c.id;
 IF tipo IS NOT NULL THEN INSERT INTO sgtca.eventos_comentario(id_comentario,id_autor,tipo,texto,estado_anterior,estado_novo)
 VALUES(c.id,a,tipo,CASE WHEN tipo='resposta' THEN p_texto END,anterior,c.estado) RETURNING id INTO evento;END IF;
 PERFORM sgtca._registrar_evento(a,'comentario.'||p_acao,'comentario_orientacao',c.id,jsonb_build_object('id_versao',p_versao,'versao_controle',c.versao_controle));
 resultado:=jsonb_build_object('id_comentario',c.id,'id_evento',evento,'versao_controle',c.versao_controle,'estado',c.estado,'publicado_em',c.publicado_em);
 INSERT INTO sgtca.operacoes_comentario VALUES(a,p_requisicao,h,resultado);
 PERFORM sgtca._contexto_comentario(p_projeto,p_versao);
 RETURN resultado;
END $$;

-- Only the three bounded gateway functions are callable by the runtime.
ALTER FUNCTION sgtca._contexto_comentario(uuid,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._resumo_comentario(sgtca.comentarios_orientacao,jsonb) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.modelo_comentarios_versao(uuid,uuid,text,uuid,timestamptz,uuid,integer) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.modelo_comentario_versao(uuid,uuid,uuid,timestamptz,uuid,integer) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.salvar_comentario_versao(uuid,uuid,uuid,text,uuid,integer,text,jsonb) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._contexto_comentario(uuid,uuid),sgtca._resumo_comentario(sgtca.comentarios_orientacao,jsonb),
 sgtca.modelo_comentarios_versao(uuid,uuid,text,uuid,timestamptz,uuid,integer),
 sgtca.modelo_comentario_versao(uuid,uuid,uuid,timestamptz,uuid,integer),
 sgtca.salvar_comentario_versao(uuid,uuid,uuid,text,uuid,integer,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.modelo_comentarios_versao(uuid,uuid,text,uuid,timestamptz,uuid,integer),
 sgtca.modelo_comentario_versao(uuid,uuid,uuid,timestamptz,uuid,integer),
 sgtca.salvar_comentario_versao(uuid,uuid,uuid,text,uuid,integer,text,jsonb) TO sgtca_api;
COMMIT;

