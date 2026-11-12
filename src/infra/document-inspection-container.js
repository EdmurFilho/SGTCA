'use strict';

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createProcessingBlockStore } = require('./document-processing-block');
const CLEANUP_TIMEOUT_MS = 5000;

// Reviewed security compatibility floor, not a promise that these are the latest releases.
function reviewedClamavVersion(version) {
    const match = /^(1)\.(4|5)\.(0|[1-9]\d*)$/.exec(version);
    if (!match || match[0] !== version) return false;
    const patch = Number(match[3]);
    return Number.isSafeInteger(patch) && patch >= (match[2] === '4' ? 6 : 4);
}

function executeBounded(executable, args, options) {
    return new Promise((resolve) => {
        let child;
        let done = false;
        let timer;
        let stdout = '';
        let size = 0;
        const finish = (result) => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
        try { child = spawn(executable, args, { shell: false, windowsHide: true, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] }); }
        catch { finish({ error: 'spawn' }); return; }
        timer = setTimeout(() => { child.kill(); finish({ error: 'timeout' }); }, options.timeoutMs);
        const collect = (chunk, keep) => {
            size += chunk.length;
            if (size > options.maxOutputBytes) { child.kill(); finish({ error: 'output_limit' }); }
            else if (keep && !done) stdout += chunk.toString('utf8');
        };
        child.stdout.on('data', (chunk) => collect(chunk, true));
        child.stderr.on('data', (chunk) => collect(chunk, false));
        child.on('error', () => finish({ error: 'spawn' }));
        child.on('close', (code, signal) => finish(signal ? { error: 'process_signal' } : { code, stdout }));
    });
}

// Evidência do inspetor (sgtca-inspector-info): esquema fechado, ClamAV revisado, data UTC exata e dentro do prazo.
function parseInspectorEvidence(stdout, maxDatabaseAgeHours, now = Date.now()) {
    const info = JSON.parse(stdout);
    if (Object.keys(info).sort().join(',') !== 'clamavVersion,databaseTimestamp,databaseVersion,qpdfVersion,schemaVersion'
        || info.schemaVersion !== 1 || !Number.isSafeInteger(info.databaseVersion) || info.databaseVersion <= 0
        || typeof info.qpdfVersion !== 'string' || !info.qpdfVersion.trim() || info.qpdfVersion.length > 200
        || typeof info.clamavVersion !== 'string' || !reviewedClamavVersion(info.clamavVersion)
        || typeof info.databaseTimestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(info.databaseTimestamp)) throw Error();
    const timestamp = Date.parse(info.databaseTimestamp);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().replace('.000Z', 'Z') !== info.databaseTimestamp.replace('.000Z', 'Z')) throw Error();
    if (!(now >= timestamp && now - timestamp <= maxDatabaseAgeHours * 3600000)) throw Error();
    return { info, timestamp };
}

