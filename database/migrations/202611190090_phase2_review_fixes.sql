-- F2-R2: correções dos achados importantes da revisão da fase 2 (relatorios/F2-R.md). Migração nova; 082 a 089 ficam
-- como estão (algumas podem já ter sido aplicadas no servidor).
--
-- I-2  Parecer publicado (ou rascunho salvo) passa a gerar evento em sgtca.eventos_auditoria, a tabela que a tela de
--      Auditoria (068) lê, na MESMA transação. salvar_parecer_orientador_contextual (043) vira _..._antes_090 e é
--      envolvida. O evento antigo em public.eventos_auditoria (007) continua sendo gravado como antes (não é duplicado
--      lá). Recurso 'projeto' (id do projeto), para a coordenação filtrar a Auditoria pelo projeto; o orientador é o
--      ator. Metadados sem o texto do parecer nem a justificativa. Repetição idempotente (mesma requisição) não gera
--      evento novo. Os eventos antigos de parecer em public.eventos_auditoria são copiados uma vez (com a data original).
-- I-3  Lista de Projetos (086): campanha padrão na MESMA ordem do Início (083: aberta, depois com trabalhos, depois a
--      mais recente), ignorando rascunho e cancelada. Elas continuam escolhíveis no seletor, no fim da lista.
--      Junto (achados menores da mesma função): M-7, "versões enviadas" e "último envio" contam só os estados válidos
--      (os mesmos da 083); M-8, turma pelo vínculo vigente (legado falso, já iniciado, não encerrado), como 065/082.
-- I-4  Exportação CSV de Projetos auditada pelo servidor: exportar_projetos_coordenacao(campanha, ids) devolve as
--      linhas pedidas (só as da campanha, com a mesma guarda da lista) e grava 'projetos.exportados' (campanha e
--      quantidade, sem nomes) na mesma transação. A tela só gera o arquivo com a resposta desta função.
-- I-6  configurar_campanha recusa devolver ao rascunho uma campanha com inscrição confirmada
--      (SGTCA_CAMPANHA_COM_INSCRICOES): quem já se inscreveu deixaria de ver a campanha (085).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)') IS NULL
  OR to_regprocedure('sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)') IS NOT NULL
  OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
  OR to_regprocedure('sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer)') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regprocedure('sgtca.configurar_campanha(uuid,text,timestamptz,timestamptz,text)') IS NULL
  OR to_regprocedure('sgtca.exportar_projetos_coordenacao(uuid,uuid[])') IS NOT NULL
  OR to_regclass('public.eventos_auditoria') IS NULL
  OR to_regclass('public.revisoes_versao') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- ───────────── I-2: parecer auditado em sgtca.eventos_auditoria ─────────────
ALTER FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 RENAME TO _salvar_parecer_orientador_contextual_antes_090;
REVOKE ALL ON FUNCTION sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE FUNCTION sgtca.salvar_parecer_orientador_contextual(
 p_projeto uuid,p_versao uuid,p_id_revisao uuid,p_id_requisicao uuid,
 p_parecer text,p_concluida boolean,p_versao_esperada bigint,p_justificativa text
) RETURNS public.revisoes_versao LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_antes bigint; v_r public.revisoes_versao%ROWTYPE;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_projeto IS NOT NULL AND p_versao IS NOT NULL THEN
  -- A mesma trava de projeto da 043 (reentrante): toda escrita de parecer passa por ela, então o estado lido aqui
  -- é o que a função interna encontra. versao_controle cresce a cada escrita nova na versão (inclusão, edição do
  -- rascunho ou correção); a repetição idempotente devolve uma linha que já existia (versao_controle <= o máximo).
  PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
  SELECT max(r.versao_controle) INTO v_antes FROM public.revisoes_versao r WHERE r.id_versao=p_versao;
 END IF;
 SELECT * INTO v_r FROM sgtca._salvar_parecer_orientador_contextual_antes_090(p_projeto,p_versao,p_id_revisao,p_id_requisicao,
  p_parecer,p_concluida,p_versao_esperada,p_justificativa);
 IF v_r.id IS NOT NULL AND v_r.versao_controle > COALESCE(v_antes,0) THEN
  PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),
   CASE WHEN v_r.concluida THEN 'parecer.publicado' ELSE 'parecer.rascunho_salvo' END,'projeto',p_projeto,
   jsonb_build_object('id_versao',p_versao,'id_revisao',v_r.id,'numero_revisao',v_r.numero_revisao,
    'versao_controle',v_r.versao_controle,'correcao',v_r.numero_revisao>1));
 END IF;
 RETURN v_r;
