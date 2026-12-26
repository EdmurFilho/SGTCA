'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createBoardService } = require('../src/services/board-service');
const actorId = '123e4567-e89b-42d3-a456-426614174001';
const boardId = '123e4567-e89b-42d3-a456-426614174005';
const schedule = { id_banca: boardId, versao: 1, inicio: '2026-11-02T13:00:00.000Z',
    fim: '2026-11-02T14:00:00.000Z', local: 'Sala 2', formato: 'presencial' };
function gateway(rows, failure) {
    const calls = [];
    return { calls, async withActor(actor, action) {
        calls.push(actor);
        return action({ async query(sql, values) { calls.push({ sql, values }); if (failure) throw failure; return { rows }; } });
    } };
}
test('agenda usa ator e CAS; justificativa e dados extras não saem no DTO', async () => {
    const pg = gateway([{ ...schedule, inicio: new Date(schedule.inicio), fim: new Date(schedule.fim), motivo: 'Privado' }]);
    const result = await createBoardService({ gateway: pg }).configureSchedule({ userId: actorId, requestId: 'agenda',
        boardId, expectedVersion: 0, startsAt: schedule.inicio, endsAt: schedule.fim,
        location: schedule.local, format: schedule.formato, reason: 'Motivo sintético restrito' });
    assert.deepEqual(result, schedule);
    assert.deepEqual(pg.calls, [{ userId: actorId, requestId: 'agenda' }, {
        sql: 'SELECT * FROM sgtca.configurar_agenda_banca($1::uuid,$2::integer,$3::timestamptz,$4::timestamptz,$5::text,$6::text,$7::text)',
        values: [boardId, 0, schedule.inicio, schedule.fim, schedule.local, schedule.formato, 'Motivo sintético restrito'],
    }]);
});
test('consulta de agenda aceita ausente e falha fechada com resposta incompleta', async () => {
    const absent = { id_banca: boardId, versao: 0, inicio: null, fim: null, local: null, formato: null };
    assert.deepEqual(await createBoardService({ gateway: gateway([absent]) }).getSchedule({ userId: actorId, boardId }), absent);
    for (const rows of [[], [{ ...schedule, versao: null }], [{ ...schedule, id_banca: actorId }],
        [{ ...schedule, formato: 'outro' }], [{ ...schedule, fim: schedule.inicio }], [{ ...absent, inicio: schedule.inicio }]]) {
        await assert.rejects(createBoardService({ gateway: gateway(rows) }).getSchedule({ userId: actorId, boardId }), e => e.status === 503);
    }
    await assert.rejects(createBoardService({ gateway: null }).getSchedule({ userId: actorId, boardId }), e => e.status === 503);
});
test('conflito, revogação e indisponibilidade têm respostas sanitizadas', async () => {
    for (const [message, status] of [['BANCA_AGENDA_CONFLITO', 409], ['BANCA_AGENDA_LOCAL_OCUPADO', 409], ['BANCA_AGENDA_VERSAO_DIVERGENTE', 409],
        ['SGTCA_ACESSO_NEGADO', 403], ['BANCA_AGENDA_ENTRADA_INVALIDA', 400], ['segredo interno', 503]]) {
        await assert.rejects(createBoardService({ gateway: gateway([], { code: 'P0001', message }) }).getSchedule({ userId: actorId, boardId }),
            error => error.status === status && !error.message.includes('segredo interno'));
    }
});
test('calendário usa ator e paginação e descarta campos privados do banco', async () => {
    const pg = gateway([{ ...schedule, motivo: 'privado', tema: 'privado', membros: [actorId] }]);
    const result = await createBoardService({ gateway: pg }).listCalendar({ userId: actorId,
        requestId: 'calendar', limit: 1, cursor: null });
    assert.deepEqual(result, { apresentacoes: [schedule], proximo_cursor: boardId });
    assert.deepEqual(pg.calls, [{ userId: actorId, requestId: 'calendar' }, {
        sql: 'SELECT * FROM sgtca.listar_agenda_participante($1::integer,$2::uuid)', values: [1, null] }]);
    for (const rows of [[{ ...schedule, versao: 0 }], [{ ...schedule, id_banca: 'inválido' }], [schedule, schedule]]) {
        await assert.rejects(createBoardService({ gateway: gateway(rows) }).listCalendar({ userId: actorId, limit: 1, cursor: null }), e => e.status === 503);
    }
});
test('HTTP agenda autentica, normaliza fuso e rejeita horários civis inválidos', async () => {
    const calls = [];
    const app = createApp({ boardService: {
        async getSchedule(input) { calls.push(input); return schedule; },
        async configureSchedule(input) { calls.push(input); return schedule; },
        async listCalendar(input) { calls.push(input); return { apresentacoes: [schedule], proximo_cursor: null }; },
    }, service: { async authenticate() { return { userId: actorId }; } }, logger: { log() {}, error() {} },
    config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
        supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/board/${boardId}/schedule`;
    const valid = { versao_esperada: 0, inicio: '2026-11-02T10:00:00-03:00', fim: '2026-11-02T11:00:00-03:00',
        local: ' Sala 2 ', formato: 'presencial', motivo: 'Justificativa sintética' };
    const post = body => fetch(url, { method: 'POST', headers: { Authorization: 'Bearer synthetic', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    try {
        assert.equal((await fetch(url)).status, 401);
        const read = await fetch(url, { headers: { Authorization: 'Bearer synthetic' } });
        assert.equal(read.status, 200); assert.equal(read.headers.get('cache-control'), 'no-store');
        const saved = await post(valid); assert.equal(saved.status, 200);
        assert.equal(calls[1].userId, actorId); assert.equal(calls[1].startsAt, schedule.inicio);
        assert.equal(calls[1].endsAt, schedule.fim); assert.equal(calls[1].location, 'Sala 2');
        const before = calls.length;
        for (const changed of [{ inicio: null }, { inicio: '2026-02-30T10:00:00Z' }, { inicio: '2026-11-02T10:00:00' },
            { inicio: '2026-11-02T24:00:00Z' }, { inicio: '2026-11-02T10:00:00+00:99' }, { fim: valid.inicio },
            { versao_esperada: '0' }, { motivo: '' }, { formato: 'outro' }, { local: '' }]) {
            assert.equal((await post({ ...valid, ...changed })).status, 400);
        }
        assert.equal(calls.length, before);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
test('HTTP calendário exige sessão e paginação limitada', async () => {
    const calls = [];
    const app = createApp({ boardService: { async listCalendar(input) { calls.push(input); return { apresentacoes: [schedule], proximo_cursor: null }; } },
        service: { async authenticate() { return { userId: actorId }; } }, logger: { log() {}, error() {} },
        config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [],
            supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/board/calendar`;
    try {
        assert.equal((await fetch(url)).status, 401);
        const calendar = await fetch(`${url}?limit=2&cursor=${boardId}`, { headers: { Authorization: 'Bearer synthetic' } });
        assert.equal(calendar.status, 200); assert.equal(calendar.headers.get('cache-control'), 'no-store');
        assert.equal(calls[0].userId, actorId); assert.equal(calls[0].limit, 2); assert.equal(calls[0].cursor, boardId);
        for (const query of ['limit=0', 'limit=51', 'cursor=inválido']) {
            assert.equal((await fetch(`${url}?${query}`, { headers: { Authorization: 'Bearer synthetic' } })).status, 400);
        }
        assert.equal(calls.length, 1);
    } finally { await new Promise(resolve => server.close(resolve)); }
});

test('limite por minuto: montar bancas tem contador próprio de 60 por conta; Minhas bancas segue com 15', async () => {
    const id = '123e4567-e89b-42d3-a456-426614174005';
    const boardService = { async getSchedule() { return {}; }, async getRubric() { return {}; }, async listProjects() { return { projetos: [] }; }, async listMyBoards() { return { bancas: [] }; } };
    const app = require('../src/app').createApp({ boardService, service: { async authenticate(token) { return { userId: token }; } }, logger: { log() {}, error() {} },
        config: { nodeEnv: 'test', serveStatic: false, trustProxy: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1', supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const get = async (path, user = 'conta-a') => (await fetch(`http://127.0.0.1:${server.address().port}/api/board${path}`, { headers: { Authorization: `Bearer ${user}` } })).status;
    try {
        const paths = [`/${id}/schedule`, `/${id}/rubric`, '/projects'];
        for (let i = 0; i < 60; i++) assert.equal(await get(paths[i % 3]), 200, `ação ${i + 1}`);
        assert.equal(await get(paths[0]), 429, 'a 61ª ação espera');
        assert.equal(await get(paths[0], 'conta-b'), 200, 'o contador é por conta');
        for (let i = 0; i < 15; i++) assert.equal(await get('/mine'), 200, 'montar bancas não gasta o limite da avaliação');
        assert.equal(await get('/mine'), 429);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
