'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createCampaignsService, mapDatabaseError } = require('../src/services/campaigns-service');
const v = require('../src/campaigns-validation');

const userId = '123e4567-e89b-42d3-a456-426614174000';
const campaignId = '123e4567-e89b-42d3-a456-426614174001';
const projectId = '123e4567-e89b-42d3-a456-426614174002';
const requestId = '123e4567-e89b-42d3-a456-426614174003';
const studentId = '123e4567-e89b-42d3-a456-426614174004';
const config = { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'https://supabase.test', supabaseAnon: 'anon', supabaseAnonKey: 'anon' };
const logger = { log() {}, error() {} };
const justification = 'Inscrição tardia autorizada pela coordenação';

function fixture(result) {
    const calls = [];
    const gateway = { async withActor(context, callback) {
        calls.push(['context', context]);
        return callback({ async query(sql, values) { calls.push([sql, values]); return { rows: [{ resultado: result }] }; } });
    } };
    return { calls, service: createCampaignsService({ gateway }) };
}

async function withServer(campaignsService, callback) {
    const app = createApp({ config, service: { async authenticate(token) { if (token !== 'ok') throw new Error('token'); return { userId }; } }, campaignsService, logger });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    try { await callback(`http://127.0.0.1:${server.address().port}`); }
    finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}
const post = (base, path, body) => fetch(`${base}${path}`, {
    method: 'POST', headers: { authorization: 'Bearer ok', 'content-type': 'application/json', 'x-request-id': 'prod.request-1' }, body: JSON.stringify(body),
});

test('validação do lote: campos exatos, UUID e contagem inteira não negativa', () => {
    assert.deepEqual(v.validateProductionStart({ requestId: requestId.toUpperCase(), expectedCount: 0 }), { clientRequestId: requestId, expectedCount: 0 });
    for (const body of [null, [], {}, { requestId }, { expectedCount: 1 }, { requestId, expectedCount: -1 }, { requestId, expectedCount: 1.5 },
        { requestId, expectedCount: '2' }, { requestId, expectedCount: 100001 }, { requestId: 'x', expectedCount: 1 },
        { requestId, expectedCount: 1, userId }, { requestId, expectedCount: 1, campaignId }]) {
        assert.throws(() => v.validateProductionStart(body), error => error.status === 400, JSON.stringify(body));
    }
});

test('validação da exceção: campos exatos, aluno UUID e justificativa normalizada de 10 a 500', () => {
    assert.deepEqual(v.validateProductionException({ requestId, studentId, justification: `  ${justification}  ` }), { clientRequestId: requestId, studentId, justification });
    for (const body of [{ requestId, studentId }, { requestId, studentId, justification: 'curta' }, { requestId, studentId, justification: 'x'.repeat(501) },
        { requestId, studentId, justification: 12345678901 }, { requestId, studentId: 'x', justification },
        { requestId, studentId, justification, projectId }, { requestId, studentId, justification: 'texto\u0000controle' }]) {
        assert.throws(() => v.validateProductionException(body), error => error.status === 400, JSON.stringify(body));
    }
});

test('serviço chama RPCs fixas parametrizadas com a identidade do contexto', async () => {
    const f = fixture({ ok: true });
    await f.service.getProductionPreview({ userId, requestId: 'r', campaignId });
    await f.service.startProduction({ userId, requestId: 'r', campaignId, clientRequestId: requestId, expectedCount: 2 });
    await f.service.startProjectException({ userId, requestId: 'r', projectId, studentId, clientRequestId: requestId, justification });
    assert.deepEqual(f.calls.filter(c => c[0] !== 'context').map(c => c[0]), [
        'SELECT sgtca.previa_inicio_producao_campanha($1::uuid) AS resultado',
        'SELECT sgtca.iniciar_producao_campanha($1::uuid,$2::uuid,$3::integer) AS resultado',
        'SELECT sgtca.iniciar_producao_projeto_excecao($1::uuid,$2::uuid,$3::uuid,$4::text) AS resultado']);
    assert.deepEqual(f.calls[3][1], [campaignId, requestId, 2]);
    assert.deepEqual(f.calls[5][1], [projectId, studentId, requestId, justification]);
    assert.deepEqual(f.calls[0][1], { userId, requestId: 'r' });
});

