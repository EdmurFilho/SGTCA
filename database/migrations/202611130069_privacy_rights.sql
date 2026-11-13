-- B3 (LGPD): exportação dos próprios dados e política de retenção configurável.
-- Decisões do dono (12/11/2026): o SGTCA NÃO guarda documentos nem dados de identidade dos alunos (RG, CPF, data de
-- nascimento, endereço, foto). Os dados pessoais são só nome, e-mail institucional e a vida acadêmica no sistema.
--  * exportar_meus_dados(): qualquer conta ativa baixa os PRINCIPAIS dados que o sistema guarda sobre ela (cadastro,
--    funções, inscrições, turmas, projetos e metadados das versões, prazos, decisões sobre o acervo, mensagens,
--    comentários, respostas e pareceres que ESCREVEU, avisos recebidos, o registro das próprias ações e o histórico da
--    própria conta). Ficam de fora textos escritos por outras pessoas (inclusive avisos antigos que repetiam mensagens),
--    justificativas internas da coordenação e avaliações de banca (consultadas na tela de resultado quando publicadas).
--    Os arquivos das versões continuam disponíveis pelas telas de sempre. Listas longas (ações e avisos) trazem os
--    5000 itens mais recentes, com indicação de corte. A exportação é auditada (só as contagens).
--    Conta desativada: a secretaria reativa temporariamente para o titular exportar (procedimento no RUNBOOK).
--  * política de retenção: prazos por categoria, configuráveis pela coordenação (permissão nova retencao.gerenciar),
--    com prévia do que seria atingido. Enquanto a escola não aprovar os prazos, todos ficam "indefinidos" e NADA é
--    apagado automaticamente (a rotina de expurgo é etapa posterior, com aprovação do dono).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._prazo_projeto_json_067(sgtca.prazos_campanha,uuid,boolean)') IS NULL
 OR to_regprocedure('sgtca._metadados_auditoria_068(jsonb)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- exportação dos próprios dados
CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v jsonb;
BEGIN
 v_ator := sgtca.exigir_ator();
 v := jsonb_build_object(
  'gerado_em', clock_timestamp(),
  'observacao', 'O SGTCA não pede nem cadastra documentos ou dados de identidade (RG, CPF, data de nascimento, endereço ou foto). '
   || 'Este arquivo traz os principais dados que o sistema guarda sobre a sua conta. Ficam de fora textos escritos por outras pessoas, '
   || 'justificativas internas da coordenação e avaliações de banca (veja-as na tela de resultado quando publicadas). '
   || 'Os arquivos das versões continuam disponíveis nas telas do sistema; o conteúdo deles é de responsabilidade de quem os enviou. '
   || 'O serviço de login também registra horários de acesso, por segurança.',
  'conta', (SELECT jsonb_build_object('nome', u.nome, 'email', u.email, 'tipo', u.funcao::text, 'ativa', u.ativo,
     'troca_senha_pendente', COALESCE(c.troca_senha_pendente, false), 'origem_cadastro', c.origem)
   FROM public.usuarios u LEFT JOIN sgtca.contas_acesso c ON c.id_usuario = u.id WHERE u.id = v_ator),
  'funcoes', COALESCE((SELECT jsonb_agg(jsonb_build_object('funcao', f.nome, 'abrangencia', a.escopo_tipo, 'inicio_em', a.inicio_em,
     'fim_em', a.fim_em, 'revogada_em', a.revogada_em) ORDER BY a.inicio_em)
   FROM sgtca.atribuicoes_funcoes a JOIN sgtca.funcoes_institucionais f ON f.codigo = a.funcao_codigo WHERE a.id_usuario = v_ator), '[]'::jsonb),
  'inscricoes', COALESCE((SELECT jsonb_agg(jsonb_build_object('campanha', c.nome, 'codigo', c.codigo, 'estado', i.estado,
     'confirmada_em', i.confirmada_em, 'cancelada_em', i.cancelada_em) ORDER BY i.confirmada_em)
   FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id = i.id_campanha WHERE i.id_aluno = v_ator), '[]'::jsonb),
  'turmas', COALESCE((SELECT jsonb_agg(jsonb_build_object('turma', t.codigo, 'nome', t.nome, 'inicio_em', vt.inicio_em, 'fim_em', vt.fim_em) ORDER BY vt.inicio_em)
   FROM sgtca.vinculos_alunos_turmas vt JOIN sgtca.turmas_academicas t ON t.id = vt.id_turma WHERE vt.id_aluno = v_ator), '[]'::jsonb),
  'projetos', COALESCE((SELECT jsonb_agg(jsonb_build_object('tema', p.tema_proposto, 'situacao', p.status::text, 'criado_em', p.criado_em,
     'arquivado_em', p.arquivado_em, 'orientador', o.nome,
     'versoes', COALESCE((SELECT jsonb_agg(jsonb_build_object('numero', v.numero_versao, 'arquivo', v.nome_original, 'tipo', v.tipo_original,
         'tamanho_bytes', v.tamanho_original, 'estado', v.estado, 'enviada_em', v.criado_em) ORDER BY v.numero_versao)
       FROM public.versoes_projeto v WHERE v.id_projeto = p.id), '[]'::jsonb),
     'prazos', COALESCE((SELECT jsonb_agg(sgtca._prazo_projeto_json_067(pr, p.id, false) - 'id_prazo' ORDER BY pr.vence_em)
       FROM sgtca.prazos_campanha pr JOIN sgtca.inscricoes_campanhas i ON i.id_campanha = pr.id_campanha
       WHERE i.id = p.id_inscricao_campanha AND pr.cancelado_em IS NULL), '[]'::jsonb),
     'decisoes_acervo', COALESCE((SELECT jsonb_agg(jsonb_build_object('decisao', d.decisao, 'versao_termo', d.versao_termo, 'em', d.criado_em) ORDER BY d.seq)
       FROM sgtca.autorizacoes_acervo_aluno d WHERE d.id_projeto = p.id AND d.id_aluno = v_ator), '[]'::jsonb)
    ) ORDER BY p.criado_em)
   FROM public.projetos_tca p JOIN public.usuarios o ON o.id = p.id_professor WHERE p.id_aluno = v_ator), '[]'::jsonb),
  'mensagens_escritas', COALESCE((SELECT jsonb_agg(jsonb_build_object('projeto', p.tema_proposto, 'enviada_em', m.criado_em, 'texto', m.conteudo) ORDER BY m.criado_em)
   FROM public.mensagens_projeto m JOIN public.projetos_tca p ON p.id = m.id_projeto WHERE m.enviado_por = v_ator), '[]'::jsonb),
  'comentarios_escritos', COALESCE((SELECT jsonb_agg(jsonb_build_object('estado', c.estado, 'criado_em', c.criado_em, 'publicado_em', c.publicado_em, 'texto', c.texto) ORDER BY c.criado_em)
   FROM sgtca.comentarios_orientacao c WHERE c.id_autor = v_ator), '[]'::jsonb),
  'respostas_escritas', COALESCE((SELECT jsonb_agg(jsonb_build_object('em', e.criado_em, 'texto', e.texto) ORDER BY e.criado_em)
   FROM sgtca.eventos_comentario e WHERE e.id_autor = v_ator AND e.tipo = 'resposta' AND e.texto IS NOT NULL), '[]'::jsonb),
  'pareceres_escritos', COALESCE((SELECT jsonb_agg(jsonb_build_object('criado_em', r.criado_em, 'concluido', r.concluida, 'texto', r.parecer) ORDER BY r.criado_em)
   FROM public.revisoes_versao r WHERE r.id_professor = v_ator), '[]'::jsonb),
  'historico_da_conta', COALESCE((SELECT jsonb_agg(jsonb_build_object('acao', e.acao, 'em', e.ocorrido_em) ORDER BY e.ocorrido_em)
   FROM sgtca.eventos_auditoria e WHERE e.id_recurso = v_ator AND (e.acao LIKE 'conta.%' OR e.acao LIKE 'funcao.%' OR e.acao LIKE 'lgpd.%')), '[]'::jsonb),
  -- Avisos antigos de "nova mensagem" repetiam o texto de outra pessoa: sai só o título.
  'avisos_recebidos', COALESCE((SELECT jsonb_agg(jsonb_build_object('titulo', x.titulo,
     'texto', CASE WHEN x.tipo = 'nova_mensagem' THEN 'Nova mensagem no canal do projeto.' ELSE x.corpo END,
     'recebido_em', x.criado_em, 'lido_em', x.lida_em) ORDER BY x.criado_em)
   FROM (SELECT n.tipo, n.titulo, n.corpo, n.criado_em, n.lida_em FROM public.notificacoes n WHERE n.id_usuario = v_ator ORDER BY n.criado_em DESC LIMIT 5000) x), '[]'::jsonb),
  'avisos_cortados', (SELECT count(*) > 5000 FROM public.notificacoes n WHERE n.id_usuario = v_ator),
  'minhas_acoes_registradas', COALESCE((SELECT jsonb_agg(jsonb_build_object('acao', x.acao, 'recurso', x.recurso, 'em', x.ocorrido_em) ORDER BY x.ocorrido_em)
   FROM (SELECT e.acao, e.recurso, e.ocorrido_em FROM sgtca.eventos_auditoria e WHERE e.id_ator = v_ator ORDER BY e.ocorrido_em DESC LIMIT 5000) x), '[]'::jsonb),
  'acoes_cortadas', (SELECT count(*) > 5000 FROM sgtca.eventos_auditoria e WHERE e.id_ator = v_ator)
 );
 PERFORM sgtca._registrar_evento(v_ator, 'lgpd.dados_exportados', 'usuario', v_ator, jsonb_build_object(
  'projetos', jsonb_array_length(v->'projetos'), 'mensagens', jsonb_array_length(v->'mensagens_escritas'),
  'avisos', jsonb_array_length(v->'avisos_recebidos')));
 RETURN v;
END $$;

-- ---------------------------------------------------------------- política de retenção (configuração + prévia)
INSERT INTO sgtca.permissoes(codigo,descricao) VALUES
 ('retencao.gerenciar','Definir os prazos de retenção de dados aprovados pela escola (somente com concessão global).')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo)