END $$;
ALTER FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) TO sgtca_api;
COMMENT ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) IS
 'F2-R2 (090): envolve a 043 e grava parecer.publicado / parecer.rascunho_salvo em sgtca.eventos_auditoria na mesma transação.';

-- Cópia única dos eventos de parecer gravados até aqui só na tabela antiga (a Auditoria passa a mostrá-los).
-- Mantém data, ator e pedido originais; marca a origem. Eventos sem ator (conta apagada fisicamente) não são copiados.
INSERT INTO sgtca.eventos_auditoria(ator_tipo,id_ator,ator_referencia,acao,recurso,id_recurso,request_id,metadados,ocorrido_em)
SELECT 'usuario',e.id_ator,e.id_ator::text,
  CASE e.evento WHEN 'parecer_orientacao_publicado' THEN 'parecer.publicado' ELSE 'parecer.rascunho_salvo' END,
  'projeto',v.id_projeto,e.request_id,
  jsonb_build_object('id_versao',r.id_versao,'id_revisao',r.id,'numero_revisao',e.metadados->'numero_revisao',
   'versao_controle',e.metadados->'versao_controle','correcao',e.metadados->'correcao',
   'copiado_de','public.eventos_auditoria','id_evento_origem',e.id),
  e.ocorrido_em
FROM public.eventos_auditoria e
JOIN public.revisoes_versao r ON r.id=e.id_recurso
JOIN public.versoes_projeto v ON v.id=r.id_versao
WHERE e.recurso='revisao_versao' AND e.evento IN ('parecer_orientacao_publicado','rascunho_parecer_salvo') AND e.id_ator IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM sgtca.eventos_auditoria s WHERE s.metadados->>'id_evento_origem'=e.id::text AND s.recurso='projeto')
ORDER BY e.ocorrido_em,e.id;

