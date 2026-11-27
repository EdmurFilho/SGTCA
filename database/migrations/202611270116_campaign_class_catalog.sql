-- A coordenação copia a seleção das séries que a secretaria já cadastrou no destino.
BEGIN;
-- Tanto a seleção manual como a cópia disputam o mesmo registro com o arquivamento.
CREATE FUNCTION sgtca._validar_turma_elegibilidade_116() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM id FROM sgtca.turmas_academicas WHERE id=NEW.id_turma AND ativa FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_TURMA_INCOMPATIVEL'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._validar_turma_elegibilidade_116() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._validar_turma_elegibilidade_116() FROM PUBLIC,sgtca_api,anon,authenticated,service_role;
CREATE TRIGGER validar_turma_elegibilidade_116 BEFORE INSERT OR UPDATE OF id_turma ON sgtca.elegibilidades_campanhas
 FOR EACH ROW EXECUTE FUNCTION sgtca._validar_turma_elegibilidade_116();
CREATE OR REPLACE FUNCTION sgtca.assistente_campanha_copiar(p_campanha uuid, p_partes text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_o sgtca.campanhas_academicas; v_anos integer; v_desloc interval;
 t record; p record; v_turma uuid; v_lista jsonb; v_copia jsonb := '{}'::jsonb;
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
  FOR t IN SELECT tt.* FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas tt ON tt.id=ec.id_turma
            WHERE ec.id_campanha=v_o.id ORDER BY tt.codigo LOOP
   v_turma := NULL;
   SELECT id INTO v_turma FROM sgtca.turmas_academicas
    WHERE id_ciclo=v_c.id_ciclo AND serie_codigo=t.serie_codigo AND id_etapa=t.id_etapa AND ativa IS TRUE AND legado IS FALSE FOR SHARE;
   IF v_turma IS NULL THEN
    n_turma_ign := n_turma_ign + 1; CONTINUE;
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
REVOKE EXECUTE ON FUNCTION sgtca.assistente_campanha_criar_turma(uuid,uuid,text,text) FROM sgtca_api;
CREATE OR REPLACE FUNCTION sgtca.consultar_administracao_campanha(p_id_campanha UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_c sgtca.campanhas_academicas%ROWTYPE; v_agora TIMESTAMPTZ:=clock_timestamp();
        v_ofertas JSONB; v_inscricoes JSONB; v_elegibilidades JSONB;
BEGIN
  IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
  SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
  v_ator:=sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',o.id,'id_etapa',o.id_etapa,
      'id_professor',o.id_professor,'nome_professor',o.nome_professor_exibicao,
      'capacidade',o.capacidade,'ocupadas',o.ocupadas,'vagas_restantes',o.capacidade-o.ocupadas,
      'ativa',o.ativa) ORDER BY o.nome_professor_exibicao,o.id),'[]'::jsonb)
    INTO v_ofertas FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=v_c.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'id_aluno',i.id_aluno,'id_oferta',i.id_oferta,
      'id_etapa',o.id_etapa,'id_professor',o.id_professor,'estado',i.estado,
      'confirmada_em',i.confirmada_em,'cancelada_em',i.cancelada_em,
      'id_turma',vt.id_turma,'revisar_turma',i.estado='confirmada'
        AND sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora) IN ('agendada','aberta')
        AND NOT EXISTS (SELECT 1 FROM sgtca.vinculos_alunos_turmas atual
          JOIN sgtca.turmas_academicas turma ON turma.id=atual.id_turma AND turma.ativa AND turma.id_etapa=o.id_etapa
          JOIN sgtca.elegibilidades_campanhas eleg ON eleg.id_turma=turma.id AND eleg.id_campanha=i.id_campanha
          WHERE atual.id_aluno=i.id_aluno AND atual.inicio_em<=v_agora AND (atual.fim_em IS NULL OR atual.fim_em>v_agora))) ORDER BY i.confirmada_em,i.id),'[]'::jsonb)
    INTO v_inscricoes
    FROM sgtca.inscricoes_campanhas i
    JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
    LEFT JOIN LATERAL (
      SELECT vat.id_turma FROM sgtca.vinculos_alunos_turmas vat
      JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=vat.id_turma AND ec.id_campanha=i.id_campanha
      WHERE vat.id_aluno=i.id_aluno AND vat.inicio_em<=i.confirmada_em
        AND (vat.fim_em IS NULL OR vat.fim_em>i.confirmada_em)
      ORDER BY vat.inicio_em DESC,vat.id LIMIT 1
    ) vt ON true WHERE i.id_campanha=v_c.id;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id_turma',t.id,'codigo',t.codigo,'nome',t.nome,
      'id_etapa',t.id_etapa) ORDER BY t.codigo),'[]'::jsonb) INTO v_elegibilidades
    FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
    WHERE ec.id_campanha=v_c.id;
  RETURN jsonb_build_object('id',v_c.id,'id_ciclo',v_c.id_ciclo,'codigo',v_c.codigo,'nome',v_c.nome,
    'estado',sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,v_agora),
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em,'agora_servidor',v_agora,
    'elegibilidades',v_elegibilidades,'ofertas',v_ofertas,'inscricoes',v_inscricoes,
    'acoes',jsonb_build_object('gerenciar',true,
      'intervir',sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id])));
END $$;
COMMIT;