SELECT 'coordenacao','retencao.gerenciar' WHERE EXISTS(SELECT 1 FROM sgtca.funcoes_institucionais WHERE codigo='coordenacao')
ON CONFLICT DO NOTHING;

CREATE TABLE sgtca.politica_retencao (
 categoria text PRIMARY KEY CHECK (categoria IN ('avisos_lidos','mensagens_projetos_arquivados','eventos_auditoria','contas_inativas')),
 dias integer CHECK (dias IS NULL OR dias BETWEEN 30 AND 3650),
 atualizado_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 atualizado_em timestamptz,
 versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1)
);
INSERT INTO sgtca.politica_retencao(categoria) VALUES ('avisos_lidos'),('mensagens_projetos_arquivados'),('eventos_auditoria'),('contas_inativas');
ALTER TABLE sgtca.politica_retencao OWNER TO sgtca_owner;
ALTER TABLE sgtca.politica_retencao ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.politica_retencao FORCE ROW LEVEL SECURITY;
CREATE POLICY politica_retencao_owner ON sgtca.politica_retencao FOR ALL TO sgtca_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sgtca.politica_retencao FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE FUNCTION sgtca._politica_retencao_imutavel_069() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'SGTCA_POLITICA_RETENCAO_FIXA'; END $$;
CREATE TRIGGER politica_retencao_sem_delete BEFORE DELETE OR INSERT ON sgtca.politica_retencao FOR EACH ROW EXECUTE FUNCTION sgtca._politica_retencao_imutavel_069();
CREATE TRIGGER politica_retencao_sem_truncate BEFORE TRUNCATE ON sgtca.politica_retencao FOR EACH STATEMENT EXECUTE FUNCTION sgtca._politica_retencao_imutavel_069();

