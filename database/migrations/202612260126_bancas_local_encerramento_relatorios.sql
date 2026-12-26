BEGIN;

-- 126 (atualização de dezembro): regras e dados pedidos no teste geral.
-- 1) Agenda: duas apresentações não ocupam o mesmo local ao mesmo tempo (BANCA_AGENDA_LOCAL_OCUPADO). A regra por
--    pessoa (031) continua igual: ninguém fica em duas bancas ao mesmo tempo; bancas com pessoas diferentes, em locais
--    diferentes, podem acontecer em paralelo. A comparação do local ignora maiúsculas, acentos e espaços repetidos.
-- 2) Minhas bancas: diz se a avaliação ainda não abriu, está aberta, suspensa ou encerrada, e se a própria pessoa foi
--    marcada como ausente ou impedida. estado_acesso mantém os valores de antes, para uma versão anterior do código
--    continuar funcionando se o deploy precisar voltar.
-- 3) Relatórios: vagas garantidas no resumo de inscrições e o fim da apresentação no relatório de bancas.
-- 4) Acervo: a lista de gestão diz se a avaliação da banca pode ser exibida. A regra da 064 (duas avaliações
--    confirmadas, no mínimo) não muda.
-- Nenhuma tabela ou permissão nova. Uma coluna nova, preenchida por gatilho: bancas_projeto.avaliacao_fechada_em.

DO $$ BEGIN
 IF to_regprocedure('sgtca.configurar_agenda_banca(uuid,integer,timestamptz,timestamptz,text,text,text)') IS NULL
  OR to_regprocedure('sgtca.listar_minhas_bancas(integer,uuid)') IS NULL
  OR to_regprocedure('sgtca.relatorio_inscricoes_campanha(uuid)') IS NULL
  OR to_regprocedure('sgtca.relatorio_bancas_campanha(uuid)') IS NULL
  OR to_regprocedure('sgtca._avaliacao_publica_banca(uuid)') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regclass('sgtca.vagas_garantidas') IS NULL
  OR to_regclass('sgtca.ausencias_membro_banca') IS NULL THEN
  RAISE EXCEPTION 'MIGRACAO_126_PRE_REQUISITO_AUSENTE';
 END IF;
END $$;

