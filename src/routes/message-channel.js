'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN, validateMessage } = require('../validation');
const { messagePage, messageRead } = require('../message-pagination');
function messageChannelRouter({ service, authenticate }) {
    const router = express.Router();
    // F1-R2: por conta, depois de authenticate (30 mensagens por minuto por pessoa, não por rede).
    const limiter = rateLimit({ windowMs: 60000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: req => `conta:${req.auth.userId}`, message: { error: 'Muitas mensagens em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });
    const actor = req => ({ userId: req.auth.userId, requestId: req.requestId });
    function id(value) { if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new HttpError(400, 'INVALID_PROJECT_ID', 'Selecione um projeto válido.'); return value.toLowerCase(); }
    function available(method) { if (typeof service[method] !== 'function') throw new HttpError(503, 'MESSAGE_CHANNEL_UNAVAILABLE', 'O canal seguro de mensagens está temporariamente indisponível.'); }
    router.get('/model', authenticate, async (req, res, next) => { try {
        if (Object.keys(req.query).some(key => key !== 'project')) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
        available('getMessageChannelModel');
        const data = await service.getMessageChannelModel({ ...actor(req), projectId: req.query.project === undefined ? null : id(req.query.project) });
        res.set('Cache-Control', 'no-store').json({ data });
    } catch (error) { next(error); } });
    router.get('/:projectId/messages', authenticate, async (req, res, next) => { try {
        if (Object.keys(req.query).some(key => !['limit', 'antes', 'apos'].includes(key))) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
        available('listMessageChannelMessages');
        const page = messagePage(req.query);
        const data = await service.listMessageChannelMessages({ ...actor(req), projectId: id(req.params.projectId), limit: page.limit, antes: page.antes || undefined, apos: page.apos || undefined });
        res.set('Cache-Control', 'no-store').json({ data });
    } catch (error) { next(error); } });
    router.post('/:projectId/messages', authenticate, limiter, async (req, res, next) => { try {
        if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
        available('sendMessageChannelMessage');
        const input = validateMessage(req.body);
        const message = await service.sendMessageChannelMessage({ ...actor(req), projectId: id(req.params.projectId), ...input });
        res.status(201).set('Cache-Control', 'no-store').json({ success: true, data: { mensagem: message } });
    } catch (error) { next(error); } });
    router.post('/:projectId/read', authenticate, async (req, res, next) => { try {
        if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
        available('markMessageChannelRead');
        const data = await service.markMessageChannelRead({ ...actor(req), projectId: id(req.params.projectId), ...messageRead(req.body) });
        res.set('Cache-Control', 'no-store').json({ success: true, data });
    } catch (error) { next(error); } });
    return router;
}
module.exports = { messageChannelRouter };
