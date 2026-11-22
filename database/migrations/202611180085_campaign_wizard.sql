-- F2-B (085): assistente de nova campanha em 5 passos, com rascunho e cópia da estrutura do ano anterior.
-- Desenho (18/11/2026, PLANO 2.2):
--  * a campanha nasce como 'rascunho' (sgtca.campanhas_academicas) já no passo 1; o ciclo do ano letivo é reaproveitado
--    ou criado aqui. O que ainda não cabe na campanha em rascunho (descrição, lista de orientadores com vagas, janela de
--    inscrição prevista, passo atual) fica em sgtca.rascunhos_campanha, só para quem gerencia a campanha;
--  * turmas participantes = elegibilidades da campanha; orientadores viram ofertas (uma por etapa das turmas), refeitas a
--    cada salvamento enquanto a campanha é rascunho e não tem inscrição;
--  * "copiar do ano anterior" copia ESTRUTURA: turmas (código, nome e etapa; nunca os vínculos de alunos), orientadores
--    com vagas e área (ofertas), prazos da campanha (as etapas do calendário, deslocadas pela diferença de anos) e a
--    janela de inscrição. Nunca copia inscrições, projetos nem qualquer dado de aluno;
--  * abrir = configurar_campanha(..., 'agendada', abertura, encerramento): a mesma regra e a mesma auditoria de hoje;
--  * rascunho nunca aparece para aluno: _campanha_aluno_elegivel passa a exigir campanha fora de 'rascunho' (antes uma
--    turma elegível bastava para o aluno ver o rascunho e as ofertas em listar/consultar_campanha e nas vagas).
-- Permissão: campanhas.gerenciar (a mesma de criar_campanha, criar_ciclo_academico, criar_turma_academica e das ofertas);
-- prazos copiados exigem também prazos.gerenciar (sem ela, a cópia pula os prazos e diz quantos).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._campanha_aluno_elegivel(uuid,uuid,uuid,timestamptz)') IS NULL
 OR to_regprocedure('sgtca.configurar_campanha(uuid,text,timestamptz,timestamptz,text)') IS NULL
 OR to_regprocedure('sgtca.criar_prazo(uuid,text,text,timestamptz,timestamptz)') IS NULL
 OR to_regclass('sgtca.prazos_campanha') IS NULL OR to_regclass('sgtca.ofertas_orientacao') IS NULL
 OR to_regclass('sgtca.elegibilidades_campanhas') IS NULL OR to_regclass('sgtca.inscricoes_campanhas') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- dados
CREATE TABLE sgtca.rascunhos_campanha (
 id_campanha uuid PRIMARY KEY REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 ano_letivo integer NOT NULL CHECK (ano_letivo BETWEEN 2000 AND 2100),
 descricao text CHECK (descricao IS NULL OR (char_length(descricao) BETWEEN 3 AND 500 AND descricao=btrim(descricao))),
 id_campanha_origem uuid REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 -- [{id_professor, vagas, area}]: a fonte das ofertas enquanto rascunho (as ofertas precisam da etapa das turmas).
 orientadores jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(orientadores)='array' AND jsonb_array_length(orientadores)<=200),
 abre_em timestamptz,
 encerra_em timestamptz,
 passo smallint NOT NULL DEFAULT 1 CHECK (passo BETWEEN 1 AND 5),
 criado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 atualizado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 concluido_em timestamptz,
 CHECK (abre_em IS NULL OR encerra_em IS NULL OR encerra_em>abre_em),
 CHECK (id_campanha_origem IS DISTINCT FROM id_campanha)
);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['rascunhos_campanha'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING(true) WITH CHECK(true)', t||'_owner', t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', t);
 END LOOP;
END $$;

