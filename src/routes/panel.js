'use strict';
// Fase E (071): rotas do painel administrativo (/api/panel/*). A sessão do painel é um segredo aleatório do navegador
// (cabeçalho X-SGTCA-Painel, 43 caracteres base64url); o banco guarda só o hash.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const ACTIONS = ['backup_agora', 'verificar_backup', 'aprovar_deploy', 'reiniciar_api', 'reiniciar_worker'];
function invalid() { return new HttpError(400, 'PANEL_INPUT_INVALID', 'Pedido inválido.'); }
function body(req, keys) {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !keys.includes(k))) throw invalid();
    return b;
}
function panelSession(req) {
    const value = req.get('x-sgtca-painel') || '';
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new HttpError(403, 'PAINEL_SEM_LIBERACAO', 'Sessão do painel ausente neste navegador.');
    return value;
}

function panelRouter({ panelService, authenticate }) {
    const router = express.Router();
    const limiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`, message: { error: 'Muitas operações. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const activationLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`, message: { error: 'Muitas tentativas de código. Aguarde.', code: 'RATE_LIMITED' } });
    const who = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const handle = fn => async (req, res, next) => {
        try {
            if (!panelService) throw new HttpError(503, 'PANEL_UNAVAILABLE', 'O painel está temporariamente indisponível.');
            res.set('Cache-Control', 'no-store').json({ data: await fn(req) });
        } catch (error) { next(error); }
    };
    router.post('/panel/activate', authenticate, activationLimiter, handle(req => {
        const b = body(req, ['codigo']);
        if (typeof b.codigo !== 'string' || b.codigo.length < 12 || b.codigo.length > 20) throw invalid();
        return panelService.activate(who(req), b.codigo, panelSession(req));
    }));
    router.get('/panel/state', authenticate, limiter, handle(req => panelService.state(who(req), panelSession(req))));
    router.post('/panel/requests', authenticate, limiter, handle(req => {
        const b = body(req, ['acao', 'parametro', 'confirmacao']);
        if (!ACTIONS.includes(b.acao) || typeof b.confirmacao !== 'string') throw invalid();
        const parametro = b.parametro == null ? null : String(b.parametro);
        if ((b.acao === 'aprovar_deploy') !== (parametro !== null) || (parametro !== null && !/^[0-9a-f]{40}$/.test(parametro))) throw invalid();
        return panelService.request(who(req), panelSession(req), { acao: b.acao, parametro, confirmacao: b.confirmacao });
    }));
    router.post('/panel/close', authenticate, limiter, handle(req => panelService.close(who(req), panelSession(req))));
    router.post('/panel/accounts/:id/end-sessions', authenticate, limiter, handle(req => {
        if (!UUID_PATTERN.test(req.params.id)) throw invalid();
        return panelService.endSessions(who(req), panelSession(req), req.params.id.toLowerCase());
    }));
    router.post('/panel/accounts/:id/delete', authenticate, limiter, handle(req => {
        const b = body(req, ['confirmacao']);
        if (!UUID_PATTERN.test(req.params.id) || b.confirmacao !== 'excluir_conta') throw invalid();
        return panelService.deleteAccount(who(req), panelSession(req), req.params.id.toLowerCase(), b.confirmacao);
    }));
    return router;
}

module.exports = { panelRouter };
