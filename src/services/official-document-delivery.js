'use strict';
const {createHash}=require('node:crypto');
const {HttpError}=require('../errors');
const {MAX_BYTES,validId,normalizeDelivery,signatureMatches,sameDelivery}=require('./document-delivery-contract');
const unavailable=()=>new HttpError(503,'DOCUMENT_AUTHORIZATION_UNAVAILABLE','A entrega de documentos está temporariamente indisponível.');
const storageUnavailable=()=>new HttpError(503,'DOCUMENT_STORAGE_UNAVAILABLE','O arquivo não está disponível no momento.');
// aluno: download -> original (PDF ou DOCX); previa -> original PDF ou pdf_derivado de DOCX convertido.
// orientador/banca (restrictOriginal): o DOCX bruto nunca sai; previa e download de DOCX entregam o pdf_derivado inspecionado.
function createOfficialDocumentDelivery({gateway,storage,documentBucket}){
 return async function openPrivateDocument(actorId,versionId,projectId,{preview=false,boardId=null,requestId,restrictOriginal=false}={}){
  if(!gateway||typeof gateway.withActor!=='function'||!validId(actorId)||!validId(versionId)||!(boardId?validId(boardId):validId(projectId)))throw unavailable();
  const use=preview?'previa':'download';
  async function authorize(){
   let rows;
   try{rows=await gateway.withActor({userId:actorId,...(requestId===undefined?{}:{requestId})},async({query})=>{
    const result=boardId?await query('SELECT * FROM sgtca.autorizar_entrega_banca_v2($1,$2,$3)',[boardId,versionId,use]):await query('SELECT * FROM sgtca.autorizar_entrega_documento_v2($1,$2,$3)',[projectId,versionId,use]);return result.rows;
   });}catch(error){
    if(error?.code==='P0001'){
     if(['DOCUMENTO_NAO_DISPONIVEL','BANCA_VERSAO_INVALIDA','BANCA_LEITURA_NAO_LIBERADA'].includes(error.message))throw new HttpError(409,'DOCUMENT_NOT_AVAILABLE','Este documento ainda não está liberado para download.');
     if(['ENTREGA_NAO_AUTORIZADA','PERFIL_NAO_AUTORIZADO','BANCA_NAO_AUTORIZADA'].includes(error.message))throw new HttpError(403,'DOCUMENT_FORBIDDEN','Você não pode acessar este documento.');
    }throw unavailable();
   }
   if(!Array.isArray(rows)||rows.length!==1)throw unavailable();
   try{return normalizeDelivery(rows[0],{projectId:boardId?null:projectId,ownerId:versionId,use,restrictOriginal:restrictOriginal===true||!!boardId});}catch{throw unavailable();}
  }
  const before=await authorize();let bytes;
  try{
   const response=await storage.from(documentBucket).download(before.chave_entrega,{}, {signal:AbortSignal.timeout(15000)});const blob=response?.data;
   if(response?.error||!(blob instanceof Blob)||blob.type!==before.tipo_entrega||blob.size!==before.tamanho_entrega||blob.size>MAX_BYTES)throw Error();
   bytes=Buffer.from(await blob.arrayBuffer());
   if(bytes.length!==before.tamanho_entrega||!signatureMatches(before.tipo_entrega,bytes)||createHash('sha256').update(bytes).digest('hex')!==before.sha256_entrega)throw Error();
  }catch{throw storageUnavailable();}
  // Separate audited transaction after Storage; no database lock spans external I/O.
  const after=await authorize();if(!sameDelivery(before,after))throw unavailable();
  return {blob:new Blob([bytes],{type:after.tipo_entrega}),mimeType:after.tipo_entrega,fileName:after.nome_entrega,size:bytes.length,preview};
 };
}
module.exports={createOfficialDocumentDelivery};
