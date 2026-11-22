-- F2-A (plano METIS 2.1): buscas por texto para o seletor (.picker) que substitui os campos de identificador.
-- Somente leitura. Nenhuma permissão nova, nenhuma tabela nova, nenhum dado novo sai do banco.
--
-- Cada busca usa a MESMA checagem de permissão da ação que o seletor alimenta:
--   buscar_professores_oferta  → criar_oferta_orientacao (009): "campanhas.gerenciar" (ou "campanhas.intervir" com a
--                                campanha aberta/encerrada/cancelada) em ciclo/campanha; candidato = conta ativa com
--                                "projeto.orientado.acessar" em ciclo/campanha (a mesma regra que a oferta confere).
--   buscar_alunos_ciclo        → vincular_aluno_turma (009): "campanhas.gerenciar" no ciclo; candidato = conta ativa
--                                com "campanhas.inscrever" no ciclo.
--   buscar_projetos_excecao    → iniciar_producao_projeto_excecao (058): "projeto.producao.liberar_excecao" em
--                                ciclo/campanha/projeto; candidato = projeto inscrito, não arquivado, de inscrição
--                                confirmada na campanha e fora do lote já liberado (o que a exceção aceitaria).
--   buscar_ciclos              → criar_campanha (009): "campanhas.gerenciar" no ciclo, conferida ciclo a ciclo.
--   buscar_registros_auditoria → consultar_auditoria (068): "auditoria.consultar" global.
-- Unidade, etapa e turma NÃO estão aqui: a API filtra o catálogo que consultar_catalogo_academico (009) já devolve.
--
-- Resultado mínimo: id, rótulo (nome) e um detalhe para desambiguar (turma, código, e-mail parcialmente mascarado).
-- Teto: 20 itens por busca ("mais": true quando há outros; a tela pede para continuar digitando). Texto de 2 a 80
-- caracteres depois de normalizado (sem acento, minúsculas, espaços simples); o ciclo aceita texto vazio (são poucos).
-- Busca sem acento por translate() fixo: não depende da extensão unaccent nem do idioma do banco.
-- Nada é registrado na auditoria: é leitura de apoio a um formulário (cada tecla geraria um evento); a ação final
-- que o formulário envia continua auditada como antes.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca.exigir_permissao(text,text[],uuid[])') IS NULL
  OR to_regprocedure('sgtca._campanha_estado_efetivo(text,timestamptz,timestamptz,timestamptz)') IS NULL
  OR to_regclass('sgtca.liberacoes_producao_campanha') IS NULL
  OR to_regclass('sgtca.vinculos_alunos_turmas') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- Texto de busca: sem acento, minúsculas, espaços simples. IMMUTABLE e sem dependência de locale.
