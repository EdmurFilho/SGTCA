'use strict';
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createProcessingBlockStore } = require('./document-processing-block');
const { validateWorkerTempRoot } = require('../document-worker-config');
const { consumeConversionFrame, parseFlatJson, validateToolEvidence, MAX_PDF_BYTES } = require('../document-conversion-protocol');

async function boundedInputHash(file, identity, signal) {
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
        const valid = stat => stat.isFile() && stat.nlink === 1 && stat.dev === identity.dev && stat.ino === identity.ino
            && stat.size === identity.size && stat.size >= 1 && stat.size <= MAX_PDF_BYTES;
        if (!valid(await handle.stat())) throw Error();
        const hash = createHash('sha256');
        const buffer = Buffer.alloc(65536);
        let size = 0;
        while (true) {
            if (signal.aborted) throw Error();
            const { bytesRead } = await handle.read(buffer,0,buffer.length,null);
            if (!bytesRead) break;
            size += bytesRead;
            if (size > identity.size || size > MAX_PDF_BYTES) throw Error();
            hash.update(buffer.subarray(0,bytesRead));
        }
        if (size !== identity.size || !valid(await handle.stat())) throw Error();
        return hash.digest('hex');
    } finally { await handle.close(); }
}

function spawnTransport(executable, args, env) {
    const child = spawn(executable, args, { shell: false, windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    // Spawn/limit errors can precede the asynchronous private-root validation.
    // Retain the stream error for its iterator without an unhandled error window.
    child.stdout.on('error', () => {});
    let stderrBytes = 0;
    const completion = new Promise(resolve => {
        child.once('error', () => { child.stdout.destroy(new Error('conversion_spawn_failure')); resolve({ error: 'spawn' }); });
        child.once('close', (code, signal) => resolve({ code, signal }));
        child.stderr.on('data', bytes => {
            stderrBytes += bytes.length;
            if (stderrBytes > 65536) { child.stdout.destroy(new Error('conversion_output_limit')); child.kill(); }
        });
    });
    return { stdout: child.stdout, completion, kill: () => child.kill() };
}

async function executeText(executable, args, { env, timeoutMs }) {
    const process = spawnTransport(executable, args, env);
    let output = Buffer.alloc(0);
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => {
        process.stdout.destroy(); process.kill(); resolve({ error:'docker_command_timeout' });
    }, timeoutMs); });
    try {
        const work = (async () => {
            for await (const bytes of process.stdout) {
                if (output.length + bytes.length > 65536) throw Error();
                output = Buffer.concat([output, bytes]);
            }
            const exit = await process.completion;
            return { ...exit, stdout: new (require('node:util').TextDecoder)('utf-8',{fatal:true}).decode(output) };
        })();
        return await Promise.race([work,timeout]);
    } catch { process.kill(); return { error: 'docker_command_failure' }; }
    finally { clearTimeout(timer); }
}