-- ---------------------------------------------------------------- rascunho invisível para aluno
-- Mesmo corpo da 011 + "c.estado <> 'rascunho'". Vale para listar_campanhas, consultar_campanha, consultar_vagas_campanha,
-- inscrever_em_campanha e para as checagens de elegibilidade das intervenções (que nunca ocorrem em rascunho).
CREATE OR REPLACE FUNCTION sgtca._campanha_aluno_elegivel(
    p_ator UUID, p_campanha UUID, p_etapa UUID, p_agora TIMESTAMPTZ
) RETURNS BOOLEAN LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM sgtca.vinculos_alunos_turmas vat
        JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma AND t.ativa IS TRUE
        JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa IS TRUE
        JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa IS TRUE
        JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=t.id AND ec.id_campanha=p_campanha
        JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha AND c.id_ciclo=t.id_ciclo
        WHERE vat.id_aluno=p_ator AND vat.legado IS FALSE
          AND vat.inicio_em<=p_agora AND (vat.fim_em IS NULL OR vat.fim_em>p_agora)
          AND (p_etapa IS NULL OR t.id_etapa=p_etapa)
          AND c.estado <> 'rascunho'
    );
$$;

-- ---------------------------------------------------------------- auxiliares
CREATE FUNCTION sgtca._texto_085(p text, p_min integer, p_max integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text := btrim(regexp_replace(COALESCE(p,''),'\s+',' ','g'));
BEGIN
 IF v ~ '[[:cntrl:]]' OR char_length(v) NOT BETWEEN p_min AND p_max THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 RETURN v;
END $$;

-- Campanha do assistente, travada, ainda em rascunho, sem inscrição, com permissão de gerenciar. Devolve o ator.
CREATE FUNCTION sgtca._exigir_rascunho_085(p_campanha uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o_ator uuid; o_campanha sgtca.campanhas_academicas; o_rascunho sgtca.rascunhos_campanha;
BEGIN
 IF p_campanha IS NULL THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 SELECT * INTO o_campanha FROM sgtca.campanhas_academicas WHERE id=p_campanha AND legado IS FALSE FOR UPDATE;
 IF NOT FOUND THEN PERFORM sgtca.exigir_ator(); RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 o_ator := sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[o_campanha.id_ciclo,o_campanha.id]);
 SELECT * INTO o_rascunho FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ASSISTENTE_NAO_E_RASCUNHO'; END IF;
 IF o_campanha.estado <> 'rascunho' OR o_rascunho.concluido_em IS NOT NULL THEN RAISE EXCEPTION 'ASSISTENTE_JA_ABERTA'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.inscricoes_campanhas WHERE id_campanha=p_campanha) THEN RAISE EXCEPTION 'ASSISTENTE_COM_INSCRICOES'; END IF;
 RETURN o_ator;
END $$;

