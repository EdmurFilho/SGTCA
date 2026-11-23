-- F3-X (decisão do dono, 22/11/2026): desativar uma conta ENCERRA as funções dela; reativar NÃO as devolve.
-- Nenhuma migração anterior é editada; a 066 (alterar_situacao_conta) é substituída aqui com o mesmo contrato.
--
-- 1) alterar_situacao_conta: ao desativar, na MESMA transação, cada atribuição ainda vigente ou agendada da conta é
--    encerrada e auditada (funcao.encerrada, um evento por atribuição, com causa = conta_desativada):
--      * já iniciada  -> fim_em = agora (a atribuição "ganha data de fim agora");
--      * agendada (início no futuro) -> revogada pelo próprio ator, porque fim_em precisa ser posterior ao início
--        (chk_atribuicao_vigencia); sem isso ela passaria a valer depois e voltaria numa reativação.
--    O evento conta.desativada passa a levar funcoes_encerradas (número). Reativar só muda a situação: as funções
--    ficam encerradas e precisam ser concedidas de novo (em Acessos).
--    Trava da conta-alvo (sgtca:auth:<id>, a mesma de conceder_funcao/revogar_funcao): uma concessão concorrente
--    espera ou é recusada (SGTCA_AUTORIZACAO_OCUPADA), e a concessão já recusa conta inativa (008).
-- 2) Resíduo: atribuições vigentes ou agendadas de contas que JÁ estão desativadas recebem o mesmo encerramento. Um
--    único evento de migração (funcao.encerradas_contas_inativas) grava só as contagens, sem nomes nem ids. Agendada sem
--    ninguém em nome de quem revogar (sem conta.desativada nem concedida_por) ou barrada pelo último gestor fica aberta
--    e entra na contagem nao_encerradas.
--    Reaplicar não encontra nada e não grava outro evento.
-- Sem efeito em: exportação dos próprios dados (069; lista todas as atribuições, inclusive as encerradas) e exclusão
-- de conta pelo painel (071; continua revogando o que tiver revogada_em nulo, encerrado ou não).
BEGIN;

