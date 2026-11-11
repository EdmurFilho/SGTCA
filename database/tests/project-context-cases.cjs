'use strict';
const assert=require('node:assert/strict');
module.exports=async function({query,denied,lit,test,randomUUID,race}) {
 const api=(actor,sql)=>`BEGIN; SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${sql} COMMIT;`;
 const list=(f,limit=50,cursor=null)=>api(f.student,`SELECT row_to_json(a) FROM sgtca.listar_projetos_proprios(${limit===null?'NULL':limit},${lit(cursor)}) a;`);
 const resolve=(f,id=f.project)=>api(f.student,`SELECT row_to_json(a) FROM sgtca.resolver_projeto_proprio(${lit(id)}) a;`);
 const edit=(f,theme='Novo tema sintético')=>api(f.student,`SELECT row_to_json(a) FROM sgtca.alterar_tema_projeto_contextual(${lit(f.project)},${lit(theme)}) a;`);
 const rows=sql=>query(sql).split(/\r?\n/).filter(s=>s.startsWith('{')).map(JSON.parse);
 function fixture() {
  const f=Object.fromEntries(['student','professor','peer','project'].map(k=>[k,randomUUID()]));
  for(const [key,role] of [['student','aluno'],['professor','professor'],['peer','aluno']])
   query(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(f[key])},'Nome sintético',${lit(f[key]+'@example.test')},${lit(role)});`);
  query(`INSERT INTO sgtca.atribuicoes_funcoes(id_usuario,funcao_codigo,motivo_concessao) VALUES(${lit(f.student)},'aluno','Concessão sintética');
   INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(f.project)},${lit(f.student)},${lit(f.professor)},'Tema inicial sintético','em_producao');`);return f;
 }
 await test('F03 contexto: descoberta mínima, resolução única e tema auditado',()=>{
  const f=fixture(),r=rows(list(f));assert.equal(r.length,1);
  assert.deepEqual(Object.keys(r[0]),['id_projeto','tema','estado','orientador_nome']);assert.equal(r[0].id_projeto,f.project);
  assert.equal(rows(resolve(f,null))[0].id,f.project);
  const updated=rows(edit(f,'  Novo\n tema\t sintético  '))[0];
  assert.deepEqual(updated,{id:f.project,tema_proposto:'Novo tema sintético',status:'em_producao'});
  assert.equal(query(`SELECT count(*) FROM sgtca.eventos_auditoria WHERE id_recurso=${lit(f.project)} AND acao='projeto.tema_alterado';`),'1');
  assert.deepEqual(rows(list(f,50,f.project)),[]);
 });
 await test('F03 contexto: terceiro, sem concessão, escopo incorreto e bloqueio explícito negados',()=>{
  const f=fixture();denied(resolve({...f,student:f.peer}),/PROJETO_NAO_AUTORIZADO/);
  denied(resolve({...f,student:f.peer},null),/PROJETO_NAO_ENCONTRADO/);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_tipo='projeto',escopo_id=${lit(randomUUID())} WHERE id_usuario=${lit(f.student)};`);
  assert.deepEqual(rows(list(f)),[]);denied(edit(f),/PROJETO_NAO_AUTORIZADO/);
  query(`UPDATE sgtca.atribuicoes_funcoes SET escopo_id=${lit(f.project)} WHERE id_usuario=${lit(f.student)};`);
  assert.equal(rows(list(f)).length,1);
  query(`INSERT INTO sgtca.bloqueios_permissoes(id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(f.student)},'projeto.proprio.acessar','projeto',${lit(f.project)},'Bloqueio sintético');`);
  assert.deepEqual(rows(list(f)),[]);denied(resolve(f),/PROJETO_NAO_AUTORIZADO/);denied(edit(f),/PROJETO_NAO_AUTORIZADO/);
 });
 await test('F03 contexto: perfil inativo, ausente e grants API-only',()=>{
  const f=fixture();query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.student)};`);
  denied(list(f),/SGTCA_ATOR_NAO_AUTORIZADO/);denied(edit(f),/SGTCA_ATOR_NAO_AUTORIZADO/);
  denied(list({...f,student:randomUUID()}),/SGTCA_ATOR_NAO_AUTORIZADO/);
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker'])
   for(const call of ['listar_projetos_proprios(50,NULL)','resolver_projeto_proprio(NULL)',`alterar_tema_projeto_contextual(${lit(f.project)},'Novo tema sintético')`])
    denied(`SET ROLE ${role};SELECT * FROM sgtca.${call};`,/permission denied/);
  denied('SET ROLE sgtca_api;SELECT * FROM public.projetos_tca;',/permission denied/);
  denied(api(f.peer,`UPDATE public.projetos_tca SET tema_proposto='Tema indevido sintético' WHERE id=${lit(f.project)};`),/permission denied/);
 });
 await test('F03 contexto: UPDATE direto do owner exige ator proprietário ativo e permissão',()=>{
  const f=fixture();
  const direct=actor=>`BEGIN; SET LOCAL ROLE sgtca_owner; SELECT set_config('sgtca.actor_id',${lit(actor)},true); UPDATE public.projetos_tca SET tema_proposto='Tema indevido sintético' WHERE id=${lit(f.project)}; COMMIT;`;
  denied(direct(f.peer),/PROJETO_NAO_AUTORIZADO/);
  denied(direct(''),/SGTCA_ATOR/);
  query(`UPDATE public.projetos_tca SET status='ajustes_requeridos' WHERE id=${lit(f.project)};`);
  denied(direct(f.student),/PROJETO_NAO_AUTORIZADO/);
  query(`UPDATE public.projetos_tca SET status='em_producao' WHERE id=${lit(f.project)};`);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(f.student)};`);
  denied(direct(f.student),/SGTCA_ATOR_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(f.student)}; UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(f.student)};`);
  denied(direct(f.student),/PROJETO_NAO_AUTORIZADO/);
  assert.equal(query(`SELECT tema_proposto FROM public.projetos_tca WHERE id=${lit(f.project)};`),'Tema inicial sintético');
 });
 await test('F03 contexto: limites, estados e tamanho do tema preservam dados',()=>{
  const f=fixture();for(const n of [null,0,-1,51])denied(list(f,n),/PROJETO_LIMITE_INVALIDO/);
  const version=randomUUID();query(`INSERT INTO public.versoes_projeto(id,id_projeto,enviado_por,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado) VALUES(${lit(version)},${lit(f.project)},${lit(f.student)},1,'sintetico.pdf','application/pdf',32,${lit('a'.repeat(64))},${lit(f.project+'/'+version+'/original.pdf')},'quarentena');`);
  assert.equal(query(`SELECT estado||'|'||inspecao_estado FROM public.versoes_projeto WHERE id=${lit(version)};`),'quarentena|pendente');
  // Transição administrativa apenas na base sintética; não simula inspeção real.
  query(`UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(version)};`);
  for(const theme of [null,'curto','x'.repeat(301),'tema\x01 inválido'])denied(edit(f,theme),/TEMA_INVALIDO/);
  for(const size of [10,300])assert.equal(rows(edit(f,'x'.repeat(size)))[0].tema_proposto.length,size);
  for(const state of ['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos']) {
   query(`UPDATE public.projetos_tca SET status=${lit(state)} WHERE id=${lit(f.project)};`);
   assert.equal(rows(list(f))[0].estado,state);
   if(['inscrito','em_producao'].includes(state))query(edit(f));else denied(edit(f),/PROJETO_ESTADO_INVALIDO/);
  }
 });
 await test('F03 contexto: revogação revalidada após espera de autorização',async()=>{
  const f=fixture();const result=await race(`SELECT pg_advisory_xact_lock(hashtextextended('sgtca:auth:'||${lit(f.student)},0));UPDATE sgtca.atribuicoes_funcoes SET revogada_em=clock_timestamp(),motivo_revogacao='Revogação sintética',revogada_por=${lit(f.student)} WHERE id_usuario=${lit(f.student)};`,edit(f),/PROJETO_NAO_AUTORIZADO/);
  assert.notEqual(result.second.code,0);
  assert.equal(query(`SELECT tema_proposto FROM public.projetos_tca WHERE id=${lit(f.project)};`),'Tema inicial sintético');
 });
 await test('F03 contexto: falha do evento obrigatório desfaz tema',()=>{
  const f=fixture();query(`CREATE FUNCTION sgtca.test_project_context_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id_recurso=${lit(f.project)} THEN RAISE EXCEPTION 'PROJECT_EVENT_FAIL';END IF;RETURN NEW;END $$;CREATE TRIGGER test_project_context_fail BEFORE INSERT ON sgtca.eventos_auditoria FOR EACH ROW EXECUTE FUNCTION sgtca.test_project_context_fail();`);
  try {denied(edit(f),/PROJECT_EVENT_FAIL/);assert.equal(query(`SELECT tema_proposto FROM public.projetos_tca WHERE id=${lit(f.project)};`),'Tema inicial sintético');}
  finally {query('DROP TRIGGER test_project_context_fail ON sgtca.eventos_auditoria;DROP FUNCTION sgtca.test_project_context_fail();');}
 });
 // Ambiguidade e paginação com vários projetos do mesmo aluno dependem da
 // futura migração de unicidade aluno/ciclo/etapa. Não remover constraints aqui.
};
