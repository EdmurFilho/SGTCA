-- F2-G (reforma METIS, tarefas 2.8 e 2.9): lembrete a quem não se inscreveu e comunicado da coordenação.
--
-- O sistema não envia e-mail. Os dois avisos aparecem DENTRO do sistema, reaproveitando o que já existe:
--  * lembrete (2.8): um aviso na tabela de notificações que já existe (public.notificacoes, a mesma de "Avisos" e do
--    sino da moldura), um por aluno elegível sem inscrição confirmada na campanha. Não há tabela de mensagens em massa:
--    o canal "mensagens" é a conversa do projeto (aluno e orientador), não serve para aviso coletivo.
--  * comunicado (2.9): aviso fixado no Início de alunos e/ou orientadores, com data para sair. Precisa de validade e de
--    encerramento, que a notificação não tem; por isso é a única tabela nova de conteúdo (sgtca.comunicados_coordenacao).
--    O público é calculado na leitura (sem cópia por pessoa).
--
-- Quem pode: só a coordenação, com a permissão que ela já tem, "campanhas.gerenciar" (nenhuma permissão nova):
--  * lembrete: a mesma porta dos relatórios de campanha (_exigir_gestao_campanha_065: escopo ciclo/campanha);
--  * comunicado de uma campanha: a mesma porta; de uma turma: escopo ciclo/turma; para a escola toda: atribuição global.
--  * encerrar um comunicado: quem tem a mesma permissão no mesmo alcance (não só o autor: a coordenação troca de pessoa).
--
-- Contra repetição e engano (risco "avisos em massa" do plano):
--  * lembrete: só com a campanha aberta (estado efetivo); no máximo UM por campanha por dia (fuso de Brasília). O texto é
--    fixo, com no máximo uma frase opcional da coordenação (até 160 caracteres, sem quebra de linha). Repetir no mesmo
--    dia devolve o envio já feito (ja_enviado = true), sem aviso novo e sem evento novo: o clique duplo não duplica.
--  * comunicado: texto de 1 a 280 caracteres; validade até 60 dias; a tela manda uma chave por envio (chave_cliente) e a
--    mesma chave devolve o comunicado já criado (ja_existia = true). A mesma chave com outro conteúdo é recusada.
--  * limite por conta (dia de Brasília): 10 lembretes enviados e 10 comunicados publicados. Repetições idempotentes não
--    contam. A API tem ainda um limite por conta por hora, configurável (COORDINATION_NOTICES_PER_HOUR).
--  * concorrência: trava por campanha (lembrete) e por conta (limites e chave), na transação.
--
-- Auditoria: 'lembrete_inscricao.enviado' (recurso campanha; quantos avisos e se houve frase), 'comunicado.publicado' e
-- 'comunicado.encerrado' (recurso comunicado). O texto não vai para o evento: fica na própria tabela.
--
-- LGPD: exportar_meus_dados() passa a trazer o que a pessoa escreveu ou encerrou (lembretes e comunicados);
-- painel_excluir_conta() passa a encerrar os comunicados ainda em exibição da conta excluída (motivo 'conta_excluida').
-- Os registros ficam, ligados à conta anonimizada, como o resto do histórico institucional (mesmo critério da 071/079).
-- Os avisos recebidos pelos alunos já saem na exportação deles (avisos_recebidos, 069).
-- As funções vigentes NÃO são editadas: ganham outro nome e são envolvidas por novas com o mesmo nome e assinatura, no
-- padrão da 074, 079 e 080. Para não depender de qual tarefa da fase 2 envolveu antes, o nome novo é fixo desta migração:
--      exportar_meus_dados()      vigente (080 ou posterior) -> _exportar_meus_dados_antes_088
--      painel_excluir_conta(...)  vigente (080 ou posterior) -> _painel_excluir_conta_antes_088
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._ator_configurado()') IS NULL
 OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._exigir_gestao_campanha_065(uuid,boolean)') IS NULL
 OR to_regprocedure('sgtca._elegiveis_campanha_065(uuid)') IS NULL
 OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL
 OR to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca.painel_excluir_conta(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_079()') IS NULL               -- a 080 já envolveu a exportação ...
 OR to_regprocedure('sgtca._painel_excluir_conta_074(text,uuid,text)') IS NULL -- ... e a exclusão
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_088()') IS NOT NULL     -- e esta migração não rodou
 OR to_regprocedure('sgtca._painel_excluir_conta_antes_088(text,uuid,text)') IS NOT NULL
 OR to_regclass('public.notificacoes') IS NULL
 OR NOT EXISTS (SELECT 1 FROM sgtca.permissoes WHERE codigo = 'campanhas.gerenciar')
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_document_worker')
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_upload_maintenance') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- tabelas
-- Um envio de lembrete por campanha por dia (dia de Brasília). Guarda quem enviou, a frase e quantos avisos saíram.
CREATE TABLE sgtca.lembretes_inscricao (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_campanha uuid NOT NULL REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 dia date NOT NULL,
 frase text,
 destinatarios integer NOT NULL CHECK (destinatarios >= 1),
 enviado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 enviado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT chk_lembrete_frase CHECK (frase IS NULL OR (char_length(frase) BETWEEN 1 AND 160
   AND frase !~ '^[[:space:]]' AND frase !~ '[[:space:]]$' AND frase !~ '[\u0001-\u001f\u007f]'
   AND frase !~ '[.!?…][[:space:]]+[^[:space:]]')),
 CONSTRAINT uq_lembrete_campanha_dia UNIQUE (id_campanha, dia)
);
CREATE INDEX idx_lembretes_inscricao_autor ON sgtca.lembretes_inscricao(enviado_por, dia);

-- Comunicado fixado no Início. Alcance: escola toda (geral), uma campanha ou uma turma; público: alunos, orientadores ou os dois.
CREATE TABLE sgtca.comunicados_coordenacao (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 texto text NOT NULL,
 publico text NOT NULL CHECK (publico IN ('alunos','orientadores','todos')),
 recorte text NOT NULL CHECK (recorte IN ('geral','campanha','turma')),
 id_campanha uuid REFERENCES sgtca.campanhas_academicas(id) ON DELETE RESTRICT,
 id_turma uuid REFERENCES sgtca.turmas_academicas(id) ON DELETE RESTRICT,
 exibir_ate timestamptz NOT NULL,
 chave_cliente uuid NOT NULL,
 criado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 encerrado_em timestamptz,
 encerrado_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 motivo_encerramento text CHECK (motivo_encerramento IN ('coordenacao','conta_excluida')),
 CONSTRAINT chk_comunicado_texto CHECK (char_length(texto) BETWEEN 1 AND 280
   AND texto !~ '^[[:space:]]' AND texto !~ '[[:space:]]$' AND texto !~ '[\u0001-\u001f\u007f]'),
 CONSTRAINT chk_comunicado_alvo CHECK ((recorte = 'geral' AND id_campanha IS NULL AND id_turma IS NULL)
   OR (recorte = 'campanha' AND id_campanha IS NOT NULL AND id_turma IS NULL)
   OR (recorte = 'turma' AND id_turma IS NOT NULL AND id_campanha IS NULL)),
 CONSTRAINT chk_comunicado_validade CHECK (exibir_ate > criado_em AND exibir_ate <= criado_em + interval '61 days'),
 CONSTRAINT chk_comunicado_encerramento CHECK ((encerrado_em IS NULL) = (motivo_encerramento IS NULL)
   AND (motivo_encerramento IS DISTINCT FROM 'coordenacao' OR encerrado_por IS NOT NULL)),
 CONSTRAINT uq_comunicado_chave UNIQUE (criado_por, chave_cliente)
);
CREATE INDEX idx_comunicados_vigentes ON sgtca.comunicados_coordenacao(exibir_ate DESC) WHERE encerrado_em IS NULL;
CREATE INDEX idx_comunicados_autor ON sgtca.comunicados_coordenacao(criado_por, criado_em DESC);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['lembretes_inscricao','comunicados_coordenacao'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
  -- Só o dono da tabela (as funções SECURITY DEFINER abaixo) alcança as linhas; os papéis de execução não têm política.
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING (true) WITH CHECK (true)', t || '_owner', t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', t);
 END LOOP;
END $$;

-- Aviso do lembrete: só este título, link /campaigns e chave determinística por campanha e dia (um por aluno por dia).
GRANT INSERT(id_usuario,tipo,titulo,corpo,link,chave_dedup) ON public.notificacoes TO sgtca_owner;
CREATE POLICY sgtca_owner_aviso_lembrete_088 ON public.notificacoes FOR INSERT TO sgtca_owner
 WITH CHECK(tipo='sistema' AND link='/campaigns' AND titulo='Falta a sua inscrição'
   AND chave_dedup ~ '^lembrete_inscricao:[0-9a-f-]{36}:[0-9]{8}$');

-- ---------------------------------------------------------------- utilitários
CREATE FUNCTION sgtca._hoje_088() RETURNS date
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date
$$;

-- Texto de uma linha: quebras e espaços repetidos viram um espaço; pontas sem espaço; nenhum caractere de controle.
CREATE FUNCTION sgtca._linha_088(p_texto text, p_max integer, p_erro text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t text;
BEGIN
 IF p_texto IS NULL THEN RAISE EXCEPTION '%', p_erro; END IF;
 t := btrim(regexp_replace(p_texto, '[[:space:]]+', ' ', 'g'));
 IF char_length(t) NOT BETWEEN 1 AND p_max OR t ~ '[\u0001-\u001f\u007f]' THEN RAISE EXCEPTION '%', p_erro; END IF;
 RETURN t;
END $$;

-- Exige "campanhas.gerenciar" no alcance do comunicado. Devolve o ator.
CREATE FUNCTION sgtca._exigir_alcance_comunicado_088(p_recorte text, p_id_campanha uuid, p_id_turma uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_ciclo uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_recorte = 'geral' THEN
  IF sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY[]::text[],ARRAY[]::uuid[]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 ELSIF p_recorte = 'campanha' THEN
  PERFORM sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 ELSIF p_recorte = 'turma' THEN
  SELECT t.id_ciclo INTO v_ciclo FROM sgtca.turmas_academicas t WHERE t.id = p_id_turma AND t.legado IS FALSE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMUNICADO_TURMA_NAO_ENCONTRADA'; END IF;
  IF sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','turma'],ARRAY[v_ciclo,p_id_turma]) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 ELSE
  RAISE EXCEPTION 'COMUNICADO_INVALIDO';
 END IF;
 RETURN v_ator;
END $$;

-- O comunicado alcança esta pessoa? (conta ativa; aluno ou professor conforme o público; no recorte escolhido)
CREATE FUNCTION sgtca._comunicado_alcanca_088(c sgtca.comunicados_coordenacao, p_pessoa uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (
  SELECT 1 FROM public.usuarios u
  WHERE u.id = p_pessoa AND u.ativo IS TRUE
   AND (
    -- alunos
    (u.funcao::text = 'aluno' AND c.publico IN ('alunos','todos') AND (
      c.recorte = 'geral'
      OR (c.recorte = 'campanha' AND (
        EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha = c.id_campanha AND i.id_aluno = u.id)
        OR EXISTS (SELECT 1 FROM sgtca.vinculos_alunos_turmas v
           JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma = v.id_turma AND ec.id_campanha = c.id_campanha
           WHERE v.id_aluno = u.id AND v.legado IS FALSE AND v.inicio_em <= clock_timestamp()
            AND (v.fim_em IS NULL OR v.fim_em > clock_timestamp()))))
      OR (c.recorte = 'turma' AND EXISTS (SELECT 1 FROM sgtca.vinculos_alunos_turmas v
           WHERE v.id_turma = c.id_turma AND v.id_aluno = u.id AND v.legado IS FALSE AND v.inicio_em <= clock_timestamp()
            AND (v.fim_em IS NULL OR v.fim_em > clock_timestamp())))))
    OR
    -- orientadores
    (u.funcao::text = 'professor' AND c.publico IN ('orientadores','todos') AND (
      c.recorte = 'geral'
      OR (c.recorte = 'campanha' AND (
        EXISTS (SELECT 1 FROM sgtca.ofertas_orientacao o WHERE o.id_campanha = c.id_campanha AND o.id_professor = u.id)
        OR EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha = c.id_campanha AND i.id_professor = u.id AND i.estado = 'confirmada')))
      OR (c.recorte = 'turma' AND EXISTS (SELECT 1 FROM public.projetos_tca p
           JOIN sgtca.vinculos_alunos_turmas v ON v.id_aluno = p.id_aluno AND v.id_turma = c.id_turma AND v.legado IS FALSE
            AND v.inicio_em <= clock_timestamp() AND (v.fim_em IS NULL OR v.fim_em > clock_timestamp())
           WHERE p.id_professor = u.id AND p.arquivado_em IS NULL))))
   ))
$$;

CREATE FUNCTION sgtca._comunicado_json_088(c sgtca.comunicados_coordenacao, p_ator uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id', c.id, 'texto', c.texto, 'publico', c.publico, 'recorte', c.recorte,
  'campanha', (SELECT jsonb_build_object('id', ca.id, 'nome', ca.nome, 'codigo', ca.codigo) FROM sgtca.campanhas_academicas ca WHERE ca.id = c.id_campanha),
  'turma', (SELECT jsonb_build_object('id', t.id, 'nome', t.nome, 'codigo', t.codigo) FROM sgtca.turmas_academicas t WHERE t.id = c.id_turma),
  'exibir_ate', c.exibir_ate, 'criado_em', c.criado_em, 'escrito_por_voce', c.criado_por = p_ator,
  'situacao', CASE WHEN c.encerrado_em IS NOT NULL THEN 'encerrado' WHEN c.exibir_ate <= clock_timestamp() THEN 'expirado' ELSE 'em_exibicao' END,
  'encerrado_em', c.encerrado_em, 'motivo_encerramento', c.motivo_encerramento)
$$;

-- ---------------------------------------------------------------- RPCs do lembrete (só sgtca_api)
-- Situação do lembrete na campanha (para a tela decidir o botão; a palavra final é do envio).
CREATE FUNCTION sgtca.situacao_lembrete_inscricao(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_ator uuid; v_hoje date; v_sem bigint; v_l sgtca.lembretes_inscricao; v_ult sgtca.lembretes_inscricao; v_conta integer;
BEGIN
 v_c := sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_ator := sgtca.exigir_ator();
 v_hoje := sgtca._hoje_088();
 SELECT count(*) INTO v_sem FROM sgtca._elegiveis_campanha_065(p_id_campanha) g
  WHERE NOT EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha = p_id_campanha AND i.id_aluno = g.id_aluno AND i.estado = 'confirmada');
 SELECT * INTO v_l FROM sgtca.lembretes_inscricao l WHERE l.id_campanha = p_id_campanha AND l.dia = v_hoje;
 SELECT * INTO v_ult FROM sgtca.lembretes_inscricao l WHERE l.id_campanha = p_id_campanha ORDER BY l.enviado_em DESC LIMIT 1;
 SELECT count(*) INTO v_conta FROM sgtca.lembretes_inscricao l WHERE l.enviado_por = v_ator AND l.dia = v_hoje;
 RETURN jsonb_build_object('campanha', jsonb_build_object('id', v_c.id, 'nome', v_c.nome, 'codigo', v_c.codigo,
   'estado', sgtca._campanha_estado_efetivo(v_c.estado, v_c.abre_em, v_c.encerra_em, clock_timestamp()), 'encerra_em', v_c.encerra_em),
  'aberta', sgtca._campanha_estado_efetivo(v_c.estado, v_c.abre_em, v_c.encerra_em, clock_timestamp()) = 'aberta',
  'sem_inscricao', v_sem,
  'enviado_hoje', CASE WHEN v_l.id IS NULL THEN NULL ELSE jsonb_build_object('enviado_em', v_l.enviado_em, 'destinatarios', v_l.destinatarios,
     'frase', v_l.frase, 'por_voce', v_l.enviado_por = v_ator) END,
  'ultimo_envio', CASE WHEN v_ult.id IS NULL THEN NULL ELSE jsonb_build_object('enviado_em', v_ult.enviado_em, 'destinatarios', v_ult.destinatarios) END,
  'limite_conta_dia', 10, 'enviados_pela_conta_hoje', v_conta);
END $$;

-- Envia o lembrete: um aviso para cada aluno elegível sem inscrição confirmada. Um envio por campanha por dia.
CREATE FUNCTION sgtca.enviar_lembrete_inscricao(p_id_campanha uuid, p_frase text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_ator uuid; v_hoje date; v_frase text; v_l sgtca.lembretes_inscricao; v_n integer;
 v_corpo text; v_chave text;
BEGIN
 v_c := sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_ator := sgtca.exigir_ator();
 IF p_frase IS NOT NULL AND btrim(p_frase) <> '' THEN
  v_frase := sgtca._linha_088(p_frase, 160, 'LEMBRETE_FRASE_INVALIDA');
  IF v_frase ~ '[.!?…][[:space:]]+[^[:space:]]' THEN RAISE EXCEPTION 'LEMBRETE_FRASE_INVALIDA'; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:lembrete_inscricao:' || p_id_campanha::text, 0));
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:avisos_coordenacao:' || v_ator::text, 0));
 v_hoje := sgtca._hoje_088();
 -- Idempotente: o envio do dia já feito volta como está (sem aviso novo, sem evento novo, sem gastar limite).
 SELECT * INTO v_l FROM sgtca.lembretes_inscricao l WHERE l.id_campanha = p_id_campanha AND l.dia = v_hoje;
 IF FOUND THEN
  RETURN jsonb_build_object('id', v_l.id, 'ja_enviado', true, 'destinatarios', v_l.destinatarios, 'enviado_em', v_l.enviado_em,
   'por_voce', v_l.enviado_por = v_ator);
 END IF;
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id = p_id_campanha FOR SHARE;
 IF sgtca._campanha_estado_efetivo(v_c.estado, v_c.abre_em, v_c.encerra_em, clock_timestamp()) <> 'aberta' THEN
  RAISE EXCEPTION 'LEMBRETE_CAMPANHA_FECHADA';
 END IF;
 IF (SELECT count(*) FROM sgtca.lembretes_inscricao l WHERE l.enviado_por = v_ator AND l.dia = v_hoje) >= 10 THEN
  RAISE EXCEPTION 'AVISOS_COORDENACAO_LIMITE';
 END IF;
 v_corpo := left('As inscrições da campanha "' || v_c.nome || '" estão abertas até '
   || to_char(v_c.encerra_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM "às" HH24"h"MI') || ' e você ainda não escolheu orientador. '
   || 'Abra Inscrições para escolher.' || COALESCE(' Recado da coordenação: ' || v_frase, ''), 500);
 v_chave := 'lembrete_inscricao:' || p_id_campanha::text || ':' || to_char(v_hoje, 'YYYYMMDD');
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT g.id_aluno, 'sistema', 'Falta a sua inscrição', v_corpo, '/campaigns', v_chave
 FROM sgtca._elegiveis_campanha_065(p_id_campanha) g
 WHERE NOT EXISTS (SELECT 1 FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha = p_id_campanha AND i.id_aluno = g.id_aluno AND i.estado = 'confirmada')
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS v_n = ROW_COUNT;
 IF v_n = 0 THEN RAISE EXCEPTION 'LEMBRETE_SEM_DESTINATARIOS'; END IF;
 INSERT INTO sgtca.lembretes_inscricao(id_campanha, dia, frase, destinatarios, enviado_por)
  VALUES (p_id_campanha, v_hoje, v_frase, v_n, v_ator) RETURNING * INTO v_l;
 PERFORM sgtca._registrar_evento(v_ator, 'lembrete_inscricao.enviado', 'campanha', p_id_campanha,
  jsonb_build_object('id_lembrete', v_l.id, 'destinatarios', v_n, 'com_frase', v_frase IS NOT NULL, 'dia', v_hoje));
 RETURN jsonb_build_object('id', v_l.id, 'ja_enviado', false, 'destinatarios', v_n, 'enviado_em', v_l.enviado_em, 'por_voce', true);
END $$;

-- ---------------------------------------------------------------- RPCs do comunicado
-- Publica. p_ate = último dia de exibição (dia de Brasília; sai à meia-noite seguinte), de hoje a hoje + 60.
CREATE FUNCTION sgtca.publicar_comunicado(p_chave uuid, p_texto text, p_publico text, p_recorte text,
 p_id_campanha uuid, p_id_turma uuid, p_ate date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_texto text; v_hoje date; r sgtca.comunicados_coordenacao;
BEGIN
 IF p_chave IS NULL OR p_publico IS NULL OR p_publico NOT IN ('alunos','orientadores','todos')
  OR p_recorte IS NULL OR p_recorte NOT IN ('geral','campanha','turma')
  OR (p_recorte = 'geral' AND (p_id_campanha IS NOT NULL OR p_id_turma IS NOT NULL))
  OR (p_recorte = 'campanha' AND (p_id_campanha IS NULL OR p_id_turma IS NOT NULL))
  OR (p_recorte = 'turma' AND (p_id_turma IS NULL OR p_id_campanha IS NOT NULL)) THEN
  RAISE EXCEPTION 'COMUNICADO_INVALIDO';
 END IF;
 v_ator := sgtca._exigir_alcance_comunicado_088(p_recorte, p_id_campanha, p_id_turma);
 v_texto := sgtca._linha_088(p_texto, 280, 'COMUNICADO_TEXTO_INVALIDO');
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:avisos_coordenacao:' || v_ator::text, 0));
 v_hoje := sgtca._hoje_088();
 -- Idempotente pela chave do envio: a mesma chave devolve o já criado; com outro conteúdo, é recusada.
 SELECT * INTO r FROM sgtca.comunicados_coordenacao c WHERE c.criado_por = v_ator AND c.chave_cliente = p_chave;
 IF FOUND THEN
  IF r.texto IS DISTINCT FROM v_texto OR r.publico IS DISTINCT FROM p_publico OR r.recorte IS DISTINCT FROM p_recorte
   OR r.id_campanha IS DISTINCT FROM p_id_campanha OR r.id_turma IS DISTINCT FROM p_id_turma
   OR r.exibir_ate IS DISTINCT FROM ((p_ate + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo') THEN
   RAISE EXCEPTION 'COMUNICADO_CHAVE_REUTILIZADA';
  END IF;
  RETURN sgtca._comunicado_json_088(r, v_ator) || jsonb_build_object('ja_existia', true);
 END IF;
 IF p_ate IS NULL OR p_ate < v_hoje OR p_ate > v_hoje + 60 THEN RAISE EXCEPTION 'COMUNICADO_VALIDADE_INVALIDA'; END IF;
 IF p_recorte = 'turma' AND NOT EXISTS (SELECT 1 FROM sgtca.turmas_academicas t WHERE t.id = p_id_turma AND t.ativa IS TRUE) THEN
  RAISE EXCEPTION 'COMUNICADO_TURMA_NAO_ENCONTRADA';
 END IF;
 IF (SELECT count(*) FROM sgtca.comunicados_coordenacao c WHERE c.criado_por = v_ator
     AND (c.criado_em AT TIME ZONE 'America/Sao_Paulo')::date = v_hoje) >= 10 THEN
  RAISE EXCEPTION 'AVISOS_COORDENACAO_LIMITE';
 END IF;
 INSERT INTO sgtca.comunicados_coordenacao(texto, publico, recorte, id_campanha, id_turma, exibir_ate, chave_cliente, criado_por)
  VALUES (v_texto, p_publico, p_recorte, p_id_campanha, p_id_turma, (p_ate + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo', p_chave, v_ator)
  RETURNING * INTO r;
 PERFORM sgtca._registrar_evento(v_ator, 'comunicado.publicado', 'comunicado', r.id,
  jsonb_build_object('publico', r.publico, 'recorte', r.recorte, 'id_campanha', r.id_campanha, 'id_turma', r.id_turma,
   'exibir_ate', r.exibir_ate, 'caracteres', char_length(r.texto)));
 RETURN sgtca._comunicado_json_088(r, v_ator) || jsonb_build_object('ja_existia', false);
END $$;

-- Encerra antes da data (some do Início na hora). Encerrar de novo devolve o estado (ja_encerrado = true).
CREATE FUNCTION sgtca.encerrar_comunicado(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; r sgtca.comunicados_coordenacao;
BEGIN
 v_ator := sgtca.exigir_ator();
 SELECT * INTO r FROM sgtca.comunicados_coordenacao c WHERE c.id = p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMUNICADO_NAO_ENCONTRADO'; END IF;
 BEGIN
  PERFORM sgtca._exigir_alcance_comunicado_088(r.recorte, r.id_campanha, r.id_turma);
 EXCEPTION WHEN raise_exception THEN
  -- Sem permissão no alcance: a mesma resposta de id inexistente (não revela que existe).
  IF SQLERRM IN ('SGTCA_ACESSO_NEGADO','SGTCA_CAMPANHA_NAO_ENCONTRADA','SGTCA_CAMPANHA_INVALIDA','COMUNICADO_TURMA_NAO_ENCONTRADA') THEN
   RAISE EXCEPTION 'COMUNICADO_NAO_ENCONTRADO';
  END IF;
  RAISE;
 END;
 IF r.encerrado_em IS NOT NULL OR r.exibir_ate <= clock_timestamp() THEN
  RETURN sgtca._comunicado_json_088(r, v_ator) || jsonb_build_object('ja_encerrado', true);
 END IF;
 UPDATE sgtca.comunicados_coordenacao c SET encerrado_em = clock_timestamp(), encerrado_por = v_ator, motivo_encerramento = 'coordenacao'
  WHERE c.id = p_id RETURNING * INTO r;
 PERFORM sgtca._registrar_evento(v_ator, 'comunicado.encerrado', 'comunicado', r.id, jsonb_build_object('motivo', 'coordenacao'));
 RETURN sgtca._comunicado_json_088(r, v_ator) || jsonb_build_object('ja_encerrado', false);
END $$;

-- Lista para a coordenação: os 100 mais recentes que a conta pode gerenciar (pela mesma permissão do alcance).
CREATE FUNCTION sgtca.listar_comunicados_coordenacao() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_global boolean;
BEGIN
 v_ator := sgtca.exigir_ator();
 v_global := sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY[]::text[],ARRAY[]::uuid[]) IS TRUE;
 -- Quem não gerencia campanha nenhuma não tem o que listar: negado (a tela mostra "sem acesso").
 IF NOT v_global AND NOT EXISTS (SELECT 1 FROM sgtca.campanhas_academicas ca WHERE ca.legado IS FALSE
   AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[ca.id_ciclo,ca.id]) IS TRUE) THEN
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 RETURN jsonb_build_object('pode_geral', v_global, 'limite_texto', 280, 'validade_maxima_dias', 60, 'limite_conta_dia', 10,
  'publicados_pela_conta_hoje', (SELECT count(*) FROM sgtca.comunicados_coordenacao c WHERE c.criado_por = v_ator
     AND (c.criado_em AT TIME ZONE 'America/Sao_Paulo')::date = sgtca._hoje_088()),
  'itens', COALESCE((SELECT jsonb_agg(sgtca._comunicado_json_088(x, v_ator) ORDER BY x.criado_em DESC, x.id) FROM (
    SELECT c.* FROM sgtca.comunicados_coordenacao c
    LEFT JOIN sgtca.campanhas_academicas ca ON ca.id = c.id_campanha
    LEFT JOIN sgtca.turmas_academicas t ON t.id = c.id_turma
    WHERE v_global
     OR (c.recorte = 'campanha' AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[ca.id_ciclo,ca.id]) IS TRUE)
     OR (c.recorte = 'turma' AND sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo','turma'],ARRAY[t.id_ciclo,t.id]) IS TRUE)
    ORDER BY c.criado_em DESC, c.id LIMIT 100) x), '[]'::jsonb));
END $$;

-- Para o Início de qualquer pessoa: até 3 comunicados em exibição que a alcançam. Sem autor (assina "Coordenação").
CREATE FUNCTION sgtca.meus_comunicados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 RETURN jsonb_build_object('itens', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'texto', x.texto,
    'publicado_em', x.criado_em, 'exibir_ate', x.exibir_ate) ORDER BY x.criado_em DESC, x.id) FROM (
   SELECT c.* FROM sgtca.comunicados_coordenacao c
   WHERE c.encerrado_em IS NULL AND c.exibir_ate > clock_timestamp() AND sgtca._comunicado_alcanca_088(c, v_ator)
   ORDER BY c.criado_em DESC, c.id LIMIT 3) x), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------- LGPD: exportação e exclusão da conta
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_antes_088;
ALTER FUNCTION sgtca.painel_excluir_conta(text,uuid,text) RENAME TO _painel_excluir_conta_antes_088;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ator uuid;
BEGIN
 v := sgtca._exportar_meus_dados_antes_088();     -- exige o ator, monta o arquivo (069 + 074 + 079 + 080 …) e registra a exportação
 v_ator := sgtca._ator_configurado();
 IF EXISTS (SELECT 1 FROM sgtca.lembretes_inscricao l WHERE l.enviado_por = v_ator)
  OR EXISTS (SELECT 1 FROM sgtca.comunicados_coordenacao c WHERE c.criado_por = v_ator OR c.encerrado_por = v_ator) THEN
  v := v || jsonb_build_object(
   'observacao', (v->>'observacao') || ' Se você é da coordenação, os lembretes de inscrição que enviou e os comunicados que '
     || 'publicou ou encerrou aparecem em avisos_da_coordenacao.',
   'avisos_da_coordenacao', jsonb_build_object(
    'lembretes_de_inscricao_enviados', COALESCE((SELECT jsonb_agg(jsonb_build_object('campanha', ca.nome, 'codigo', ca.codigo,
        'dia', l.dia, 'frase', l.frase, 'avisos_enviados', l.destinatarios, 'enviado_em', l.enviado_em) ORDER BY l.enviado_em, l.id)
      FROM sgtca.lembretes_inscricao l JOIN sgtca.campanhas_academicas ca ON ca.id = l.id_campanha
      WHERE l.enviado_por = v_ator), '[]'::jsonb),
    'comunicados', COALESCE((SELECT jsonb_agg(jsonb_build_object('texto', c.texto, 'publico', c.publico, 'recorte', c.recorte,
        'campanha', ca.nome, 'turma', t.nome, 'publicado_em', c.criado_em, 'exibir_ate', c.exibir_ate,
        'encerrado_em', c.encerrado_em, 'motivo_encerramento', c.motivo_encerramento,
        'escrito_por_voce', c.criado_por = v_ator, 'encerrado_por_voce', c.encerrado_por IS NOT DISTINCT FROM v_ator) ORDER BY c.criado_em, c.id)
      FROM sgtca.comunicados_coordenacao c
      LEFT JOIN sgtca.campanhas_academicas ca ON ca.id = c.id_campanha
      LEFT JOIN sgtca.turmas_academicas t ON t.id = c.id_turma
      WHERE c.criado_por = v_ator OR c.encerrado_por = v_ator), '[]'::jsonb)));
 END IF;
 RETURN v;
END $$;

CREATE FUNCTION sgtca.painel_excluir_conta(p_sessao text, p_id uuid, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
 v := sgtca._painel_excluir_conta_antes_088(p_sessao, p_id, p_confirmacao);   -- autoriza, anonimiza, revoga, audita e apaga o que já apagava
 -- Comunicado ainda em exibição de quem saiu deixa de aparecer; o registro fica (histórico institucional, anonimizado).
 UPDATE sgtca.comunicados_coordenacao c SET encerrado_em = clock_timestamp(), motivo_encerramento = 'conta_excluida'
  WHERE c.criado_por = p_id AND c.encerrado_em IS NULL AND c.exibir_ate > clock_timestamp();
 RETURN v;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._hoje_088()','sgtca._linha_088(text,integer,text)',
  'sgtca._exigir_alcance_comunicado_088(text,uuid,uuid)',
  'sgtca._comunicado_alcanca_088(sgtca.comunicados_coordenacao,uuid)','sgtca._comunicado_json_088(sgtca.comunicados_coordenacao,uuid)',
  'sgtca.situacao_lembrete_inscricao(uuid)','sgtca.enviar_lembrete_inscricao(uuid,text)',
  'sgtca.publicar_comunicado(uuid,text,text,text,uuid,uuid,date)','sgtca.encerrar_comunicado(uuid)',
  'sgtca.listar_comunicados_coordenacao()','sgtca.meus_comunicados()',
  'sgtca._exportar_meus_dados_antes_088()','sgtca.exportar_meus_dados()',
  'sgtca._painel_excluir_conta_antes_088(text,uuid,text)','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.situacao_lembrete_inscricao(uuid), sgtca.enviar_lembrete_inscricao(uuid,text),
 sgtca.publicar_comunicado(uuid,text,text,text,uuid,uuid,date), sgtca.encerrar_comunicado(uuid),
 sgtca.listar_comunicados_coordenacao(), sgtca.meus_comunicados(),
 sgtca.exportar_meus_dados(), sgtca.painel_excluir_conta(text,uuid,text) TO sgtca_api;

-- Asserção final: as tabelas não ficam alcançáveis por nenhum papel de execução; as internas e as renomeadas não são
-- executáveis pela API; o worker não alcança nenhuma RPC nova.
DO $$ DECLARE r text; t text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  FOREACH t IN ARRAY ARRAY['sgtca.lembretes_inscricao','sgtca.comunicados_coordenacao'] LOOP
   IF has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'AVISOS_COORDENACAO_PRIVILEGIO_INDEVIDO: % em %', r, t;
   END IF;
  END LOOP;
 END LOOP;
 IF has_function_privilege('sgtca_api', 'sgtca._exportar_meus_dados_antes_088()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._painel_excluir_conta_antes_088(text,uuid,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._exigir_alcance_comunicado_088(text,uuid,uuid)', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._comunicado_alcanca_088(sgtca.comunicados_coordenacao,uuid)', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.enviar_lembrete_inscricao(uuid,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.meus_comunicados()', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.publicar_comunicado(uuid,text,text,text,uuid,uuid,date)', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.exportar_meus_dados()', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.painel_excluir_conta(text,uuid,text)', 'EXECUTE') THEN
  RAISE EXCEPTION 'AVISOS_COORDENACAO_PRIVILEGIO_INDEVIDO: funcoes';
 END IF;
END $$;

COMMENT ON TABLE sgtca.lembretes_inscricao IS '088: um lembrete por campanha por dia (Brasília) para os alunos elegíveis sem inscrição; os avisos vão para public.notificacoes. Só a coordenação (campanhas.gerenciar), com a campanha aberta.';
COMMENT ON TABLE sgtca.comunicados_coordenacao IS '088: comunicado da coordenação fixado no Início (até 280 caracteres, até 60 dias), para alunos e/ou orientadores da escola, de uma campanha ou de uma turma. Público calculado na leitura.';

COMMIT;
