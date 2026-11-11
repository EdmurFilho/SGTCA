'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');
const { createMemoryAdmin, ids } = require('./helpers/active-accounts-admin.cjs');
async function fixture(t, service, gateway) {
    const memory = createMemoryAdmin();
    const real = createSgtcaService({ supabaseAdmin: memory.client, postgresGateway: gateway });
    const app = createApp({ service: Object.assign(real, service), logger: { log() {}, error() {} }, config: {
        nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640,
    } });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
    t.after(() => new Promise(resolve => server.close(resolve)));
    return (body, token = 'synthetic-professor', suffix = '') => fetch(`http://127.0.0.1:${server.address().port}/api/professor/projetos/${ids.project.toUpperCase()}/versoes/${ids.version.toUpperCase()}/revisao${suffix}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'write-review-route', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    });
}
const input = () => ({ parecer: 'Parecer sintético de orientação', concluida: false, versao_esperada: 0, requisicao_cliente: randomUUID() });
test('PUT parecer deriva ator do token, conserva contexto/request ID e valida antes de salvar', async t => {
    const calls = [];
    const request = await fixture(t, { async saveProfessorVersionReview(value) { calls.push(value); return { numero_revisao: 1, concluida: false }; } });
    const body = { ...input(), professorId: ids.otherProfessor, p_id_professor: ids.otherProfessor };
    const response = await request(body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(calls[0].professorId, ids.professor);
    assert.equal(calls[0].projectId, ids.project);
    assert.equal(calls[0].versionId, ids.version);
    assert.equal(calls[0].requestId, 'write-review-route');
    assert.equal(calls[0].clientRequestId, body.requisicao_cliente);
    assert.equal(calls[0].feedback, body.parecer);
    assert.equal((await request(body, null)).status, 401);
    assert.equal((await request({ ...body, requisicao_cliente: 'invalid' })).status, 400);
    assert.equal(calls.length, 1);
});
test('PUT contextual sem gateway ou com recusa SQL não retorna sucesso nem detalhes internos', async t => {
    const noGateway = await fixture(t, {});
    let response = await noGateway(input());
    assert.equal(response.status, 503);
    assert.equal((await response.json()).success, undefined);
    const denied = await fixture(t, {}, { async withActor() { throw Object.assign(new Error('REVISAO_NAO_AUTORIZADA'), { code: 'P0001', detail: 'conteúdo privado' }); } });
    response = await denied(input());
    assert.equal(response.status, 403);
    const payload = await response.json();
    assert.doesNotMatch(JSON.stringify(payload), /conteúdo privado|P0001|SELECT|stack/);
    assert.equal(payload.success, undefined);
});
