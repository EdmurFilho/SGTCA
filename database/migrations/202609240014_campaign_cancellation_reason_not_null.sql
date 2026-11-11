-- Reforça no armazenamento que toda inscrição cancelada possui justificativa.
-- A verificação anterior de comprimento pode resultar em NULL quando o motivo é
-- NULL; em CHECK, esse resultado não rejeita a linha.

ALTER TABLE sgtca.inscricoes_campanhas
  ADD CONSTRAINT chk_inscricao_cancelada_motivo_presente
  CHECK (estado <> 'cancelada' OR motivo_cancelamento IS NOT NULL)
  NOT VALID;

ALTER TABLE sgtca.inscricoes_campanhas
  VALIDATE CONSTRAINT chk_inscricao_cancelada_motivo_presente;

