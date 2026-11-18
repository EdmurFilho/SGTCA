'use strict';
// F1-I (080): serviço e rotas dos comentários salvos do orientador.
// A autorização real está nas funções SQL (ver database/tests/saved-comments-local.cjs: dono lê e escreve; outro
// professor, aluno, avaliador, coordenação, secretaria e sem ator são negados; limites). Aqui conferimos que a
// identidade vem só do token, que a entrada é validada antes do banco, que o formato devolvido é conferido e que
// os erros do banco viram 400/403/404/409 sem vazar detalhe.
const test = require('node:test'); const assert = require('node:assert/strict'); const { randomUUID } = require('node:crypto');
const { createSavedCommentsService } = require('../src/services/saved-comments-service');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createSgtcaService } = require('./helpers/session-rpc-memory.cjs');

const userId = randomUUID(), savedId = randomUUID();
const input = { userId, requestId: 'synthetic-saved' };
const when = '2026-11-18T10:00:00Z';
const row = (over = {}) => ({ id: savedId, texto: 'Falta a fonte desta figura.', criado_em: when, atualizado_em: when, ...over });
function fixture(value, error) {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query(sql, params) {
        calls.push({ sql, params }); if (error) throw error; return { rows: [{ modelo: typeof value === 'function' ? value(sql, params) : value }] }; } }); } };
    return { calls, service: createSavedCommentsService({ gateway }) };
}
const sqlError = marker => Object.assign(new Error(marker), { code: 'P0001' });

test('lista: ator do token, RPC sem parâmetros, DTO conferido; formato estranho falha fechado', async () => {
    const f = fixture({ limite: 30, tamanho_maximo: 300, itens: [row()] });
    const r = await f.service.list(input);
    assert.deepEqual(f.calls[0], { userId, requestId: 'synthetic-saved' });
    assert.match(f.calls[1].sql, /sgtca\.listar_comentarios_salvos\(\)/); assert.deepEqual(f.calls[1].params, []);
    assert.deepEqual(r, { limite: 30, tamanho_maximo: 300, itens: [row()] });
    const many = Array.from({ length: 31 }, () => row({ id: randomUUID() }));
    for (const bad of [null, {}, { limite: 31, tamanho_maximo: 300, itens: [] }, { limite: 30, tamanho_maximo: 300, itens: many },
        { limite: 30, tamanho_maximo: 300, itens: [row(), row()] }, { limite: 30, tamanho_maximo: 300, itens: [row({ texto: 'x'.repeat(301) })] },
        { limite: 30, tamanho_maximo: 300, itens: [row({ id: 'x' })] }])
        await assert.rejects(fixture(bad).service.list(input), { status: 503 });
});

test('salvar: texto normalizado (CRLF, pontas), 300 caracteres por ponto de código; inválidos não chegam ao banco', async () => {
    const f = fixture((sql, params) => ({ ...row({ texto: params[1] }), id: params[0] || savedId, ja_existia: false }));
    const created = await f.service.save({ ...input, savedId: null, body: { texto: '  Confira a norma:\r\nespaço 1,5.\n ' } });
    assert.equal(created.texto, 'Confira a norma:\nespaço 1,5.'); assert.equal(created.ja_existia, false);
    assert.match(f.calls[1].sql, /sgtca\.salvar_comentario_salvo\(\$1::uuid,\$2::text\)/); assert.deepEqual(f.calls[1].params, [null, 'Confira a norma:\nespaço 1,5.']);
    const edited = await f.service.save({ ...input, savedId, body: { texto: '😀'.repeat(300) } });
    assert.equal([...edited.texto].length, 300); assert.equal(f.calls.at(-1).params[0], savedId);
    const g = fixture({});
    for (const b of [{ texto: '' }, { texto: '   \n ' }, { texto: 'x'.repeat(301) }, { texto: 'a\tb' }, { texto: 'a\u0007' }, { texto: 42 }, { texto: null },
        {}, { texto: 'ok', id_professor: randomUUID() }, [], null, 'texto'])
        await assert.rejects(g.service.save({ ...input, savedId: null, body: b }), { status: 400 });
    for (const bad of [{ savedId: 'x' }, { savedId: undefined }, { userId: null }, { userId: 'x' }])
        await assert.rejects(g.service.save({ ...input, savedId: null, body: { texto: 'Frase válida.' }, ...bad }), { status: 400 });
    assert.equal(g.calls.length, 0);
    // resposta do banco com outro id ao editar, ou com outro texto: falha fechada
    await assert.rejects(fixture({ ...row({ id: randomUUID() }), ja_existia: true }).service.save({ ...input, savedId, body: { texto: row().texto } }), { status: 503 });
    await assert.rejects(fixture({ ...row({ texto: 'Outro' }), ja_existia: false }).service.save({ ...input, savedId: null, body: { texto: row().texto } }), { status: 503 });
});