-- ───────────── I-3, M-7, M-8: base da lista de Projetos (compartilhada com a exportação) ─────────────
CREATE FUNCTION sgtca._projetos_coordenacao_090(p_campanha uuid,p_ciclo uuid)
RETURNS TABLE(id uuid,aluno text,orientador text,id_professor uuid,status text,tema text,turmas text,turma_ids uuid[],
 versoes integer,ultimo timestamptz,etapa text,chave text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH alvo AS (
  SELECT pr.id,pr.id_aluno,pr.id_professor,pr.status::text AS status,pr.tema_proposto,
   a.nome AS aluno,COALESCE(NULLIF(btrim(o.nome_professor_exibicao),''),pf.nome) AS orientador
  FROM sgtca.inscricoes_campanhas i
  JOIN public.projetos_tca pr ON pr.id_inscricao_campanha=i.id AND pr.arquivado_em IS NULL
  JOIN public.usuarios a ON a.id=pr.id_aluno
  JOIN public.usuarios pf ON pf.id=pr.id_professor
  LEFT JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  WHERE i.id_campanha=p_campanha AND i.estado='confirmada'),
 lib AS (SELECT b.id_projeto FROM sgtca.bancas_projeto b JOIN sgtca.resultados_banca r ON r.id_banca=b.id
   WHERE r.liberado_aluno IS TRUE AND b.id_projeto IN (SELECT al.id FROM alvo al) GROUP BY b.id_projeto),
 pub AS (SELECT x.id_projeto FROM sgtca.itens_acervo x WHERE x.estado='publicado' AND x.id_projeto IN (SELECT al.id FROM alvo al) GROUP BY x.id_projeto),
 -- M-7: só os envios que contam (os mesmos estados da 083 e da 067); rejeitado/cancelado não conta.
 ver AS (SELECT v.id_projeto,count(*)::integer AS n,max(v.criado_em) AS ultimo
   FROM public.versoes_projeto v WHERE v.id_projeto IN (SELECT al.id FROM alvo al)
    AND v.estado IN ('pronto','quarentena','aguardando_conversao','processando') GROUP BY v.id_projeto),
 -- M-8: vínculo vigente, o mesmo predicado da 065.
 tur AS (SELECT vt.id_aluno,string_agg(t.nome,', ' ORDER BY t.nome) AS turmas,array_agg(t.id) AS ids
   FROM sgtca.vinculos_alunos_turmas vt JOIN sgtca.turmas_academicas t ON t.id=vt.id_turma
   WHERE vt.legado IS FALSE AND vt.inicio_em<=clock_timestamp() AND (vt.fim_em IS NULL OR vt.fim_em>clock_timestamp())
    AND t.id_ciclo=p_ciclo AND vt.id_aluno IN (SELECT al.id_aluno FROM alvo al) GROUP BY vt.id_aluno)
 SELECT al.id,al.aluno,al.orientador,al.id_professor,al.status,left(btrim(al.tema_proposto),300),tu.turmas,tu.ids,
  COALESCE(ve.n,0),ve.ultimo,
  CASE al.status
   WHEN 'inscrito' THEN 'tema'
   WHEN 'em_producao' THEN CASE WHEN btrim(COALESCE(al.tema_proposto,''))<>'' THEN 'producao' ELSE 'tema' END
   WHEN 'enviado_banca' THEN CASE WHEN li.id_projeto IS NOT NULL THEN 'resultado' ELSE 'banca' END
   WHEN 'ajustes_requeridos' THEN 'resultado'
   WHEN 'aprovado' THEN CASE WHEN pu.id_projeto IS NOT NULL THEN 'concluido' ELSE 'acervo' END
   ELSE 'inscricao' END,
  sgtca._texto_busca_082(al.aluno||' '||COALESCE(al.orientador,'')||' '||COALESCE(al.tema_proposto,''))
 FROM alvo al LEFT JOIN lib li ON li.id_projeto=al.id LEFT JOIN pub pu ON pu.id_projeto=al.id
  LEFT JOIN ver ve ON ve.id_projeto=al.id LEFT JOIN tur tu ON tu.id_aluno=al.id_aluno
$$;
ALTER FUNCTION sgtca._projetos_coordenacao_090(uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._projetos_coordenacao_090(uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

-- Campanhas que a conta gerencia, na ordem do Início (083); rascunho e cancelada vão para o fim (escolhíveis no seletor,
-- nunca o padrão quando há outra).
CREATE FUNCTION sgtca._campanhas_projetos_090(p_ator uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,'estado',c.estado,'id_ciclo',c.id_ciclo)
   ORDER BY (c.estado IN ('rascunho','cancelada')),(c.estado='aberta') DESC,
    EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i JOIN public.projetos_tca p ON p.id_inscricao_campanha=i.id
      WHERE i.id_campanha=c.id AND i.cancelada_em IS NULL AND p.arquivado_em IS NULL) DESC,
    COALESCE(c.abre_em,c.criada_em) DESC,c.id),'[]'::jsonb)
 FROM sgtca.campanhas_academicas c
 WHERE c.legado IS FALSE AND sgtca._possui_permissao(p_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
$$;
ALTER FUNCTION sgtca._campanhas_projetos_090(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._campanhas_projetos_090(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE OR REPLACE FUNCTION sgtca.listar_projetos_coordenacao(p_campanha uuid,p_busca text,p_etapa text,p_turma uuid,p_orientador uuid,
 p_pagina integer,p_limite integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 v_ator uuid; v_q text; v_etapa text := NULLIF(btrim(COALESCE(p_etapa,'')),''); v_camp sgtca.campanhas_academicas%ROWTYPE;
 v_campanhas jsonb; v_padrao uuid; v_res jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 100000 THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 IF v_etapa IS NOT NULL AND v_etapa NOT IN ('inscricao','tema','producao','banca','resultado','acervo','concluido') THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 IF p_busca IS NOT NULL AND (char_length(p_busca)>200 OR p_busca ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 v_q := sgtca._texto_busca_082(p_busca);
 IF char_length(v_q)>80 THEN RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;

 v_campanhas := sgtca._campanhas_projetos_090(v_ator);
 IF jsonb_array_length(v_campanhas)=0 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;

 IF p_campanha IS NULL THEN
  -- I-3: a primeira que não é rascunho nem cancelada; só se todas forem, a primeira da lista.
  SELECT (x.e->>'id')::uuid INTO v_padrao FROM jsonb_array_elements(v_campanhas) WITH ORDINALITY x(e,n)
   ORDER BY (x.e->>'estado' IN ('rascunho','cancelada')),x.n LIMIT 1;
  SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=v_padrao;
 ELSE
  SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_camp.id_ciclo,v_camp.id]);
 END IF;

 WITH base AS (SELECT * FROM sgtca._projetos_coordenacao_090(v_camp.id,v_camp.id_ciclo)),
 f AS (SELECT * FROM base b WHERE (v_q='' OR strpos(b.chave,v_q)>0)
   AND (p_turma IS NULL OR p_turma=ANY(COALESCE(b.turma_ids,ARRAY[]::uuid[])))
   AND (p_orientador IS NULL OR b.id_professor=p_orientador)),
 cont AS (SELECT f.etapa,count(*) AS n FROM f GROUP BY f.etapa),
 pag AS (SELECT * FROM f WHERE v_etapa IS NULL OR f.etapa=v_etapa
   ORDER BY sgtca._texto_busca_082(f.aluno),f.id OFFSET (p_pagina-1)*p_limite LIMIT p_limite)
 SELECT jsonb_build_object(
   'campanhas',v_campanhas,
   'campanha',jsonb_build_object('id',v_camp.id,'codigo',v_camp.codigo,'nome',v_camp.nome,'estado',v_camp.estado,'id_ciclo',v_camp.id_ciclo),
   'pagina',p_pagina,'limite',p_limite,'agora',clock_timestamp(),
   'total',(SELECT count(*) FROM f WHERE v_etapa IS NULL OR f.etapa=v_etapa),
   'contagens',jsonb_build_object('todas',(SELECT COALESCE(sum(n),0) FROM cont),
     'inscricao',COALESCE((SELECT n FROM cont WHERE etapa='inscricao'),0),'tema',COALESCE((SELECT n FROM cont WHERE etapa='tema'),0),
     'producao',COALESCE((SELECT n FROM cont WHERE etapa='producao'),0),'banca',COALESCE((SELECT n FROM cont WHERE etapa='banca'),0),
     'resultado',COALESCE((SELECT n FROM cont WHERE etapa='resultado'),0),'acervo',COALESCE((SELECT n FROM cont WHERE etapa='acervo'),0),
     'concluido',COALESCE((SELECT n FROM cont WHERE etapa='concluido'),0)),
   'itens',COALESCE((SELECT jsonb_agg(jsonb_build_object('id_projeto',p.id,'aluno',p.aluno,'orientador',p.orientador,'turma',p.turmas,
      'tema',p.tema,'estado_projeto',p.status,'etapa',p.etapa,'versoes',p.versoes,'ultimo_envio',p.ultimo)
      ORDER BY sgtca._texto_busca_082(p.aluno),p.id) FROM pag p),'[]'::jsonb))
 INTO v_res;
 RETURN v_res;
END $$;

-- ───────────── I-4: exportação de Projetos, auditada ─────────────
-- Recebe a campanha e os projetos selecionados na tela (até 5000; a API limita antes por PROJECT_EXPORT_MAX_ROWS).
-- Devolve só os que pertencem à campanha (os outros ids são ignorados) e grava um evento por exportação.
CREATE FUNCTION sgtca.exportar_projetos_coordenacao(p_campanha uuid,p_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_camp sgtca.campanhas_academicas%ROWTYPE; v_ids uuid[]; v_itens jsonb; v_n integer;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_campanha IS NULL OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 5000 OR array_position(p_ids,NULL) IS NOT NULL THEN
  RAISE EXCEPTION 'PROJETOS_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO v_camp FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 -- A mesma guarda da lista (086): "campanhas.gerenciar" na campanha.
 v_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_camp.id_ciclo,v_camp.id]);
 SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_ids) x;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id_projeto',b.id,'aluno',b.aluno,'orientador',b.orientador,'turma',b.turmas,
    'tema',b.tema,'estado_projeto',b.status,'etapa',b.etapa,'versoes',b.versoes,'ultimo_envio',b.ultimo)
    ORDER BY sgtca._texto_busca_082(b.aluno),b.id),'[]'::jsonb), count(*)
  INTO v_itens, v_n
  FROM sgtca._projetos_coordenacao_090(v_camp.id,v_camp.id_ciclo) b WHERE b.id=ANY(v_ids);
 PERFORM sgtca._registrar_evento(v_ator,'projetos.exportados','campanha',v_camp.id,
  jsonb_build_object('quantidade',v_n,'pedidos',cardinality(v_ids),'formato','csv'));
 RETURN jsonb_build_object('campanha',jsonb_build_object('id',v_camp.id,'codigo',v_camp.codigo,'nome',v_camp.nome,'estado',v_camp.estado,'id_ciclo',v_camp.id_ciclo),
  'agora',clock_timestamp(),'itens',v_itens);