-- 1) Local da apresentação.
CREATE OR REPLACE FUNCTION sgtca.configurar_agenda_banca(
 p_id_banca uuid,p_versao_esperada integer,p_inicio timestamptz,p_fim timestamptz,
 p_local text,p_formato text,p_motivo text
) RETURNS TABLE(id_banca uuid,versao integer,inicio timestamptz,fim timestamptz,local text,formato text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto public.projetos_tca%ROWTYPE;
 v_id_projeto uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_antes jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
  RAISE EXCEPTION 'BANCA_AGENDA_ISOLAMENTO_INVALIDO'; END IF;
 IF p_id_banca IS NULL OR p_versao_esperada IS NULL OR p_versao_esperada<0
   OR p_inicio IS NULL OR p_fim IS NULL OR NOT isfinite(p_inicio) OR NOT isfinite(p_fim)
   OR p_inicio>=p_fim OR p_local IS NULL OR char_length(btrim(p_local)) NOT BETWEEN 1 AND 300
   OR p_formato IS NULL OR p_formato NOT IN ('presencial','remoto','hibrido')
   OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN
  RAISE EXCEPTION 'BANCA_AGENDA_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_id_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 -- Toda escrita da agenda serializa antes do lock de projeto das bancas.
 -- A leitura de conflito usa um novo snapshot após a espera, sob READ COMMITTED.
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:banca:agenda',0));
 PERFORM pg_advisory_xact_lock(hashtextextended(v_id_projeto::text,0));
 SELECT * INTO v_projeto FROM public.projetos_tca p WHERE p.id=v_id_projeto FOR SHARE;
 IF NOT FOUND OR v_projeto.status IS NULL OR v_projeto.status NOT IN ('em_producao','enviado_banca') THEN
  RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR UPDATE;
 IF NOT FOUND OR v_banca.estado IS NULL OR v_banca.estado NOT IN ('preparada','enviada')
   OR (v_banca.estado='preparada' AND v_projeto.status IS DISTINCT FROM 'em_producao')
   OR (v_banca.estado='enviada' AND v_projeto.status IS DISTINCT FROM 'enviado_banca') THEN
  RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_id_projeto,p_id_banca]);
 IF v_banca.agenda_versao IS DISTINCT FROM p_versao_esperada THEN
  RAISE EXCEPTION 'BANCA_AGENDA_VERSAO_DIVERGENTE'; END IF;
 PERFORM 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca ORDER BY m.posicao FOR SHARE;
 PERFORM 1 FROM public.usuarios u WHERE u.id=v_projeto.id_aluno OR EXISTS
  (SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca AND m.id_usuario=u.id)
  ORDER BY u.id FOR SHARE;
 IF (SELECT count(*) FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca)<>3
   OR NOT EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca
      AND m.posicao='orientador' AND m.id_usuario=v_projeto.id_professor)
   OR NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_projeto.id_aluno AND u.ativo IS TRUE AND u.funcao::text='aluno') THEN
  RAISE EXCEPTION 'BANCA_COMPOSICAO_INVALIDA'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.membros_banca m JOIN public.usuarios u ON u.id=m.id_usuario
   WHERE m.id_banca=p_id_banca AND (u.ativo IS DISTINCT FROM TRUE
     OR u.funcao::text NOT IN ('admin','aluno','professor','avaliador'))) THEN
  RAISE EXCEPTION 'BANCA_MEMBRO_INATIVO'; END IF;
 IF sgtca._possui_permissao(v_projeto.id_professor,'projeto.orientado.acessar',
    ARRAY['projeto'],ARRAY[v_id_projeto]) IS NOT TRUE
   OR EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca
    AND m.posicao IN ('especialista','terceiro') AND sgtca._possui_permissao(m.id_usuario,
    'banca.atribuida.acessar',ARRAY['projeto','banca'],ARRAY[v_id_projeto,p_id_banca]) IS NOT TRUE) THEN
  RAISE EXCEPTION 'BANCA_MEMBRO_NAO_HABILITADO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.bancas_projeto b JOIN public.projetos_tca p ON p.id=b.id_projeto
   WHERE b.id<>p_id_banca AND b.agenda_inicio<p_fim AND p_inicio<b.agenda_fim
   AND EXISTS(SELECT 1 FROM
     (SELECT v_projeto.id_aluno AS id_usuario UNION
      SELECT a.id_usuario FROM sgtca.membros_banca a WHERE a.id_banca=p_id_banca) atuais
     JOIN
     (SELECT p.id_aluno AS id_usuario UNION
      SELECT c.id_usuario FROM sgtca.membros_banca c WHERE c.id_banca=b.id) outros
     USING(id_usuario))) THEN
  RAISE EXCEPTION 'BANCA_AGENDA_CONFLITO'; END IF;
 -- 126: o mesmo lugar também não recebe duas apresentações ao mesmo tempo (horários encostados, 14h-15h e 15h-16h, valem).
 -- Bancas remotas ficam fora: ali o "local" é o nome da ferramenta ou o link, não uma sala.
 IF p_formato<>'remoto' AND EXISTS(SELECT 1 FROM sgtca.bancas_projeto b
   WHERE b.id<>p_id_banca AND b.agenda_inicio<p_fim AND p_inicio<b.agenda_fim AND b.agenda_formato<>'remoto'
   AND sgtca._texto_busca_082(b.agenda_local)=sgtca._texto_busca_082(p_local)) THEN
  RAISE EXCEPTION 'BANCA_AGENDA_LOCAL_OCUPADO'; END IF;
 v_antes:=jsonb_build_object('versao',v_banca.agenda_versao,'inicio',v_banca.agenda_inicio,
  'fim',v_banca.agenda_fim,'local',v_banca.agenda_local,'formato',v_banca.agenda_formato,
  'avaliacao_liberada',v_banca.avaliacao_liberada,'avaliacao_inicio',v_banca.avaliacao_inicio,
  'avaliacao_fim',v_banca.avaliacao_fim);
 UPDATE sgtca.bancas_projeto b SET agenda_versao=b.agenda_versao+1,
  agenda_inicio=p_inicio,agenda_fim=p_fim,agenda_local=btrim(p_local),agenda_formato=p_formato,
  avaliacao_liberada=false,
  avaliacao_inicio=CASE WHEN b.estado='enviada' THEN p_inicio ELSE b.avaliacao_inicio END,
  avaliacao_fim=CASE WHEN b.estado='enviada' THEN p_fim ELSE b.avaliacao_fim END
  WHERE b.id=p_id_banca RETURNING * INTO v_banca;
 PERFORM sgtca._registrar_evento(v_ator,'banca.agenda_configurada','banca',p_id_banca,
  jsonb_build_object('anterior',v_antes,'novo',jsonb_build_object('versao',v_banca.agenda_versao,
   'inicio',p_inicio,'fim',p_fim,'local',btrim(p_local),'formato',p_formato,
   'avaliacao_liberada',v_banca.avaliacao_liberada,'avaliacao_inicio',v_banca.avaliacao_inicio,
   'avaliacao_fim',v_banca.avaliacao_fim),'motivo',btrim(p_motivo)));
 RETURN QUERY SELECT p_id_banca,v_banca.agenda_versao,v_banca.agenda_inicio,
  v_banca.agenda_fim,v_banca.agenda_local,v_banca.agenda_formato;
