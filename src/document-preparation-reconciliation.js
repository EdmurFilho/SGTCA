'use strict';
const {createDocumentReconciliationStorage}=require('./document-reconciliation');
const {UUID_PATTERN}=require('./validation');
async function reconcileOneDocumentPreparation({queue,storage}={}){
 if(!queue||typeof queue.claim!=='function'||typeof queue.finish!=='function'||!storage||typeof storage.removeExact!=='function')throw new TypeError('invalid_preparation_reconciliation_dependencies');
 const task=await queue.claim();if(task==null)return {status:'idle'};
 const parts=typeof task.chave_original==='string'?task.chave_original.split('/'):null;
 if(typeof task.id_tentativa!=='string'||typeof task.posse!=='string'||!UUID_PATTERN.test(task.id_tentativa)||!UUID_PATTERN.test(task.posse)||!parts||parts.length!==3||!UUID_PATTERN.test(parts[0])||parts[1]!==task.id_tentativa||parts[2]!=='original.pdf')throw new Error('invalid_preparation_reconciliation_claim');
 if(await storage.removeExact(task.chave_original)!==true)throw new Error('preparation_removal_unconfirmed');
 await queue.finish({id_tentativa:task.id_tentativa,posse:task.posse,removido:true});
 return {status:'removed',id_tentativa:task.id_tentativa};
}
module.exports={createDocumentPreparationReconciliationStorage:createDocumentReconciliationStorage,reconcileOneDocumentPreparation};


