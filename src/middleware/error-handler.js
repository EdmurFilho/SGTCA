'use strict';

const { HttpError } = require('../errors');

const REQUEST_ID_PATTERN = /^[a-zA-Z0-9._-]{8,100}$/;

function safeRequestId(req) {
    return typeof req.requestId === 'string' && REQUEST_ID_PATTERN.test(req.requestId)
        ? req.requestId
        : 'UNIDENTIFIED_REQUEST';
}

function notFound(req, _res, next) {
    next(new HttpError(404, 'ROUTE_NOT_FOUND', `Rota não encontrada: ${req.method} ${req.path}.`));
}

function errorHandler(logger = console) {
    return function handleError(error, req, res, _next) {
        const isHttpError = error instanceof HttpError;
        const isBadJson = error instanceof SyntaxError && error.status === 400 && 'body' in error;
        const isTooLarge = error?.type === 'entity.too.large';
        const status = isTooLarge ? 413 : (isBadJson ? 400 : (isHttpError ? error.status : 500));
        const code = isTooLarge ? 'FILE_TOO_LARGE' : (isBadJson ? 'INVALID_JSON' : (isHttpError ? error.code : 'INTERNAL_ERROR'));
        const message = isHttpError
            ? error.message
            : (status < 500
                ? (isTooLarge ? 'O arquivo excede o limite permitido.' : (isBadJson ? 'O corpo da requisição contém JSON inválido.' : error.message))
                : 'Erro interno do servidor.');

        if (status >= 500) {
            logger.error(JSON.stringify({
                level: 'error',
                event: 'request_failed',
                requestId: safeRequestId(req),
                code,
                status,
            }));
        }

        if (res.headersSent) return;
        res.status(status).json({
            error: message,
            code,
            requestId: req.requestId,
        });
    };
}

module.exports = { errorHandler, notFound };
