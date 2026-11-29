-- R6-A (121): correções I-1 e I-2 da revisão R5 (113 a 120). Nenhuma migração anterior é editada.
--
-- I-1. Passagem de ano por turma e ano letivo (decisão do dono, 28/11).
--  * Ano letivo da passagem = o ano que se encerra, no horário de Brasília: de julho a dezembro, o próprio ano; de janeiro
--    a junho, o ano anterior. Assim, a passagem feita em dezembro de 2026 e a feita em fevereiro de 2027 são a mesma
--    ("de 2026 para 2027") e a segunda é recusada.
--  * passagens_anuais guarda uma linha por (ano letivo, turma de origem) ainda em vigor; uma segunda passagem da mesma
--    turma no mesmo ano é recusada com TURMAS_PASSAGEM_REPETIDA, na prévia e na confirmação.
--  * passagens_anuais_alunos guarda o resultado de cada aluno; um aluno só tem um resultado em vigor por ano letivo.
--    Na prévia, quem já teve resultado naquele ano (por exemplo, quem veio do 8º para o 9º ontem) sai da lista de
--    decisões e aparece à parte em "ja_avancaram", sem avanço.
--  * Correção de engano: turmas_desfazer_passagem_121 desfaz a passagem de UMA turma em até 7 dias, se nenhum aluno
--    dela mudou de turma depois. Reabre as matrículas de origem, apaga as criadas pela passagem, reativa as contas que a
--    passagem desativou e devolve a função "aluno" que a desativação encerrou (só essa; outras funções ficam para
--    Acessos e são contadas na resposta). Aluno cuja conta mudou de situação depois (reativada ou desativada de novo)
--    não é mexido e é contado em contas_a_revisar. Depois do prazo ou com alunos já mexidos, o caminho é aluno a aluno:
--    "Trocar turma" em Turmas e "Reativar" em Contas.
--  * Continuam: o recibo por (ator, versão) da 117 (repetir o mesmo pedido devolve o mesmo total), a proteção de contas
--    privilegiadas (_aluno_matricula_117 → _exigir_gestao_contas_066), a desativação ao concluir a última série ou sair
--    (alterar_situacao_conta da 100, que encerra as funções) e a auditoria por aluno (estrutura.passagem_aluno).
--    Novos eventos: estrutura.passagem_turma_registrada, estrutura.passagem_desfeita, estrutura.passagem_aluno_desfeita.
--
-- I-2. Uma só regra para contar alunos por etapa no assistente e em "Abrir": conta ativa de aluno com matrícula vigente
--    numa turma escolhida, ativa, do ciclo da campanha, com etapa e unidade ativas (_alunos_etapa_campanha_121).
--    "Abrir" recusa com ASSISTENTE_VAGAS_INSUFICIENTES e DETAIL em JSON: [{etapa, alunos, vagas, faltam}], que o
--    serviço transforma em frase com a etapa e quantas vagas faltam.
BEGIN;

DO $$
BEGIN
 IF to_regprocedure('sgtca.turmas_confirmar_passagem_117(uuid[],jsonb,text)') IS NULL
  OR to_regprocedure('sgtca._aluno_matricula_117(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._assistente_json_antes_111(uuid)') IS NULL
  OR to_regprocedure('sgtca._assistente_campanha_abrir_antes_111(uuid)') IS NULL
  OR to_regclass('sgtca._matriculas_campanha_118') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- I-1: registro por turma e ano letivo
CREATE TABLE sgtca.passagens_anuais (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ano_letivo integer NOT NULL CHECK (ano_letivo BETWEEN 2000 AND 2100),
    id_turma uuid NOT NULL REFERENCES sgtca.turmas_permanentes(id),
    id_ator uuid NOT NULL REFERENCES public.usuarios(id),
    versao text NOT NULL,
    realizada_em timestamptz NOT NULL,
    total integer NOT NULL CHECK (total >= 0),
    desfeita_em timestamptz,
    desfeita_por uuid REFERENCES public.usuarios(id),
    CHECK ((desfeita_em IS NULL) = (desfeita_por IS NULL)),
    CHECK (desfeita_em IS NULL OR desfeita_em >= realizada_em)
);
CREATE UNIQUE INDEX uq_passagem_anual_turma ON sgtca.passagens_anuais(ano_letivo,id_turma) WHERE desfeita_em IS NULL;

