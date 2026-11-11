'use strict';
const { HttpError }=require('../errors');
const { UUID_PATTERN }=require('../validation');
const { messagePage,messageRead }=require('../message-pagination');
const ROLES=['admin','aluno','professor','avaliador'];
const uuid=value=>typeof value==='string'&&UUID_PATTERN.test(value);
// PostgreSQL trim(text) removes U+0020 spaces; char_length counts Unicode
// code points rather than JavaScript UTF-16 units. Preserve legacy content.
const content=value=>typeof value==='string'&&[...value.replace(/^ +| +$/g,'')].length>=1&&[...value.replace(/^ +| +$/g,'')].length<=2000;
const time=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value.slice(0,10);
const unavailable=()=>new HttpError(503,'MESSAGE_HISTORY_UNAVAILABLE','O histórico seguro de mensagens está temporariamente indisponível.');
function createMessageHistoryService({gateway}) {
    async function run({userId,requestId=''},operation) {
        if(!gateway||typeof gateway.withActor!=='function')throw unavailable();
        try{return await gateway.withActor({userId,requestId},operation);}catch(error){
            if(error instanceof HttpError)throw error;
            if(error?.code==='P0001'){
                if(['SGTCA_ATOR_AUSENTE','SGTCA_ATOR_INVALIDO'].includes(error.message))throw new HttpError(401,'AUTH_REQUIRED','Entre novamente para acessar o canal.');
                if(['CANAL_NAO_AUTORIZADO','PROJETO_NAO_AUTORIZADO','PERFIL_NAO_AUTORIZADO','SGTCA_ATOR_NAO_AUTORIZADO','SGTCA_ACESSO_NEGADO'].includes(error.message))throw new HttpError(403,'CHANNEL_FORBIDDEN','Você não participa deste canal.');
                if(['CANAL_CURSOR_INVALIDO','CANAL_LIMITE_INVALIDO','CANAL_LEITURA_INVALIDA'].includes(error.message))throw new HttpError(400,'INVALID_MESSAGE_PAGE','A mensagem ou página solicitada é inválida.');
            }
            throw unavailable();
        }
    }
    function validId(value){if(!uuid(value))throw new HttpError(400,'INVALID_MESSAGE_ID','Informe um identificador válido.');return value.toLowerCase();}
    return {
        async list({userId,requestId,projectId,...input}){
            projectId=validId(projectId);const page=messagePage(input);
            return run({userId,requestId},async tx=>{
                const result=await tx.query('SELECT sgtca.listar_mensagens_canal($1::uuid,$2::integer,$3::uuid,$4::uuid) AS resultado',[projectId,page.limit,page.antes,page.apos]);
                const data=result.rows?.[0]?.resultado;
                if(result.rows?.length!==1||!Array.isArray(data?.mensagens)||data.mensagens.length>page.limit||!Number.isSafeInteger(data.nao_lidas)||data.nao_lidas<0)throw unavailable();
                let previous=0n;const ids=new Set();
                const messages=data.mensagens.map(row=>{
                    if(!uuid(row?.id)||row.id_projeto!==projectId||!uuid(row.enviado_por)||(row.id_versao!==null&&!uuid(row.id_versao))
                        ||!content(row.conteudo)||!time(row.criado_em)
                        ||typeof row.ordem_canal!=='string'||!/^[1-9][0-9]{0,18}$/.test(row.ordem_canal)||BigInt(row.ordem_canal)>9223372036854775807n
                        ||!uuid(row.autor?.id)||row.autor.id!==row.enviado_por||typeof row.autor.nome!=='string'||!ROLES.includes(row.autor.funcao))throw unavailable();
                    const order=BigInt(row.ordem_canal);if(order<=previous||ids.has(row.id))throw unavailable();previous=order;ids.add(row.id);
                    return {id:row.id,id_projeto:projectId,id_versao:row.id_versao,enviado_por:row.enviado_por,conteudo:row.conteudo,criado_em:row.criado_em,ordem_canal:row.ordem_canal,autor:{id:row.autor.id,nome:row.autor.nome,funcao:row.autor.funcao}};
                });
                for(const key of ['cursor_anterior','cursor_posterior','limite_superior'])if(data[key]!==null&&!uuid(data[key]))throw unavailable();
                if((data.cursor_anterior!==null&&data.cursor_anterior!==messages[0]?.id)||(data.cursor_posterior!==null&&data.cursor_posterior!==messages.at(-1)?.id))throw unavailable();
                return {mensagens:messages,cursor_anterior:data.cursor_anterior,cursor_posterior:data.cursor_posterior,limite_superior:data.limite_superior,nao_lidas:data.nao_lidas};
            });
        },
        async mark({userId,requestId,projectId,messageIds}){
            projectId=validId(projectId);messageIds=messageRead({message_ids:messageIds}).messageIds;
            return run({userId,requestId},async tx=>{
                const result=await tx.query('SELECT sgtca.confirmar_leitura_canal($1::uuid,$2::uuid[]) AS resultado',[projectId,messageIds]);
                const row=result.rows?.[0]?.resultado;
                // The informational watermark may be a previously acknowledged
                // newer message when this call confirms a historical page.
                if(result.rows?.length!==1||row?.id_projeto!==projectId||!uuid(row.id_mensagem)||!time(row.lido_ate)||!Number.isSafeInteger(row.nao_lidas)||row.nao_lidas<0)throw unavailable();
                return {id_projeto:projectId,id_mensagem:row.id_mensagem,lido_ate:row.lido_ate,nao_lidas:row.nao_lidas};
            });
        },
    };
}
module.exports={createMessageHistoryService};
