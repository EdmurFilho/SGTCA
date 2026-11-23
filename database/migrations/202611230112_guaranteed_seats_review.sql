-- F4-R4 (reforma METIS): correções da revisão F4-R3 sobre a 111 (vagas garantidas e janela de inscrição antecipada).
-- Decisões do dono (23/11/2026) sobre a privacidade da marca:
--  * o orientador PODE ver, antes da abertura geral, o orientando que se inscreveu na janela antecipada (I-1: sem mudança);
--  * a coluna de vaga garantida continua SEMPRE no CSV/Excel do relatório de inscrições (I-3: sem mudança);
--  * M-5: a exportação "Meus dados" do aluno (exportar_meus_dados) deixa de trazer a marca. A exclusão de conta continua
--    apagando a marca (painel_excluir_conta da 111, sem mudança).
-- O que muda aqui:
--  * M-5 (LGPD, padrão de embrulho): a vigente (111) ganha outro nome e é envolvida; a nova tira a chave
--    "vagas_garantidas" e a frase que a 111 acrescentou à "observacao". O resto do arquivo fica igual ao da 104.
--      exportar_meus_dados()  vigente = a da 111 -> _exportar_meus_dados_antes_112
--    Cadeia da exportação depois desta migração:
--      exportar_meus_dados (112) -> _antes_112 (= 111) -> _antes_111 (= 104) -> _antes_104 (= 088) -> _antes_088 (= 080)
--      -> _079 -> _074 -> _069.
--    Cadeia da exclusão (inalterada):
--      painel_excluir_conta (111) -> _antes_111 (= 104) -> _antes_104 (= 088) -> _antes_088 (= 080) -> _074 -> _071.
--    Quem envolver estas funções depois (113 em diante) renomeia a vigente para _antes_1NN e confere que _antes_112 existe.
--  * M-1: consultar_abertura_campanha calcula os alunos elegíveis UMA vez (os totais e os subtotais por etapa saem da mesma
--    passada) e confere "campanhas.inscrever" uma vez por aluno, depois de escolher o vínculo (antes era por vínculo e por
--    turma do ciclo). A permissão depende só do aluno e da campanha, então o resultado é o mesmo da regra da 065.
--  * M-2: marcar_vaga_garantida e definir_inscricao_antecipada conferem a permissão ANTES de travar a campanha. Desmarcar
--    não trava a campanha: trava só a linha da marca, que a inscrição lê com FOR KEY SHARE (a corrida continua serializada).
--  * M-3: depois da abertura geral, a data da inscrição antecipada pode ser apagada ou trazida para antes (nunca adiada nem
--    criada). A janela já passou e não muda mais nada; isso destrava a correção da abertura geral, que precisa ficar
--    depois dela (CHECK chk_campanha_antecipada_111). Antes da abertura geral vale a regra da 111.
--    _vagas_garantidas_json_111 ganha "data_so_recua" (verdadeiro depois da abertura geral) e "pode_definir_data" passa a
--    valer também depois da abertura, quando há data para apagar ou recuar.
--  * _possui_permissao NÃO é redefinida.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_111()') IS NULL         -- a vigente é a envoltória da 111 ...
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_112()') IS NOT NULL     -- ... e esta migração ainda não rodou
 OR to_regprocedure('sgtca._painel_excluir_conta_antes_111(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca.marcar_vaga_garantida(uuid,uuid,boolean)') IS NULL
 OR to_regprocedure('sgtca.definir_inscricao_antecipada(uuid,timestamptz)') IS NULL
 OR to_regprocedure('sgtca._vagas_garantidas_json_111(uuid)') IS NULL
 OR to_regprocedure('sgtca._aluno_da_campanha_111(uuid,uuid)') IS NULL
 OR to_regprocedure('sgtca.consultar_abertura_campanha(uuid)') IS NULL
 OR to_regprocedure('sgtca._exigir_gestao_campanha_065(uuid,boolean)') IS NULL
 OR to_regclass('sgtca.vagas_garantidas') IS NULL
 -- a frase que a 111 acrescenta à "observacao" é a que esta migração tira (se a 111 mudasse, a conta não fecharia)
 OR position('As campanhas em que você tem vaga garantida aparecem em vagas_garantidas.' in
     (SELECT prosrc FROM pg_proc WHERE oid='sgtca.exportar_meus_dados()'::regprocedure))=0 THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- M-3: lista da coordenação (+ data_so_recua)
