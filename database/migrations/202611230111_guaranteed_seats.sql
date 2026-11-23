-- F4-P (reforma METIS, decisão do dono de 23/11/2026): vagas garantidas com janela de inscrição antecipada.
-- Desenho:
--  * alguns alunos não competem pelas vagas (ex.: alunos com autismo). A coordenação os marca na campanha com a marca
--    "vaga garantida" e eles escolhem o orientador numa janela antecipada, antes da abertura geral das inscrições.
--  * O MOTIVO NUNCA É REGISTRADO (dado de saúde, sensível pela LGPD). sgtca.vagas_garantidas guarda só campanha, aluno e
--    quando foi marcada; não há coluna de motivo nem de texto livre em lugar nenhum (tabela, RPC, auditoria).
--  * quem marca: "campanhas.gerenciar" na campanha (a mesma permissão de gerenciar a campanha). Só alunos elegíveis na
--    campanha (turma elegível, vínculo vigente, conta de aluno ativa com "campanhas.inscrever"). Marcar exige a data da
--    inscrição antecipada já definida e a campanha ainda antes da abertura geral (rascunho ou agendada); desmarcar vale
--    sempre (minimização). Invariante: havendo aluno marcado, a data existe (não pode ser apagada com marcados).
--  * data: sgtca.campanhas_academicas.inscricao_antecipada_em, anterior a abre_em (CHECK chk_campanha_antecipada_111).
--    Definida pela coordenação (definir_inscricao_antecipada, aba Inscrições) ou no passo 4 do assistente (salvar).
--  * inscrição: a MESMA função de sempre, sgtca.inscrever_em_campanha (081), com o mesmo corpo (fila de chegada por
--    oferta, trava do orientador com espera, lock_timeout 1 s, idempotência, só ofertas da etapa do aluno, capacidade,
--    auditoria). Muda uma coisa: para o aluno marcado, a "abertura" que vale é a da janela antecipada
--    (_abre_em_aluno_111). A marca é lida com FOR KEY SHARE, para desmarcar não cruzar com uma confirmação em curso.
--    A vaga ocupada conta na capacidade da oferta, como qualquer outra.
--  * leituras do aluno (listar_campanhas, consultar_campanha, consultar_vagas_campanha): mesmo corpo (011/077), com a
--    abertura do próprio aluno. O aluno marcado vê só que a inscrição DELE abre na data antecipada, sem explicação e
--    sem campo novo; os outros alunos e o orientador não veem diferença nenhuma. A coordenação vê a abertura geral.
--  * onde a coordenação vê a marca: listar_vagas_garantidas (aba Inscrições da campanha) e o relatório de inscrições
--    (relatorio_inscricoes_lista_campanha, campo vaga_garantida). Nenhuma leitura de orientador ou de aluno a expõe.
--  * auditoria: campanha.vaga_garantida_marcada / campanha.vaga_garantida_desmarcada / campanha.inscricao_antecipada_definida,
--    recurso = campanha. SEM nome e SEM id do aluno nos metadados (só quantos marcados a campanha tem): o vínculo
--    "aluno -> vaga garantida" não fica na trilha, que sobrevive à exclusão da conta.
--  * abertura ao vivo (089): mesmo corpo + subtotais por etapa educacional (por_etapa) e a data da janela antecipada.
--  * assistente (085/110): _assistente_json_085, assistente_campanha_salvar e assistente_campanha_abrir ganham outro nome
--    (_..._antes_111) e são envolvidas por funções com o mesmo nome, assinatura, dono e permissões. A chave nova de
--    salvar é inscricao_antecipada_em; a revisão ganha a pendência "antecipada" (data igual ou depois da abertura).
--  * LGPD: exportar_meus_dados() passa a trazer "vaga garantida nesta campanha" (vagas_garantidas) e
--    painel_excluir_conta() passa a apagar as marcas. As vigentes NÃO são editadas: ganham outro nome e são envolvidas:
--      exportar_meus_dados()      vigente = a da 104 -> _exportar_meus_dados_antes_111
--      painel_excluir_conta(...)  vigente = a da 104 -> _painel_excluir_conta_antes_111
--    Cadeia da exportação depois desta migração:
--      exportar_meus_dados (111) -> _antes_111 (= 104) -> _antes_104 (= 088) -> _antes_088 (= 080) -> _079 -> _074 -> _069.
--    Cadeia da exclusão:
--      painel_excluir_conta (111) -> _antes_111 (= 104) -> _antes_104 (= 088) -> _antes_088 (= 080) -> _074 -> _071.
--    Quem envolver estas funções depois (112 em diante) renomeia a vigente para _antes_1NN e confere que _antes_111 existe.
--  * _possui_permissao NÃO é redefinida (o trecho de banca.gerenciar da 098/099 fica como está).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._ator_configurado()') IS NULL
 OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._campanha_aluno_elegivel(uuid,uuid,uuid,timestamptz)') IS NULL
 OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL
 OR to_regprocedure('sgtca._exigir_gestao_campanha_065(uuid,boolean)') IS NULL
 OR to_regprocedure('sgtca._exigir_texto_busca_082(text,integer)') IS NULL
 OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
 OR to_regprocedure('sgtca.inscrever_em_campanha(uuid,uuid,uuid)') IS NULL
 OR to_regprocedure('sgtca.consultar_abertura_campanha(uuid)') IS NULL
 OR to_regprocedure('sgtca.relatorio_inscricoes_lista_campanha(uuid)') IS NULL
 OR to_regprocedure('sgtca._vagas_etapa_110(jsonb,uuid)') IS NULL               -- 110 aplicada
 OR to_regprocedure('sgtca._assistente_json_085(uuid)') IS NULL
 OR to_regprocedure('sgtca.assistente_campanha_salvar(uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca.assistente_campanha_abrir(uuid)') IS NULL
 OR to_regprocedure('sgtca._exigir_rascunho_085(uuid)') IS NULL
 OR to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca.painel_excluir_conta(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_104()') IS NULL          -- a vigente é a envoltória da 104 ...
 OR to_regprocedure('sgtca._painel_excluir_conta_antes_104(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_111()') IS NOT NULL      -- ... e esta migração ainda não rodou
 OR to_regprocedure('sgtca._painel_excluir_conta_antes_111(text,uuid,text)') IS NOT NULL
 OR to_regclass('sgtca.vagas_garantidas') IS NOT NULL
 OR to_regclass('sgtca.rascunhos_campanha') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- dados
ALTER TABLE sgtca.campanhas_academicas ADD COLUMN inscricao_antecipada_em timestamptz;
ALTER TABLE sgtca.campanhas_academicas ADD CONSTRAINT chk_campanha_antecipada_111
 CHECK (inscricao_antecipada_em IS NULL OR abre_em IS NULL OR inscricao_antecipada_em < abre_em);
COMMENT ON COLUMN sgtca.campanhas_academicas.inscricao_antecipada_em IS
 '111: abertura da janela antecipada, só para os alunos com vaga garantida (sgtca.vagas_garantidas). Anterior a abre_em.';

-- Só a marca. Nenhum motivo, nenhum texto livre (decisão do dono: o motivo é dado de saúde e não é registrado).
CREATE TABLE sgtca.vagas_garantidas (
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 marcada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT pk_vagas_garantidas PRIMARY KEY (id_campanha, id_aluno)
);
CREATE INDEX idx_vagas_garantidas_aluno_111 ON sgtca.vagas_garantidas(id_aluno);
ALTER TABLE sgtca.vagas_garantidas OWNER TO sgtca_owner;
ALTER TABLE sgtca.vagas_garantidas ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.vagas_garantidas FORCE ROW LEVEL SECURITY;
CREATE POLICY vagas_garantidas_owner ON sgtca.vagas_garantidas FOR ALL TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.vagas_garantidas FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
COMMENT ON TABLE sgtca.vagas_garantidas IS
 '111: aluno com vaga garantida na campanha (inscrição na janela antecipada). Só a marca, sem motivo. Vista só pela coordenação.';

-- ---------------------------------------------------------------- auxiliares (fechadas para todos os papéis)
-- Abertura que vale para este ator nesta campanha: a da janela antecipada, se ele tem vaga garantida; senão, a geral.
CREATE FUNCTION sgtca._abre_em_aluno_111(p_ator uuid, p_campanha uuid, p_abre_em timestamptz, p_antecipada timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN p_ator IS NOT NULL AND p_antecipada IS NOT NULL AND p_abre_em IS NOT NULL AND p_antecipada < p_abre_em
   AND EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_campanha AND g.id_aluno=p_ator)
  THEN p_antecipada ELSE p_abre_em END
$$;

-- Aluno elegível na campanha, em qualquer estado dela (a marca pode ser feita ainda em rascunho): conta de aluno ativa,
-- "campanhas.inscrever" na campanha e vínculo vigente numa turma elegível (as mesmas junções da 011/065).
CREATE FUNCTION sgtca._aluno_da_campanha_111(p_aluno uuid, p_campanha uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.usuarios u
   JOIN sgtca.vinculos_alunos_turmas vat ON vat.id_aluno=u.id AND vat.legado IS FALSE
    AND vat.inicio_em<=clock_timestamp() AND (vat.fim_em IS NULL OR vat.fim_em>clock_timestamp())
   JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
   JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
   JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
   JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
   JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo AND c.legado IS FALSE
  WHERE u.id=p_aluno AND u.ativo IS TRUE AND u.funcao::text='aluno'
   AND sgtca._possui_permissao(u.id,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE)
$$;

-- Lista da coordenação (sem guarda: quem chama já autorizou). Turma e etapa pelo vínculo vigente numa turma elegível.
CREATE FUNCTION sgtca._vagas_garantidas_json_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_agora timestamptz := clock_timestamp(); v_estado text; v_alunos jsonb;
BEGIN
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 v_estado := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora);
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
  'pode_marcar',(v_estado IN ('rascunho','agendada') AND v_c.inscricao_antecipada_em IS NOT NULL),
  'pode_definir_data',(v_estado IN ('rascunho','agendada')),
  'alunos',v_alunos);
