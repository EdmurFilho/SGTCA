'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const itemId = '123e4567-e89b-42d3-a456-426614174001';
const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://supabase.test', supabaseAnonKey: 'anon' };
const logger = { log() {}, error() {} };
const service = {
    async authenticate(token) {
        if (token !== 'ok') throw new HttpError(401, 'INVALID_TOKEN', 'Token inválido.');
        return { userId };
    },
};

async function withServer(archiveService, callback) {
    const app = createApp({ config, service, archiveService, logger });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('acervo autentica e passa apenas filtros limitados e identidade validada', async () => {
    const calls = [];
    const archiveService = {
        async list(input) { calls.push(['list', input]); return { items: [], total: 0, page: 1, totalPages: 1 }; },
        async get(input) { calls.push(['get', input]); return { id: itemId, title: 'Trabalho publicado' }; },
    };
    await withServer(archiveService, async base => {
        const denied = await fetch(`${base}/api/archive`);
        assert.equal(denied.status, 401);
        const headers = { authorization: 'Bearer ok', 'x-request-id': 'archive.request-1' };
        const list = await fetch(`${base}/api/archive?q=%20%C3%A1gua%20&year=2024&area=Ci%C3%AAncias&page=1&userId=${itemId}`, { headers });
        assert.equal(list.status, 200);
        assert.equal(list.headers.get('cache-control'), 'no-store');
        assert.deepEqual(calls[0], ['list', { userId, requestId: 'archive.request-1', query: 'água', year: 2024, area: 'Ciências', page: 1 }]);
        const detail = await fetch(`${base}/api/archive/${itemId}`, { headers });
        assert.equal(detail.status, 200);
        assert.deepEqual(calls[1], ['get', { userId, requestId: 'archive.request-1', id: itemId }]);
    });
});

test('filtros inválidos e identificadores malformados são rejeitados antes de consultar serviço', async () => {
    const archiveService = { async list() { assert.fail('consulta indevida'); }, async get() { assert.fail('detalhe indevido'); } };
    await withServer(archiveService, async base => {
        const headers = { authorization: 'Bearer ok' };
        for (const path of ['/api/archive?page=0', '/api/archive?year=2024x', '/api/archive?q=%0Ateste', '/api/archive/not-a-uuid']) {
            const response = await fetch(base + path, { headers });
            assert.equal(response.status, 400, path);
        }
    });
});

test('acervo sem backend responde indisponível após autenticação', async () => {
    await withServer(null, async base => {
        const response = await fetch(`${base}/api/archive`, { headers: { authorization: 'Bearer ok' } });
        assert.equal(response.status, 503);
        assert.equal((await response.json()).code, 'ARCHIVE_NOT_CONFIGURED');
    });
});

test('catalogação exige autenticação, valida campos e não aceita publicação enviada pelo navegador', async () => {
    const calls = [];
    const archiveService = {
        async listAdministration(input) { calls.push(['list', input]); return { items: [], page: 1, totalPages: 1, total: 0 }; },
        async createDraft(input) { calls.push(['create', input]); return { id: itemId, state: 'rascunho' }; },
        async updateDraft(input) { calls.push(['update', input]); return { id: input.id, state: 'rascunho' }; },
    };
    await withServer(archiveService, async base => {
        assert.equal((await fetch(`${base}/api/archive/administration`)).status, 401);
        const headers = { authorization: 'Bearer ok', 'content-type': 'application/json', 'x-request-id': 'archive.catalog-1' };
        const list = await fetch(`${base}/api/archive/administration?page=1&q=mem%C3%B3ria&year=2020&area=Humanas`, { headers });
        assert.equal(list.status, 200);
        assert.deepEqual(calls[0][1], { userId, requestId: 'archive.catalog-1', query: 'memória', year: 2020, area: 'Humanas', page: 1, state: null, origin: null });
        for (const path of ['?page=1001', '?year=2020x', '?q=%0Ateste', '?area=' + 'a'.repeat(121), '?state=apagado']) {
            assert.equal((await fetch(`${base}/api/archive/administration${path}`, { headers })).status, 400);
        }
        assert.equal(calls.length, 1);
        const record = { sourceReference: 'escola-2024-1', title: 'Um trabalho anterior', theme: 'História da escola', abstract: 'Resumo sintético do trabalho.', keywords: ['memória'], year: 2024, area: 'Humanas', authors: ['Autora Exemplo'], advisor: 'Docente Exemplo' };
        const created = await fetch(`${base}/api/archive/administration`, { method: 'POST', headers, body: JSON.stringify(record) });
        assert.equal(created.status, 200);
        assert.equal(calls[1][1].record.origin, 'historico');
        assert.equal(calls[1][1].record.originRef, record.sourceReference);
        assert.equal(Object.hasOwn(calls[1][1].record, 'state'), false);
        const poisoned = await fetch(`${base}/api/archive/administration`, { method: 'POST', headers, body: JSON.stringify({ ...record, state: 'publicado' }) });
        assert.equal(poisoned.status, 400);
        const forged = await fetch(`${base}/api/archive/administration/${itemId}`, { method: 'PATCH', headers, body: JSON.stringify({ ...record, authorshipApproved: true }) });
        assert.equal(forged.status, 400);
        const updated = await fetch(`${base}/api/archive/administration/${itemId}`, { method: 'PATCH', headers, body: JSON.stringify({ ...record, title: 'Título corrigido' }) });
        assert.equal(updated.status, 200);
        assert.equal(calls[2][1].id, itemId);
        assert.equal(calls[2][1].record.title, 'Título corrigido');
    });
});

test('lote valida todos os registros antes da primeira escrita e limita 20 itens', async () => {
    const calls = [];
    const archiveService = { async createDraftBatch(input) { calls.push(input); return { count: input.records.length, created: [] }; } };
    await withServer(archiveService, async base => {
        const headers = { authorization: 'Bearer ok', 'content-type': 'application/json' };
        const item = n => ({ sourceReference: `caixa-2022-${n}`, title: `Trabalho ${n}`, theme: 'História da escola', year: 2022 });
        const valid = await fetch(`${base}/api/archive/administration/batch`, { method: 'POST', headers, body: JSON.stringify({ items: [item(1), item(2)] }) });
        assert.equal(valid.status, 200);
        assert.equal((await valid.json()).data.count, 2);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].records[0].origin, 'historico');
        for (const items of [[item(3), { ...item(4), state: 'publicado' }], [item(5), item(5)], Array.from({ length: 21 }, (_, i) => item(i + 100))]) {
            const response = await fetch(`${base}/api/archive/administration/batch`, { method: 'POST', headers, body: JSON.stringify({ items }) });
            assert.equal(response.status, 400);
        }
        assert.equal(calls.length, 1);
    });
});