function createDocumentConversionContainer({ dockerPath, imageId, tempRoot,
    platform = process.platform, execute = executeText, launch = spawnTransport, blockStore, maxDatabaseAgeHours = 24 } = {}) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    if (!['win32', 'linux'].includes(platform) || typeof dockerPath !== 'string' || !paths.isAbsolute(dockerPath)
        || !['docker', 'docker.exe'].includes(paths.basename(dockerPath).toLowerCase())
        || /[\x00-\x1f]/.test(dockerPath) || !/^sha256:[a-f0-9]{64}$/.test(imageId || '')
        || typeof tempRoot !== 'string' || !paths.isAbsolute(tempRoot)
        || !Number.isFinite(maxDatabaseAgeHours) || maxDatabaseAgeHours <= 0 || maxDatabaseAgeHours > 24) throw Error('invalid_converter_configuration');
    // Signature-database age limit: the worker setting (<=24h), never looser than the contract ceiling.
    const maxAgeMs = maxDatabaseAgeHours * 3600000;
    blockStore = blockStore || createProcessingBlockStore({ tempRoot, platform });
    const host = platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
    const env = { LANG: 'C', LC_ALL: 'C' };
    for (const key of ['SystemRoot', 'WINDIR']) if (process.env[key]) env[key] = process.env[key];
    let evidence, blocked = false, busy = false;
    const call = async (args, timeoutMs = 5000) => {
        let timer;
        try { return await Promise.race([
            execute(dockerPath, ['--host', host, ...args], { env: { ...env }, timeoutMs }),
            new Promise(resolve => { timer = setTimeout(() => resolve({error:'docker_command_timeout'}),timeoutMs); })
        ]); }
        catch { return { error: 'docker_command_failure' }; }
        finally { clearTimeout(timer); }
    };
    const cleanup = async name => {
        const removed = await call(['rm', '-f', name]);
        const absent = await call(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}']);
        const ok = !removed.error && removed.code === 0 && !absent.error && absent.code === 0
            && typeof absent.stdout === 'string' && absent.stdout.trim() === '';
        if (!ok) {
            blocked = true;
            // Falha ao gravar o marcador mantém o .pending e o bloqueio em memória.
            try { await blockStore.markUncertain(name, 'limpeza_conteiner_incerta'); } catch { /* bloqueio em memória preservado */ }
            return false;
        }
        try { await blockStore.confirmClean(name); } catch { blocked = true; return false; }
        return true;
    };
    const runArgs = (name, entrypoint, file) => ['run', '--name', name, '--pull=never', '--network=none', '--read-only',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65532:65532', '--pids-limit=64',
        '--memory=1536m', '--memory-swap=1536m', '--cpus=1', '--log-driver=none',
        '--tmpfs=/work:rw,noexec,nosuid,nodev,size=256m,mode=700,uid=65532,gid=65532', '--workdir=/work',
        ...(file ? ['--mount', `type=bind,source=${file},target=/input/document.docx,readonly`] : []),
        '--entrypoint', entrypoint, imageId];
    const fresh = () => evidence && Date.now() >= Date.parse(evidence.databaseTimestamp)
        && Date.now() - Date.parse(evidence.databaseTimestamp) <= maxAgeMs;

    async function preflight() {
        if (blocked || busy) return { error: 'converter_unavailable' };
        busy = true; evidence = undefined;
        try { await blockStore.assertClear(); } catch { busy = false; return { error: 'converter_blocked' }; }
        const name = `sgtca-conversion-${randomUUID()}`;
        let result, removed, started = false;
        try {
            const image = await call(['image','inspect',imageId,'--format','{{.Id}}']);
            if (image.error || image.code !== 0 || image.signal || typeof image.stdout !== 'string' || image.stdout.trim() !== imageId) return {error:'converter_image_unavailable'};
            try { await blockStore.begin(name, 'conversao_docx'); } catch { return { error: 'converter_block_store_failure' }; }
            started = true;
            result = await call(runArgs(name, '/usr/local/bin/sgtca-converter-info'), 30000);
        }
        finally { if (started) removed = await cleanup(name); busy = false; }
        if (!removed || result?.error || result?.code !== 0 || result?.signal) return { error: 'converter_preflight_failure' };
        try {
            const info = parseFlatJson(Buffer.from(result.stdout));
            if (Object.keys(info).sort().join(',') !== 'clamavVersion,databaseTimestamp,databaseVersion,libreOfficeVersion,qpdfVersion,schemaVersion'
                || info.schemaVersion !== 1 || !/^(?:1\.4\.(?:[6-9]|[1-9]\d+)|1\.5\.(?:[4-9]|[1-9]\d+))$/.test(info.clamavVersion)) throw Error();
            validateToolEvidence(info, Date.now(), maxAgeMs);
            evidence = info;
            return { ...info, imageId };
        } catch { return { error: 'invalid_converter_evidence' }; }
    }

    async function convert({ inputPath, expectedHash, signal, timeoutMs = 240000 } = {}) {
        if (blocked || busy) return { error: 'converter_preflight_required' };
        busy = true;
        try { await blockStore.assertClear(); } catch { busy = false; return { error: 'converter_blocked' }; }
        if (!fresh()) { busy = false; return { error: 'converter_preflight_required' }; }
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 10000 || timeoutMs > 240000 || signal?.aborted) { busy = false; return { error: 'invalid_conversion_deadline' }; }
        // timeoutMs is the caller's remaining monotonic budget, not a fresh lease.
        // Reserve two independent 5s commands for removal and absence confirmation.
        const totalDeadline = performance.now() + timeoutMs;
        const deadline = totalDeadline - 10000;
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(abort, Math.max(1, deadline - performance.now()));
        const name = `sgtca-conversion-${randomUUID()}`;
        let process, parsed, started = false, changed = false, file, result, storeFailure = false;
        const cancel = () => { process?.stdout.destroy(); process?.kill(); };
        controller.signal.addEventListener('abort', cancel);
        let cancelWait;
        const cancelled = new Promise((_,reject) => { cancelWait = () => reject(new Error('conversion_cancelled')); });
        // Always handled, including a cancellation while input validation is pending.
        cancelled.catch(() => {});
        controller.signal.addEventListener('abort',cancelWait,{once:true});
        try {
            const root = await validateWorkerTempRoot(tempRoot);
            if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)
                || typeof inputPath !== 'string' || /[,\r\n\0"']/.test(inputPath) || !path.isAbsolute(inputPath)) throw Error();
            const real = await fs.realpath(inputPath);
            const relative = path.relative(root, real);
            const info = await fs.lstat(inputPath);
            if (real !== path.resolve(inputPath) || !relative || relative.startsWith('..') || path.isAbsolute(relative)
                || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size < 1 || info.size > MAX_PDF_BYTES) throw Error();
            file = real;
            const before = await boundedInputHash(file,info,controller.signal);
            if (before !== expectedHash || controller.signal.aborted) throw Error();
            await fs.chmod(file, 0o444); changed = true;
            if (!fresh() || controller.signal.aborted || performance.now() >= deadline) throw Error();
            try { await blockStore.begin(name, 'conversao_docx'); } catch { storeFailure = true; throw Error(); }
            started = true;
            process = launch(dockerPath, ['--host', host, ...runArgs(name, '/usr/local/bin/sgtca-document-convert', file), expectedHash], { ...env });
            parsed = await consumeConversionFrame(process.stdout, { tempRoot: root, expectedHash, signal: controller.signal, maxAgeMs });
            const exit = await Promise.race([process.completion,cancelled]);
            if (exit.error || exit.signal || exit.code !== 0 || controller.signal.aborted) throw Error();
            if (parsed.header.outcome === 'clean' && ['libreOfficeVersion','qpdfVersion','clamavVersion','databaseVersion','databaseTimestamp']
                .some(key => parsed.header[key] !== evidence[key])) throw Error();
            const after = await fs.lstat(file);
            if (after.ino !== info.ino || after.dev !== info.dev || after.size !== info.size || after.isSymbolicLink()
                || await boundedInputHash(file,info,controller.signal) !== before) throw Error();
            result = { ...parsed, imageId };
        } catch { cancel(); result = { error: storeFailure ? 'converter_block_store_failure' : controller.signal.aborted ? 'conversion_timeout_or_cancelled' : 'conversion_failed' }; }
        finally {
            clearTimeout(timer); controller.signal.removeEventListener('abort', cancel);
            controller.signal.removeEventListener('abort',cancelWait);
            if (started && !await cleanup(name)) result = { error: 'container_cleanup_failure' };
            if (changed) try { await fs.chmod(file, 0o600); } catch { blocked = true; try { await blockStore.markUncertain(name, 'permissoes_arquivo_incertas'); } catch { /* bloqueio em memória preservado */ } result = { error: 'file_permissions_restore_failure' }; }
            if ((signal?.aborted || controller.signal.aborted || performance.now() >= totalDeadline) && !result?.error) result = {error:'conversion_timeout_or_cancelled'};
            if (result?.error && parsed?.outputPath) await fs.unlink(parsed.outputPath).catch(() => {});
            busy = false;
            signal?.removeEventListener('abort', abort);
        }
        return result;
    }
    return { preflight, convert, version: imageId.slice(7) };
}
module.exports = { createDocumentConversionContainer };
