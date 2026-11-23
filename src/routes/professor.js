'use strict';

const express = require('express');
const { sendPrivateDocument } = require('./private-document');
const rateLimit = require('express-rate-limit');
const { messagePage, messageRead } = require('../message-pagination');
const {
    validateProjectTransition,
    validateMessage,
    validateVersionId,
    validateVersionReview,
    UUID_PATTERN,
} = require('../validation');
const { HttpError } = require('../errors');
const { teacherPage } = require('../services/teacher-project-service');

function professorRouter({ service, authenticate, compare = { perMinute: 20, maxChars: 300000 } }) {
    const router = express.Router();
    const compareLimiter = rateLimit({ // F4-B: por conta, depois de authenticate (VERSION_COMPARE_PER_MINUTE)
        windowMs: 60 * 1000,
        limit: compare.perMinute,
        keyGenerator: req => `conta:${req.auth.userId}`,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: { error: 'Muitas comparações em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
    const transitionLimiter = rateLimit({ // F1-R2: por conta, depois de authenticate
        windowMs: 60 * 1000,
        limit: 10,
        keyGenerator: req => `conta:${req.auth.userId}`,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
            error: 'Muitas tentativas. Aguarde um minuto.',
            code: 'RATE_LIMITED',
        },
    });
    const messageLimiter = rateLimit({ // F1-R2: por conta, depois de authenticate
        windowMs: 60 * 1000,
        limit: 30,
        keyGenerator: req => `conta:${req.auth.userId}`,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: { error: 'Muitas mensagens em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });

    router.get('/dashboard', authenticate, async (req, res, next) => {
        try {
            const page = teacherPage(req.query);
            const dashboard = await service.getProfessorDashboard({ professorId: req.auth.userId, requestId: req.requestId, ...page });
            res.set('Cache-Control', 'no-store').json({ data: dashboard });
        } catch (error) {
            next(error);
        }
    });

    router.post('/enviar-banca', authenticate, transitionLimiter, async (req, res, next) => {
        try {
            const { projectId } = validateProjectTransition(req.body);
            const versionId = validateVersionId(req.body?.id_versao);
            const project = await service.sendProjectToBoard({
                professorId: req.auth.userId,
                requestId: req.requestId,
                projectId,
                versionId,
            });
            res.set('Cache-Control', 'no-store').json({
                success: true,
                projeto: project,
                data: { projeto: project },
                message: 'Projeto enviado para a banca com sucesso.',
            });
        } catch (error) {
            next(error);
        }
    });

    router.get('/projetos/:projectId/versoes', authenticate, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const versions = await service.listProfessorProjectVersions({
                professorId: req.auth.userId,
                projectId: req.params.projectId.toLowerCase(),
            });
            res.set('Cache-Control', 'no-store').json({ data: { versoes: versions } });
        } catch (error) {
            next(error);
        }
    });

    router.get('/projetos/:projectId/versoes/:versionId/arquivo', authenticate, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const download = await service.createProfessorVersionDownload({
                professorId: req.auth.userId,
                requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(),
                versionId: validateVersionId(req.params.versionId),
            });
            await sendPrivateDocument(res, download);
        } catch (error) {
            if (res.headersSent) res.destroy(error);
            else next(error);
        }
    });

    // F4-B: texto de duas versões de um projeto orientado para comparar (o diff roda no navegador).
    router.get('/projetos/:projectId/versoes/comparar', authenticate, compareLimiter, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const data = await service.compareProfessorVersions({ professorId: req.auth.userId, requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(), a: validateVersionId(req.query.a), b: validateVersionId(req.query.b),
                maxChars: compare.maxChars });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });

    router.get('/projetos/:projectId/versoes/:versionId/previa', authenticate, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const preview = await service.createProfessorVersionPreview({
                professorId: req.auth.userId,
                requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(),
                versionId: validateVersionId(req.params.versionId),
            });
            await sendPrivateDocument(res, preview);
        } catch (error) {
            if (res.headersSent) res.destroy(error);
            else next(error);
        }
    });

    router.get('/projetos/:projectId/versoes/:versionId/revisao', authenticate, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            const model = await service.getProfessorVersionReview({
                professorId: req.auth.userId, requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(), versionId: validateVersionId(req.params.versionId),
            });
            res.set('Cache-Control', 'no-store').json({ data: model });
        } catch (error) { next(error); }
    });

    router.put('/projetos/:projectId/versoes/:versionId/revisao', authenticate, transitionLimiter, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const input = validateVersionReview(req.body);
            const review = await service.saveProfessorVersionReview({
                professorId: req.auth.userId,
                requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(),
                versionId: validateVersionId(req.params.versionId),
                feedback: input.feedback,
                completed: input.completed,
                expectedRevision: input.expectedRevision,
                clientRequestId: input.clientRequestId,
                correctionJustification: input.correctionJustification,
            });
            res.set('Cache-Control', 'no-store').json({
                success: true,
                data: { revisao: review },
                message: review.numero_revisao > 1
                    ? 'Correção do parecer publicada com o histórico preservado.'
                    : (input.completed ? 'Parecer publicado para o aluno.' : 'Rascunho privado salvo.'),
            });
        } catch (error) {
            next(error);
        }
    });

    router.get('/projetos/:projectId/mensagens', authenticate, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const page = messagePage(req.query);
            const channel = await service.listProfessorProjectMessages({
                professorId: req.auth.userId,
                projectId: req.params.projectId.toLowerCase(),
                requestId: req.requestId, limit: page.limit, antes: page.antes || undefined, apos: page.apos || undefined,
            });
            res.set('Cache-Control', 'no-store').json({ data: channel });
        } catch (error) {
            next(error);
        }
    });

    router.post('/projetos/:projectId/mensagens', authenticate, messageLimiter, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const input = validateMessage(req.body);
            const message = await service.sendProfessorProjectMessage({
                professorId: req.auth.userId,
                requestId: req.requestId,
                projectId: req.params.projectId.toLowerCase(),
                versionId: input.versionId,
                clientRequestId: input.clientRequestId,
                content: input.content,
            });
            res.status(201).set('Cache-Control', 'no-store').json({ success: true, data: { mensagem: message } });
        } catch (error) {
            next(error);
        }
    });

    router.post('/projetos/:projectId/mensagens/lidas', authenticate, async (req, res, next) => {
        try {
            if (!UUID_PATTERN.test(req.params.projectId)) {
                throw new HttpError(400, 'INVALID_FIELD', 'O projeto deve ser um UUID válido.');
            }
            const result = await service.markProfessorProjectMessagesRead({
                professorId: req.auth.userId,
                projectId: req.params.projectId.toLowerCase(),
                requestId: req.requestId, ...messageRead(req.body),
            });
            res.set('Cache-Control', 'no-store').json({ success: true, data: result });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { professorRouter };
