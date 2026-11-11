'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {Readable,PassThrough}=require('node:stream');
const {secureTestTempRoot}=require('./helpers/document-worker-private-temp');
const {createDocumentConversionContainer}=require('../src/infra/document-conversion-container');
const {MAGIC}=require('../src/document-conversion-protocol');
const imageId='sha256:'+'a'.repeat(64);
const source=Buffer.from('synthetic DOCX transport input');
const hash=createHash('sha256').update(source).digest('hex');
const pdf=Buffer.from('%PDF-1.7\nsynthetic transport PDF');
const databaseTimestamp=new Date().toISOString();
const tools=()=>({schemaVersion:1,libreOfficeVersion:'25.2.3',qpdfVersion:'12.2.0',clamavVersion:'1.4.6',databaseVersion:28000,databaseTimestamp});
function frame({body=pdf,header:extra={}}={}) {
 const {schemaVersion,...evidence}=tools();
 const header={schema:1,outcome:'clean',inputSha256:hash,outputSha256:createHash('sha256').update(body).digest('hex'),outputSize:body.length,pages:1,...evidence,...extra};
 const json=Buffer.from(JSON.stringify(header));const size=Buffer.alloc(4);size.writeUInt32BE(json.length);
 return Buffer.concat([MAGIC,size,json,body]);
}
async function scope(fn){const root=await fs.mkdtemp(path.join(os.tmpdir(),'sgtca-conversion-container-'));await fs.chmod(root,0o700);await secureTestTempRoot(root);
 const file=path.join(root,'original.docx');await fs.writeFile(file,source,{mode:0o600,flag:'wx'});
 try{await fn(root,file);}finally{await fs.rm(root,{recursive:true,force:true});}}
