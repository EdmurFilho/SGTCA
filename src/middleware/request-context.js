'use strict';

const { randomUUID } = require('node:crypto');

function requestContext(req, res, next) {
    const incoming = req.get('x-request-id');
    const requestId = typeof incoming === 'string' && /^[a-zA-Z0-9._-]{8,100}$/.test(incoming)
        ? incoming
        : randomUUID();

    req.requestId = requestId;
    res.set('x-request-id', requestId);
    next();
}

function requestLogger(logger = console) {
    return function logRequest(req, res, next) {
        const startedAt = process.hrtime.bigint();
        res.once('finish', () => {
            const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
            logger.log(JSON.stringify({
                level: 'info',
                event: 'http_request',
                requestId: req.requestId,
                method: req.method,
                path: req.path,
                status: res.statusCode,
                durationMs: Number(durationMs.toFixed(1)),
            }));
        });
        next();
    };
}

module.exports = { requestContext, requestLogger };
