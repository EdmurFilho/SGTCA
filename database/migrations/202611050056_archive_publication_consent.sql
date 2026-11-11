-- Autorização de publicação no acervo pelo aluno (decisão do usuário, 05/11/2026).
-- No primeiro envio de versão o aluno escolhe autorizar ou não; não há confirmação no final. Depois, só pode revogar
-- ("Revogar autorização de publicação no acervo" em "Meu TCA"). Atualização 05/11 (decisão do usuário): quem não autorizou
-- (ou revogou) pode autorizar depois em "Meu TCA". Vale sempre a decisão mais recente; o histórico é append-only. Registro POR ALUNO e por projeto (pronto para coautores
-- no futuro), append-only, com a versão do texto do termo aceita. O texto é minuta até revisão do jurídico da escola.
-- Nada aqui publica trabalhos: a futura publicação de TCA novos no acervo deverá exigir decisão vigente 'autoriza'.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE TABLE sgtca.termos_autorizacao_acervo (
 versao integer PRIMARY KEY CHECK (versao>0),
 texto text NOT NULL CHECK (char_length(texto) BETWEEN 50 AND 20000),
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 minuta boolean NOT NULL,
 vigente_desde timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE sgtca.autorizacoes_acervo_aluno (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 decisao text NOT NULL CHECK (decisao IN ('autoriza','nao_autoriza','revoga')),
 versao_termo integer NOT NULL REFERENCES sgtca.termos_autorizacao_acervo(versao) ON DELETE RESTRICT,
 sha256_termo text NOT NULL CHECK (sha256_termo ~ '^[0-9a-f]{64}$'),
 origem text NOT NULL CHECK (origem IN ('primeiro_envio','meu_tca')),
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Só a primeira decisão vem do primeiro envio; as seguintes, de "Meu TCA". A sequência define a decisão vigente.
CREATE UNIQUE INDEX uq_autorizacao_acervo_inicial ON sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno) WHERE origem='primeiro_envio';
CREATE INDEX idx_autorizacao_acervo_vigente ON sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,seq DESC);
ALTER TABLE sgtca.autorizacoes_acervo_aluno ADD CONSTRAINT chk_autorizacao_acervo_origem
 CHECK ((origem='primeiro_envio' AND decisao IN ('autoriza','nao_autoriza')) OR (origem='meu_tca' AND decisao IN ('autoriza','revoga')));

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['termos_autorizacao_acervo','autorizacoes_acervo_aluno'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING(true) WITH CHECK(true)',t||'_owner',t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',t);
 END LOOP;
END $$;
CREATE FUNCTION sgtca._autorizacao_acervo_append_only() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_IMUTAVEL'; END $$;
CREATE TRIGGER autorizacao_acervo_append_only BEFORE UPDATE OR DELETE ON sgtca.autorizacoes_acervo_aluno FOR EACH ROW EXECUTE FUNCTION sgtca._autorizacao_acervo_append_only();
CREATE TRIGGER autorizacao_acervo_sem_truncate BEFORE TRUNCATE ON sgtca.autorizacoes_acervo_aluno FOR EACH STATEMENT EXECUTE FUNCTION sgtca._autorizacao_acervo_append_only();
CREATE TRIGGER termo_acervo_append_only BEFORE UPDATE OR DELETE ON sgtca.termos_autorizacao_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._autorizacao_acervo_append_only();
CREATE TRIGGER termo_acervo_sem_truncate BEFORE TRUNCATE ON sgtca.termos_autorizacao_acervo FOR EACH STATEMENT EXECUTE FUNCTION sgtca._autorizacao_acervo_append_only();

