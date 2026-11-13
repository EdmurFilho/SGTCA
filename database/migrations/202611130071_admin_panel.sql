-- Fase E: painel administrativo com ações (desenho aprovado pelo dono e pelo professor especialista em 13/11/2026).
--  * acesso liberado pelo TERMINAL, por conta e por tempo (sgtca-painel liberar): o root grava só o hash de um código de
--    ativação de uso único, mostrado apenas no terminal de quem liberou; a conta digita o código no painel;
--  * um dispositivo (uma sessão de painel) por conta: o primeiro navegador que ativa fica vinculado; outro é recusado
--    até a liberação acabar ou ser encerrada;
--  * ações de risco (aprovar deploy, reiniciar API/worker, excluir conta) exigem ativação de risco própria, também pelo
--    terminal (sgtca-painel risco), e verificação TOTP recente (até 5 minutos) no momento do pedido;
--  * o processo web NÃO executa nada no servidor: grava pedidos de uma lista fechada; o agente root (sgtca-painel-agente)
--    executa só pedidos válidos (liberação vigente, risco vigente quando exigido, pedido recente) e grava o resultado;
--  * acesso pelo domínio principal do SGTCA (rota /painel), sem túnel separado; MFA obrigatória (070) para a equipe;
--  * excluir conta = desativar, anonimizar nome e e-mail e apagar o login no Auth (o histórico acadêmico e a auditoria
--    impedem apagar o registro; o vínculo com a pessoa deixa de existir).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._mfa_pendente_070(uuid)') IS NULL OR to_regprocedure('sgtca._cadastro_atualizar_usuario_066(uuid,text,text)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- Dono das tabelas do painel: papel NOLOGIN sem uso; assim sgtca_owner (funções da API) recebe só os privilégios
-- listados abaixo e não pode, por exemplo, alterar liberações, risco ou pedidos já gravados (só o root, via agente).
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_painel') THEN
  CREATE ROLE sgtca_painel NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE ON SCHEMA sgtca TO sgtca_painel;   -- verificações de chave estrangeira entre as tabelas do painel

INSERT INTO sgtca.permissoes(codigo,descricao) VALUES
 ('painel.administrar','Usar o painel administrativo (além da liberação feita pelo terminal).')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES
 ('administrador_tecnico','painel.administrar'), ('gestor_permissoes','painel.administrar')
ON CONFLICT DO NOTHING;

CREATE TABLE sgtca.painel_liberacoes (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_usuario uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 codigo_hash text NOT NULL CHECK (codigo_hash ~ '^[0-9a-f]{64}$'),
 tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 5),
 inicio_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 expira_em timestamptz NOT NULL,
 encerrada_em timestamptz,
 sessao_hash text CHECK (sessao_hash IS NULL OR sessao_hash ~ '^[0-9a-f]{64}$'),
 ativada_em timestamptz,
 risco_ate timestamptz,
 CHECK (expira_em > inicio_em AND expira_em <= inicio_em + interval '4 hours')
);
CREATE UNIQUE INDEX uq_painel_liberacao_vigente ON sgtca.painel_liberacoes(id_usuario) WHERE encerrada_em IS NULL;

CREATE TABLE sgtca.painel_pedidos (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_liberacao uuid NOT NULL REFERENCES sgtca.painel_liberacoes(id) ON DELETE RESTRICT,
 id_usuario uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 acao text NOT NULL CHECK (acao IN ('backup_agora','verificar_backup','aprovar_deploy','reiniciar_api','reiniciar_worker')),
 parametro text CHECK (parametro IS NULL OR parametro ~ '^[0-9a-f]{40}$'),
 estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','executando','concluido','falhou','recusado')),
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 iniciado_em timestamptz,
 concluido_em timestamptz,
 resultado text CHECK (resultado IS NULL OR char_length(resultado) <= 500),
 CHECK ((acao = 'aprovar_deploy') = (parametro IS NOT NULL))
);
CREATE INDEX idx_painel_pedidos_estado ON sgtca.painel_pedidos(estado, criado_em);
-- No máximo um pedido em andamento por ação (fecha a corrida entre dois administradores).
CREATE UNIQUE INDEX uq_painel_pedido_em_andamento ON sgtca.painel_pedidos(acao) WHERE estado IN ('pendente','executando');

