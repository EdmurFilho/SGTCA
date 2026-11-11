-- P4: liberações explícitas independentes. Gate preparatório, sem notas/rubricas.
BEGIN;
ALTER TABLE sgtca.bancas_projeto
 ADD COLUMN leitura_liberada BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN avaliacao_liberada BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN avaliacao_inicio TIMESTAMPTZ,
 ADD COLUMN avaliacao_fim TIMESTAMPTZ,
 ADD CONSTRAINT chk_banca_janela CHECK (
  (avaliacao_inicio IS NULL AND avaliacao_fim IS NULL) OR
  (avaliacao_inicio IS NOT NULL AND avaliacao_fim IS NOT NULL
   AND isfinite(avaliacao_inicio) AND isfinite(avaliacao_fim) AND avaliacao_inicio<avaliacao_fim)),
 ADD CONSTRAINT chk_banca_liberacoes CHECK (
  (NOT leitura_liberada OR estado='enviada') AND
  (NOT avaliacao_liberada OR (leitura_liberada AND avaliacao_inicio IS NOT NULL AND avaliacao_fim IS NOT NULL)));

CREATE FUNCTION sgtca.configurar_liberacao_banca(
 p_id_banca UUID,p_leitura_liberada BOOLEAN,p_avaliacao_liberada BOOLEAN,
 p_avaliacao_inicio TIMESTAMPTZ,p_avaliacao_fim TIMESTAMPTZ,p_motivo TEXT
) RETURNS sgtca.bancas_projeto
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_projeto UUID; v_banca sgtca.bancas_projeto%ROWTYPE;
        v_antes JSONB;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL OR p_leitura_liberada IS NULL OR p_avaliacao_liberada IS NULL
    OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN
  RAISE EXCEPTION 'BANCA_LIBERACAO_ENTRADA_INVALIDA'; END IF;
 IF (p_avaliacao_inicio IS NULL) IS DISTINCT FROM (p_avaliacao_fim IS NULL)
    OR (p_avaliacao_inicio IS NOT NULL AND (NOT isfinite(p_avaliacao_inicio)
      OR NOT isfinite(p_avaliacao_fim) OR p_avaliacao_inicio>=p_avaliacao_fim))
    OR (p_avaliacao_liberada AND (NOT p_leitura_liberada OR p_avaliacao_inicio IS NULL)) THEN
  RAISE EXCEPTION 'BANCA_JANELA_INVALIDA'; END IF;
 SELECT id_projeto INTO v_projeto FROM sgtca.bancas_projeto WHERE id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca WHERE id=v_projeto AND status='enviado_banca' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto WHERE id=p_id_banca FOR UPDATE;
 IF NOT FOUND OR v_banca.estado IS DISTINCT FROM 'enviada' THEN
  RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 -- As duas liberações são decisões distintas, inclusive se o cliente tentar
 -- ativar ambos os campos em uma única chamada.
 IF p_avaliacao_liberada AND v_banca.leitura_liberada IS NOT TRUE THEN
  RAISE EXCEPTION 'BANCA_LEITURA_NAO_LIBERADA'; END IF;
 -- Desabilitar é permitido mesmo se o documento foi recolocado em quarentena.
 IF p_leitura_liberada THEN
  PERFORM 1 FROM public.versoes_projeto WHERE id=v_banca.id_versao_congelada
   AND id_projeto=v_projeto AND congelada_banca IS TRUE AND estado='pronto'
   AND inspecao_estado='aprovado' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 END IF;
 v_antes:=jsonb_build_object('leitura_liberada',v_banca.leitura_liberada,
   'avaliacao_liberada',v_banca.avaliacao_liberada,'avaliacao_inicio',v_banca.avaliacao_inicio,
   'avaliacao_fim',v_banca.avaliacao_fim);
 UPDATE sgtca.bancas_projeto SET leitura_liberada=p_leitura_liberada,
  avaliacao_liberada=p_avaliacao_liberada,avaliacao_inicio=p_avaliacao_inicio,
  avaliacao_fim=p_avaliacao_fim WHERE id=p_id_banca RETURNING * INTO v_banca;
 PERFORM sgtca._registrar_evento(v_ator,'banca.liberacao_configurada','banca',p_id_banca,
  jsonb_build_object('anterior',v_antes,'novo',jsonb_build_object('leitura_liberada',p_leitura_liberada,
   'avaliacao_liberada',p_avaliacao_liberada,'avaliacao_inicio',p_avaliacao_inicio,
   'avaliacao_fim',p_avaliacao_fim),'motivo',btrim(p_motivo)));
 RETURN v_banca;
