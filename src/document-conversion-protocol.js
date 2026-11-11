'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');
const { validateWorkerTempRoot } = require('./document-worker-config');

const MAGIC = Buffer.from('SGTCADOCX1\n');
const MAX_PDF_BYTES = 15 * 1024 * 1024;
// Hard ceiling for the signature database age; callers may only tighten it.
const MAX_DATABASE_AGE_MS = 24 * 3600000;
const REASONS = Object.freeze({
    rejected: ['estrutura_invalida', 'malware', 'hash_divergente', 'conteudo_ativo', 'limite_documento'],
    transient: ['scanner_indisponivel', 'timeout', 'erro_leitura', 'conversor_indisponivel', 'saida_invalida', 'erro_armazenamento', 'erro_interno']
});
const hashPattern = /^[a-f0-9]{64}$/;
const fail = () => { throw new Error('invalid_conversion_frame'); };

// Headers are deliberately flat. Tokenizing before JSON.parse also rejects duplicate
// keys (including escaped spellings) rather than accepting JSON's last-key-wins rule.
function parseFlatJson(bytes) {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const token = /\s*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|[{}:,])/gy;
    let offset = 0;
    const next = () => { token.lastIndex = offset; const match = token.exec(source); if (!match) fail(); offset = token.lastIndex; return match[1]; };
    if (next() !== '{') fail();
    const keys = new Set();
    let key = next();
    if (key !== '}') while (true) {
        if (!key.startsWith('"')) fail();
        const decoded = JSON.parse(key);
        if (keys.has(decoded)) fail();
        keys.add(decoded);
        if (next() !== ':') fail();
        const value = next();
        if (['{', '}', ':', ','].includes(value)) fail();
        const end = next();
        if (end === '}') break;
        if (end !== ',') fail();
        key = next();
    }
    if (source.slice(offset).trim()) fail();
    return JSON.parse(source);
}

function validateHeader(header, expectedHash, now = Date.now(), maxAgeMs = MAX_DATABASE_AGE_MS) {
    const cleanKeys = 'clamavVersion,databaseTimestamp,databaseVersion,inputSha256,libreOfficeVersion,outcome,outputSha256,outputSize,pages,qpdfVersion,schema';
    if (!header || header.schema !== 1) fail();
    if (header.outcome !== 'clean') {
        if (Object.keys(header).sort().join(',') !== 'outcome,reason,schema'
            || !Object.hasOwn(REASONS, header.outcome) || !REASONS[header.outcome].includes(header.reason)) fail();
        return header;
    }
    if (Object.keys(header).sort().join(',') !== cleanKeys
        || !hashPattern.test(header.inputSha256) || header.inputSha256 !== expectedHash
        || !hashPattern.test(header.outputSha256) || !Number.isSafeInteger(header.outputSize)
        || header.outputSize < 1 || header.outputSize > MAX_PDF_BYTES
        || !Number.isSafeInteger(header.pages) || header.pages < 1 || header.pages > 300) fail();
    validateToolEvidence(header, now, maxAgeMs);
    return header;
}

function validateToolEvidence(header, now = Date.now(), maxAgeMs = MAX_DATABASE_AGE_MS) {
    for (const key of ['libreOfficeVersion', 'qpdfVersion', 'clamavVersion']) {
        if (typeof header[key] !== 'string' || !header[key].trim() || header[key].length > 80 || /[\x00-\x1f\x7f]/.test(header[key])) fail();
    }
    const stamp = header.databaseTimestamp;
    const timestamp = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
    if (!Number.isSafeInteger(header.databaseVersion) || header.databaseVersion < 1
        || typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(stamp)
        || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().replace('.000Z', 'Z') !== stamp.replace('.000Z', 'Z')
        || timestamp > now || now - timestamp > maxAgeMs) fail();
    return header;
}

