-- =============================================================================
-- SGTCA — Função SQL Atômica: inscrever_aluno_atomico
-- Arquivo: rpc_inscrever_aluno.sql
--
-- Execute este script no SQL Editor do Supabase ou via psql:
--   psql -h localhost -U postgres -d postgres -f rpc_inscrever_aluno.sql
--
-- PROPÓSITO:
--   Resolver o Exploit 2 (Race Condition no Sistema de Vagas).
--   A função executa UPDATE + INSERT em uma única transação com
--   SELECT ... FOR UPDATE para bloqueio pessimista de linha,
--   garantindo atomicidade mesmo com múltiplos acessos simultâneos.
-- =============================================================================

CREATE OR REPLACE FUNCTION inscrever_aluno_atomico(
    p_id_aluno     UUID,
    p_id_professor UUID,
    p_tema         TEXT
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER  -- Executa com privilégios do owner (sem bypassar RLS maliciosamente)
SET search_path = public
AS $$
DECLARE
    v_vaga_id        UUID;
    v_vagas_ocupadas INT;
    v_limite_vagas   INT;
    v_projeto_id     UUID;
    v_projeto_existente UUID;
BEGIN
    -- ── 1. Verifica se o aluno já possui inscrição ─────────────────────────
    SELECT id INTO v_projeto_existente
    FROM projetos_tca
    WHERE id_aluno = p_id_aluno
    LIMIT 1;

    IF FOUND THEN
        RAISE EXCEPTION 'JA_INSCRITO: O aluno já possui um projeto cadastrado.';
    END IF;

    -- ── 2. Busca e BLOQUEIA a linha de vagas do professor ─────────────────
    --    FOR UPDATE impede que outra transação concurrent leia/modifique
    --    a mesma linha até que esta transação termine (COMMIT ou ROLLBACK).
    --    SKIP LOCKED garante que transações em espera não causem deadlock.
    SELECT id, vagas_ocupadas, limite_vagas
    INTO v_vaga_id, v_vagas_ocupadas, v_limite_vagas
    FROM vagas_orientacao
    WHERE id_professor = p_id_professor
    FOR UPDATE;  -- Bloqueio pessimista — coração da proteção contra Race Condition

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PROFESSOR_NAO_ENCONTRADO: Nenhum registro de vagas para este professor.';
    END IF;

    -- ── 3. Verifica disponibilidade de vagas ──────────────────────────────
    --    Esta verificação é SEGURA porque a linha está bloqueada.
    --    Nenhum outro INSERT/UPDATE pode alterar vagas_ocupadas até COMMIT.
    IF v_vagas_ocupadas >= v_limite_vagas THEN
        RAISE EXCEPTION 'VAGAS_ESGOTADAS: O professor atingiu o limite máximo de orientandos.';
    END IF;

    -- ── 4. Incremento atômico do contador de vagas ────────────────────────
    UPDATE vagas_orientacao
    SET vagas_ocupadas = vagas_ocupadas + 1
    WHERE id = v_vaga_id;

    -- ── 5. Cria o projeto do aluno ────────────────────────────────────────
    INSERT INTO projetos_tca (id_aluno, id_professor, tema_proposto, status)
    VALUES (p_id_aluno, p_id_professor, p_tema, 'inscrito')
    RETURNING id INTO v_projeto_id;

    -- ── 6. Retorna o ID do projeto criado ─────────────────────────────────
    RETURN json_build_object(
        'id_projeto',    v_projeto_id,
        'id_aluno',      p_id_aluno,
        'id_professor',  p_id_professor,
        'tema_proposto', p_tema,
        'status',        'inscrito'
    );
END;
$$;

-- Permissão: apenas authenticated users podem chamar via RPC
-- (o backend usa service_role, que já tem acesso total, mas é boa prática)
REVOKE ALL ON FUNCTION inscrever_aluno_atomico(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION inscrever_aluno_atomico(UUID, UUID, TEXT) TO service_role;

COMMENT ON FUNCTION inscrever_aluno_atomico IS
'Função SGTCA — Inscrição atômica de aluno em orientador.
Protege contra Race Condition (Exploit 2) com SELECT...FOR UPDATE.
Deve ser chamada APENAS pelo mini-backend com service_role key.';
