'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const {randomUUID}=require('node:crypto');
const {createStorageUploadFetch}=require('../src/infra/storage-upload-fetch');const {createSupabaseAdmin}=require('../src/infra/supabase');
const key=`${randomUUID()}/${randomUUID()}/original.pdf`;
const {createHash}=require('node:crypto');
const MAX=15*1024*1024;

test('real SDK GET honors transport deadline through stalled headers and body and caller abort',async()=>{
 const {createClient}=require('@supabase/supabase-js');
 for(const mode of ['headers','body','caller'])await withHttp((req,res)=>{if(mode!=='headers'){res.writeHead(200);res.write('x');}},async url=>{
  const client=createClient(url,'synthetic',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:createStorageUploadFetch({supabaseInternalUrl:url,timeoutMs:100})}});
  const caller=new AbortController();const pending=client.storage.from('documentos-tca').download(key,{}, {signal:caller.signal});
  if(mode==='caller')setTimeout(()=>caller.abort(),20);
  await assert.rejects(async()=>{const result=await pending;if(result.error)throw result.error;await result.data.arrayBuffer();});
 });
});

test('real SDK download validates hash and blocks chunked oversize and advertised oversize',async()=>{
 let mode='valid';const bytes=Buffer.from('%PDF-synthetic-private');let seen;
 await withHttp((req,res)=>{seen=req.url;res.setHeader('content-type','application/pdf');
  if(mode==='valid'){res.end(bytes);return;}
  if(mode==='length'){res.writeHead(200,{'content-length':MAX+1});res.write('x');return;}
  res.writeHead(200);let sent=0;const send=()=>{while(sent<=MAX){sent+=65536;if(!res.write(Buffer.alloc(65536))) {res.once('drain',send);return;}}res.end();};send();
 },async url=>{const client=createSupabaseAdmin({supabaseInternalUrl:url,supabaseServiceRoleKey:'synthetic'});
  const valid=await client.storage.from('documentos-tca').download(key);assert.equal(valid.error,null);
  assert.equal(createHash('sha256').update(Buffer.from(await valid.data.arrayBuffer())).digest('hex'),createHash('sha256').update(bytes).digest('hex'));
  assert.equal(seen,'/storage/v1/object/documentos-tca/'+key);
  for(mode of ['chunked','length']){await assert.rejects(async()=>{const result=await client.storage.from('documentos-tca').download(key);if(result.error)throw result.error;await result.data.arrayBuffer();});}
 });
});

test('bounded response clones both reject oversize before exposing the violating chunk',async()=>{
 const wrapped=createStorageUploadFetch({supabaseInternalUrl:'http://localhost',fetchImpl:async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(MAX));c.enqueue(new Uint8Array(1));c.close();}}))});
 const response=await wrapped('http://localhost/storage/v1/object/documentos-tca/'+key);const clone=response.clone();
 await Promise.all([assert.rejects(response.blob(),/private_download_response_unavailable/),assert.rejects(clone.blob(),/private_download_response_unavailable/)]);
});

