'use strict';
// F1-I (080): comentários salvos do orientador. Sempre os do próprio ator (o token decide; nada no corpo ou na URL
// escolhe o dono).
//   GET    /api/saved-comments         lista (até 30)
//   POST   /api/saved-comments         { texto }  cria (a mesma frase devolve a existente)
//   PUT    /api/saved-comments/:id     { texto }  edita
//   DELETE /api/saved-comments/:id                remove
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

function savedCommentsRouter({ service, authenticate }) {
    const router = express.Router();
    // Por conta (F1-R2): o POST /seen sai a cada abertura de parecer; uma turma atrás de um endereço não divide 60/min.
    const limiter = rateLimit({ windowMs: 60000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas alterações seguidas. Aguarde um minuto e tente de novo.', code: 'RATE_LIMITED' } });
    const handle = (method, withId, withBody) => async (req, res, next) => {
        try {
            if (withId && !(typeof req.params.id === 'string' && UUID_PATTERN.test(req.params.id))) throw new HttpError(400, 'INVALID_FIELD', 'Identificadores inválidos.');
            if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
            if (!withBody && req.body && Object.keys(req.body).length) throw new HttpError(400, 'INVALID_FIELD', 'Esta ação não recebe dados.');
            if (typeof service[method] !== 'function') throw new HttpError(503, 'SAVED_COMMENTS_UNAVAILABLE', 'Os comentários salvos estão temporariamente indisponíveis.');
            const data = await service[method]({ userId: req.auth.userId, requestId: req.requestId,
                ...(withId ? { savedId: req.params.id.toLowerCase() } : method === 'saveSavedComment' ? { savedId: null } : {}),
                ...(withBody ? { body: req.body } : {}) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    };
    router.get('/', authenticate, handle('listSavedComments', false, false));
    router.post('/', authenticate, limiter, handle('saveSavedComment', false, true));
    router.put('/:id', authenticate, limiter, handle('saveSavedComment', true, true));
    router.delete('/:id', authenticate, limiter, handle('removeSavedComment', true, false));
    return router;
}
module.exports = { savedCommentsRouter };
