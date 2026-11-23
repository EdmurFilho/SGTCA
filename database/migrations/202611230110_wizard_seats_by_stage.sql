-- F4-V (110): no assistente de nova campanha (085), as vagas passam a ser definidas por etapa educacional.
-- Regra da escola (dono, 23/11/2026): uma campanha por ano com etapas educacionais (ex.: "Anos finais" e "Ensino médio");
-- cada etapa tem as suas vagas e os seus orientadores; um orientador pode estar nas duas (com vagas diferentes) ou só
-- numa; alunos da mesma etapa disputam as mesmas vagas, qualquer que seja a turma; uma etapa nunca ocupa vagas da outra.
-- O núcleo já cumpre isso (ofertas por (campanha, etapa, professor); inscrição 081 e listagem 077 só aceitam oferta da
-- etapa da turma do aluno). O que muda aqui é só o rascunho do assistente:
--  * rascunhos_campanha.orientadores passa a guardar [{id_professor, area, vagas:{<id_etapa>: n, ...}}]. A forma antiga
--    (vagas: n) continua válida e quer dizer o que sempre quis: n vagas em cada etapa das turmas escolhidas;
--  * _sincronizar_ofertas_085 cria uma oferta só para cada par (orientador, etapa das turmas escolhidas) com vagas > 0 e
--    apaga as demais, pela regra de sempre (só roda depois de _exigir_rascunho_085: rascunho e sem nenhuma inscrição);
--  * _assistente_json_085 devolve, por etapa das turmas escolhidas, turmas, alunos, vagas e orientadores ("por_etapa");
--    a pendência "vagas" passa a ser por etapa (a mesma conta que assistente_campanha_abrir já fazia nas ofertas) e há
--    a pendência nova "orientador_sem_vagas" (orientador sem vaga em nenhuma etapa das turmas escolhidas);
--  * assistente_campanha_salvar aceita vagas por etapa (1 a 100 cada; pelo menos uma etapa; etapa ativa);
--  * assistente_campanha_copiar traz as vagas de cada etapa das ofertas da campanha de origem (as etapas educacionais
--    são as mesmas de um ano para o outro);
--  * assistente_campanha_abrir recusa orientador sem vaga (ASSISTENTE_ORIENTADOR_SEM_VAGAS).
-- Permissões, auditoria (mesmos códigos de evento), tabela e grants: iguais aos da 085. Nenhuma permissão nova.
BEGIN;

DO $$ BEGIN
 IF to_regclass('sgtca.rascunhos_campanha') IS NULL OR to_regclass('sgtca.ofertas_orientacao') IS NULL
  OR to_regprocedure('sgtca._sincronizar_ofertas_085(uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca._assistente_json_085(uuid)') IS NULL
  OR to_regprocedure('sgtca._exigir_rascunho_085(uuid)') IS NULL
  OR to_regprocedure('sgtca._professor_oferta_085(uuid,uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca._texto_085(text,integer,integer)') IS NULL
  OR to_regprocedure('sgtca._ano_campanha_085(uuid)') IS NULL
  OR to_regprocedure('sgtca.assistente_campanha_salvar(uuid,jsonb)') IS NULL
  OR to_regprocedure('sgtca.assistente_campanha_copiar(uuid,text[])') IS NULL
  OR to_regprocedure('sgtca.assistente_campanha_abrir(uuid)') IS NULL
  OR to_regprocedure('sgtca._vagas_etapa_110(jsonb,uuid)') IS NOT NULL
  OR to_regrole('sgtca_owner') IS NULL OR to_regrole('sgtca_api') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- leitura das vagas de um orientador numa etapa
-- Forma nova: vagas = {"<id_etapa>": n}; sem a chave, o orientador não está naquela etapa (NULL).
-- Forma antiga (085): vagas = n, o mesmo número em todas as etapas das turmas escolhidas.
CREATE FUNCTION sgtca._vagas_etapa_110(p_orientador jsonb, p_etapa uuid) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE jsonb_typeof(p_orientador->'vagas')
  WHEN 'number' THEN (p_orientador->>'vagas')::integer
  WHEN 'object' THEN CASE WHEN jsonb_typeof(p_orientador->'vagas'->(p_etapa::text))='number'
                          THEN (p_orientador->'vagas'->>(p_etapa::text))::integer END
 END $$;