END $$;
ALTER FUNCTION sgtca.exportar_projetos_coordenacao(uuid,uuid[]) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.exportar_projetos_coordenacao(uuid,uuid[])
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.exportar_projetos_coordenacao(uuid,uuid[]) TO sgtca_api;
COMMENT ON FUNCTION sgtca.exportar_projetos_coordenacao(uuid,uuid[]) IS
 'F2-R2 (090): linhas da lista de Projetos para o CSV, com a guarda da 086, e evento projetos.exportados na mesma transação.';

-- ───────────── I-6: campanha com inscrição não volta ao rascunho ─────────────
-- Corpo da 009, com uma única regra nova (marcada). A trava FOR UPDATE da campanha já serializa com a inscrição
-- (FOR SHARE na 081): nenhuma inscrição entra entre a conferência e a mudança de estado.
CREATE OR REPLACE FUNCTION sgtca.configurar_campanha(
    p_id_campanha UUID, p_estado TEXT, p_abre_em TIMESTAMPTZ,
    p_encerra_em TIMESTAMPTZ, p_justificativa TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_intervencao BOOLEAN;
BEGIN
    IF p_id_campanha IS NULL OR p_estado IS NULL OR p_estado NOT IN ('rascunho','agendada','aberta','encerrada','cancelada') THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA';
    END IF;
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha FOR UPDATE;
    IF NOT FOUND OR v_c.legado IS TRUE THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_intervencao := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em) IN ('aberta','encerrada')
        OR p_estado='cancelada';
    v_ator := sgtca.exigir_permissao(CASE WHEN v_intervencao THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
        ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    IF v_intervencao AND (p_justificativa IS NULL OR char_length(trim(p_justificativa)) NOT BETWEEN 8 AND 1000) THEN
        RAISE EXCEPTION 'SGTCA_JUSTIFICATIVA_OBRIGATORIA';
    END IF;
    -- F2-R2 (I-6): quem já se inscreveu deixaria de ver a campanha (085) e as intervenções falhariam.
    IF p_estado='rascunho' AND v_c.estado<>'rascunho' AND EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
        WHERE i.id_campanha=v_c.id AND i.estado='confirmada') THEN
        RAISE EXCEPTION 'SGTCA_CAMPANHA_COM_INSCRICOES';
    END IF;
    IF p_estado IN ('agendada','aberta') THEN
        IF p_abre_em IS NULL OR p_encerra_em IS NULL OR p_encerra_em <= p_abre_em THEN RAISE EXCEPTION 'SGTCA_JANELA_INVALIDA'; END IF;
        IF NOT EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas WHERE id_campanha=v_c.id) THEN
            RAISE EXCEPTION 'SGTCA_ELEGIBILIDADE_AUSENTE';
        END IF;
    END IF;
    IF v_c.estado IN ('encerrada','cancelada') AND p_estado IS DISTINCT FROM v_c.estado THEN RAISE EXCEPTION 'SGTCA_ESTADO_FINAL'; END IF;
    UPDATE sgtca.campanhas_academicas SET estado=p_estado, abre_em=p_abre_em,
        encerra_em=p_encerra_em, atualizada_em=clock_timestamp() WHERE id=v_c.id;
    PERFORM sgtca._registrar_evento(v_ator,'campanha.configurada','campanha',v_c.id,
        jsonb_build_object('estado_anterior',v_c.estado,'estado_novo',p_estado,'intervencao',v_intervencao,
          'justificativa',CASE WHEN p_justificativa IS NULL THEN NULL ELSE trim(p_justificativa) END));
    RETURN jsonb_build_object('id',v_c.id,'estado',p_estado,'agora_servidor',clock_timestamp());
