'use strict';
const { createHash } = require('node:crypto');
const { HttpError } = require('../errors');
const { UUID_PATTERN, PDF_MIME, DOCX_MIME, validateDocumentUpload } = require('../validation');
const { normalizeDelivery, signatureMatches, sameDelivery } = require('./document-delivery-contract');
const MAX = 15 * 1024 * 1024;
const STATES = ['recebendo','quarentena','pronta_previa','rejeitada','falha_processamento','descartada','expirada','confirmada'];
const docxDisabled=(status=415)=>new HttpError(status,'DOCX_PREPARATION_DISABLED','O envio de arquivos DOCX não está habilitado no momento. Envie o documento em PDF.');
function fail(status=503,code='DOCUMENT_PREPARATION_UNAVAILABLE') { return new HttpError(status,code,'Não foi possível concluir a preparação do documento. Atualize ou repita a mesma operação.'); }
function uuid(value) { if(typeof value !== 'string'||!UUID_PATTERN.test(value))throw fail(400,'INVALID_DOCUMENT_PREPARATION_ID'); return value.toLowerCase(); }
function documentSize(value) {
 if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) value=Number(value);
 return Number.isSafeInteger(value) && value>0 && value<=MAX ? value : null;
}
const fileExtension = mime => mime === DOCX_MIME ? 'docx' : 'pdf';
function validName(value) { return typeof value==='string' && value.trim().length>0 && value.length<=180 && !/[\\/\u0000-\u001f\u007f]/.test(value); }
function validTime(value) { return typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)); }
function dto(row,projectId,attemptId) {
 if(!row || typeof row!=='object'||Array.isArray(row)||(typeof row.id!=='string'||!UUID_PATTERN.test(row.id)||row.id.toLowerCase()!==row.id)||row.id_projeto!==projectId||(attemptId&&row.id!==attemptId)||!STATES.includes(row.estado)||![PDF_MIME,DOCX_MIME].includes(row.tipo_original)||!validName(row.nome_original)||!Number.isSafeInteger(row.tamanho_original)||row.tamanho_original<1||row.tamanho_original>MAX||!Number.isInteger(row.versao_controle)||row.versao_controle<1||!validTime(row.criada_em)||!validTime(row.expira_em))throw fail();
 const a=row.acoes;
 if(!a||['visualizar_previa','confirmar','descartar'].some(k=>typeof a[k]!=='boolean')||((a.visualizar_previa||a.confirmar)&&row.estado!=='pronta_previa')||(['descartada','expirada','confirmada'].includes(row.estado)&&Object.values(a).some(v=>v===true)))throw fail();
 // previa: null | {tipo:application/pdf, paginas:null|1..300}; so existe com a preparacao pronta e sem hash/chave/execucao.
 const pv=row.previa;let previa=null;
 if(pv!==null){if(row.estado!=='pronta_previa'||!pv||typeof pv!=='object'||Array.isArray(pv)||Object.keys(pv).sort().join()!=='paginas,tipo'||pv.tipo!==PDF_MIME||!(pv.paginas===null||(Number.isInteger(pv.paginas)&&pv.paginas>=1&&pv.paginas<=300)))throw fail();previa={tipo:PDF_MIME,paginas:pv.paginas};}
 else if(a.visualizar_previa)throw fail();
 if(row.tipo_original===DOCX_MIME&&pv!==null&&pv.paginas===null)throw fail();
 let confirmed=null;
 if(row.versao_confirmada!==null){const v=row.versao_confirmada;if(!v||v.id!==row.id||!Number.isInteger(v.numero_versao)||v.numero_versao<1||row.estado!=='confirmada')throw fail();confirmed={id:v.id,numero_versao:v.numero_versao};}
 if(row.estado==='confirmada'&&!confirmed)throw fail();
 return {id:row.id,id_projeto:projectId,nome_original:row.nome_original,tipo_original:row.tipo_original,tamanho_original:row.tamanho_original,estado:row.estado,criada_em:row.criada_em,expira_em:row.expira_em,versao_controle:row.versao_controle,versao_confirmada:confirmed,previa,acoes:Object.fromEntries(['visualizar_previa','confirmar','descartar'].map(k=>[k,a[k]]))};
}
// F1-J (075): recusas da lista de conferência voltam em frase; a tela recarrega a lista quando ela mudou.
const CHECKLIST_ERRORS={CONFERENCIA_INCOMPLETA:'Marque todos os itens da lista de conferência antes de confirmar a versão oficial.',CONFERENCIA_DESATUALIZADA:'A lista de conferência mudou desde que você a abriu. Confira os itens de novo e confirme.',CONFERENCIA_INVALIDA:'Os itens marcados da lista de conferência são inválidos. Atualize a página e tente de novo.'};
// 123: o banco recusa a confirmação do DOCX se o aluno não abriu a prévia do PDF convertido depois de pronto.
const PREVIEW_NOT_SEEN='Antes de confirmar, abra o PDF convertido do seu DOCX e confira. Use "Conferir PDF convertido" e depois confirme esta versão.';
function mapError(error){if(error instanceof HttpError)return error;if(error?.code==='P0001'&&Object.hasOwn(CHECKLIST_ERRORS,error.message))return new HttpError(422,error.message,CHECKLIST_ERRORS[error.message]);if(error?.code==='P0001'&&error.message==='TENTATIVA_PREVIA_NAO_VISTA')return new HttpError(409,'TENTATIVA_PREVIA_NAO_VISTA',PREVIEW_NOT_SEEN);if(error?.code==='P0001'&&error.message==='TENTATIVA_DOCX_DESABILITADO')return docxDisabled(409);const known={TENTATIVA_INVALIDA:400,TENTATIVA_ACESSO_NEGADO:403,TENTATIVA_NAO_ENCONTRADA:404,TENTATIVA_EXPIRADA:409,TENTATIVA_BLOQUEADA:409,TENTATIVA_CONFLITO:409,TENTATIVA_REQUISICAO_CONFLITANTE:409,TENTATIVA_LIMITE:409,TENTATIVA_ARQUIVO_DUPLICADO:409,PERFIL_NAO_AUTORIZADO:403,SGTCA_ATOR_NAO_AUTORIZADO:403,PROJETO_NAO_AUTORIZADO:403,PROJETO_NAO_ENCONTRADO:404,PROJETO_ESTADO_INVALIDO:409};return error?.code==='P0001'&&known[error.message]?fail(known[error.message],error.message):fail();}
function createDocumentPreparationService({gateway,storage,documentBucket='documentos-tca',docxEnabled=false}){
 async function call(input,name,args,composite=false){
  uuid(input.studentId);uuid(input.projectId);
  if(!gateway||typeof gateway.withActor!=='function')throw fail();
  try{return await gateway.withActor({userId:input.studentId,...(input.requestId===undefined?{}:{requestId:input.requestId})},async tx=>{const result=await tx.query(`SELECT ${composite?'*':`${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) AS resultado`} ${composite?'FROM '+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')':''}`,args);if(result.rows?.length!==1)throw fail();return composite?result.rows[0]:result.rows[0].resultado;});}catch(error){throw mapError(error);}
 }
 async function read(bucket,key,size,hash,mime){let response;try{response=await bucket.download(key,{}, {signal:AbortSignal.timeout(30000)});}catch{throw fail(503,'DOCUMENT_PREPARATION_OBJECT_UNCERTAIN');}const blob=response?.data;if(response?.error||!blob||blob.size!==size||blob.size>MAX||blob.type!==mime||typeof blob.arrayBuffer!=='function')throw fail(503,'DOCUMENT_PREPARATION_OBJECT_UNCERTAIN');const bytes=Buffer.from(await blob.arrayBuffer());if(bytes.length!==size||!signatureMatches(mime,bytes)||createHash('sha256').update(bytes).digest('hex')!==hash)throw fail(409,'DOCUMENT_PREPARATION_OBJECT_CONFLICT');return blob;}
 function bucket(){if(!storage||typeof storage.from!=='function')throw fail();return storage.from(documentBucket);}
 return {
 async prepareStudentDocument(input){
  const key=uuid(input.idempotencyKey);const file=validateDocumentUpload({body:input.file?.buffer,contentType:input.file?.mimeType,encodedFileName:encodeURIComponent(input.file?.fileName||''),maxBytes:MAX});if(file.mimeType===DOCX_MIME){
   // Chave de configuracao da aplicacao; o banco ainda decide (TENTATIVA_DOCX_DESABILITADO). Nada toca o Storage antes disso.
   if(docxEnabled!==true)throw docxDisabled();
   // Decisao 03/11/2026: a API confere so tamanho, extensao e assinatura ZIP (validateDocumentUpload). A inspecao profunda
   // (OOXML, macros, vinculos externos, antivirus) ocorre apenas nos conteineres isolados do worker; reprovacao vira estado 'rejeitada'.
  }else if(file.mimeType!==PDF_MIME)throw fail(415,'PDF_PREPARATION_REQUIRED');
  const ext=fileExtension(file.mimeType);
  const hash=createHash('sha256').update(file.buffer).digest('hex');const row=await call(input,'sgtca.reservar_tentativa_documento',[input.projectId,key,file.fileName,file.mimeType,file.size,hash],true);
  if(!row||(typeof row.id!=='string'||!UUID_PATTERN.test(row.id)||row.id.toLowerCase()!==row.id)||row.id_projeto!==input.projectId||row.id_aluno!==input.studentId||row.requisicao_upload!==key||row.chave_original!==`${input.projectId}/${row.id}/original.${ext}`||row.nome_original!==file.fileName||row.tipo_original!==file.mimeType||documentSize(row.tamanho_original)!==file.size||row.sha256_original!==hash||!STATES.includes(row.estado))throw fail();
  if(['descartada','expirada','rejeitada'].includes(row.estado))throw fail(409,'TENTATIVA_BLOQUEADA');
  if(row.estado==='recebendo'){
   const b=bucket();let uploaded;try{uploaded=await b.upload(row.chave_original,file.buffer,{contentType:file.mimeType,cacheControl:'0',upsert:false});}catch{uploaded={error:true};}
   if(uploaded?.error||!uploaded?.data)await read(b,row.chave_original,file.size,hash,file.mimeType);
  }
  return dto(await call(input,'sgtca.concluir_recebimento_tentativa',[input.projectId,row.id,key]),input.projectId,row.id);
 },
 async listStudentDocumentPreparations(input){
  const q=input.query||{};if(Object.keys(q).some(k=>!['antes','antes_id','limite'].includes(k)))throw fail(400,'INVALID_PREPARATION_CURSOR');
  if(q.limite!==undefined && !(typeof q.limite==='number'||(typeof q.limite==='string'&&/^[1-9][0-9]*$/.test(q.limite))))throw fail(400,'INVALID_PREPARATION_CURSOR');
  const limit=q.limite===undefined?20:Number(q.limite);if(!Number.isInteger(limit)||limit<1||limit>50||(q.antes===undefined)!==(q.antes_id===undefined)||(q.antes!==undefined&&(!validTime(q.antes))))throw fail(400,'INVALID_PREPARATION_CURSOR');
  const cursor=q.antes_id===undefined?null:uuid(q.antes_id);const result=await call(input,'sgtca.modelo_tentativas_documento',[input.projectId,q.antes??null,cursor,limit]);if(result?.projeto?.id!==input.projectId||!Array.isArray(result.itens)||result.itens.length>limit)throw fail();const items=result.itens.map(r=>dto(r,input.projectId));if(new Set(items.map(r=>r.id)).size!==items.length)throw fail();let next=null;if(result.proxima_pagina!==null){const p=result.proxima_pagina;if(!p||!validTime(p.antes))throw fail();next={antes:p.antes,antes_id:uuid(p.antes_id)};}return {projeto:{id:input.projectId},itens:items,proxima_pagina:next};
 },
 async createStudentPreparationPreview(input){
  const id=uuid(input.attemptId);
  // v2: PDF direto serve o original; DOCX serve somente o pdf_derivado aprovado. Validacao completa, nunca composite bruto.
  const authorize=async()=>{const row=await call(input,'sgtca.autorizar_previa_tentativa_v2',[input.projectId,id],true);try{return normalizeDelivery(row,{preparation:true,projectId:input.projectId,ownerId:id,use:'previa'});}catch{throw fail();}};
  const before=await authorize();const blob=await read(bucket(),before.chave_entrega,before.tamanho_entrega,before.sha256_entrega,before.tipo_entrega);const after=await authorize();if(!sameDelivery(before,after))throw fail();return {blob,size:blob.size,mimeType:after.tipo_entrega,fileName:after.nome_entrega,preview:true};
 },
 async getStudentChecklist(input){const r=await call(input,'sgtca.lista_conferencia_projeto',[input.projectId]);if(r?.id_projeto!==input.projectId||!Array.isArray(r.itens)||r.itens.length>8)throw fail();const items=r.itens.map(i=>{if(!i||typeof i.id!=='string'||!UUID_PATTERN.test(i.id)||!Number.isInteger(i.ordem)||i.ordem<1||i.ordem>8||typeof i.texto!=='string'||i.texto.length<1||i.texto.length>120)throw fail();return {id:i.id.toLowerCase(),ordem:i.ordem,texto:i.texto};});if(new Set(items.map(i=>i.id)).size!==items.length)throw fail();return {id_projeto:input.projectId,itens:items};},
 ...Object.fromEntries([['confirmStudentDocumentPreparation','sgtca.confirmar_tentativa_documento'],['discardStudentDocumentPreparation','sgtca.descartar_tentativa_documento']].map(([method,rpc])=>[method,async input=>{const id=uuid(input.attemptId);const key=uuid(input.idempotencyKey);if(!Number.isInteger(input.expectedVersion)||input.expectedVersion<1)throw fail(400,'INVALID_EXPECTED_VERSION');let checked=null;if(method==='confirmStudentDocumentPreparation'&&input.checkedItems!==undefined){if(!Array.isArray(input.checkedItems)||input.checkedItems.length>8)throw fail(400,'INVALID_CHECKLIST');checked=input.checkedItems.map(uuid);}
  // Com itens marcados (mesmo vazio) usa a confirmação com lista; sem o campo, a antiga, que no banco também exige a lista.
  const result=checked?await call(input,'sgtca.confirmar_tentativa_conferida',[input.projectId,id,key,input.expectedVersion,checked]):await call(input,rpc,[input.projectId,id,key,input.expectedVersion]);if(typeof result?.replay!=='boolean')throw fail();return {tentativa:dto(result.tentativa,input.projectId,id),replay:result.replay};}]))
 };
}
module.exports={createDocumentPreparationService};