-- ---------------------------------------------------------------- ofertas a partir do rascunho
-- Uma oferta por par (orientador, etapa das turmas escolhidas) com vagas > 0. O resto sai, como na 085: só roda depois
-- de _exigir_rascunho_085 (rascunho, sem inscrição), então apagar oferta aqui nunca apaga escolha de aluno.
CREATE OR REPLACE FUNCTION sgtca._sincronizar_ofertas_085(p_campanha uuid, p_ator uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_lista jsonb;
BEGIN
 SELECT orientadores INTO v_lista FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 WITH etapas AS (SELECT DISTINCT t.id_etapa FROM sgtca.elegibilidades_campanhas ec
                 JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha),
      pares AS (SELECT (o->>'id_professor')::uuid AS id_professor, e.id_etapa, sgtca._vagas_etapa_110(o,e.id_etapa) AS capacidade
                  FROM jsonb_array_elements(COALESCE(v_lista,'[]'::jsonb)) o CROSS JOIN etapas e)
 DELETE FROM sgtca.ofertas_orientacao x WHERE x.id_campanha=p_campanha
  AND NOT EXISTS(SELECT 1 FROM pares p WHERE p.id_etapa=x.id_etapa AND p.id_professor=x.id_professor AND p.capacidade>0);
 INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,area_interesse,criada_por)
  SELECT p_campanha,e.id_etapa,l.id_professor,
         CASE WHEN char_length(btrim(u.nome))>=2 THEN left(btrim(u.nome),120) ELSE 'Orientador' END,
         sgtca._vagas_etapa_110(l.o,e.id_etapa),l.area,p_ator
    FROM (SELECT o, (o->>'id_professor')::uuid AS id_professor, NULLIF(o->>'area','') AS area
            FROM jsonb_array_elements(COALESCE(v_lista,'[]'::jsonb)) o) l
    JOIN public.usuarios u ON u.id=l.id_professor
    CROSS JOIN (SELECT DISTINCT t.id_etapa FROM sgtca.elegibilidades_campanhas ec
                JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha) e
   WHERE sgtca._vagas_etapa_110(l.o,e.id_etapa) > 0
  ON CONFLICT(id_campanha,id_etapa,id_professor) DO UPDATE SET nome_professor_exibicao=excluded.nome_professor_exibicao,
   capacidade=excluded.capacidade, area_interesse=excluded.area_interesse, ativa=TRUE, atualizada_em=clock_timestamp();
END $$;