END $$;

-- ---------------------------------------------------------------- RPCs da coordenação (só sgtca_api)
CREATE FUNCTION sgtca.listar_vagas_garantidas(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas;
BEGIN
 -- Mesma porta da 065: ator do token, campanha não legada e "campanhas.gerenciar" (NULL -> negado).
 v_c := sgtca._exigir_gestao_campanha_065(p_campanha,false);
 RETURN sgtca._vagas_garantidas_json_111(v_c.id);
END $$;

CREATE FUNCTION sgtca.marcar_vaga_garantida(p_campanha uuid, p_aluno uuid, p_marcar boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c_teto CONSTANT integer := 300;
 v_ator uuid; v_c sgtca.campanhas_academicas; v_existe boolean; v_n integer;
BEGIN
 IF p_campanha IS NULL THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 -- Trava a campanha: serializa com definir_inscricao_antecipada e com as confirmações (que a leem FOR SHARE).
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE FOR UPDATE;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 v_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF p_aluno IS NULL OR p_marcar IS NULL THEN RAISE EXCEPTION 'VAGA_GARANTIDA_INVALIDA'; END IF;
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

CREATE FUNCTION sgtca.definir_inscricao_antecipada(p_campanha uuid, p_data timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_abre timestamptz;
BEGIN
 IF p_campanha IS NULL THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE FOR UPDATE;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 v_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,clock_timestamp()) NOT IN ('rascunho','agendada') THEN
  RAISE EXCEPTION 'VAGA_GARANTIDA_FORA_DO_PRAZO'; END IF;
 IF p_data IS NULL AND EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id) THEN
  RAISE EXCEPTION 'ANTECIPADA_OBRIGATORIA'; END IF;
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

-- Busca do seletor (metis-picker.js): alunos elegíveis na campanha que ainda não têm a marca. Mesma guarda de marcar.
CREATE FUNCTION sgtca.buscar_alunos_vaga_garantida(p_campanha uuid, p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c_teto CONSTANT integer := 20;
 v_q text; v_c sgtca.campanhas_academicas; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 v_c := sgtca._exigir_gestao_campanha_065(p_campanha,false);
 FOR r IN SELECT x.* FROM (
   SELECT DISTINCT ON (u.id) u.id,u.nome,t.nome AS turma,e.nome AS etapa,sgtca._texto_busca_082(u.nome) AS chave
   FROM public.usuarios u
    JOIN sgtca.vinculos_alunos_turmas vat ON vat.id_aluno=u.id AND vat.legado IS FALSE
     AND vat.inicio_em<=clock_timestamp() AND (vat.fim_em IS NULL OR vat.fim_em>clock_timestamp())
    JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE AND t.id_ciclo=v_c.id_ciclo
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
   WHERE u.ativo IS TRUE AND u.funcao::text='aluno' AND strpos(sgtca._texto_busca_082(u.nome),v_q)>0
    AND NOT EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=u.id)
   ORDER BY u.id,vat.inicio_em DESC,vat.id) x
  ORDER BY starts_with(x.chave,v_q) DESC,x.chave,x.id LOOP
  CONTINUE WHEN sgtca._aluno_da_campanha_111(r.id,v_c.id) IS NOT TRUE;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,'detalhe',concat_ws(' · ',r.turma,r.etapa)));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

