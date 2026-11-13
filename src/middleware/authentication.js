'use strict';

const { HttpError } = require('../errors');
const { runWithAuth } = require('../infra/auth-context');

function bearerToken(header) {
    if (typeof header !== 'string') return null;
    const match = header.match(/^Bearer ([^\s]+)$/i);
    if (!match || match[1].length > 8192) return null;
    return match[1];
}

function authentication(service) {
    return async function authenticateRequest(req, res, next) {
        res.set('Cache-Control', 'no-store');
        try {
            const token = bearerToken(req.headers.authorization);
            if (!token) {
                throw new HttpError(401, 'AUTH_REQUIRED', 'Autenticação necessária.');
            }

            req.auth = await service.authenticate(token);
            // 066: o restante da requisição roda com o instante de autenticação da sessão (lido pelo gateway).
            runWithAuth({ authTime: req.auth.authTime ?? null, aal: req.auth.aal ?? null, mfa: req.auth.mfaEnrolled === true, mfaRecent: req.auth.mfaRecent === true }, () => next());
        } catch (error) {
            next(error);
        }
    };
}

module.exports = { authentication, bearerToken };
