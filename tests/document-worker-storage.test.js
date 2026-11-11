'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDocumentWorkerStorage } = require('../src/infra/document-worker-storage');
const { MAX_FILE_BYTES } = require('../src/document-inspection');
const http = require('node:http');
const { once } = require('node:events');
const { createClient } = require('@supabase/supabase-js');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { processOneDocument } = require('../src/document-worker');

const key = '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.pdf';

function clientWith(download) {
    const calls = [];
    return { calls, client: { storage: { from(bucket) {
        calls.push(['bucket', bucket]);
        return { async download(path, options, parameters) { calls.push(['download', path]); return download(path, options, parameters); } };
    } } } };
}

test('worker Storage adapter downloads only from fixed private bucket and streams bounded Blob', async () => {
    const { client, calls } = clientWith(async () => ({ data: new Blob(['%PDF-1.7']), error: null }));
    const storage = createDocumentWorkerStorage(client);
    const parts = [];
    for await (const part of await storage.openReadStream(key)) parts.push(part);
    assert.equal(Buffer.concat(parts).toString(), '%PDF-1.7');
    assert.deepEqual(calls, [['bucket', 'documentos-tca'], ['download', key]]);
    assert.deepEqual(Object.keys(storage), ['openReadStream', 'openDerivedReadStream', 'writeDerivedPdf']);
});

test('worker Storage deadline aborts real SDK transport before headers and during Blob buffering', async (t) => {
    for (const sendHeaders of [false, true]) {
        await t.test(sendHeaders ? 'stalled response body' : 'stalled response headers', async () => {
            let requested;
            const requestSeen = new Promise(resolve => { requested = resolve; });
            let closed;
            const connectionClosed = new Promise(resolve => { closed = resolve; });
            let requests = 0;
            const server = http.createServer((req, res) => {
                requests++;
                if (requests > 1) { res.end('%PDF-1.7'); return; }
                requested(req.url);
                res.on('close', closed);
                if (sendHeaders) {
                    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': '1000' });
                    res.flushHeaders();
                    res.write('%PDF-');
                }
            });
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            try {
                const client = createClient(`http://127.0.0.1:${server.address().port}`, 'synthetic-local-test-key', {
                    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
                });
                const storage = createDocumentWorkerStorage(client, { deadlineMs: 150 });
                await assert.rejects(storage.openReadStream('../not-an-original'), /invalid_document_storage_key/);
                const started = Date.now();
                const operation = storage.openReadStream(key);
                const rejection = assert.rejects(operation, /^Error: document_storage_unavailable$/);
                const observedRequest = await Promise.race([requestSeen, operation.then(
                    () => { throw new Error('download settled without reaching loopback server'); },
                    () => { throw new Error('download failed before reaching loopback server (check local network permissions)'); }
                )]);
                assert.equal(observedRequest, `/storage/v1/object/documentos-tca/${key}`);
                await rejection;
                await Promise.race([connectionClosed, new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('local transport was not canceled')), 1500);
                    connectionClosed.then(() => { clearTimeout(timer); resolve(); });
                })]);
                assert.ok(Date.now() - started < 2000, 'deadline settles and cancels the connection');
                const parts = [];
                for await (const part of await storage.openReadStream(key)) parts.push(part);
                assert.equal(Buffer.concat(parts).toString(), '%PDF-1.7');
                assert.equal(requests, 2, 'no retries after cancellation, next independent download succeeds');
            } finally {
                server.closeAllConnections();
                await new Promise(resolve => server.close(resolve));
            }
        });
    }
});