-- ---------------------------------------------------------------- inscrição (corpo da 081 + abertura do próprio aluno)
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
 -- 111: a marca de vaga garantida (se houver) fica presa até o COMMIT: desmarcar espera esta confirmação terminar.
 PERFORM 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=v_c.id AND g.id_aluno=v_ator FOR KEY SHARE;
 v_agora:=clock_timestamp();
 PERFORM sgtca.exigir_permissao('campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 IF sgtca._possui_permissao(v_ator,'projeto.proprio.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE THEN RAISE EXCEPTION 'PROJETO_NAO_AUTORIZADO';END IF;
 -- 111: para o aluno com vaga garantida, a abertura que vale é a da janela antecipada; para os demais, a geral.
 IF sgtca._campanha_estado_efetivo(v_c.estado,sgtca._abre_em_aluno_111(v_ator,v_c.id,v_c.abre_em,v_c.inscricao_antecipada_em),v_c.encerra_em,v_agora) IS DISTINCT FROM 'aberta' THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_FECHADA';END IF;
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
 -- contexto do aluno, campanha, marca) vira o "ocupado" de sempre. O bloco desfaz tudo o que foi feito nele: nada registrado.
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
END $$;

-- ---------------------------------------------------------------- leituras do aluno (corpos da 011/077 + abertura do aluno)
CREATE OR REPLACE FUNCTION sgtca.listar_campanhas()
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_agora TIMESTAMPTZ; v_resultado JSONB;
BEGIN
    v_ator:=sgtca.exigir_ator();
    v_agora:=clock_timestamp();
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',c.id,'id_ciclo',c.id_ciclo,'codigo',c.codigo,'nome',c.nome,
        'estado',sgtca._campanha_estado_efetivo(c.estado,sgtca._abre_em_aluno_111(v_ator,c.id,c.abre_em,c.inscricao_antecipada_em),c.encerra_em,v_agora),
        'abre_em',sgtca._abre_em_aluno_111(v_ator,c.id,c.abre_em,c.inscricao_antecipada_em),'encerra_em',c.encerra_em,'agora_servidor',v_agora,
        'acoes',jsonb_build_object('consultar',true,
            'gerenciar',sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]),
            'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]))
        ) ORDER BY c.abre_em DESC NULLS LAST,c.codigo),'[]'::jsonb) INTO v_resultado
    FROM sgtca.campanhas_academicas c WHERE c.legado IS FALSE AND (
        sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
        OR (sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE
            AND sgtca._campanha_aluno_elegivel(v_ator,c.id,NULL,v_agora) IS TRUE)
    );
    RETURN jsonb_build_object('agora_servidor',v_agora,'campanhas',v_resultado);
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ;
    v_elegivel BOOLEAN; v_gerencia BOOLEAN; v_pode_inscrever BOOLEAN; v_inscricao JSONB; v_ofertas JSONB; v_abre TIMESTAMPTZ;