-- ---------------------------------------------------------------- estado do assistente
-- Mesmo corpo da 085, com: orientadores[].vagas como está no rascunho (objeto por etapa ou número da forma antiga) e
-- orientadores[].vagas_total (soma nas etapas das turmas escolhidas); por_etapa; totais.vagas = soma das etapas;
-- pendência "vagas" por etapa e pendência "orientador_sem_vagas".
CREATE OR REPLACE FUNCTION sgtca._assistente_json_085(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_ci sgtca.ciclos_academicos; v_agora timestamptz := clock_timestamp();
 v_turmas jsonb; v_etapas jsonb; v_orient jsonb; v_origem jsonb; v_prazos jsonb; v_por_etapa jsonb; v_alunos integer; v_vagas integer;
 v_n_etapas integer; v_pend jsonb := '[]'::jsonb; v_sel uuid[];
BEGIN
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 SELECT * INTO v_ci FROM sgtca.ciclos_academicos WHERE id=v_c.id_ciclo;
 -- Turmas ativas do ciclo, com quantos alunos têm vínculo vigente (só a contagem; nenhum dado de aluno sai).
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'codigo',t.codigo,'nome',t.nome,
    'etapa',jsonb_build_object('id',e.id,'nome',e.nome),
    'alunos',(SELECT count(*) FROM sgtca.vinculos_alunos_turmas v WHERE v.id_turma=t.id AND v.legado IS FALSE
              AND v.inicio_em<=v_agora AND (v.fim_em IS NULL OR v.fim_em>v_agora)),
    'selecionada',EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas ec WHERE ec.id_campanha=p_campanha AND ec.id_turma=t.id))
   ORDER BY t.codigo),'[]'::jsonb) INTO v_turmas
  FROM sgtca.turmas_academicas t JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
  WHERE t.id_ciclo=v_c.id_ciclo AND t.ativa IS TRUE AND t.legado IS FALSE;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'unidade',u.nome) ORDER BY u.nome,e.nome),'[]'::jsonb) INTO v_etapas
  FROM sgtca.etapas_academicas e JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE AND u.legado IS FALSE
  WHERE e.ativa IS TRUE AND e.legado IS FALSE;
 -- Etapas das turmas escolhidas (as mesmas que _sincronizar_ofertas_085 usa).
 SELECT COALESCE(array_agg(DISTINCT t.id_etapa),ARRAY[]::uuid[]) INTO v_sel FROM sgtca.elegibilidades_campanhas ec
  JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha;
 v_n_etapas := cardinality(v_sel);
 -- Orientadores do rascunho, na ordem em que foram adicionados; "orientou" conta inscrições confirmadas na origem.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id_professor',u.id,'nome',u.nome,'vagas',o.v->'vagas',
    'vagas_total',(SELECT COALESCE(sum(sgtca._vagas_etapa_110(o.v,s)),0) FROM unnest(v_sel) s),
    'area',NULLIF(o.v->>'area',''),'apto',sgtca._professor_oferta_085(u.id,v_c.id_ciclo,v_c.id),
    'orientou_na_origem',CASE WHEN v_r.id_campanha_origem IS NULL THEN NULL ELSE (SELECT count(*) FROM sgtca.inscricoes_campanhas i
       JOIN sgtca.ofertas_orientacao oo ON oo.id=i.id_oferta WHERE i.id_campanha=v_r.id_campanha_origem
       AND i.estado='confirmada' AND oo.id_professor=u.id) END)
   ORDER BY o.n),'[]'::jsonb) INTO v_orient
  FROM jsonb_array_elements(v_r.orientadores) WITH ORDINALITY o(v,n) JOIN public.usuarios u ON u.id=(o.v->>'id_professor')::uuid;
 IF v_r.id_campanha_origem IS NOT NULL THEN
  SELECT jsonb_build_object('id',c.id,'nome',c.nome,'codigo',c.codigo,'ano_letivo',sgtca._ano_campanha_085(c.id)) INTO v_origem
    FROM sgtca.campanhas_academicas c WHERE c.id=v_r.id_campanha_origem;
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'tipo',p.tipo,'titulo',p.titulo,'abre_em',p.abre_em,'vence_em',p.vence_em) ORDER BY p.vence_em,p.id),'[]'::jsonb)
   INTO v_prazos FROM sgtca.prazos_campanha p WHERE p.id_campanha=p_campanha AND p.cancelado_em IS NULL;
 -- Por etapa educacional das turmas escolhidas: alunos da etapa x vagas que os orientadores oferecem nela.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'unidade',u.nome,'turmas',x.turmas,'alunos',x.alunos,
    'vagas',(SELECT COALESCE(sum(sgtca._vagas_etapa_110(o,e.id)),0) FROM jsonb_array_elements(v_orient) o),
    'orientadores',(SELECT count(*) FROM jsonb_array_elements(v_orient) o WHERE sgtca._vagas_etapa_110(o,e.id)>0))
   ORDER BY u.nome,e.nome),'[]'::jsonb) INTO v_por_etapa
  FROM (SELECT (t->'etapa'->>'id')::uuid AS id_etapa, count(*) AS turmas, sum((t->>'alunos')::integer) AS alunos
          FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean GROUP BY 1) x
  JOIN sgtca.etapas_academicas e ON e.id=x.id_etapa JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade;
 SELECT COALESCE(sum((t->>'alunos')::integer),0) INTO v_alunos FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean;
 SELECT COALESCE(sum((p->>'vagas')::integer),0) INTO v_vagas FROM jsonb_array_elements(v_por_etapa) p;
 -- O que impede abrir (a mesma conta que assistente_campanha_abrir faz).
 IF v_n_etapas=0 THEN v_pend := v_pend || '"turmas"'::jsonb; END IF;
 IF jsonb_array_length(v_orient)=0 THEN v_pend := v_pend || '"orientadores"'::jsonb;
 ELSIF EXISTS(SELECT 1 FROM jsonb_array_elements(v_orient) o WHERE (o->>'apto')::boolean IS NOT TRUE) THEN v_pend := v_pend || '"orientador_inapto"'::jsonb; END IF;
 IF v_n_etapas>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_orient) o WHERE (o->>'vagas_total')::integer=0) THEN
  v_pend := v_pend || '"orientador_sem_vagas"'::jsonb; END IF;
 IF v_n_etapas>0 AND jsonb_array_length(v_orient)>0
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_por_etapa) p WHERE (p->>'vagas')::integer<(p->>'alunos')::integer) THEN
  v_pend := v_pend || '"vagas"'::jsonb; END IF;
 IF v_r.abre_em IS NULL OR v_r.encerra_em IS NULL THEN v_pend := v_pend || '"datas"'::jsonb;
 ELSIF v_r.encerra_em<=v_agora THEN v_pend := v_pend || '"encerramento_passado"'::jsonb; END IF;
 RETURN jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
  'ano_letivo',v_r.ano_letivo,'descricao',v_r.descricao,'passo',v_r.passo,'atualizado_em',v_r.atualizado_em,'agora_servidor',v_agora,
  'ciclo',jsonb_build_object('id',v_ci.id,'codigo',v_ci.codigo,'nome',v_ci.nome),
  'origem',v_origem,'turmas',v_turmas,'etapas',v_etapas,'orientadores',v_orient,'prazos',v_prazos,'por_etapa',v_por_etapa,
  'inscricoes',jsonb_build_object('abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em),
  'totais',jsonb_build_object('turmas',(SELECT count(*) FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean),
    'alunos',v_alunos,'orientadores',jsonb_array_length(v_orient),'vagas',v_vagas,'etapas',v_n_etapas),
  'pendencias',v_pend);
