-- J04 (decisões do usuário, 08/11/2026):
-- 1) A nota não decide a aprovação (é atividade com nota no boletim). Como a maioria dos alunos não corrige o trabalho
--    depois da banca, o TCA do sistema publicado no acervo pode exibir a nota final, os pareceres e os comentários por
--    critério da banca — sem as notas individuais e com os membros identificados SÓ pela função. A coordenação decide
--    na publicação ("Exibir nota e pareceres da banca"). O conteúdo é congelado no momento da publicação.
-- 2) "Meus TCAs no acervo" (menu do perfil): além de retirar, o aluno que recusou (ou revogou) pode permitir a
--    publicação pelo mesmo caminho; e, enquanto não publicado, retirar a autorização. Vale pela titularidade do projeto
--    (quem já se formou continua decidindo). A coordenação é avisada quando um TCA concluído passa a ser autorizado.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.publicar_item_acervo(uuid,boolean,boolean,text)') IS NULL OR to_regprocedure('sgtca.listar_meus_tcas_publicados()') IS NULL
  OR to_regclass('sgtca.pedidos_retirada_acervo') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

ALTER TABLE sgtca.itens_acervo ADD COLUMN avaliacao_publica jsonb;
ALTER TABLE sgtca.itens_acervo ADD CONSTRAINT chk_acervo_avaliacao_064
 CHECK (avaliacao_publica IS NULL OR (origem='sgtca' AND jsonb_typeof(avaliacao_publica)='object'));

