-- F4-D (reforma METIS, tarefa 4.4): primeiro acesso guiado por perfil. Esta migração guarda só a marca de "já viu o guia".
-- Desenho (22/11/2026):
--  * o que é: o METIS mostra um guia curto (poucos passos) na primeira vez que a pessoa abre o Início. A marca "já viu" é
--    por conta e por guia: sgtca.guias_vistos(id_usuario, guia). Guias hoje: aluno, orientador, coordenacao, secretaria.
--    Quem muda de perfil (ex.: vira coordenação) ainda não viu o guia do perfil novo e o recebe uma vez.
--  * quem pode: qualquer conta ativa em estado normal (sgtca.exigir_ator(): sessão válida, sem troca de senha pendente,
--    com a verificação em duas etapas quando exigida). O dono é sempre o ator: nenhuma RPC recebe o id da conta.
--    A marca não dá nem tira permissão de nada; o guia só orienta. Qual guia a pessoa vê é decidido pela tela, a partir
--    do menu que o servidor já mandou; o banco só aceita um dos quatro nomes de guia.
--  * marcar é idempotente: marcar de novo devolve a marca existente (visto_em original) com ja_existia = true.
--    "Rever o guia" em Configurações NÃO apaga a marca: só abre o guia de novo na tela.
--  * auditoria: nenhuma, de propósito. É preferência de interface, sem dado de terceiros e sem efeito sobre acesso;
--    um evento por conta e por guia só encheria a trilha. (Por isso nenhuma frase nova em audit-phrases.js.)
--  * concorrência: PRIMARY KEY (id_usuario, guia) com ON CONFLICT DO NOTHING; dois cliques ou duas abas gravam uma marca.
--  * LGPD: exportar_meus_dados() passa a incluir as marcas (guias_de_primeiro_acesso) e painel_excluir_conta() passa a
--    apagá-las. As funções vigentes NÃO são editadas: ganham outro nome e são envolvidas por funções novas com o mesmo
--    nome, assinatura, dono e permissões, no padrão da 074/079/080/088:
--      exportar_meus_dados()      vigente = a da 088  -> _exportar_meus_dados_antes_104
--      painel_excluir_conta(...)  vigente = a da 088  -> _painel_excluir_conta_antes_104
--    Cadeia de chamadas da exportação depois desta migração:
--      exportar_meus_dados (104) -> _antes_104 (= 088) -> _antes_088 (= 080) -> _079 -> _074 -> _069.
--    Cadeia da exclusão:
--      painel_excluir_conta (104) -> _antes_104 (= 088) -> _antes_088 (= 080) -> _074 -> _071.
--    Quem envolver estas funções depois (101-103 e 105 em diante) renomeia a vigente para _antes_0NN e confere que
--    _antes_104 já existe.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_ator()') IS NULL
 OR to_regprocedure('sgtca._ator_configurado()') IS NULL
 OR to_regprocedure('sgtca.exportar_meus_dados()') IS NULL
 OR to_regprocedure('sgtca.painel_excluir_conta(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_088()') IS NULL          -- a vigente é a envoltória da 088 ...
 OR to_regprocedure('sgtca._painel_excluir_conta_antes_088(text,uuid,text)') IS NULL
 OR to_regprocedure('sgtca._exportar_meus_dados_antes_104()') IS NOT NULL      -- ... e esta migração ainda não rodou
 OR to_regprocedure('sgtca._painel_excluir_conta_antes_104(text,uuid,text)') IS NOT NULL
 OR to_regclass('sgtca.guias_vistos') IS NOT NULL
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_document_worker')
 OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_upload_maintenance') THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

-- ---------------------------------------------------------------- tabela
CREATE TABLE sgtca.guias_vistos (
 id_usuario uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 guia text NOT NULL,
 visto_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT pk_guias_vistos PRIMARY KEY (id_usuario, guia),
 CONSTRAINT chk_guias_vistos_guia CHECK (guia IN ('aluno','orientador','coordenacao','secretaria'))
);

ALTER TABLE sgtca.guias_vistos OWNER TO sgtca_owner;
ALTER TABLE sgtca.guias_vistos ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.guias_vistos FORCE ROW LEVEL SECURITY;
-- Só o dono da tabela (as funções SECURITY DEFINER abaixo) alcança as linhas; os papéis de execução não têm política.
CREATE POLICY guias_vistos_owner ON sgtca.guias_vistos FOR ALL TO sgtca_owner USING (true) WITH CHECK (true);
REVOKE ALL ON sgtca.guias_vistos FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

-- ---------------------------------------------------------------- RPCs (só sgtca_api)
-- Marcas da própria conta, da mais antiga para a mais recente.
CREATE FUNCTION sgtca.listar_guias_vistos() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;
BEGIN
 v_ator := sgtca.exigir_ator();
 RETURN jsonb_build_object('itens', COALESCE((SELECT jsonb_agg(jsonb_build_object('guia', g.guia, 'visto_em', g.visto_em)
   ORDER BY g.visto_em, g.guia) FROM sgtca.guias_vistos g WHERE g.id_usuario = v_ator), '[]'::jsonb));
