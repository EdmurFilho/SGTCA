-- C1: verificação em duas etapas (TOTP do Supabase Auth) obrigatória para contas de equipe.
-- Desenho (12/11/2026, aprovado pelo dono "Sim"):
--  * obrigatória para conta privilegiada (tipo admin ou funções coordenacao, secretaria, gestor_permissoes,
--    administrador_tecnico, auditoria — mesma regra de sgtca._conta_privilegiada_066); opcional para os demais;
--  * a API informa o nível da sessão (claim aal do JWT já validado pelo Auth) em sgtca.auth_aal e se a conta tem
--    verificação cadastrada (sgtca.auth_mfa = '1', da lista de fatores do Auth); exigir_ator recusa sem aal2 a conta
--    privilegiada e qualquer conta que tenha cadastrado a verificação (SGTCA_MFA_OBRIGATORIO). A troca de senha
--    PENDENTE vem antes e não exige MFA; a troca voluntária exige;
--  * chave de emergência só no banco (sgtca.configuracao_seguranca, sem RPC): root pode desligar com sgtca-db;
--  * perdeu o celular: o gestor de permissões redefine a verificação (a API apaga os fatores no Auth) e as
--    sessões anteriores da conta são revogadas.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._conta_privilegiada_066(uuid)') IS NULL OR to_regprocedure('sgtca._exigir_sessao_valida_066(uuid)') IS NULL
 OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

CREATE TABLE sgtca.configuracao_seguranca (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 mfa_obrigatorio_equipe boolean NOT NULL DEFAULT true,
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO sgtca.configuracao_seguranca DEFAULT VALUES;
ALTER TABLE sgtca.configuracao_seguranca OWNER TO sgtca_owner;
ALTER TABLE sgtca.configuracao_seguranca ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.configuracao_seguranca FORCE ROW LEVEL SECURITY;
CREATE POLICY configuracao_seguranca_leitura ON sgtca.configuracao_seguranca FOR SELECT TO sgtca_owner USING (true);
REVOKE ALL ON sgtca.configuracao_seguranca FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON sgtca.configuracao_seguranca FROM sgtca_owner;

-- A conta precisa de MFA e a sessão não tem aal2?
CREATE FUNCTION sgtca._mfa_pendente_070(p_ator uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE((SELECT c.mfa_obrigatorio_equipe FROM sgtca.configuracao_seguranca c), true)
    AND (sgtca._conta_privilegiada_066(p_ator) OR COALESCE(current_setting('sgtca.auth_mfa', true), '') = '1')
    AND COALESCE(current_setting('sgtca.auth_aal', true), '') <> 'aal2'
$$;

-- exigir_ator: regra da 066 + MFA obrigatório para conta de equipe (depois da troca de senha).
CREATE OR REPLACE FUNCTION sgtca.exigir_ator()
RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_ator UUID;
BEGIN
    v_ator := sgtca._ator_configurado();
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || v_ator::TEXT, 0));
    PERFORM u.id FROM public.usuarios u
    WHERE u.id = v_ator AND u.ativo IS TRUE
      AND u.funcao::TEXT IN ('admin', 'aluno', 'professor', 'avaliador')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'SGTCA_ATOR_NAO_AUTORIZADO';
    END IF;
    PERFORM sgtca._exigir_sessao_valida_066(v_ator);
    IF EXISTS (SELECT 1 FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator AND c.troca_senha_pendente) THEN
        RAISE EXCEPTION 'SGTCA_TROCA_SENHA_PENDENTE';
    END IF;
    IF sgtca._mfa_pendente_070(v_ator) THEN
        RAISE EXCEPTION 'SGTCA_MFA_OBRIGATORIO';
    END IF;
    RETURN v_ator;
END;
$$;

