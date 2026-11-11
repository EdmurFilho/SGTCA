'use strict';
// Standalone load assay: existing synthetic localhost database only; never applies migrations.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const campaignLoad = require('./campaign-load.cjs');
const root = resolve(__dirname, '../..');
const output = join(__dirname, 'last-campaign-load.json');
const argv = process.argv.slice(2);
const report = {
    date: new Date().toISOString(), ok: false, database: null,
    endpoint: '127.0.0.1:55432', baseline: null, results: [], stats: null,
    limits: ['200 gateway calls use a pool of at most 10 connections.',
        'No HTTP, real Auth/Storage, CPU or memory measurements.',
        'Synthetic fixtures are preserved; temporary login is disabled with password removed.'],
};
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
Object.assign(childEnv, {
    PGPASSFILE: join(root, '.local-postgres/pgpass.conf'), PGCLIENTENCODING: 'UTF8',
    PGOPTIONS: '-c statement_timeout=15000 -c lock_timeout=10000', LC_ALL: 'C',
});
let database;
function adminQuery(sql) {
    const result = spawnSync(join(root, '.local-postgres/runtime/pgsql/bin/psql.exe'), [
        '-X', '-w', '-q', '-A', '-t', '-h', '127.0.0.1', '-p', '55432',
        '-U', 'sgtca_local', '-d', database, '-v', 'ON_ERROR_STOP=1',
    ], { env: childEnv, input: sql, encoding: 'utf8', windowsHide: true, timeout: 20000 });
    // Never propagate raw SQL/psql diagnostics: the fixture contains a temporary password.
    if (result.error || result.status !== 0) {
        const error = new Error('LOCAL_PSQL_FAILED');
        error.code = result.error?.code || `EXIT_${result.status ?? 'UNKNOWN'}`;
        throw error;
    }
    return result.stdout.trim();
}
async function test(name, fn) {
    const start = performance.now();
    try {
        await fn();
        report.results.push({ name, ok: true, durationMs: Number((performance.now() - start).toFixed(2)) });
    } catch (error) {
        report.results.push({ name, ok: false, durationMs: Number((performance.now() - start).toFixed(2)),
            error: error.code || 'ASSAY_FAILED' });
        throw error;
    }
}
async function main() {
    assert.deepEqual(argv.slice(0, 1), ['--database']);
    assert.equal(argv.length, 2);
    assert.match(argv[1], /^sgtca_test_[0-9a-f]{16}$/);
    database = argv[1]; report.database = database;
    const identity = JSON.parse(adminQuery(`SELECT json_build_object(
      'database',current_database(),'sessionUser',session_user,'currentUser',current_user,
      'serverAddress',host(inet_server_addr()),'serverPort',inet_server_port(),
      'version',current_setting('server_version'));`));
    assert.equal(identity.database, database);
    assert.equal(identity.sessionUser, 'sgtca_local');
    assert.equal(identity.currentUser, 'sgtca_local');
    assert.equal(identity.serverAddress, '127.0.0.1');
    assert.equal(identity.serverPort, 55432);
    report.identity = identity;
    const dir = join(root, 'database/migrations');
    const sources = readdirSync(dir).filter(file => /^\d{12}_.*\.sql$/.test(file)).sort()
        .map(file => ({ file, sha256: createHash('sha256').update(readFileSync(join(dir, file))).digest('hex') }));
    assert.ok(sources.length >= 32);
    const ledger = JSON.parse(adminQuery(`SELECT COALESCE(json_agg(json_build_object(
      'file',arquivo,'sha256',sha256) ORDER BY arquivo),'[]'::json)
      FROM local_homologacao.migracoes_aplicadas;`));
    assert.ok(ledger.length >= 32 && ledger.length <= sources.length);
    assert.deepEqual(ledger, sources.slice(0, ledger.length));
    report.baseline = { verified: true, count: ledger.length, migrations: ledger, unappliedFiles: sources.slice(ledger.length).map(source => source.file) };
    const started = performance.now();
    report.stats = await campaignLoad({ adminQuery, database, host: '127.0.0.1', port: 55432, test });
    report.moduleTotalMs = Number((performance.now() - started).toFixed(2));
    assert.equal(report.stats.attempts, 200);
    assert.equal(report.stats.successes, 5);
    assert.equal(report.stats.conflicts.vagasEsgotadas + report.stats.conflicts.autorizacaoOcupada, 195);
    report.ok = true;
}
main().catch(error => {
    report.failure = { code: error.code || 'LOCAL_LOAD_FAILED' };
    process.exitCode = 1;
}).finally(() => {
    try { writeFileSync(output, JSON.stringify(report, null, 2) + '\n'); }
    catch { process.exitCode = 1; console.error('REPORT_WRITE_FAILED'); return; }
    console.log(JSON.stringify({ ok: report.ok, database: report.database, baseline: report.baseline?.count,
        stats: report.stats, moduleTotalMs: report.moduleTotalMs, failure: report.failure }));
});


