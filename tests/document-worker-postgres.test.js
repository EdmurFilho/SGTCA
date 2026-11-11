'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDocumentWorkerPostgresQueue } = require('../src/infra/document-worker-postgres');

const id = '123e4567-e89b-42d3-a456-426614174000';
const possession = '123e4567-e89b-42d3-a456-426614174001';
const digest = 'a'.repeat(64);
const principal = { rolcanlogin:true, rolsuper:false, rolcreatedb:false, rolcreaterole:false,
    rolreplication:false, rolbypassrls:false, original_role:true, distinct_login:true,
    worker_member:true, api_member:false, owner_member:false, service_member:false,
    unexpected_role_member:false, public_create:false, database_create:false };

function fixture(options = {}) {
    const calls = [], releases = [];
    const pool = { async connect() {
        if (options.connectError) throw options.connectError;
        return { async query(sql, values) {
            calls.push({ sql, values });
            if (options.fail?.(sql)) throw new Error('synthetic_db_failure');
            if (sql.includes('FROM pg_catalog.pg_roles')) return { rows: options.principalRows ?? [{ ...principal, ...options.role }] };
            if (sql.includes("current_user = 'sgtca_document_worker'")) return { rows: [options.identity ?? { active:true, separate:true }] };
            if (sql.includes('reivindicar_inspecao_documento')) return { rows: options.claimRows ?? [] };
            if (sql.includes('reservar_conversao_documento')) return { rows:options.reserveRows ?? [] };
            if (sql.includes('concluir_conversao_documento')) return { rows:options.conversionRows ?? [] };
            if (sql.includes('consultar_resultado_conversao')) return { rows:options.queryRows ?? [] };
            if (sql.includes('concluir_inspecao_documento')) return { rows: options.finishRows ?? [{ resultado:values[2] }] };
            return { rows:[] };
        }, release(destroy) { releases.push(destroy); } };
    } };
    return { queue:createDocumentWorkerPostgresQueue({ pool }), calls, releases };
}

test('worker claims one task only after checking isolated login and transaction-local role', async () => {
    const task = { id_tarefa:id, posse:possession };
    const f = fixture({ claimRows:[task] });
    assert.deepEqual(await f.queue.claim(), task);
    const commands = f.calls.map(call => call.sql);
    assert.ok(commands.indexOf('BEGIN') < commands.indexOf('SET LOCAL ROLE sgtca_document_worker'));
    assert.ok(commands.indexOf('SET LOCAL ROLE sgtca_document_worker')
        < commands.findIndex(sql => sql.includes('reivindicar_inspecao_documento')));
    assert.equal(commands.at(-1), 'COMMIT');
    assert.deepEqual(f.releases, [false]);
    assert.equal(await fixture().queue.claim(), null);
});

test('worker rejects broad privileges, API membership, missing or ambiguous principal before claiming', async () => {
    for (const role of [{ api_member:true }, { owner_member:true }, { service_member:true },
        { unexpected_role_member:true }, { rolsuper:true }, { rolbypassrls:true },
        { rolcreatedb:true }, { rolcreaterole:true }, { rolreplication:true },
        { public_create:true }, { database_create:true }, { worker_member:false },
        { original_role:false }, { distinct_login:false }, { rolcanlogin:false },
        { api_member:null }]) {
        const f = fixture({ role });
        await assert.rejects(f.queue.claim(), /document_worker_principal_unsafe/);
        assert.ok(!f.calls.some(call => call.sql === 'BEGIN'));
        assert.deepEqual(f.releases, [true]);
    }
    for (const principalRows of [[], [principal, principal]]) {
        const f = fixture({ principalRows });
        await assert.rejects(f.queue.claim(), /document_worker_principal_unsafe/);
    }
});

test('worker verifies SET ROLE effect, rolls back failures, and never retries an uncertain commit', async () => {
    const wrong = fixture({ identity:{ active:false, separate:true } });
    await assert.rejects(wrong.queue.claim(), /document_worker_role_unavailable/);
    assert.equal(wrong.calls.at(-1).sql, 'ROLLBACK');
    assert.ok(!wrong.calls.some(call => call.sql.includes('reivindicar_inspecao_documento')));

    const failed = fixture({ fail:sql => sql.includes('reivindicar_inspecao_documento') });
    await assert.rejects(failed.queue.claim(), /synthetic_db_failure/);
    assert.equal(failed.calls.at(-1).sql, 'ROLLBACK');

    const uncertain = fixture({ fail:sql => sql === 'COMMIT' });
    await assert.rejects(uncertain.queue.claim(), /synthetic_db_failure/);
    assert.equal(uncertain.calls.filter(call => call.sql.includes('reivindicar_inspecao_documento')).length, 1);
    assert.deepEqual(uncertain.releases, [true]);
});

