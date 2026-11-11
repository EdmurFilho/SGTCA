-- J04: retirada do acervo a pedido do aluno (decisão do usuário, 07/11/2026).
-- Depois de publicado, o aluno só revoga pela página "Meus TCAs publicados" (caminho mais longo, de propósito):
-- abre um pedido de retirada que entra em vigor às 00:00 do dia seguinte (horário de São Paulo); a coordenação é
-- avisada; até lá o aluno pode cancelar. Na data, o item some do acervo para os leitores imediatamente e a manutenção
-- aplica a retirada (item retirado + autorização revogada). O link simples de revogar em "Meu TCA" deixa de valer
-- enquanto houver item publicado.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._projeto_pronto_acervo(uuid)') IS NULL OR to_regprocedure('sgtca._arquivo_publicado_acervo_055(uuid)') IS NULL
  OR to_regprocedure('sgtca.revogar_autorizacao_acervo(uuid)') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE TABLE sgtca.pedidos_retirada_acervo (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_item uuid NOT NULL REFERENCES sgtca.itens_acervo(id) ON DELETE RESTRICT,
 id_projeto uuid NOT NULL REFERENCES public.projetos_tca(id) ON DELETE RESTRICT,
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 solicitado_em timestamptz NOT NULL,
 efetivo_em timestamptz NOT NULL,
 estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','cancelado','aplicado')),
 cancelado_em timestamptz,
 aplicado_em timestamptz,
 CHECK (efetivo_em > solicitado_em),
 CHECK ((estado='cancelado')=(cancelado_em IS NOT NULL) AND (estado='aplicado')=(aplicado_em IS NOT NULL)),
 CHECK (cancelado_em IS NULL OR cancelado_em < efetivo_em),
 CHECK (aplicado_em IS NULL OR aplicado_em >= efetivo_em)
);
CREATE UNIQUE INDEX uq_pedido_retirada_pendente_063 ON sgtca.pedidos_retirada_acervo(id_item) WHERE estado='pendente';
CREATE INDEX pedidos_retirada_vencidos_063 ON sgtca.pedidos_retirada_acervo(efetivo_em) WHERE estado='pendente';
ALTER TABLE sgtca.pedidos_retirada_acervo OWNER TO sgtca_owner;
ALTER TABLE sgtca.pedidos_retirada_acervo ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.pedidos_retirada_acervo FORCE ROW LEVEL SECURITY;
CREATE POLICY pedidos_retirada_owner ON sgtca.pedidos_retirada_acervo FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.pedidos_retirada_acervo FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

-- Só pendente → cancelado ou pendente → aplicado; nada mais muda e nada é apagado.
CREATE FUNCTION sgtca._pedido_retirada_guarda_063() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'ACERVO_RETIRADA_IMUTAVEL'; END IF;
 IF OLD.estado<>'pendente' OR NEW.estado NOT IN ('cancelado','aplicado')
  OR (NEW.id,NEW.id_item,NEW.id_projeto,NEW.id_aluno,NEW.solicitado_em,NEW.efetivo_em)
   IS DISTINCT FROM (OLD.id,OLD.id_item,OLD.id_projeto,OLD.id_aluno,OLD.solicitado_em,OLD.efetivo_em) THEN
  RAISE EXCEPTION 'ACERVO_RETIRADA_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER pedido_retirada_guarda_063 BEFORE UPDATE OR DELETE ON sgtca.pedidos_retirada_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._pedido_retirada_guarda_063();
CREATE FUNCTION sgtca._pedido_retirada_sem_truncate_063() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'ACERVO_RETIRADA_IMUTAVEL'; END $$;
CREATE TRIGGER pedido_retirada_sem_truncate_063 BEFORE TRUNCATE ON sgtca.pedidos_retirada_acervo FOR EACH STATEMENT EXECUTE FUNCTION sgtca._pedido_retirada_sem_truncate_063();
-- Um pedido pendente por projeto (o pedido vale para o trabalho, não só para um registro do acervo).
CREATE UNIQUE INDEX uq_pedido_retirada_pendente_projeto_063 ON sgtca.pedidos_retirada_acervo(id_projeto) WHERE estado='pendente';

