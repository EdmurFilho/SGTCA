-- B2 (§20): consulta da trilha de auditoria por funções autorizadas.
-- Desenho (12/11/2026):
--  * permissão nova auditoria.consultar, só com concessão GLOBAL, só na função nova "auditoria" (separação de funções:
--    o gestor de permissões não a recebe automaticamente). A função só pode ser concedida globalmente e a contas de
--    equipe (tipo admin). Quem tem a função é conta privilegiada (a secretaria não redefine nem desativa);
--  * leitura somente; filtros por período (até 366 dias), prefixo da ação, recurso, id do recurso, e-mail do ator e
--    id da requisição; paginação por cursor (ocorrido_em, id); exportação até 1000 linhas;
--  * TODA chamada é auditada (consulta, página seguinte e exportação), com os filtros e a pessoa investigada, sem os
--    resultados;
--  * eventos antigos guardam justificativas em texto livre (motivo/justificativa): a consulta as substitui por
--    motivo_registrado/justificativa_registrada (o texto continua só nas tabelas de cada domínio).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regprocedure('sgtca._conta_privilegiada_066(uuid)') IS NULL THEN
  RAISE EXCEPTION 'BASELINE_AUSENTE';
 END IF;
END $$;

INSERT INTO sgtca.funcoes_institucionais (codigo, nome, descricao) VALUES
 ('auditoria', 'Auditoria', 'Consulta a trilha de auditoria do sistema, sem acesso ao conteúdo dos trabalhos.')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.permissoes(codigo,descricao) VALUES
 ('auditoria.consultar','Consultar e exportar a trilha de auditoria (somente com concessão global).')
ON CONFLICT (codigo) DO NOTHING;
INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES
 ('auditoria','auditoria.consultar')
ON CONFLICT DO NOTHING;

-- Quem audita é conta privilegiada (mesma regra da 066, com a função nova).
CREATE OR REPLACE FUNCTION sgtca._conta_privilegiada_066(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = p_id AND u.funcao::text = 'admin')
      OR EXISTS (SELECT 1 FROM sgtca.atribuicoes_funcoes a
                  WHERE a.id_usuario = p_id
                    AND a.funcao_codigo IN ('coordenacao','secretaria','gestor_permissoes','administrador_tecnico','auditoria')
                    AND a.revogada_em IS NULL AND COALESCE(a.fim_em, 'infinity'::timestamptz) > clock_timestamp())
$$;

-- A função "auditoria" só existe em concessão global a contas de equipe.
CREATE FUNCTION sgtca._concessao_auditoria_068() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.funcao_codigo = 'auditoria' AND (NEW.escopo_tipo <> 'global'
    OR NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id = NEW.id_usuario AND u.funcao::text = 'admin')) THEN
  RAISE EXCEPTION 'SGTCA_AUDITORIA_SO_EQUIPE_GLOBAL';
 END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION sgtca._concessao_auditoria_068() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._concessao_auditoria_068() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE TRIGGER atribuicoes_auditoria_068 BEFORE INSERT OR UPDATE OF funcao_codigo, escopo_tipo, id_usuario ON sgtca.atribuicoes_funcoes
 FOR EACH ROW EXECUTE FUNCTION sgtca._concessao_auditoria_068();

