'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanupOneDocxDerivative, createDocxDerivativeCleanupStorage, loadDocxCleanupConfig } = require('../src/docx-derivative-cleanup');
const { createDocxDerivativeCleanupPostgresQueue } = require('../src/infra/docx-derivative-cleanup-postgres');
const { main } = require('../scripts/cleanup-docx-derivatives.cjs');
const { realStorageClient } = require('./helpers/real-storage-client');

const execution = '55555555-5555-4555-8555-555555555555';
const key = `44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/conversoes/${execution}/documento.pdf`;
const posse = '33333333-3333-4333-8333-333333333333';
const task = { id_execucao: execution, chave_pdf: key, posse, posse_ate: new Date() };
const principal = { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
    rolbypassrls: false, original_role: true, distinct_login: true, maintenance_member: true, api_member: false,
    owner_member: false, service_member: false, worker_member: false, unexpected_role_member: false,
    public_create: false, database_create: false };

function storageClient({ remove, exists } = {}) {
    const calls = [];
    return { calls, client: { storage: { from(bucket) {
        calls.push(['bucket', bucket]);
        return { async remove(keys) { calls.push(['remove', keys]); return remove ? remove(keys) : { data: [{}], error: null }; },
            async exists(path) { calls.push(['exists', path]); return exists ? exists(path) : { data: false, error: null }; } };
    } } } };
}

test('removes only the exact claimed derivative key, confirms absence, then concludes', async () => {
    const { client, calls } = storageClient();
    const finished = [];
    const result = await cleanupOneDocxDerivative({ queue: { claim: async () => task, finish: async value => finished.push(value) },
        storage: createDocxDerivativeCleanupStorage(client) });
    assert.deepEqual(result, { status: 'removed', id_execucao: execution });
    assert.deepEqual(calls, [['bucket', 'documentos-tca'], ['remove', [key]], ['exists', key]]);
    assert.deepEqual(finished, [{ id_execucao: execution, posse, removido: true }]);
});

test('idle queue does nothing; malformed or foreign claims never reach Storage', async () => {
    const { client, calls } = storageClient();
    const storage = createDocxDerivativeCleanupStorage(client);
    assert.deepEqual(await cleanupOneDocxDerivative({ queue: { claim: async () => null, finish: async () => { throw Error(); } }, storage }), { status: 'idle' });
    for (const bad of [{ ...task, chave_pdf: key.replace('documento.pdf', 'original.pdf') },
        { ...task, chave_pdf: key.replace('/conversoes/', '/') }, { ...task, chave_pdf: `prefix/${key}` },
        { ...task, chave_pdf: key.replace(execution, '66666666-6666-4666-8666-666666666666') },
        { ...task, chave_pdf: key.split('/').slice(0, 2).join('/') + '/' },
        { ...task, posse: 'bad' }, { ...task, id_execucao: 'bad' }, { ...task, chave_pdf: undefined }]) {
        await assert.rejects(cleanupOneDocxDerivative({ queue: { claim: async () => bad, finish: async () => { throw Error('must not finish'); } }, storage }),
            /invalid_docx_cleanup_claim/);
    }
    assert.deepEqual(calls, []);
});

test('uncertain removal or absence propagates without concluding (lease expires)', async () => {
    for (const options of [{ remove: async () => ({ data: null, error: { message: 'x' } }) },
        { remove: async () => { throw Error('network'); } }, { exists: async () => ({ data: true, error: null }) },
        { exists: async () => ({ data: null, error: { message: 'x' } }) }]) {
        const { client } = storageClient(options);
        await assert.rejects(cleanupOneDocxDerivative({ queue: { claim: async () => task, finish: async () => { throw Error('must not finish'); } },
            storage: createDocxDerivativeCleanupStorage(client) }));
    }
});

test('storage adapter refuses originals, prefixes and non-derived keys', async () => {
    const { client, calls } = storageClient();
    const storage = createDocxDerivativeCleanupStorage(client);
    for (const bad of [`44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.docx`,
        '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/conversoes/', '', null, `${key}/`]) {
        await assert.rejects(storage.removeExact(bad), /invalid_docx_cleanup_storage_key/);
    }
    assert.deepEqual(calls, []);
});