-- Enquanto houver pedido pendente do projeto, a coordenação não cria, publica nem exclui item desse projeto
-- (não dá para contornar o pedido trocando o registro). Retirar continua permitido.
CREATE FUNCTION sgtca._item_acervo_pedido_pendente_063() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.id_projeto IS NOT NULL AND (TG_OP='INSERT' OR NEW.estado IN ('publicado','excluido') AND NEW.estado IS DISTINCT FROM OLD.estado)
  AND EXISTS(SELECT 1 FROM sgtca.pedidos_retirada_acervo r WHERE r.id_projeto=NEW.id_projeto AND r.estado='pendente') THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_RETIRADA_PENDENTE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER item_acervo_pedido_pendente_063 BEFORE INSERT OR UPDATE OF estado ON sgtca.itens_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._item_acervo_pedido_pendente_063();

-- Avisos: coordenação (link /archive-admin) e aluno (link /my-published).
CREATE POLICY sgtca_owner_aviso_retirada_063 ON public.notificacoes FOR INSERT TO sgtca_owner
 WITH CHECK(tipo='sistema' AND link IN ('/archive-admin','/my-published')
   AND titulo IN ('Pedido de retirada do acervo','Pedido de retirada cancelado','TCA retirado do acervo')
   AND chave_dedup ~ '^retirada:[0-9a-f-]{36}:(pedido|cancelado|aplicada)$');

CREATE FUNCTION sgtca._avisar_coordenacao_retirada_063(p_pedido uuid,p_tipo text,p_titulo text,p_corpo text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
 SELECT DISTINCT u.id,'sistema',p_titulo,p_corpo,'/archive-admin','retirada:'||p_pedido::text||':'||p_tipo
 FROM sgtca.atribuicoes_funcoes a JOIN public.usuarios u ON u.id=a.id_usuario AND u.ativo IS TRUE
 WHERE a.funcao_codigo='coordenacao' AND a.revogada_em IS NULL AND a.inicio_em<=clock_timestamp() AND (a.fim_em IS NULL OR a.fim_em>clock_timestamp())
 ON CONFLICT DO NOTHING $$;

-- Visível ao leitor: publicado, sem pedido de retirada já em vigor e, se do sistema, com autorização vigente.
CREATE FUNCTION sgtca._item_acervo_visivel_063(p_item sgtca.itens_acervo) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT p_item.estado='publicado'
  AND NOT EXISTS(SELECT 1 FROM sgtca.pedidos_retirada_acervo r WHERE (r.id_item=p_item.id OR r.id_projeto=p_item.id_projeto)
   AND r.estado='pendente' AND r.efetivo_em<=clock_timestamp())
  AND (p_item.origem<>'sgtca' OR EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=p_item.id_projeto
   AND (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao='autoriza')) $$;

CREATE OR REPLACE FUNCTION sgtca.pesquisar_acervo(
    p_busca TEXT DEFAULT NULL, p_pagina INTEGER DEFAULT 1,
    p_area TEXT DEFAULT NULL, p_ano INTEGER DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    v_ator UUID;
    v_busca TEXT := NULLIF(btrim(p_busca), '');
    v_area TEXT := NULLIF(btrim(p_area), '');
    v_total BIGINT;
    v_items JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.publicado.consultar');
    IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000
       OR (v_busca IS NOT NULL AND char_length(v_busca) > 120)
       OR (v_area IS NOT NULL AND char_length(v_area) > 120)
       OR (p_ano IS NOT NULL AND p_ano NOT BETWEEN 1900 AND 2100) THEN
        RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO';
    END IF;
    SELECT count(*) INTO v_total FROM sgtca.itens_acervo a
    WHERE a.estado = 'publicado' AND sgtca._item_acervo_visivel_063(a)
      AND (v_area IS NULL OR a.area = v_area)
      AND (p_ano IS NULL OR a.ano = p_ano)
      AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig, a.titulo || ' ' || a.tema)
           @@ pg_catalog.plainto_tsquery('simple'::regconfig, v_busca));
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', x.id, 'title', x.titulo, 'theme', x.tema, 'abstract', x.resumo,
        'keywords', x.palavras_chave, 'year', x.ano, 'area', x.area,
        'authors', x.autores_publicos, 'advisor', x.orientador_publico
    ) ORDER BY x.ano DESC, x.publicado_em DESC, x.id), '[]'::jsonb) INTO v_items
    FROM (SELECT a.id, a.titulo, a.tema, a.resumo, a.palavras_chave,
                 a.ano, a.area, a.autores_publicos, a.orientador_publico, a.publicado_em
          FROM sgtca.itens_acervo a
          WHERE a.estado = 'publicado' AND sgtca._item_acervo_visivel_063(a)
            AND (v_area IS NULL OR a.area = v_area)
            AND (p_ano IS NULL OR a.ano = p_ano)
            AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig, a.titulo || ' ' || a.tema)
                 @@ pg_catalog.plainto_tsquery('simple'::regconfig, v_busca))
          ORDER BY a.ano DESC, a.publicado_em DESC, a.id
          LIMIT 20 OFFSET (p_pagina - 1) * 20) x;
    RETURN jsonb_build_object('items', v_items, 'page', p_pagina,
        'totalPages', ceil(v_total::numeric / 20)::integer, 'total', v_total);
