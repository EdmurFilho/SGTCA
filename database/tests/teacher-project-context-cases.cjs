'use strict';
const assert=require('node:assert/strict');
let state;
const runtime=(h,actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${h.lit(actor)},true); ${sql}; COMMIT;`;
async function cases(h) {
 const {query,denied,lit,test,randomUUID}=h;
 if(!state)throw new Error('Execute teacher-project-context prepare antes da 038.');
 const s=state;
 const rows=sql=>query(sql).split(/\r?\n/).filter(x=>x.startsWith('{')).map(JSON.parse);
 const list=(actor=s.teacher,limit=50,cursor=null)=>runtime(h,actor,`SELECT row_to_json(t) FROM sgtca.listar_projetos_orientados(${limit===null?'NULL':limit},${lit(cursor)}) t`);
 const helper=(actor,permission,project)=>query(`SET ROLE sgtca_owner; SELECT sgtca._possui_permissao_projeto_contextual(${lit(actor)},${lit(permission)},${lit(project)})`);
 const grant=(type,id)=>query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_tipo=${lit(type)},escopo_id=${lit(id)},fim_em=NULL WHERE id_usuario=${lit(s.teacher)}`);
 await test('039: perfil próprio e lista mínima sem e-mail ou identificadores de participantes',()=>{
  assert.deepEqual(rows(runtime(h,s.teacher,'SELECT row_to_json(t) FROM (SELECT * FROM sgtca.consultar_perfil_orientador()) t')),[{nome:'Professor sintético 039'}]);
  const r=rows(list());assert.equal(r.length,4);
  for(const item of r)assert.deepEqual(Object.keys(item),['id_projeto','tema','estado','aluno_nome']);
  assert.deepEqual(r.map(x=>x.id_projeto),[...s.projects].sort());
  assert.equal(rows(list(s.peer)).length,0);
 });
 await test('039: escopos projeto, campanha, ciclo e legado NULL explícito',()=>{
  grant('projeto',s.projects[0]);assert.deepEqual(rows(list()).map(x=>x.id_projeto),[s.projects[0]]);
  for(const [type,id] of [['campanha',s.campaign],['ciclo',s.cycle]]) {
   grant(type,id);assert.deepEqual(rows(list()).map(x=>x.id_projeto),s.projects.slice(0,3).sort());
  }
  grant('campanha',randomUUID());assert.deepEqual(rows(list()),[]);
  grant('global',null);assert.equal(rows(list()).length,4);
  assert.equal(helper(s.teacher,'projeto.orientado.acessar',s.projects[3]),'t');
  assert.equal(helper(s.peer,'projeto.orientado.acessar',s.projects[0]),'f');
  assert.equal(helper(s.teacher,'projeto.proprio.acessar',s.projects[0]),'f');
  assert.equal(helper(s.students[0],'projeto.proprio.acessar',s.projects[0]),'t');
  for(const args of [[null,'projeto.orientado.acessar',s.projects[0]],[s.teacher,null,s.projects[0]],[s.teacher,'permissoes.gerenciar',s.projects[0]],[s.teacher,'projeto.orientado.acessar',null]])assert.equal(helper(...args),'f');
 });
 await test('039: paginação limitada e cursor alheio não amplia autorização',()=>{
  const found=[];let cursor=null;
  for(let i=0;i<5;i++){const page=rows(list(s.teacher,1,cursor));if(!page.length)break;found.push(page[0].id_projeto);cursor=page[0].id_projeto;}
  assert.deepEqual(found,[...s.projects].sort());assert.equal(new Set(found).size,4);
  for(const n of [null,0,-1,51])denied(list(s.teacher,n),/PROJETO_LIMITE_INVALIDO/);
  grant('projeto',s.projects[0]);
  for(const cursor of [s.foreignProject,randomUUID()])assert.ok(rows(list(s.teacher,50,cursor)).every(x=>x.id_projeto===s.projects[0]));
  grant('global',null);
 });
 await test('039: bloqueio prevalece, vigência e capacidade ausente negam',()=>{
  const block=randomUUID();query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(block)},${lit(s.teacher)},'projeto.orientado.acessar','campanha',${lit(s.campaign)},'Bloqueio sintético 039')`);
  assert.deepEqual(rows(list()).map(x=>x.id_projeto),[s.projects[3]]);
  query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id=${lit(block)}; UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.teacher)}`);
  assert.deepEqual(rows(list()),[]);
  assert.equal(rows(runtime(h,s.teacher,'SELECT row_to_json(t) FROM (SELECT * FROM sgtca.consultar_perfil_orientador()) t')).length,1);
  grant('global',null);
  query(`UPDATE sgtca.atribuicoes_funcoes SET funcao_codigo='gestor_permissoes' WHERE id_usuario=${lit(s.teacher)}`);assert.deepEqual(rows(list()),[]);
  query(`UPDATE sgtca.atribuicoes_funcoes SET funcao_codigo='professor_orientador' WHERE id_usuario=${lit(s.teacher)}`);
 });
 await test('039: desativação do aluno preserva histórico autorizado sem nome pessoal',()=>{
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s.students[0])}`);
  assert.equal(rows(list()).find(x=>x.id_projeto===s.projects[0]).aluno_nome,null);
  assert.equal(rows(list()).length,4);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s.students[0])}`);
 });
 await test('039: inativo, ausente, perfil não docente e API-only',()=>{
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s.teacher)}`);
  denied(list(),/SGTCA_ATOR_NAO_AUTORIZADO/);assert.equal(helper(s.teacher,'projeto.orientado.acessar',s.projects[0]),'f');
  denied(runtime(h,s.teacher,'SELECT * FROM sgtca.consultar_perfil_orientador()'),/SGTCA_ATOR_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s.teacher)}`);
  // O domínio legado impede persistir NULL/desconhecido; exigir_ator e o
  // helper mantêm sua allowlist para bases históricas incompatíveis.
  denied(`UPDATE public.usuarios SET funcao=NULL WHERE id=${lit(s.teacher)}`,/not-null constraint/);
  denied(`UPDATE public.usuarios SET funcao='desconhecida' WHERE id=${lit(s.teacher)}`,/invalid input value for enum/);
  denied(list(randomUUID()),/SGTCA_ATOR_NAO_AUTORIZADO/);denied(list(s.students[0]),/PROJETO_NAO_AUTORIZADO/);
  denied(runtime(h,s.students[0],'SELECT * FROM sgtca.consultar_perfil_orientador()'),/PROJETO_NAO_AUTORIZADO/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'])
   for(const call of ['listar_projetos_orientados(20,NULL)','consultar_perfil_orientador()',`_possui_permissao_projeto_contextual(${lit(s.teacher)},'projeto.orientado.acessar',${lit(s.projects[0])})`])denied(`SET ROLE ${role};SELECT * FROM sgtca.${call}`,/permission denied/);
  denied(runtime(h,s.teacher,`SELECT sgtca._possui_permissao_projeto_contextual(${lit(s.teacher)},'projeto.orientado.acessar',${lit(s.projects[0])})`),/permission denied/);
  denied('SET ROLE sgtca_api; SELECT id,id_ciclo FROM public.projetos_tca',/permission denied/);
 });
 await test('039: defesa contextual nega contexto parcial e incoerente em falha sintética revertida',()=>{
  for(const value of ['NULL',lit(randomUUID())]) {
   const result=query(`BEGIN; ALTER TABLE public.projetos_tca DISABLE TRIGGER projeto_identidade_038;
    ALTER TABLE public.projetos_tca DROP CONSTRAINT chk_projeto_contexto_038;
    ALTER TABLE public.projetos_tca DROP CONSTRAINT fk_projeto_inscricao_038;
    UPDATE public.projetos_tca SET id_ciclo=${value} WHERE id=${lit(s.projects[0])};
    SET LOCAL ROLE sgtca_owner;
    SELECT sgtca._possui_permissao_projeto_contextual(${lit(s.teacher)},'projeto.orientado.acessar',${lit(s.projects[0])}); ROLLBACK`);
   assert.ok(result.split(/\r?\n/).includes('f'));
  }
  assert.equal(helper(s.teacher,'projeto.orientado.acessar',s.projects[0]),'t');
 });
 if(h.race)await test('039: revogação após espera de autorização elimina linhas',async()=>{
  const result=await h.race(`SELECT pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||${lit(s.teacher)},0)); UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.teacher)}`,list(),null);
  assert.ok(!result.second.out.split(/\r?\n/).some(x=>x.startsWith('{')));
  assert.deepEqual(rows(list()),[]);grant('global',null);
 });
 if(h.race)await test('039: expiração durante espera pelo nome do aluno é revalidada antes da resposta',async()=>{
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '1 second' WHERE id_usuario=${lit(s.teacher)}`);
  const result=await h.race(`SELECT id FROM public.usuarios WHERE id=${lit(s.students[0])} FOR UPDATE`,list(),null);
  assert.ok(!result.second.out.split(/\r?\n/).some(x=>x.startsWith('{')));grant('global',null);
 });
 if(h.race)await test('039: primeira concessão expirada após espera não trunca próxima página vigente',async()=>{
  const ordered=[...s.projects].sort(),first=ordered[0],second=ordered[1];
  const firstStudent=s.students[s.projects.indexOf(first)];
  const extra=randomUUID();
  grant('projeto',first);
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()+interval '1 second' WHERE id_usuario=${lit(s.teacher)};
   INSERT INTO sgtca.atribuicoes_funcoes(id,id_usuario,funcao_codigo,escopo_tipo,escopo_id,motivo_concessao) VALUES(${lit(extra)},${lit(s.teacher)},'professor_orientador','projeto',${lit(second)},'Concessão de paginação sintética')`);
  try {
   const result=await h.race(`SELECT id FROM public.usuarios WHERE id=${lit(firstStudent)} FOR UPDATE`,list(s.teacher,1),null);
   const returned=result.second.out.split(/\r?\n/).filter(x=>x.startsWith('{')).map(JSON.parse);
   assert.deepEqual(returned.map(x=>x.id_projeto),[second]);
   assert.deepEqual(rows(list(s.teacher,1,second)),[]);
  } finally {query(`DELETE FROM sgtca.atribuicoes_funcoes WHERE id=${lit(extra)}`);grant('global',null);}
 });
}
cases.prepare=async function(h){
 const {query,lit,randomUUID}=h;
 const s=state={teacher:randomUUID(),peer:randomUUID(),foreignTeacher:randomUUID(),students:Array.from({length:5},()=>randomUUID()),projects:Array.from({length:4},()=>randomUUID()),foreignProject:randomUUID(),offer:randomUUID()};
 s.campaign=query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
 s.cycle=query(`SELECT id_ciclo FROM sgtca.campanhas_academicas WHERE id=${lit(s.campaign)}`);
 s.stage=query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
 for(const [id,role,name] of [[s.teacher,'professor','Professor sintético 039'],[s.peer,'professor','Outro professor 039'],[s.foreignTeacher,'professor','Professor terceiro 039'],...s.students.map(id=>[id,'aluno','Aluno sintético 039'])]){
  query(`INSERT INTO public.usuarios(id,nome,email,funcao,ativo) VALUES(${lit(id)},${lit(name)},${lit(id+'@example.test')},${lit(role)},true); INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(id)},${lit(role==='professor'?'professor_orientador':'aluno')},'Concessão sintética 039')`);
 }
 query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES(${lit(s.offer)},${lit(s.campaign)},${lit(s.stage)},${lit(s.teacher)},'Professor sintético 039',10,3)`);
 for(let i=0;i<5;i++){
  const project=i<4?s.projects[i]:s.foreignProject;
  query(`INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(project)},${lit(s.students[i])},${lit(s.teacher)},'Tema sintético 039','em_producao')`);
  if(i<3)query(`INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES(${lit(randomUUID())},${lit(s.campaign)},${lit(s.offer)},${lit(s.students[i])},${lit(randomUUID())},${lit(project)})`);
 }
 // O cursor alheio é de um projeto pertencente a outro professor.
 query(`UPDATE public.projetos_tca SET id_professor=${lit(s.foreignTeacher)} WHERE id=${lit(s.foreignProject)}`);
 return s;
};
module.exports=cases;
