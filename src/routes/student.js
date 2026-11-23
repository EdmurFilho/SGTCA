'use strict';

const express = require('express');
const { sendPrivateDocument } = require('./private-document');
const rateLimit = require('express-rate-limit');
const { messagePage, messageRead } = require('../message-pagination');
const {
    validateMessage,
    validateThemeUpdate,
    validateVersionId,
    UUID_PATTERN,
} = require('../validation');

function studentRouter({ service, authenticate, maxUploadBytes = 15 * 1024 * 1024, compare = { perMinute: 20, maxChars: 300000 } }) {
    const router = express.Router();
    const compareLimiter = rateLimit({ // F4-B: por conta, depois de authenticate (VERSION_COMPARE_PER_MINUTE)
        windowMs: 60 * 1000,
        limit: compare.perMinute,
        keyGenerator: req => `conta:${req.auth.userId}`,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: { error: 'Muitas comparações em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' },
    });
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
    const themeUpdateLimiter = rateLimit({ // F1-R2: por conta, depois de authenticate
        windowMs: 60 * 1000,
        limit: 10,
        keyGenerator: req => `conta:${req.auth.userId}`,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
            error: 'Muitas alterações de tema. Aguarde um minuto.',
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

    function projectContext(req) {
        const value = req.query.project;
        if (value === undefined) return {};
        if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new (require('../errors').HttpError)(400, 'INVALID_PROJECT_ID', 'Selecione um projeto válido.');
        return { projectId: value.toLowerCase() };
    }

    router.get('/projetos', authenticate, async (req, res, next) => {
        try {
            const data = await service.listStudentProjects({ studentId: req.auth.userId, requestId: req.requestId, limit: req.query.limit, cursor: req.query.cursor });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });

    router.get('/dashboard', authenticate, async (req, res, next) => {
        try {
            const dashboard = await service.getStudentDashboard({ ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId });
            res.set('Cache-Control', 'no-store').json({ data: dashboard });
        } catch (error) {
            next(error);
        }
    });

    // Rota legada encerrada: as inscrições são feitas pela página Inscrições (campanhas). Responde antes da
    // autenticação, sem consultar Auth nem banco, e mantém o limitador contra abuso.
    router.post('/inscrever', enrollmentLimiter, (_req, res) => {
        res.status(410).set('Cache-Control', 'no-store').json({
            code: 'LEGACY_ENROLLMENT_REMOVED',
            error: 'As inscrições agora são feitas na página Inscrições.',
        });
    });

    router.patch('/projeto/tema', authenticate, themeUpdateLimiter, async (req, res, next) => {
        try {
            const input = validateThemeUpdate(req.body);
            const project = await service.updateStudentTheme({
                ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId,
                theme: input.theme,
            });
            res.set('Cache-Control', 'no-store').json({
                success: true,
                data: { projeto: project },
                message: 'Tema atualizado com sucesso.',
            });
        } catch (error) {
            next(error);
        }
    });

    router.get('/projeto/versoes', authenticate, async (req, res, next) => {
        try {
            const versions = await service.listStudentVersions({ ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId });
            res.set('Cache-Control', 'no-store').json({ data: { versoes: versions } });
        } catch (error) {
            next(error);
        }
    });

    // F4-B: texto de duas versões do próprio projeto para comparar (o diff roda no navegador).
    router.get('/projeto/versoes/comparar', authenticate, compareLimiter, async (req, res, next) => {
        try {
            const data = await service.compareStudentVersions({ ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId,
                a: validateVersionId(req.query.a), b: validateVersionId(req.query.b), maxChars: compare.maxChars });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });

    router.post('/projeto/versoes', authenticate, (_req, res) => {
        res.status(409).set('Cache-Control', 'no-store').json({ code: 'DOCUMENT_PREPARATION_REQUIRED', error: 'Atualize a página e prepare o documento antes de confirmar uma versão.' });
    });

    router.get('/projeto/versoes/:versionId/arquivo', authenticate, async (req, res, next) => {
        try {
            const versionId = validateVersionId(req.params.versionId);
            const download = await service.createStudentVersionDownload({
                ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId,
                versionId,
            });
            await sendPrivateDocument(res, download);
        } catch (error) {
            if (res.headersSent) res.destroy(error);
            else next(error);
        }
    });

    router.get('/projeto/versoes/:versionId/previa', authenticate, async (req, res, next) => {
        try {
            const versionId = validateVersionId(req.params.versionId);
            const preview = await service.createStudentVersionPreview({ ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId, versionId });
            await sendPrivateDocument(res, preview);
        } catch (error) {
            if (res.headersSent) res.destroy(error);
            else next(error);
        }
    });

    router.get('/projeto/versoes/:versionId/revisao', authenticate, async (req, res, next) => {
        try {
            const versionId = validateVersionId(req.params.versionId);
            const review = await service.getStudentVersionReview({
                ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId,
                versionId,
            });
            res.set('Cache-Control', 'no-store').json({ data: review });
        } catch (error) {
            next(error);
        }
    });

    router.get('/projeto/mensagens', authenticate, async (req, res, next) => {
        try {
            const page = messagePage(req.query);
            const channel = await service.listStudentMessages({ ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId, limit: page.limit, antes: page.antes || undefined, apos: page.apos || undefined });
            res.set('Cache-Control', 'no-store').json({ data: channel });
        } catch (error) {
            next(error);
        }
    });

    router.post('/projeto/mensagens', authenticate, messageLimiter, async (req, res, next) => {
        try {
            const input = validateMessage(req.body);
            const message = await service.sendStudentMessage({
                ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId,
                versionId: input.versionId,
                clientRequestId: input.clientRequestId,
                content: input.content,
            });
            res.status(201).set('Cache-Control', 'no-store').json({
                success: true,
                data: { mensagem: message },
            });
        } catch (error) {
            next(error);
        }
    });

    router.post('/projeto/mensagens/lidas', authenticate, async (req, res, next) => {
        try {
            const input = messageRead(req.body);
            const result = await service.markStudentMessagesRead({ ...projectContext(req), studentId: req.auth.userId, requestId: req.requestId, messageIds: input.messageIds });
            res.set('Cache-Control', 'no-store').json({ success: true, data: result });
        } catch (error) {
            next(error);
        }
    });

    return router;
}

module.exports = { studentRouter };


