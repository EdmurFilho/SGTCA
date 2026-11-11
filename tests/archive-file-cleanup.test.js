'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanupOneArchiveFile, createArchiveFileCleanupStorage, loadArchiveCleanupConfig } = require('../src/archive-file-cleanup');
const { createArchiveFileCleanupPostgresQueue } = require('../src/infra/archive-file-cleanup-postgres');
const { main } = require('../scripts/cleanup-archive-files.cjs');

const item = '44444444-4444-4444-8444-444444444444', file = '55555555-5555-4555-8555-555555555555';
const key = `${item}/${file}/original.pdf`, posse = '33333333-3333-4333-8333-333333333333';
const task = { id_arquivo: file, chave: key, posse, posse_ate: new Date() };
const principal = { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
    rolbypassrls: false, original_role: true, distinct_login: true, maintenance_member: true, api_member: false,
    owner_member: false, service_member: false, worker_member: false, unexpected_role_member: false, public_create: false, database_create: false };
function storageClient({ remove, exists } = {}) {
    const calls = [];
    return { calls, client: { storage: { from(bucket) { calls.push(['bucket', bucket]);
        return { async remove(keys) { calls.push(['remove', keys]); return remove ? remove(keys) : { data: [{}], error: null }; },
            async exists(path) { calls.push(['exists', path]); return exists ? exists(path) : { data: false, error: null }; } }; } } } };
}
function db(options = {}) {
    const calls = [];
    const pool = { async connect() { return { async query(sql, values) { calls.push({ sql, values });
        if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [{ ...principal, ...options.role }] };
        if (sql.includes("current_user = 'sgtca_upload_maintenance'")) return { rows: [{ active: true, separate: true }] };
        if (sql.includes('reivindicar_limpeza_arquivo_acervo')) return { rows: options.claimRows ?? [] };
        if (sql.includes('concluir_limpeza_arquivo_acervo')) return { rows: options.finishRows ?? [{ confirmado: 1 }] };
        return { rows: [] }; }, release() {} }; } };
    return { queue: createArchiveFileCleanupPostgresQueue({ pool }), calls };
}

test('remove só a chave exata reivindicada no bucket do acervo, confirma ausência e conclui', async () => {
    const { client, calls } = storageClient(); const finished = [];
    const r = await cleanupOneArchiveFile({ queue: { claim: async () => task, finish: async x => finished.push(x) }, storage: createArchiveFileCleanupStorage(client) });
    assert.deepEqual(r, { status: 'removed', id_arquivo: file });
    assert.deepEqual(calls, [['bucket', 'acervo-tca'], ['remove', [key]], ['exists', key]]);
    assert.deepEqual(finished, [{ id_arquivo: file, posse, removido: true }]);
});

test('fila vazia não faz nada; reivindicação malformada ou de outro arquivo nunca chega ao Storage', async () => {
    const { client, calls } = storageClient(); const storage = createArchiveFileCleanupStorage(client);
    assert.deepEqual(await cleanupOneArchiveFile({ queue: { claim: async () => null, finish: async () => assert.fail() }, storage }), { status: 'idle' });
    for (const bad of [{ ...task, chave: `${item}/66666666-6666-4666-8666-666666666666/original.pdf` }, { ...task, chave: `${item}/` },
        { ...task, chave: `${key}x` }, { ...task, posse: 'x' }, { ...task, id_arquivo: undefined }]) {
        await assert.rejects(cleanupOneArchiveFile({ queue: { claim: async () => bad, finish: async () => assert.fail() }, storage }), /invalid_archive_cleanup_claim/);
    }
    assert.deepEqual(calls, []);
});

test('remoção ou ausência incertas não concluem; adaptador recusa prefixos, outro formato e o bucket de projetos', async () => {
    for (const opt of [{ remove: () => ({ data: null, error: { message: 'x' } }) }, { exists: () => ({ data: true, error: null }) }]) {
        const { client } = storageClient(opt);
        await assert.rejects(cleanupOneArchiveFile({ queue: { claim: async () => task, finish: async () => assert.fail() }, storage: createArchiveFileCleanupStorage(client) }));
    }
    const { client, calls } = storageClient(); const storage = createArchiveFileCleanupStorage(client);
    for (const bad of [`${item}/${file}/original.docx`, `${item}/`, '', null, `${key}/`, `../${key}`]) await assert.rejects(storage.removeExact(bad), /invalid_archive_cleanup_storage_key/);
    assert.deepEqual(calls, []);
    assert.throws(() => createArchiveFileCleanupStorage(client, 'documentos-tca'), /invalid_archive_cleanup_bucket/);
});

test('fila de manutenção: só as duas RPCs, sob SET LOCAL ROLE sgtca_upload_maintenance; principal inseguro e conclusão falsa recusados', async () => {
    const f = db({ claimRows: [task] });
    assert.deepEqual(await f.queue.claim(), task);
    await f.queue.finish({ id_arquivo: file, posse, removido: true });
    const rpc = f.calls.filter(c => /limpeza_arquivo_acervo/.test(c.sql));
    assert.equal(rpc.length, 2); assert.deepEqual(rpc[1].values, [file, posse, true]);
    assert.equal(f.calls.filter(c => c.sql === 'SET LOCAL ROLE sgtca_upload_maintenance').length, 2);
    for (const role of [{ worker_member: true }, { api_member: true }, { service_member: true }, { rolsuper: true }, { maintenance_member: false }]) {
        await assert.rejects(db({ role }).queue.claim(), /upload_maintenance_principal_unsafe/);
    }
    for (const bad of [{ id_arquivo: file, posse, removido: false }, { id_arquivo: 'x', posse, removido: true }, {}]) {
        await assert.rejects(db().queue.finish(bad), /archive_cleanup_completion_invalid/);
    }
    await assert.rejects(db({ finishRows: [] }).queue.finish({ id_arquivo: file, posse, removido: true }), /unconfirmed/);
});

