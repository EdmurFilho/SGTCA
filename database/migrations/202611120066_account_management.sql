-- A1–A3 (plano de conclusão, 12/11/2026): contas criadas pela secretaria, troca obrigatória de senha no primeiro
-- acesso, desativação/reativação, redefinição de acesso e concessão/revogação de funções pela tela de gestão.
-- O Supabase Auth guarda a credencial; aqui fica só o cadastro escolar, o estado "troca pendente" e a auditoria.
-- Regras:
--  * gerenciar contas exige "usuarios.cadastros.gerenciar" GLOBAL (secretaria);
--  * conta PRIVILEGIADA (tipo admin ou com coordenação/secretaria/gestor/admin técnico vigente) só pode ser alterada
--    por quem também tem "permissoes.gerenciar" — a secretaria não toma posse de uma conta de gestão;
--  * ninguém desativa nem redefine a própria conta por este caminho;
--  * troca de senha pendente bloqueia TODA operação acadêmica (exigir_ator), exceto consultar e concluir a troca;
--  * não existe "último gestor" revogado pela tela;
--  * conta criada recebe a função acadêmica do tipo (aluno → aluno, professor → professor_orientador,
--    avaliador → avaliador), como fez a migração 008 com as contas legadas; tipo admin não recebe nenhuma;
--  * redefinição, desativação e troca de senha REVOGAM as sessões anteriores: a API informa o instante de
--    autenticação da sessão (claim amr do JWT, preservado no refresh) e exigir_ator recusa sessões anteriores a
--    contas_acesso.sessoes_validas_desde;
--  * a conclusão da troca só encerra a pendência se nenhuma redefinição ocorreu durante a troca (geracao).
-- Fronteira preservada: sgtca_owner continua SEM escrita em public.usuarios (008/010). As únicas escritas novas vêm
-- de três funções mínimas de um papel dedicado (sgtca_cadastro, NOLOGIN), executáveis SOMENTE por sgtca_owner, e só
-- depois de a função pública da 066 ter autorizado a operação.
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_cadastro') THEN
    CREATE ROLE sgtca_cadastro NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public, sgtca TO sgtca_cadastro;
GRANT USAGE ON TYPE public.funcao_usuario TO sgtca_cadastro;
GRANT SELECT (id, email), INSERT (id, nome, email, funcao, ativo), UPDATE (nome, email, ativo, atualizado_em)
  ON public.usuarios TO sgtca_cadastro;
-- As policies legadas (TO public) também são avaliadas: a função retorna NULL sem JWT e não concede nada.
GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO sgtca_cadastro;
DO $$ BEGIN
  IF to_regprocedure('auth.uid()') IS NOT NULL THEN
    EXECUTE 'GRANT USAGE ON SCHEMA auth TO sgtca_cadastro';
    EXECUTE 'GRANT EXECUTE ON FUNCTION auth.uid() TO sgtca_cadastro';
  END IF;
END $$;
DROP POLICY IF EXISTS sgtca_cadastro_ler ON public.usuarios;
CREATE POLICY sgtca_cadastro_ler ON public.usuarios FOR SELECT TO sgtca_cadastro USING (true);
DROP POLICY IF EXISTS sgtca_cadastro_inserir ON public.usuarios;
CREATE POLICY sgtca_cadastro_inserir ON public.usuarios FOR INSERT TO sgtca_cadastro WITH CHECK (ativo IS TRUE);
DROP POLICY IF EXISTS sgtca_cadastro_atualizar ON public.usuarios;
CREATE POLICY sgtca_cadastro_atualizar ON public.usuarios FOR UPDATE TO sgtca_cadastro USING (true) WITH CHECK (true);

