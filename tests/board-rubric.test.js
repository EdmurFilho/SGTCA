'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createBoardService } = require('../src/services/board-service');

const actorId = '123e4567-e89b-42d3-a456-426614174001';
const boardId = '123e4567-e89b-42d3-a456-426614174005';
const criteria = [{ nome: 'Clareza', descricao: null, ordem: 1, peso: 2.5 }];

function gateway(rows) {
    const calls = [];
    return { calls, async withActor(actor, action) {
        calls.push(actor);
        return action({ async query(sql, values) { calls.push({ sql, values }); return { rows }; } });
    } };
}

test('rubrica usa ator transacional, CAS e retorna apenas resumo', async () => {
    const pg = gateway([{ id_banca: boardId, versao: 1, estado: 'rascunho',
        quantidade_criterios: 1, peso_total: '2.5000', detalhe_privado: 'não expor' }]);
    const service = createBoardService({ gateway: pg });
    const result = await service.configureRubric({ userId: actorId, requestId: 'req-rubric',
        boardId, expectedVersion: 0, criteria, reason: 'Configuração sintética' });
    assert.deepEqual(pg.calls, [{ userId: actorId, requestId: 'req-rubric' },
        { sql: 'SELECT * FROM sgtca.configurar_rubrica_banca($1::uuid,$2::integer,$3::jsonb,$4::text)',
            values: [boardId, 0, JSON.stringify(criteria), 'Configuração sintética'] }]);
    assert.deepEqual(result, { id_banca: boardId, versao: 1, estado: 'rascunho',
        quantidade_criterios: 1, peso_total: 2.5 });
});

test('publicação da rubrica exige retorno coerente e falha fechada', async () => {
    const input = { userId: actorId, boardId, expectedVersion: 1, reason: 'Publicação sintética' };
    await assert.rejects(createBoardService({ gateway: null }).publishRubric(input),
        error => error.status === 503);
    for (const rows of [[], [{ id_banca: actorId, versao: 2, estado: 'publicada',
        quantidade_criterios: 1, peso_total: '2.5000' }], [{ id_banca: boardId, versao: 2,
        estado: 'desconhecido', quantidade_criterios: 1, peso_total: '2.5000' }]]) {
        await assert.rejects(createBoardService({ gateway: gateway(rows) }).publishRubric(input),
            error => error.status === 503);
    }
    const pg = gateway([{ id_banca: boardId, versao: 1, estado: 'publicada',
        quantidade_criterios: 1, peso_total: '2.5000' }]);
    const result = await createBoardService({ gateway: pg }).publishRubric(input);
    assert.deepEqual(pg.calls[1], { sql: 'SELECT * FROM sgtca.publicar_rubrica_banca($1::uuid,$2::integer,$3::text)',
        values: [boardId, 1, 'Publicação sintética'] });
    assert.equal(result.estado, 'publicada');
});

test('leitura de rubrica revalida ator e devolve somente critérios autorizados', async () => {
    const pg = gateway([{ id_banca: boardId, versao: 1, estado: 'rascunho',
        quantidade_criterios: 1, peso_total: '2.5000',
        criterios: [{ ...criteria[0], nota_privada: 9 }], nota_privada: 9 }]);
    const result = await createBoardService({ gateway: pg }).getRubric({
        userId: actorId, requestId: 'req-read', boardId,
    });
    assert.deepEqual(pg.calls, [{ userId: actorId, requestId: 'req-read' },
        { sql: 'SELECT * FROM sgtca.consultar_rubrica_gestao_banca($1::uuid)', values: [boardId] }]);
    assert.deepEqual(result, { id_banca: boardId, versao: 1, estado: 'rascunho',
        quantidade_criterios: 1, peso_total: 2.5, criterios: criteria });
    await assert.rejects(createBoardService({ gateway: gateway([{ id_banca: boardId,
        versao: 1, estado: 'rascunho', quantidade_criterios: 1, peso_total: '2.5',
        criterios: [{ ...criteria[0], peso: 0 }] }]) }).getRubric({ userId: actorId, boardId }),
    error => error.status === 503);
});

test('HTTP da rubrica autentica e recusa dados inválidos antes do serviço', async () => {
    const calls = [];
    const app = createApp({ boardService: {
        async getRubric(input) { calls.push(input); return { id_banca: boardId, versao: 0,
            estado: 'ausente', quantidade_criterios: 0, peso_total: 0, criterios: [] }; },
        async configureRubric(input) { calls.push(input); return { id_banca: boardId,
            versao: 1, estado: 'rascunho', quantidade_criterios: 1, peso_total: 2.5 }; },
        async publishRubric(input) { calls.push(input); return { id_banca: boardId,
            versao: 1, estado: 'publicada', quantidade_criterios: 1, peso_total: 2.5 }; },
    }, service: { async authenticate() { return { userId: actorId }; } },
    logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false,
        trustProxy: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1',
        supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const post = (path, body, authenticated = true) => fetch(base + path, { method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: 'Bearer synthetic' } : {}) },
            body: JSON.stringify(body) });
        const path = `/api/board/${boardId}/rubric`;
        const read = await fetch(base + path, { headers: { Authorization: 'Bearer synthetic' } });
        assert.equal(read.status, 200);
        assert.equal(read.headers.get('cache-control'), 'no-store');
        assert.equal((await read.json()).data.estado, 'ausente');
        calls.length = 0;
        assert.equal((await post(path, {}, false)).status, 401);
        for (const body of [
            { versao_esperada: -1, motivo: 'Motivo suficiente', criterios: criteria },
            { versao_esperada: 2_147_483_648, motivo: 'Motivo suficiente', criterios: criteria },
            { versao_esperada: 0, motivo: 'curto', criterios: criteria },
            { versao_esperada: 0, motivo: 'Motivo suficiente', criterios: [] },
            { versao_esperada: 0, motivo: 'Motivo suficiente', criterios: [{ ...criteria[0], peso: 0 }] },
            { versao_esperada: 0, motivo: 'Motivo suficiente', criterios: [{ ...criteria[0], ordem: null }] },
        ]) assert.equal((await post(path, body)).status, 400);
        assert.equal(calls.length, 0);
        const draft = await post(path, { versao_esperada: 0, motivo: 'Motivo suficiente',
            criterios: [{ ...criteria[0], campo_extra: 'privado' }] });
        assert.equal(draft.status, 200);
        assert.equal(draft.headers.get('cache-control'), 'no-store');
        assert.deepEqual(calls[0].criteria, criteria);
        assert.equal(calls[0].userId, actorId);
        const published = await post(`${path}/publish`, { versao_esperada: 1, motivo: 'Publicação sintética' });
        assert.equal(published.status, 200);
        assert.equal(calls[1].expectedVersion, 1);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
