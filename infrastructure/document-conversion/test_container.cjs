'use strict';
// Manual synthetic-only integration. Never reads application configuration.
const {spawnSync}=require('node:child_process');
const {mkdirSync,writeFileSync,readFileSync,rmSync}=require('node:fs');
const {join,resolve}=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const docker='C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const common=['--host','npipe:////./pipe/docker_engine'];
const image=process.argv[2];
assert.match(image||'',/^sha256:[0-9a-f]{64}$/,'Pass the inspected final image ID');
const source=resolve(__dirname),output=resolve(__dirname,'../../.local-test-output');
const directory=join(output,'docx-synthetic-'+process.pid);mkdirSync(directory,{recursive:true});
function cli(args,options={}){const r=spawnSync(docker,[...common,...args],{timeout:245000,maxBuffer:17*1024*1024,...options});assert.equal(r.error,undefined);assert.equal(r.status,0,String(r.stderr));return r.stdout;}
const flags=['--rm','--network','none','--read-only','--user','65532:65532','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','1536m','--memory-swap','1536m','--pids-limit','64','--tmpfs','/work:rw,noexec,nosuid,nodev,size=268435456,uid=65532,gid=65532,mode=0700'];
const sha=b=>createHash('sha256').update(b).digest('hex');
function frame(bytes){const magic=Buffer.from('SGTCADOCX1\n');assert.deepEqual(bytes.subarray(0,magic.length),magic);const size=bytes.readUInt32BE(magic.length);assert.ok(size>0&&size<=4096);const header=JSON.parse(bytes.subarray(magic.length+4,magic.length+4+size));const pdf=bytes.subarray(magic.length+4+size);return{header,pdf};}
const report={image,cases:[]};
try{
 const info=JSON.parse(cli(['run',...flags,'--entrypoint','/usr/local/bin/sgtca-converter-info',image]));
 report.info=info;
 const generate='import sys,base64,json;sys.path.insert(0,"/tests");import test_converter as t;c=t.c;cases={"portuguese":t.fixture(),"malformed":b"notzip","dtd":t.fixture(document="<!DOCTYPE a SYSTEM \'file:///etc/passwd\'><a/>"),"macro":t.fixture({"word/vbaProject.bin":"x"}),"external":t.fixture({"word/_rels/document.xml.rels":f\'<Relationships xmlns="{c.REL}"><Relationship Id="x" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="https://example.invalid/x"/></Relationships>\'})};print(json.dumps({k:base64.b64encode(v).decode() for k,v in cases.items()}))';
 const fixtures=JSON.parse(cli(['run',...flags,'--env','PYTHONDONTWRITEBYTECODE=1','--mount',`type=bind,source=${source},target=/tests,readonly`,'--entrypoint','/usr/bin/python3',image,'-c',generate]));
 for(const [name,encoded] of Object.entries({...fixtures,hash:fixtures.portuguese})){
  const bytes=Buffer.from(encoded,'base64'),path=join(directory,name+'.docx');writeFileSync(path,bytes,{flag:'wx'});
  const start=performance.now();const result=frame(cli(['run',...flags,'--mount',`type=bind,source=${path},target=/input/document.docx,readonly`,image,name==='hash'?'0'.repeat(64):sha(bytes)]));
  report.cases.push({name,...result.header,pdfBytes:result.pdf.length,elapsedMs:Math.round(performance.now()-start)});
  writeFileSync(join(output,'docx-converter-real.json'),JSON.stringify(report,null,2));
  if(name==='portuguese'){
   assert.equal(result.header.outcome,'clean',JSON.stringify(result.header));assert.equal(result.header.inputSha256,sha(bytes));assert.equal(result.header.outputSha256,sha(result.pdf));assert.equal(result.header.outputSize,result.pdf.length);assert.ok(result.pdf.subarray(0,5).equals(Buffer.from('%PDF-')));assert.ok(result.header.pages>=1&&result.header.pages<=300);assert.equal(result.header.imageVersion,undefined);
   for(const key of ['libreOfficeVersion','qpdfVersion','clamavVersion','databaseVersion','databaseTimestamp'])assert.equal(result.header[key],info[key]);
   writeFileSync(join(output,'docx-synthetic-portuguese.pdf'),result.pdf);writeFileSync(join(output,'docx-synthetic-portuguese.docx'),bytes);
  }else{assert.equal(result.header.outcome,'rejected');assert.equal(result.pdf.length,0);}
 }
 writeFileSync(join(output,'docx-converter-real.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{rmSync(directory,{recursive:true,force:true});}
