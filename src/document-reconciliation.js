'use strict';

const { storageAbsenceConfirmed } = require('./storage-absence');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = new RegExp(`^${UUID}$`, 'i');
const ORIGINAL_KEY = new RegExp(`^${UUID}/${UUID}/original\\.(?:pdf|docx)$`, 'i');
const BUCKET = 'documentos-tca';

function validClaim(task) {
    return task && typeof task === 'object' && !Array.isArray(task)
        && ID.test(task.id_requisicao || '') && ID.test(task.posse || '')
        && typeof task.chave_original === 'string' && ORIGINAL_KEY.test(task.chave_original);
}

// The private Storage client stays inside this adapter. No prefix or caller-supplied bucket is accepted.
function createDocumentReconciliationStorage(client) {
    if (!client?.storage || typeof client.storage.from !== 'function') {
        throw new TypeError('invalid_reconciliation_storage_client');
    }
    return Object.freeze({
        async removeExact(key) {
            if (typeof key !== 'string' || !ORIGINAL_KEY.test(key)) {
                throw new TypeError('invalid_reconciliation_storage_key');
            }
            const bucket = client.storage.from(BUCKET);
            if (!bucket || typeof bucket.remove !== 'function' || typeof bucket.exists !== 'function') {
                throw new Error('reconciliation_storage_unavailable');
            }
            const removed = await bucket.remove([key]);
            if (removed?.error !== null || !Array.isArray(removed.data)) {
                throw new Error('reconciliation_storage_removal_unconfirmed');
            }
            const checked = await bucket.exists(key);
            if (!storageAbsenceConfirmed(checked)) {
                throw new Error('reconciliation_storage_absence_unconfirmed');
            }
            return true;
        }
    });
}

// Run manually for one leased reservation; uncertain Storage or DB outcomes propagate for lease retry.
async function reconcileOneExpiredUpload({ queue, storage } = {}) {
    if (!queue || typeof queue.claim !== 'function' || typeof queue.finish !== 'function'
        || !storage || typeof storage.removeExact !== 'function') {
        throw new TypeError('invalid_reconciliation_dependencies');
    }
    const task = await queue.claim();
    if (task == null) return { status: 'idle' };
    if (!validClaim(task)) throw new Error('invalid_reconciliation_claim');
    const removed = await storage.removeExact(task.chave_original);
    if (removed !== true) throw new Error('reconciliation_storage_removal_unconfirmed');
    await queue.finish({ id_requisicao: task.id_requisicao, posse: task.posse, removido: true });
    return { status: 'removed', id_requisicao: task.id_requisicao };
}

module.exports = { createDocumentReconciliationStorage, reconcileOneExpiredUpload };