test('erros de produção mapeiam para 403/404/409/422 em português sem vazar detalhes', () => {
    const cases = [
        ['SGTCA_ACESSO_NEGADO', 403], ['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['SGTCA_CAMPANHA_NAO_ENCONTRADA', 404], ['SGTCA_PROJETO_NAO_ENCONTRADO', 404],
        ['PRODUCAO_JA_LIBERADA', 409], ['PRODUCAO_CONTAGEM_DIVERGENTE', 409], ['PRODUCAO_INCONSISTENCIA', 409], ['PRODUCAO_CAMPANHA_NAO_ENCERRADA', 409],
        ['PRODUCAO_REQUISICAO_REUTILIZADA', 409], ['PRODUCAO_LOTE_AUSENTE', 409], ['PRODUCAO_EXCECAO_INVALIDA', 409], ['PRODUCAO_PROJETO_ESTADO_INVALIDO', 409],
        ['PRODUCAO_PESSOA_INATIVA', 409], ['PRODUCAO_PARAMETROS_INVALIDOS', 422], ['PRODUCAO_JUSTIFICATIVA_INVALIDA', 422], ['PRODUCAO_ALUNO_DIVERGENTE', 422],
    ];
    for (const [code, status] of cases) {
        const mapped = mapDatabaseError(Object.assign(new Error(`${code} tabela privada`), { code: 'P0001', detail: 'segredo' }));
        assert.equal(mapped.status, status, code); assert.equal(mapped.code, code);
        assert.doesNotMatch(JSON.stringify(mapped) + mapped.message, /tabela privada|segredo/);
        if (status === 409 || status === 422) assert.match(mapped.message, /[a-záéíóúãõç]{3,}/i);
    }
    const unknown = mapDatabaseError(Object.assign(new Error('PRODUCAO_DESCONHECIDA segredo'), { code: 'P0001' }));
    assert.equal(unknown.code, 'CAMPAIGN_OPERATION_FAILED'); assert.doesNotMatch(unknown.message, /segredo/);
});

test('rotas de produção: identidade do token, parâmetros de rota e corpo estrito', async () => {
    const calls = [];
    const api = {
        async getProductionPreview(input) { calls.push(['preview', input]); return { estado: 'encerrada' }; },
        async startProduction(input) { calls.push(['start', input]); return { quantidade: 2, replay: false }; },
        async startProjectException(input) { calls.push(['exception', input]); return { id_projeto: projectId, replay: false }; },
    };
    await withServer(api, async base => {
        const headers = { authorization: 'Bearer ok', 'x-request-id': 'prod.request-1' };
        const preview = await fetch(`${base}/api/campaigns/${campaignId}/production`, { headers });
        assert.equal(preview.status, 200); assert.equal(preview.headers.get('cache-control'), 'no-store');
        assert.deepEqual((await preview.json()).data, { estado: 'encerrada' });
        const start = await post(base, `/api/campaigns/${campaignId}/production`, { requestId, expectedCount: 2 });
        assert.equal(start.status, 200); assert.deepEqual((await start.json()).data, { quantidade: 2, replay: false });
        const exception = await post(base, `/api/campaigns/projects/${projectId}/production-exception`, { requestId, studentId, justification });
        assert.equal(exception.status, 200);
        assert.deepEqual(calls, [
            ['preview', { userId, requestId: 'prod.request-1', campaignId }],
            ['start', { userId, requestId: 'prod.request-1', campaignId, clientRequestId: requestId, expectedCount: 2 }],
            ['exception', { userId, requestId: 'prod.request-1', projectId, clientRequestId: requestId, studentId, justification }],
        ]);
    });
});

test('rotas de produção recusam campos desconhecidos, ator forjado e IDs inválidos sem chamar o serviço', async () => {
    const api = new Proxy({}, { get: () => () => assert.fail('não deve chamar o serviço') });
    await withServer(api, async base => {
        for (const [path, body] of [
            [`/api/campaigns/${campaignId}/production`, { requestId, expectedCount: 1, userId }],
            [`/api/campaigns/${campaignId}/production`, { requestId, expectedCount: -1 }],
            [`/api/campaigns/${campaignId}/production`, {}],
            ['/api/campaigns/nao-e-uuid/production', { requestId, expectedCount: 1 }],
            [`/api/campaigns/projects/${projectId}/production-exception`, { requestId, studentId, justification, actorId: userId }],
            [`/api/campaigns/projects/${projectId}/production-exception`, { requestId, studentId, justification: 'curta' }],
            ['/api/campaigns/projects/xyz/production-exception', { requestId, studentId, justification }],
        ]) {
            const response = await post(base, path, body);
            assert.equal(response.status, 400, path + JSON.stringify(body));
            assert.equal((await response.json()).code, 'INVALID_CAMPAIGN_INPUT');
        }
        assert.equal((await fetch(`${base}/api/campaigns/xyz/production`, { headers: { authorization: 'Bearer ok' } })).status, 400);
    });
});

test('erro de domínio chega ao cliente como status mapeado e mensagem pública', async () => {
    const throwing = code => createCampaignsService({ gateway: { async withActor() { throw Object.assign(new Error(`${code} detalhe privado`), { code: 'P0001' }); } } });
    for (const [code, status] of [['PRODUCAO_CONTAGEM_DIVERGENTE', 409], ['PRODUCAO_ALUNO_DIVERGENTE', 422], ['SGTCA_ACESSO_NEGADO', 403]]) {
        await withServer(throwing(code), async base => {
            const response = await post(base, `/api/campaigns/${campaignId}/production`, { requestId, expectedCount: 3 });
            assert.equal(response.status, status);
            const payload = await response.json();
            assert.equal(payload.code, code); assert.doesNotMatch(JSON.stringify(payload), /detalhe privado/);
        });
    }
});