CREATE OR REPLACE FUNCTION sgtca._vagas_garantidas_json_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_agora timestamptz := clock_timestamp(); v_estado text; v_alunos jsonb; v_antes boolean;
BEGIN
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 v_estado := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora);
 v_antes := v_estado IN ('rascunho','agendada');
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',u.id,'nome',u.nome,'turma',vt.turma,'etapa',vt.etapa,'marcada_em',g.marcada_em,
   'inscrito',EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_campanha AND i.id_aluno=g.id_aluno AND i.estado='confirmada'),
   'elegivel',sgtca._aluno_da_campanha_111(g.id_aluno,p_campanha))
   ORDER BY u.nome,u.id),'[]'::jsonb) INTO v_alunos
  FROM sgtca.vagas_garantidas g JOIN public.usuarios u ON u.id=g.id_aluno
  LEFT JOIN LATERAL (SELECT t.nome AS turma,e.nome AS etapa FROM sgtca.vinculos_alunos_turmas vat
     JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
     JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
    WHERE vat.id_aluno=g.id_aluno AND vat.legado IS FALSE AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
    ORDER BY vat.inicio_em DESC,vat.id LIMIT 1) vt ON true
  WHERE g.id_campanha=p_campanha;
 RETURN jsonb_build_object('id_campanha',v_c.id,'estado',v_estado,'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,
  'inscricao_antecipada_em',v_c.inscricao_antecipada_em,'agora_servidor',v_agora,
  -- Marcar só antes da abertura geral e com a data da janela antecipada definida (desmarcar vale sempre).
  'pode_marcar',(v_antes AND v_c.inscricao_antecipada_em IS NOT NULL),
  -- 112 (M-3): depois da abertura geral, a data só pode ser apagada ou trazida para antes.
  'pode_definir_data',(v_antes OR v_c.inscricao_antecipada_em IS NOT NULL),
  'data_so_recua',(NOT v_antes),
  'alunos',v_alunos);
END $$;

-- ---------------------------------------------------------------- M-2: permissão antes da trava
CREATE OR REPLACE FUNCTION sgtca.marcar_vaga_garantida(p_campanha uuid, p_aluno uuid, p_marcar boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c_teto CONSTANT integer := 300;
 v_ator uuid; v_c sgtca.campanhas_academicas; v_existe boolean; v_n integer;
BEGIN
 IF p_campanha IS NULL THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 -- 112 (M-2): descobre a campanha SEM trava e confere a permissão antes de travar qualquer linha.
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 v_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF p_aluno IS NULL OR p_marcar IS NULL THEN RAISE EXCEPTION 'VAGA_GARANTIDA_INVALIDA'; END IF;
 IF p_marcar THEN
  -- Marcar trava a campanha: serializa com definir_inscricao_antecipada, com outras marcações (teto) e com as
  -- confirmações (que a leem FOR SHARE). Relida sob a trava; o ciclo não muda, mas se mudasse a permissão é conferida de novo.
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=v_c.id AND legado IS FALSE FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 END IF;
 -- Desmarcar não trava a campanha: a linha da marca basta (a inscrição a lê com FOR KEY SHARE e espera, ou é esperada).
 PERFORM 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=p_aluno FOR UPDATE;
 v_existe := FOUND;
 IF p_marcar THEN
  IF NOT v_existe THEN
   IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,clock_timestamp()) NOT IN ('rascunho','agendada') THEN
    RAISE EXCEPTION 'VAGA_GARANTIDA_FORA_DO_PRAZO'; END IF;
   IF v_c.inscricao_antecipada_em IS NULL THEN RAISE EXCEPTION 'VAGA_GARANTIDA_SEM_DATA'; END IF;
   IF sgtca._aluno_da_campanha_111(p_aluno,v_c.id) IS NOT TRUE THEN RAISE EXCEPTION 'VAGA_GARANTIDA_ALUNO_INVALIDO'; END IF;
   IF (SELECT count(*) FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id) >= c_teto THEN RAISE EXCEPTION 'VAGA_GARANTIDA_LIMITE'; END IF;
   INSERT INTO sgtca.vagas_garantidas(id_campanha,id_aluno) VALUES(v_c.id,p_aluno);
   SELECT count(*) INTO v_n FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id;
   -- Sem nome e sem id do aluno: só a campanha e quantos marcados ela passou a ter.
   PERFORM sgtca._registrar_evento(v_ator,'campanha.vaga_garantida_marcada','campanha',v_c.id,jsonb_build_object('alunos_marcados',v_n));
  END IF;
 ELSIF v_existe THEN
  DELETE FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=p_aluno;
  SELECT count(*) INTO v_n FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.vaga_garantida_desmarcada','campanha',v_c.id,jsonb_build_object('alunos_marcados',v_n));
 END IF;
 RETURN sgtca._vagas_garantidas_json_111(v_c.id) || jsonb_build_object('alterou',(p_marcar <> v_existe));
