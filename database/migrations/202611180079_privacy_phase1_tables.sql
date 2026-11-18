-- F1-N (reforma METIS): dados pessoais das tabelas novas da fase 1 na exportação ("Meus dados") e na exclusão de conta.
--
-- Tabelas cobertas e o que guardam de pessoa:
--  * sgtca.conferencias_versao (075): por versão oficial, os itens que o ALUNO marcou antes de enviar (id_aluno, instante;
--    o texto é o da lista da campanha, copiado). Já é append-only por gatilho (UPDATE/DELETE/TRUNCATE recusados).
--  * sgtca.itens_conferencia_campanha (075): itens da lista, com o AUTOR (criado_por, conta da coordenação).
--  * sgtca.marcas_correcao_aluno (076): a marca do ALUNO ('a_fazer'/'feito') em cada correção publicada, com instantes.
--  * sgtca.pareceres_vistos_aluno (076): carimbo da PRIMEIRA abertura de cada parecer pelo ALUNO (id_aluno, visto_em).
--    A 076 recusa UPDATE por gatilho, mas não recusava DELETE nem TRUNCATE.
--
-- Critério de exclusão (o MESMO da 071, por coerência): "excluir conta = desativar, anonimizar nome e e-mail e apagar o
-- login no Auth; o histórico acadêmico e a auditoria impedem apagar o registro; o vínculo com a pessoa deixa de existir".
-- Hoje a exclusão NÃO apaga projeto, versões, comentários, respostas do aluno, pareceres nem mensagens: eles continuam
-- ligados ao id da conta, que passa a se chamar "Conta excluída" com e-mail inválido. Só a apresentação do orientador
-- (foto e frase, 074) é apagada, porque é dado de identificação e não registro acadêmico.
-- As quatro tabelas acima são registro acadêmico do mesmo tipo (a declaração que acompanhou a versão enviada, o
-- acompanhamento das correções e a ciência do parecer; os mesmos fatos já ficam nos eventos de auditoria
-- 'documento.conferencia_registrada', 'correcao.marca_aluno' e 'parecer.visto_pelo_aluno', que a exclusão mantém).
-- Elas guardam só ids, instantes, estados enumerados e texto institucional; nenhuma guarda nome, e-mail ou texto livre do
-- aluno. Portanto: são MANTIDAS e ficam anonimizadas pela própria anonimização da conta. painel_excluir_conta NÃO muda
-- (a versão vigente, da 074, continua) e a imutabilidade das linhas não é aberta para ninguém, nem para a exclusão.
--
-- O que esta migração faz:
--  1. exportar_meus_dados() passa a trazer 'acompanhamento_das_versoes' (só as linhas do titular): conferências que
--     marcou, marcas de correção (sem o texto do comentário, que é do orientador), pareceres vistos (sem o texto do
--     parecer) e os itens de lista de conferência que escreveu (coordenação). A versão vigente (da 074) NÃO é editada:
--     é renomeada para _exportar_meus_dados_074 e envolvida por uma nova com o mesmo nome, assinatura, dono e permissões.
--  2. o carimbo da 076 passa a recusar também DELETE e TRUNCATE (mesma função de gatilho, PARECER_VISTO_IMUTAVEL),
--     igualando-o ao registro da 075.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_069()') IS NULL          -- a vigente é a envoltória da 074
 OR to_regprocedure('sgtca._ator_configurado()') IS NULL
 OR to_regprocedure('sgtca._preservar_parecer_visto()') IS NULL
 OR to_regclass('sgtca.conferencias_versao') IS NULL OR to_regclass('sgtca.itens_conferencia_campanha') IS NULL
 OR to_regclass('sgtca.marcas_correcao_aluno') IS NULL OR to_regclass('sgtca.pareceres_vistos_aluno') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- carimbo da 076: também sem DELETE e TRUNCATE
CREATE TRIGGER preservar_parecer_visto_sem_delete BEFORE DELETE ON sgtca.pareceres_vistos_aluno
 FOR EACH ROW EXECUTE FUNCTION sgtca._preservar_parecer_visto();
CREATE TRIGGER preservar_parecer_visto_sem_truncate BEFORE TRUNCATE ON sgtca.pareceres_vistos_aluno
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._preservar_parecer_visto();

