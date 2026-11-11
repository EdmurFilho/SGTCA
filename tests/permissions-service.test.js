'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPermissionsService, mapDatabaseError } = require('../src/services/permissions-service');

const userId = '123e4567-e89b-42d3-a456-426614174000';

test('serviço consulta contexto_sessao sem IDs do cliente e usa a transação do ator', async () => {
    let actorInput;
    let queryInput;
    const context = { ator_id: userId, funcoes: [], concessoes: [] };
    const service = createPermissionsService({
        gateway: {
            async withActor(input, operation) {
                actorInput = input;
                return operation({
                    async query(text, values) {
                        queryInput = { text, values };
                        return { rows: [{ contexto: context }] };
                    },
                });
            },
        },
    });
    assert.equal(await service.getAccessContext({ userId, requestId: 'request.test-1' }), context);
    assert.deepEqual(actorInput, { userId, requestId: 'request.test-1' });
    assert.deepEqual(queryInput, { text: 'SELECT sgtca.contexto_sessao() AS contexto', values: undefined });
});

test('serviço converte conflitos recuperáveis sem repetir a operação', async () => {
    for (const code of ['40P01', '40001']) {
        let calls = 0;
        const service = createPermissionsService({
            gateway: { async withActor() { calls += 1; throw Object.assign(new Error('detalhe privado'), { code }); } },
        });
        await assert.rejects(
            service.getAccessContext({ userId, requestId: 'request-1' }),
            (error) => error.status === 409 && error.code === 'ACCESS_CONTEXT_CONFLICT' && !error.message.includes('privado'),
        );
        assert.equal(calls, 1);
    }
});

test('serviço converte indisponibilidade de conexão em 503 sem vazar detalhes', async () => {
    for (const code of ['ECONNREFUSED', 'EAI_AGAIN', 'ETIMEDOUT', '08006', '53300', '57P03']) {
        const service = createPermissionsService({
            gateway: {
                async withActor() {
                    throw Object.assign(new Error('host=db password=segredo'), { code });
                },
            },
        });
        await assert.rejects(
            service.getAccessContext({ userId, requestId: 'request-1' }),
            (error) => error.status === 503
                && error.code === 'ACCESS_CONTEXT_UNAVAILABLE'
                && !/host|password|segredo/.test(error.message),
        );
    }
});

test('serviço converte perfil recusado e sanitiza erros desconhecidos', async () => {
    const profileError = Object.assign(new Error('SGTCA_ATOR_NAO_AUTORIZADO detalhe interno'), { code: 'P0001' });
    const profile = mapDatabaseError(profileError);
    assert.equal(profile.status, 403);
    assert.equal(profile.code, 'PROFILE_FORBIDDEN');
    assert.doesNotMatch(profile.message, /SGTCA_/);

    const unknown = mapDatabaseError(Object.assign(new Error('password=segredo'), { code: 'XX000' }));
    assert.equal(unknown.status, 500);
    assert.equal(unknown.code, 'ACCESS_CONTEXT_FAILED');
    assert.doesNotMatch(unknown.message, /segredo/);
});

test('serviço recusa resposta ausente ou inválida do banco com erro sanitizado', async () => {
    const service = createPermissionsService({
        gateway: { async withActor(_input, operation) { return operation({ async query() { return { rows: [] }; } }); } },
    });
    await assert.rejects(
        service.getAccessContext({ userId, requestId: 'request-1' }),
        (error) => error.status === 500 && error.code === 'ACCESS_CONTEXT_FAILED',
    );
});
