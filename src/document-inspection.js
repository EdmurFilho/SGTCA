'use strict';

const { createHash } = require('node:crypto');
const { open } = require('node:fs/promises');
const { spawn } = require('node:child_process');

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const ACTIVE_NAMES = new Set([
    '/JavaScript', '/JS', '/OpenAction', '/AA', '/Launch', '/EmbeddedFiles',
    '/RichMedia', '/AcroForm', '/XFA', '/SubmitForm', '/ImportData', '/URI',
    '/GoToR', '/GoToE', '/Sound', '/Movie', '/3D', '/Rendition'
]);

function safeChildEnv() {
    const env = {};
    for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
        if (typeof process.env[key] === 'string') env[key] = process.env[key];
    }
    return env;
}

function runCommand(executable, args, { timeoutMs = TIMEOUT_MS, maxOutputBytes = MAX_OUTPUT_BYTES } = {}) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(executable, args, { shell: false, windowsHide: true, env: safeChildEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            resolve({ error: 'spawn' });
            return;
        }
        let stdout = Buffer.alloc(0);
        let total = 0;
        let failure = null;
        const timer = setTimeout(() => {
            failure = 'timeout';
            child.kill();
        }, timeoutMs);
        const collect = (chunk, keep) => {
            total += chunk.length;
            if (total > maxOutputBytes) {
                failure = 'output_limit';
                child.kill();
                return;
            }
            if (keep) stdout = Buffer.concat([stdout, chunk]);
        };
        child.stdout.on('data', (chunk) => collect(chunk, true));
        child.stderr.on('data', (chunk) => collect(chunk, false));
        child.on('error', () => { failure = 'spawn'; });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve(failure ? { error: failure } : { code, stdout: stdout.toString('utf8') });
        });
    });
}

async function boundedSha256(filePath) {
    let handle;
    try {
        handle = await open(filePath, 'r');
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size === 0) return { error: 'invalid_file' };
        if (stat.size > MAX_FILE_BYTES) return { error: 'oversize' };
        const hash = createHash('sha256');
        const buffer = Buffer.allocUnsafe(64 * 1024);
        let total = 0;
        while (true) {
            const { bytesRead } = await handle.read(buffer, 0, buffer.length);
            if (!bytesRead) break;
            total += bytesRead;
            if (total > MAX_FILE_BYTES) return { error: 'oversize' };
            hash.update(buffer.subarray(0, bytesRead));
        }
        if (total !== stat.size) return { error: 'changed_file' };
        return { sha256: hash.digest('hex') };
    } catch {
        return { error: 'read_failure' };
    } finally {
        if (handle) await handle.close();
    }
}

function hasActiveContent(value) {
    if (typeof value === 'string') return ACTIVE_NAMES.has(value);
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(hasActiveContent);
    return Object.entries(value).some(([key, item]) => ACTIVE_NAMES.has(key) || hasActiveContent(item));
}

// Destino de visualização explícito (ex.: LibreOffice /XYZ): nome + aridade fixa de números/null.
const DEST_ARITY = { '/XYZ': 3, '/Fit': 0, '/FitB': 0, '/FitH': 1, '/FitV': 1, '/FitBH': 1, '/FitBV': 1, '/FitR': 4 };
const OBJECT_KEY = /^obj:(\d+ \d+ R)$/;
const OBJECT_REF = /^\d+ \d+ R$/;

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validOpenActionDestination(destination, objects) {
    if (!Array.isArray(destination) || destination.length < 2) return false;
    const [page, kind, ...extras] = destination;
    if (typeof page !== 'string' || !OBJECT_REF.test(page) || typeof kind !== 'string'
        || !Object.hasOwn(DEST_ARITY, kind) || extras.length !== DEST_ARITY[kind]) return false;
    if (!extras.every((item) => item === null || (typeof item === 'number' && Number.isFinite(item)))) return false;
    const target = Object.hasOwn(objects, `obj:${page}`) ? objects[`obj:${page}`] : undefined;
    return isPlainObject(target?.value) && target.value['/Type'] === '/Page';
}

