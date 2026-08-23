'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const professorId = '123e4567-e89b-42d3-b456-426614174001';

const config = {
    nodeEnv: 'test',
    serveStatic: false,
    trustProxy: false,
    corsOrigins: ['https://sgtca.escola.test'],
    supabaseUrl: 'https://supabase.escola.test',
    supabaseInternalUrl: 'http://127.0.0.1:8000',
    supabaseAnonKey: 'anon-publica',
    supabaseServiceRoleKey: 'segredo-que-nao-pode-vazar',
};

const silentLogger = { log() {}, error() {} };

function fakeService(overrides = {}) {
    return {
        async authenticate(token) {
            if (token !== 'token-valido') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido ou expirado.');
            return { userId, email: 'aluno@escola.test' };
        },
        async checkReadiness() {},
        async getMyProfile() {
            return { id: userId, nome: 'Aluno Teste', funcao: 'aluno' };
        },
        async getStudentDashboard() {
            return {
                perfil: { id: userId, nome: 'Aluno Teste', funcao: 'aluno' },
                projeto: null,
                orientadores: [],
            };
        },
        async getProfessorDashboard() {
            return {
                perfil: { id: userId, nome: 'Professor Teste', funcao: 'professor' },
                vaga: null,
                projetos: [],
            };
        },
        async enrollStudent(input) {
            return { id_projeto: 'projeto-1', ...input };
        },
        async sendProjectToBoard(input) {
            return { id: input.projectId, status: 'enviado_banca' };
        },
        ...overrides,
    };
}

async function withServer(service, callback, appConfig = config) {
    const app = createApp({ config: appConfig, service, logger: silentLogger });
    const server = await new Promise((resolve) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const address = server.address();

    try {
        return await callback(`http://127.0.0.1:${address.port}`);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
}

test('liveness responde sem consultar dependências e envia headers seguros', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health/live`);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
        assert.equal(response.headers.get('x-powered-by'), null);
        assert.ok(response.headers.get('content-security-policy'));
        assert.deepEqual(await response.json(), { status: 'ok' });
    });
});

test('modo local serve o login na mesma origem da API', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/`);
        const html = await response.text();
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.match(html, /Sistema de Gestão de Trabalhos/);
        assert.doesNotMatch(response.headers.get('content-security-policy'), /cdn\.jsdelivr\.net/);
    }, { ...config, serveStatic: true });
});

test('modo local serve o cliente Supabase pela própria origem', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/vendor/supabase.js`);
        const script = await response.text();
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /javascript/);
        assert.match(script, /createClient/);
    }, { ...config, serveStatic: true });
});

test('configuração pública nunca expõe a chave service_role', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/config`);
        const text = await response.text();
        assert.equal(response.status, 200);
        assert.match(text, /anon-publica/);
        assert.doesNotMatch(text, /segredo-que-nao-pode-vazar/);
        assert.doesNotMatch(text, /127\.0\.0\.1:8000/);
    });
});

test('rota protegida rejeita ausência de bearer token', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/inscrever`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id_professor: professorId, tema_proposto: 'Tema válido para o TCA' }),
        });
        const body = await response.json();
        assert.equal(response.status, 401);
        assert.equal(body.code, 'AUTH_REQUIRED');
        assert.equal(typeof body.error, 'string');
    });
});

test('perfil autenticado é obtido pela API sem aceitar ID do cliente', async () => {
    let received;
    const service = fakeService({
        async getMyProfile(input) {
            received = input;
            return { id: userId, nome: 'Aluno Teste', funcao: 'aluno' };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/me`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(received, { userId });
        assert.equal(body.data.perfil.funcao, 'aluno');
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });
});

test('dashboard do aluno deriva a identidade exclusivamente do token', async () => {
    let received;
    const service = fakeService({
        async getStudentDashboard(input) {
            received = input;
            return { perfil: { id: userId, funcao: 'aluno' }, projeto: null, orientadores: [] };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/dashboard?studentId=${professorId}`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(received, { studentId: userId });
    });
});

test('dashboard do professor deriva a identidade exclusivamente do token', async () => {
    let received;
    const service = fakeService({
        async getProfessorDashboard(input) {
            received = input;
            return { perfil: { id: userId, funcao: 'professor' }, vaga: null, projetos: [] };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/professor/dashboard`, {
            headers: { authorization: 'Bearer token-valido' },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(received, { professorId: userId });
    });
});

test('inscrição autenticada usa a identidade do token', async () => {
    let received;
    const service = fakeService({
        async enrollStudent(input) {
            received = input;
            return { id_projeto: 'projeto-1' };
        },
    });

    await withServer(service, async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/aluno/inscrever`, {
            method: 'POST',
            headers: {
                authorization: 'Bearer token-valido',
                'content-type': 'application/json',
                origin: 'https://sgtca.escola.test',
            },
            body: JSON.stringify({
                id_aluno: professorId,
                id_professor: professorId,
                tema_proposto: '  Tema   válido para o TCA  ',
            }),
        });

        assert.equal(response.status, 201);
        assert.deepEqual(received, {
            studentId: userId,
            professorId,
            theme: 'Tema válido para o TCA',
        });
    });
});

test('CORS rejeita origem não autorizada', async () => {
    await withServer(fakeService(), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/config`, {
            headers: { origin: 'https://atacante.test' },
        });
        const body = await response.json();
        assert.equal(response.status, 403);
        assert.equal(body.code, 'ORIGIN_FORBIDDEN');
    });
});

test('readiness informa indisponibilidade sem vazar o erro interno', async () => {
    await withServer(fakeService({
        async checkReadiness() { throw new Error('senha=segredo'); },
    }), async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/health/ready`);
        const text = await response.text();
        assert.equal(response.status, 503);
        assert.match(text, /DEPENDENCY_UNAVAILABLE/);
        assert.doesNotMatch(text, /senha=segredo/);
    });
});
