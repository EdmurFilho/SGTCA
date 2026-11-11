'use strict';

// P6: o Storage entregue aos serviços da API só permite .from(documentBucket) com os métodos listados.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRestrictedStorage, DEFAULT_METHODS } = require('../src/infra/restricted-storage');

const BUCKET = 'documentos-tca';

function rawStorage() {
    const calls = [];
    const bucketApi = new Proxy({}, { get: (_target, key) => (...args) => { calls.push({ key: String(key), args }); return Promise.resolve({ data: String(key), error: null }); } });
    return {
        calls,
        storage: {
            from(name) { calls.push({ key: 'from', args: [name] }); return bucketApi; },
            listBuckets() { calls.push({ key: 'listBuckets' }); },
            createBucket() { calls.push({ key: 'createBucket' }); },
            deleteBucket() { calls.push({ key: 'deleteBucket' }); },
        },
    };
}

test('métodos padrão são exatamente download e upload (usos reais da API)', () => {
    assert.deepEqual([...DEFAULT_METHODS], ['download', 'upload']);
});

test('download e upload no bucket documental são repassados com os mesmos argumentos', async () => {
    const { storage, calls } = rawStorage();
    const restricted = createRestrictedStorage({ storage, documentBucket: BUCKET });
    const bucket = restricted.from(BUCKET);
    const signal = AbortSignal.timeout(1000);
    assert.deepEqual(await bucket.download('a/b.pdf', {}, { signal }), { data: 'download', error: null });
    assert.deepEqual(await bucket.upload('a/b.pdf', Buffer.from('x'), { upsert: false }), { data: 'upload', error: null });
    assert.deepEqual(calls.filter((call) => call.key !== 'from').map((call) => call.key), ['download', 'upload']);
    assert.equal(calls.find((call) => call.key === 'download').args[2].signal, signal);
    assert.equal(typeof restricted.from, 'function');
});

test('outro bucket é recusado antes de qualquer chamada ao Storage real', () => {
    const { storage, calls } = rawStorage();
    const restricted = createRestrictedStorage({ storage, documentBucket: BUCKET });
    for (const name of ['outro-bucket', '', undefined, null, 'DOCUMENTOS-TCA', `${BUCKET}/`, { toString: () => BUCKET }]) {
        assert.throws(() => restricted.from(name), (error) => error.code === 'STORAGE_ACCESS_FORBIDDEN');
    }
    assert.deepEqual(calls, []);
});

test('métodos fora da lista (remove, list, createSignedUrl, move, copy...) falham fechado', () => {
    const { storage, calls } = rawStorage();
    const restricted = createRestrictedStorage({ storage, documentBucket: BUCKET });
    const bucket = restricted.from(BUCKET);
    for (const method of ['remove', 'list', 'createSignedUrl', 'createSignedUrls', 'move', 'copy', 'getPublicUrl', 'update', 'exists', 'info', 'createSignedUploadUrl']) {
        assert.throws(() => bucket[method], (error) => error.code === 'STORAGE_ACCESS_FORBIDDEN', method);
        assert.equal(method in bucket, false, method);
    }
    for (const method of ['listBuckets', 'createBucket', 'deleteBucket', 'emptyBucket', 'updateBucket', 'getBucket']) {
        assert.throws(() => restricted[method], (error) => error.code === 'STORAGE_ACCESS_FORBIDDEN', method);
    }
    assert.throws(() => { bucket.remove = () => {}; }, (error) => error.code === 'STORAGE_ACCESS_FORBIDDEN');
    assert.throws(() => { restricted.from = () => {}; }, (error) => error.code === 'STORAGE_ACCESS_FORBIDDEN');
    assert.throws(() => { delete bucket.download; }, (error) => error.code === 'STORAGE_ACCESS_FORBIDDEN');
    assert.deepEqual(calls.filter((call) => call.key !== 'from'), []);
});