BEGIN
    IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
    v_ator:=sgtca.exigir_ator();
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_agora:=clock_timestamp();
    -- 111: abertura deste ator (a antecipada, só para quem tem vaga garantida).
    v_abre:=sgtca._abre_em_aluno_111(v_ator,v_c.id,v_c.abre_em,v_c.inscricao_antecipada_em);
    v_gerencia:=sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_pode_inscrever:=sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_elegivel:=sgtca._campanha_aluno_elegivel(v_ator,v_c.id,NULL,v_agora);
    IF v_gerencia IS NOT TRUE AND (v_pode_inscrever IS NOT TRUE OR v_elegivel IS NOT TRUE) THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    SELECT to_jsonb(x) INTO v_inscricao FROM (
        SELECT i.id,i.id_oferta,i.estado,i.confirmada_em,
          (SELECT p.id FROM public.projetos_tca p WHERE p.id_inscricao_campanha=i.id
           AND sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p.id) IS TRUE) AS id_projeto
        FROM sgtca.inscricoes_campanhas i
        WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator
        -- 058: com reinscrição pode haver uma cancelada e uma confirmada; mostra a confirmada (ou a mais recente).
        ORDER BY (i.estado='confirmada') DESC,i.confirmada_em DESC,i.id LIMIT 1
    ) x;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',o.id,'id_etapa',o.id_etapa,'id_professor',o.id_professor,
        'nome_professor',o.nome_professor_exibicao,'area_interesse',o.area_interesse,
        'capacidade',o.capacidade,'vagas_restantes',o.capacidade-o.ocupadas,
        -- 077: apresentação pública cadastrada pela coordenação (074). Só a foto aprovada tem versão.
        'linha_interesse',po.linha_interesse,
        'foto_versao',CASE WHEN fo.id IS NULL THEN NULL ELSE left(fo.sha256,16) END
        ) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
    LEFT JOIN sgtca.perfis_orientadores po ON po.id_professor=o.id_professor
    LEFT JOIN sgtca.fotos_orientadores fo ON fo.id_professor=o.id_professor AND fo.estado='aprovada'
    WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE
        AND sgtca._possui_permissao(p.id,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
        AND (v_gerencia IS TRUE OR sgtca._campanha_aluno_elegivel(v_ator,v_c.id,o.id_etapa,v_agora) IS TRUE);
    RETURN jsonb_build_object('id',v_c.id,'nome',v_c.nome,
        'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_abre,v_c.encerra_em,v_agora),
        'abre_em',v_abre,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
        'elegivel',v_elegivel,'inscricao',v_inscricao,'ofertas',v_ofertas,
        'acoes',jsonb_build_object(
            'inscrever',v_pode_inscrever AND v_elegivel AND v_inscricao IS NULL
                AND sgtca._campanha_estado_efetivo(v_c.estado,v_abre,v_c.encerra_em,v_agora)='aberta',
            'gerenciar',v_gerencia,
            'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_vagas_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ;
    v_elegivel BOOLEAN; v_gerencia BOOLEAN; v_pode_inscrever BOOLEAN; v_inscricao TEXT; v_ofertas JSONB; v_abre TIMESTAMPTZ;
BEGIN
    IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
    v_ator:=sgtca.exigir_ator();
    SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
    v_agora:=clock_timestamp();
    v_abre:=sgtca._abre_em_aluno_111(v_ator,v_c.id,v_c.abre_em,v_c.inscricao_antecipada_em);
    v_gerencia:=sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_pode_inscrever:=sgtca._possui_permissao(v_ator,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
    v_elegivel:=sgtca._campanha_aluno_elegivel(v_ator,v_c.id,NULL,v_agora);
    IF v_gerencia IS NOT TRUE AND (v_pode_inscrever IS NOT TRUE OR v_elegivel IS NOT TRUE) THEN
        RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
    END IF;
    -- Só o estado da própria inscrição (a mesma que consultar_campanha mostraria), para outra aba perceber a confirmação.
    SELECT i.estado INTO v_inscricao FROM sgtca.inscricoes_campanhas i
     WHERE i.id_campanha=v_c.id AND i.id_aluno=v_ator
     ORDER BY (i.estado='confirmada') DESC,i.confirmada_em DESC,i.id LIMIT 1;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',o.id,'capacidade',o.capacidade,'vagas_restantes',o.capacidade-o.ocupadas
        ) ORDER BY o.id),'[]'::jsonb) INTO v_ofertas
    FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
    WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE
        AND sgtca._possui_permissao(p.id,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
        AND (v_gerencia IS TRUE OR sgtca._campanha_aluno_elegivel(v_ator,v_c.id,o.id_etapa,v_agora) IS TRUE);
    RETURN jsonb_build_object('id',v_c.id,
        'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_abre,v_c.encerra_em,v_agora),
        'abre_em',v_abre,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
        'inscricao_estado',v_inscricao,'ofertas',v_ofertas);
END $$;

-- ---------------------------------------------------------------- abertura ao vivo (corpo da 089 + por etapa + janela antecipada)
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

 WITH o AS (
  SELECT o.id,o.nome_professor_exibicao,e.nome AS etapa,o.capacidade,o.ocupadas,
   (p.ativo IS TRUE AND sgtca._possui_permissao(o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE) AS visivel,
   (SELECT max(i.confirmada_em) FROM sgtca.inscricoes_campanhas i WHERE i.id_oferta=o.id AND i.estado='confirmada') AS ultima_em
  FROM sgtca.ofertas_orientacao o
   JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
   JOIN public.usuarios p ON p.id=o.id_professor
  WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'professor',o.nome_professor_exibicao,'etapa',o.etapa,
   'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',GREATEST(o.capacidade-o.ocupadas,0),'visivel',o.visivel,
   'ultima_em',o.ultima_em,'esgotou_em',CASE WHEN o.ocupadas>=o.capacidade THEN o.ultima_em END)
   ORDER BY o.nome_professor_exibicao,o.etapa,o.id),'[]'::jsonb),
  jsonb_build_object('ofertas',count(*) FILTER (WHERE o.visivel),
   'capacidade',COALESCE(sum(o.capacidade) FILTER (WHERE o.visivel),0),
   'ocupadas',COALESCE(sum(o.ocupadas) FILTER (WHERE o.visivel),0),
   'vagas_restantes',COALESCE(sum(GREATEST(o.capacidade-o.ocupadas,0)) FILTER (WHERE o.visivel),0),
   'ofertas_esgotadas',count(*) FILTER (WHERE o.visivel AND o.ocupadas>=o.capacidade))
 INTO v_ofertas,v_totais FROM o;

 -- Por minuto: inscrições FEITAS no minuto (confirmada_em), mesmo as canceladas depois. Minuto no horário do servidor.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('minuto',m.minuto,'inscricoes',
   (SELECT count(*) FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=v_c.id AND i.confirmada_em>=m.minuto AND i.confirmada_em<m.minuto+interval '1 minute'))
   ORDER BY m.minuto),'[]'::jsonb)
 INTO v_por_minuto FROM generate_series(v_minuto-(c_minutos-1)*interval '1 minute',v_minuto,interval '1 minute') AS m(minuto);

 SELECT count(*),count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
   WHERE i.id_campanha=v_c.id AND i.id_aluno=g.id_aluno AND i.estado='confirmada'))
 INTO v_elegiveis,v_sem FROM sgtca._elegiveis_campanha_065(v_c.id) g;

 -- 111: subtotais por etapa educacional. Com duas etapas, a sobra de uma não cobre a falta da outra (um aluno só
 -- ocupa vaga da etapa da turma dele). Vagas: as das ofertas visíveis da etapa. Alunos: a regra da 065, com a etapa
 -- da turma (o mesmo vínculo que _elegiveis_campanha_065 escolhe: o de menor nome de turma).
 WITH ofe AS (
  SELECT o.id_etapa,count(*) AS ofertas,sum(o.capacidade) AS capacidade,sum(o.ocupadas) AS ocupadas,
   sum(GREATEST(o.capacidade-o.ocupadas,0)) AS vagas_restantes,count(*) FILTER (WHERE o.ocupadas>=o.capacidade) AS esgotadas
  FROM sgtca.ofertas_orientacao o JOIN public.usuarios p ON p.id=o.id_professor AND p.ativo IS TRUE
  WHERE o.id_campanha=v_c.id AND o.ativa IS TRUE
   AND sgtca._possui_permissao(o.id_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
  GROUP BY o.id_etapa),
 alu AS (
  SELECT DISTINCT ON (vat.id_aluno) vat.id_aluno,t.id_etapa
  FROM sgtca.vinculos_alunos_turmas vat
   JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
   JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
   JOIN sgtca.unidades_academicas un ON un.id=e.id_unidade AND un.ativa IS TRUE
   JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=v_c.id
   JOIN public.usuarios u ON u.id=vat.id_aluno AND u.ativo IS TRUE
  WHERE t.id_ciclo=v_c.id_ciclo AND vat.legado IS FALSE AND vat.inicio_em<=v_agora AND (vat.fim_em IS NULL OR vat.fim_em>v_agora)
   AND sgtca._possui_permissao(vat.id_aluno,'campanhas.inscrever',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE
  ORDER BY vat.id_aluno,t.nome),
 ale AS (
  SELECT a.id_etapa,count(*) AS elegiveis,count(*) FILTER (WHERE NOT EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas i
    WHERE i.id_campanha=v_c.id AND i.id_aluno=a.id_aluno AND i.estado='confirmada')) AS sem_inscricao
  FROM alu a GROUP BY a.id_etapa)
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,
   'ofertas',COALESCE(f.ofertas,0),'capacidade',COALESCE(f.capacidade,0),'ocupadas',COALESCE(f.ocupadas,0),
   'vagas_restantes',COALESCE(f.vagas_restantes,0),'ofertas_esgotadas',COALESCE(f.esgotadas,0),
   'elegiveis',COALESCE(a.elegiveis,0),'sem_inscricao',COALESCE(a.sem_inscricao,0))
   ORDER BY e.nome,e.id),'[]'::jsonb)
 INTO v_por_etapa
 FROM ofe f FULL JOIN ale a ON a.id_etapa=f.id_etapa
  JOIN sgtca.etapas_academicas e ON e.id=COALESCE(f.id_etapa,a.id_etapa);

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

