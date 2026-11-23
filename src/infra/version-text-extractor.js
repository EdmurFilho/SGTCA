'use strict';
// F4-B: extrator de texto do worker no modo container (o mesmo contêiner do inspetor: rootfs somente leitura, sem
// capacidades, usuário sem privilégio, /work em tmpfs). Só recebe PDF que JÁ passou pela quarentena (qpdf + ClamAV com
// base de no máximo 24 h) e cujo sha256 o worker acabou de conferir. Mesmo isolamento por arquivo das varreduras:
//   * subprocesso sem shell, ambiente mínimo, prlimit (CPU, processos, sem core dump), tempo e saída limitados;
//   * MEMÓRIA TOTAL limitada (F4-R2, B-1): um vigia lê a memória do subprocesso e dos descendentes em /proc a cada
//     20 ms (o maior entre o pico de RSS, VmHWM, e RSS + swap) e mata com SIGKILL ao chegar ao corte. O heap do V8
//     (--max-old-space-size) sozinho NÃO limita: o pdf.js descomprime cada fluxo num Uint8Array fora do heap, e uma
//     bomba de descompressão de 1,4 MB chegava a 3,2 GB. O corte é definitivo ("grande_demais"), não volta à fila;
//   * limite = DOCUMENT_WORKER_TEXT_MEMORY_MB (teto da memória do subprocesso). O vigia corta em 80% dele (a folga
//     cobre o que cresce entre duas leituras) e o heap do V8 fica em 50%;
//   * Node sem geração de código a partir de texto e sem addons nativos;
//   * o arquivo é conferido dentro da raiz temporária privada e fica somente leitura durante a extração.
// Biblioteca: pdfjs-dist, dependência que já existe (a prévia no navegador usa a mesma). Nada novo foi instalado.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { assertInspectableFile } = require('./document-inspection-container');

const MEMORY_POLL_MS = 20;
const STDERR_TAIL_BYTES = 4096;
// Mensagens do V8/Node quando a memória acaba dentro do subprocesso (heap ou ArrayBuffer): também é "grande demais".
const OUT_OF_MEMORY = /heap out of memory|Reached heap limit|Array buffer allocation failed|allocation failed|Fatal process out of memory/i;

// Memória de um processo e dos descendentes, em KiB. null se o processo já não existe.
function processTreeMemoryKb(pid, read = fsSync.readFileSync, list = fsSync.readdirSync) {
    let total = 0;
    const seen = new Set();
    const stack = [pid];
    while (stack.length && seen.size < 256) {
        const current = stack.pop();
        if (seen.has(current)) continue;
        seen.add(current);
        let status;
        try { status = read(`/proc/${current}/status`, 'latin1'); } catch { if (current === pid) return null; continue; }
        const field = name => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(status)?.[1] ?? 0);
        total += Math.max(field('VmHWM'), field('VmRSS') + field('VmSwap'));
        let tasks = [];
        try { tasks = list(`/proc/${current}/task`); } catch { tasks = []; }
        for (const tid of tasks) {
            let children = '';
            try { children = read(`/proc/${current}/task/${tid}/children`, 'latin1'); } catch { children = ''; }
            for (const child of children.split(/\s+/)) if (/^\d+$/.test(child)) stack.push(Number(child));
        }
    }
    return total;
}

// Como executeBounded (sem shell, tempo e saída limitados), mais o vigia de memória e o fim do stderr (só para
// reconhecer falta de memória; nunca vai para log). Sem /proc não há vigia: recusa em vez de rodar sem limite.
function executeWithMemoryLimit(executable, args, options, { measure = processTreeMemoryKb, procAvailable = () => fsSync.existsSync('/proc/self/status') } = {}) {
    return new Promise((resolve) => {
        if (!Number.isSafeInteger(options.memoryLimitKb) || options.memoryLimitKb < 1 || !procAvailable()) { resolve({ error: 'memory_watch_unavailable' }); return; }
        let child;
        let done = false;
        let timer;
        let watch;
        let stdout = '';
        let stderr = Buffer.alloc(0);
        let size = 0;
        let peakKb = 0;
        const finish = (result) => { if (!done) { done = true; clearTimeout(timer); clearInterval(watch); resolve({ ...result, peakKb }); } };
        const kill = () => { try { child.kill('SIGKILL'); } catch { /* já saiu */ } };
        try { child = spawn(executable, args, { shell: false, windowsHide: true, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] }); }
        catch { finish({ error: 'spawn' }); return; }
        const check = () => {
            if (done || !child.pid) return;
            const used = measure(child.pid);
            if (used == null) return;
            peakKb = Math.max(peakKb, used);
            if (used >= options.memoryLimitKb) { kill(); finish({ error: 'memory_limit' }); }
        };
        watch = setInterval(check, options.pollMs ?? MEMORY_POLL_MS);
        child.on('spawn', check);
        timer = setTimeout(() => { kill(); finish({ error: 'timeout' }); }, options.timeoutMs);
        const collect = (chunk, keep) => {
            size += chunk.length;
            if (size > options.maxOutputBytes) { kill(); finish({ error: 'output_limit' }); }
            else if (keep && !done) stdout += chunk.toString('utf8');
            else if (!keep) stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES);
        };
        child.stdout.on('data', (chunk) => collect(chunk, true));
        child.stderr.on('data', (chunk) => collect(chunk, false));
        child.on('error', () => finish({ error: 'spawn' }));
        child.on('close', (code, signal) => {
            check();
            const stderrTail = stderr.toString('latin1');
            finish(signal ? { error: 'process_signal', signal, stderrTail } : { code, stdout, stderrTail });
        });
    });
}

