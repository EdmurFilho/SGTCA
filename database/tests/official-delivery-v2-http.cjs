'use strict';
// Real Express/service/gateway/PostgreSQL; Auth and Storage remain explicitly synthetic.
const assert=require('node:assert/strict'),{Pool}=require('pg'),{randomBytes,createHash}=require('node:crypto');
const {createApp}=require('../../src/app');
const {createSgtcaService}=require('../../src/services/sgtca-service');
const {createPostgresGateway}=require('../../src/infra/postgres-gateway');
function pdf(){const bodies=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\nendstream'];let text='%PDF-1.4\n';const offsets=[];bodies.forEach((body,i)=>{offsets.push(Buffer.byteLength(text));text+=`${i+1} 0 obj\n${body}\nendobj\n`;});const offset=Buffer.byteLength(text);text+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');return Buffer.from(text+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);}
module.exports=async function({query,database,lit,project,student,teacher,member,board,version,coordinator}){
 const login='sgtca_delivery_'+randomBytes(8).toString('hex'),password=randomBytes(32).toString('hex');
 const bytes=pdf(),sha=createHash('sha256').update(bytes).digest('hex'),key=project+'/'+version+'/original.pdf';
 assert.equal(query(`SELECT sha256_original FROM public.versoes_projeto WHERE id=${lit(version)}`),sha,'Use the actual prior Docker-scanned PDF fixture');
 query(`CREATE ROLE ${login} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(password)};GRANT sgtca_api TO ${login};GRANT CONNECT ON DATABASE ${database} TO ${login}`);
 let pool,server,reads=0,duringRead=null,changed=false;
 try{
  pool=new Pool({host:'127.0.0.1',port:55432,database,user:login,password,ssl:false,max:2});pool.on('error',()=>{});
  const identities=new Map([[randomBytes(24).toString('hex'),student],[randomBytes(24).toString('hex'),teacher],[randomBytes(24).toString('hex'),member]]),token=id=>[...identities].find(([,value])=>value===id)[0];
  const admin={auth:{async getUser(value){return {data:{user:identities.has(value)?{id:identities.get(value)}:null}};}},storage:{from(bucket){assert.equal(bucket,'documentos-tca');return {async download(k){assert.equal(k,key);reads++;if(duringRead)await duringRead();const output=Buffer.from(bytes);if(changed)output[output.length-1]^=1;return {data:new Blob([output],{type:'application/pdf'})};}};}}};
  const service=createSgtcaService({auth:admin.auth,storage:admin.storage,postgresGateway:createPostgresGateway({pool})});
  const app=createApp({service,logger:{log(){},error(){}},config:{nodeEnv:'test',serveStatic:false,corsOrigins:[],supabaseUrl:'http://localhost',supabaseAnonKey:'synthetic'}});
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const origin='http://127.0.0.1:'+server.address().port;
  async function request(id,path){return fetch(origin+path,{headers:{authorization:'Bearer '+token(id),'x-request-id':'official-v2-real-context'}});}
  const studentPath=`/api/aluno/projeto/versoes/${version}/arquivo?project=${project}`,teacherPath=`/api/professor/projetos/${project}/versoes/${version}/previa`,boardPath=`/api/board/${board}/versions/${version}/preview`;
  for(const [id,path]of [[student,studentPath],[teacher,teacherPath],[member,boardPath]]){const response=await request(id,path);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(response.headers.get('content-type'),'application/pdf');assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);}
  changed=true;for(const [id,path]of [[student,studentPath],[teacher,teacherPath],[member,boardPath]]){const response=await request(id,path);assert.equal(response.status,503);assert.ok(!(await response.text()).includes(key));}changed=false;
  for(const [id,path]of [[student,studentPath],[teacher,teacherPath]]){
   duringRead=()=>query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=clock_timestamp()-interval '1 second' WHERE id_usuario=${lit(id)} AND revogada_em IS NULL`);
   try{const before=reads,response=await request(id,path);assert.notEqual(response.status,200);assert.equal(reads,before+1);assert.ok(!(await response.text()).includes('%PDF-'));}finally{duringRead=null;query(`UPDATE sgtca.atribuicoes_funcoes SET fim_em=NULL WHERE id_usuario=${lit(id)} AND revogada_em IS NULL`);}
  }
  duringRead=()=>query(`UPDATE sgtca.bancas_projeto SET leitura_liberada=false WHERE id=${lit(board)}`);
  try{const before=reads,response=await request(member,boardPath);assert.equal(response.status,409);assert.equal(reads,before+1);assert.ok(!(await response.text()).includes('%PDF-'));}finally{duringRead=null;query(`UPDATE sgtca.bancas_projeto SET leitura_liberada=true WHERE id=${lit(board)}`);}
  assert.equal(query(`SELECT bool_and(request_id='official-v2-real-context' AND metadados->>'artefato'='original' AND NOT metadados ?| ARRAY['chave_entrega','nome_entrega','sha256_entrega']) FROM sgtca.eventos_auditoria WHERE request_id='official-v2-real-context' AND acao LIKE '%entrega_v2_autorizada'`),'t');
  return {ok:true,checks:['real HTTP official PDF bytes match the inspected preparation fixture for student/teacher/board','same-size/header altered bytes blocked for all three actors','student/teacher contextual grant revoked during Storage blocks HTTP bytes','board reading gate revoked during Storage blocks HTTP bytes','both authorizations audit request/usage/artifact without private metadata'],reads};
 }finally{if(server)await new Promise(resolve=>server.close(resolve));if(pool)await pool.end();query(`REVOKE CONNECT ON DATABASE ${database} FROM ${login};DROP ROLE ${login}`);}
};