-- Instantâneo público da avaliação: nota final + pareceres/comentários das avaliações confirmadas, por função.
CREATE FUNCTION sgtca._avaliacao_publica_banca(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_banca uuid; v_res jsonb;
BEGIN
 SELECT c.id_banca INTO v_banca FROM sgtca.conclusoes_projeto c WHERE c.id_projeto=p_id_projeto;
 IF v_banca IS NULL THEN RETURN NULL; END IF;
 v_res:=sgtca._resultado_banca(v_banca,false);
 IF v_res->>'nota_final' IS NULL THEN RETURN NULL; END IF;
 -- Com um só membro presente, a nota final seria a nota individual dele: não há avaliação publicável.
 IF (SELECT count(*) FROM sgtca.avaliacoes_membro_banca a WHERE a.id_banca=v_banca AND a.estado='confirmada')<2 THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('nota_final',v_res->'nota_final','nota_maxima',v_res->'nota_maxima','casas_decimais',v_res->'casas_decimais',
  'membros',COALESCE((
   SELECT jsonb_agg(m.obj ORDER BY m.ord) FROM (
    SELECT CASE a.posicao WHEN 'orientador' THEN 1 WHEN 'especialista' THEN 2 ELSE 3 END AS ord,
     -- Texto alterado pela coordenação (053) é sinalizado: não é publicado como se fosse só do membro.
     jsonb_build_object('funcao',a.posicao,'parecer',a.parecer,
      'alterado_pela_coordenacao',EXISTS(SELECT 1 FROM sgtca.historico_avaliacao_banca h WHERE h.id_avaliacao=a.id),'comentarios',COALESCE((
       SELECT jsonb_agg(jsonb_build_object('criterio',c.nome,'comentario',n.comentario) ORDER BY n.ordem)
       FROM sgtca.notas_avaliacao_banca n JOIN sgtca.criterios_rubrica_banca c ON c.id_banca=n.id_banca AND c.ordem=n.ordem
       WHERE n.id_avaliacao=a.id AND n.comentario IS NOT NULL),'[]'::jsonb)) AS obj
    FROM sgtca.avaliacoes_membro_banca a
    WHERE a.id_banca=v_banca AND a.estado='confirmada'
     AND (a.parecer IS NOT NULL OR EXISTS(SELECT 1 FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=a.id AND n.comentario IS NOT NULL))) m),'[]'::jsonb));
END $$;

-- Publicar com a nova escolha (substitui a assinatura de 4 argumentos).
DROP FUNCTION sgtca.publicar_item_acervo(uuid,boolean,boolean,text);
CREATE FUNCTION sgtca.publicar_item_acervo(p_id uuid,p_exibir_autores boolean,p_exibir_orientador boolean,p_exibir_avaliacao boolean,p_fundamento text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.itens_acervo; v_agora timestamptz:=clock_timestamp(); v_republicacao boolean; v_projeto uuid; v_avaliacao jsonb;
BEGIN
 IF p_id IS NULL OR p_exibir_autores IS NULL OR p_exibir_orientador IS NULL OR p_exibir_avaliacao IS NULL OR p_fundamento IS NULL
  OR char_length(btrim(p_fundamento)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 SELECT i.id_projeto INTO v_projeto FROM sgtca.itens_acervo i WHERE i.id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 IF v_projeto IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0)); END IF;
 v:=sgtca._travar_item_acervo_054(p_id,false);
 IF v.estado NOT IN ('rascunho','retirado') THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 -- Trabalhos históricos não têm avaliação no sistema.
 IF p_exibir_avaliacao AND v.origem<>'sgtca' THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_AVALIACAO'; END IF;
 IF v.origem='sgtca' AND sgtca._projeto_pronto_acervo(v.id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_AUTORIZACAO'; END IF;
 IF v.origem='sgtca' AND v.sha256_arquivo IS DISTINCT FROM sgtca._sha_versao_final_projeto(v.id_projeto) THEN RAISE EXCEPTION 'SGTCA_ACERVO_ARQUIVO_DIVERGENTE'; END IF;
 IF v.arquivo_inspecionado_em IS NULL OR NOT EXISTS(SELECT 1 FROM sgtca.arquivos_acervo a WHERE a.id_item=v.id AND a.estado='aprovado'
   AND a.chave=v.chave_arquivo_privado AND a.sha256=v.sha256_arquivo) THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_ARQUIVO'; END IF;
 IF p_exibir_autores AND cardinality(v.autores_registro)=0 OR p_exibir_orientador AND v.orientador_registro IS NULL THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 IF p_exibir_avaliacao THEN
  v_avaliacao:=sgtca._avaliacao_publica_banca(v.id_projeto);
  IF v_avaliacao IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_AVALIACAO'; END IF;
 END IF;
 v_republicacao:=v.estado='retirado';
 UPDATE sgtca.itens_acervo SET estado='publicado',publicado_em=v_agora,publicado_por=v_ator,retirado_em=NULL,retirado_por=NULL,motivo_retirada=NULL,
  aprovado_em=COALESCE(aprovado_em,v_agora),concluido_em=COALESCE(concluido_em,v_agora),publicavel_decisao_em=v_agora,decisao_fundamento=btrim(p_fundamento),
  autoria_liberada=(p_exibir_autores OR p_exibir_orientador),
  autores_publicos=CASE WHEN p_exibir_autores THEN autores_registro ELSE ARRAY[]::text[] END,
  orientador_publico=CASE WHEN p_exibir_orientador THEN orientador_registro END,
  avaliacao_publica=v_avaliacao,atualizado_em=v_agora
  WHERE id=v.id RETURNING * INTO v;
 PERFORM sgtca._registrar_evento(v_ator,CASE WHEN v_republicacao THEN 'acervo.item_republicado' ELSE 'acervo.item_publicado' END,'item_acervo',v.id,
  jsonb_build_object('exibe_autores',p_exibir_autores,'exibe_orientador',p_exibir_orientador,'exibe_avaliacao',p_exibir_avaliacao,
   'fundamento',btrim(p_fundamento),'origem',v.origem));
 RETURN sgtca._resumo_rascunho_acervo(v);
END $$;

-- Leitor: detalhe traz a avaliação publicada (quando houver). Visibilidade igual à 063.
CREATE OR REPLACE FUNCTION sgtca.consultar_item_acervo(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_resultado JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.publicado.consultar');
    IF p_id IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    SELECT jsonb_build_object(
        'id', a.id, 'title', a.titulo, 'theme', a.tema, 'abstract', a.resumo,
        'keywords', a.palavras_chave, 'year', a.ano, 'area', a.area,
        'authors', a.autores_publicos, 'advisor', a.orientador_publico,
        'evaluation', a.avaliacao_publica
    ) INTO v_resultado
    FROM sgtca.itens_acervo a WHERE a.id = p_id AND a.estado = 'publicado' AND sgtca._item_acervo_visivel_063(a);
    IF v_resultado IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    RETURN v_resultado;
END $$;

CREATE OR REPLACE FUNCTION sgtca._resumo_rascunho_acervo(p_item sgtca.itens_acervo)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object(
        'id', p_item.id, 'origin', p_item.origem, 'originRef', p_item.referencia_origem,
        'title', p_item.titulo, 'theme', p_item.tema, 'abstract', p_item.resumo,
        'keywords', p_item.palavras_chave, 'year', p_item.ano, 'area', p_item.area,
        'authors', p_item.autores_registro, 'advisor', p_item.orientador_registro,
        'state', p_item.estado, 'createdAt', p_item.criado_em, 'updatedAt', p_item.atualizado_em,
        'publishedAt', p_item.publicado_em, 'withdrawnAt', p_item.retirado_em, 'withdrawReason', p_item.motivo_retirada,
        'deletedAt', p_item.excluido_em, 'hasFile', p_item.arquivo_inspecionado_em IS NOT NULL,
        'showAuthors', cardinality(p_item.autores_publicos) > 0, 'showAdvisor', p_item.orientador_publico IS NOT NULL,
        'showEvaluation', p_item.avaliacao_publica IS NOT NULL,
        'projectId', p_item.id_projeto,
        'consent', CASE WHEN p_item.id_projeto IS NULL THEN NULL
          ELSE COALESCE((SELECT (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao FROM public.projetos_tca p WHERE p.id=p_item.id_projeto),'pendente') END,
        'withdrawalRequestedFor', (SELECT r.efetivo_em FROM sgtca.pedidos_retirada_acervo r WHERE (r.id_item=p_item.id OR r.id_projeto=p_item.id_projeto) AND r.estado='pendente' LIMIT 1)
    );
$$;

-- Titularidade: conta ativa e dono do projeto (não depende do ciclo). Trava o projeto (advisory) como as demais RPCs.
CREATE FUNCTION sgtca._exigir_titular_projeto_064(p_id_projeto uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL OR NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE)
  OR NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=p_id_projeto AND p.id_aluno=v_ator) THEN
  RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca p WHERE p.id=p_id_projeto AND p.id_aluno=v_ator FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 RETURN v_ator;
END $$;

-- "Meus TCAs no acervo": TCAs concluídos do aluno (aprovados) e qualquer projeto dele com item do sistema no acervo.
DROP FUNCTION sgtca.listar_meus_tcas_publicados();
CREATE FUNCTION sgtca.listar_meus_tcas_acervo() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_t sgtca.termos_autorizacao_acervo;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE) THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 SELECT * INTO v_t FROM sgtca.termos_autorizacao_acervo t ORDER BY t.versao DESC LIMIT 1;
 RETURN jsonb_build_object('termo',jsonb_build_object('versao',v_t.versao,'texto',v_t.texto,'minuta',v_t.minuta),'agora',clock_timestamp(),
  'tcas',COALESCE((
  SELECT jsonb_agg(x.obj ORDER BY x.ordem DESC NULLS LAST,x.id) FROM (
   SELECT p.id,COALESCE(c.versao_final_confirmada_em,p.criado_em) AS ordem,
    jsonb_build_object('id_projeto',p.id,'titulo',COALESCE(it.titulo,p.tema_proposto),
     'ano',COALESCE(it.ano,extract(year FROM c.versao_final_confirmada_em AT TIME ZONE 'America/Sao_Paulo')::integer),
     'autorizacao',COALESCE((sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao,'pendente'),
     'item',CASE WHEN it.id IS NULL THEN NULL ELSE jsonb_build_object('id',it.id,
       'estado',CASE it.estado WHEN 'publicado' THEN 'publicado' WHEN 'retirado' THEN 'retirado' ELSE 'em_preparo' END,
       'publicado_em',it.publicado_em,'retirado_em',it.retirado_em) END,
     'pedido',(SELECT sgtca._pedido_retirada_dto_063(r) FROM sgtca.pedidos_retirada_acervo r WHERE r.id_projeto=p.id
       ORDER BY CASE r.estado WHEN 'pendente' THEN 0 WHEN 'aplicado' THEN 1 ELSE 2 END,r.solicitado_em DESC LIMIT 1)) AS obj
   FROM public.projetos_tca p
   LEFT JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
   LEFT JOIN LATERAL (SELECT i.* FROM sgtca.itens_acervo i WHERE i.id_projeto=p.id AND i.estado<>'excluido'
     ORDER BY (i.estado='publicado') DESC,i.criado_em DESC LIMIT 1) it ON true
   WHERE p.id_aluno=v_ator AND (p.status::text='aprovado' OR it.id IS NOT NULL)) x),'[]'::jsonb));
END $$;

CREATE POLICY sgtca_owner_aviso_autorizacao_064 ON public.notificacoes FOR INSERT TO sgtca_owner
 WITH CHECK(tipo='sistema' AND link='/archive-admin' AND titulo='Autorização de publicação no acervo'
   AND chave_dedup ~ '^autorizacao:[0-9a-f-]{36}:[0-9]{8}$');

-- Permitir a publicação (TCA concluído): grava "autoriza" com o termo vigente e avisa a coordenação.
CREATE FUNCTION sgtca.permitir_publicacao_acervo(p_id_projeto uuid,p_versao_termo integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_t sgtca.termos_autorizacao_acervo; v_a sgtca.autorizacoes_acervo_aluno; v_seq bigint; v_titulo text;
BEGIN
 IF p_versao_termo IS NULL THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca._exigir_titular_projeto_064(p_id_projeto);
 IF NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=p_id_projeto AND p.status::text='aprovado' AND p.arquivado_em IS NULL) THEN RAISE EXCEPTION 'ACERVO_RETIRADA_ESTADO_INVALIDO'; END IF;
 v_a:=sgtca._decisao_vigente_acervo(p_id_projeto,v_ator);
 IF v_a.id IS NOT NULL AND v_a.decisao='autoriza' THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_JA_VIGENTE'; END IF;
 SELECT * INTO v_t FROM sgtca.termos_autorizacao_acervo t ORDER BY t.versao DESC LIMIT 1;
 IF v_t.versao<>p_versao_termo THEN RAISE EXCEPTION 'ACERVO_TERMO_DESATUALIZADO'; END IF;
 INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
  VALUES(p_id_projeto,v_ator,'autoriza',v_t.versao,v_t.sha256,'meu_tca') RETURNING seq INTO v_seq;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.autorizacao_concedida','projeto',p_id_projeto,
  jsonb_build_object('versao_termo',v_t.versao,'sha256_termo',v_t.sha256,'origem','meus_tcas_acervo'));
 SELECT p.tema_proposto INTO v_titulo FROM public.projetos_tca p WHERE p.id=p_id_projeto;
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT DISTINCT u.id,'sistema','Autorização de publicação no acervo',
  left('O autor do TCA "'||COALESCE(v_titulo,'sem título')||'" autorizou a publicação no acervo. Veja "Prontos para o acervo" ou o item já cadastrado.',500),
  -- No máximo um aviso por projeto por dia (São Paulo): alternar autorizar/retirar não inunda a coordenação.
  '/archive-admin','autorizacao:'||p_id_projeto::text||':'||to_char(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo','YYYYMMDD')
 FROM sgtca.atribuicoes_funcoes a JOIN public.usuarios u ON u.id=a.id_usuario AND u.ativo IS TRUE
 WHERE a.funcao_codigo='coordenacao' AND a.revogada_em IS NULL AND a.inicio_em<=clock_timestamp() AND (a.fim_em IS NULL OR a.fim_em>clock_timestamp())
 ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('autorizacao','autoriza');
END $$;

-- Retirar a autorização antes da publicação (imediato). Publicado: só pelo pedido de retirada.
CREATE FUNCTION sgtca.retirar_autorizacao_acervo_titular(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_a sgtca.autorizacoes_acervo_aluno;
BEGIN
 v_ator:=sgtca._exigir_titular_projeto_064(p_id_projeto);
 IF sgtca._projeto_publicado_acervo_063(p_id_projeto) THEN RAISE EXCEPTION 'ACERVO_REVOGACAO_PELO_ACERVO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.pedidos_retirada_acervo r WHERE r.id_projeto=p_id_projeto AND r.estado='pendente') THEN RAISE EXCEPTION 'ACERVO_RETIRADA_JA_SOLICITADA'; END IF;
 v_a:=sgtca._decisao_vigente_acervo(p_id_projeto,v_ator);
 IF v_a.id IS NULL OR v_a.decisao<>'autoriza' THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_NAO_VIGENTE'; END IF;
 INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
  VALUES(p_id_projeto,v_ator,'revoga',v_a.versao_termo,v_a.sha256_termo,'meu_tca');
 PERFORM sgtca._registrar_evento(v_ator,'acervo.autorizacao_revogada','projeto',p_id_projeto,
  jsonb_build_object('versao_termo',v_a.versao_termo,'origem','meus_tcas_acervo'));
 RETURN jsonb_build_object('autorizacao','revoga');
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._avaliacao_publica_banca(uuid)','sgtca.publicar_item_acervo(uuid,boolean,boolean,boolean,text)',
  'sgtca.consultar_item_acervo(uuid)','sgtca._resumo_rascunho_acervo(sgtca.itens_acervo)','sgtca._exigir_titular_projeto_064(uuid)',
  'sgtca.listar_meus_tcas_acervo()','sgtca.permitir_publicacao_acervo(uuid,integer)','sgtca.retirar_autorizacao_acervo_titular(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.publicar_item_acervo(uuid,boolean,boolean,boolean,text),sgtca.consultar_item_acervo(uuid),
 sgtca.listar_meus_tcas_acervo(),sgtca.permitir_publicacao_acervo(uuid,integer),sgtca.retirar_autorizacao_acervo_titular(uuid) TO sgtca_api;
COMMIT;