// Só o /OpenAction do objeto Catálogo, em forma de destino explícito para uma página, é aceito.
function catalogHasActiveContent(catalog, objects) {
    return Object.entries(catalog).some(([key, item]) => key === '/OpenAction'
        ? !validOpenActionDestination(item, objects)
        : ACTIVE_NAMES.has(key) || hasActiveContent(item));
}

function pdfStructureHasActiveContent(objects) {
    return Object.entries(objects).some(([key, entry]) => {
        const value = entry?.value;
        if (OBJECT_KEY.test(key) && isPlainObject(value) && value['/Type'] === '/Catalog') {
            return Object.keys(entry).some((name) => name !== 'value' && hasActiveContent(entry[name]))
                || catalogHasActiveContent(value, objects);
        }
        return ACTIVE_NAMES.has(key) || hasActiveContent(entry);
    });
}

async function inspectPdfFile({ filePath, expectedSha256, pdfCheckerPath, clamavPath, runCommand: runner = runCommand }) {
    if (typeof filePath !== 'string' || !filePath || !/^[a-f0-9]{64}$/i.test(expectedSha256 || '')) {
        return { outcome: 'rejected', reason: 'invalid_input' };
    }
    const digest = await boundedSha256(filePath);
    if (digest.error === 'oversize' || digest.error === 'invalid_file') {
        return { outcome: 'rejected', reason: digest.error };
    }
    if (digest.error) return { outcome: 'transient', reason: digest.error };
    if (digest.sha256 !== expectedSha256.toLowerCase()) {
        return { outcome: 'rejected', reason: 'hash_mismatch' };
    }
    if (!pdfCheckerPath || !clamavPath) return { outcome: 'transient', reason: 'tool_unavailable', sha256: digest.sha256 };

    const pdf = await runner(pdfCheckerPath, ['--json=2', '--json-stream-data=none', '--json-key=qpdf', filePath],
        { timeoutMs: TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT_BYTES });
    if (!pdf || pdf.error) return { outcome: 'transient', reason: 'pdf_checker_failure', sha256: digest.sha256 };
    if (pdf.code !== 0) return { outcome: 'rejected', reason: 'invalid_pdf', sha256: digest.sha256 };
    let structure;
    try {
        structure = JSON.parse(pdf.stdout);
        if (!structure || !Array.isArray(structure.qpdf) || structure.qpdf.length !== 2
            || structure.qpdf[0]?.jsonversion !== 2
            || !structure.qpdf[1] || typeof structure.qpdf[1] !== 'object') {
            throw new Error('invalid qpdf JSON v2');
        }
    } catch {
        return { outcome: 'transient', reason: 'pdf_checker_output', sha256: digest.sha256 };
    }
    if (pdfStructureHasActiveContent(structure.qpdf[1])) return { outcome: 'rejected', reason: 'active_pdf', sha256: digest.sha256 };

    const antivirus = await runner(clamavPath, ['--no-summary', '--infected', filePath],
        { timeoutMs: TIMEOUT_MS, maxOutputBytes: 64 * 1024 });
    if (!antivirus || antivirus.error) return { outcome: 'transient', reason: 'antivirus_failure', sha256: digest.sha256 };
    if (antivirus.code === 1) return { outcome: 'rejected', reason: 'malware', sha256: digest.sha256 };
    if (antivirus.code !== 0) return { outcome: 'transient', reason: 'antivirus_failure', sha256: digest.sha256 };
    const finalDigest = await boundedSha256(filePath);
    if (finalDigest.error || finalDigest.sha256 !== digest.sha256) {
        return { outcome: 'transient', reason: 'changed_file', sha256: digest.sha256 };
    }
    return { outcome: 'clean', reason: 'inspected', sha256: digest.sha256 };
}

module.exports = { inspectPdfFile, runCommand, MAX_FILE_BYTES };
