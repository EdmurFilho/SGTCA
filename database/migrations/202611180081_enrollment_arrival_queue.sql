-- F1-Q (reforma METIS): inscrição em fila de chegada.
-- Decisão do dono: "A requisição que chegar primeiro consegue a vaga; as outras devem tentar novamente se as vagas já
-- estiverem esgotadas; se as vagas não estiverem cheias após a primeira requisição, segue a fila de chegada das
-- requisições. Como uma transaction."
--
-- Única função alterada: sgtca.inscrever_em_campanha(uuid,uuid,uuid). O corpo vigente (058) é repetido sem mudança de
-- regra (ator, permissão, elegibilidade, janela, idempotência pela requisicao_id, contagem de vagas, auditoria,
-- mensagens). Três mudanças:
--  1. Fila por oferta: pg_advisory_xact_lock('sgtca:inscricao:oferta:'||oferta), COM espera, logo antes do FOR UPDATE
--     na linha da oferta. A fila de uma trava advisory é atendida pelo gerenciador de travas na ordem de chegada (quem
--     solta passa a trava direto ao primeiro da fila). A espera na linha da oferta não serve para isso: no COMMIT
--     todos os que esperavam acordam juntos e seguem a nova versão da linha, em ordem qualquer (medido no ensaio).
--     Escopo: uma oferta (não a campanha, não o orientador). Só esta função usa a chave, sempre no mesmo ponto: não
--     cria ciclo de espera com outras funções.
--  2. Trava do orientador: pg_try_advisory_xact_lock('sgtca:auth:'||orientador) -> pg_advisory_xact_lock (mesma chave,
--     mesmo escopo). Com o try, quem chegava enquanto a confirmação anterior do mesmo orientador terminava recebia
--     SGTCA_AUTORIZACAO_OCUPADA mesmo havendo vaga: no COMMIT o PostgreSQL solta primeiro a trava da transação (que
--     libera quem espera a linha) e só depois as advisory. Troca de orientador, reinscrição e gestão de contas seguem
--     com try nessa chave (não esperam por ela, então não há ciclo novo).
--  3. SET lock_timeout='1s' na função (vale para cada espera de trava dentro dela e é desfeito na saída; não muda o
--     lock_timeout de 5 s da transação do gateway). Estourado, o handler devolve SGTCA_AUTORIZACAO_OCUPADA, como hoje,
--     e o bloco desfaz tudo o que foi feito nele: nada registrado.
--     Conta: a trava da oferta fica presa da entrada até o COMMIT. Medido em PostgreSQL 16 local (2 CPUs): ~8 ms por
--     confirmação em série e ~13 ms com 30 sessões disputando a CPU. Uma fila de 40 numa oferta só escoa em
--     40 x 13 ms = ~520 ms no pior caso medido; 1 s dá margem de ~2x sem segurar conexão por mais que isso. No
--     servidor, no máximo 4 confirmações por processo entram no banco ao mesmo tempo (src/services/campaigns-service.js):
--     a espera típica fica em 3 x 8 ms, e o tempo-limite só aparece com uma trava presa por algo fora do comum.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.inscrever_em_campanha(uuid,uuid,uuid)') IS NULL
 OR to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._bloquear_contexto_projeto_040(uuid)') IS NULL
 OR to_regprocedure('sgtca._campanha_aluno_elegivel(uuid,uuid,uuid,timestamptz)') IS NULL
 OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION sgtca.inscrever_em_campanha(p_id_campanha uuid,p_id_oferta uuid,p_requisicao_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1s' AS $$
DECLARE v_ator uuid;v_c sgtca.campanhas_academicas%ROWTYPE;v_o sgtca.ofertas_orientacao%ROWTYPE;
 v_i sgtca.inscricoes_campanhas%ROWTYPE;v_id uuid;v_projeto uuid;v_agora timestamptz;v_contexto record;
BEGIN
 IF p_id_campanha IS NULL OR p_id_oferta IS NULL OR p_requisicao_id IS NULL THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_INVALIDA';END IF;
 v_ator:=sgtca.exigir_ator();
 IF NOT EXISTS(SELECT 1 FROM public.usuarios WHERE id=v_ator AND ativo IS TRUE AND funcao::text='aluno') THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';END IF;
 -- Descoberta sem lock de linha. Nenhum campo descoberto autoriza a ação.
 SELECT c.id_ciclo,o.id_etapa INTO v_contexto FROM sgtca.campanhas_academicas c
  JOIN sgtca.ofertas_orientacao o ON o.id_campanha=c.id WHERE c.id=p_id_campanha AND o.id=p_id_oferta AND c.legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:contexto:'||v_ator::text||':'||v_contexto.id_ciclo::text||':'||v_contexto.id_etapa::text,0));
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA';END IF;
 PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 -- 081: fila de chegada por oferta. Trava de sessão do PostgreSQL (advisory) COM espera: a fila do gerenciador de
 -- travas atende na ordem de chegada; a espera na linha (FOR UPDATE) não garante essa ordem. Só esta função a usa.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:inscricao:oferta:'||p_id_oferta::text,0));
 SELECT * INTO v_o FROM sgtca.ofertas_orientacao WHERE id=p_id_oferta FOR UPDATE;
 IF NOT FOUND OR v_o.id_campanha IS DISTINCT FROM v_c.id OR (v_c.id_ciclo,v_o.id_etapa) IS DISTINCT FROM(v_contexto.id_ciclo,v_contexto.id_etapa) THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 -- 058: com reinscrição pode haver uma cancelada e uma confirmada na campanha; a resposta precisa ser determinística.
 SELECT * INTO v_i FROM sgtca.inscricoes_campanhas WHERE id_aluno=v_ator AND(id_campanha=v_c.id OR requisicao_id=p_requisicao_id)
  ORDER BY (requisicao_id=p_requisicao_id) DESC,(estado='confirmada') DESC,confirmada_em DESC,id LIMIT 1 FOR UPDATE;
 IF FOUND THEN
  IF v_i.id_campanha IS DISTINCT FROM v_c.id OR v_i.id_oferta IS DISTINCT FROM p_id_oferta OR v_i.requisicao_id IS DISTINCT FROM p_requisicao_id THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';END IF;
  IF v_i.estado IS DISTINCT FROM 'confirmada' THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_JA_CANCELADA';END IF;
  SELECT p.id INTO v_projeto FROM public.projetos_tca p WHERE p.id_inscricao_campanha=v_i.id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_WORKSPACE_INCONSISTENTE';END IF;
  PERFORM sgtca._bloquear_contexto_projeto_040(v_projeto);
  PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',v_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
  RETURN jsonb_build_object('id_inscricao',v_i.id,'id_oferta',v_i.id_oferta,'id_projeto',v_projeto,'confirmada_em',v_i.confirmada_em,'replay',true,'agora_servidor',clock_timestamp());
 END IF;
 -- Confirmações em outra campanha da mesma etapa também ficam serializadas.
 IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas WHERE id_aluno=v_ator AND id_ciclo=v_c.id_ciclo AND id_etapa=v_o.id_etapa)
  OR EXISTS(SELECT 1 FROM public.projetos_tca WHERE id_aluno=v_ator AND id_ciclo=v_c.id_ciclo AND id_etapa=v_o.id_etapa) THEN RAISE EXCEPTION 'SGTCA_INSCRICAO_EXISTENTE';END IF;
 -- 081: trava do orientador COM espera (mesma chave da 041). A fila do PostgreSQL atende na ordem de chegada;
 -- a espera é limitada pelo lock_timeout da função e, estourada, cai no handler abaixo (nada registrado).
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||v_o.id_professor::text,0));
 PERFORM u.id FROM public.usuarios u WHERE u.id=v_o.id_professor AND u.ativo IS TRUE AND u.funcao::text='professor' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 PERFORM vat.id FROM sgtca.vinculos_alunos_turmas vat
 JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
 JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
 JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
 WHERE vat.id_aluno=v_ator AND vat.legado IS FALSE AND t.id_ciclo=v_c.id_ciclo AND t.id_etapa=v_o.id_etapa
 ORDER BY vat.id FOR SHARE OF vat,t,e,u,ec;
 v_agora:=clock_timestamp();
 PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IS DISTINCT FROM 'aberta' THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA';END IF;
 IF v_o.ativa IS NOT TRUE OR sgtca._possui_permissao(v_o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_OFERTA_INVALIDA';END IF;
 IF sgtca._campanha_aluno_elegivel(v_ator,v_c.id,v_o.id_etapa,v_agora) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ALUNO_NAO_ELEGIVEL';END IF;
 UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1,atualizada_em=v_agora WHERE id=v_o.id AND ocupadas<capacidade;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_VAGAS_ESGOTADAS';END IF;
 v_id:=gen_random_uuid();v_projeto:=gen_random_uuid();
 INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,confirmada_em,id_ciclo,id_etapa,id_professor)
 VALUES(v_id,v_c.id,v_o.id,v_ator,p_requisicao_id,v_agora,v_c.id_ciclo,v_o.id_etapa,v_o.id_professor);
 INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,id_inscricao_campanha,id_ciclo,id_etapa,criado_em,atualizado_em)
 VALUES(v_projeto,v_ator,v_o.id_professor,NULL,'inscrito',v_id,v_c.id_ciclo,v_o.id_etapa,v_agora,v_agora);
 PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_confirmada','inscricao_campanha',v_id,jsonb_build_object('id_campanha',v_c.id,'id_oferta',v_o.id,'id_projeto',v_projeto));
 RETURN jsonb_build_object('id_inscricao',v_id,'id_oferta',v_o.id,'id_projeto',v_projeto,'confirmada_em',v_agora,'replay',false,'agora_servidor',v_agora);
 -- 081: qualquer espera de trava desta confirmação que passe do lock_timeout (fila da oferta, linha da oferta, orientador,
 -- contexto do aluno, campanha) vira o "ocupado" de sempre. O bloco desfaz tudo o que foi feito nele: nada registrado.
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
END $$;

ALTER FUNCTION sgtca.inscrever_em_campanha(uuid,uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.inscrever_em_campanha(uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.inscrever_em_campanha(uuid,uuid,uuid) TO sgtca_api;

-- Conferência: só a API executa; a função mantém SECURITY DEFINER, search_path fixo e o tempo-limite de trava.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_function_privilege(r,'sgtca.inscrever_em_campanha(uuid,uuid,uuid)','EXECUTE') THEN
   RAISE EXCEPTION 'INSCRICAO_081_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF NOT has_function_privilege('sgtca_api','sgtca.inscrever_em_campanha(uuid,uuid,uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'INSCRICAO_081_PRIVILEGIO_AUSENTE';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='sgtca.inscrever_em_campanha(uuid,uuid,uuid)'::regprocedure
   AND prosecdef AND proowner='sgtca_owner'::regrole
   AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp','lock_timeout=1s']
   AND position('pg_try_advisory_xact_lock' in prosrc)=0) THEN
  RAISE EXCEPTION 'INSCRICAO_081_DEFINICAO_INESPERADA';
 END IF;
END $$;
COMMIT;
