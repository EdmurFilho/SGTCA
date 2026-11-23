-- F4-C (plano METIS 4.3): ata da banca, sob demanda, em Relatórios.
-- Decisão do dono (22/11): as apresentações são preparação feita em sala; a ata NÃO é automática nem obrigatória.
-- A coordenação escolhe o aluno e gera a ata quando quiser. Nenhum fluxo do aluno, do orientador ou da banca lê
-- ou depende destas funções. Nenhuma tabela nova, nenhuma permissão nova, nenhuma regra de banca muda.
--
-- Permissão: a MESMA do relatório de bancas (065, relatorio_bancas_campanha):
--   _exigir_gestao_campanha_065(campanha, true) = campanhas.gerenciar + banca.gerenciar em ['ciclo','campanha'];
--   e, linha a linha, banca.gerenciar em ['ciclo','campanha','projeto','banca'] (bloqueio por projeto ou banca vale).
--   Com a 098, a coordenação de uma campanha só alcança os projetos inscritos naquela campanha; o projeto precisa
--   ter inscrição CONFIRMADA na campanha pedida e não estar arquivado, então nenhuma campanha "empresta" escopo a outra.
--
-- buscar_atas_banca(campanha, texto): o seletor (.picker) da área "Ata da banca". Busca pelo nome do aluno ou pelo
--   tema, sem acento (_texto_busca_082), texto de 2 a 80 caracteres, teto de 20 com "mais". O detalhe diz se a ata
--   já pode ser gerada. Não grava nada (como as demais buscas do seletor, 082/087).
--
-- gerar_ata_banca(campanha, projeto): devolve os dados da ata, só quando a banca tem resultado: banca enviada, modelo
--   aplicado, todas as avaliações dos membros presentes confirmadas e nota final calculada (_resultado_banca, 053).
--   Fora disso devolve {pronta:false, falta:…} com contagens, sem nomes, e NÃO grava evento (nada foi gerado).
--   Conteúdo: campanha, data e local, aluno, tema, orientador, os três membros (nome, presença e nota), nota final,
--   nota máxima e situação. Usa _resultado_banca(…, false): SEM notas por critério, comentários nem pareceres.
--   Cada ata gerada grava 'relatorio.ata_banca_gerada' (recurso banca, metadados vazios: nenhum nome, nenhuma nota).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._exigir_gestao_campanha_065(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._resultado_banca(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regprocedure('sgtca._exigir_texto_busca_082(text,integer)') IS NULL
  OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
  OR to_regclass('sgtca.membros_banca') IS NULL
  OR to_regclass('sgtca.ausencias_membro_banca') IS NULL
  OR to_regclass('sgtca.resultados_banca') IS NULL
  OR to_regclass('sgtca.conclusoes_projeto') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- O que falta para a ata (NULL = pronta). Mesma leitura de _resultado_banca; nunca grava.
CREATE FUNCTION sgtca._ata_banca_falta_103(p_id_banca uuid,p_estado text,p_res jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE
  WHEN p_id_banca IS NULL THEN 'sem_banca'
  WHEN p_estado IS DISTINCT FROM 'enviada' THEN 'banca_nao_enviada'
  WHEN COALESCE((p_res->>'modelo_definido')::boolean,false) IS FALSE THEN 'sem_modelo'
  WHEN p_res->>'erro_calculo' IS NOT NULL THEN 'calculo_invalido'
  WHEN COALESCE((p_res->>'completo')::boolean,false) IS FALSE OR jsonb_typeof(p_res->'nota_final')<>'number' THEN 'avaliacoes_pendentes'
  ELSE NULL END
$$;

CREATE FUNCTION sgtca.buscar_atas_banca(p_id_campanha uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_ator uuid; v_c sgtca.campanhas_academicas; v_itens jsonb:='[]'::jsonb; v_n integer:=0; v_mais boolean:=false; r record;
 v_falta text;
BEGIN
 v_q:=sgtca._exigir_texto_busca_082(p_texto,2);
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,true);
 v_ator:=sgtca.exigir_ator();
 FOR r IN SELECT p.id,a.nome AS aluno,p.tema_proposto AS tema,b.id AS id_banca,b.estado AS estado_banca
   FROM sgtca.inscricoes_campanhas i
   JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id AND p.arquivado_em IS NULL
   JOIN public.usuarios a ON a.id=p.id_aluno
   LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=p.id
   WHERE i.id_campanha=v_c.id AND i.estado='confirmada'
    AND (strpos(sgtca._texto_busca_082(a.nome),v_q)>0 OR strpos(sgtca._texto_busca_082(p.tema_proposto),v_q)>0)
   ORDER BY starts_with(sgtca._texto_busca_082(a.nome),v_q) DESC,sgtca._texto_busca_082(a.nome),p.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],
   ARRAY[v_c.id_ciclo,v_c.id,r.id,COALESCE(r.id_banca,r.id)]) IS NOT TRUE;
  IF v_n>=c_teto THEN v_mais:=true; EXIT; END IF;
  v_falta:=sgtca._ata_banca_falta_103(r.id_banca,r.estado_banca,
   CASE WHEN r.id_banca IS NOT NULL AND r.estado_banca='enviada' THEN sgtca._resultado_banca(r.id_banca,false) END);
  v_itens:=v_itens||jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.aluno,
   'detalhe',left(r.tema,80)||CASE WHEN char_length(r.tema)>80 THEN '…' ELSE '' END||' · '||
    CASE WHEN v_falta IS NULL THEN 'ata disponível' WHEN v_falta='sem_banca' THEN 'sem banca'
     WHEN v_falta='banca_nao_enviada' THEN 'banca ainda não enviada' ELSE 'resultado pendente' END));
  v_n:=v_n+1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

