'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createProjectContextService } = require('../src/services/project-context-service');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');
const { createMemoryAdmin, ids } = require('./helpers/active-accounts-admin.cjs');
const { createMessageMemory } = require('./helpers/message-history-memory.cjs');
const { resolveProjectMemory, dashboardProjectMemory } = require('./helpers/project-context-memory.cjs');
const project = { id: ids.project, id_aluno: ids.student, id_professor: ids.professor, status: 'em_producao' };
function fixture(rows) {
    const calls = [];
    const gateway = { async withActor(actor, fn) { calls.push(actor); return fn({ async query(sql, values) { calls.push({sql,values}); return { rows: typeof rows === 'function' ? rows(sql,values) : rows }; } }); } };
    return { service: createProjectContextService({gateway}), gateway, calls };
}
test('contexto exige gateway e recusa propriedade, estado e formato inválidos', async () => {
    await assert.rejects(createProjectContextService({}).resolve({studentId:ids.student,projectId:ids.project}), {status:503});
    for (const row of [{...project,id_aluno:ids.otherStudent},{...project,status:null}, {...project,id:ids.otherProject}]) {
        await assert.rejects(fixture([row]).service.resolve({studentId:ids.student,projectId:ids.project}), {status:403});
    }
    await assert.rejects(fixture([project]).service.resolve({studentId:ids.student,projectId:'invalid'}), {status:400});
});
test('lista pagina 1–50, DTO mínimo e falha fechado em retorno incompleto', async () => {
    const row = { id_projeto:ids.project,tema:null,estado:'inscrito',orientador_nome:'Docente',segredo:'privado' };
    const f=fixture([row]);
    assert.deepEqual((await f.service.list({studentId:ids.student,limit:1})).projetos,[{id_projeto:ids.project,tema:null,estado:'inscrito',orientador_nome:'Docente'}]);
    for (const limit of [0,51,'1.5',[],NaN]) await assert.rejects(f.service.list({studentId:ids.student,limit}),{status:400});
    for (const rows of [undefined,[{...row,estado:null}],[{...row,tema:undefined}],[{...row,orientador_nome:123}],[row,row]]) await assert.rejects(fixture(rows).service.list({studentId:ids.student,limit:1}),{status:503});
});
test('tema contextual usa ator validado e remove campos privados do DTO', async () => {
    const theme='Tema contextual seguro';
    const f=fixture(sql=>sql.includes('resolver')?[project]:[{id:ids.project,tema_proposto:theme,status:'em_producao',segredo:'privado'}]);
    assert.deepEqual(await f.service.updateTheme({studentId:ids.student,projectId:ids.project,theme}),{id:ids.project,tema_proposto:theme,status:'em_producao'});
    assert.deepEqual(f.calls[0],{userId:ids.student});
    await assert.rejects(fixture(sql=>sql.includes('resolver')?[project]:[{id:ids.project,status:'em_producao'}]).service.updateTheme({studentId:ids.student,projectId:ids.project,theme}),{status:503});
});
test('serviço nega versão de outro projeto e proprietário antes de ler dados', async () => {
    const memory=createMemoryAdmin();
    memory.tables.versoes_projeto.push({...memory.tables.versoes_projeto[0],id:ids.otherProject,id_projeto:ids.otherProject});
    const f=fixture([project]);
    const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:f.gateway});
    await assert.rejects(service.getStudentVersionReview({studentId:ids.student,projectId:ids.project,versionId:ids.otherProject}),{status:404});
    const denied=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:{async withActor(){throw Object.assign(new Error('CANAL_NAO_AUTORIZADO'),{code:'P0001'});}}});
    await assert.rejects(denied.listStudentMessages({studentId:ids.student,projectId:ids.project}),{status:403});
});