test('real SDK timeout finishes the worker task once as transient and removes its temporary directory', async () => {
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Length': '1000' });
        res.flushHeaders();
        res.write('%PDF-');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const tempRoot = await mkdtemp(path.join(tmpdir(), 'sgtca-storage-timeout-'));
    try {
        const client = createClient(`http://127.0.0.1:${server.address().port}`, 'synthetic-local-test-key', {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });
        const finishes = [];
        let inspections = 0;
        const queue = {
            claim: async () => ({
                id_tarefa: '11111111-1111-4111-8111-111111111111',
                id_versao: '22222222-2222-4222-8222-222222222222',
                posse: '33333333-3333-4333-8333-333333333333',
                chave_original: key, tipo_original: 'application/pdf', sha256_original: 'a'.repeat(64)
            }),
            finish: async value => { finishes.push(value); }
        };
        await processOneDocument({
            queue, storage: createDocumentWorkerStorage(client, { deadlineMs: 150 }), tempRoot,
            inspectionTools: { pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', version: '1.0' },
            inspector: async () => { inspections++; throw new Error('must not inspect incomplete download'); }
        });
        assert.equal(inspections, 0);
        assert.equal(finishes.length, 1);
        assert.equal(finishes[0].resultado, 'falha_transitoria');
        assert.deepEqual(finishes[0].evidencia, { motivo: 'erro_leitura' });
        assert.deepEqual(await readdir(tempRoot), []);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(tempRoot, { recursive: true, force: true });
    }
});

test('worker Storage cancels stalled Blob reads, including expiration while consumer is paused', async () => {
    for (const consumeFirst of [false, true]) {
        let canceled = 0;
        let signal;
        class StalledBlob extends Blob {
            stream() {
                return new ReadableStream({
                    start(controller) { if (consumeFirst) controller.enqueue(new Uint8Array([1])); },
                    cancel() { canceled++; }
                });
            }
        }
        const { client } = clientWith(async (path, options, parameters) => {
            signal = parameters.signal;
            return { data: new StalledBlob(['xx']), error: null };
        });
        const stream = await createDocumentWorkerStorage(client, { deadlineMs: 30 }).openReadStream(key);
        if (consumeFirst) {
            assert.equal((await stream.next()).done, false);
            await new Promise(resolve => setTimeout(resolve, 60));
        }
        await assert.rejects(stream.next(), /^Error: document_storage_unavailable$/);
        assert.equal(signal.aborted, true);
        assert.equal(canceled, 1);
    }
});

test('worker Storage return cancels reader before or after first read and clears deadline', async () => {
    for (const consumeFirst of [false, true]) {
        let canceled = 0;
        let signal;
        class PartialBlob extends Blob {
            stream() {
                return new ReadableStream({
                    start(controller) { controller.enqueue(new Uint8Array([1])); },
                    cancel() { canceled++; }
                });
            }
        }
        const { client } = clientWith(async (path, options, parameters) => {
            signal = parameters.signal;
            return { data: new PartialBlob(['xx']), error: null };
        });
        const stream = await createDocumentWorkerStorage(client, { deadlineMs: 30 }).openReadStream(key);
        if (consumeFirst) await stream.next();
        await stream.return();
        await new Promise(resolve => setTimeout(resolve, 60));
        assert.deepEqual(await stream.next(), { done: true });
        assert.equal(signal.aborted, true);
        assert.equal(canceled, 1);
    }
});

test('worker Storage validates deadline and failures cannot poison a following download', async () => {
    const signals = [];
    const { client } = clientWith(async (path, options, { signal }) => {
        signals.push(signal);
        if (signals.length === 1) return new Promise(() => {});
        return { data: new Blob(['%PDF-1.7']), error: null };
    });
    for (const deadlineMs of [0, -1, 15001, Infinity, NaN, 1.5, '15', null]) {
        assert.throws(() => createDocumentWorkerStorage(client, { deadlineMs }), /invalid_document_storage_deadline/);
    }
    const storage = createDocumentWorkerStorage(client, { deadlineMs: 30 });
    await assert.rejects(storage.openReadStream(key), /document_storage_unavailable/);
    const parts = [];
    for await (const chunk of await storage.openReadStream(key)) parts.push(chunk);
    assert.equal(Buffer.concat(parts).toString(), '%PDF-1.7');
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, true);
    assert.notEqual(signals[0], signals[1]);
});

test('worker Storage adapter rejects arbitrary paths before touching Storage', async () => {
    const { client, calls } = clientWith(async () => { throw new Error('should not download'); });
    const storage = createDocumentWorkerStorage(client);
    for (const invalid of ['../secret', '/absolute', key + '?download=1', key.replace('original.pdf', 'derived.pdf'),
        key.replace('22222222-2222-4222-8222-222222222222', 'not-a-uuid'), null]) {
        await assert.rejects(storage.openReadStream(invalid), /invalid_document_storage_key/);
    }
    assert.deepEqual(calls, []);
});

test('worker Storage adapter fails closed on missing, empty, oversized, or failed download', async () => {
    for (const response of [
        { data: null, error: null }, { data: new Blob([]), error: null },
        { data: new Blob([Buffer.alloc(MAX_FILE_BYTES + 1)]), error: null },
        { data: new Blob(['abc']), error: new Error('backend failed') }
    ]) {
        const { client } = clientWith(async () => response);
        await assert.rejects(createDocumentWorkerStorage(client).openReadStream(key), /document_storage_unavailable/);
    }
    assert.throws(() => createDocumentWorkerStorage({}), /invalid_document_storage_client/);
});