END; $$;

-- ───────────── conferência ─────────────
DO $$ DECLARE f text; r text; v pg_proc%ROWTYPE; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)',
  'sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)',
  'sgtca._projetos_coordenacao_090(uuid,uuid)','sgtca._campanhas_projetos_090(uuid)',
  'sgtca.listar_projetos_coordenacao(uuid,text,text,uuid,uuid,integer,integer)','sgtca.exportar_projetos_coordenacao(uuid,uuid[])',
  'sgtca.configurar_campanha(uuid,text,timestamptz,timestamptz,text)'] LOOP
  SELECT * INTO v FROM pg_proc WHERE oid=f::regprocedure;
  IF pg_get_userbyid(v.proowner)<>'sgtca_owner' OR v.prosecdef IS NOT TRUE
   OR NOT (v.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) THEN RAISE EXCEPTION 'REVISAO_090_DEFINICAO: %', f; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'REVISAO_090_PRIVILEGIO_INDEVIDO: % %', r, f; END IF;
  END LOOP;
  IF has_function_privilege('sgtca_api',f,'EXECUTE') <> (f NOT LIKE 'sgtca.\_%') THEN
   RAISE EXCEPTION 'REVISAO_090_PRIVILEGIO_API: %', f; END IF;
 END LOOP;
END $$;
COMMIT;