test('worker sends only validated completion through parameterized RPC', async () => {
    const f = fixture();
    const completion = { id_tarefa:id, posse:possession, resultado:'limpo', sha256_observado:digest,
        ferramenta:'sgtca-pdf-inspection', versao_ferramenta:'qpdf-1',
        evidencia:{ estrutura_pdf:true, antimalware:'limpo' } };
    assert.equal(await f.queue.finish(completion), 'limpo');
    const call = f.calls.find(item => item.sql.includes('concluir_inspecao_documento'));
    assert.deepEqual(call.values, [id, possession, 'limpo', digest,
        'sgtca-pdf-inspection', 'qpdf-1', JSON.stringify(completion.evidencia)]);
    assert.equal(f.calls.at(-1).sql, 'COMMIT');
});

test('worker rejects malformed completion without acquiring a connection and refuses mismatched confirmation', async () => {
    const f = fixture();
    const valid = { id_tarefa:id, posse:possession, resultado:'falha_transitoria',
        sha256_observado:null, ferramenta:'sgtca-pdf-inspection', versao_ferramenta:'unavailable',
        evidencia:{ motivo:'scanner_indisponivel' } };
    for (const bad of [{ ...valid, id_tarefa:'bad' }, { ...valid, resultado:'limpo' },
        { ...valid, evidencia:{ motivo:'unknown' } }, { ...valid, evidencia:{ motivo:'timeout', secret:'x' } },
        { ...valid, ferramenta:'x;DROP TABLE users' }, { ...valid, sha256_observado:'bad' }]) {
        await assert.rejects(f.queue.finish(bad), /document_worker_completion_invalid/);
    }
    assert.equal(f.calls.length, 0);
    const mismatch = fixture({ finishRows:[{ resultado:'rejeitado' }] });
    await assert.rejects(mismatch.queue.finish(valid), /document_worker_completion_unconfirmed/);
});

test('claim uses the v3 RPC (type, size and execution deadline) and nothing older', async () => {
    const f = fixture({ claimRows:[{ id_tarefa:id, posse:possession }] });
    await f.queue.claim();
    const sql = f.calls.find(call => call.sql.includes('reivindicar_inspecao_documento')).sql;
    assert.match(sql, /reivindicar_inspecao_documento_v3\(\$1::boolean\)/);
    assert.deepEqual(f.calls.find(call => call.sql.includes('reivindicar_inspecao_documento')).values, [false]);
    const docx = fixture({ claimRows:[{ id_tarefa:id }] });
    await docx.queue.claim({ aceitaDocx:true });
    assert.deepEqual(docx.calls.find(call => call.sql.includes('reivindicar_inspecao_documento')).values, [true]);
    for (const bad of [null, 'true', 1]) {
        await assert.rejects(fixture().queue.claim({ aceitaDocx:bad }), /document_worker_claim_invalid/);
    }
});

test('conclusion statement timeout follows the caller bound (never above 10s, never below 1s)', async () => {
    const f = fixture({ conversionRows:[{ resultado:{ id_execucao:execution, resultado:'rejeitado' } }] });
    const failure = { ...cleanCompletion, resultado:'rejeitado', sha256_pdf:null, tamanho_pdf:null, paginas_pdf:null,
        evidencia:{ motivo:'conteudo_ativo' } };
    await f.queue.finishConversion(failure, { timeoutMs: 2500 });
    await f.queue.finishConversion(failure, { timeoutMs: 999999 });
    await f.queue.finishConversion(failure, { timeoutMs: 10 });
    const settings = f.calls.filter(call => call.sql.includes("set_config('statement_timeout'")).map(call => /'statement_timeout', '(\d+)'/.exec(call.sql)[1]);
    assert.deepEqual(settings, ['2500', '10000', '1000']);
});

const execution = '123e4567-e89b-42d3-a456-426614174002';
const cleanEvidence = { original_antimalware:'limpo', ooxml_valido:true, pdf_estrutura:true, pdf_antimalware:'limpo',
    imagem_sha256:'c'.repeat(64), libreoffice:'LibreOffice 24.2', qpdf:'qpdf 11.9', clamav:'1.5.4', base_versao:27000,
    base_em:'2026-11-02T10:00:00Z' };
