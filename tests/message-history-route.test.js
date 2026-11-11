'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {createApp}=require('../src/app');const {createSgtcaService}=require('./helpers/session-rpc-memory.cjs');
const {createMemoryAdmin,ids}=require('./helpers/active-accounts-admin.cjs');
const {createMessageMemory}=require('./helpers/message-history-memory.cjs');
async function start(t){
 const memory=createMemoryAdmin();const synthetic=createMessageMemory(memory);const calls=[];
 const gateway={async withActor(actor,fn){calls.push({actor});return fn({async query(sql,values){calls.push({sql,values});
  if(sql.includes('resolver_projeto_proprio')){const project=memory.tables.projetos_tca.find(row=>row.id===values[0]&&row.id_aluno===actor.userId);if(!project)throw Object.assign(new Error('PROJETO_NAO_AUTORIZADO'),{code:'P0001'});return {rows:[{id:project.id,id_aluno:project.id_aluno,id_professor:project.id_professor,status:project.status}]};}
  return synthetic.query(actor.userId,sql,values);
 }});}};
 const app=createApp({service:createSgtcaService({supabaseAdmin:memory.client,postgresGateway:gateway}),logger:{log(){},error(){}},config:{nodeEnv:'test',serveStatic:false,trustProxy:false,corsOrigins:[],supabaseUrl:'http://127.0.0.1',supabaseAnonKey:'synthetic',maxUploadBytes:15728640}});
 const server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 async function request(path,{professor=false,body,requestId='synthetic-http-request'}={}){return fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+(professor?'synthetic-professor':'synthetic-student'),'X-Request-Id':requestId,...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});}
 return {memory,calls,request};
}
test('Express real rejeita queries e ACKs inválidos antes de abrir gateway em aluno e professor',async t=>{
 const f=await start(t);
 for(const professor of [false,true]){
  const path=professor?`/api/professor/projetos/${ids.project}/mensagens`:'/api/aluno/projeto/mensagens';
  for(const query of ['?limit=0','?limit=51','?limit[]=1','?antes=invalid','?apos[]=invalid',`?antes=${ids.message}&apos=${ids.message}`,`?antes=${ids.message}&antes=${ids.message}`]){
   const before=f.calls.length;const response=await f.request(path+query,{professor});assert.equal(response.status,400,query);await response.arrayBuffer();assert.equal(f.calls.length,before);
  }
  for(const body of [null,{},[],{message_ids:null},{message_ids:[]},{message_ids:[null]},{message_ids:[ids.message,ids.message.toUpperCase()]},{message_ids:Array(51).fill(ids.message)},{message_ids:[ids.message],userId:ids.otherStudent},{message_ids:[ids.message],lido_ate:'2099-01-01T00:00:00Z'}]){
   const before=f.calls.length;const response=await f.request(path+'/lidas',{professor,body});assert.equal(response.status,400,JSON.stringify(body));await response.arrayBuffer();assert.equal(f.calls.length,before);
  }
 }
 assert.ok(!f.memory.trace.some(row=>row.table==='mensagens_projeto'||row.name==='marcar_leitura_canal'));
});
test('HTTP deriva ator/requestId do contexto, ACK exige listagem e projeto alheio é negado',async t=>{
 const f=await start(t);
 const denied=await f.request('/api/aluno/projeto/mensagens?project='+ids.otherProject);assert.equal(denied.status,403);await denied.arrayBuffer();
 for(const professor of [false,true]){
  const path=professor?`/api/professor/projetos/${ids.project}/mensagens`:'/api/aluno/projeto/mensagens?project='+ids.project;
  const markPath=professor?path+'/lidas':'/api/aluno/projeto/mensagens/lidas?project='+ids.project;
  let response=await f.request(markPath,{professor,body:{message_ids:[ids.message]}});assert.equal(response.status,400);await response.arrayBuffer();
  response=await f.request(path,{professor,requestId:'listing-http-context'});assert.equal(response.status,200);const page=(await response.json()).data;assert.equal(page.mensagens.length,1);assert.equal(response.headers.get('cache-control'),'no-store');
  response=await f.request(markPath,{professor,requestId:'ack-http-context',body:{message_ids:page.mensagens.map(row=>row.id)}});assert.equal(response.status,200);const ack=(await response.json()).data;assert.equal(ack.id_projeto,ids.project);assert.equal(ack.id_mensagem,ids.message);
  const actors=f.calls.filter(row=>row.actor?.requestId==='ack-http-context');assert.equal(actors.at(-1).actor.userId,professor?ids.professor:ids.student);
 }
 const calls=f.calls.filter(row=>row.sql?.includes('confirmar_leitura_canal'));assert.ok(calls.every(row=>row.values.length===2&&Array.isArray(row.values[1])));
 assert.ok(!f.memory.trace.some(row=>row.table==='mensagens_projeto'||row.name==='marcar_leitura_canal'));
});
