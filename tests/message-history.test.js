'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {messagePage,messageRead}=require('../src/message-pagination');
const {createMessageHistoryService}=require('../src/services/message-history-service');
const {createSgtcaService}=require('./helpers/session-rpc-memory.cjs');
const {createMemoryAdmin,ids}=require('./helpers/active-accounts-admin.cjs');
const {createMessageMemory}=require('./helpers/message-history-memory.cjs');
function setup(count=125){
 const memory=createMemoryAdmin();memory.tables.mensagens_projeto=Array.from({length:count},(_,index)=>({id:randomUUID(),id_projeto:ids.project,id_versao:null,enviado_por:ids.professor,conteudo:'Mensagem '+(index+1),criado_em:'2026-10-02T12:00:00.123456Z',ordem_canal:String(9007199254740993n+BigInt(index)),segredo:'privado'}));
 const synthetic=createMessageMemory(memory);const calls=[];
 const gateway={async withActor(actor,fn){calls.push({actor});return fn({async query(sql,values){calls.push({sql,values});return synthetic.query(actor.userId,sql,values);}});}};
 return {memory,synthetic,calls,service:createMessageHistoryService({gateway}),gateway};
}
const input={userId:ids.student,projectId:ids.project,requestId:'synthetic-request'};
test('paginação e ACK rejeitam formatos ambíguos, duplicados e identidade no corpo',()=>{
 assert.deepEqual(messagePage({limit:'50',antes:ids.message.toUpperCase()}),{limit:50,antes:ids.message,apos:null});
 for(const page of [{limit:0},{limit:51},{limit:'1.0'},{limit:[]},{antes:[]},{apos:null},{antes:ids.message,apos:ids.message}])assert.throws(()=>messagePage(page),{status:400});
 assert.deepEqual(messageRead({message_ids:[ids.message.toUpperCase()]}),{messageIds:[ids.message]});
 for(const body of [null,{},[],{message_ids:[]},{message_ids:[null]},{message_ids:[ids.message,ids.message.toUpperCase()]},{message_ids:[ids.message],studentId:ids.student},{message_ids:Array(51).fill(ids.message)}])assert.throws(()=>messageRead(body),{status:400});
});
test('histórico >100 é integral, estável em timestamp empatado e ordem acima de Number seguro',async()=>{
 const f=setup();const all=[];let page=await f.service.list({...input,limit:30});all.unshift(...page.mensagens);
 assert.equal(page.mensagens.length,30);assert.equal(page.mensagens[0].ordem_canal,'9007199254741088');
 assert.ok(!('segredo' in page.mensagens[0]));
 while(page.cursor_anterior){page=await f.service.list({...input,limit:30,antes:page.cursor_anterior});all.unshift(...page.mensagens);}
 assert.equal(all.length,125);assert.equal(new Set(all.map(row=>row.id)).size,125);
 assert.deepEqual(all.map(row=>row.id),f.memory.tables.mensagens_projeto.map(row=>row.id));
 assert.ok(f.calls.filter(row=>row.actor).every(row=>row.actor.userId===ids.student&&row.actor.requestId===input.requestId));
 assert.ok(f.calls.filter(row=>row.sql).every(row=>row.sql.includes('listar_mensagens_canal')));
});
test('ACK somente IDs listados; chegada entre listagem e leitura permanece não lida',async()=>{
 const f=setup(2);const page=await f.service.list(input);const newId=randomUUID();
 f.memory.tables.mensagens_projeto.push({id:newId,id_projeto:ids.project,enviado_por:ids.professor,conteudo:'Chegou depois',criado_em:'2026-10-01T12:00:00Z',ordem_canal:'9007199254740995'});
 const acknowledged=await f.service.mark({...input,messageIds:page.mensagens.map(row=>row.id)});
 assert.equal(acknowledged.nao_lidas,1);assert.equal(acknowledged.id_mensagem,page.mensagens.at(-1).id);
 assert.notEqual(acknowledged.lido_ate,page.mensagens.at(-1).criado_em);
 await assert.rejects(f.service.mark({...input,messageIds:[newId]}),{status:400});
 const next=await f.service.list({...input,apos:page.mensagens.at(-1).id});assert.deepEqual(next.mensagens.map(row=>row.id),[newId]);
 assert.equal((await f.service.mark({...input,messageIds:[newId]})).nao_lidas,0);
 const historic=await f.service.mark({...input,messageIds:[page.mensagens[0].id]});assert.equal(historic.id_mensagem,newId,'watermark anterior não retrocede nem comprova página perdida');
 assert.ok(f.calls.filter(row=>row.sql?.includes('confirmar_leitura_canal')).every(row=>row.values.length===2&&Array.isArray(row.values[1])),'nenhum timestamp cliente chega à RPC');
});
test('página perdida não é reconhecida por ACK de outra página; cursor e recibo isolam projeto/ator',async()=>{
 const f=setup(90);const initial=await f.service.list({...input,limit:30});
 await f.service.mark({...input,messageIds:initial.mensagens.map(row=>row.id)});
 assert.equal(f.synthetic.acknowledgements.get(ids.student+':'+ids.project).size,30);
 await assert.rejects(f.service.mark({...input,messageIds:[f.memory.tables.mensagens_projeto[0].id]}),{status:400});
 await assert.rejects(f.service.mark({...input,userId:ids.professor,messageIds:[initial.mensagens[0].id]}),{status:400},'recibo do aluno não pertence ao professor');
 const foreign=randomUUID();f.memory.tables.mensagens_projeto.push({id:foreign,id_projeto:ids.otherProject,enviado_por:ids.otherProfessor,conteudo:'Outro canal',criado_em:'2026-10-02T12:00:00Z'});
 await assert.rejects(f.service.list({...input,antes:foreign}),{status:400});
 await assert.rejects(f.service.list({...input,userId:ids.otherStudent}),{status:403});
 for(const active of [false,null,undefined]){f.memory.profile(ids.student).ativo=active;await assert.rejects(f.service.list(input),{status:403});}
});
test('DTO lê conteúdo legado Unicode válido sem alterar limite de novos envios',async()=>{
 const f=setup(1);f.memory.tables.mensagens_projeto[0].conteudo='  '+'😀'.repeat(2000)+'  ';
 const page=await f.service.list(input);assert.equal(page.mensagens[0].conteudo,f.memory.tables.mensagens_projeto[0].conteudo);assert.equal(page.mensagens[0].conteudo.length,4004);
 f.memory.tables.mensagens_projeto[0].conteudo='😀'.repeat(2001);await assert.rejects(f.service.list(input),{status:503});
 f.memory.tables.mensagens_projeto[0].conteudo='   ';await assert.rejects(f.service.list(input),{status:503});
 const {validateMessage}=require('../src/validation');assert.throws(()=>validateMessage({client_request_id:randomUUID(),conteudo:'😀'.repeat(1001)}),{status:400});
});
test('ausência/falha de gateway ou DTO incompleto falha fechado, sem ler tabela privilegiada',async()=>{
 await assert.rejects(createMessageHistoryService({}).list(input),{status:503});
 await assert.rejects(createMessageHistoryService({}).mark({...input,messageIds:[ids.message]}),{status:503});
 const valid=await setup(2).service.list(input);
 for(const bad of [null,{}, {...valid,mensagens:null},{...valid,nao_lidas:'0'},{...valid,cursor_anterior:undefined},{...valid,cursor_posterior:ids.otherProject},
    ...['1e10','0','01','9223372036854775808'].map(order=>({...valid,mensagens:[{...valid.mensagens[0],ordem_canal:order}]})),
    {...valid,mensagens:[{...valid.mensagens[0],id_projeto:ids.otherProject}]},
    {...valid,mensagens:[{...valid.mensagens[0],autor:{...valid.mensagens[0].autor,id:ids.otherProfessor}}]},
    {...valid,mensagens:[{...valid.mensagens[0],criado_em:'2026-02-30T12:00:00Z'}]},
    {...valid,mensagens:[valid.mensagens[0],{...valid.mensagens[1],ordem_canal:valid.mensagens[0].ordem_canal}]},
    {...valid,mensagens:[valid.mensagens[0],valid.mensagens[0]]}]){
  const service=createMessageHistoryService({gateway:{async withActor(actor,fn){return fn({async query(){return {rows:[{resultado:bad}]};}});}}});
  await assert.rejects(service.list(input),{status:503});
 }
 const tooMany=createMessageHistoryService({gateway:{async withActor(actor,fn){return fn({async query(){return {rows:[{resultado:valid}]};}});}}});
 await assert.rejects(tooMany.list({...input,limit:1}),{status:503});
 const memory=createMemoryAdmin();const service=createSgtcaService({supabaseAdmin:memory.client});
 await assert.rejects(service.listStudentMessages({studentId:ids.student}),{status:503});
 assert.ok(!memory.trace.some(row=>row.table==='mensagens_projeto'||row.name==='marcar_leitura_canal'));
});