const cleanCompletion = { id_tarefa:id, posse:possession, id_execucao:execution, resultado:'limpo',
    sha256_original_observado:digest, sha256_pdf:'b'.repeat(64), tamanho_pdf:4096, paginas_pdf:3, evidencia:cleanEvidence };

test('conversion reservation, conclusion and query call only the exact worker RPCs with typed parameters', async () => {
    const reserved = { id_execucao:execution };
    const f = fixture({ reserveRows:[reserved], conversionRows:[{ resultado:{ id_execucao:execution, resultado:'limpo', replay:false } }],
        queryRows:[{ resultado:{ id_execucao:execution, situacao:'concluida', resultado:'limpo' } }] });
    assert.deepEqual(await f.queue.reserveConversion({ id_tarefa:id, posse:possession }), reserved);
    assert.equal((await f.queue.finishConversion(cleanCompletion)).resultado, 'limpo');
    assert.equal((await f.queue.queryConversion({ id_tarefa:id, posse:possession, id_execucao:execution })).situacao, 'concluida');
    const conclude = f.calls.find(call => call.sql.includes('concluir_conversao_documento'));
    assert.deepEqual(conclude.values, [id, possession, execution, 'limpo', digest, 'b'.repeat(64), 4096, 3, JSON.stringify(cleanEvidence)]);
    assert.ok(f.calls.every(call => !call.sql.includes('concluir_inspecao_documento')));
    assert.equal(f.calls.filter(call => call.sql === 'SET LOCAL ROLE sgtca_document_worker').length, 3);
});

test('conversion completion is validated like the SQL contract before any connection is used', async () => {
    const f = fixture();
    const failure = { ...cleanCompletion, resultado:'rejeitado', sha256_pdf:null, tamanho_pdf:null, paginas_pdf:null,
        evidencia:{ motivo:'conteudo_ativo' } };
    for (const bad of [{ ...cleanCompletion, evidencia:{ ...cleanEvidence, extra:1 } },
        { ...cleanCompletion, evidencia:{ ...cleanEvidence, pdf_antimalware:'sujo' } },
        { ...cleanCompletion, evidencia:{ ...cleanEvidence, imagem_sha256:'X' } },
        { ...cleanCompletion, evidencia:{ ...cleanEvidence, base_em:'2026-11-02 10:00' } },
        { ...cleanCompletion, sha256_pdf:null }, { ...cleanCompletion, tamanho_pdf:15728641 }, { ...cleanCompletion, paginas_pdf:301 },
        { ...cleanCompletion, sha256_original_observado:null },
        { ...failure, evidencia:{ motivo:'timeout' } }, { ...failure, sha256_pdf:'b'.repeat(64) },
        { ...failure, resultado:'falha_transitoria', evidencia:{ motivo:'malware' } },
        { ...failure, evidencia:{ motivo:'hash_divergente' }, sha256_original_observado:null },
        { ...failure, evidencia:{ motivo:'conteudo_ativo', texto:'x' } }, { ...failure, id_execucao:'bad' }]) {
        await assert.rejects(f.queue.finishConversion(bad), /document_worker_conversion_completion_invalid/);
    }
    assert.equal(f.calls.length, 0);
    await assert.rejects(f.queue.reserveConversion({ id_tarefa:'bad', posse:possession }), /document_worker_reservation_invalid/);
    await assert.rejects(f.queue.queryConversion({ id_tarefa:id, posse:possession, id_execucao:'bad' }), /document_worker_conversion_query_invalid/);
    const ok = fixture({ conversionRows:[{ resultado:{ id_execucao:execution, resultado:'rejeitado' } }] });
    assert.equal((await ok.queue.finishConversion(failure)).resultado, 'rejeitado');
    const mismatch = fixture({ conversionRows:[{ resultado:{ id_execucao:execution, resultado:'limpo' } }] });
    await assert.rejects(mismatch.queue.finishConversion(failure), /document_worker_conversion_unconfirmed/);
    const unknown = fixture({ queryRows:[{ resultado:{ id_execucao:execution, situacao:'talvez' } }] });
    await assert.rejects(unknown.queue.queryConversion({ id_tarefa:id, posse:possession, id_execucao:execution }), /query_unconfirmed/);
});