test('gestão do acervo: publicar, retirar e excluir validam corpo estrito, motivo e confirmação', async () => {
    const calls = [];
    const archiveService = {
        async listAdministration(input) { calls.push(['list', input]); return { items: [], page: 1, totalPages: 1, total: 0 }; },
        async publish(input) { calls.push(['publish', input]); return { id: input.id, state: 'publicado' }; },
        async withdraw(input) { calls.push(['withdraw', input]); return { id: input.id, state: 'retirado' }; },
        async remove(input) { calls.push(['remove', input]); return { id: input.id, state: 'excluido' }; },
    };
    await withServer(archiveService, async base => {
        const headers = { authorization: 'Bearer ok', 'content-type': 'application/json' };
        const post = (action, body, id = itemId) => fetch(`${base}/api/archive/administration/${id}/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
        assert.equal((await fetch(`${base}/api/archive/administration/${itemId}/publish`, { method: 'POST' })).status, 401);
        assert.equal((await post('publish', { showAuthors: true, showAdvisor: false, reason: 'Autorização arquivada' })).status, 200);
        assert.deepEqual(calls.at(-1)[1].showAuthors, true);
        for (const bad of [{ showAuthors: 'sim', showAdvisor: false, reason: 'Autorização arquivada' }, { showAuthors: true, showAdvisor: false, reason: 'curto' },
            { showAuthors: true, showAdvisor: false, reason: 'Autorização arquivada', state: 'publicado' }]) assert.equal((await post('publish', bad)).status, 400);
        assert.equal((await post('withdraw', { reason: 'Pedido do autor do trabalho' })).status, 200);
        assert.equal((await post('withdraw', { reason: 'x' })).status, 400);
        assert.equal((await post('delete', { reason: 'Registro duplicado', confirmation: 'excluir' })).status, 400);
        assert.equal((await post('delete', { reason: 'Registro duplicado', confirmation: 'EXCLUIR' })).status, 200);
        assert.equal(calls.at(-1)[0], 'remove'); assert.equal(calls.at(-1)[1].confirmation, 'EXCLUIR');
        assert.equal((await post('withdraw', { reason: 'Pedido do autor do trabalho' }, 'nao-uuid')).status, 400);
        const list = await fetch(`${base}/api/archive/administration?state=excluido`, { headers });
        assert.equal(list.status, 200); assert.equal(calls.at(-1)[1].state, 'excluido');
    });
    assert.equal(calls.filter(c => c[0] !== 'list').length, 3);
});

test('prontos para o acervo (062): lista paginada, preparar por projeto, filtro de origem e edição de item do sistema', async () => {
    const calls = [];
    const projectId = '123e4567-e89b-42d3-a456-426614174099';
    const archiveService = {
        async listAdministration(input) { calls.push(['list', input]); return { items: [], page: 1, totalPages: 1, total: 0 }; },
        async listReady(input) { calls.push(['ready', input]); return { items: [], page: input.page, totalPages: 0, total: 0 }; },
        async prepare(input) { calls.push(['prepare', input]); return { id: itemId, state: 'rascunho', origin: 'sgtca' }; },
        async createDraft(input) { calls.push(['create', input]); return { id: itemId }; },
        async updateDraft(input) { calls.push(['update', input]); return { id: input.id }; },
    };
    await withServer(archiveService, async base => {
        const headers = { authorization: 'Bearer ok', 'content-type': 'application/json' };
        assert.equal((await fetch(`${base}/api/archive/administration/ready`)).status, 401);
        assert.equal((await fetch(`${base}/api/archive/administration/ready?page=2`, { headers })).status, 200);
        assert.deepEqual(calls.at(-1), ['ready', { userId, requestId: calls.at(-1)[1].requestId, page: 2 }]);
        assert.equal((await fetch(`${base}/api/archive/administration/ready?page=0`, { headers })).status, 400);
        assert.equal((await fetch(`${base}/api/archive/administration/ready/nao-uuid/prepare`, { method: 'POST', headers })).status, 400);
        assert.equal((await fetch(`${base}/api/archive/administration/ready/${projectId.toUpperCase()}/prepare`, { method: 'POST', headers })).status, 200);
        assert.equal(calls.at(-1)[1].projectId, projectId);
        assert.equal((await fetch(`${base}/api/archive/administration?origin=sgtca`, { headers })).status, 200);
        assert.equal(calls.at(-1)[1].origin, 'sgtca');
        assert.equal((await fetch(`${base}/api/archive/administration?origin=outra`, { headers })).status, 400);
        const sysRef = `SGTCA-${itemId}`;
        const record = { sourceReference: sysRef, title: 'Título', theme: 'Tema', year: 2026 };
        assert.equal((await fetch(`${base}/api/archive/administration/${itemId}`, { method: 'PATCH', headers, body: JSON.stringify(record) })).status, 200);
        assert.equal(calls.at(-1)[1].record.origin, 'sgtca');
        // criar item com referência do sistema é recusado
        const before = calls.length;
        assert.equal((await fetch(`${base}/api/archive/administration`, { method: 'POST', headers, body: JSON.stringify(record) })).status, 400);
        assert.equal((await fetch(`${base}/api/archive/administration`, { method: 'POST', headers, body: JSON.stringify({ ...record, sourceReference: 'sgtca-falso' }) })).status, 400);
        assert.equal(calls.length, before);
    });
});

test('pesquisa com filtros (F3-E): aceita ano e área repetidos, orientação e ordem; a identidade vem só do token', async () => {
    const calls = [];
    const archiveService = { async search(input) { calls.push(input); return { items: [], total: 0, page: 1, totalPages: 0, facets: {}, overall: {} }; } };
    await withServer(archiveService, async base => {
        const headers = { authorization: 'Bearer ok', 'x-request-id': 'archive.request-2' };
        const response = await fetch(`${base}/api/archive/search?q=rio&year=2024&year=2025&year=2024&area=Linguagens&area=Matem%C3%A1tica&advisor=Ana&order=titulo&page=2&userId=${itemId}`, { headers });
        assert.equal(response.status, 200);
        assert.deepEqual(calls[0], { userId, requestId: 'archive.request-2', query: 'rio', years: [2024, 2025], areas: ['Linguagens', 'Matemática'], advisor: 'Ana', order: 'titulo', page: 2 });
        const plain = await fetch(`${base}/api/archive/search`, { headers });
        assert.equal(plain.status, 200);
        assert.deepEqual(calls[1], { userId, requestId: 'archive.request-2', query: '', years: [], areas: [], advisor: '', order: 'ano', page: 1 });
        assert.equal((await fetch(`${base}/api/archive/search`)).status, 401);
    });
});

test('pesquisa com filtros (F3-E): filtros malformados são rejeitados antes do serviço', async () => {
    const archiveService = { async search() { assert.fail('consulta indevida'); } };
    await withServer(archiveService, async base => {
        const headers = { authorization: 'Bearer ok' };
        const many = Array.from({ length: 41 }, (_, i) => `year=${2000 + i}`).join('&');
        for (const path of ['/api/archive/search?order=nota', '/api/archive/search?year=2024x', '/api/archive/search?year=1800', '/api/archive/search?area=a',
            '/api/archive/search?area=%0Ax', '/api/archive/search?q[a]=1', '/api/archive/search?page=0', `/api/archive/search?${many}`, '/api/archive/search?advisor=' + 'x'.repeat(181)]) {
            assert.equal((await fetch(base + path, { headers })).status, 400, path);
        }
    });
});
