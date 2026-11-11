'use strict';

const { randomUUID } = require('node:crypto');

const REQUEST_ID_PATTERN = /^[a-zA-Z0-9._-]{8,100}$/;

function validatedRequestId(req) {
    return typeof req.requestId === 'string' && REQUEST_ID_PATTERN.test(req.requestId)
        ? req.requestId
        : 'UNIDENTIFIED_REQUEST';
}

function safeRoute(req) {
    const routePath = req.route && typeof req.route.path === 'string'
        ? req.route.path
        : null;
    const baseUrl = typeof req.baseUrl === 'string' ? req.baseUrl : '';
    if (!routePath || !/^\/?[^?\r\n]*$/.test(routePath) || !/^\/?[^?\r\n]*$/.test(baseUrl)) {
        return 'UNIDENTIFIED_ROUTE';
    }
    return `${baseUrl}${routePath}` || 'UNIDENTIFIED_ROUTE';
}

function requestContext(req, res, next) {
    const incoming = req.get('x-request-id');
    const requestId = typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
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
                requestId: validatedRequestId(req),
                method: req.method,
                path: safeRoute(req),
                status: res.statusCode,
                durationMs: Number(durationMs.toFixed(1)),
            }));
        });
        next();
    };
}

module.exports = { requestContext, requestLogger };
