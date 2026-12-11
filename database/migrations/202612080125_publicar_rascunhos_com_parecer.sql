-- 125: "Publicar junto". Ao publicar o parecer (primeira publicação ou correção de parecer publicado), os comentários
-- de orientação que o PRÓPRIO orientador deixou em rascunho NAQUELA versão são publicados na mesma transação.
--
-- Por quê: o botão "Comentar" salva o comentário como rascunho privado (publicado_em IS NULL) e o aluno só o vê depois
-- de "Publicar rascunho". Um orientador publicou o parecer e deixou três rascunhos; o aluno não viu nenhum.
--
-- Como: salvar_parecer_orientador_contextual (vigente = envoltória da 090) vira _..._antes_125 e é envolvida.
-- A envoltória nova chama a anterior sem mudar nada do que ela faz (regras, histórico, idempotência, auditoria
-- parecer.publicado) e, só quando ela gravou um parecer CONCLUÍDO NOVO (não numa repetição idempotente), publica os
-- rascunhos do autor na versão com os MESMOS efeitos, por comentário, da ação 'publicar' de salvar_comentario_versao
-- (044): publicado_em = agora, versao_controle + 1, atualizado_em, evento 'publicacao' em sgtca.eventos_comentario
-- (estado anterior = estado novo, sem texto) e 'comentario.publicar' em sgtca.eventos_auditoria (mesmo recurso e os
-- mesmos metadados, mais id_revisao do parecer que os levou). Não há notificação na publicação de comentário (044),
-- então também não há aqui. Texto e âncora não mudam (já foram validados ao salvar o rascunho).
-- As regras da 044 valem: o contexto de comentário (_contexto_comentario) precisa permitir escrita (versão pronta,
-- aprovada, não congelada pela banca, projeto em fase de orientação, orientador vigente); se não permitir, tudo é
-- recusado com REVISAO_BLOQUEADA e nada é gravado. Qualquer falha (inclusive da auditoria) desfaz parecer e comentários.
-- Rascunhos de outro professor (orientador anterior) e de outras versões não são tocados.
-- O tipo de retorno continua public.revisoes_versao: a API e a tela não mudam de contrato. A tela conta os rascunhos
-- antes de confirmar e recarrega os comentários depois.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)') IS NULL
  OR to_regprocedure('sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)') IS NULL
  OR to_regprocedure('sgtca._salvar_parecer_orientador_contextual_antes_125(uuid,uuid,uuid,uuid,text,boolean,bigint,text)') IS NOT NULL
  OR to_regprocedure('sgtca._contexto_comentario(uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
  OR to_regclass('sgtca.comentarios_orientacao') IS NULL
  OR to_regclass('sgtca.eventos_comentario') IS NULL
  OR to_regclass('public.revisoes_versao') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

ALTER FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 RENAME TO _salvar_parecer_orientador_contextual_antes_125;
REVOKE ALL ON FUNCTION sgtca._salvar_parecer_orientador_contextual_antes_125(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

-- Publica, na transação corrente, os rascunhos do ator na versão. Devolve quantos publicou. Só a envoltória chama.
CREATE FUNCTION sgtca._publicar_rascunhos_com_parecer_125(p_projeto uuid,p_versao uuid,p_id_revisao uuid)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; a uuid; c sgtca.comentarios_orientacao; n integer := 0;
BEGIN
 -- Mesmo contexto da 044 (trava do projeto, reentrante; papel e permissão do ator; versão pronta e não congelada).
 ctx := sgtca._contexto_comentario(p_projeto,p_versao);
 a := (ctx#>>'{ator,id}')::uuid;
 IF a IS DISTINCT FROM sgtca.exigir_ator() OR ctx#>>'{ator,papel}' IS DISTINCT FROM 'orientador' THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA'; END IF;
 IF ctx->>'motivo_indisponibilidade' IS NOT NULL THEN RAISE EXCEPTION 'REVISAO_BLOQUEADA'; END IF;
 -- Ordem estável (criação, id): a numeração das correções que o aluno vê segue a ordem de publicação.
 FOR c IN SELECT * FROM sgtca.comentarios_orientacao
   WHERE id_versao=p_versao AND id_autor=a AND publicado_em IS NULL
   ORDER BY criado_em, id FOR UPDATE LOOP
  c.versao_controle := c.versao_controle + 1;
  c.publicado_em := clock_timestamp();
  UPDATE sgtca.comentarios_orientacao SET publicado_em=c.publicado_em, versao_controle=c.versao_controle,
   atualizado_em=clock_timestamp() WHERE id=c.id AND publicado_em IS NULL;
  INSERT INTO sgtca.eventos_comentario(id_comentario,id_autor,tipo,texto,estado_anterior,estado_novo)
   VALUES(c.id,a,'publicacao',NULL,c.estado,c.estado);
  PERFORM sgtca._registrar_evento(a,'comentario.publicar','comentario_orientacao',c.id,
   jsonb_build_object('id_versao',p_versao,'versao_controle',c.versao_controle,'id_revisao',p_id_revisao));
  n := n + 1;
 END LOOP;
 RETURN n;
END $$;

CREATE FUNCTION sgtca.salvar_parecer_orientador_contextual(
 p_projeto uuid,p_versao uuid,p_id_revisao uuid,p_id_requisicao uuid,
 p_parecer text,p_concluida boolean,p_versao_esperada bigint,p_justificativa text
) RETURNS public.revisoes_versao LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_antes bigint; v_r public.revisoes_versao%ROWTYPE;
BEGIN
 PERFORM sgtca.exigir_ator();
 IF p_projeto IS NOT NULL AND p_versao IS NOT NULL THEN
  -- Mesma trava de projeto da 043/090 (reentrante): o máximo lido aqui é o que a função interna encontra.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
  SELECT max(r.versao_controle) INTO v_antes FROM public.revisoes_versao r WHERE r.id_versao=p_versao;
 END IF;
 SELECT * INTO v_r FROM sgtca._salvar_parecer_orientador_contextual_antes_125(p_projeto,p_versao,p_id_revisao,p_id_requisicao,
  p_parecer,p_concluida,p_versao_esperada,p_justificativa);
 -- Só numa publicação nova (inclui a correção de parecer publicado); repetição idempotente não publica nada.
 IF v_r.id IS NOT NULL AND v_r.concluida IS TRUE AND v_r.versao_controle > COALESCE(v_antes,0) THEN
  PERFORM sgtca._publicar_rascunhos_com_parecer_125(p_projeto,p_versao,v_r.id);
 END IF;
 RETURN v_r;
END $$;

ALTER FUNCTION sgtca._publicar_rascunhos_com_parecer_125(uuid,uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._publicar_rascunhos_com_parecer_125(uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
ALTER FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) TO sgtca_api;
COMMENT ON FUNCTION sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text) IS
 '125: envolve a 090 e, ao publicar (ou corrigir) o parecer, publica na mesma transação os comentários em rascunho do autor na versão.';
COMMENT ON FUNCTION sgtca._publicar_rascunhos_com_parecer_125(uuid,uuid,uuid) IS
 '125: publica os rascunhos do ator na versão com os mesmos efeitos da ação publicar da 044. Interna.';

-- ───────────── conferência ─────────────
DO $$ DECLARE f text; r text; v pg_proc%ROWTYPE; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.salvar_parecer_orientador_contextual(uuid,uuid,uuid,uuid,text,boolean,bigint,text)',
  'sgtca._salvar_parecer_orientador_contextual_antes_125(uuid,uuid,uuid,uuid,text,boolean,bigint,text)',
  'sgtca._salvar_parecer_orientador_contextual_antes_090(uuid,uuid,uuid,uuid,text,boolean,bigint,text)',
  'sgtca._publicar_rascunhos_com_parecer_125(uuid,uuid,uuid)'] LOOP
  SELECT * INTO v FROM pg_proc WHERE oid=f::regprocedure;
  IF pg_get_userbyid(v.proowner)<>'sgtca_owner' OR v.prosecdef IS NOT TRUE
   OR NOT (v.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) THEN RAISE EXCEPTION 'RASCUNHOS_125_DEFINICAO: %', f; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'RASCUNHOS_125_PRIVILEGIO_INDEVIDO: % %', r, f; END IF;
  END LOOP;
  IF has_function_privilege('sgtca_api',f,'EXECUTE') <> (f NOT LIKE 'sgtca.\_%') THEN
   RAISE EXCEPTION 'RASCUNHOS_125_PRIVILEGIO_API: %', f; END IF;
 END LOOP;
END $$;
COMMIT;
