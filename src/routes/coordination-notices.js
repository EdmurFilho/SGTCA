'use strict';
// F2-G (088): lembrete a quem não se inscreveu e comunicado da coordenação. A identidade vem só do token; nada no corpo
// ou na URL escolhe o autor. Quem pode fazer o quê decide o banco ("campanhas.gerenciar" no alcance).
//   GET  /api/comunicados                                 comunicados em exibição para a pessoa (Início)
//   GET  /api/coordenacao/comunicados                     lista da coordenação
//   POST /api/coordenacao/comunicados                     publica (cabeçalho Idempotency-Key obrigatório, UUID)
//   POST /api/coordenacao/comunicados/:id/encerrar        encerra antes da data
//   GET  /api/coordenacao/lembretes/:campaignId           situação do lembrete na campanha
//   POST /api/coordenacao/lembretes/:campaignId           envia o lembrete do dia { frase? }
// Limite por conta nos envios (a escola pode estar atrás de um endereço só), configurável: COORDINATION_NOTICES_PER_HOUR.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

const DEFAULT_PER_HOUR = 30;

function coordinationNoticesRouter({ service, authenticate, perHour = DEFAULT_PER_HOUR }) {
    const router = express.Router();
    const limiter = rateLimit({ windowMs: 3_600_000, limit: perHour, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `avisos-coordenacao:${req.auth.userId}`,
        message: { error: 'Muitos envios em pouco tempo. Aguarde e tente de novo mais tarde.', code: 'RATE_LIMITED' } });
    const id = (value, message) => {
        if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new HttpError(400, 'INVALID_FIELD', message);
        return value.toLowerCase();
    };
    const handle = (method, build) => async (req, res, next) => {
        try {
            if (Object.keys(req.query).length) throw new HttpError(400, 'INVALID_QUERY', 'Consulta inválida.');
            if (typeof service?.[method] !== 'function') throw new HttpError(503, 'NOTICES_UNAVAILABLE', 'Os avisos da coordenação estão indisponíveis agora. Tente de novo em instantes.');
            const data = await service[method]({ userId: req.auth.userId, requestId: req.requestId, ...build(req) });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    };
    const noBody = req => { if (req.body && Object.keys(req.body).length) throw new HttpError(400, 'INVALID_FIELD', 'Esta ação não recebe dados.'); return {}; };

    router.get('/comunicados', authenticate, handle('listMyNotices', noBody));
    router.get('/coordenacao/comunicados', authenticate, handle('listCoordinationNotices', noBody));
    router.post('/coordenacao/comunicados', authenticate, limiter, handle('publishCoordinationNotice', req => ({
        idempotencyKey: id(req.get('idempotency-key'), 'Envio sem identificação. Atualize a página e tente de novo.'), body: req.body })));
    router.post('/coordenacao/comunicados/:id/encerrar', authenticate, limiter, handle('closeCoordinationNotice', req => ({
        ...noBody(req), noticeId: id(req.params.id, 'Comunicado inválido.') })));
    router.get('/coordenacao/lembretes/:campaignId', authenticate, handle('getEnrollmentReminder', req => ({
        ...noBody(req), campaignId: id(req.params.campaignId, 'Campanha inválida.') })));
    router.post('/coordenacao/lembretes/:campaignId', authenticate, limiter, handle('sendEnrollmentReminder', req => ({
        campaignId: id(req.params.campaignId, 'Campanha inválida.'), body: req.body ?? {} })));
    return router;
}

module.exports = { coordinationNoticesRouter, DEFAULT_PER_HOUR };
