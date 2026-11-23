'use strict';
// F4-A (101): POST /api/paleta/busca { q } — pessoas e trabalhos para a paleta "Ir para…". Exige sessão; o banco decide o que
// cada conta acha (a mesma regra das telas). Contra enumeração, tudo configurável (src/config.js):
//   - mínimo de letras (PALETTE_SEARCH_MIN_CHARS, padrão 3; espaços não contam) e no máximo 80;
//   - teto de resultados por busca (PALETTE_SEARCH_MAX_RESULTS, padrão 8; "mais" é só verdadeiro/falso);
//   - limite por conta por minuto e por hora (PALETTE_SEARCH_PER_MINUTE 30, PALETTE_SEARCH_PER_HOUR 300), à parte do
//     seletor (082) e somado ao limite geral da conta.
// POST (é leitura) para o texto buscado, que costuma ser um nome, não ir para o endereço: o registro de acesso do proxy
// guarda o endereço inteiro. Nada é guardado em cache (Cache-Control: no-store).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { normalize, textInvalid, MAX_LIMIT } = require('../services/palette-search-service');

const DEFAULTS = Object.freeze({ perMinute: 30, perHour: 300, minChars: 3, maxResults: 8 });

function paletteSearchRouter({ paletteSearchService, authenticate, perMinute = DEFAULTS.perMinute, perHour = DEFAULTS.perHour,
    minChars = DEFAULTS.minChars, maxResults = DEFAULTS.maxResults }) {
    const minimum = Number.isInteger(minChars) && minChars >= 3 ? minChars : DEFAULTS.minChars;
    const limit = Number.isInteger(maxResults) && maxResults >= 1 && maxResults <= MAX_LIMIT ? maxResults : DEFAULTS.maxResults;
    const router = express.Router();
    const message = { error: 'Muitas buscas em pouco tempo. Aguarde um instante e tente de novo.', code: 'RATE_LIMITED' };
    const limiter = (windowMs, max, name) => rateLimit({ windowMs, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `paleta:${name}:${req.auth.userId}`, message });
    router.use(authenticate, limiter(60_000, perMinute || DEFAULTS.perMinute, 'min'), limiter(3_600_000, perHour || DEFAULTS.perHour, 'hora'),
        (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

    router.post('/busca', async (req, res, next) => {
        try {
            if (!paletteSearchService) throw new HttpError(503, 'SEARCH_UNAVAILABLE', 'A busca de pessoas e trabalhos está indisponível agora. Tente de novo em instantes.');
            const body = req.body;
            const q = body && typeof body === 'object' && !Array.isArray(body) ? body.q : undefined;
            if (Object.keys(req.query).length || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'q')
                || typeof q !== 'string' || q.length > 200) throw new HttpError(400, 'SEARCH_INPUT_INVALID', 'A busca está incompleta. Atualize a página.');
            const text = normalize(q);
            if (text.replace(/ /g, '').length < minimum || text.length > 80) throw textInvalid(minimum);
            const data = await paletteSearchService.search({ userId: req.auth.userId, requestId: req.requestId }, { q, limit });
            res.json({ data: { ...data, minimo: minimum } });
        } catch (error) { next(error); }
    });
    return router;
}

module.exports = { paletteSearchRouter, DEFAULTS };
