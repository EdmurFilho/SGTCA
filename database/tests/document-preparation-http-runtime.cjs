'use strict';
// Auth/Storage are local synthetic adapters; Express, gateway, PostgreSQL and Docker inspection are real.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const {promisify}=require('node:util');
const {execFile}=require('node:child_process');
const {Readable}=require('node:stream');
const {Pool}=require('pg');
const {createApp}=require('../../src/app');
const {createPostgresGateway}=require('../../src/infra/postgres-gateway');
const {createDocumentPreparationService}=require('../../src/services/document-preparation-service');
const {createRuntime}=require('../../src/document-worker-runtime');
const exec=promisify(execFile);
function pdf(){
 const bodies=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\nendstream'];
 let text='%PDF-1.4\n';const offsets=[];
 bodies.forEach((body,i)=>{offsets.push(Buffer.byteLength(text));text+=`${i+1} 0 obj\n${body}\nendobj\n`;});
 const offset=Buffer.byteLength(text);text+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
 return Buffer.from(text+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
}
module.exports=async function({query,database,ids,lit}){
 const apiLogin='sgtca_http_'+randomBytes(8).toString('hex'),workerLogin='sgtca_scan_'+randomBytes(8).toString('hex');
 const password=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
 const config={host:'127.0.0.1',port:55432,database,password,ssl:false,max:2};
 const objects=new Map(),logger={log(){},error(){},info(){}};
 let apiPool,server,tempRoot;const result={scope:'local-synthetic-http-postgresql-docker',database,checks:[],limitations:['Auth token validation is synthetic; Storage is a private in-memory map. No real Auth/Storage, deployment or malware sample.']};
 query(`CREATE ROLE ${apiLogin} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(password)};GRANT sgtca_api TO ${apiLogin};GRANT CONNECT ON DATABASE ${database} TO ${apiLogin};CREATE ROLE ${workerLogin} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(password)};GRANT sgtca_document_worker TO ${workerLogin};GRANT CONNECT ON DATABASE ${database} TO ${workerLogin};`);
 try{
  apiPool=new Pool({...config,user:apiLogin});apiPool.on('error',()=>{});
  const gateway=createPostgresGateway({pool:apiPool});
  await gateway.withActor({userId:ids.student},async tx=>{const r=await tx.query('SELECT current_user AS role,sgtca.exigir_ator() AS actor');assert.equal(r.rows[0].role,'sgtca_api');assert.equal(r.rows[0].actor,ids.student);});result.checks.push('effective API role and actor context');
  const storage={from(name){assert.equal(name,'documentos-tca');return {async upload(key,bytes,options){assert.equal(options.upsert,false);if(objects.has(key))return {error:true};objects.set(key,Buffer.from(bytes));return {data:{path:key}};},async download(key){return objects.has(key)?{data:new Blob([objects.get(key)],{type:'application/pdf'})}:{error:true};}};}};
  const service={...createDocumentPreparationService({gateway,storage}),async authenticate(value){assert.equal(value,token);return {userId:ids.student};}};
  const app=createApp({config:{nodeEnv:'test',serveStatic:false,corsOrigins:[],supabaseUrl:'http://localhost',supabaseAnonKey:'synthetic',maxUploadBytes:15*1024*1024},service,logger});
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const base='http://127.0.0.1:'+server.address().port;
  const prefix=`/api/aluno/projetos/${ids.project}/preparacoes`;
  async function request(suffix,options={}){return fetch(base+prefix+suffix,{...options,headers:{authorization:'Bearer '+token,...options.headers}});}
  const bytes=pdf(),uploadKey=randomUUID();
  const upload=await request('',{method:'POST',headers:{'content-type':'application/pdf','x-file-name':'synthetic.pdf','idempotency-key':uploadKey},body:bytes});assert.equal(upload.status,201);const prepared=(await upload.json()).data;assert.equal(prepared.estado,'quarentena');assert.equal(prepared.versao_confirmada,null);assert.equal(prepared.chave_original,undefined);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)}`),'0');
  assert.equal((await request('/'+prepared.id+'/previa')).status,409);result.checks.push('HTTP upload quarantined, no official version and blocked preview');
  tempRoot=await fs.mkdtemp(path.join(process.env.TEMP,'sgtca-preparation-http-'));
  const script=`$ErrorActionPreference='Stop'; $p='${tempRoot.replaceAll("'","''")}'; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=New-Object Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($true,$false);$acl.SetOwner($sid); foreach($id in @($sid.Value,'S-1-5-18','S-1-5-32-544')){$principal=New-Object Security.Principal.SecurityIdentifier($id);$r=New-Object Security.AccessControl.FileSystemAccessRule($principal,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.AddAccessRule($r)};Set-Acl -LiteralPath $p -AclObject $acl`;
  await exec(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from("Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1');"+script,'utf16le').toString('base64')],{windowsHide:true,timeout:10000,env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR}}).catch(()=>{throw Error('INTEGRATION_TEMP_ACL_FAILED');});
  const dockerPath='C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
  const dockerOptions={windowsHide:true,timeout:30000,maxBuffer:65536,env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR}};
  const imageId=(await exec(dockerPath,['--host','npipe:////./pipe/docker_engine','image','inspect','sgtca-inspector:local','--format','{{.Id}}'],dockerOptions).catch(()=>{throw Error('INTEGRATION_DOCKER_IMAGE_UNAVAILABLE');})).stdout.trim();assert.match(imageId,/^sha256:[a-f0-9]{64}$/);result.imageId=imageId;
  class DedicatedPool extends Pool{constructor(){super({...config,user:workerLogin});}}
  const runtime=createRuntime({Pool:DedicatedPool,createClient:()=>({}),loadConfig:async()=>({tempRoot,dockerPath,imageId,maxDatabaseAgeHours:24,databaseUrl:'synthetic-injected',storageUrl:'http://127.0.0.1:9',storageKey:'synthetic-injected'}),createStorage:()=>({openReadStream:async key=>{assert(objects.has(key));return Readable.from([objects.get(key)]);}})});
  assert.deepEqual(await runtime.run({}),{status:'limpo'});
  const list=await request('');assert.equal(list.status,200);const ready=(await list.json()).data.itens.find(row=>row.id===prepared.id);assert.equal(ready.estado,'pronta_previa');assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)}`),'0');result.checks.push('real v2 queue and Docker scanner persist clean preview without promotion');
  const preview=await request('/'+prepared.id+'/previa');assert.equal(preview.status,200);assert.equal(preview.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await preview.arrayBuffer()),bytes);result.checks.push('authenticated HTTP preview matches uploaded bytes');
  const actionKey=randomUUID(),options={method:'POST',headers:{'content-type':'application/json','idempotency-key':actionKey},body:JSON.stringify({versao_esperada:ready.versao_controle})};
  const confirmation=await request('/'+prepared.id+'/confirmacao',options);assert.equal(confirmation.status,200);const confirmed=(await confirmation.json()).data;assert.equal(confirmed.tentativa.estado,'confirmada');
  const replay=await request('/'+prepared.id+'/confirmacao',options);assert.equal(replay.status,200);assert.equal((await replay.json()).data.replay,true);
  assert.equal(query(`SELECT count(*) FROM public.versoes_projeto WHERE id=${lit(prepared.id)} AND estado='pronto' AND inspecao_estado='aprovado' AND id_tentativa_origem=id`),'1');assert.equal(query(`SELECT count(*) FROM sgtca.tarefas_inspecao_documento WHERE id_tentativa=${lit(prepared.id)} OR id_versao=${lit(prepared.id)}`),'1');assert.deepEqual(await fs.readdir(tempRoot),[]);result.checks.push('explicit HTTP confirmation and replay create one official version without second task; temporary files removed');
  result.ok=true;return result;
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));if(apiPool)await apiPool.end();
  query(`REVOKE CONNECT ON DATABASE ${database} FROM ${apiLogin},${workerLogin};DROP ROLE ${apiLogin};DROP ROLE ${workerLogin};`);
  if(tempRoot){const resolved=path.resolve(tempRoot),parent=path.resolve(process.env.TEMP);assert.equal(path.dirname(resolved),parent);assert.ok(path.basename(resolved).startsWith('sgtca-preparation-http-'));await fs.rm(resolved,{recursive:true,force:true});}
 }
};