test('remove só existe quando permitido explicitamente; métodos desconhecidos são recusados na criação', async () => {
    const { storage } = rawStorage();
    const withRemove = createRestrictedStorage({ storage, documentBucket: BUCKET, methods: ['download', 'upload', 'remove'] });
    assert.deepEqual(await withRemove.from(BUCKET).remove(['k']), { data: 'remove', error: null });
    assert.throws(() => createRestrictedStorage({ storage, documentBucket: BUCKET, methods: ['list'] }), TypeError);
    assert.throws(() => createRestrictedStorage({ storage, documentBucket: BUCKET, methods: 'download' }), TypeError);
    assert.throws(() => createRestrictedStorage({ storage: null, documentBucket: BUCKET }), TypeError);
    assert.throws(() => createRestrictedStorage({ storage, documentBucket: '' }), TypeError);
    assert.throws(() => createRestrictedStorage({ storage, documentBucket: undefined }), TypeError);
});

test('inspeção e await não disparam acesso proibido (símbolos e then)', async () => {
    const { storage } = rawStorage();
    const restricted = createRestrictedStorage({ storage, documentBucket: BUCKET });
    assert.equal(await restricted, restricted);
    assert.equal(await restricted.from(BUCKET).then, undefined);
    assert.doesNotThrow(() => require('node:util').inspect(restricted));
});

test('a entrega oficial v2 funciona só com download/upload do proxy restrito (DOCX original e PDF derivado)', async () => {
    const { createHash } = require('node:crypto');
    const { createOfficialDocumentDelivery } = require('../src/services/official-document-delivery');
    const pid = '11111111-1111-4111-8111-111111111111', vid = '22222222-2222-4222-8222-222222222222', xid = '33333333-3333-4333-8333-333333333333', uid = '44444444-4444-4444-8444-444444444444';
    const pdf = Buffer.from('%PDF-1.7 synthetic'), docx = Buffer.from([0x50, 0x4b, 3, 4, 1, 2]);
    const sha = b => createHash('sha256').update(b).digest('hex');
    const used = [];
    const bucketApi = { async download(key) { used.push(['download', key]); const isPdf = key.endsWith('.pdf'); return { data: new Blob([isPdf ? pdf : docx], { type: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), error: null }; },
        async upload(key) { used.push(['upload', key]); return { data: { path: key }, error: null }; },
        async remove() { assert.fail('remove'); }, async createSignedUrl() { assert.fail('signed'); } };
    const storage = createRestrictedStorage({ storage: { from: () => bucketApi, listBuckets() { assert.fail('listBuckets'); } }, documentBucket: BUCKET });
    const row = use => use === 'previa'
        ? { schema: 2, id_projeto: pid, id_versao: vid, id_tentativa: vid, id_execucao: xid, artefato: 'pdf_derivado', nome_entrega: 'a.pdf', tipo_entrega: 'application/pdf', tamanho_entrega: String(pdf.length), chave_entrega: `${pid}/${vid}/conversoes/${xid}/documento.pdf`, sha256_entrega: sha(pdf), paginas: 3 }
        : { schema: 2, id_projeto: pid, id_versao: vid, id_tentativa: vid, id_execucao: xid, artefato: 'original', nome_entrega: 'a.docx', tipo_entrega: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', tamanho_entrega: docx.length, chave_entrega: `${pid}/${vid}/original.docx`, sha256_entrega: sha(docx), paginas: null };
    const gateway = { async withActor(_actor, fn) { return fn({ async query(_sql, values) { return { rows: [row(values[2])] }; } }); } };
    const open = createOfficialDocumentDelivery({ gateway, storage, documentBucket: BUCKET });
    const preview = await open(uid, vid, pid, { preview: true });
    assert.equal(preview.mimeType, 'application/pdf'); assert.equal(preview.fileName, 'a.pdf');
    const download = await open(uid, vid, pid, {});
    assert.equal(download.mimeType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.deepEqual([...new Set(used.map(([m]) => m))], ['download']);
});
