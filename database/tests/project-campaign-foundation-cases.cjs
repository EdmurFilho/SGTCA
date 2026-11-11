'use strict';
const assert = require('node:assert/strict');
let state;
const runtime=(h,actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SET LOCAL sgtca.actor_id=${h.lit(actor)}; SET LOCAL sgtca.request_id=${h.lit(h.randomUUID())}; ${sql}; COMMIT;`;
async function cases(h) {
  const {query,denied,lit,test}=h;
  if (!state) throw new Error('Execute prepare(harness) antes da migração 038.');
  const {student,teacher,project,orphan,inscription,campaign,offer,cycle,stage}=state;
  const protectedTables=['public.projetos_tca','sgtca.inscricoes_campanhas','sgtca.ofertas_orientacao',...Object.keys(state.childrenBefore)];
  const snapshot=()=>Object.fromEntries(protectedTables.map(table=>[table,
    query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text FROM ${table} t`)]));
  const afterMigration=snapshot();
  const assertPreserved=()=>assert.deepEqual(snapshot(),afterMigration);
  await test('038: preserva IDs, autoria, contadores e valores legados',()=>{
    assert.equal(query(`SELECT row_to_json(p)::text FROM (SELECT id,id_aluno,id_professor,tema_proposto,status,criado_em,atualizado_em FROM public.projetos_tca WHERE id=${lit(project)}) p`),state.projectBefore);
    assert.equal(query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(offer)}`),state.offerBefore);
    assertPreserved();
    for (const [table,snapshot] of Object.entries(state.childrenBefore))
      assert.equal(query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text FROM ${table} t`),snapshot);
    assert.equal(query(`SELECT id_inscricao_campanha::text||':'||id_ciclo::text||':'||id_etapa::text FROM public.projetos_tca WHERE id=${lit(project)}`),`${inscription}:${cycle}:${stage}`);
    assert.equal(query(`SELECT num_nonnulls(id_inscricao_campanha,id_ciclo,id_etapa) FROM public.projetos_tca WHERE id=${lit(orphan)}`),'0');
  });
  await test('038: gates não consomem vagas nem criam órfãos',()=>{
    denied(runtime(h,student,`SELECT sgtca.inscrever_em_campanha(${lit(state.activeCampaign)},${lit(offer)},${lit(h.randomUUID())})`),/SGTCA_INSCRICAO_EM_TRANSICAO/);
    denied(runtime(h,teacher,`SELECT sgtca.inscrever_em_campanha(${lit(state.activeCampaign)},${lit(offer)},${lit(h.randomUUID())})`),/SGTCA_ACESSO_NEGADO/);
    denied(runtime(h,student,`SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offer)},${lit(h.randomUUID())})`),/SGTCA_CAMPANHA_NAO_ENCONTRADA/);
    denied(`INSERT INTO public.projetos_tca(id_aluno,id_professor,tema_proposto) VALUES(${lit(h.randomUUID())},${lit(teacher)},NULL)`,/SGTCA_WORKSPACE_INDISPONIVEL/);
    denied(`INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id) VALUES(${lit(campaign)},${lit(offer)},${lit(student)},${lit(h.randomUUID())})`,/SGTCA_WORKSPACE_INDISPONIVEL/);
    assert.equal(query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(offer)}`),state.offerBefore);
  });
  await test('038: intervenção com workspace exige autorização antes da recusa',()=>{
    denied(runtime(h,student,`SELECT sgtca.cancelar_inscricao_campanha(${lit(inscription)},'Justificativa sintética')`),/SGTCA_ACESSO_NEGADO/);
    denied(runtime(h,teacher,`SELECT sgtca.cancelar_inscricao_campanha(${lit(inscription)},'Justificativa sintética')`),/SGTCA_WORKSPACE_INDISPONIVEL/);
    denied(runtime(h,teacher,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(inscription)},${lit(h.randomUUID())},'Justificativa sintética')`),/SGTCA_WORKSPACE_INDISPONIVEL/);
    denied(runtime(h,student,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(inscription)},${lit(h.randomUUID())},'Justificativa sintética')`),/SGTCA_ACESSO_NEGADO/);
    denied(`UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=now(),cancelada_por=${lit(teacher)},motivo_cancelamento='Justificativa sintética' WHERE id=${lit(inscription)}`,/SGTCA_WORKSPACE_INDISPONIVEL/);
    assert.equal(query(`SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(inscription)}`),'confirmada');
    assertPreserved();
  });
  await test('038: RPC legada bloqueia antes da alteração de vagas',()=>{
    denied(`SET ROLE service_role; SELECT public.inscrever_aluno_atomico(${lit(student)},${lit(teacher)},'Tema sintético preservado')`,/SGTCA_INSCRICAO_EM_TRANSICAO/);
    assert.equal(query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(offer)}`),state.offerBefore);
    assertPreserved();
  });
  await test('038: intervenção sem workspace preserva validação e cancelamento anteriores',()=>{
    denied(runtime(h,student,`SELECT sgtca.cancelar_inscricao_campanha(${lit(state.unlinkedInscription)},'Justificativa sintética')`),/SGTCA_ACESSO_NEGADO/);
    denied(runtime(h,teacher,`SELECT sgtca.reatribuir_inscricao_campanha(${lit(state.unlinkedInscription)},${lit(h.randomUUID())},'Justificativa sintética')`),/SGTCA_OFERTA_INVALIDA/);
    // O cancelamento deve funcionar sem workspace; ROLLBACK preserva a fotografia
    // para a reaplicação. As verificações ocorrem dentro da mesma transação real.
    query(`BEGIN; SET LOCAL ROLE sgtca_api; SET LOCAL sgtca.actor_id=${lit(teacher)};
      SET LOCAL sgtca.request_id=${lit(h.randomUUID())};
      SELECT sgtca.cancelar_inscricao_campanha(${lit(state.unlinkedInscription)},'Justificativa sintética');
      RESET ROLE;
      DO $$ BEGIN
        IF (SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(state.unlinkedInscription)}) IS DISTINCT FROM 'cancelada'
          OR (SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(offer)}) IS DISTINCT FROM 1
          OR (SELECT cancelada_por FROM sgtca.inscricoes_campanhas WHERE id=${lit(state.unlinkedInscription)}) IS DISTINCT FROM ${lit(teacher)}::uuid
        THEN RAISE EXCEPTION 'TEST_CANCELAMENTO_SEM_WORKSPACE'; END IF;
      END $$; ROLLBACK;`);
    assertPreserved();
  });
  await test('038: identidade e contexto recusam adulteração inclusive NULL',()=>{
    for(const assignment of ['id_ciclo=NULL',`id_etapa=${lit(h.randomUUID())}`,`id_aluno=${lit(h.randomUUID())}`,`id_professor=${lit(h.randomUUID())}`,'id_inscricao_campanha=NULL'])
      denied(`UPDATE public.projetos_tca SET ${assignment} WHERE id=${lit(project)}`,/SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL/);
    for(const assignment of ['id_ciclo=NULL',`id_etapa=${lit(h.randomUUID())}`,`id_professor=${lit(h.randomUUID())}`,`id_aluno=${lit(h.randomUUID())}`])
      denied(`UPDATE sgtca.inscricoes_campanhas SET ${assignment} WHERE id=${lit(inscription)}`,/SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL/);
    denied(`UPDATE sgtca.campanhas_academicas SET id_ciclo=${lit(h.randomUUID())} WHERE id=${lit(campaign)}`,/foreign key/);
    denied(`UPDATE sgtca.ofertas_orientacao SET id_professor=${lit(student)} WHERE id=${lit(offer)}`,/foreign key/);
    assertPreserved();
  });
  await test('038: tema ausente permitido sem texto fictício, conteúdo validado',()=>{
    query(`BEGIN; UPDATE public.projetos_tca SET tema_proposto=NULL WHERE id=${lit(project)}; ROLLBACK;`);
    for(const value of ['','ab',' espaço ', 'x'.repeat(301)]) denied(`UPDATE public.projetos_tca SET tema_proposto=${lit(value)} WHERE id=${lit(project)}`,/check constraint/);
    assert.equal(query(`SELECT tema_proposto FROM public.projetos_tca WHERE id=${lit(project)}`),'Tema sintético preservado');
    assertPreserved();
  });
  await test('038: mantém API-only e helpers privados',()=>{
    for(const role of ['anon','authenticated','sgtca_api']) {
      denied(`SET ROLE ${role}; SELECT * FROM sgtca.inscricoes_campanhas`,/permission denied/);
      denied(`SET ROLE ${role}; SELECT sgtca._inscricao_contexto_038()`,/permission denied/);
    }
    for(const role of ['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) {
      for(const helper of ['_inscricao_contexto_038','_projeto_identidade_038'])
        denied(`SET ROLE ${role}; SELECT sgtca.${helper}()`,/permission denied/);
    }
    assert.equal(query(`SELECT has_function_privilege('sgtca_api','sgtca.inscrever_em_campanha(uuid,uuid,uuid)','EXECUTE')`),'t');
    assert.equal(query(`SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='sgtca._inscricao_contexto_038()'::regprocedure`),'sgtca_owner');
    assertPreserved();
  });
  if (h.foundationMigrationSql) await test('038: reaplicação conserva fotografia e vínculos',()=>{
    query(h.foundationMigrationSql);
    assert.equal(query(`SELECT row_to_json(p)::text FROM (SELECT id,id_aluno,id_professor,tema_proposto,status,criado_em,atualizado_em FROM public.projetos_tca WHERE id=${lit(project)}) p`),state.projectBefore);
    assert.equal(query(`SELECT id_inscricao_campanha FROM public.projetos_tca WHERE id=${lit(project)}`),inscription);
    assert.equal(query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(offer)}`),state.offerBefore);
  });
}
cases.prepare=async function prepare(h) {
  const {query,lit,randomUUID}=h;
  state=Object.fromEntries(['student','teacher','otherStudent','project','orphan','offer','inscription','unlinkedInscription'].map(k=>[k,randomUUID()]));
  state.campaign=query("SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE");
  state.cycle=query(`SELECT id_ciclo FROM sgtca.campanhas_academicas WHERE id=${lit(state.campaign)}`);
  state.stage=query("SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE");
  const s=state;
  s.activeCampaign=randomUUID();
  query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES
    (${lit(s.student)},'Aluno 038',${lit(s.student+'@example.test')},'aluno',true),
    (${lit(s.otherStudent)},'Aluno órfão 038',${lit(s.otherStudent+'@example.test')},'aluno',true),
    (${lit(s.teacher)},'Professor 038',${lit(s.teacher+'@example.test')},'professor',true);
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,escopo_tipo,motivo_concessao) VALUES
    (${lit(s.student)},'aluno','global','Concessão sintética 038'),
    (${lit(s.teacher)},'coordenacao','global','Concessão sintética 038');
    INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome)
    VALUES(${lit(s.activeCampaign)},${lit(s.cycle)},${lit('T038-'+s.activeCampaign.slice(0,8).toUpperCase())},'Campanha sintética 038');
    INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES
    (${lit(s.project)},${lit(s.student)},${lit(s.teacher)},'Tema sintético preservado','inscrito'),
    (${lit(s.orphan)},${lit(s.otherStudent)},${lit(s.teacher)},'Tema fora da fotografia','inscrito');
    INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas)
    VALUES(${lit(s.offer)},${lit(s.campaign)},${lit(s.stage)},${lit(s.teacher)},'Professor 038',5,2);
    INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado)
    VALUES(${lit(s.inscription)},${lit(s.campaign)},${lit(s.offer)},${lit(s.student)},${lit(randomUUID())},${lit(s.project)}),
    (${lit(s.unlinkedInscription)},${lit(s.campaign)},${lit(s.offer)},${lit(s.otherStudent)},${lit(randomUUID())},NULL);`);
  s.projectBefore=query(`SELECT row_to_json(p)::text FROM (SELECT id,id_aluno,id_professor,tema_proposto,status,criado_em,atualizado_em FROM public.projetos_tca WHERE id=${lit(s.project)}) p`);
  s.offerBefore=query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(s.offer)}`);
  s.childrenBefore=Object.fromEntries(['public.versoes_projeto','public.revisoes_versao','public.mensagens_projeto','public.leituras_canal','public.notificacoes','public.vagas_orientacao'].map(table=>[table,
    query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text FROM ${table} t`)]));
  if (h.foundationMigrationSql) {
    // A execução recusada precisa ocorrer em conexão isolada, como denied do
    // runner: o encerramento reverte o BEGIN da migração e a adulteração.
    h.denied(`BEGIN; UPDATE sgtca.inscricoes_campanhas SET id_aluno=${lit(s.teacher)} WHERE id=${lit(s.inscription)}; ${h.foundationMigrationSql}`,/SGTCA_FUNDACAO_CONTEXTUAL_INCONSISTENTE/);
    assert.equal(query(`SELECT id_aluno FROM sgtca.inscricoes_campanhas WHERE id=${lit(s.inscription)}`),s.student);
    assert.equal(query(`SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='projetos_tca' AND column_name='id_inscricao_campanha'`),'0');
  }
  return state;
};
module.exports=cases;
