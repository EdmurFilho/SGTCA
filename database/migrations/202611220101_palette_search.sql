-- F4-A (plano METIS 4.1): busca de pessoas e trabalhos na paleta de comandos ("Ir para…").
-- Somente leitura. Nenhuma tabela nova, nenhuma permissão nova, nenhum dado novo sai do banco.
--
-- Uma única função, sgtca.buscar_paleta(texto, limite), que junta três grupos. Cada grupo só aparece para quem JÁ vê
-- aquele item na tela correspondente, e a regra é a da própria tela (as funções dela são chamadas aqui, não copiadas):
--   orientando → Orientandos (/teacher): sgtca.listar_projetos_orientados (039), paginada por cursor. Mesma porta da
--                tela (conta ativa de professor; projeto dele, em estado de acompanhamento, com
--                "projeto.orientado.acessar" no contexto do projeto). Nome do aluno só quando a tela o mostra.
--                Casa pelo nome do aluno ou pelo tema.
--   projeto    → Projetos da coordenação (/projects-admin): sgtca._campanhas_projetos_090 (campanhas em que a conta
--                tem "campanhas.gerenciar") e sgtca._projetos_coordenacao_090 (projetos de inscrição confirmada e não
--                arquivados da campanha). Casa pela mesma chave da tela (aluno, orientador e tema, sem acento).
--   conta      → Contas (/accounts): sgtca.listar_contas_091, chamada só quando a conta tem
--                "usuarios.cadastros.gerenciar" (a mesma checagem de _exigir_gestao_contas_066). Casa como a tela
--                (nome ou e-mail). O e-mail sai mascarado (_email_mascarado_082).
-- Quem não tem nenhuma das três (aluno, avaliador de banca, conta sem função) recebe a lista vazia, não um erro: a
-- paleta é de todos. O avaliador de banca não tem grupo porque "Minhas bancas" não mostra o nome do aluno.
--
-- Contra enumeração: texto de 3 a 80 caracteres depois de normalizado, com pelo menos 3 que não sejam espaço
-- (_exigir_texto_busca_082 com mínimo 3 e a conferência sem espaços; a API
-- pode exigir mais, por configuração), limite de 1 a 20 itens por chamada (a API usa o configurado), "mais" só como
-- verdadeiro/falso (nenhuma contagem), e limite de chamadas por conta na API. O resultado é o mínimo para escolher:
-- tipo, id, rótulo, detalhe curto e, no projeto, a campanha (para abrir a tela certa).
-- Não grava auditoria: é leitura de apoio, como as buscas do seletor (082) e as listas das telas.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca.exigir_ator()') IS NULL
  OR to_regprocedure('sgtca._texto_busca_082(text)') IS NULL
  OR to_regprocedure('sgtca._email_mascarado_082(text)') IS NULL
  OR to_regprocedure('sgtca._exigir_texto_busca_082(text,integer)') IS NULL
  OR to_regprocedure('sgtca.listar_projetos_orientados(integer,uuid)') IS NULL
  OR to_regprocedure('sgtca._campanhas_projetos_090(uuid)') IS NULL
  OR to_regprocedure('sgtca._projetos_coordenacao_090(uuid,uuid)') IS NULL
  OR to_regprocedure('sgtca.listar_contas_091(text,text,text,integer,integer)') IS NULL
  OR to_regprocedure('sgtca.buscar_paleta(text,integer)') IS NOT NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.buscar_paleta(p_texto text,p_limite integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_pagina CONSTANT integer := 50;   -- página de listar_projetos_orientados (o máximo que ela aceita)
 c_paginas CONSTANT integer := 40;  -- até 2000 orientandos percorridos; muito acima de qualquer orientador real
 v_q text; v_ator uuid; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false;
 v_vistos uuid[] := ARRAY[]::uuid[]; v_cursor uuid; v_lidos integer; v_pag integer; v_texto text;
 r record; c record; v_conta jsonb;
BEGIN
 IF p_limite IS NULL OR p_limite NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'BUSCA_LIMITE_INVALIDO'; END IF;
 IF p_texto IS NOT NULL AND (char_length(p_texto)>200 OR p_texto ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'BUSCA_TEXTO_INVALIDO'; END IF;
 v_q := sgtca._exigir_texto_busca_082(p_texto,3);
 -- "b r" tem 3 caracteres, mas só 2 letras: espaço não conta para o mínimo.
 IF char_length(replace(v_q,' ',''))<3 THEN RAISE EXCEPTION 'BUSCA_TEXTO_INVALIDO'; END IF;
 v_ator := sgtca.exigir_ator();

 -- 1. Orientandos: a lista da tela do orientador, página a página. A mesma pré-condição dela é conferida antes, para
 --    quem não é orientador não receber o erro da tela (só não tem o grupo).
 IF EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=v_ator AND u.ativo IS TRUE AND u.funcao::text='professor') THEN
  v_cursor := NULL;
  <<paginas>>
  FOR v_pag IN 1..c_paginas LOOP
   v_lidos := 0;
   FOR r IN SELECT * FROM sgtca.listar_projetos_orientados(c_pagina,v_cursor) LOOP
    v_lidos := v_lidos+1; v_cursor := r.id_projeto;
    CONTINUE WHEN strpos(sgtca._texto_busca_082(COALESCE(r.aluno_nome,'')||' '||COALESCE(r.tema,'')),v_q)=0;
    IF v_n>=p_limite THEN v_mais := true; EXIT paginas; END IF;
    v_itens := v_itens||jsonb_build_array(jsonb_build_object('tipo','orientando','id',r.id_projeto,
     'rotulo',COALESCE(r.aluno_nome,'Projeto sem aluno ativo'),
     'detalhe',COALESCE(NULLIF(left(btrim(COALESCE(r.tema,'')),120),''),'Tema ainda não proposto')));
    v_vistos := array_append(v_vistos,r.id_projeto); v_n := v_n+1;
   END LOOP;
   EXIT WHEN v_lidos<c_pagina;
  END LOOP;
 END IF;

 -- 2. Projetos das campanhas que a conta coordena (a tela Projetos, campanha por campanha, na ordem do seletor dela).
 IF NOT v_mais THEN
  <<campanhas>>
  FOR c IN SELECT (e->>'id')::uuid AS id,(e->>'id_ciclo')::uuid AS ciclo,e->>'nome' AS nome
    FROM jsonb_array_elements(sgtca._campanhas_projetos_090(v_ator)) WITH ORDINALITY x(e,n) ORDER BY x.n LOOP
   FOR r IN SELECT b.id,b.aluno,b.orientador,b.tema FROM sgtca._projetos_coordenacao_090(c.id,c.ciclo) b
     WHERE strpos(b.chave,v_q)>0
     ORDER BY starts_with(sgtca._texto_busca_082(b.aluno),v_q) DESC,sgtca._texto_busca_082(b.aluno),b.id LOOP
    CONTINUE WHEN r.id=ANY(v_vistos);
    IF v_n>=p_limite THEN v_mais := true; EXIT campanhas; END IF;
    v_itens := v_itens||jsonb_build_array(jsonb_build_object('tipo','projeto','id',r.id,'rotulo',r.aluno,
     'detalhe',concat_ws(' · ',CASE WHEN r.orientador IS NOT NULL THEN 'Orientação: '||r.orientador END,c.nome),
     'campanha',c.id));
    v_vistos := array_append(v_vistos,r.id); v_n := v_n+1;
   END LOOP;
  END LOOP;
 END IF;

 -- 3. Contas, para quem gerencia cadastros (a tela Contas, com a busca dela: nome ou e-mail).
 IF NOT v_mais AND sgtca._possui_permissao(v_ator,'usuarios.cadastros.gerenciar') IS TRUE THEN
  v_texto := left(regexp_replace(btrim(p_texto),'\s+',' ','g'),120);
  FOR v_conta IN SELECT x.e FROM jsonb_array_elements(
    sgtca.listar_contas_091(v_texto,NULL,NULL,1,p_limite+1)->'contas') WITH ORDINALITY x(e,n) ORDER BY x.n LOOP
   IF v_n>=p_limite THEN v_mais := true; EXIT; END IF;
   v_itens := v_itens||jsonb_build_array(jsonb_build_object('tipo','conta','id',v_conta->>'id','rotulo',v_conta->>'nome',
    'detalhe',concat_ws(' · ',CASE v_conta->>'tipo' WHEN 'aluno' THEN 'Estudante' WHEN 'professor' THEN 'Docente'
      WHEN 'avaliador' THEN 'Avaliação de banca' WHEN 'admin' THEN 'Administração' END,
     CASE WHEN (v_conta->>'ativo')::boolean IS FALSE THEN 'Desativada' END,
     sgtca._email_mascarado_082(v_conta->>'email'))));
   v_n := v_n+1;
  END LOOP;
 END IF;

 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

ALTER FUNCTION sgtca.buscar_paleta(text,integer) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.buscar_paleta(text,integer)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.buscar_paleta(text,integer) TO sgtca_api;
COMMIT;
