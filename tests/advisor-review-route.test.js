'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {createApp}=require('../src/app');const {createSgtcaService}=require('./helpers/session-rpc-memory.cjs');
const {createMemoryAdmin,ids}=require('./helpers/active-accounts-admin.cjs');
async function start(t,gateway){
 const memory=createMemoryAdmin();const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:gateway});
 const calls=[];service.getProfessorVersionReview=async input=>{calls.push(input);if(gateway)return gateway(input);return {projeto:{id:input.projectId}};};
 const app=createApp({service,logger:{log(){},error(){}},config:{nodeEnv:'test',serveStatic:false,trustProxy:false,corsOrigins:[],supabaseUrl:'http://127.0.0.1',supabaseAnonKey:'synthetic',maxUploadBytes:15728640}});
 const server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));t.after(()=>new Promise(resolve=>server.close(resolve)));
 return {calls,request:(path,token='synthetic-professor')=>fetch('http://127.0.0.1:'+server.address().port+path,{headers:{...(token?{Authorization:'Bearer '+token}:{}),'X-Request-Id':'synthetic-review-route'}})};
}
test('GET revisão normaliza UUID, deriva ator e request ID, no-store; não aceita identificadores inválidos',async t=>{
 const f=await start(t);const path=`/api/professor/projetos/${ids.project.toUpperCase()}/versoes/${ids.version.toUpperCase()}/revisao`;
 const response=await f.request(path);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');await response.json();
 assert.deepEqual(f.calls[0],{professorId:ids.professor,requestId:'synthetic-review-route',projectId:ids.project,versionId:ids.version});
 for(const bad of [path.replace(ids.project.toUpperCase(),'invalid'),path.replace(ids.version.toUpperCase(),'invalid')]){const r=await f.request(bad);assert.equal(r.status,400);await r.arrayBuffer();}assert.equal(f.calls.length,1);
 const unauth=await f.request(path,null);assert.equal(unauth.status,401);await unauth.arrayBuffer();assert.equal(f.calls.length,1);
});
test('GET revisão preserva negativa e erro sanitizado do serviço',async t=>{
 const {HttpError}=require('../src/errors');const f=await start(t,()=>{throw new HttpError(503,'ADVISOR_REVIEW_UNAVAILABLE','A revisão está temporariamente indisponível.');});
 const response=await f.request(`/api/professor/projetos/${ids.project}/versoes/${ids.version}/revisao`);assert.equal(response.status,503);const body=await response.json();assert.equal(body.code,'ADVISOR_REVIEW_UNAVAILABLE');assert.doesNotMatch(JSON.stringify(body),/SELECT|senha|stack/);
});
