-- F1-D (plano METIS 1.9): planilha de inscrições da campanha, UMA LINHA POR INSCRIÇÃO, para a coordenação conferir
-- depois do fechamento quem se inscreveu, com quem e quando. Somente leitura; não altera a 065 nem os relatórios atuais.
--
-- Autorização: a MESMA dos relatórios de campanha da 065 (_exigir_gestao_campanha_065: ator do token, campanha não
-- legada, "campanhas.gerenciar" no escopo ciclo/campanha). Nenhuma permissão nova.
-- Auditoria: o MESMO evento da 065 ("relatorio.inscricoes_consultado", recurso = campanha), com metadados
-- {"relatorio":"lista"} para distinguir da consulta de vagas. Nenhum dado das linhas vai para o evento.
-- Privacidade: só o que a coordenação já vê em outras telas (nome do aluno, turma, nome de exibição do orientador,
-- etapa, horários e estado). O motivo do cancelamento é texto livre: só sai para quem também tem "campanhas.intervir"
-- na campanha (a permissão que hoje já mostra a justificativa em listar_arquivamentos_campanha); para os demais,
-- sai NULL com "motivo_restrito": true. Escapar o texto é papel da tela/exportação (textContent, CSV e .xlsx).
-- Teto: 1000 linhas por consulta, o mesmo teto da lista "sem inscrição" da 065; "total" e "truncado" avisam a tela.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca._exigir_gestao_campanha_065(uuid,boolean)') IS NULL
  OR to_regprocedure('sgtca._possui_permissao(uuid,text,text[],uuid[])') IS NULL
  OR to_regclass('sgtca.arquivamentos_projeto') IS NULL
  OR to_regclass('sgtca.uq_inscricao_campanha_aluno_confirmada_058') IS NULL THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

CREATE FUNCTION sgtca.relatorio_inscricoes_lista_campanha(p_id_campanha uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 c_teto CONSTANT integer := 1000;
 c_fuso CONSTANT text := 'America/Sao_Paulo';
 c_formato CONSTANT text := 'DD/MM/YYYY HH24:MI:SS';
 v_c sgtca.campanhas_academicas; v_ator uuid; v_motivo boolean; v_resumo jsonb; v_linhas jsonb;
BEGIN
 -- Mesma porta da 065: nega campanha nula, inexistente, legada ou sem "campanhas.gerenciar" (inclui NULL → negado).
 v_c := sgtca._exigir_gestao_campanha_065(p_id_campanha,false);
 v_ator := sgtca.exigir_ator();
 v_motivo := sgtca._possui_permissao(v_ator,'campanhas.intervir',ARRAY['ciclo','campanha'],ARRAY[v_c.id_ciclo,v_c.id]) IS TRUE;

 -- Contagens sobre TODAS as inscrições da campanha (não só as que cabem no teto).
 SELECT jsonb_build_object('total',count(*),
   'confirmadas',count(*) FILTER (WHERE i.estado='confirmada'),
   'canceladas',count(*) FILTER (WHERE i.estado='cancelada'))
  INTO v_resumo FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha;

 WITH todas AS (
  -- Ordem de chegada: horário da confirmação com a precisão do banco (microssegundos); empate exato → id da
  -- inscrição (imutável), mesmo critério da tela de gestão da campanha (009). Canceladas mantêm a sua posição.
  SELECT i.id,i.id_aluno,i.id_oferta,i.estado,i.confirmada_em,i.cancelada_em,i.motivo_cancelamento,
   row_number() OVER (ORDER BY i.confirmada_em,i.id) AS ordem
  FROM sgtca.inscricoes_campanhas i WHERE i.id_campanha=p_id_campanha),
 lin AS (SELECT * FROM todas ORDER BY ordem LIMIT c_teto)
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
   'ordem',lin.ordem,
   'confirmada_em',lin.confirmada_em,
   -- Texto já no horário de Brasília: a tela e a planilha não dependem do fuso do computador de quem abre.
   'confirmada_em_local',to_char(lin.confirmada_em AT TIME ZONE c_fuso,c_formato),
   'aluno',u.nome,
   'turma',vt.nome,
   'orientador',o.nome_professor_exibicao,
   'etapa',e.nome,
   'estado',lin.estado,
   'cancelada_em',lin.cancelada_em,
   'cancelada_em_local',to_char(lin.cancelada_em AT TIME ZONE c_fuso,c_formato),
   'motivo_cancelamento',CASE WHEN v_motivo THEN lin.motivo_cancelamento END,
   'motivo_restrito',(lin.estado='cancelada' AND NOT v_motivo),
   -- Reinscrição pela coordenação (058): "projeto_novo" cria outra inscrição; aponta a posição da cancelada.
   'substitui_ordem',(SELECT t.ordem FROM sgtca.arquivamentos_projeto a JOIN todas t ON t.id=a.id_inscricao
     WHERE a.acao='nova_inscricao' AND a.id_inscricao_nova=lin.id ORDER BY a.registrado_em DESC,a.id LIMIT 1),
   -- "mesmo_projeto" reativa a própria inscrição (o horário da confirmação original é mantido).
   'reativada_em_local',(SELECT to_char(max(a.registrado_em) AT TIME ZONE c_fuso,c_formato) FROM sgtca.arquivamentos_projeto a
     WHERE a.acao='reativacao' AND a.id_inscricao=lin.id))
   ORDER BY lin.ordem),'[]'::jsonb)
  INTO v_linhas
 FROM lin
  JOIN public.usuarios u ON u.id=lin.id_aluno
  JOIN sgtca.ofertas_orientacao o ON o.id=lin.id_oferta
  JOIN sgtca.etapas_academicas e ON e.id=o.id_etapa
  -- Turma: vínculo com turma elegível na campanha vigente no momento da confirmação (mesma regra da 009).
  LEFT JOIN LATERAL (
   SELECT t.nome FROM sgtca.vinculos_alunos_turmas vat
    JOIN sgtca.elegibilidades_campanhas ec ON ec.id_turma=vat.id_turma AND ec.id_campanha=p_id_campanha
    JOIN sgtca.turmas_academicas t ON t.id=vat.id_turma
   WHERE vat.id_aluno=lin.id_aluno AND vat.inicio_em<=lin.confirmada_em AND (vat.fim_em IS NULL OR vat.fim_em>lin.confirmada_em)
   ORDER BY vat.inicio_em DESC,vat.id LIMIT 1) vt ON true;

 PERFORM sgtca._registrar_evento(v_ator,'relatorio.inscricoes_consultado','campanha',p_id_campanha,'{"relatorio":"lista"}'::jsonb);
 RETURN jsonb_build_object(
  'campanha',jsonb_build_object('id',v_c.id,'codigo',v_c.codigo,'nome',v_c.nome,'estado',v_c.estado,
    'abre_em',v_c.abre_em,'encerra_em',v_c.encerra_em),
  'gerado_em',clock_timestamp(),
  'gerado_em_local',to_char(clock_timestamp() AT TIME ZONE c_fuso,c_formato),
  'fuso',c_fuso,
  'resumo',v_resumo,
  'inscricoes',v_linhas,
  'teto',c_teto,
  'truncado',(v_resumo->>'total')::bigint>c_teto);
END $$;

ALTER FUNCTION sgtca.relatorio_inscricoes_lista_campanha(uuid) OWNER TO sgtca_owner;
REVOKE ALL ON FUNCTION sgtca.relatorio_inscricoes_lista_campanha(uuid)
 FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance;
GRANT EXECUTE ON FUNCTION sgtca.relatorio_inscricoes_lista_campanha(uuid) TO sgtca_api;
COMMIT;