CREATE FUNCTION sgtca._texto_busca_082(p_texto text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT lower(translate(regexp_replace(btrim(COALESCE(p_texto,'')),'\s+',' ','g'),
  'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñÝýÿ',
  'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNnYyy'))
$$;

-- E-mail parcialmente mascarado: as duas primeiras letras e o domínio ("an***@escola.example").
CREATE FUNCTION sgtca._email_mascarado_082(p_email text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN p_email IS NULL OR strpos(p_email,'@')<2 THEN NULL
  ELSE left(split_part(p_email,'@',1),2)||'***@'||split_part(p_email,'@',2) END
$$;

-- Valida o texto e devolve a forma normalizada. p_minimo 0 só para listas curtas (ciclos).
CREATE FUNCTION sgtca._exigir_texto_busca_082(p_texto text,p_minimo integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text;
BEGIN
 IF p_texto IS NULL AND p_minimo>0 THEN RAISE EXCEPTION 'BUSCA_TEXTO_INVALIDO'; END IF;
 v := sgtca._texto_busca_082(p_texto);
 IF char_length(v) < p_minimo OR char_length(v) > 80 THEN RAISE EXCEPTION 'BUSCA_TEXTO_INVALIDO'; END IF;
 RETURN v;
END $$;

-- Professor para a oferta de orientação.
CREATE FUNCTION sgtca.buscar_professores_oferta(p_id_campanha uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_c sgtca.campanhas_academicas%ROWTYPE; v_aberta boolean; v_itens jsonb := '[]'::jsonb; v_n integer := 0;
 v_mais boolean := false; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 PERFORM sgtca.exigir_ator();
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 -- Mesma porta da criação da oferta (009): com a campanha aberta, encerrada ou cancelada, só quem pode intervir.
 v_aberta := sgtca._campanha_estado_efetivo(v_c.estado,v_c.abre_em,v_c.encerra_em,clock_timestamp()) IN ('aberta','encerrada','cancelada');
 PERFORM sgtca.exigir_permissao(CASE WHEN v_aberta THEN 'campanhas.intervir' ELSE 'campanhas.gerenciar' END,
  ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]);
 FOR r IN SELECT u.id,u.nome,u.email FROM public.usuarios u
   WHERE u.ativo IS TRUE AND strpos(sgtca._texto_busca_082(u.nome),v_q)>0
   ORDER BY starts_with(sgtca._texto_busca_082(u.nome),v_q) DESC,sgtca._texto_busca_082(u.nome),u.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(r.id,'projeto.orientado.acessar',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,'detalhe',sgtca._email_mascarado_082(r.email)));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

-- Aluno para o vínculo com a turma (catálogo do ciclo).
CREATE FUNCTION sgtca.buscar_alunos_ciclo(p_id_ciclo uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false; v_turma text; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 IF p_id_ciclo IS NULL THEN RAISE EXCEPTION 'SGTCA_CICLO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('campanhas.gerenciar',ARRAY['ciclo'],ARRAY[p_id_ciclo]);
 PERFORM 1 FROM sgtca.ciclos_academicos WHERE id=p_id_ciclo AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CICLO_NAO_ENCONTRADO'; END IF;
 FOR r IN SELECT u.id,u.nome,u.email FROM public.usuarios u
   WHERE u.ativo IS TRUE AND strpos(sgtca._texto_busca_082(u.nome),v_q)>0
   ORDER BY starts_with(sgtca._texto_busca_082(u.nome),v_q) DESC,sgtca._texto_busca_082(u.nome),u.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(r.id,'campanhas.inscrever',ARRAY['ciclo'],ARRAY[p_id_ciclo]) IS NOT TRUE;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  -- Turma vigente no ciclo, quando houver (o que a coordenação já vê no catálogo).
  SELECT t.nome INTO v_turma FROM sgtca.vinculos_alunos_turmas v JOIN sgtca.turmas_academicas t ON t.id=v.id_turma
   WHERE v.id_aluno=r.id AND t.id_ciclo=p_id_ciclo AND v.legado IS FALSE AND v.inicio_em<=clock_timestamp()
     AND (v.fim_em IS NULL OR v.fim_em>clock_timestamp())
   ORDER BY v.inicio_em DESC,v.id LIMIT 1;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,
   'detalhe',concat_ws(' · ',COALESCE(v_turma,'Sem turma neste ciclo'),sgtca._email_mascarado_082(r.email))));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

-- Projeto para a exceção individual de início da produção. Busca pelo nome do aluno; devolve também o aluno, para a
-- tela preencher o campo "Aluno do projeto" (a RPC da exceção confere de novo que é o aluno do projeto).
CREATE FUNCTION sgtca.buscar_projetos_excecao(p_id_campanha uuid,p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_ator uuid; v_c sgtca.campanhas_academicas%ROWTYPE; v_lote uuid[]; v_itens jsonb := '[]'::jsonb;
 v_n integer := 0; v_mais boolean := false; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 IF p_id_campanha IS NULL THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_INVALIDA'; END IF;
 v_ator := sgtca.exigir_ator();
 SELECT * INTO v_c FROM sgtca.campanhas_academicas WHERE id=p_id_campanha AND legado IS FALSE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SGTCA_CAMPANHA_NAO_ENCONTRADA'; END IF;
 IF sgtca._possui_permissao(v_ator,'projeto.producao.liberar_excecao',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS NOT TRUE
 THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 SELECT l.projetos INTO v_lote FROM sgtca.liberacoes_producao_campanha l WHERE l.id_campanha=v_c.id;
 -- Sem lote liberado a exceção não se aplica: nada a escolher.
 IF v_lote IS NULL THEN RETURN jsonb_build_object('itens','[]'::jsonb,'mais',false); END IF;
 FOR r IN SELECT p.id,p.id_aluno,a.nome AS aluno,o.nome_professor_exibicao AS orientador
   FROM public.projetos_tca p
   JOIN sgtca.inscricoes_campanhas i ON i.id=p.id_inscricao_campanha AND i.id_campanha=v_c.id AND i.estado='confirmada'
   JOIN sgtca.ofertas_orientacao o ON o.id=i.id_oferta
   JOIN public.usuarios a ON a.id=p.id_aluno
   WHERE p.arquivado_em IS NULL AND p.status::text='inscrito' AND NOT (p.id=ANY(v_lote))
     AND strpos(sgtca._texto_busca_082(a.nome),v_q)>0
   ORDER BY starts_with(sgtca._texto_busca_082(a.nome),v_q) DESC,sgtca._texto_busca_082(a.nome),p.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(v_ator,'projeto.producao.liberar_excecao',ARRAY['ciclo','campanha','projeto'],
   ARRAY[v_c.id_ciclo,v_c.id,r.id]) IS NOT TRUE;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.aluno,
   'detalhe','Orientação: '||r.orientador,'aluno',jsonb_build_object('id',r.id_aluno,'nome',r.aluno)));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

-- Ciclo para a criação de campanha. Só os ciclos em que a conta pode gerenciar campanhas; sem nenhum, acesso negado.
CREATE FUNCTION sgtca.buscar_ciclos(p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_ator uuid; v_pode boolean := false; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,0);
 v_ator := sgtca.exigir_ator();
 FOR r IN SELECT c.id,c.codigo,c.nome,c.inicia_em,c.termina_em FROM sgtca.ciclos_academicos c WHERE c.legado IS FALSE
   ORDER BY c.inicia_em DESC,c.codigo,c.id LOOP
  CONTINUE WHEN sgtca._possui_permissao(v_ator,'campanhas.gerenciar',ARRAY['ciclo'],ARRAY[r.id]) IS NOT TRUE;
  v_pode := true;
  CONTINUE WHEN v_q<>'' AND strpos(sgtca._texto_busca_082(r.codigo||' '||r.nome),v_q)=0;
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.nome,
   'detalhe',r.codigo||' · '||to_char(r.inicia_em,'DD/MM/YYYY')||' a '||to_char(r.termina_em,'DD/MM/YYYY')));
  v_n := v_n + 1;
 END LOOP;
 IF NOT v_pode THEN RAISE EXCEPTION 'SGTCA_ACESSO_NEGADO'; END IF;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

