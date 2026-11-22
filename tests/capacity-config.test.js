'use strict';

// F2-0: capacidades configuráveis — PG_POOL_MAX e a fila da inscrição (ENROLL_*).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ConfigError, loadConfig } = require('../src/config');
const { createPostgresPool } = require('../src/infra/postgres');
const { createAdmissionGate } = require('../src/infra/admission-gate');
const { createCampaignsService } = require('../src/services/campaigns-service');

const env = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3001', TRUST_PROXY: '0', SERVE_STATIC: 'true',
    CORS_ORIGIN: 'https://sgtca.escola.test', SUPABASE_URL: 'https://supabase.escola.test',
    SUPABASE_ANON_KEY: 'anon-publica', SUPABASE_SERVICE_ROLE_KEY: 'segredo-do-servidor' };
const load = extra => loadConfig({ ...env, ...extra });
const INVALID = ['abc', '1e2', '-1', '4.5', '0x10', '+4'];

test('padrões reproduzem o comportamento anterior (pool 10; fila 4 / 3000 ms / 200)', () => {
    const config = load();
    assert.equal(config.postgresPoolMax, 10);
    assert.deepEqual({ ...config.enrollQueue }, { concurrency: 4, maxWaitMs: 3000, maxWaiting: 200 });
    assert.ok(Object.isFrozen(config.enrollQueue));
    // Variável vazia vale como ausente (mesma regra das demais).
    assert.equal(load({ PG_POOL_MAX: '' }).postgresPoolMax, 10);
});

test('PG_POOL_MAX: aceita 2 a 100; fora disso ou inválido impede subir', () => {
    for (const value of ['2', '10', '37', '100']) assert.equal(load({ PG_POOL_MAX: value }).postgresPoolMax, Number(value));
    for (const value of ['0', '1', '101', '1000', ...INVALID]) {
        assert.throws(() => load({ PG_POOL_MAX: value }), e => e instanceof ConfigError && /PG_POOL_MAX/.test(e.message), value);
    }
});

test('ENROLL_DB_CONCURRENCY padrão = 40% do pool (para baixo), mínimo 1, sempre deixando 2 conexões livres', () => {
    const expected = { 2: 1, 3: 1, 4: 1, 5: 2, 6: 2, 7: 2, 8: 3, 10: 4, 12: 4, 13: 5, 20: 8, 25: 10, 50: 20, 100: 40 };
    for (const [pool, concurrency] of Object.entries(expected)) {
        assert.equal(load({ PG_POOL_MAX: pool }).enrollQueue.concurrency, concurrency, `pool ${pool}`);
    }
    for (let pool = 3; pool <= 100; pool += 1) {
        const { concurrency } = load({ PG_POOL_MAX: String(pool) }).enrollQueue;
        assert.ok(concurrency >= 1 && pool - concurrency >= 2, `pool ${pool}`);
    }
});

test('ENROLL_DB_CONCURRENCY definida: 1 ≤ valor ≤ pool − 2; acima disso ou inválida impede subir', () => {
    assert.equal(load({ ENROLL_DB_CONCURRENCY: '1' }).enrollQueue.concurrency, 1);
    assert.equal(load({ ENROLL_DB_CONCURRENCY: '8' }).enrollQueue.concurrency, 8);
    assert.equal(load({ PG_POOL_MAX: '50', ENROLL_DB_CONCURRENCY: '48' }).enrollQueue.concurrency, 48);
    for (const [pool, value] of [['10', '9'], ['10', '10'], ['10', '0'], ['50', '49'], ['4', '3'], ['10', '11']]) {
        assert.throws(() => load({ PG_POOL_MAX: pool, ENROLL_DB_CONCURRENCY: value }),
            e => e instanceof ConfigError && /ENROLL_DB_CONCURRENCY/.test(e.message) && e.message.includes(`PG_POOL_MAX=${pool}`), `${pool}/${value}`);
    }
    for (const value of INVALID) assert.throws(() => load({ ENROLL_DB_CONCURRENCY: value }), /ENROLL_DB_CONCURRENCY/, value);
    // Pool 2: não há como sobrar 2 conexões; o mínimo 1 prevalece e é o único valor aceito.
    assert.equal(load({ PG_POOL_MAX: '2', ENROLL_DB_CONCURRENCY: '1' }).enrollQueue.concurrency, 1);
    assert.throws(() => load({ PG_POOL_MAX: '2', ENROLL_DB_CONCURRENCY: '2' }), /ENROLL_DB_CONCURRENCY/);
});