test('versão real B não fornece original, prévia ou mensagem no contexto A',async()=>{
    const memory=createMemoryAdmin();
    const peerVersion='123e4567-e89b-42d3-a456-426614174009';
    memory.tables.versoes_projeto.push({...memory.tables.versoes_projeto[0],id:peerVersion,id_projeto:ids.otherProject,chave_original:`${ids.otherProject}/${peerVersion}/original.pdf`});
    const calls=[];
    const messageMemory=createMessageMemory(memory);
    const gateway={async withActor(actor,operation){assert.equal(actor.userId,ids.student);return operation({async query(sql,values){
        if(sql.includes('resolver_projeto_proprio'))return {rows:[project]};
        if(sql.includes('modelo_canal_mensagens')||sql.includes('enviar_mensagem_canal'))return messageMemory.query(actor.userId,sql,values);
        calls.push({sql,values});
        const version=memory.tables.versoes_projeto.find(row=>row.id===values[1]);
        assert.ok(version,'versão existe, não se trata de UUID inexistente');
        assert.equal(values[0],ids.project);
        if(version.id_projeto!==values[0])throw Object.assign(new Error('ENTREGA_NAO_AUTORIZADA'),{code:'P0001'});
        throw new Error('Cenário inesperado');
    } });}};
    const rpc=memory.client.rpc.bind(memory.client);
    memory.client.rpc=async(name,args)=>{
        if(name==='enviar_mensagem_projeto'){
            assert.equal(args.p_id_ator,ids.student);assert.equal(args.p_id_projeto,ids.project);
            const version=memory.tables.versoes_projeto.find(row=>row.id===args.p_id_versao);
            assert.ok(version);
            if(version.id_projeto!==args.p_id_projeto)return {data:null,error:{message:'VERSAO_INVALIDA'}};
        }
        return rpc(name,args);
    };
    const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:gateway});
    const input={studentId:ids.student,projectId:ids.project,versionId:peerVersion};
    await assert.rejects(service.createStudentVersionDownload(input),{status:403,code:'DOCUMENT_FORBIDDEN'});
    await assert.rejects(service.createStudentVersionPreview(input),{status:403,code:'DOCUMENT_FORBIDDEN'});
    const before=structuredClone(memory.tables.mensagens_projeto);
    await assert.rejects(service.sendStudentMessage({...input,content:'Tentativa sintética',clientRequestId:peerVersion}),{status:400,code:'INVALID_MESSAGE_VERSION'});
    assert.deepEqual(memory.tables.mensagens_projeto,before);
    assert.ok(!memory.trace.some(row=>row.kind==='storage'));
    assert.deepEqual(calls.map(row=>row.values[2]),['download','previa']);
});

function contextualMemory(memory, { beforeQuery } = {}) {
    const calls=[];
    return { calls, gateway:{ async withActor(actor,operation) {
        return operation({ async query(sql,values) {
            calls.push({actor,sql,values});
            beforeQuery?.(sql,values,calls);
            if(sql.includes('consultar_projeto_proprio')) return dashboardProjectMemory(memory,actor.userId,values[0]);
            if(sql.includes('resolver_projeto_proprio')) return resolveProjectMemory(memory,actor.userId,values[0]);
            assert.match(sql,/alterar_tema_projeto_contextual/);
            const selected=resolveProjectMemory(memory,actor.userId,values[0]).rows[0];
            if(!['inscrito','em_producao'].includes(selected.status))throw Object.assign(new Error('PROJETO_ESTADO_INVALIDO'),{code:'P0001'});
            const row=memory.tables.projetos_tca.find(item=>item.id===selected.id);
            row.tema_proposto=values[1];
            return {rows:[structuredClone(row)]};
        } });
    } } };
}

test('dashboard só exibe ofertas quando RPC confirma ausência implícita, nunca em 403/409/503',async()=>{
    for(const scenario of ['absent','foreign','ambiguous','invalid-state','permission-denied','no-gateway']) {
        const memory=createMemoryAdmin();
        let projectId;
        if(scenario==='absent')memory.tables.projetos_tca=[];
        if(scenario==='foreign')projectId=ids.otherProject;
        if(scenario==='ambiguous')memory.tables.projetos_tca.push({...project,id:ids.otherProject});
        if(scenario==='invalid-state')memory.tables.projetos_tca[0].status=null;
        if(scenario==='permission-denied')memory.state.deniedProjectIds=[ids.project];
        const f=contextualMemory(memory);
        const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:scenario==='no-gateway'?undefined:f.gateway});
        if(scenario==='absent') {
            const result=await service.getStudentDashboard({studentId:ids.student});
            assert.equal(result.projeto,null);assert.deepEqual(result.orientadores,[]);
            assert.deepEqual(f.calls[0].values,[null]);
        } else {
            await assert.rejects(service.getStudentDashboard({studentId:ids.student,projectId}),{status:scenario==='ambiguous'?409:scenario==='no-gateway'?503:403});
            assert.ok(!memory.trace.some(row=>row.table==='vagas_orientacao'||row.table==='projetos_tca'),scenario);
        }
    }
});