-- ---------------------------------------------------------------- exportação
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_074;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ator uuid;
BEGIN
 v := sgtca._exportar_meus_dados_074();          -- exige o ator, monta o arquivo (069 + 074) e registra a exportação
 v_ator := sgtca._ator_configurado();
 RETURN v || jsonb_build_object(
  'observacao', (v->>'observacao') || ' Em acompanhamento_das_versoes estão os itens que você marcou antes de enviar cada versão '
    || '(com o texto da lista da campanha), a sua marca em cada correção do orientador e quando você abriu cada parecer pela '
    || 'primeira vez; os textos dos comentários e pareceres são do orientador e não vão neste arquivo.',
  'acompanhamento_das_versoes', jsonb_build_object(
   -- 075: uma entrada por versão confirmada com lista; todas as linhas são do titular (id_aluno = ator).
   'conferencias_de_envio', COALESCE((SELECT jsonb_agg(x.j ORDER BY x.em, x.numero) FROM (
     SELECT min(c.marcado_em) AS em, vp.numero_versao AS numero, jsonb_build_object(
       'projeto', p.tema_proposto, 'versao', vp.numero_versao, 'confirmada_em', min(c.marcado_em),
       'itens_marcados', jsonb_agg(jsonb_build_object('ordem', c.ordem, 'texto', c.texto) ORDER BY c.ordem)) AS j
     FROM sgtca.conferencias_versao c
     JOIN public.versoes_projeto vp ON vp.id = c.id_versao
     JOIN public.projetos_tca p ON p.id = c.id_projeto
     WHERE c.id_aluno = v_ator
     GROUP BY c.id_versao, vp.numero_versao, p.tema_proposto) x), '[]'::jsonb),
   -- 076: a marca do titular; do comentário vai só quando foi publicado (o texto é do orientador).
   'marcas_de_correcao', COALESCE((SELECT jsonb_agg(jsonb_build_object(
       'projeto', p.tema_proposto, 'versao', vp.numero_versao, 'comentario_publicado_em', co.publicado_em,
       'estado', m.estado, 'marcada_em', m.criado_em, 'alterada_em', m.atualizado_em) ORDER BY m.criado_em, m.id_comentario)
     FROM sgtca.marcas_correcao_aluno m
     JOIN sgtca.comentarios_orientacao co ON co.id = m.id_comentario
     JOIN public.versoes_projeto vp ON vp.id = co.id_versao
     JOIN public.projetos_tca p ON p.id = vp.id_projeto
     WHERE m.id_aluno = v_ator), '[]'::jsonb),
   -- 076: carimbos do titular (o texto do parecer é do orientador e fica de fora).
   'pareceres_vistos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
       'projeto', p.tema_proposto, 'versao', vp.numero_versao, 'numero_revisao', r.numero_revisao, 'visto_em', pv.visto_em)
       ORDER BY pv.visto_em, pv.id_revisao)
     FROM sgtca.pareceres_vistos_aluno pv
     JOIN public.revisoes_versao r ON r.id = pv.id_revisao
     JOIN public.versoes_projeto vp ON vp.id = pv.id_versao
     JOIN public.projetos_tca p ON p.id = vp.id_projeto
     WHERE pv.id_aluno = v_ator), '[]'::jsonb),
   -- 075: itens de lista de conferência que o titular escreveu (coordenação). Itens editados ou removidos não
   -- existem mais (editar troca o item); a cópia fica na conferência do aluno, que é dado dele.
   'itens_de_conferencia_escritos', COALESCE((SELECT jsonb_agg(jsonb_build_object(
       'campanha', ca.nome, 'codigo', ca.codigo, 'ordem', i.ordem, 'texto', i.texto, 'criado_em', i.criado_em)
       ORDER BY i.criado_em, i.id)
     FROM sgtca.itens_conferencia_campanha i JOIN sgtca.campanhas_academicas ca ON ca.id = i.id_campanha
     WHERE i.criado_por = v_ator), '[]'::jsonb)));
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._exportar_meus_dados_074()','sgtca.exportar_meus_dados()'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.exportar_meus_dados() TO sgtca_api;

-- Asserção final: a API executa só a envoltória; nenhum papel de execução lê ou apaga as tabelas cobertas.
DO $$ DECLARE r text; t text; BEGIN
 IF NOT has_function_privilege('sgtca_api', 'sgtca.exportar_meus_dados()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._exportar_meus_dados_074()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._exportar_meus_dados_069()', 'EXECUTE') THEN
  RAISE EXCEPTION 'PRIVACIDADE_F1_PRIVILEGIO_INDEVIDO: funcoes';
 END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  FOREACH t IN ARRAY ARRAY['sgtca.conferencias_versao','sgtca.itens_conferencia_campanha','sgtca.marcas_correcao_aluno','sgtca.pareceres_vistos_aluno'] LOOP
   IF has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'PRIVACIDADE_F1_PRIVILEGIO_INDEVIDO: % em %', r, t;
   END IF;
  END LOOP;
 END LOOP;
END $$;

COMMENT ON TABLE sgtca.pareceres_vistos_aluno IS '076/079: primeira abertura de cada parecer pelo aluno. Imutável (sem UPDATE, DELETE nem TRUNCATE). Mantido na exclusão da conta (anonimizado com a conta), como o histórico acadêmico.';

COMMIT;
