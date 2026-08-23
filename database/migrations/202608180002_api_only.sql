-- SGTCA — Migração incremental 202608180002
-- Torna a API a única porta de acesso aos dados do domínio.
-- O Supabase Auth permanece acessível ao navegador para emissão de sessão.

BEGIN;

DO $$
DECLARE
    tabela TEXT;
BEGIN
    FOREACH tabela IN ARRAY ARRAY[
        'usuarios',
        'vagas_orientacao',
        'projetos_tca',
        'historico_versoes',
        'avaliacoes_banca',
        'periodos_letivos',
        'eventos_auditoria'
    ] LOOP
        IF to_regclass(format('public.%I', tabela)) IS NULL THEN
            RAISE EXCEPTION 'TABELA_AUSENTE: public.%', tabela;
        END IF;
    END LOOP;

    IF to_regprocedure('public.fn_get_minha_funcao()') IS NULL
       OR to_regprocedure('public.fn_inscrever_aluno(uuid,text)') IS NULL
       OR to_regprocedure('public.inscrever_aluno_atomico(uuid,uuid,text)') IS NULL THEN
        RAISE EXCEPTION 'FUNCAO_AUSENTE: aplique o baseline e a migração 202608180001 antes da transição API-only.';
    END IF;
END;
$$;

-- O navegador conserva a chave anon apenas para o Supabase Auth. Nenhum papel
-- exposto ao cliente pode consultar ou modificar tabelas acadêmicas via PostgREST.
REVOKE ALL ON TABLE public.usuarios FROM anon, authenticated;
REVOKE ALL ON TABLE public.vagas_orientacao FROM anon, authenticated;
REVOKE ALL ON TABLE public.projetos_tca FROM anon, authenticated;
REVOKE ALL ON TABLE public.historico_versoes FROM anon, authenticated;
REVOKE ALL ON TABLE public.avaliacoes_banca FROM anon, authenticated;
REVOKE ALL ON TABLE public.periodos_letivos FROM anon, authenticated;
REVOKE ALL ON TABLE public.eventos_auditoria FROM anon, authenticated;

-- RPCs de domínio também deixam de ser chamáveis diretamente pelo navegador.
REVOKE ALL ON FUNCTION public.fn_inscrever_aluno(UUID, TEXT) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.inscrever_aluno_atomico(UUID, UUID, TEXT) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_get_minha_funcao() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inscrever_aluno_atomico(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_get_minha_funcao() TO service_role;

-- Evita que tabelas ou funções futuras sejam publicadas por permissões padrão.
-- O efeito vale para objetos criados futuramente pelo papel que aplica a migração.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;

COMMENT ON SCHEMA public IS
    'Dados do domínio SGTCA: acesso externo somente pela API. RLS permanece como defesa adicional.';

COMMIT;
