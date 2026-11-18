-- F1-I (reforma METIS, tarefa 1.12): comentários salvos do orientador. (Escrita como 078; renumerada para 080 porque
-- depende da 079, que envolveu exportar_meus_dados depois.)
-- Desenho (18/11/2026):
--  * o que é: frases que o orientador repete na revisão ("Falta a fonte desta figura.", "Confira a norma da ABNT.")
--    e insere com um clique na caixa de comentário. É texto de trabalho do próprio professor, não registro sobre
--    aluno: não cita projeto, versão nem pessoa.
--  * onde mora: sgtca.comentarios_salvos_professor, uma linha por frase, ligada ao professor (public.usuarios).
--    Até 30 frases por professor, cada uma com 1 a 300 caracteres (sem espaço nas pontas; quebra de linha
--    permitida; nenhum outro caractere de controle). A mesma frase não se repete para o mesmo professor.
--  * quem pode: só o próprio professor lê e escreve as suas frases. Ator = sgtca.exigir_ator() (conta ativa, sessão
--    válida, sem troca de senha pendente e com a verificação em duas etapas quando exigida) E conta do tipo
--    'professor' ativa — a mesma guarda de listar_projetos_orientados (034). Nenhuma RPC recebe o id do professor:
--    o dono é sempre o ator. Aluno, avaliador, equipe sem conta de professor e quem não tem ator recebem
--    COMENTARIOS_SALVOS_NEGADO; frase de outro professor responde COMENTARIO_SALVO_NAO_ENCONTRADO (mesma resposta
--    de id inexistente, para não revelar que existe).
--  * auditoria: nenhuma, de propósito (decisão da tarefa): o conteúdo é rascunho pessoal do professor, e um evento
--    por frase só multiplicaria cópias desse texto. O uso de uma frase num comentário segue auditado pelo caminho
--    normal dos comentários (044), porque inserir é só preencher a caixa de texto.
--  * concorrência: escrita serializada por professor (pg_advisory_xact_lock), para o limite de 30 valer com dois
--    cliques ou duas abas.
--  * LGPD: exportar_meus_dados() passa a incluir as frases; painel_excluir_conta() passa a apagá-las. As funções
--    vigentes NÃO são editadas: ganham outro nome e são envolvidas por funções novas com o mesmo nome e assinatura,
--    no mesmo padrão que a 074 usou com a 069/071 e a 079 com a 074:
--      exportar_meus_dados()      vigente = a da 079  -> _exportar_meus_dados_079
--      painel_excluir_conta(...)  vigente = a da 074  -> _painel_excluir_conta_074 (a 079 não a mudou)
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._ator_configurado()') IS NULL
 OR to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca.painel_excluir_conta(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_069()') IS NULL          -- 074 envolveu a 069 ...
 OR to_regprocedure('sgtca._exportar_meus_dados_074()') IS NULL          -- ... e a 079 envolveu a da 074
 OR to_regprocedure('sgtca._painel_excluir_conta_071(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_079()') IS NOT NULL      -- e ninguém mais as renomeou depois
 OR to_regprocedure('sgtca._painel_excluir_conta_074(text,uuid,text)') IS NOT NULL
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_document_worker')
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_upload_maintenance') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- tabela
CREATE TABLE sgtca.comentarios_salvos_professor (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_professor uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 texto text NOT NULL,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 -- 1 a 300 caracteres, sem espaço/quebra nas pontas; só a quebra de linha (\n) é aceita entre os controles.
 CONSTRAINT chk_comentario_salvo_texto CHECK (char_length(texto) BETWEEN 1 AND 300
   AND texto !~ '^[[:space:]]' AND texto !~ '[[:space:]]$'
   AND texto !~ '[\u0001-\u0009\u000b-\u001f\u007f]'),
 CONSTRAINT uq_comentario_salvo_texto UNIQUE (id_professor, texto)
);
CREATE INDEX idx_comentarios_salvos_professor ON sgtca.comentarios_salvos_professor(id_professor, atualizado_em DESC, id);

ALTER TABLE sgtca.comentarios_salvos_professor OWNER TO sgtca_owner;
ALTER TABLE sgtca.comentarios_salvos_professor ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.comentarios_salvos_professor FORCE ROW LEVEL SECURITY;
-- Só o dono da tabela (as funções SECURITY DEFINER abaixo) alcança as linhas; os papéis de execução não têm política.
CREATE POLICY comentarios_salvos_professor_owner ON sgtca.comentarios_salvos_professor FOR ALL TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.comentarios_salvos_professor FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

-- ---------------------------------------------------------------- utilitários
-- Ator em estado normal e com conta de professor ativa. Devolve o ator (que é sempre o dono das frases).
CREATE FUNCTION sgtca._exigir_professor_080() RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 PERFORM u.id FROM public.usuarios u WHERE u.id = v_ator AND u.ativo IS TRUE AND u.funcao::text = 'professor' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIOS_SALVOS_NEGADO'; END IF;
 RETURN v_ator;
END $$;

-- Normaliza e valida o texto: CRLF/CR viram \n, espaços e quebras nas pontas saem; 1 a 300 caracteres.
CREATE FUNCTION sgtca._texto_comentario_salvo_080(p_texto text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t text;
BEGIN
 IF p_texto IS NULL THEN RAISE EXCEPTION 'COMENTARIO_SALVO_INVALIDO'; END IF;
 t := regexp_replace(replace(replace(p_texto, E'\r\n', E'\n'), E'\r', E'\n'), '^[[:space:]]+|[[:space:]]+$', '', 'g');
 IF char_length(t) NOT BETWEEN 1 AND 300 OR t ~ '[\u0001-\u0009\u000b-\u001f\u007f]' THEN
  RAISE EXCEPTION 'COMENTARIO_SALVO_INVALIDO';
 END IF;
 RETURN t;
END $$;

CREATE FUNCTION sgtca._comentario_salvo_json_080(c sgtca.comentarios_salvos_professor) RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id', c.id, 'texto', c.texto, 'criado_em', c.criado_em, 'atualizado_em', c.atualizado_em)
$$;

-- ---------------------------------------------------------------- RPCs (só sgtca_api)
-- Lista as frases do próprio professor, da mais recente para a mais antiga.
CREATE FUNCTION sgtca.listar_comentarios_salvos() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca._exigir_professor_080();
 RETURN jsonb_build_object('limite', 30, 'tamanho_maximo', 300,
  'itens', COALESCE((SELECT jsonb_agg(sgtca._comentario_salvo_json_080(c) ORDER BY c.atualizado_em DESC, c.id)
    FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = v_ator), '[]'::jsonb));
END $$;

-- Cria (p_id NULL) ou edita (p_id do próprio professor) uma frase.
--  * criar a mesma frase de novo devolve a existente com ja_existia = true (clique duplo não duplica nem gasta limite);
--  * editar para o texto de outra frase sua: COMENTARIO_SALVO_DUPLICADO;
--  * 31ª frase: COMENTARIOS_SALVOS_LIMITE.
CREATE FUNCTION sgtca.salvar_comentario_salvo(p_id uuid, p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; t text; r sgtca.comentarios_salvos_professor; n integer;
BEGIN
 v_ator := sgtca._exigir_professor_080();
 t := sgtca._texto_comentario_salvo_080(p_texto);
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:comentarios_salvos:' || v_ator::text, 0));
 IF p_id IS NULL THEN
  SELECT * INTO r FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = v_ator AND c.texto = t;
  IF FOUND THEN
   RETURN sgtca._comentario_salvo_json_080(r) || jsonb_build_object('ja_existia', true);
  END IF;
  SELECT count(*) INTO n FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = v_ator;
  IF n >= 30 THEN RAISE EXCEPTION 'COMENTARIOS_SALVOS_LIMITE'; END IF;
  INSERT INTO sgtca.comentarios_salvos_professor(id_professor, texto) VALUES (v_ator, t) RETURNING * INTO r;
  RETURN sgtca._comentario_salvo_json_080(r) || jsonb_build_object('ja_existia', false);
 END IF;
 PERFORM 1 FROM sgtca.comentarios_salvos_professor c WHERE c.id = p_id AND c.id_professor = v_ator FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIO_SALVO_NAO_ENCONTRADO'; END IF;
 IF EXISTS (SELECT 1 FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = v_ator AND c.texto = t AND c.id <> p_id) THEN
  RAISE EXCEPTION 'COMENTARIO_SALVO_DUPLICADO';
 END IF;
 UPDATE sgtca.comentarios_salvos_professor c SET texto = t,
   atualizado_em = CASE WHEN c.texto = t THEN c.atualizado_em ELSE clock_timestamp() END
  WHERE c.id = p_id AND c.id_professor = v_ator RETURNING * INTO r;
 RETURN sgtca._comentario_salvo_json_080(r) || jsonb_build_object('ja_existia', true);
END $$;

-- Remove uma frase do próprio professor.
CREATE FUNCTION sgtca.remover_comentario_salvo(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca._exigir_professor_080();
 PERFORM pg_advisory_xact_lock(hashtextextended('sgtca:comentarios_salvos:' || v_ator::text, 0));
 DELETE FROM sgtca.comentarios_salvos_professor c WHERE c.id = p_id AND c.id_professor = v_ator;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIO_SALVO_NAO_ENCONTRADO'; END IF;
 RETURN jsonb_build_object('id', p_id, 'removido', true);
END $$;

-- ---------------------------------------------------------------- LGPD: exportação e exclusão da conta
-- As funções vigentes (079 e 074) não são editadas: ganham outro nome e passam a ser chamadas pelas novas.
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_079;
ALTER FUNCTION sgtca.painel_excluir_conta(text,uuid,text) RENAME TO _painel_excluir_conta_074;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ator uuid;
BEGIN
 v := sgtca._exportar_meus_dados_079();          -- exige o ator, monta o arquivo (069 + 074 + 079) e registra a exportação
 v_ator := sgtca._ator_configurado();
 IF EXISTS (SELECT 1 FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = v_ator) THEN
  v := v || jsonb_build_object(
   'observacao', (v->>'observacao') || ' Se você é orientador, as frases que você guardou para usar na revisão '
     || 'aparecem em comentarios_salvos.',
   'comentarios_salvos', (SELECT jsonb_agg(jsonb_build_object('texto', c.texto, 'criado_em', c.criado_em, 'atualizado_em', c.atualizado_em)
      ORDER BY c.criado_em, c.id) FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = v_ator));
 END IF;
 RETURN v;
END $$;

CREATE FUNCTION sgtca.painel_excluir_conta(p_sessao text, p_id uuid, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
 v := sgtca._painel_excluir_conta_074(p_sessao, p_id, p_confirmacao);   -- autoriza, anonimiza, revoga, audita e apaga a apresentação
 DELETE FROM sgtca.comentarios_salvos_professor c WHERE c.id_professor = p_id;
 RETURN v;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._exigir_professor_080()','sgtca._texto_comentario_salvo_080(text)',
  'sgtca._comentario_salvo_json_080(sgtca.comentarios_salvos_professor)',
  'sgtca.listar_comentarios_salvos()','sgtca.salvar_comentario_salvo(uuid,text)','sgtca.remover_comentario_salvo(uuid)',
  'sgtca._exportar_meus_dados_079()','sgtca.exportar_meus_dados()',
  'sgtca._painel_excluir_conta_074(text,uuid,text)','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_comentarios_salvos(), sgtca.salvar_comentario_salvo(uuid,text), sgtca.remover_comentario_salvo(uuid),
 sgtca.exportar_meus_dados(), sgtca.painel_excluir_conta(text,uuid,text) TO sgtca_api;

-- Asserção final: a tabela não fica alcançável por nenhum papel de execução; as funções internas e as renomeadas
-- não são executáveis pela API.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_table_privilege(r, 'sgtca.comentarios_salvos_professor', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
   RAISE EXCEPTION 'COMENTARIOS_SALVOS_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF has_function_privilege('sgtca_api', 'sgtca._exportar_meus_dados_079()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._painel_excluir_conta_074(text,uuid,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._exigir_professor_080()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._texto_comentario_salvo_080(text)', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.listar_comentarios_salvos()', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.salvar_comentario_salvo(uuid,text)', 'EXECUTE') THEN
  RAISE EXCEPTION 'COMENTARIOS_SALVOS_PRIVILEGIO_INDEVIDO: funcoes';
 END IF;
END $$;

COMMENT ON TABLE sgtca.comentarios_salvos_professor IS '080: frases que o orientador guarda para inserir na caixa de comentário da revisão (até 30, 1 a 300 caracteres). Privadas: só o próprio professor, pelas RPCs. Sem auditoria de conteúdo.';

COMMIT;
