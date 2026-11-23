'use strict';
// F4-D (104): serviço e rotas da marca de "já viu" do guia de primeiro acesso.
// A regra real (dono = ator, quatro guias, idempotência, LGPD) está nas funções SQL: ver
// database/tests/first-access-guides-local.cjs. Aqui conferimos que a identidade vem só do token, que a entrada é validada
// antes do banco, que o formato devolvido é conferido e que os erros viram frases sem vazar detalhe.
const test = require('node:test'); const assert = require('node:assert/strict'); const { randomUUID } = require('node:crypto');
const { createFirstAccessService, FIRST_ACCESS_GUIDES } = require('../src/services/first-access-service');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const userId = randomUUID();
const input = { userId, requestId: 'synthetic-guides' };
const when = '2026-11-22T10:00:00Z';
function fixture(value, error) {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query(sql, params) {
        calls.push({ sql, params }); if (error) throw error; return { rows: [{ modelo: value }] }; } }); } };
    return { calls, service: createFirstAccessService({ gateway }) };
}
const sqlError = marker => Object.assign(new Error(marker), { code: 'P0001' });

test('os quatro guias do contrato', () => { assert.deepEqual([...FIRST_ACCESS_GUIDES], ['aluno', 'orientador', 'coordenacao', 'secretaria']); });

test('lista: ator do token, RPC sem parâmetros, DTO conferido; formato estranho falha fechado', async () => {
    const f = fixture({ itens: [{ guia: 'aluno', visto_em: when }] });
    assert.deepEqual(await f.service.list(input), { itens: [{ guia: 'aluno', visto_em: when }] });
    assert.deepEqual(f.calls[0], { userId, requestId: 'synthetic-guides' });
    assert.match(f.calls[1].sql, /sgtca\.listar_guias_vistos\(\)/); assert.deepEqual(f.calls[1].params, []);
    const dup = { guia: 'aluno', visto_em: when };
    for (const bad of [null, {}, { itens: 'x' }, { itens: [dup, dup] }, { itens: [{ guia: 'avaliador', visto_em: when }] }, { itens: [{ guia: 'aluno', visto_em: 'ontem' }] },
        { itens: [null] }, { itens: Array.from({ length: 5 }, () => dup) }])
        await assert.rejects(fixture(bad).service.list(input), { status: 503 });
});

test('marcar: só os quatro guias chegam ao banco; resposta conferida', async () => {
    const f = fixture({ guia: 'orientador', visto_em: when, ja_existia: false });
    assert.deepEqual(await f.service.markSeen({ ...input, guide: 'orientador' }), { guia: 'orientador', visto_em: when, ja_existia: false });
    assert.match(f.calls[1].sql, /sgtca\.marcar_guia_visto\(\$1::text\)/); assert.deepEqual(f.calls[1].params, ['orientador']);
    const g = fixture({});
    for (const guide of ['avaliador', '', 'ALUNO', undefined, null, 7, 'aluno; DROP'])
        await assert.rejects(g.service.markSeen({ ...input, guide }), { status: 400 });
    for (const bad of [{ userId: null }, { userId: 'x' }]) await assert.rejects(g.service.markSeen({ ...input, guide: 'aluno', ...bad }), { status: 400 });
    assert.equal(g.calls.length, 0);
    // o banco devolvendo outro guia ou sem o indicador: falha fechada
    await assert.rejects(fixture({ guia: 'aluno', visto_em: when, ja_existia: false }).service.markSeen({ ...input, guide: 'orientador' }), { status: 503 });
    await assert.rejects(fixture({ guia: 'aluno', visto_em: when }).service.markSeen({ ...input, guide: 'aluno' }), { status: 503 });
});

test('negativos: ator inválido e guia inválido do banco viram 403/400 em frase, sem SQL; erro desconhecido vira 503', async () => {
    for (const [marker, status] of [['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['SGTCA_MFA_OBRIGATORIO', 403], ['SGTCA_TROCA_SENHA_PENDENTE', 403], ['GUIA_INVALIDO', 400]]) {
        await assert.rejects(fixture(null, sqlError(marker)).service.list(input), e => e.status === status && !/SELECT|sgtca\./.test(e.message));
        await assert.rejects(fixture(null, sqlError(marker)).service.markSeen({ ...input, guide: 'aluno' }), { status });
    }
    await assert.rejects(fixture(null, Object.assign(new Error('senha privada'), { code: 'XX000' })).service.list(input), e => e.status === 503 && !/senha/.test(e.message));
    await assert.rejects(createFirstAccessService({}).list(input), { status: 503 });
});

test('composição no serviço principal: métodos expostos usam o gateway com o ator', async () => {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query() { return { rows: [{ modelo: { itens: [] } }] }; } }); } };
    const service = createSgtcaService({ postgresGateway: gateway, supabaseAdmin: { from() { assert.fail('admin'); } } });
    assert.deepEqual(await service.listSeenGuides(input), { itens: [] });
    assert.deepEqual(calls[0], { userId, requestId: 'synthetic-guides' });
});

test('HTTP: sem token 401; identidade só do token; guia desconhecido 400; corpo e consulta 400; sem cache', async t => {
    const received = [];
    const service = {
        async authenticate(token) { if (token === 'synthetic') return { userId }; throw new HttpError(401, 'AUTH_REQUIRED', 'Sessão inválida.'); },
        async listSeenGuides(v) { received.push(['list', v]); return { itens: [] }; },
        async markGuideSeen(v) { received.push(['mark', v]); return { guia: v.guide, visto_em: when, ja_existia: false }; },
    };
    const app = createApp({ service, logger: { log() {}, error() {} }, config: { serveStatic: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic' } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => new Promise(r => server.close(r)));
    const base = `http://127.0.0.1:${server.address().port}/api/me/guides`;
    const auth = { Authorization: 'Bearer synthetic' }, json = { ...auth, 'Content-Type': 'application/json' };
    assert.equal((await fetch(base)).status, 401);
    assert.equal((await fetch(`${base}/aluno/seen`, { method: 'POST' })).status, 401);
    assert.equal(received.length, 0);
    let r = await fetch(base, { headers: auth }); assert.equal(r.status, 200); assert.equal(r.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual((await r.json()).data, { itens: [] });
    assert.equal(received[0][1].userId, userId); assert.ok(received[0][1].requestId);
    r = await fetch(`${base}?conta=${randomUUID()}`, { headers: auth }); assert.equal(r.status, 400);
    r = await fetch(`${base}/aluno/seen`, { method: 'POST', headers: auth }); assert.equal(r.status, 200);
    assert.equal(received.at(-1)[1].guide, 'aluno'); assert.equal(received.at(-1)[1].userId, userId);
    r = await fetch(`${base}/coordenacao/seen`, { method: 'POST', headers: json, body: '{}' }); assert.equal(r.status, 200);
    for (const guide of ['avaliador', 'ALUNO', 'aluno%20', randomUUID()]) {
        r = await fetch(`${base}/${guide}/seen`, { method: 'POST', headers: auth }); assert.equal(r.status, 400, guide);
    }
    r = await fetch(`${base}/aluno/seen`, { method: 'POST', headers: json, body: JSON.stringify({ id_usuario: randomUUID() }) }); assert.equal(r.status, 400);
    r = await fetch(`${base}/aluno/seen?conta=${randomUUID()}`, { method: 'POST', headers: auth }); assert.equal(r.status, 400);
    assert.equal(received.filter(x => x[0] === 'mark').length, 2, 'só as duas marcações válidas chegaram ao serviço');
});
