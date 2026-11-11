'use strict';
const assert=require('node:assert/strict');
module.exports=async function boardCalendarCases({query,denied,lit,test,randomUUID,race}) {
 const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
 const list=(actor,limit=50,cursor=null)=>api(actor,`SELECT row_to_json(a) FROM sgtca.listar_agenda_participante(${limit===null?'NULL':limit},${lit(cursor)}) a;`);
 const rows=(actor,limit=50,cursor=null)=>query(list(actor,limit,cursor)).split(/\r?\n/).filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
 const edit=(f,version=0,day=1)=>api(f.coordinator,`SELECT versao FROM sgtca.configurar_agenda_banca(${lit(f.board)},${version},'2031-10-${String(day).padStart(2,'0')} 13:00:00+00','2031-10-${String(day).padStart(2,'0')} 14:00:00+00','LOCAL PRIVADO','presencial','MOTIVO PRIVADO SINTÉTICO');`);
 function fixture(shared={}) {
  const f=Object.fromEntries(['student','professor','specialist','third','coordinator','outsider','project'].map(k=>[k,randomUUID()]));Object.assign(f,shared);
  for(const [key,role,inst] of [['student','aluno','aluno'],['professor','professor','professor_orientador'],['specialist','avaliador','avaliador'],['third','avaliador','avaliador'],['coordinator','admin','coordenacao'],['outsider','avaliador','avaliador']]) {
   if(shared[key])continue;
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[key])},'NOME PRIVADO',${lit(f[key]+'@example.test')},${lit(role)});
    INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f[key])},${lit(inst)},'Atribuição sintética para teste');`);
  }
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'TEMA PRIVADO','em_producao');`);
  query(api(f.coordinator,`SELECT id FROM sgtca.preparar_banca_projeto(${lit(f.project)},${lit(f.specialist)},${lit(f.third)});`));
  f.board=query(`SELECT id FROM sgtca.bancas_projeto WHERE id_projeto=${lit(f.project)};`);return f;
 }
 query("INSERT INTO sgtca.funcoes_permissoes(funcao_codigo,permissao_codigo) VALUES('coordenacao','banca.gerenciar') ON CONFLICT DO NOTHING;");
 await test('P4/P5 calendário: somente participações próprias sem liberar documento ou dados privados',()=>{
  const f=fixture();query(edit(f));
  for(const actor of [f.student,f.professor,f.specialist,f.third]) {
   const r=rows(actor);assert.equal(r.length,1);assert.equal(r[0].id_banca,f.board);
   assert.deepEqual(Object.keys(r[0]),['id_banca','versao','inicio','fim','local','formato']);
   assert.doesNotMatch(JSON.stringify(r),/TEMA|NOME|MOTIVO|id_versao|rubrica|nota|id_aluno|membros/);
  }
  assert.deepEqual(rows(f.coordinator),[]);assert.deepEqual(rows(f.outsider),[]);
  assert.equal(query(`SELECT leitura_liberada||'|'||avaliacao_liberada FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'false|false');
  query(`UPDATE public.projetos_tca SET status='aprovado' WHERE id=${lit(f.project)};`);
  assert.deepEqual(rows(f.student),[]);
 });
 await test('P4/P5 calendário: concessões contextuais, revogação, vínculo atual e ator inativo',()=>{
  const f=fixture();query(edit(f));
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_tipo='banca',escopo_id=${lit(randomUUID())} WHERE id_usuario=${lit(f.specialist)};`);
  assert.deepEqual(rows(f.specialist),[]);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_id=${lit(f.board)} WHERE id_usuario=${lit(f.specialist)};`);
  assert.equal(rows(f.specialist).length,1);
  query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.coordinator)},motivo_revogacao='Revogação sintética' WHERE id_usuario=${lit(f.specialist)};`);
  assert.deepEqual(rows(f.specialist),[]);
  query(`UPDATE public.projetos_tca SET id_professor=${lit(f.outsider)} WHERE id=${lit(f.project)};`);
  assert.deepEqual(rows(f.professor),[]);assert.deepEqual(rows(f.outsider),[]);
  query(`DELETE FROM sgtca.membros_banca WHERE id_banca=${lit(f.board)} AND id_usuario=${lit(f.third)};`);
  assert.deepEqual(rows(f.third),[]);
  query(`UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),revogada_por=${lit(f.coordinator)},motivo_revogacao='Revogação sintética' WHERE id_usuario=${lit(f.student)};`);
  assert.deepEqual(rows(f.student),[]);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.student)};`);
  denied(list(f.student),/SGTCA_ATOR_NAO_AUTORIZADO/);
 });
 await test('P4/P5 calendário: paginação UUID e limites sob papel real da API',()=>{
  const a=fixture(),b=fixture({specialist:a.specialist}),c=fixture({specialist:a.specialist});
  query(edit(a,0,10));query(edit(b,0,11));query(edit(c,0,12));
  const all=rows(a.specialist);assert.deepEqual(all.map(r=>r.id_banca),[a.board,b.board,c.board].sort());
  const first=rows(a.specialist,1);assert.equal(first.length,1);
  const rest=rows(a.specialist,50,first[0].id_banca);assert.deepEqual(rest,all.slice(1));
  for(const limit of [null,0,51,-1])denied(list(a.specialist,limit),/BANCA_LIMITE_INVALIDO/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker'])
   denied(`SET ROLE ${role}; SELECT * FROM sgtca.listar_agenda_participante(50,NULL);`,/permission denied/);
  denied('SET ROLE sgtca_api; SELECT * FROM sgtca.listar_agenda_participante(50,NULL);',/SGTCA_ATOR_AUSENTE/);
  denied('SET ROLE sgtca_api; SELECT * FROM sgtca.bancas_projeto;',/permission denied/);
  denied("SET ROLE sgtca_api; INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,chave_dedup) VALUES(NULL,'sistema','Indevido','Indevido','ind');",/permission denied/);
 });
 await test('P4/P5 avisos: quatro destinatários únicos, datas UTC mínimas e histórico preservado',()=>{
  const f=fixture();query(edit(f));query(edit(f,1,2));
  const messages=JSON.parse(query(`SELECT json_agg(json_build_object('user',id_usuario,'titulo',titulo,'corpo',corpo,'link',link,'key',chave_dedup) ORDER BY chave_dedup,id_usuario) FROM public.notificacoes WHERE chave_dedup LIKE ${lit(f.board+':agenda:%')};`));
  assert.equal(messages.length,8);
  for(const version of [1,2]) {
   const subset=messages.filter(m=>m.key===f.board+':agenda:'+version);
   assert.equal(subset.length,4);assert.equal(new Set(subset.map(m=>m.user)).size,4);
   assert.deepEqual(subset.map(m=>m.user).sort(),[f.student,f.professor,f.specialist,f.third].sort());
   for(const m of subset) {
    assert.equal(m.link,'/calendar');assert.doesNotMatch(m.corpo,/MOTIVO|LOCAL|TEMA|NOME/);
    assert.match(m.corpo,/UTC.*2031-10-0[12] 13:00:00.*2031-10-0[12] 14:00:00/);
    if(version===2){assert.match(m.corpo,/anterior.*2031-10-01.*Novo.*2031-10-02/);assert.equal(m.titulo,'Apresentação reagendada');}
   }
  }
  query(`UPDATE sgtca.bancas_projeto SET agenda_local='Outro local' WHERE id=${lit(f.board)};`);
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup LIKE ${lit(f.board+':agenda:%')};`),'8');
 });
 await test('P4/P5 avisos: deduplicação e destinatário inativo sem privilégio de leitura do owner',()=>{
  const f=fixture();
  query(`INSERT INTO public.notificacoes(id_usuario,tipo,titulo,corpo,link,chave_dedup) VALUES(${lit(f.student)},'sistema','Sentinela','Aviso sintético','/calendar',${lit(f.board+':agenda:1')});`);
  query(edit(f));assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup=${lit(f.board+':agenda:1')};`),'4');
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.third)};
   UPDATE sgtca.bancas_projeto SET agenda_versao=2 WHERE id=${lit(f.board)};`);
  assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup=${lit(f.board+':agenda:2')};`),'3');
  assert.equal(query("SELECT has_table_privilege('sgtca_owner','public.notificacoes','SELECT')||'|'||has_table_privilege('sgtca_owner','public.notificacoes','UPDATE')||'|'||has_table_privilege('sgtca_owner','public.notificacoes','DELETE');"),'false|false|false');
 });
 await test('P4/P5 avisos: falha de notificação desfaz agenda, avisos e auditoria',()=>{
  const f=fixture();query(edit(f));
  query(`CREATE FUNCTION sgtca.test_calendar_notification_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.chave_dedup=${lit(f.board+':agenda:2')} THEN RAISE EXCEPTION 'NOTIFICATION_CALENDAR_FAIL'; END IF; RETURN NEW; END $$;
   CREATE TRIGGER test_calendar_notification_fail BEFORE INSERT ON public.notificacoes FOR EACH ROW EXECUTE FUNCTION sgtca.test_calendar_notification_fail();`);
  try {
   denied(edit(f,1,3),/NOTIFICATION_CALENDAR_FAIL/);
   assert.equal(query(`SELECT agenda_versao FROM sgtca.bancas_projeto WHERE id=${lit(f.board)};`),'1');
   assert.equal(query(`SELECT count(*) FROM public.notificacoes WHERE chave_dedup LIKE ${lit(f.board+':agenda:%')};`),'4');
   assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.board)} AND acao='banca.agenda_configurada';`),'1');
  } finally {query('DROP TRIGGER test_calendar_notification_fail ON public.notificacoes; DROP FUNCTION sgtca.test_calendar_notification_fail();');}
 });
 await test('P4/P5 calendário: vínculo de orientação revalidado após espera de lock',async()=>{
  const f=fixture();query(edit(f));
  const result=await race(`UPDATE public.projetos_tca SET id_professor=${lit(f.outsider)} WHERE id=${lit(f.project)};`,list(f.professor));
  assert.doesNotMatch(result.second.out,new RegExp(f.board));
 });
};
