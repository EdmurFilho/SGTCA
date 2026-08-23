'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSgtcaService } = require('../src/services/sgtca-service');

const studentId = '123e4567-e89b-42d3-a456-426614174000';
const professorId = '123e4567-e89b-42d3-b456-426614174001';

function adminWithProfile(role) {
    let rpcCalled = false;
    const profileQuery = {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
            return { data: { id: studentId, nome: 'Usuário', email: 'u@e.test', funcao: role }, error: null };
        },
    };

    return {
        client: {
            auth: {},
            from(table) {
                assert.equal(table, 'usuarios');
                return profileQuery;
            },
            async rpc() {
                rpcCalled = true;
                return { data: { id_projeto: 'projeto-1' }, error: null };
            },
        },
        wasRpcCalled: () => rpcCalled,
    };
}

test('inscrição bloqueia usuário autenticado que não é aluno', async () => {
    const admin = adminWithProfile('professor');
    const service = createSgtcaService({ supabaseAdmin: admin.client });

    await assert.rejects(
        service.enrollStudent({ studentId, professorId, theme: 'Um tema válido de pesquisa' }),
        (error) => error.status === 403 && error.code === 'ROLE_FORBIDDEN',
    );
    assert.equal(admin.wasRpcCalled(), false);
});

test('inscrição de aluno usa RPC somente após validar o perfil', async () => {
    const admin = adminWithProfile('aluno');
    const service = createSgtcaService({ supabaseAdmin: admin.client });

    const result = await service.enrollStudent({
        studentId,
        professorId,
        theme: 'Um tema válido de pesquisa',
    });

    assert.equal(result.id_projeto, 'projeto-1');
    assert.equal(admin.wasRpcCalled(), true);
});