CREATE TABLE sgtca.passagens_anuais_alunos (
    id_passagem uuid NOT NULL REFERENCES sgtca.passagens_anuais(id),
    ano_letivo integer NOT NULL,
    id_aluno uuid NOT NULL REFERENCES public.usuarios(id),
    id_vinculo_origem uuid NOT NULL,
    id_vinculo_destino uuid,
    resultado text NOT NULL CHECK (resultado IN ('avanco','repetencia','saida','conclusao')),
    desativou boolean NOT NULL,
    funcao_aluno_encerrada boolean NOT NULL,
    outras_funcoes_encerradas integer NOT NULL CHECK (outras_funcoes_encerradas >= 0),
    desfeita boolean NOT NULL DEFAULT false,
    -- Instante do evento conta.desativada que a própria passagem gerou (só quando desativou). O desfazer usa esse marco
    -- para saber se a conta mudou de situação depois (reativada ou desativada de novo por outra pessoa).
    desativada_em timestamptz,
    CHECK (NOT desativou OR desativada_em IS NOT NULL),
    PRIMARY KEY (id_passagem,id_aluno)
);
CREATE UNIQUE INDEX uq_passagem_anual_aluno ON sgtca.passagens_anuais_alunos(ano_letivo,id_aluno) WHERE NOT desfeita;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['passagens_anuais','passagens_anuais_alunos'] LOOP
        EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner', t);
        EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY dono_controlado ON sgtca.%I TO sgtca_owner USING (true) WITH CHECK (true)', t);
        EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC, anon, authenticated, service_role, sgtca_api, sgtca_document_worker, sgtca_upload_maintenance', t);
    END LOOP;
END $$;

-- Ano letivo que se encerra na passagem (horário de Brasília): jul–dez = o próprio ano; jan–jun = o ano anterior.
CREATE FUNCTION sgtca._ano_letivo_passagem_121(p_instante timestamptz) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT extract(year FROM (p_instante AT TIME ZONE 'America/Sao_Paulo') - interval '6 months')::integer
$$;