const NODE = '/usr/local/bin/node';
const PRLIMIT = '/usr/bin/prlimit';
const SCRIPT = path.resolve(__dirname, '../../scripts/extract-pdf-text.mjs');
const RESULT_KEYS = Object.freeze({
    extraido: 'paginas,situacao,texto', sem_texto: 'paginas,situacao', grande_demais: 'situacao', falhou: 'motivo,situacao',
});

function parseExtraction(stdout, { maxChars, maxPages }) {
    if (typeof stdout !== 'string' || !stdout.endsWith('\n') || stdout.indexOf('\n') !== stdout.length - 1) throw Error();
    const value = JSON.parse(stdout);
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(RESULT_KEYS, value.situacao)
        || Object.keys(value).sort().join(',') !== RESULT_KEYS[value.situacao]) throw Error();
    if ('paginas' in value && (!Number.isSafeInteger(value.paginas) || value.paginas < 1 || value.paginas > maxPages)) throw Error();
    if (value.situacao === 'extraido' && (typeof value.texto !== 'string' || !value.texto.length || value.texto.length > maxChars
        || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value.texto))) throw Error();
    if (value.situacao === 'falhou' && value.motivo !== 'estrutura_invalida') throw Error();
    return value;
}

function createLocalTextExtractor({ tempRoot, maxChars, maxPages, timeoutMs, maxMemoryMb, execute = executeWithMemoryLimit,
    platform = process.platform, nodePath = NODE, scriptPath = SCRIPT, prlimitPath = PRLIMIT } = {}) {
    if (platform !== 'linux' || typeof tempRoot !== 'string' || !path.isAbsolute(tempRoot)
        || !Number.isSafeInteger(maxChars) || maxChars < 10000 || maxChars > 400000
        || !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 5000
        || !Number.isSafeInteger(timeoutMs) || timeoutMs < 5000 || timeoutMs > 120000
        || !Number.isSafeInteger(maxMemoryMb) || maxMemoryMb < 256 || maxMemoryMb > 1536
        || ![nodePath, scriptPath, prlimitPath].every(item => typeof item === 'string' && path.isAbsolute(item))) {
        throw new Error('invalid_text_extractor_configuration');
    }
    const limits = [`--cpu=${Math.ceil(timeoutMs / 1000)}`, '--nproc=64', '--core=0'];
    const heapMb = Math.floor(maxMemoryMb / 2);
    const memoryLimitKb = Math.floor(maxMemoryMb * 0.8) * 1024;
    const node = [`--max-old-space-size=${heapMb}`, '--disallow-code-generation-from-strings', '--no-addons'];
    // JSON pode escapar cada caractere em até 6 bytes (\uXXXX); folga para a moldura do objeto.
    const maxOutputBytes = maxChars * 6 + 4096;
    async function extract(file) {
        let changed = false;
        let result;
        try {
            const real = await assertInspectableFile(file, tempRoot, platform);
            await fs.chmod(file, 0o444); changed = true;
            const run = await execute(prlimitPath, [...limits, '--', nodePath, ...node, scriptPath, real, String(maxChars), String(maxPages)], {
                timeoutMs, maxOutputBytes, memoryLimitKb, shell: false, windowsHide: true,
                env: { LANG: 'C', LC_ALL: 'C', TZ: 'UTC', PATH: '/usr/bin:/bin' },
            });
            // Memória: o vigia cortou, ou o próprio V8 ficou sem heap/ArrayBuffer. Definitivo: repetir daria o mesmo pico.
            if (run?.error === 'memory_limit' || ((run?.error === 'process_signal' || (run && !run.error && run.code !== 0))
                && typeof run.stderrTail === 'string' && OUT_OF_MEMORY.test(run.stderrTail))) result = { situacao: 'grande_demais' };
            else if (!run || run.error || run.signal || run.code !== 0) result = { error: run?.error === 'timeout' ? 'timeout' : 'extractor_failure' };
            else {
                try { result = parseExtraction(run.stdout, { maxChars, maxPages }); }
                catch { result = { error: 'extractor_output' }; }
            }
        } catch { result = { error: 'invalid_extractor_file' }; }
        finally { if (changed) { try { await fs.chmod(file, 0o600); } catch { result = { error: 'file_permissions_restore_failure' }; } } }
        return result;
    }
    return Object.freeze({ extract, maxChars, maxPages, maxMemoryMb, memoryLimitKb, heapMb });
}

module.exports = { createLocalTextExtractor, parseExtraction, executeWithMemoryLimit, processTreeMemoryKb };
