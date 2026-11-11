'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {createReviewCommentsService,validateCommentBody,commentPage}=require('../src/services/review-comments-service');
const {createApp}=require('../src/app');
const {createSgtcaService}=require('./helpers/session-rpc-memory.cjs');
const userId=randomUUID(),projectId=randomUUID(),versionId=randomUUID(),commentId=randomUUID();
const input={userId,projectId,versionId,requestId:'synthetic-comments'};
const mutation=()=>({id_comentario:null,acao:'publicar',requisicao_cliente:randomUUID(),versao_esperada:0,texto:'<script>alert(1)</script>',ancora:{pagina:null,regiao:null,trecho:null}});
const summary=()=>({id:commentId,id_versao:versionId,id_autor:userId,nome_autor:'Pessoa sintética',publicado_em:'2026-10-29T12:00:00Z',criado_em:'2026-10-29T12:00:00Z',atualizado_em:'2026-10-29T12:00:00Z',versao_controle:1,estado:'aberto',ancora:{pagina:null,regiao:null,trecho:null},texto:'<script>alert(1)</script>',acoes:{editar:false,publicar:false,responder:true,resolver:true,reabrir:false}});
const listing=()=>({projeto:{id:projectId},versao:{id:versionId,id_projeto:projectId,numero_versao:1,congelada_banca:false,estado:'pronto',inspecao_estado:'aprovado'},ator:{id:userId,papel:'orientador'},itens:[summary()],proxima_pagina:null,acoes:{criar_rascunho:true},motivo_indisponibilidade:null});
function fixture(value){const calls=[];const service=createReviewCommentsService({gateway:{async withActor(actor,op){calls.push(actor);return op({async query(sql,params){calls.push({sql,params});return {rows:[{modelo:value}]};}});}}});return {service,calls};}
test('J02 composição dos três métodos preserva ator e parâmetros; recusa ausência de gateway e perfil negado',async()=>{
 const calls=[];const b=mutation();
 const cases=[['listVersionComments',{...input,query:{estado:'aberto',autor:userId,limite:'5'}},'modelo_comentarios_versao',[projectId,versionId,'aberto',userId,null,null,5],listing()],
  ['getVersionComment',{...input,commentId,query:{limite:3}},'modelo_comentario_versao',[projectId,versionId,commentId,null,null,3],{comentario:summary(),eventos:[],proxima_pagina:null}],
  ['saveVersionComment',{...input,body:b},'salvar_comentario_versao',[projectId,versionId,null,'publicar',b.requisicao_cliente,0,b.texto,JSON.stringify(b.ancora)],{id_comentario:commentId,id_evento:randomUUID(),versao_controle:1,estado:'aberto',publicado_em:'2026-10-29T12:00:00Z'}]];
 // A composição pode capturar a dependência Storage para outros serviços;
 // comentários não podem executar nem consultar suas operações ou tabelas/RPCs.
 const forbidden=()=>{throw new Error('Fallback Supabase proibido neste contrato');};
 const storage=new Proxy({},{get:forbidden});
 const supabaseAdmin=new Proxy({},{get(_target,key){return key==='storage'?storage:forbidden();}});
 for(const [method,value,rpc,params,result] of cases){
  const gateway={async withActor(actor,operation){calls.push(actor);return operation({async query(sql,values){assert.ok(sql.includes(`sgtca.${rpc}(`));assert.deepEqual(values,params);return {rows:[{modelo:result}]};}});}};
  const service=createSgtcaService({supabaseAdmin,postgresGateway:gateway});assert.deepEqual(await service[method](value),result);
  assert.deepEqual(calls.at(-1),{userId,requestId:input.requestId});
  await assert.rejects(createSgtcaService({supabaseAdmin})[method](value),{status:503,code:'COMMENTS_UNAVAILABLE'});
  const denied=createSgtcaService({supabaseAdmin,postgresGateway:{async withActor(actor,operation){assert.equal(actor.userId,userId);return operation({async query(){throw Object.assign(new Error('SGTCA_ATOR_NAO_AUTORIZADO'),{code:'P0001'});}});}}});
  await assert.rejects(denied[method](value),{status:403,code:'SGTCA_ATOR_NAO_AUTORIZADO'});
 }
});
test('J02 usa identidade contextual, parâmetros e whitelist; preserva texto literal',async()=>{
 const m=listing();m.email='private';m.itens[0].storage_path='private';const f=fixture(m);const result=await f.service.list(input);
 assert.equal(result.itens[0].texto,'<script>alert(1)</script>');assert.equal(result.email,undefined);assert.equal(result.itens[0].storage_path,undefined);
 assert.deepEqual(f.calls[0],{userId,requestId:input.requestId});assert.deepEqual(f.calls[1].params,[projectId,versionId,null,null,null,null,20]);
 const b=mutation();const w=fixture({id_comentario:commentId,id_evento:randomUUID(),versao_controle:1,estado:'aberto',publicado_em:'2026-10-29T12:00:00Z'});
 await w.service.save({...input,body:b});assert.equal(w.calls[1].params[6],b.texto);assert.ok(!w.calls[1].sql.includes(b.texto));
});
test('J02 valida payload, NULL, coordenadas, ações e cursores',()=>{
 for(const alter of [b=>b.id_autor=userId,b=>b.acao='excluir',b=>b.versao_esperada=1,b=>b.texto='x',b=>b.ancora.pagina=0,b=>b.ancora.pagina=301,b=>b.ancora.pagina=1.5,b=>b.ancora.trecho='citação',b=>b.ancora={pagina:1,regiao:{x:NaN,y:0,largura:1,altura:1},trecho:null},b=>b.ancora={pagina:1,regiao:{x:null,y:0,largura:1,altura:1},trecho:null},b=>b.ancora={pagina:1,regiao:{x:.9,y:0,largura:.2,altura:1},trecho:null},b=>b.ancora={pagina:1,regiao:null,trecho:'x'.repeat(301)}]){const b=mutation();alter(b);assert.throws(()=>validateCommentBody(b),{status:400});}
 for(const q of [{antes:'2026-10-29T12:00:00Z'},{antes:'bad',antes_id:commentId},{limite:51},{limite:0},{limite:1.5},{limite:'01'},{estado:'secreto'},{autor:'bad'},{id_autor:userId}])assert.throws(()=>commentPage(q,true),{status:400});
 assert.equal(commentPage({limite:'50',antes:'2026-10-29T12:00:00Z',antes_id:commentId}).limite,50);
 assert.doesNotThrow(()=>validateCommentBody({...mutation(),id_comentario:commentId,versao_esperada:1,texto:null,ancora:null}));
});
test('J02 fecha sem gateway e recusa DTO cruzado, privado e ações malformadas',async()=>{
 await assert.rejects(createReviewCommentsService({}).list(input),{status:503});
 for(const alter of [m=>m.projeto.id=randomUUID(),m=>m.versao.id=randomUUID(),m=>m.ator.id=randomUUID(),m=>m.ator.papel='admin',m=>m.itens[0].id_versao=randomUUID(),m=>m.itens[0].acoes.resolver=null,m=>m.itens[0].publicado_em=null,m=>m.proxima_pagina={antes:'bad',antes_id:commentId},m=>m.versao.congelada_banca=true]){
  const m=listing();alter(m);if(m.itens[0].publicado_em===null)m.itens[0].id_autor=randomUUID();await assert.rejects(fixture(m).service.list(input),{status:503});
 }
 await assert.rejects(fixture({comentario:summary(),eventos:[],proxima_pagina:null}).service.get({...input,commentId:randomUUID()}),{status:503});
});
test('J02 mapeia apenas marcadores conhecidos e sanitiza erros de contexto e SQL',async()=>{
 for(const [message,status] of [['COMENTARIO_INVALIDO',400],['COMENTARIO_ACESSO_NEGADO',403],['COMENTARIO_NAO_ENCONTRADO',404],['COMENTARIO_CONFLITO',409],['SGTCA_ATOR_NAO_AUTORIZADO',403],['private SQL path',503]]){
  const service=createReviewCommentsService({gateway:{async withActor(){throw Object.assign(new Error(message),{code:'P0001'});}}});
  await assert.rejects(service.list(input),e=>e.status===status&&!e.message.includes('private'));
 }
});
test('J02 HTTP deriva identidade do token e recusa injeção no corpo',async t=>{
 let received;const service={async authenticate(token){if(token!=='synthetic')throw new (require('../src/errors').HttpError)(401,'AUTH_REQUIRED','Sessão inválida.');return {userId};},async saveVersionComment(value){received=value;return {id_comentario:commentId};},async listVersionComments(){throw new (require('../src/errors').HttpError)(403,'COMENTARIO_ACESSO_NEGADO','Acesso negado.');}};
 const app=createApp({service,logger:{log(){},error(){}},config:{serveStatic:false,corsOrigins:[],supabaseUrl:'http://127.0.0.1',supabaseAnonKey:'synthetic'}});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const url=`http://127.0.0.1:${server.address().port}/api/review-comments/projects/${projectId}/versions/${versionId}`;
 const send=b=>fetch(url,{method:'POST',headers:{Authorization:'Bearer synthetic','Content-Type':'application/json'},body:JSON.stringify(b)});
 let response=await send({...mutation(),id_autor:randomUUID()});assert.equal(response.status,400);assert.equal(received,undefined);
 response=await send(mutation());assert.equal(response.status,200);assert.equal(received.userId,userId);assert.ok(received.requestId);assert.equal(response.headers.get('Cache-Control'),'no-store');
 assert.equal((await fetch(url)).status,401);assert.equal((await fetch(url,{headers:{Authorization:'Bearer synthetic'}})).status,403);
});
