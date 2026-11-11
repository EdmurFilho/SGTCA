'use strict';
// PostgreSQL local real, dados sintéticos; aprovação administrativa de fixture
// não comprova inspeção, Storage ou Auth reais.
const assert=require('node:assert/strict');
const fixtures=require('./advisor-review-cases.cjs');
let state;
async function cases(h){
 const {query,denied,lit,test,randomUUID,race}=h,s=state;
 const sql=(o={})=>`SELECT row_to_json(r) FROM sgtca.salvar_parecer_orientador_contextual(${lit(o.project===undefined?s.project:o.project)},${lit(o.version===undefined?s.version:o.version)},${lit(o.review||randomUUID())},${lit(o.request||randomUUID())},${lit(o.text||'Parecer sintético contextual')},${o.publish===undefined?'false':o.publish===null?'NULL':o.publish},${o.expected===undefined?0:o.expected===null?'NULL':o.expected},${lit(o.reason||null)}) r`;
 const context=(statement,actor=s.teacher)=>`SET LOCAL ROLE sgtca_api; SELECT set_config('sgtca.actor_id',${lit(actor)},true); ${statement};`;
 const call=(o={},actor=s.teacher)=>`BEGIN;${context(sql(o),actor)}COMMIT;`;
 const result=o=>query(call(o)).split(/\r?\n/).filter(x=>x.startsWith('{')).map(JSON.parse).at(-1);
 const count=()=>query(`SELECT count(*) FROM public.revisoes_versao WHERE id_versao=${lit(s.version)}`);
 await test('043: API sem BYPASS/RLS e execução restrita; legado service_role fechado',()=>{
  assert.equal(query("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='sgtca_api'"),'f');
  for(const role of ['anon','authenticated','service_role','sgtca_document_worker','sgtca_upload_maintenance'])denied(`SET ROLE ${role};${sql()}`,/permission denied/);
  for(const role of ['service_role','sgtca_api'])denied(`SET ROLE ${role};SELECT public.salvar_parecer_orientacao(${lit(randomUUID())},${lit(randomUUID())},${lit(s.version)},${lit(s.teacher)},'Parecer indevido',false,0,NULL)`,/permission denied/);
  for(const table of ['public.revisoes_versao','public.operacoes_revisao_versao','public.eventos_auditoria'])denied(`SET ROLE sgtca_api;SELECT * FROM ${table}`,/permission denied/);
 });
 await test('043: ator ausente, inativo, função e vínculo externos não escrevem',()=>{
  denied(`SET ROLE sgtca_api;${sql()}`,/ATOR_AUSENTE/);
  for(const actor of [s.student,s.peer,s.admin,randomUUID()])denied(call({},actor),/REVISAO_NAO_AUTORIZADA|ATOR_NAO_AUTORIZADO/);
  query(`UPDATE public.usuarios SET ativo=false WHERE id=${lit(s.teacher)}`);
  try{denied(call(),/ATOR_NAO_AUTORIZADO/);}finally{query(`UPDATE public.usuarios SET ativo=true WHERE id=${lit(s.teacher)}`);}
  assert.equal(count(),'0');
 });
 await test('043: escopo revogado e bloqueio contextual recusam escrita',()=>{
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.teacher)}`);
  try{denied(call(),/REVISAO_NAO_AUTORIZADA/);}finally{query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.teacher)}`);}
  const block=randomUUID();query(`INSERT INTO sgtca.bloqueios_permissoes(id,id_usuario,permissao_codigo,escopo_tipo,escopo_id,motivo) VALUES(${lit(block)},${lit(s.teacher)},'projeto.orientado.acessar','projeto',${lit(s.project)},'Bloqueio sintético 043')`);
  try{denied(call(),/REVISAO_NAO_AUTORIZADA/);}finally{query(`DELETE FROM sgtca.bloqueios_permissoes WHERE id=${lit(block)}`);}
 });
 await test('043: versão cruzada, inexistente e NULL falham sem histórico',()=>{
  for(const o of [{version:s.foreignVersion},{project:s.foreignProject},{version:randomUUID()},{project:null},{version:null},{publish:null},{expected:null}])denied(call(o),/REVISAO_NAO_AUTORIZADA|REVISAO_ENTRADA_INVALIDA/);
  denied(`BEGIN;ALTER TABLE public.projetos_tca ALTER COLUMN status DROP NOT NULL;UPDATE public.projetos_tca SET status=NULL WHERE id=${lit(s.project)};${context(sql())}`,/REVISAO_NAO_AUTORIZADA/);
  assert.equal(count(),'0');
 });
 await test('043: documento em quarentena/rejeitado e congelamento bloqueiam escrita',()=>{
  for(const [status,inspection] of [['quarentena','pendente'],['rejeitado','rejeitado'],['falha_conversao','pendente']]){
   query(`UPDATE public.versoes_projeto SET estado=${lit(status)},inspecao_estado=${lit(inspection)} WHERE id=${lit(s.version)}`);
   try{denied(call(),/VERSAO_NAO_INSPECIONADA/);}finally{query(`UPDATE public.versoes_projeto SET estado='pronto',inspecao_estado='aprovado' WHERE id=${lit(s.version)}`);}
  }
  query(`UPDATE public.versoes_projeto SET congelada_banca=true WHERE id=${lit(s.version)}`);
  try{denied(call(),/REVISAO_BLOQUEADA/);}finally{query(`UPDATE public.versoes_projeto SET congelada_banca=false WHERE id=${lit(s.version)}`);}
 });
 await test('043: rascunho histórico alheio não pode ser assumido pelo orientador atual',()=>{
  const id=randomUUID();query(`INSERT INTO public.revisoes_versao(id,id_versao,id_professor,parecer,concluida,numero_revisao,versao_controle) VALUES(${lit(id)},${lit(s.oldDraftVersion)},${lit(s.peer)},'Rascunho histórico privado',false,1,1)`);
  denied(call({version:s.oldDraftVersion,expected:1}),/REVISAO_NAO_AUTORIZADA/);
  assert.equal(query(`SELECT parecer FROM public.revisoes_versao WHERE id=${lit(id)}`),'Rascunho histórico privado');
 });
 const draft={review:randomUUID(),request:randomUUID()};
 await test('043: rascunho e replay mantêm uma linha e autoria do contexto',()=>{
  const first=result(draft);assert.equal(first.id_professor,s.teacher);assert.equal(first.concluida,false);assert.equal(Number(first.versao_controle),1);
  assert.equal(result(draft).id,first.id);assert.equal(count(),'1');
  denied(call({...draft,text:'Conteúdo diferente no replay'}),/REQUISICAO_REVISAO_REUTILIZADA/);
 });
 await test('043: duas abas publicam com controle otimista; somente uma vence',async()=>{
  await race(context(sql({publish:true,expected:1,text:'Publicação da primeira aba'})),call({publish:true,expected:1,text:'Publicação da segunda aba'}),/REVISAO_DESATUALIZADA/);
  assert.equal(query(`SELECT count(*) FROM public.revisoes_versao WHERE id_versao=${lit(s.version)} AND concluida`),'1');
 });
 const correction={review:randomUUID(),request:randomUUID(),publish:true,expected:2,text:'Parecer retificado contextual',reason:'Correção sintética de referência'};
 await test('043: publicação imutável, justificativa obrigatória e retificação preservam histórico',()=>{
  denied(call({expected:2}),/REVISAO_PUBLICADA_IMUTAVEL/);
  denied(call({publish:true,expected:2}),/JUSTIFICATIVA_OBRIGATORIA/);
  const corrected=result(correction);assert.equal(corrected.id_revisao_anterior,draft.review);assert.equal(Number(corrected.numero_revisao),2);assert.equal(Number(corrected.versao_controle),3);
  assert.equal(result(correction).id,correction.review);assert.equal(count(),'2');
  assert.equal(query(`SELECT count(*) FROM public.eventos_auditoria WHERE request_id=${lit(correction.request)}`),'1');
  denied(`UPDATE public.revisoes_versao SET parecer='Alteração indevida' WHERE id=${lit(draft.review)}`,/REVISAO_PUBLICADA_IMUTAVEL/);
 });
 await test('043: revogação durante espera no projeto impede escrita e replay',async()=>{
  const before=count();
  await race(`SELECT pg_advisory_xact_lock(hashtextextended(${lit(s.project)},0));UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.teacher)}`,call(correction),/REVISAO_NAO_AUTORIZADA/);
  assert.equal(count(),before);query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.teacher)}`);
 });
 await test('043: revogação durante espera final no parecer impede replay sem evento extra',async()=>{
  const before=query(`SELECT count(*) FROM public.eventos_auditoria WHERE request_id=${lit(correction.request)}`);
  await race(`SELECT pg_advisory_xact_lock(hashtextextended('parecer:'||${lit(s.version)},0));UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp() WHERE id_usuario=${lit(s.teacher)}`,call(correction),/REVISAO_NAO_AUTORIZADA/);
  assert.equal(query(`SELECT count(*) FROM public.eventos_auditoria WHERE request_id=${lit(correction.request)}`),before);
  query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(s.teacher)}`);
 });
 await test('043: invariante impede injetar cancelamento em inscrição com workspace',()=>{
  // 038/041 proíbem esse estado com workspace: preserva o trigger e registra
  // a limitação, sem alegar cobertura do gate sobre estado inalcançável.
  denied(`BEGIN;UPDATE sgtca.inscricoes_campanhas SET estado='cancelada',cancelada_em=clock_timestamp(),cancelada_por=${lit(s.admin)},motivo_cancelamento='Cancelamento sintético defensivo' WHERE id=${lit(s.inscription)};ROLLBACK;`,/SGTCA_WORKSPACE_INDISPONIVEL/);
  assert.equal(query(`SELECT estado FROM sgtca.inscricoes_campanhas WHERE id=${lit(s.inscription)}`),'confirmada');
  assert.equal(result(correction).id,correction.review);assert.equal(count(),'2');
 });
}
cases.prepare=async h=>{
 state=await fixtures.prepare(h);const s=state,{query,lit,randomUUID}=h;
 const campaign=query('SELECT id FROM sgtca.campanhas_academicas WHERE legado IS TRUE');
 const stage=query('SELECT id FROM sgtca.etapas_academicas WHERE legado IS TRUE');
 const offer=randomUUID();s.inscription=randomUUID();
 query(`INSERT INTO sgtca.ofertas_orientacao(id,id_campanha,id_etapa,id_professor,nome_professor_exibicao,capacidade,ocupadas) VALUES(${lit(offer)},${lit(campaign)},${lit(stage)},${lit(s.teacher)},'Professor sintético 043',10,1); INSERT INTO sgtca.inscricoes_campanhas(id,id_campanha,id_oferta,id_aluno,requisicao_id,id_projeto_legado) VALUES(${lit(s.inscription)},${lit(campaign)},${lit(offer)},${lit(s.student)},${lit(randomUUID())},${lit(s.project)})`);
};
module.exports=cases;
