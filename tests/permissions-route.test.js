'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const config = {
    nodeEnv: 'test',
    serveStatic: false,
    trustProxy: false,
    corsOrigins: ['https://sgtca.escola.test'],
    supabaseUrl: 'https://supabase.escola.test',
    supabaseAnonKey: 'anon-publica',
};
const logger = { log() {}, error() {} };
const service = {
    async authenticate(token) {
        if (token !== 'token-valido') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido ou expirado.');
        return { userId };
    },
    async checkReadiness() {},
};

async function withServer(permissionsService, callback) {
    const app = createApp({ config, service, permissionsService, logger });
    const server = await new Promise((resolve) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    try {
        return await callback(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
}

test('GET /api/access-context exige autenticação mesmo sem PostgreSQL configurado', async () => {
    await withServer(null, async (baseUrl) => {
        const unauthenticated = await fetch(`${baseUrl}/api/access-context`);
        assert.equal(unauthenticated.status, 401);

        const response = await fetch(`${baseUrl}/api/access-context`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        const body = await response.json();
        assert.equal(response.status, 503);
        assert.equal(body.code, 'ACCESS_CONTEXT_UNAVAILABLE');
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });
});

test('GET /api/access-context usa ator do token e encaminha request ID validado com ponto', async () => {
    let received;
    const context = { ator_id: userId, funcoes: [{ codigo: 'aluno' }], concessoes: [] };
    await withServer({
        async getAccessContext(input) { received = input; return context; },
    }, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/access-context?userId=outro`, {
            headers: {
                authorization: 'Bearer token-valido',
                'x-request-id': 'request.test-1',
            },
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('x-request-id'), 'request.test-1');
        assert.deepEqual(await response.json(), { data: context });
        assert.deepEqual(received, { userId, requestId: 'request.test-1' });
    });
});

test('GET /api/access-context não vaza detalhe interno em erro desconhecido', async () => {
    await withServer({
        async getAccessContext() { throw new Error('host=db password=segredo'); },
    }, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/access-context`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        const text = await response.text();
        assert.equal(response.status, 500);
        assert.doesNotMatch(text, /password|segredo|host=db/);
        assert.match(text, /INTERNAL_ERROR/);
    });
});

test('GET /api/access-context preserva 503 sanitizado durante indisponibilidade do banco', async () => {
    await withServer({
        async getAccessContext() {
            throw new HttpError(503, 'ACCESS_CONTEXT_UNAVAILABLE', 'O contexto de acesso está temporariamente indisponível.');
        },
    }, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/access-context`, {
            method: 'GET',
            headers: {
                authorization: 'Bearer token-valido',
                'content-type': 'application/json',
            },
            body: undefined,
        });
        const body = await response.json();
        assert.equal(response.status, 503);
        assert.equal(body.code, 'ACCESS_CONTEXT_UNAVAILABLE');
        assert.doesNotMatch(JSON.stringify(body), /host|password|segredo/);
    });
});
