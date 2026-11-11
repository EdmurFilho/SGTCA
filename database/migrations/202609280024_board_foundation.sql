-- P4 preparatório: composição explícita e congelamento transacional da versão.
-- A RPC legada permanece para transição da API; não usar esta migração isoladamente
-- como evidência de que todo envio à banca está protegido.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('sgtca.exigir_ator()') IS NULL
     OR to_regclass('public.versoes_projeto') IS NULL
     OR to_regclass('sgtca.eventos_auditoria') IS NULL THEN
    RAISE EXCEPTION 'BASELINE_AUSENTE: banca requer P1, P3 e auditoria';
  END IF;
END $$;

INSERT INTO sgtca.permissoes(codigo,descricao) VALUES
 ('banca.gerenciar','Preparar composição de banca mediante concessão explícita e vínculo ao projeto.')
ON CONFLICT(codigo) DO NOTHING;
-- Deliberadamente sem funcoes_permissoes: nenhuma função legada recebe a permissão.

CREATE TABLE sgtca.bancas_projeto (
 id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_projeto UUID NOT NULL UNIQUE REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_versao_congelada UUID UNIQUE REFERENCES public.versoes_projeto(id) ON DELETE RESTRICT,
 estado TEXT NOT NULL DEFAULT 'preparada' CHECK(estado IN ('preparada','enviada')),
 preparada_por UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 preparada_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 enviada_por UUID REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 enviada_em TIMESTAMPTZ,
 CONSTRAINT chk_banca_envio CHECK ((estado='enviada') = (id_versao_congelada IS NOT NULL AND enviada_por IS NOT NULL AND enviada_em IS NOT NULL))
);
CREATE TABLE sgtca.membros_banca (
 id_banca UUID NOT NULL REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 posicao TEXT NOT NULL CHECK(posicao IN ('orientador','especialista','terceiro')),
 id_usuario UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 atribuido_em TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(id_banca,posicao),
 UNIQUE(id_banca,id_usuario)
);
ALTER TABLE sgtca.bancas_projeto OWNER TO sgtca_owner;
ALTER TABLE sgtca.membros_banca OWNER TO sgtca_owner;
ALTER TABLE sgtca.bancas_projeto ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.membros_banca ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.bancas_projeto FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.membros_banca FORCE ROW LEVEL SECURITY;
CREATE POLICY banca_owner ON sgtca.bancas_projeto FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY membros_owner ON sgtca.membros_banca FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.bancas_projeto,sgtca.membros_banca FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;

-- O papel de função recebe apenas as colunas necessárias. O cliente API não
-- recebe UPDATE direto; o dono protegido opera sob SECURITY DEFINER.
GRANT SELECT, UPDATE(status,atualizado_em) ON public.projetos_tca TO sgtca_owner;
-- A policy legada de UPDATE também é avaliada pelo executor; a função retorna
-- NULL sem JWT e não concede autoridade ao dono, que depende da policy própria.
GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO sgtca_owner;
ALTER POLICY sgtca_owner_projeto_upload_lock ON public.projetos_tca
  USING(true) WITH CHECK(true);
ALTER POLICY sgtca_owner_projeto_upload_no_update ON public.projetos_tca
  USING(true) WITH CHECK(true);
GRANT UPDATE(congelada_banca,atualizado_em) ON public.versoes_projeto TO sgtca_owner;

CREATE FUNCTION sgtca.preparar_banca_projeto(
 p_id_projeto UUID,p_especialista UUID,p_terceiro UUID
) RETURNS sgtca.bancas_projeto
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_projeto public.projetos_tca%ROWTYPE;
        v_banca sgtca.bancas_projeto%ROWTYPE; v_membro UUID;
