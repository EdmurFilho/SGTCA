-- F2-F (plano METIS 2.7): leituras de apoio à área de Bancas da coordenação (Agenda, Composição com seletor, Resultados).
-- Somente leitura. Nenhuma permissão nova, nenhuma tabela nova, nenhuma regra de banca muda.
--
-- listar_bancas_coordenacao: uma linha por banca que a conta pode gerenciar, com a mesma checagem das RPCs de gestão
--   da banca (consultar_agenda_gestao_banca, 031; consultar_resultado_banca, 053): "banca.gerenciar" no escopo
--   projeto+banca, conferida linha a linha (bloqueio por banca vale). Projeto arquivado fica fora (como em 058).
--   Três recortes: 'agendadas' (com data; p_desde opcional corta as que já terminaram), 'sem_data' e 'enviadas'
--   (versão enviada à banca; é a lista de Resultados). Ordem: data da apresentação (sem data por último) e id.
--   Paginação por posição (quando, id), teto de 100 por página, indicador "mais".
--   O resumo do resultado vem de _resultado_banca(…, false) (053): estados por membro e nota final, SEM notas por critério
--   nem pareceres (esses continuam só em consultar_resultado_banca). Os nomes dos membros são os que a coordenação
--   escolheu na composição.
--   Nada é registrado na auditoria, como em consultar_resultado_banca e consultar_agenda_gestao_banca: é leitura da
--   própria coordenação; toda ação continua auditada pelas RPCs de sempre.
--
-- buscar_candidatos_banca: o seletor (.picker, F2-A) da composição. MESMA regra de listar_candidatos_banca (028):
--   quem busca precisa de "banca.gerenciar" no projeto; candidato = conta ativa, diferente do aluno e do orientador,
--   com "banca.atribuida.acessar" no projeto. A preparação (preparar_banca_projeto) confere tudo de novo.
--   Texto de 2 a 80 caracteres, sem acento (_texto_busca_082); teto de 20 itens com "mais"; e-mail mascarado como detalhe.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._resultado_banca(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regprocedure('sgtca._exigir_texto_busca_082(text,integer)') IS NULL
  OR to_regprocedure('sgtca._email_mascarado_082(text)') IS NULL
  OR to_regprocedure('sgtca.listar_candidatos_banca(uuid,integer,uuid)') IS NULL
  OR to_regclass('sgtca.ausencias_membro_banca') IS NULL
  OR to_regclass('sgtca.resultados_banca') IS NULL
  OR to_regclass('sgtca.conclusoes_projeto') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.listar_bancas_coordenacao(p_filtro text,p_desde timestamptz,p_limite integer,
 p_apos_quando timestamptz,p_apos_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid; v_itens jsonb:='[]'::jsonb; v_n integer:=0; v_mais boolean:=false; r record;
 v_res jsonb; v_membros jsonb; v_resultado jsonb; v_ult_quando timestamptz; v_ult_id uuid;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_filtro IS NULL OR p_filtro NOT IN ('agendadas','sem_data','enviadas')
  OR p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 100
  OR (p_apos_quando IS NULL) <> (p_apos_id IS NULL)
  OR (p_desde IS NOT NULL AND (p_filtro<>'agendadas' OR NOT isfinite(p_desde))) THEN
  RAISE EXCEPTION 'BANCA_LISTA_INVALIDA';
 END IF;
 FOR r IN
  SELECT b.id,b.id_projeto,b.estado,b.agenda_versao,b.agenda_inicio,b.agenda_fim,b.agenda_local,b.agenda_formato,
   b.leitura_liberada,b.avaliacao_liberada,b.avaliacao_inicio,b.avaliacao_fim,b.avaliacao_suspensa,b.avaliacao_encerrada_em,
   b.rubrica_publicada,b.rubrica_versao,p.tema_proposto,p.status::text AS estado_projeto,a.nome AS aluno,
   COALESCE(b.agenda_inicio,'infinity'::timestamptz) AS quando
  FROM sgtca.bancas_projeto b
  JOIN public.projetos_tca p ON p.id=b.id_projeto
  JOIN public.usuarios a ON a.id=p.id_aluno
  WHERE p.arquivado_em IS NULL
   AND CASE p_filtro
        WHEN 'agendadas' THEN b.agenda_versao>0 AND (p_desde IS NULL OR b.agenda_fim>=p_desde)
        WHEN 'sem_data' THEN b.agenda_versao=0
        ELSE b.estado='enviada' END
   AND (p_apos_id IS NULL OR (COALESCE(b.agenda_inicio,'infinity'::timestamptz),b.id)>(p_apos_quando,p_apos_id))
   AND sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['projeto','banca'],ARRAY[p.id,b.id]) IS TRUE
  ORDER BY COALESCE(b.agenda_inicio,'infinity'::timestamptz),b.id
  LIMIT p_limite+1
 LOOP
  IF v_n>=p_limite THEN v_mais:=true; EXIT; END IF;
  v_res:=CASE WHEN r.estado='enviada' THEN sgtca._resultado_banca(r.id,false) END;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('posicao',m.posicao,'nome',u.nome,
     'avaliacao',(SELECT x->>'estado' FROM jsonb_array_elements(COALESCE(v_res->'membros','[]'::jsonb)) x WHERE x->>'posicao'=m.posicao),
     'ausencia',aus.tipo)
    ORDER BY array_position(ARRAY['orientador','especialista','terceiro'],m.posicao)),'[]'::jsonb)
   INTO v_membros
   FROM sgtca.membros_banca m JOIN public.usuarios u ON u.id=m.id_usuario
   LEFT JOIN sgtca.ausencias_membro_banca aus ON aus.id_banca=m.id_banca AND aus.posicao=m.posicao
   WHERE m.id_banca=r.id;
  v_resultado:=NULL;
  IF v_res IS NOT NULL THEN
   SELECT jsonb_build_object('modelo_definido',(v_res->>'modelo_definido')::boolean,'completo',COALESCE((v_res->>'completo')::boolean,false),
     'nota_final',v_res->'nota_final','nota_maxima',v_res->'nota_maxima','casas_decimais',v_res->'casas_decimais',
     'erro_calculo',v_res->'erro_calculo',
     'confirmadas',(SELECT count(*) FROM jsonb_array_elements(COALESCE(v_res->'membros','[]'::jsonb)) x WHERE x->>'estado'='confirmada'),
     'ausencias',(SELECT count(*) FROM jsonb_array_elements(COALESCE(v_res->'membros','[]'::jsonb)) x WHERE x->>'estado' IN ('ausente','impedido')),
     'liberado_aluno',COALESCE(rb.liberado_aluno,false),'situacao',rb.situacao)
    INTO v_resultado
    FROM (SELECT 1) one LEFT JOIN sgtca.resultados_banca rb ON rb.id_banca=r.id;
  END IF;
  v_itens:=v_itens||jsonb_build_array(jsonb_build_object(
   'id_banca',r.id,'id_projeto',r.id_projeto,'tema',r.tema_proposto,'aluno',r.aluno,
   'estado_projeto',r.estado_projeto,'estado_banca',r.estado,'membros',v_membros,
   'agenda',jsonb_build_object('versao',r.agenda_versao,'inicio',r.agenda_inicio,'fim',r.agenda_fim,'local',r.agenda_local,'formato',r.agenda_formato),
   'acesso',jsonb_build_object('leitura_liberada',r.leitura_liberada,'avaliacao_liberada',r.avaliacao_liberada,
     'avaliacao_inicio',r.avaliacao_inicio,'avaliacao_fim',r.avaliacao_fim,'suspensa',r.avaliacao_suspensa,'encerrada_em',r.avaliacao_encerrada_em),
   'rubrica',jsonb_build_object('publicada',r.rubrica_publicada,'versao',r.rubrica_versao),
   'resultado',v_resultado,
   'conclusao',(SELECT jsonb_build_object('aprovacao_registrada_em',c.aprovacao_registrada_em,'versao_final_confirmada_em',c.versao_final_confirmada_em)
     FROM sgtca.conclusoes_projeto c WHERE c.id_projeto=r.id_projeto)));
  v_n:=v_n+1; v_ult_quando:=r.quando; v_ult_id:=r.id;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais,
  'proximo',CASE WHEN v_mais THEN jsonb_build_object('quando',v_ult_quando,'id',v_ult_id) END);
