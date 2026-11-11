'use strict';
const assert=require('node:assert/strict');
let state;
const runtime=(h,actor,sql)=>`BEGIN;SET LOCAL ROLE sgtca_api;SELECT set_config('sgtca.actor_id',${h.lit(actor)},true);SELECT set_config('sgtca.request_id',${h.lit(h.randomUUID())},true);${sql};COMMIT;`;
const jsonRows=out=>out.split(/\r?\n/).filter(x=>x.startsWith('{')).map(JSON.parse);
async function cases(h){
 const {query,denied,lit,test,randomUUID}=h,s=state;
 if(!s)throw new Error('project-journey.prepare deve preceder 038.');
 const call=(actor,campaign=s.campaigns[0],offer=s.offers[0],key=randomUUID())=>runtime(h,actor,`SELECT sgtca.inscrever_em_campanha(${lit(campaign)},${lit(offer)},${lit(key)})`);
 const enroll=(...args)=>jsonRows(query(call(...args))).at(-1);
 const own=(actor,project)=>runtime(h,actor,`SELECT row_to_json(t) FROM sgtca.consultar_projeto_proprio(${lit(project)}) t`);
 const count=(table,where)=>query(`SELECT count(*) FROM ${table} WHERE ${where}`);
 await test('041: reconcilia confirmada sem projeto sem consumir outra vaga e preserva legado',()=>{
  assert.equal(query(`SELECT row_to_json(p)::text FROM (SELECT id,id_aluno,id_professor,tema_proposto,status,criado_em,atualizado_em FROM public.projetos_tca WHERE id=${lit(s.legacyProject)}) p`),s.legacyBefore);
  assert.equal(query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(s.offers[0])}`),s.offerBefore);
  const p=jsonRows(query(`SELECT row_to_json(p) FROM public.projetos_tca p WHERE id_inscricao_campanha=${lit(s.backfillInscription)}`));
  assert.equal(p.length,1);assert.equal(p[0].tema_proposto,null);assert.equal(p[0].status,'inscrito');s.backfillProject=p[0].id;
  assert.equal(count('sgtca.eventos_auditoria',`acao='projeto.workspace_reconciliado' AND id_recurso=${lit(s.backfillProject)}`),'1');
  assert.equal(query(`SELECT num_nonnulls(id_inscricao_campanha,id_ciclo,id_etapa) FROM public.projetos_tca WHERE id=${lit(s.orphan)}`),'0');
  for(const [table,before] of Object.entries(s.childrenBefore))assert.equal(query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text FROM ${table} t`),before);
 });
 await test('041: confirmação sem tema cria workspace e replay mantém UUID/ocupação/auditoria',()=>{
  s.key=randomUUID();s.confirmation=enroll(s.students[0],s.campaigns[0],s.offers[0],s.key);
  const result=s.confirmation;assert.equal(result.replay,false);assert.ok(result.id_projeto);assert.ok(result.id_inscricao);
  assert.deepEqual(Object.keys(result).sort(),['id_inscricao','id_oferta','id_projeto','confirmada_em','replay','agora_servidor'].sort());
  const p=jsonRows(query(own(s.students[0],result.id_projeto)))[0];assert.deepEqual(p,{id:result.id_projeto,tema_proposto:null,status:'inscrito',orientador_nome:'Professor jornada J01'});
  const snapshot=query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`);
  const replay=enroll(s.students[0],s.campaigns[0],s.offers[0],s.key);
  assert.equal(replay.replay,true);assert.equal(replay.id_projeto,result.id_projeto);assert.equal(replay.id_inscricao,result.id_inscricao);
  assert.equal(query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`),snapshot);
  assert.equal(count('sgtca.eventos_auditoria',`acao='campanha.inscricao_confirmada' AND id_recurso=${lit(result.id_inscricao)}`),'1');
  const campaign=jsonRows(query(runtime(h,s.students[0],`SELECT sgtca.consultar_campanha(${lit(s.campaigns[0])})`)))[0];assert.equal(campaign.inscricao.id_projeto,result.id_projeto);
 });
 await test('041: replay após encerramento exige mesmo contexto/chave e acesso vigente',()=>{
  query(`UPDATE sgtca.campanhas_academicas SET estado='encerrada' WHERE id=${lit(s.campaigns[0])}`);
  assert.equal(enroll(s.students[0],s.campaigns[0],s.offers[0],s.key).id_projeto,s.confirmation.id_projeto);
  denied(call(s.students[0],s.campaigns[0],s.offers[0]),/SGTCA_INSCRICAO_EXISTENTE/);
  denied(call(s.students[0],s.campaigns[1],s.offers[1],s.key),/SGTCA_INSCRICAO_EXISTENTE/);
  denied(call(s.students[1]),/SGTCA_CAMPANHA_FECHADA/);
  query(`UPDATE sgtca.campanhas_academicas SET estado='aberta' WHERE id=${lit(s.campaigns[0])}`);
  const block=randomUUID();query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(block)},${lit(s.students[0])},'projeto.proprio.acessar','campanha',${lit(s.campaigns[0])},'Bloqueio sintético J01')`);
  denied(call(s.students[0],s.campaigns[0],s.offers[0],s.key),/PROJETO_NAO_AUTORIZADO/);denied(own(s.students[0],s.confirmation.id_projeto),/PROJETO_NAO_AUTORIZADO/);
  query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id=${lit(block)}`);
 });
 await test('041: mesmo aluno/ciclo/etapa entre campanhas conflita; outro ciclo é separado',()=>{
  denied(call(s.students[0],s.campaigns[1],s.offers[1]),/SGTCA_INSCRICAO_EXISTENTE/);
  s.distinct=enroll(s.students[0],s.campaigns[2],s.offers[2]);assert.notEqual(s.distinct.id_projeto,s.confirmation.id_projeto);
  denied(own(s.students[0],null),/PROJETO_CONTEXTO_AMBIGUO/);
  assert.equal(jsonRows(query(own(s.students[0],s.confirmation.id_projeto)))[0].id,s.confirmation.id_projeto);
 });
 await test('040: tema contextual persiste no mesmo projeto; terceiros, inativo, vigência e escopo alheio negam',()=>{
  query(runtime(h,s.students[0],`SELECT * FROM sgtca.alterar_tema_projeto_contextual(${lit(s.confirmation.id_projeto)},'  Tema   da jornada integrada  ')`));
  assert.equal(jsonRows(query(own(s.students[0],s.confirmation.id_projeto)))[0].tema_proposto,'Tema da jornada integrada');
  denied(own(s.students[1],s.confirmation.id_projeto),/PROJETO_NAO_AUTORIZADO/);
  denied(runtime(h,s.students[1],`SELECT * FROM sgtca.alterar_tema_projeto_contextual(${lit(s.confirmation.id_projeto)},'Tema de outro aluno')`),/PROJETO_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s.students[0])}`);denied(own(s.students[0],s.confirmation.id_projeto),/SGTCA_ATOR_NAO_AUTORIZADO/);query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s.students[0])}`);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_tipo='campanha',escopo_id=${lit(s.campaigns[1])} WHERE id_usuario=${lit(s.students[0])}`);denied(own(s.students[0],s.confirmation.id_projeto),/PROJETO_NAO_AUTORIZADO/);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_tipo='global',escopo_id=NULL,fim_em=clock_timestamp() WHERE id_usuario=${lit(s.students[0])}`);denied(own(s.students[0],s.confirmation.id_projeto),/PROJETO_NAO_AUTORIZADO/);
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.students[0])}`);
 });
 await test('041: orientador inativo, oferta ausente, permissão e elegibilidade revogadas não consomem vaga',()=>{
  const before=query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s.teacher)}`);denied(call(s.students[6]),/SGTCA_OFERTA_INVALIDA/);query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s.teacher)}`);
  denied(call(s.students[6],s.campaigns[0],randomUUID()),/SGTCA_OFERTA_INVALIDA/);
  query(`UPDATE sgtca.ofertas_orientacao SET ativa=false WHERE id=${lit(s.offers[0])}`);denied(call(s.students[6]),/SGTCA_OFERTA_INVALIDA/);query(`UPDATE sgtca.ofertas_orientacao SET ativa=true WHERE id=${lit(s.offers[0])}`);
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.students[6])}`);denied(call(s.students[6]),/SGTCA_ACESSO_NEGADO/);query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.students[6])}`);
  query(`UPDATE sgtca.vinculos_alunos_turmas SET fim_em=clock_timestamp() WHERE id_aluno=${lit(s.students[6])}`);denied(call(s.students[6]),/SGTCA_ALUNO_NAO_ELEGIVEL/);query(`UPDATE sgtca.vinculos_alunos_turmas SET fim_em=NULL WHERE id_aluno=${lit(s.students[6])}`);
  assert.equal(query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`),before);
 });
 await test('041: falha de auditoria reverte inscrição, projeto e contador juntos',()=>{
  const before=query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`);
  query(`CREATE FUNCTION public.j01_falhar_evento() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.acao='campanha.inscricao_confirmada' THEN RAISE EXCEPTION 'J01_FALHA_AUDITORIA';END IF;RETURN NEW;END $$;CREATE TRIGGER j01_falhar_evento BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION public.j01_falhar_evento()`);
  try{denied(call(s.students[2]),/J01_FALHA_AUDITORIA/);}finally{query('DROP TRIGGER j01_falhar_evento ON sgtca.eventos_auditoria;DROP FUNCTION public.j01_falhar_evento()');}
  assert.equal(count('public.projetos_tca',`id_aluno=${lit(s.students[2])}`),'0');assert.equal(count('sgtca.inscricoes_campanhas',`id_aluno=${lit(s.students[2])}`),'0');assert.equal(query(`SELECT ocupadas FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`),before);
 });
 await test('041: invariantes de contexto, identidade, workspace obrigatório e privilégios efetivos',()=>{
  denied(`UPDATE public.projetos_tca SET id_ciclo=NULL WHERE id=${lit(s.confirmation.id_projeto)}`,/SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL/);
  denied(`UPDATE sgtca.inscricoes_campanhas SET id_professor=NULL WHERE id=${lit(s.confirmation.id_inscricao)}`,/SGTCA_IDENTIDADE_ACADEMICA_IMUTAVEL/);
  denied(`DELETE FROM public.projetos_tca WHERE id=${lit(s.confirmation.id_projeto)}`,/SGTCA_WORKSPACE_INCONSISTENTE/);
  denied(`INSERT INTO public.projetos_tca(id_aluno,id_professor,tema_proposto) VALUES(${lit(s.students[2])},${lit(s.teacher)},NULL)`,/SGTCA_WORKSPACE_INDISPONIVEL/);
  denied(`BEGIN;SELECT set_config('sgtca.actor_id',${lit(s.students[2])},true);INSERT INTO sgtca.inscricoes_campanhas(id_campanha,id_oferta,id_aluno,requisicao_id,id_ciclo,id_etapa,id_professor) VALUES(${lit(s.campaigns[0])},${lit(s.offers[0])},${lit(s.students[2])},${lit(randomUUID())},${lit(s.cycles[0])},${lit(s.stage)},${lit(s.teacher)});COMMIT`,/SGTCA_WORKSPACE_INCONSISTENTE/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'])denied(`SET ROLE ${role};SELECT * FROM sgtca.consultar_projeto_proprio(${lit(s.confirmation.id_projeto)})`,/permission denied/);
  denied('SET ROLE sgtca_api;SELECT id FROM public.projetos_tca',/permission denied/);
  denied(runtime(h,s.students[0],`SELECT sgtca._bloquear_contexto_projeto_040(${lit(s.confirmation.id_projeto)})`),/permission denied/);
  denied(runtime(h,s.students[0],`SELECT sgtca.cancelar_inscricao_campanha(${lit(s.confirmation.id_inscricao)},'Motivo sintético J01')`),/SGTCA_ACESSO_NEGADO/);
  denied(runtime(h,s.coordinator,`SELECT sgtca.cancelar_inscricao_campanha(${lit(s.confirmation.id_inscricao)},'Motivo sintético J01')`),/SGTCA_WORKSPACE_INDISPONIVEL/);
 });
 await test('040: replay de upload não contorna estado, expiração ou bloqueio contextual',()=>{
  const key=randomUUID(),p=s.confirmation.id_projeto,sha='4'.repeat(64);
  const reserve=()=>runtime(h,s.students[0],`SELECT row_to_json(r) FROM sgtca.reservar_upload_documento(${lit(p)},${lit(key)},'jornada.pdf','application/pdf',100,${lit(sha)}) r`);
  s.uploadKey=key;s.uploadVersion=jsonRows(query(reserve()))[0].id_versao;assert.equal(jsonRows(query(reserve()))[0].id_versao,s.uploadVersion);
  query(`UPDATE sgtca.reservas_upload_documento SET expira_em=clock_timestamp()-interval '1 second' WHERE id_requisicao=${lit(key)}`);denied(reserve(),/RESERVA_EXPIRADA/);
  denied(runtime(h,s.students[0],`SELECT * FROM sgtca.confirmar_upload_documento(${lit(key)})`),/RESERVA_EXPIRADA/);
  query(`UPDATE sgtca.reservas_upload_documento SET expira_em=clock_timestamp()+interval '30 minutes' WHERE id_requisicao=${lit(key)}`);
  // O estado fechado sintético não pode contornar a inspeção em produção.
  // Primeiro comprova a guarda real; depois injeta o estado somente dentro
  // de transação destinada a rollback, restaurando a guarda antes da RPC.
  denied(`UPDATE public.projetos_tca SET status='enviado_banca' WHERE id=${lit(p)}`,/VERSAO_NAO_INSPECIONADA/);
  const protectionSnapshot=()=>query(`SELECT jsonb_build_object(
   'status',(SELECT status FROM public.projetos_tca WHERE id=${lit(p)}),
   'triggers',(SELECT jsonb_agg(jsonb_build_array(tgname,tgenabled) ORDER BY tgname) FROM pg_trigger WHERE tgrelid='public.projetos_tca'::regclass),
   'tables',(SELECT jsonb_agg(jsonb_build_array(oid::text,relacl::text) ORDER BY oid) FROM pg_class WHERE oid IN('public.projetos_tca'::regclass,'sgtca.reservas_upload_documento'::regclass)),
   'columns',(SELECT jsonb_agg(jsonb_build_array(attrelid::text,attnum,attacl::text) ORDER BY attrelid,attnum) FROM pg_attribute WHERE attrelid IN('public.projetos_tca'::regclass,'sgtca.reservas_upload_documento'::regclass) AND attnum>0),
   'functions',(SELECT jsonb_agg(jsonb_build_array(oid::text,proacl::text) ORDER BY oid) FROM pg_proc WHERE oid IN('sgtca.reservar_upload_documento(uuid,uuid,text,text,bigint,text)'::regprocedure,'sgtca.confirmar_upload_documento(uuid)'::regprocedure))
  )::text`);
  const protectedBefore=protectionSnapshot();
  const reserveInsideTransaction=reserve().replace(/^BEGIN;/,'').replace(/COMMIT;$/,'');
  denied(`BEGIN;
   ALTER TABLE public.projetos_tca DISABLE TRIGGER trg_banca_documento_inspecionado;
   UPDATE public.projetos_tca SET status='enviado_banca' WHERE id=${lit(p)};
   SET CONSTRAINTS ALL IMMEDIATE;
   ALTER TABLE public.projetos_tca ENABLE TRIGGER trg_banca_documento_inspecionado;
   ${reserveInsideTransaction};ROLLBACK`,/UPLOAD_BLOQUEADO_PELO_ESTADO/);
  assert.equal(protectionSnapshot(),protectedBefore);
  assert.equal(query(`SELECT status FROM public.projetos_tca WHERE id=${lit(p)}`),'inscrito');
 });
 if(h.race){
  await test('041: duas abas da mesma conta confirmam somente um projeto',async()=>{
   const key=randomUUID(),sql=call(s.students[3],s.campaigns[1],s.offers[1],key);
   const r=await h.race(sql.replace(/^BEGIN;/,'').replace(/COMMIT;$/,''),sql,null);
   const a=jsonRows(r.first.out).at(-1),b=jsonRows(r.second.out).at(-1);assert.equal(a.id_projeto,b.id_projeto);assert.equal(a.replay,false);assert.equal(b.replay,true);
  });
  await test('041: campanhas concorrentes da mesma etapa serializam o aluno',async()=>{
   const first=call(s.students[2],s.campaigns[1],s.offers[1]),second=call(s.students[2]);
   await h.race(first.replace(/^BEGIN;/,'').replace(/COMMIT;$/,''),second,/SGTCA_INSCRICAO_EXISTENTE/);
   assert.equal(count('public.projetos_tca',`id_aluno=${lit(s.students[2])}`),'1');
  });
  await test('041: relógio e vigência são revalidados depois da espera pela oferta',async()=>{
   const holder=`UPDATE sgtca.ofertas_orientacao SET atualizada_em=clock_timestamp() WHERE id=${lit(s.offers[0])}`;
   query(`UPDATE sgtca.campanhas_academicas SET encerra_em=clock_timestamp()+interval '1 second' WHERE id=${lit(s.campaigns[0])}`);
   await h.race(holder,call(s.students[6]),/SGTCA_CAMPANHA_FECHADA/);
   query(`UPDATE sgtca.campanhas_academicas SET encerra_em=clock_timestamp()+interval '1 day' WHERE id=${lit(s.campaigns[0])}`);
   query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '1 second' WHERE id_usuario=${lit(s.students[6])}`);
   await h.race(holder,call(s.students[6]),/SGTCA_ACESSO_NEGADO/);
   query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.students[6])}`);
  });
  await test('041: última vaga entre alunos concorrentes não excede capacidade',async()=>{
   query(`UPDATE sgtca.ofertas_orientacao SET capacidade=ocupadas+1 WHERE id=${lit(s.offers[0])}`);
   const first=call(s.students[4]),second=call(s.students[5]);await h.race(first.replace(/^BEGIN;/,'').replace(/COMMIT;$/,''),second,/SGTCA_VAGAS_ESGOTADAS/);
   assert.equal(query(`SELECT ocupadas=capacidade FROM sgtca.ofertas_orientacao WHERE id=${lit(s.offers[0])}`),'t');
  });
  for(const order of ['tema-primeiro','upload-primeiro'])await test(`040: tema e upload concorrentes ${order} preservam IDs`,async()=>{
   const p=s.confirmation.id_projeto,theme=runtime(h,s.students[0],`SELECT * FROM sgtca.alterar_tema_projeto_contextual(${lit(p)},'Tema preservado na corrida J01')`),upload=runtime(h,s.students[0],`SELECT row_to_json(v) FROM sgtca.confirmar_upload_documento(${lit(s.uploadKey)}) v`);
   const a=order==='tema-primeiro'?theme:upload,b=order==='tema-primeiro'?upload:theme;
   await h.race(a.replace(/^BEGIN;/,'').replace(/COMMIT;$/,''),b,null);
   assert.equal(query(`SELECT id_projeto FROM public.versoes_projeto WHERE id=${lit(s.uploadVersion)}`),p);
  });
 }
}
cases.prepare=async function(h){
 const {query,lit,randomUUID}=h;
 const s=state={teacher:randomUUID(),coordinator:randomUUID(),students:Array.from({length:8},randomUUID),cycles:[randomUUID(),randomUUID()],campaigns:Array.from({length:3},randomUUID),offers:Array.from({length:3},randomUUID),stage:randomUUID(),unit:randomUUID(),classes:[randomUUID(),randomUUID()],legacyStudent:randomUUID(),legacyProject:randomUUID(),orphanStudent:randomUUID(),orphan:randomUUID(),legacyOffer:randomUUID(),legacyInscription:randomUUID(),backfillInscription:randomUUID()};
 s.legacyCampaign=query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');s.legacyStage=query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
 for(const [id,name,role,permission] of [[s.teacher,'Professor jornada J01','professor','professor_orientador'],[s.coordinator,'Coordenação jornada J01','professor','coordenacao'],...[...s.students,s.legacyStudent,s.orphanStudent].map(id=>[id,'Aluno sintético J01','aluno','aluno'])])query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(name)},${lit(id+'@example.test')},${lit(role)},true);INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(permission)},'Concessão sintética J01')`);
 query(`INSERT INTO sgtca.unidades_academicas(id,codigo,nome) VALUES(${lit(s.unit)},${lit(('J01-'+s.unit).toUpperCase())},'Unidade J01');INSERT INTO sgtca.etapas_academicas(id,id_unidade,codigo,nome) VALUES(${lit(s.stage)},${lit(s.unit)},'J01','Etapa J01')`);
 for(let n=0;n<2;n++)query(`INSERT INTO sgtca.ciclos_academicos(id,codigo,nome,inicia_em,termina_em) VALUES(${lit(s.cycles[n])},${lit(('J01-'+s.cycles[n]).toUpperCase())},'Ciclo J01','2026-01-01','2027-12-31');INSERT INTO sgtca.turmas_academicas(id,id_ciclo,id_etapa,codigo,nome) VALUES(${lit(s.classes[n])},${lit(s.cycles[n])},${lit(s.stage)},'J01','Turma J01')`);
 for(let n=0;n<3;n++){const cycle=s.cycles[n===2?1:0],klass=s.classes[n===2?1:0];query(`INSERT INTO sgtca.campanhas_academicas(id,id_ciclo,codigo,nome,estado,abre_em,encerra_em) VALUES(${lit(s.campaigns[n])},${lit(cycle)},${lit('J01-'+n)},'Campanha J01','aberta',clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 day');INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES(${lit(s.offers[n])},${lit(s.campaigns[n])},${lit(s.stage)},${lit(s.teacher)},'Professor jornada J01',20,${n===0?1:0});INSERT INTO sgtca.elegibilidades_campanhas(id_campanha,id_turma) VALUES(${lit(s.campaigns[n])},${lit(klass)})`);}
 for(const student of s.students)for(const klass of s.classes)query(`INSERT INTO sgtca.vinculos_alunos_turmas(id_aluno,id_turma,inicio_em) VALUES(${lit(student)},${lit(klass)},clock_timestamp()-interval '1 day')`);
 query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status,criado_em,atualizado_em) VALUES(${lit(s.legacyProject)},${lit(s.legacyStudent)},${lit(s.teacher)},'Tema histórico da jornada','inscrito','2020-01-02','2020-02-03'),(${lit(s.orphan)},${lit(s.orphanStudent)},${lit(s.teacher)},'Tema órfão preservado J01','inscrito','2020-01-03','2020-02-04');INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES(${lit(s.legacyOffer)},${lit(s.legacyCampaign)},${lit(s.legacyStage)},${lit(s.teacher)},'Professor jornada J01',2,1);INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado,confirmada_em) VALUES(${lit(s.legacyInscription)},${lit(s.legacyCampaign)},${lit(s.legacyOffer)},${lit(s.legacyStudent)},${lit(randomUUID())},${lit(s.legacyProject)},'2020-01-02'),(${lit(s.backfillInscription)},${lit(s.campaigns[0])},${lit(s.offers[0])},${lit(s.students[7])},${lit(randomUUID())},NULL,'2026-01-02')`);
 s.legacyBefore=query(`SELECT row_to_json(p)::text FROM (SELECT id,id_aluno,id_professor,tema_proposto,status,criado_em,atualizado_em FROM public.projetos_tca WHERE id=${lit(s.legacyProject)}) p`);
 s.offerBefore=query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(s.offers[0])}`);
 return s;
};
cases.beforeActivation=async function(h){
 const {query,denied,lit}=h,s=state;
 s.childrenBefore=Object.fromEntries(['public.versoes_projeto','public.revisoes_versao','public.mensagens_projeto','public.notificacoes','public.vagas_orientacao'].map(table=>[table,query(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text FROM ${table} t`)]));
 if(h.activationMigrationSql){
  denied(`BEGIN;UPDATE sgtca.ofertas_orientacao SET ocupadas=ocupadas+1 WHERE id=${lit(s.offers[0])};${h.activationMigrationSql}`,/SGTCA_ATIVACAO_CONTEXTUAL_INCONSISTENTE/);
  assert.equal(query(`SELECT count(*) FROM public.projetos_tca WHERE id_inscricao_campanha=${lit(s.backfillInscription)}`),'0');
  assert.equal(query(`SELECT row_to_json(o)::text FROM sgtca.ofertas_orientacao o WHERE id=${lit(s.offers[0])}`),s.offerBefore);
 }
};
module.exports=cases;