-- Fotografia do servidor gravada pelo agente root (uma linha).
CREATE TABLE sgtca.painel_status (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 dados jsonb NOT NULL DEFAULT '{}'::jsonb,
 atualizado_em timestamptz
);
INSERT INTO sgtca.painel_status DEFAULT VALUES;

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['painel_liberacoes','painel_pedidos','painel_status'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_painel', t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance,sgtca_owner', t);
 END LOOP;
END $$;
-- sgtca_owner (funções da API): lê tudo; na liberação só vincula sessão/conta tentativas/encerra; nos pedidos só INSERE
-- as colunas de entrada (estado, datas e resultado ficam no padrão). Liberação, risco, status e execução: só o root.
GRANT SELECT ON sgtca.painel_liberacoes, sgtca.painel_pedidos, sgtca.painel_status TO sgtca_owner;
GRANT UPDATE (tentativas, sessao_hash, ativada_em, encerrada_em) ON sgtca.painel_liberacoes TO sgtca_owner;
GRANT INSERT (id_liberacao, id_usuario, acao, parametro) ON sgtca.painel_pedidos TO sgtca_owner;
CREATE POLICY painel_liberacoes_owner_ler ON sgtca.painel_liberacoes FOR SELECT TO sgtca_owner USING (true);
CREATE POLICY painel_liberacoes_owner_ativar ON sgtca.painel_liberacoes FOR UPDATE TO sgtca_owner USING (true) WITH CHECK (true);
CREATE POLICY painel_pedidos_owner_ler ON sgtca.painel_pedidos FOR SELECT TO sgtca_owner USING (true);
CREATE POLICY painel_pedidos_owner_criar ON sgtca.painel_pedidos FOR INSERT TO sgtca_owner WITH CHECK (
 estado = 'pendente' AND iniciado_em IS NULL AND concluido_em IS NULL AND resultado IS NULL AND criado_em <= clock_timestamp()
 AND EXISTS (SELECT 1 FROM sgtca.painel_liberacoes l WHERE l.id = id_liberacao AND l.id_usuario = painel_pedidos.id_usuario
   AND l.encerrada_em IS NULL AND l.sessao_hash IS NOT NULL));
CREATE POLICY painel_status_owner_ler ON sgtca.painel_status FOR SELECT TO sgtca_owner USING (true);

-- ---------------------------------------------------------------- utilitários
-- Liberação vigente vinculada à sessão de painel informada (hash do segredo do navegador). Sem ela: recusa.
CREATE FUNCTION sgtca._painel_liberacao_071(p_ator uuid, p_sessao text) RETURNS sgtca.painel_liberacoes
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v sgtca.painel_liberacoes;
BEGIN
 IF p_sessao IS NULL OR p_sessao !~ '^[A-Za-z0-9_-]{43}$' THEN RAISE EXCEPTION 'PAINEL_SEM_LIBERACAO'; END IF;
 SELECT * INTO v FROM sgtca.painel_liberacoes l
  WHERE l.id_usuario = p_ator AND l.encerrada_em IS NULL AND l.expira_em > clock_timestamp()
    AND l.sessao_hash = encode(sha256(convert_to(p_sessao, 'UTF8')), 'hex');
 IF NOT FOUND THEN RAISE EXCEPTION 'PAINEL_SEM_LIBERACAO'; END IF;
 RETURN v;
END $$;

CREATE FUNCTION sgtca._painel_exigir_conta_071() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca.exigir_permissao('painel.administrar');   -- exigir_ator incluso: conta ativa, sessão válida, MFA
 IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = v_ator AND u.funcao::text = 'admin') THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 RETURN v_ator;
END $$;

