'use strict';
const express=require('express');
const rateLimit=require('express-rate-limit');
const {HttpError}=require('../errors');
const {UUID_PATTERN,validateDocumentUpload,PDF_MIME,DOCX_MIME}=require('../validation');
const {sendPrivateDocument}=require('./private-document');
function documentPreparationsRouter({service,authenticate,maxUploadBytes=15*1024*1024,docxEnabled=false,archiveConsent=null}){
 docxEnabled=docxEnabled===true;
 const router=express.Router();
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 // F1-R2: por conta (60 em 15 min por pessoa, o mesmo número que valia por endereço), sempre depois de authenticate;
 // uma turma atrás de um endereço só envia e confirma versões ao mesmo tempo. O envio do arquivo (o que custa:
 // até 15 MB, Storage e antivírus) tem também um teto por endereço: 400 em 15 min = turma de 40 com 10 envios cada.
 const limit=rateLimit({windowMs:15*60*1000,limit:60,standardHeaders:'draft-7',legacyHeaders:false,keyGenerator:req=>`conta:${req.auth.userId}`,message:{error:'Muitas operações. Aguarde alguns minutos.',code:'RATE_LIMITED'}});
 const uploadIpCeiling=rateLimit({windowMs:15*60*1000,limit:400,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Muitos envios a partir desta rede. Aguarde alguns minutos.',code:'RATE_LIMITED'}});
 const raw=express.raw({type:'*/*',limit:Math.min(maxUploadBytes,15*1024*1024)});
 function id(value){if(typeof value!=='string'||!UUID_PATTERN.test(value))throw new HttpError(400,'INVALID_DOCUMENT_PREPARATION_ID','Informe um identificador válido.');return value.toLowerCase();}
 function input(req){return {studentId:req.auth.userId,requestId:req.requestId,projectId:id(req.params.projectId),...(req.params.attemptId?{attemptId:id(req.params.attemptId)}:{})};}
 // Tipo decidido antes de ler o corpo: DOCX com a flag desligada nunca chega ao servico nem ao Storage.
 function typeGate(req,_res,next){const type=String(req.get('content-type')||'').split(';')[0].trim().toLowerCase();
  if(type===DOCX_MIME&&!docxEnabled)return next(new HttpError(415,'DOCX_PREPARATION_DISABLED','O envio de arquivos DOCX não está habilitado no momento. Envie o documento em PDF.'));
  if(type!==PDF_MIME&&type!==DOCX_MIME)return next(new HttpError(415,'PDF_PREPARATION_REQUIRED',docxEnabled?'Envie um arquivo PDF ou DOCX para preparação.':'Envie um arquivo PDF para preparação.'));
  next();}
 const base='/projetos/:projectId/preparacoes';
 // Autorização do acervo (05/11/2026): a decisão é obrigatória antes do primeiro envio; depois o aluno pode revogar ou autorizar de novo (vale a mais recente).
 const consentBase='/projetos/:projectId/autorizacao-acervo';
 function consent(){if(!archiveConsent)throw new HttpError(503,'ARCHIVE_CONSENT_UNAVAILABLE','A autorização do acervo está temporariamente indisponível.');return archiveConsent;}
 const cinput=req=>({userId:req.auth.userId,requestId:req.requestId,projectId:id(req.params.projectId)});
 router.get(consentBase,authenticate,limit,async(req,res,next)=>{try{res.json({data:await consent().status(cinput(req))});}catch(e){next(e);}});
 router.post(consentBase,authenticate,limit,async(req,res,next)=>{try{const b=req.body;if(!b||Array.isArray(b)||Object.keys(b).some(k=>!['autoriza','versao_termo'].includes(k)))throw new HttpError(400,'INVALID_FIELD','Escolha "Autorizo" ou "Não autorizo".');res.json({data:await consent().decide({...cinput(req),authorize:b.autoriza,termVersion:b.versao_termo})});}catch(e){next(e);}});
 router.post(consentBase+'/autorizar',authenticate,limit,async(req,res,next)=>{try{const b=req.body;if(!b||Array.isArray(b)||Object.keys(b).some(k=>k!=='versao_termo'))throw new HttpError(400,'INVALID_FIELD','Leia o termo antes de autorizar.');res.json({data:await consent().authorizeLater({...cinput(req),termVersion:b.versao_termo})});}catch(e){next(e);}});
 router.post(consentBase+'/revogar',authenticate,limit,async(req,res,next)=>{try{res.json({data:await consent().revoke(cinput(req))});}catch(e){next(e);}});
 // 063: "Meus TCAs no acervo" e pedido de retirada do acervo.
 router.get('/acervo/meus-tcas',authenticate,limit,async(req,res,next)=>{try{res.json({data:await consent().myArchive({userId:req.auth.userId,requestId:req.requestId})});}catch(e){next(e);}});
 router.post('/acervo/projetos/:projectId/permitir',authenticate,limit,async(req,res,next)=>{try{const b=req.body;if(!b||Array.isArray(b)||Object.keys(b).some(k=>k!=='versao_termo'))throw new HttpError(400,'INVALID_FIELD','Informe a versão do termo.');res.json({data:await consent().allowPublication({userId:req.auth.userId,requestId:req.requestId,projectId:id(req.params.projectId),termVersion:b.versao_termo})});}catch(e){next(e);}});
 router.post('/acervo/projetos/:projectId/retirar-autorizacao',authenticate,limit,async(req,res,next)=>{try{const b=req.body||{};if(Array.isArray(b)||Object.keys(b).length)throw new HttpError(400,'INVALID_FIELD','Requisição inválida.');res.json({data:await consent().revokeAuthorization({userId:req.auth.userId,requestId:req.requestId,projectId:id(req.params.projectId)})});}catch(e){next(e);}});
 router.post('/acervo/itens/:itemId/retirada',authenticate,limit,async(req,res,next)=>{try{const b=req.body;if(!b||Array.isArray(b)||Object.keys(b).some(k=>k!=='confirmacao'))throw new HttpError(400,'INVALID_FIELD','Confirme que leu o aviso antes de pedir a retirada.');res.status(201).json({data:await consent().requestWithdrawal({userId:req.auth.userId,requestId:req.requestId,itemId:id(req.params.itemId),confirmation:b.confirmacao})});}catch(e){next(e);}});
 router.post('/acervo/retiradas/:withdrawalId/cancelar',authenticate,limit,async(req,res,next)=>{try{res.json({data:await consent().cancelWithdrawal({userId:req.auth.userId,requestId:req.requestId,withdrawalId:id(req.params.withdrawalId)})});}catch(e){next(e);}});
 async function consentGate(req,_res,next){if(!archiveConsent)return next();try{const s=await archiveConsent.status(cinput(req));if(!s.decisao)return next(new HttpError(409,'ACERVO_AUTORIZACAO_PENDENTE','Antes do primeiro envio, informe se autoriza a publicação do trabalho no acervo.'));next();}catch(e){next(e);}}

 router.post(base,authenticate,limit,uploadIpCeiling,typeGate,consentGate,raw,async(req,res,next)=>{try{const file=validateDocumentUpload({body:req.body,contentType:req.get('content-type'),encodedFileName:req.get('x-file-name'),maxBytes:Math.min(maxUploadBytes,15*1024*1024)});const data=await service.prepareStudentDocument({...input(req),file,idempotencyKey:id(req.get('idempotency-key'))});res.status(201).json({data});}catch(e){next(e);}});
 router.get(base,authenticate,limit,async(req,res,next)=>{try{const data=await service.listStudentDocumentPreparations({...input(req),query:req.query});res.json({data:{...data,configuracao:{docx_habilitado:docxEnabled}}});}catch(e){next(e);}});
 router.get(base+'/:attemptId/previa',authenticate,limit,async(req,res,next)=>{try{await sendPrivateDocument(res,await service.createStudentPreparationPreview(input(req)));}catch(e){if(res.headersSent)res.destroy();else next(e);}});
 // F1-J (075): lista de conferência da campanha do projeto. O servidor confere de novo na confirmação.
 function checked(value){if(!Array.isArray(value)||value.length>8||value.some(v=>typeof v!=='string'||!UUID_PATTERN.test(v)))throw new HttpError(400,'INVALID_CHECKLIST','Os itens marcados da lista de conferência são inválidos.');const ids=value.map(v=>v.toLowerCase());if(new Set(ids).size!==ids.length)throw new HttpError(400,'INVALID_CHECKLIST','Os itens marcados da lista de conferência são inválidos.');return ids;}
 router.get(base+'/conferencia',authenticate,limit,async(req,res,next)=>{try{res.json({data:await service.getStudentChecklist(input(req))});}catch(e){next(e);}});
 for(const [path,method]of [['confirmacao','confirmStudentDocumentPreparation'],['descarte','discardStudentDocumentPreparation']])router.post(base+'/:attemptId/'+path,authenticate,limit,async(req,res,next)=>{try{const body=req.body;if(!body||Array.isArray(body)||Object.keys(body).some(k=>k!=='versao_esperada'&&!(path==='confirmacao'&&k==='itens_conferidos'))||!Object.hasOwn(body,'versao_esperada')||!Number.isInteger(body.versao_esperada)||body.versao_esperada<1)throw new HttpError(400,'INVALID_EXPECTED_VERSION','Informe somente a revisão esperada.');res.json({data:await service[method]({...input(req),idempotencyKey:id(req.get('idempotency-key')),expectedVersion:body.versao_esperada,...(Object.hasOwn(body,'itens_conferidos')?{checkedItems:checked(body.itens_conferidos)}:{})})});}catch(e){next(e);}});
 return router;
}
module.exports={documentPreparationsRouter};
