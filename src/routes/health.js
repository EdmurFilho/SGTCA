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

// Implantação (11/11/2026): /health para o teste de fumaça do deploy e /version com o sha da release.
// O sha vem do arquivo REVISION que o deploy grava na pasta da release; nada sensível é exposto.
const REVISION_PATTERN = /^[0-9a-f]{7,40}$/;
function readRevision(root = require('node:path').resolve(__dirname, '..', '..'), fs = require('node:fs')) {
    try {
        const value = fs.readFileSync(require('node:path').join(root, 'REVISION'), 'utf8').trim();
        return REVISION_PATTERN.test(value) ? value : null;
    } catch { return null; }
}

function deployProbes(service, { revision = readRevision() } = {}) {
    const router = express.Router();
    router.get('/health', async (_req, res) => {
        let ready = false;
        try { await withTimeout(service.checkReadiness(), 2000); ready = true; } catch { ready = false; }
        res.status(ready ? 200 : 503).set('Cache-Control', 'no-store').json({ status: ready ? 'ok' : 'indisponivel' });
    });
    router.get('/version', (_req, res) => {
        res.set('Cache-Control', 'no-store').json({ version: revision || 'desconhecida' });
    });
    return router;
}

module.exports = { healthRouter, withTimeout, deployProbes, readRevision };
