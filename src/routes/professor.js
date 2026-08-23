'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { validateProjectTransition } = require('../validation');

function professorRouter({ service, authenticate }) {
    const router = express.Router();
    const transitionLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: 10,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
            error: 'Muitas tentativas. Aguarde um minuto.',
            code: 'RATE_LIMITED',
        },
    });

    router.get('/dashboard', authenticate, async (req, res, next) => {
        try {
            const dashboard = await service.getProfessorDashboard({ professorId: req.auth.userId });
            res.set('Cache-Control', 'no-store').json({ data: dashboard });
        } catch (error) {
            next(error);
        }
    });

    router.post('/enviar-banca', transitionLimiter, authenticate, async (req, res, next) => {
        try {
            const { projectId } = validateProjectTransition(req.body);
            const project = await service.sendProjectToBoard({
                professorId: req.auth.userId,
                projectId,
            });
            res.json({
                success: true,
                projeto: project,
                data: { projeto: project },
                message: 'Projeto enviado para a banca com sucesso.',
            });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { professorRouter };
