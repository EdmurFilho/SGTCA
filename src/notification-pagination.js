'use strict';

const { HttpError } = require('./errors');
const { UUID_PATTERN } = require('./validation');

function invalidPage() {
    return new HttpError(400, 'INVALID_NOTIFICATION_PAGE', 'A página de notificações é inválida. Atualize a lista.');
}

function notificationPage({ limit = 20, cursor, unread = 'false' }) {
    if (!['string', 'number'].includes(typeof limit) || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(String(limit))) throw invalidPage();
    if (unread !== 'true' && unread !== 'false') throw invalidPage();
    let boundary = null;
    if (cursor !== undefined) {
        if (typeof cursor !== 'string' || cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalidPage();
        try { boundary = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw invalidPage(); }
        // Only these strictly validated values enter the PostgREST keyset expression.
        // Preserve microseconds: Date.toISOString() would truncate the database timestamp.
        if (!boundary || typeof boundary.id !== 'string' || !UUID_PATTERN.test(boundary.id)
            || typeof boundary.time !== 'string'
            || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(boundary.time)
            || !Number.isFinite(Date.parse(boundary.time))
            || new Date(boundary.time).toISOString().slice(0, 10) !== boundary.time.slice(0, 10)) throw invalidPage();
    }
    return { limit: Number(limit), boundary, unread: unread === 'true' };
}

function notificationCursor(item) {
    return Buffer.from(JSON.stringify({ time: item.criado_em, id: item.id })).toString('base64url');
}

module.exports = { notificationPage, notificationCursor };
