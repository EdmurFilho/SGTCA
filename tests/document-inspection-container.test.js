'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createDocumentInspectionContainer } = require('../src/infra/document-inspection-container');
const { inspectPdfFile } = require('../src/document-inspection');

const imageId = `sha256:${'a'.repeat(64)}`;
function info(timestamp = new Date().toISOString()) {
    return { schemaVersion: 1, qpdfVersion: '11.9.1', clamavVersion: '1.4.6', databaseVersion: 28000, databaseTimestamp: timestamp };
}
async function fixture(t, override = {}) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-container-'));
    await fs.chmod(root, 0o700);
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'document.pdf');
    await fs.writeFile(file, '%PDF-synthetic', { mode: 0o600 });
    const calls = [];
    const execute = async (executable, args, options) => {
        calls.push({ executable, args, options });
        if (override.execute) return override.execute(executable, args, options);
        if (args.includes('rm')) return { code: 0, stdout: '' };
        if (args.includes('ls')) return { code: 0, stdout: '' };
        if (args.includes('/usr/local/bin/sgtca-inspector-info')) return { code: 0, stdout: JSON.stringify(override.info || info()) };
        return override.result || { code: 0, stdout: '{}' };
    };
    const config = { dockerPath: path.resolve('docker'), imageId, tempRoot: root, platform: 'win32', execute, ...override.config };
    return { root, file, calls, runner: createDocumentInspectionContainer(config), config };
}
const qargs = (file) => ['--json=2', '--json-stream-data=none', '--json-key=qpdf', file];

test('requires immutable local image, local supported daemon and absolute executable', async (t) => {
    const f = await fixture(t);
    for (const patch of [{ imageId: 'clamav:latest' }, { imageId: `repo@${imageId}` }, { platform: 'darwin' },
        { maxDatabaseAgeHours: 49 }, { maxDatabaseAgeHours: 0 }, { dockerPath: 'docker' }]) {
        assert.throws(() => createDocumentInspectionContainer({ ...f.config, ...patch }), /invalid_container_configuration/);
    }
    assert.equal(f.runner.version, 'a'.repeat(64));
    assert.deepEqual(await f.runner.runCommand('qpdf', qargs(f.file)), { error: 'preflight_required' });
    assert.equal(f.calls.length, 0);
});

test('runs bounded isolated commands, no inherited Docker settings or credentials, exact file mount and cleanup', async (t) => {
    const f = await fixture(t);
    assert.equal((await f.runner.preflight()).schemaVersion, 1);
    assert.equal((await f.runner.runCommand('qpdf', qargs(f.file))).code, 0);
    assert.equal((await f.runner.runCommand('clamscan', ['--no-summary', '--infected', f.file])).code, 0);
    const runs = f.calls.filter((c) => c.args[2] === 'run');
    assert.equal(runs.length, 3);
    for (const c of f.calls) {
        assert.deepEqual(c.args.slice(0, 2), ['--host', 'npipe:////./pipe/docker_engine']);
        assert.equal(c.options.shell, false); assert.equal(c.options.windowsHide, true);
        assert.ok(Object.keys(c.options.env).every((key) => ['SystemRoot', 'WINDIR', 'LANG', 'LC_ALL'].includes(key)));
        assert.ok(c.options.timeoutMs <= 30000); assert.ok(c.options.maxOutputBytes <= 8 * 1024 * 1024);
        if (c.args[2] === 'rm' || c.args[2] === 'container') assert.equal(c.options.timeoutMs, 5000);
    }
    for (const c of runs) {
        for (const flag of ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
            '--user=65532:65532', '--pids-limit=64', '--memory=1536m', '--memory-swap=1536m', '--cpus=1', '--log-driver=none']) assert.ok(c.args.includes(flag));
        const name = c.args[c.args.indexOf('--name') + 1];
        assert.match(name, /^sgtca-inspection-[a-f0-9-]{36}$/);
        assert.ok(f.calls.some((call) => call.args[2] === 'rm' && call.args.includes(name)));
        assert.ok(f.calls.some((call) => call.args.includes(`name=^/${name}$`)));
    }
    assert.equal(runs[0].args.includes('--mount'), false);
    assert.equal(runs[1].args[runs[1].args.indexOf('--mount') + 1], `type=bind,source=${f.file},target=/input/document.pdf,readonly`);
    assert.ok(!runs[1].args.includes(f.file));
    assert.ok(runs[2].args.includes('--fail-if-cvd-older-than=1'));
    assert.ok(runs[2].args.includes('--alert-exceeds-max=yes'));
});