DO $$
BEGIN
 IF to_regprocedure('sgtca.alterar_situacao_conta(uuid,boolean,text)') IS NULL
  OR to_regprocedure('sgtca._cadastro_situacao_usuario_066(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._exigir_gestao_contas_066(uuid,text)') IS NULL
  OR to_regprocedure('sgtca._conta_json_066(uuid,uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- Encerra as atribuições vigentes ou agendadas de uma conta, auditando cada uma. Uso interno (sem grant ao runtime).
CREATE OR REPLACE FUNCTION sgtca._encerrar_funcoes_conta_100(p_id uuid, p_ator uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_agora timestamptz := clock_timestamp(); r record; v_n integer := 0;
BEGIN
  IF p_id IS NULL OR p_ator IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  FOR r IN SELECT a.id, a.funcao_codigo, a.escopo_tipo, a.escopo_id, a.inicio_em
             FROM sgtca.atribuicoes_funcoes a
            WHERE a.id_usuario = p_id AND a.revogada_em IS NULL
              AND COALESCE(a.fim_em, 'infinity'::timestamptz) > v_agora
            ORDER BY a.id FOR UPDATE LOOP
    IF r.inicio_em < v_agora THEN
      UPDATE sgtca.atribuicoes_funcoes SET fim_em = v_agora WHERE id = r.id;
    ELSE
      -- Agendada: o gatilho da 066 (último gestor) vale também aqui.
      UPDATE sgtca.atribuicoes_funcoes
         SET revogada_em = v_agora, revogada_por = p_ator, motivo_revogacao = 'Conta desativada: função agendada encerrada.'
       WHERE id = r.id;
    END IF;
    PERFORM sgtca._registrar_evento(p_ator, 'funcao.encerrada', 'atribuicao_funcao', r.id,
      jsonb_build_object('id_usuario', p_id, 'funcao', r.funcao_codigo, 'escopo_tipo', r.escopo_tipo,
        'escopo_id', r.escopo_id, 'causa', 'conta_desativada', 'agendada', r.inicio_em >= v_agora));
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION sgtca.alterar_situacao_conta(p_id uuid, p_ativo boolean, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_motivo text := btrim(COALESCE(p_motivo, '')); v_atual boolean; v_encerradas integer := 0;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(p_id, NULL);
  IF p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
  IF p_ativo IS NULL OR char_length(v_motivo) NOT BETWEEN 8 AND 500 OR v_motivo ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  -- 100: mesma trava de conceder_funcao/revogar_funcao (008), tomada depois da do ator (exigir_ator).
  IF NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:' || p_id::text, 0)) THEN
    RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
  END IF;
  SELECT u.ativo INTO v_atual FROM public.usuarios u WHERE u.id = p_id;
  IF v_atual IS DISTINCT FROM p_ativo THEN
    PERFORM sgtca._cadastro_situacao_usuario_066(p_id, p_ativo);
    INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
    VALUES (p_id, false, 'legado', clock_timestamp())
    ON CONFLICT (id_usuario) DO UPDATE SET sessoes_validas_desde = clock_timestamp(), atualizada_em = clock_timestamp();
    -- 100: desativar encerra as funções; reativar não as devolve (nada é recriado aqui).
    IF p_ativo IS FALSE THEN v_encerradas := sgtca._encerrar_funcoes_conta_100(p_id, v_ator); END IF;
    PERFORM sgtca._registrar_evento(v_ator, CASE WHEN p_ativo THEN 'conta.reativada' ELSE 'conta.desativada' END,
      'usuario', p_id, CASE WHEN p_ativo THEN jsonb_build_object('motivo', v_motivo)
                            ELSE jsonb_build_object('motivo', v_motivo, 'funcoes_encerradas', v_encerradas) END);
  END IF;
  RETURN sgtca._conta_json_066(p_id, v_ator, sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE);
END $$;

ALTER FUNCTION sgtca._encerrar_funcoes_conta_100(uuid,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.alterar_situacao_conta(uuid,boolean,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._encerrar_funcoes_conta_100(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.alterar_situacao_conta(uuid,boolean,text)
  FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.alterar_situacao_conta(uuid,boolean,text) TO sgtca_api;

-- 2) Resíduo: contas já desativadas com atribuição vigente ou agendada (ex.: contas de teste do servidor).
DO $$
DECLARE v_agora timestamptz := clock_timestamp(); r record; v_por uuid;
  v_contas integer; v_fim integer := 0; v_rev integer := 0; v_pend integer := 0;
BEGIN
  SELECT count(DISTINCT a.id_usuario) INTO v_contas
    FROM sgtca.atribuicoes_funcoes a JOIN public.usuarios u ON u.id = a.id_usuario AND u.ativo IS NOT TRUE
   WHERE a.revogada_em IS NULL AND COALESCE(a.fim_em, 'infinity'::timestamptz) > v_agora;
  FOR r IN SELECT a.id, a.id_usuario, a.inicio_em, a.concedida_por
             FROM sgtca.atribuicoes_funcoes a JOIN public.usuarios u ON u.id = a.id_usuario AND u.ativo IS NOT TRUE
            WHERE a.revogada_em IS NULL AND COALESCE(a.fim_em, 'infinity'::timestamptz) > v_agora
            ORDER BY a.id FOR UPDATE OF a LOOP
    IF r.inicio_em < v_agora THEN
      UPDATE sgtca.atribuicoes_funcoes SET fim_em = v_agora WHERE id = r.id;
      v_fim := v_fim + 1;
    ELSE
      -- Agendada: revogada em nome de quem desativou a conta (último conta.desativada) ou, sem isso, de quem concedeu.
      SELECT e.id_ator INTO v_por FROM sgtca.eventos_auditoria e
       WHERE e.acao = 'conta.desativada' AND e.recurso = 'usuario' AND e.id_recurso = r.id_usuario AND e.id_ator IS NOT NULL
       ORDER BY e.ocorrido_em DESC LIMIT 1;
      v_por := COALESCE(v_por, r.concedida_por);
      IF v_por IS NULL THEN v_pend := v_pend + 1; CONTINUE; END IF;
      BEGIN
        UPDATE sgtca.atribuicoes_funcoes
           SET revogada_em = v_agora, revogada_por = v_por, motivo_revogacao = 'Conta desativada: função agendada encerrada.'
         WHERE id = r.id;
        v_rev := v_rev + 1;
      EXCEPTION WHEN raise_exception THEN v_pend := v_pend + 1; -- último gestor (066): fica para a gestão decidir
      END;
    END IF;
  END LOOP;
  -- Só grava quando encerrou algo: reaplicar não grava outro evento (as não encerradas não mudam e não se repetem).
  IF v_pend > 0 THEN RAISE NOTICE 'F3-X: % atribuição(ões) agendada(s) de conta desativada ficaram abertas (sem autor para a revogação).', v_pend; END IF;
  IF v_fim + v_rev > 0 THEN
    INSERT INTO sgtca.eventos_auditoria(ator_tipo, ator_referencia, acao, recurso, metadados)
    VALUES ('migracao', current_user, 'funcao.encerradas_contas_inativas', 'atribuicao_funcao',
      jsonb_build_object('contas', v_contas, 'atribuicoes', v_fim + v_rev, 'encerradas', v_fim, 'agendadas_revogadas', v_rev,
        'nao_encerradas', v_pend, 'migracao', '202611220100'));
  END IF;
END $$;

COMMENT ON FUNCTION sgtca._encerrar_funcoes_conta_100(uuid,uuid) IS
  '100 (F3-X): encerra as atribuições vigentes (fim_em = agora) e revoga as agendadas de uma conta desativada; audita cada uma.';
COMMIT;
