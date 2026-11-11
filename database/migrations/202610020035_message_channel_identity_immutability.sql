-- M01/P1: autoria imutável impede retirar mensagem da contagem sem ACK.
-- Incremental sobre 034 aplicada; não altera IDs, mensagens ou recibos existentes.
BEGIN;
CREATE FUNCTION sgtca._proteger_identidade_mensagem_canal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.enviado_por IS DISTINCT FROM OLD.enviado_por
  OR NEW.id_versao IS DISTINCT FROM OLD.id_versao
  OR NEW.requisicao_cliente IS DISTINCT FROM OLD.requisicao_cliente THEN
  RAISE EXCEPTION 'CANAL_MENSAGEM_IMUTAVEL';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._proteger_identidade_mensagem_canal() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._proteger_identidade_mensagem_canal()
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker;
CREATE TRIGGER mensagem_identidade_canal
 BEFORE UPDATE OF enviado_por,id_versao,requisicao_cliente ON public.mensagens_projeto
 FOR EACH ROW EXECUTE FUNCTION sgtca._proteger_identidade_mensagem_canal();
-- Nenhum grant de tabela/policy ampliado. O trigger invoker verifica todos os
-- executores sem depender de papel ou ator configurado. As policies true do
-- owner em contadores/recibos/watermark e privilégios service_role de conteúdo
-- da 034 continuam residuais; isto não entrega privilégio mínimo completo/F02.
COMMIT;