CREATE FUNCTION sgtca._ano_campanha_085(p_campanha uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(r.ano_letivo, extract(year FROM ci.inicia_em)::integer)
   FROM sgtca.campanhas_academicas c JOIN sgtca.ciclos_academicos ci ON ci.id=c.id_ciclo
   LEFT JOIN sgtca.rascunhos_campanha r ON r.id_campanha=c.id
  WHERE c.id=p_campanha $$;

-- Professor que pode receber oferta nesta campanha: mesma regra de criar_oferta_orientacao (009).
CREATE FUNCTION sgtca._professor_oferta_085(p_professor uuid, p_ciclo uuid, p_campanha uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=p_professor AND u.ativo IS TRUE)
   AND sgtca._possui_permissao(p_professor,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[p_ciclo,p_campanha]) IS TRUE $$;

-- Refaz as ofertas a partir da lista de orientadores do rascunho x etapas das turmas escolhidas. Só roda depois de
-- _exigir_rascunho_085 (rascunho, sem inscrição): apagar oferta aqui nunca apaga escolha de aluno.
CREATE FUNCTION sgtca._sincronizar_ofertas_085(p_campanha uuid, p_ator uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_lista jsonb;
BEGIN
 SELECT orientadores INTO v_lista FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 WITH etapas AS (SELECT DISTINCT t.id_etapa FROM sgtca.elegibilidades_campanhas ec
                 JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha),
      lista AS (SELECT (o->>'id_professor')::uuid AS id_professor, (o->>'vagas')::integer AS capacidade, NULLIF(o->>'area','') AS area
                  FROM jsonb_array_elements(v_lista) o)
 DELETE FROM sgtca.ofertas_orientacao x WHERE x.id_campanha=p_campanha
  AND NOT EXISTS(SELECT 1 FROM etapas e JOIN lista l ON true WHERE e.id_etapa=x.id_etapa AND l.id_professor=x.id_professor);
 INSERT INTO sgtca.ofertas_orientacao(id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,area_interesse,criada_por)
  SELECT p_campanha,e.id_etapa,l.id_professor,
         CASE WHEN char_length(btrim(u.nome))>=2 THEN left(btrim(u.nome),120) ELSE 'Orientador' END,l.capacidade,l.area,p_ator
    FROM (SELECT (o->>'id_professor')::uuid AS id_professor, (o->>'vagas')::integer AS capacidade, NULLIF(o->>'area','') AS area
            FROM jsonb_array_elements(v_lista) o) l
    JOIN public.usuarios u ON u.id=l.id_professor
    CROSS JOIN (SELECT DISTINCT t.id_etapa FROM sgtca.elegibilidades_campanhas ec
                JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha) e
  ON CONFLICT(id_campanha,id_etapa,id_professor) DO UPDATE SET nome_professor_exibicao=excluded.nome_professor_exibicao,
   capacidade=excluded.capacidade, area_interesse=excluded.area_interesse, ativa=TRUE, atualizada_em=clock_timestamp();
END $$;

-- Estado completo do assistente (só para quem gerencia a campanha; chamado depois da guarda).
CREATE FUNCTION sgtca._assistente_json_085(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_ci sgtca.ciclos_academicos; v_agora timestamptz := clock_timestamp();
 v_turmas jsonb; v_etapas jsonb; v_orient jsonb; v_origem jsonb; v_prazos jsonb; v_alunos integer; v_vagas integer; v_n_etapas integer; v_pend jsonb := '[]'::jsonb;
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
 -- Orientadores do rascunho, na ordem em que foram adicionados; "orientou" conta inscrições confirmadas na origem.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id_professor',u.id,'nome',u.nome,'vagas',(o.v->>'vagas')::integer,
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
 SELECT COALESCE(sum((t->>'alunos')::integer),0) INTO v_alunos FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean;
 SELECT COALESCE(sum((o->>'vagas')::integer),0) INTO v_vagas FROM jsonb_array_elements(v_orient) o;
 SELECT count(DISTINCT t.id_etapa) INTO v_n_etapas FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma WHERE ec.id_campanha=p_campanha;
 -- O que impede abrir (a mesma conta que assistente_campanha_abrir faz).
 IF v_n_etapas=0 THEN v_pend := v_pend || '"turmas"'::jsonb; END IF;
 IF jsonb_array_length(v_orient)=0 THEN v_pend := v_pend || '"orientadores"'::jsonb;
 ELSIF EXISTS(SELECT 1 FROM jsonb_array_elements(v_orient) o WHERE (o->>'apto')::boolean IS NOT TRUE) THEN v_pend := v_pend || '"orientador_inapto"'::jsonb; END IF;
 IF v_n_etapas>0 AND jsonb_array_length(v_orient)>0 AND v_vagas<v_alunos THEN v_pend := v_pend || '"vagas"'::jsonb; END IF;
 IF v_r.abre_em IS NULL OR v_r.encerra_em IS NULL THEN v_pend := v_pend || '"datas"'::jsonb;
 ELSIF v_r.encerra_em<=v_agora THEN v_pend := v_pend || '"encerramento_passado"'::jsonb; END IF;
 RETURN jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
  'ano_letivo',v_r.ano_letivo,'descricao',v_r.descricao,'passo',v_r.passo,'atualizado_em',v_r.atualizado_em,'agora_servidor',v_agora,
  'ciclo',jsonb_build_object('id',v_ci.id,'codigo',v_ci.codigo,'nome',v_ci.nome),
  'origem',v_origem,'turmas',v_turmas,'etapas',v_etapas,'orientadores',v_orient,'prazos',v_prazos,
  'inscricoes',jsonb_build_object('abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em),
  'totais',jsonb_build_object('turmas',(SELECT count(*) FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean),
    'alunos',v_alunos,'orientadores',jsonb_array_length(v_orient),'vagas',v_vagas,'etapas',v_n_etapas),
  'pendencias',v_pend);
END $$;

-- ---------------------------------------------------------------- RPCs
-- Início do assistente: rascunhos em andamento e campanhas que servem de origem para a cópia (só as que a conta gerencia).
CREATE FUNCTION sgtca.assistente_campanha_inicio() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_rascunhos jsonb; v_origens jsonb; v_global boolean;
BEGIN
 v_ator := sgtca.exigir_ator();
 v_global := sgtca._possui_permissao(v_ator,'campanhas.gerenciar') IS TRUE;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,'ano_letivo',r.ano_letivo,'passo',r.passo,'atualizado_em',r.atualizado_em)
   ORDER BY r.atualizado_em DESC,c.id),'[]'::jsonb) INTO v_rascunhos
  FROM sgtca.rascunhos_campanha r JOIN sgtca.campanhas_academicas c ON c.id=r.id_campanha
  WHERE r.concluido_em IS NULL AND c.estado='rascunho' AND c.legado IS FALSE
    AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE;
 SELECT COALESCE(jsonb_agg(x.j ORDER BY x.ano DESC,x.nome),'[]'::jsonb) INTO v_origens FROM (
  SELECT sgtca._ano_campanha_085(c.id) AS ano, c.nome, jsonb_build_object('id',c.id,'codigo',c.codigo,'nome',c.nome,
    'ano_letivo',sgtca._ano_campanha_085(c.id),'estado',sgtca._campanha_estado_efetivo(c.estado,c.abre_em,c.encerra_em,clock_timestamp()),
    'turmas',(SELECT count(*) FROM sgtca.elegibilidades_campanhas ec WHERE ec.id_campanha=c.id),
    'orientadores',(SELECT count(DISTINCT o.id_professor) FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=c.id AND o.ativa IS TRUE),
    'prazos',(SELECT count(*) FROM sgtca.prazos_campanha p WHERE p.id_campanha=c.id AND p.cancelado_em IS NULL)) AS j
   FROM sgtca.campanhas_academicas c
   WHERE c.legado IS FALSE AND c.estado <> 'rascunho'
     AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[c.id_ciclo,c.id]) IS TRUE) x;
 IF NOT v_global AND jsonb_array_length(v_rascunhos)=0 AND jsonb_array_length(v_origens)=0 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 RETURN jsonb_build_object('rascunhos',v_rascunhos,'origens',v_origens,'pode_criar',v_global,'agora_servidor',clock_timestamp());
