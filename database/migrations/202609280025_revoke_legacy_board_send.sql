-- O envio antigo alterava o estado sem associar uma versão congelada.
-- A API usa sgtca.enviar_banca_com_versao desde a migração 024.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.enviar_projeto_banca(uuid,uuid)') IS NULL
     OR to_regprocedure('sgtca.enviar_banca_com_versao(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'BASELINE_AUSENTE: migração da banca não aplicada';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.enviar_projeto_banca(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, sgtca_api;

COMMIT;