test('rejects stale, future, missing and unknown database evidence', async (t) => {
    for (const evidence of [info(new Date(Date.now() - 25 * 3600000).toISOString()), info(new Date(Date.now() + 60000).toISOString()),
        { ...info(), databaseVersion: 0 }, { ...info(), databaseTimestamp: undefined }, { ...info(), unknown: true }]) {
        const f = await fixture(t, { info: evidence });
        assert.ok((await f.runner.preflight()).error);
        assert.ok((await f.runner.runCommand('qpdf', qargs(f.file))).error);
        assert.equal(f.calls.filter((c) => c.args[2] === 'run').length, 1);
    }
});

test('preflight enforces reviewed stable ClamAV security floors and refuses unknown release branches', async (t) => {
    for (const clamavVersion of ['1.4.3', '1.4.5', '1.5.3', '1.3.9', '1.6.0', '2.0.0',
        '1.4.6-rc1', '1.5.4-beta', 'ClamAV 1.4.6', '1.4.06', '1.4', '', '1.4.9007199254740992', '1.4.6\n']) {
        const f = await fixture(t, { info: { ...info(), clamavVersion } });
        assert.deepEqual(await f.runner.preflight(), { error: 'invalid_inspector_evidence' }, clamavVersion);
        assert.deepEqual(await f.runner.runCommand('qpdf', qargs(f.file)), { error: 'preflight_required' });
        assert.equal(f.calls.filter((c) => c.args[2] === 'run').length, 1);
    }
    for (const clamavVersion of ['1.4.6', '1.4.7', '1.5.4', '1.5.5']) {
        const f = await fixture(t, { info: { ...info(), clamavVersion } });
        assert.equal((await f.runner.preflight()).clamavVersion, clamavVersion);
        assert.equal((await f.runner.runCommand('qpdf', qargs(f.file))).code, 0);
    }
});

test('expiration is rechecked before each tool and configured TTL is bounded', async (t) => {
    const f = await fixture(t, { config: { maxDatabaseAgeHours: 0.00001 } });
    await f.runner.preflight();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(await f.runner.runCommand('qpdf', qargs(f.file)), { error: 'preflight_required' });
    const other = await fixture(t, { config: { maxDatabaseAgeHours: 48 } });
    await other.runner.preflight(); await other.runner.runCommand('clamscan', ['--no-summary', '--infected', other.file]);
    assert.ok(other.calls.some((c) => c.args.includes('--fail-if-cvd-older-than=2')));
});

test('invalid paths, symlinks, directories and arbitrary command arguments cannot reach Docker', async (t) => {
    const f = await fixture(t); await f.runner.preflight();
    const before = f.calls.length;
    for (const file of [f.root, path.join(f.root, '..', 'outside.pdf'), path.join(f.root, 'a,b.pdf')]) {
        assert.ok((await f.runner.runCommand('qpdf', qargs(file))).error);
    }
    assert.ok((await f.runner.runCommand('/usr/bin/qpdf', qargs(f.file))).error);
    assert.ok((await f.runner.runCommand('qpdf', ['--help', f.file])).error);
    const link = path.join(f.root, 'link.pdf');
    try { await fs.symlink(f.file, link); assert.ok((await f.runner.runCommand('qpdf', qargs(link))).error); }
    catch (error) { if (error.code !== 'EPERM') throw error; }
    assert.equal(f.calls.length, before);
});

test('infrastructure errors are transient while qpdf invalid-document exit survives', async (t) => {
    for (const result of [{ error: 'timeout' }, { error: 'output_limit' }, { code: 125 }, { code: 126 }, { code: 127 },
        { code: 137 }, { code: 143 }, { code: null, signal: 'SIGKILL' }, { code: 0, signal: 'SIGTERM' }, { code: 255 }]) {
        const f = await fixture(t, { result }); await f.runner.preflight();
        assert.ok((await f.runner.runCommand('qpdf', qargs(f.file))).error);
        assert.equal(f.calls.at(-1).args[2], 'container');
    }
    const f = await fixture(t, { result: { code: 2, stdout: '' } }); await f.runner.preflight();
    assert.equal((await f.runner.runCommand('qpdf', qargs(f.file))).code, 2);
});

