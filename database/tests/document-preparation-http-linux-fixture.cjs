'use strict';
// Linux synthetic fixture for the preparation HTTP journey, used only when the Windows/Docker
// scanner harness is unavailable. Express, service, gateway, dedicated API login and PostgreSQL
// are real; Auth is a fixed synthetic token, Storage is a private in-memory map and the
// inspection result is recorded through the real worker RPC with SYNTHETIC evidence.
// This does NOT exercise qpdf/ClamAV/Docker and must never be reported as antimalware evidence.
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {createApp}=require('../../src/app');
const {createPostgresGateway}=require('../../src/infra/postgres-gateway');
const {createDocumentPreparationService}=require('../../src/services/document-preparation-service');
function pdf(){
 const bodies=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\nendstream'];
 let text='%PDF-1.4\n';const offsets=[];
 bodies.forEach((body,i)=>{offsets.push(Buffer.byteLength(text));text+=`${i+1} 0 obj\n${body}\nendobj\n`;});
 const offset=Buffer.byteLength(text);text+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
 return Buffer.from(text+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
}
module.exports=async function({query,database,ids,lit}){
 const apiLogin='sgtca_http_'+randomBytes(8).toString('hex'),password=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
 const objects=new Map(),logger={log(){},error(){},info(){}};
 const result={scope:'local-synthetic-http-postgresql-linux-fixture',database,checks:[],limitations:[
  'Auth token validation is synthetic; Storage is a private in-memory map.',
  'Inspection was recorded by the real worker RPC with synthetic clean evidence; qpdf, ClamAV and Docker were NOT executed. Not antimalware evidence.'
 ]};
 let apiPool,server;
 query(`CREATE ROLE ${apiLogin} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(password)};GRANT sgtca_api TO ${apiLogin};GRANT CONNECT ON DATABASE ${database} TO ${apiLogin};`);
 try{
  apiPool=new Pool({host:'127.0.0.1',port:55432,database,user:apiLogin,password,ssl:false,max:2});apiPool.on('error',()=>{});
  const gateway=createPostgresGateway({pool:apiPool});
  await gateway.withActor({userId:ids.student},async tx=>{const r=await tx.query('SELECT current_user AS role,sgtca.exigir_ator() AS actor');assert.equal(r.rows[0].role,'sgtca_api');assert.equal(r.rows[0].actor,ids.student);});result.checks.push('effective API role and actor context');
  const storage={from(name){assert.equal(name,'documentos-tca');return {async upload(key,bytes,options){assert.equal(options.upsert,false);if(objects.has(key))return {error:true};objects.set(key,Buffer.from(bytes));return {data:{path:key}};},async download(key){return objects.has(key)?{data:new Blob([objects.get(key)],{type:'application/pdf'})}:{error:true};}};}};
  const service={...createDocumentPreparationService({gateway,storage}),async authenticate(value){assert.equal(value,token);return {userId:ids.student};}};
  const app=createApp({config:{nodeEnv:'test',serveStatic:false,corsOrigins:[],supabaseUrl:'http://localhost',supabaseAnonKey:'synthetic',maxUploadBytes:15*1024*1024},service,logger});
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const base='http://127.0.0.1:'+server.address().port;
  const prefix=`/api/aluno/projetos/${ids.project}/preparacoes`;
  const request=(suffix,options={})=>fetch(base+prefix+suffix,{...options,headers:{authorization:'Bearer '+token,...options.headers}});
  const bytes=pdf();
  const upload=await request('',{method:'POST',headers:{'content-type':'application/pdf','x-file-name':'synthetic.pdf','idempotency-key':randomUUID()},body:bytes});assert.equal(upload.status,201);
  const prepared=(await upload.json()).data;assert.equal(prepared.estado,'quarentena');assert.equal(prepared.chave_original,undefined);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)}`),'0');
  assert.equal((await request('/'+prepared.id+'/previa')).status,409);result.checks.push('HTTP upload quarantined, no official version and blocked preview');
  const claim=JSON.parse(query('BEGIN;SET LOCAL ROLE sgtca_document_worker;SELECT row_to_json(t) FROM sgtca.reivindicar_inspecao_documento_v2() t;COMMIT;'));assert.equal(claim.id_tentativa,prepared.id);
  const sha=query(`SELECT sha256_original FROM sgtca.tentativas_documento WHERE id=${lit(prepared.id)}`);
  query(`BEGIN;SET LOCAL ROLE sgtca_document_worker;SELECT sgtca.concluir_inspecao_documento(${lit(claim.id_tarefa)},${lit(claim.posse)},'limpo',${lit(sha)},'SyntheticLinuxFixture','0','{"estrutura_pdf":true,"antimalware":"limpo"}');COMMIT;`);
  const list=await request('');assert.equal(list.status,200);const ready=(await list.json()).data.itens.find(row=>row.id===prepared.id);assert.equal(ready.estado,'pronta_previa');result.checks.push('worker RPC persists clean preview without promotion (synthetic evidence)');
  const preview=await request('/'+prepared.id+'/previa');assert.equal(preview.status,200);assert.equal(preview.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await preview.arrayBuffer()),bytes);result.checks.push('authenticated HTTP preview matches uploaded bytes');
  const options={method:'POST',headers:{'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({versao_esperada:ready.versao_controle})};
  const confirmation=await request('/'+prepared.id+'/confirmacao',options);assert.equal(confirmation.status,200);assert.equal((await confirmation.json()).data.tentativa.estado,'confirmada');
  const replay=await request('/'+prepared.id+'/confirmacao',options);assert.equal(replay.status,200);assert.equal((await replay.json()).data.replay,true);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)} AND estado='pronto' AND inspecao_estado='aprovado' AND id_tentativa_origem=id`),'1');
  result.checks.push('explicit HTTP confirmation and replay create one official version');
  result.ok=true;return result;
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));if(apiPool)await apiPool.end();
  query(`REVOKE CONNECT ON DATABASE ${database} FROM ${apiLogin};DROP ROLE ${apiLogin};`);
 }
};
