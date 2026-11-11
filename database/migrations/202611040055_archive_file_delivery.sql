-- J04/A3: leitura autenticada do arquivo do acervo publicado.
-- Decisões de 04/11/2026: qualquer pessoa registrada vê (prévia); professores e coordenação também baixam.
-- Prévia exige repositorio.publicado.consultar (todas as funções institucionais já a possuem);
-- download exige a nova permissão repositorio.arquivo.baixar (professor_orientador, avaliador, coordenacao).
-- Só entrega item 'publicado' cujo arquivo foi aprovado pela inspeção da 054 (mesma chave, hash e tamanho).
-- Itens publicados antes da 054 sem arquivo inspecionado nesta fila ficam indisponíveis (nunca entregues).
-- Cada autorização inicial é auditada (uso, sem hash nem chave). Retirada do item revoga acessos futuros.
BEGIN;

DO $$ BEGIN
 IF to_regclass('sgtca.arquivos_acervo') IS NULL OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR NOT EXISTS(SELECT 1 FROM sgtca.permissoes WHERE codigo='repositorio.publicado.consultar')
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

INSERT INTO sgtca.permissoes(codigo,descricao)
VALUES ('repositorio.arquivo.baixar','Baixar o PDF de trabalhos publicados no acervo (professores e coordenação).')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
SELECT f.codigo,'repositorio.arquivo.baixar' FROM sgtca.funcoes_institucionais f
 WHERE f.codigo IN ('professor_orientador','avaliador','coordenacao')
ON CONFLICT DO NOTHING;

-- Arquivo entregável do item publicado (ou nada). Sem efeitos colaterais.
CREATE FUNCTION sgtca._arquivo_publicado_acervo_055(p_item uuid)
RETURNS TABLE(chave text,sha256 text,tamanho bigint,tipo text,titulo text,ano integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.chave,a.sha256,a.tamanho,a.tipo,i.titulo,i.ano FROM sgtca.itens_acervo i
  JOIN sgtca.arquivos_acervo a ON a.id_item=i.id AND a.estado='aprovado' AND a.chave=i.chave_arquivo_privado
   AND a.sha256=i.sha256_arquivo AND a.inspecionado_em=i.arquivo_inspecionado_em
  WHERE i.id=p_item AND i.estado='publicado' AND i.tipo_arquivo='application/pdf' $$;

CREATE FUNCTION sgtca.consultar_acesso_arquivo_acervo(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_tamanho bigint;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.publicado.consultar');
 IF p_item IS NULL OR NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id=p_item AND i.estado='publicado') THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 SELECT f.tamanho INTO v_tamanho FROM sgtca._arquivo_publicado_acervo_055(p_item) f;
 RETURN jsonb_build_object('disponivel',v_tamanho IS NOT NULL,'tamanho',v_tamanho,
  'pode_baixar',v_tamanho IS NOT NULL AND sgtca._possui_permissao(v_ator,'repositorio.arquivo.baixar',ARRAY[]::text[],ARRAY[]::uuid[]) IS TRUE);
END $$;

-- p_registrar=true na autorização inicial (auditada); false na reconfirmação depois de ler o Storage.
CREATE FUNCTION sgtca._autorizar_arquivo_acervo_055(p_item uuid,p_uso text,p_registrar boolean)
RETURNS TABLE(chave text,sha256 text,tamanho bigint,tipo text,nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; f record;
BEGIN
 IF p_item IS NULL OR p_uso IS NULL OR p_uso NOT IN ('previa','download') THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_permissao(CASE WHEN p_uso='download' THEN 'repositorio.arquivo.baixar' ELSE 'repositorio.publicado.consultar' END);
 IF p_uso='download' THEN PERFORM sgtca.exigir_permissao('repositorio.publicado.consultar'); END IF;
 SELECT * INTO f FROM sgtca._arquivo_publicado_acervo_055(p_item);
 IF NOT FOUND THEN RAISE EXCEPTION 'ARQUIVO_ACERVO_INDISPONIVEL'; END IF;
 IF p_registrar THEN
  PERFORM sgtca._registrar_evento(v_ator,'acervo.arquivo_acessado','item_acervo',p_item,jsonb_build_object('uso',p_uso));
 END IF;
 RETURN QUERY SELECT f.chave,f.sha256,f.tamanho,f.tipo,
  left(regexp_replace(f.titulo,'[^[:alnum:] _-]+','','g'),80)||' ('||f.ano::text||').pdf';
END $$;

CREATE FUNCTION sgtca.autorizar_arquivo_acervo(p_item uuid,p_uso text)
RETURNS TABLE(chave text,sha256 text,tamanho bigint,tipo text,nome text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT * FROM sgtca._autorizar_arquivo_acervo_055(p_item,p_uso,true) $$;
CREATE FUNCTION sgtca.reconfirmar_arquivo_acervo(p_item uuid,p_uso text)
RETURNS TABLE(chave text,sha256 text,tamanho bigint,tipo text,nome text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT * FROM sgtca._autorizar_arquivo_acervo_055(p_item,p_uso,false) $$;

DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure::text AS assinatura,p.proname FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace
   AND p.proname IN ('_arquivo_publicado_acervo_055','consultar_acesso_arquivo_acervo','_autorizar_arquivo_acervo_055',
    'autorizar_arquivo_acervo','reconfirmar_arquivo_acervo') LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f.assinatura);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f.assinatura);
  IF f.proname IN ('consultar_acesso_arquivo_acervo','autorizar_arquivo_acervo','reconfirmar_arquivo_acervo') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f.assinatura);
  END IF;
 END LOOP;
END $$;
COMMIT;