END $$;

-- 2) "Encerrar avaliação e manter leitura" (026) apaga a janela; sem esta marca, a banca encerrada ficaria igual à que
--    ainda não abriu. Liberar de novo ou remarcar a apresentação limpa a marca.
ALTER TABLE sgtca.bancas_projeto ADD COLUMN avaliacao_fechada_em timestamptz;
CREATE FUNCTION sgtca._marcar_avaliacao_fechada_banca() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.avaliacao_liberada OR NEW.agenda_versao<>OLD.agenda_versao THEN NEW.avaliacao_fechada_em:=NULL;
 ELSIF OLD.avaliacao_liberada THEN NEW.avaliacao_fechada_em:=clock_timestamp(); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER banca_marcar_avaliacao_fechada BEFORE UPDATE OF avaliacao_liberada,agenda_versao ON sgtca.bancas_projeto
 FOR EACH ROW EXECUTE FUNCTION sgtca._marcar_avaliacao_fechada_banca();

-- O retorno ganha duas colunas, e isso exige recriar a função.
DROP FUNCTION sgtca.listar_minhas_bancas(integer,uuid);
CREATE FUNCTION sgtca.listar_minhas_bancas(p_limite integer,p_cursor uuid)
RETURNS TABLE(id_banca uuid,posicao text,estado_acesso text,tema text,id_versao uuid,situacao_avaliacao text,ausencia text)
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
    b.avaliacao_suspensa,b.avaliacao_encerrada_em,b.avaliacao_fechada_em,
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
  situacao_avaliacao:=NULL;
  SELECT x.tipo INTO ausencia FROM sgtca.ausencias_membro_banca x WHERE x.id_banca=v_reg.id AND x.posicao=v_reg.posicao;
  IF v_reg.estado='preparada' THEN estado_acesso:='aguardando_envio';
  ELSIF NOT v_leitura THEN estado_acesso:='aguardando_leitura';
  ELSE
   v_agora:=clock_timestamp();
   -- Mesmas condições de abertura de _contexto_avaliacao_membro (053), agora também com suspensão e encerramento.
   situacao_avaliacao:=CASE
    WHEN v_reg.avaliacao_fechada_em IS NOT NULL OR v_reg.avaliacao_encerrada_em IS NOT NULL
     OR (v_reg.avaliacao_liberada IS TRUE AND v_agora>=v_reg.avaliacao_fim) THEN 'encerrada'
    WHEN v_reg.avaliacao_liberada IS NOT TRUE OR v_reg.rubrica_publicada IS NOT TRUE
     OR v_reg.avaliacao_inicio IS NULL OR v_reg.avaliacao_fim IS NULL OR v_agora<v_reg.avaliacao_inicio THEN 'nao_aberta'
    WHEN v_reg.avaliacao_suspensa IS TRUE THEN 'suspensa'
    ELSE 'aberta' END;
   estado_acesso:=CASE WHEN situacao_avaliacao='aberta' THEN 'avaliacao_liberada' ELSE 'leitura_liberada' END;
  END IF;
  RETURN NEXT;
  v_count:=v_count+1;
  EXIT WHEN v_count>=p_limite;
 END LOOP;