-- Estado da conta (066) + necessidade de MFA, para a tela redirecionar ao cadastro/verificação.
CREATE OR REPLACE FUNCTION sgtca.estado_conta() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca.exigir_ator_troca_senha();
  RETURN jsonb_build_object(
    'troca_senha_pendente', EXISTS (SELECT 1 FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator AND c.troca_senha_pendente),
    'geracao', COALESCE((SELECT c.geracao FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator), 0),
    'mfa_obrigatorio', COALESCE((SELECT c.mfa_obrigatorio_equipe FROM sgtca.configuracao_seguranca c), true) AND sgtca._conta_privilegiada_066(v_ator),
    'mfa_pendente', sgtca._mfa_pendente_070(v_ator));
END $$;

-- Troca de senha (066) + MFA: a troca voluntária de conta que exige verificação só com sessão aal2 (sem isso, quem
-- só tem a senha trocaria a senha e trancaria o dono). A troca obrigatória (senha temporária) continua sem MFA.
CREATE OR REPLACE FUNCTION sgtca.concluir_troca_senha(p_geracao bigint) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_pendente boolean; v_geracao bigint;
BEGIN
  v_ator := sgtca.exigir_ator_troca_senha();
  IF p_geracao IS NULL OR p_geracao < 0 THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  SELECT c.troca_senha_pendente, c.geracao INTO v_pendente, v_geracao FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator FOR UPDATE;
  IF COALESCE(v_geracao, 0) <> p_geracao THEN RAISE EXCEPTION 'CONTA_REDEFINIDA_DURANTE_TROCA'; END IF;
  IF v_pendente IS NOT TRUE AND sgtca._mfa_pendente_070(v_ator) THEN RAISE EXCEPTION 'SGTCA_MFA_OBRIGATORIO'; END IF;
  INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
  VALUES (v_ator, false, 'legado', clock_timestamp())
  ON CONFLICT (id_usuario) DO UPDATE SET troca_senha_pendente = false, sessoes_validas_desde = clock_timestamp(),
    atualizada_em = clock_timestamp();
  PERFORM sgtca._registrar_evento(v_ator, 'conta.senha_alterada', 'usuario', v_ator,
    jsonb_build_object('obrigatoria', COALESCE(v_pendente, false)));
  RETURN jsonb_build_object('troca_senha_pendente', false);
END $$;

-- Redefinição da verificação (perda do celular): conta de equipe só pelo gestor de permissões (permissoes.gerenciar,
-- global); demais contas pela secretaria (usuarios.cadastros.gerenciar, global); nunca a própria. Revoga as sessões
-- anteriores. A API apaga os fatores no Auth DEPOIS.
CREATE FUNCTION sgtca.registrar_redefinicao_mfa(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca.exigir_ator();
  IF p_id IS NULL THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  IF p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id) THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || p_id::text, 0));          -- mesma trava das contas (066)
  PERFORM 1 FROM sgtca.atribuicoes_funcoes a WHERE a.id_usuario = p_id FOR SHARE;           -- funções estáveis até o fim
  IF sgtca._conta_privilegiada_066(p_id) THEN
    IF sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN RAISE EXCEPTION 'CONTA_PRIVILEGIADA'; END IF;
  ELSIF sgtca._possui_permissao(v_ator, 'usuarios.cadastros.gerenciar') IS NOT TRUE
    AND sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
    RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id AND u.ativo) THEN RAISE EXCEPTION 'CONTA_INATIVA'; END IF;
  INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
  VALUES (p_id, false, 'legado', clock_timestamp())
  ON CONFLICT (id_usuario) DO UPDATE SET sessoes_validas_desde = clock_timestamp(), atualizada_em = clock_timestamp();
  PERFORM sgtca._registrar_evento(v_ator, 'conta.mfa_redefinida', 'usuario', p_id, '{}'::jsonb);
  RETURN jsonb_build_object('id', p_id, 'mfa_redefinida', true);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._mfa_pendente_070(uuid)','sgtca.registrar_redefinicao_mfa(uuid)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.registrar_redefinicao_mfa(uuid) TO sgtca_api;

COMMENT ON TABLE sgtca.configuracao_seguranca IS '070: chave de emergência da MFA de equipe. Alterar só como superusuário (sgtca-db), com registro no RUNBOOK.';

COMMIT;