test('configuração exige login de manutenção dedicado, armazenamento local/https e bucket diferente do de projetos', async () => {
    const env = { ARCHIVE_CLEANUP_DATABASE_URL: 'postgresql://cleanup_login:secret@127.0.0.1:55432/db',
        ARCHIVE_CLEANUP_STORAGE_URL: 'http://127.0.0.1:8000', ARCHIVE_CLEANUP_STORAGE_KEY: 'synthetic' };
    assert.equal((await loadArchiveCleanupConfig(env)).bucket, 'acervo-tca');
    for (const patch of [{ ARCHIVE_CLEANUP_DATABASE_URL: 'postgresql://sgtca_upload_maintenance:s@127.0.0.1/db' },
        { ARCHIVE_CLEANUP_DATABASE_URL: 'postgresql://postgres:s@127.0.0.1/db' }, { ARCHIVE_CLEANUP_DATABASE_URL: 'postgresql://cleanup_login:s@db.example.test/db' },
        { ARCHIVE_CLEANUP_STORAGE_URL: 'http://storage.example.test' }, { ARCHIVE_CLEANUP_STORAGE_KEY: '' }, { ARCHIVE_CLEANUP_BUCKET: 'documentos-tca' }, { ARCHIVE_CLEANUP_BUCKET: 'A' }]) {
        await assert.rejects(loadArchiveCleanupConfig({ ...env, ...patch }), { message: 'archive_cleanup_configuration_invalid' });
    }
});

test('script continua após falha de um item, informa só contagens e sai com erro', async () => {
    const other = '66666666-6666-4666-8666-666666666666';
    const claims = [{ ...task }, { ...task, id_arquivo: other, chave: `${item}/${other}/original.pdf` }, null]; let n = 0;
    const lines = [], removed = [];
    const Pool = class { on() {} async end() {} async connect() { return { async query(sql) {
        if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [principal] };
        if (sql.includes("current_user = 'sgtca_upload_maintenance'")) return { rows: [{ active: true, separate: true }] };
        if (sql.includes('reivindicar_limpeza_arquivo_acervo')) { const c = claims[n++]; return { rows: c ? [c] : [] }; }
        if (sql.includes('concluir_limpeza_arquivo_acervo')) return { rows: [{ confirmado: 1 }] };
        if (sql.includes('aplicar_retiradas_acervo_vencidas')) return { rows: [{ aplicadas: 2 }] };
        return { rows: [] }; }, release() {} }; } };
    const createClient = () => ({ storage: { from: bucket => { assert.equal(bucket, 'acervo-tca'); return {
        async remove(keys) { if (keys[0] === key) return { data: null, error: { message: 'boom' } }; removed.push(keys[0]); return { data: [{}], error: null }; },
        async exists() { return { data: false, error: null }; } }; } } });
    const code = await main({ env: {}, stdout: { write: l => lines.push(l) }, Pool, createClient,
        loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k', bucket: 'acervo-tca' }), max: 5 });
    assert.equal(code, 1); assert.deepEqual(JSON.parse(lines[0]), { status: 'indisponivel', removed: 1, failed: 1, withdrawn: 2 });
    assert.ok(!lines[0].includes(item), 'a saída nunca contém chaves');
});

test('retiradas vencidas (063): aplica antes da limpeza; resultado inválido ou falha tornam a saída != 0 sem parar a limpeza', async () => {
    const run = async aplicar => {
        const lines = []; const seen = [];
        const Pool = class { on() {} async end() {} async connect() { return { async query(sql) {
            seen.push(sql);
            if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: [principal] };
            if (sql.includes("current_user = 'sgtca_upload_maintenance'")) return { rows: [{ active: true, separate: true }] };
            if (sql.includes('aplicar_retiradas_acervo_vencidas')) { if (aplicar instanceof Error) throw aplicar; return { rows: aplicar }; }
            if (sql.includes('reivindicar_limpeza_arquivo_acervo')) return { rows: [] };
            return { rows: [] }; }, release() {} }; } };
        const createClient = () => ({ storage: { from: () => ({}) } });
        const code = await main({ env: {}, stdout: { write: l => lines.push(l) }, Pool, createClient,
            loadConfig: async () => ({ databaseUrl: 'x', storageUrl: 'http://127.0.0.1:1', storageKey: 'k', bucket: 'acervo-tca' }), max: 5 });
        return { code, out: JSON.parse(lines[0]), seen };
    };
    const ok = await run([{ aplicadas: 3 }]);
    assert.equal(ok.code, 0); assert.deepEqual(ok.out, { status: 'idle', removed: 0, failed: 0, withdrawn: 3 });
    assert.ok(ok.seen.findIndex(q => q.includes('aplicar_retiradas')) < ok.seen.findIndex(q => q.includes('reivindicar_limpeza')));
    for (const bad of [[{ aplicadas: -1 }], [], new Error('x')]) {
        const r = await run(bad);
        assert.equal(r.code, 1); assert.equal(r.out.status, 'indisponivel'); assert.ok(r.seen.some(q => q.includes('reivindicar_limpeza')));
    }
});