-- ---------------------------------------------------------------- relatório de inscrições (corpo da 073 + vaga_garantida)
CREATE OR REPLACE FUNCTION sgtca.relatorio_inscricoes_lista_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 1000;
 c_fuso CONSTANT text := 'America/Sao_Paulo';
 c_formato CONSTANT text := 'DD/MM/YYYY HH24:MI:SS';
 v_c sgtca.campanhas_academicas; v_ator uuid; v_motivo boolean; v_resumo jsonb; v_linhas jsonb;
BEGIN
 -- Mesma porta da 065: nega campanha nula, inexistente, legada ou sem "campanhas.gerenciar" (inclui NULL → negado).
 v_c := sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_ator := sgtca.exigir_ator();
 v_motivo := sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE;

 -- Contagens sobre TODAS as inscrições da campanha (não só as que cabem no teto).
 SELECT jsonb_build_object('total',count(*),
   'confirmadas',count(*) FILTER (WHERE i.estado='confirmada'),
   'canceladas',count(*) FILTER (WHERE i.estado='cancelada'))
  INTO v_resumo FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha;

 WITH todas AS (
  -- Ordem de chegada: horário da confirmação com a precisão do banco (microssegundos); empate exato → id da
  -- inscrição (imutável), mesmo critério da tela de gestão da campanha (009). Canceladas mantêm a sua posição.
  SELECT i.id,i.id_aluno,i.id_oferta,i.estado,i.confirmada_em,i.cancelada_em,i.motivo_cancelamento,
   row_number() OVER (ORDER BY i.confirmada_em,i.id) AS ordem
  FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha),
 lin AS (SELECT * FROM todas ORDER BY ordem LIMIT c_teto)
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
   'ordem',lin.ordem,
   'confirmada_em',lin.confirmada_em,
   -- Texto já no horário de Brasília: a tela e a planilha não dependem do fuso do computador de quem abre.
   'confirmada_em_local',to_char(lin.confirmada_em AT TIME ZONE c_fuso,c_formato),
   'aluno',u.nome,
   'turma',vt.nome,
   'orientador',o.nome_professor_exibicao,
   'etapa',e.nome,
   'estado',lin.estado,
   'cancelada_em',lin.cancelada_em,
   'cancelada_em_local',to_char(lin.cancelada_em AT TIME ZONE c_fuso,c_formato),
   'motivo_cancelamento',CASE WHEN v_motivo THEN lin.motivo_cancelamento END,
   'motivo_restrito',(lin.estado='cancelada' AND NOT v_motivo),
   -- Reinscrição pela coordenação (058): "projeto_novo" cria outra inscrição; aponta a posição da cancelada.
   'substitui_ordem',(SELECT t.ordem FROM sgtca.arquivamentos_projeto a JOIN todas t ON t.id=a.id_inscricao
     WHERE a.acao='nova_inscricao' AND a.id_inscricao_nova=lin.id ORDER BY a.registrado_em DESC,a.id LIMIT 1),
   -- "mesmo_projeto" reativa a própria inscrição (o horário da confirmação original é mantido).
   'reativada_em_local',(SELECT to_char(max(a.registrado_em) AT TIME ZONE c_fuso,c_formato) FROM sgtca.arquivamentos_projeto a
     WHERE a.acao='reativacao' AND a.id_inscricao=lin.id),
   -- 111: o aluno tem vaga garantida nesta campanha (só a marca; a coordenação é a única que lê este relatório).
   'vaga_garantida',EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_id_campanha AND g.id_aluno=lin.id_aluno))
   ORDER BY lin.ordem),'[]'::jsonb)
  INTO v_linhas
 FROM lin
  JOIN public.usuarios u ON u.id=lin.id_aluno
  JOIN sgtca.ofertas_orientacao o ON o.id=lin.id_oferta
  JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
  -- Turma: vínculo com turma elegível na campanha vigente no momento da confirmação (mesma regra da 009).
  LEFT JOIN LATERAL (
   SELECT t.nome FROM sgtca.vinculos_alunos_turmas vat
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=vat.id_turma AND ec.id_campanha=p_id_campanha
    JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma
   WHERE vat.id_aluno=lin.id_aluno AND vat.inicio_em<=lin.confirmada_em AND (vat.fim_em IS NULL OR vat.fim_em>lin.confirmada_em)
   ORDER BY vat.inicio_em DESC,vat.id LIMIT 1) vt ON true;

 PERFORM sgtca._registrar_evento(v_ator,'relatorio.inscricoes_consultado','campanha',p_id_campanha,'{"relatorio":"lista"}'::jsonb);
 RETURN jsonb_build_object(
  'campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'inscricao_antecipada_em',v_c.inscricao_antecipada_em),
  'gerado_em',clock_timestamp(),
  'gerado_em_local',to_char(clock_timestamp() AT TIME ZONE c_fuso,c_formato),
  'fuso',c_fuso,
  'resumo',v_resumo,
  -- 111: quantos alunos com vaga garantida a campanha tem, inscritos ou não (marca da coordenação; nunca o motivo).
  -- Fica fora de "resumo", que continua só com as contagens de inscrições da 073.
  'vagas_garantidas',(SELECT count(*) FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_id_campanha),
  'inscricoes',v_linhas,
  'teto',c_teto,
  'truncado',(v_resumo->>'total')::bigint>c_teto);
