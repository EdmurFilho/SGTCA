-- Descoberta mínima das bancas atribuídas. Cada abertura de documento e cada
-- futura avaliação continuam sujeitos às respectivas RPCs transacionais.
BEGIN;

CREATE FUNCTION sgtca.listar_minhas_bancas(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_banca uuid,posicao text,estado_acesso text,tema text,id_versao uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_reg record; v_versao uuid; v_agora timestamptz;
        v_count integer:=0; v_leitura boolean;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN
  RAISE EXCEPTION 'BANCA_LIMITE_INVALIDO'; END IF;

 -- A relação de membros é a única fonte de descoberta. Os locks impedem que
 -- uma mudança de composição/projeto passe entre a leitura e o retorno.
 FOR v_reg IN
  SELECT b.id,b.id_projeto,b.id_versao_congelada,b.estado,b.leitura_liberada,
    b.avaliacao_liberada,b.avaliacao_inicio,b.avaliacao_fim,b.rubrica_publicada,
    m.posicao,m.id_usuario,p.id_professor,p.status AS estado_projeto,p.tema_proposto
  FROM sgtca.membros_banca m
  JOIN sgtca.bancas_projeto b ON b.id=m.id_banca
  JOIN public.projetos_tca p ON p.id=b.id_projeto
  WHERE m.id_usuario=v_ator AND (p_cursor IS NULL OR b.id>p_cursor)
  ORDER BY b.id FOR SHARE OF m,b,p
 LOOP
  IF (v_reg.estado='preparada' AND v_reg.estado_projeto IS DISTINCT FROM 'em_producao')
    OR (v_reg.estado='enviada' AND v_reg.estado_projeto IS DISTINCT FROM 'enviado_banca')
    OR v_reg.estado NOT IN ('preparada','enviada') THEN CONTINUE; END IF;
  IF v_reg.posicao='orientador' THEN
   IF v_reg.id_professor IS DISTINCT FROM v_ator OR
    sgtca._possui_permissao(v_ator,'projeto.orientado.acessar',
      ARRAY['projeto'],ARRAY[v_reg.id_projeto]) IS NOT TRUE THEN CONTINUE; END IF;
  ELSIF v_reg.posicao IN ('especialista','terceiro') THEN
   IF sgtca._possui_permissao(v_ator,'banca.atribuida.acessar',
      ARRAY['projeto','banca'],ARRAY[v_reg.id_projeto,v_reg.id]) IS NOT TRUE THEN CONTINUE; END IF;
  ELSE CONTINUE; END IF;

  v_versao:=NULL; v_leitura:=false;
  IF v_reg.estado='enviada' AND v_reg.leitura_liberada IS TRUE THEN
   SELECT v.id INTO v_versao FROM public.versoes_projeto v
    WHERE v.id=v_reg.id_versao_congelada AND v.id_projeto=v_reg.id_projeto
      AND v.congelada_banca IS TRUE AND v.estado='pronto'
      AND v.inspecao_estado='aprovado' FOR SHARE;
   v_leitura:=FOUND;
  END IF;
  id_banca:=v_reg.id; posicao:=v_reg.posicao;
  tema:=CASE WHEN v_leitura THEN v_reg.tema_proposto ELSE NULL END;
  id_versao:=CASE WHEN v_leitura THEN v_versao ELSE NULL END;
  IF v_reg.estado='preparada' THEN estado_acesso:='aguardando_envio';
  ELSIF NOT v_leitura THEN estado_acesso:='aguardando_leitura';
  ELSE
   v_agora:=clock_timestamp();
   estado_acesso:=CASE WHEN v_reg.avaliacao_liberada IS TRUE
     AND v_reg.rubrica_publicada IS TRUE
     AND v_reg.avaliacao_inicio IS NOT NULL AND v_reg.avaliacao_fim IS NOT NULL
     AND v_agora>=v_reg.avaliacao_inicio AND v_agora<v_reg.avaliacao_fim
    THEN 'avaliacao_liberada' ELSE 'leitura_liberada' END;
  END IF;
  RETURN NEXT;
  v_count:=v_count+1;
  EXIT WHEN v_count>=p_limite;
 END LOOP;
END $$;
ALTER FUNCTION sgtca.listar_minhas_bancas(integer,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_minhas_bancas(integer,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.listar_minhas_bancas(integer,uuid) TO sgtca_api;
COMMIT;
