'use strict';

// F1-Q: porta de entrada das confirmações de inscrição (fila em memória, FIFO, com teto e tempo-limite).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdmissionGate } = require('../src/infra/admission-gate');
const { createCampaignsService } = require('../src/services/campaigns-service');

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

test('porta: no máximo N ao mesmo tempo, os demais entram na ordem de chegada', async () => {
    const gate = createAdmissionGate({ concurrency: 2, maxWaiting: 10, maxWaitMs: 60000 });
    const started = [], holds = Array.from({ length: 6 }, deferred);
    const runs = holds.map((h, i) => gate.run(async () => { started.push(i); return h.promise.then(() => i); }));
    await tick();
    assert.deepEqual(started, [0, 1]);
    assert.deepEqual(gate.stats(), { active: 2, waiting: 4 });
    holds[1].resolve(); await tick(); await tick();
    assert.deepEqual(started, [0, 1, 2]);
    holds[0].resolve(); await tick(); await tick();
    assert.deepEqual(started, [0, 1, 2, 3]);
    for (const h of holds.slice(2)) h.resolve();
    assert.deepEqual(await Promise.all(runs), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(gate.stats(), { active: 0, waiting: 0 });
});

test('porta: quem chega com fila esperando não fura a fila', async () => {
    const gate = createAdmissionGate({ concurrency: 1, maxWaiting: 10, maxWaitMs: 60000 });
    const order = [], h = deferred();
    const a = gate.run(() => h.promise.then(() => order.push('a')));
    const b = gate.run(async () => order.push('b'));
    h.resolve(); await a;
    const c = gate.run(async () => order.push('c'));
    await Promise.all([b, c]);
    assert.deepEqual(order, ['a', 'b', 'c']);
});

test('porta: erro na operação libera a vaga; fila cheia e espera estourada recusam sem executar', async () => {
    const timers = [];
    const gate = createAdmissionGate({ concurrency: 1, maxWaiting: 1, maxWaitMs: 3000,
        setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; }, clearTimer: t => { t.cleared = true; } });
    await assert.rejects(gate.run(async () => { throw new Error('falhou'); }), /falhou/);
    assert.deepEqual(gate.stats(), { active: 0, waiting: 0 });
    const h = deferred(); let executou = 0;
    const primeiro = gate.run(() => h.promise);
    const segundo = gate.run(async () => { executou += 1; });
    await assert.rejects(gate.run(async () => { executou += 1; }), e => e.admissionBusy === true && e.reason === 'full');
    assert.equal(timers.length, 1); assert.equal(timers[0].ms, 3000);
    timers[0].fn();
    await assert.rejects(segundo, e => e.admissionBusy === true && e.reason === 'timeout');
    h.resolve(); await primeiro;
    assert.equal(executou, 0);
    assert.deepEqual(gate.stats(), { active: 0, waiting: 0 });
});

test('porta: parâmetros fora da faixa são recusados', () => {
    for (const bad of [{ concurrency: 0 }, { concurrency: 101 }, { maxWaiting: -1 }, { maxWaitMs: 0 }, { concurrency: 1.5 }]) {
        assert.throws(() => createAdmissionGate({ concurrency: 2, maxWaiting: 5, maxWaitMs: 100, ...bad }), TypeError);
    }
});

const ids = { userId: '123e4567-e89b-42d3-a456-426614174000', campaignId: '123e4567-e89b-42d3-a456-426614174001',
    offerId: '123e4567-e89b-42d3-a456-426614174002', clientRequestId: '123e4567-e89b-42d3-a456-426614174003' };
const confirmation = { id_inscricao: ids.clientRequestId, id_oferta: ids.offerId, id_projeto: '123e4567-e89b-42d3-a456-426614174004',
    confirmada_em: '2026-11-18T12:00:00Z', agora_servidor: '2026-11-18T12:00:00Z', replay: false };

test('inscrição: no máximo 4 confirmações no banco por vez por padrão; as outras rotas não passam pela porta', async () => {
    let dentro = 0, pico = 0; const holds = [];
    const gateway = { async withActor(context, operation) {
        dentro += 1; pico = Math.max(pico, dentro);
        const h = deferred(); holds.push(h); await h.promise;
        try { return await operation({ async query() { return { rows: [{ resultado: confirmation }] }; } }); }
        finally { dentro -= 1; }
    } };
    const service = createCampaignsService({ gateway });
    const pedidos = Array.from({ length: 10 }, () => service.enroll({ ...ids }));
    await tick();
    assert.equal(dentro, 4);
    // uma consulta de outra rota entra direto, mesmo com a porta cheia
    const consulta = service.list({ userId: ids.userId });
    await tick();
    assert.equal(dentro, 5);
    while (holds.some(h => !h.done)) { for (const h of holds) if (!h.done) { h.done = true; h.resolve(); } await tick(); await tick(); }
    await consulta;
    assert.equal((await Promise.all(pedidos)).length, 10);
    assert.equal(pico, 5);
});

test('inscrição: espera estourada na porta devolve o 409 de "ocupado" e não chama o banco', async () => {
    // O tempo-limite da porta usa timer com unref (não segura o processo); sem algo que mantenha o loop vivo,
    // o runner cancela o teste ("Promise resolution is still pending but the event loop has already resolved").
    const mantemVivo = setInterval(() => {}, 1000);
    try {
    let chamadas = 0; const h = deferred();
    const gateway = { async withActor(context, operation) {
        chamadas += 1; await h.promise;
        return operation({ async query() { return { rows: [{ resultado: confirmation }] }; } });
    } };
    const service = createCampaignsService({ gateway, enrollGate: { concurrency: 1, maxWaiting: 5, maxWaitMs: 20 } });
    const primeiro = service.enroll({ ...ids });
    await assert.rejects(service.enroll({ ...ids }), e => e.status === 409 && e.code === 'SGTCA_AUTORIZACAO_OCUPADA');
    assert.equal(chamadas, 1);
    h.resolve(); assert.equal((await primeiro).replay, false);
    const cheio = createCampaignsService({ gateway: { withActor: () => new Promise(() => {}) }, enrollGate: { concurrency: 1, maxWaiting: 0, maxWaitMs: 1000 } });
    cheio.enroll({ ...ids });
    await assert.rejects(cheio.enroll({ ...ids }), e => e.status === 409 && e.code === 'SGTCA_AUTORIZACAO_OCUPADA');
    } finally { clearInterval(mantemVivo); }
});