END $$;

-- ---------------------------------------------------------------- salvar
-- Mesmo corpo da 085; só a validação de "orientadores" muda: [{id_professor, vagas, area}], com vagas = {"<id_etapa>": n}
-- (1 a 100 cada, pelo menos uma etapa, até 20 etapas, etapa ativa) ou, na forma antiga, vagas = n (1 a 100).
CREATE OR REPLACE FUNCTION sgtca.assistente_campanha_salvar(p_campanha uuid, p_dados jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_turmas uuid[]; v_lista jsonb := '[]'::jsonb; o jsonb; v_prof uuid;
 v_vagas jsonb; v_area text; v_abre timestamptz; v_fecha timestamptz; v_chaves text[]; v_chave text; v_num jsonb; v_etapa uuid;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 IF p_dados IS NULL OR jsonb_typeof(p_dados)<>'object'
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_dados) k WHERE k NOT IN ('nome','descricao','passo','turmas','orientadores','abre_em','encerra_em')) THEN
  RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 SELECT array_agg(k ORDER BY k) INTO v_chaves FROM jsonb_object_keys(p_dados) k;
 BEGIN
  IF p_dados ? 'nome' THEN
   IF jsonb_typeof(p_dados->'nome')<>'string' THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   UPDATE sgtca.campanhas_academicas SET nome=sgtca._texto_085(p_dados->>'nome',3,160), atualizada_em=clock_timestamp() WHERE id=p_campanha;
  END IF;
  IF p_dados ? 'descricao' THEN
   IF jsonb_typeof(p_dados->'descricao') NOT IN ('string','null') THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   UPDATE sgtca.rascunhos_campanha SET descricao=CASE WHEN btrim(COALESCE(p_dados->>'descricao',''))='' THEN NULL ELSE sgtca._texto_085(p_dados->>'descricao',3,500) END
    WHERE id_campanha=p_campanha;
  END IF;
  IF p_dados ? 'passo' THEN
   IF jsonb_typeof(p_dados->'passo')<>'number' OR (p_dados->>'passo')::numeric NOT IN (1,2,3,4,5) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   UPDATE sgtca.rascunhos_campanha SET passo=(p_dados->>'passo')::smallint WHERE id_campanha=p_campanha;
  END IF;
  IF p_dados ? 'turmas' THEN
   IF jsonb_typeof(p_dados->'turmas')<>'array' OR jsonb_array_length(p_dados->'turmas')>100
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_dados->'turmas') e WHERE jsonb_typeof(e)<>'string') THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   SELECT COALESCE(array_agg(DISTINCT e::uuid),ARRAY[]::uuid[]) INTO v_turmas FROM jsonb_array_elements_text(p_dados->'turmas') e;
   IF EXISTS(SELECT 1 FROM unnest(v_turmas) x WHERE NOT EXISTS(SELECT 1 FROM sgtca.turmas_academicas t
      WHERE t.id=x AND t.id_ciclo=v_c.id_ciclo AND t.ativa IS TRUE AND t.legado IS FALSE)) THEN RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL'; END IF;
   DELETE FROM sgtca.elegibilidades_campanhas WHERE id_campanha=p_campanha AND id_turma <> ALL(v_turmas);
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por) SELECT p_campanha,x,v_ator FROM unnest(v_turmas) x
    ON CONFLICT(id_campanha,id_turma) DO NOTHING;
  END IF;
  IF p_dados ? 'orientadores' THEN
   IF jsonb_typeof(p_dados->'orientadores')<>'array' OR jsonb_array_length(p_dados->'orientadores')>200 THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   FOR o IN SELECT * FROM jsonb_array_elements(p_dados->'orientadores') LOOP
    IF jsonb_typeof(o)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(o) k WHERE k NOT IN ('id_professor','vagas','area'))
     OR jsonb_typeof(o->'id_professor')<>'string' OR jsonb_typeof(o->'vagas') IS NULL OR jsonb_typeof(o->'vagas') NOT IN ('number','object')
     OR (o ? 'area' AND jsonb_typeof(o->'area') NOT IN ('string','null')) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
    v_prof := (o->>'id_professor')::uuid;
    IF jsonb_typeof(o->'vagas')='number' THEN
     -- Forma antiga: o mesmo número em todas as etapas das turmas escolhidas.
     IF (o->>'vagas')::numeric <> trunc((o->>'vagas')::numeric) OR (o->>'vagas')::numeric NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INVALIDAS'; END IF;
     v_vagas := to_jsonb((o->>'vagas')::integer);
    ELSE
     IF NOT EXISTS(SELECT 1 FROM jsonb_object_keys(o->'vagas')) THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_SEM_VAGAS'; END IF;
     IF (SELECT count(*) FROM jsonb_object_keys(o->'vagas'))>20 THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
     v_vagas := '{}'::jsonb;
     FOR v_chave, v_num IN SELECT * FROM jsonb_each(o->'vagas') LOOP
      IF jsonb_typeof(v_num)<>'number' THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
      IF (v_num#>>'{}')::numeric <> trunc((v_num#>>'{}')::numeric) OR (v_num#>>'{}')::numeric NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INVALIDAS'; END IF;
      v_etapa := v_chave::uuid;
      PERFORM 1 FROM sgtca.etapas_academicas e WHERE e.id=v_etapa AND e.ativa IS TRUE AND e.legado IS FALSE;
      IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ETAPA_NAO_ENCONTRADA'; END IF;
      -- A chave guardada é o uuid canônico (minúsculo), a mesma que _vagas_etapa_110 procura.
      IF v_vagas ? (v_etapa::text) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
      v_vagas := v_vagas || jsonb_build_object(v_etapa::text,(v_num#>>'{}')::integer);
     END LOOP;
    END IF;
    v_area := CASE WHEN btrim(COALESCE(o->>'area',''))='' THEN NULL ELSE sgtca._texto_085(o->>'area',2,500) END;
    IF v_lista @> jsonb_build_array(jsonb_build_object('id_professor',v_prof)) THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_REPETIDO'; END IF;
    IF sgtca._professor_oferta_085(v_prof,v_c.id_ciclo,p_campanha) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
    v_lista := v_lista || jsonb_build_array(jsonb_build_object('id_professor',v_prof,'vagas',v_vagas,'area',v_area));
   END LOOP;
   UPDATE sgtca.rascunhos_campanha SET orientadores=v_lista WHERE id_campanha=p_campanha;
  END IF;
  IF p_dados ? 'abre_em' OR p_dados ? 'encerra_em' THEN
   IF (p_dados ? 'abre_em' AND jsonb_typeof(p_dados->'abre_em') NOT IN ('string','null'))
    OR (p_dados ? 'encerra_em' AND jsonb_typeof(p_dados->'encerra_em') NOT IN ('string','null')) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
   v_abre := CASE WHEN p_dados ? 'abre_em' THEN (p_dados->>'abre_em')::timestamptz ELSE v_r.abre_em END;
   v_fecha := CASE WHEN p_dados ? 'encerra_em' THEN (p_dados->>'encerra_em')::timestamptz ELSE v_r.encerra_em END;
   IF v_abre IS NOT NULL AND v_fecha IS NOT NULL AND v_fecha<=v_abre THEN RAISE EXCEPTION 'ASSISTENTE_DATAS_INVALIDAS'; END IF;
   UPDATE sgtca.rascunhos_campanha SET abre_em=v_abre, encerra_em=v_fecha WHERE id_campanha=p_campanha;
  END IF;
 EXCEPTION
  WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN
   RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS';
 END;
 IF p_dados ? 'turmas' OR p_dados ? 'orientadores' THEN PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator); END IF;
 UPDATE sgtca.rascunhos_campanha SET atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.rascunho_salvo','campanha',p_campanha,jsonb_build_object('campos',to_jsonb(COALESCE(v_chaves,ARRAY[]::text[]))));
 RETURN sgtca._assistente_json_085(p_campanha);
END $$;

-- ---------------------------------------------------------------- copiar do ano anterior
-- Mesmo corpo da 085; "orientadores" agora traz as vagas de cada etapa (ativa) das ofertas ativas da origem.
CREATE OR REPLACE FUNCTION sgtca.assistente_campanha_copiar(p_campanha uuid, p_partes text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_o sgtca.campanhas_academicas; v_anos integer; v_desloc interval;
 t record; p record; v_turma uuid; v_lista jsonb; v_pode_ciclo boolean; v_copia jsonb := '{}'::jsonb;
 n_criadas integer := 0; n_incl integer := 0; n_turma_ign integer := 0; n_or integer := 0; n_or_ign integer := 0; n_pz integer := 0; n_pz_ign integer := 0;
 v_abre timestamptz; v_fecha timestamptz;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 IF p_partes IS NULL OR cardinality(p_partes)=0 OR cardinality(p_partes)>4
  OR EXISTS(SELECT 1 FROM unnest(p_partes) x WHERE x IS NULL OR x NOT IN ('turmas','orientadores','prazos','inscricoes')) THEN
  RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 IF v_r.id_campanha_origem IS NULL THEN RAISE EXCEPTION 'ASSISTENTE_SEM_ORIGEM'; END IF;
 SELECT * INTO v_o FROM sgtca.campanhas_academicas WHERE id=v_r.id_campanha_origem AND legado IS FALSE FOR SHARE;
 IF NOT FOUND OR sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_o.id_ciclo,v_o.id]) IS NOT TRUE THEN
  RAISE EXCEPTION 'ASSISTENTE_ORIGEM_INVALIDA'; END IF;
 v_anos := v_r.ano_letivo - sgtca._ano_campanha_085(v_o.id);
 v_desloc := make_interval(years => v_anos);

 IF 'turmas' = ANY(p_partes) THEN
  v_pode_ciclo := sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo'],ARRAY[v_c.id_ciclo]) IS TRUE;
  FOR t IN SELECT tt.* FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas tt ON tt.id=ec.id_turma
            WHERE ec.id_campanha=v_o.id ORDER BY tt.codigo LOOP
   v_turma := NULL;
   SELECT id INTO v_turma FROM sgtca.turmas_academicas
    WHERE id_ciclo=v_c.id_ciclo AND codigo=t.codigo AND ativa IS TRUE AND legado IS FALSE;
   IF v_turma IS NULL THEN
    IF NOT v_pode_ciclo OR EXISTS(SELECT 1 FROM sgtca.turmas_academicas WHERE id_ciclo=v_c.id_ciclo AND codigo=t.codigo)
     OR NOT EXISTS(SELECT 1 FROM sgtca.etapas_academicas e WHERE e.id=t.id_etapa AND e.ativa IS TRUE AND e.legado IS FALSE) THEN
     n_turma_ign := n_turma_ign + 1; CONTINUE;
    END IF;
    -- Só a estrutura da turma: código, nome e etapa. Os alunos do ano novo são vinculados pela secretaria/catálogo.
    INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome) VALUES(v_c.id_ciclo,t.id_etapa,t.codigo,t.nome) RETURNING id INTO v_turma;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_criada','turma',v_turma,jsonb_build_object('id_ciclo',v_c.id_ciclo,'id_etapa',t.id_etapa,'copiada_de',t.id));
    n_criadas := n_criadas + 1;
   END IF;
   INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por) VALUES(p_campanha,v_turma,v_ator)
    ON CONFLICT(id_campanha,id_turma) DO NOTHING;
   IF FOUND THEN n_incl := n_incl + 1; END IF;
  END LOOP;
 END IF;

 IF 'orientadores' = ANY(p_partes) THEN
  SELECT orientadores INTO v_lista FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
  -- Vagas de cada etapa educacional, da oferta ativa daquela etapa na origem (as etapas são as mesmas entre anos).
  -- Etapa desativada desde então não entra; quem fica sem nenhuma etapa conta como "de fora".
  FOR p IN SELECT o.id_professor,
                  jsonb_object_agg(o.id_etapa::text, LEAST(GREATEST(o.capacidade,1),100)) FILTER (WHERE e.id IS NOT NULL) AS vagas,
                  (array_agg(o.area_interesse ORDER BY o.area_interesse IS NULL, o.criada_em))[1] AS area,
                  min(o.criada_em) AS desde
             FROM sgtca.ofertas_orientacao o
             LEFT JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa AND e.ativa IS TRUE AND e.legado IS FALSE
            WHERE o.id_campanha=v_o.id AND o.ativa IS TRUE
            GROUP BY o.id_professor ORDER BY min(o.criada_em), o.id_professor LOOP
   IF v_lista @> jsonb_build_array(jsonb_build_object('id_professor',p.id_professor)) THEN CONTINUE; END IF;
   IF p.vagas IS NULL OR sgtca._professor_oferta_085(p.id_professor,v_c.id_ciclo,p_campanha) IS NOT TRUE OR jsonb_array_length(v_lista)>=200 THEN
    n_or_ign := n_or_ign + 1; CONTINUE; END IF;
   v_lista := v_lista || jsonb_build_array(jsonb_build_object('id_professor',p.id_professor,'vagas',p.vagas,'area',p.area));
   n_or := n_or + 1;
  END LOOP;
  UPDATE sgtca.rascunhos_campanha SET orientadores=v_lista WHERE id_campanha=p_campanha;
 END IF;
 IF 'turmas' = ANY(p_partes) OR 'orientadores' = ANY(p_partes) THEN PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator); END IF;

 IF 'prazos' = ANY(p_partes) THEN
  IF sgtca._possui_permissao(v_ator,'prazos.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,p_campanha]) IS NOT TRUE THEN
   SELECT count(*) INTO n_pz_ign FROM sgtca.prazos_campanha WHERE id_campanha=v_o.id AND cancelado_em IS NULL;
  ELSE
   FOR p IN SELECT * FROM sgtca.prazos_campanha WHERE id_campanha=v_o.id AND cancelado_em IS NULL ORDER BY vence_em,id LOOP
    IF EXISTS(SELECT 1 FROM sgtca.prazos_campanha x WHERE x.id_campanha=p_campanha AND x.cancelado_em IS NULL AND x.titulo=p.titulo) THEN
     n_pz_ign := n_pz_ign + 1; CONTINUE; END IF;
    PERFORM sgtca.criar_prazo(p_campanha,p.tipo,p.titulo,p.abre_em+v_desloc,p.vence_em+v_desloc);
    n_pz := n_pz + 1;
   END LOOP;
  END IF;
 END IF;

 IF 'inscricoes' = ANY(p_partes) AND v_o.abre_em IS NOT NULL AND v_o.encerra_em IS NOT NULL THEN
  SELECT abre_em, encerra_em INTO v_abre, v_fecha FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
  IF v_abre IS NULL AND v_fecha IS NULL THEN
   UPDATE sgtca.rascunhos_campanha SET abre_em=v_o.abre_em+v_desloc, encerra_em=v_o.encerra_em+v_desloc WHERE id_campanha=p_campanha;
   v_copia := v_copia || jsonb_build_object('janela_copiada',true);
  END IF;
 END IF;

 v_copia := v_copia || jsonb_build_object('turmas_criadas',n_criadas,'turmas_incluidas',n_incl,'turmas_ignoradas',n_turma_ign,
  'orientadores_incluidos',n_or,'orientadores_ignorados',n_or_ign,'prazos_copiados',n_pz,'prazos_ignorados',n_pz_ign,'anos',v_anos);
 UPDATE sgtca.rascunhos_campanha SET atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.estrutura_copiada','campanha',p_campanha,
  jsonb_build_object('id_origem',v_o.id,'partes',to_jsonb(p_partes)) || v_copia);
 RETURN jsonb_build_object('copia',v_copia,'assistente',sgtca._assistente_json_085(p_campanha));