-- Metadados sem texto livre de justificativa (chaves de primeiro nível).
CREATE FUNCTION sgtca._metadados_auditoria_068(m jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (m - 'motivo' - 'justificativa' - 'motivo_cancelamento' - 'comentario' - 'texto')
  || CASE WHEN m ? 'motivo' OR m ? 'motivo_cancelamento' THEN '{"motivo_registrado":true}'::jsonb ELSE '{}'::jsonb END
  || CASE WHEN m ? 'justificativa' THEN '{"justificativa_registrada":true}'::jsonb ELSE '{}'::jsonb END
  || CASE WHEN m ? 'comentario' OR m ? 'texto' THEN '{"texto_registrado":true}'::jsonb ELSE '{}'::jsonb END
$$;
ALTER FUNCTION sgtca._metadados_auditoria_068(jsonb) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._metadados_auditoria_068(jsonb) FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;

CREATE FUNCTION sgtca.consultar_auditoria(
 p_de timestamptz, p_ate timestamptz, p_acao text, p_recurso text, p_id_recurso uuid, p_email_ator text,
 p_request_id text, p_limite integer, p_cursor_em timestamptz, p_cursor_id uuid, p_exportacao boolean
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_id_ator uuid; v_email text; v_eventos jsonb; v_n integer; v_max integer;
BEGIN
 v_ator := sgtca.exigir_permissao('auditoria.consultar');
 v_max := CASE WHEN p_exportacao THEN 1000 ELSE 100 END;
 IF p_de IS NULL OR p_ate IS NULL OR p_de >= p_ate OR p_ate - p_de > interval '366 days'
  OR p_limite IS NULL OR p_limite NOT BETWEEN 1 AND v_max OR p_exportacao IS NULL
  OR (p_acao IS NOT NULL AND p_acao !~ '^[a-z_]{2,40}(\.[a-z_]{1,60})*\.?$')
  OR (p_recurso IS NOT NULL AND p_recurso !~ '^[a-z_]{2,80}$')
  OR (p_request_id IS NOT NULL AND char_length(p_request_id) NOT BETWEEN 1 AND 100)
  OR ((p_cursor_em IS NULL) <> (p_cursor_id IS NULL)) OR (p_exportacao AND p_cursor_em IS NOT NULL)
  OR (p_cursor_em IS NOT NULL AND (p_cursor_em > p_ate OR p_cursor_em < p_de)) THEN
  RAISE EXCEPTION 'AUDITORIA_FILTRO_INVALIDO';
 END IF;
 IF p_email_ator IS NOT NULL THEN
  v_email := lower(btrim(p_email_ator));
  IF char_length(v_email) NOT BETWEEN 3 AND 254 THEN RAISE EXCEPTION 'AUDITORIA_FILTRO_INVALIDO'; END IF;
  SELECT min(u.id::text)::uuid INTO v_id_ator FROM public.usuarios u WHERE lower(u.email) = v_email;
  IF (SELECT count(*) FROM public.usuarios u WHERE lower(u.email) = v_email) > 1 THEN RAISE EXCEPTION 'AUDITORIA_FILTRO_INVALIDO'; END IF;
 END IF;

 SELECT COALESCE(jsonb_agg(x.obj ORDER BY x.ocorrido_em DESC, x.id DESC), '[]'::jsonb), count(*) INTO v_eventos, v_n FROM (
  SELECT e.id, e.ocorrido_em, jsonb_build_object('id', e.id, 'ocorrido_em', e.ocorrido_em, 'acao', e.acao, 'recurso', e.recurso,
    'id_recurso', e.id_recurso, 'request_id', e.request_id, 'metadados', sgtca._metadados_auditoria_068(e.metadados), 'ator_tipo', e.ator_tipo,
    'ator', CASE WHEN e.ator_tipo = 'usuario' THEN u.nome ELSE e.ator_referencia END,
    'ator_email', CASE WHEN e.ator_tipo = 'usuario' THEN u.email END) AS obj
  FROM sgtca.eventos_auditoria e LEFT JOIN public.usuarios u ON u.id = e.id_ator
  WHERE e.ocorrido_em >= p_de AND e.ocorrido_em < p_ate
    AND (p_acao IS NULL OR e.acao LIKE replace(replace(p_acao, '\', '\\'), '_', '\_') || '%')
    AND (p_recurso IS NULL OR e.recurso = p_recurso)
    AND (p_id_recurso IS NULL OR e.id_recurso = p_id_recurso)
    AND (p_email_ator IS NULL OR e.id_ator = v_id_ator)
    AND (p_request_id IS NULL OR e.request_id = p_request_id)
    AND (p_cursor_em IS NULL OR (e.ocorrido_em, e.id) < (p_cursor_em, p_cursor_id))
  ORDER BY e.ocorrido_em DESC, e.id DESC
  LIMIT p_limite + 1) x;

 IF v_n > p_limite THEN
  -- remove o excedente e devolve o cursor da última linha mantida
  v_eventos := v_eventos - p_limite;
 END IF;

 PERFORM sgtca._registrar_evento(v_ator, CASE WHEN p_exportacao THEN 'auditoria.exportada' WHEN p_cursor_em IS NULL THEN 'auditoria.consultada'
   ELSE 'auditoria.paginada' END, 'auditoria', NULL,
  jsonb_strip_nulls(jsonb_build_object('de', p_de, 'ate', p_ate, 'acao', p_acao, 'recurso', p_recurso, 'id_recurso', p_id_recurso,
    'filtro_ator', p_email_ator IS NOT NULL, 'id_ator_investigado', v_id_ator, 'request_id', p_request_id,
    'cursor', p_cursor_em, 'linhas', LEAST(v_n, p_limite))));

 RETURN jsonb_build_object('eventos', v_eventos,
  'proximo_cursor', CASE WHEN v_n > p_limite THEN jsonb_build_object('em', v_eventos -> (p_limite - 1) ->> 'ocorrido_em', 'id', v_eventos -> (p_limite - 1) ->> 'id') END);
END $$;

ALTER FUNCTION sgtca.consultar_auditoria(timestamptz,timestamptz,text,text,uuid,text,text,integer,timestamptz,uuid,boolean) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.consultar_auditoria(timestamptz,timestamptz,text,text,uuid,text,text,integer,timestamptz,uuid,boolean)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.consultar_auditoria(timestamptz,timestamptz,text,text,uuid,text,text,integer,timestamptz,uuid,boolean) TO sgtca_api;

-- Para o menu: diz só se o ator pode consultar (sem registrar consulta).
CREATE FUNCTION sgtca.pode_consultar_auditoria() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 RETURN sgtca._possui_permissao(sgtca.exigir_ator(), 'auditoria.consultar') IS TRUE;
END $$;
ALTER FUNCTION sgtca.pode_consultar_auditoria() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.pode_consultar_auditoria() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.pode_consultar_auditoria() TO sgtca_api;

CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_ocorrido_id ON sgtca.eventos_auditoria (ocorrido_em DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_acao ON sgtca.eventos_auditoria (acao text_pattern_ops, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_id_recurso ON sgtca.eventos_auditoria (id_recurso, ocorrido_em DESC) WHERE id_recurso IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_eventos_auditoria_request ON sgtca.eventos_auditoria (request_id) WHERE request_id IS NOT NULL;

COMMIT;
