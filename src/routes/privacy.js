'use strict';
// B3 (069): "Meus dados" (exportação LGPD) e política de retenção.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');

const CATEGORIES = ['avisos_lidos', 'mensagens_projetos_arquivados', 'eventos_auditoria', 'contas_inativas'];
function invalid(message = 'Dados inválidos.') { return new HttpError(400, 'PRIVACY_INPUT_INVALID', message); }

function privacyRouter({ privacyService, authenticate }) {
    const router = express.Router();
    const exportLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Você já exportou seus dados várias vezes na última hora. Tente mais tarde.', code: 'RATE_LIMITED' } });
    const limiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`, message: { error: 'Muitas operações. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const who = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const ensure = () => { if (!privacyService) throw new HttpError(503, 'PRIVACY_UNAVAILABLE', 'O serviço está temporariamente indisponível.'); };

    router.get('/my-data/export', authenticate, exportLimiter, async (req, res, next) => {
        try {
            ensure();
            const data = await privacyService.exportMine(who(req));
            const day = new Date().toISOString().slice(0, 10);
            res.status(200).set({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition': `attachment; filename="meus-dados-sgtca-${day}.json"`, 'X-Content-Type-Options': 'nosniff' })
                .send(JSON.stringify(data));
        } catch (error) { next(error); }
    });
    router.get('/retention', authenticate, limiter, async (req, res, next) => {
        try { ensure(); res.set('Cache-Control', 'no-store').json({ data: await privacyService.retention(who(req)) }); }
        catch (error) { next(error); }
    });
    router.put('/retention/:category', authenticate, limiter, async (req, res, next) => {
        try {
            ensure();
            if (!CATEGORIES.includes(req.params.category)) throw invalid('Categoria inválida.');
            const body = req.body;
            if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['dias', 'versao', 'motivo'].includes(k))) throw invalid();
            if (body.dias !== null && (!Number.isSafeInteger(body.dias) || body.dias < 30 || body.dias > 3650)) throw invalid('Use de 30 a 3650 dias, ou deixe indefinido.');
            if (!Number.isSafeInteger(body.versao) || body.versao < 1) throw invalid('Versão inválida.');
            if (typeof body.motivo !== 'string' || body.motivo.trim().length < 8 || body.motivo.trim().length > 1000) throw invalid('Escreva a justificativa (8 a 1000 caracteres).');
            res.set('Cache-Control', 'no-store').json({ data: await privacyService.setRetention(who(req), req.params.category,
                { dias: body.dias, versao: body.versao, motivo: body.motivo.trim() }) });
        } catch (error) { next(error); }
    });
    return router;
}

module.exports = { privacyRouter };
