'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { validateEnrollment } = require('../validation');

function studentRouter({ service, authenticate }) {
    const router = express.Router();
    const enrollmentLimiter = rateLimit({
        windowMs: 60 * 1000,
        limit: 5,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
            error: 'Muitas tentativas de inscrição. Aguarde um minuto.',
            code: 'RATE_LIMITED',
        },
    });

    router.get('/dashboard', authenticate, async (req, res, next) => {
        try {
            const dashboard = await service.getStudentDashboard({ studentId: req.auth.userId });
            res.set('Cache-Control', 'no-store').json({ data: dashboard });
        } catch (error) {
            next(error);
        }
    });

    router.post('/inscrever', enrollmentLimiter, authenticate, async (req, res, next) => {
        try {
            const input = validateEnrollment(req.body);
            const project = await service.enrollStudent({
                studentId: req.auth.userId,
                professorId: input.professorId,
                theme: input.theme,
            });
            res.status(201).json({
                success: true,
                projeto: project,
                data: { projeto: project },
                message: 'Inscrição realizada com sucesso.',
            });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { studentRouter };
