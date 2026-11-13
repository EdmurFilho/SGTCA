-- Decisão do dono (13/11/2026): coordenação e secretaria NÃO são obrigadas a usar o aplicativo autenticador.
--  * a verificação em duas etapas continua obrigatória para conta privilegiada (070), EXCETO quando as funções de
--    equipe vigentes da conta são só coordenacao e/ou secretaria;
--  * quem acumula coordenação/secretaria com gestor_permissoes, administrador_tecnico ou auditoria continua obrigado;
--    conta do tipo admin sem nenhuma função vigente também (não há motivo para dispensar);
--  * quem cadastrou a verificação por vontade própria continua precisando dela a cada entrada (regra da 070);
--  * o painel (071) não muda: só administrador técnico e gestor de permissões o usam, e as ações de risco pedem TOTP.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._mfa_pendente_070(uuid)') IS NULL OR to_regprocedure('sgtca._conta_privilegiada_066(uuid)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- Verificação obrigatória para esta conta?
CREATE FUNCTION sgtca._mfa_exigida_072(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH f AS (
    SELECT a.funcao_codigo FROM sgtca.atribuicoes_funcoes a
     WHERE a.id_usuario = p_id AND a.revogada_em IS NULL AND COALESCE(a.fim_em, 'infinity'::timestamptz) > clock_timestamp()
       AND a.funcao_codigo IN ('coordenacao','secretaria','gestor_permissoes','administrador_tecnico','auditoria'))
  SELECT sgtca._conta_privilegiada_066(p_id)
     AND NOT (EXISTS (SELECT 1 FROM f WHERE f.funcao_codigo IN ('coordenacao','secretaria'))
              AND NOT EXISTS (SELECT 1 FROM f WHERE f.funcao_codigo IN ('gestor_permissoes','administrador_tecnico','auditoria')))
$$;

CREATE OR REPLACE FUNCTION sgtca._mfa_pendente_070(p_ator uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE((SELECT c.mfa_obrigatorio_equipe FROM sgtca.configuracao_seguranca c), true)
    AND (sgtca._mfa_exigida_072(p_ator) OR COALESCE(current_setting('sgtca.auth_mfa', true), '') = '1')
    AND COALESCE(current_setting('sgtca.auth_aal', true), '') <> 'aal2'
$$;

CREATE OR REPLACE FUNCTION sgtca.estado_conta() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca.exigir_ator_troca_senha();
  RETURN jsonb_build_object(
    'troca_senha_pendente', EXISTS (SELECT 1 FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator AND c.troca_senha_pendente),
    'geracao', COALESCE((SELECT c.geracao FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator), 0),
    'mfa_obrigatorio', COALESCE((SELECT c.mfa_obrigatorio_equipe FROM sgtca.configuracao_seguranca c), true) AND sgtca._mfa_exigida_072(v_ator),
    'mfa_pendente', sgtca._mfa_pendente_070(v_ator));
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._mfa_exigida_072(uuid)','sgtca._mfa_pendente_070(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
ALTER FUNCTION sgtca.estado_conta() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.estado_conta() FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.estado_conta() TO sgtca_api;

COMMIT;