END $$;

-- Passo 1: cria a campanha em rascunho no ciclo do ano letivo (reaproveita o ciclo CICLO-<ano> ou o único ciclo do ano;
-- senão cria CICLO-<ano>). Origem opcional: campanha que a conta gerencia, para copiar depois.
CREATE FUNCTION sgtca.assistente_campanha_criar(p_nome text, p_codigo text, p_ano integer, p_descricao text, p_origem uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_ciclo uuid; v_id uuid; v_nome text; v_codigo text; v_desc text; v_o sgtca.campanhas_academicas;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_ano IS NULL OR p_ano NOT BETWEEN 2000 AND 2100 THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
 v_nome := sgtca._texto_085(p_nome,3,160);
 v_codigo := upper(btrim(COALESCE(p_codigo,'')));
 IF v_codigo !~ '^[A-Z0-9][A-Z0-9_.-]{2,39}$' THEN RAISE EXCEPTION 'ASSISTENTE_CODIGO_INVALIDO'; END IF;
 v_desc := CASE WHEN btrim(COALESCE(p_descricao,''))='' THEN NULL ELSE sgtca._texto_085(p_descricao,3,500) END;
 SELECT id INTO v_ciclo FROM sgtca.ciclos_academicos WHERE codigo='CICLO-'||p_ano AND legado IS FALSE FOR SHARE;
 IF v_ciclo IS NULL THEN
  SELECT min(id::text)::uuid INTO v_ciclo FROM sgtca.ciclos_academicos
   WHERE legado IS FALSE AND extract(year FROM inicia_em)=p_ano HAVING count(*)=1;
 END IF;
 IF v_ciclo IS NULL THEN
  -- Ciclo novo: a mesma exigência de criar_ciclo_academico (campanhas.gerenciar sem escopo).
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar');
  INSERT INTO sgtca.ciclos_academicos(codigo,nome,inicia_em,termina_em)
   VALUES('CICLO-'||p_ano,'Ano letivo '||p_ano,make_date(p_ano,1,1),make_date(p_ano,12,31)) RETURNING id INTO v_ciclo;
  PERFORM sgtca._registrar_evento(v_ator,'estrutura.ciclo_criado','ciclo',v_ciclo,jsonb_build_object('origem','assistente_campanha'));
 ELSE
  PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[v_ciclo]);
 END IF;
 IF p_origem IS NOT NULL THEN
  SELECT * INTO v_o FROM sgtca.campanhas_academicas WHERE id=p_origem AND legado IS FALSE;
  IF NOT FOUND OR sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[v_o.id_ciclo,v_o.id]) IS NOT TRUE THEN
   RAISE EXCEPTION 'ASSISTENTE_ORIGEM_INVALIDA'; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM sgtca.campanhas_academicas WHERE id_ciclo=v_ciclo AND codigo=v_codigo) THEN RAISE EXCEPTION 'ASSISTENTE_CODIGO_EM_USO'; END IF;
 INSERT INTO sgtca.campanhas_academicas(id_ciclo,codigo,nome,criada_por) VALUES(v_ciclo,v_codigo,v_nome,v_ator) RETURNING id INTO v_id;
 INSERT INTO sgtca.rascunhos_campanha(id_campanha,ano_letivo,descricao,id_campanha_origem,passo,criado_por,atualizado_por)
  VALUES(v_id,p_ano,v_desc,p_origem,2,v_ator,v_ator);
 PERFORM sgtca._registrar_evento(v_ator,'campanha.criada','campanha',v_id,jsonb_build_object('id_ciclo',v_ciclo,'assistente',true,'id_origem',p_origem));
 RETURN sgtca._assistente_json_085(v_id);