function db(options = {}) {
    const calls = [], releases = [];
    const pool = { async connect() { return { async query(sql, values) {
        calls.push({ sql, values });
        if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [{ ...principal, ...options.role }] };
        if (sql.includes("current_user = 'sgtca_upload_maintenance'")) return { rows: [{ active: true, separate: true }] };
        if (sql.includes('reivindicar_limpeza_conversao')) return { rows: options.claimRows ?? [] };
        if (sql.includes('concluir_limpeza_conversao')) return { rows: options.finishRows ?? [{ confirmado: 1 }] };
        return { rows: [] };
    }, release(destroy) { releases.push(destroy); } }; } };
    return { queue: createDocxDerivativeCleanupPostgresQueue({ pool }), calls, releases };
}

test('maintenance queue runs only the two exact RPCs under SET LOCAL ROLE sgtca_upload_maintenance', async () => {
    const f = db({ claimRows: [task] });
    assert.deepEqual(await f.queue.claim(), task);
    await f.queue.finish({ id_execucao: execution, posse, removido: true });
    const rpc = f.calls.filter(call => /limpeza_conversao/.test(call.sql));
    assert.equal(rpc.length, 2);
    assert.match(rpc[0].sql, /reivindicar_limpeza_conversao\(\)/);
    assert.deepEqual(rpc[1].values, [execution, posse, true]);
    assert.equal(f.calls.filter(call => call.sql === 'SET LOCAL ROLE sgtca_upload_maintenance').length, 2);
    assert.equal(await db().queue.claim(), null);
});

test('maintenance queue refuses unsafe principals and unconfirmed or false completions', async () => {
    for (const role of [{ worker_member: true }, { api_member: true }, { owner_member: true }, { service_member: true },
        { rolsuper: true }, { maintenance_member: false }, { distinct_login: false }, { unexpected_role_member: true }]) {
        await assert.rejects(db({ role }).queue.claim(), /upload_maintenance_principal_unsafe/);
    }
    const f = db();
    for (const bad of [{ id_execucao: execution, posse, removido: false }, { id_execucao: 'x', posse, removido: true }, {}]) {
        await assert.rejects(f.queue.finish(bad), /docx_cleanup_completion_invalid/);
    }
    assert.equal(f.calls.length, 0);
    await assert.rejects(db({ finishRows: [] }).queue.finish({ id_execucao: execution, posse, removido: true }), /unconfirmed/);
});

test('cleanup configuration requires a dedicated maintenance login', async () => {
    const env = { DOCX_CLEANUP_DATABASE_URL: 'postgresql://cleanup_login:secret@127.0.0.1:55432/db',
        DOCX_CLEANUP_STORAGE_URL: 'http://127.0.0.1:8000', DOCX_CLEANUP_STORAGE_KEY: 'synthetic' };
    assert.ok(await loadDocxCleanupConfig(env));
    for (const patch of [{ DOCX_CLEANUP_DATABASE_URL: 'postgresql://sgtca_document_worker:s@127.0.0.1/db' },
        { DOCX_CLEANUP_DATABASE_URL: 'postgresql://postgres:s@127.0.0.1/db' }, { DOCX_CLEANUP_DATABASE_URL: 'postgresql://sgtca_upload_maintenance:s@127.0.0.1/db' },
        { DOCX_CLEANUP_DATABASE_URL: 'postgresql://cleanup_login:s@db.example.test/db' }, { DOCX_CLEANUP_STORAGE_URL: 'http://storage.example.test' },
        { DOCX_CLEANUP_STORAGE_KEY: '' }, {}]) {
        const candidate = Object.keys(patch).length ? { ...env, ...patch } : {};
        await assert.rejects(loadDocxCleanupConfig(candidate), { message: 'docx_cleanup_configuration_invalid' });
    }
});

test('script fails closed with an unusable database and prints only status and count', async () => {
    const lines = [];
    const Pool = class { on() {} async end() {} async connect() { throw Error('unused'); } };
    const code = await main({ env: {}, stdout: { write: line => lines.push(line) }, Pool,
        createClient: () => ({}), loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k' }),
        max: 3 });
    assert.equal(code, 1, 'unusable dependencies fail closed');
    assert.deepEqual(JSON.parse(lines[0]), { status: 'indisponivel', removed: 0, failed: 0 });
});

