'use strict';

const { HttpError } = require('../errors');

function notFound(req, _res, next) {
    next(new HttpError(404, 'ROUTE_NOT_FOUND', `Rota não encontrada: ${req.method} ${req.path}.`));
}

function errorHandler(logger = console) {
    return function handleError(error, req, res, _next) {
        const isHttpError = error instanceof HttpError;
        const isBadJson = error instanceof SyntaxError && error.status === 400 && 'body' in error;
        const status = isBadJson ? 400 : (isHttpError ? error.status : 500);
        const code = isBadJson ? 'INVALID_JSON' : (isHttpError ? error.code : 'INTERNAL_ERROR');
        const message = status < 500
            ? (isBadJson ? 'O corpo da requisição contém JSON inválido.' : error.message)
            : 'Erro interno do servidor.';

        if (status >= 500) {
            logger.error(JSON.stringify({
                level: 'error',
                event: 'request_failed',
                requestId: req.requestId,
                code,
                message: error.message,
                stack: process.env.NODE_ENV === 'production' ? undefined : error.stack,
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
