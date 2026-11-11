'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDocumentReconciliationPostgresQueue } = require('../src/infra/document-reconciliation-postgres');
const { createDocumentReconciliationStorage, reconcileOneExpiredUpload } = require('../src/document-reconciliation');
const { realStorageClient } = require('./helpers/real-storage-client');

const id = '123e4567-e89b-42d3-a456-426614174000';
const possession = '123e4567-e89b-42d3-a456-426614174001';
const key = '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.pdf';
const task = { id_requisicao:id, chave_original:key, posse:possession, posse_ate:'2026-09-28T20:00:00Z' };
const principal = { rolcanlogin:true, rolsuper:false, rolcreatedb:false, rolcreaterole:false,
    rolreplication:false, rolbypassrls:false, original_role:true, distinct_login:true,
    maintenance_member:true, api_member:false, owner_member:false, service_member:false,
    worker_member:false, unexpected_role_member:false, public_create:false, database_create:false };

function db(options = {}) {
    const calls = [], releases = [];
    const pool = { async connect() { return { async query(sql, values) {
        calls.push({ sql, values });
        if (options.fail?.(sql)) throw new Error('synthetic_db_failure');
        if (sql.includes('FROM pg_catalog.pg_roles')) return { rows:options.principalRows ?? [{ ...principal, ...options.role }] };
        if (sql.includes("current_user = 'sgtca_upload_maintenance'")) return { rows:[options.identity ?? { active:true, separate:true }] };
        if (sql.includes('reivindicar_limpeza_upload')) return { rows:options.claimRows ?? [] };
        if (sql.includes('concluir_limpeza_upload')) return { rows:options.finishRows ?? [{ confirmado:1 }] };
        return { rows:[] };
    }, release(destroy) { releases.push(destroy); } }; } };
    return { queue:createDocumentReconciliationPostgresQueue({ pool }), calls, releases };
}

test('maintenance queue claims via transaction-local isolated role and parametrizes final attestation', async () => {
    const f = db({ claimRows:[task] });
    assert.deepEqual(await f.queue.claim(), task);
    await f.queue.finish({ id_requisicao:id, posse:possession, removido:true });
    const sql = f.calls.map(call => call.sql);
    assert.ok(sql.indexOf('BEGIN') < sql.indexOf('SET LOCAL ROLE sgtca_upload_maintenance'));
    assert.ok(sql.indexOf('SET LOCAL ROLE sgtca_upload_maintenance') < sql.findIndex(v => v.includes('reivindicar_limpeza_upload')));
    assert.deepEqual(f.calls.find(call => call.sql.includes('concluir_limpeza_upload')).values, [id, possession, true]);
    assert.deepEqual(f.releases, [false, false]);
    assert.equal(await db().queue.claim(), null);
});

test('maintenance queue rejects unsafe login and uncertain transaction outcomes', async () => {
    for (const role of [{ rolsuper:true }, { rolcreatedb:true }, { rolcreaterole:true },
        { rolreplication:true }, { rolbypassrls:true }, { api_member:true },
        { owner_member:true }, { service_member:true }, { worker_member:true },
        { unexpected_role_member:true }, { public_create:true }, { database_create:true },
        { maintenance_member:false }, { original_role:false }, { distinct_login:false },
        { rolcanlogin:false }, { api_member:null }]) {
        const f = db({ role });
        await assert.rejects(f.queue.claim(), /upload_maintenance_principal_unsafe/);
        assert.ok(!f.calls.some(call => call.sql === 'BEGIN'));
        assert.deepEqual(f.releases, [true]);
    }
    const wrong = db({ identity:{ active:false, separate:true } });
    await assert.rejects(wrong.queue.claim(), /upload_maintenance_role_unavailable/);
    assert.equal(wrong.calls.at(-1).sql, 'ROLLBACK');
    const uncertain = db({ fail:sql => sql === 'COMMIT' });
    await assert.rejects(uncertain.queue.claim(), /synthetic_db_failure/);
    assert.equal(uncertain.calls.filter(call => call.sql.includes('reivindicar_limpeza_upload')).length, 1);
    assert.deepEqual(uncertain.releases, [true]);
});

test('maintenance queue refuses invalid attestation or ambiguous completion', async () => {
    const f = db();
    for (const completion of [{ id_requisicao:id, posse:possession, removido:false },
        { id_requisicao:id, posse:'invalid', removido:true },
        { id_requisicao:'invalid', posse:possession, removido:true }]) {
        await assert.rejects(f.queue.finish(completion), /upload_cleanup_completion_invalid/);
    }
    assert.equal(f.calls.length, 0);
    const ambiguous = db({ finishRows:[] });
    await assert.rejects(ambiguous.queue.finish({ id_requisicao:id, posse:possession, removido:true }),
        /upload_cleanup_completion_unconfirmed/);
});