END $$;

-- Marca o guia como visto para a própria conta. Idempotente: a primeira marca vale e as seguintes a devolvem.
CREATE FUNCTION sgtca.marcar_guia_visto(p_guia text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; r sgtca.guias_vistos; v_novo boolean;
BEGIN
 v_ator := sgtca.exigir_ator();
 IF p_guia IS NULL OR p_guia NOT IN ('aluno','orientador','coordenacao','secretaria') THEN RAISE EXCEPTION 'GUIA_INVALIDO'; END IF;
 INSERT INTO sgtca.guias_vistos(id_usuario, guia) VALUES (v_ator, p_guia) ON CONFLICT (id_usuario, guia) DO NOTHING
  RETURNING * INTO r;
 v_novo := FOUND;
 IF NOT v_novo THEN SELECT * INTO r FROM sgtca.guias_vistos g WHERE g.id_usuario = v_ator AND g.guia = p_guia; END IF;
 RETURN jsonb_build_object('guia', r.guia, 'visto_em', r.visto_em, 'ja_existia', NOT v_novo);
END $$;

-- ---------------------------------------------------------------- LGPD: exportação e exclusão da conta
-- As funções vigentes (088) não são editadas: ganham outro nome e passam a ser chamadas pelas novas.
ALTER FUNCTION sgtca.exportar_meus_dados() RENAME TO _exportar_meus_dados_antes_104;
ALTER FUNCTION sgtca.painel_excluir_conta(text,uuid,text) RENAME TO _painel_excluir_conta_antes_104;

CREATE FUNCTION sgtca.exportar_meus_dados() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb; v_ator uuid;
BEGIN
 v := sgtca._exportar_meus_dados_antes_104();     -- exige o ator, monta o arquivo (069 + 074 + 079 + 080 + 088) e registra a exportação
 v_ator := sgtca._ator_configurado();
 IF EXISTS (SELECT 1 FROM sgtca.guias_vistos g WHERE g.id_usuario = v_ator) THEN
  v := v || jsonb_build_object(
   'observacao', (v->>'observacao') || ' Os guias de primeiro acesso que você já viu aparecem em guias_de_primeiro_acesso.',
   'guias_de_primeiro_acesso', (SELECT jsonb_agg(jsonb_build_object('guia', g.guia, 'visto_em', g.visto_em) ORDER BY g.visto_em, g.guia)
      FROM sgtca.guias_vistos g WHERE g.id_usuario = v_ator));
 END IF;
 RETURN v;
END $$;

CREATE FUNCTION sgtca.painel_excluir_conta(p_sessao text, p_id uuid, p_confirmacao text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v jsonb;
BEGIN
 v := sgtca._painel_excluir_conta_antes_104(p_sessao, p_id, p_confirmacao);   -- autoriza, anonimiza, revoga, audita e apaga o que já apagava
 DELETE FROM sgtca.guias_vistos g WHERE g.id_usuario = p_id;
 RETURN v;
END $$;

-- ---------------------------------------------------------------- dono, revogações e concessões
DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca.listar_guias_vistos()','sgtca.marcar_guia_visto(text)',
  'sgtca._exportar_meus_dados_antes_104()','sgtca.exportar_meus_dados()',
  'sgtca._painel_excluir_conta_antes_104(text,uuid,text)','sgtca.painel_excluir_conta(text,uuid,text)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner', f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance', f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.listar_guias_vistos(), sgtca.marcar_guia_visto(text),
 sgtca.exportar_meus_dados(), sgtca.painel_excluir_conta(text,uuid,text) TO sgtca_api;

-- Asserção final: a tabela não fica alcançável por nenhum papel de execução; as renomeadas não são executáveis pela API;
-- o worker não alcança nenhuma RPC nova.
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance'] LOOP
  IF has_table_privilege(r, 'sgtca.guias_vistos', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
   RAISE EXCEPTION 'GUIAS_VISTOS_PRIVILEGIO_INDEVIDO: %', r;
  END IF;
 END LOOP;
 IF has_function_privilege('sgtca_api', 'sgtca._exportar_meus_dados_antes_104()', 'EXECUTE')
 OR has_function_privilege('sgtca_api', 'sgtca._painel_excluir_conta_antes_104(text,uuid,text)', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.listar_guias_vistos()', 'EXECUTE')
 OR has_function_privilege('sgtca_document_worker', 'sgtca.marcar_guia_visto(text)', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.marcar_guia_visto(text)', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.listar_guias_vistos()', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.exportar_meus_dados()', 'EXECUTE')
 OR NOT has_function_privilege('sgtca_api', 'sgtca.painel_excluir_conta(text,uuid,text)', 'EXECUTE') THEN
  RAISE EXCEPTION 'GUIAS_VISTOS_PRIVILEGIO_INDEVIDO: funcoes';
 END IF;
END $$;

COMMENT ON TABLE sgtca.guias_vistos IS '104: marca de "já viu" do guia de primeiro acesso, por conta e por guia (aluno, orientador, coordenacao, secretaria). Só a própria conta, pelas RPCs. Sem auditoria.';

COMMIT;
