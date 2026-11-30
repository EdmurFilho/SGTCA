'use strict';
const { randomUUID } = require('node:crypto');
// Apenas simulação local dos contratos. Não comprova autorização PostgreSQL.
function createMessageMemory(memory) {
    const receipts=new Map();const acknowledgements=new Map();const readAt=new Map();const keys=new Map();
    const fail=message=>{throw Object.assign(new Error(message),{code:'P0001'});};
    function messages(projectId){
        return memory.tables.mensagens_projeto.filter(item=>item.id_projeto===projectId).map((row,index)=>{
            const author=memory.tables.usuarios.find(item=>item.id===row.enviado_por);
            return {...row,ordem_canal:row.ordem_canal||String(index+1),id_versao:row.id_versao||null,autor:{id:row.enviado_por,nome:author?.nome||'Participante sintético',funcao:author?.funcao||'aluno'}};
        }).sort((a,b)=>BigInt(a.ordem_canal)<BigInt(b.ordem_canal)?-1:1);
    }
    function key(userId,projectId){return userId+':'+projectId;}
    function unread(userId,projectId,all){const seen=acknowledgements.get(key(userId,projectId))||new Set();return all.filter(row=>row.enviado_por!==userId&&!seen.has(row.id)).length;}
    // 124: lista de conversas. Mesma regra simulada do canal (conta ativa, aluno do projeto ou professor do projeto).
    function channels(userId,actor,[limit,cursorAt,cursorId,only]){
        if(!Number.isInteger(limit)||limit<1||limit>50)fail('CANAL_LIMITE_INVALIDO');
        if((cursorAt===null)!==(cursorId===null)||(only&&cursorId))fail('CANAL_CURSOR_INVALIDO');
        if(actor?.ativo!==true||!['aluno','professor'].includes(actor.funcao))return {canais:[],proximo_cursor:null};
        const other=actor.funcao==='aluno'?'professor':'aluno';
        const rows=memory.tables.projetos_tca.filter(row=>(!only||row.id===only)&&['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'].includes(row.status)
            &&(actor.funcao==='aluno'?row.id_aluno===userId:row.id_professor===userId)&&!memory.state?.deniedProjectIds?.includes(row.id)).map(row=>{
            const all=messages(row.id);const last=all.at(-1);const person=memory.tables.usuarios.find(item=>item.id===(other==='aluno'?row.id_aluno:row.id_professor));
            return {key:last?last.criado_em:'-infinity',item:{projeto:{id:row.id,tema:row.tema_proposto??null,estado:row.status},contraparte:{nome:person?.ativo===true&&person.funcao===other?person.nome:null},
                ultima_mensagem:last?{trecho:last.conteudo.replace(/\s+/g,' ').trim().slice(0,80),em:last.criado_em,minha:last.enviado_por===userId}:null,nao_lidas:unread(userId,row.id,all),estado_canal:'aberto'}};
        });
        const time=key=>key==='-infinity'?-Infinity:Date.parse(key);
        rows.sort((a,b)=>time(b.key)-time(a.key)||(a.item.projeto.id<b.item.projeto.id?-1:1));
        const after=cursorAt===null?rows:rows.filter(row=>time(row.key)<time(cursorAt)||(time(row.key)===time(cursorAt)&&row.item.projeto.id>cursorId));
        const page=after.slice(0,limit);
        return {canais:structuredClone(page.map(row=>row.item)),proximo_cursor:after.length>limit?{em:page.at(-1).key,id:page.at(-1).item.projeto.id}:null};
    }
    async function query(userId,sql,values){
        let projectId=values[0];
        const actor=memory.tables.usuarios.find(row=>row.id===userId);
        if(sql.includes('listar_canais_mensagens'))return {rows:[{resultado:channels(userId,actor,values)}]};
        if(sql.includes('modelo_canal_mensagens')&&!projectId){
            if(actor?.funcao!=='aluno')fail('CANAL_PROJETO_OBRIGATORIO');
            const owned=memory.tables.projetos_tca.filter(row=>row.id_aluno===userId&&['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'].includes(row.status));
            if(owned.length>1)fail('CANAL_PROJETO_AMBIGUO');
            projectId=owned[0]?.id;
        }
        const project=memory.tables.projetos_tca.find(row=>row.id===projectId);
        if(actor?.ativo!==true||!project||!['inscrito','em_producao','enviado_banca','aprovado','ajustes_requeridos'].includes(project.status)
            ||!((actor.funcao==='aluno'&&project.id_aluno===userId)||(actor.funcao==='professor'&&project.id_professor===userId)))fail('CANAL_NAO_AUTORIZADO');
        const all=messages(projectId);const receiptKey=key(userId,projectId);
        if(sql.includes('modelo_canal_mensagens'))return {rows:[{resultado:{projeto:{id:projectId},acoes:['listar_mensagens','confirmar_leitura','enviar_mensagem'],retorno:{href:actor.funcao==='aluno'?`/project?project=${projectId}`:'/teacher',rotulo:actor.funcao==='aluno'?'Voltar ao projeto':'Voltar aos projetos'},limites:{pagina:30,confirmacao:50,conteudo:2000}}}]};
        if(sql.includes('enviar_mensagem_canal')){
            if(memory.state.rpcError)throw Object.assign(new Error(memory.state.rpcError.message),{code:memory.state.rpcError.code||'P0001'});
            const [,versionId,requestId,content]=values;
            if(versionId!==null&&!memory.tables.versoes_projeto.some(row=>row.id===versionId&&row.id_projeto===projectId))fail('VERSAO_INVALIDA');
            const requestKey=key(userId,requestId);const existing=keys.get(requestKey);
            if(existing){if(existing.id_projeto!==projectId||existing.id_versao!==versionId||existing.conteudo!==content)fail('REQUISICAO_REUTILIZADA');return {rows:[{resultado:messages(projectId).find(row=>row.id===existing.id)}]};}
            const row={id:randomUUID(),id_projeto:projectId,id_versao:versionId,enviado_por:userId,conteudo:content,criado_em:new Date().toISOString(),ordem_canal:String(all.reduce((highest,item)=>BigInt(item.ordem_canal)>highest?BigInt(item.ordem_canal):highest,0n)+1n)};
            memory.tables.mensagens_projeto.push(row);keys.set(requestKey,row);
            memory.tables.notificacoes?.push({id:randomUUID(),id_usuario:userId===project.id_aluno?project.id_professor:project.id_aluno,titulo:'Nova mensagem',corpo:'Há uma nova mensagem no canal do projeto.',link:`/messages?project=${projectId}`,lida_em:null});
            return {rows:[{resultado:messages(projectId).find(item=>item.id===row.id)}]};
        }
        if(sql.includes('listar_mensagens_canal')){
            const [,limit,before,after]=values;if(!Number.isInteger(limit)||limit<1||limit>50)fail('CANAL_LIMITE_INVALIDO');
            const cursor=before||after;const index=cursor?all.findIndex(row=>row.id===cursor):-1;if(cursor&&index<0)fail('CANAL_CURSOR_INVALIDO');
            let selected=cursor?all.filter(row=>before?BigInt(row.ordem_canal)<BigInt(all[index].ordem_canal):BigInt(row.ordem_canal)>BigInt(all[index].ordem_canal)):all;
            selected=after?selected.slice(0,limit):selected.slice(-limit);
            const seen=receipts.get(receiptKey)||new Set();for(const row of selected)seen.add(row.id);receipts.set(receiptKey,seen);
            const first=selected[0];const last=selected.at(-1);
            return {rows:[{resultado:{mensagens:structuredClone(selected),cursor_anterior:first&&all.some(row=>BigInt(row.ordem_canal)<BigInt(first.ordem_canal))?first.id:null,cursor_posterior:last&&all.some(row=>BigInt(row.ordem_canal)>BigInt(last.ordem_canal))?last.id:null,limite_superior:all.at(-1)?.id||null,nao_lidas:unread(userId,projectId,all)}}]};
        }
        if(sql.includes('confirmar_leitura_canal')){
            const ids=values[1];const seen=receipts.get(receiptKey)||new Set();if(!Array.isArray(ids)||!ids.length||ids.length>50||new Set(ids).size!==ids.length||ids.some(id=>!seen.has(id)))fail('CANAL_LEITURA_INVALIDA');
            const confirmed=all.filter(row=>ids.includes(row.id));if(confirmed.length!==ids.length)fail('CANAL_LEITURA_INVALIDA');
            const acknowledged=acknowledgements.get(receiptKey)||new Set();for(const id of ids){acknowledged.add(id);if(!readAt.has(receiptKey+':'+id))readAt.set(receiptKey+':'+id,new Date().toISOString());}acknowledgements.set(receiptKey,acknowledged);
            const last=all.filter(row=>acknowledged.has(row.id)).at(-1);return {rows:[{resultado:{id_projeto:projectId,id_mensagem:last.id,lido_ate:readAt.get(receiptKey+':'+last.id),nao_lidas:unread(userId,projectId,all)}}]};
        }
        throw new Error('Contrato de mensagens não reconhecido.');
    }
    return {query,receipts,acknowledgements};
}
module.exports={createMessageMemory};
