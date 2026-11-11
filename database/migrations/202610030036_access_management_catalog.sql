-- F04/P1/P6: catálogo administrativo somente de consulta. Sem novos leitores
-- acadêmicos, grants de tabelas, alteração da 008 ou regra de último gestor.
BEGIN;
-- Rótulos internos: apenas metadados nominais já legíveis pelo owner nas
-- migrações009/024/028. Nenhum grant de e-mail ou conteúdo é adicionado.
CREATE FUNCTION sgtca._rotulo_escopo_acessos(p_tipo text,p_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_rotulo text;
BEGIN
 IF p_tipo='global' AND p_id IS NULL THEN RETURN 'Escola inteira';END IF;
 IF p_id IS NULL THEN RETURN 'Recurso indisponível';END IF;
 CASE p_tipo
 WHEN 'ciclo' THEN SELECT nome||' ('||codigo||')' INTO v_rotulo FROM sgtca.ciclos_academicos WHERE id=p_id;
 WHEN 'turma' THEN SELECT nome||' ('||codigo||')' INTO v_rotulo FROM sgtca.turmas_academicas WHERE id=p_id;
 WHEN 'campanha' THEN SELECT nome||' ('||codigo||')' INTO v_rotulo FROM sgtca.campanhas_academicas WHERE id=p_id;
 WHEN 'projeto' THEN SELECT 'Projeto de '||u.nome INTO v_rotulo FROM public.projetos_tca p JOIN public.usuarios u ON u.id=p.id_aluno WHERE p.id=p_id;
 WHEN 'banca' THEN SELECT 'Banca de '||u.nome INTO v_rotulo FROM sgtca.bancas_projeto b JOIN public.projetos_tca p ON p.id=b.id_projeto JOIN public.usuarios u ON u.id=p.id_aluno WHERE b.id=p_id;
 ELSE v_rotulo:=NULL;
 END CASE;
 RETURN COALESCE(v_rotulo,'Recurso indisponível');
END $$;
CREATE FUNCTION sgtca.modelo_painel_acessos() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE v_resultado jsonb;
BEGIN
 -- Escopos vazios exigem concessão GLOBAL explícita; admin primário não basta.
 PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
 SELECT jsonb_build_object(
  'acoes',jsonb_build_array('pesquisar_pessoas','consultar_acessos'),
  'funcoes',COALESCE((SELECT jsonb_agg(jsonb_build_object('codigo',codigo,'nome',nome,'ativa',ativa) ORDER BY codigo) FROM sgtca.funcoes_institucionais),'[]'::jsonb),
  'permissoes',COALESCE((SELECT jsonb_agg(jsonb_build_object('codigo',codigo,'ativa',ativa) ORDER BY codigo) FROM sgtca.permissoes),'[]'::jsonb),
  'tipos_escopo',jsonb_build_array('global','ciclo','turma','campanha','projeto','banca')) INTO v_resultado;
 PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
 RETURN v_resultado;
END $$;

CREATE FUNCTION sgtca.pesquisar_pessoas_acessos(p_busca text,p_limite integer,p_cursor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE v_busca text;v_padrao text;v_resultado jsonb;v_ids uuid[];v_count integer;v_cursor uuid;
BEGIN
 PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'ACESSOS_LIMITE_INVALIDO';END IF;
 IF p_busca IS NULL OR char_length(p_busca)>120 OR p_busca ~ '[\x01-\x1f\x7f]' THEN RAISE EXCEPTION 'ACESSOS_BUSCA_INVALIDA';END IF;
 v_busca:=btrim(p_busca);
 -- LIKE literal: nem %, _ ou barra fornecidos pelo usuário viram operadores.
 v_padrao:='%'||replace(replace(replace(v_busca,chr(92),chr(92)||chr(92)),'%',chr(92)||'%'),'_',chr(92)||'_')||'%';
 IF p_cursor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.usuarios WHERE id=p_cursor AND nome ILIKE v_padrao ESCAPE E'\\') THEN RAISE EXCEPTION 'ACESSOS_CURSOR_INVALIDO';END IF;
 WITH candidates AS(
  SELECT id,nome,ativo FROM public.usuarios WHERE nome ILIKE v_padrao ESCAPE E'\\'
   AND(p_cursor IS NULL OR id>p_cursor) ORDER BY id LIMIT p_limite+1
 ), page AS(SELECT * FROM candidates ORDER BY id LIMIT p_limite)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'nome',nome,'ativo',ativo) ORDER BY id),'[]'::jsonb),
  COALESCE(array_agg(id ORDER BY id),ARRAY[]::uuid[]),(SELECT count(*) FROM candidates)
 INTO v_resultado,v_ids,v_count FROM page;
 IF v_count>p_limite THEN v_cursor:=v_ids[cardinality(v_ids)];END IF;
 PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
 RETURN jsonb_build_object('pessoas',v_resultado,'proximo_cursor',v_cursor);
END $$;