END $$;

CREATE FUNCTION sgtca.assistente_campanha_consultar(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 RETURN sgtca._assistente_json_085(p_campanha);
END $$;

-- Salvar rascunho: só as chaves enviadas mudam. nome, descricao, passo, turmas[uuid], orientadores[{id_professor,vagas,area}],
-- abre_em, encerra_em. Qualquer outra chave ou tipo errado: ASSISTENTE_DADOS_INVALIDOS.
CREATE FUNCTION sgtca.assistente_campanha_salvar(p_campanha uuid, p_dados jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_turmas uuid[]; v_lista jsonb := '[]'::jsonb; o jsonb; v_prof uuid; v_vagas integer; v_area text;
 v_abre timestamptz; v_fecha timestamptz; v_chaves text[];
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
     OR jsonb_typeof(o->'id_professor')<>'string' OR jsonb_typeof(o->'vagas')<>'number'
     OR (o ? 'area' AND jsonb_typeof(o->'area') NOT IN ('string','null')) THEN RAISE EXCEPTION 'ASSISTENTE_DADOS_INVALIDOS'; END IF;
    v_prof := (o->>'id_professor')::uuid;
    IF (o->>'vagas')::numeric <> trunc((o->>'vagas')::numeric) OR (o->>'vagas')::numeric NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INVALIDAS'; END IF;
    v_vagas := (o->>'vagas')::integer;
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

-- Passo 2: turma nova no ciclo da campanha (mesma regra de criar_turma_academica), já marcada como participante.
CREATE FUNCTION sgtca.assistente_campanha_criar_turma(p_campanha uuid, p_etapa uuid, p_codigo text, p_nome text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_turma uuid; v_codigo text; v_nome text;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[v_c.id_ciclo]);
 v_codigo := upper(btrim(COALESCE(p_codigo,'')));
 IF v_codigo !~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$' THEN RAISE EXCEPTION 'ASSISTENTE_CODIGO_INVALIDO'; END IF;
 v_nome := sgtca._texto_085(p_nome,2,120);
 PERFORM 1 FROM sgtca.etapas_academicas WHERE id=p_etapa AND ativa IS TRUE AND legado IS FALSE FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ETAPA_NAO_ENCONTRADA'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.turmas_academicas WHERE id_ciclo=v_c.id_ciclo AND codigo=v_codigo) THEN RAISE EXCEPTION 'ASSISTENTE_TURMA_EM_USO'; END IF;
 INSERT INTO sgtca.turmas_academicas(id_ciclo,id_etapa,codigo,nome) VALUES(v_c.id_ciclo,p_etapa,v_codigo,v_nome) RETURNING id INTO v_turma;
 PERFORM sgtca._registrar_evento(v_ator,'estrutura.turma_criada','turma',v_turma,jsonb_build_object('id_ciclo',v_c.id_ciclo,'id_etapa',p_etapa,'assistente',true));
 INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma,criada_por) VALUES(p_campanha,v_turma,v_ator);
 PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator);
 UPDATE sgtca.rascunhos_campanha SET atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 RETURN sgtca._assistente_json_085(p_campanha);
