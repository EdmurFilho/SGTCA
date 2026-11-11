'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { isIP } = require('node:net');
const { storageAbsenceConfirmed } = require('./storage-absence');
const { localHost, literalDatabaseLoopback } = require('./document-worker-config');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = new RegExp(`^${UUID}$`, 'i');
const DERIVED_KEY = new RegExp(`^(${UUID})/(${UUID})/conversoes/(${UUID})/documento\\.pdf$`, 'i');
const BUCKET = 'documentos-tca';
const FORBIDDEN_LOGINS = ['postgres', 'service_role', 'sgtca_owner', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'];

function validClaim(task) {
    if (!task || typeof task !== 'object' || Array.isArray(task) || !ID.test(task.id_execucao || '')
        || !ID.test(task.posse || '') || typeof task.chave_pdf !== 'string') return false;
    const match = DERIVED_KEY.exec(task.chave_pdf);
    // The key must belong to the claimed execution: the identity is the third UUID.
    return !!match && match[3].toLowerCase() === task.id_execucao.toLowerCase();
}

// The private Storage client stays inside this adapter. Only an exact derived key may be removed:
// no prefix, no wildcard, no original object, no caller-supplied bucket.
function createDocxDerivativeCleanupStorage(client) {
    if (!client?.storage || typeof client.storage.from !== 'function') {
        throw new TypeError('invalid_docx_cleanup_storage_client');
    }
    return Object.freeze({
        async removeExact(key) {
            if (typeof key !== 'string' || !DERIVED_KEY.test(key)) throw new TypeError('invalid_docx_cleanup_storage_key');
            const bucket = client.storage.from(BUCKET);
            if (!bucket || typeof bucket.remove !== 'function' || typeof bucket.exists !== 'function') {
                throw new Error('docx_cleanup_storage_unavailable');
            }
            const removed = await bucket.remove([key]);
            if (removed?.error !== null || !Array.isArray(removed.data)) throw new Error('docx_cleanup_removal_unconfirmed');
            const checked = await bucket.exists(key);
            if (!storageAbsenceConfirmed(checked)) throw new Error('docx_cleanup_absence_unconfirmed');
            return true;
        }
    });
}

// One leased execution: remove the exact key, confirm absence, then conclude. Any uncertainty
// propagates and the lease simply expires; success is never declared before confirmed absence.
async function cleanupOneDocxDerivative({ queue, storage } = {}) {
    if (!queue || typeof queue.claim !== 'function' || typeof queue.finish !== 'function'
        || !storage || typeof storage.removeExact !== 'function') throw new TypeError('invalid_docx_cleanup_dependencies');
    const task = await queue.claim();
    if (task == null) return { status: 'idle' };
    if (!validClaim(task)) throw new Error('invalid_docx_cleanup_claim');
    if (await storage.removeExact(task.chave_pdf) !== true) throw new Error('docx_cleanup_removal_unconfirmed');
    await queue.finish({ id_execucao: task.id_execucao, posse: task.posse, removido: true });
    return { status: 'removed', id_execucao: task.id_execucao };
}

async function loadDocxCleanupConfig(env = process.env) {
    try {
        const databaseUrl = env.DOCX_CLEANUP_DATABASE_URL;
        const db = new URL(databaseUrl);
        if (!['postgres:', 'postgresql:'].includes(db.protocol) || !db.hostname || !db.username || !db.password
            || db.pathname.length < 2 || db.search || db.hash || /[\s\0]/.test(databaseUrl)
            || !literalDatabaseLoopback(databaseUrl, db)
            || FORBIDDEN_LOGINS.includes(decodeURIComponent(db.username))) throw Error();
        const storageUrl = env.DOCX_CLEANUP_STORAGE_URL;
        const storage = new URL(storageUrl);
        const literalHttpHost = typeof storageUrl === 'string'
            ? /^http:\/\/(\[[^\]]+\]|[^:/?#]+)(?::[0-9]+)?\/?$/i.exec(storageUrl)?.[1] : null;
        if (/[\s\0]/.test(storageUrl) || storage.username || storage.password || storage.search || storage.hash
            || !['', '/'].includes(storage.pathname) || (storage.protocol !== 'https:'
                && !(storage.protocol === 'http:' && literalHttpHost?.toLowerCase() === storage.hostname
                    && localHost(storage.hostname)))) throw Error();
        const storageKey = env.DOCX_CLEANUP_STORAGE_KEY;
        if (typeof storageKey !== 'string' || !storageKey.trim() || /[\s\0]/.test(storageKey)) throw Error();
        return Object.freeze({ databaseUrl, storageUrl, storageKey });
    } catch { throw new Error('docx_cleanup_configuration_invalid'); }
}

module.exports = { cleanupOneDocxDerivative, createDocxDerivativeCleanupStorage, loadDocxCleanupConfig, validClaim };
