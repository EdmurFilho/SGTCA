'use strict';
const { MAX_FILE_BYTES } = require('../document-inspection');
// Historical export retained. Only exact private originals and exact derived PDFs
// (<projeto>/<tentativa>/conversoes/<execucao>/documento.pdf) are bounded.
function createStorageUploadFetch({supabaseInternalUrl,documentBucket='documentos-tca',fetchImpl=globalThis.fetch,timeoutMs=15000,maxResponseBytes=65536}){
 const origin=new URL(supabaseInternalUrl);const prefix=origin.pathname.replace(/\/$/,'')+'/storage/v1/object/'+encodeURIComponent(documentBucket)+'/';
 const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';const key=new RegExp('^'+uuid+'/'+uuid+'/(?:original\\.(?:pdf|docx)|conversoes/'+uuid+'/documento\\.pdf)$','i');
 return async function originalFetch(resource,init){
  const url=new URL(typeof resource==='string'||resource instanceof URL?resource:resource.url);const method=String(init?.method||(resource instanceof Request?resource.method:'GET')).toUpperCase();
  if(!['POST','GET'].includes(method)||url.origin!==origin.origin||!url.pathname.startsWith(prefix)||!key.test(url.pathname.slice(prefix.length)))return fetchImpl(resource,init);
  const limit=method==='GET'?MAX_FILE_BYTES:maxResponseBytes;const label=method==='GET'?'private_download':'private_upload';
  const controller=new AbortController();const caller=init?.signal||(resource instanceof Request?resource.signal:null);
  let reader,streamController,timer,finished=false,count=0;
  const clean=()=>{if(finished)return;finished=true;clearTimeout(timer);caller?.removeEventListener('abort',abort);};
  const fail=()=>{if(finished)return;controller.abort();if(reader)Promise.resolve(reader.cancel()).catch(()=>{});streamController?.error(new Error(label+'_response_unavailable'));clean();};
  const abort=()=>fail();
  timer=setTimeout(abort,timeoutMs);timer.unref?.();if(caller?.aborted)abort();else caller?.addEventListener('abort',abort,{once:true});
  try{
   const response=await fetchImpl(resource,{...init,signal:controller.signal,redirect:'error'});
   if(finished)throw new Error();
   if(!response.body){clean();return response;}
   reader=response.body.getReader();
   const length=response.headers.get('content-length');if(length&&/^\d+$/.test(length)&&Number(length)>limit)throw new Error();
   const body=new ReadableStream({start(stream){streamController=stream;},async pull(stream){try{
    const chunk=await reader.read();if(finished)return;
    if(chunk.done){clean();stream.close();return;}
    count+=chunk.value.byteLength;if(count>limit)throw new Error();
    stream.enqueue(chunk.value);
   }catch{fail();}},cancel(){fail();}});
   return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
  }catch{fail();throw new Error(label+'_unavailable');}
 };
}
module.exports={createStorageUploadFetch};