END $$;

-- M-2 + M-3: permissão antes da trava; depois da abertura geral, só apagar ou recuar a data.
CREATE OR REPLACE FUNCTION sgtca.definir_inscricao_antecipada(p_campanha uuid, p_data timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_abre timestamptz;
BEGIN
 IF p_campanha IS NULL THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 v_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 -- Trava a campanha só agora (serializa com marcar e com as confirmações) e relê.
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=v_c.id AND legado IS FALSE FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,clock_timestamp()) IN ('rascunho','agendada') THEN
  -- Antes da abertura geral (regra da 111): havendo aluno marcado, a data existe.
  IF p_data IS NULL AND EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id) THEN
   RAISE EXCEPTION 'ANTECIPADA_OBRIGATORIA'; END IF;
 ELSIF p_data IS NOT NULL AND (v_c.inscricao_antecipada_em IS NULL OR p_data > v_c.inscricao_antecipada_em) THEN
  -- 112 (M-3): depois da abertura geral, a janela antecipada já passou: só apagar a data ou trazê-la para antes, para
  -- destravar a correção da abertura geral (que precisa ficar depois dela). Criar ou adiar não faz sentido.
  RAISE EXCEPTION 'VAGA_GARANTIDA_FORA_DO_PRAZO';
 END IF;
 -- Em rascunho do assistente, a abertura prevista fica no rascunho (085).
 v_abre := COALESCE(v_c.abre_em,(SELECT r.abre_em FROM sgtca.rascunhos_campanha r WHERE r.id_campanha=v_c.id));
 IF p_data IS NOT NULL AND v_abre IS NOT NULL AND p_data >= v_abre THEN RAISE EXCEPTION 'ANTECIPADA_DEPOIS_DA_ABERTURA'; END IF;
 IF p_data IS DISTINCT FROM v_c.inscricao_antecipada_em THEN
  UPDATE sgtca.campanhas_academicas SET inscricao_antecipada_em=p_data, atualizada_em=clock_timestamp() WHERE id=v_c.id;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_antecipada_definida','campanha',v_c.id,
   jsonb_build_object('definida',p_data IS NOT NULL));
 END IF;
 RETURN sgtca._vagas_garantidas_json_111(v_c.id);
END $$;

-- ---------------------------------------------------------------- M-1: abertura ao vivo numa passada só
-- Mesmo resultado da 111 (corpo da 089 + por_etapa + data antecipada). Muda só o plano:
--  * as ofertas são lidas uma vez (o CTE "o" serve à lista, aos totais e aos subtotais por etapa);
--  * os alunos elegíveis são calculados uma vez (CTE "alu") e dão os totais E os subtotais; a regra é a da 065
--    (_elegiveis_campanha_065: turma, etapa e unidade ativas, ciclo da campanha, vínculo vigente não legado, conta ativa,
--    "campanhas.inscrever"; o vínculo escolhido é o de menor nome de turma). A permissão é conferida depois de escolher o
--    vínculo, uma vez por aluno: ela depende só do aluno e da campanha, então o conjunto é o mesmo.
CREATE OR REPLACE FUNCTION sgtca.consultar_abertura_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_minutos CONSTANT integer := 12;
 v_c sgtca.campanhas_academicas; v_agora timestamptz; v_minuto timestamptz;
 v_ofertas jsonb; v_por_minuto jsonb; v_totais jsonb; v_elegiveis integer; v_sem integer; v_por_etapa jsonb;