-- Prévia: as decisões ficam só com quem ainda não teve resultado no ano letivo; os demais saem à parte.
CREATE FUNCTION sgtca._passagem_turmas_121(p_turmas uuid[], p_ano integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_turmas jsonb; v_alunos jsonb; v_ja jsonb;
BEGIN
    IF cardinality(p_turmas) IS NULL OR cardinality(p_turmas) NOT BETWEEN 1 AND 5
        OR (SELECT count(DISTINCT t) FROM unnest(p_turmas) t)<>cardinality(p_turmas)
        OR (SELECT count(*) FROM sgtca._turmas_ativas_117 WHERE id=ANY(p_turmas))<>cardinality(p_turmas) THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    IF EXISTS (SELECT 1 FROM sgtca.passagens_anuais p
               WHERE p.ano_letivo=p_ano AND p.id_turma=ANY(p_turmas) AND p.desfeita_em IS NULL) THEN
        RAISE EXCEPTION 'TURMAS_PASSAGEM_REPETIDA';
    END IF;
    WITH origens AS (
        SELECT t.id, t.ordem, t.ordem = (SELECT max(ordem) FROM sgtca.series_academicas) AS final,
            d.id AS id_destino
        FROM sgtca._turmas_ativas_117 t
        LEFT JOIN sgtca._turmas_ativas_117 d ON d.ordem=t.ordem+1 AND d.id_unidade=t.id_unidade
        WHERE t.id=ANY(p_turmas)
    ), matriculas AS (
        SELECT r.*, m.id AS id_vinculo, m.id_aluno, u.nome, u.ativo, ja.realizada_em AS ja_em, ja.id_turma AS ja_turma,
            ja.resultado AS ja_resultado
        FROM origens r
        JOIN sgtca.matriculas_permanentes m ON m.id_turma=r.id AND m.fim_em IS NULL
        JOIN public.usuarios u ON u.id=m.id_aluno
        LEFT JOIN LATERAL (
            SELECT p.realizada_em, p.id_turma, a.resultado FROM sgtca.passagens_anuais_alunos a
            JOIN sgtca.passagens_anuais p ON p.id=a.id_passagem
            WHERE a.id_aluno=m.id_aluno AND a.ano_letivo=p_ano AND NOT a.desfeita
        ) ja ON true
    )
    SELECT (SELECT COALESCE(jsonb_agg(to_jsonb(o) ORDER BY o.id),'[]'::jsonb) FROM origens o),
        COALESCE(jsonb_agg(jsonb_build_object(
            'id_aluno',x.id_aluno,'nome',x.nome,'ativo',x.ativo,'id_vinculo',x.id_vinculo,
            'id_turma',x.id,'id_destino',x.id_destino,
            'resultado',CASE WHEN x.ativo IS NOT TRUE THEN 'saida' WHEN x.final THEN 'conclusao' ELSE 'avanco' END)
            ORDER BY x.ordem,x.nome,x.id_aluno) FILTER (WHERE x.ja_em IS NULL), '[]'::jsonb),
        COALESCE(jsonb_agg(jsonb_build_object(
            'id_aluno',x.id_aluno,'nome',x.nome,'ativo',x.ativo,'id_vinculo',x.id_vinculo,'id_turma',x.id,
            'id_turma_passagem',x.ja_turma,'resultado_passagem',x.ja_resultado,'passagem_em',x.ja_em)
            ORDER BY x.ordem,x.nome,x.id_aluno) FILTER (WHERE x.ja_em IS NOT NULL), '[]'::jsonb)
    INTO v_turmas,v_alunos,v_ja FROM matriculas x;
    IF jsonb_array_length(v_alunos)+jsonb_array_length(v_ja)>5000 THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    RETURN jsonb_build_object('ano_letivo',p_ano,'alunos',v_alunos,'ja_avancaram',v_ja,
        'versao',encode(sha256(convert_to(jsonb_build_array(p_ano,v_turmas,v_alunos,v_ja)::text,'UTF8')),'hex'));
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_prever_passagem_117(p_turmas uuid[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    RETURN sgtca._passagem_turmas_121(p_turmas, sgtca._ano_letivo_passagem_121(clock_timestamp()));
END $$;

CREATE OR REPLACE FUNCTION sgtca.turmas_confirmar_passagem_117(p_turmas uuid[], p_alunos jsonb, p_versao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_previa jsonb; v_hash text; v_turmas jsonb; v_recibo sgtca.passagens_turmas%ROWTYPE;
        v_total integer; r record; v_destino uuid; v_novo uuid; v_agora timestamptz; v_inicio timestamptz;
        v_ano integer; v_lote timestamptz; v_ativo boolean; v_func_aluno boolean; v_outras integer; v_passagem uuid; v_desat timestamptz;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF p_versao IS NULL OR p_versao !~ '^[0-9a-f]{64}$'
        OR cardinality(p_turmas) IS NULL OR cardinality(p_turmas) NOT BETWEEN 1 AND 5
        OR (SELECT count(DISTINCT t) FROM unnest(p_turmas) t)<>cardinality(p_turmas)
        OR jsonb_typeof(p_alunos) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    v_total := jsonb_array_length(p_alunos);
    IF v_total NOT BETWEEN 1 AND 5000 OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_alunos) a
        WHERE jsonb_typeof(a) IS DISTINCT FROM 'object'
           OR (a->>'id_vinculo') IS NULL OR (a->>'id_vinculo') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
           OR (a->>'resultado') IS NULL OR (a->>'resultado') NOT IN ('avanco','repetencia','saida','conclusao')
    ) THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    IF (SELECT count(DISTINCT id_vinculo) FROM jsonb_to_recordset(p_alunos) a(id_vinculo uuid))<>v_total THEN
        RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA';
    END IF;
    SELECT jsonb_agg(t ORDER BY t) INTO v_turmas FROM unnest(p_turmas) t;
    SELECT encode(sha256(convert_to(jsonb_build_array(v_turmas,jsonb_agg(to_jsonb(a) ORDER BY a.id_vinculo))::text,'UTF8')),'hex')
    INTO v_hash FROM jsonb_to_recordset(p_alunos) a(id_vinculo uuid, resultado text);

    PERFORM sgtca._travar_turmas_117();
    -- Idempotência da 117: o mesmo pedido repetido devolve o recibo, antes de qualquer outra conferência.
    SELECT * INTO v_recibo FROM sgtca.passagens_turmas WHERE id_ator=v_ator AND versao=p_versao;
    IF FOUND THEN
        IF v_recibo.decisoes_hash IS DISTINCT FROM v_hash THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;
        RETURN jsonb_build_object('total',v_recibo.total);
    END IF;

    PERFORM codigo FROM sgtca.series_academicas ORDER BY codigo FOR SHARE;
    PERFORM t.id FROM sgtca.turmas_permanentes t JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa
      JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade ORDER BY t.id FOR SHARE OF t,e,u;

    v_ano := sgtca._ano_letivo_passagem_121(clock_timestamp());
    v_previa := sgtca._passagem_turmas_121(p_turmas, v_ano);   -- recusa turma já passada neste ano letivo
    IF v_previa->>'versao' IS DISTINCT FROM p_versao OR jsonb_array_length(v_previa->'alunos')<>v_total
        OR EXISTS (
            SELECT 1 FROM jsonb_to_recordset(p_alunos) a(id_vinculo uuid)
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_previa->'alunos') p(id_vinculo uuid)
                WHERE p.id_vinculo=a.id_vinculo)
        ) THEN RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA'; END IF;

    -- A lista original fica materializada antes de atualizar qualquer matrícula (trava e proteção de cada conta).
    FOR r IN SELECT p.*, a.resultado
        FROM jsonb_to_recordset(v_previa->'alunos') p(id_aluno uuid,id_vinculo uuid,id_turma uuid,id_destino uuid)
        JOIN jsonb_to_recordset(p_alunos) a(id_vinculo uuid,resultado text) USING(id_vinculo)
        ORDER BY p.id_aluno
    LOOP
        PERFORM sgtca._aluno_matricula_117(r.id_aluno,r.resultado IN ('saida','conclusao'));
    END LOOP;
    IF sgtca._passagem_turmas_121(p_turmas, v_ano)->>'versao' IS DISTINCT FROM p_versao THEN
        RAISE EXCEPTION 'TURMAS_MATRICULA_ALTERADA';
    END IF;

    v_lote := clock_timestamp();
    INSERT INTO sgtca.passagens_anuais(ano_letivo,id_turma,id_ator,versao,realizada_em,total)
    SELECT v_ano, t, v_ator, p_versao, v_lote,
        (SELECT count(*) FROM jsonb_to_recordset(v_previa->'alunos') p(id_turma uuid) WHERE p.id_turma=t)
    FROM unnest(p_turmas) t ORDER BY t;

    FOR r IN SELECT p.*, a.resultado AS decisao
        FROM jsonb_to_recordset(v_previa->'alunos') p(id_aluno uuid,id_vinculo uuid,id_turma uuid,id_destino uuid)
        JOIN jsonb_to_recordset(p_alunos) a(id_vinculo uuid,resultado text) USING(id_vinculo)
        ORDER BY p.id_aluno
    LOOP
        IF (r.decisao='avanco' AND r.id_destino IS NULL)
            OR (r.decisao='conclusao' AND NOT EXISTS (
                SELECT 1 FROM sgtca._turmas_ativas_117 t WHERE t.id=r.id_turma
                    AND t.ordem=(SELECT max(ordem) FROM sgtca.series_academicas)
            )) THEN RAISE EXCEPTION 'TURMAS_DESTINO_INVALIDO'; END IF;
        v_destino := CASE r.decisao WHEN 'avanco' THEN r.id_destino WHEN 'repetencia' THEN r.id_turma END;
        SELECT inicio_em INTO STRICT v_inicio FROM sgtca.matriculas_permanentes WHERE id=r.id_vinculo AND fim_em IS NULL;
        v_agora := greatest(clock_timestamp(),v_inicio + interval '1 microsecond');
        UPDATE sgtca.matriculas_permanentes SET fim_em=v_agora WHERE id=r.id_vinculo;
        v_novo := NULL; v_func_aluno := false; v_outras := 0; v_desat := NULL;
        SELECT u.ativo IS TRUE INTO STRICT v_ativo FROM public.usuarios u WHERE u.id=r.id_aluno;
        IF v_destino IS NULL THEN
            IF v_ativo THEN
                -- O que a desativação (100) vai encerrar, para que "desfazer" saiba o que devolver.
                SELECT COALESCE(bool_or(a.funcao_codigo='aluno'),false), count(*) FILTER (WHERE a.funcao_codigo<>'aluno')
                INTO v_func_aluno, v_outras
                FROM sgtca.atribuicoes_funcoes a
                WHERE a.id_usuario=r.id_aluno AND a.revogada_em IS NULL
                  AND COALESCE(a.fim_em,'infinity'::timestamptz) > clock_timestamp();
            END IF;
            PERFORM sgtca.alterar_situacao_conta(r.id_aluno,false,
                CASE WHEN r.decisao='conclusao' THEN 'Finalizou o percurso na escola.' ELSE 'Saiu da escola.' END);
            IF v_ativo THEN
                SELECT max(e.ocorrido_em) INTO v_desat FROM sgtca.eventos_auditoria e
                WHERE e.acao='conta.desativada' AND e.recurso='usuario' AND e.id_recurso=r.id_aluno;
            END IF;
        ELSE
            INSERT INTO sgtca.matriculas_permanentes(id_turma,id_aluno,inicio_em)
            VALUES (v_destino,r.id_aluno,v_agora) RETURNING id INTO v_novo;
        END IF;
        SELECT p.id INTO STRICT v_passagem FROM sgtca.passagens_anuais p
        WHERE p.ano_letivo=v_ano AND p.id_turma=r.id_turma AND p.desfeita_em IS NULL;
        INSERT INTO sgtca.passagens_anuais_alunos(id_passagem,ano_letivo,id_aluno,id_vinculo_origem,id_vinculo_destino,
            resultado,desativou,funcao_aluno_encerrada,outras_funcoes_encerradas,desativada_em)
        VALUES (v_passagem,v_ano,r.id_aluno,r.id_vinculo,v_novo,r.decisao,v_destino IS NULL AND v_ativo,v_func_aluno,v_outras,v_desat);
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_aluno','matricula_permanente',r.id_vinculo,
            jsonb_build_object('id_aluno',r.id_aluno,'resultado',r.decisao,'id_turma_origem',r.id_turma,
                'id_turma_destino',v_destino,'id_vinculo_destino',v_novo,'ano_letivo',v_ano));
    END LOOP;
    FOR r IN SELECT p.id, p.id_turma, p.total FROM sgtca.passagens_anuais p
             WHERE p.ano_letivo=v_ano AND p.id_turma=ANY(p_turmas) AND p.desfeita_em IS NULL ORDER BY p.id_turma
    LOOP
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_turma_registrada','turma_permanente',r.id_turma,
            jsonb_build_object('id_passagem',r.id,'ano_letivo',v_ano,'total',r.total));
    END LOOP;
    INSERT INTO sgtca.passagens_turmas(id_ator,versao,decisoes_hash,total) VALUES(v_ator,p_versao,v_hash,v_total);
    RETURN jsonb_build_object('total',v_total,'ano_letivo',v_ano);