END $$;

-- Copiar do ano anterior (da origem escolhida no passo 1). Partes: turmas, orientadores, prazos, inscricoes.
-- Junta ao que já existe, sem apagar nada. Estrutura apenas: nenhum vínculo de aluno, inscrição ou projeto é lido para cópia.
CREATE FUNCTION sgtca.assistente_campanha_copiar(p_campanha uuid, p_partes text[]) RETURNS jsonb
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
  FOR p IN SELECT o.id_professor, max(o.capacidade) AS vagas, (array_agg(o.area_interesse ORDER BY o.area_interesse IS NULL, o.criada_em))[1] AS area,
                  min(o.criada_em) AS desde
             FROM sgtca.ofertas_orientacao o WHERE o.id_campanha=v_o.id AND o.ativa IS TRUE
            GROUP BY o.id_professor ORDER BY min(o.criada_em), o.id_professor LOOP
   IF v_lista @> jsonb_build_array(jsonb_build_object('id_professor',p.id_professor)) THEN CONTINUE; END IF;
   IF sgtca._professor_oferta_085(p.id_professor,v_c.id_ciclo,p_campanha) IS NOT TRUE OR jsonb_array_length(v_lista)>=200 THEN
    n_or_ign := n_or_ign + 1; CONTINUE; END IF;
   v_lista := v_lista || jsonb_build_array(jsonb_build_object('id_professor',p.id_professor,'vagas',LEAST(GREATEST(p.vagas,1),100),'area',p.area));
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

-- Passo 5: abre (agenda) a campanha. Confere de novo tudo o que a tela mostra como pendência.
CREATE FUNCTION sgtca.assistente_campanha_abrir(p_campanha uuid) RETURNS jsonb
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
 IF v_pend ? 'vagas' THEN RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES'; END IF;
 IF v_pend ? 'datas' OR v_pend ? 'encerramento_passado' THEN RAISE EXCEPTION 'ASSISTENTE_DATAS_INVALIDAS'; END IF;
 -- Vagas por etapa: cada etapa com alunos precisa de vagas para todos (cada orientador oferece as suas em cada etapa).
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

-- ---------------------------------------------------------------- donos e grants
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._texto_085(text,integer,integer)','sgtca._exigir_rascunho_085(uuid)','sgtca._ano_campanha_085(uuid)',
  'sgtca._professor_oferta_085(uuid,uuid,uuid)','sgtca._sincronizar_ofertas_085(uuid,uuid)','sgtca._assistente_json_085(uuid)',
  'sgtca.assistente_campanha_inicio()','sgtca.assistente_campanha_criar(text,text,integer,text,uuid)','sgtca.assistente_campanha_consultar(uuid)',
  'sgtca.assistente_campanha_salvar(uuid,jsonb)','sgtca.assistente_campanha_criar_turma(uuid,uuid,text,text)',
  'sgtca.assistente_campanha_copiar(uuid,text[])','sgtca.assistente_campanha_abrir(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.assistente_campanha_inicio(), sgtca.assistente_campanha_criar(text,text,integer,text,uuid),
 sgtca.assistente_campanha_consultar(uuid), sgtca.assistente_campanha_salvar(uuid,jsonb), sgtca.assistente_campanha_criar_turma(uuid,uuid,text,text),
 sgtca.assistente_campanha_copiar(uuid,text[]), sgtca.assistente_campanha_abrir(uuid)
 TO sgtca_api;

COMMENT ON TABLE sgtca.rascunhos_campanha IS '085: dados do assistente de nova campanha enquanto rascunho (descrição, orientadores com vagas, janela prevista, passo). Só coordenação.';
COMMENT ON FUNCTION sgtca.assistente_campanha_copiar(uuid,text[]) IS '085: copia a estrutura da campanha de origem (turmas sem alunos, orientadores e vagas, prazos deslocados, janela). Nunca inscrições nem dados de aluno.';

COMMIT;