END $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_item_acervo(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_resultado JSONB;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.publicado.consultar');
    IF p_id IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    SELECT jsonb_build_object(
        'id', a.id, 'title', a.titulo, 'theme', a.tema, 'abstract', a.resumo,
        'keywords', a.palavras_chave, 'year', a.ano, 'area', a.area,
        'authors', a.autores_publicos, 'advisor', a.orientador_publico
    ) INTO v_resultado
    FROM sgtca.itens_acervo a WHERE a.id = p_id AND a.estado = 'publicado' AND sgtca._item_acervo_visivel_063(a);
    IF v_resultado IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    RETURN v_resultado;
END $$;

CREATE OR REPLACE FUNCTION sgtca._arquivo_publicado_acervo_055(p_item uuid)
RETURNS TABLE(chave text,sha256 text,tamanho bigint,tipo text,titulo text,ano integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.chave,a.sha256,a.tamanho,a.tipo,i.titulo,i.ano FROM sgtca.itens_acervo i
  JOIN sgtca.arquivos_acervo a ON a.id_item=i.id AND a.estado='aprovado' AND a.chave=i.chave_arquivo_privado
   AND a.sha256=i.sha256_arquivo AND a.inspecionado_em=i.arquivo_inspecionado_em
  WHERE i.id=p_item AND i.estado='publicado' AND i.tipo_arquivo='application/pdf' AND sgtca._item_acervo_visivel_063(i) $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_acesso_arquivo_acervo(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_tamanho bigint;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.publicado.consultar');
 IF p_item IS NULL OR NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id=p_item AND i.estado='publicado' AND sgtca._item_acervo_visivel_063(i)) THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 SELECT f.tamanho INTO v_tamanho FROM sgtca._arquivo_publicado_acervo_055(p_item) f;
 RETURN jsonb_build_object('disponivel',v_tamanho IS NOT NULL,'tamanho',v_tamanho,
  'pode_baixar',v_tamanho IS NOT NULL AND sgtca._possui_permissao(v_ator,'repositorio.arquivo.baixar',ARRAY[]::text[],ARRAY[]::uuid[]) IS TRUE);
END $$;

-- Item publicado do projeto (para bloquear a revogação simples e mostrar o aviso em "Meu TCA").
CREATE FUNCTION sgtca._projeto_publicado_acervo_063(p_id_projeto uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id_projeto=p_id_projeto AND i.estado='publicado') $$;

CREATE OR REPLACE FUNCTION sgtca.consultar_autorizacao_acervo(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_t sgtca.termos_autorizacao_acervo;
BEGIN
 v_ator:=sgtca._exigir_aluno_do_projeto(p_id_projeto);
 SELECT * INTO v_t FROM sgtca.termos_autorizacao_acervo t ORDER BY t.versao DESC LIMIT 1;
 RETURN sgtca._estado_autorizacao_acervo(p_id_projeto,v_ator)||jsonb_build_object('termo',jsonb_build_object('versao',v_t.versao,'texto',v_t.texto,'minuta',v_t.minuta),
  'publicado_no_acervo',sgtca._projeto_publicado_acervo_063(p_id_projeto));
END $$;

CREATE OR REPLACE FUNCTION sgtca.revogar_autorizacao_acervo(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_a sgtca.autorizacoes_acervo_aluno;
BEGIN
 v_ator:=sgtca._exigir_aluno_do_projeto(p_id_projeto);
 IF sgtca._projeto_publicado_acervo_063(p_id_projeto) THEN RAISE EXCEPTION 'ACERVO_REVOGACAO_PELO_ACERVO'; END IF;
 v_a:=sgtca._decisao_vigente_acervo(p_id_projeto,v_ator);
 IF v_a.id IS NULL OR v_a.decisao<>'autoriza' THEN RAISE EXCEPTION 'ACERVO_AUTORIZACAO_NAO_VIGENTE'; END IF;
 INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
  VALUES(p_id_projeto,v_ator,'revoga',v_a.versao_termo,v_a.sha256_termo,'meu_tca');
 PERFORM sgtca._registrar_evento(v_ator,'acervo.autorizacao_revogada','projeto',p_id_projeto,jsonb_build_object('versao_termo',v_a.versao_termo));
 RETURN sgtca.consultar_autorizacao_acervo(p_id_projeto);
END $$;

CREATE FUNCTION sgtca._pedido_retirada_dto_063(r sgtca.pedidos_retirada_acervo) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_build_object('id',r.id,'estado',r.estado,'solicitado_em',r.solicitado_em,'efetivo_em',r.efetivo_em,
  'cancelado_em',r.cancelado_em,'aplicado_em',r.aplicado_em,'pode_cancelar',r.estado='pendente' AND clock_timestamp()<r.efetivo_em) END $$;

-- "Meus TCAs publicados": itens do sistema dos projetos do aluno que estão publicados ou foram retirados a pedido dele.
CREATE FUNCTION sgtca.listar_meus_tcas_publicados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE AND u.funcao::text='aluno') THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 RETURN jsonb_build_object('itens',COALESCE((
  SELECT jsonb_agg(jsonb_build_object('id_item',i.id,'titulo',i.titulo,'ano',i.ano,'estado',CASE WHEN i.estado='publicado' THEN 'publicado' ELSE 'retirado' END,
    'publicado_em',i.publicado_em,'retirado_em',i.retirado_em,
    'pedido',(SELECT sgtca._pedido_retirada_dto_063(r) FROM sgtca.pedidos_retirada_acervo r WHERE r.id_projeto=i.id_projeto
     ORDER BY CASE r.estado WHEN 'pendente' THEN 0 WHEN 'aplicado' THEN 1 ELSE 2 END,r.solicitado_em DESC LIMIT 1))
   ORDER BY i.publicado_em DESC,i.id)
  FROM sgtca.itens_acervo i JOIN public.projetos_tca p ON p.id=i.id_projeto
  WHERE p.id_aluno=v_ator AND (i.estado='publicado'
   OR i.estado='retirado' AND EXISTS(SELECT 1 FROM sgtca.pedidos_retirada_acervo r WHERE r.id_projeto=i.id_projeto AND r.estado='aplicado')
    AND NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo o WHERE o.id_projeto=i.id_projeto AND o.estado='publicado'))),'[]'::jsonb),
  'agora',clock_timestamp());
END $$;

CREATE FUNCTION sgtca._exigir_aluno_item_063(p_id_item uuid) RETURNS sgtca.itens_acervo
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_item sgtca.itens_acervo;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_item IS NULL THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 SELECT i.id_projeto INTO v_projeto FROM sgtca.itens_acervo i JOIN public.projetos_tca p ON p.id=i.id_projeto
  WHERE i.id=p_id_item AND i.origem='sgtca' AND p.id_aluno=v_ator;
 IF v_projeto IS NULL THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 -- Pela titularidade (conta ativa e dono do projeto), não pelo acesso contextual do ciclo: quem já se formou continua
 -- podendo retirar o trabalho (termo: "posso revogar a qualquer momento"). Ordem: advisory do projeto, depois o item.
 IF NOT EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE) THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca p WHERE p.id=v_projeto AND p.id_aluno=v_ator FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 RETURN sgtca._travar_item_acervo_054(p_id_item,false);
END $$;

-- Pedido de retirada: vale às 00:00 do dia seguinte (São Paulo). Exige a confirmação RETIRAR (a tela pede a leitura do aviso).
CREATE FUNCTION sgtca.solicitar_retirada_acervo(p_id_item uuid,p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item sgtca.itens_acervo; v_ator uuid; v_r sgtca.pedidos_retirada_acervo; v_agora timestamptz:=clock_timestamp();
BEGIN
 IF p_confirmacao IS DISTINCT FROM 'RETIRAR' THEN RAISE EXCEPTION 'ACERVO_RETIRADA_CONFIRMACAO'; END IF;
 v_item:=sgtca._exigir_aluno_item_063(p_id_item);
 v_ator:=sgtca.exigir_ator();
 IF v_item.estado<>'publicado' THEN RAISE EXCEPTION 'ACERVO_RETIRADA_ESTADO_INVALIDO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.pedidos_retirada_acervo r WHERE r.id_projeto=v_item.id_projeto AND r.estado='pendente') THEN RAISE EXCEPTION 'ACERVO_RETIRADA_JA_SOLICITADA'; END IF;
 INSERT INTO sgtca.pedidos_retirada_acervo(id_item,id_projeto,id_aluno,solicitado_em,efetivo_em)
  VALUES(v_item.id,v_item.id_projeto,v_ator,v_agora,
   (date_trunc('day',v_agora AT TIME ZONE 'America/Sao_Paulo')+interval '1 day') AT TIME ZONE 'America/Sao_Paulo')
  RETURNING * INTO v_r;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.retirada_solicitada','item_acervo',v_item.id,jsonb_build_object('id_pedido',v_r.id,'efetivo_em',v_r.efetivo_em));
 PERFORM sgtca._avisar_coordenacao_retirada_063(v_r.id,'pedido','Pedido de retirada do acervo',
  left('O autor pediu a retirada do TCA "'||v_item.titulo||'" do acervo. A retirada vale a partir de '
   ||to_char(v_r.efetivo_em AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY "às" HH24:MI')||', se o autor não cancelar.',500));
 RETURN sgtca._pedido_retirada_dto_063(v_r);
END $$;

CREATE FUNCTION sgtca.cancelar_retirada_acervo(p_id_pedido uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item sgtca.itens_acervo; v_ator uuid; v_r sgtca.pedidos_retirada_acervo;
BEGIN
 IF p_id_pedido IS NULL THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 SELECT * INTO v_r FROM sgtca.pedidos_retirada_acervo WHERE id=p_id_pedido;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 v_item:=sgtca._exigir_aluno_item_063(v_r.id_item);
 v_ator:=sgtca.exigir_ator();
 SELECT * INTO v_r FROM sgtca.pedidos_retirada_acervo WHERE id=p_id_pedido FOR UPDATE;
 IF v_r.id_aluno<>v_ator THEN RAISE EXCEPTION 'ACERVO_RETIRADA_NAO_AUTORIZADA'; END IF;
 IF v_r.estado<>'pendente' THEN RAISE EXCEPTION 'ACERVO_RETIRADA_ESTADO_INVALIDO'; END IF;
 IF clock_timestamp()>=v_r.efetivo_em THEN RAISE EXCEPTION 'ACERVO_RETIRADA_JA_EFETIVA'; END IF;
 UPDATE sgtca.pedidos_retirada_acervo SET estado='cancelado',cancelado_em=clock_timestamp() WHERE id=v_r.id RETURNING * INTO v_r;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.retirada_cancelada','item_acervo',v_item.id,jsonb_build_object('id_pedido',v_r.id));
 PERFORM sgtca._avisar_coordenacao_retirada_063(v_r.id,'cancelado','Pedido de retirada cancelado',
  left('O autor cancelou o pedido de retirada do TCA "'||v_item.titulo||'". O trabalho continua no acervo.',500));
 RETURN sgtca._pedido_retirada_dto_063(v_r);
END $$;

-- Manutenção (sgtca_upload_maintenance): aplica os pedidos vencidos. Retira o item (se ainda publicado), registra a
-- revogação da autorização (se ainda vigente), avisa coordenação e aluno. O evento é registrado em nome do aluno.
CREATE FUNCTION sgtca.aplicar_retiradas_acervo_vencidas() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_id uuid; v_r sgtca.pedidos_retirada_acervo; v_item sgtca.itens_acervo; v_alvo uuid; v_a sgtca.autorizacoes_acervo_aluno;
 v_n integer:=0; v_agora timestamptz; v_retirados integer;
BEGIN
 FOR v_id IN SELECT id FROM sgtca.pedidos_retirada_acervo WHERE estado='pendente' AND efetivo_em<=clock_timestamp()
   ORDER BY efetivo_em,id LIMIT 100 LOOP
  -- Cada pedido em sua subtransação: um item travado não derruba os demais (fica para a próxima execução).
  BEGIN
   SELECT * INTO v_r FROM sgtca.pedidos_retirada_acervo WHERE id=v_id;
   PERFORM pg_advisory_xact_lock(hashtextextended(v_r.id_projeto::text,0));
   v_item:=sgtca._travar_item_acervo_054(v_r.id_item,false);
   SELECT * INTO v_r FROM sgtca.pedidos_retirada_acervo WHERE id=v_id FOR UPDATE;
   CONTINUE WHEN v_r.estado<>'pendente';
   v_agora:=clock_timestamp(); v_retirados:=0;
   -- Retira todo item publicado do projeto (não só o registro em que o pedido foi feito).
   FOR v_alvo IN SELECT i.id FROM sgtca.itens_acervo i WHERE i.id_projeto=v_r.id_projeto AND i.estado='publicado' ORDER BY i.id LOOP
    PERFORM sgtca._travar_item_acervo_054(v_alvo,false);
    UPDATE sgtca.itens_acervo SET estado='retirado',retirado_em=v_agora,retirado_por=NULL,
     motivo_retirada='Retirado a pedido do autor (revogação da autorização de publicação).',atualizado_em=v_agora
     WHERE id=v_alvo AND estado='publicado';
    v_retirados:=v_retirados+1;
   END LOOP;
   v_a:=sgtca._decisao_vigente_acervo(v_r.id_projeto,v_r.id_aluno);
   IF v_a.id IS NOT NULL AND v_a.decisao='autoriza' THEN
    INSERT INTO sgtca.autorizacoes_acervo_aluno(id_projeto,id_aluno,decisao,versao_termo,sha256_termo,origem)
     VALUES(v_r.id_projeto,v_r.id_aluno,'revoga',v_a.versao_termo,v_a.sha256_termo,'meu_tca');
   END IF;
   UPDATE sgtca.pedidos_retirada_acervo SET estado='aplicado',aplicado_em=v_agora WHERE id=v_r.id;
   PERFORM sgtca._registrar_evento(v_r.id_aluno,'acervo.retirada_aplicada','item_acervo',v_item.id,
    jsonb_build_object('id_pedido',v_r.id,'aplicado_por','manutencao','itens_retirados',v_retirados));
   PERFORM sgtca._avisar_coordenacao_retirada_063(v_r.id,'aplicada','TCA retirado do acervo',
    left('O TCA "'||v_item.titulo||'" foi retirado do acervo a pedido do autor.',500));
   INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup)
   SELECT u.id,'sistema','TCA retirado do acervo',left('Seu TCA "'||v_item.titulo||'" foi retirado do acervo, como você pediu.',500),'/my-published',
    'retirada:'||v_r.id::text||':aplicada' FROM public.usuarios u WHERE u.id=v_r.id_aluno AND u.ativo IS TRUE ON CONFLICT DO NOTHING;
   v_n:=v_n+1;
  EXCEPTION WHEN lock_not_available OR deadlock_detected OR serialization_failure THEN
   NULL;
  END;
 END LOOP;
 RETURN v_n;
END $$;

-- Resumo da coordenação: pedido de retirada pendente (data em que vale).
CREATE OR REPLACE FUNCTION sgtca._resumo_rascunho_acervo(p_item sgtca.itens_acervo)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT jsonb_build_object(
        'id', p_item.id, 'origin', p_item.origem, 'originRef', p_item.referencia_origem,
        'title', p_item.titulo, 'theme', p_item.tema, 'abstract', p_item.resumo,
        'keywords', p_item.palavras_chave, 'year', p_item.ano, 'area', p_item.area,
        'authors', p_item.autores_registro, 'advisor', p_item.orientador_registro,
        'state', p_item.estado, 'createdAt', p_item.criado_em, 'updatedAt', p_item.atualizado_em,
        'publishedAt', p_item.publicado_em, 'withdrawnAt', p_item.retirado_em, 'withdrawReason', p_item.motivo_retirada,
        'deletedAt', p_item.excluido_em, 'hasFile', p_item.arquivo_inspecionado_em IS NOT NULL,
        'showAuthors', cardinality(p_item.autores_publicos) > 0, 'showAdvisor', p_item.orientador_publico IS NOT NULL,
        'projectId', p_item.id_projeto,
        'consent', CASE WHEN p_item.id_projeto IS NULL THEN NULL
          ELSE COALESCE((SELECT (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao FROM public.projetos_tca p WHERE p.id=p_item.id_projeto),'pendente') END,
        'withdrawalRequestedFor', (SELECT r.efetivo_em FROM sgtca.pedidos_retirada_acervo r WHERE (r.id_item=p_item.id OR r.id_projeto=p_item.id_projeto) AND r.estado='pendente' LIMIT 1)
    );
$$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._pedido_retirada_guarda_063()','sgtca._pedido_retirada_sem_truncate_063()','sgtca._item_acervo_pedido_pendente_063()','sgtca._avisar_coordenacao_retirada_063(uuid,text,text,text)',
  'sgtca._item_acervo_visivel_063(sgtca.itens_acervo)','sgtca.pesquisar_acervo(text,integer,text,integer)','sgtca.consultar_item_acervo(uuid)',
  'sgtca._arquivo_publicado_acervo_055(uuid)','sgtca.consultar_acesso_arquivo_acervo(uuid)','sgtca._projeto_publicado_acervo_063(uuid)',
  'sgtca.consultar_autorizacao_acervo(uuid)','sgtca.revogar_autorizacao_acervo(uuid)','sgtca._pedido_retirada_dto_063(sgtca.pedidos_retirada_acervo)',
  'sgtca.listar_meus_tcas_publicados()','sgtca._exigir_aluno_item_063(uuid)','sgtca.solicitar_retirada_acervo(uuid,text)',
  'sgtca.cancelar_retirada_acervo(uuid)','sgtca.aplicar_retiradas_acervo_vencidas()','sgtca._resumo_rascunho_acervo(sgtca.itens_acervo)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.pesquisar_acervo(text,integer,text,integer),sgtca.consultar_item_acervo(uuid),sgtca.consultar_acesso_arquivo_acervo(uuid),
 sgtca.consultar_autorizacao_acervo(uuid),sgtca.revogar_autorizacao_acervo(uuid),sgtca.listar_meus_tcas_publicados(),
 sgtca.solicitar_retirada_acervo(uuid,text),sgtca.cancelar_retirada_acervo(uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.aplicar_retiradas_acervo_vencidas() TO sgtca_upload_maintenance;
COMMIT;