CREATE FUNCTION sgtca.gerar_ata_banca(p_id_campanha uuid,p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid; v_c sgtca.campanhas_academicas; r record; v_res jsonb; v_falta text; v_membros jsonb; v_rb sgtca.resultados_banca;
 v_situacao text; v_presentes integer; v_confirmadas integer;
BEGIN
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'ATA_ENTRADA_INVALIDA'; END IF;
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,true);
 v_ator:=sgtca.exigir_ator();
 SELECT p.id,p.tema_proposto AS tema,a.nome AS aluno,o.nome_professor_exibicao AS orientador,e.nome AS etapa,
   b.id AS id_banca,b.estado AS estado_banca,b.agenda_inicio,b.agenda_fim,b.agenda_local,b.agenda_formato,
   c.aprovacao_registrada_em
  INTO r
  FROM sgtca.inscricoes_campanhas i
  JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id AND p.arquivado_em IS NULL
  JOIN public.usuarios a ON a.id=p.id_aluno
  JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
  LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=p.id
  LEFT JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
  WHERE i.id_campanha=v_c.id AND i.estado='confirmada' AND p.id=p_id_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'ATA_PROJETO_NAO_ENCONTRADO'; END IF;
 IF sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],
   ARRAY[v_c.id_ciclo,v_c.id,r.id,COALESCE(r.id_banca,r.id)]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 IF r.id_banca IS NOT NULL AND r.estado_banca='enviada' THEN v_res:=sgtca._resultado_banca(r.id_banca,false); END IF;
 v_falta:=sgtca._ata_banca_falta_103(r.id_banca,r.estado_banca,v_res);
 IF v_falta IS NOT NULL THEN
  SELECT count(*) FILTER (WHERE m->>'estado' NOT IN ('ausente','impedido')),count(*) FILTER (WHERE m->>'estado'='confirmada')
   INTO v_presentes,v_confirmadas FROM jsonb_array_elements(COALESCE(v_res->'membros','[]'::jsonb)) m;
  RETURN jsonb_build_object('pronta',false,'falta',v_falta,
   'presentes',CASE WHEN v_falta='avaliacoes_pendentes' THEN v_presentes END,
   'confirmadas',CASE WHEN v_falta='avaliacoes_pendentes' THEN v_confirmadas END);
 END IF;

 SELECT COALESCE(jsonb_agg(jsonb_build_object('posicao',m.posicao,'nome',u.nome,
    'estado',(SELECT x->>'estado' FROM jsonb_array_elements(v_res->'membros') x WHERE x->>'posicao'=m.posicao),
    'nota',(SELECT x->'nota' FROM jsonb_array_elements(v_res->'membros') x WHERE x->>'posicao'=m.posicao))
   ORDER BY array_position(ARRAY['orientador','especialista','terceiro'],m.posicao)),'[]'::jsonb)
  INTO v_membros
  FROM sgtca.membros_banca m JOIN public.usuarios u ON u.id=m.id_usuario
  WHERE m.id_banca=r.id_banca;
 SELECT * INTO v_rb FROM sgtca.resultados_banca x WHERE x.id_banca=r.id_banca;
 v_situacao:=CASE WHEN v_rb.situacao IN ('reprovado','revogado') THEN v_rb.situacao
  WHEN r.aprovacao_registrada_em IS NOT NULL THEN 'aprovado' ELSE 'nao_registrada' END;

 PERFORM sgtca._registrar_evento(v_ator,'relatorio.ata_banca_gerada','banca',r.id_banca,'{}'::jsonb);
 RETURN jsonb_build_object('pronta',true,'gerado_em',clock_timestamp(),
  'campanha',jsonb_build_object('nome',v_c.nome,'codigo',v_c.codigo),
  'aluno',r.aluno,'tema',r.tema,'orientador',r.orientador,'etapa',r.etapa,
  'agenda',jsonb_build_object('inicio',r.agenda_inicio,'fim',r.agenda_fim,'local',r.agenda_local,'formato',r.agenda_formato),
  'membros',v_membros,'nota_final',v_res->'nota_final','nota_maxima',v_res->'nota_maxima','casas_decimais',v_res->'casas_decimais',
  'situacao',v_situacao);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._ata_banca_falta_103(uuid,text,jsonb)','sgtca.buscar_atas_banca(uuid,text)','sgtca.gerar_ata_banca(uuid,uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.buscar_atas_banca(uuid,text),sgtca.gerar_ata_banca(uuid,uuid) TO sgtca_api;
COMMIT;
