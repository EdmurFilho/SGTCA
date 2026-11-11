-- M01/P1–P7: modelo mínimo e envio transacional do canal pela API dedicada.
-- Preserva 034–036 aplicadas. Homologação local não comprova serviços reais/F02.
BEGIN;
-- Minimização apenas dos novos avisos; replay preserva os avisos históricos.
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
 VALUES(v_destinatario,'nova_mensagem','Nova mensagem no TCA','Há uma nova mensagem no canal do projeto.',
  '/messages?project='||p_id_projeto::text,'message:'||v_resultado.id::text)
 ON CONFLICT(id_usuario,chave_dedup) DO NOTHING;
 RETURN v_resultado;
END $$;

CREATE FUNCTION sgtca.modelo_canal_mensagens(p_id_projeto uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_funcao text;v_id uuid;v_ids uuid[];
BEGIN
 v_ator:=sgtca.exigir_ator();
 SELECT funcao::text INTO v_funcao FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE;
 v_id:=p_id_projeto;
 IF v_id IS NULL THEN
  IF v_funcao IS DISTINCT FROM 'aluno' THEN RAISE EXCEPTION 'CANAL_PROJETO_OBRIGATORIO';END IF;
  -- Seleção não adquire locks de projeto em ordem inversa ao advisory da 034.
  -- Nenhum dado é retornado sem _exigir_canal revalidar o candidato escolhido.
  SELECT array_agg(q.id) INTO v_ids FROM(
   SELECT p.id FROM public.projetos_tca p WHERE p.id_aluno=v_ator
    AND p.status::text IN('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos')
    AND sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['projeto'],ARRAY[p.id]) IS TRUE
   ORDER BY p.id LIMIT 2
  ) q;
  IF COALESCE(cardinality(v_ids),0)=0 THEN RAISE EXCEPTION 'CANAL_NAO_AUTORIZADO';END IF;
  IF cardinality(v_ids)>1 THEN RAISE EXCEPTION 'CANAL_PROJETO_AMBIGUO';END IF;
  v_id:=v_ids[1];
 END IF;
 PERFORM sgtca._exigir_canal(v_id);
 RETURN jsonb_build_object('projeto',jsonb_build_object('id',v_id),
  'acoes',jsonb_build_array('listar_mensagens','confirmar_leitura','enviar_mensagem'),
  'retorno',jsonb_build_object('href',CASE WHEN v_funcao='aluno' THEN '/project?project='||v_id::text ELSE '/teacher' END,
   'rotulo',CASE WHEN v_funcao='aluno' THEN 'Voltar ao projeto' ELSE 'Voltar aos projetos' END),
  'limites',jsonb_build_object('pagina',30,'confirmacao',50,'conteudo',2000));
END $$;

-- Apenas o owner recebe execução do primitivo legado; nenhum INSERT/UPDATE,
-- policy ou EXECUTE da nova API é concedido ao browser/service_role.
GRANT EXECUTE ON FUNCTION public.enviar_mensagem_projeto(uuid,uuid,uuid,uuid,uuid,text) TO sgtca_owner;
CREATE FUNCTION sgtca.enviar_mensagem_canal(p_id_projeto uuid,p_id_versao uuid,p_requisicao_cliente uuid,p_conteudo text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_m public.mensagens_projeto%ROWTYPE;v_autor jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_requisicao_cliente IS NULL THEN RAISE EXCEPTION 'CANAL_REQUISICAO_INVALIDA';END IF;
 IF p_conteudo IS NULL OR char_length(btrim(p_conteudo)) NOT BETWEEN 1 AND 2000
  OR p_conteudo ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
  RAISE EXCEPTION 'CANAL_CONTEUDO_INVALIDO';END IF;
 -- Ordem global: ator → requisição → projeto → revalidação. Não chamar
 -- _exigir_canal antes do advisory de requisição. Locks legados são reentrantes.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:mensagem:requisicao:'||v_ator::text||':'||p_requisicao_cliente::text,0));
 PERFORM sgtca._exigir_canal(p_id_projeto);
 SELECT * INTO v_m FROM public.enviar_mensagem_projeto(gen_random_uuid(),p_id_projeto,p_id_versao,v_ator,p_requisicao_cliente,p_conteudo);
 -- O primitivo pode esperar pelo lock da versão. Vigências usam o relógio
 -- atual, portanto revalidar também depois dessa espera, inclusive no replay.
 -- Todos os locks anteriores permanecem retidos e são reentrantes; uma
 -- recusa reverte mensagem, contador e aviso na mesma transação.
 PERFORM sgtca._exigir_canal(p_id_projeto);
 SELECT jsonb_build_object('id',u.id,'nome',u.nome,'funcao',u.funcao) INTO v_autor
 FROM public.usuarios u WHERE u.id=v_m.enviado_por;
 RETURN jsonb_build_object('id',v_m.id,'id_projeto',v_m.id_projeto,'id_versao',v_m.id_versao,
  'enviado_por',v_m.enviado_por,'conteudo',v_m.conteudo,'criado_em',v_m.criado_em,
  'ordem_canal',v_m.ordem_canal::text,'autor',v_autor);
END $$;
ALTER FUNCTION sgtca.modelo_canal_mensagens(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.enviar_mensagem_canal(uuid,uuid,uuid,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.modelo_canal_mensagens(uuid),sgtca.enviar_mensagem_canal(uuid,uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.modelo_canal_mensagens(uuid),sgtca.enviar_mensagem_canal(uuid,uuid,uuid,text) TO sgtca_api;
-- EXECUTE legado e escrita service_role residual permanecem inventariados:
-- esta migração não conclui a substituição integral de privilégios F02.
COMMIT;