END $$;

CREATE FUNCTION sgtca.buscar_candidatos_banca(p_id_projeto uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_ator uuid; v_q text; v_projeto public.projetos_tca%ROWTYPE; v_itens jsonb:='[]'::jsonb; v_n integer:=0; v_mais boolean:=false; r record;
BEGIN
 v_q:=sgtca._exigir_texto_busca_082(p_texto,2);
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'BANCA_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO v_projeto FROM public.projetos_tca WHERE id=p_id_projeto;
 IF NOT FOUND OR sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE THEN
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 FOR r IN SELECT u.id,u.nome,u.email FROM public.usuarios u
   WHERE u.ativo IS TRUE AND u.id<>v_projeto.id_aluno AND u.id<>v_projeto.id_professor
    AND strpos(sgtca._texto_busca_082(u.nome),v_q)>0
   ORDER BY starts_with(sgtca._texto_busca_082(u.nome),v_q) DESC,sgtca._texto_busca_082(u.nome),u.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(r.id,'banca.atribuida.acessar',ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE;
  IF v_n>=c_teto THEN v_mais:=true; EXIT; END IF;
  v_itens:=v_itens||jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,'detalhe',sgtca._email_mascarado_082(r.email)));
  v_n:=v_n+1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

ALTER FUNCTION sgtca.listar_bancas_coordenacao(text,timestamptz,integer,timestamptz,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.buscar_candidatos_banca(uuid,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_bancas_coordenacao(text,timestamptz,integer,timestamptz,uuid),sgtca.buscar_candidatos_banca(uuid,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.listar_bancas_coordenacao(text,timestamptz,integer,timestamptz,uuid),sgtca.buscar_candidatos_banca(uuid,text) TO sgtca_api;
COMMIT;
