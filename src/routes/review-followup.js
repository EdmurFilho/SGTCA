'use strict';
// F1-G (076): acompanhamento das correções de uma versão.
//   GET  /api/review-followup/projects/:projectId/versions/:versionId                       aluno dono, orientador do projeto, coordenação
//   PUT  /api/review-followup/projects/:projectId/versions/:versionId/comments/:commentId    { estado: 'a_fazer'|'feito' }  só o aluno dono
//   POST /api/review-followup/projects/:projectId/versions/:versionId/seen                   primeira abertura do parecer; só o aluno dono
// Identidade só do token (authenticate); o banco decide o papel e nega o resto.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

function reviewFollowupRouter({ service, authenticate }) {
    const router = express.Router();
    // Por conta (F1-R2): o POST /seen sai a cada abertura de parecer; uma turma atrás de um endereço não divide 60/min.
    const limiter = rateLimit({ windowMs: 60000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas alterações seguidas. Aguarde um minuto e tente de novo.', code: 'RATE_LIMITED' } });
    const base = '/projects/:projectId/versions/:versionId';
    const handle = (method, withComment, withBody) => async (req, res, next) => {
        try {
            const ids = [req.params.projectId, req.params.versionId, ...(withComment ? [req.params.commentId] : [])];
            if (!ids.every(v => typeof v === 'string' && UUID_PATTERN.test(v))) throw new HttpError(400, 'INVALID_FIELD', 'Identificadores inválidos.');
            if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
            if (!withBody && req.body && Object.keys(req.body).length) throw new HttpError(400, 'INVALID_FIELD', 'Esta ação não recebe dados.');
            if (typeof service[method] !== 'function') throw new HttpError(503, 'FOLLOWUP_UNAVAILABLE', 'O acompanhamento das correções está indisponível.');
            const data = await service[method]({ userId: req.auth.userId, requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(), versionId: req.params.versionId.toLowerCase(),
                ...(withComment ? { commentId: req.params.commentId.toLowerCase() } : {}), ...(withBody ? { body: req.body } : {}) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    };
    router.get(base, authenticate, handle('getReviewFollowup', false, false));
    router.put(`${base}/comments/:commentId`, authenticate, limiter, handle('markReviewCorrection', true, true));
    router.post(`${base}/seen`, authenticate, limiter, handle('markReviewSeen', false, false));
    return router;
}
module.exports = { reviewFollowupRouter };