// O arquivo a inspecionar: dentro da raiz temporária, arquivo comum, sem link, um só nome, diretórios privados.
async function assertInspectableFile(file, tempRoot, platform) {
    if (typeof file !== 'string' || /[,\r\n\0"']/.test(file) || !path.isAbsolute(file)) throw Error();
    const root = await fs.realpath(tempRoot);
    const real = await fs.realpath(file);
    const relative = path.relative(root, real);
    const stat = await fs.lstat(file);
    if (real !== path.resolve(file) || !relative || relative.startsWith(`..${path.sep}`) || relative === '..'
        || path.isAbsolute(relative) || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw Error();
    if (platform === 'linux') {
        let directory = path.dirname(real);
        while (true) {
            const directoryStat = await fs.lstat(directory);
            if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || (directoryStat.mode & 0o077)) throw Error();
            if (directory === root) break;
            directory = path.dirname(directory);
        }
    }
    return real;
}

function createDocumentInspectionContainer({ dockerPath, imageId, tempRoot, maxDatabaseAgeHours = 24,
    platform = process.platform, execute = executeBounded, blockStore } = {}) {
    if (!['win32', 'linux'].includes(platform) || typeof dockerPath !== 'string' || !path.isAbsolute(dockerPath)
        || !/^sha256:[a-f0-9]{64}$/.test(imageId || '') || typeof tempRoot !== 'string' || !path.isAbsolute(tempRoot)
        || !Number.isFinite(maxDatabaseAgeHours) || maxDatabaseAgeHours <= 0 || maxDatabaseAgeHours > 48) {
        throw new Error('invalid_container_configuration');
    }
    // O armazenamento usa a semântica do sistema de arquivos real do host, não a plataforma simulada.
    blockStore = blockStore || createProcessingBlockStore({ tempRoot, platform: process.platform });
    let blocked = false;
    const gate = async () => {
        if (blocked) return { error: 'inspector_blocked' };
        try { await blockStore.assertClear(); } catch { return { error: 'inspector_blocked' }; }
        return null;
    };
    const host = platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR']) if (process.env[key]) env[key] = process.env[key];
    env.LANG = 'C'; env.LC_ALL = 'C';
    let evidence;
    const fresh = () => evidence && Date.now() >= evidence.timestamp
        && Date.now() - evidence.timestamp <= maxDatabaseAgeHours * 3600000;
    const call = async (args, options = {}) => {
        try { return await execute(dockerPath, ['--host', host, ...args], {
            timeoutMs: Math.min(options.timeoutMs || 30000, 30000),
            maxOutputBytes: Math.min(options.maxOutputBytes || 65536, 8 * 1024 * 1024),
            shell: false, windowsHide: true, env: { ...env }
        }); } catch { return { error: 'docker_failure' }; }
    };
    async function container(entrypoint, args, file, options) {
        const name = `sgtca-inspection-${randomUUID()}`;
        let result;
        let cleanup = true;
        try { await blockStore.begin(name, 'inspecao_pdf'); } catch { return { error: 'inspector_block_store_failure' }; }
        try {
            result = await call(['run', '--name', name, '--pull=never', '--network=none', '--read-only',
                '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65532:65532', '--pids-limit=64',
                '--memory=1536m', '--memory-swap=1536m', '--cpus=1',
                '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m', '--log-driver=none', '--workdir=/tmp',
                ...(file ? ['--mount', `type=bind,source=${file},target=/input/document.pdf,readonly`] : []),
                '--entrypoint', entrypoint, imageId, ...args], options);
        } finally {
            const removed = await call(['rm', '-f', name], { timeoutMs: CLEANUP_TIMEOUT_MS });
            const absent = await call(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'],
                { timeoutMs: CLEANUP_TIMEOUT_MS });
            cleanup = !!(removed && !removed.error && removed.code === 0 && absent && !absent.error
                && absent.code === 0 && typeof absent.stdout === 'string' && !absent.stdout.trim());
            if (cleanup) {
                try { await blockStore.confirmClean(name); } catch { cleanup = false; blocked = true; }
            } else {
                blocked = true;
                // Falha ao gravar o marcador mantém o .pending e o bloqueio em memória.
                try { await blockStore.markUncertain(name, 'limpeza_conteiner_incerta'); } catch { /* bloqueio em memória preservado */ }
            }
        }
        if (!cleanup) return { error: 'container_cleanup_failure' };
        // Only the tool's documented semantic statuses may reach the PDF classifier.
        // Docker forwards 128 + signal (including OOM/SIGKILL 137); these describe
        // an interrupted inspection, never evidence that the document is invalid.
        const semanticCodes = entrypoint === '/usr/bin/qpdf' ? [0, 2, 3]
            : entrypoint === '/usr/bin/clamscan' ? [0, 1] : [0];
        if (!result || result.error || result.signal || !semanticCodes.includes(result.code)) {
            return { error: result?.error || 'container_failure' };
        }
        return result;
    }
    async function preflight() {
        evidence = undefined;
        const denied = await gate();
        if (denied) return denied;
        const result = await container('/usr/local/bin/sgtca-inspector-info', []);
        if (result.error === 'inspector_block_store_failure') return result;
        if (result.error || result.code !== 0) return { error: 'container_preflight_failure' };
        try {
            const { info, timestamp } = parseInspectorEvidence(result.stdout, maxDatabaseAgeHours);
            evidence = { timestamp };
            if (!fresh()) throw Error();
            return { ...info };
        } catch { evidence = undefined; return { error: 'invalid_inspector_evidence' }; }
    }
    async function runCommand(tool, args, options) {
        const denied = await gate();
        if (denied) return denied;
        if (!fresh()) return { error: 'preflight_required' };
        const prefix = tool === 'qpdf' ? ['--json=2', '--json-stream-data=none', '--json-key=qpdf']
            : tool === 'clamscan' ? ['--no-summary', '--infected'] : null;
        if (!prefix || !Array.isArray(args) || args.length !== prefix.length + 1
            || !prefix.every((arg, i) => args[i] === arg)) return { error: 'invalid_inspector_command' };
        const file = args.at(-1);
        let changed = false;
        let result;
        try {
            const real = await assertInspectableFile(file, tempRoot, platform);
            await fs.chmod(file, 0o444); changed = true;
            const scanArgs = tool === 'qpdf' ? [...prefix, '/input/document.pdf'] : [...prefix,
                `--fail-if-cvd-older-than=${Math.ceil(maxDatabaseAgeHours / 24)}`, '--max-filesize=15M',
                '--max-scansize=60M', '--max-recursion=16', '--max-files=1000', '--alert-exceeds-max=yes', '/input/document.pdf'];
            result = !fresh() ? { error: 'preflight_required' }
                : await container(`/usr/bin/${tool}`, scanArgs, real, options);
        } catch { result = { error: 'invalid_inspector_file' }; }
        finally { if (changed) { try { await fs.chmod(file, 0o600); } catch { result = { error: 'file_permissions_restore_failure' }; } } }
        return result;
    }
    return { preflight, runCommand, version: imageId.slice(7) };
}

module.exports = { createDocumentInspectionContainer, parseInspectorEvidence, assertInspectableFile, reviewedClamavVersion, executeBounded };
