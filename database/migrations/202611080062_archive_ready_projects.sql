-- J04: TCAs do sistema no acervo (decisões do usuário, 07–08/11/2026).
-- "Prontos para o acervo": projetos aprovados (versão final confirmada, 061), não arquivados, cujo aluno tem
-- autorização vigente ("Autorizo"). A coordenação prepara o item (rascunho com metadados preenchidos a partir do
-- projeto), a API copia a versão final para o bucket do acervo pelo fluxo normal de envio (reserva → objeto → inspeção)
-- e a coordenação publica manualmente. Publicar item do sistema exige a autorização vigente no momento da publicação.
BEGIN;

DO $$ BEGIN
 IF to_regclass('sgtca.conclusoes_projeto') IS NULL OR to_regprocedure('sgtca._dados_entrega_pdf_047(uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca._decisao_vigente_acervo(uuid,uuid)') IS NULL OR to_regprocedure('sgtca.publicar_item_acervo(uuid,boolean,boolean,text)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE origem='sgtca') THEN RAISE EXCEPTION 'ACERVO_ORIGEM_SGTCA_LEGADA'; END IF;
END $$;

ALTER TABLE sgtca.itens_acervo ADD COLUMN id_projeto uuid REFERENCES public.projetos_tca(id) ON DELETE RESTRICT;
ALTER TABLE sgtca.itens_acervo ADD CONSTRAINT chk_acervo_projeto_062 CHECK ((origem='sgtca')=(id_projeto IS NOT NULL));
-- Um item vivo por projeto; excluído de vez libera nova preparação.
CREATE UNIQUE INDEX uq_acervo_projeto_vivo_062 ON sgtca.itens_acervo(id_projeto) WHERE id_projeto IS NOT NULL AND estado<>'excluido';
-- O projeto de origem nunca muda.
CREATE FUNCTION sgtca._item_acervo_projeto_062() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.id_projeto IS DISTINCT FROM OLD.id_projeto OR NEW.origem IS DISTINCT FROM OLD.origem THEN RAISE EXCEPTION 'SGTCA_ACERVO_REFERENCIA_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER item_acervo_projeto_062 BEFORE UPDATE ON sgtca.itens_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._item_acervo_projeto_062();

-- O arquivo de um item do sistema é sempre a versão final confirmada do projeto: qualquer envio (manual ou cópia) com
-- outro conteúdo é recusado já na reserva. O hash vem da versão final, nunca do cliente.
CREATE FUNCTION sgtca._sha_versao_final_projeto(p_id_projeto uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.sha256_original FROM sgtca.conclusoes_projeto c JOIN public.versoes_projeto v ON v.id=c.id_versao_final WHERE c.id_projeto=p_id_projeto $$;
CREATE FUNCTION sgtca._arquivo_item_sistema_062() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_projeto uuid;
BEGIN
 SELECT i.id_projeto INTO v_projeto FROM sgtca.itens_acervo i WHERE i.id=NEW.id_item;
 IF v_projeto IS NOT NULL AND NEW.sha256 IS DISTINCT FROM sgtca._sha_versao_final_projeto(v_projeto) THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_ARQUIVO_DIVERGENTE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER arquivo_item_sistema_062 BEFORE INSERT ON sgtca.arquivos_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._arquivo_item_sistema_062();

-- Pronto = aprovado, não arquivado, versão final confirmada e decisão vigente do aluno "autoriza".
CREATE FUNCTION sgtca._projeto_pronto_acervo(p_id_projeto uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.projetos_tca p JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
  WHERE p.id=p_id_projeto AND p.status::text='aprovado' AND p.arquivado_em IS NULL AND c.id_versao_final IS NOT NULL
   AND (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao='autoriza') $$;

CREATE FUNCTION sgtca.listar_prontos_acervo(p_pagina integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_total bigint; v_itens jsonb;
BEGIN
 PERFORM sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO'; END IF;
 WITH prontos AS (
  SELECT p.id AS id_projeto,c.versao_final_confirmada_em AS ordem FROM public.projetos_tca p JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
  WHERE p.status::text='aprovado' AND p.arquivado_em IS NULL AND c.id_versao_final IS NOT NULL
   AND (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao='autoriza'
   AND NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id_projeto=p.id AND i.estado<>'excluido')),
 pagina AS (SELECT * FROM prontos ORDER BY ordem DESC,id_projeto LIMIT 20 OFFSET (p_pagina-1)*20)
 SELECT (SELECT count(*) FROM prontos),
  COALESCE(jsonb_agg(jsonb_build_object('projectId',p.id,'title',p.tema_proposto,'student',a.nome,'advisor',o.nome,
   'year',extract(year FROM c.versao_final_confirmada_em AT TIME ZONE 'America/Sao_Paulo')::integer,
   'finalVersion',(SELECT v.numero_versao FROM public.versoes_projeto v WHERE v.id=c.id_versao_final),
   'approvedAt',c.aprovacao_registrada_em,'finalConfirmedAt',c.versao_final_confirmada_em) ORDER BY r.ordem DESC,p.id),'[]'::jsonb)
 INTO v_total,v_itens
 FROM pagina r JOIN public.projetos_tca p ON p.id=r.id_projeto JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
 JOIN public.usuarios a ON a.id=p.id_aluno LEFT JOIN public.usuarios o ON o.id=p.id_professor;
 RETURN jsonb_build_object('items',v_itens,'page',p_pagina,'totalPages',ceil(v_total::numeric/20)::integer,'total',v_total);
END $$;

-- Preparar: cria o rascunho do item com metadados do projeto (título, ano, autor e orientador para registro;
-- a exibição pública continua decidida na publicação). Resumo, palavras-chave e área a coordenação completa.
CREATE FUNCTION sgtca.preparar_item_acervo_projeto(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_p record; v_item sgtca.itens_acervo; v_id uuid:=pg_catalog.gen_random_uuid(); v_titulo text;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_id_projeto IS NULL THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id_projeto::text,0));
 SELECT p.id,p.tema_proposto,a.nome AS aluno,o.nome AS orientador,c.aprovacao_registrada_em,c.versao_final_confirmada_em INTO v_p
  FROM public.projetos_tca p JOIN sgtca.conclusoes_projeto c ON c.id_projeto=p.id
  JOIN public.usuarios a ON a.id=p.id_aluno LEFT JOIN public.usuarios o ON o.id=p.id_professor
  WHERE p.id=p_id_projeto FOR SHARE OF p;
 IF NOT FOUND OR sgtca._projeto_pronto_acervo(p_id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACERVO_PROJETO_NAO_PRONTO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id_projeto=p_id_projeto AND i.estado<>'excluido') THEN RAISE EXCEPTION 'SGTCA_ACERVO_PROJETO_JA_PREPARADO'; END IF;
 v_titulo:=left(btrim(COALESCE(v_p.tema_proposto,'')),300);
 IF char_length(v_titulo)<3 THEN v_titulo:='Trabalho de conclusão (título a definir)'; END IF;
 INSERT INTO sgtca.itens_acervo(id,origem,referencia_origem,titulo,tema,ano,autores_registro,orientador_registro,aprovado_em,concluido_em,id_projeto)
 VALUES(v_id,'sgtca','SGTCA-'||v_id::text,v_titulo,v_titulo,
  extract(year FROM v_p.versao_final_confirmada_em AT TIME ZONE 'America/Sao_Paulo')::integer,
  CASE WHEN char_length(btrim(COALESCE(v_p.aluno,''))) BETWEEN 2 AND 180 THEN ARRAY[btrim(v_p.aluno)] ELSE ARRAY[]::text[] END,
  CASE WHEN char_length(btrim(COALESCE(v_p.orientador,''))) BETWEEN 2 AND 180 THEN btrim(v_p.orientador) END,
  v_p.aprovacao_registrada_em,v_p.versao_final_confirmada_em,p_id_projeto)
 RETURNING * INTO v_item;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.item_preparado_projeto','item_acervo',v_item.id,jsonb_build_object('id_projeto',p_id_projeto));
 RETURN sgtca._resumo_rascunho_acervo(v_item);
END $$;

-- Cópia da versão final para o acervo: devolve à API a chave/hash/tamanho/nome do PDF oficial (validado pela 047) para
-- o fluxo normal de envio do acervo. Só com o projeto ainda pronto (autorização vigente). Auditado, sem a chave.
CREATE FUNCTION sgtca.autorizar_copia_versao_final_acervo(p_id_item uuid)
RETURNS TABLE(chave text,sha256 text,tamanho bigint,nome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_item sgtca.itens_acervo; v_versao uuid; d record;
BEGIN
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_id_item IS NULL OR NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id=p_id_item) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 v_item:=sgtca._travar_item_acervo_054(p_id_item,false);
 IF v_item.origem<>'sgtca' OR v_item.estado='excluido' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 IF sgtca._projeto_pronto_acervo(v_item.id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACERVO_PROJETO_NAO_PRONTO'; END IF;
 SELECT c.id_versao_final INTO v_versao FROM sgtca.conclusoes_projeto c WHERE c.id_projeto=v_item.id_projeto;
 SELECT * INTO d FROM sgtca._dados_entrega_pdf_047(v_item.id_projeto,v_versao);
 PERFORM sgtca._registrar_evento(v_ator,'acervo.copia_versao_final_autorizada','item_acervo',v_item.id,
  jsonb_build_object('id_projeto',v_item.id_projeto,'id_versao',v_versao));
 RETURN QUERY SELECT d.chave_entrega,d.sha256_entrega,d.tamanho_entrega,d.nome_entrega;
END $$;

-- Resumo da coordenação ganha o vínculo com o projeto (sem dados do aluno além dos já registrados no item).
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
          ELSE COALESCE((SELECT (sgtca._decisao_vigente_acervo(p.id,p.id_aluno)).decisao FROM public.projetos_tca p WHERE p.id=p_item.id_projeto),'pendente') END
    );
$$;

-- Edição: histórico e sistema (origem e referência imutáveis).
CREATE OR REPLACE FUNCTION sgtca.atualizar_rascunho_acervo(p_id UUID, p_dados JSONB)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator UUID; v_item sgtca.itens_acervo;
BEGIN
    v_ator := sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
    IF jsonb_typeof(p_dados) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
    PERFORM sgtca._validar_dados_rascunho_acervo(CASE WHEN p_dados->>'origin'='sgtca' THEN jsonb_set(p_dados,'{origin}','"historico"'::jsonb) ELSE p_dados END);
    IF NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id = p_id) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
    v_item := sgtca._travar_item_acervo_054(p_id, false);
    IF v_item.estado NOT IN ('rascunho','retirado') THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
    IF v_item.origem IS DISTINCT FROM p_dados->>'origin' OR v_item.referencia_origem IS DISTINCT FROM btrim(p_dados->>'originRef') THEN
        RAISE EXCEPTION 'SGTCA_ACERVO_REFERENCIA_IMUTAVEL';
    END IF;
    UPDATE sgtca.itens_acervo SET
        titulo = btrim(p_dados->>'title'), tema = btrim(p_dados->>'theme'),
        resumo = nullif(btrim(p_dados->>'abstract'), ''),
        palavras_chave = ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'keywords','[]'::jsonb)) x),
        ano = (p_dados->>'year')::integer, area = nullif(btrim(p_dados->>'area'), ''),
        -- Item do sistema: autoria e orientação vêm do projeto e não são editáveis.
        autores_registro = CASE WHEN origem='sgtca' THEN autores_registro
          ELSE ARRAY(SELECT btrim(x #>> '{}') FROM jsonb_array_elements(COALESCE(p_dados->'authors','[]'::jsonb)) x) END,
        orientador_registro = CASE WHEN origem='sgtca' THEN orientador_registro ELSE nullif(btrim(p_dados->>'advisor'), '') END,
        atualizado_em = clock_timestamp()
    WHERE id = p_id RETURNING * INTO v_item;
    PERFORM sgtca._registrar_evento(v_ator, 'acervo.rascunho_editado', 'item_acervo', v_item.id,
        jsonb_build_object('origem', v_item.origem, 'referencia_registrada', TRUE));
    RETURN sgtca._resumo_rascunho_acervo(v_item);
END $$;

-- Pesquisa da coordenação: as duas origens (filtro opcional).
DROP FUNCTION sgtca.pesquisar_itens_gestao_acervo(text,integer,text,integer,text);
CREATE FUNCTION sgtca.pesquisar_itens_gestao_acervo(p_busca text,p_pagina integer,p_area text,p_ano integer,p_estado text,p_origem text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_busca text:=nullif(btrim(p_busca),''); v_area text:=nullif(btrim(p_area),''); v_estado text:=nullif(btrim(p_estado),'');
 v_origem text:=nullif(btrim(p_origem),''); v_total bigint; v_items jsonb;
BEGIN
 PERFORM sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF p_pagina IS NULL OR p_pagina NOT BETWEEN 1 AND 1000 OR (v_busca IS NOT NULL AND char_length(v_busca)>120)
  OR (v_area IS NOT NULL AND char_length(v_area)>120) OR (p_ano IS NOT NULL AND p_ano NOT BETWEEN 1900 AND 2100)
  OR (v_estado IS NOT NULL AND v_estado NOT IN ('rascunho','publicado','retirado','excluido'))
  OR (v_origem IS NOT NULL AND v_origem NOT IN ('historico','sgtca')) THEN RAISE EXCEPTION 'SGTCA_FILTRO_INVALIDO'; END IF;
 SELECT count(*) INTO v_total FROM sgtca.itens_acervo a
  WHERE (v_origem IS NULL OR a.origem=v_origem) AND (CASE WHEN v_estado IS NULL THEN a.estado<>'excluido' ELSE a.estado=v_estado END)
   AND (v_area IS NULL OR a.area=v_area) AND (p_ano IS NULL OR a.ano=p_ano)
   AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig,a.titulo||' '||a.tema||' '||coalesce(a.referencia_origem,''))
    @@ pg_catalog.plainto_tsquery('simple'::regconfig,v_busca));
 SELECT coalesce(jsonb_agg(sgtca._resumo_rascunho_acervo(x) ORDER BY x.criado_em DESC,x.id DESC),'[]'::jsonb) INTO v_items FROM (
  SELECT * FROM sgtca.itens_acervo a
  WHERE (v_origem IS NULL OR a.origem=v_origem) AND (CASE WHEN v_estado IS NULL THEN a.estado<>'excluido' ELSE a.estado=v_estado END)
   AND (v_area IS NULL OR a.area=v_area) AND (p_ano IS NULL OR a.ano=p_ano)
   AND (v_busca IS NULL OR pg_catalog.to_tsvector('simple'::regconfig,a.titulo||' '||a.tema||' '||coalesce(a.referencia_origem,''))
    @@ pg_catalog.plainto_tsquery('simple'::regconfig,v_busca))
  ORDER BY a.criado_em DESC,a.id DESC LIMIT 20 OFFSET (p_pagina-1)*20) x;
 RETURN jsonb_build_object('items',v_items,'page',p_pagina,'totalPages',ceil(v_total::numeric/20)::integer,'total',v_total);
END $$;

-- Publicar: itens do sistema exigem autorização vigente do aluno no momento da publicação.
CREATE OR REPLACE FUNCTION sgtca.publicar_item_acervo(p_id uuid,p_exibir_autores boolean,p_exibir_orientador boolean,p_fundamento text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.itens_acervo; v_agora timestamptz:=clock_timestamp(); v_republicacao boolean; v_projeto uuid;
BEGIN
 IF p_id IS NULL OR p_exibir_autores IS NULL OR p_exibir_orientador IS NULL OR p_fundamento IS NULL
  OR char_length(btrim(p_fundamento)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 SELECT i.id_projeto INTO v_projeto FROM sgtca.itens_acervo i WHERE i.id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 -- Ordem de travas: advisory do projeto (como as RPCs do aluno e a manutenção) antes do item.
 IF v_projeto IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0)); END IF;
 v:=sgtca._travar_item_acervo_054(p_id,false);
 IF v.estado NOT IN ('rascunho','retirado') THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 IF v.origem='sgtca' AND sgtca._projeto_pronto_acervo(v.id_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_AUTORIZACAO'; END IF;
 IF v.origem='sgtca' AND v.sha256_arquivo IS DISTINCT FROM sgtca._sha_versao_final_projeto(v.id_projeto) THEN RAISE EXCEPTION 'SGTCA_ACERVO_ARQUIVO_DIVERGENTE'; END IF;
 IF v.arquivo_inspecionado_em IS NULL OR NOT EXISTS(SELECT 1 FROM sgtca.arquivos_acervo a WHERE a.id_item=v.id AND a.estado='aprovado'
   AND a.chave=v.chave_arquivo_privado AND a.sha256=v.sha256_arquivo) THEN RAISE EXCEPTION 'SGTCA_ACERVO_SEM_ARQUIVO'; END IF;
 IF p_exibir_autores AND cardinality(v.autores_registro)=0 OR p_exibir_orientador AND v.orientador_registro IS NULL THEN
  RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 v_republicacao:=v.estado='retirado';
 UPDATE sgtca.itens_acervo SET estado='publicado',publicado_em=v_agora,publicado_por=v_ator,retirado_em=NULL,retirado_por=NULL,motivo_retirada=NULL,
  aprovado_em=COALESCE(aprovado_em,v_agora),concluido_em=COALESCE(concluido_em,v_agora),publicavel_decisao_em=v_agora,decisao_fundamento=btrim(p_fundamento),
  autoria_liberada=(p_exibir_autores OR p_exibir_orientador),
  autores_publicos=CASE WHEN p_exibir_autores THEN autores_registro ELSE ARRAY[]::text[] END,
  orientador_publico=CASE WHEN p_exibir_orientador THEN orientador_registro END,atualizado_em=v_agora
  WHERE id=v.id RETURNING * INTO v;
 PERFORM sgtca._registrar_evento(v_ator,CASE WHEN v_republicacao THEN 'acervo.item_republicado' ELSE 'acervo.item_publicado' END,'item_acervo',v.id,
  jsonb_build_object('exibe_autores',p_exibir_autores,'exibe_orientador',p_exibir_orientador,'fundamento',btrim(p_fundamento),'origem',v.origem));
 RETURN sgtca._resumo_rascunho_acervo(v);
END $$;

-- Excluir de vez: também para itens do sistema (corpo da 060 sem a restrição de origem).
CREATE OR REPLACE FUNCTION sgtca.excluir_item_acervo(p_id uuid,p_motivo text,p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v sgtca.itens_acervo; v_agora timestamptz:=clock_timestamp(); v_pendentes integer;
BEGIN
 IF p_id IS NULL OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'SGTCA_ACERVO_DADOS_INVALIDOS'; END IF;
 IF p_confirmacao IS DISTINCT FROM 'EXCLUIR' THEN RAISE EXCEPTION 'SGTCA_ACERVO_CONFIRMACAO_EXCLUSAO'; END IF;
 v_ator:=sgtca.exigir_permissao('repositorio.catalogo.gerenciar');
 IF NOT EXISTS(SELECT 1 FROM sgtca.itens_acervo WHERE id=p_id) THEN RAISE EXCEPTION 'SGTCA_ACERVO_NAO_ENCONTRADO'; END IF;
 v:=sgtca._travar_item_acervo_054(p_id,false);
 IF v.estado='excluido' THEN RAISE EXCEPTION 'SGTCA_ACERVO_ESTADO_INVALIDO'; END IF;
 UPDATE sgtca.tarefas_inspecao_acervo t SET estado='cancelada',atualizada_em=v_agora
  FROM sgtca.arquivos_acervo a WHERE a.id=t.id_arquivo AND a.id_item=v.id AND t.estado='pendente';
 UPDATE sgtca.arquivos_acervo SET estado='descartado',motivo='item_excluido',atualizado_em=v_agora
  WHERE id_item=v.id AND estado IN ('recebendo') OR id_item=v.id AND estado='quarentena'
   AND NOT EXISTS(SELECT 1 FROM sgtca.tarefas_inspecao_acervo t WHERE t.id_arquivo=arquivos_acervo.id AND t.estado='em_execucao');
 GET DIAGNOSTICS v_pendentes=ROW_COUNT;
 UPDATE sgtca.itens_acervo SET estado='excluido',excluido_em=v_agora,excluido_por=v_ator,motivo_exclusao=btrim(p_motivo),atualizado_em=v_agora
  WHERE id=v.id RETURNING * INTO v;
 PERFORM sgtca._registrar_evento(v_ator,'acervo.item_excluido','item_acervo',v.id,
  jsonb_build_object('motivo',btrim(p_motivo),'envios_descartados',v_pendentes,'origem',v.origem,
   'estado_anterior',CASE WHEN v.publicado_em IS NULL THEN 'rascunho' ELSE 'publicado_ou_retirado' END));
 RETURN sgtca._resumo_rascunho_acervo(v);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._item_acervo_projeto_062()','sgtca._sha_versao_final_projeto(uuid)','sgtca._arquivo_item_sistema_062()','sgtca._projeto_pronto_acervo(uuid)','sgtca.listar_prontos_acervo(integer)',
  'sgtca.preparar_item_acervo_projeto(uuid)','sgtca.autorizar_copia_versao_final_acervo(uuid)','sgtca._resumo_rascunho_acervo(sgtca.itens_acervo)',
  'sgtca.atualizar_rascunho_acervo(uuid,jsonb)','sgtca.pesquisar_itens_gestao_acervo(text,integer,text,integer,text,text)',
  'sgtca.publicar_item_acervo(uuid,boolean,boolean,text)','sgtca.excluir_item_acervo(uuid,text,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_prontos_acervo(integer),sgtca.preparar_item_acervo_projeto(uuid),sgtca.autorizar_copia_versao_final_acervo(uuid),
 sgtca.atualizar_rascunho_acervo(uuid,jsonb),sgtca.pesquisar_itens_gestao_acervo(text,integer,text,integer,text,text),
 sgtca.publicar_item_acervo(uuid,boolean,boolean,text),sgtca.excluir_item_acervo(uuid,text,text) TO sgtca_api;
COMMIT;