test('worker Storage rejects malformed streamed content and sanitizes upstream errors', async () => {
    for (const chunks of [[new Uint8Array(MAX_FILE_BYTES + 1)], ['private invalid chunk'], [new Uint8Array([1, 2])]]) {
        let canceled = 0;
        class InvalidBlob extends Blob {
            stream() {
                return new ReadableStream({
                    start(controller) {
                        for (const chunk of chunks) controller.enqueue(chunk);
                        // Keep malformed streams open so cancellation is observable.
                        if (chunks[0] instanceof Uint8Array && chunks[0].length === 2) controller.close();
                    },
                    cancel() { canceled++; }
                });
            }
        }
        const { client } = clientWith(async () => ({ data: new InvalidBlob(['x']), error: null }));
        const stream = await createDocumentWorkerStorage(client).openReadStream(key);
        await assert.rejects(async () => { for await (const chunk of stream) void chunk; },
            /^Error: document_storage_unavailable$/);
        if (chunks[0].length !== 2) assert.equal(canceled, 1);
    }
    const { client } = clientWith(async () => { throw new Error('synthetic private backend detail'); });
    await assert.rejects(createDocumentWorkerStorage(client).openReadStream(key), /^Error: document_storage_unavailable$/);
});

const execution = '55555555-5555-4555-8555-555555555555';
const derivedKey = `44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/conversoes/${execution}/documento.pdf`;

function uploadClient(upload) {
    const calls = [];
    return { calls, client: { storage: { from(bucket) {
        calls.push(['bucket', bucket]);
        return { async upload(...args) { calls.push(['upload', ...args]); return upload(...args); },
            async download(path) { calls.push(['download', path]); return { data: new Blob(['%PDF-1.7 derived']), error: null }; } };
    } } } };
}

test('derived PDF write is exact-key, create-only, application/pdf and never removes or overwrites', async () => {
    const { client, calls } = uploadClient(async (path) => ({ data: { path }, error: null }));
    const storage = createDocumentWorkerStorage(client);
    const bytes = Buffer.from('%PDF-1.7 synthetic');
    assert.equal(await storage.writeDerivedPdf({ key: derivedKey, bytes }), 'created');
    assert.deepEqual(calls, [['bucket', 'documentos-tca'], ['upload', derivedKey, bytes, { contentType: 'application/pdf', upsert: false }]]);
    assert.equal(typeof storage.remove, 'undefined');
    for (const invalidKey of [key, derivedKey.replace('/documento.pdf', '/other.pdf'), derivedKey.replace(execution, 'not-a-uuid'),
        `prefix/${derivedKey}`, `${derivedKey}/extra`, derivedKey.replace('/conversoes/', '/convers/')]) {
        await assert.rejects(storage.writeDerivedPdf({ key: invalidKey, bytes }), /invalid_document_storage_key/);
    }
    for (const body of [Buffer.alloc(0), Buffer.from('not a pdf'), 'string', Buffer.alloc(MAX_FILE_BYTES + 1, 0x25)]) {
        await assert.rejects(storage.writeDerivedPdf({ key: derivedKey, bytes: body }), /invalid_document_storage_body/);
    }
    assert.equal(calls.filter(call => call[0] === 'upload').length, 1);
});

test('derived PDF write reports every ambiguous or failed answer as uncertain, within its deadline', async () => {
    const bytes = Buffer.from('%PDF-1.7 synthetic');
    for (const upload of [async () => ({ data: null, error: { message: 'Duplicate', statusCode: '409' } }),
        async () => { throw new Error('socket reset'); }, async () => ({ data: { path: 'other/key' }, error: null }),
        async () => undefined]) {
        assert.equal(await createDocumentWorkerStorage(uploadClient(upload).client).writeDerivedPdf({ key: derivedKey, bytes }), 'uncertain');
    }
    const started = Date.now();
    const stalled = createDocumentWorkerStorage(uploadClient(() => new Promise(() => {})).client);
    assert.equal(await stalled.writeDerivedPdf({ key: derivedKey, bytes, deadlineMs: 50 }), 'uncertain');
    assert.ok(Date.now() - started < 2000);
    await assert.rejects(stalled.writeDerivedPdf({ key: derivedKey, bytes, deadlineMs: 0 }), /invalid_document_storage_deadline/);
});

test('derived read-back accepts only the derived key and honors a shorter per-call deadline', async () => {
    const { client, calls } = uploadClient(async () => ({ data: {}, error: null }));
    const storage = createDocumentWorkerStorage(client);
    const parts = [];
    for await (const part of await storage.openDerivedReadStream(derivedKey, { deadlineMs: 5000 })) parts.push(part);
    assert.equal(Buffer.concat(parts).toString(), '%PDF-1.7 derived');
    assert.deepEqual(calls.at(-1), ['download', derivedKey]);
    await assert.rejects(storage.openDerivedReadStream(key), /invalid_document_storage_key/);
    await assert.rejects(storage.openReadStream(derivedKey), /invalid_document_storage_key/);
    await assert.rejects(storage.openDerivedReadStream(derivedKey, { deadlineMs: 0 }), /invalid_document_storage_deadline/);
});
