'use strict';
// F1-G (076): serviço e rotas do acompanhamento das correções (marca do aluno e "visto pelo aluno").
// A autorização real está nas funções SQL (ver database/tests/review-followup-local.cjs); aqui conferimos que a
// identidade vem só do token, que a entrada é validada, que o formato devolvido é conferido e que os erros do banco
// viram 403/404/400 sem vazar detalhe.
const test = require('node:test'); const assert = require('node:assert/strict'); const { randomUUID } = require('node:crypto');
const { createReviewFollowupService } = require('../src/services/review-followup-service');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const userId = randomUUID(), projectId = randomUUID(), versionId = randomUUID(), commentId = randomUUID();
const input = { userId, projectId, versionId, requestId: 'synthetic-followup' };
const followup = (over = {}) => ({ papel: 'aluno', versao: { id: versionId, id_projeto: projectId, numero_versao: 2 },
    marcas: [{ id_comentario: commentId, estado: 'feito', marcado_em: '2026-11-17T10:00:00Z',
        respostas: [{ id: randomUUID(), texto: 'Acrescentei a fonte.', criado_em: '2026-11-17T10:01:00Z', do_aluno: true, nome_autor: 'Aluno' }] }],
    parecer: { numero_revisao: 1, visto_em: '2026-11-17T09:00:00Z' }, ...over });
function fixture(value, error) {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query(sql, params) {
        calls.push({ sql, params }); if (error) throw error; return { rows: [{ modelo: typeof value === 'function' ? value(sql) : value }] }; } }); } };
    return { calls, service: createReviewFollowupService({ gateway }) };
}
const sqlError = marker => Object.assign(new Error(marker), { code: 'P0001' });

test('leitura: ator do token, RPC certa, DTO conferido; papel e versão cruzados falham fechados', async () => {
    const f = fixture(followup());
    const r = await f.service.get(input);
    assert.deepEqual(f.calls[0], { userId, requestId: 'synthetic-followup' });
    assert.match(f.calls[1].sql, /sgtca\.acompanhamento_correcoes_versao\(\$1::uuid,\$2::uuid\)/);
    assert.deepEqual(f.calls[1].params, [projectId, versionId]);
    assert.equal(r.marcas[0].estado, 'feito'); assert.equal(r.parecer.visto_em, '2026-11-17T09:00:00Z');
    for (const bad of [followup({ papel: 'avaliador' }), followup({ versao: { id: randomUUID(), id_projeto: projectId, numero_versao: 2 } }),
        followup({ marcas: [{ id_comentario: commentId, estado: 'resolvido', marcado_em: null, respostas: [] }] }),
        followup({ papel: 'coordenacao' }), // coordenação nunca recebe texto de respostas
        followup({ marcas: [{ id_comentario: commentId, estado: 'feito', marcado_em: null, respostas: [] }, { id_comentario: commentId, estado: 'feito', marcado_em: null, respostas: [] }] }),
        null, {}])
        await assert.rejects(fixture(bad).service.get(input), { status: 503 });
    const coord = await fixture(followup({ papel: 'coordenacao', marcas: [{ id_comentario: commentId, estado: 'a_fazer', marcado_em: null, respostas: [] }] })).service.get(input);
    assert.equal(coord.papel, 'coordenacao');
});

test('marca: só "a_fazer" ou "feito", sem campos extras; identificadores inválidos não chegam ao banco', async () => {
    const f = fixture({ id_comentario: commentId, estado: 'feito', marcado_em: '2026-11-17T10:00:00Z' });
    assert.deepEqual(await f.service.mark({ ...input, commentId, body: { estado: 'feito' } }), { id_comentario: commentId, estado: 'feito', marcado_em: '2026-11-17T10:00:00Z' });
    assert.match(f.calls[1].sql, /sgtca\.marcar_correcao_aluno/); assert.deepEqual(f.calls[1].params, [projectId, versionId, commentId, 'feito']);
    const g = fixture({});
    for (const body of [{ estado: 'resolvido' }, { estado: null }, {}, { estado: 'feito', id_aluno: randomUUID() }, [], null])
        await assert.rejects(g.service.mark({ ...input, commentId, body }), { status: 400 });
    for (const bad of [{ commentId: 'x' }, { commentId: null }, { projectId: '1' }, { userId: null }])
        await assert.rejects(g.service.mark({ ...input, commentId, body: { estado: 'feito' }, ...bad }), { status: 400 });
    assert.equal(g.calls.length, 0);
    // resposta do banco com outro comentário ou outro estado: falha fechada
    await assert.rejects(fixture({ id_comentario: randomUUID(), estado: 'feito', marcado_em: '2026-11-17T10:00:00Z' }).service.mark({ ...input, commentId, body: { estado: 'feito' } }), { status: 503 });
});

test('visto: devolve o carimbo; primeira vez e repetição; sem parecer não grava', async () => {
    const first = await fixture({ parecer: { numero_revisao: 1, visto_em: '2026-11-17T09:00:00Z' }, registrado_agora: true }).service.seen(input);
    assert.equal(first.registrado_agora, true);
    const again = await fixture({ parecer: { numero_revisao: 1, visto_em: '2026-11-17T09:00:00Z' }, registrado_agora: false }).service.seen(input);
    assert.equal(again.parecer.visto_em, first.parecer.visto_em);
    assert.deepEqual(await fixture({ parecer: null, registrado_agora: false }).service.seen(input), { parecer: null, registrado_agora: false });
    for (const bad of [{ parecer: null, registrado_agora: true }, { parecer: { numero_revisao: 1, visto_em: null }, registrado_agora: true }, {}])
        await assert.rejects(fixture(bad).service.seen(input), { status: 503 });
});