BEGIN
 v_ator:=sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto'],ARRAY[p_id_projeto]);
 IF p_id_projeto IS NULL OR p_especialista IS NULL OR p_terceiro IS NULL THEN
   RAISE EXCEPTION 'BANCA_MEMBROS_INVALIDOS'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_id_projeto::text,0));
 SELECT * INTO v_projeto FROM public.projetos_tca WHERE id=p_id_projeto FOR UPDATE;
 IF NOT FOUND OR v_projeto.status IS DISTINCT FROM 'em_producao'
    OR v_projeto.id_professor IS NULL THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 IF p_especialista=p_terceiro OR p_especialista=v_projeto.id_professor
    OR p_terceiro=v_projeto.id_professor THEN RAISE EXCEPTION 'BANCA_MEMBROS_REPETIDOS'; END IF;
 -- Ordem estável de locks reduz deadlock em duas composições concorrentes.
 FOR v_membro IN SELECT id FROM public.usuarios
   WHERE id IN (v_projeto.id_professor,p_especialista,p_terceiro)
     AND ativo IS TRUE ORDER BY id FOR SHARE LOOP NULL; END LOOP;
 IF (SELECT count(*) FROM public.usuarios WHERE id IN
   (v_projeto.id_professor,p_especialista,p_terceiro) AND ativo IS TRUE)<>3 THEN
   RAISE EXCEPTION 'BANCA_MEMBRO_INATIVO'; END IF;
 IF sgtca._possui_permissao(v_projeto.id_professor,'projeto.orientado.acessar',
       ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE
    OR sgtca._possui_permissao(p_especialista,'banca.atribuida.acessar',
       ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE
    OR sgtca._possui_permissao(p_terceiro,'banca.atribuida.acessar',
       ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE THEN
   RAISE EXCEPTION 'BANCA_MEMBRO_NAO_HABILITADO'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto WHERE id_projeto=p_id_projeto FOR UPDATE;
 IF FOUND THEN RAISE EXCEPTION 'BANCA_JA_PREPARADA'; END IF;
 INSERT INTO sgtca.bancas_projeto(id_projeto,preparada_por) VALUES(p_id_projeto,v_ator)
   RETURNING * INTO v_banca;
 INSERT INTO sgtca.membros_banca(id_banca,posicao,id_usuario) VALUES
   (v_banca.id,'orientador',v_projeto.id_professor),
   (v_banca.id,'especialista',p_especialista),
   (v_banca.id,'terceiro',p_terceiro);
 PERFORM sgtca._registrar_evento(v_ator,'banca.preparada','banca',v_banca.id,
   pg_catalog.jsonb_build_object('id_projeto',p_id_projeto,'orientador',v_projeto.id_professor,
      'especialista',p_especialista,'terceiro',p_terceiro));
 RETURN v_banca;
END $$;
ALTER FUNCTION sgtca.preparar_banca_projeto(UUID,UUID,UUID) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.preparar_banca_projeto(UUID,UUID,UUID) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.preparar_banca_projeto(UUID,UUID,UUID) TO sgtca_api;

CREATE FUNCTION sgtca.enviar_banca_com_versao(p_id_projeto UUID,p_id_versao UUID)
RETURNS sgtca.bancas_projeto
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator UUID; v_projeto public.projetos_tca%ROWTYPE;
        v_banca sgtca.bancas_projeto%ROWTYPE; v_versao public.versoes_projeto%ROWTYPE;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL OR p_id_versao IS NULL THEN RAISE EXCEPTION 'BANCA_ENTRADA_INVALIDA'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_id_projeto::text,0));
 SELECT * INTO v_projeto FROM public.projetos_tca WHERE id=p_id_projeto FOR UPDATE;
 IF NOT FOUND OR v_projeto.id_professor IS DISTINCT FROM v_ator
    OR v_projeto.status IS DISTINCT FROM 'em_producao' THEN
   RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 IF sgtca._possui_permissao(v_ator,'projeto.orientado.acessar',
      ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto WHERE id_projeto=p_id_projeto FOR UPDATE;
 IF NOT FOUND OR v_banca.estado IS DISTINCT FROM 'preparada' THEN
   RAISE EXCEPTION 'BANCA_NAO_PREPARADA'; END IF;
 IF (SELECT count(*) FROM sgtca.membros_banca WHERE id_banca=v_banca.id)<>3
    OR NOT EXISTS(SELECT 1 FROM sgtca.membros_banca WHERE id_banca=v_banca.id
       AND posicao='orientador' AND id_usuario=v_ator) THEN
   RAISE EXCEPTION 'BANCA_COMPOSICAO_INVALIDA'; END IF;
 -- Revalida a composição no momento de congelar, não somente ao preparar.
 PERFORM 1 FROM public.usuarios u JOIN sgtca.membros_banca m ON m.id_usuario=u.id
   WHERE m.id_banca=v_banca.id ORDER BY u.id FOR SHARE OF u;
 IF EXISTS(SELECT 1 FROM sgtca.membros_banca m JOIN public.usuarios u ON u.id=m.id_usuario
      WHERE m.id_banca=v_banca.id AND u.ativo IS DISTINCT FROM TRUE) THEN
   RAISE EXCEPTION 'BANCA_MEMBRO_INATIVO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=v_banca.id
      AND m.posicao IN ('especialista','terceiro')
      AND sgtca._possui_permissao(m.id_usuario,'banca.atribuida.acessar',
         ARRAY['projeto'],ARRAY[p_id_projeto]) IS NOT TRUE) THEN
   RAISE EXCEPTION 'BANCA_MEMBRO_NAO_HABILITADO'; END IF;
 SELECT * INTO v_versao FROM public.versoes_projeto WHERE id=p_id_versao
    AND id_projeto=p_id_projeto FOR UPDATE;
 IF NOT FOUND OR v_versao.estado IS DISTINCT FROM 'pronto'
    OR v_versao.inspecao_estado IS DISTINCT FROM 'aprovado'
    OR v_versao.numero_versao IS DISTINCT FROM
       (SELECT max(numero_versao) FROM public.versoes_projeto WHERE id_projeto=p_id_projeto)
    OR v_versao.congelada_banca IS TRUE THEN RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 UPDATE public.versoes_projeto SET congelada_banca=TRUE,atualizado_em=clock_timestamp()
   WHERE id=p_id_versao AND id_projeto=p_id_projeto AND estado='pronto'
     AND inspecao_estado='aprovado';
 UPDATE public.projetos_tca SET status='enviado_banca',atualizado_em=clock_timestamp()
   WHERE id=p_id_projeto AND id_professor=v_ator AND status='em_producao';
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_ALTERADO'; END IF;
 UPDATE sgtca.bancas_projeto SET estado='enviada',id_versao_congelada=p_id_versao,
   enviada_por=v_ator,enviada_em=clock_timestamp() WHERE id=v_banca.id RETURNING * INTO v_banca;
 PERFORM sgtca._registrar_evento(v_ator,'banca.versao_congelada','banca',v_banca.id,
   pg_catalog.jsonb_build_object('id_projeto',p_id_projeto,'id_versao',p_id_versao));
 RETURN v_banca;
END $$;
ALTER FUNCTION sgtca.enviar_banca_com_versao(UUID,UUID) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.enviar_banca_com_versao(UUID,UUID) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker;
GRANT EXECUTE ON FUNCTION sgtca.enviar_banca_com_versao(UUID,UUID) TO sgtca_api;

COMMIT;
