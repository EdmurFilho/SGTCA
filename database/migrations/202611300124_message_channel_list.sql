BEGIN;

-- 124 (UI-MENSAGENS-2): lista de conversas da pagina de Mensagens.
-- Decisao do dono (30/11): o professor ve todos os orientandos com quem tem canal (como a lista de conversas do Discord);
-- o aluno ve o proprio canal (ou os proprios canais). A barra do topo mostra o tema do trabalho.
--
-- Uma funcao nova, somente leitura: sgtca.listar_canais_mensagens. Nenhuma tabela, coluna, grant de tabela ou evento novo.
-- Nenhuma funcao existente muda (_exigir_canal, modelo_canal_mensagens, listar/confirmar/enviar continuam como estao).
--
-- Regra de acesso: a MESMA do canal. _exigir_canal (corpo vigente da 040) aceita o projeto quando
--  1) ha ator configurado (exigir_ator) e a conta esta ativa;
--  2) o projeto esta em inscrito, em_producao, enviado_banca, aprovado ou ajustes_requeridos;
--  3) funcao aluno e id_aluno = ator (permissao projeto.proprio.acessar) OU funcao professor e id_professor = ator
--     (permissao projeto.orientado.acessar);
--  4) _possui_permissao_projeto_contextual(ator, permissao, projeto) e verdadeira (atribuicao vigente, sem bloqueio,
--     contexto de campanha/ciclo coerente).
-- A lista aplica exatamente esses quatro passos a cada projeto candidato. Qualquer outra funcao (coordenacao, avaliador,
-- admin) recebe lista vazia, porque o canal tambem a recusa. Canal bloqueado (permissao bloqueada, atribuicao encerrada,
-- conta inativa, projeto fora dos estados acima) nao aparece: a regra existente nao tem estado "somente leitura".
-- A lista nao toma os locks de _exigir_canal (advisory e FOR SHARE): ela nao abre o canal nem devolve mensagens inteiras;
-- abrir a conversa continua passando por _exigir_canal.
--
-- Nao lidas: a mesma contagem de listar_mensagens_canal/confirmar_leitura_canal (mensagens da outra pessoa depois do
-- corte do canal, sem recibo com lida_em). A lista NAO grava recibos nem confirma leitura.
-- Ultima mensagem: so um trecho de 80 caracteres (espacos colapsados) e a hora; mensagens anteriores ao corte do canal
-- (troca de orientador, reativacao) nao aparecem, como no historico.
--
-- Pagina: ordem pela ultima mensagem (mais recente primeiro; sem mensagem vai para o fim), desempate pelo id do projeto.
-- Cursor (em, id) do ultimo item. p_id_projeto devolve so aquele canal (se visivel), para a barra do topo da conversa
-- aberta quando ela nao esta na pagina carregada. Limite por chamada: 1 a 50.

DO $$ BEGIN
 IF to_regprocedure('sgtca._exigir_canal(uuid)') IS NULL
  OR to_regprocedure('sgtca._possui_permissao_projeto_contextual(uuid,text,uuid)') IS NULL
  OR to_regprocedure('sgtca._corte_canal_projeto(uuid)') IS NULL
  OR to_regprocedure('sgtca.modelo_canal_mensagens(uuid)') IS NULL
  OR to_regclass('sgtca.recibos_mensagens_canal') IS NULL THEN
  RAISE EXCEPTION 'MIGRACAO_124_PRE_REQUISITO_AUSENTE';
 END IF;
END $$;