function fixture(root,options={}) {
 const calls=[];let killed=0;
 const execute=async(executable,args,opts)=>{
  calls.push({executable,args,opts});
  if(args.includes('inspect'))return {code:0,stdout:options.inspect??imageId+'\n'};
  if(args.includes('/usr/local/bin/sgtca-converter-info'))return options.preflight??{code:0,stdout:JSON.stringify(tools())};
  if(args.includes('rm')){options.onRemove?.();return options.remove??{code:0,stdout:''};}
  if(args.includes('ls'))return options.absent??{code:0,stdout:''};
  throw Error('unexpected synthetic command');
 };
 const launch=(executable,args,env)=>{calls.push({executable,args,env});
  const process={stdout:options.stream??Readable.from([options.frame??frame()]),completion:options.completion??Promise.resolve({code:options.code??0}),kill(){killed++;}};
  options.onLaunch?.(process);return process;
 };
 const adapter=createDocumentConversionContainer({dockerPath:process.platform==='win32'?'C:\\synthetic\\docker.exe':'/synthetic/docker',imageId,tempRoot:root,execute,launch});
 return {adapter,calls,killed:()=>killed};
}
test('converter validates immutable local image and exact tool evidence before running',()=>scope(async(root,file)=>{
 const f=fixture(root);assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash})).error,'converter_preflight_required');assert.equal(f.calls.length,0);
 assert.equal((await f.adapter.preflight()).imageId,imageId);
 const result=await f.adapter.convert({inputPath:file,expectedHash:hash,timeoutMs:20000});
 assert.equal(result.imageId,imageId);assert.deepEqual(await fs.readFile(result.outputPath),pdf);
 const runs=f.calls.filter(c=>c.args.includes('run'));assert.equal(runs.length,2);
 for(const call of runs){
  for(const flag of ['--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65532:65532','--pids-limit=64','--memory=1536m','--memory-swap=1536m','--cpus=1','--log-driver=none'])assert.ok(call.args.includes(flag),flag);
  assert.ok(call.args.includes('--tmpfs=/work:rw,noexec,nosuid,nodev,size=256m,mode=700,uid=65532,gid=65532'));
  assert.equal(call.args.includes('--privileged'),false);assert.equal(call.args.includes('--volume'),false);
  const env=call.env??call.opts.env;assert.ok(Object.keys(env).every(k=>['LANG','LC_ALL','SystemRoot','WINDIR'].includes(k)));
 }
 assert.deepEqual(runs[1].args.slice(-2),[imageId,hash]);
 assert.equal(runs[1].args[runs[1].args.indexOf('--mount')+1],`type=bind,source=${file},target=/input/document.docx,readonly`);
 assert.deepEqual(f.calls.slice(-2).map(c=>c.args[2]),['rm','container']);
 assert.ok(f.calls.filter(c=>c.args.includes('rm')||c.args.includes('ls')).every(c=>c.opts.timeoutMs===5000));
 await fs.unlink(result.outputPath);
}));
test('preflight rejects image mismatch, duplicate schema, old scanner and stale signatures',()=>scope(async(root,file)=>{
 for(const opts of [{inspect:'sha256:'+'b'.repeat(64)},{preflight:{code:0,stdout:JSON.stringify({...tools(),schemaVersion:2})}},{preflight:{code:0,stdout:JSON.stringify({...tools(),clamavVersion:'1.4.3'})}},{preflight:{code:0,stdout:JSON.stringify({...tools(),databaseTimestamp:'2000-01-01T00:00:00Z'})}},{preflight:{code:0,stdout:'{"schemaVersion":1,"schemaVersion":1}'}},{preflight:{code:1,stdout:JSON.stringify(tools())}}]){
  const f=fixture(root,opts);assert.ok((await f.adapter.preflight()).error);assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash})).error,'converter_preflight_required');assert.equal(f.calls.some(c=>c.args.includes('/usr/local/bin/sgtca-document-convert')),false);
 }
}));
test('failed cleanup latches runtime and refuses reuse even after valid output',()=>scope(async(root,file)=>{
 for(const option of ['remove','absent']){
  const options={};const f=fixture(root,options);await f.adapter.preflight();
  options[option]=option==='remove'?{code:1,stdout:''}:{code:0,stdout:'still-present\n'};
  assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash})).error,'container_cleanup_failure');
  // Limpeza inconclusiva agora deixa bloqueio durável (.pending + .blocked); asserção anterior ['original.docx'] ampliada.
  assert.deepEqual(await fs.readdir(root),['.sgtca-blocks','original.docx']);
  assert.deepEqual((await fs.readdir(path.join(root,'.sgtca-blocks'))).map(n=>n.split('.').pop()).sort(),['blocked','pending']);
  const count=f.calls.length;assert.ok((await f.adapter.preflight()).error);assert.ok((await f.adapter.convert({inputPath:file,expectedHash:hash})).error);assert.equal(f.calls.length,count);
  await fs.rm(path.join(root,'.sgtca-blocks'),{recursive:true,force:true}); // limpeza manual do fixture entre iterações
 }
}));
test('nonzero exit, extra bytes, hash mismatch and hostile input never return a PDF',()=>scope(async(root,file)=>{
 for(const options of [{code:137},{frame:Buffer.concat([frame(),Buffer.from('extra')])},{frame:frame({header:{outputSha256:'b'.repeat(64)}})}]){
  const f=fixture(root,options);await f.adapter.preflight();assert.ok((await f.adapter.convert({inputPath:file,expectedHash:hash})).error);assert.deepEqual(await fs.readdir(root),['original.docx']);
 }
 const f=fixture(root);await f.adapter.preflight();
 for(const changes of [{expectedHash:'b'.repeat(64)},{expectedHash:hash.toUpperCase()},{timeoutMs:10000},{timeoutMs:240001},{inputPath:path.join(root,'..','outside.docx')},{signal:AbortSignal.abort()}]){
  assert.ok((await f.adapter.convert({inputPath:file,expectedHash:hash,...changes})).error);
 }
 assert.equal(f.calls.some(c=>c.args.includes('/usr/local/bin/sgtca-document-convert')),false);
}));
test('cancellation interrupts silent pipe and missing process completion, then confirms removal',()=>scope(async(root,file)=>{
 for(const noEOF of [true,false]){
  const controller=new AbortController();const options={stream:noEOF?new PassThrough():Readable.from([frame()]),completion:new Promise(()=>{}),onLaunch:()=>setTimeout(()=>controller.abort(),500)};
  const f=fixture(root,options);await f.adapter.preflight();
  assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash,signal:controller.signal})).error,'conversion_timeout_or_cancelled');
  assert.ok(f.killed()>0);assert.deepEqual(await fs.readdir(root),['original.docx']);assert.deepEqual(f.calls.slice(-2).map(c=>c.args[2]),['rm','container']);
 }
}));
test('clean metadata must match the exact preflight toolchain and signature base',()=>scope(async(root,file)=>{
 for(const header of [{libreOfficeVersion:'25.2.4'},{qpdfVersion:'12.3.0'},{clamavVersion:'1.4.7'},{databaseVersion:28001},{databaseTimestamp:new Date(Date.parse(databaseTimestamp)-1000).toISOString()}]){
  const f=fixture(root,{frame:frame({header})});await f.adapter.preflight();
  assert.ok((await f.adapter.convert({inputPath:file,expectedHash:hash})).error);
  assert.deepEqual(await fs.readdir(root),['original.docx']);
 }
}));
test('actual missing executable cannot emit an unhandled stdout error before consumption',()=>scope(async(root,file)=>{
 const calls=[];
 const adapter=createDocumentConversionContainer({dockerPath:path.join(root,'not-installed','docker'+(process.platform==='win32'?'.exe':'')),imageId,tempRoot:root,
  execute:async(_executable,args)=>{calls.push(args);return {code:0,stdout:args.includes('inspect')?imageId:args.includes('run')?JSON.stringify(tools()):''};}});
 assert.equal((await adapter.preflight()).imageId,imageId);
 assert.ok((await adapter.convert({inputPath:file,expectedHash:hash})).error);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(await fs.readdir(root),['original.docx']);assert.ok(calls.some(args=>args.includes('rm')));
}));
test('success waits for confirmed cleanup and cancellation during removal still discards PDF',()=>scope(async(root,file)=>{
 let release,removing;
 const entered=new Promise(resolve=>{removing=resolve;});
 const options={};const f=fixture(root,options);await f.adapter.preflight();
 options.remove=new Promise(resolve=>{release=resolve;});options.onRemove=removing;
 const controller=new AbortController();let returned=false;
 const work=f.adapter.convert({inputPath:file,expectedHash:hash,signal:controller.signal}).then(result=>{returned=true;return result;});
 await entered;assert.equal(returned,false);controller.abort();release({code:0,stdout:''});
 assert.equal((await work).error,'conversion_timeout_or_cancelled');assert.deepEqual(await fs.readdir(root),['original.docx']);
}));