CREATE FUNCTION sgtca._cadastro_inserir_usuario_066(p_id uuid, p_nome text, p_email text, p_tipo text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  INSERT INTO public.usuarios (id, nome, email, funcao, ativo) VALUES (p_id, p_nome, p_email, p_tipo::public.funcao_usuario, true);
END $$;
CREATE FUNCTION sgtca._cadastro_atualizar_usuario_066(p_id uuid, p_nome text, p_email text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public.usuarios SET nome = p_nome, email = p_email, atualizado_em = clock_timestamp() WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
END $$;
CREATE FUNCTION sgtca._cadastro_situacao_usuario_066(p_id uuid, p_ativo boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE public.usuarios SET ativo = p_ativo, atualizado_em = clock_timestamp() WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
END $$;
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._cadastro_inserir_usuario_066(uuid,text,text,text)',
  'sgtca._cadastro_atualizar_usuario_066(uuid,text,text)','sgtca._cadastro_situacao_usuario_066(uuid,boolean)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_cadastro', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_owner', f);
 END LOOP;
END $$;

CREATE TABLE sgtca.contas_acesso (
  id_usuario uuid PRIMARY KEY REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  troca_senha_pendente boolean NOT NULL DEFAULT true,
  origem text NOT NULL CHECK (origem IN ('cadastro','importacao','redefinicao','inicializacao','legado')),
  geracao bigint NOT NULL DEFAULT 0 CHECK (geracao >= 0),
  sessoes_validas_desde timestamptz,
  criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE sgtca.contas_acesso OWNER TO sgtca_owner;
ALTER TABLE sgtca.contas_acesso ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.contas_acesso FORCE ROW LEVEL SECURITY;
CREATE POLICY contas_acesso_owner ON sgtca.contas_acesso FOR ALL TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.contas_acesso FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE FUNCTION sgtca._impedir_truncate_contas_066() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'SGTCA_CONTAS_TRUNCATE_PROIBIDO'; END $$;
CREATE TRIGGER contas_acesso_sem_truncate BEFORE TRUNCATE ON sgtca.contas_acesso
  FOR EACH STATEMENT EXECUTE FUNCTION sgtca._impedir_truncate_contas_066();

INSERT INTO sgtca.permissoes (codigo, descricao) VALUES
  ('usuarios.cadastros.gerenciar', 'Gerenciar somente cadastros institucionais autorizados.')
ON CONFLICT (codigo) DO NOTHING;

-- Sessão revogada: a API grava em sgtca.auth_time (segundos Unix) o instante de autenticação da sessão do JWT.
-- Sem esse dado, uma conta com revogação registrada é recusada (falha fechada).
CREATE FUNCTION sgtca._exigir_sessao_valida_066(p_ator uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_desde timestamptz; v_auth text := current_setting('sgtca.auth_time', true);
BEGIN
  SELECT c.sessoes_validas_desde INTO v_desde FROM sgtca.contas_acesso c WHERE c.id_usuario = p_ator;
  IF v_desde IS NULL THEN RETURN; END IF;
  IF v_auth IS NULL OR v_auth !~ '^[0-9]{1,12}$' OR v_auth::bigint < floor(extract(epoch FROM v_desde))::bigint THEN
    RAISE EXCEPTION 'SGTCA_SESSAO_REVOGADA';
  END IF;
END $$;

-- Perfil de sessão (/me, /navigation) também recusa sessão revogada, para o login encerrar a sessão local.
CREATE FUNCTION sgtca.conferir_sessao() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sgtca._exigir_sessao_valida_066(sgtca._ator_configurado());
END $$;

-- exigir_ator: mesma regra da 008 + bloqueio enquanto a troca de senha estiver pendente.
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
    RETURN v_ator;
END;
$$;

-- Ator ativo, SEM exigir a troca concluída: só para consultar o estado da conta e concluir a troca.
CREATE FUNCTION sgtca.exigir_ator_troca_senha() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca._ator_configurado();
  PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || v_ator::text, 0));
  PERFORM u.id FROM public.usuarios u
   WHERE u.id = v_ator AND u.ativo IS TRUE AND u.funcao::text IN ('admin','aluno','professor','avaliador') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ATOR_NAO_AUTORIZADO'; END IF;
  PERFORM sgtca._exigir_sessao_valida_066(v_ator);
  RETURN v_ator;
END $$;

CREATE FUNCTION sgtca.estado_conta() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca.exigir_ator_troca_senha();
  RETURN jsonb_build_object(
    'troca_senha_pendente', EXISTS (SELECT 1 FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator AND c.troca_senha_pendente),
    'geracao', COALESCE((SELECT c.geracao FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator), 0));
END $$;

-- Chamada pela API DEPOIS de gravar a nova senha no Auth, com a geração lida ANTES da troca: encerra a pendência
-- (se houver), revoga as sessões anteriores (a página entra de novo com a senha nova) e audita. Se houve uma
-- redefinição no meio da troca, nada muda e a conta continua pendente.
CREATE FUNCTION sgtca.concluir_troca_senha(p_geracao bigint) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_pendente boolean; v_geracao bigint;
BEGIN
  v_ator := sgtca.exigir_ator_troca_senha();
  IF p_geracao IS NULL OR p_geracao < 0 THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  SELECT c.troca_senha_pendente, c.geracao INTO v_pendente, v_geracao FROM sgtca.contas_acesso c WHERE c.id_usuario = v_ator FOR UPDATE;
  IF COALESCE(v_geracao, 0) <> p_geracao THEN RAISE EXCEPTION 'CONTA_REDEFINIDA_DURANTE_TROCA'; END IF;
  INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
  VALUES (v_ator, false, 'legado', clock_timestamp())
  ON CONFLICT (id_usuario) DO UPDATE SET troca_senha_pendente = false, sessoes_validas_desde = clock_timestamp(),
    atualizada_em = clock_timestamp();
  PERFORM sgtca._registrar_evento(v_ator, 'conta.senha_alterada', 'usuario', v_ator,
    jsonb_build_object('obrigatoria', COALESCE(v_pendente, false)));
  RETURN jsonb_build_object('troca_senha_pendente', false);
END $$;

CREATE FUNCTION sgtca._conta_privilegiada_066(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id AND u.funcao::text = 'admin')
      OR EXISTS (SELECT 1 FROM sgtca.atribuicoes_funcoes a
                  WHERE a.id_usuario = p_id
                    AND a.funcao_codigo IN ('coordenacao','secretaria','gestor_permissoes','administrador_tecnico')
                    AND a.revogada_em IS NULL AND COALESCE(a.fim_em, 'infinity'::timestamptz) > clock_timestamp())
$$;

-- Autorização comum das operações de conta. Retorna o ator. p_alvo NULL = criação (p_tipo informado).
CREATE FUNCTION sgtca._exigir_gestao_contas_066(p_alvo uuid, p_tipo text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca.exigir_ator();
  PERFORM sgtca.exigir_permissao('usuarios.cadastros.gerenciar');
  IF p_tipo IS NOT NULL AND p_tipo NOT IN ('aluno','professor','avaliador','admin') THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  IF p_tipo = 'admin' AND sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
    RAISE EXCEPTION 'CONTA_PRIVILEGIADA';
  END IF;
  IF p_alvo IS NOT NULL THEN
    IF p_alvo <> v_ator AND NOT pg_try_advisory_xact_lock(hashtextextended('sgtca:auth:' || p_alvo::text, 0)) THEN
      RAISE EXCEPTION 'SGTCA_AUTORIZACAO_OCUPADA';
    END IF;
    PERFORM u.id FROM public.usuarios u WHERE u.id = p_alvo FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
    IF sgtca._conta_privilegiada_066(p_alvo) AND sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
      RAISE EXCEPTION 'CONTA_PRIVILEGIADA';
    END IF;
  END IF;
  RETURN v_ator;
END $$;

CREATE FUNCTION sgtca._email_conta_066(p_email text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text := lower(btrim(COALESCE(p_email, '')));
BEGIN
  IF char_length(v) NOT BETWEEN 6 AND 254 OR v !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$' THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  RETURN v;
END $$;

CREATE FUNCTION sgtca._nome_conta_066(p_nome text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text := regexp_replace(btrim(COALESCE(p_nome, '')), '\s+', ' ', 'g');
BEGIN
  IF char_length(v) NOT BETWEEN 2 AND 200 OR v ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  RETURN v;
END $$;

-- Antes de criar no Auth: confere autorização, tipo e e-mail livre (evita criar credencial órfã).
CREATE FUNCTION sgtca.preparar_criacao_conta(p_email text, p_tipo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_email text;
BEGIN
  PERFORM sgtca._exigir_gestao_contas_066(NULL, COALESCE(p_tipo, '-'));
  v_email := sgtca._email_conta_066(p_email);
  IF EXISTS (SELECT 1 FROM public.usuarios u WHERE lower(u.email) = v_email) THEN RAISE EXCEPTION 'CONTA_EMAIL_EM_USO'; END IF;
  RETURN jsonb_build_object('email', v_email, 'tipo', p_tipo);
END $$;

-- Depois de criar no Auth (p_id = id do Auth): cadastro escolar + troca obrigatória + auditoria.
CREATE FUNCTION sgtca.registrar_conta(p_id uuid, p_nome text, p_email text, p_tipo text, p_origem text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_email text; v_nome text;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(NULL, COALESCE(p_tipo, '-'));
  IF p_id IS NULL OR p_origem NOT IN ('cadastro','importacao') THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  v_email := sgtca._email_conta_066(p_email);
  v_nome := sgtca._nome_conta_066(p_nome);
  IF EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id) THEN RAISE EXCEPTION 'CONTA_JA_REGISTRADA'; END IF;
  IF EXISTS (SELECT 1 FROM public.usuarios u WHERE lower(u.email) = v_email) THEN RAISE EXCEPTION 'CONTA_EMAIL_EM_USO'; END IF;
  BEGIN
    PERFORM sgtca._cadastro_inserir_usuario_066(p_id, v_nome, v_email, p_tipo);
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'CONTA_EMAIL_EM_USO';
  END;
  INSERT INTO sgtca.contas_acesso (id_usuario, troca_senha_pendente, origem) VALUES (p_id, true, p_origem);
  PERFORM sgtca._registrar_evento(v_ator, 'conta.criada', 'usuario', p_id, jsonb_build_object('tipo', p_tipo, 'origem', p_origem));
  PERFORM sgtca._funcao_inicial_conta_066(p_id, p_tipo, v_ator);
  RETURN jsonb_build_object('id', p_id, 'nome', v_nome, 'email', v_email, 'tipo', p_tipo, 'ativo', true, 'troca_senha_pendente', true);
END $$;

-- Função acadêmica do tipo da conta (mesma correspondência da 008). Sem função ativa no catálogo, nada é concedido.
CREATE FUNCTION sgtca._funcao_inicial_conta_066(p_id uuid, p_tipo text, p_ator uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_funcao text; v_id uuid;
BEGIN
  v_funcao := CASE p_tipo WHEN 'aluno' THEN 'aluno' WHEN 'professor' THEN 'professor_orientador' WHEN 'avaliador' THEN 'avaliador' END;
  IF v_funcao IS NULL OR NOT EXISTS (SELECT 1 FROM sgtca.funcoes_institucionais f WHERE f.codigo = v_funcao AND f.ativa) THEN RETURN; END IF;
  INSERT INTO sgtca.atribuicoes_funcoes (id_usuario, funcao_codigo, escopo_tipo, concedida_por, motivo_concessao)
  VALUES (p_id, v_funcao, 'global', p_ator, 'Função acadêmica do tipo da conta, concedida na criação (066).')
  RETURNING id INTO v_id;
  PERFORM sgtca._registrar_evento(p_ator, 'funcao.concedida', 'atribuicao_funcao', v_id,
    jsonb_build_object('id_usuario', p_id, 'funcao', v_funcao, 'escopo_tipo', 'global', 'escopo_id', NULL,
                       'origem', 'criacao_conta', 'motivo_registrado', true));
END $$;

CREATE FUNCTION sgtca._conta_json_066(p_id uuid, p_ator uuid, p_gestor boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('id', u.id, 'nome', u.nome, 'email', u.email, 'tipo', u.funcao::text, 'ativo', u.ativo,
    'troca_senha_pendente', COALESCE(c.troca_senha_pendente, false),
    'privilegiada', sgtca._conta_privilegiada_066(u.id),
    'gerenciavel', u.id <> p_ator AND (p_gestor OR NOT sgtca._conta_privilegiada_066(u.id)))
  FROM public.usuarios u LEFT JOIN sgtca.contas_acesso c ON c.id_usuario = u.id WHERE u.id = p_id
$$;

CREATE FUNCTION sgtca.listar_contas(p_busca text, p_limite integer, p_cursor uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_gestor boolean; v_padrao text; v_ids uuid[]; v_contas jsonb;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(NULL, NULL);
  IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 OR p_busca IS NULL OR char_length(p_busca) > 120 OR p_busca ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  v_gestor := sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE;
  v_padrao := '%' || replace(replace(replace(btrim(p_busca), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  SELECT array_agg(id ORDER BY id) INTO v_ids FROM (
    SELECT u.id FROM public.usuarios u
     WHERE (p_cursor IS NULL OR u.id > p_cursor)
       AND (btrim(p_busca) = '' OR u.nome ILIKE v_padrao OR u.email ILIKE v_padrao)
     ORDER BY u.id LIMIT p_limite + 1) t;
  v_ids := COALESCE(v_ids, ARRAY[]::uuid[]);
  SELECT COALESCE(jsonb_agg(sgtca._conta_json_066(i, v_ator, v_gestor) ORDER BY i), '[]'::jsonb) INTO v_contas
    FROM unnest(v_ids[1:p_limite]) i;
  RETURN jsonb_build_object('contas', v_contas,
    'proximo_cursor', CASE WHEN array_length(v_ids, 1) > p_limite THEN v_ids[p_limite] END,
    'pode_criar_equipe', v_gestor);
END $$;

-- Antes de alterar o Auth (e-mail ou senha) ou depois (nome): autorização sobre a conta-alvo.
-- Em 'atualizar', p_email (obrigatório) é validado e conferido como livre ANTES de a API mudar o Auth.
CREATE FUNCTION sgtca.preparar_alteracao_conta(p_id uuid, p_acao text, p_email text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_gestor boolean; v_email text;
BEGIN
  IF p_acao NOT IN ('atualizar','desativar','reativar','redefinir') THEN RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA'; END IF;
  v_ator := sgtca._exigir_gestao_contas_066(p_id, NULL);
  IF p_acao = 'atualizar' THEN
    v_email := sgtca._email_conta_066(p_email);
    IF EXISTS (SELECT 1 FROM public.usuarios u WHERE lower(u.email) = v_email AND u.id <> p_id) THEN RAISE EXCEPTION 'CONTA_EMAIL_EM_USO'; END IF;
  END IF;
  IF p_acao IN ('desativar','reativar','redefinir') AND p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
  v_gestor := sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE;
  RETURN sgtca._conta_json_066(p_id, v_ator, v_gestor);
END $$;

CREATE FUNCTION sgtca.atualizar_conta(p_id uuid, p_nome text, p_email text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_nome text; v_email text; v_nome_antes text; v_email_antes text; v_campos text[] := ARRAY[]::text[];
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(p_id, NULL);
  v_nome := sgtca._nome_conta_066(p_nome);
  v_email := sgtca._email_conta_066(p_email);
  SELECT u.nome, u.email INTO v_nome_antes, v_email_antes FROM public.usuarios u WHERE u.id = p_id;
  IF EXISTS (SELECT 1 FROM public.usuarios u WHERE lower(u.email) = v_email AND u.id <> p_id) THEN RAISE EXCEPTION 'CONTA_EMAIL_EM_USO'; END IF;
  IF v_nome_antes IS DISTINCT FROM v_nome THEN v_campos := array_append(v_campos, 'nome'); END IF;
  IF lower(v_email_antes) IS DISTINCT FROM v_email THEN v_campos := array_append(v_campos, 'email'); END IF;
  IF cardinality(v_campos) > 0 THEN
    BEGIN
      PERFORM sgtca._cadastro_atualizar_usuario_066(p_id, v_nome, v_email);
    EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'CONTA_EMAIL_EM_USO';
    END;
    PERFORM sgtca._registrar_evento(v_ator, 'conta.atualizada', 'usuario', p_id, jsonb_build_object('campos', to_jsonb(v_campos)));
  END IF;
  RETURN sgtca._conta_json_066(p_id, v_ator, sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE);
END $$;

CREATE FUNCTION sgtca.alterar_situacao_conta(p_id uuid, p_ativo boolean, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_motivo text := btrim(COALESCE(p_motivo, '')); v_atual boolean;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(p_id, NULL);
  IF p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
  IF p_ativo IS NULL OR char_length(v_motivo) NOT BETWEEN 8 AND 500 OR v_motivo ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'CONTA_ENTRADA_INVALIDA';
  END IF;
  SELECT u.ativo INTO v_atual FROM public.usuarios u WHERE u.id = p_id;
  IF v_atual IS DISTINCT FROM p_ativo THEN
    PERFORM sgtca._cadastro_situacao_usuario_066(p_id, p_ativo);
    INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
    VALUES (p_id, false, 'legado', clock_timestamp())
    ON CONFLICT (id_usuario) DO UPDATE SET sessoes_validas_desde = clock_timestamp(), atualizada_em = clock_timestamp();
    PERFORM sgtca._registrar_evento(v_ator, CASE WHEN p_ativo THEN 'conta.reativada' ELSE 'conta.desativada' END,
      'usuario', p_id, jsonb_build_object('motivo', v_motivo));
  END IF;
  RETURN sgtca._conta_json_066(p_id, v_ator, sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE);
END $$;

-- Redefinição: marca a troca obrigatória ANTES de a API gravar a senha temporária no Auth (a conta fica bloqueada
-- para operações acadêmicas até a troca, mesmo que a gravação no Auth falhe).
CREATE FUNCTION sgtca.marcar_redefinicao_acesso(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
  v_ator := sgtca._exigir_gestao_contas_066(p_id, NULL);
  IF p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id AND u.ativo) THEN RAISE EXCEPTION 'CONTA_INATIVA'; END IF;
  INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
  VALUES (p_id, true, 'redefinicao', clock_timestamp())
  ON CONFLICT (id_usuario) DO UPDATE SET troca_senha_pendente = true, origem = 'redefinicao', geracao = c.geracao + 1,
    sessoes_validas_desde = clock_timestamp(), atualizada_em = clock_timestamp();
  PERFORM sgtca._registrar_evento(v_ator, 'conta.acesso_redefinido', 'usuario', p_id, '{}'::jsonb);
  RETURN sgtca._conta_json_066(p_id, v_ator, sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS TRUE);
END $$;

-- Concessão pela tela: modelo (funções ativas e escopos escolhíveis) e revogação protegida do último gestor.
CREATE FUNCTION sgtca.modelo_concessao_funcoes() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
  RETURN jsonb_build_object(
    'funcoes', COALESCE((SELECT jsonb_agg(jsonb_build_object('codigo', f.codigo, 'nome', f.nome) ORDER BY f.nome)
                FROM sgtca.funcoes_institucionais f WHERE f.ativa), '[]'::jsonb),
    'escopos', jsonb_build_object(
      'ciclo', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'rotulo', c.nome || ' (' || c.codigo || ')') ORDER BY c.nome)
                 FROM (SELECT * FROM sgtca.ciclos_academicos ORDER BY nome LIMIT 200) c), '[]'::jsonb),
      'turma', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'rotulo', t.nome || ' (' || t.codigo || ')') ORDER BY t.nome)
                 FROM (SELECT * FROM sgtca.turmas_academicas ORDER BY nome LIMIT 200) t), '[]'::jsonb),
      'campanha', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'rotulo', c.nome || ' (' || c.codigo || ')') ORDER BY c.nome)
                 FROM (SELECT * FROM sgtca.campanhas_academicas ORDER BY nome LIMIT 200) c), '[]'::jsonb)));
END $$;

-- Último gestor: protegido por gatilho em QUALQUER caminho de revogação (revogar_funcao legada inclusive).
CREATE FUNCTION sgtca._proteger_ultimo_gestor_066() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF OLD.revogada_em IS NULL AND NEW.revogada_em IS NOT NULL
     AND OLD.funcao_codigo = 'gestor_permissoes' AND OLD.escopo_tipo = 'global' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:primeiro_gestor', 0));
    IF NOT EXISTS (
       -- Outro gestor que de fato exerce a permissão hoje (sem bloqueio, função ativa, troca concluída) e sem prazo.
       SELECT 1 FROM sgtca.atribuicoes_funcoes a JOIN public.usuarios u ON u.id = a.id_usuario AND u.ativo
        WHERE a.id_usuario <> OLD.id_usuario AND a.funcao_codigo = 'gestor_permissoes' AND a.escopo_tipo = 'global'
          AND a.revogada_em IS NULL AND a.inicio_em <= clock_timestamp() AND a.fim_em IS NULL
          AND sgtca._possui_permissao(a.id_usuario, 'permissoes.gerenciar') IS TRUE
          AND NOT EXISTS (SELECT 1 FROM sgtca.contas_acesso c WHERE c.id_usuario = a.id_usuario AND c.troca_senha_pendente)) THEN
      RAISE EXCEPTION 'SGTCA_ULTIMO_GESTOR';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER atribuicoes_ultimo_gestor_066 BEFORE UPDATE OF revogada_em ON sgtca.atribuicoes_funcoes
  FOR EACH ROW EXECUTE FUNCTION sgtca._proteger_ultimo_gestor_066();

CREATE FUNCTION sgtca.revogar_funcao_painel(p_id_atribuicao uuid, p_motivo text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sgtca.exigir_ator();
  PERFORM sgtca.exigir_permissao('permissoes.gerenciar');
  RETURN sgtca.revogar_funcao(p_id_atribuicao, p_motivo);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._impedir_truncate_contas_066()','sgtca.exigir_ator_troca_senha()','sgtca.estado_conta()',
  'sgtca.concluir_troca_senha(bigint)','sgtca._conta_privilegiada_066(uuid)','sgtca._exigir_sessao_valida_066(uuid)','sgtca.conferir_sessao()',
  'sgtca._funcao_inicial_conta_066(uuid,text,uuid)','sgtca._proteger_ultimo_gestor_066()','sgtca._exigir_gestao_contas_066(uuid,text)',
  'sgtca._email_conta_066(text)','sgtca._nome_conta_066(text)','sgtca.preparar_criacao_conta(text,text)',
  'sgtca.registrar_conta(uuid,text,text,text,text)','sgtca._conta_json_066(uuid,uuid,boolean)',
  'sgtca.listar_contas(text,integer,uuid)','sgtca.preparar_alteracao_conta(uuid,text,text)','sgtca.atualizar_conta(uuid,text,text)',
  'sgtca.alterar_situacao_conta(uuid,boolean,text)','sgtca.marcar_redefinicao_acesso(uuid)',
  'sgtca.modelo_concessao_funcoes()','sgtca.revogar_funcao_painel(uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.exigir_ator_troca_senha(), sgtca.conferir_sessao(), sgtca.estado_conta(), sgtca.concluir_troca_senha(bigint),
  sgtca.preparar_criacao_conta(text,text), sgtca.registrar_conta(uuid,text,text,text,text),
  sgtca.listar_contas(text,integer,uuid), sgtca.preparar_alteracao_conta(uuid,text,text), sgtca.atualizar_conta(uuid,text,text),
  sgtca.alterar_situacao_conta(uuid,boolean,text), sgtca.marcar_redefinicao_acesso(uuid),
  sgtca.modelo_concessao_funcoes(), sgtca.revogar_funcao_painel(uuid,text) TO sgtca_api;

COMMENT ON TABLE sgtca.contas_acesso IS 'Estado de acesso da conta (troca de senha obrigatória). A credencial fica só no Supabase Auth.';
COMMIT;
