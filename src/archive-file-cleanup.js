'use strict';
// J04: limpeza do bucket do acervo — remove do armazenamento arquivos nunca aprovados (descartado, reprovado,
// falhou, expirado). Mesmo padrão da limpeza de derivados DOCX: chave exata vinda do banco, ausência confirmada
// antes de concluir, nenhum prefixo/curinga, nenhum bucket fornecido pelo chamador.
const { storageAbsenceConfirmed } = require('./storage-absence');
const { localHost, literalDatabaseLoopback } = require('./document-worker-config');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = new RegExp(`^${UUID}$`, 'i');
const ARCHIVE_KEY = new RegExp(`^(${UUID})/(${UUID})/original\\.pdf$`, 'i');
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{2,62}$/;
const FORBIDDEN_LOGINS = ['postgres', 'service_role', 'sgtca_owner', 'sgtca_api', 'sgtca_document_worker', 'sgtca_upload_maintenance'];

function validClaim(task) {
    if (!task || typeof task !== 'object' || Array.isArray(task) || !ID.test(task.id_arquivo || '')
        || !ID.test(task.posse || '') || typeof task.chave !== 'string') return false;
    const match = ARCHIVE_KEY.exec(task.chave);
    // A chave pertence ao arquivo reivindicado: o segundo UUID é o id do arquivo.
    return !!match && match[2].toLowerCase() === task.id_arquivo.toLowerCase();
}

function createArchiveFileCleanupStorage(client, bucketName = 'acervo-tca') {
    if (!client?.storage || typeof client.storage.from !== 'function') throw new TypeError('invalid_archive_cleanup_storage_client');
    if (typeof bucketName !== 'string' || !BUCKET_NAME.test(bucketName) || bucketName === 'documentos-tca') {
        throw new TypeError('invalid_archive_cleanup_bucket');
    }
    return Object.freeze({
        async removeExact(key) {
            if (typeof key !== 'string' || !ARCHIVE_KEY.test(key)) throw new TypeError('invalid_archive_cleanup_storage_key');
            const bucket = client.storage.from(bucketName);
            if (!bucket || typeof bucket.remove !== 'function' || typeof bucket.exists !== 'function') {
                throw new Error('archive_cleanup_storage_unavailable');
            }
            const removed = await bucket.remove([key]);
            if (removed?.error !== null || !Array.isArray(removed.data)) throw new Error('archive_cleanup_removal_unconfirmed');
            const checked = await bucket.exists(key);
            if (!storageAbsenceConfirmed(checked)) throw new Error('archive_cleanup_absence_unconfirmed');
            return true;
        }
    });
}

async function cleanupOneArchiveFile({ queue, storage } = {}) {
    if (!queue || typeof queue.claim !== 'function' || typeof queue.finish !== 'function'
        || !storage || typeof storage.removeExact !== 'function') throw new TypeError('invalid_archive_cleanup_dependencies');
    const task = await queue.claim();
    if (task == null) return { status: 'idle' };
    if (!validClaim(task)) throw new Error('invalid_archive_cleanup_claim');
    if (await storage.removeExact(task.chave) !== true) throw new Error('archive_cleanup_removal_unconfirmed');
    await queue.finish({ id_arquivo: task.id_arquivo, posse: task.posse, removido: true });
    return { status: 'removed', id_arquivo: task.id_arquivo };
}

async function loadArchiveCleanupConfig(env = process.env) {
    try {
        const databaseUrl = env.ARCHIVE_CLEANUP_DATABASE_URL;
        const db = new URL(databaseUrl);
        if (!['postgres:', 'postgresql:'].includes(db.protocol) || !db.hostname || !db.username || !db.password
            || db.pathname.length < 2 || db.search || db.hash || /[\s\0]/.test(databaseUrl)
            || !literalDatabaseLoopback(databaseUrl, db)
            || FORBIDDEN_LOGINS.includes(decodeURIComponent(db.username))) throw Error();
        const storageUrl = env.ARCHIVE_CLEANUP_STORAGE_URL;
        const storage = new URL(storageUrl);
        const literalHttpHost = typeof storageUrl === 'string'
            ? /^http:\/\/(\[[^\]]+\]|[^:/?#]+)(?::[0-9]+)?\/?$/i.exec(storageUrl)?.[1] : null;
        if (/[\s\0]/.test(storageUrl) || storage.username || storage.password || storage.search || storage.hash
            || !['', '/'].includes(storage.pathname) || (storage.protocol !== 'https:'
                && !(storage.protocol === 'http:' && literalHttpHost?.toLowerCase() === storage.hostname
                    && localHost(storage.hostname)))) throw Error();
        const storageKey = env.ARCHIVE_CLEANUP_STORAGE_KEY;
        if (typeof storageKey !== 'string' || !storageKey.trim() || /[\s\0]/.test(storageKey)) throw Error();
        const bucket = env.ARCHIVE_CLEANUP_BUCKET ?? 'acervo-tca';
        if (!BUCKET_NAME.test(bucket) || bucket === 'documentos-tca') throw Error();
        return Object.freeze({ databaseUrl, storageUrl, storageKey, bucket });
    } catch { throw new Error('archive_cleanup_configuration_invalid'); }
}

module.exports = { cleanupOneArchiveFile, createArchiveFileCleanupStorage, loadArchiveCleanupConfig, validClaim };