test('interrupted container scans stay transient through the real PDF inspector; document and malware statuses survive', async (t) => {
    const validQpdf = JSON.stringify({ qpdf: [{ jsonversion: 2 }, {}] });
    for (const [tool, toolResult, expectedOutcome, expectedReason] of [
        ['qpdf', { code: 137, stdout: '' }, 'transient', 'pdf_checker_failure'],
        ['qpdf', { code: 143, stdout: '' }, 'transient', 'pdf_checker_failure'],
        ['qpdf', { code: null, signal: 'SIGKILL', stdout: '' }, 'transient', 'pdf_checker_failure'],
        ['clamscan', { code: 137, stdout: '' }, 'transient', 'antivirus_failure'],
        ['clamscan', { code: 143, stdout: '' }, 'transient', 'antivirus_failure'],
        ['clamscan', { code: null, signal: 'SIGTERM', stdout: '' }, 'transient', 'antivirus_failure'],
        ['qpdf', { code: 2, stdout: '' }, 'rejected', 'invalid_pdf'],
        ['clamscan', { code: 1, stdout: '' }, 'rejected', 'malware']
    ]) {
        const f = await fixture(t, { execute: async (_, args) => {
            if (args[2] === 'rm' || args[2] === 'container') return { code: 0, stdout: '' };
            if (args.includes('/usr/local/bin/sgtca-inspector-info')) return { code: 0, stdout: JSON.stringify(info()) };
            if (args.includes(`/usr/bin/${tool}`)) return toolResult;
            return { code: 0, stdout: validQpdf };
        } });
        assert.equal((await f.runner.preflight()).schemaVersion, 1);
        const expectedSha256 = createHash('sha256').update(await fs.readFile(f.file)).digest('hex');
        const result = await inspectPdfFile({ filePath: f.file, expectedSha256,
            pdfCheckerPath: 'qpdf', clamavPath: 'clamscan', runCommand: f.runner.runCommand });
        assert.equal(result.outcome, expectedOutcome, `${tool} ${JSON.stringify(toolResult)}`);
        assert.equal(result.reason, expectedReason);
        const lastRun = f.calls.findLastIndex((c) => c.args[2] === 'run');
        assert.equal(f.calls[lastRun + 1].args[2], 'rm');
        assert.equal(f.calls[lastRun + 2].args[2], 'container');
    }
});

test('cleanup failures and unconfirmed absence fail closed, including rm exit 1', async (t) => {
    for (const failure of ['rm', 'ls', 'present']) {
        const f = await fixture(t, { execute: async (_, args) => {
            if (args[2] === 'rm') return { code: failure === 'rm' ? 1 : 0, stdout: '' };
            if (args[2] === 'container') return { code: failure === 'ls' ? 1 : 0, stdout: failure === 'present' ? 'container' : '' };
            return { code: 0, stdout: JSON.stringify(info()) };
        } });
        assert.ok((await f.runner.preflight()).error);
        assert.equal(f.calls.at(-2).args[2], 'rm');
        assert.equal(f.calls.at(-1).args[2], 'container');
    }
});

test('cleanup timeout or exception still checks absence and overrides successful scan without leaking details', async (t) => {
    for (const failure of ['rm-timeout', 'rm-throw', 'ls-timeout', 'ls-throw']) {
        let scanning = false;
        const f = await fixture(t, { execute: async (_, args) => {
            if (args[2] === 'rm' || args[2] === 'container') {
                const stage = args[2] === 'rm' ? 'rm' : 'ls';
                if (scanning && failure === `${stage}-timeout`) return { error: 'timeout', stdout: 'private detail' };
                if (scanning && failure === `${stage}-throw`) throw new Error('private detail');
                return { code: 0, stdout: '' };
            }
            if (args.includes('/usr/local/bin/sgtca-inspector-info')) return { code: 0, stdout: JSON.stringify(info()) };
            return { code: 0, stdout: '{}' };
        } });
        assert.equal((await f.runner.preflight()).schemaVersion, 1);
        scanning = true;
        assert.deepEqual(await f.runner.runCommand('qpdf', qargs(f.file), { timeoutMs: 120000 }),
            { error: 'container_cleanup_failure' });
        assert.equal(f.calls.at(-3).args[2], 'run');
        assert.equal(f.calls.at(-3).options.timeoutMs, 30000);
        assert.equal(f.calls.at(-2).args[2], 'rm');
        assert.equal(f.calls.at(-2).options.timeoutMs, 5000);
        assert.equal(f.calls.at(-1).args[2], 'container');
        assert.equal(f.calls.at(-1).options.timeoutMs, 5000);
    }
});

test('missing Docker or absent image cannot pass preflight or fall back to host', async (t) => {
    for (const result of [{ error: 'spawn' }, { code: 125, stdout: '' }]) {
        const f = await fixture(t, { execute: async () => result });
        assert.ok((await f.runner.preflight()).error);
        assert.ok(f.calls.every((c) => c.executable === f.config.dockerPath));
    }
    const f = await fixture(t);
    const realRunner = createDocumentInspectionContainer({ ...f.config, execute: undefined,
        dockerPath: path.join(f.root, 'nonexistent-docker-executable') });
    assert.ok((await realRunner.preflight()).error);
});