-- Quantos registros seriam atingidos por um prazo (prévia; nada é apagado).
CREATE FUNCTION sgtca._previa_retencao_069(p_categoria text, p_dias integer) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_limite timestamptz := clock_timestamp() - make_interval(days => p_dias);
BEGIN
 IF p_dias IS NULL THEN RETURN NULL; END IF;
 RETURN CASE p_categoria
  -- Avisos: o dono do esquema só lê os avisos do próprio ator (RLS); a prévia fica indisponível de propósito.
  WHEN 'avisos_lidos' THEN NULL
  WHEN 'mensagens_projetos_arquivados' THEN (SELECT count(*) FROM public.mensagens_projeto m JOIN public.projetos_tca p ON p.id = m.id_projeto
    WHERE p.arquivado_em IS NOT NULL AND p.arquivado_em < v_limite)
  WHEN 'eventos_auditoria' THEN (SELECT count(*) FROM sgtca.eventos_auditoria e WHERE e.ocorrido_em < v_limite)
  -- Contas inativas: data da última desativação registrada na auditoria.
  WHEN 'contas_inativas' THEN (SELECT count(*) FROM public.usuarios u WHERE u.ativo IS FALSE
    AND COALESCE((SELECT max(e.ocorrido_em) FROM sgtca.eventos_auditoria e WHERE e.id_recurso = u.id AND e.acao = 'conta.desativada'), '-infinity') < v_limite)
 END;
