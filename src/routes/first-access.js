'use strict';
// F4-D (104): primeiro acesso guiado. Sempre as marcas da própria conta (o token decide; nada no corpo ou na URL
// escolhe o dono). A marca só diz "esta conta já viu este guia"; não autoriza nem bloqueia nada.
//   GET  /api/me/guides                 lista as marcas da conta
//   POST /api/me/guides/:guide/seen     marca o guia como visto (idempotente; sem corpo)
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { FIRST_ACCESS_GUIDES } = require('../services/first-access-service');

function firstAccessRouter({ service, authenticate }) {
    const router = express.Router();
    // Por conta: poucas marcações por pessoa; uma turma atrás de um endereço não divide o limite.
    const limiter = rateLimit({ windowMs: 60000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas alterações seguidas. Aguarde um minuto e tente de novo.', code: 'RATE_LIMITED' } });
    const handle = (method, withGuide) => async (req, res, next) => {
        try {
            if (withGuide && !FIRST_ACCESS_GUIDES.includes(req.params.guide)) throw new HttpError(400, 'INVALID_FIELD', 'Guia desconhecido.');
            if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
            if (req.body && Object.keys(req.body).length) throw new HttpError(400, 'INVALID_FIELD', 'Esta ação não recebe dados.');
            if (typeof service[method] !== 'function') throw new HttpError(503, 'GUIDES_UNAVAILABLE', 'O guia de primeiro acesso está temporariamente indisponível.');
            const data = await service[method]({ userId: req.auth.userId, requestId: req.requestId, ...(withGuide ? { guide: req.params.guide } : {}) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    };
    router.get('/', authenticate, handle('listSeenGuides', false));
    router.post('/:guide/seen', authenticate, limiter, handle('markGuideSeen', true));
    return router;
}
module.exports = { firstAccessRouter };