function storageFixture(removeResponse, existsResponse) {
    if (arguments.length === 0) {
        removeResponse = { data:[], error:null };
        existsResponse = { data:false, error:null };
    }
    const calls = [];
    const client = { storage:{ from(bucket) {
        calls.push(['bucket', bucket]);
        return { async remove(paths) { calls.push(['remove', paths]); return removeResponse; },
            async exists(path) { calls.push(['exists', path]); return existsResponse; } };
    } } };
    return { storage:createDocumentReconciliationStorage(client), calls };
}

test('Storage removes one exact private key and confirms absence', async () => {
    const f = storageFixture();
    assert.equal(await f.storage.removeExact(key), true);
    assert.deepEqual(f.calls, [['bucket', 'documentos-tca'], ['remove', [key]], ['exists', key]]);
    for (const invalid of ['../secret', '/absolute', `${key}/other`, `${key}?x`,
        key.replace('original.pdf', 'derived.pdf'), '', null]) {
        await assert.rejects(f.storage.removeExact(invalid), /invalid_reconciliation_storage_key/);
    }
    assert.equal(f.calls.length, 3);
});

test('Storage ambiguity never attests deletion', async () => {
    for (const [removed, exists] of [[undefined, undefined], [{ data:null, error:null }, undefined],
        [{ data:[], error:new Error('failure') }, undefined],
        [{ data:[], error:null }, { data:true, error:null }],
        [{ data:[], error:null }, { data:false, error:new Error('failure') }],
        [{ data:[], error:null }, { data:null, error:null }]]) {
        await assert.rejects(storageFixture(removed, exists).storage.removeExact(key),
            /reconciliation_storage_(removal|absence)_unconfirmed/);
    }
});

test('manual runner finishes only after verified removal; absent or invalid claim never touches Storage', async () => {
    const calls = [];
    const queue = { async claim() { calls.push('claim'); return task; },
        async finish(payload) { calls.push(payload); } };
    const storage = { async removeExact(path) { calls.push(path); return true; } };
    assert.deepEqual(await reconcileOneExpiredUpload({ queue, storage }), { status:'removed', id_requisicao:id });
    assert.deepEqual(calls, ['claim', key, { id_requisicao:id, posse:possession, removido:true }]);
    calls.length = 0;
    assert.deepEqual(await reconcileOneExpiredUpload({ queue:{ ...queue, claim:async () => null }, storage }), { status:'idle' });
    assert.deepEqual(calls, []);
    for (const bad of [{ ...task, posse:null }, { ...task, chave_original:'../secret' },
        { ...task, id_requisicao:'invalid' }]) {
        await assert.rejects(reconcileOneExpiredUpload({ queue:{ ...queue, claim:async () => bad }, storage }),
            /invalid_reconciliation_claim/);
    }
    assert.deepEqual(calls, []);
});

test('manual runner leaves lease open on Storage failure or ambiguous response', async () => {
    let finished = false;
    const queue = { claim:async () => task, finish:async () => { finished = true; } };
    for (const storage of [{ removeExact:async () => false },
        { removeExact:async () => { throw new Error('storage_down'); } }]) {
        await assert.rejects(reconcileOneExpiredUpload({ queue, storage }));
    }
    assert.equal(finished, false);
});

test('real SDK shape: absent object ({data:false,error:StorageApiError 404}) is confirmed; 403/5xx/ambiguous errors are not', async () => {
    const present = realStorageClient({ objects:new Set([key]) });
    assert.equal(await createDocumentReconciliationStorage(present.client).removeExact(key), true);
    assert.equal(present.objects.has(key), false);
    const probe = await present.client.storage.from('documentos-tca').exists(key);
    assert.equal(probe.data, false);
    assert.equal(probe.error?.status, 404);
    for (const headStatus of [401, 403, 500, 503]) {
        const f = realStorageClient({ objects:new Set([key]), headStatus });
        await assert.rejects(createDocumentReconciliationStorage(f.client).removeExact(key));
    }
    for (const existsResponse of [{ data:false, error:{ message:'x' } }, { data:false, error:{ message:'x', status:500 } },
        { data:false, error:{ status:'404' } }, { data:true, error:{ status:404 } }, { data:null, error:{ status:404 } }]) {
        await assert.rejects(storageFixture({ data:[], error:null }, existsResponse).storage.removeExact(key),
            /reconciliation_storage_absence_unconfirmed/);
    }
});
