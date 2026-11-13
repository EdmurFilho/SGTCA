'use strict';
// Proxy do Auth (implantação de teste, 11/11/2026). Com um único túnel público, o navegador fala só com a API.
// Encaminha SOMENTE o que o supabase-js usa nas páginas do SGTCA para o Supabase interno (Kong):
//   POST /auth/v1/token?grant_type=password|refresh_token, POST /auth/v1/logout, GET /auth/v1/user,
//   e a verificação em duas etapas TOTP (070): POST /factors, POST /factors/:id/challenge|verify, DELETE /factors/:id.
// Todo o resto de /auth/v1 responde 404 aqui; REST, Storage e o Kong continuam fechados ao público.
const express = require('express');
const rateLimit = require('express-rate-limit');

const FORWARDED_HEADERS = ['apikey', 'authorization', 'content-type', 'x-client-info', 'x-supabase-api-version'];
const GRANTS = new Set(['password', 'refresh_token']);
const LOGOUT_SCOPES = new Set(['global', 'local', 'others']);
const FACTOR = /^\/factors\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FACTOR_ACTION = /^\/factors\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(challenge|verify)$/i;

function allowed(req) {
    const keys = Object.keys(req.query);
    if (req.method === 'POST' && req.path === '/token') {
        return keys.length === 1 && typeof req.query.grant_type === 'string' && GRANTS.has(req.query.grant_type);
    }
    if (req.method === 'POST' && req.path === '/logout') {
        return keys.length === 0 || (keys.length === 1 && typeof req.query.scope === 'string' && LOGOUT_SCOPES.has(req.query.scope));
    }
    if (req.method === 'GET' && req.path === '/user') return keys.length === 0;
    if (keys.length !== 0) return false;
    if (req.method === 'POST' && req.path === '/factors') return true;
    if (req.method === 'POST' && FACTOR_ACTION.test(req.path)) return true;
    if (req.method === 'DELETE' && FACTOR.test(req.path)) return true;
    return false;
}

// 070: rotas de fator só depois de conferir a sessão no SGTCA (revogada → 401) e com regras extras:
// - cadastrar fator novo só quando a conta ainda não tem fator verificado (troca de celular = redefinição pelo gestor);
// - remover só fator NÃO verificado (sobras de cadastro interrompido).
// checkSession(token) → { factors: [{ id, status }] } ou lança erro com status 401/403.
function authProxyRouter({ internalUrl, fetchImpl = fetch, timeoutMs = 10_000, checkSession = null }) {
    const router = express.Router();
    const target = new URL(internalUrl);
    const base = target.href.replace(/\/$/, '');
    // Tentativas de login por IP (o resto do Auth usa o limite global).
    const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        skip: req => !(req.path === '/token' && req.query.grant_type === 'password'),
        message: { error: 'Muitas tentativas de entrada. Aguarde alguns minutos.', code: 'RATE_LIMITED' } });
    router.use(loginLimiter);
    // Códigos de 6 dígitos: limite por FATOR (força bruta) e um limite folgado por IP (escola atrás de um NAT).
    const tooMany = { error: 'Muitas tentativas de verificação. Aguarde alguns minutos.', code: 'RATE_LIMITED' };
    router.use(rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
        skip: req => !(req.method === 'POST' && /\/verify$/.test(req.path)),
        keyGenerator: req => `fator:${req.path.toLowerCase()}`, message: tooMany }));
    router.use(rateLimit({ windowMs: 15 * 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false,
        skip: req => !req.path.startsWith('/factors'), message: tooMany }));
    router.use(async (req, res, next) => {
        if (!req.path.startsWith('/factors') || !allowed(req)) return next();
        if (typeof checkSession !== 'function') return res.status(503).json({ error: 'Verificação indisponível.', code: 'AUTH_UNAVAILABLE' });
        const header = req.get('authorization') || '';
        const token = /^Bearer [A-Za-z0-9._-]{20,8192}$/.test(header) ? header.slice(7) : null;
        if (!token) return res.status(401).json({ error: 'Entre novamente.', code: 'UNAUTHENTICATED' });
        let session;
        try { session = await checkSession(token); }
        catch (error) {
            const status = error?.status === 401 || error?.status === 403 ? error.status : 503;
            return res.status(status).json({ error: status === 503 ? 'Verificação indisponível.' : 'Sessão encerrada. Entre novamente.', code: error?.code || 'AUTH_UNAVAILABLE' });
        }
        const factors = Array.isArray(session?.factors) ? session.factors : [];
        if (req.method === 'POST' && req.path === '/factors' && factors.some(f => f.status === 'verified')) {
            return res.status(409).json({ error: 'A conta já tem verificação. Para trocar de celular, peça a redefinição ao gestor de permissões.', code: 'MFA_ALREADY_ENROLLED' });
        }
        if (req.method === 'DELETE') {
            const id = req.path.split('/')[2].toLowerCase();
            if (!factors.some(f => String(f.id).toLowerCase() === id && f.status !== 'verified')) {
                return res.status(403).json({ error: 'Só a coordenação pode remover uma verificação ativa.', code: 'MFA_DELETE_FORBIDDEN' });
            }
        }
        return next();
    });
    router.use(async (req, res) => {
        if (!allowed(req)) return res.status(404).json({ error: 'Não encontrado.', code: 'NOT_FOUND' });
        const headers = {};
        for (const name of FORWARDED_HEADERS) {
            const value = req.get(name);
            if (typeof value === 'string' && value.length <= 8192) headers[name] = value;
        }
        let body;
        if (req.method === 'POST' || req.method === 'DELETE') {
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
        // O cadastro TOTP devolve o QR code em SVG (~360 KB no GoTrue v2.189); limite folgado contra resposta anômala.
        if (text.length > 1024 * 1024) return res.status(502).json({ error: 'Resposta inválida do serviço de autenticação.', code: 'AUTH_UNAVAILABLE' });
        res.status(upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status)
            .set('Cache-Control', 'no-store')
            .type(upstream.headers.get('content-type')?.startsWith('application/json') ? 'application/json' : 'text/plain')
            .send(text);
    });
    return router;
}

module.exports = { authProxyRouter, allowed };