-- ---------------------------------------------------------------- RPCs do painel
-- Ativa a liberação com o código do terminal e vincula ESTE navegador (segredo aleatório gerado no navegador).
CREATE FUNCTION sgtca.painel_ativar(p_codigo text, p_sessao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.painel_liberacoes;
BEGIN
 v_ator := sgtca._painel_exigir_conta_071();
 IF p_sessao IS NULL OR p_sessao !~ '^[A-Za-z0-9_-]{43}$' OR p_codigo IS NULL OR char_length(p_codigo) > 40 THEN RAISE EXCEPTION 'PAINEL_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO v FROM sgtca.painel_liberacoes l WHERE l.id_usuario = v_ator AND l.encerrada_em IS NULL FOR UPDATE;
 IF NOT FOUND OR v.expira_em <= clock_timestamp() THEN RAISE EXCEPTION 'PAINEL_SEM_LIBERACAO'; END IF;
 IF v.sessao_hash IS NOT NULL THEN
  IF v.sessao_hash = encode(sha256(convert_to(p_sessao, 'UTF8')), 'hex') THEN RETURN jsonb_build_object('ativo', true, 'expira_em', v.expira_em); END IF;
  -- um dispositivo por conta: o outro navegador é recusado (sem consumir tentativa) e fica registrado
  PERFORM sgtca._registrar_evento(v_ator, 'painel.outro_dispositivo', 'painel_liberacao', v.id, '{}'::jsonb);
  RETURN jsonb_build_object('ativo', false, 'erro', 'em_uso');
 END IF;
 IF v.codigo_hash <> encode(sha256(convert_to(upper(regexp_replace(p_codigo, '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex') THEN
  UPDATE sgtca.painel_liberacoes SET tentativas = tentativas + 1,
    encerrada_em = CASE WHEN tentativas + 1 >= 5 THEN clock_timestamp() END WHERE id = v.id;
  PERFORM sgtca._registrar_evento(v_ator, 'painel.codigo_incorreto', 'painel_liberacao', v.id, jsonb_build_object('tentativa', v.tentativas + 1));
  RETURN jsonb_build_object('ativo', false, 'erro', CASE WHEN v.tentativas + 1 >= 5 THEN 'liberacao_cancelada' ELSE 'codigo_incorreto' END);
 END IF;
 UPDATE sgtca.painel_liberacoes SET sessao_hash = encode(sha256(convert_to(p_sessao, 'UTF8')), 'hex'), ativada_em = clock_timestamp() WHERE id = v.id;
 PERFORM sgtca._registrar_evento(v_ator, 'painel.ativado', 'painel_liberacao', v.id, jsonb_build_object('expira_em', v.expira_em));
 RETURN jsonb_build_object('ativo', true, 'expira_em', v.expira_em);
END $$;

CREATE FUNCTION sgtca.painel_estado(p_sessao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.painel_liberacoes;
BEGIN
 v_ator := sgtca._painel_exigir_conta_071();
 v := sgtca._painel_liberacao_071(v_ator, p_sessao);
 RETURN jsonb_build_object('expira_em', v.expira_em, 'risco_ate', CASE WHEN v.risco_ate > clock_timestamp() THEN v.risco_ate END,
  'servidor', (SELECT jsonb_build_object('dados', s.dados, 'atualizado_em', s.atualizado_em) FROM sgtca.painel_status s),
  'pedidos', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'acao', p.acao, 'parametro', p.parametro, 'estado', p.estado,
     'criado_em', p.criado_em, 'concluido_em', p.concluido_em, 'resultado', p.resultado, 'autor', u.nome) ORDER BY p.criado_em DESC)
   FROM (SELECT * FROM sgtca.painel_pedidos ORDER BY criado_em DESC LIMIT 30) p JOIN public.usuarios u ON u.id = p.id_usuario), '[]'::jsonb));
END $$;

-- Pede uma ação. Risco: aprovar deploy e reiniciar. p_confirmacao precisa repetir o nome da ação.
CREATE FUNCTION sgtca.painel_pedir(p_sessao text, p_acao text, p_parametro text, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.painel_liberacoes; v_id uuid; v_risco boolean;
BEGIN
 v_ator := sgtca._painel_exigir_conta_071();
 v := sgtca._painel_liberacao_071(v_ator, p_sessao);
 IF p_acao NOT IN ('backup_agora','verificar_backup','aprovar_deploy','reiniciar_api','reiniciar_worker')
  OR p_confirmacao IS DISTINCT FROM p_acao
  OR ((p_acao = 'aprovar_deploy') <> (p_parametro IS NOT NULL)) OR (p_parametro IS NOT NULL AND p_parametro !~ '^[0-9a-f]{40}$') THEN
  RAISE EXCEPTION 'PAINEL_ENTRADA_INVALIDA';
 END IF;
 v_risco := p_acao IN ('aprovar_deploy','reiniciar_api','reiniciar_worker');
 IF v_risco THEN
  IF v.risco_ate IS NULL OR v.risco_ate <= clock_timestamp() THEN RAISE EXCEPTION 'PAINEL_RISCO_INATIVO'; END IF;
  IF COALESCE(current_setting('sgtca.mfa_recente', true), '') <> '1' THEN RAISE EXCEPTION 'PAINEL_CONFIRMACAO_MFA'; END IF;
 END IF;
 BEGIN
  INSERT INTO sgtca.painel_pedidos (id_liberacao, id_usuario, acao, parametro) VALUES (v.id, v_ator, p_acao, p_parametro) RETURNING id INTO v_id;
 EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'PAINEL_PEDIDO_EM_ANDAMENTO';
 END;
 PERFORM sgtca._registrar_evento(v_ator, 'painel.acao_pedida', 'painel_pedido', v_id, jsonb_strip_nulls(jsonb_build_object('acao', p_acao, 'parametro', p_parametro)));
 RETURN jsonb_build_object('id', v_id, 'estado', 'pendente');
END $$;

CREATE FUNCTION sgtca.painel_encerrar(p_sessao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.painel_liberacoes;
BEGIN
 v_ator := sgtca._painel_exigir_conta_071();
 v := sgtca._painel_liberacao_071(v_ator, p_sessao);
 UPDATE sgtca.painel_liberacoes SET encerrada_em = clock_timestamp() WHERE id = v.id;
 PERFORM sgtca._registrar_evento(v_ator, 'painel.encerrado', 'painel_liberacao', v.id, '{}'::jsonb);
 RETURN jsonb_build_object('encerrado', true);
END $$;

-- Encerrar as sessões de uma conta (sem mudar senha): mesma autorização da redefinição de MFA (070) + painel ativo.
CREATE FUNCTION sgtca.painel_encerrar_sessoes(p_sessao text, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca._painel_exigir_conta_071();
 PERFORM sgtca._painel_liberacao_071(v_ator, p_sessao);
 IF p_id IS NULL OR p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id) THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || p_id::text, 0));          -- mesma trava das contas (066)
 PERFORM 1 FROM sgtca.atribuicoes_funcoes a WHERE a.id_usuario = p_id FOR SHARE;           -- funções estáveis até o fim
 -- mesma autorização da redefinição de MFA (070)
 IF sgtca._conta_privilegiada_066(p_id) THEN
  IF sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN RAISE EXCEPTION 'CONTA_PRIVILEGIADA'; END IF;
 ELSIF sgtca._possui_permissao(v_ator, 'usuarios.cadastros.gerenciar') IS NOT TRUE
   AND sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO';
 END IF;
 INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
 VALUES (p_id, false, 'legado', clock_timestamp())
 ON CONFLICT (id_usuario) DO UPDATE SET sessoes_validas_desde = clock_timestamp(), atualizada_em = clock_timestamp();
 PERFORM sgtca._registrar_evento(v_ator, 'conta.sessoes_encerradas', 'usuario', p_id, '{}'::jsonb);
 RETURN jsonb_build_object('id', p_id, 'sessoes_encerradas', true);
END $$;

-- Excluir conta (ação de risco): desativa, anonimiza e revoga sessões; a API apaga o login no Auth DEPOIS.
CREATE FUNCTION sgtca.painel_excluir_conta(p_sessao text, p_id uuid, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.painel_liberacoes;
BEGIN
 v_ator := sgtca._painel_exigir_conta_071();
 v := sgtca._painel_liberacao_071(v_ator, p_sessao);
 IF v.risco_ate IS NULL OR v.risco_ate <= clock_timestamp() THEN RAISE EXCEPTION 'PAINEL_RISCO_INATIVO'; END IF;
 IF COALESCE(current_setting('sgtca.mfa_recente', true), '') <> '1' THEN RAISE EXCEPTION 'PAINEL_CONFIRMACAO_MFA'; END IF;
 IF p_id IS NULL OR p_id = v_ator THEN RAISE EXCEPTION 'CONTA_PROPRIA'; END IF;
 IF p_confirmacao IS DISTINCT FROM 'excluir_conta' THEN RAISE EXCEPTION 'PAINEL_ENTRADA_INVALIDA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:primeiro_gestor', 0));               -- serializa com a regra do último gestor
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:auth:' || p_id::text, 0));
 IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id) THEN RAISE EXCEPTION 'CONTA_NAO_ENCONTRADA'; END IF;
 PERFORM 1 FROM sgtca.atribuicoes_funcoes a WHERE a.id_usuario = p_id FOR UPDATE;
 IF sgtca._conta_privilegiada_066(p_id) AND sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN RAISE EXCEPTION 'CONTA_PRIVILEGIADA'; END IF;
 IF sgtca._possui_permissao(v_ator, 'usuarios.cadastros.gerenciar') IS NOT TRUE AND sgtca._possui_permissao(v_ator, 'permissoes.gerenciar') IS NOT TRUE THEN
  RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 -- Revoga as funções vigentes: o gatilho da 066 (_proteger_ultimo_gestor_066) recusa se for o último gestor.
 UPDATE sgtca.atribuicoes_funcoes SET revogada_em = clock_timestamp(), revogada_por = v_ator, motivo_revogacao = 'conta excluída pelo painel'
  WHERE id_usuario = p_id AND revogada_em IS NULL;
 -- Liberação de painel da conta excluída deixa de valer imediatamente.
 UPDATE sgtca.painel_liberacoes SET encerrada_em = clock_timestamp() WHERE id_usuario = p_id AND encerrada_em IS NULL;
 PERFORM sgtca._cadastro_atualizar_usuario_066(p_id, 'Conta excluída', 'excluida+' || replace(p_id::text, '-', '') || '@sgtca.invalid');
 PERFORM sgtca._cadastro_situacao_usuario_066(p_id, false);
 INSERT INTO sgtca.contas_acesso AS c (id_usuario, troca_senha_pendente, origem, sessoes_validas_desde)
 VALUES (p_id, false, 'legado', clock_timestamp())
 ON CONFLICT (id_usuario) DO UPDATE SET sessoes_validas_desde = clock_timestamp(), atualizada_em = clock_timestamp();
 PERFORM sgtca._registrar_evento(v_ator, 'conta.excluida', 'usuario', p_id, '{}'::jsonb);
 RETURN jsonb_build_object('id', p_id, 'excluida', true);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._painel_liberacao_071(uuid,text)','sgtca._painel_exigir_conta_071()','sgtca.painel_ativar(text,text)',
  'sgtca.painel_estado(text)','sgtca.painel_pedir(text,text,text,text)','sgtca.painel_encerrar(text)',
  'sgtca.painel_encerrar_sessoes(text,uuid)','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.painel_ativar(text,text), sgtca.painel_estado(text), sgtca.painel_pedir(text,text,text,text),
 sgtca.painel_encerrar(text), sgtca.painel_encerrar_sessoes(text,uuid), sgtca.painel_excluir_conta(text,uuid,text) TO sgtca_api;

COMMENT ON TABLE sgtca.painel_liberacoes IS '071: liberações do painel feitas pelo root (sgtca-painel). Só o hash do código e da sessão.';
COMMENT ON TABLE sgtca.painel_pedidos IS '071: pedidos de ação do painel; executados só pelo agente root (sgtca-painel-agente).';

COMMIT;