test('Linux refuses shared temporary ancestors and restores file mode after scanner failure', { skip: process.platform !== 'linux' }, async (t) => {
    const f = await fixture(t, { config: { platform: 'linux' }, result: { error: 'timeout' } });
    await f.runner.preflight();
    assert.ok((await f.runner.runCommand('qpdf', qargs(f.file))).error);
    assert.equal((await fs.stat(f.file)).mode & 0o777, 0o600);
    await fs.chmod(f.root, 0o755);
    const before = f.calls.length;
    assert.ok((await f.runner.runCommand('qpdf', qargs(f.file))).error);
    assert.equal(f.calls.length, before);
    assert.deepEqual(f.calls[0].args.slice(0, 2), ['--host', 'unix:///var/run/docker.sock']);
});

// Bloqueio durável: mesmo padrão do adaptador de conversão.
const { createProcessingBlockStore } = require('../src/infra/document-processing-block');
const blockDir = (root) => path.join(root, '.sgtca-blocks');

test('inconclusive cleanup blocks a new adapter on the same tempRoot with zero docker commands', async (t) => {
    const f = await fixture(t, { execute: async (_e, args) => (args.includes('ls') ? { code: 0, stdout: 'still-present\n' } : { code: 0, stdout: JSON.stringify(info()) }) });
    assert.ok((await f.runner.preflight()).error);
    const entries = await fs.readdir(blockDir(f.root));
    assert.deepEqual(entries.map((n) => n.split('.').pop()).sort(), ['blocked', 'pending']);
    assert.ok(entries.every((n) => /^sgtca-inspection-/.test(n)));
    assert.equal((await f.runner.preflight()).error, 'inspector_blocked');
    const calls = [];
    const second = createDocumentInspectionContainer({ ...f.config, execute: async (...a) => { calls.push(a); return { code: 0, stdout: '' }; } });
    assert.deepEqual(await second.preflight(), { error: 'inspector_blocked' });
    assert.deepEqual(await second.runCommand('qpdf', qargs(f.file)), { error: 'inspector_blocked' });
    assert.equal(calls.length, 0);
});

test('failed rm exit and failed blocked-marker write keep pending and in-memory block', async (t) => {
    const real = (root) => createProcessingBlockStore({ tempRoot: root, platform: process.platform });
    const f = await fixture(t, { execute: async (_e, args) => (args.includes('rm') ? { code: 1, stdout: '' } : args.includes('ls') ? { code: 0, stdout: '' } : { code: 0, stdout: JSON.stringify(info()) }) });
    f.runner = createDocumentInspectionContainer({ ...f.config, blockStore: { ...real(f.root), markUncertain: async () => false } });
    assert.equal((await f.runner.preflight()).error, 'container_preflight_failure');
    assert.deepEqual((await fs.readdir(blockDir(f.root))).map((n) => n.split('.').pop()), ['pending']);
    assert.equal((await f.runner.preflight()).error, 'inspector_blocked');
    assert.equal((await createDocumentInspectionContainer(f.config).preflight()).error, 'inspector_blocked');
});

test('pending marker failure never starts a container; success leaves no marker', async (t) => {
    const f = await fixture(t);
    const stub = { assertClear: async () => {}, begin: async () => { throw Error('disk'); }, confirmClean: async () => {}, markUncertain: async () => true };
    const blocked = createDocumentInspectionContainer({ ...f.config, blockStore: stub });
    assert.deepEqual(await blocked.preflight(), { error: 'inspector_block_store_failure' });
    assert.equal(f.calls.length, 0);
    // runCommand: begin falha após preflight bem-sucedido
    let fail = false;
    const real = createProcessingBlockStore({ tempRoot: f.root, platform: process.platform });
    const toggled = createDocumentInspectionContainer({ ...f.config, blockStore: { ...real, begin: async (...a) => { if (fail) throw Error('disk'); return real.begin(...a); } } });
    assert.equal((await toggled.preflight()).schemaVersion, 1);
    const before = f.calls.filter((c) => c.args[2] === 'run').length;
    fail = true;
    assert.deepEqual(await toggled.runCommand('qpdf', qargs(f.file)), { error: 'inspector_block_store_failure' });
    assert.equal(f.calls.filter((c) => c.args[2] === 'run').length, before);
    // sucesso normal não deixa marcador
    const ok = await fixture(t);
    await ok.runner.preflight(); await ok.runner.runCommand('qpdf', qargs(ok.file));
    assert.equal((await fs.readdir(ok.root)).some((n) => n.startsWith('.sgtca-blocks')), false);
});

test('pre-existing marker, including an invalid one, refuses preflight and runCommand with zero commands', async (t) => {
    const f = await fixture(t);
    await createProcessingBlockStore({ tempRoot: f.root, platform: process.platform })
        .begin('sgtca-inspection-11111111-1111-4111-8111-111111111111', 'inspecao_pdf');
    assert.equal((await f.runner.preflight()).error, 'inspector_blocked');
    assert.equal((await f.runner.runCommand('qpdf', qargs(f.file))).error, 'inspector_blocked');
    assert.equal(f.calls.length, 0);
});