CREATE FUNCTION sgtca.listar_canais_mensagens(p_limite integer,p_cursor_em timestamptz DEFAULT NULL,p_cursor_id uuid DEFAULT NULL,p_id_projeto uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid;v_funcao text;v_perm text;v_outra text;v_itens jsonb;v_total integer;v_em timestamptz;v_id uuid;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CANAL_LIMITE_INVALIDO';END IF;
 IF (p_cursor_em IS NULL)<>(p_cursor_id IS NULL) OR (p_id_projeto IS NOT NULL AND p_cursor_id IS NOT NULL) THEN RAISE EXCEPTION 'CANAL_CURSOR_INVALIDO';END IF;
 SELECT u.funcao::text INTO v_funcao FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE;
 v_perm:=CASE v_funcao WHEN 'aluno' THEN 'projeto.proprio.acessar' WHEN 'professor' THEN 'projeto.orientado.acessar' END;
 v_outra:=CASE v_funcao WHEN 'aluno' THEN 'professor' WHEN 'professor' THEN 'aluno' END;
 IF v_perm IS NULL THEN RETURN jsonb_build_object('canais','[]'::jsonb,'proximo_cursor',NULL);END IF;
 WITH visiveis AS(
  SELECT p.id,p.id_aluno,p.id_professor,p.tema_proposto,p.status::text AS estado,sgtca._corte_canal_projeto(p.id) AS corte
  FROM public.projetos_tca p
  WHERE (p_id_projeto IS NULL OR p.id=p_id_projeto)
   AND ((v_funcao='aluno' AND p.id_aluno=v_ator) OR (v_funcao='professor' AND p.id_professor=v_ator))
   AND p.status IS NOT NULL AND p.status::text IN('inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos')
   AND sgtca._possui_permissao_projeto_contextual(v_ator,v_perm,p.id) IS TRUE
 ),ordenados AS(
  SELECT v.*,um.conteudo,um.criado_em,um.enviado_por,COALESCE(um.criado_em,'-infinity'::timestamptz) AS chave
  FROM visiveis v LEFT JOIN LATERAL(
   SELECT m.conteudo,m.criado_em,m.enviado_por FROM public.mensagens_projeto m
   WHERE m.id_projeto=v.id AND m.ordem_canal>v.corte ORDER BY m.ordem_canal DESC LIMIT 1) um ON true
 ),pagina AS(
  SELECT o.*,row_number() OVER(ORDER BY o.chave DESC,o.id) AS n FROM ordenados o
  WHERE p_cursor_em IS NULL OR o.chave<p_cursor_em OR(o.chave=p_cursor_em AND o.id>p_cursor_id)
  ORDER BY o.chave DESC,o.id LIMIT p_limite+1
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
   'projeto',jsonb_build_object('id',x.id,'tema',x.tema_proposto,'estado',x.estado),
   'contraparte',jsonb_build_object('nome',CASE WHEN u.ativo IS TRUE AND u.funcao::text=v_outra THEN u.nome END),
   'ultima_mensagem',CASE WHEN x.criado_em IS NULL THEN NULL ELSE jsonb_build_object(
     'trecho',left(btrim(regexp_replace(x.conteudo,'\s+',' ','g')),80),'em',x.criado_em,'minha',x.enviado_por=v_ator) END,
   'nao_lidas',(SELECT count(*) FROM public.mensagens_projeto m WHERE m.id_projeto=x.id AND m.ordem_canal>x.corte AND m.enviado_por<>v_ator
     AND NOT EXISTS(SELECT 1 FROM sgtca.recibos_mensagens_canal r WHERE r.id_projeto=x.id AND r.id_usuario=v_ator AND r.id_mensagem=m.id AND r.lida_em IS NOT NULL)),
   'estado_canal','aberto') ORDER BY x.n) FILTER(WHERE x.n<=p_limite),'[]'::jsonb),
  count(*),max(x.chave) FILTER(WHERE x.n=p_limite),(array_agg(x.id) FILTER(WHERE x.n=p_limite))[1]
 INTO v_itens,v_total,v_em,v_id
 FROM pagina x LEFT JOIN public.usuarios u ON u.id=CASE WHEN v_funcao='aluno' THEN x.id_professor ELSE x.id_aluno END;
 RETURN jsonb_build_object('canais',v_itens,'proximo_cursor',
  CASE WHEN v_total>p_limite THEN jsonb_build_object('em',v_em,'id',v_id) END);
END $$;
ALTER FUNCTION sgtca.listar_canais_mensagens(integer,timestamptz,uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.listar_canais_mensagens(integer,timestamptz,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.listar_canais_mensagens(integer,timestamptz,uuid,uuid) TO sgtca_api;

COMMIT;
