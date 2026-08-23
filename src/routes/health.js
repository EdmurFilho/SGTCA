'use strict';

const express = require('express');
const { HttpError } = require('../errors');

function withTimeout(promise, milliseconds) {
    let timeout;
    const timer = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('readiness timeout')), milliseconds);
    });
    return Promise.race([promise, timer]).finally(() => clearTimeout(timeout));
}

function healthRouter(service) {
    const router = express.Router();

    router.get('/live', (_req, res) => {
        res.set('Cache-Control', 'no-store').json({ status: 'ok' });
    });

    router.get('/ready', async (_req, res, next) => {
        try {
            await withTimeout(service.checkReadiness(), 2000);
            res.set('Cache-Control', 'no-store').json({ status: 'ready' });
        } catch {
            next(new HttpError(503, 'DEPENDENCY_UNAVAILABLE', 'O serviço ainda não está pronto.'));
        }
    });

    return router;
}

module.exports = { healthRouter, withTimeout };