END $$;

-- 3) Relatórios.
CREATE OR REPLACE FUNCTION sgtca.relatorio_inscricoes_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_ofertas jsonb; v_etapas jsonb; v_sem jsonb; v_resumo jsonb; v_total_sem bigint;
BEGIN
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 WITH o AS (
  SELECT o.*,e.nome AS etapa,(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') AS inscritos
  FROM sgtca.ofertas_orientacao o JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa WHERE o.id_campanha=p_id_campanha)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('professor',o.nome_professor_exibicao,'etapa',o.etapa,'capacidade',o.capacidade,
   'inscritos',o.inscritos,'livres',CASE WHEN o.ativa THEN GREATEST(o.capacidade-o.inscritos,0) ELSE 0 END,'ativa',o.ativa,'area',o.area_interesse)
   ORDER BY o.etapa,o.nome_professor_exibicao),'[]'::jsonb),
  (SELECT COALESCE(jsonb_agg(x ORDER BY x->>'etapa'),'[]'::jsonb) FROM (
    SELECT jsonb_build_object('etapa',o2.etapa,'ofertas',count(*) FILTER (WHERE o2.ativa),'capacidade',COALESCE(sum(o2.capacidade) FILTER (WHERE o2.ativa),0),
     'inscritos',COALESCE(sum(o2.inscritos) FILTER (WHERE o2.ativa),0),'livres',COALESCE(sum(GREATEST(o2.capacidade-o2.inscritos,0)) FILTER (WHERE o2.ativa),0),
     'inscritos_ofertas_inativas',COALESCE(sum(o2.inscritos) FILTER (WHERE NOT o2.ativa),0)) x FROM o o2 GROUP BY o2.etapa) s)
 INTO v_ofertas,v_etapas FROM o;
 SELECT count(*) INTO v_total_sem FROM sgtca._elegiveis_campanha_065(p_id_campanha) g
  WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.id_aluno=g.id_aluno AND i.estado='confirmada');
 SELECT COALESCE(jsonb_agg(jsonb_build_object('aluno',s.nome,'turma',s.turma) ORDER BY s.nome,s.id),'[]'::jsonb) INTO v_sem
 FROM (SELECT u.id,u.nome,g.turma FROM sgtca._elegiveis_campanha_065(p_id_campanha) g JOIN public.usuarios u ON u.id=g.id_aluno
   WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.id_aluno=g.id_aluno AND i.estado='confirmada')
   ORDER BY u.nome,u.id LIMIT 1000) s;
 SELECT jsonb_build_object(
  'elegiveis',(SELECT count(*) FROM sgtca._elegiveis_campanha_065(p_id_campanha)),
  'inscritos',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.estado='confirmada'),
  'cancelados',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha AND i.estado='cancelada'),
  'sem_inscricao',v_total_sem,
  -- 126: mesma contagem do relatório "uma a uma" (111): alunos marcados, inscritos ou não; nunca o motivo.
  'vagas_garantidas',(SELECT count(*) FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_id_campanha),
  'vagas',(SELECT COALESCE(sum(o.capacidade),0) FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=p_id_campanha AND o.ativa),
  'vagas_livres',(SELECT COALESCE(sum(GREATEST(o.capacidade-(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada'),0)),0)
    FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=p_id_campanha AND o.ativa)) INTO v_resumo;
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'relatorio.inscricoes_consultado','campanha',p_id_campanha,'{}'::jsonb);
 RETURN jsonb_build_object('campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
   'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'ciclo',(SELECT c.nome FROM sgtca.ciclos_academicos c WHERE c.id=v_c.id_ciclo)),
  'gerado_em',clock_timestamp(),'resumo',v_resumo,'etapas',v_etapas,'ofertas',v_ofertas,
  'sem_inscricao',v_sem,'sem_inscricao_truncado',v_total_sem>1000);
END $$;

CREATE OR REPLACE FUNCTION sgtca.relatorio_bancas_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_linhas jsonb; v_ator uuid;
BEGIN
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,true);
 v_ator:=sgtca.exigir_ator();
 WITH p0 AS (
  SELECT pr.id,pr.status::text AS status,
   -- Bloqueio/escopo de banca.gerenciar vale por projeto/banca (como nas demais RPCs de banca): sem permissão na linha,
   -- os dados de banca e nota ficam fora (linha "restrita").
   sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['ciclo','campanha','projeto','banca'],
    ARRAY[v_c.id_ciclo,v_c.id,pr.id,COALESCE(b.id,pr.id)]) IS TRUE AS pode,a.nome AS aluno,o.nome_professor_exibicao AS orientador,e.nome AS etapa,b.id AS id_banca,b.estado AS estado_banca,
   b.agenda_inicio,b.agenda_fim,b.agenda_local,b.agenda_formato,c.aprovacao_registrada_em,c.versao_final_confirmada_em,
   r.liberado_aluno,r.situacao,
   NULL::jsonb AS res
  FROM sgtca.inscricoes_campanhas i
  JOIN public.projetos_tca pr ON pr.id_inscricao_campanha=i.id AND pr.arquivado_em IS NULL
  JOIN public.usuarios a ON a.id=pr.id_aluno
  JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
  JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
  LEFT JOIN sgtca.bancas_projeto b ON b.id_projeto=pr.id
  LEFT JOIN sgtca.resultados_banca r ON r.id_banca=b.id
  LEFT JOIN sgtca.conclusoes_projeto c ON c.id_projeto=pr.id
  WHERE i.id_campanha=p_id_campanha AND i.estado='confirmada'),
 p AS (SELECT p0.id,p0.status,p0.aluno,p0.orientador,p0.etapa,p0.pode,
   CASE WHEN p0.pode THEN p0.id_banca END AS id_banca,CASE WHEN p0.pode THEN p0.estado_banca END AS estado_banca,
   CASE WHEN p0.pode THEN p0.agenda_inicio END AS agenda_inicio,CASE WHEN p0.pode THEN p0.agenda_fim END AS agenda_fim,CASE WHEN p0.pode THEN p0.agenda_local END AS agenda_local,
   CASE WHEN p0.pode THEN p0.agenda_formato END AS agenda_formato,CASE WHEN p0.pode THEN p0.aprovacao_registrada_em END AS aprovacao_registrada_em,
   CASE WHEN p0.pode THEN p0.versao_final_confirmada_em END AS versao_final_confirmada_em,
   CASE WHEN p0.pode THEN p0.liberado_aluno END AS liberado_aluno,CASE WHEN p0.pode THEN p0.situacao END AS situacao,
   CASE WHEN p0.pode AND p0.id_banca IS NOT NULL THEN sgtca._resultado_banca(p0.id_banca,false) END AS res
  FROM p0)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('aluno',p.aluno,'orientador',p.orientador,'etapa',p.etapa,'estado_projeto',p.status,'restrito',NOT p.pode,
   'banca',CASE WHEN NOT p.pode THEN NULL WHEN p.id_banca IS NULL THEN 'sem_banca' ELSE p.estado_banca END,
   'data_banca',p.agenda_inicio,'fim_banca',p.agenda_fim,'local',p.agenda_local,'formato',p.agenda_formato,
   'avaliacoes_confirmadas',CASE WHEN p.pode THEN (SELECT count(*) FROM jsonb_array_elements(COALESCE(p.res->'membros','[]'::jsonb)) m WHERE m->>'estado'='confirmada') END,
   'ausencias',CASE WHEN p.pode THEN (SELECT count(*) FROM jsonb_array_elements(COALESCE(p.res->'membros','[]'::jsonb)) m WHERE m->>'estado' IN ('ausente','impedido')) END,
   'membros',CASE WHEN p.pode THEN (SELECT count(*) FROM sgtca.membros_banca mb WHERE mb.id_banca=p.id_banca) END,
   'nota_final',p.res->'nota_final','nota_maxima',p.res->'nota_maxima','casas_decimais',p.res->'casas_decimais',
   'liberada',CASE WHEN p.pode THEN COALESCE(p.liberado_aluno,false) END,'situacao',p.situacao,
   'aprovacao_registrada_em',p.aprovacao_registrada_em,'versao_final_confirmada_em',p.versao_final_confirmada_em)
   ORDER BY p.etapa,p.aluno,p.id),'[]'::jsonb) INTO v_linhas FROM p;
 PERFORM sgtca._registrar_evento(sgtca.exigir_ator(),'relatorio.bancas_consultado','campanha',p_id_campanha,'{}'::jsonb);
 RETURN jsonb_build_object('campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado),
  'gerado_em',clock_timestamp(),'projetos',v_linhas,
  'resumo',(SELECT jsonb_build_object('projetos',count(*),'restritos',count(*) FILTER (WHERE (x->>'restrito')::boolean),
    'com_banca',count(*) FILTER (WHERE x->>'banca' IS NOT NULL AND x->>'banca'<>'sem_banca'),
    'banca_enviada',count(*) FILTER (WHERE x->>'banca'='enviada'),
    'agendadas',count(*) FILTER (WHERE x->>'data_banca' IS NOT NULL),
    'com_nota_final',count(*) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'),
    'liberadas',count(*) FILTER (WHERE (x->>'liberada')::boolean),
    'aprovacoes_registradas',count(*) FILTER (WHERE x->>'aprovacao_registrada_em' IS NOT NULL),
    'aprovados',count(*) FILTER (WHERE x->>'estado_projeto'='aprovado'),
    'reprovados',count(*) FILTER (WHERE x->>'situacao'='reprovado'),
    'revogados',count(*) FILTER (WHERE x->>'situacao'='revogado'),
    'nota_media',round(avg((x->>'nota_final')::numeric) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'),2),
    'nota_minima',min((x->>'nota_final')::numeric) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'),
    'nota_maxima_obtida',max((x->>'nota_final')::numeric) FILTER (WHERE jsonb_typeof(x->'nota_final')='number'))
   FROM jsonb_array_elements(v_linhas) x));
END $$;

-- 4) Acervo: por que a avaliação pode ou não ser exibida.
CREATE FUNCTION sgtca._situacao_avaliacao_acervo(p_id_projeto uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN sgtca._avaliacao_publica_banca(p_id_projeto) IS NOT NULL THEN 'disponivel'
  WHEN (SELECT count(*) FROM sgtca.conclusoes_projeto c JOIN sgtca.avaliacoes_membro_banca a ON a.id_banca=c.id_banca
    WHERE c.id_projeto=p_id_projeto AND a.estado='confirmada')=1 THEN 'um_avaliador'
  ELSE 'sem_avaliacao' END
$$;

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
        'evaluationStatus', CASE WHEN p_item.origem = 'sgtca' AND p_item.estado IN ('rascunho','retirado') THEN sgtca._situacao_avaliacao_acervo(p_item.id_projeto) END,
        'projectId', p_item.id_projeto,
        'consent', CASE WHEN p_item.id_projeto IS NULL THEN NULL
          ELSE COALESCE((SELECT (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao FROM public.projetos_tca p WHERE p.id=p_item.id_projeto),'pendente') END,
        'withdrawalRequestedFor', (SELECT r.efetivo_em FROM sgtca.pedidos_retirada_acervo r WHERE (r.id_item=p_item.id OR r.id_projeto=p_item.id_projeto) AND r.estado='pendente' LIMIT 1)
    );
$$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._marcar_avaliacao_fechada_banca()',
  'sgtca._situacao_avaliacao_acervo(uuid)','sgtca.listar_minhas_bancas(integer,uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_minhas_bancas(integer,uuid) TO sgtca_api;

COMMIT;
