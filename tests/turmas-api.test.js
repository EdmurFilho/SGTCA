'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { HttpError } = require('../src/errors');
const { createTurmasService } = require('../src/services/turmas-service');

test('API de turmas autentica, valida a passagem completa e mantém uma chamada SQL parametrizada', async () => {
    const actorId = randomUUID(), turma = randomUUID(), nextClass = randomUUID();
    const turmas = [turma, nextClass], versao = '0'.repeat(64);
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
                        return { rows: [{ data: { total: 5000 } }] };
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
        const base = `http://127.0.0.1:${server.address().port}/api/turmas`;
        const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
        const alunos = Array.from({ length: 5000 }, () => ({
            id_vinculo: randomUUID(), resultado: 'avanco',
        }));
        const post = (body, authenticated = true, path = 'confirmar') => fetch(base + '/passagem/' + path, {
            method: 'POST', headers: authenticated ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        assert.equal((await post({ turmas, alunos, versao }, false)).status, 401);
        assert.equal((await post({ turmas, versao, alunos: [alunos[0], alunos[0]] })).status, 400);
        assert.equal((await post({ turmas, versao, alunos: [{ ...alunos[0], ator: actorId }] })).status, 400);
        assert.equal((await post({ turmas, versao, alunos: [...alunos, alunos[0]] })).status, 400);
        assert.equal((await post({ turmas, alunos })).status, 400);
        assert.equal((await post({ turmas: [turma, turma.toUpperCase()] }, true, 'prever')).status, 400);
        assert.equal(calls.length, 0);
        assert.equal((await post({ turmas }, true, 'prever')).status, 200);
        const success = await post({ turmas, alunos, versao });
        assert.equal(success.status, 200);
        assert.equal(success.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await success.json(), { data: { total: 5000 } });
        assert.deepEqual(calls, [{
            sql: 'SELECT sgtca.turmas_prever_passagem_117($1) AS data', values: [turmas],
        }, {
            sql: 'SELECT sgtca.turmas_confirmar_passagem_117($1,$2,$3) AS data',
            values: [turmas, JSON.stringify(alunos), versao],
        }]);
        assert.equal((await fetch(base + '/' + turma, { headers })).status, 403);
        const blocked = await fetch(base + '/' + turma, { method: 'DELETE', headers });
        assert.equal(blocked.status, 409);
        assert.equal((await blocked.json()).code, 'TURMAS_COM_ALUNOS');
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});

test('API de turmas (121): lista as passagens do ano, desfaz por id e traduz a recusa da passagem repetida', async () => {
    const actorId = randomUUID(), passagem = randomUUID();
    const calls = [];
    const turmasService = createTurmasService({
        gateway: {
            withActor(actor, callback) {
                return callback({
                    async query(sql, values) {
                        calls.push({ sql, values });
                        if (sql.includes('prever')) throw { code: 'P0001', message: 'TURMAS_PASSAGEM_REPETIDA' };
                        if (sql.includes('desfazer') && values[0] !== passagem) throw { code: 'P0001', message: 'TURMAS_PASSAGEM_PRAZO' };
                        return { rows: [{ data: sql.includes('desfazer') ? { id: passagem, desfeita: true } : { ano_letivo: 2026, passagens: [] } }] };
                    },
                });
            },
        },
    });
    const app = createApp({
        config: { nodeEnv: 'test', serveStatic: false, corsOrigins: ['https://escola.example'], supabaseUrl: 'https://auth.example' },
        service: { async authenticate() { return { userId: actorId }; } },
        turmasService,
        logger: { log() {}, error() {} },
    });
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    try {
        const base = `http://127.0.0.1:${server.address().port}/api/turmas`;
        const headers = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };
        const list = await fetch(base + '/passagens', { headers });
        assert.equal(list.status, 200);
        assert.deepEqual(await list.json(), { data: { ano_letivo: 2026, passagens: [] } });
        assert.equal((await fetch(base + '/passagens/nao-uuid/desfazer', { method: 'POST', headers, body: '{}' })).status, 400);
        assert.equal((await fetch(base + `/passagens/${passagem}/desfazer`, { method: 'POST', headers, body: '{"forcar":true}' })).status, 400);
        const undo = await fetch(base + `/passagens/${passagem.toUpperCase()}/desfazer`, { method: 'POST', headers, body: '{}' });
        assert.equal(undo.status, 200);
        const late = await fetch(base + `/passagens/${randomUUID()}/desfazer`, { method: 'POST', headers });
        assert.equal(late.status, 409);
        assert.match((await late.json()).error, /prazo de 7 dias/);
        const repeated = await fetch(base + '/passagem/prever', { method: 'POST', headers, body: JSON.stringify({ turmas: [randomUUID()] }) });
        assert.equal(repeated.status, 409);
        const payload = await repeated.json();
        assert.equal(payload.code, 'TURMAS_PASSAGEM_REPETIDA');
        assert.match(payload.error, /já foi registrada neste ano letivo/);
        assert.deepEqual(calls.slice(0, 2).map(c => [c.sql, c.values]), [
            ['SELECT sgtca.turmas_passagens_121() AS data', []],
            ['SELECT sgtca.turmas_desfazer_passagem_121($1) AS data', [passagem]],
        ]);
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});