-- Registro para o filtro da auditoria: contas, projetos (pelo nome do aluno) e campanhas, nesta ordem.
CREATE FUNCTION sgtca.buscar_registros_auditoria(p_texto text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 20;
 v_q text; v_itens jsonb := '[]'::jsonb; v_n integer := 0; v_mais boolean := false; r record;
BEGIN
 v_q := sgtca._exigir_texto_busca_082(p_texto,2);
 PERFORM sgtca.exigir_permissao('auditoria.consultar');
 FOR r IN
  SELECT * FROM (
   (SELECT 1 AS grupo,u.id,u.nome AS rotulo,concat_ws(' · ','Conta',sgtca._email_mascarado_082(u.email)) AS detalhe,'conta' AS tipo,
     sgtca._texto_busca_082(u.nome) AS chave
    FROM public.usuarios u WHERE strpos(sgtca._texto_busca_082(u.nome),v_q)>0
    ORDER BY starts_with(sgtca._texto_busca_082(u.nome),v_q) DESC,sgtca._texto_busca_082(u.nome),u.id LIMIT c_teto+1)
   UNION ALL
   (SELECT 2,p.id,'Projeto de '||a.nome,'Projeto · criado em '||to_char(p.criado_em AT TIME ZONE 'America/Sao_Paulo','DD/MM/YYYY'),'projeto',
     sgtca._texto_busca_082(a.nome)
    FROM public.projetos_tca p JOIN public.usuarios a ON a.id=p.id_aluno
    WHERE strpos(sgtca._texto_busca_082(a.nome),v_q)>0
    ORDER BY starts_with(sgtca._texto_busca_082(a.nome),v_q) DESC,sgtca._texto_busca_082(a.nome),p.id LIMIT c_teto+1)
   UNION ALL
   (SELECT 3,c.id,c.nome,'Campanha · '||c.codigo,'campanha',sgtca._texto_busca_082(c.codigo||' '||c.nome)
    FROM sgtca.campanhas_academicas c WHERE strpos(sgtca._texto_busca_082(c.codigo||' '||c.nome),v_q)>0
    ORDER BY c.criada_em DESC,c.id LIMIT c_teto+1)
  ) x ORDER BY x.grupo,starts_with(x.chave,v_q) DESC,x.chave,x.id LOOP
  IF v_n >= c_teto THEN v_mais := true; EXIT; END IF;
  v_itens := v_itens || jsonb_build_array(jsonb_build_object('id',r.id,'rotulo',r.rotulo,'detalhe',r.detalhe,'tipo',r.tipo));
  v_n := v_n + 1;
 END LOOP;
 RETURN jsonb_build_object('itens',v_itens,'mais',v_mais);
END $$;

ALTER FUNCTION sgtca._texto_busca_082(text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._email_mascarado_082(text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca._exigir_texto_busca_082(text,integer) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.buscar_professores_oferta(uuid,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.buscar_alunos_ciclo(uuid,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.buscar_projetos_excecao(uuid,text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.buscar_ciclos(text) OWNER TO sgtca_owner;
ALTER FUNCTION sgtca.buscar_registros_auditoria(text) OWNER TO sgtca_owner;

REVOKE ALL ON FUNCTION sgtca._texto_busca_082(text),sgtca._email_mascarado_082(text),sgtca._exigir_texto_busca_082(text,integer),
 sgtca.buscar_professores_oferta(uuid,text),sgtca.buscar_alunos_ciclo(uuid,text),sgtca.buscar_projetos_excecao(uuid,text),
 sgtca.buscar_ciclos(text),sgtca.buscar_registros_auditoria(text)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.buscar_professores_oferta(uuid,text),sgtca.buscar_alunos_ciclo(uuid,text),
 sgtca.buscar_projetos_excecao(uuid,text),sgtca.buscar_ciclos(text),sgtca.buscar_registros_auditoria(text) TO sgtca_api;
COMMIT;
