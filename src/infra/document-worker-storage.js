'use strict';

const { MAX_FILE_BYTES } = require('../document-inspection');

const BUCKET = 'documentos-tca';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ORIGINAL_KEY = new RegExp(`^${UUID}/${UUID}/original\\.(?:pdf|docx)$`, 'i');
// Derived PDF: <projeto>/<tentativa>/conversoes/<execucao>/documento.pdf (three UUIDs, nothing else).
const DERIVED_KEY = new RegExp(`^${UUID}/${UUID}/conversoes/${UUID}/documento\\.pdf$`, 'i');

// deadlineMs may only shorten the production deadline (useful for local fault tests).
function createDocumentWorkerStorage(client, { deadlineMs = 15000, bucket: bucketName = BUCKET } = {}) {
    // J04/A2: o acervo usa bucket privado próprio; o padrão continua sendo o bucket documental dos projetos.
    if (typeof bucketName !== 'string' || !/^[a-z0-9][a-z0-9.-]{2,62}$/.test(bucketName)) throw new TypeError('invalid_document_storage_bucket');
    if (!client?.storage || typeof client.storage.from !== 'function') {
        throw new TypeError('invalid_document_storage_client');
    }
    if (!Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 15000) {
        throw new TypeError('invalid_document_storage_deadline');
    }

    // A per-call deadline may only shorten the adapter deadline (remaining execution budget).
    function callDeadline(options) {
        const requested = options?.deadlineMs;
        if (requested === undefined) return deadlineMs;
        if (!Number.isInteger(requested) || requested < 1) throw new Error('invalid_document_storage_deadline');
        return Math.min(deadlineMs, requested);
    }

    async function openStream(key, pattern, options) {
        {
            if (typeof key !== 'string' || !pattern.test(key)) {
                throw new Error('invalid_document_storage_key');
            }
            const effectiveDeadline = callDeadline(options);
            const bucket = client.storage.from(bucketName);
            if (!bucket || typeof bucket.download !== 'function') {
                throw new Error('document_storage_unavailable');
            }
            const controller = new AbortController();
            let reader;
            let finished = false;
            let expired = false;
            let rejectDeadline;
            const deadline = new Promise((resolve, reject) => { rejectDeadline = reject; });
            // The deadline also runs while the consumer is paused between chunks.
            // Attach a handler now so expiration without a pending read is safe.
            deadline.catch(() => {});
            const cancelReader = () => {
                if (reader) {
                    try {
                        Promise.resolve(reader.cancel()).catch(() => {}).finally(() => {
                            try { reader.releaseLock(); } catch { /* a read is still settling */ }
                        });
                    } catch { /* already released */ }
                }
            };
            const timer = setTimeout(() => {
                expired = true;
                controller.abort();
                cancelReader();
                rejectDeadline(new Error('document_storage_unavailable'));
            }, effectiveDeadline);
            const finish = () => {
                finished = true;
                clearTimeout(timer);
                controller.abort();
                cancelReader();
            };
            let data;
            try {
                const response = await Promise.race([bucket.download(key, {}, { signal: controller.signal }), deadline]);
                data = response?.data;
                if (response?.error || expired || !(data instanceof Blob) || data.size < 1 || data.size > MAX_FILE_BYTES
                    || typeof data.stream !== 'function') throw new Error('document_storage_unavailable');
                reader = data.stream().getReader();
            } catch {
                finish();
                throw new Error('document_storage_unavailable');
            }

            // The SDK returns a Blob; the worker consumes its stream and applies a second byte limit.
            // Keep Storage credentials in this adapter, never in the scanner command environment.
            // A custom iterator makes return() clean up even before the first next().
            let total = 0;
            return {
                [Symbol.asyncIterator]() { return this; },
                async next() {
                    if (expired) throw new Error('document_storage_unavailable');
                    if (finished) return { done: true };
                    try {
                        const result = await Promise.race([reader.read(), deadline]);
                        if (expired) throw new Error('document_storage_unavailable');
                        if (result.done) {
                            if (total !== data.size) throw new Error('document_storage_size_mismatch');
                            finish();
                            return { done: true };
                        }
                        const chunk = result.value;
                        if (!(chunk instanceof Uint8Array)) throw new Error('document_storage_invalid_chunk');
                        total += chunk.byteLength;
                        if (total > MAX_FILE_BYTES) throw new Error('document_storage_oversize');
                        return { value: chunk, done: false };
                    } catch {
                        finish();
                        throw new Error('document_storage_unavailable');
                    }
                },
                async return() { finish(); return { done: true }; },
                async throw() { finish(); throw new Error('document_storage_unavailable'); }
            };
        }
    }

    return {
        openReadStream(key, options) { return openStream(key, ORIGINAL_KEY, options); },
        // Read-back of the exact derived object, used only to confirm an ambiguous upload.
        openDerivedReadStream(key, options) { return openStream(key, DERIVED_KEY, options); },
        // Exact-key, create-only write of a derived PDF. Never overwrites or removes.
        // Resolves 'created' only on an unambiguous SDK success; any other outcome
        // (error object, timeout, thrown error) is 'uncertain' and must be verified by read-back.
        async writeDerivedPdf({ key, bytes, deadlineMs: requested } = {}) {
            if (typeof key !== 'string' || !DERIVED_KEY.test(key)) throw new Error('invalid_document_storage_key');
            if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_FILE_BYTES
                || Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(5, bytes.byteLength)).toString('latin1') !== '%PDF-') {
                throw new Error('invalid_document_storage_body');
            }
            const effectiveDeadline = callDeadline({ deadlineMs: requested });
            const bucket = client.storage.from(bucketName);
            if (!bucket || typeof bucket.upload !== 'function') return 'uncertain';
            let timer;
            const expired = new Promise(resolve => { timer = setTimeout(() => resolve('uncertain'), effectiveDeadline); });
            try {
                const outcome = await Promise.race([
                    Promise.resolve(bucket.upload(key, bytes, { contentType: 'application/pdf', upsert: false }))
                        .then(response => (response && !response.error && response.data
                            && (response.data.path === undefined || response.data.path === key)) ? 'created' : 'uncertain',
                        () => 'uncertain'),
                    expired]);
                return outcome;
            } catch { return 'uncertain'; }
            finally { clearTimeout(timer); }
        }
    };
}

module.exports = { createDocumentWorkerStorage, DERIVED_KEY };
