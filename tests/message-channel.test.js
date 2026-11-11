'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {createMessageChannelService}=require('../src/services/message-channel-service');
const {createSgtcaService}=require('./helpers/session-rpc-memory.cjs');const {createApp}=require('../src/app');
const {createMemoryAdmin,ids}=require('./helpers/active-accounts-admin.cjs');const {createMessageMemory}=require('./helpers/message-history-memory.cjs');
function fixture(){
 const memory=createMemoryAdmin();const synthetic=createMessageMemory(memory);const calls=[];
 const gateway={async withActor(actor,operation){calls.push({actor});return operation({async query(sql,values){calls.push({sql,values});return synthetic.query(actor.userId,sql,values);}});}};
 return {memory,calls,gateway,service:createMessageChannelService({gateway})};
}
test('M01 modelo, envio, histórico e ACK usam identidade contextual e DTO mínimo',async()=>{
 const f=fixture();const actor={userId:ids.student,requestId:'synthetic-request'};
 const model=await f.service.model(actor);assert.equal(model.projeto.id,ids.project);assert.deepEqual(model.acoes,['listar_mensagens','confirmar_leitura','enviar_mensagem']);
 const key=randomUUID();const input={...actor,projectId:ids.project,clientRequestId:key,content:'Conversa privada sintética'};
 const sent=await f.service.send(input);const again=await f.service.send(input);assert.deepEqual(sent,again);assert.equal(sent.autor.id,ids.student);assert.equal(typeof sent.ordem_canal,'string');
 assert.equal(f.memory.tables.mensagens_projeto.filter(row=>row.id===sent.id).length,1);
 const notice=f.memory.tables.notificacoes.at(-1);assert.equal(notice.corpo,'Há uma nova mensagem no canal do projeto.');assert.equal(notice.link,'/messages?project='+ids.project);assert.ok(!notice.corpo.includes(input.content));
 await assert.rejects(f.service.send({...input,content:'Outra mensagem'}),{status:409});
 await assert.rejects(f.service.mark({...actor,projectId:ids.project,messageIds:[sent.id]}),{status:400});
 const page=await f.service.list({...actor,projectId:ids.project});assert.equal(page.projeto.id,ids.project);
 const ack=await f.service.mark({...actor,projectId:ids.project,messageIds:[sent.id]});assert.equal(ack.id_mensagem,sent.id);
 assert.ok(f.calls.filter(row=>row.actor).every(row=>row.actor.userId===ids.student&&row.actor.requestId===actor.requestId));
 assert.ok(!f.memory.trace.some(row=>row.table==='mensagens_projeto'||row.name==='enviar_mensagem_projeto'));
});
test('M01 recusa recurso, perfil, ambiguidade e versão cruzados sem escrita',async()=>{
 const f=fixture();const actor={userId:ids.student};
 await assert.rejects(f.service.model({...actor,projectId:ids.otherProject}),{status:403});
 await assert.rejects(f.service.model({userId:ids.professor}),{status:400});
 f.memory.tables.projetos_tca.push({...f.memory.tables.projetos_tca[0],id:randomUUID()});await assert.rejects(f.service.model(actor),{status:409});
 const before=structuredClone(f.memory.tables.mensagens_projeto);
 for(const alteration of [row=>row.ativo=false,row=>row.funcao='avaliador',row=>row.funcao=null]){
  const profile=f.memory.profile(ids.student);profile.ativo=true;profile.funcao='aluno';alteration(profile);
  await assert.rejects(f.service.send({...actor,projectId:ids.project,clientRequestId:randomUUID(),content:'Tentativa'}),{status:403});
 }
 f.memory.profile(ids.student).funcao='aluno';f.memory.profile(ids.student).ativo=true;
 await assert.rejects(f.service.send({...actor,projectId:ids.project,versionId:ids.otherProject,clientRequestId:randomUUID(),content:'Tentativa'}),{status:400});
 assert.deepEqual(f.memory.tables.mensagens_projeto,before);
 for(const method of ['model','list','mark','send'])await assert.rejects(createMessageChannelService({})[method]({...actor,projectId:ids.project,messageIds:[ids.message],clientRequestId:randomUUID(),content:'Tentativa'}),{status:503});
});
test('M01 sanitiza SQL e recusa modelos adulterados e saída de envio incompleta',async()=>{
 const f=fixture();const valid=await f.service.model({userId:ids.student});
 for(const alter of [row=>row.projeto.id=ids.otherProject,row=>row.acoes.push('administrar'),row=>row.acoes[2]='listar_mensagens',row=>row.retorno.href='https://example.test/project',row=>row.retorno.href='//example.test',row=>row.limites.pagina=50,row=>delete row.retorno.rotulo]){
  const row=structuredClone(valid);alter(row);const service=createMessageChannelService({gateway:{async withActor(actor,op){return op({async query(){return {rows:[{resultado:row}]};}});}}});
  await assert.rejects(service.model({userId:ids.student,projectId:ids.project}),{status:503});
 }
 for(const error of [new Error('CANAL_NAO_AUTORIZADO'),Object.assign(new Error('CANAL_NAO_AUTORIZADO detalhe privado'),{code:'P0001'}),Object.assign(new Error('secret'),{code:'42703'})]){
  const service=createMessageChannelService({gateway:{async withActor(){throw error;}}});await assert.rejects(service.model({userId:ids.student}),e=>e.status===503&&!e.message.includes('secret'));
 }
 const row={...valid,segredo:'privado',projeto:{...valid.projeto,segredo:'privado'}};
 const projected=createMessageChannelService({gateway:{async withActor(actor,op){return op({async query(){return {rows:[{resultado:row}]};}});}}});assert.deepEqual(await projected.model({userId:ids.student}),valid);
 await assert.rejects(projected.send({userId:ids.student,projectId:ids.project,clientRequestId:randomUUID(),content:'Teste'}),{status:503});
});
test('M01 HTTP deriva ator/requestID, recusa campos extras também em legados e falha fechada',async t=>{
 const f=fixture();const service=createSgtcaService({supabaseAdmin:f.memory.client,postgresGateway:f.gateway});
 const app=createApp({service,logger:{log(){},error(){}},config:{nodeEnv:'test',serveStatic:false,trustProxy:false,corsOrigins:[],supabaseUrl:'http://127.0.0.1',supabaseAnonKey:'synthetic'}});
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const call=(path,body,professor=false)=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+(professor?'synthetic-professor':'synthetic-student'),'Content-Type':'application/json','X-Request-Id':'middleware-test'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 let response=await call('/api/message-channel/model');assert.equal(response.status,200);assert.equal((await response.json()).data.projeto.id,ids.project);assert.equal(response.headers.get('cache-control'),'no-store');
 response=await call(`/api/message-channel/${ids.project}/messages`);assert.equal(response.status,200);const page=(await response.json()).data;
 response=await call(`/api/message-channel/${ids.project}/read`,{message_ids:page.mensagens.map(row=>row.id)});assert.equal(response.status,200);assert.equal((await response.json()).data.id_projeto,ids.project);
 for(const path of ['/api/message-channel/model?project[]=invalid','/api/message-channel/model?role=professor',`/api/message-channel/${ids.project}/messages?userId=${ids.otherStudent}`]){const response=await call(path);assert.equal(response.status,400);await response.arrayBuffer();}
 for(const [path,body] of [[`/api/message-channel/${ids.project}/messages?project=${ids.otherProject}`,{client_request_id:randomUUID(),conteudo:'Texto'}],[`/api/message-channel/${ids.project}/read?userId=${ids.otherStudent}`,{message_ids:[ids.message]}]]){const response=await call(path,body);assert.equal(response.status,400);await response.arrayBuffer();}
 for(const [path,professor] of [[`/api/message-channel/${ids.project}/messages`,false],['/api/aluno/projeto/mensagens',false],[`/api/professor/projetos/${ids.project}/mensagens`,true]]){
  for(const extra of ['userId','id_aluno','requestId','projectId','role']){const response=await call(path,{client_request_id:randomUUID(),conteudo:'Texto', [extra]:ids.otherStudent},professor);assert.equal(response.status,400);await response.arrayBuffer();}
  const response=await call(path,{client_request_id:randomUUID(),conteudo:'Texto'},professor);assert.equal(response.status,201);await response.arrayBuffer();
 }
 assert.ok(f.calls.filter(row=>row.actor).every(row=>[ids.student,ids.professor].includes(row.actor.userId)&&row.actor.requestId==='middleware-test'));
 f.memory.profile(ids.student).ativo=false;
 for(const [path,body] of [[`/api/message-channel/model?project=${ids.project}`,undefined],[`/api/message-channel/${ids.project}/messages`,undefined],[`/api/message-channel/${ids.project}/messages`,{client_request_id:randomUUID(),conteudo:'Texto'}],[`/api/message-channel/${ids.project}/read`,{message_ids:[ids.message]}]]){const response=await call(path,body);assert.equal(response.status,403);await response.arrayBuffer();}
});
