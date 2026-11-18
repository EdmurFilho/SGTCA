'use strict';

const { HttpError } = require('../errors');
const { runWithAuth } = require('../infra/auth-context');

function bearerToken(header) {
    if (typeof header !== 'string') return null;
    const match = header.match(/^Bearer ([^\s]+)$/i);
    if (!match || match[1].length > 8192) return null;
    return match[1];
}

// F1-M: o token é validado UMA vez por requisição. O limite geral (que precisa saber de quem é o pedido antes das
// rotas) e o authenticate das rotas compartilham o mesmo resultado, guardado em req sob um símbolo privado.
// Só vale para o mesmo token e o mesmo serviço; cliente nenhum consegue escrever nesse símbolo.
const RESOLVED = Symbol('metis.auth.resolved');

function resolveAuth(service, req) {
    const token = bearerToken(req.headers.authorization);
    if (!token) return null;
    const cached = req[RESOLVED];
    if (cached && cached.token === token && cached.service === service) return cached.promise;
    const promise = Promise.resolve().then(() => service.authenticate(token));
    promise.catch(() => {}); // o erro é tratado por quem aguarda; evita rejeição não tratada
    req[RESOLVED] = { token, service, promise };
    return promise;
}

function authentication(service) {
    return async function authenticateRequest(req, res, next) {
        res.set('Cache-Control', 'no-store');
        try {
            const pending = resolveAuth(service, req);
            if (!pending) {
                throw new HttpError(401, 'AUTH_REQUIRED', 'Autenticação necessária.');
            }

            req.auth = await pending;
            // 066: o restante da requisição roda com o instante de autenticação da sessão (lido pelo gateway).
            runWithAuth({ authTime: req.auth.authTime ?? null, aal: req.auth.aal ?? null, mfa: req.auth.mfaEnrolled === true, mfaRecent: req.auth.mfaRecent === true }, () => next());
        } catch (error) {
            next(error);
        }
    };
}

module.exports = { authentication, bearerToken, resolveAuth };