END $$;

CREATE FUNCTION sgtca.consultar_politica_retencao() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgtca.exigir_permissao('retencao.gerenciar');
 RETURN (SELECT jsonb_agg(jsonb_build_object('categoria', r.categoria, 'dias', r.dias, 'versao', r.versao, 'atualizado_em', r.atualizado_em,
   'atualizado_por', u.nome, 'atingidos_hoje', sgtca._previa_retencao_069(r.categoria, r.dias)) ORDER BY r.categoria)
  FROM sgtca.politica_retencao r LEFT JOIN public.usuarios u ON u.id = r.atualizado_por);
END $$;

-- Define (ou volta a "indefinido" com p_dias NULL) o prazo de uma categoria. Exige justificativa e versão (CAS).
CREATE FUNCTION sgtca.definir_retencao(p_categoria text, p_dias integer, p_versao integer, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_r sgtca.politica_retencao; v_motivo text := btrim(regexp_replace(COALESCE(p_motivo,''), '[[:cntrl:]]+', ' ', 'g'));
BEGIN
 v_ator := sgtca.exigir_permissao('retencao.gerenciar');
 IF (p_dias IS NOT NULL AND p_dias NOT BETWEEN 30 AND 3650) OR char_length(v_motivo) NOT BETWEEN 8 AND 1000 OR p_versao IS NULL THEN
  RAISE EXCEPTION 'RETENCAO_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO v_r FROM sgtca.politica_retencao WHERE categoria = p_categoria FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'RETENCAO_ENTRADA_INVALIDA'; END IF;
 IF v_r.versao <> p_versao THEN RAISE EXCEPTION 'RETENCAO_VERSAO_DESATUALIZADA'; END IF;
 UPDATE sgtca.politica_retencao SET dias = p_dias, versao = versao + 1, atualizado_por = v_ator, atualizado_em = clock_timestamp()
  WHERE categoria = p_categoria RETURNING * INTO v_r;
 -- O motivo da decisão institucional fica no evento (não é dado pessoal de terceiros).
 PERFORM sgtca._registrar_evento(v_ator, 'retencao.definida', 'politica_retencao', NULL,
  jsonb_build_object('categoria', p_categoria, 'dias', p_dias, 'justificativa', v_motivo));
 RETURN jsonb_build_object('categoria', v_r.categoria, 'dias', v_r.dias, 'versao', v_r.versao);
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.exportar_meus_dados()','sgtca._politica_retencao_imutavel_069()','sgtca._previa_retencao_069(text,integer)',
  'sgtca.consultar_politica_retencao()','sgtca.definir_retencao(text,integer,integer,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.exportar_meus_dados(), sgtca.consultar_politica_retencao(), sgtca.definir_retencao(text,integer,integer,text) TO sgtca_api;

CREATE INDEX IF NOT EXISTS idx_mensagens_projeto_autor_069 ON public.mensagens_projeto (enviado_por, criado_em);
CREATE INDEX IF NOT EXISTS idx_comentarios_orientacao_autor_069 ON sgtca.comentarios_orientacao (id_autor, criado_em);
CREATE INDEX IF NOT EXISTS idx_eventos_comentario_autor_069 ON sgtca.eventos_comentario (id_autor, criado_em);

COMMENT ON TABLE sgtca.politica_retencao IS '069: prazos de retenção por categoria (NULL = indefinido). Nada é apagado automaticamente nesta migração.';

COMMIT;
