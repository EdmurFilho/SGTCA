-- Reversão da 050 (NÃO aplicada automaticamente). Gerada de .local-test-output/service-role-baseline.json,
-- a linha de base efetiva capturada ANTES da 050 no banco local sintético. Em homologação/produção capture a linha de base
-- real (INVENTORY_SQL em database/tests/service-role-reduction-local.cjs) antes da 050 e regenere/confira este arquivo.
-- A linha de base local emula default privileges de plataforma para funções e sequências (o fixture só cobre tabelas). Funções de membros de extensões (ex.: uuid-ossp) ficam fora da 050 e deste inventário.
-- ATENCAO (ordem com a 051): este arquivo concede SELECT de TABELA em public.versoes_projeto a service_role. Aplicado DEPOIS da 051, esse SELECT cobriria também as colunas novas
-- (chave_pdf, sha256_pdf, tamanho_pdf, paginas_pdf, id_conversao_aprovada). Reverta a 051 primeiro, ou troque o GRANT de tabela por grants de coluna que as excluam. A 051 recusa aplicar com esse SELECT presente.
-- Substitua o papel aplicador "sgtca_local" pelo papel que aplicou as migrações no ambiente de destino. Execute em uma transação.
-- RISCOS NO SUPABASE HOSPEDADO: (1) esta reversão só concede o que o aplicador pode conceder; concessões originais com grantor supabase_admin
-- (que a 050 não consegue revogar e que por isso a abortariam) não são recriadas por ela; (2) CREATE em public para service_role pode ter vindo
-- da plataforma e não é restaurado aqui; (3) funções de membros de extensões em public (pg_depend deptype e) não são tocadas pela 050 nem por esta reversão; (4) a reversão não
-- recria associações de papel (service_role nunca é membro dos papéis sgtca_*; a 050 aborta se for); (5) capture a linha de base real antes.
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.avaliacoes_banca TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.eventos_auditoria TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.historico_versoes TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.leituras_canal TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.mensagens_projeto TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.notificacoes TO service_role;
GRANT SELECT ON TABLE public.operacoes_revisao_versao TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.periodos_letivos TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.projetos_tca TO service_role;
GRANT MAINTAIN, REFERENCES, SELECT, TRIGGER ON TABLE public.revisoes_versao TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.usuarios TO service_role;
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vagas_orientacao TO service_role;
GRANT MAINTAIN, REFERENCES, SELECT, TRIGGER ON TABLE public.versoes_projeto TO service_role;
GRANT EXECUTE ON FUNCTION public.alterar_tema_projeto(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.enviar_mensagem_projeto(uuid, uuid, uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_inscrever_aluno(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_notificar_nova_versao() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_notificar_revisao_concluida() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_set_atualizado_em() TO service_role;
GRANT EXECUTE ON FUNCTION public.inscrever_aluno_atomico(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.marcar_leitura_canal(uuid, uuid, timestamp with time zone) TO service_role;
GRANT EXECUTE ON FUNCTION public.marcar_notificacao_lida(uuid, uuid, timestamp with time zone) TO service_role;
GRANT EXECUTE ON FUNCTION public.proteger_historico_revisao_versao() TO service_role;
GRANT EXECUTE ON FUNCTION public.proteger_operacao_revisao_versao() TO service_role;
GRANT EXECUTE ON FUNCTION public.proteger_truncamento_historico_revisao() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_notificar_nova_versao() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_set_atualizado_em() TO PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE "sgtca_local" IN SCHEMA public GRANT SELECT, UPDATE, USAGE ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE "sgtca_local" IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE "sgtca_local" IN SCHEMA public GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLES TO service_role;
