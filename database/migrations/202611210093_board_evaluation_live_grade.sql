-- F3-C (plano METIS 3.3): nota calculada ao vivo na tela de avaliação da banca.
-- Somente leitura. Nenhuma permissão nova, nenhuma tabela nova, nenhuma regra de avaliação muda.
--
-- calcular_minha_nota_banca(banca, notas): o avaliador manda as notas que estão na tela (ainda não salvas) e recebe a
--   nota calculada pelo MESMO cálculo do servidor que salvar/consultar já devolvem (_dto_avaliacao_membro, 053):
--   _nota_avaliador_segura com o modelo efetivo da banca e _arredondar_nota com as casas e o modo do modelo.
--   Como em 053, a nota só existe com TODOS os critérios preenchidos; antes disso volta nula com quantos faltam.
--   - Mesmo portão do avaliador (_autorizar_avaliacao_banca, 053): membro da banca, sem ausência registrada, leitura
--     liberada, versão congelada válida, janela de avaliação aberta (não suspensa nem encerrada), rubrica publicada e
--     modelo aplicado. Fora disso, os mesmos erros de sempre.
--   - Avaliação já confirmada: recusa (AVALIACAO_CONFIRMADA_IMUTAVEL). Não há o que recalcular; a nota confirmada vem
--     de consultar_minha_avaliacao_banca.
--   - Mesmas validações de nota de salvar_avaliacao_banca (ordem 1..20 sem repetir, nota >= 0, casas do modelo,
--     nota <= nota máxima do critério). Comentários não entram (não mudam a nota).
--   - Só a própria conta: recebe as notas do pedido, não lê nem devolve nada de outros membros.
--   - Não grava nada: nenhuma avaliação, nenhuma operação de idempotência, nenhum evento de auditoria (como
--     consultar_minha_avaliacao_banca). O rascunho e a confirmação continuam auditados pelas RPCs de 053.
BEGIN;

CREATE FUNCTION sgtca.calcular_minha_nota_banca(p_id_banca uuid,p_notas jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; v_item jsonb; v_ordem integer; v_nota numeric; v_vistos integer[]:=ARRAY[]::integer[];
        v_valores jsonb:='{}'::jsonb; v_total integer; v_calc numeric; v_invalido boolean:=false;
BEGIN
 IF p_id_banca IS NULL OR p_notas IS NULL OR jsonb_typeof(p_notas)<>'array' OR jsonb_array_length(p_notas)>20 THEN
  RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO g FROM sgtca._autorizar_avaliacao_banca(p_id_banca);
 IF EXISTS(SELECT 1 FROM sgtca.avaliacoes_membro_banca a WHERE a.id_banca=p_id_banca AND a.id_membro=g.id_ator AND a.estado='confirmada') THEN
  RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
 FOR v_item IN SELECT e FROM jsonb_array_elements(p_notas) e LOOP
  IF jsonb_typeof(v_item)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(v_item) k WHERE k NOT IN ('ordem','nota'))
     OR jsonb_typeof(v_item->'ordem')<>'number' OR jsonb_typeof(v_item->'nota')<>'number' THEN
   RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_ordem:=(v_item->>'ordem')::numeric; v_nota:=(v_item->>'nota')::numeric;
  IF (v_item->>'ordem')::numeric<>v_ordem OR v_ordem NOT BETWEEN 1 AND 20 OR v_ordem=ANY(v_vistos)
     OR v_nota<0 OR v_nota<>round(v_nota,(g.modelo->>'casas_decimais')::int) THEN RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  PERFORM 1 FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=p_id_banca AND c.ordem=v_ordem AND v_nota<=c.nota_maxima;
  IF NOT FOUND THEN RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_vistos:=v_vistos||v_ordem;
  v_valores:=v_valores||jsonb_build_object('c'||v_ordem,v_nota);
 END LOOP;
 v_total:=jsonb_array_length(g.modelo->'criterios');
 IF cardinality(v_vistos)=v_total THEN
  v_calc:=sgtca._nota_avaliador_segura(g.modelo,v_valores);
  v_invalido:=v_calc IS NULL;
  v_calc:=sgtca._arredondar_nota(v_calc,(g.modelo->>'casas_decimais')::int,g.modelo->>'arredondamento');
 END IF;
 RETURN jsonb_build_object('completa',cardinality(v_vistos)=v_total,'faltam',v_total-cardinality(v_vistos),
  'nota_calculada',v_calc,'calculo_invalido',v_invalido,
  'casas_decimais',(g.modelo->>'casas_decimais')::int,'nota_maxima',(g.modelo->>'nota_maxima')::numeric);
END $$;

ALTER FUNCTION sgtca.calcular_minha_nota_banca(uuid,jsonb) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.calcular_minha_nota_banca(uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.calcular_minha_nota_banca(uuid,jsonb) TO sgtca_api;
COMMIT;