test('real SDK shape: exists() of an absent object is {data:false, error:StorageApiError 404} and counts as confirmed absence', async () => {
    const f = realStorageClient({ objects: new Set([key]) });
    const probe = await f.client.storage.from('documentos-tca').exists('nao/existe');
    assert.equal(probe.data, false);
    assert.equal(probe.error?.name, 'StorageApiError');
    assert.equal(probe.error?.status, 404);
    assert.equal(await createDocxDerivativeCleanupStorage(f.client).removeExact(key), true);
    assert.equal(f.objects.has(key), false);
    assert.deepEqual(f.calls.map(c => c[0]), ['HEAD', 'DELETE', 'HEAD']);
});

test('real SDK shape: 403/5xx, error without status, data!=false or a still-present object never confirm absence', async () => {
    for (const headStatus of [403, 401, 500, 503]) {
        const f = realStorageClient({ objects: new Set([key]), headStatus });
        await assert.rejects(createDocxDerivativeCleanupStorage(f.client).removeExact(key));
    }
    const still = realStorageClient({ objects: new Set([key]) });
    const bucket = still.client.storage.from('documentos-tca');
    await assert.rejects(createDocxDerivativeCleanupStorage({ storage: { from: () => ({ remove: async () => ({ data: [{}], error: null }), exists: bucket.exists.bind(bucket) }) } }).removeExact(key),
        /docx_cleanup_absence_unconfirmed/);
    for (const exists of [async () => ({ data: false, error: { message: 'x' } }), async () => ({ data: false, error: { message: 'x', status: 500 } }),
        async () => ({ data: false, error: { message: 'x', status: '404' } }), async () => ({ data: null, error: { status: 404 } }),
        async () => ({ data: true, error: { status: 404 } }), async () => ({ data: false, error: { originalError: { status: 502 } } })]) {
        const { client } = storageClient({ exists });
        await assert.rejects(createDocxDerivativeCleanupStorage(client).removeExact(key), /docx_cleanup_absence_unconfirmed/);
    }
    // StorageUnknownError carries the status in originalError
    const { client } = storageClient({ exists: async () => ({ data: false, error: { name: 'StorageUnknownError', originalError: { status: 404 } } }) });
    assert.equal(await createDocxDerivativeCleanupStorage(client).removeExact(key), true);
});

test('script keeps going after a failed item, reports it and exits non-zero', async () => {
    const lines = [];
    const claims = [{ ...task }, { ...task, id_execucao: '66666666-6666-4666-8666-666666666666',
        chave_pdf: key.replace(execution, '66666666-6666-4666-8666-666666666666') }, null];
    const removedKeys = [];
    let n = 0;
    const Pool = class { on() {} async end() {} async connect() { return { async query(sql) {
        if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [principal] };
        if (sql.includes("current_user = 'sgtca_upload_maintenance'")) return { rows: [{ active: true, separate: true }] };
        if (sql.includes('reivindicar_limpeza_conversao')) { const c = claims[n++]; return { rows: c ? [c] : [] }; }
        if (sql.includes('concluir_limpeza_conversao')) return { rows: [{ confirmado: 1 }] };
        return { rows: [] };
    }, release() {} }; } };
    const createClient = () => ({ storage: { from: () => ({
        async remove(keys) { if (keys[0] === key) return { data: null, error: { message: 'boom' } }; removedKeys.push(keys[0]); return { data: [{}], error: null }; },
        async exists() { return { data: false, error: null }; } }) } });
    const code = await main({ env: {}, stdout: { write: line => lines.push(line) }, Pool, createClient,
        loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k' }), max: 5 });
    assert.equal(code, 1, 'a failed item must not be masked');
    assert.deepEqual(JSON.parse(lines[0]), { status: 'indisponivel', removed: 1, failed: 1 });
    assert.equal(removedKeys.length, 1, 'the second item was still processed');
});