BEGIN
 -- Mesma porta da 065: nega campanha nula, inexistente, legada ou sem "campanhas.gerenciar" (inclui NULL → negado).
 v_c:=sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_agora:=clock_timestamp();
 v_minuto:=date_trunc('minute',v_agora);

 WITH o AS MATERIALIZED (
  SELECT o.id,o.id_etapa,o.nome_professor_exibicao,e.nome AS etapa,o.capacidade,o.ocupadas,
   (p.ativo IS TRUE AND sgtca._possui_permissao(o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE) AS visivel,
   (SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') AS ultima_em
  FROM sgtca.ofertas_orientacao o
   JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
   JOIN public.usuarios p ON p.id=o.id_professor
  WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE),
 alu AS MATERIALIZED (
  SELECT DISTINCT ON (vat.id_aluno) vat.id_aluno,t.id_etapa
  FROM sgtca.vinculos_alunos_turmas vat
   JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
   JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
   JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
   JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
   JOIN public.usuarios u ON u.id=vat.id_aluno AND u.ativo IS TRUE
  WHERE t.id_ciclo=v_c.id_ciclo AND vat.legado IS FALSE AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
  ORDER BY vat.id_aluno,t.nome),
 ale AS (
  SELECT a.id_etapa,count(*) AS elegiveis,count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
    WHERE i.id_campanha=v_c.id AND i.id_aluno=a.id_aluno AND i.estado='confirmada')) AS sem_inscricao
  FROM alu a
  WHERE sgtca._possui_permissao(a.id_aluno,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
  GROUP BY a.id_etapa),
 ofe AS (
  SELECT o.id_etapa,count(*) AS ofertas,sum(o.capacidade) AS capacidade,sum(o.ocupadas) AS ocupadas,
   sum(GREATEST(o.capacidade-o.ocupadas,0)) AS vagas_restantes,count(*) FILTER (WHERE o.ocupadas>=o.capacidade) AS esgotadas
  FROM o WHERE o.visivel GROUP BY o.id_etapa)
 SELECT
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'professor',o.nome_professor_exibicao,'etapa',o.etapa,
    'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',GREATEST(o.capacidade-o.ocupadas,0),'visivel',o.visivel,
    'ultima_em',o.ultima_em,'esgotou_em',CASE WHEN o.ocupadas>=o.capacidade THEN o.ultima_em END)
    ORDER BY o.nome_professor_exibicao,o.etapa,o.id),'[]'::jsonb) FROM o),
  (SELECT jsonb_build_object('ofertas',count(*) FILTER (WHERE o.visivel),
    'capacidade',COALESCE(sum(o.capacidade) FILTER (WHERE o.visivel),0),
    'ocupadas',COALESCE(sum(o.ocupadas) FILTER (WHERE o.visivel),0),
    'vagas_restantes',COALESCE(sum(GREATEST(o.capacidade-o.ocupadas,0)) FILTER (WHERE o.visivel),0),
    'ofertas_esgotadas',count(*) FILTER (WHERE o.visivel AND o.ocupadas>=o.capacidade)) FROM o),
  (SELECT COALESCE(sum(a.elegiveis),0) FROM ale a),
  (SELECT COALESCE(sum(a.sem_inscricao),0) FROM ale a),
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,
    'ofertas',COALESCE(f.ofertas,0),'capacidade',COALESCE(f.capacidade,0),'ocupadas',COALESCE(f.ocupadas,0),
    'vagas_restantes',COALESCE(f.vagas_restantes,0),'ofertas_esgotadas',COALESCE(f.esgotadas,0),
    'elegiveis',COALESCE(a.elegiveis,0),'sem_inscricao',COALESCE(a.sem_inscricao,0))
    ORDER BY e.nome,e.id),'[]'::jsonb)
   FROM ofe f FULL JOIN ale a ON a.id_etapa=f.id_etapa
    JOIN sgtca.etapas_academicas e ON e.id=COALESCE(f.id_etapa,a.id_etapa))
 INTO v_ofertas,v_totais,v_elegiveis,v_sem,v_por_etapa;

 -- Por minuto: inscrições FEITAS no minuto (confirmada_em), mesmo as canceladas depois. Minuto no horário do servidor.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('minuto',m.minuto,'inscricoes',
   (SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.confirmada_em>=m.minuto AND i.confirmada_em<m.minuto+interval '1 minute'))
   ORDER BY m.minuto),'[]'::jsonb)
 INTO v_por_minuto FROM generate_series(v_minuto-(c_minutos-1)*interval '1 minute',v_minuto,interval '1 minute') AS m(minuto);

 RETURN jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,
  'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
  'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
  -- 111: janela antecipada (só a data; nenhum aluno é identificado aqui).
  'inscricao_antecipada_em',v_c.inscricao_antecipada_em,
  'totais',v_totais||jsonb_build_object('elegiveis',v_elegiveis,'sem_inscricao',v_sem,
   'inscritos',(SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.estado='confirmada'),
   'ultima_em',(SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id)),
  'por_minuto',v_por_minuto,'ofertas',v_ofertas,'por_etapa',v_por_etapa);
