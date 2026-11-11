'use strict';

// Manual Windows-only real Docker exercise. No dotenv, remote services or host test-signature files.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createDocumentInspectionContainer } = require('../src/infra/document-inspection-container');
const { secureTestTempRoot } = require('../tests/helpers/document-worker-private-temp');

const dockerPath = 'C:/Users/marci/AppData/Local/Programs/DockerDesktop/resources/bin/docker.exe';
const host = 'npipe:////./pipe/docker_engine';
// Pinned to the image the verification just built (verificar-windows passes its id); a rebuilt image (new ClamAV daily
// database) has a new id, so a hard-coded hash went stale on 05/11/2026.
const expectedImage = process.env.SGTCA_EXPECTED_INSPECTOR_IMAGE || '';
const sourceUrl = 'https://www.eicar.org/download-anti-malware-testfile/';
const env = Object.fromEntries(['SystemRoot', 'WINDIR'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
env.LANG = 'C'; env.LC_ALL = 'C';
const report = { scope: 'local-real-scanner-and-disposable-container-recovery', startedAt: new Date().toISOString(),
    expectedImage, sourceUrl, checks: {}, limitations: [
        'EICAR is an official harmless antivirus test, generated only inside container tmpfs; this is not PDF pipeline detection evidence.',
        'Sleep/OOM are real container faults injected at the executor boundary; production scanner code and limits are unchanged.',
        'No Auth, Storage, queue lease recovery, Linux host, or resistance to container escape is certified.'
    ] };
const owned = new Set();
let root;

// Never propagate dependency output/errors to the report. Keep argv separate from executable, no shell.
function execute(executable, args, options) {
    return new Promise(resolve => execFile(executable, args, { env: options.env || env, shell: false, windowsHide: true,
        timeout: options.timeoutMs || 30000, maxBuffer: options.maxOutputBytes || 65536 }, (error, stdout) => {
        if (!error) resolve({ code: 0, stdout });
        else if (error.killed) resolve({ error: 'timeout' });
        else if (typeof error.code === 'number') resolve({ code: error.code, stdout });
        else resolve({ error: 'engine_or_execution_unavailable' });
    }));
}
async function docker(args, timeoutMs = 30000) {
    return execute(dockerPath, ['--host', host, ...args], { timeoutMs, env });
}
async function checked(args) {
    const result = await docker(args);
    assert.equal(result.error, undefined, 'docker_operation_unavailable');
    assert.equal(result.code, 0, 'docker_operation_failed');
    return result.stdout.trim();
}
async function absent(name) {
    return !(await checked(['container', 'ls', '--all', '--filter', 'name=^/' + name + '$', '--format', '{{.Names}}']));
}
async function remove(name) {
    const removal = await docker(['rm', '-f', name], 5000);
    const missing = await absent(name);
    assert.equal(removal.code, 0, 'container_removal_failed');
    assert.equal(missing, true, 'container_remains');
    owned.delete(name);
}
function isolatedArgs(name, entrypoint, program) {
    return ['run', '--name', name, '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
        '--security-opt=no-new-privileges', '--user=65532:65532', '--pids-limit=64',
        '--memory=1536m', '--memory-swap=1536m', '--cpus=1',
        '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m', '--log-driver=none', '--workdir=/tmp',
        '--entrypoint', entrypoint, expectedImage, ...program];
}
async function state(name) {
    return JSON.parse(await checked(['inspect', name, '--format', '{{json .State}}']));
}
async function officialDetection() {
    const name = 'sgtca-recovery-' + randomUUID(); owned.add(name);
    // Decimal codepoints of the official 68 ASCII characters. They are never decoded on Windows.
    // Python creates the file only in isolated tmpfs, invokes clamscan, deletes it, and emits metadata.
    const codes = [88,53,79,33,80,37,64,65,80,91,52,92,80,90,88,53,52,40,80,94,41,55,67,67,41,55,125,36,
        69,73,67,65,82,45,83,84,65,78,68,65,82,68,45,65,78,84,73,86,73,82,85,83,45,84,69,83,84,45,
        70,73,76,69,33,36,72,43,72,42];
    const script = 'import pathlib,subprocess,json\np=pathlib.Path("/tmp/official-av-test")\n'
        + 'b=bytes(' + JSON.stringify(codes) + ')\nassert len(b)==68\np.write_bytes(b)\n'
        + 'try:\n r=subprocess.run(["/usr/bin/clamscan","--no-summary","--infected","--fail-if-cvd-older-than=1",str(p)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=25)\n'
        + 'finally:\n p.unlink(missing_ok=True)\n'
        + 'print(json.dumps({"testBytes":68,"scannerExit":r.returncode,"tmpfsFileRemoved":not p.exists()}))\n';
    try {
        const result = await docker(isolatedArgs(name, '/usr/bin/python3', ['-c', script]));
        assert.equal(result.code, 0, 'official_test_command_failed');
        const metadata = JSON.parse(result.stdout);
        assert.deepEqual(metadata, { testBytes: 68, scannerExit: 1, tmpfsFileRemoved: true });
        const config = JSON.parse(await checked(['inspect', name, '--format', '{{json .}}']));
        assert.equal(config.Config.User, '65532:65532');
        assert.equal(config.HostConfig.NetworkMode, 'none');
        assert.equal(config.HostConfig.ReadonlyRootfs, true);
        assert.equal(config.HostConfig.Memory, 1536 * 1024 * 1024);
        assert.equal(config.HostConfig.MemorySwap, 1536 * 1024 * 1024);
        assert.equal(config.HostConfig.NanoCpus, 1000000000);
        assert.equal(config.HostConfig.PidsLimit, 64);
        assert.deepEqual(config.HostConfig.CapDrop, ['ALL']);
        assert.ok(config.HostConfig.SecurityOpt.includes('no-new-privileges'));
        assert.equal(config.HostConfig.LogConfig.Type, 'none');
        assert.ok(Object.values(config.HostConfig.Tmpfs).some(v => v.includes('noexec') && v.includes('size=64m')));
        assert.equal(config.Mounts.some(m => m.Type === 'bind'), false);
        report.checks.officialStandaloneDetection = { ...metadata, isolationConfigurationVerified: true };
    } finally { await remove(name); }
    report.checks.officialStandaloneDetection.containerRemoved = true;
}
async function adapterFault(mode, file) {
    const evidence = {};
    const faultExecute = async (executable, originalArgs, options) => {
        const args = [...originalArgs];
        const nameIndex = args.indexOf('--name');
        const entrypointIndex = args.indexOf('--entrypoint');
        const name = nameIndex >= 0 ? args[nameIndex + 1] : null;
        const scanner = entrypointIndex >= 0 && args[entrypointIndex + 1] === '/usr/bin/clamscan';
        if (name) owned.add(name);
        if (scanner) {
            args[entrypointIndex + 1] = '/usr/bin/python3';
            args.splice(entrypointIndex + 3, Infinity, '-c', mode === 'timeout'
                ? 'import time; time.sleep(60)'
                : 'import time\na=[]\nwhile True:\n a.append(bytearray(32*1024*1024))\n time.sleep(0.01)\n');
        }
        const result = await execute(executable, args, scanner && mode === 'timeout' ? { ...options, timeoutMs: 1200 } : options);
        if (scanner) {
            const actual = await state(name);
            evidence.processResult = result.error || result.code;
            evidence.runningAfterClientTimeout = actual.Running;
            evidence.oomKilled = actual.OOMKilled;
            evidence.containerExit = actual.ExitCode;
            evidence.name = name;
        }
        return result;
    };
    const runner = createDocumentInspectionContainer({ dockerPath, imageId: expectedImage, tempRoot: root, execute: faultExecute });
    const preflight = await runner.preflight();
    assert.equal(preflight.schemaVersion, 1, 'fresh_preflight_required');
    const result = await runner.runCommand('clamscan', ['--no-summary', '--infected', file], { timeoutMs: 30000 });
    if (mode === 'timeout') {
        assert.deepEqual(result, { error: 'timeout' });
        assert.equal(evidence.processResult, 'timeout');
        assert.equal(evidence.runningAfterClientTimeout, true);
    } else {
        assert.deepEqual(result, { error: 'container_failure' });
        assert.equal(evidence.oomKilled, true);
        assert.equal(evidence.containerExit, 137);
        assert.equal(evidence.processResult, 137);
    }
    assert.equal(await absent(evidence.name), true, 'adapter_cleanup_failed');
    owned.delete(evidence.name);
    report.checks[mode] = { classifiedAs: result.error, processResult: evidence.processResult,
        runningAfterClientTimeout: evidence.runningAfterClientTimeout, oomKilled: evidence.oomKilled,
        containerExit: evidence.containerExit, containerRemoved: true };
}
async function main() {
    assert.equal(process.platform, 'win32', 'windows_harness_only');
    await fs.access(dockerPath);
    report.stage = 'resolve_local_image';
    assert.match(expectedImage, /^sha256:[a-f0-9]{64}$/, 'expected_image_not_provided');
    const imageId = await checked(['image', 'inspect', 'sgtca-inspector:local', '--format', '{{.Id}}']);
    assert.equal(imageId, expectedImage, 'unexpected_local_image');
    report.imageId = imageId;
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'sgtca-scanner-recovery-'));
    await secureTestTempRoot(root);
    const file = path.join(root, 'benign.txt');
    await fs.writeFile(file, 'Synthetic harmless scanner recovery check.\n', { flag: 'wx' });
    const runner = createDocumentInspectionContainer({ dockerPath, imageId, tempRoot: root });
    report.stage = 'fresh_preflight';
    report.checks.preflight = await runner.preflight();
    assert.equal(report.checks.preflight.schemaVersion, 1, 'fresh_preflight_required');
    report.stage = 'official_standalone_detection';
    await officialDetection();
    for (const mode of ['timeout', 'oom']) {
        report.stage = mode;
        await adapterFault(mode, file);
        report.stage = 'clean_after_' + mode;
        const clean = await runner.runCommand('clamscan', ['--no-summary', '--infected', file]);
        assert.equal(clean.code, 0, 'clean_recovery_scan_failed');
        report.checks['cleanAfter_' + mode] = { scannerExit: clean.code };
    }
    report.stage = 'completed';
}
main().then(() => { report.passed = true; }).catch(error => {
    report.passed = false;
    report.failure = { reason: error instanceof assert.AssertionError ? String(error.message).split('\n')[0] : 'local_operation_unavailable' };
    process.exitCode = 1;
}).finally(async () => {
    const cleanup = [];
    for (const name of owned) {
        try { if (await absent(name)) { owned.delete(name); continue; } await remove(name); }
        catch { cleanup.push('container_cleanup_failed'); }
    }
    if (root) {
        try { await fs.rm(root, { recursive: true, force: true }); report.checks.hostBenignTemporaryFilesRemoved = true; }
        catch { cleanup.push('temporary_cleanup_failed'); }
    }
    if (cleanup.length) { report.passed = false; report.cleanupFailures = cleanup; process.exitCode = 1; }
    report.checks.noOwnedContainersRemain = cleanup.length === 0;
    report.finishedAt = new Date().toISOString();
    try {
        const directory = path.resolve(__dirname, '../.local-document-worker/scanner-recovery');
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(path.join(directory, 'last-run.json'), JSON.stringify(report, null, 2) + '\n');
    } catch {
        report.passed = false;
        report.evidenceWriteFailed = true;
        process.exitCode = 1;
    }
    console.log(JSON.stringify(report, null, 2));
});