CREATE FUNCTION sgtca.consultar_acessos_pessoa(p_id_usuario uuid,p_limite integer,p_cursor_funcao uuid DEFAULT NULL,p_cursor_bloqueio uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE v_pessoa jsonb;v_funcoes jsonb;v_bloqueios jsonb;v_ids uuid[];v_count integer;v_funcao uuid;v_bloqueio uuid;v_agora timestamptz;
BEGIN
 PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'ACESSOS_LIMITE_INVALIDO';END IF;
 SELECT jsonb_build_object('id',id,'nome',nome,'ativo',ativo) INTO v_pessoa FROM public.usuarios WHERE id=p_id_usuario;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACESSOS_PESSOA_NAO_ENCONTRADA';END IF;
 IF p_cursor_funcao IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sgtca.atribuicoes_funcoes WHERE id=p_cursor_funcao AND id_usuario=p_id_usuario) THEN RAISE EXCEPTION 'ACESSOS_CURSOR_INVALIDO';END IF;
 IF p_cursor_bloqueio IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sgtca.bloqueios_permissoes WHERE id=p_cursor_bloqueio AND id_usuario=p_id_usuario) THEN RAISE EXCEPTION 'ACESSOS_CURSOR_INVALIDO';END IF;
 v_agora:=clock_timestamp();
 -- Situação indica SOMENTE vigência/revogação do registro. Uma atribuição
 -- vigente não comprova acesso efetivo: bloqueios, catálogo e vínculo prevalecem.
 WITH candidates AS(
  SELECT * FROM sgtca.atribuicoes_funcoes WHERE id_usuario=p_id_usuario AND(p_cursor_funcao IS NULL OR id>p_cursor_funcao) ORDER BY id LIMIT p_limite+1
 ), page AS(SELECT * FROM candidates ORDER BY id LIMIT p_limite)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'tipo','funcao','funcao',funcao_codigo,'escopo_tipo',escopo_tipo,'escopo_id',escopo_id,'escopo_rotulo',sgtca._rotulo_escopo_acessos(escopo_tipo,escopo_id),
  'inicia_em',inicio_em,'termina_em',fim_em,'revogada_em',revogada_em,'situacao',CASE WHEN revogada_em IS NOT NULL THEN 'revogada' WHEN inicio_em>v_agora THEN 'futura' WHEN fim_em<=v_agora THEN 'expirada' ELSE 'vigente' END) ORDER BY id),'[]'::jsonb),
  COALESCE(array_agg(id ORDER BY id),ARRAY[]::uuid[]),(SELECT count(*) FROM candidates)
 INTO v_funcoes,v_ids,v_count FROM page;
 IF v_count>p_limite THEN v_funcao:=v_ids[cardinality(v_ids)];END IF;
 WITH candidates AS(
  SELECT * FROM sgtca.bloqueios_permissoes WHERE id_usuario=p_id_usuario AND(p_cursor_bloqueio IS NULL OR id>p_cursor_bloqueio) ORDER BY id LIMIT p_limite+1
 ), page AS(SELECT * FROM candidates ORDER BY id LIMIT p_limite)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'tipo','bloqueio','permissao',permissao_codigo,'escopo_tipo',escopo_tipo,'escopo_id',escopo_id,'escopo_rotulo',sgtca._rotulo_escopo_acessos(escopo_tipo,escopo_id),
  'inicia_em',inicio_em,'termina_em',fim_em,'revogada_em',revogada_em,'situacao',CASE WHEN revogada_em IS NOT NULL THEN 'revogada' WHEN inicio_em>v_agora THEN 'futura' WHEN fim_em<=v_agora THEN 'expirada' ELSE 'vigente' END) ORDER BY id),'[]'::jsonb),
  COALESCE(array_agg(id ORDER BY id),ARRAY[]::uuid[]),(SELECT count(*) FROM candidates)
 INTO v_bloqueios,v_ids,v_count FROM page;
 IF v_count>p_limite THEN v_bloqueio:=v_ids[cardinality(v_ids)];END IF;
 PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
 RETURN jsonb_build_object('pessoa',v_pessoa,'atribuicoes',v_funcoes,'bloqueios',v_bloqueios,'proximo_cursor_funcao',v_funcao,'proximo_cursor_bloqueio',v_bloqueio);
END $$;
ALTER FUNCTION sgtca._rotulo_escopo_acessos(text,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._rotulo_escopo_acessos(text,uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
ALTER FUNCTION sgtca.modelo_painel_acessos() OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.pesquisar_pessoas_acessos(text,integer,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.consultar_acessos_pessoa(uuid,integer,uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.modelo_painel_acessos(),sgtca.pesquisar_pessoas_acessos(text,integer,uuid),sgtca.consultar_acessos_pessoa(uuid,integer,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.modelo_painel_acessos(),sgtca.pesquisar_pessoas_acessos(text,integer,uuid),sgtca.consultar_acessos_pessoa(uuid,integer,uuid,uuid) TO sgtca_api;
COMMIT;