END $$;

-- Passagens em vigor no ano letivo atual, para a tela marcar as turmas já passadas e oferecer "Desfazer".
CREATE FUNCTION sgtca.turmas_passagens_121() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c_prazo CONSTANT interval := interval '7 days'; v_agora timestamptz := clock_timestamp(); v_ano integer;
BEGIN
    PERFORM sgtca.turmas_autorizar_114();
    v_ano := sgtca._ano_letivo_passagem_121(v_agora);
    RETURN jsonb_build_object('ano_letivo',v_ano,'prazo_desfazer_dias',7,'passagens',COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id',p.id,'id_turma',p.id_turma,'nome',s.nome,'realizada_em',p.realizada_em,
            'total',p.total,'ator',u.nome,'ano_letivo',p.ano_letivo,'desfazer_ate',p.realizada_em+c_prazo,
            'pode_desfazer',v_agora<=p.realizada_em+c_prazo)
            ORDER BY s.ordem,p.id)
        FROM sgtca.passagens_anuais p
        JOIN sgtca.turmas_permanentes t ON t.id=p.id_turma
        JOIN sgtca.series_academicas s ON s.codigo=t.serie_codigo
        JOIN public.usuarios u ON u.id=p.id_ator
        -- Do ano letivo corrente, mais as de um ano letivo anterior que ainda podem ser desfeitas (feita em 28/06, por
        -- exemplo, continua na tela depois de 1º de julho até o fim dos 7 dias).
        WHERE p.desfeita_em IS NULL AND (p.ano_letivo=v_ano OR v_agora<=p.realizada_em+c_prazo)),'[]'::jsonb));
