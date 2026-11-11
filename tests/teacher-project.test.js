'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createTeacherProjectService,teacherPage}=require('../src/services/teacher-project-service');
const {createSgtcaService:createRealService}=require('../src/services/sgtca-service');
const ids=['123e4567-e89b-42d3-a456-426614174001','123e4567-e89b-42d3-a456-426614174002'];
const row={id_projeto:ids[0],tema:null,estado:'inscrito',aluno_nome:null};
function fixture(rows=[row],profile=[{nome:'Orientador',email:'privado@example.test'}]) {
    const calls=[];
    const gateway={async withActor(actor,operation){calls.push({actor});return operation({async query(sql,values){calls.push({sql,values});return {rows:sql.includes('consultar_perfil')?profile:rows};}});}};
    return {calls,gateway,service:createTeacherProjectService({gateway})};
}
test('docente usa mesma transação contextual, DTO mínimo e tema NULL sem consultas admin',async()=>{
    const f=fixture([{...row,email:'privado',id_aluno:ids[1],justificativa:'privada'}]);
    const service=createRealService({auth:{},storage:null,postgresGateway:f.gateway});
    const result=await service.getProfessorDashboard({professorId:ids[1],requestId:'request.synthetic',limit:1});
    assert.deepEqual(f.calls[0],{actor:{userId:ids[1],requestId:'request.synthetic'}});
    assert.equal(f.calls.length,3);
    assert.deepEqual(f.calls[2].values,[1,null]);
    assert.deepEqual(result,{perfil:{nome:'Orientador'},projetos:[{id:ids[0],tema_proposto:null,status:'inscrito',aluno_info:{nome:null}}],
        vaga:{estado:'indisponivel',origem:'legado',motivo:'CONTEXTO_LEGADO_NAO_AUTORIZAVEL',limite_vagas:null,vagas_ocupadas:null},paginacao:{limite:1,proximo_cursor:ids[0]}});
    assert.doesNotMatch(JSON.stringify(result),/email|privad|id_aluno|justificativa/);
});
test('paginação docente normaliza cursor e não inventa total',async()=>{
    const f=fixture([{...row,id_projeto:ids[1],tema:'Tema válido',aluno_nome:'Aluno'}]);
    const result=await f.service.dashboard({professorId:ids[0],limit:20,cursor:ids[0].toUpperCase()});
    assert.deepEqual(f.calls[2].values,[20,ids[0]]);
    assert.deepEqual(result.paginacao,{limite:20,proximo_cursor:null});
    assert.deepEqual((await fixture([]).service.dashboard({professorId:ids[0]})).projetos,[]);
});
test('páginas docentes recusam limites/cursor/repetição/campos desconhecidos',()=>{
    for(const input of [{limit:'01'},{limit:'1.0'},{limit:0},{limit:51},{limit:[20]},{cursor:[ids[0]]},{cursor:''},{cursor:'not-uuid'},{aluno:ids[0]},{limit:['20','20']},null])
        assert.throws(()=>teacherPage(input),error=>error.status===400);
    assert.deepEqual(teacherPage(),{limit:20,cursor:null});
});
test('DTO docente recusa UUID, ordem, cursor, estados e tipos inválidos',async()=>{
    const bad=[null,{...row,id_projeto:null},{...row,id_projeto:ids[0].toUpperCase()},{...row,estado:null},{...row,estado:'novo'},
        {...row,tema:undefined},{...row,tema:{}},{...row,aluno_nome:undefined},{...row,aluno_nome:123}];
    for(const value of bad)await assert.rejects(fixture([value]).service.dashboard({professorId:ids[0]}),error=>error.status===503);
    for(const rows of [[row,row],[{...row,id_projeto:ids[1]},row]])await assert.rejects(fixture(rows).service.dashboard({professorId:ids[0]}),error=>error.status===503);
    await assert.rejects(fixture([row]).service.dashboard({professorId:ids[0],cursor:ids[0]}),error=>error.status===503);
    await assert.rejects(fixture([row,row]).service.dashboard({professorId:ids[0],limit:1}),error=>error.status===503);
    for(const profile of [[],[{nome:null}],[{nome:''}],[{nome:'A'},{nome:'B'}]])await assert.rejects(fixture([],profile).service.dashboard({professorId:ids[0]}),error=>error.status===503);
});
test('gateway ausente falha fechado; negativas SQL e falhas internas são sanitizadas',async()=>{
    await assert.rejects(createTeacherProjectService({}).dashboard({professorId:ids[0]}),error=>error.status===503);
    for(const marker of ['SGTCA_ACESSO_NEGADO','SGTCA_ATOR_NAO_AUTORIZADO','PERFIL_NAO_AUTORIZADO','PROJETO_NAO_AUTORIZADO','senha privada']){
        const service=createTeacherProjectService({gateway:{async withActor(){throw Object.assign(new Error(marker),{code:'P0001'});}}});
        await assert.rejects(service.dashboard({professorId:ids[0]}),error=>error.status===(marker==='senha privada'?503:403)&&!error.message.includes('senha'));
    }
});
