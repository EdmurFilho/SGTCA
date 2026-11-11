'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const professorId = '123e4567-e89b-42d3-b456-426614174001';
const projectId = '123e4567-e89b-42d3-a456-426614174002';
const versionId = '123e4567-e89b-42d3-a456-426614174003';

function admin() {
    const calls = { rpc: 0 };
    const client = {
        from(table) {
            return {
                select() { return this; },
                eq(field, value) { this[field] = value; return this; },
                async maybeSingle() {
                    if (table === 'usuarios') return { data: {
                        id: professorId, nome: 'Professora sintética', email: 'prof@example.test',
                        funcao: 'professor', ativo: true,
                    }, error: null };
                    if (table === 'projetos_tca') return { data: {
                        id: projectId, id_professor: professorId, status: 'em_producao',
                    }, error: null };
                    throw new Error(`Tabela inesperada: ${table}`);
                },
            };
        },
        async rpc() { calls.rpc++; throw new Error('RPC legada não deve ser chamada'); },
    };
    return { client, calls };
}

function gateway({ rows = [{ id_projeto: projectId, id_versao_congelada: versionId, estado: 'enviada' }], error } = {}) {
    const calls = [];
    return { calls, async withActor(actor, operation) {
        calls.push(actor);
        return operation({ async query(sql, values) {
            calls.push({ sql, values });
            if (error) throw error;
            return { rows };
        } });
    } };
}

test('envio exige versão explícita e gateway; nunca usa RPC legada', async () => {
    const db = admin();
    const service = createSgtcaService({ supabaseAdmin: db.client });
    await assert.rejects(service.sendProjectToBoard({ professorId, projectId }),
        error => error.status === 400 && error.code === 'INVALID_FIELD');
    await assert.rejects(service.sendProjectToBoard({ professorId, projectId, versionId }),
        error => error.status === 503 && error.code === 'BOARD_UNAVAILABLE');
    assert.equal(db.calls.rpc, 0);
});

test('envio chama função transacional com ator e retorna apenas confirmação mínima', async () => {
    const db = admin(); const pg = gateway();
    const service = createSgtcaService({ supabaseAdmin: db.client, postgresGateway: pg });
    const result = await service.sendProjectToBoard({ professorId, projectId, versionId });
    assert.deepEqual(pg.calls, [{ userId: professorId }, {
        sql: 'SELECT * FROM sgtca.enviar_banca_com_versao($1,$2)', values: [projectId, versionId],
    }]);
    assert.deepEqual(result, { id: projectId, status: 'enviado_banca', id_versao_congelada: versionId });
    assert.equal(db.calls.rpc, 0);
});

test('recusas de permissão, composição e versão não confirmam envio', async () => {
    const scenarios = [
        ['BANCA_NAO_AUTORIZADA', 403, 'BOARD_FORBIDDEN'],
        ['BANCA_NAO_PREPARADA', 409, 'BOARD_NOT_READY'],
        ['BANCA_COMPOSICAO_INVALIDA', 409, 'BOARD_NOT_READY'],
        ['BANCA_VERSAO_INVALIDA', 409, 'BOARD_VERSION_INVALID'],
        ['BANCA_ESTADO_ALTERADO', 409, 'PROJECT_STATE_CHANGED'],
    ];
    for (const [message, status, code] of scenarios) {
        const pg = gateway({ error: Object.assign(new Error(message), { code: 'P0001' }) });
        const service = createSgtcaService({ supabaseAdmin: admin().client, postgresGateway: pg });
        await assert.rejects(service.sendProjectToBoard({ professorId, projectId, versionId }),
            error => error.status === status && error.code === code, message);
    }
    const bad = createSgtcaService({ supabaseAdmin: admin().client, postgresGateway: gateway({ rows: [] }) });
    await assert.rejects(bad.sendProjectToBoard({ professorId, projectId, versionId }),
        error => error.status === 503 && error.code === 'BOARD_UNAVAILABLE');
});

async function withServer(service, callback) {
    const app = createApp({ service, logger: { log() {}, error() {} }, config: {
        nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640,
    } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise(resolve => server.close(resolve)); }
}

test('rota HTTP recusa versão ausente/inválida e repassa UUID validado', async () => {
    const inputs = [];
    const service = {
        async authenticate() { return { userId: professorId }; },
        async sendProjectToBoard(input) {
            inputs.push(input);
            return { id: projectId, status: 'enviado_banca', id_versao_congelada: versionId };
        },
    };
    await withServer(service, async base => {
        async function post(body) {
            return fetch(`${base}/api/professor/enviar-banca`, { method: 'POST', headers: {
                authorization: 'Bearer synthetic', 'content-type': 'application/json',
            }, body: JSON.stringify(body) });
        }
        for (const body of [{ id_projeto: projectId }, { id_projeto: projectId, id_versao: 'not-uuid' }]) {
            const response = await post(body);
            assert.equal(response.status, 400);
            assert.equal((await response.json()).code, 'INVALID_FIELD');
        }
        assert.equal(inputs.length, 0);
        const response = await post({ id_projeto: projectId, id_versao: versionId });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(inputs.length, 1);
        assert.match(inputs[0].requestId, /^[0-9a-f-]{36}$/, 'o requestId da requisição chega ao serviço');
        assert.deepEqual({ ...inputs[0], requestId: undefined }, { professorId, projectId, versionId, requestId: undefined });
        assert.deepEqual((await response.json()).projeto,
            { id: projectId, status: 'enviado_banca', id_versao_congelada: versionId });
    });
});
