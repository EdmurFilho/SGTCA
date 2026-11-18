'use strict';
// F1-B (074): rotas de orientadores (/api/orientadores). Gestão só para quem tem campanhas.gerenciar global (o banco
// confere); a foto aprovada é entregue a qualquer conta em estado normal. O servidor não confia no navegador:
// tipo pelos primeiros bytes, até 400 KB (recusado antes de ler o corpo quando o tamanho é declarado) e 512 × 512.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');
const { inspectAdvisorPhoto, ADVISOR_PHOTO_MAX_BYTES, ADVISOR_PHOTO_MESSAGES } = require('../advisor-photo-validation');

const refuse = code => new HttpError(ADVISOR_PHOTO_MESSAGES[code][0], code, ADVISOR_PHOTO_MESSAGES[code][1]);
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/webp', 'application/octet-stream']);
const EXTENSION = Object.freeze({ 'image/jpeg': 'jpg', 'image/webp': 'webp' });

function advisorsRouter({ advisorPhotosService, authenticate }) {
    const router = express.Router();
    const perAccount = (windowMs, limit, error) => rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`, message: { error, code: 'RATE_LIMITED' } });
    const manageLimiter = perAccount(60_000, 60, 'Muitas operações em pouco tempo. Aguarde um minuto.');
    // Envio: limite próprio, além do geral (cada foto passa pelo antivírus).
    const uploadLimiter = perAccount(10 * 60_000, 20, 'Muitas fotos enviadas em pouco tempo. Aguarde alguns minutos e tente de novo.');
    // Leitura: uma tela de inscrição mostra dezenas de cartões; o navegador guarda a foto por 5 minutos.
    const readLimiter = perAccount(60_000, 300, 'Muitas fotos abertas em pouco tempo. Aguarde um minuto.');
    const rawPhoto = express.raw({ type: () => true, limit: ADVISOR_PHOTO_MAX_BYTES });

    const service = () => {
        if (!advisorPhotosService) throw new HttpError(503, 'ADVISORS_UNAVAILABLE', 'Os orientadores estão temporariamente indisponíveis. Tente de novo em instantes.');
        return advisorPhotosService;
    };
    const who = req => ({ userId: req.auth.userId, requestId: req.requestId });
    const id = req => {
        if (typeof req.params.id !== 'string' || !UUID_PATTERN.test(req.params.id)) throw new HttpError(400, 'ADVISOR_ID_INVALID', 'Identificador de orientador inválido.');
        return req.params.id.toLowerCase();
    };
    const json = (fn, status = 200) => async (req, res, next) => {
        try { res.set('Cache-Control', 'no-store').status(status).json({ data: await fn(req) }); } catch (error) { next(error); }
    };

    router.get('/orientadores', authenticate, manageLimiter, json(req => service().list(who(req))));

    router.patch('/orientadores/:id', authenticate, manageLimiter, json(req => {
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'linha_interesse')) {
            throw new HttpError(400, 'ADVISOR_INPUT_INVALID', 'Envie somente a linha de interesse.');
        }
        const value = body.linha_interesse;
        if (value !== null && typeof value !== 'string') throw new HttpError(400, 'ADVISOR_INPUT_INVALID', 'A linha de interesse precisa ser um texto.');
        const text = value === null ? null : value.replace(/\s+/g, ' ').trim();
        if (text !== null && (text.length > 60 || /[\u0000-\u001f\u007f]/.test(text))) {
            throw new HttpError(400, 'ORIENTADOR_LINHA_INVALIDA', 'A linha de interesse aceita até 60 caracteres, sem quebras de linha.');
        }
        return service().setInterest(who(req), id(req), text || null);
    }));

    router.put('/orientadores/:id/foto', authenticate, uploadLimiter, (req, res, next) => {
        try {
            service(); id(req);
            // Tipo declarado decidido antes de ler o corpo; o conteúdo é conferido de novo pelos primeiros bytes.
            const declared = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
            if (!ACCEPTED_TYPES.has(declared)) {
                throw refuse(declared === 'image/png' ? 'FOTO_PNG' : declared === 'image/gif' ? 'FOTO_GIF'
                    : (declared.startsWith('text/') || declared.includes('svg') || declared.includes('xml') || declared.includes('html')) ? 'FOTO_TEXTO' : 'FOTO_TIPO');
            }
            const length = req.get('content-length');
            if (length !== undefined && (!/^[0-9]{1,12}$/.test(length) || Number(length) > ADVISOR_PHOTO_MAX_BYTES)) throw refuse('FOTO_GRANDE');
            req.declaredPhotoType = declared;
            next();
        } catch (error) { next(error); }
    }, (req, res, next) => rawPhoto(req, res, error => next(error?.type === 'entity.too.large' ? refuse('FOTO_GRANDE') : error)),
    json(req => {
        const photo = inspectAdvisorPhoto(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), { declaredType: req.declaredPhotoType });
        return service().upload(who(req), id(req), { bytes: photo.bytes, type: photo.type });
    }, 202));

    router.delete('/orientadores/:id/foto', authenticate, manageLimiter, json(req => service().remove(who(req), id(req))));

    router.get('/orientadores/:id/foto', authenticate, readLimiter, async (req, res, next) => {
        try {
            // `v` só muda o endereço quando a foto muda (cache); não participa da autorização.
            if (Object.keys(req.query).some(key => key !== 'v') || (req.query.v !== undefined && !/^[0-9a-f]{16}$/.test(String(req.query.v)))) {
                throw new HttpError(400, 'ADVISOR_INPUT_INVALID', 'Endereço de foto inválido.');
            }
            const match = /^\s*(?:W\/)?"([0-9a-f]{64})"\s*$/.exec(String(req.get('if-none-match') || ''));
            const photo = await service().read(who(req), id(req), match ? match[1] : null);
            res.set({
                'Cache-Control': 'private, max-age=300',
                ETag: `"${photo.sha256}"`,
                Vary: 'Authorization',
                'X-Content-Type-Options': 'nosniff',
                'Content-Disposition': `inline; filename="foto-orientador.${EXTENSION[photo.type]}"`,
                'Cross-Origin-Resource-Policy': 'same-origin',
            });
            if (photo.notModified || (match && match[1] === photo.sha256)) return res.status(304).end();
            res.status(200).setHeader('Content-Type', photo.type);
            res.setHeader('Content-Length', String(photo.bytes.length));
            return res.end(photo.bytes);
        } catch (error) { if (res.headersSent) res.destroy(); else next(error); }
    });

    return router;
}

module.exports = { advisorsRouter };
