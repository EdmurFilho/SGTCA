-- F1-G (plano METIS 1.4 e 1.11): acompanhamento das correções pelo aluno e "visto pelo aluno" no parecer.
--
-- O que já existia (044) e NÃO muda: comentários do orientador (sgtca.comentarios_orientacao), com estado da conversa
-- (aberto/respondido/resolvido/reaberto, só o orientador resolve/reabre) e respostas (eventos "resposta", aluno e
-- orientador). A resposta curta do aluno usa esse caminho (salvar_comentario_versao, ação "responder").
--
-- O que é novo aqui, no mínimo:
--  1. sgtca.marcas_correcao_aluno: a marca PESSOAL do aluno em cada correção publicada: 'a_fazer' | 'feito'.
--     Não altera o estado da conversa nem substitui a resolução do orientador. Marcada SÓ pelo aluno dono do projeto.
--  2. sgtca.pareceres_vistos_aluno: carimbo da PRIMEIRA abertura de cada parecer publicado (revisão concluída) pelo
--     aluno dono. Nunca é atualizado: a segunda abertura não grava nada. Outros perfis não gravam.
--  3. Leitura (acompanhamento_correcoes_versao): aluno dono, orientador do projeto e coordenação (mesma permissão dos
--     relatórios de campanha: "campanhas.gerenciar" no ciclo/campanha do projeto). Avaliador e qualquer outro: negado.
--
-- Regras de segurança: identidade só de sgtca.exigir_ator() (o ator vem do token validado pela API); funções
-- SECURITY DEFINER com search_path fixo; tabelas sem grant ao runtime, RLS forçada; negar por padrão (NULL incluído);
-- a escrita reusa sgtca._contexto_comentario (044), que trava o projeto e revalida dono + permissão contextual.
-- Auditoria: "correcao.marca_aluno" (só quando a marca muda), "parecer.visto_pelo_aluno" (só na primeira abertura) e
-- "correcoes.acompanhamento_consultado" (só quando a coordenação lê; aluno e orientador leem sem evento, como hoje).
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._contexto_comentario(uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._possui_permissao_projeto_contextual(uuid,text,uuid)') IS NULL
  OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
  OR to_regclass('sgtca.comentarios_orientacao') IS NULL
  OR to_regclass('public.revisoes_versao') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- 1. Marca do aluno por correção. Uma linha por comentário (o projeto tem um aluno dono).
CREATE TABLE sgtca.marcas_correcao_aluno (
 id_comentario uuid PRIMARY KEY REFERENCES sgtca.comentarios_orientacao(id),
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id),
 estado text NOT NULL CHECK (estado IN ('a_fazer','feito')),
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 2. Primeira abertura de cada parecer publicado. Chave = revisão: um parecer corrigido (nova revisão concluída)
--    é texto novo e ganha carimbo próprio; a versão continua identificável por id_versao.
CREATE TABLE sgtca.pareceres_vistos_aluno (
 id_revisao uuid PRIMARY KEY REFERENCES public.revisoes_versao(id),
 id_versao uuid NOT NULL REFERENCES public.versoes_projeto(id),
 id_aluno uuid NOT NULL REFERENCES public.usuarios(id),
 visto_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX pareceres_vistos_aluno_versao ON sgtca.pareceres_vistos_aluno(id_versao);

ALTER TABLE sgtca.marcas_correcao_aluno OWNER TO sgtca_owner;
ALTER TABLE sgtca.pareceres_vistos_aluno OWNER TO sgtca_owner;
REVOKE ALL ON sgtca.marcas_correcao_aluno,sgtca.pareceres_vistos_aluno
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
ALTER TABLE sgtca.marcas_correcao_aluno ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.marcas_correcao_aluno FORCE ROW LEVEL SECURITY;
ALTER TABLE sgtca.pareceres_vistos_aluno ENABLE ROW LEVEL SECURITY;
ALTER TABLE sgtca.pareceres_vistos_aluno FORCE ROW LEVEL SECURITY;
CREATE POLICY marcas_correcao_owner ON sgtca.marcas_correcao_aluno TO sgtca_owner USING(true) WITH CHECK(true);
CREATE POLICY pareceres_vistos_owner ON sgtca.pareceres_vistos_aluno TO sgtca_owner USING(true) WITH CHECK(true);

-- O carimbo é o registro da primeira abertura: não se reescreve nem se apaga pelo fluxo da aplicação.
CREATE FUNCTION sgtca._preservar_parecer_visto() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'PARECER_VISTO_IMUTAVEL'; END $$;
ALTER FUNCTION sgtca._preservar_parecer_visto() OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._preservar_parecer_visto() FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
CREATE TRIGGER preservar_parecer_visto BEFORE UPDATE ON sgtca.pareceres_vistos_aluno FOR EACH ROW EXECUTE FUNCTION sgtca._preservar_parecer_visto();

-- Quem lê o acompanhamento de um projeto: 'aluno' (dono), 'orientador' (do projeto) ou 'coordenacao'.
-- Negação única (ACOMPANHAMENTO_ACESSO_NEGADO) para projeto inexistente, nulo e sem vínculo: não revela existência.
CREATE FUNCTION sgtca._papel_acompanhamento_076(p_projeto uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; p record; ctx record;
BEGIN
 a:=sgtca.exigir_ator();
 IF p_projeto IS NULL THEN RAISE EXCEPTION 'ACOMPANHAMENTO_ACESSO_NEGADO'; END IF;
 SELECT id,id_aluno,id_professor,id_inscricao_campanha INTO p FROM public.projetos_tca WHERE id=p_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACOMPANHAMENTO_ACESSO_NEGADO'; END IF;
 IF p.id_aluno=a AND sgtca._possui_permissao_projeto_contextual(a,'projeto.proprio.acessar',p_projeto) IS TRUE THEN RETURN 'aluno'; END IF;
 IF p.id_professor=a AND sgtca._possui_permissao_projeto_contextual(a,'projeto.orientado.acessar',p_projeto) IS TRUE THEN RETURN 'orientador'; END IF;
 -- Coordenação: escopo da campanha/ciclo da inscrição do projeto; projeto sem inscrição (legado) só com concessão global.
 SELECT i.id_campanha,c.id_ciclo INTO ctx FROM sgtca.inscricoes_campanhas i JOIN sgtca.campanhas_academicas c ON c.id=i.id_campanha
  WHERE i.id=p.id_inscricao_campanha;
 IF FOUND AND sgtca._possui_permissao(a,'campanhas.gerenciar',ARRAY['ciclo','campanha'],ARRAY[ctx.id_ciclo,ctx.id_campanha]) IS TRUE THEN RETURN 'coordenacao'; END IF;
 IF NOT FOUND AND sgtca._possui_permissao(a,'campanhas.gerenciar',NULL,NULL) IS TRUE THEN RETURN 'coordenacao'; END IF;
 RAISE EXCEPTION 'ACOMPANHAMENTO_ACESSO_NEGADO';
END $$;

-- Leitura: marcas do aluno, respostas recentes (não para a coordenação) e o "visto" do parecer atual da versão.
CREATE FUNCTION sgtca.acompanhamento_correcoes_versao(p_projeto uuid,p_versao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid; papel text; v record; r record; marcas jsonb; visto jsonb;
BEGIN
 papel:=sgtca._papel_acompanhamento_076(p_projeto);
 a:=sgtca.exigir_ator();
 IF p_versao IS NULL THEN RAISE EXCEPTION 'ACOMPANHAMENTO_ACESSO_NEGADO'; END IF;
 SELECT id,id_projeto,numero_versao INTO v FROM public.versoes_projeto WHERE id=p_versao AND id_projeto=p_projeto;
 IF NOT FOUND THEN RAISE EXCEPTION 'ACOMPANHAMENTO_ACESSO_NEGADO'; END IF;
 -- Só correções publicadas (rascunho do orientador nunca aparece aqui). Sem marca = 'a_fazer'.
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id_comentario',c.id,
   'estado',coalesce(m.estado,'a_fazer'),
   'marcado_em',m.atualizado_em,
   'respostas',CASE WHEN papel='coordenacao' THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id',q.id,'texto',q.texto,'criado_em',q.criado_em,'do_aluno',q.id_autor=(SELECT id_aluno FROM public.projetos_tca WHERE id=p_projeto),
      'nome_autor',(SELECT nome FROM public.usuarios WHERE id=q.id_autor)) ORDER BY q.criado_em,q.id)
     FROM (SELECT e.id,e.texto,e.criado_em,e.id_autor FROM sgtca.eventos_comentario e WHERE e.id_comentario=c.id AND e.tipo='resposta'
       ORDER BY e.criado_em DESC,e.id DESC LIMIT 3) q),'[]'::jsonb) END)
  ORDER BY c.publicado_em,c.id),'[]'::jsonb)
 INTO marcas FROM sgtca.comentarios_orientacao c LEFT JOIN sgtca.marcas_correcao_aluno m ON m.id_comentario=c.id
 WHERE c.id_versao=p_versao AND c.publicado_em IS NOT NULL;
 -- Parecer atual = última revisão concluída da versão; o carimbo é o dela.
 SELECT rv.id,rv.numero_revisao INTO r FROM public.revisoes_versao rv WHERE rv.id_versao=p_versao AND rv.concluida IS TRUE
  ORDER BY rv.numero_revisao DESC NULLS LAST,rv.id DESC LIMIT 1;
 IF FOUND THEN
  SELECT jsonb_build_object('numero_revisao',r.numero_revisao,'visto_em',pv.visto_em) INTO visto
   FROM (SELECT 1) x LEFT JOIN sgtca.pareceres_vistos_aluno pv ON pv.id_revisao=r.id;
 END IF;
 IF papel='coordenacao' THEN
  PERFORM sgtca._registrar_evento(a,'correcoes.acompanhamento_consultado','versao_projeto',p_versao,jsonb_build_object('id_projeto',p_projeto));
 END IF;
 RETURN jsonb_build_object('papel',papel,'versao',jsonb_build_object('id',v.id,'id_projeto',v.id_projeto,'numero_versao',v.numero_versao),
  'marcas',marcas,'parecer',visto);
