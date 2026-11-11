'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HttpError } = require('../src/errors');
const { errorHandler } = require('../src/middleware/error-handler');
const { requestContext, requestLogger } = require('../src/middleware/request-context');

function responseDouble() {
    return {
        headersSent: false,
        statusCode: 200,
        status(status) {
            this.statusCode = status;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        set(name, value) {
            this.headers = { ...(this.headers || {}), [name]: value };
        },
        once(event, callback) {
            this.listener = { event, callback };
        },
    };
}

function logCollector() {
    const entries = [];
    return {
        entries,
        error(value) { entries.push(JSON.parse(value)); },
        log(value) { entries.push(JSON.parse(value)); },
    };
}

test('erro interno sanitiza HTTP e mantém apenas campos permitidos no log', () => {
    const logger = logCollector();
    const req = { requestId: 'req-safe-123', method: 'GET' };
    const res = responseDouble();
    const secret = 'synthetic-password=senha-token-123';

    errorHandler(logger)(new Error(`falha de dependência ${secret}`), req, res, () => {});

    assert.deepEqual(res.body, {
        error: 'Erro interno do servidor.',
        code: 'INTERNAL_ERROR',
        requestId: 'req-safe-123',
    });
    assert.deepEqual(logger.entries, [{
        level: 'error',
        event: 'request_failed',
        requestId: 'req-safe-123',
        code: 'INTERNAL_ERROR',
        status: 500,
    }]);
    assert.equal(JSON.stringify(logger.entries).includes(secret), false);
});

test('erro HTTP controlado mantém mensagem pública e log 5xx não recebe request id não validado', () => {
    const logger = logCollector();
    const req = { requestId: 'id malicioso?token=sentinela', method: 'GET' };
    const res = responseDouble();

    errorHandler(logger)(new HttpError(503, 'DEPENDENCY_UNAVAILABLE', 'Serviço temporariamente indisponível.'), req, res, () => {});

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'Serviço temporariamente indisponível.');
    assert.equal(res.body.code, 'DEPENDENCY_UNAVAILABLE');
    assert.equal(res.body.requestId, 'id malicioso?token=sentinela');
    assert.deepEqual(logger.entries[0], {
        level: 'error',
        event: 'request_failed',
        requestId: 'UNIDENTIFIED_REQUEST',
        code: 'DEPENDENCY_UNAVAILABLE',
        status: 503,
    });
});

test('request logger registra padrão da rota conhecida e omite query e path recebido', () => {
    const logger = logCollector();
    const req = {
        requestId: 'req-route-123',
        method: 'GET',
        path: '/users/42?token=path-sentinel',
        baseUrl: '/api',
        route: { path: '/users/:id' },
    };
    const res = responseDouble();

    requestLogger(logger)(req, res, () => {});
    res.statusCode = 200;
    res.listener.callback();

    assert.deepEqual(logger.entries[0], {
        level: 'info',
        event: 'http_request',
        requestId: 'req-route-123',
        method: 'GET',
        path: '/api/users/:id',
        status: 200,
        durationMs: logger.entries[0].durationMs,
    });
    assert.equal(JSON.stringify(logger.entries[0]).includes('path-sentinel'), false);
});

test('request logger usa marcadores seguros para rota e correlação ausentes', () => {
    const logger = logCollector();
    const req = {
        requestId: 'token?secret=sentinel',
        method: 'POST',
        path: '/unknown?token=path-sentinel',
    };
    const res = responseDouble();

    requestLogger(logger)(req, res, () => {});
    res.statusCode = 404;
    res.listener.callback();

    assert.equal(logger.entries[0].requestId, 'UNIDENTIFIED_REQUEST');
    assert.equal(logger.entries[0].path, 'UNIDENTIFIED_ROUTE');
    assert.equal(logger.entries[0].status, 404);
    assert.equal(JSON.stringify(logger.entries[0]).includes('sentinel'), false);
});

test('request context aceita somente request id sintético validado e gera correlação nova', () => {
    const req = { get: () => 'token?secret=sentinel' };
    const res = responseDouble();
    let called = false;

    requestContext(req, res, () => { called = true; });

    assert.equal(called, true);
    assert.match(req.requestId, /^[a-f0-9-]{36}$/);
    assert.equal(res.headers['x-request-id'], req.requestId);
});