test('remover: só com id válido; resposta conferida', async () => {
    const f = fixture({ id: savedId, removido: true });
    assert.deepEqual(await f.service.remove({ ...input, savedId }), { id: savedId, removido: true });
    assert.match(f.calls[1].sql, /sgtca\.remover_comentario_salvo\(\$1::uuid\)/); assert.deepEqual(f.calls[1].params, [savedId]);
    await assert.rejects(fixture({}).service.remove({ ...input, savedId: 'x' }), { status: 400 });
    await assert.rejects(fixture({ id: randomUUID(), removido: true }).service.remove({ ...input, savedId }), { status: 503 });
});

test('negativos: outro professor, aluno, coordenação e ator inválido viram 403/404/409 em frase, sem SQL; erro desconhecido vira 503', async () => {
    // O banco nega com estes marcadores (ensaio SQL); o serviço só traduz.
    for (const [marker, status] of [['COMENTARIOS_SALVOS_NEGADO', 403], ['SGTCA_ATOR_NAO_AUTORIZADO', 403], ['SGTCA_MFA_OBRIGATORIO', 403],
        ['COMENTARIO_SALVO_NAO_ENCONTRADO', 404], ['COMENTARIO_SALVO_INVALIDO', 400], ['COMENTARIO_SALVO_DUPLICADO', 409], ['COMENTARIOS_SALVOS_LIMITE', 409]]) {
        await assert.rejects(fixture(null, sqlError(marker)).service.list(input), e => e.status === status && !/SELECT|sgtca\./.test(e.message));
        await assert.rejects(fixture(null, sqlError(marker)).service.save({ ...input, savedId: null, body: { texto: 'Frase válida.' } }), { status });
        await assert.rejects(fixture(null, sqlError(marker)).service.remove({ ...input, savedId }), { status });
    }
    await assert.rejects(fixture(null, sqlError('COMENTARIOS_SALVOS_LIMITE')).service.save({ ...input, savedId: null, body: { texto: 'Frase.' } }), e => /30 comentários salvos/.test(e.message));
    await assert.rejects(fixture(null, Object.assign(new Error('senha privada'), { code: 'XX000' })).service.list(input), e => e.status === 503 && !/senha/.test(e.message));
    await assert.rejects(createSavedCommentsService({}).list(input), { status: 503 });
});

test('composição no serviço principal: métodos expostos usam o gateway com o ator', async () => {
    const calls = [];
    const gateway = { async withActor(actor, op) { calls.push(actor); return op({ async query() { return { rows: [{ modelo: { limite: 30, tamanho_maximo: 300, itens: [] } }] }; } }); } };
    const service = createSgtcaService({ postgresGateway: gateway, supabaseAdmin: { from() { assert.fail('admin'); } } });
    assert.deepEqual((await service.listSavedComments(input)).itens, []);
    assert.deepEqual(calls[0], { userId, requestId: 'synthetic-saved' });
});

