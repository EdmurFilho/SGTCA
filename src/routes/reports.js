'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

function reportsRouter({ reportsService, authenticate }) {
    const router = express.Router();
    const limiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false,
        message: { error: 'Muitas consultas em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const campaignId = req => {
        const id = req.params.campaignId;
        if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new HttpError(400, 'INVALID_FIELD', 'Campanha inválida.');
        return id.toLowerCase();
    };
    const run = method => async (req, res, next) => {
        try {
            if (typeof reportsService?.[method] !== 'function') throw new HttpError(503, 'REPORTS_UNAVAILABLE', 'Os relatórios estão temporariamente indisponíveis.');
            const input = { userId: req.auth.userId, requestId: req.requestId };
            if (method === 'archive') {
                const raw = req.query.year;
                if (raw !== undefined && raw !== '') {
                    if (typeof raw !== 'string' || !/^\d{4}$/.test(raw) || Number(raw) < 1900 || Number(raw) > 2100) throw new HttpError(400, 'INVALID_FIELD', 'Ano inválido.');
                    input.year = Number(raw);
                }
            } else input.campaignId = campaignId(req);
            const data = await reportsService[method](input);
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    };
    router.get('/campaigns/:campaignId/enrollments', limiter, authenticate, run('enrollments'));
    router.get('/campaigns/:campaignId/registrations', limiter, authenticate, run('registrations'));
    router.get('/campaigns/:campaignId/boards', limiter, authenticate, run('boards'));
    router.get('/archive', limiter, authenticate, run('archive'));
    // F4-C (103): ata da banca, sob demanda, de um aluno (projeto) da campanha. Mesmo limite e mesma porta dos relatórios.
    router.get('/campaigns/:campaignId/board-minutes/:projectId', limiter, authenticate, async (req, res, next) => {
        try {
            if (typeof reportsService?.boardMinutes !== 'function') throw new HttpError(503, 'REPORTS_UNAVAILABLE', 'Os relatórios estão temporariamente indisponíveis.');
            const project = req.params.projectId;
            if (typeof project !== 'string' || !UUID_PATTERN.test(project)) throw new HttpError(400, 'INVALID_FIELD', 'Escolha um aluno para gerar a ata.');
            const data = await reportsService.boardMinutes({ userId: req.auth.userId, requestId: req.requestId, campaignId: campaignId(req), projectId: project.toLowerCase() });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    return router;
}

module.exports = { reportsRouter };