END $$;

-- ---------------------------------------------------------------- assistente: passo 4 com a data da janela antecipada
-- As funções vigentes (110) não são editadas: ganham outro nome e passam a ser chamadas pelas novas.
ALTER FUNCTION sgtca._assistente_json_085(uuid) RENAME TO _assistente_json_antes_111;
ALTER FUNCTION sgtca.assistente_campanha_salvar(uuid,jsonb) RENAME TO _assistente_campanha_salvar_antes_111;
ALTER FUNCTION sgtca.assistente_campanha_abrir(uuid) RENAME TO _assistente_campanha_abrir_antes_111;

-- Estado do assistente + inscricoes.inscricao_antecipada_em e inscricoes.vagas_garantidas (quantos marcados);
-- pendência "antecipada" quando a data não fica antes da abertura (ou falta, havendo marcados).
CREATE FUNCTION sgtca._assistente_json_085(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ant timestamptz; v_abre timestamptz; v_n integer;
BEGIN
 v := sgtca._assistente_json_antes_111(p_campanha);
 SELECT c.inscricao_antecipada_em INTO v_ant FROM sgtca.campanhas_academicas c WHERE c.id=p_campanha;
 SELECT r.abre_em INTO v_abre FROM sgtca.rascunhos_campanha r WHERE r.id_campanha=p_campanha;
 SELECT count(*) INTO v_n FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_campanha;
 v := jsonb_set(v,'{inscricoes}',COALESCE(v->'inscricoes','{}'::jsonb)||jsonb_build_object('inscricao_antecipada_em',v_ant,'vagas_garantidas',v_n));
 IF (v_ant IS NOT NULL AND v_abre IS NOT NULL AND v_ant >= v_abre) OR (v_ant IS NULL AND v_n > 0) THEN
  v := jsonb_set(v,'{pendencias}',COALESCE(v->'pendencias','[]'::jsonb)||'"antecipada"'::jsonb);
 END IF;
 RETURN v;
END $$;

-- Salvar aceita a chave nova inscricao_antecipada_em (texto ISO ou null). O resto vai para a função da 110, sem a chave.
CREATE FUNCTION sgtca.assistente_campanha_salvar(p_campanha uuid, p_dados jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_ant timestamptz; v_abre timestamptz;
BEGIN
 IF p_dados IS NULL OR jsonb_typeof(p_dados)<>'object' OR NOT (p_dados ? 'inscricao_antecipada_em') THEN
  RETURN sgtca._assistente_campanha_salvar_antes_111(p_campanha,p_dados);
 END IF;
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 IF jsonb_typeof(p_dados->'inscricao_antecipada_em') NOT IN ('string','null') THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 BEGIN
  v_ant := (p_dados->>'inscricao_antecipada_em')::timestamptz;
  v_abre := CASE WHEN p_dados ? 'abre_em' AND jsonb_typeof(p_dados->'abre_em')='string' THEN (p_dados->>'abre_em')::timestamptz
                 WHEN p_dados ? 'abre_em' THEN NULL ELSE v_r.abre_em END;
 EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN
  RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS';
 END;
 IF v_ant IS NULL AND EXISTS(SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_campanha=p_campanha) THEN RAISE EXCEPTION 'ANTECIPADA_OBRIGATORIA'; END IF;
 IF v_ant IS NOT NULL AND v_abre IS NOT NULL AND v_ant >= v_abre THEN RAISE EXCEPTION 'ASSISTENTE_ANTECIPADA_INVALIDA'; END IF;
 IF v_ant IS DISTINCT FROM v_c.inscricao_antecipada_em THEN
  UPDATE sgtca.campanhas_academicas SET inscricao_antecipada_em=v_ant, atualizada_em=clock_timestamp() WHERE id=p_campanha;
  PERFORM sgtca._registrar_evento(v_ator,'campanha.inscricao_antecipada_definida','campanha',p_campanha,jsonb_build_object('definida',v_ant IS NOT NULL));
 END IF;
 RETURN sgtca._assistente_campanha_salvar_antes_111(p_campanha,p_dados-'inscricao_antecipada_em');
END $$;

-- Abrir recusa a pendência nova antes de agendar (o CHECK da tabela também recusaria, sem frase clara).
CREATE FUNCTION sgtca.assistente_campanha_abrir(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
 PERFORM sgtca._exigir_rascunho_085(p_campanha);
 IF sgtca._assistente_json_085(p_campanha)->'pendencias' ? 'antecipada' THEN RAISE EXCEPTION 'ASSISTENTE_ANTECIPADA_INVALIDA'; END IF;
 v := sgtca._assistente_campanha_abrir_antes_111(p_campanha);
 RETURN v || jsonb_build_object('inscricao_antecipada_em',(SELECT c.inscricao_antecipada_em FROM sgtca.campanhas_academicas c WHERE c.id=p_campanha));
END $$;

-- ---------------------------------------------------------------- LGPD: exportação e exclusão da conta
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_antes_111;
ALTER FUNCTION sgtca.painel_excluir_conta(text,uuid,text) RENAME TO _painel_excluir_conta_antes_111;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ator uuid;
BEGIN
 v := sgtca._exportar_meus_dados_antes_111();     -- exige o ator, monta o arquivo (069 ... 104) e registra a exportação
 v_ator := sgtca._ator_configurado();
 IF EXISTS (SELECT 1 FROM sgtca.vagas_garantidas g WHERE g.id_aluno = v_ator) THEN
  v := v || jsonb_build_object(
   'observacao', (v->>'observacao') || ' As campanhas em que você tem vaga garantida aparecem em vagas_garantidas.',
   'vagas_garantidas', (SELECT jsonb_agg(jsonb_build_object('campanha', c.nome, 'codigo', c.codigo,
      'situacao', 'vaga garantida nesta campanha', 'marcada_em', g.marcada_em) ORDER BY g.marcada_em, c.codigo)
      FROM sgtca.vagas_garantidas g JOIN sgtca.campanhas_academicas c ON c.id = g.id_campanha WHERE g.id_aluno = v_ator));
 END IF;
 RETURN v;
END $$;

CREATE FUNCTION sgtca.painel_excluir_conta(p_sessao text, p_id uuid, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
 v := sgtca._painel_excluir_conta_antes_111(p_sessao, p_id, p_confirmacao);   -- autoriza, anonimiza, revoga, audita e apaga o que já apagava
 DELETE FROM sgtca.vagas_garantidas g WHERE g.id_aluno = p_id;
 RETURN v;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY[
  'sgtca._abre_em_aluno_111(uuid,uuid,timestamptz,timestamptz)','sgtca._aluno_da_campanha_111(uuid,uuid)','sgtca._vagas_garantidas_json_111(uuid)',
  'sgtca.listar_vagas_garantidas(uuid)','sgtca.marcar_vaga_garantida(uuid,uuid,boolean)','sgtca.definir_inscricao_antecipada(uuid,timestamptz)',
  'sgtca.buscar_alunos_vaga_garantida(uuid,text)',
  'sgtca.inscrever_em_campanha(uuid,uuid,uuid)','sgtca.listar_campanhas()','sgtca.consultar_campanha(uuid)','sgtca.consultar_vagas_campanha(uuid)',
  'sgtca.consultar_abertura_campanha(uuid)','sgtca.relatorio_inscricoes_lista_campanha(uuid)',
  'sgtca._assistente_json_antes_111(uuid)','sgtca._assistente_json_085(uuid)',
  'sgtca._assistente_campanha_salvar_antes_111(uuid,jsonb)','sgtca.assistente_campanha_salvar(uuid,jsonb)',
  'sgtca._assistente_campanha_abrir_antes_111(uuid)','sgtca.assistente_campanha_abrir(uuid)',
  'sgtca._exportar_meus_dados_antes_111()','sgtca.exportar_meus_dados()',
  'sgtca._painel_excluir_conta_antes_111(text,uuid,text)','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_vagas_garantidas(uuid), sgtca.marcar_vaga_garantida(uuid,uuid,boolean),
 sgtca.definir_inscricao_antecipada(uuid,timestamptz), sgtca.buscar_alunos_vaga_garantida(uuid,text),
 sgtca.inscrever_em_campanha(uuid,uuid,uuid), sgtca.listar_campanhas(), sgtca.consultar_campanha(uuid), sgtca.consultar_vagas_campanha(uuid),
 sgtca.consultar_abertura_campanha(uuid), sgtca.relatorio_inscricoes_lista_campanha(uuid),
 sgtca.assistente_campanha_salvar(uuid,jsonb), sgtca.assistente_campanha_abrir(uuid),
 sgtca.exportar_meus_dados(), sgtca.painel_excluir_conta(text,uuid,text) TO sgtca_api;

-- Conferência final: tabela fechada; auxiliares e renomeadas fechadas; RPCs só para a API, SECURITY DEFINER, search_path
-- fixo e dono sgtca_owner; a inscrição mantém o lock_timeout e a ausência do "try" da 081.
DO $$ DECLARE r text; f text; v pg_proc%ROWTYPE; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_table_privilege(r, 'sgtca.vagas_garantidas', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
   RAISE EXCEPTION 'VAGAS_111_PRIVILEGIO_INDEVIDO: tabela %', r;
  END IF;
 END LOOP;
 FOREACH f IN ARRAY ARRAY['sgtca._abre_em_aluno_111(uuid,uuid,timestamptz,timestamptz)','sgtca._aluno_da_campanha_111(uuid,uuid)',
  'sgtca._vagas_garantidas_json_111(uuid)','sgtca._assistente_json_antes_111(uuid)','sgtca._assistente_json_085(uuid)',
  'sgtca._assistente_campanha_salvar_antes_111(uuid,jsonb)','sgtca._assistente_campanha_abrir_antes_111(uuid)',
  'sgtca._exportar_meus_dados_antes_111()','sgtca._painel_excluir_conta_antes_111(text,uuid,text)',
  'sgtca.listar_vagas_garantidas(uuid)','sgtca.marcar_vaga_garantida(uuid,uuid,boolean)','sgtca.definir_inscricao_antecipada(uuid,timestamptz)',
  'sgtca.buscar_alunos_vaga_garantida(uuid,text)','sgtca.inscrever_em_campanha(uuid,uuid,uuid)','sgtca.listar_campanhas()',
  'sgtca.consultar_campanha(uuid)','sgtca.consultar_vagas_campanha(uuid)','sgtca.consultar_abertura_campanha(uuid)',
  'sgtca.relatorio_inscricoes_lista_campanha(uuid)','sgtca.assistente_campanha_salvar(uuid,jsonb)','sgtca.assistente_campanha_abrir(uuid)',
  'sgtca.exportar_meus_dados()','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  SELECT * INTO v FROM pg_proc WHERE oid=f::regprocedure;
  IF pg_get_userbyid(v.proowner)<>'sgtca_owner' OR v.prosecdef IS NOT TRUE
   OR NOT (v.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) THEN RAISE EXCEPTION 'VAGAS_111_DEFINICAO: %', f; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'VAGAS_111_PRIVILEGIO_INDEVIDO: % %', r, f; END IF;
  END LOOP;
  IF has_function_privilege('sgtca_api',f,'EXECUTE') <> (f NOT LIKE 'sgtca.\_%') THEN RAISE EXCEPTION 'VAGAS_111_PRIVILEGIO_API: %', f; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid='sgtca.inscrever_em_campanha(uuid,uuid,uuid)'::regprocedure
   AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp','lock_timeout=1s']
   AND position('pg_try_advisory_xact_lock' in prosrc)=0
   AND position('sgtca:inscricao:oferta:' in prosrc)>0) THEN
  RAISE EXCEPTION 'VAGAS_111_INSCRICAO_INESPERADA';
 END IF;
END $$;

COMMIT;
