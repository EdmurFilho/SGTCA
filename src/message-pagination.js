'use strict';
const { HttpError } = require('./errors');
const { UUID_PATTERN } = require('./validation');
function messagePage({limit=30,antes,apos}={}) {
    const invalid=()=>new HttpError(400,'INVALID_MESSAGE_PAGE','A página de mensagens é inválida.');
    if (!['number','string'].includes(typeof limit) || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(String(limit))) throw invalid();
    for(const value of [antes,apos]) if(value!==undefined && (typeof value!=='string'||!UUID_PATTERN.test(value))) throw invalid();
    if(antes!==undefined && apos!==undefined)throw invalid();
    return {limit:Number(limit),antes:antes?.toLowerCase()||null,apos:apos?.toLowerCase()||null};
}
function messageRead(input) {
    if(!input || Array.isArray(input) || typeof input!=='object' || Object.keys(input).length!==1 || !Array.isArray(input.message_ids)
        ||input.message_ids.length<1||input.message_ids.length>50||input.message_ids.some(id=>typeof id!=='string'||!UUID_PATTERN.test(id))
        ||new Set(input.message_ids.map(id=>id.toLowerCase())).size!==input.message_ids.length)throw new HttpError(400,'INVALID_MESSAGE_READ','Confirme somente mensagens efetivamente exibidas.');
    return {messageIds:input.message_ids.map(id=>id.toLowerCase())};
}
module.exports={messagePage,messageRead};