async function consumeConversionFrame(stream, { tempRoot, expectedHash, signal, now, maxAgeMs = MAX_DATABASE_AGE_MS, openFile = fs.open } = {}) {
    if (typeof expectedHash !== 'string' || !hashPattern.test(expectedHash)) fail();
    const root = await validateWorkerTempRoot(tempRoot);
    if (signal?.aborted) { stream.destroy?.(); throw new Error('conversion_cancelled'); }
    let pending = Buffer.alloc(0), header, headerSize, outputPath, handle;
    let size = 0;
    const hash = createHash('sha256');
    let prefix = Buffer.alloc(0);
    const iterator = stream[Symbol.asyncIterator]();
    let cancel;
    // A stalled pipe must be cancellable even when it never emits another chunk.
    const cancelled = new Promise((_, reject) => { cancel = () => {
        stream.destroy?.();
        reject(new Error('conversion_cancelled'));
    }; });
    signal?.addEventListener('abort', cancel, { once: true });
    try {
        while (true) {
            const { value, done } = await Promise.race([iterator.next(), cancelled]);
            if (done) break;
            if (signal?.aborted) throw new Error('conversion_cancelled');
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
            let bytes = chunk;
            if (!header) {
                // Accumulate only the bounded magic/length/header, never the PDF.
                const needed = headerSize === undefined ? MAGIC.length + 4 : MAGIC.length + 4 + headerSize;
                const take = Math.min(bytes.length, needed - pending.length);
                pending = Buffer.concat([pending, bytes.subarray(0, take)]);
                bytes = bytes.subarray(take);
                if (pending.length >= MAGIC.length + 4 && headerSize === undefined) {
                    if (!pending.subarray(0, MAGIC.length).equals(MAGIC)) fail();
                    headerSize = pending.readUInt32BE(MAGIC.length);
                    if (!headerSize || headerSize > 4096) fail();
                }
                if (headerSize !== undefined && pending.length < MAGIC.length + 4 + headerSize && bytes.length) {
                    const amount = Math.min(bytes.length, MAGIC.length + 4 + headerSize - pending.length);
                    pending = Buffer.concat([pending, bytes.subarray(0, amount)]);
                    bytes = bytes.subarray(amount);
                }
                if (headerSize === undefined || pending.length < MAGIC.length + 4 + headerSize) continue;
                header = validateHeader(parseFlatJson(pending.subarray(MAGIC.length + 4)), expectedHash, now, maxAgeMs);
                pending = undefined;
                if (header.outcome === 'clean') {
                    outputPath = path.join(root, `${randomUUID()}.pdf`);
                    handle = await openFile(outputPath, 'wx', 0o600);
                }
            }
            if (bytes.length) {
                if (header.outcome !== 'clean' || size + bytes.length > header.outputSize) fail();
                if (prefix.length < 5) prefix = Buffer.concat([prefix, bytes.subarray(0, 5 - prefix.length)]);
                let written = 0;
                while (written < bytes.length) {
                    const result = await handle.write(bytes, written, bytes.length - written);
                    if (!Number.isInteger(result.bytesWritten) || result.bytesWritten <= 0 || result.bytesWritten > bytes.length - written) fail();
                    written += result.bytesWritten;
                }
                hash.update(bytes); size += bytes.length;
            }
        }
        if (signal?.aborted || !header) fail();
        if (header.outcome === 'clean' && (size !== header.outputSize || hash.digest('hex') !== header.outputSha256 || prefix.toString('ascii') !== '%PDF-')) fail();
        if (handle) { await handle.close(); handle = undefined; }
        // This is a parsed transport result, not approval. Caller must still verify
        // process exit and confirmed container removal before using the file.
        return { header, outputPath };
    } catch (error) {
        stream.destroy?.();
        // Do not wait for an uncooperative generator's pending read to finish.
        try { Promise.resolve(iterator.return?.()).catch(() => {}); } catch {}
        if (handle) await handle.close().catch(() => {});
        if (outputPath) await fs.unlink(outputPath).catch(() => {});
        throw error;
    } finally {
        signal?.removeEventListener('abort', cancel);
    }
}

module.exports = { MAGIC, MAX_PDF_BYTES, REASONS, parseFlatJson, validateHeader, validateToolEvidence, consumeConversionFrame };
