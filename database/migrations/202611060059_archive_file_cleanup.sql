-- J04: limpeza do armazenamento (bucket acervo-tca) de arquivos do acervo que nunca chegaram a ser aprovados.
-- Remove apenas os estados descartado, reprovado, falhou e expirado (e reservas "recebendo" vencidas, que viram
-- expirado). Arquivos aprovados e substituídos NÃO são removidos (decisão 06/11: o PDF substituído é guardado), exceto
-- quando o item foi EXCLUÍDO de vez pela coordenação (060): aí todos os PDFs dele entram na limpeza.
-- Mesmo padrão das limpezas existentes: papel sgtca_upload_maintenance por login dedicado, posse com prazo, chave
-- exata vinda do banco (nunca do chamador), remoção confirmada pela ausência antes de concluir. A linha nunca é apagada.
BEGIN;

DO $$ BEGIN
 IF to_regclass('sgtca.arquivos_acervo') IS NULL OR to_regprocedure('sgtca._travar_item_acervo_054(uuid,boolean)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

ALTER TABLE sgtca.arquivos_acervo
 ADD COLUMN limpeza_posse uuid,
 ADD COLUMN limpeza_posse_ate timestamptz,
 ADD COLUMN limpeza_tentativas integer NOT NULL DEFAULT 0 CHECK (limpeza_tentativas BETWEEN 0 AND 20),
 ADD COLUMN removido_em timestamptz,
 ADD CONSTRAINT chk_arquivo_acervo_limpeza CHECK ((limpeza_posse IS NULL)=(limpeza_posse_ate IS NULL)
  AND (removido_em IS NULL OR (limpeza_posse IS NULL AND estado NOT IN ('recebendo','quarentena'))));
CREATE INDEX idx_arquivos_acervo_limpeza ON sgtca.arquivos_acervo(atualizado_em,id) WHERE removido_em IS NULL;

-- Elegível para limpeza: nunca aprovado (com 5 min de margem para reserva vencida) ou de item excluído de vez.
CREATE FUNCTION sgtca._arquivo_acervo_limpavel(a sgtca.arquivos_acervo) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.removido_em IS NULL AND (a.estado IN ('descartado','reprovado','falhou')
  OR (a.estado IN ('expirado','recebendo') AND a.expira_em<=clock_timestamp()-interval '5 minutes')
  OR (a.estado IN ('aprovado','substituido') AND EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id=a.id_item AND i.estado='excluido'))) $$;

-- Arquivo removido do armazenamento não volta a "existir": removido_em é definitivo e só a limpeza o define.
CREATE FUNCTION sgtca._arquivo_acervo_limpeza_guarda() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.removido_em IS NOT NULL AND (NEW.removido_em IS DISTINCT FROM OLD.removido_em OR NEW.limpeza_posse IS NOT NULL) THEN
  RAISE EXCEPTION 'ARQUIVO_ACERVO_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER arquivo_acervo_limpeza_guarda BEFORE UPDATE ON sgtca.arquivos_acervo FOR EACH ROW EXECUTE FUNCTION sgtca._arquivo_acervo_limpeza_guarda();

