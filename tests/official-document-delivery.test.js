'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const {createOfficialDocumentDelivery}=require('../src/services/official-document-delivery');
const actor=randomUUID(),project=randomUUID(),version=randomUUID(),board=randomUUID(),request=randomUUID();
const bytes=Buffer.from('%PDF-1.7\n%%EOF');
function row(){return {schema:2,id_projeto:project,id_versao:version,id_tentativa:null,id_execucao:null,artefato:'original',nome_entrega:'tca.pdf',tipo_entrega:'application/pdf',tamanho_entrega:String(bytes.length),chave_entrega:`${project}/${version}/original.pdf`,sha256_entrega:createHash('sha256').update(bytes).digest('hex'),paginas:null};}
function fixture({first=row(),second=first,errorAfter,downloadBytes=bytes,mime='application/pdf',readError,afterRead=()=>{}}={}){
 const calls=[];let count=0,inTransaction=false;
 const gateway={async withActor(context,fn){assert.equal(inTransaction,false);inTransaction=true;calls.push({actor:context});try{return await fn({async query(sql,args){calls.push({sql,args});count++;if(count===2&&errorAfter)throw errorAfter;return {rows:[count===1?first:second]};}});}finally{inTransaction=false;}}};
 const storage={from(bucket){assert.equal(bucket,'documentos-tca');return {async download(key,_options,parameters){assert.equal(inTransaction,false,'No authorization transaction spans Storage');assert.ok(parameters.signal instanceof AbortSignal);calls.push({key});if(readError)throw readError;afterRead();return {data:new Blob([downloadBytes],{type:mime})};}};}};
 return {calls,open:createOfficialDocumentDelivery({gateway,storage,documentBucket:'documentos-tca'})};
}
test('official PDF uses v2 twice, preserves actor/request context, hashes all bytes and keeps Storage outside transactions',async()=>{
 for(const boardId of [null,board]){const f=fixture();const doc=await f.open(actor,version,boardId?null:project,{preview:true,boardId,requestId:request});assert.deepEqual(Buffer.from(await doc.blob.arrayBuffer()),bytes);assert.equal(doc.mimeType,'application/pdf');assert.equal(doc.preview,true);assert.equal(doc.fileName,'tca.pdf');assert.deepEqual(f.calls.filter(c=>c.actor).map(c=>c.actor),[{userId:actor,requestId:request},{userId:actor,requestId:request}]);assert.equal(f.calls.filter(c=>c.sql).length,2);assert.ok(f.calls.filter(c=>c.sql).every(c=>c.sql.includes(boardId?'autorizar_entrega_banca_v2':'autorizar_entrega_documento_v2')));assert.equal(JSON.stringify(doc).includes('sha256'),false);}
});
test('PDF with same size and PDF header but different remaining bytes fails integral SHA256',async()=>{
 const changed=Buffer.from(bytes);changed[bytes.length-1]^=1;assert.equal(changed.length,bytes.length);assert.equal(changed.subarray(0,5).toString(),'%PDF-');const f=fixture({downloadBytes:changed});await assert.rejects(f.open(actor,version,project),e=>e.code==='DOCUMENT_STORAGE_UNAVAILABLE');assert.equal(f.calls.filter(c=>c.sql).length,1);
});
test('missing hash, DOCX, mismatched IDs, execution, artifact, key, size and extra/missing fields fail before Storage',async()=>{
 for(const change of [{schema:1},{id_projeto:randomUUID()},{id_versao:randomUUID()},{id_tentativa:randomUUID()},{id_execucao:randomUUID()},{artefato:'pdf_derivado'},{tipo_entrega:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},{sha256_entrega:null},{sha256_entrega:'A'.repeat(64)},{chave_entrega:'../private.pdf'},{tamanho_entrega:'014'},{tamanho_entrega:'15728641'},{paginas:1},{nome_entrega:'../a.pdf'},{extra:'secret'}]){const f=fixture({first:{...row(),...change}});await assert.rejects(f.open(actor,version,project),e=>e.code==='DOCUMENT_AUTHORIZATION_UNAVAILABLE');assert.equal(f.calls.some(c=>c.key),false);}
 const incomplete=row();delete incomplete.id_execucao;await assert.rejects(fixture({first:incomplete}).open(actor,version,project));
});
test('all changed metadata after Storage is rejected, including valid filename and same-byte hash/identity substitutions',async()=>{
 for(const change of [{nome_entrega:'renamed.pdf'},{sha256_entrega:'a'.repeat(64)},{id_tentativa:version},{id_projeto:randomUUID()}]){const f=fixture({second:{...row(),...change}});await assert.rejects(f.open(actor,version,project,{boardId:change.id_projeto?board:null}),e=>e.code==='DOCUMENT_AUTHORIZATION_UNAVAILABLE');assert.equal(f.calls.filter(c=>c.sql).length,2);}
});
test('revoked link, inactive profile and closed board reading gate during Storage block delivery after read',async()=>{
 for(const message of ['ENTREGA_NAO_AUTORIZADA','PERFIL_NAO_AUTORIZADO','BANCA_NAO_AUTORIZADA','BANCA_LEITURA_NAO_LIBERADA']){const f=fixture({errorAfter:Object.assign(Error(message),{code:'P0001'})});await assert.rejects(f.open(actor,version,project,{boardId:message.startsWith('BANCA')?board:null}),e=>e.status===(message==='BANCA_LEITURA_NAO_LIBERADA'?409:403));assert.equal(f.calls.filter(c=>c.key).length,1);}
});
test('incorrect MIME, short bytes, altered signature and ambiguous Storage fail closed without raw error',async()=>{
 for(const options of [{mime:''},{mime:'text/html'},{downloadBytes:bytes.subarray(1)},{downloadBytes:Buffer.from('XPDF-1.7\n%%EOF')},{readError:Error('password=synthetic-not-output')}]){await assert.rejects(fixture(options).open(actor,version,project),e=>e.code==='DOCUMENT_STORAGE_UNAVAILABLE'&&!e.message.includes('password'));}
});
test('HTTP teacher and board file/preview routes normalize UUIDs and preserve token actor/request ID',async()=>{
 const {createApp}=require('../src/app');const seen=[];
 const service={async authenticate(token){assert.equal(token,'synthetic-official');return {userId:actor};}};
 for(const method of ['createProfessorVersionDownload','createProfessorVersionPreview','createBoardVersionDownload','createBoardVersionPreview'])service[method]=async input=>{seen.push({method,input});return {blob:new Blob([bytes]),mimeType:'application/pdf',fileName:'tca.pdf',size:bytes.length,preview:method.endsWith('Preview')};};
 const app=createApp({service,logger:{log(){},error(){}},config:{nodeEnv:'test',serveStatic:false,corsOrigins:[],supabaseUrl:'http://localhost',supabaseAnonKey:'synthetic'}});
 const server=await new Promise(resolve=>{const instance=app.listen(0,'127.0.0.1',()=>resolve(instance));});
 try{for(const [method,url]of [
  ['createProfessorVersionDownload',`/api/professor/projetos/${project.toUpperCase()}/versoes/${version.toUpperCase()}/arquivo`],
  ['createProfessorVersionPreview',`/api/professor/projetos/${project.toUpperCase()}/versoes/${version.toUpperCase()}/previa`],
  ['createBoardVersionDownload',`/api/board/${board.toUpperCase()}/versions/${version.toUpperCase()}/file`],
  ['createBoardVersionPreview',`/api/board/${board.toUpperCase()}/versions/${version.toUpperCase()}/preview`]]){
   const response=await fetch('http://127.0.0.1:'+server.address().port+url,{headers:{authorization:'Bearer synthetic-official','x-request-id':request}});assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);const call=seen.at(-1);assert.equal(call.method,method);assert.deepEqual(call.input,method.includes('Professor')?{professorId:actor,requestId:request,projectId:project,versionId:version}:{memberId:actor,requestId:request,boardId:board,versionId:version});
  }}finally{await new Promise(resolve=>server.close(resolve));}
});