END $$;

-- Autoriza apenas o gate temporal/contextual. Não concede escrita de notas:
-- RPC futura de avaliação deverá validar rubrica congelada e regras obrigatórias
-- na mesma transação da gravação. O retorno não é credencial reutilizável.
CREATE FUNCTION sgtca.autorizar_acesso_banca(p_id_banca UUID,p_finalidade TEXT)
RETURNS TABLE(id_banca UUID,id_projeto UUID,id_versao UUID)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_projeto UUID; v_orientador UUID;
 v_banca sgtca.bancas_projeto%ROWTYPE; v_posicao TEXT; v_agora TIMESTAMPTZ;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL OR p_finalidade IS NULL OR p_finalidade NOT IN ('leitura','avaliacao') THEN
  RAISE EXCEPTION 'BANCA_ACESSO_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 SELECT p.id_professor INTO v_orientador FROM public.projetos_tca p
  WHERE p.id=v_projeto AND p.status='enviado_banca' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR SHARE;
 IF NOT FOUND OR v_banca.estado IS DISTINCT FROM 'enviada' THEN
  RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT m.posicao INTO v_posicao FROM sgtca.membros_banca m
  WHERE m.id_banca=p_id_banca AND m.id_usuario=v_ator FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 IF v_posicao='orientador' THEN
  IF v_orientador IS DISTINCT FROM v_ator OR sgtca._possui_permissao(v_ator,
   'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[v_projeto]) IS NOT TRUE THEN
   RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 ELSE
  IF sgtca._possui_permissao(v_ator,'banca.atribuida.acessar',
    ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]) IS NOT TRUE THEN
   RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 END IF;
 IF v_banca.leitura_liberada IS NOT TRUE THEN RAISE EXCEPTION 'BANCA_LEITURA_NAO_LIBERADA'; END IF;
 PERFORM 1 FROM public.versoes_projeto v WHERE v.id=v_banca.id_versao_congelada
  AND v.id_projeto=v_projeto AND v.congelada_banca IS TRUE AND v.estado='pronto'
  AND v.inspecao_estado='aprovado' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 -- Relógio após todos os locks: uma espera não estende a janela.
 v_agora:=clock_timestamp();
 IF p_finalidade='avaliacao' AND (v_banca.avaliacao_liberada IS NOT TRUE
   OR v_banca.avaliacao_inicio IS NULL OR v_banca.avaliacao_fim IS NULL
   OR v_agora<v_banca.avaliacao_inicio OR v_agora>=v_banca.avaliacao_fim) THEN
  RAISE EXCEPTION 'BANCA_AVALIACAO_NAO_LIBERADA'; END IF;
 PERFORM sgtca._registrar_evento(v_ator,'banca.gate_autorizado','banca',p_id_banca,
  jsonb_build_object('finalidade',p_finalidade,'id_versao',v_banca.id_versao_congelada));
 RETURN QUERY SELECT p_id_banca,v_projeto,v_banca.id_versao_congelada;
END $$;
ALTER FUNCTION sgtca.configurar_liberacao_banca(UUID,BOOLEAN,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ,TEXT) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.autorizar_acesso_banca(UUID,TEXT) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.configurar_liberacao_banca(UUID,BOOLEAN,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ,TEXT),
 sgtca.autorizar_acesso_banca(UUID,TEXT) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.configurar_liberacao_banca(UUID,BOOLEAN,BOOLEAN,TIMESTAMPTZ,TIMESTAMPTZ,TEXT),
 sgtca.autorizar_acesso_banca(UUID,TEXT) TO sgtca_api;
COMMIT;