-- Versão 1 do texto: MINUTA para revisão do jurídico da escola (não é parecer jurídico).
INSERT INTO sgtca.termos_autorizacao_acervo(versao,texto,sha256,minuta)
SELECT 1,t,pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(t,'UTF8')),'hex'),true FROM (VALUES (
'TERMO DE AUTORIZAÇÃO PARA DISPONIBILIZAÇÃO DO TCA NO ACERVO (minuta, versão 1)

Ao escolher "Autorizo", eu, autor(a) deste Trabalho de Conclusão (TCA), concedo à escola, de forma gratuita e não exclusiva, nos termos da Lei nº 9.610/1998, autorização para disponibilizar a versão final aprovada do meu trabalho no acervo do SGTCA, com as seguintes condições:

1. Acesso: somente pessoas com conta no SGTCA. Alunos apenas visualizam o trabalho na tela; professores e coordenação também podem baixá-lo.
2. Identificação: meu nome e o nome do(a) orientador(a) podem aparecer junto ao trabalho. A escola não altera o conteúdo.
3. Avaliação da banca: junto ao trabalho podem aparecer a nota final do TCA, o parecer geral e os comentários por critério escritos pelos membros da banca, identificados apenas pela função (orientador, especialista, terceiro membro). As notas individuais de cada membro não são exibidas.
4. Continuo sendo o(a) titular dos direitos autorais do trabalho; esta autorização não transfere esses direitos.
5. Declaro que o trabalho é de minha autoria e que tenho permissão para usar materiais de terceiros nele incluídos (imagens, entrevistas, dados).
6. Posso revogar esta autorização a qualquer momento. Antes da publicação, em "Meu TCA" ou em "Meus TCAs no acervo", e a revogação vale na hora. Depois da publicação, em "Meus TCAs no acervo" (menu do perfil), por um pedido de retirada que entra em vigor às 00:00 do dia seguinte e que posso cancelar até lá.
7. Meus dados pessoais exibidos no acervo (nome, vínculo com o trabalho e a nota final do TCA) são tratados conforme a Lei nº 13.709/2018 (LGPD), apenas para a finalidade de divulgação acadêmica descrita acima.

Ao escolher "Não autorizo", o trabalho não é disponibilizado no acervo; isso não afeta a avaliação do TCA. Posso mudar de ideia depois e autorizar em "Meu TCA" ou em "Meus TCAs no acervo".')) v(t);

CREATE FUNCTION sgtca._estado_autorizacao_acervo(p_id_projeto uuid,p_id_aluno uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'decisao',CASE a.decisao WHEN 'autoriza' THEN 'autorizada' WHEN 'nao_autoriza' THEN 'nao_autorizada' WHEN 'revoga' THEN 'revogada' END,
  'decidido_em',a.criado_em,
  'versao_termo_aceito',a.versao_termo)
 FROM (SELECT NULL::int AS z) z LEFT JOIN LATERAL (SELECT r.decisao,r.criado_em,r.versao_termo FROM sgtca.autorizacoes_acervo_aluno r
  WHERE r.id_projeto=p_id_projeto AND r.id_aluno=p_id_aluno ORDER BY r.seq DESC LIMIT 1) a ON true $$;

CREATE FUNCTION sgtca._exigir_aluno_do_projeto(p_id_projeto uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_ENTRADA_INVALIDA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca p WHERE p.id=p_id_projeto AND p.id_aluno=v_ator FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_NAO_AUTORIZADA'; END IF;
 -- Acesso contextual: inscrição cancelada (projeto arquivado) também tira a decisão do aluno.
 IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.proprio.acessar',p_id_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'ACERVO_AUTORIZACAO_NAO_AUTORIZADA'; END IF;
 RETURN v_ator;
END $$;

-- Aluno: estado atual e o texto vigente do termo.
CREATE FUNCTION sgtca.consultar_autorizacao_acervo(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_t sgtca.termos_autorizacao_acervo;
BEGIN
 v_ator:=sgtca._exigir_aluno_do_projeto(p_id_projeto);
 SELECT * INTO v_t FROM sgtca.termos_autorizacao_acervo t ORDER BY t.versao DESC LIMIT 1;
 RETURN sgtca._estado_autorizacao_acervo(p_id_projeto,v_ator)||jsonb_build_object('termo',jsonb_build_object('versao',v_t.versao,'texto',v_t.texto,'minuta',v_t.minuta));
END $$;

-- Decisão inicial (uma vez, no primeiro envio). A versão do termo precisa ser a vigente que o aluno leu.
CREATE FUNCTION sgtca.registrar_autorizacao_acervo(p_id_projeto uuid,p_autoriza boolean,p_versao_termo integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_t sgtca.termos_autorizacao_acervo;
BEGIN
 IF p_autoriza IS NULL OR p_versao_termo IS NULL THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca._exigir_aluno_do_projeto(p_id_projeto);
 SELECT * INTO v_t FROM sgtca.termos_autorizacao_acervo t ORDER BY t.versao DESC LIMIT 1;
 IF v_t.versao<>p_versao_termo THEN RAISE EXCEPTION 'ACERVO_TERMO_DESATUALIZADO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.autorizacoes_acervo_aluno a WHERE a.id_projeto=p_id_projeto AND a.id_aluno=v_ator) THEN
  RAISE EXCEPTION 'ACERVO_AUTORIZACAO_JA_REGISTRADA'; END IF;
 INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
  VALUES(p_id_projeto,v_ator,CASE WHEN p_autoriza THEN 'autoriza' ELSE 'nao_autoriza' END,v_t.versao,v_t.sha256,'primeiro_envio');
 PERFORM sgtca._registrar_evento(v_ator,'acervo.autorizacao_'||CASE WHEN p_autoriza THEN 'concedida' ELSE 'negada' END,'projeto',p_id_projeto,
  jsonb_build_object('versao_termo',v_t.versao,'sha256_termo',v_t.sha256));
 RETURN sgtca.consultar_autorizacao_acervo(p_id_projeto);
END $$;

-- Decisão vigente do aluno (última da sequência), sob o advisory do projeto tomado por _exigir_aluno_do_projeto.
CREATE FUNCTION sgtca._decisao_vigente_acervo(p_id_projeto uuid,p_id_aluno uuid) RETURNS sgtca.autorizacoes_acervo_aluno
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT r FROM sgtca.autorizacoes_acervo_aluno r WHERE r.id_projeto=p_id_projeto AND r.id_aluno=p_id_aluno ORDER BY r.seq DESC LIMIT 1 $$;

-- "Meu TCA": quem não autorizou (ou revogou) pode autorizar depois, aceitando a versão vigente do termo.
CREATE FUNCTION sgtca.autorizar_acervo_depois(p_id_projeto uuid,p_versao_termo integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_t sgtca.termos_autorizacao_acervo; v_a sgtca.autorizacoes_acervo_aluno;
BEGIN
 IF p_versao_termo IS NULL THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca._exigir_aluno_do_projeto(p_id_projeto);
 v_a:=sgtca._decisao_vigente_acervo(p_id_projeto,v_ator);
 IF v_a.id IS NULL THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_PENDENTE'; END IF;
 IF v_a.decisao='autoriza' THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_JA_VIGENTE'; END IF;
 SELECT * INTO v_t FROM sgtca.termos_autorizacao_acervo t ORDER BY t.versao DESC LIMIT 1;
 IF v_t.versao<>p_versao_termo THEN RAISE EXCEPTION 'ACERVO_TERMO_DESATUALIZADO'; END IF;
 INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
  VALUES(p_id_projeto,v_ator,'autoriza',v_t.versao,v_t.sha256,'meu_tca');
 PERFORM sgtca._registrar_evento(v_ator,'acervo.autorizacao_concedida','projeto',p_id_projeto,
  jsonb_build_object('versao_termo',v_t.versao,'sha256_termo',v_t.sha256,'origem','meu_tca'));
 RETURN sgtca.consultar_autorizacao_acervo(p_id_projeto);
END $$;

CREATE FUNCTION sgtca.revogar_autorizacao_acervo(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_a sgtca.autorizacoes_acervo_aluno;
BEGIN
 v_ator:=sgtca._exigir_aluno_do_projeto(p_id_projeto);
 v_a:=sgtca._decisao_vigente_acervo(p_id_projeto,v_ator);
 IF v_a.id IS NULL OR v_a.decisao<>'autoriza' THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_NAO_VIGENTE'; END IF;
 INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
  VALUES(p_id_projeto,v_ator,'revoga',v_a.versao_termo,v_a.sha256_termo,'meu_tca');
 PERFORM sgtca._registrar_evento(v_ator,'acervo.autorizacao_revogada','projeto',p_id_projeto,jsonb_build_object('versao_termo',v_a.versao_termo));
 RETURN sgtca.consultar_autorizacao_acervo(p_id_projeto);
END $$;

-- Coordenação/catalogação: consulta da decisão de cada aluno do projeto (para a futura publicação de TCA novos).
CREATE FUNCTION sgtca.consultar_autorizacao_acervo_projeto(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_aluno uuid;
BEGIN
 PERFORM sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 SELECT p.id_aluno INTO v_aluno FROM public.projetos_tca p WHERE p.id=p_id_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_NAO_AUTORIZADA'; END IF;
 RETURN jsonb_build_object('alunos',jsonb_build_array(sgtca._estado_autorizacao_acervo(p_id_projeto,v_aluno)));
END $$;

DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure::text AS assinatura,p.proname FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace
   AND p.proname IN ('_autorizacao_acervo_append_only','_estado_autorizacao_acervo','_exigir_aluno_do_projeto','consultar_autorizacao_acervo',
    '_decisao_vigente_acervo','autorizar_acervo_depois','registrar_autorizacao_acervo','revogar_autorizacao_acervo','consultar_autorizacao_acervo_projeto') LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f.assinatura);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f.assinatura);
  IF f.proname IN ('consultar_autorizacao_acervo','autorizar_acervo_depois','registrar_autorizacao_acervo','revogar_autorizacao_acervo','consultar_autorizacao_acervo_projeto') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f.assinatura);
  END IF;
 END LOOP;
END $$;
GRANT SELECT,INSERT ON sgtca.autorizacoes_acervo_aluno TO sgtca_owner;
GRANT SELECT ON sgtca.termos_autorizacao_acervo TO sgtca_owner;
COMMIT;