test('download deadline, caller abort and cancellation close real stalled connections',async()=>{
 for(const mode of ['headers','body','caller','cancel']){
  let closed;const closure=new Promise(r=>{closed=r;});
  await withHttp((req,res)=>{res.on('close',closed);if(mode!=='headers'){res.writeHead(200);res.write('x');}},async url=>{
   const wrapped=createStorageUploadFetch({supabaseInternalUrl:url,timeoutMs:mode==='caller'||mode==='cancel'?2000:80});const caller=new AbortController();
   const request=wrapped(url+'/storage/v1/object/documentos-tca/'+key,{signal:caller.signal});
   if(mode==='headers')await assert.rejects(request,/private_download_unavailable/);
   else {const response=await request;if(mode==='cancel')await response.body.cancel();else{if(mode==='caller')caller.abort();await assert.rejects(response.blob(),/private_download_response_unavailable/);}}
   await Promise.race([closure,new Promise((_,reject)=>setTimeout(()=>reject(Error('socket remains open')),1000))]);
  });
 }
});
async function withHttp(handler,run){const sockets=new Set();const server=http.createServer(handler);server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});await new Promise(r=>server.listen(0,'127.0.0.1',r));try{await run(`http://127.0.0.1:${server.address().port}`);}finally{for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));}}
test('only exact private original POST/GET are bounded; unrelated arguments pass through',async()=>{const sentinel={};const calls=[];const fetchImpl=async(...args)=>{calls.push(args);return sentinel;};const wrapped=createStorageUploadFetch({supabaseInternalUrl:'http://localhost:8000',fetchImpl,timeoutMs:20});for(const [url,method]of [['http://localhost:8000/auth/v1/user','POST'],['http://localhost:8000/storage/v1/object/other/'+key,'GET'],['http://other:8000/storage/v1/object/documentos-tca/'+key,'GET'],['http://localhost:8000/storage/v1/object/documentos-tca/'+key,'DELETE'],['http://localhost:8000/storage/v1/object/documentos-tca/prefix','POST']]){const init={method,signal:new AbortController().signal};assert.equal(await wrapped(url,init),sentinel);assert.equal(calls.at(-1)[1],init);}});
test('actual SDK factory uploads valid bytes and fails malformed redirect/large response without broad request changes',async()=>{let mode='ok';let auth;await withHttp((req,res)=>{auth=req.headers.authorization;if(mode==='redirect'){res.writeHead(302,{location:'/auth/v1/user'}).end();return;}res.setHeader('content-type','application/json');res.end(mode==='large'?'x'.repeat(65537):JSON.stringify({Key:'documentos-tca/'+key,Id:randomUUID()}));},async url=>{const client=createSupabaseAdmin({supabaseInternalUrl:url,supabaseServiceRoleKey:'synthetic-private'});const ok=await client.storage.from('documentos-tca').upload(key,Buffer.from('%PDF'),{contentType:'application/pdf',upsert:false});assert.equal(ok.error,null);assert.equal(ok.data.path,key);assert.equal(auth,'Bearer synthetic-private');mode='redirect';assert.ok((await client.storage.from('documentos-tca').upload(key,Buffer.from('x'))).error);mode='large';assert.ok((await client.storage.from('documentos-tca').upload(key,Buffer.from('x'))).error);});});
test('real upload abort closes stalled headers and stalled body connections through actual SDK factory',async()=>{for(const stage of ['headers','body']){let closed;const closure=new Promise(r=>{closed=r;});await withHttp((req,res)=>{req.on('close',()=>{if(req.aborted)closed();});res.on('close',closed);req.resume();if(stage==='body'){res.writeHead(200,{'content-type':'application/json'});res.write('{"Id":"');}},async url=>{const client=createSupabaseAdmin({supabaseInternalUrl:url,supabaseServiceRoleKey:'synthetic-private'});const start=Date.now();const result=await client.storage.from('documentos-tca').upload(key,Buffer.from('x'));assert.ok(result.error);assert.ok(Date.now()-start>=14000);await Promise.race([closure,new Promise((_,reject)=>setTimeout(()=>reject(new Error('native connection was not closed')),1500))]);});}});
test('upstream abort terminates native upload; deadline remains active until response body consumed',async()=>{let closed;const closure=new Promise(r=>{closed=r;});await withHttp((req,res)=>{res.on('close',closed);req.resume();res.writeHead(200,{'content-type':'application/json'});res.write('{');},async url=>{const wrapped=createStorageUploadFetch({supabaseInternalUrl:url,timeoutMs:10000});const controller=new AbortController();const response=await wrapped(url+'/storage/v1/object/documentos-tca/'+key,{method:'POST',body:'x',signal:controller.signal});controller.abort();await assert.rejects(response.text(),/private_upload_response_unavailable/);await closure;});});

test('exact derived PDF key is bounded like originals; look-alike keys and other buckets pass through',async()=>{
 const derived=`${randomUUID()}/${randomUUID()}/conversoes/${randomUUID()}/documento.pdf`;
 const wrapped=createStorageUploadFetch({supabaseInternalUrl:'http://localhost',fetchImpl:async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(MAX));c.enqueue(new Uint8Array(1));c.close();}}))});
 await assert.rejects((await wrapped('http://localhost/storage/v1/object/documentos-tca/'+derived)).blob(),/private_download_response_unavailable/);
 for(const pass of [derived.replace('documento.pdf','outro.pdf'),'x/'+derived,derived.replace('/conversoes/','/convers/')]){
  let called=false;const open=createStorageUploadFetch({supabaseInternalUrl:'http://localhost',fetchImpl:async()=>{called=true;return new Response('ok');}});
  await open('http://localhost/storage/v1/object/documentos-tca/'+pass);assert.equal(called,true);
 }
});
