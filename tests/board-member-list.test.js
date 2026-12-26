'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createBoardService } = require('../src/services/board-service');

const actorId = '123e4567-e89b-42d3-a456-426614174001';
const boardId = '123e4567-e89b-42d3-a456-426614174005';
const versionId = '123e4567-e89b-42d3-a456-426614174006';
function gateway(rows) {
    const calls = [];
    return { calls, async withActor(actor, operation) {
        calls.push(actor);
        return operation({ async query(sql, values) { calls.push({ sql, values }); return { rows }; } });
    } };
}

test('membro recebe apenas bancas atribuídas e metadados permitidos pelo SQL', async () => {
    const pg = gateway([{ id_banca: boardId, posicao: 'especialista', estado_acesso: 'leitura_liberada',
        tema: 'Tema sintético', id_versao: versionId, comentario_privado: 'não expor' }]);
    const result = await createBoardService({ gateway: pg }).listMyBoards({
        userId: actorId, requestId: 'req-member', limit: 1, cursor: null,
    });
    assert.deepEqual(pg.calls, [{ userId: actorId, requestId: 'req-member' },
        { sql: 'SELECT * FROM sgtca.listar_minhas_bancas($1::integer,$2::uuid)', values: [1, null] }]);
    assert.deepEqual(result, { bancas: [{ id_banca: boardId, posicao: 'especialista',
        estado_acesso: 'leitura_liberada', tema: 'Tema sintético', id_versao: versionId, situacao_avaliacao: null, ausencia: null }],
    proximo_cursor: boardId });
});

test('membro em espera não recebe tema nem versão e respostas incoerentes falham fechadas', async () => {
    const input = { userId: actorId, limit: 20, cursor: null };
    const waiting = await createBoardService({ gateway: gateway([{ id_banca: boardId,
        posicao: 'terceiro', estado_acesso: 'aguardando_leitura', tema: null, id_versao: null }]) }).listMyBoards(input);
    assert.equal(waiting.bancas[0].tema, null);
    for (const rows of [
        [{ id_banca: boardId, posicao: 'terceiro', estado_acesso: 'aguardando_leitura', tema: 'vazamento', id_versao: null }],
        [{ id_banca: boardId, posicao: 'terceiro', estado_acesso: 'leitura_liberada', tema: null, id_versao: versionId }],
        [{ id_banca: boardId, posicao: 'desconhecido', estado_acesso: 'aguardando_envio', tema: null, id_versao: null }],
    ]) await assert.rejects(createBoardService({ gateway: gateway(rows) }).listMyBoards(input),
        error => error.status === 503);
    await assert.rejects(createBoardService({ gateway: null }).listMyBoards(input), error => error.status === 503);
});

test('126: situação da avaliação e ausência da própria pessoa passam; valor desconhecido falha fechado', async () => {
    const input = { userId: actorId, limit: 20, cursor: null };
    const base = { id_banca: boardId, posicao: 'terceiro', estado_acesso: 'leitura_liberada', tema: 'Tema', id_versao: versionId };
    const result = await createBoardService({ gateway: gateway([{ ...base, situacao_avaliacao: 'encerrada', ausencia: 'ausente' }]) }).listMyBoards(input);
    assert.equal(result.bancas[0].situacao_avaliacao, 'encerrada');
    assert.equal(result.bancas[0].ausencia, 'ausente');
    for (const extra of [{ situacao_avaliacao: 'outra' }, { ausencia: 'motivo pessoal' }])
        await assert.rejects(createBoardService({ gateway: gateway([{ ...base, ...extra }]) }).listMyBoards(input), error => error.status === 503);
});

test('HTTP da lista de membro autentica, valida paginação e evita cache', async () => {
    const calls = [];
    const app = createApp({ boardService: { async listMyBoards(input) { calls.push(input); return {
        bancas: [], proximo_cursor: null,
    }; } }, service: { async authenticate() { return { userId: actorId }; } },
    logger: { log() {}, error() {} }, config: { nodeEnv: 'test', serveStatic: false,
        trustProxy: false, corsOrigins: [], supabaseUrl: 'http://127.0.0.1',
        supabaseAnonKey: 'synthetic', maxUploadBytes: 15728640 } });
    const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        assert.equal((await fetch(base + '/api/board/mine')).status, 401);
        for (const path of ['/api/board/mine?limit=0', '/api/board/mine?limit=51',
            '/api/board/mine?cursor=invalid']) {
            assert.equal((await fetch(base + path, { headers: { Authorization: 'Bearer synthetic' } })).status, 400);
        }
        assert.equal(calls.length, 0);
        const response = await fetch(base + '/api/board/mine?limit=5', { headers: { Authorization: 'Bearer synthetic' } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual((await response.json()).data, { bancas: [], proximo_cursor: null });
        assert.equal(calls[0].userId, actorId);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
