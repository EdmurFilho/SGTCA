'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createTurmasService } = require('../src/services/turmas-service');

test('API de turmas autentica, valida a passagem completa e mantém uma chamada SQL parametrizada', async () => {
    const actorId = randomUUID(), turma = randomUUID(), ciclo = randomUUID(), destino = randomUUID();
    const calls = [];
    const turmasService = createTurmasService({
        gateway: {
            withActor(actor, callback) {
                assert.equal(actor.userId, actorId);
                return callback({
                    async query(sql, values) {
                        calls.push({ sql, values });
                        if (sql.includes('detalhar')) throw { code: 'P0001', message: 'SGTCA_PERMISSAO_NEGADA' };
                        if (sql.includes('arquivar')) throw { code: 'P0001', message: 'TURMAS_COM_ALUNOS' };
                        return { rows: [{ data: { total: 500 } }] };
                    },
                });
            },
        },
    });
    const app = createApp({
        config: { nodeEnv: 'test', serveStatic: false, corsOrigins: ['https://escola.example'], supabaseUrl: 'https://auth.example' },
        service: {
            async authenticate(value) {
                if (value !== 'test-token') throw new HttpError(401, 'INVALID_TOKEN', 'Sessão inválida.');
                return { userId: actorId };
            },
        },
        turmasService,
        logger: { log() {}, error() {} },
    });
    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
        const base = `http://127.0.0.1:${server.address().port}/api/turmas/${turma}`;
        const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
        const alunos = Array.from({ length: 500 }, () => ({
            id_aluno: randomUUID(), resultado: 'avanco', id_turma_destino: destino,
        }));
        const post = (body, authenticated = true) => fetch(base + '/passagem', {
            method: 'POST', headers: authenticated ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        assert.equal((await post({ id_ciclo: ciclo, alunos }, false)).status, 401);
        assert.equal((await post({ id_ciclo: ciclo, alunos: [alunos[0], alunos[0]] })).status, 400);
        assert.equal((await post({ id_ciclo: ciclo, alunos: [{ ...alunos[0], ator: actorId }] })).status, 400);
        assert.equal((await post({ id_ciclo: ciclo, alunos: [...alunos, alunos[0]] })).status, 400);
        assert.equal((await post({ id_ciclo: ciclo, alunos: [{ ...alunos[0], resultado: 'saida' }] })).status, 400);
        assert.equal(calls.length, 0);
        const success = await post({ id_ciclo: ciclo, alunos });
        assert.equal(success.status, 200);
        assert.equal(success.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await success.json(), { data: { total: 500 } });
        assert.deepEqual(calls, [{
            sql: 'SELECT sgtca.turmas_passagem_114($1,$2,$3) AS data',
            values: [turma, ciclo, JSON.stringify(alunos)],
        }]);
        assert.equal((await fetch(base, { headers })).status, 403);
        const blocked = await fetch(base, { method: 'DELETE', headers });
        assert.equal(blocked.status, 409);
        assert.equal((await blocked.json()).code, 'TURMAS_COM_ALUNOS');
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});