END $$;

-- Desfaz a passagem de uma turma (engano recente). Recusa se algum aluno dela já mudou de turma.
-- Aluno cuja conta mudou de situação depois da passagem (reativada ou desativada de novo, por qualquer motivo) não é
-- mexido: nem a conta nem as matrículas voltam, e ele é contado em contas_a_revisar. Reabrir a matrícula de uma conta que
-- a secretaria deixou desativada deixaria o estado incoerente (matrícula vigente em conta inativa), e reabri-la numa conta
-- reativada desfaria uma decisão posterior de outra pessoa; por isso o aluno inteiro fica como está.
CREATE FUNCTION sgtca.turmas_desfazer_passagem_121(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE c_prazo CONSTANT interval := interval '7 days';
        v_ator uuid; v_p sgtca.passagens_anuais%ROWTYPE; r record; v_reativadas integer := 0; v_revisar integer := 0; v_revisar_contas integer := 0;
        v_agora timestamptz; v_mudou boolean; v_nomes jsonb := '[]'::jsonb;
BEGIN
    v_ator := sgtca.turmas_autorizar_114();
    IF p_id IS NULL THEN RAISE EXCEPTION 'TURMAS_ENTRADA_INVALIDA'; END IF;
    PERFORM sgtca._travar_turmas_117();
    SELECT * INTO v_p FROM sgtca.passagens_anuais WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'TURMAS_PASSAGEM_NAO_ENCONTRADA'; END IF;
    IF v_p.desfeita_em IS NOT NULL THEN
        RETURN jsonb_build_object('id',v_p.id,'desfeita',true,'total',v_p.total,'reativadas',0,'funcoes_a_revisar',0,'contas_a_revisar',0,
            'alunos_a_revisar','[]'::jsonb);
    END IF;
    v_agora := clock_timestamp();
    IF v_agora > v_p.realizada_em + c_prazo THEN RAISE EXCEPTION 'TURMAS_PASSAGEM_PRAZO'; END IF;
    PERFORM sgtca._exigir_turma_ativa_117(v_p.id_turma);

    -- Mesma proteção da passagem: trava de cada conta e recusa de conta privilegiada ou que não é de aluno.
    FOR r IN SELECT a.id_aluno FROM sgtca.passagens_anuais_alunos a WHERE a.id_passagem=p_id ORDER BY a.id_aluno LOOP
        PERFORM sgtca._aluno_matricula_117(r.id_aluno,true);
    END LOOP;
    IF EXISTS (
        SELECT 1 FROM sgtca.passagens_anuais_alunos a
        WHERE a.id_passagem=p_id AND (
            NOT EXISTS (SELECT 1 FROM sgtca.matriculas_permanentes o
                        WHERE o.id=a.id_vinculo_origem AND o.id_aluno=a.id_aluno AND o.id_turma=v_p.id_turma AND o.fim_em IS NOT NULL)
            OR (a.id_vinculo_destino IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM sgtca.matriculas_permanentes d WHERE d.id=a.id_vinculo_destino AND d.fim_em IS NULL))
            OR (a.id_vinculo_destino IS NULL AND EXISTS (
                SELECT 1 FROM sgtca.matriculas_permanentes d WHERE d.id_aluno=a.id_aluno AND d.fim_em IS NULL))
            OR EXISTS (SELECT 1 FROM sgtca.matriculas_permanentes m
                       WHERE m.id_aluno=a.id_aluno AND m.inicio_em > v_p.realizada_em AND m.id IS DISTINCT FROM a.id_vinculo_destino))
    ) THEN RAISE EXCEPTION 'TURMAS_PASSAGEM_ALTERADA'; END IF;

    FOR r IN SELECT a.*, u.ativo, u.nome FROM sgtca.passagens_anuais_alunos a JOIN public.usuarios u ON u.id=a.id_aluno
             WHERE a.id_passagem=p_id ORDER BY a.id_aluno LOOP
        -- A conta só é da passagem se continua como ela deixou: inativa e sem evento de situação depois do dela.
        v_mudou := r.desativou AND (r.ativo IS TRUE OR EXISTS (
            SELECT 1 FROM sgtca.eventos_auditoria e
            WHERE e.recurso='usuario' AND e.id_recurso=r.id_aluno AND e.acao IN ('conta.reativada','conta.desativada')
              AND e.ocorrido_em > r.desativada_em));
        IF v_mudou THEN
            v_revisar_contas := v_revisar_contas + 1;
            v_nomes := v_nomes || to_jsonb(r.nome);
            PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_aluno_desfeita','matricula_permanente',r.id_vinculo_origem,
                jsonb_build_object('id_aluno',r.id_aluno,'resultado',r.resultado,'id_passagem',p_id,'ano_letivo',v_p.ano_letivo,
                    'id_vinculo_destino',r.id_vinculo_destino,'revertido',false,'motivo','conta_alterada_depois'));
            CONTINUE;
        END IF;
        IF r.id_vinculo_destino IS NOT NULL THEN
            DELETE FROM sgtca.matriculas_permanentes WHERE id=r.id_vinculo_destino;
        END IF;
        UPDATE sgtca.matriculas_permanentes SET fim_em=NULL WHERE id=r.id_vinculo_origem;
        IF r.desativou THEN
            PERFORM sgtca.alterar_situacao_conta(r.id_aluno,true,'Passagem de ano desfeita pela secretaria.');
            v_reativadas := v_reativadas + 1;
            IF r.funcao_aluno_encerrada AND EXISTS (SELECT 1 FROM sgtca.funcoes_institucionais f WHERE f.codigo='aluno' AND f.ativa)
               AND NOT EXISTS (SELECT 1 FROM sgtca.atribuicoes_funcoes a WHERE a.id_usuario=r.id_aluno AND a.funcao_codigo='aluno'
                   AND a.revogada_em IS NULL AND COALESCE(a.fim_em,'infinity'::timestamptz) > clock_timestamp()) THEN
                -- Mesmo caminho interno da 066 para a função do aluno (insere e grava funcao.concedida). conceder_funcao
                -- exige permissoes.gerenciar, que a secretaria não tem; esta função interna não tem essa exigência.
                PERFORM sgtca._funcao_inicial_conta_066(r.id_aluno,'aluno',v_ator);
            END IF;
            v_revisar := v_revisar + r.outras_funcoes_encerradas;
        END IF;
        PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_aluno_desfeita','matricula_permanente',r.id_vinculo_origem,
            jsonb_build_object('id_aluno',r.id_aluno,'resultado',r.resultado,'id_passagem',p_id,'ano_letivo',v_p.ano_letivo,
                'id_vinculo_destino',r.id_vinculo_destino));
    END LOOP;
    UPDATE sgtca.passagens_anuais_alunos SET desfeita=true WHERE id_passagem=p_id;
    UPDATE sgtca.passagens_anuais SET desfeita_em=v_agora, desfeita_por=v_ator WHERE id=p_id;
    -- Sem o recibo, o mesmo pedido de passagem volta a ser conferido (e recusado se outra turma do lote seguir passada).
    DELETE FROM sgtca.passagens_turmas WHERE versao=v_p.versao;
    PERFORM sgtca._registrar_evento(v_ator,'estrutura.passagem_desfeita','turma_permanente',v_p.id_turma,
        jsonb_build_object('id_passagem',p_id,'ano_letivo',v_p.ano_letivo,'total',v_p.total,'reativadas',v_reativadas,
            'funcoes_a_revisar',v_revisar,'contas_a_revisar',v_revisar_contas));
    RETURN jsonb_build_object('id',p_id,'desfeita',true,'total',v_p.total,'reativadas',v_reativadas,'funcoes_a_revisar',v_revisar,
        'contas_a_revisar',v_revisar_contas,'alunos_a_revisar',v_nomes);