test('dashboard retorna apenas os quatro campos autorizados e nomeia orientador inativo como NULL',async()=>{
    const memory=createMemoryAdmin();
    memory.tables.projetos_tca[0].tema_proposto=null;
    memory.tables.usuarios.find(row=>row.id===ids.professor).ativo=false;
    const f=contextualMemory(memory);
    const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:f.gateway});
    const result=await service.getStudentDashboard({studentId:ids.student,projectId:ids.project,requestId:ids.message});
    assert.deepEqual(result.projeto,{id:ids.project,tema_proposto:null,status:'em_producao',usuarios_professor:null});
    assert.deepEqual(Object.keys(result.projeto).sort(),['id','status','tema_proposto','usuarios_professor']);
    assert.deepEqual(f.calls.map(row=>row.values),[[ids.project]]);
    assert.ok(f.calls.every(row=>row.actor.userId===ids.student&&row.actor.requestId===ids.message));
    assert.ok(!memory.trace.some(row=>row.table==='projetos_tca'),'dashboard não consulta projeto via service_role');
});

test('tema implícito resolve NULL e revalida projeto explícito com mesmo ator/request ID antes de alterar',async()=>{
    const memory=createMemoryAdmin();const f=contextualMemory(memory);
    const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:f.gateway});
    const requestId=ids.message;const theme='Tema escolhido no contexto implícito';
    const result=await service.updateStudentTheme({studentId:ids.student,requestId,theme});
    assert.deepEqual(result,{id:ids.project,tema_proposto:theme,status:'em_producao'});
    assert.deepEqual(f.calls.map(row=>row.values),[[null],[ids.project,theme]]);
    assert.match(f.calls[1].sql,/alterar_tema_projeto_contextual/,'mutação autoriza sem SELECT prévio que inverte locks');
    assert.ok(f.calls.every(row=>row.actor.userId===ids.student&&row.actor.requestId===requestId));
    assert.equal(memory.tables.projetos_tca[1].tema_proposto,'Outro projeto sintético');
    assert.ok(!memory.trace.some(row=>row.kind==='rpc'||row.kind==='write'),'não usa mutação Supabase legada');
});

test('tema revalida proprietário, permissão e estado alterados depois da seleção inicial',async()=>{
    for(const scenario of ['owner','permission','state']) {
        const memory=createMemoryAdmin();const before=memory.tables.projetos_tca[0].tema_proposto;
        const f=contextualMemory(memory,{beforeQuery(sql,values,calls){
            if(calls.length!==2)return;
            if(scenario==='owner')memory.tables.projetos_tca[0].id_aluno=ids.otherStudent;
            if(scenario==='permission')memory.state.deniedProjectIds=[ids.project];
            if(scenario==='state')memory.tables.projetos_tca[0].status='enviado_banca';
        }});
        const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:f.gateway});
        await assert.rejects(service.updateStudentTheme({studentId:ids.student,theme:'Tema que não será persistido'}),{status:scenario==='state'?409:403});
        assert.equal(memory.tables.projetos_tca[0].tema_proposto,before);
        assert.equal(f.calls.filter(row=>row.sql.includes('alterar_tema')).length,1,'RPC revalida e recusa sem persistir o tema');
    }
});

test('contexto explícito seleciona dentre próprios projetos e tema implícito ambíguo não escreve',async()=>{
    const memory=createMemoryAdmin();memory.tables.projetos_tca.push({...project,id:'123e4567-e89b-42d3-a456-426614174009',tema_proposto:'Segundo projeto próprio'});
    const f=contextualMemory(memory);const service=createSgtcaService({supabaseAdmin:memory.client,postgresGateway:f.gateway});
    const before=structuredClone(memory.tables.projetos_tca);
    await assert.rejects(service.updateStudentTheme({studentId:ids.student,theme:'Tema indevido sem contexto'}),{status:409});
    assert.deepEqual(memory.tables.projetos_tca,before);
    assert.equal((await service.getStudentDashboard({studentId:ids.student,projectId:ids.project})).projeto.id,ids.project);
    const selected=memory.tables.projetos_tca[2].id;
    await service.updateStudentTheme({studentId:ids.student,projectId:selected,theme:'Tema do segundo projeto próprio'});
    assert.equal(memory.tables.projetos_tca[0].tema_proposto,before[0].tema_proposto);
    assert.equal(memory.tables.projetos_tca[2].tema_proposto,'Tema do segundo projeto próprio');
});