function adapterOn(root,options={}) {
 const calls=[];
 const execute=async(_e,args)=>{calls.push(args);
  if(args.includes('inspect'))return {code:0,stdout:imageId+'\n'};
  if(args.includes('/usr/local/bin/sgtca-converter-info'))return {code:0,stdout:JSON.stringify(tools())};
  if(args.includes('rm'))return options.remove??{code:0,stdout:''};
  if(args.includes('ls'))return options.absent??{code:0,stdout:''};
  throw Error('unexpected');};
 const launch=(_e,args)=>{calls.push(args);return {stdout:Readable.from([frame()]),completion:Promise.resolve({code:0}),kill(){}};};
 return {calls,adapter:createDocumentConversionContainer({dockerPath:process.platform==='win32'?'C:\\synthetic\\docker.exe':'/synthetic/docker',imageId,tempRoot:root,execute,launch,...options.extra})};
}
test('inconclusive cleanup survives adapter recreation: zero docker commands for preflight and convert',()=>scope(async(root,file)=>{
 const first=adapterOn(root,{absent:{code:0,stdout:'still-present\n'}});
 assert.ok((await first.adapter.preflight()).error);
 const second=adapterOn(root);
 assert.equal((await second.adapter.preflight()).error,'converter_blocked');
 assert.equal((await second.adapter.convert({inputPath:file,expectedHash:hash})).error,'converter_blocked');
 assert.equal(second.calls.length,0);
}));
test('dead process between begin and run leaves pending marker that blocks a new adapter',()=>scope(async(root,file)=>{
 const {createProcessingBlockStore}=require('../src/infra/document-processing-block');
 await createProcessingBlockStore({tempRoot:root}).begin('sgtca-conversion-'+'11111111-1111-4111-8111-111111111111','conversao_docx');
 const f=adapterOn(root);
 assert.equal((await f.adapter.preflight()).error,'converter_blocked');
 assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash})).error,'converter_blocked');
 assert.equal(f.calls.length,0);
}));
test('failure writing pending marker never starts a container',()=>scope(async(root,file)=>{
 await fs.writeFile(path.join(root,'.sgtca-blocks'),'not a directory');
 const f=adapterOn(root);
 assert.equal((await f.adapter.preflight()).error,'converter_blocked');
 assert.equal(f.calls.length,0);
 const stub={assertClear:async()=>{},begin:async()=>{throw Error('disk');},confirmClean:async()=>{},markUncertain:async()=>true};
 const g=adapterOn(root,{extra:{blockStore:stub}});
 assert.equal((await g.adapter.preflight()).error,'converter_block_store_failure');
 assert.equal(g.calls.some(a=>a.includes('run')),false);
}));
test('convert: begin failure returns block store failure without run',()=>scope(async(root,file)=>{
 let fail=false;const real=require('../src/infra/document-processing-block').createProcessingBlockStore({tempRoot:root});
 const store={...real,begin:async(...a)=>{if(fail)throw Error('disk');return real.begin(...a);}};
 const f=adapterOn(root,{extra:{blockStore:store}});await f.adapter.preflight();fail=true;
 assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash})).error,'converter_block_store_failure');
 assert.equal(f.calls.filter(a=>a.includes('run')).length,1);
}));
test('failure writing blocked marker keeps pending and a new adapter stays blocked',()=>scope(async(root,file)=>{
 const real=require('../src/infra/document-processing-block').createProcessingBlockStore({tempRoot:root});
 const store={...real,markUncertain:async()=>false};
 const f=adapterOn(root,{absent:{code:0,stdout:'x\n'},extra:{blockStore:store}});
 assert.ok((await f.adapter.preflight()).error);
 assert.deepEqual((await fs.readdir(path.join(root,'.sgtca-blocks'))).map(n=>n.split('.').pop()),['pending']);
 assert.equal((await f.adapter.convert({inputPath:file,expectedHash:hash})).error,'converter_preflight_required');
 assert.equal((await adapterOn(root).adapter.preflight()).error,'converter_blocked');
}));
test('confirmClean failure latches in-memory block; normal success leaves no markers',()=>scope(async(root,file)=>{
 const ok=adapterOn(root);await ok.adapter.preflight();
 assert.ok(!(await ok.adapter.convert({inputPath:file,expectedHash:hash})).error);
 assert.equal((await fs.readdir(root)).some(n=>n.startsWith('.sgtca-blocks')),false);
 const real=require('../src/infra/document-processing-block').createProcessingBlockStore({tempRoot:root});
 const f=adapterOn(root,{extra:{blockStore:{...real,confirmClean:async()=>{throw Error('x');}}}});
 assert.equal((await f.adapter.preflight()).error,'converter_preflight_failure');
 assert.equal((await f.adapter.preflight()).error,'converter_unavailable');
}));
test('signature database age limit follows the worker setting (<=24h) in preflight and frame validation',()=>scope(async(root,file)=>{
 const hoursAgo=h=>new Date(Date.now()-h*3600000).toISOString();
 const aged=h=>({code:0,stdout:JSON.stringify({...tools(),databaseTimestamp:hoursAgo(h)})});
 const build=(opts,hours)=>{const f=fixture(root,opts);return {f,adapter:createDocumentConversionContainer({dockerPath:'/synthetic/docker',imageId,tempRoot:root,maxDatabaseAgeHours:hours,
  execute:async(e,args,o)=>{f.calls.push({args});if(args.includes('inspect'))return {code:0,stdout:imageId+'\n'};if(args.includes('/usr/local/bin/sgtca-converter-info'))return opts.preflight;if(args.includes('rm'))return {code:0,stdout:''};return {code:0,stdout:''};},
  launch:()=>({stdout:Readable.from([opts.frame]),completion:Promise.resolve({code:0}),kill(){}})})};};
 // 3h old database: accepted with a 6h limit, refused with a 2h limit
 assert.equal((await build({preflight:aged(3)},6).adapter.preflight()).imageId,imageId);
 assert.ok((await build({preflight:aged(3)},2).adapter.preflight()).error);
 // a looser-than-contract limit is refused at construction
 assert.throws(()=>createDocumentConversionContainer({dockerPath:'/synthetic/docker',imageId,tempRoot:root,maxDatabaseAgeHours:25}),/invalid_converter_configuration/);
 // the frame header is validated against the same limit
 // One timestamp for preflight and frame: the adapter requires them to match exactly (two Date.now() calls could differ by 1 ms).
 const threeHours=hoursAgo(3);
 const stale=frame({header:{databaseTimestamp:threeHours}});
 const ok=build({preflight:{code:0,stdout:JSON.stringify({...tools(),databaseTimestamp:threeHours})},frame:stale},6);await ok.adapter.preflight();
 assert.equal((await ok.adapter.convert({inputPath:file,expectedHash:hash,timeoutMs:20000})).header?.outcome,'clean');
 const strict=build({preflight:aged(1),frame:stale},2);await strict.adapter.preflight();
 assert.ok((await strict.adapter.convert({inputPath:file,expectedHash:hash,timeoutMs:20000})).error);
}));