END $$;

-- ---------------------------------------------------------------- abrir
-- Mesmo corpo da 085, mais a recusa de orientador sem vaga em nenhuma etapa das turmas escolhidas.
CREATE OR REPLACE FUNCTION sgtca.assistente_campanha_abrir(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_estado jsonb; v_pend jsonb; v_res jsonb;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator);
 v_estado := sgtca._assistente_json_085(p_campanha);
 v_pend := v_estado->'pendencias';
 IF v_pend ? 'turmas' THEN RAISE EXCEPTION 'ASSISTENTE_SEM_TURMAS'; END IF;
 IF v_pend ? 'orientadores' THEN RAISE EXCEPTION 'ASSISTENTE_SEM_ORIENTADORES'; END IF;
 IF v_pend ? 'orientador_inapto' THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
 IF v_pend ? 'orientador_sem_vagas' THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_SEM_VAGAS'; END IF;
 IF v_pend ? 'vagas' THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES'; END IF;
 IF v_pend ? 'datas' OR v_pend ? 'encerramento_passado' THEN RAISE EXCEPTION 'ASSISTENTE_DATAS_INVALIDAS'; END IF;
 -- Vagas por etapa nas ofertas (a fonte que a inscrição usa): cada etapa com alunos precisa de vagas para todos.
 IF EXISTS(SELECT 1 FROM (SELECT t.id_etapa, count(v.id) AS alunos FROM sgtca.elegibilidades_campanhas ec
             JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
             LEFT JOIN sgtca.vinculos_alunos_turmas v ON v.id_turma=t.id AND v.legado IS FALSE AND v.inicio_em<=clock_timestamp()
                  AND (v.fim_em IS NULL OR v.fim_em>clock_timestamp())
            WHERE ec.id_campanha=p_campanha GROUP BY t.id_etapa) a
           WHERE a.alunos > (SELECT COALESCE(sum(o.capacidade),0) FROM sgtca.ofertas_orientacao o
                             WHERE o.id_campanha=p_campanha AND o.id_etapa=a.id_etapa AND o.ativa IS TRUE)) THEN
  RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES'; END IF;
 v_res := sgtca.configurar_campanha(p_campanha,'agendada',v_r.abre_em,v_r.encerra_em,NULL);
 UPDATE sgtca.rascunhos_campanha SET passo=5, concluido_em=clock_timestamp(), atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.assistente_concluido','campanha',p_campanha,
  jsonb_build_object('abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em,'turmas',v_estado->'totais'->'turmas','orientadores',v_estado->'totais'->'orientadores'));
 RETURN jsonb_build_object('id',p_campanha,'estado',sgtca._campanha_estado_efetivo('agendada',v_r.abre_em,v_r.encerra_em,clock_timestamp()),
  'abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em,'agora_servidor',clock_timestamp());
END $$;

-- ---------------------------------------------------------------- donos e grants (os mesmos da 085)
DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._vagas_etapa_110(jsonb,uuid)','sgtca._sincronizar_ofertas_085(uuid,uuid)','sgtca._assistente_json_085(uuid)',
  'sgtca.assistente_campanha_salvar(uuid,jsonb)','sgtca.assistente_campanha_copiar(uuid,text[])','sgtca.assistente_campanha_abrir(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF to_regrole(r) IS NOT NULL THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r); END IF;
  END LOOP;
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.assistente_campanha_salvar(uuid,jsonb), sgtca.assistente_campanha_copiar(uuid,text[]),
 sgtca.assistente_campanha_abrir(uuid) TO sgtca_api;

COMMENT ON COLUMN sgtca.rascunhos_campanha.orientadores IS
 '110: [{id_professor, area, vagas:{<id_etapa>: n}}] (vagas por etapa educacional; sem a chave, o orientador não está na etapa). Forma antiga da 085, vagas: n, vale n em cada etapa das turmas escolhidas.';
COMMENT ON FUNCTION sgtca.assistente_campanha_copiar(uuid,text[]) IS '085/110: copia a estrutura da campanha de origem (turmas sem alunos, orientadores com as vagas de cada etapa, prazos deslocados, janela). Nunca inscrições nem dados de aluno.';

COMMIT;
