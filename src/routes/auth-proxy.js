'use strict';
// Proxy do Auth (implantação de teste, 11/11/2026). Com um único túnel público, o navegador fala só com a API.
// Encaminha SOMENTE o que o supabase-js usa nas páginas do SGTCA para o Supabase interno (Kong):
//   POST /auth/v1/token?grant_type=password|refresh_token, POST /auth/v1/logout, GET /auth/v1/user.
// Todo o resto de /auth/v1 responde 404 aqui; REST, Storage e o Kong continuam fechados ao público.
const express = require('express');
const rateLimit = require('express-rate-limit');

const FORWARDED_HEADERS = ['apikey', 'authorization', 'content-type', 'x-client-info', 'x-supabase-api-version'];
const GRANTS = new Set(['password', 'refresh_token']);
const LOGOUT_SCOPES = new Set(['global', 'local', 'others']);

function allowed(req) {
    const keys = Object.keys(req.query);
    if (req.method === 'POST' && req.path === '/token') {
        return keys.length === 1 && typeof req.query.grant_type === 'string' && GRANTS.has(req.query.grant_type);
    }
    if (req.method === 'POST' && req.path === '/logout') {
        return keys.length === 0 || (keys.length === 1 && typeof req.query.scope === 'string' && LOGOUT_SCOPES.has(req.query.scope));
    }
    if (req.method === 'GET' && req.path === '/user') return keys.length === 0;
    return false;
}

function authProxyRouter({ internalUrl, fetchImpl = fetch, timeoutMs = 10_000 }) {
    const router = express.Router();
    const target = new URL(internalUrl);
    const base = target.href.replace(/\/$/, '');
    // Tentativas de login por IP (o resto do Auth usa o limite global).
    const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        skip: req => !(req.path === '/token' && req.query.grant_type === 'password'),
        message: { error: 'Muitas tentativas de entrada. Aguarde alguns minutos.', code: 'RATE_LIMITED' } });
    router.use(loginLimiter);
    router.use(async (req, res) => {
        if (!allowed(req)) return res.status(404).json({ error: 'Não encontrado.', code: 'NOT_FOUND' });
        const headers = {};
        for (const name of FORWARDED_HEADERS) {
            const value = req.get(name);
            if (typeof value === 'string' && value.length <= 8192) headers[name] = value;
        }
        let body;
        if (req.method === 'POST') {
            if (req.body !== undefined && (typeof req.body !== 'object' || Array.isArray(req.body))) {
                return res.status(400).json({ error: 'Requisição inválida.', code: 'INVALID_BODY' });
            }
            body = JSON.stringify(req.body || {});
            headers['content-type'] = 'application/json';
        }
        const query = new URLSearchParams(req.query).toString();
        const url = `${base}/auth/v1${req.path}${query ? `?${query}` : ''}`;
        let upstream;
        try {
            upstream = await fetchImpl(url, { method: req.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
        } catch {
            return res.status(502).json({ error: 'O serviço de autenticação não respondeu. Tente novamente.', code: 'AUTH_UNAVAILABLE' });
        }
        const text = await upstream.text();
        if (text.length > 256 * 1024) return res.status(502).json({ error: 'Resposta inválida do serviço de autenticação.', code: 'AUTH_UNAVAILABLE' });
        res.status(upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status)
            .set('Cache-Control', 'no-store')
            .type(upstream.headers.get('content-type')?.startsWith('application/json') ? 'application/json' : 'text/plain')
            .send(text);
    });
    return router;
}

module.exports = { authProxyRouter, allowed };
