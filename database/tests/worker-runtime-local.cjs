'use strict';
// Manual synthetic PostgreSQL + Docker integration. No dotenv, Auth or remote Storage.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomBytes,randomUUID,createHash} = require('node:crypto');
const {promisify} = require('node:util');
const {execFile} = require('node:child_process');
const {Readable} = require('node:stream');
const {Client,Pool} = require('pg');
const {createLocalTestClient} = require('./local-test-client.cjs');
const {configuration,PASSFILE,ROLE_SETUP,IDENTITY_SQL,errorSummary} = require('./pg-client-helper.cjs');
const {createRuntime} = require('../../src/document-worker-runtime');
const {createDocumentWorkerPostgresQueue} = require('../../src/infra/document-worker-postgres');
const root=path.resolve(__dirname,'../..');
const database='sgtca_test_'+randomBytes(8).toString('hex');
const student=randomUUID(),teacher=randomUUID(),project=randomUUID();
const login='sgtca_worker_test_'+randomBytes(8).toString('hex');
const password=randomBytes(32).toString('hex');
// Resolve the local tag once; all actual runs use and record its immutable ID.
let imageId = null;
const dockerPath='C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const exec=promisify(execFile);
const env=Object.fromEntries(['SystemRoot','WINDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const options={env,shell:false,windowsHide:true,timeout:30000,maxBuffer:65536};
const report={scope:'local-synthetic-runtime-postgresql-docker',database,imageId,checks:{},limitations:[
 'Auth and Storage are synthetic; storage injects an in-memory object stream.',
 'Synthetic fixtures are inserted by sandbox administrator; upload HTTP journey is not tested.',
 'No malware, remote services, deployment, Linux or production certification. New synthetic database is retained; test login is removed.'
]};
const lit=x=>"'"+String(x).replaceAll("'","''")+"'";
const {raw}=createLocalTestClient({database});
function sql(text,db){const r=raw(text,db);if(r.code!==0){report.sqlDiagnostic=r.err;throw Error('sandbox_sql_failed');}return r.out;}
function minimalPdf(active = false) {
    const objects = [active ? '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (void 0) >> >>' : '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>',
        '<< /Length 0 >>\nstream\nendstream'];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const [index, body] of objects.entries()) {
        offsets.push(Buffer.byteLength(pdf));
        pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    }
    const xref = Buffer.byteLength(pdf);
    pdf += 'xref\n0 5\n0000000000 65535 f \n';
    pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
    pdf += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(pdf);
}

async function restrictWindowsDirectory(directory) {
    // Protect only the newly created directory; preserve all parent/host policies.
    const literal = directory.replace(/'/g, "''");
    const script = `$ErrorActionPreference='Stop'; $p='${literal}'; `
        + '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User; '
        + '$acl=New-Object System.Security.AccessControl.DirectorySecurity; '
        + '$acl.SetAccessRuleProtection($true,$false); $acl.SetOwner($sid); '
        + "$ids=@($sid.Value,'S-1-5-18','S-1-5-32-544') | Select-Object -Unique; "
        + 'foreach($id in $ids){ $s=New-Object System.Security.Principal.SecurityIdentifier($id); '
        + "$r=New-Object System.Security.AccessControl.FileSystemAccessRule($s,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($r) }; "
        + 'Set-Acl -LiteralPath $p -AclObject $acl; $actual=Get-Acl -LiteralPath $p; '
        + "if(-not $actual.AreAccessRulesProtected){throw 'acl_not_protected'}; "
        + '$rules=$actual.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]); '
        + "if($rules.Count -ne $ids.Count){throw 'unexpected_acl_count'}; "
        + "foreach($r in $rules){if($r.IsInherited -or $r.AccessControlType -ne 'Allow' -or $r.IdentityReference.Value -notin $ids -or $r.FileSystemRights -ne 'FullControl'){throw 'unexpected_acl_rule'}}; "
        + "Write-Output 'restricted_current_user_system_administrators'";
    const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = await exec(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options);
    assert.equal(result.stdout.trim(), 'restricted_current_user_system_administrators');
}


async function main(){
 let admin,tempRoot,roleCreated=false;
 try{
  report.stage='sandbox';
  assert.match(sql(IDENTITY_SQL,'postgres'),/^sgtca_local\|127\.0\.0\.1(?:\/32)?\|55432$/);
  sql(ROLE_SETUP,'postgres');sql('CREATE DATABASE '+database+';','postgres');
  sql(readFileSync(path.join(__dirname,'local-platform.sql'),'utf8'));
  sql("SET sgtca.allow_destructive_bootstrap='yes';\n"+readFileSync(path.join(root,'sgtca_infraestrutura.sql'),'utf8'));
  sql(readFileSync(path.join(root,'rpc_inscrever_aluno.sql'),'utf8'));
  const files=(await fs.readdir(path.join(root,'database/migrations'))).filter(f=>/^\d{12}_.*\.sql$/.test(f)).sort();
  assert.ok(files.length >= 43 && files.includes('202610280043_contextual_advisor_review_write.sql'),
   'Core worker/review migration history must be present; record the full applied count below.');
  for(const file of files){
   if(file.startsWith('202610060038')){
    // Legacy synthetic project before contextual insert restrictions. No trigger bypass.
    sql(`INSERT INTO public.usuarios(id,nome,email,funcao) VALUES(${lit(student)},'Aluno sintético',${lit(student+'@example.test')},'aluno'),(${lit(teacher)},'Professor sintético',${lit(teacher+'@example.test')},'professor');
      INSERT INTO public.projetos_tca(id,id_aluno,id_professor,tema_proposto,status) VALUES(${lit(project)},${lit(student)},${lit(teacher)},'Pesquisa sintética','em_producao');`);
   }
   report.stage='migration_'+file;sql(readFileSync(path.join(root,'database/migrations',file),'utf8'));
  }
  report.checks.migrationsApplied=files.length;
  for(const name of Object.keys(process.env))if(/^PG/i.test(name))delete process.env[name];
  process.env.PGPASSFILE=PASSFILE;
  admin=new Client(configuration({database,testDatabase:database}));await admin.connect();
  await admin.query('CREATE ROLE '+login+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '+lit(password));roleCreated=true;
  await admin.query('GRANT sgtca_document_worker TO '+login);
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await admin.query('GRANT CONNECT ON DATABASE '+database+' TO '+login);
  const workerConfig={host:'127.0.0.1',port:55432,user:login,password,database,ssl:false,max:2};
  const workerPool=new Pool(workerConfig);workerPool.on('error',()=>{});
  try{
   report.stage='negative_permissions';
   const queue=createDocumentWorkerPostgresQueue({pool:workerPool});
   const denied=async(text)=>{await assert.rejects(()=>workerPool.query(text),e=>e.code==='42501');};
   await denied("UPDATE public.versoes_projeto SET inspecao_estado='aprovado'");
   await denied('SELECT * FROM sgtca.tarefas_inspecao_documento');
   await denied('SET ROLE sgtca_api');await denied('SET ROLE sgtca_owner');
   await denied('CREATE TABLE public.worker_forbidden(id int)');
   report.checks.workerSqlGrantsDenied=true;
   const privilegedPool=new Pool(configuration({database,testDatabase:database}));
   try{await assert.rejects(()=>createDocumentWorkerPostgresQueue({pool:privilegedPool}).claim(),/document_worker_principal_unsafe/);}
   finally{await privilegedPool.end();}
   report.checks.privilegedLoginRefused=true;
   report.stage='ownership';
   const fake={id_tarefa:randomUUID(),posse:randomUUID(),resultado:'limpo',sha256_observado:'a'.repeat(64),ferramenta:'synthetic-test',versao_ferramenta:'1',evidencia:{estrutura_pdf:true,antimalware:'limpo'}};
   await assert.rejects(()=>queue.finish(fake),/POSSE_INSPECAO_INVALIDA/);
   report.checks.unknownOwnershipDenied=true;
   tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'sgtca-runtime-synthetic-'));await restrictWindowsDirectory(tempRoot);await require('../../src/document-worker-config').validateWorkerTempRoot(tempRoot);report.checks.productionTempValidation=true;
   const observed=(await exec(dockerPath,['--host','npipe:////./pipe/docker_engine','image','inspect','sgtca-inspector:local','--format','{{.Id}}'],options)).stdout.trim();
   assert.match(observed, /^sha256:[a-f0-9]{64}$/);
   imageId = observed;
   report.imageId = imageId;
   const objects=new Map();
   async function seed(bytes){const id=randomUUID(),key=project+'/'+id+'/original.pdf';objects.set(key,bytes);
    await admin.query(`INSERT INTO public.versoes_projeto(id,id_projeto,numero_versao,nome_original,tipo_original,tamanho_original,sha256_original,chave_original,estado,enviado_por) VALUES($1,$2,(SELECT coalesce(max(numero_versao),0)+1 FROM public.versoes_projeto WHERE id_projeto=$2),'synthetic.pdf','application/pdf',$3,$4,$5,'quarentena',$6)`,[id,project,bytes.length,createHash('sha256').update(bytes).digest('hex'),key,student]);return id;}
   const heldId=await seed(minimalPdf());const claims=await Promise.all([queue.claim(),queue.claim()]);assert.equal(claims.filter(Boolean).length,1);let claim=claims.find(Boolean);assert.equal(claim.id_versao,heldId);
   assert.equal(await queue.claim(),null);report.checks.noDuplicateClaim=true;
   await assert.rejects(()=>queue.finish({...fake,id_tarefa:claim.id_tarefa}),/POSSE_INSPECAO_INVALIDA/);
   const staleClaim=claim;
   await admin.query(`UPDATE sgtca.tarefas_inspecao_documento SET posse_ate=clock_timestamp()-interval '1 second' WHERE id=$1`,[claim.id_tarefa]);
   await assert.rejects(()=>queue.finish({...fake,id_tarefa:claim.id_tarefa,posse:claim.posse}),/POSSE_INSPECAO_INVALIDA/);
   report.checks.expiredOwnershipDenied=true;
   claim=await queue.claim();assert.equal(claim.id_tarefa,staleClaim.id_tarefa);assert.notEqual(claim.posse,staleClaim.posse);
   await assert.rejects(()=>queue.finish({...fake,id_tarefa:staleClaim.id_tarefa,posse:staleClaim.posse}),/POSSE_INSPECAO_INVALIDA/);
   report.checks.reclaimedOwnershipDenied=true;
   // Release only this synthetic pre-runtime claim through the actual completion RPC.
   await queue.finish({...fake,id_tarefa:claim.id_tarefa,posse:claim.posse,resultado:'falha_transitoria',sha256_observado:null,evidencia:{motivo:'erro_interno'}});
   await admin.query(`UPDATE sgtca.tarefas_inspecao_documento SET proxima_tentativa_em=clock_timestamp()-interval '1 second' WHERE id=$1`,[claim.id_tarefa]);
   class DedicatedPool extends Pool{constructor(){super(workerConfig);}}
   const runtime=createRuntime({Pool:DedicatedPool,createClient:()=>({}),loadConfig:async()=>({tempRoot,dockerPath,imageId,maxDatabaseAgeHours:24,databaseUrl:'synthetic-injected',storageUrl:'synthetic-injected',storageKey:'synthetic-injected'}),
    createStorage:()=>({openReadStream:async key=>{assert(objects.has(key));return Readable.from([objects.get(key)]);}})});
   async function runAndVerify(id,status,state){report.stage='runtime_'+status;const outcome=await runtime.run({});report.lastRuntimeStatus=outcome.status;assert.deepEqual(outcome,{status});
    const r=await admin.query('SELECT estado,inspecao_estado FROM public.versoes_projeto WHERE id=$1',[id]);assert.deepEqual(r.rows,[state]);
    const evidence=await admin.query('SELECT resultado FROM sgtca.resultados_inspecao_documento WHERE id_versao=$1 ORDER BY registrada_em DESC LIMIT 1',[id]);assert.equal(evidence.rows[0].resultado,status);}
   await runAndVerify(heldId,'limpo',{estado:'pronto',inspecao_estado:'aprovado'});report.checks.validPdfPersistedClean=true;
   const invalid=await seed(Buffer.from('Synthetic invalid PDF without a cross-reference table.'));
   await runAndVerify(invalid,'rejeitado',{estado:'rejeitado',inspecao_estado:'rejeitado'});report.checks.invalidPdfPersistedRejected=true;
   assert.deepEqual(await runtime.run({}),{status:'idle'});report.checks.queueDrained=true;
   assert.deepEqual(await fs.readdir(tempRoot),[]);report.checks.temporaryFilesRemoved=true;
  }finally{await workerPool.end();}
 }finally{
  if(admin){if(roleCreated){await admin.query('REVOKE CONNECT ON DATABASE '+database+' FROM '+login);await admin.query('DROP ROLE '+login);report.checks.syntheticLoginRemoved=true;}await admin.end();}
  if(tempRoot)await fs.rm(tempRoot,{recursive:true,force:true});
 }
 report.stage='completed';
}
main().then(()=>{report.passed=true;console.log(JSON.stringify(report,null,2));}).catch((error)=>{report.diagnostic=errorSummary(error);report.passed=false;report.failure='Local synthetic verification failed at recorded stage; no approval granted.';console.log(JSON.stringify(report,null,2));process.exitCode=1;});