CREATE FUNCTION sgtca.reivindicar_limpeza_arquivo_acervo()
RETURNS TABLE (id_arquivo uuid, chave text, posse uuid, posse_ate timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_c record; v_a sgtca.arquivos_acervo%ROWTYPE;
BEGIN
 -- Descoberta sem lock. Reserva "recebendo" só depois de 5 minutos do vencimento (envio em curso).
 SELECT a.id,a.id_item INTO v_c FROM sgtca.arquivos_acervo a
  WHERE a.removido_em IS NULL AND a.limpeza_tentativas<20
   AND (a.limpeza_posse_ate IS NULL OR a.limpeza_posse_ate<=clock_timestamp())
   AND sgtca._arquivo_acervo_limpavel(a)
  ORDER BY a.atualizado_em,a.id LIMIT 1;
 IF NOT FOUND THEN RETURN; END IF;
 -- Mesma ordem das demais operações do acervo: advisory e linha do item -> arquivo.
 PERFORM sgtca._travar_item_acervo_054(v_c.id_item,false);
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=v_c.id FOR UPDATE SKIP LOCKED;
 IF NOT FOUND OR (v_a.limpeza_posse_ate IS NOT NULL AND v_a.limpeza_posse_ate>clock_timestamp())
  OR sgtca._arquivo_acervo_limpavel(v_a) IS NOT TRUE THEN RETURN; END IF;
 -- Nunca a chave vigente de item não excluído (defesa redundante).
 IF EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.chave_arquivo_privado=v_a.chave AND i.estado<>'excluido') THEN
  RAISE EXCEPTION 'LIMPEZA_ACERVO_INCONSISTENTE'; END IF;
 UPDATE sgtca.arquivos_acervo a SET limpeza_posse=pg_catalog.gen_random_uuid(),limpeza_posse_ate=clock_timestamp()+interval '2 minutes',
  limpeza_tentativas=a.limpeza_tentativas+1
  WHERE a.id=v_a.id RETURNING a.id,a.chave,a.limpeza_posse,a.limpeza_posse_ate INTO id_arquivo,chave,posse,posse_ate;
 INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
 VALUES('sistema','sgtca_upload_maintenance','acervo.limpeza_reivindicada','arquivo_acervo',v_a.id,
  pg_catalog.jsonb_build_object('tentativa',v_a.limpeza_tentativas+1,'estado',v_a.estado));
 RETURN NEXT;
END $$;

CREATE FUNCTION sgtca.concluir_limpeza_arquivo_acervo(p_id_arquivo uuid,p_posse uuid,p_removido boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_item uuid; v_a sgtca.arquivos_acervo%ROWTYPE;
BEGIN
 IF p_id_arquivo IS NULL OR p_posse IS NULL OR p_removido IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'LIMPEZA_EVIDENCIA_INVALIDA'; END IF;
 SELECT a.id_item INTO v_item FROM sgtca.arquivos_acervo a WHERE a.id=p_id_arquivo;
 IF NOT FOUND THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
 PERFORM sgtca._travar_item_acervo_054(v_item,false);
 SELECT * INTO v_a FROM sgtca.arquivos_acervo a WHERE a.id=p_id_arquivo FOR UPDATE;
 IF v_a.limpeza_posse IS DISTINCT FROM p_posse OR v_a.limpeza_posse_ate<=clock_timestamp() OR v_a.removido_em IS NOT NULL
  OR (v_a.estado NOT IN ('descartado','reprovado','falhou','expirado')
   AND NOT (v_a.estado IN ('aprovado','substituido') AND EXISTS(SELECT 1 FROM sgtca.itens_acervo i WHERE i.id=v_a.id_item AND i.estado='excluido')))
 THEN RAISE EXCEPTION 'LIMPEZA_POSSE_INVALIDA'; END IF;
 UPDATE sgtca.arquivos_acervo SET limpeza_posse=NULL,limpeza_posse_ate=NULL,removido_em=clock_timestamp() WHERE id=v_a.id;
 INSERT INTO sgtca.eventos_auditoria(ator_tipo,ator_referencia,acao,recurso,id_recurso,metadados)
 VALUES('sistema','sgtca_upload_maintenance','acervo.arquivo_removido_armazenamento','arquivo_acervo',v_a.id,
  pg_catalog.jsonb_build_object('estado',v_a.estado,'id_item',v_a.id_item));
END $$;

DO $$ DECLARE f text; BEGIN
 FOREACH f IN ARRAY ARRAY['sgtca._arquivo_acervo_limpeza_guarda()','sgtca._arquivo_acervo_limpavel(sgtca.arquivos_acervo)','sgtca.reivindicar_limpeza_arquivo_acervo()',
  'sgtca.concluir_limpeza_arquivo_acervo(uuid,uuid,boolean)'] LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION sgtca.reivindicar_limpeza_arquivo_acervo(),sgtca.concluir_limpeza_arquivo_acervo(uuid,uuid,boolean) TO sgtca_upload_maintenance;
COMMIT;