END $$;

-- ---------------------------------------------------------------- M-5: "Meus dados" sem a marca
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_antes_112;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c_frase_111 CONSTANT text := ' As campanhas em que você tem vaga garantida aparecem em vagas_garantidas.';
 v jsonb; v_obs text;
BEGIN
 v := sgtca._exportar_meus_dados_antes_112();     -- exige o ator, monta o arquivo (069 ... 111) e registra a exportação
 -- Decisão do dono (23/11): só a coordenação vê a marca. Tira a chave da 111 e a frase que ela pôs na observação.
 IF v ? 'vagas_garantidas' THEN
  v_obs := v->>'observacao';
  IF v_obs IS NOT NULL AND right(v_obs,char_length(c_frase_111)) = c_frase_111 THEN
   v_obs := left(v_obs,char_length(v_obs)-char_length(c_frase_111));
  END IF;
  v := (v - 'vagas_garantidas') || jsonb_build_object('observacao',v_obs);
 END IF;
 RETURN v;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._vagas_garantidas_json_111(uuid)','sgtca.marcar_vaga_garantida(uuid,uuid,boolean)',
  'sgtca.definir_inscricao_antecipada(uuid,timestamptz)','sgtca.consultar_abertura_campanha(uuid)',
  'sgtca._exportar_meus_dados_antes_112()','sgtca.exportar_meus_dados()'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.marcar_vaga_garantida(uuid,uuid,boolean), sgtca.definir_inscricao_antecipada(uuid,timestamptz),
 sgtca.consultar_abertura_campanha(uuid), sgtca.exportar_meus_dados() TO sgtca_api;

-- Conferência final: SECURITY DEFINER, search_path fixo, dono sgtca_owner; RPCs só para a API; auxiliares e a renomeada fechadas.
DO $$ DECLARE r text; f text; v pg_proc%ROWTYPE; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._vagas_garantidas_json_111(uuid)','sgtca._exportar_meus_dados_antes_112()',
  'sgtca.marcar_vaga_garantida(uuid,uuid,boolean)','sgtca.definir_inscricao_antecipada(uuid,timestamptz)',
  'sgtca.consultar_abertura_campanha(uuid)','sgtca.exportar_meus_dados()'] LOOP
  SELECT * INTO v FROM pg_proc WHERE oid=f::regprocedure;
  IF pg_get_userbyid(v.proowner)<>'sgtca_owner' OR v.prosecdef IS NOT TRUE
   OR NOT (v.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) THEN RAISE EXCEPTION 'REVISAO_112_DEFINICAO: %', f; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'REVISAO_112_PRIVILEGIO_INDEVIDO: % %', r, f; END IF;
  END LOOP;
  IF has_function_privilege('sgtca_api',f,'EXECUTE') <> (f NOT LIKE 'sgtca.\_%') THEN RAISE EXCEPTION 'REVISAO_112_PRIVILEGIO_API: %', f; END IF;
 END LOOP;
 -- a exportação nova embrulha a da 111, que embrulha a da 104 (cadeia descrita no cabeçalho)
 IF position('_exportar_meus_dados_antes_112()' in (SELECT prosrc FROM pg_proc WHERE oid='sgtca.exportar_meus_dados()'::regprocedure))=0
  OR position('_exportar_meus_dados_antes_111()' in (SELECT prosrc FROM pg_proc WHERE oid='sgtca._exportar_meus_dados_antes_112()'::regprocedure))=0 THEN
  RAISE EXCEPTION 'REVISAO_112_CADEIA_LGPD';
 END IF;
END $$;

COMMIT;