test('negativos: outro aluno, outro orientador, avaliador e ator inválido viram 403/404 sem detalhe; erro desconhecido vira 503', async () => {
    // O banco nega com estes marcadores (ensaio SQL): o serviço só traduz.
    for (const [marker, status] of [['ACOMPANHAMENTO_ACESSO_NEGADO', 403], ['COMENTARIO_ACESSO_NEGADO', 403], ['SGTCA_ATOR_NAO_AUTORIZADO', 403],
        ['COMENTARIO_NAO_ENCONTRADO', 404], ['COMENTARIO_INVALIDO', 400]]) {
        for (const method of ['get', 'seen']) await assert.rejects(fixture(null, sqlError(marker)).service[method](input), e => e.status === status && !/SELECT|sgtca\./.test(e.message));
        await assert.rejects(fixture(null, sqlError(marker)).service.mark({ ...input, commentId, body: { estado: 'feito' } }), { status });
    }
    await assert.rejects(fixture(null, Object.assign(new Error('senha privada'), { code: 'XX000' })).service.get(input), e => e.status === 503 && !/senha/.test(e.message));
    await assert.rejects(createReviewFollowupService({}).get(input), { status: 503 });
});

test('composição no serviço principal: métodos expostos usam o gateway com o ator', async () => {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query() { return { rows: [{ modelo: followup() }] }; } }); } };
    const service = createSgtcaService({ postgresGateway: gateway, supabaseAdmin: { from() { assert.fail('admin'); } } });
    assert.equal((await service.getReviewFollowup(input)).papel, 'aluno');
    assert.deepEqual(calls[0], { userId, requestId: 'synthetic-followup' });
});

test('HTTP: sem token 401; identidade só do token; ids forjados 400; corpo com ator injetado 400; sem cache', async t => {
    const received = [];
    const service = {
        async authenticate(token) { if (token !== 'synthetic') throw new HttpError(401, 'AUTH_REQUIRED', 'Sessão inválida.'); return { userId }; },
        async getReviewFollowup(v) { received.push(['get', v]); return followup(); },
        async markReviewCorrection(v) { received.push(['mark', v]); if (v.body.estado !== 'feito' && v.body.estado !== 'a_fazer') throw new HttpError(400, 'INVALID_FIELD', 'x'); return { id_comentario: v.commentId, estado: v.body.estado, marcado_em: '2026-11-17T10:00:00Z' }; },
        async markReviewSeen(v) { received.push(['seen', v]); throw new HttpError(403, 'COMENTARIO_ACESSO_NEGADO', 'Você não tem acesso a estas correções.'); },
    };
    const app = createApp({ service, logger: { log() {}, error() {} }, config: { serveStatic: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic' } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => new Promise(r => server.close(r)));
    const base = `http://127.0.0.1:${server.address().port}/api/review-followup/projects/${projectId}/versions/${versionId}`;
    const auth = { Authorization: 'Bearer synthetic' }, json = { ...auth, 'Content-Type': 'application/json' };
    assert.equal((await fetch(base)).status, 401);
    assert.equal((await fetch(`${base}/comments/${commentId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"estado":"feito"}' })).status, 401);
    assert.equal((await fetch(`${base}/seen`, { method: 'POST' })).status, 401);
    assert.equal(received.length, 0);
    let r = await fetch(base, { headers: auth }); assert.equal(r.status, 200); assert.equal(r.headers.get('Cache-Control'), 'no-store');
    assert.equal(received[0][1].userId, userId); assert.ok(received[0][1].requestId);
    r = await fetch(`${base}?usuario=${randomUUID()}`, { headers: auth }); assert.equal(r.status, 400);
    r = await fetch(`http://127.0.0.1:${server.address().port}/api/review-followup/projects/nao-e-id/versions/${versionId}`, { headers: auth }); assert.equal(r.status, 400);
    r = await fetch(`${base}/comments/${commentId}'--`, { method: 'PUT', headers: json, body: '{"estado":"feito"}' }); assert.equal(r.status, 400);
    r = await fetch(`${base}/comments/${commentId}`, { method: 'PUT', headers: json, body: JSON.stringify({ estado: 'feito' }) });
    assert.equal(r.status, 200); assert.equal(received.at(-1)[1].userId, userId); assert.equal(received.at(-1)[1].commentId, commentId);
    // corpo com "ator" não muda a identidade: o serviço recebe o corpo cru e o valida (o real recusa campo extra)
    const real = createReviewFollowupService({ gateway: { async withActor() { assert.fail('não deve chegar ao banco'); } } });
    await assert.rejects(real.mark({ userId, projectId, versionId, commentId, body: { estado: 'feito', userId: randomUUID() } }), { status: 400 });
    r = await fetch(`${base}/seen`, { method: 'POST', headers: json, body: JSON.stringify({ id_aluno: randomUUID() }) }); assert.equal(r.status, 400);
    r = await fetch(`${base}/seen`, { method: 'POST', headers: auth }); assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), /sgtca\.|SELECT/);
});