END $$;

-- ---------------------------------------------------------------- I-2: uma regra de contagem por etapa
-- Alunos que contam para as vagas de cada etapa de uma campanha: conta ativa de aluno, matrícula vigente (permanente ou
-- anual) numa turma escolhida, ativa e do ciclo da campanha, com etapa e unidade ativas.
CREATE FUNCTION sgtca._alunos_etapa_campanha_121(p_campanha uuid, p_agora timestamptz)
RETURNS TABLE(id_etapa uuid, alunos integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT t.id_etapa, count(DISTINCT v.id_aluno)::integer
    FROM sgtca.elegibilidades_campanhas ec
    JOIN sgtca.campanhas_academicas c ON c.id=ec.id_campanha
    JOIN sgtca._turmas_campanha_ativas_118 t ON t.id=ec.id_turma AND t.id_ciclo=c.id_ciclo AND NOT t.legado
    JOIN sgtca.etapas_academicas e ON e.id=t.id_etapa AND e.ativa AND NOT e.legado
    JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa AND NOT u.legado
    JOIN sgtca._matriculas_campanha_118 v ON v.id_turma=t.id AND NOT v.legado
         AND v.inicio_em<=p_agora AND (v.fim_em IS NULL OR v.fim_em>p_agora)
    JOIN public.usuarios a ON a.id=v.id_aluno AND a.ativo IS TRUE AND a.funcao::text='aluno'
    WHERE ec.id_campanha=p_campanha
    GROUP BY t.id_etapa
$$;

-- Mesmo corpo da 118; muda só a contagem: por turma, conta ativa de aluno (as duas fontes); por etapa, a função acima.
CREATE OR REPLACE FUNCTION sgtca._assistente_json_antes_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_ci sgtca.ciclos_academicos; v_agora timestamptz := clock_timestamp();
 v_turmas jsonb; v_etapas jsonb; v_orient jsonb; v_origem jsonb; v_prazos jsonb; v_por_etapa jsonb; v_alunos integer; v_vagas integer;
 v_n_etapas integer; v_pend jsonb := '[]'::jsonb; v_sel uuid[];
BEGIN
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 SELECT * INTO v_ci FROM sgtca.ciclos_academicos WHERE id=v_c.id_ciclo;
 -- Catálogo permanente, com seleção histórica traduzida para o mesmo ID em qualquer ano.
 WITH grades AS (
  SELECT p.id,'SERIE-'||s.codigo AS codigo,s.nome,p.id_etapa,s.ordem,
   (SELECT count(*) FROM sgtca.matriculas_permanentes m JOIN public.usuarios u ON u.id=m.id_aluno AND u.ativo IS TRUE AND u.funcao::text='aluno'
     WHERE m.id_turma=p.id AND m.inicio_em<=v_agora AND (m.fim_em IS NULL OR m.fim_em>v_agora)) AS alunos,
   EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
      WHERE ec.id_campanha=p_campanha AND t.id_turma_permanente=p.id) AS selecionada
  FROM sgtca.turmas_permanentes p JOIN sgtca.series_academicas s ON s.codigo=p.serie_codigo
  WHERE p.ativa
  UNION ALL
  SELECT t.id,t.codigo,t.nome,t.id_etapa,100,
   (SELECT count(*) FROM sgtca._matriculas_campanha_118 m JOIN public.usuarios u ON u.id=m.id_aluno AND u.ativo IS TRUE AND u.funcao::text='aluno'
      WHERE m.id_turma=t.id AND NOT m.legado AND m.inicio_em<=v_agora AND (m.fim_em IS NULL OR m.fim_em>v_agora)),
   EXISTS(SELECT 1 FROM sgtca.elegibilidades_campanhas ec WHERE ec.id_campanha=p_campanha AND ec.id_turma=t.id)
  FROM sgtca.turmas_academicas t
  WHERE t.id_ciclo=v_c.id_ciclo AND t.ativa AND NOT t.legado AND t.id_turma_permanente IS NULL
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',g.id,'codigo',g.codigo,'nome',g.nome,
    'etapa',jsonb_build_object('id',e.id,'nome',e.nome),'alunos',g.alunos,'selecionada',g.selecionada)
   ORDER BY g.ordem,g.codigo),'[]'::jsonb) INTO v_turmas
 FROM grades g JOIN sgtca.etapas_academicas e ON e.id=g.id_etapa AND e.ativa AND NOT e.legado
 JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade AND u.ativa AND NOT u.legado;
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
 -- Por etapa educacional das turmas escolhidas: alunos da etapa (mesma regra de "Abrir") x vagas dos orientadores nela.
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',e.id,'nome',e.nome,'unidade',u.nome,'turmas',x.turmas,'alunos',COALESCE(n.alunos,0),
    'vagas',(SELECT COALESCE(sum(sgtca._vagas_etapa_110(o,e.id)),0) FROM jsonb_array_elements(v_orient) o),
    'orientadores',(SELECT count(*) FROM jsonb_array_elements(v_orient) o WHERE sgtca._vagas_etapa_110(o,e.id)>0))
   ORDER BY u.nome,e.nome),'[]'::jsonb) INTO v_por_etapa
  FROM (SELECT (t->'etapa'->>'id')::uuid AS id_etapa, count(*) AS turmas
          FROM jsonb_array_elements(v_turmas) t WHERE (t->>'selecionada')::boolean GROUP BY 1) x
  JOIN sgtca.etapas_academicas e ON e.id=x.id_etapa JOIN sgtca.unidades_academicas u ON u.id=e.id_unidade
  LEFT JOIN sgtca._alunos_etapa_campanha_121(p_campanha,v_agora) n ON n.id_etapa=x.id_etapa;
 SELECT COALESCE(sum((p->>'alunos')::integer),0) INTO v_alunos FROM jsonb_array_elements(v_por_etapa) p;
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

