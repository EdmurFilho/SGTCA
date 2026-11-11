'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { processOneDocument } = require('../src/document-worker');
const { createRuntime } = require('../src/document-worker-runtime');
const { main } = require('../scripts/process-document.cjs');
const { secureTestTempRoot } = require('./helpers/document-worker-private-temp');

async function fixture(t, overrides = {}) {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-runtime-'));
    await fs.chmod(tempRoot, 0o700);
    await secureTestTempRoot(tempRoot);
    t.after(() => fs.rm(tempRoot, { recursive: true, force: true }));
    const calls = [];
    const imageId = `sha256:${'a'.repeat(64)}`;
    const info = { schemaVersion: 1, qpdfVersion: 'fake-qpdf', clamavVersion: 'fake-clam',
        databaseVersion: 1, databaseTimestamp: new Date().toISOString() };
    const config = { tempRoot, imageId, maxDatabaseAgeHours: 24, databaseUrl: 'synthetic-db',
        storageUrl: 'http://127.0.0.1:54321', storageKey: 'synthetic-key', dockerPath: 'synthetic-docker' };
    class Pool {
        constructor(options) { calls.push('pool'); assert.equal(options.max, 2); }
        on(event, handler) { assert.equal(event, 'error'); handler(Error('secret')); }
        async end() { calls.push('end'); }
    }
    const deps = { Pool, loadConfig: async () => config,
        createClient: (url, key, options) => { calls.push('storage');
            assert.equal(options.auth.persistSession, false); assert.equal(options.auth.autoRefreshToken, false);
            assert.equal(typeof options.global.fetch, 'function'); return {}; },
        createContainer: () => ({ version: imageId.slice(7),
            preflight: async () => { calls.push('preflight'); return info; }, runCommand: async () => {} }),
        createQueue: () => ({}), createStorage: () => ({}),
        processDocument: async () => { calls.push('claim'); return { status: 'idle', id_tarefa: 'private' }; }, ...overrides };
    return { calls, deps, config, info, tempRoot, runtime: createRuntime(deps) };
}

