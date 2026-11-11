'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createProjectContextService } = require('../src/services/project-context-service');
const student = '123e4567-e89b-42d3-a456-426614174000';
const project = '123e4567-e89b-42d3-a456-426614174001';
const professor = '123e4567-e89b-42d3-a456-426614174002';
const other = '123e4567-e89b-42d3-a456-426614174003';
const row = { id: project, id_aluno: student, id_professor: professor, status: 'em_producao' };
function fixture(rows, failure) {
    const calls = [];
    const service = createProjectContextService({ gateway: { async withActor(actor, operation) {
        calls.push(actor); return operation({ async query(sql, values) {
            calls.push({ sql, values }); if (failure) throw failure; return { rows };
        } });
    } } });
    return { service, calls };
}
test('resolução sem contexto usa seleção única do banco, projeta campos e preserva ator/request ID', async () => {
    for (const id of [undefined, null, project]) {
        const f = fixture([{ ...row, segredo: 'não retornar' }]);
        assert.deepEqual(await f.service.resolve({ studentId: student, projectId: id, requestId: 'context.synthetic' }), row);
        assert.deepEqual(f.calls[0], { userId: student, requestId: 'context.synthetic' });
        assert.deepEqual(f.calls[1].values, [id ?? null]);
    }
});
test('contexto único recusa respostas ambíguas, inválidas e de terceiros antes de retornar dados', async () => {
    for (const rows of [[], [row,row], [{ ...row,id:'inválido' }], [{ ...row,id_aluno:other }], [{ ...row,id_professor:null }], [{ ...row,status:null }], [{ ...row,status:'futuro_desconhecido' }]]) {
        await assert.rejects(fixture(rows).service.resolve({ studentId: student }), { status: 403 });
    }
    await assert.rejects(fixture([{ ...row,id:other }]).service.resolve({ studentId: student,projectId:project }), { status:403 });
    await assert.rejects(fixture([row]).service.resolve({ studentId:student,projectId:'' }), { status:400 });
});
test('ausência/ambiguidade do banco são explícitas e falha interna não vaza detalhes nem usa fallback', async () => {
    for (const [message,status] of [['PROJETO_NAO_ENCONTRADO',404],['PROJETO_CONTEXTO_AMBIGUO',409],['PROJETO_NAO_AUTORIZADO',403],['password=segredo',503]]) {
        const f=fixture(null,Object.assign(new Error(message),{code:'P0001'}));
        await assert.rejects(f.service.resolve({studentId:student}), error=>error.status===status&&!error.message.includes('segredo'));
        assert.equal(f.calls.length,2);
    }
    await assert.rejects(createProjectContextService({}).resolve({studentId:student}),{status:503});
});
test('tema continua exigindo contexto explícito mesmo quando a seleção para consulta é opcional', async () => {
    const f=fixture([row]);
    await assert.rejects(f.service.updateTheme({studentId:student,theme:'Tema sintético válido'}),{status:400});
    assert.deepEqual(f.calls,[]);
});
