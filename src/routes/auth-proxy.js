'use strict';
// Proxy do Auth (implantação de teste, 11/11/2026). Com um único túnel público, o navegador fala só com a API.
// Encaminha SOMENTE o que o supabase-js usa nas páginas do SGTCA para o Supabase interno (Kong):
//   POST /auth/v1/token?grant_type=password|refresh_token, POST /auth/v1/logout, GET /auth/v1/user,
//   e a verificação em duas etapas TOTP (070): POST /factors, POST /factors/:id/challenge|verify, DELETE /factors/:id.
// Todo o resto de /auth/v1 responde 404 aqui; REST, Storage e o Kong continuam fechados ao público.
const crypto = require('node:crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { addressKey, createWindowCounter } = require('../middleware/general-rate-limit');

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

// F1-M6 (18/11/2026): entrada com senha limitada por e-mail E por endereço (antes: 30 por endereço, o que barrava
// 10 alunos de uma turma de 40 atrás do mesmo endereço). Janela de 15 min; a primeira camada que estourar barra.
//   - por e-mail: 10 tentativas, com qualquer resultado, vindas de qualquer endereço (força bruta numa conta);
//   - por endereço: 200 (testar uma senha em muitas contas); IPv6 agrupado por /64, como no limite geral.
// O e-mail é normalizado como o GoTrue compara (minúsculas, caractere a caractere, como o strings.ToLower do Go;
// sem espaços nas pontas; ponto e "+" são caracteres comuns) e vira um HMAC com chave aleatória do processo: o
// e-mail em claro não fica no limitador nem vai para log ou cabeçalho. Sem e-mail nem telefone (ou corpo que não
// é objeto JSON) → uma chave única de "inválidos", e o pedido segue para o Auth recusar.
// O corpo já chega lido pelo express.json do app; aqui só se lê req.body, e o proxy o reenvia como antes.
// 429 idêntico nos dois casos (mesmo corpo, Retry-After da janela inteira, sem cabeçalho RateLimit): não revela qual
// limite estourou nem se o e-mail existe.
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_LIMIT_PER_EMAIL = 10;
const LOGIN_LIMIT_PER_ADDRESS = 200;
const LOGIN_TOO_MANY = Object.freeze({ error: 'Muitas tentativas de entrada. Aguarde alguns minutos.', code: 'RATE_LIMITED' });

function isPasswordLogin(req) {
    return req.path === '/token' && req.query.grant_type === 'password';
}

// Minúsculas por ponto de código (mapeamento simples, como unicode.ToLower do Go): sem o sigma final dependente de
// contexto e com "İ" (U+0130) → "i", como o Go faz.
function lowerLikeGo(value) {
    let out = '';
    for (const ch of value) {
        if (ch === '\u0130') { out += 'i'; continue; }
        const lower = ch.toLowerCase();
        out += [...lower].length === 1 ? lower : ch;
    }
    return out;
}

// Identificador de entrada normalizado, ou null (corpo sem e-mail/telefone ou malformado).
function loginIdentifier(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    if (typeof body.email === 'string' && body.email.trim() !== '') {
        const email = body.email.trim();
        return email.length <= 1024 ? `email:${lowerLikeGo(email)}` : null;
    }
    // O GoTrue também aceita entrada por telefone com senha; compara só os dígitos (sem "+" e espaços).
    if ((body.email === undefined || body.email === '') && typeof body.phone === 'string') {
        const digits = body.phone.replace(/\D/g, '');
        return digits && digits.length <= 32 ? `phone:${digits}` : null;
    }
    return null;
}

function passwordLoginLimiter({ now = Date.now } = {}) {
    const secret = crypto.randomBytes(32);
    const byIdentifier = createWindowCounter({ windowMs: LOGIN_WINDOW_MS, now });
    const byAddress = createWindowCounter({ windowMs: LOGIN_WINDOW_MS, now });
    const keyOf = id => (id === null ? 'invalidos' : crypto.createHmac('sha256', secret).update(id).digest('base64url'));
    const middleware = function passwordLoginLimit(req, res, next) {
        if (!isPasswordLogin(req)) return next();
        // Conta as duas camadas sempre (tentativa barrada também conta), e só depois decide.
        const identifier = byIdentifier.hit(keyOf(loginIdentifier(req.body)));
        const address = byAddress.hit(addressKey(req.ip));
        if (identifier.count <= LOGIN_LIMIT_PER_EMAIL && address.count <= LOGIN_LIMIT_PER_ADDRESS) return next();
        res.removeHeader('RateLimit');
        res.removeHeader('RateLimit-Policy');
        return res.status(429).set('Retry-After', String(LOGIN_WINDOW_MS / 1000)).set('Cache-Control', 'no-store').json(LOGIN_TOO_MANY);
    };
    middleware.sizes = () => ({ email: byIdentifier.size(), endereco: byAddress.size() });
    return middleware;
}

// 070: rotas de fator só depois de conferir a sessão no SGTCA (revogada → 401) e com regras extras:
// - cadastrar fator novo só quando a conta ainda não tem fator verificado (troca de celular = redefinição pelo gestor);
// - remover só fator NÃO verificado (sobras de cadastro interrompido).
// checkSession(token) → { factors: [{ id, status }] } ou lança erro com status 401/403.
function authProxyRouter({ internalUrl, fetchImpl = fetch, timeoutMs = 10_000, checkSession = null, now = Date.now }) {
    const router = express.Router();
    const target = new URL(internalUrl);
    const base = target.href.replace(/\/$/, '');
    router.use(passwordLoginLimiter({ now }));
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

module.exports = { authProxyRouter, allowed, passwordLoginLimiter, loginIdentifier, LOGIN_LIMIT_PER_EMAIL, LOGIN_LIMIT_PER_ADDRESS };