-- Mesmo corpo da 118; as duas recusas por vagas usam a contagem acima e dizem, no DETAIL, a etapa e quantas faltam.
CREATE OR REPLACE FUNCTION sgtca._assistente_campanha_abrir_antes_111(p_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_c sgtca.campanhas_academicas; v_r sgtca.rascunhos_campanha; v_estado jsonb; v_pend jsonb; v_res jsonb;
 v_falta jsonb;
BEGIN
 v_ator := sgtca._exigir_rascunho_085(p_campanha);
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_campanha;
 SELECT * INTO v_r FROM sgtca.rascunhos_campanha WHERE id_campanha=p_campanha;
 -- Trava cada referência escolhida, inclusive a série permanente, antes de publicar.
 PERFORM sgtca._turma_campanha_118(v_c.id_ciclo,COALESCE(t.id_turma_permanente,t.id))
 FROM sgtca.elegibilidades_campanhas ec JOIN sgtca.turmas_academicas t ON t.id=ec.id_turma
 WHERE ec.id_campanha=p_campanha ORDER BY COALESCE(t.id_turma_permanente,t.id);
 PERFORM sgtca._sincronizar_ofertas_085(p_campanha,v_ator);
 v_estado := sgtca._assistente_json_085(p_campanha);
 v_pend := v_estado->'pendencias';
 IF v_pend ? 'turmas' THEN RAISE EXCEPTION 'ASSISTENTE_SEM_TURMAS'; END IF;
 IF v_pend ? 'orientadores' THEN RAISE EXCEPTION 'ASSISTENTE_SEM_ORIENTADORES'; END IF;
 IF v_pend ? 'orientador_inapto' THEN RAISE EXCEPTION 'SGTCA_PROFESSOR_NAO_AUTORIZADO'; END IF;
 IF v_pend ? 'orientador_sem_vagas' THEN RAISE EXCEPTION 'ASSISTENTE_ORIENTADOR_SEM_VAGAS'; END IF;
 IF v_pend ? 'vagas' THEN
  SELECT jsonb_agg(jsonb_build_object('etapa',p->>'nome','alunos',(p->>'alunos')::integer,'vagas',(p->>'vagas')::integer,
     'faltam',(p->>'alunos')::integer-(p->>'vagas')::integer) ORDER BY p->>'nome')
    INTO v_falta FROM jsonb_array_elements(v_estado->'por_etapa') p WHERE (p->>'vagas')::integer<(p->>'alunos')::integer;
  RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES' USING DETAIL = COALESCE(v_falta,'[]'::jsonb)::text;
 END IF;
 IF v_pend ? 'datas' OR v_pend ? 'encerramento_passado' THEN RAISE EXCEPTION 'ASSISTENTE_DATAS_INVALIDAS'; END IF;
 -- Vagas por etapa nas ofertas (a fonte que a inscrição usa), com a mesma contagem de alunos do assistente.
 SELECT jsonb_agg(jsonb_build_object('etapa',e.nome,'alunos',a.alunos,'vagas',a.vagas,'faltam',a.alunos-a.vagas) ORDER BY e.nome)
   INTO v_falta
   FROM (SELECT n.id_etapa, n.alunos, (SELECT COALESCE(sum(o.capacidade),0)::integer FROM sgtca.ofertas_orientacao o
                 WHERE o.id_campanha=p_campanha AND o.id_etapa=n.id_etapa AND o.ativa IS TRUE) AS vagas
           FROM sgtca._alunos_etapa_campanha_121(p_campanha,clock_timestamp()) n) a
   JOIN sgtca.etapas_academicas e ON e.id=a.id_etapa
  WHERE a.alunos > a.vagas;
 IF v_falta IS NOT NULL THEN
  RAISE EXCEPTION 'ASSISTENTE_VAGAS_INSUFICIENTES' USING DETAIL = v_falta::text;
 END IF;
 v_res := sgtca.configurar_campanha(p_campanha,'agendada',v_r.abre_em,v_r.encerra_em,NULL);
 UPDATE sgtca.rascunhos_campanha SET passo=5, concluido_em=clock_timestamp(), atualizado_por=v_ator, atualizado_em=clock_timestamp() WHERE id_campanha=p_campanha;
 PERFORM sgtca._registrar_evento(v_ator,'campanha.assistente_concluido','campanha',p_campanha,
  jsonb_build_object('abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em,'turmas',v_estado->'totais'->'turmas','orientadores',v_estado->'totais'->'orientadores'));
 RETURN jsonb_build_object('id',p_campanha,'estado',sgtca._campanha_estado_efetivo('agendada',v_r.abre_em,v_r.encerra_em,clock_timestamp()),
  'abre_em',v_r.abre_em,'encerra_em',v_r.encerra_em,'agora_servidor',clock_timestamp());
END $$;

-- ---------------------------------------------------------------- donos e permissões
DO $$
DECLARE f regprocedure;
BEGIN
    FOREACH f IN ARRAY ARRAY[
        'sgtca._ano_letivo_passagem_121(timestamptz)'::regprocedure,
        'sgtca._passagem_turmas_121(uuid[],integer)'::regprocedure,
        'sgtca._alunos_etapa_campanha_121(uuid,timestamptz)'::regprocedure,
        'sgtca.turmas_passagens_121()'::regprocedure,
        'sgtca.turmas_desfazer_passagem_121(uuid)'::regprocedure,
        'sgtca.turmas_prever_passagem_117(uuid[])'::regprocedure,
        'sgtca.turmas_confirmar_passagem_117(uuid[],jsonb,text)'::regprocedure,
        'sgtca._assistente_json_antes_111(uuid)'::regprocedure,
        'sgtca._assistente_campanha_abrir_antes_111(uuid)'::regprocedure
    ] LOOP
        EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
        IF f::text LIKE 'sgtca.turmas_%' THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f);
        END IF;
    END LOOP;
END $$;

COMMIT;
