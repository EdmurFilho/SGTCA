'use strict';
// Linux homologation runner for 047 on a fresh synthetic cluster (127.0.0.1:55432).
// 1) runs the unchanged preparation suite with its optional HTTP step routed to the Linux
//    fixture (no Docker/ClamAV; synthetic inspection evidence), 2) publishes that evidence where
//    the unchanged 047 harness reads it, 3) runs the unchanged 047 harness in a child process.
// Existing harness files are not modified. Never point this at a non-synthetic database.
const Module=require('node:module'),path=require('node:path'),fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const stage=process.argv[2];
if(stage==='prepare'){
 const original=path.join(__dirname,'document-preparation-http-runtime.cjs'),replacement=path.join(__dirname,'document-preparation-http-linux-fixture.cjs');
 const resolve=Module._resolveFilename;
 Module._resolveFilename=function(request,parent,...rest){const file=resolve.call(this,request,parent,...rest);return file===original?replacement:file;};
 process.env.SGTCATEST_PREPARATION_HTTP='1';
 require('./document-preparations-local.cjs');
}else{
 const run=args=>spawnSync(process.execPath,args,{stdio:'inherit',env:process.env});
 const prepare=run([__filename,'prepare']);
 if(prepare.status!==0){process.exitCode=1;return;}
 const evidence=JSON.parse(fs.readFileSync(path.join(root,'.local-postgres/document-preparations-evidence.json'),'utf8'));
 if(evidence.ok!==true||evidence.scope!=='synthetic-local-postgresql-preparations'){process.exitCode=1;return;}
 fs.writeFileSync(path.join(root,'.local-test-output/document-preparations-sql.json'),JSON.stringify(evidence,null,2));
 const delivery=run([path.join(__dirname,'official-delivery-v2-local.cjs')]);
 process.exitCode=delivery.status===0?0:1;
}
