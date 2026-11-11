'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDocumentPreparationReconciliationPostgresQueue } = require('../src/infra/document-preparation-reconciliation-postgres');


const id = '123e4567-e89b-42d3-a456-426614174000';
const possession = '123e4567-e89b-42d3-a456-426614174001';
const key = '44444444-4444-4444-8444-444444444444/22222222-2222-4222-8222-222222222222/original.pdf';
const task = { id_tentativa:id, chave_original:key, posse:possession, posse_ate:'2026-09-28T20:00:00Z' };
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
        if (sql.includes('reivindicar_limpeza_tentativa')) return { rows:options.claimRows ?? [] };
        if (sql.includes('concluir_limpeza_tentativa')) return { rows:options.finishRows ?? [{ confirmado:1 }] };
        return { rows:[] };
    }, release(destroy) { releases.push(destroy); } }; } };
    return { queue:createDocumentPreparationReconciliationPostgresQueue({ pool }), calls, releases };
}

test('maintenance queue claims via transaction-local isolated role and parametrizes final attestation', async () => {
    const f = db({ claimRows:[task] });
    assert.deepEqual(await f.queue.claim(), task);
    await f.queue.finish({ id_tentativa:id, posse:possession, removido:true });
    const sql = f.calls.map(call => call.sql);
    assert.ok(sql.indexOf('BEGIN') < sql.indexOf('SET LOCAL ROLE sgtca_upload_maintenance'));
    assert.ok(sql.indexOf('SET LOCAL ROLE sgtca_upload_maintenance') < sql.findIndex(v => v.includes('reivindicar_limpeza_tentativa')));
    assert.deepEqual(f.calls.find(call => call.sql.includes('concluir_limpeza_tentativa')).values, [id, possession, true]);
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
    assert.equal(uncertain.calls.filter(call => call.sql.includes('reivindicar_limpeza_tentativa')).length, 1);
    assert.deepEqual(uncertain.releases, [true]);
});

test('maintenance queue refuses invalid attestation or ambiguous completion', async () => {
    const f = db();
    for (const completion of [{ id_tentativa:id, posse:possession, removido:false },
        { id_tentativa:id, posse:'invalid', removido:true },
        { id_tentativa:'invalid', posse:possession, removido:true }]) {
        await assert.rejects(f.queue.finish(completion), /upload_cleanup_completion_invalid/);
    }
    assert.equal(f.calls.length, 0);
    const ambiguous = db({ finishRows:[] });
    await assert.rejects(ambiguous.queue.finish({ id_tentativa:id, posse:possession, removido:true }),
        /upload_cleanup_completion_unconfirmed/);
});


