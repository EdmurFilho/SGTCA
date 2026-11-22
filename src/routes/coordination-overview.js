'use strict';
// F2-D: GET /api/coordenacao/visao-geral[?campanha=<uuid>] — o Início da coordenação (trabalhos por etapa, radar
// "Precisa de atenção", bancas da semana, orientadores e prazos). Só leitura, UMA chamada ao banco
// (sgtca.visao_geral_coordenacao, migração 083), que decide quem vê o quê. A identidade vem só do token; a campanha,
// quando vem, é só uma escolha entre as que o banco já devolveu como geridas pela pessoa.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../errors');
const { UUID_PATTERN } = require('../validation');

// Dias sem envio que acendem o radar. Regra da escola, não capacidade do servidor: fica aqui, com o mesmo valor
// padrão do banco (que aceita de 3 a 90).
const DIAS_SEM_ENVIO = 14;

// F2-R2 (M-1): limite por conta configurável por COORDINATION_OVERVIEW_PER_MINUTE (padrão 30).
function coordinationOverviewRouter({ reportsService, authenticate, perMinute = 30 }) {
    const router = express.Router();
    // Por conta, depois de authenticate (como o Início dos outros perfis): abrir e atualizar a página é barato.
    const limiter = rateLimit({ windowMs: 60_000, limit: perMinute, standardHeaders: 'draft-7', legacyHeaders: false,
        keyGenerator: req => `conta:${req.auth.userId}`,
        message: { error: 'Muitas consultas em pouco tempo. Aguarde um minuto.', code: 'RATE_LIMITED' } });

    router.get('/visao-geral', authenticate, limiter, async (req, res, next) => {
        try {
            if (typeof reportsService?.overview !== 'function') throw new HttpError(503, 'REPORTS_UNAVAILABLE', 'A visão geral está temporariamente indisponível.');
            const raw = req.query.campanha;
            let campaignId = null;
            if (raw !== undefined && raw !== '') {
                if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) throw new HttpError(400, 'INVALID_FIELD', 'Campanha inválida.');
                campaignId = raw.toLowerCase();
            }
            const data = await reportsService.overview({ userId: req.auth.userId, requestId: req.requestId, campaignId, days: DIAS_SEM_ENVIO });
            res.set('Cache-Control', 'no-store').json({ data });
        } catch (error) { next(error); }
    });
    return router;
}

module.exports = { coordinationOverviewRouter, DIAS_SEM_ENVIO };
