-- 052: visões de versões oficiais com PDF derivado de DOCX. Somente leitura/DTO; sem tabela, coluna, política ou privilégio novo.
-- Cada versão passa a informar `previa_pdf`: NULL (sem entrega/prévia coerente) ou {"paginas": N|null}. A decisão espelha
-- sgtca._dados_entrega_051 (a que autoriza a entrega v2), sem lock, auditoria nem Storage; a entrega continua sendo
-- reautorizada pela RPC v2 a cada abertura. Chave, hash e id de execução nunca saem daqui.
BEGIN;

CREATE FUNCTION sgtca._previa_pdf_052(p_projeto uuid,p_versao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v record; t sgtca.tentativas_documento%ROWTYPE; e sgtca.execucoes_conversao_documento%ROWTYPE; r sgtca.resultados_conversao_documento%ROWTYPE; ext text;
BEGIN
 IF p_projeto IS NULL OR p_versao IS NULL THEN RETURN NULL; END IF;
 SELECT x.id,x.id_projeto,x.nome_original,x.tipo_original,x.tamanho_original,x.chave_original,x.sha256_original,
 x.id_tentativa_origem,x.estado,x.inspecao_estado,x.chave_pdf,x.sha256_pdf,x.tamanho_pdf,x.paginas_pdf,x.id_conversao_aprovada
 INTO v FROM public.versoes_projeto x WHERE x.id=p_versao AND x.id_projeto=p_projeto;
 IF NOT FOUND THEN RETURN NULL; END IF;
 ext:=CASE v.tipo_original WHEN 'application/pdf' THEN 'pdf'
   WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN 'docx' END;
 IF v.estado IS DISTINCT FROM 'pronto' OR v.inspecao_estado IS DISTINCT FROM 'aprovado' OR ext IS NULL
 OR v.sha256_original IS NULL OR v.sha256_original !~ '^[0-9a-f]{64}$' OR v.tamanho_original IS NULL
 OR v.tamanho_original NOT BETWEEN 1 AND 15728640 OR v.nome_original IS NULL
 OR char_length(v.nome_original) NOT BETWEEN 1 AND 180
 OR v.nome_original ~ '[[:cntrl:]/\\]'
 OR v.chave_original IS DISTINCT FROM p_projeto::text||'/'||p_versao::text||'/original.'||ext
 THEN RETURN NULL; END IF;
 IF ext='pdf' THEN
  IF num_nonnulls(v.chave_pdf,v.sha256_pdf,v.tamanho_pdf,v.paginas_pdf,v.id_conversao_aprovada)<>0 THEN RETURN NULL; END IF;
 ELSE
  IF v.id_tentativa_origem IS NULL OR num_nonnulls(v.chave_pdf,v.sha256_pdf,v.tamanho_pdf,v.paginas_pdf,v.id_conversao_aprovada)<>5
  THEN RETURN NULL; END IF;
 END IF;
 IF v.id_tentativa_origem IS NOT NULL THEN
  SELECT * INTO t FROM sgtca.tentativas_documento WHERE id=v.id_tentativa_origem;
  IF NOT FOUND OR t.estado IS DISTINCT FROM 'confirmada' OR t.id_versao_confirmada IS DISTINCT FROM v.id
  OR (t.id,t.id_projeto,t.nome_original,t.tipo_original,t.tamanho_original,t.chave_original,t.sha256_original)
    IS DISTINCT FROM (v.id,v.id_projeto,v.nome_original,v.tipo_original,v.tamanho_original,v.chave_original,v.sha256_original)
  OR t.id_conversao_aprovada IS DISTINCT FROM v.id_conversao_aprovada
  OR sgtca._evidencia_tentativa_045(t) IS NOT TRUE THEN RETURN NULL; END IF;
  IF ext='docx' THEN
   SELECT * INTO e FROM sgtca.execucoes_conversao_documento x WHERE x.id=v.id_conversao_aprovada;
   SELECT * INTO r FROM sgtca.resultados_conversao_documento x WHERE x.id_execucao=v.id_conversao_aprovada;
   IF e.id IS NULL OR r.id IS NULL OR e.estado IS DISTINCT FROM 'aprovada' OR e.id_tentativa IS DISTINCT FROM t.id
   OR e.chave_pdf IS DISTINCT FROM v.chave_pdf OR r.sha256_pdf IS DISTINCT FROM v.sha256_pdf
   OR r.tamanho_pdf IS DISTINCT FROM v.tamanho_pdf OR r.paginas_pdf IS DISTINCT FROM v.paginas_pdf
   OR r.sha256_original IS DISTINCT FROM v.sha256_original
   OR v.chave_pdf IS DISTINCT FROM p_projeto::text||'/'||p_versao::text||'/conversoes/'||e.id::text||'/documento.pdf'
   OR v.tamanho_pdf NOT BETWEEN 1 AND 15728640 OR v.paginas_pdf NOT BETWEEN 1 AND 300
   THEN RETURN NULL; END IF;
  END IF;
 END IF;
 RETURN jsonb_build_object('paginas',CASE WHEN ext='docx' THEN v.paginas_pdf END);
END $$;
ALTER FUNCTION sgtca._previa_pdf_052(uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._previa_pdf_052(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE OR REPLACE FUNCTION sgtca.listar_versoes_projeto_contextual(p_projeto uuid, p_versao uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_ator uuid; v_funcao text; v_p record; v_perm text; v_dono boolean; v_itens jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id = v_ator;
 IF v_funcao IS NULL OR v_funcao NOT IN ('aluno', 'professor') THEN RAISE EXCEPTION 'PERFIL_NAO_AUTORIZADO'; END IF;
 IF p_projeto IS NULL THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
 SELECT t.id, t.id_aluno, t.id_professor INTO v_p FROM public.projetos_tca t WHERE t.id = p_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO'; END IF;
 IF v_funcao = 'aluno' THEN v_perm := 'projeto.proprio.acessar'; v_dono := v_p.id_aluno IS NOT DISTINCT FROM v_ator;
 ELSE v_perm := 'projeto.orientado.acessar'; v_dono := v_p.id_professor IS NOT DISTINCT FROM v_ator; END IF;
 IF v_dono IS NOT TRUE OR sgtca._possui_permissao_projeto_contextual(v_ator, v_perm, p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'PROJETO_NAO_ENCONTRADO';
 END IF;
 IF p_versao IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.versoes_projeto v WHERE v.id = p_versao AND v.id_projeto = p_projeto) THEN
  RAISE EXCEPTION 'VERSAO_NAO_ENCONTRADA';
 END IF;
 SELECT COALESCE(jsonb_agg(q.dto ORDER BY q.numero_versao DESC), '[]'::jsonb) INTO v_itens FROM (
  SELECT v.numero_versao, jsonb_build_object(
    'id', v.id, 'id_projeto', v.id_projeto, 'numero_versao', v.numero_versao, 'nome_original', v.nome_original,
    'tipo_original', v.tipo_original, 'tamanho_original', v.tamanho_original, 'estado', v.estado,
    'inspecao_estado', v.inspecao_estado, 'congelada_banca', v.congelada_banca, 'criado_em', v.criado_em,
    'previa_pdf', sgtca._previa_pdf_052(v.id_projeto, v.id),
    'revisao', CASE WHEN jsonb_array_length(h.historico) > 0 THEN h.historico -> -1 ELSE NULL END,
    'revisoes', h.historico) AS dto
  FROM (SELECT x.* FROM public.versoes_projeto x
         WHERE x.id_projeto = p_projeto AND (p_versao IS NULL OR x.id = p_versao)
         ORDER BY x.numero_versao DESC LIMIT 200) v
  CROSS JOIN LATERAL (
   SELECT COALESCE(jsonb_agg(jsonb_build_object(
     'id', r.id, 'id_versao', r.id_versao, 'id_professor', r.id_professor, 'numero_revisao', r.numero_revisao,
     'parecer', r.parecer, 'concluida', r.concluida, 'publicada_em', r.publicada_em,
     'justificativa_correcao', r.justificativa_correcao, 'id_revisao_anterior', r.id_revisao_anterior,
     'versao_controle', r.versao_controle, 'criado_em', r.criado_em, 'atualizado_em', r.atualizado_em
    ) ORDER BY r.numero_revisao ASC), '[]'::jsonb) AS historico
   FROM public.revisoes_versao r
   WHERE r.id_versao = v.id AND (r.concluida IS TRUE OR (v_funcao = 'professor' AND r.id_professor = v_ator))
  ) h
 ) q;
 RETURN v_itens;
END $$;

CREATE OR REPLACE FUNCTION sgtca.modelo_revisao_orientador(p_projeto uuid,p_versao uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_p record;v_v record;v_r record;v_revisoes jsonb;v_atual jsonb:=NULL;
 v_disponivel boolean:=false;v_previa jsonb;v_editar boolean:=false;v_publicada boolean:=false;v_motivo text;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_projeto IS NULL OR p_versao IS NULL THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_projeto::text,0));
 SELECT p.id,p.id_professor,p.tema_proposto,p.status INTO v_p FROM public.projetos_tca p WHERE p.id=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 PERFORM sgtca._bloquear_contexto_projeto_040(p_projeto);
 v_ator:=sgtca.exigir_ator();
 IF v_p.id_professor IS DISTINCT FROM v_ator OR sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN
  RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 SELECT v.id,v.id_projeto,v.numero_versao,v.nome_original,v.tipo_original,v.tamanho_original,v.estado,v.inspecao_estado,v.congelada_banca,v.criado_em,v.chave_original
 INTO v_v FROM public.versoes_projeto v WHERE v.id=p_versao AND v.id_projeto=p_projeto FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 -- Mesma serialização do histórico utilizada pela publicação 007.
 PERFORM pg_advisory_xact_lock(hashtextextended('parecer:'||p_versao::text,0));
 SELECT r.id,r.id_professor,r.concluida INTO v_r FROM public.revisoes_versao r WHERE r.id_versao=p_versao ORDER BY r.numero_revisao DESC LIMIT 1;
 v_publicada:=FOUND AND v_r.concluida IS TRUE;
 SELECT COALESCE(jsonb_agg(q.dto ORDER BY q.numero_revisao),'[]'::jsonb) INTO v_revisoes FROM (
  SELECT r.numero_revisao,jsonb_build_object('id',r.id,'id_versao',r.id_versao,'id_professor',r.id_professor,
   'parecer',r.parecer,'concluida',r.concluida,'numero_revisao',r.numero_revisao,'versao_controle',r.versao_controle,
   'publicada_em',r.publicada_em,'corrigida_em',r.corrigida_em,'criado_em',r.criado_em,'atualizado_em',r.atualizado_em,
   'justificativa_correcao',r.justificativa_correcao,'id_revisao_anterior',r.id_revisao_anterior) dto
  FROM public.revisoes_versao r WHERE r.id_versao=p_versao AND(r.concluida IS TRUE OR r.id_professor=v_ator)
 ) q;
 IF jsonb_array_length(v_revisoes)>0 THEN v_atual:=v_revisoes->(jsonb_array_length(v_revisoes)-1);END IF;
 v_previa:=sgtca._previa_pdf_052(p_projeto,p_versao);
 v_disponivel:=(v_v.estado IS NOT DISTINCT FROM 'pronto' AND v_v.inspecao_estado IS NOT DISTINCT FROM 'aprovado'
  AND v_v.tipo_original IN('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  AND v_v.tamanho_original BETWEEN 1 AND 15728640 AND char_length(v_v.nome_original) BETWEEN 1 AND 180
  AND v_v.chave_original=p_projeto::text||'/'||p_versao::text||'/original.'||CASE WHEN v_v.tipo_original='application/pdf' THEN 'pdf' ELSE 'docx' END
  -- Entrega (download e prévia) exige o mesmo conjunto coerente da entrega v2: DOCX só com a conversão aprovada.
  AND v_previa IS NOT NULL) IS TRUE;
 v_editar:=v_disponivel AND v_v.congelada_banca IS FALSE AND v_p.status::text IN('inscrito','em_producao','ajustes_requeridos')
  AND(v_r.id IS NULL OR v_r.concluida IS TRUE OR v_r.id_professor=v_ator);
 v_editar:=v_editar IS TRUE;
 IF NOT v_disponivel THEN v_motivo:='DOCUMENTO_NAO_DISPONIVEL';
 ELSIF NOT v_editar THEN v_motivo:='REVISAO_BLOQUEADA';END IF;
 -- Rechecagem após toda espera, incluindo lock de parecer e contexto.
 v_ator:=sgtca.exigir_ator();
 IF sgtca._possui_permissao_projeto_contextual(v_ator,'projeto.orientado.acessar',p_projeto) IS NOT TRUE THEN RAISE EXCEPTION 'REVISAO_NAO_AUTORIZADA';END IF;
 -- acoes.baixar do ORIENTADOR = baixar o PDF (original PDF legado ou PDF derivado inspecionado do DOCX): a entrega v2 nunca serve
 -- o DOCX bruto a quem nao seja o proprio aluno (docs/CONTRATO_CONVERSAO_DOCX.md, decisao pendente do usuario).
 RETURN jsonb_build_object('projeto',jsonb_build_object('id',v_p.id,'tema',v_p.tema_proposto),'versao',(to_jsonb(v_v)-'chave_original')||jsonb_build_object('previa_pdf',v_previa),
  'revisoes',v_revisoes,'revisao_atual',v_atual,'motivo_indisponibilidade',v_motivo,
  'acoes',jsonb_build_object('visualizar_pdf',v_disponivel AND v_previa IS NOT NULL,'baixar',v_disponivel,
   'salvar_rascunho',v_editar AND NOT v_publicada,'publicar',v_editar AND NOT v_publicada,'corrigir_publicado',v_editar AND v_publicada));
END $$;

-- Assinaturas, dono e ACL de 049/042 permanecem (CREATE OR REPLACE os preserva); reafirmados sem ampliar nada.
ALTER FUNCTION sgtca.listar_versoes_projeto_contextual(uuid,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.modelo_revisao_orientador(uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_versoes_projeto_contextual(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_document_worker,sgtca_upload_maintenance;
REVOKE ALL ON FUNCTION sgtca.modelo_revisao_orientador(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.listar_versoes_projeto_contextual(uuid,uuid) TO sgtca_api;
GRANT EXECUTE ON FUNCTION sgtca.modelo_revisao_orientador(uuid,uuid) TO sgtca_api;
COMMIT;
