'use strict';
// Intervenção operacional explícita: lista (padrão) ou reconcilia (--confirm)
// bloqueios duráveis de processamento. Saída: somente recursos e estados.
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { loadDocumentWorkerConfig } = require('../src/document-worker-config');
const { createProcessingBlockStore } = require('../src/infra/document-processing-block');

function dockerRunner({ dockerPath, platform = process.platform, exec = execFile }) {
    const host = platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
    const env = { LANG: 'C', LC_ALL: 'C' };
    for (const key of ['SystemRoot', 'WINDIR']) if (process.env[key]) env[key] = process.env[key];
    return args => new Promise(resolve => exec(dockerPath, ['--host', host, ...args],
        { shell: false, windowsHide: true, timeout: 5000, maxBuffer: 65536, env },
        (error, stdout) => resolve({ ok: !error, stdout: String(stdout || '') })));
}

async function main({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout,
    loadConfig = loadDocumentWorkerConfig, createStore = createProcessingBlockStore, exec = execFile } = {}) {
    const write = value => stdout.write(`${JSON.stringify(value)}\n`);
    let lock, ownedLock;
    try {
        const confirm = argv.includes('--confirm');
        if (argv.some(arg => arg !== '--confirm')) throw Error();
        const config = await loadConfig(env);
        // Modo container (opção B): não há contêiner por arquivo, logo não há bloqueio a reconciliar.
        if (config.mode === 'container') { write({ status: 'nao_aplicavel', mode: 'container' }); return 0; }
        const store = createStore({ tempRoot: config.tempRoot });
        const before = await store.list();
        if (!confirm) { write({ blocks: before, confirmed: false }); return before.length ? 1 : 0; }
        // Hold the worker's own lock: never reconcile while a worker may be between
        // writing a marker and starting/removing its container. An existing lock is
        // preserved and the reconciliation is refused.
        const lockPath = path.join(config.tempRoot, '.sgtca-document-worker.lock');
        lock = await fs.open(lockPath, 'wx', 0o600); ownedLock = lockPath;
        const docker = dockerRunner({ dockerPath: config.dockerPath, exec });
        const { resolved, remaining } = await store.reconcile({
            remove: name => docker(['rm', '-f', name]),
            isAbsent: async name => {
                const out = await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.Names}}']);
                return out.ok && out.stdout.trim() === '';
            } });
        write({ resolved, remaining, confirmed: true });
        return remaining.length ? 1 : 0;
    } catch { write({ error: 'reconciliacao_indisponivel' }); return 1; }
    finally {
        if (lock) { await lock.close().catch(() => {}); await fs.unlink(ownedLock).catch(() => {}); }
    }
}

if (require.main === module) main().then(code => { process.exitCode = code; }).catch(() => { process.exitCode = 1; });
module.exports = { main };