test('ENROLL_QUEUE_WAIT_MS (100–30000) e ENROLL_QUEUE_MAX (1–10000): limites e inválidos', () => {
    assert.equal(load({ ENROLL_QUEUE_WAIT_MS: '100' }).enrollQueue.maxWaitMs, 100);
    assert.equal(load({ ENROLL_QUEUE_WAIT_MS: '30000' }).enrollQueue.maxWaitMs, 30000);
    assert.equal(load({ ENROLL_QUEUE_MAX: '1' }).enrollQueue.maxWaiting, 1);
    assert.equal(load({ ENROLL_QUEUE_MAX: '10000' }).enrollQueue.maxWaiting, 10000);
    for (const value of ['99', '30001', '0', ...INVALID]) {
        assert.throws(() => load({ ENROLL_QUEUE_WAIT_MS: value }), e => e instanceof ConfigError && /ENROLL_QUEUE_WAIT_MS/.test(e.message), value);
    }
    for (const value of ['0', '10001', ...INVALID]) {
        assert.throws(() => load({ ENROLL_QUEUE_MAX: value }), e => e instanceof ConfigError && /ENROLL_QUEUE_MAX/.test(e.message), value);
    }
});

test('valores configurados chegam ao pool e à porta (dentro dos limites deles)', () => {
    const config = load({ PG_POOL_MAX: '100', ENROLL_DB_CONCURRENCY: '98', ENROLL_QUEUE_WAIT_MS: '30000', ENROLL_QUEUE_MAX: '10000' });
    let options;
    class FakePool { constructor(input) { options = input; } on() {} }
    createPostgresPool({ config: { host: 'db', port: 5432, database: 'd', user: 'u', password: 'p', sslMode: 'disable' },
        PoolClass: FakePool, max: config.postgresPoolMax });
    assert.equal(options.max, 100);
    assert.doesNotThrow(() => createAdmissionGate(config.enrollQueue));
    assert.doesNotThrow(() => createCampaignsService({ gateway: { withActor() {} }, enrollGate: config.enrollQueue }));
});

test('server.js repassa PG_POOL_MAX ao pool e a fila configurada à inscrição', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(source, /createPostgresPool\(\{ config: config\.postgres, max: config\.postgresPoolMax \}\)/);
    assert.match(source, /createCampaignsService\(\{ gateway: postgresGateway, enrollGate: config\.enrollQueue \}\)/);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const ids = { userId: '123e4567-e89b-42d3-a456-426614174000', campaignId: '123e4567-e89b-42d3-a456-426614174001',
    offerId: '123e4567-e89b-42d3-a456-426614174002', clientRequestId: '123e4567-e89b-42d3-a456-426614174003' };
const confirmation = { id_inscricao: ids.clientRequestId, id_oferta: ids.offerId, id_projeto: '123e4567-e89b-42d3-a456-426614174004',
    confirmada_em: '2026-11-18T12:00:00Z', agora_servidor: '2026-11-18T12:00:00Z', replay: false };

async function peakInside(enrollGate, requests) {
    let inside = 0, peak = 0; const holds = [];
    const gateway = { async withActor(context, operation) {
        inside += 1; peak = Math.max(peak, inside);
        const h = deferred(); holds.push(h); await h.promise;
        try { return await operation({ async query() { return { rows: [{ resultado: confirmation }] }; } }); }
        finally { inside -= 1; }
    } };
    const service = createCampaignsService(enrollGate ? { gateway, enrollGate } : { gateway });
    const runs = Array.from({ length: requests }, () => service.enroll({ ...ids }).then(() => 'ok', e => e.code || e.message));
    await tick();
    const first = inside;
    while (holds.some(h => h)) { for (let i = 0; i < holds.length; i += 1) if (holds[i]) { holds[i].resolve(); holds[i] = null; } await tick(); await tick(); }
    return { first, peak, results: await Promise.all(runs) };
}

test('com a configuração padrão a inscrição se comporta como antes (4 no banco, sem configuração = com configuração)', async () => {
    const semConfig = await peakInside(null, 12);
    const comConfig = await peakInside(load().enrollQueue, 12);
    assert.deepEqual(comConfig, semConfig);
    assert.equal(comConfig.first, 4);
    assert.equal(comConfig.peak, 4);
    assert.ok(comConfig.results.every(r => r === 'ok'));
});

test('pool maior amplia a concorrência da inscrição na proporção configurada', async () => {
    const { first, peak } = await peakInside(load({ PG_POOL_MAX: '25' }).enrollQueue, 30);
    assert.equal(first, 10);
    assert.equal(peak, 10);
});