END $$;

-- Escrita da marca: SÓ o aluno dono, só em correção publicada desta versão. Idempotente; audita só quando muda.
CREATE FUNCTION sgtca.marcar_correcao_aluno(p_projeto uuid,p_versao uuid,p_comentario uuid,p_estado text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; a uuid; c sgtca.comentarios_orientacao; m sgtca.marcas_correcao_aluno; anterior text;
BEGIN
 ctx:=sgtca._contexto_comentario(p_projeto,p_versao); -- trava o projeto, revalida dono/orientador + permissão
 a:=(ctx#>>'{ator,id}')::uuid;
 IF ctx#>>'{ator,papel}' IS DISTINCT FROM 'aluno' THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO'; END IF;
 IF p_comentario IS NULL OR p_estado IS NULL OR p_estado NOT IN ('a_fazer','feito') THEN RAISE EXCEPTION 'COMENTARIO_INVALIDO'; END IF;
 SELECT * INTO c FROM sgtca.comentarios_orientacao WHERE id=p_comentario AND id_versao=p_versao AND publicado_em IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'COMENTARIO_NAO_ENCONTRADO'; END IF;
 SELECT * INTO m FROM sgtca.marcas_correcao_aluno WHERE id_comentario=c.id FOR UPDATE;
 anterior:=coalesce(m.estado,'a_fazer');
 IF FOUND THEN
  IF m.estado IS DISTINCT FROM p_estado THEN
   UPDATE sgtca.marcas_correcao_aluno SET estado=p_estado,id_aluno=a,atualizado_em=clock_timestamp() WHERE id_comentario=c.id RETURNING * INTO m;
  END IF;
 ELSE
  INSERT INTO sgtca.marcas_correcao_aluno(id_comentario,id_aluno,estado) VALUES(c.id,a,p_estado) RETURNING * INTO m;
 END IF;
 IF anterior IS DISTINCT FROM p_estado THEN
  PERFORM sgtca._registrar_evento(a,'correcao.marca_aluno','comentario_orientacao',c.id,
   jsonb_build_object('id_versao',p_versao,'estado_anterior',anterior,'estado_novo',p_estado));
 END IF;
 RETURN jsonb_build_object('id_comentario',c.id,'estado',m.estado,'marcado_em',m.atualizado_em);
END $$;

-- "Visto pelo aluno": grava a primeira abertura do parecer atual da versão. Outro perfil: negado (não grava).
-- Sem parecer publicado: nada a registrar (resposta com parecer NULL, sem evento).
CREATE FUNCTION sgtca.registrar_parecer_visto(p_projeto uuid,p_versao uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; a uuid; r record; novo timestamptz; visto timestamptz;
BEGIN
 ctx:=sgtca._contexto_comentario(p_projeto,p_versao);
 a:=(ctx#>>'{ator,id}')::uuid;
 IF ctx#>>'{ator,papel}' IS DISTINCT FROM 'aluno' THEN RAISE EXCEPTION 'COMENTARIO_ACESSO_NEGADO'; END IF;
 SELECT rv.id,rv.numero_revisao INTO r FROM public.revisoes_versao rv WHERE rv.id_versao=p_versao AND rv.concluida IS TRUE
  ORDER BY rv.numero_revisao DESC NULLS LAST,rv.id DESC LIMIT 1;
 IF NOT FOUND THEN RETURN jsonb_build_object('parecer',NULL,'registrado_agora',false); END IF;
 INSERT INTO sgtca.pareceres_vistos_aluno(id_revisao,id_versao,id_aluno) VALUES(r.id,p_versao,a)
  ON CONFLICT (id_revisao) DO NOTHING RETURNING visto_em INTO novo;
 IF novo IS NOT NULL THEN
  PERFORM sgtca._registrar_evento(a,'parecer.visto_pelo_aluno','versao_projeto',p_versao,jsonb_build_object('numero_revisao',r.numero_revisao));
  visto:=novo;
 ELSE
  SELECT visto_em INTO visto FROM sgtca.pareceres_vistos_aluno WHERE id_revisao=r.id;
 END IF;
 RETURN jsonb_build_object('parecer',jsonb_build_object('numero_revisao',r.numero_revisao,'visto_em',visto),'registrado_agora',novo IS NOT NULL);
END $$;

ALTER FUNCTION sgtca._papel_acompanhamento_076(uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.acompanhamento_correcoes_versao(uuid,uuid) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.marcar_correcao_aluno(uuid,uuid,uuid,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.registrar_parecer_visto(uuid,uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca._papel_acompanhamento_076(uuid),sgtca.acompanhamento_correcoes_versao(uuid,uuid),
 sgtca.marcar_correcao_aluno(uuid,uuid,uuid,text),sgtca.registrar_parecer_visto(uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.acompanhamento_correcoes_versao(uuid,uuid),sgtca.marcar_correcao_aluno(uuid,uuid,uuid,text),
 sgtca.registrar_parecer_visto(uuid,uuid) TO sgtca_api;
COMMIT;
