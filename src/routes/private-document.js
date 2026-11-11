'use strict';

const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

function safeFileName(value, mimeType) {
    const extension = mimeType === 'application/pdf' ? '.pdf' : '.docx';
    const cleaned = typeof value === 'string'
        ? value.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\<>:"|?*]/g, '_').trim().slice(0, 120)
        : '';
    if (!cleaned || /^\.+$/.test(cleaned)) return `documento${extension}`;
    return cleaned.toLowerCase().endsWith(extension) ? cleaned : `${cleaned}${extension}`;
}

async function sendPrivateDocument(res, document) {
    const fileName = safeFileName(document.fileName, document.mimeType);
    const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const encoded = encodeURIComponent(fileName).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.set({
        'Content-Type': document.mimeType,
        'Content-Length': String(document.size),
        'Content-Disposition': `${document.preview ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': 'none',
    });
    await pipeline(Readable.fromWeb(document.blob.stream()), res);
}

module.exports = { sendPrivateDocument };
