-- SGTCA — P1/P6: permite ao dono dedicado bloquear o perfil sem poder alterá-lo.
-- Correção incremental da política criada em 202609110008; a migração anterior
-- permanece imutável para preservar instalações e hashes já registrados.

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.usuarios') IS NULL
       OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgtca_owner') THEN
        RAISE EXCEPTION 'FUNDACAO_PERMISSOES_AUSENTE';
    END IF;
END;
$$;

-- SELECT ... FOR SHARE também consulta as políticas de UPDATE. Uma política
-- permissiva torna a linha visível ao lock; WITH CHECK (false), reforçado pela
-- política restritiva, impede que o mesmo privilégio mínimo altere qualquer linha.
DROP POLICY IF EXISTS sgtca_owner_lock_perfil ON public.usuarios;
CREATE POLICY sgtca_owner_lock_perfil
    ON public.usuarios AS PERMISSIVE FOR UPDATE TO sgtca_owner
    USING (TRUE)
    WITH CHECK (FALSE);

DROP POLICY IF EXISTS sgtca_owner_bloqueio_escrita ON public.usuarios;
CREATE POLICY sgtca_owner_bloqueio_escrita
    ON public.usuarios AS RESTRICTIVE FOR UPDATE TO sgtca_owner
    USING (TRUE)
    WITH CHECK (FALSE);

COMMIT;
