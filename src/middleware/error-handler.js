'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('../errors');

// Página de erro para navegação. Nada vindo da requisição entra no HTML: só
// textos desta tabela fixa e um número de segundos calculado pelo servidor.
const ERROR_PAGES = Object.freeze({
    404: { titulo: 'Página não encontrada', texto: 'O endereço pode ter mudado ou estar digitado errado. Volte ao início e procure por lá.', retry: false },
    403: { titulo: 'Você não tem acesso a esta página', texto: 'Seu perfil não inclui esta área. Volte ao início ou fale com a coordenação se precisar dela.', retry: false },
    429: { titulo: 'Muitas tentativas em pouco tempo', texto: 'Para proteger o sistema, pausamos novos pedidos por um tempo. {{ESPERA}}', retry: true },
    500: { titulo: 'Algo deu errado do nosso lado', texto: 'Não foi culpa sua e nada foi perdido. Tente de novo em instantes; se continuar, avise a coordenação.', retry: true },
});
const RETRY_BUTTON = '\n        <a class="btn" href="">Tentar de novo</a>';
const TEMPLATE_PATH = path.resolve(__dirname, '..', '..', 'erro.html');
const NON_PAGE_PREFIXES = ['/api', '/auth', '/assets', '/vendor', '/health', '/version'];
let templateCache = null;

function loadTemplate() {
    if (templateCache === null) {
        try { templateCache = fs.readFileSync(TEMPLATE_PATH, 'utf8'); } catch { templateCache = ''; }
    }
    return templateCache;
}

function isNavigation(req) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const pathname = String(req.originalUrl || req.url || '').split(/[?#]/)[0].toLowerCase();
    if (NON_PAGE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return false;
    return /text\/html/i.test(String(req.headers?.accept || ''));
}

function waitText(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return 'Aguarde alguns minutos e tente de novo.';
    if (seconds < 60) return `Tente de novo em ${Math.ceil(seconds)} segundos.`;
    const minutes = Math.ceil(seconds / 60);
    return `Tente de novo em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
}

// Devolve true se respondeu com a página; false se o chamador deve responder JSON.
function sendErrorPage(req, res, status, { retryAfterSeconds = null } = {}) {
    const template = loadTemplate();
    const key = ERROR_PAGES[status] ? status : (status >= 500 ? 500 : null);
    if (!template || key === null) return false;
    const page = ERROR_PAGES[key];
    const values = {
        TITULO: page.titulo,
        TEXTO: page.texto,
        TENTAR_DE_NOVO: page.retry ? RETRY_BUTTON : '',
        ESPERA: key === 429 ? waitText(retryAfterSeconds) : '',
    };
    // Duas passadas, ambas com constantes: o texto traz {{ESPERA}}.
    const fill = (text) => text.replace(/\{\{([A-Z_]+)\}\}/g, (_m, name) => (name in values ? values[name] : ''));
    const html = fill(fill(template));
    res.status(status);
    res.set('Cache-Control', 'no-store');
    res.type('html').send(html);
    return true;
}

function rateLimitHandler(body) {
    return function limited(req, res) {
        const retryAfter = Number.parseInt(String(res.getHeader('Retry-After') ?? ''), 10);
        if (isNavigation(req) && sendErrorPage(req, res, 429, { retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : null })) return;
        res.status(429).json(body);
    };
}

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
        if (isNavigation(req) && sendErrorPage(req, res, status)) return;
        res.status(status).json({
            error: message,
            code,
            requestId: req.requestId,
        });
    };
}

module.exports = { errorHandler, notFound, rateLimitHandler, isNavigation };