test('single job is processed after preflight; output discards private fields; pool and lock close', async t => {
    const f = await fixture(t);
    assert.deepEqual(await f.runtime.run(), { status: 'idle' });
    assert.deepEqual(f.calls, ['preflight', 'pool', 'storage', 'claim', 'end']);
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('Windows broad temp ACL stops runtime before preflight, lock or claim',
    { skip: process.platform !== 'win32' }, async t => {
        const f = await fixture(t);
        await secureTestTempRoot(f.tempRoot, { broaden: true });
        assert.deepEqual(await f.runtime.run(), { status: 'indisponivel' });
        assert.deepEqual(f.calls, []);
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    });

test('unavailable Docker and invalid evidence never initialize pool, Storage or claim', async t => {
    for (const info of [{ error: 'no_docker' }, {}, { schemaVersion: 1, databaseVersion: 1,
        qpdfVersion: 'fake', clamavVersion: 'fake', databaseTimestamp: '2000-01-01T00:00:00Z' }]) {
        const f = await fixture(t);
        f.deps.createContainer = () => ({ version: f.config.imageId.slice(7),
            preflight: async () => info, runCommand: async () => {} });
        assert.deepEqual(await createRuntime(f.deps).run(), { status: 'indisponivel' });
        assert.deepEqual(f.calls, []);
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
});

test('processing and Storage errors close pool and owned lock and hide raw errors', async t => {
    for (const stage of ['processDocument', 'createClient']) {
        const f = await fixture(t, { [stage]: () => { throw Error('secret credentials and internal path'); } });
        assert.deepEqual(await f.runtime.run(), { status: 'indisponivel' });
        assert.equal(f.calls.at(-1), 'end');
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
});

test('parallel invocation cannot claim and cannot remove another invocation lock', async t => {
    let release, entered;
    const started = new Promise(resolve => { entered = resolve; });
    const waiting = new Promise(resolve => { release = resolve; });
    const f = await fixture(t, { processDocument: async () => { entered(); await waiting; return { status: 'idle' }; } });
    const first = f.runtime.run();
    await started;
    assert.deepEqual(await f.runtime.run(), { status: 'indisponivel' });
    assert.deepEqual(await fs.readdir(f.tempRoot), ['.sgtca-document-worker.lock']);
    assert.equal(f.calls.filter(item => item === 'pool').length, 1);
    release();
    assert.deepEqual(await first, { status: 'idle' });
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('stale lock requires intervention and is preserved', async t => {
    const f = await fixture(t);
    await fs.writeFile(path.join(f.tempRoot, '.sgtca-document-worker.lock'), 'synthetic');
    assert.deepEqual(await f.runtime.run(), { status: 'indisponivel' });
    assert.deepEqual(f.calls, []);
    assert.equal(await fs.readFile(path.join(f.tempRoot, '.sgtca-document-worker.lock'), 'utf8'), 'synthetic');
});

test('CLI emits only allowed status and signals transient/unavailable errors', async () => {
    for (const status of ['idle', 'limpo', 'rejeitado', 'falha_transitoria', 'indisponivel', 'bloqueado']) {
        let output = '';
        const code = await main({ runtime: { run: async () => ({ status, secret: 'hidden' }) },
            stdout: { write: value => { output += value; } } });
        assert.equal(output, `${JSON.stringify({ status })}\n`);
        assert.equal(code, ['falha_transitoria', 'indisponivel', 'bloqueado'].includes(status) ? 1 : 0);
    }
    let output = '';
    assert.equal(await main({ runtime: { run: async () => { throw Error('secret'); } },
        stdout: { write: value => { output += value; } } }), 1);
    assert.equal(output, '{"status":"indisponivel"}\n');
});

test('real worker core with explicitly fake scanner preserves clean, rejection and transient states', async t => {
    // State orchestration evidence only: these tools do not inspect real malware or PDFs.
    const bytes = Buffer.from('%PDF-synthetic');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const task = { id_tarefa: '11111111-1111-4111-8111-111111111111',
        id_versao: '22222222-2222-4222-8222-222222222222',
        posse: '33333333-3333-4333-8333-333333333333',
        sha256_original: digest, tipo_original: 'application/pdf',
        chave_original: '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.pdf' };
    for (const [code, expected] of [[0, 'limpo'], [1, 'rejeitado'], [2, 'falha_transitoria']]) {
        const completions = [];
        const f = await fixture(t, { processDocument: processOneDocument,
            createQueue: () => ({ claim: async () => task, finish: async value => completions.push(value) }),
            createStorage: () => ({ openReadStream: async () => (async function* () { yield bytes; })() }) });
        f.deps.createContainer = () => ({ version: f.config.imageId.slice(7), preflight: async () => f.info,
            runCommand: async tool => tool === 'qpdf'
                ? { code: 0, stdout: JSON.stringify({ qpdf: [{ jsonversion: 2 }, {}] }) }
                : { code, stdout: '' } });
        assert.deepEqual(await createRuntime(f.deps).run(), { status: expected });
        assert.equal(completions.length, 1);
        assert.equal(completions[0].resultado, expected);
        assert.equal(completions[0].versao_ferramenta, f.config.imageId.slice(7));
        assert.deepEqual(await fs.readdir(f.tempRoot), []);
    }
});

test('legacy versioned DOCX remains transient and never becomes approved conversion', async t => {
    const completions = [];
    const f = await fixture(t, { processDocument: args => processOneDocument({ ...args }),
    createQueue: () => ({ claim: async () => ({ id_tarefa: '11111111-1111-4111-8111-111111111111',
        id_versao: '22222222-2222-4222-8222-222222222222', posse: '33333333-3333-4333-8333-333333333333',
        sha256_original: 'a'.repeat(64), tipo_original: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        chave_original: '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.docx' }),
    finish: async value => completions.push(value) }),
    createStorage: () => ({ openReadStream: async () => (async function* () { yield Buffer.from('synthetic-docx'); })() }) });
    assert.deepEqual(await f.runtime.run(), { status: 'falha_transitoria' });
    assert.equal(completions[0].evidencia.motivo, 'scanner_indisponivel');
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('durable block marker stops runtime before preflight, pool, Storage or claim and releases only own lock', async t => {
    const { createProcessingBlockStore } = require('../src/infra/document-processing-block');
    const f = await fixture(t);
    await createProcessingBlockStore({ tempRoot: f.tempRoot }).begin(
        'sgtca-conversion-11111111-1111-4111-8111-111111111111', 'conversao_docx');
    assert.deepEqual(await f.runtime.run(), { status: 'bloqueado' });
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await fs.readdir(f.tempRoot), ['.sgtca-blocks']);
    // marcador inválido também nega, sem apagar nada
    await fs.writeFile(path.join(f.tempRoot, '.sgtca-blocks', 'lixo'), 'x');
    assert.deepEqual(await f.runtime.run(), { status: 'bloqueado' });
    assert.deepEqual(f.calls, []);
    assert.equal((await fs.readdir(path.join(f.tempRoot, '.sgtca-blocks'))).length, 2);
});

test('durable sgtca-inspection marker blocks a later runtime before preflight, pool, Storage or claim', async t => {
    const { createProcessingBlockStore } = require('../src/infra/document-processing-block');
    const f = await fixture(t);
    const store = createProcessingBlockStore({ tempRoot: f.tempRoot });
    await store.begin('sgtca-inspection-22222222-2222-4222-8222-222222222222', 'inspecao_pdf');
    assert.equal(await store.markUncertain('sgtca-inspection-22222222-2222-4222-8222-222222222222', 'limpeza_conteiner_incerta'), true);
    assert.deepEqual(await f.runtime.run(), { status: 'bloqueado' });
    assert.deepEqual(f.calls, []);
    assert.equal((await fs.readdir(path.join(f.tempRoot, '.sgtca-blocks'))).length, 2);
});

test('injected block store failure yields bloqueado without any work', async t => {
    const f = await fixture(t, { createBlockStore: () => ({ assertClear: async () => { throw Error('processing_blocked'); } }) });
    assert.deepEqual(await f.runtime.run(), { status: 'bloqueado' });
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await fs.readdir(f.tempRoot), []);
});

test('converter image configured: preflight runs before the claim and a proven converter enables DOCX', async t => {
    const converterId = `sha256:${'b'.repeat(64)}`;
    let received, built;
    const order = [];
    const tools = { schemaVersion: 1, imageId: converterId, libreOfficeVersion: 'x' };
    const f = await fixture(t, { createConverter: options => { built = options; return { version: 'x',
        preflight: async () => { order.push('converter-preflight'); return tools; }, convert: async () => {} }; },
    processDocument: async args => { order.push('process'); received = args; return { status: 'idle' }; } });
    f.deps.loadConfig = async () => ({ ...f.config, converterImageId: converterId });
    assert.deepEqual(await createRuntime(f.deps).run(), { status: 'idle' });
    assert.deepEqual(order, ['converter-preflight', 'process']);
    assert.equal(built.imageId, converterId);
    assert.equal(built.tempRoot, f.tempRoot);
    assert.equal(built.maxDatabaseAgeHours, 24);
    assert.equal(received.docx.converterImageId, converterId);
    assert.equal(received.docx.tools, tools);
    // no converter image: DOCX stays unconfigured and the converter is never built
    const g = await fixture(t, { createConverter: () => { throw Error('must not build'); },
        processDocument: async args => { received = args; return { status: 'idle' }; } });
    assert.deepEqual(await g.runtime.run(), { status: 'idle' });
    assert.equal(received.docx, null);
});

test('failed converter preflight leaves PDF processing alone and withholds DOCX (never spends DOCX attempts)', async t => {
    const converterId = `sha256:${'b'.repeat(64)}`;
    for (const preflight of [async () => ({ error: 'converter_preflight_failure' }), async () => { throw Error('docker'); },
        async () => ({ imageId: `sha256:${'d'.repeat(64)}` })]) {
        let received;
        const f = await fixture(t, { createConverter: () => ({ preflight, convert: async () => {} }),
            processDocument: async args => { received = args; return { status: 'idle' }; } });
        f.deps.loadConfig = async () => ({ ...f.config, converterImageId: converterId });
        assert.deepEqual(await createRuntime(f.deps).run(), { status: 'idle' });
        assert.equal(received.docx, null);
    }
});

test('converter preflight that leaves an uncertain container blocks the whole run before the claim', async t => {
    const { createProcessingBlockStore } = require('../src/infra/document-processing-block');
    const converterId = `sha256:${'b'.repeat(64)}`;
    const f = await fixture(t, { createConverter: ({ tempRoot }) => ({ preflight: async () => {
        const store = createProcessingBlockStore({ tempRoot });
        await store.begin('sgtca-conversion-11111111-1111-4111-8111-111111111111', 'conversao_docx');
        await store.markUncertain('sgtca-conversion-11111111-1111-4111-8111-111111111111', 'limpeza_conteiner_incerta');
        return { error: 'container_cleanup_failure' };
    }, convert: async () => {} }) });
    f.deps.loadConfig = async () => ({ ...f.config, converterImageId: converterId });
    assert.deepEqual(await createRuntime(f.deps).run(), { status: 'bloqueado' });
    assert.ok(!f.calls.includes('claim'));
});

test('a container left uncertain during the run is reported as bloqueado and blocks the next run', async t => {
    const { createProcessingBlockStore } = require('../src/infra/document-processing-block');
    const f = await fixture(t, { processDocument: async args => {
        const store = createProcessingBlockStore({ tempRoot: args.tempRoot });
        await store.begin('sgtca-conversion-11111111-1111-4111-8111-111111111111', 'conversao_docx');
        await store.markUncertain('sgtca-conversion-11111111-1111-4111-8111-111111111111', 'limpeza_conteiner_incerta');
        return { status: 'falha_transitoria' };
    } });
    assert.deepEqual(await f.runtime.run(), { status: 'bloqueado' });
    const calls = f.calls.length;
    assert.deepEqual(await f.runtime.run(), { status: 'bloqueado' });
    assert.equal(f.calls.length, calls, 'second run performs no preflight, pool, Storage or claim');
    assert.equal((await fs.readdir(path.join(f.tempRoot, '.sgtca-blocks'))).length, 2);
});