test('HTTP: sem token 401; identidade só do token; id forjado 400; dono no corpo 400; outro perfil 403; sem cache', async t => {
    const received = [];
    const owners = new Map([['professor', userId]]);
    const service = {
        async authenticate(token) {
            if (token === 'synthetic') return { userId };
            if (token === 'aluno') return { userId: randomUUID() };
            throw new HttpError(401, 'AUTH_REQUIRED', 'Sessão inválida.');
        },
        async listSavedComments(v) { received.push(['list', v]); if (v.userId !== owners.get('professor')) throw new HttpError(403, 'COMENTARIOS_SALVOS_NEGADO', 'Os comentários salvos são só para orientadores.'); return { limite: 30, tamanho_maximo: 300, itens: [row()] }; },
        async saveSavedComment(v) { received.push(['save', v]); return createSavedCommentsService({ gateway: { async withActor(a, op) { return op({ async query(sql, params) { return { rows: [{ modelo: { ...row({ texto: params[1] }), id: params[0] || savedId, ja_existia: false } }] }; } }); } } }).save(v); },
        async removeSavedComment(v) { received.push(['remove', v]); return { id: v.savedId, removido: true }; },
    };
    const app = createApp({ service, logger: { log() {}, error() {} }, config: { serveStatic: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic' } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => new Promise(r => server.close(r)));
    const base = `http://127.0.0.1:${server.address().port}/api/saved-comments`;
    const auth = { Authorization: 'Bearer synthetic' }, json = { ...auth, 'Content-Type': 'application/json' };
    assert.equal((await fetch(base)).status, 401);
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"texto":"x"}' })).status, 401);
    assert.equal((await fetch(`${base}/${savedId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"texto":"x"}' })).status, 401);
    assert.equal((await fetch(`${base}/${savedId}`, { method: 'DELETE' })).status, 401);
    assert.equal(received.length, 0);
    let r = await fetch(base, { headers: auth }); assert.equal(r.status, 200); assert.equal(r.headers.get('Cache-Control'), 'no-store');
    assert.equal(received[0][1].userId, userId); assert.ok(received[0][1].requestId);
    r = await fetch(base, { headers: { Authorization: 'Bearer aluno' } }); assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), /sgtca\.|SELECT/);
    r = await fetch(`${base}?professor=${randomUUID()}`, { headers: auth }); assert.equal(r.status, 400);
    r = await fetch(`${base}/nao-e-id`, { method: 'PUT', headers: json, body: '{"texto":"Frase."}' }); assert.equal(r.status, 400);
    r = await fetch(`${base}/${savedId}'--`, { method: 'DELETE', headers: auth }); assert.equal(r.status, 400);
    r = await fetch(base, { method: 'POST', headers: json, body: JSON.stringify({ texto: 'Frase nova.' }) });
    assert.equal(r.status, 200); assert.equal((await r.json()).data.texto, 'Frase nova.');
    assert.equal(received.at(-1)[1].savedId, null); assert.equal(received.at(-1)[1].userId, userId);
    r = await fetch(base, { method: 'POST', headers: json, body: JSON.stringify({ texto: 'Frase nova.', id_professor: randomUUID() }) }); assert.equal(r.status, 400);
    r = await fetch(base, { method: 'POST', headers: json, body: JSON.stringify({ texto: 'x'.repeat(301) }) }); assert.equal(r.status, 400);
    r = await fetch(`${base}/${savedId.toUpperCase()}`, { method: 'PUT', headers: json, body: JSON.stringify({ texto: 'Editada.' }) });
    assert.equal(r.status, 200); assert.equal(received.at(-1)[1].savedId, savedId);
    r = await fetch(`${base}/${savedId}`, { method: 'DELETE', headers: json, body: JSON.stringify({ id_professor: randomUUID() }) }); assert.equal(r.status, 400);
    r = await fetch(`${base}/${savedId}`, { method: 'DELETE', headers: auth }); assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).data, { id: savedId, removido: true });
});
